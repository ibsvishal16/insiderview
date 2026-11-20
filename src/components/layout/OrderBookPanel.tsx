import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Radio, Check, ChevronDown } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type { OrderBookSnapshotView } from '../../types/market';
import { OrderBookRow, type OrderBookRowProps } from './OrderBookRow';
import { formatOrderBookNumber } from '../../utils/orderBookFormatCache';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
import {
  useOrderBookVirtualization,
  ORDERBOOK_ROW_HEIGHT,
  ORDERBOOK_SPREAD_HEIGHT,
  ORDERBOOK_OVERSCAN,
} from './useOrderBookVirtualization';

export {
  OrderBookRow,
  type OrderBookRowProps,
  useOrderBookVirtualization,
  ORDERBOOK_ROW_HEIGHT,
  ORDERBOOK_SPREAD_HEIGHT,
  ORDERBOOK_OVERSCAN,
};

export interface OrderBookPanelProps {
  isCollapsed?: boolean;
}

const DEPTH_OPTIONS = [10, 20, 50, 100, 200, 500, 1000] as const;

const OrderBookPanelComponent: React.FC<OrderBookPanelProps> = ({ isCollapsed = false }) => {
  if (typeof window !== 'undefined' && (window as any).__componentRenderCounts) {
    (window as any).__componentRenderCounts.orderBookPanel =
      ((window as any).__componentRenderCounts.orderBookPanel || 0) + 1;
  }

  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const activeInstrument = useAppStore(
    useCallback(
      (s) => s.instruments.find((i) => i.id === s.selectedInstrumentId) || null,
      []
    )
  );
  const appTheme = useAppStore((s) => s.appTheme);
  const isOrderBookEnabled = useAppStore((s) => s.isOrderBookEnabled);
  const isDark = appTheme !== 'light';

  const [depth, setDepth] = useState<number>(50);
  const [aggregationStep] = useState<number>(0);
  const [orderbook, setOrderbook] = useState<OrderBookSnapshotView | null>(null);
  const [isResyncing, setIsResyncing] = useState<boolean>(false);
  const [showDepthMenu, setShowDepthMenu] = useState<boolean>(false);

  const ladderRef = useRef<HTMLDivElement | null>(null);
  const spreadRef = useRef<HTMLDivElement | null>(null);
  const isCenteredRef = useRef<boolean>(false);
  const lastWsEventMsRef = useRef<number>(0);
  const lastSequenceRef = useRef<number>(0);
  const pendingUpdateRef = useRef<OrderBookSnapshotView | null>(null);
  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    isCenteredRef.current = false;
    lastWsEventMsRef.current = 0;
    lastSequenceRef.current = 0;
    pendingUpdateRef.current = null;
    if (throttleTimerRef.current) {
      clearTimeout(throttleTimerRef.current);
      throttleTimerRef.current = null;
    }
  }, [selectedInstrumentId, depth]);

  const targetId = activeInstrument?.id || selectedInstrumentId || 'BINANCE:SPOT:BTCUSDT';
  const targetSymbol = activeInstrument?.symbol || targetId.split(':').pop() || 'BTCUSDT';
  const provider = activeInstrument?.dataProvider || (targetId.startsWith('BINANCE') ? 'BINANCE' : targetId.startsWith('COINDCX') ? 'COINDCX' : 'OTHER');

  const isSupported = provider === 'BINANCE' || provider === 'COINDCX' || targetId.includes('BINANCE') || targetId.includes('COINDCX');

  // 1. Fetch Order Book snapshot
  const fetchBook = useCallback(
    async (forceRefresh = false) => {
      if (!isSupported) return;
      try {
        if (forceRefresh) setIsResyncing(true);
        const data = await backendClient.fetchOrderBook({
          instrumentId: targetId,
          symbol: targetSymbol,
          depth,
          aggregationStep,
          forceRefresh,
        });
        if (data && data.status !== 'UNAVAILABLE') {
          // If live WS streaming has been active and this is not a manual force-refresh,
          // ignore background polling to prevent overwriting live feed or stale watchdog state
          if (!forceRefresh && lastWsEventMsRef.current > 0) {
            return;
          }
          setOrderbook(data);
        }
      } catch (err) {
        console.warn('[OrderBookPanel] Failed to fetch order book:', err);
      } finally {
        setIsResyncing(false);
      }
    },
    [targetId, targetSymbol, depth, aggregationStep, isSupported]
  );

  // 2. Initial load on instrument / depth change
  useEffect(() => {
    if (isOrderBookEnabled) {
      void fetchBook(false);
    }
  }, [fetchBook, isOrderBookEnabled]);

  // 3. Live WebSocket streaming via window.insiderview.stream.onEvent (throttled to 100ms)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.insiderview?.stream?.onEvent) return;
    if (!isOrderBookEnabled) return;

    const unsubscribe = window.insiderview.stream.onEvent((event) => {
      // Diagnostic pipeline accounting hook
      if (typeof window !== 'undefined') {
        const counters = ((window as any).__orderBookPipelineCounters = (window as any).__orderBookPipelineCounters || {
          eventsTransportReceived: 0,
          eventsHandlerEntered: 0,
          eventsHandlerProcessed: 0,
          eventsBufferWritten: 0,
          eventsBufferCoalesced: 0,
          uiRenderBatchesScheduled: 0,
          uiRenderCommitsCompleted: 0,
          eventsRejectedValidation: 0,
          eventsHandlerException: 0,
          eventsHandlerCancelled: 0,
        });
        counters.eventsHandlerEntered++;
      }

      // In benchmark test mode, ignore uncoordinated background exchange packets from live internet feeds
      if (
        typeof window !== 'undefined' &&
        (window as any).__muteExternalStream &&
        !(event as any)?.isBenchmark &&
        !(event as any)?.payload?.isBenchmark
      ) {
        if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
          (window as any).__orderBookPipelineCounters.eventsRejectedValidation++;
        }
        return;
      }

      try {
        if (event.type === 'live_orderbook_update' && event.payload) {
          const payload = event.payload as unknown as OrderBookSnapshotView;
          const pId = payload.instrumentId || payload.symbol;
          if (
            pId === targetId ||
            payload.symbol === targetSymbol ||
            pId?.toUpperCase() === targetId.toUpperCase()
          ) {
            const incomingSeq = payload.sequence ?? (event as any).seq;
            // Out-of-order delta rejection: if sequence is strictly older than highest processed sequence,
            // reject it to protect the ladder from stale/regressed updates.
            if (
              typeof incomingSeq === 'number' &&
              lastSequenceRef.current > 0 &&
              incomingSeq < lastSequenceRef.current &&
              payload.status !== 'STALE'
            ) {
              if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
                (window as any).__orderBookPipelineCounters.eventsRejectedValidation++;
              }
              return;
            }
            if (typeof incomingSeq === 'number' && incomingSeq > lastSequenceRef.current) {
              lastSequenceRef.current = incomingSeq;
            }

            lastWsEventMsRef.current = Date.now();
            pendingUpdateRef.current = payload;
            rendererFrameCapController.recordEventReceived('orderbook');

            if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
              const counters = (window as any).__orderBookPipelineCounters;
              counters.eventsHandlerProcessed++;
              counters.eventsBufferWritten++; // Internal code invariant
              if (throttleTimerRef.current) {
                counters.eventsBufferCoalesced++;
              }
            }

            if (!throttleTimerRef.current) {
              if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
                (window as any).__orderBookPipelineCounters.uiRenderBatchesScheduled++;
              }
              throttleTimerRef.current = setTimeout(() => {
                throttleTimerRef.current = null;
                if (pendingUpdateRef.current) {
                  setOrderbook(pendingUpdateRef.current);
                }
              }, 100);
            }
          } else {
            if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
              (window as any).__orderBookPipelineCounters.eventsRejectedValidation++;
            }
          }
        } else {
          if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
            (window as any).__orderBookPipelineCounters.eventsRejectedValidation++;
          }
        }
      } catch {
        if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
          (window as any).__orderBookPipelineCounters.eventsHandlerException++;
        }
      }
    });

    return () => {
      unsubscribe();
      if (throttleTimerRef.current) {
        if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
          (window as any).__orderBookPipelineCounters.eventsHandlerCancelled++;
        }
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
    };
  }, [targetId, targetSymbol, isOrderBookEnabled]);

  // Track React render commits of orderbook
  useEffect(() => {
    if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
      (window as any).__orderBookPipelineCounters.uiRenderCommitsCompleted++;
    }
  }, [orderbook]);

  // 4. Smart polling fallback (only polls when WS has not streamed or on force refresh)
  useEffect(() => {
    if (!isSupported || !isOrderBookEnabled) return;
    const intervalMs = isCollapsed ? 3000 : 1500;
    const timer = setInterval(() => {
      // If live WS is streaming or has streamed, skip background polling to prevent stomping live feed / watchdog
      if (lastWsEventMsRef.current > 0) {
        return;
      }
      void fetchBook(false);
    }, intervalMs);

    return () => clearInterval(timer);
  }, [fetchBook, isSupported, isCollapsed, isOrderBookEnabled]);

  // 5. Client-side feed inactivity watchdog (transitions to STALE after 3.0s without valid updates)
  useEffect(() => {
    if (!isSupported || !isOrderBookEnabled) return;

    const watchdogTimer = setInterval(() => {
      const now = Date.now();
      const elapsed = lastWsEventMsRef.current > 0 ? now - lastWsEventMsRef.current : 0;
      if (typeof window !== 'undefined') {
        (window as any).__watchdogDebug = {
          lastWs: lastWsEventMsRef.current,
          now,
          diff: elapsed,
          orderbookStatus: orderbook?.status,
          targetId,
          targetSymbol,
        };
      }
      // If we have an active orderbook in SYNCHRONIZED state, check feed recency
      if (lastWsEventMsRef.current > 0 && elapsed >= 3000) {
        setOrderbook((prev) => {
          if (prev && prev.status === 'SYNCHRONIZED') {
            if (typeof window !== 'undefined') {
              (window as any).__orderBookWatchdogEvents = (window as any).__orderBookWatchdogEvents || [];
              (window as any).__orderBookWatchdogEvents.push({
                fromStatus: prev.status,
                toStatus: 'STALE',
                transitionTimestampMs: performance.now(),
                elapsedSinceLastWs: elapsed,
              });
            }
            return {
              ...prev,
              status: 'STALE',
              statusReason: 'Feed inactive (>3.0s without depth update)',
            };
          }
          return prev;
        });
      }
    }, 200);

    return () => clearInterval(watchdogTimer);
  }, [isSupported, isOrderBookEnabled, orderbook?.status, targetId, targetSymbol]);

  // Calculations for depth bar background widths
  const maxTotalQty = useMemo(() => {
    if (!orderbook) return 1;
    let maxQty = 0.0001;
    for (const b of orderbook.bids.slice(0, depth)) {
      if (b.total > maxQty) maxQty = b.total;
    }
    for (const a of orderbook.asks.slice(0, depth)) {
      if (a.total > maxQty) maxQty = a.total;
    }
    return maxQty;
  }, [orderbook, depth]);

  const imbalance = useMemo(() => {
    if (!orderbook) return { bidPct: 50, askPct: 50 };
    const totalBids = orderbook.totalBidQty || 0;
    const totalAsks = orderbook.totalAskQty || 0;
    const sum = totalBids + totalAsks;
    if (sum <= 0) return { bidPct: 50, askPct: 50 };
    const bidPct = Math.round((totalBids / sum) * 100);
    return { bidPct, askPct: 100 - bidPct };
  }, [orderbook]);

  const pricePrecision = useMemo(() => {
    if (activeInstrument?.pricePrecision !== undefined) return activeInstrument.pricePrecision;
    const p = orderbook?.bestBid || 0;
    if (p >= 1000) return 2;
    if (p >= 1) return 4;
    return 6;
  }, [activeInstrument, orderbook]);

  const qtyPrecision = useMemo(() => {
    if (activeInstrument?.quantityPrecision !== undefined) return activeInstrument.quantityPrecision;
    return 4;
  }, [activeInstrument]);

  // Maximum visible rows rendered in DOM to keep 60fps, prevent Chromium OOM, and avoid black screens
  const MAX_DOM_VISIBLE_LEVELS = 60;

  // Display asks sorted descending (highest at top, lowest/best ask at bottom just above spread)
  const displayAsks = useMemo(() => {
    if (!orderbook?.asks) return [];
    const sliced = orderbook.asks.slice(0, Math.min(depth, MAX_DOM_VISIBLE_LEVELS));
    // Sort asks descending so best ask sits right next to the spread
    return [...sliced].sort((a, b) => b.price - a.price);
  }, [orderbook, depth]);

  // Display bids sorted descending (best bid at top just below spread)
  const displayBids = useMemo(() => {
    if (!orderbook?.bids) return [];
    return orderbook.bids.slice(0, Math.min(depth, MAX_DOM_VISIBLE_LEVELS));
  }, [orderbook, depth]);

  // Virtualized window calculation for 60/120 FPS high-frequency streaming
  const virtualWindow = useOrderBookVirtualization({
    totalAsks: displayAsks.length,
    totalBids: displayBids.length,
    ladderRef,
    spreadRef,
    rowHeight: ORDERBOOK_ROW_HEIGHT,
    spreadHeight: ORDERBOOK_SPREAD_HEIGHT,
    overscan: ORDERBOOK_OVERSCAN,
    enabled: true,
  });

  const visibleAsks = useMemo(() => {
    return displayAsks.slice(virtualWindow.askStartIndex, virtualWindow.askEndIndex);
  }, [displayAsks, virtualWindow.askStartIndex, virtualWindow.askEndIndex]);

  const visibleBids = useMemo(() => {
    return displayBids.slice(virtualWindow.bidStartIndex, virtualWindow.bidEndIndex);
  }, [displayBids, virtualWindow.bidStartIndex, virtualWindow.bidEndIndex]);

  useEffect(() => {
    if (!isCenteredRef.current && spreadRef.current && ladderRef.current && (displayAsks.length > 0 || displayBids.length > 0)) {
      const spreadTop = spreadRef.current.offsetTop || (displayAsks.length * ORDERBOOK_ROW_HEIGHT);
      const ladderHeight = ladderRef.current.clientHeight || 500;
      const targetScroll = Math.max(0, spreadTop - ladderHeight / 2 + 16);
      ladderRef.current.scrollTop = targetScroll;
      virtualWindow.setScrollPosition(targetScroll);
      isCenteredRef.current = true;
    }
  }, [displayAsks, displayBids, virtualWindow]);

  const themeColors = useMemo(() => {
    if (isDark) {
      return {
        bg: '#131722',
        cardBg: '#1e222d',
        border: '#2a2e39',
        subBorder: '#232733',
        text: '#d1d4dc',
        subText: '#787b86',
        askColor: '#F23645',
        bidColor: '#089981',
        askBarBg: 'rgba(242, 54, 69, 0.12)',
        bidBarBg: 'rgba(8, 153, 129, 0.12)',
        spreadBg: '#181b24',
        rowHover: '#2a2e39',
      };
    }
    return {
      bg: '#ffffff',
      cardBg: '#f8f9fa',
      border: '#e0e3eb',
      subBorder: '#ebeef4',
      text: '#131722',
      subText: '#787b86',
      askColor: '#e53935',
      bidColor: '#00897b',
      askBarBg: 'rgba(229, 57, 53, 0.10)',
      bidBarBg: 'rgba(0, 137, 123, 0.10)',
      spreadBg: '#f0f3f8',
      rowHover: '#edf0f5',
    };
  }, [isDark]);

  if (isCollapsed) {
    // Keep background stream & polling alive without rendering heavy DOM
    return null;
  }

  if (!isSupported) {
    return (
      <div
        data-testid="orderbook-unsupported-panel"
        style={{
          padding: 16,
          color: themeColors.subText,
          fontSize: 13,
          lineHeight: '1.6',
          textAlign: 'center',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100%',
        }}
      >
        <Radio size={28} style={{ marginBottom: 12, opacity: 0.5 }} />
        <div style={{ color: themeColors.text, fontWeight: 600, marginBottom: 6 }}>
          Level-2 Depth Unavailable
        </div>
        <div>
          Live Level-2 Order Book depth is supported for <strong>Binance</strong> and{' '}
          <strong>CoinDCX</strong> Spot & Futures instruments.
        </div>
        <div style={{ marginTop: 8, fontSize: 12, opacity: 0.8 }}>
          Select <code>BTCUSDT</code> or another crypto pair to view live orderbook.
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="orderbook-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: themeColors.bg,
        color: themeColors.text,
        userSelect: 'none',
        fontSize: 12,
        fontFamily: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif',
        overflow: 'hidden',
      }}
    >
      {/* 1. Header Toolbar */}
      <div
        data-testid="orderbook-header"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 12px',
          borderBottom: `1px solid ${themeColors.border}`,
          background: themeColors.cardBg,
          gap: 6,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span
            style={{
              fontWeight: 600,
              fontSize: 12,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {targetSymbol}
          </span>
          <span
            style={{
              fontSize: 10,
              padding: '1px 5px',
              borderRadius: 3,
              background: provider === 'BINANCE' ? 'rgba(243, 186, 47, 0.15)' : 'rgba(41, 98, 255, 0.15)',
              color: provider === 'BINANCE' ? '#F3BA2F' : '#2962FF',
              fontWeight: 600,
            }}
          >
            {provider}
          </span>
          <span
            data-testid="orderbook-status-badge"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              fontSize: 10,
              color: !isOrderBookEnabled ? '#787B86' : orderbook?.status === 'SYNCHRONIZED' ? '#22C55E' : '#F59E0B',
              fontWeight: 500,
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: !isOrderBookEnabled ? '#787B86' : orderbook?.status === 'SYNCHRONIZED' ? '#22C55E' : '#F59E0B',
              }}
            />
            {!isOrderBookEnabled ? 'PAUSED' : orderbook?.status === 'SYNCHRONIZED' ? 'LIVE' : orderbook?.status || 'SYNCING'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {/* Depth Dropdown */}
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              data-testid="orderbook-depth-trigger"
              onClick={() => setShowDepthMenu((v) => !v)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 2,
                background: themeColors.bg,
                border: `1px solid ${themeColors.border}`,
                color: themeColors.text,
                fontSize: 11,
                padding: '2px 6px',
                borderRadius: 4,
                cursor: 'pointer',
              }}
            >
              <span>{depth}</span>
              <ChevronDown size={11} />
            </button>
            {showDepthMenu && (
              <div
                style={{
                  position: 'absolute',
                  right: 0,
                  top: '100%',
                  marginTop: 2,
                  background: themeColors.cardBg,
                  border: `1px solid ${themeColors.border}`,
                  borderRadius: 4,
                  boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
                  zIndex: 20,
                  minWidth: 60,
                }}
              >
                {DEPTH_OPTIONS.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    data-testid={`orderbook-depth-${opt}`}
                    onClick={() => {
                      setDepth(opt);
                      setShowDepthMenu(false);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      width: '100%',
                      background: 'transparent',
                      border: 'none',
                      color: depth === opt ? themeColors.text : themeColors.subText,
                      fontWeight: depth === opt ? 600 : 400,
                      padding: '4px 8px',
                      fontSize: 11,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span>{opt}</span>
                    {depth === opt && <Check size={11} />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Resync Button */}
          <button
            type="button"
            data-testid="orderbook-resync-btn"
            title="Resync Order Book with Exchange"
            onClick={() => void fetchBook(true)}
            disabled={isResyncing}
            style={{
              background: 'transparent',
              border: 'none',
              color: themeColors.subText,
              cursor: isResyncing ? 'not-allowed' : 'pointer',
              padding: 2,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <RefreshCw
              size={13}
              style={{
                animation: isResyncing ? 'spin 1s linear infinite' : undefined,
              }}
            />
          </button>
        </div>
      </div>

      {/* 2. Table Header */}
      <div
        data-testid="orderbook-table-header"
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr 1fr',
          padding: '6px 12px',
          fontSize: 11,
          fontWeight: 600,
          color: themeColors.subText,
          borderBottom: `1px solid ${themeColors.subBorder}`,
        }}
      >
        <span>Price</span>
        <span style={{ textAlign: 'right' }}>Size</span>
        <span style={{ textAlign: 'right' }}>Total</span>
      </div>

      {/* 3. Order Book Ladder (Scrollable) */}
      <div
        ref={ladderRef}
        data-testid="orderbook-ladder"
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          overflowY: 'auto',
          minHeight: 0,
        }}
      >
        {/* A. Asks (Sellers, Red) */}
        <div data-testid="orderbook-asks-container" style={{ display: 'flex', flexDirection: 'column' }}>
          {virtualWindow.topAskSpacer > 0 && (
            <div
              data-testid="orderbook-asks-top-spacer"
              style={{ height: virtualWindow.topAskSpacer, flexShrink: 0 }}
            />
          )}
          {visibleAsks.map((level, i) => {
            const idx = virtualWindow.askStartIndex + i;
            const barWidthPct = Math.min(100, Math.round((level.total / maxTotalQty) * 100));
            return (
              <OrderBookRow
                key={`ask-${idx}`}
                testId={`orderbook-ask-row-${idx}`}
                side="ask"
                price={level.price}
                quantity={level.quantity}
                total={level.total}
                barWidthPct={barWidthPct}
                pricePrecision={pricePrecision}
                qtyPrecision={qtyPrecision}
                textColor={themeColors.text}
                subTextColor={themeColors.subText}
                sideColor={themeColors.askColor}
                barBgColor={themeColors.askBarBg}
              />
            );
          })}
          {virtualWindow.bottomAskSpacer > 0 && (
            <div
              data-testid="orderbook-asks-bottom-spacer"
              style={{ height: virtualWindow.bottomAskSpacer, flexShrink: 0 }}
            />
          )}
        </div>

        {/* B. Spread & Midpoint Bar */}
        <div
          ref={spreadRef}
          data-testid="orderbook-spread-bar"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 12px',
            background: themeColors.spreadBg,
            borderTop: `1px solid ${themeColors.border}`,
            borderBottom: `1px solid ${themeColors.border}`,
            margin: '4px 0',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span
              style={{
                fontSize: 14,
                fontWeight: 700,
                color: (orderbook?.bestBid ?? 0) >= (orderbook?.midpoint ?? 0) ? themeColors.bidColor : themeColors.askColor,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {formatOrderBookNumber(orderbook?.midpoint, pricePrecision)}
            </span>
          </div>
          <div
            style={{
              fontSize: 11,
              color: themeColors.subText,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            Spread{' '}
            <strong style={{ color: themeColors.text }}>
              {formatOrderBookNumber(orderbook?.spread, pricePrecision)}
            </strong>{' '}
            {orderbook?.spreadPct !== null && orderbook?.spreadPct !== undefined ? (
              <span>({formatOrderBookNumber(orderbook.spreadPct, 2)}%)</span>
            ) : null}
          </div>
        </div>

        {/* C. Bids (Buyers, Green) */}
        <div data-testid="orderbook-bids-container" style={{ display: 'flex', flexDirection: 'column' }}>
          {virtualWindow.topBidSpacer > 0 && (
            <div
              data-testid="orderbook-bids-top-spacer"
              style={{ height: virtualWindow.topBidSpacer, flexShrink: 0 }}
            />
          )}
          {visibleBids.map((level, i) => {
            const idx = virtualWindow.bidStartIndex + i;
            const barWidthPct = Math.min(100, Math.round((level.total / maxTotalQty) * 100));
            return (
              <OrderBookRow
                key={`bid-${idx}`}
                testId={`orderbook-bid-row-${idx}`}
                side="bid"
                price={level.price}
                quantity={level.quantity}
                total={level.total}
                barWidthPct={barWidthPct}
                pricePrecision={pricePrecision}
                qtyPrecision={qtyPrecision}
                textColor={themeColors.text}
                subTextColor={themeColors.subText}
                sideColor={themeColors.bidColor}
                barBgColor={themeColors.bidBarBg}
              />
            );
          })}
          {virtualWindow.bottomBidSpacer > 0 && (
            <div
              data-testid="orderbook-bids-bottom-spacer"
              style={{ height: virtualWindow.bottomBidSpacer, flexShrink: 0 }}
            />
          )}
        </div>
      </div>

      {/* 4. Bottom Total Summary Card ("niche se total aaye") */}
      <div
        data-testid="orderbook-bottom-total"
        style={{
          display: 'flex',
          flexDirection: 'column',
          padding: '8px 12px',
          borderTop: `1px solid ${themeColors.border}`,
          background: themeColors.cardBg,
          gap: 6,
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontVariantNumeric: 'tabular-nums' }}>
          {/* Total Bids Card */}
          <div
            data-testid="orderbook-total-bids-card"
            style={{
              display: 'flex',
              flexDirection: 'column',
              padding: '6px 8px',
              borderRadius: 4,
              background: themeColors.bidBarBg,
              border: '1px solid rgba(8, 153, 129, 0.25)',
            }}
          >
            <span style={{ fontSize: 10, color: themeColors.subText, fontWeight: 500 }}>Total Bids</span>
            <span style={{ fontSize: 13, fontWeight: 700, color: themeColors.bidColor }}>
              {formatOrderBookNumber(orderbook?.totalBidQty, qtyPrecision)}
            </span>
            {orderbook?.midpoint && orderbook.totalBidQty ? (
              <span style={{ fontSize: 10, color: themeColors.subText, marginTop: 1 }}>
                ≈ ${(orderbook.totalBidQty * orderbook.midpoint).toLocaleString(undefined, { maximumFractionDigits: 0 })}
              </span>
            ) : null}
          </div>

          {/* Total Asks Card */}
          <div
            data-testid="orderbook-total-asks-card"
            style={{
              display: 'flex',
              flexDirection: 'column',
              padding: '6px 8px',
              borderRadius: 4,
              background: themeColors.askBarBg,
              border: '1px solid rgba(242, 54, 69, 0.25)',
              alignItems: 'flex-end',
            }}
          >
            <span style={{ fontSize: 10, color: themeColors.subText, fontWeight: 500 }}>Total Asks</span>
            <span style={{ fontSize: 13, fontWeight: 700, color: themeColors.askColor }}>
              {formatOrderBookNumber(orderbook?.totalAskQty, qtyPrecision)}
            </span>
            {orderbook?.midpoint && orderbook.totalAskQty ? (
              <span style={{ fontSize: 10, color: themeColors.subText, marginTop: 1 }}>
                ≈ ${(orderbook.totalAskQty * orderbook.midpoint).toLocaleString(undefined, { maximumFractionDigits: 0 })}
              </span>
            ) : null}
          </div>
        </div>

        {/* Combined Volume Row */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11,
            color: themeColors.subText,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <span>Combined Total Volume</span>
          <strong style={{ color: themeColors.text }}>
            {orderbook
              ? formatOrderBookNumber(orderbook.totalBidQty + orderbook.totalAskQty, qtyPrecision)
              : '--'}
          </strong>
        </div>
      </div>

      {/* 5. Imbalance Meter (Bids vs Asks Ratio) */}
      <div
        data-testid="orderbook-imbalance-meter"
        style={{
          padding: '6px 12px 10px 12px',
          borderTop: `1px solid ${themeColors.subBorder}`,
          background: themeColors.cardBg,
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          fontSize: 11,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', color: themeColors.subText }}>
          <span style={{ color: themeColors.bidColor, fontWeight: 600 }}>{imbalance.bidPct}% Bids</span>
          <span style={{ color: themeColors.askColor, fontWeight: 600 }}>{imbalance.askPct}% Asks</span>
        </div>
        <div
          style={{
            height: 4,
            width: '100%',
            borderRadius: 2,
            background: themeColors.askColor,
            overflow: 'hidden',
            display: 'flex',
          }}
        >
          <div
            style={{
              width: `${imbalance.bidPct}%`,
              height: '100%',
              background: themeColors.bidColor,
              transition: 'width 0.2s ease',
            }}
          />
        </div>
      </div>
    </div>
  );
};

export const OrderBookPanel = React.memo(OrderBookPanelComponent);
