import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  RefreshCw,
  Radio,
  Check,
  ChevronDown,
  ArrowUp,
  ArrowDown,
  Filter,
  X,
  Zap,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { computeReplayCutoffTimestampMs } from '../../utils/timeframe';
import { useAppStore } from '../../store/useAppStore';
import type { TimeSalesTradeRecord } from '../../types/market';
import { aggregateTapeSweeps, computeTapeVelocity } from '../../utils/orderflowDom';
import {
  getProviderBadgeStyle,
  matchesOrderflowTarget,
  normalizeOrderflowProvider,
} from '../../utils/orderflowTarget';

export interface TimeSalesPanelProps {
  isCollapsed?: boolean;
}

const LIMIT_OPTIONS = [50, 100, 200] as const;
type SideFilter = 'ALL' | 'BUY' | 'SELL';

const SIZE_PRESETS = [0, 0.1, 0.5, 1.0, 5.0] as const;
const VALUE_PRESETS = [0, 5000, 25000, 100000] as const;

function safeToFixed(value: unknown, decimals: number, fallback = '--'): string {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(0, Math.min(20, Math.round(decimals)));
  return n.toFixed(clamped);
}

function normalizeTradeRecord(
  raw: unknown,
  fallbackInstrumentId: string,
  fallbackSymbol: string,
): TimeSalesTradeRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const price = Number(r.price);
  const quantity = Number(r.quantity !== undefined ? r.quantity : r.qty);
  if (!Number.isFinite(price) || !Number.isFinite(quantity) || quantity <= 0) {
    return null;
  }
  const timestampMs = Number(r.timestampMs);
  const rawSide = String(r.aggressorSide ?? r.side ?? 'UNCLASSIFIED').toUpperCase();
  const aggressorSide: 'BUY' | 'SELL' | 'UNCLASSIFIED' =
    rawSide === 'BUY' ? 'BUY' : rawSide === 'SELL' ? 'SELL' : 'UNCLASSIFIED';
  return {
    tradeId: typeof r.tradeId === 'string' && r.tradeId.length > 0 ? r.tradeId : `${timestampMs || Date.now()}-${price}-${quantity}`,
    hasExplicitTradeId: typeof r.hasExplicitTradeId === 'boolean' ? r.hasExplicitTradeId : Boolean(r.tradeId),
    instrumentId: typeof r.instrumentId === 'string' && r.instrumentId ? r.instrumentId : fallbackInstrumentId,
    symbol: typeof r.symbol === 'string' && r.symbol ? r.symbol : fallbackSymbol,
    provider: typeof r.provider === 'string' ? r.provider : '',
    productType: typeof r.productType === 'string' ? r.productType : '',
    price,
    quantity,
    timestampMs: Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : Date.now(),
    receiveTimestampMs:
      typeof r.receiveTimestampMs === 'number' && Number.isFinite(r.receiveTimestampMs)
        ? r.receiveTimestampMs
        : Date.now(),
    aggressorSide,
    isOutOfOrder: Boolean(r.isOutOfOrder),
    isDelayed: Boolean(r.isDelayed),
    source: typeof r.source === 'string' ? r.source : '',
  };
}

function formatTradeTime(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return '--:--:--';
  const d = new Date(ts);
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

export const TimeSalesPanel: React.FC<TimeSalesPanelProps> = ({ isCollapsed = false }) => {
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const instruments = useAppStore((s) => s.instruments);
  const appTheme = useAppStore((s) => s.appTheme);
  const isTimeSalesEnabled = useAppStore((s) => s.isTimeSalesEnabled);
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const replayCandles = useAppStore((s) => s.candles);
  const connectionState = useAppStore((s) => s.connectionState);
  const isDark = appTheme !== 'light';

  const replayMaxTimestampMs = useMemo(
    () => computeReplayCutoffTimestampMs(replayCandles, isReplayActive),
    [isReplayActive, replayCandles],
  );

  const [trades, setTrades] = useState<TimeSalesTradeRecord[]>([]);
  const [limit, setLimit] = useState<number>(100);
  const [filter, setFilter] = useState<SideFilter>('ALL');
  const [minSize, setMinSize] = useState<number>(0);
  const [minValue, setMinValue] = useState<number>(0);
  const [showFilterBar, setShowFilterBar] = useState<boolean>(true);
  const [aggregateSweeps, setAggregateSweeps] = useState<boolean>(false);
  const [isResyncing, setIsResyncing] = useState<boolean>(false);
  const [showLimitMenu, setShowLimitMenu] = useState<boolean>(false);
  const [isConnected, setIsConnected] = useState<boolean>(true);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);

  const seenTradeIdsRef = useRef<Set<string>>(new Set());
  const lastWsEventMsRef = useRef<number>(0);
  const tradeQueueRef = useRef<TimeSalesTradeRecord[]>([]);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeInstrument = useMemo(() => {
    return instruments.find((i) => i.id === selectedInstrumentId) || null;
  }, [instruments, selectedInstrumentId]);

  const targetId = activeInstrument?.id || selectedInstrumentId || 'BINANCE:SPOT:BTCUSDT';
  const targetSymbol = activeInstrument?.symbol || targetId.split(':').pop() || 'BTCUSDT';
  const provider = normalizeOrderflowProvider(activeInstrument?.dataProvider, targetId);
  const providerBadgeStyle = getProviderBadgeStyle(provider);
  const isFyersIndex =
    provider === 'FYERS' &&
    (activeInstrument?.productType === 'INDEX' || targetId.startsWith('FYERS:INDEX:') || targetId.endsWith('-INDEX'));

  const isSupported =
    !isFyersIndex &&
    (provider === 'BINANCE' || provider === 'COINDCX' || provider === 'FYERS');

  // Reset seen trades on instrument switch
  useEffect(() => {
    seenTradeIdsRef.current.clear();
    lastWsEventMsRef.current = 0;
    tradeQueueRef.current = [];
    setTrades([]);
    setUnavailableReason(null);
    setIsConnected(true);
  }, [targetId]);

  // 1. Fetch Time & Sales snapshot
  const fetchTrades = useCallback(
    async (forceRefresh = false) => {
      if (!isSupported || (isReplayActive && !forceRefresh)) return;
      try {
        if (forceRefresh) setIsResyncing(true);
        const data = await backendClient.fetchTimeSales({
          instrumentId: targetId,
          symbol: targetSymbol,
          limit,
          seedRecent: true,
        });

        if (data && data.available === false) {
          setUnavailableReason(data.reason || 'Live Time & Sales tape is currently unavailable.');
          setIsConnected(false);
        } else if (data && data.trades && Array.isArray(data.trades)) {
          setUnavailableReason(null);
          const normalizedIncoming = data.trades
            .map((raw) => normalizeTradeRecord(raw, targetId, targetSymbol))
            .filter((t): t is TimeSalesTradeRecord => t !== null);
          setTrades((prev) => {
            const merged = [...normalizedIncoming];
            const seen = seenTradeIdsRef.current;
            for (const t of merged) {
              if (t.tradeId) seen.add(t.tradeId);
            }
            // Keep existing live trades if they were newer
            for (const p of prev) {
              if (p.tradeId && !seen.has(p.tradeId)) {
                seen.add(p.tradeId);
                merged.push(p);
              }
            }
            merged.sort((a, b) => b.timestampMs - a.timestampMs);
            return merged.slice(0, limit);
          });
          setIsConnected(true);
        }
      } catch (err) {
        console.warn('[TimeSalesPanel] Failed to fetch time and sales:', err);
      } finally {
        setIsResyncing(false);
      }
    },
    [targetId, targetSymbol, limit, isSupported, isReplayActive]
  );

  // 2. Initial load & restore live tape upon exiting Replay
  useEffect(() => {
    if (isTimeSalesEnabled && !isReplayActive) {
      void fetchTrades(false);
    }
  }, [fetchTrades, isTimeSalesEnabled, isReplayActive]);

  // 2a. Explicit consumer lease lifecycle for Time & Sales panel
  useEffect(() => {
    if (!isTimeSalesEnabled || !isSupported || isReplayActive) return;
    if (typeof window === 'undefined' || !window.insiderview?.stream?.subscribe) return;
    const ownerId = 'panel:timesales';
    void backendClient
      .subscribeStream?.({
        instrumentId: targetId,
        symbol: targetSymbol,
        timeframe: '1m',
        exclusiveView: false,
        autoBackfill: false,
        ownerId,
        streamType: 'TRADES',
        reason: 'timesales_panel',
      })
      ?.catch(() => {});

    return () => {
      void backendClient
        .unsubscribeStream?.({
          instrumentId: targetId,
          ownerId,
        })
        ?.catch(() => {});
    };
  }, [isTimeSalesEnabled, isSupported, isReplayActive, targetId, targetSymbol, connectionState]);

  useEffect(() => {
    if (!isSupported || !isTimeSalesEnabled || isReplayActive || typeof window === 'undefined') return;
    const handleOnline = () => {
      void fetchTrades(false);
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [fetchTrades, isSupported, isTimeSalesEnabled, isReplayActive]);

  // 3. Live WebSocket streaming (paused while Historical Replay is active)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.insiderview?.stream?.onEvent) return;
    if (!isTimeSalesEnabled || isReplayActive) return;

    const unsubscribe = window.insiderview.stream.onEvent((event) => {
      if (event.type === 'live_trade_update' && event.payload) {
        const normalized = normalizeTradeRecord(event.payload, targetId, targetSymbol);
        if (!normalized) return;
        const payload = normalized;
        if (
          matchesOrderflowTarget(
            {
              instrumentId: payload.instrumentId,
              symbol: payload.symbol,
              provider: payload.provider,
              productType: payload.productType,
            },
            {
              instrumentId: targetId,
              symbol: targetSymbol,
              provider,
              productType: activeInstrument?.productType,
            },
          )
        ) {
          if (payload.tradeId && seenTradeIdsRef.current.has(payload.tradeId)) {
            return;
          }
          if (payload.tradeId) {
            seenTradeIdsRef.current.add(payload.tradeId);
            if (seenTradeIdsRef.current.size > 2000) {
              const iterator = seenTradeIdsRef.current.values();
              for (let i = 0; i < 500; i++) {
                const nextVal = iterator.next().value;
                if (nextVal) {
                  seenTradeIdsRef.current.delete(nextVal);
                } else {
                  break;
                }
              }
            }
          }

          lastWsEventMsRef.current = Date.now();
          tradeQueueRef.current.unshift(payload);

          if (!flushTimerRef.current) {
            flushTimerRef.current = setTimeout(() => {
              flushTimerRef.current = null;
              const queued = tradeQueueRef.current;
              tradeQueueRef.current = [];
              if (queued.length > 0) {
                setUnavailableReason(null);
                setIsConnected(true);
                setTrades((prev) => {
                  const next = [...queued, ...prev];
                  return next.slice(0, limit);
                });
              }
            }, 120);
          }
        }
      }
    });

    return () => {
      unsubscribe();
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
    };
  }, [targetId, targetSymbol, provider, activeInstrument?.productType, limit, isTimeSalesEnabled, isReplayActive]);

  // 4. Smart polling fallback (only polls when WS is inactive and Replay is off)
  useEffect(() => {
    if (!isSupported || !isTimeSalesEnabled || isReplayActive) return;
    const intervalMs = isCollapsed ? 3000 : 1500;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      // Skip redundant polling if live WS events arrived recently
      if (Date.now() - lastWsEventMsRef.current < 2500) {
        return;
      }
      void fetchTrades(false);
    }, intervalMs);

    return () => clearInterval(timer);
  }, [fetchTrades, isSupported, isCollapsed, isTimeSalesEnabled, isReplayActive]);

  // Calculations for precision & volume metrics
  const pricePrecision = useMemo(() => {
    if (activeInstrument?.pricePrecision !== undefined) return activeInstrument.pricePrecision;
    const p = trades[0]?.price || 0;
    if (p >= 1000) return 2;
    if (p >= 1) return 4;
    return 6;
  }, [activeInstrument, trades]);

  const qtyPrecision = useMemo(() => {
    if (activeInstrument?.quantityPrecision !== undefined) return activeInstrument.quantityPrecision;
    return 4;
  }, [activeInstrument]);

  // Replay-scoped base trades (strictly <= replayMaxTimestampMs when Replay is active)
  const replayScopedTrades = useMemo(() => {
    if (isReplayActive && typeof replayMaxTimestampMs === 'number' && Number.isFinite(replayMaxTimestampMs)) {
      return trades.filter((t) => t.timestampMs <= replayMaxTimestampMs);
    }
    return trades;
  }, [trades, isReplayActive, replayMaxTimestampMs]);

  // Filtered trades by Side, Min Size, and Min Dollar Value
  const filteredTrades = useMemo(() => {
    let list = replayScopedTrades.slice(0, limit);
    if (filter !== 'ALL') {
      list = list.filter((t) => t.aggressorSide === filter);
    }
    if (minSize > 0) {
      list = list.filter((t) => t.quantity >= minSize);
    }
    if (minValue > 0) {
      list = list.filter((t) => t.quantity * t.price >= minValue);
    }
    return list;
  }, [replayScopedTrades, filter, limit, minSize, minValue]);

  // Reconstructed Tape Rows (Sweep Aggregation merges <=75ms consecutive same-side fills)
  const tapeRows = useMemo(
    () => aggregateTapeSweeps(filteredTrades, aggregateSweeps, 75),
    [filteredTrades, aggregateSweeps],
  );

  // Speed-of-Tape velocity (trades/sec & vol/sec over 5s rolling window)
  const tapeVelocity = useMemo(() => computeTapeVelocity(replayScopedTrades), [replayScopedTrades]);

  // Max trade/sweep size for proportional bar
  const maxQty = useMemo(() => {
    let m = 0.0001;
    for (const r of tapeRows) {
      if (r.quantity > m) m = r.quantity;
    }
    return m;
  }, [tapeRows]);

  // Volume & Delta metrics (computed from filtered trades)
  const metrics = useMemo(() => {
    let buyVol = 0;
    let sellVol = 0;
    let buyCount = 0;
    let sellCount = 0;

    for (const t of filteredTrades) {
      if (t.aggressorSide === 'BUY') {
        buyVol += t.quantity;
        buyCount++;
      } else if (t.aggressorSide === 'SELL') {
        sellVol += t.quantity;
        sellCount++;
      }
    }

    const totalVol = buyVol + sellVol;
    const delta = buyVol - sellVol;
    const buyPct = totalVol > 0 ? Math.round((buyVol / totalVol) * 100) : 50;
    const sellPct = 100 - buyPct;

    return {
      buyVol,
      sellVol,
      totalVol,
      delta,
      buyPct,
      sellPct,
      buyCount,
      sellCount,
    };
  }, [filteredTrades]);

  const hasActiveFilter = minSize > 0 || minValue > 0 || filter !== 'ALL';

  const clearFilters = useCallback(() => {
    setMinSize(0);
    setMinValue(0);
    setFilter('ALL');
  }, []);

  const themeColors = useMemo(() => {
    if (isDark) {
      return {
        bg: '#131722',
        cardBg: '#1e222d',
        border: '#2a2e39',
        subBorder: '#232733',
        text: '#d1d4dc',
        subText: '#787b86',
        buyColor: '#089981',
        sellColor: '#F23645',
        buyBarBg: 'rgba(8, 153, 129, 0.12)',
        sellBarBg: 'rgba(242, 54, 69, 0.12)',
        rowHover: '#2a2e39',
        chipBg: '#2a2e39',
        chipActiveBg: '#2962FF',
        blockOrderGold: '#F59E0B',
      };
    }
    return {
      bg: '#ffffff',
      cardBg: '#f8f9fa',
      border: '#e0e3eb',
      subBorder: '#ebeef4',
      text: '#131722',
      subText: '#787b86',
      buyColor: '#00897b',
      sellColor: '#e53935',
      buyBarBg: 'rgba(0, 137, 123, 0.10)',
      sellBarBg: 'rgba(229, 57, 53, 0.10)',
      rowHover: '#edf0f5',
      chipBg: '#e0e3eb',
      chipActiveBg: '#2962FF',
      blockOrderGold: '#D97706',
    };
  }, [isDark]);

  if (isCollapsed) {
    // Keep background stream & polling alive without rendering heavy DOM
    return null;
  }

  if (!isSupported) {
    return (
      <div
        data-testid="timesales-unsupported-panel"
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
          Time & Sales Unavailable
        </div>
        <div>
          {isFyersIndex ? (
            <>
              Cash index tickers (<code>{targetSymbol}</code>) are quote-only without executed tape. Switch to{' '}
              <strong>NSE/MCX Futures</strong> or <strong>Stocks</strong> for Quote-Rule Time &amp; Sales.
            </>
          ) : (
            <>
              Live Time &amp; Sales tape is supported for <strong>Binance</strong>,{' '}
              <strong>CoinDCX</strong> &amp; <strong>FYERS</strong> (Stocks / F&amp;O / MCX) instruments.
            </>
          )}
        </div>
        <div style={{ marginTop: 8, fontSize: 12, opacity: 0.8 }}>
          Select <code>BTCUSDT</code> (Binance / CoinDCX), <code>RELIANCE-EQ</code>, or a Futures contract to view live executed trades.
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="timesales-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: themeColors.bg,
        color: themeColors.text,
        userSelect: 'none',
        fontSize: 12,
        fontFamily: 'var(--font-ui)',
        overflow: 'hidden',
      }}
    >
      {/* 1. Header Toolbar */}
      <div
        data-testid="timesales-header"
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
              background: providerBadgeStyle.background,
              color: providerBadgeStyle.color,
              fontWeight: 600,
            }}
          >
            {provider}
          </span>
          <span
            data-testid="timesales-status-badge"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              fontSize: 10,
              color: !isTimeSalesEnabled
                ? '#787B86'
                : unavailableReason
                  ? '#F59E0B'
                  : isConnected
                    ? '#22C55E'
                    : '#F59E0B',
              fontWeight: 600,
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: isReplayActive
                  ? '#F59E0B'
                  : !isTimeSalesEnabled
                    ? '#787B86'
                    : unavailableReason
                      ? '#F59E0B'
                      : isConnected
                        ? '#22C55E'
                        : '#F59E0B',
              }}
            />
            {isReplayActive
              ? 'REPLAY'
              : !isTimeSalesEnabled
                ? 'PAUSED'
                : unavailableReason
                  ? 'UNAVAILABLE'
                  : isConnected
                    ? 'LIVE'
                    : 'SYNCING'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {/* Side Filter Pills (ALL / BUY / SELL) */}
          <div style={{ display: 'flex', background: themeColors.bg, borderRadius: 4, padding: 1, border: `1px solid ${themeColors.border}` }}>
            {(['ALL', 'BUY', 'SELL'] as SideFilter[]).map((f) => (
              <button
                key={f}
                type="button"
                data-testid={`timesales-filter-${f.toLowerCase()}`}
                onClick={() => setFilter(f)}
                style={{
                  background: filter === f ? themeColors.cardBg : 'transparent',
                  border: 'none',
                  color:
                    filter === f
                      ? f === 'BUY'
                        ? themeColors.buyColor
                        : f === 'SELL'
                          ? themeColors.sellColor
                          : themeColors.text
                      : themeColors.subText,
                  fontWeight: 600,
                  fontSize: 10,
                  padding: '2px 5px',
                  borderRadius: 3,
                  cursor: 'pointer',
                }}
              >
                {f}
              </button>
            ))}
          </div>

          {/* Sweep Aggregator Toggle */}
          <button
            type="button"
            data-testid="timesales-sweep-toggle-btn"
            title="Reconstruct & Merge Multi-Fill Market Sweeps (<=75ms same-side)"
            onClick={() => setAggregateSweeps((v) => !v)}
            style={{
              background: aggregateSweeps ? 'rgba(41, 98, 255, 0.16)' : themeColors.bg,
              border: `1px solid ${aggregateSweeps ? '#2962FF' : themeColors.border}`,
              color: aggregateSweeps ? '#2962FF' : themeColors.subText,
              padding: '2px 5px',
              borderRadius: 4,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 3,
              fontSize: 10,
              fontWeight: 600,
            }}
          >
            <Zap size={10} />
            <span>Sweep</span>
          </button>

          {/* Toggle Order Filter Bar Button */}
          <button
            type="button"
            data-testid="timesales-filter-toggle-btn"
            title="Toggle Order Filters"
            onClick={() => setShowFilterBar((v) => !v)}
            style={{
              position: 'relative',
              background: showFilterBar || hasActiveFilter ? 'rgba(41, 98, 255, 0.15)' : themeColors.bg,
              border: `1px solid ${hasActiveFilter ? '#2962FF' : themeColors.border}`,
              color: hasActiveFilter ? '#2962FF' : themeColors.subText,
              padding: '3px 6px',
              borderRadius: 4,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 3,
              fontSize: 11,
            }}
          >
            <Filter size={12} />
            {hasActiveFilter && (
              <span
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: '50%',
                  background: '#2962FF',
                }}
              />
            )}
          </button>

          {/* Limit Dropdown */}
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              data-testid="timesales-limit-trigger"
              onClick={() => setShowLimitMenu((v) => !v)}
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
              <span>{limit}</span>
              <ChevronDown size={11} />
            </button>
            {showLimitMenu && (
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
                  minWidth: 55,
                }}
              >
                {LIMIT_OPTIONS.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    data-testid={`timesales-limit-${opt}`}
                    onClick={() => {
                      setLimit(opt);
                      setShowLimitMenu(false);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      width: '100%',
                      background: 'transparent',
                      border: 'none',
                      color: limit === opt ? themeColors.text : themeColors.subText,
                      fontWeight: 600,
                      padding: '4px 8px',
                      fontSize: 11,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span>{opt}</span>
                    {limit === opt && <Check size={11} />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Resync Button */}
          <button
            type="button"
            data-testid="timesales-resync-btn"
            title="Resync Time & Sales Tape"
            onClick={() => void fetchTrades(true)}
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

      {/* 2. Order Filter Bar (Collapsible / Toggleable) */}
      {showFilterBar && (
        <div
          data-testid="timesales-order-filter-bar"
          style={{
            display: 'flex',
            flexDirection: 'column',
            padding: '8px 10px',
            background: 'var(--bg-panel-elevated)',
            borderBottom: `1px solid ${themeColors.border}`,
            gap: 7,
            fontSize: 11,
          }}
        >
          {/* Row 1: Min Size Filter */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span style={{ fontSize: 10, color: themeColors.subText, fontWeight: 500 }}>Min Size</span>
              <input
                type="number"
                data-testid="timesales-min-size-input"
                min="0"
                step="any"
                value={minSize || ''}
                placeholder="0"
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  setMinSize(Number.isFinite(val) && val >= 0 ? val : 0);
                }}
                style={{
                  width: 52,
                  padding: '2px 5px',
                  fontSize: 11,
                  fontVariantNumeric: 'tabular-nums',
                  background: themeColors.bg,
                  border: `1px solid ${minSize > 0 ? '#2962FF' : themeColors.border}`,
                  color: themeColors.text,
                  borderRadius: 5,
                  outline: 'none',
                  textAlign: 'right',
                }}
              />
            </div>

            {/* Quick Size Chips */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 3, flexWrap: 'wrap' }}>
              {SIZE_PRESETS.map((preset) => (
                <button
                  key={`size-chip-${preset}`}
                  type="button"
                  data-testid={`timesales-size-chip-${preset}`}
                  onClick={() => setMinSize(preset)}
                  style={{
                    background: minSize === preset ? 'rgba(41, 98, 255, 0.16)' : 'transparent',
                    color: minSize === preset ? '#60a5fa' : themeColors.subText,
                    border: `1px solid ${minSize === preset ? 'rgba(41, 98, 255, 0.45)' : themeColors.border}`,
                    borderRadius: 5,
                    padding: '2px 6px',
                    fontSize: 10,
                    fontWeight: minSize === preset ? 600 : 500,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {preset === 0 ? 'All' : `${preset}+`}
                </button>
              ))}
            </div>
          </div>

          {/* Row 2: Min USD Value Filter & Status Counter */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 3, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 10, color: themeColors.subText, fontWeight: 500, marginRight: 2 }}>Value</span>
              {VALUE_PRESETS.map((val) => (
                <button
                  key={`val-chip-${val}`}
                  type="button"
                  data-testid={`timesales-val-chip-${val}`}
                  onClick={() => setMinValue(val)}
                  style={{
                    background: minValue === val ? 'rgba(41, 98, 255, 0.16)' : 'transparent',
                    color: minValue === val ? '#60a5fa' : themeColors.subText,
                    border: `1px solid ${minValue === val ? 'rgba(41, 98, 255, 0.45)' : themeColors.border}`,
                    borderRadius: 5,
                    padding: '2px 6px',
                    fontSize: 10,
                    fontWeight: minValue === val ? 600 : 500,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {val === 0 ? 'Any $' : `$${val >= 1000 ? `${val / 1000}k` : val}+`}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {/* Speed-of-Tape Velocity Pill */}
              <span
                data-testid="timesales-speed-meter"
                title="Speed of Tape (Trades/sec · Vol/sec over 5s window)"
                style={{
                  fontSize: 10,
                  color: tapeVelocity.tradesPerSec >= 3 ? '#089981' : themeColors.subText,
                  fontWeight: 500,
                  fontVariantNumeric: 'tabular-nums',
                  padding: '2px 6px',
                  borderRadius: 5,
                  background: themeColors.bg,
                  border: `1px solid ${themeColors.border}`,
                  whiteSpace: 'nowrap',
                }}
              >
                {safeToFixed(tapeVelocity.tradesPerSec, 1, '0.0')}/s · {safeToFixed(tapeVelocity.volumePerSec, 1, '0.0')}v/s
              </span>

              {/* Match Counter */}
              <span
                data-testid="timesales-filter-count"
                style={{
                  fontSize: 10,
                  color: hasActiveFilter ? '#60a5fa' : themeColors.subText,
                  fontWeight: 500,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {filteredTrades.length}/{trades.length}
              </span>

              {/* Reset/Clear Button */}
              {hasActiveFilter && (
                <button
                  type="button"
                  data-testid="timesales-clear-filters-btn"
                  title="Clear all filters"
                  onClick={clearFilters}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: themeColors.sellColor,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    padding: 0,
                    fontSize: 10,
                    gap: 1,
                  }}
                >
                  <X size={11} />
                  <span>Clear</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 3. Table Header */}
      <div
        data-testid="timesales-table-header"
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
        <span>Time</span>
        <span style={{ textAlign: 'center' }}>Price</span>
        <span style={{ textAlign: 'right' }}>Size</span>
      </div>

      {/* 4. Trades List (Scrollable) */}
      <div
        data-testid="timesales-list"
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          overflowY: 'auto',
          minHeight: 0,
        }}
      >
        {tapeRows.length === 0 ? (
          unavailableReason && trades.length === 0 ? (
            <div
              data-testid="timesales-unavailable-notice"
              style={{
                margin: '12px 10px',
                padding: '10px 12px',
                borderRadius: 6,
                background: isDark ? 'rgba(245, 158, 11, 0.08)' : 'rgba(245, 158, 11, 0.10)',
                border: '1px solid rgba(245, 158, 11, 0.30)',
                color: themeColors.text,
                fontSize: 11,
                lineHeight: '1.5',
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <div style={{ color: '#F59E0B', fontWeight: 600 }}>
                {provider === 'FYERS' ? 'FYERS Live Tape Requires Login' : 'Time & Sales Unavailable'}
              </div>
              <div style={{ color: themeColors.subText }}>{unavailableReason}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {provider === 'FYERS' && (
                  <button
                    type="button"
                    data-testid="timesales-fyers-auth-btn"
                    onClick={() => useAppStore.getState().setFyersSettingsModalOpen(true)}
                    style={{
                      background: '#10B981',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: 4,
                      padding: '4px 10px',
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Connect FYERS API
                  </button>
                )}
                <button
                  type="button"
                  data-testid="timesales-retry-btn"
                  onClick={() => void fetchTrades(true)}
                  style={{
                    background: themeColors.cardBg,
                    color: themeColors.text,
                    border: `1px solid ${themeColors.border}`,
                    borderRadius: 4,
                    padding: '4px 8px',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Retry
                </button>
              </div>
            </div>
          ) : (
            <div
              data-testid="timesales-empty-filter-notice"
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                height: 120,
                color: themeColors.subText,
                fontSize: 11,
                gap: 4,
              }}
            >
              <span>No trades matching order filter.</span>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={clearFilters}
                  style={{
                    background: 'transparent',
                    border: `1px solid ${themeColors.border}`,
                    color: '#2962FF',
                    borderRadius: 3,
                    padding: '2px 8px',
                    fontSize: 10,
                    cursor: 'pointer',
                    marginTop: 4,
                  }}
                >
                  Reset Order Filter
                </button>
              )}
            </div>
          )
        ) : (
          tapeRows.map((t, idx) => {
            const isBuy = t.aggressorSide === 'BUY';
            const isSell = t.aggressorSide === 'SELL';
            const priceColor = isBuy ? themeColors.buyColor : isSell ? themeColors.sellColor : themeColors.subText;
            const barBg = isBuy ? themeColors.buyBarBg : isSell ? themeColors.sellBarBg : 'transparent';
            const barWidthPct = Math.min(100, Math.round((t.quantity / maxQty) * 100));

            // Highlight large whale / block orders (e.g. >= 1 BTC or >= $25k)
            const isBlockOrder = t.isBlockOrder;

            return (
              <div
                key={t.rowKey}
                data-testid={`timesales-row-${idx}`}
                style={{
                  position: 'relative',
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr 1fr',
                  padding: '3px 12px',
                  fontSize: 11,
                  fontVariantNumeric: 'tabular-nums',
                  lineHeight: '16px',
                  alignItems: 'center',
                  background: t.isSweep
                    ? isBuy
                      ? 'rgba(16, 185, 129, 0.10)'
                      : 'rgba(244, 63, 94, 0.10)'
                    : isBlockOrder
                      ? isDark
                        ? 'rgba(245, 158, 11, 0.06)'
                        : 'rgba(217, 119, 6, 0.06)'
                      : undefined,
                }}
              >
                {/* Horizontal Volume Bar */}
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    bottom: 0,
                    right: 0,
                    width: `${barWidthPct}%`,
                    background: barBg,
                    pointerEvents: 'none',
                  }}
                />
                <span style={{ color: themeColors.subText, fontSize: 10, zIndex: 1, display: 'flex', alignItems: 'center', gap: 3 }}>
                  {formatTradeTime(t.timestampMs)}
                  {isBlockOrder && (
                    <span title="Block / Whale Order" style={{ display: 'inline-flex' }}>
                      <Zap size={9} style={{ color: themeColors.blockOrderGold }} />
                    </span>
                  )}
                  {t.isSweep && (
                    <span
                      data-testid="timesales-sweep-badge"
                      title={`Reconstructed Sweep (${t.fillCount} fills)`}
                      style={{
                        fontSize: 8.5,
                        padding: '0 3px',
                        borderRadius: 2,
                        background: isBuy ? 'rgba(16, 185, 129, 0.22)' : 'rgba(244, 63, 94, 0.22)',
                        color: isBuy ? themeColors.buyColor : themeColors.sellColor,
                        fontWeight: 600,
                      }}
                    >
                      ×{t.fillCount}
                    </span>
                  )}
                </span>
                <span
                  style={{
                    textAlign: 'center',
                    color: priceColor,
                    fontWeight: 600,
                    zIndex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 2,
                  }}
                >
                  {isBuy && <ArrowUp size={10} style={{ opacity: 0.8 }} />}
                  {isSell && <ArrowDown size={10} style={{ opacity: 0.8 }} />}
                  {safeToFixed(t.price, pricePrecision)}
                </span>
                <span
                  style={{
                    textAlign: 'right',
                    color: isBlockOrder ? themeColors.blockOrderGold : themeColors.text,
                    zIndex: 1,
                    fontWeight: 600,
                  }}
                >
                  {safeToFixed(t.quantity, qtyPrecision)}
                </span>
              </div>
            );
          })
        )}
      </div>

      {/* 5. Bottom Total Summary Card ("niche se total aaye") */}
      <div
        data-testid="timesales-bottom-total"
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
          {/* Total Buy Volume Card */}
          <div
            data-testid="timesales-total-buy-card"
            style={{
              display: 'flex',
              flexDirection: 'column',
              padding: '6px 8px',
              borderRadius: 4,
              background: themeColors.buyBarBg,
              border: '1px solid rgba(8, 153, 129, 0.25)',
            }}
          >
            <span style={{ fontSize: 10, color: themeColors.subText, fontWeight: 600 }}>
              Buy Vol ({metrics.buyCount})
            </span>
            <span style={{ fontSize: 13, fontWeight: 600, color: themeColors.buyColor }}>
              {safeToFixed(metrics.buyVol, qtyPrecision, '0')}
            </span>
          </div>

          {/* Total Sell Volume Card */}
          <div
            data-testid="timesales-total-sell-card"
            style={{
              display: 'flex',
              flexDirection: 'column',
              padding: '6px 8px',
              borderRadius: 4,
              background: themeColors.sellBarBg,
              border: '1px solid rgba(242, 54, 69, 0.25)',
              alignItems: 'flex-end',
            }}
          >
            <span style={{ fontSize: 10, color: themeColors.subText, fontWeight: 600 }}>
              Sell Vol ({metrics.sellCount})
            </span>
            <span style={{ fontSize: 13, fontWeight: 600, color: themeColors.sellColor }}>
              {safeToFixed(metrics.sellVol, qtyPrecision, '0')}
            </span>
          </div>
        </div>

        {/* Delta & Combined Volume */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
            <span style={{ color: themeColors.subText, fontSize: 10 }}>Tape Delta:</span>
            <strong style={{ color: metrics.delta >= 0 ? themeColors.buyColor : themeColors.sellColor }}>
              {metrics.delta >= 0 ? `+${safeToFixed(metrics.delta, qtyPrecision, '0')}` : safeToFixed(metrics.delta, qtyPrecision, '0')}
            </strong>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
            <span style={{ color: themeColors.subText, fontSize: 10 }}>Total Vol:</span>
            <strong style={{ color: themeColors.text }}>{safeToFixed(metrics.totalVol, qtyPrecision, '0')}</strong>
          </div>
        </div>
      </div>

      {/* 6. Imbalance Meter */}
      <div
        data-testid="timesales-imbalance-meter"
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
          <span style={{ color: themeColors.buyColor, fontWeight: 600 }}>{metrics.buyPct}% Buys</span>
          <span style={{ color: themeColors.sellColor, fontWeight: 600 }}>{metrics.sellPct}% Sells</span>
        </div>
        <div
          style={{
            height: 4,
            width: '100%',
            borderRadius: 2,
            background: themeColors.sellColor,
            overflow: 'hidden',
            display: 'flex',
          }}
        >
          <div
            style={{
              width: `${metrics.buyPct}%`,
              height: '100%',
              background: themeColors.buyColor,
              transition: 'width 0.2s ease',
            }}
          />
        </div>
      </div>
    </div>
  );
};
