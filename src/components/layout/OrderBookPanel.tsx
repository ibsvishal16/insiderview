import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Radio, Check, ChevronDown, Crosshair, Layers, RotateCcw } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { liveMarketBus } from '../../services/live-market-bus';
import { computeReplayCutoffTimestampMs } from '../../utils/timeframe';
import { useAppStore } from '../../store/useAppStore';
import type { OrderBookSnapshotView, TimeSalesTradeRecord } from '../../types/market';
import { OrderBookRow, type OrderBookRowProps } from './OrderBookRow';
import { formatOrderBookNumber } from '../../utils/orderBookFormatCache';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
import {
  aggregateOrderBookSnapshot,
  computeDomAggregationOptions,
  quantizeDomPrice,
  updateIcebergLevelOnTrade,
  updateIcebergLevelsOnDepth,
  type IcebergLevelState,
  type TradedPriceBucket,
} from '../../utils/orderflowDom';
import {
  useOrderBookVirtualization,
  ORDERBOOK_ROW_HEIGHT,
  ORDERBOOK_SPREAD_HEIGHT,
  ORDERBOOK_OVERSCAN,
} from './useOrderBookVirtualization';
import {
  getProviderBadgeStyle,
  matchesOrderflowTarget,
  normalizeOrderflowProvider,
} from '../../utils/orderflowTarget';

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
const EMPTY_REPLAY_CANDLES: readonly import('../../types/market').CanonicalCandle[] = [];

const OrderBookPanelComponent: React.FC<OrderBookPanelProps> = ({ isCollapsed = false }) => {
  if (typeof window !== 'undefined' && (window as any).__componentRenderCounts) {
    (window as any).__componentRenderCounts.orderBookPanel =
      ((window as any).__componentRenderCounts.orderBookPanel || 0) + 1;
  }

  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const instruments = useAppStore((s) => s.instruments);
  const activeInstrument = useMemo(
    () => instruments.find((i) => i.id === selectedInstrumentId) || null,
    [instruments, selectedInstrumentId],
  );
  const appTheme = useAppStore((s) => s.appTheme);
  const isOrderBookEnabled = useAppStore((s) => s.isOrderBookEnabled);
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const replayCandles = useAppStore((s) => (s.isReplayActive ? s.candles : EMPTY_REPLAY_CANDLES));
  const connectionState = useAppStore((s) => s.connectionState);
  const isDark = appTheme !== 'light';

  const replayMaxTimestampMs = useMemo(
    () => computeReplayCutoffTimestampMs(replayCandles, isReplayActive),
    [isReplayActive, replayCandles],
  );
  const [depth, setDepth] = useState<number>(50);
  const [aggregationStep, setAggregationStep] = useState<number>(0);
  const [orderbook, setOrderbook] = useState<OrderBookSnapshotView | null>(null);
  const [isResyncing, setIsResyncing] = useState<boolean>(false);
  const [showDepthMenu, setShowDepthMenu] = useState<boolean>(false);
  const [showAggMenu, setShowAggMenu] = useState<boolean>(false);
  const [showProColumns, setShowProColumns] = useState<boolean>(true);
  const [tradedVolVersion, setTradedVolVersion] = useState<number>(0);
  const [pullStackVersion, setPullStackVersion] = useState<number>(0);

  // ATAS Smart Scalper state & paper trading integration
  const paperOrders = useAppStore((s) => s.paperOrders);
  const paperPositions = useAppStore((s) => s.paperPositions);
  const paperDefaultQty = useAppStore((s) => s.paperDefaultQty);
  const placePaperOrder = useAppStore((s) => s.placePaperOrder);
  const cancelPaperOrder = useAppStore((s) => s.cancelPaperOrder);
  const closePaperPosition = useAppStore((s) => s.closePaperPosition);

  const [orderQty, setOrderQty] = useState<string>(() => String(paperDefaultQty || 0.1));
  const [slTicks, setSlTicks] = useState<number>(10);
  const [tpTicks, setTpTicks] = useState<number>(20);
  const [isBracketEnabled, setIsBracketEnabled] = useState<boolean>(true);

  const ladderRef = useRef<HTMLDivElement | null>(null);
  const spreadRef = useRef<HTMLDivElement | null>(null);
  const isCenteredRef = useRef<boolean>(false);
  const lastWsEventMsRef = useRef<number>(0);
  const lastSequenceRef = useRef<number>(0);
  const pendingUpdateRef = useRef<OrderBookSnapshotView | null>(null);
  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafCommitRef = useRef<number | null>(null);
  const fetchSeqRef = useRef<number>(0);
  const baselineLevelsRef = useRef<Map<string, number>>(new Map());
  const tradedVolumeRef = useRef<Map<number, TradedPriceBucket>>(new Map());
  const icebergLevelsRef = useRef<Map<number, IcebergLevelState>>(new Map());
  const orderbookRef = useRef<OrderBookSnapshotView | null>(null);
  orderbookRef.current = orderbook;
  const tradeFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aggStepRef = useRef<number>(0);
  const tickSizeRef = useRef<number>(0.01);

  useEffect(() => {
    isCenteredRef.current = false;
    lastWsEventMsRef.current = 0;
    lastSequenceRef.current = 0;
    pendingUpdateRef.current = null;
    setAggregationStep(0);
    baselineLevelsRef.current.clear();
    tradedVolumeRef.current.clear();
    icebergLevelsRef.current.clear();
    setPullStackVersion((v) => v + 1);
    setTradedVolVersion((v) => v + 1);
    if (throttleTimerRef.current) {
      clearTimeout(throttleTimerRef.current);
      throttleTimerRef.current = null;
    }
    if (rafCommitRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafCommitRef.current);
      rafCommitRef.current = null;
    }
    if (tradeFlushTimerRef.current) {
      clearTimeout(tradeFlushTimerRef.current);
      tradeFlushTimerRef.current = null;
    }
  }, [selectedInstrumentId, depth]);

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

  // Clear stale order book snapshot when switching to a different instrument
  useEffect(() => {
    setOrderbook(null);
  }, [targetId]);

  // 1. Fetch Order Book snapshot
  const fetchBook = useCallback(
    async (forceRefresh = false) => {
      if (!isSupported || (isReplayActive && !forceRefresh)) return;
      const seq = ++fetchSeqRef.current;
      try {
        if (forceRefresh) setIsResyncing(true);
        const data = await backendClient.fetchOrderBook({
          instrumentId: targetId,
          symbol: targetSymbol,
          depth,
          aggregationStep,
          forceRefresh,
        });
        if (seq !== fetchSeqRef.current) return;
        if (data) {
          if (data.status === 'UNAVAILABLE') {
            setOrderbook((prev) =>
              prev && prev.instrumentId === data.instrumentId && prev.status === 'SYNCHRONIZED'
                ? prev
                : data
            );
          } else {
            // If live WS streaming has been active and this is not a manual force-refresh,
            // ignore background polling to prevent overwriting live feed or stale watchdog state
            if (!forceRefresh && lastWsEventMsRef.current > 0) {
              return;
            }
            setOrderbook(data);
          }
        }
      } catch (err) {
        console.warn('[OrderBookPanel] Failed to fetch order book:', err);
      } finally {
        setIsResyncing(false);
      }
    },
    [targetId, targetSymbol, depth, aggregationStep, isSupported, isReplayActive]
  );

  // 2. Initial load & restore live DOM upon exiting Replay
  useEffect(() => {
    if (isOrderBookEnabled && !isReplayActive) {
      void fetchBook(false);
    }
  }, [fetchBook, isOrderBookEnabled, isReplayActive]);

  // 2a. Explicit consumer lease lifecycle for OrderBook panel
  useEffect(() => {
    if (!isOrderBookEnabled || !isSupported || isReplayActive) return;
    if (typeof window === 'undefined' || !window.insiderview?.stream?.subscribe) return;
    const ownerId = 'panel:orderbook';
    void backendClient
      .subscribeStream?.({
        instrumentId: targetId,
        symbol: targetSymbol,
        timeframe: '1m',
        exclusiveView: false,
        autoBackfill: false,
        ownerId,
        streamType: 'DEPTH',
        reason: 'orderbook_panel',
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
  }, [isOrderBookEnabled, isSupported, isReplayActive, targetId, targetSymbol, connectionState]);

  useEffect(() => {
    if (!isSupported || !isOrderBookEnabled || isReplayActive || typeof window === 'undefined') return;
    const handleOnline = () => {
      if (orderbookRef.current?.status === 'STALE') {
        void fetchBook(true);
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [fetchBook, isSupported, isOrderBookEnabled, isReplayActive]);

  // 2b. Synchronize DOM Order Book midpoint to active replay bar when Chart Replay is active
  useEffect(() => {
    if (!isReplayActive || !isSupported || !isOrderBookEnabled || replayMaxTimestampMs === null) {
      return;
    }
    const cutClose = replayCandles[replayCandles.length - 1]?.close ?? 0;
    setOrderbook((prev) => ({
      instrumentId: targetId,
      symbol: targetSymbol,
      provider: provider === 'FYERS' ? 'FYERS' : provider === 'COINDCX' ? 'COINDCX' : 'BINANCE',
      productType: activeInstrument?.productType || 'SPOT',
      tickSize: activeInstrument?.pipSize || 0.01,
      status: 'SYNCHRONIZED',
      statusReason: 'Historical L2 Replay',
      sequence: 0,
      exchangeTimestampMs: replayMaxTimestampMs,
      updatedAtMs: replayMaxTimestampMs,
      requestedDepth: depth,
      supportedMaxDepth: 1000,
      aggregationStep: 0,
      rawBidCount: 0,
      rawAskCount: 0,
      bestBid: cutClose,
      bestAsk: cutClose,
      spread: 0,
      spreadPct: 0,
      midpoint: cutClose || prev?.midpoint || 0,
      totalBidQty: 0,
      totalAskQty: 0,
      bids: [],
      asks: [],
      metrics: { snapshotCount: 0, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
    }));
  }, [
    isReplayActive,
    isSupported,
    isOrderBookEnabled,
    replayMaxTimestampMs,
    targetId,
    targetSymbol,
    depth,
    provider,
    activeInstrument?.productType,
    activeInstrument?.pipSize,
    replayCandles,
  ]);

  // 3. Live WebSocket streaming via window.insiderview.stream.onEvent (throttled to 100ms, paused in Replay)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.insiderview?.stream?.onEvent) return;
    if (!isOrderBookEnabled || isReplayActive) return;
    let disposed = false;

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
            const incomingSeq = typeof payload.sequence === 'number' ? payload.sequence : undefined;
            const seqDrop =
              typeof incomingSeq === 'number' && lastSequenceRef.current > 0
                ? lastSequenceRef.current - incomingSeq
                : 0;
            // Reject small out-of-order jitter within the same sequence epoch, while allowing mirror-failover epoch resets (>= 1,000,000 drop)
            if (seqDrop > 0 && seqDrop < 1_000_000 && payload.status !== 'STALE') {
              if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
                (window as any).__orderBookPipelineCounters.eventsRejectedValidation++;
              }
              return;
            }
            if (typeof incomingSeq === 'number' && (incomingSeq > lastSequenceRef.current || seqDrop >= 1_000_000)) {
              lastSequenceRef.current = incomingSeq;
            }

            lastWsEventMsRef.current = Date.now();
            pendingUpdateRef.current = payload;
            liveMarketBus.publishOrderBook(payload);
            rendererFrameCapController.recordEventReceived('orderbook');

            if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
              const counters = (window as any).__orderBookPipelineCounters;
              counters.eventsHandlerProcessed++;
              counters.eventsBufferWritten++; // Internal code invariant
              if (throttleTimerRef.current || rafCommitRef.current !== null) {
                counters.eventsBufferCoalesced++;
              }
            }

            if (!throttleTimerRef.current && rafCommitRef.current === null) {
              if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
                (window as any).__orderBookPipelineCounters.uiRenderBatchesScheduled++;
              }
              throttleTimerRef.current = setTimeout(() => {
                throttleTimerRef.current = null;
                if (disposed) return;
                const commit = () => {
                  rafCommitRef.current = null;
                  if (disposed) return;
                  const nextSnap = pendingUpdateRef.current;
                  pendingUpdateRef.current = null;
                  if (nextSnap) {
                    setOrderbook(nextSnap);
                  }
                };
                const isHidden = typeof document !== 'undefined' && document.hidden;
                if (!isHidden && typeof requestAnimationFrame === 'function') {
                  rafCommitRef.current = requestAnimationFrame(commit);
                } else {
                  commit();
                }
              }, 84);
            }
          } else {
            if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
              (window as any).__orderBookPipelineCounters.eventsRejectedValidation++;
            }
          }
        } else if (event.type === 'live_trade_update' && event.payload) {
          const trade = event.payload as unknown as TimeSalesTradeRecord;
          if (
            Number.isFinite(trade.price) &&
            Number.isFinite(trade.quantity) &&
            trade.quantity > 0 &&
            matchesOrderflowTarget(
              {
                instrumentId: trade.instrumentId,
                symbol: trade.symbol,
                provider: trade.provider,
                productType: trade.productType,
              },
              {
                instrumentId: targetId,
                symbol: targetSymbol,
                provider,
                productType: activeInstrument?.productType,
              },
            )
          ) {
            const step = aggStepRef.current > 0 ? aggStepRef.current : (tickSizeRef.current || 0.01);
            const bucketPrice = quantizeDomPrice(trade.price, step, 'nearest');
            const prevBucket = tradedVolumeRef.current.get(bucketPrice) || {
              buyVolume: 0,
              sellVolume: 0,
              totalVolume: 0,
              tradeCount: 0,
            };
            if (trade.aggressorSide === 'BUY') {
              prevBucket.buyVolume += trade.quantity;
            } else if (trade.aggressorSide === 'SELL') {
              prevBucket.sellVolume += trade.quantity;
            }
            prevBucket.totalVolume += trade.quantity;
            prevBucket.tradeCount += 1;
            tradedVolumeRef.current.set(bucketPrice, prevBucket);
            if (tradedVolumeRef.current.size > 1500) {
              const firstKey = tradedVolumeRef.current.keys().next().value;
              if (firstKey !== undefined) {
                tradedVolumeRef.current.delete(firstKey);
              }
            }
            // Track live Iceberg absorption/reloads against visible resting book quantity
            const curBook = orderbookRef.current;
            let visibleQty = 0;
            if (curBook) {
              const targetLvl =
                trade.aggressorSide === 'BUY'
                  ? curBook.asks.find((a) => quantizeDomPrice(a.price, step, 'nearest') === bucketPrice)
                  : curBook.bids.find((b) => quantizeDomPrice(b.price, step, 'nearest') === bucketPrice);
              visibleQty = targetLvl?.quantity ?? 0;
            }
            updateIcebergLevelOnTrade(icebergLevelsRef.current, {
              price: bucketPrice,
              tradeQty: trade.quantity,
              visibleQty,
              aggressorSide: trade.aggressorSide,
              nowMs: trade.timestampMs || Date.now(),
            });
            if (!tradeFlushTimerRef.current) {
              tradeFlushTimerRef.current = setTimeout(() => {
                tradeFlushTimerRef.current = null;
                setTradedVolVersion((v) => v + 1);
              }, 100);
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
      disposed = true;
      pendingUpdateRef.current = null;
      unsubscribe();
      if (throttleTimerRef.current) {
        if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
          (window as any).__orderBookPipelineCounters.eventsHandlerCancelled++;
        }
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      if (rafCommitRef.current !== null && typeof cancelAnimationFrame === 'function') {
        if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
          (window as any).__orderBookPipelineCounters.eventsHandlerCancelled++;
        }
        cancelAnimationFrame(rafCommitRef.current);
        rafCommitRef.current = null;
      }
      if (tradeFlushTimerRef.current) {
        clearTimeout(tradeFlushTimerRef.current);
        tradeFlushTimerRef.current = null;
      }
    };
  }, [targetId, targetSymbol, provider, activeInstrument?.productType, isOrderBookEnabled, isReplayActive]);

  // Track React render commits of orderbook
  useEffect(() => {
    if (typeof window !== 'undefined' && (window as any).__orderBookPipelineCounters) {
      (window as any).__orderBookPipelineCounters.uiRenderCommitsCompleted++;
    }
  }, [orderbook]);

  // 4. Smart polling fallback (only polls when WS has not streamed or on force refresh, paused in Replay)
  useEffect(() => {
    if (!isSupported || !isOrderBookEnabled || isReplayActive) return;
    const intervalMs = isCollapsed ? 3000 : 1500;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      // If live WS is streaming or has streamed, skip background polling to prevent stomping live feed / watchdog
      if (lastWsEventMsRef.current > 0) {
        return;
      }
      void fetchBook(false);
    }, intervalMs);

    return () => clearInterval(timer);
  }, [fetchBook, isSupported, isCollapsed, isOrderBookEnabled, isReplayActive]);

  // 5. Client-side feed inactivity watchdog (transitions to STALE after 3.0s without valid updates; disabled in Replay)
  useEffect(() => {
    if (!isSupported || !isOrderBookEnabled || isReplayActive) return;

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
  }, [isSupported, isOrderBookEnabled, isReplayActive, orderbook?.status, targetId, targetSymbol]);

  aggStepRef.current = aggregationStep;
  tickSizeRef.current = orderbook?.tickSize || activeInstrument?.pipSize || 0.01;

  const displayOrderbook = useMemo(() => {
    if (!orderbook) return null;
    if (aggregationStep <= 0 || Math.abs((orderbook.aggregationStep || 0) - aggregationStep) < 1e-12) {
      return orderbook;
    }
    return aggregateOrderBookSnapshot(orderbook, aggregationStep);
  }, [orderbook, aggregationStep]);

  // Seed & maintain Pulling/Stacking resting baselines per (side:price)
  useEffect(() => {
    if (!displayOrderbook) return;
    const base = baselineLevelsRef.current;
    for (const b of displayOrderbook.bids) {
      const k = `bid:${b.price}`;
      if (!base.has(k)) {
        base.set(k, b.quantity);
      }
    }
    for (const a of displayOrderbook.asks) {
      const k = `ask:${a.price}`;
      if (!base.has(k)) {
        base.set(k, a.quantity);
      }
    }
    if (base.size > 1500) {
      const excess = base.size - 1000;
      let removed = 0;
      for (const key of base.keys()) {
        base.delete(key);
        removed++;
        if (removed >= excess) break;
      }
    }
    const nowMs = Date.now();
    updateIcebergLevelsOnDepth(icebergLevelsRef.current, displayOrderbook.bids, nowMs);
    updateIcebergLevelsOnDepth(icebergLevelsRef.current, displayOrderbook.asks, nowMs);
  }, [displayOrderbook]);

  const handleSelectAggregation = useCallback((nextStep: number) => {
    setAggregationStep(nextStep);
    setShowAggMenu(false);
    baselineLevelsRef.current.clear();
    tradedVolumeRef.current.clear();
    icebergLevelsRef.current.clear();
    setPullStackVersion((v) => v + 1);
    setTradedVolVersion((v) => v + 1);
  }, []);

  const handleResetPullStack = useCallback(() => {
    baselineLevelsRef.current.clear();
    icebergLevelsRef.current.clear();
    if (displayOrderbook) {
      for (const b of displayOrderbook.bids) {
        baselineLevelsRef.current.set(`bid:${b.price}`, b.quantity);
      }
      for (const a of displayOrderbook.asks) {
        baselineLevelsRef.current.set(`ask:${a.price}`, a.quantity);
      }
    }
    setPullStackVersion((v) => v + 1);
  }, [displayOrderbook]);

  const handleResetTradedVolume = useCallback(() => {
    tradedVolumeRef.current.clear();
    setTradedVolVersion((v) => v + 1);
  }, []);

  const aggOptions = useMemo(
    () =>
      computeDomAggregationOptions(
        orderbook?.tickSize ?? activeInstrument?.pipSize,
        displayOrderbook?.midpoint ?? orderbook?.bestBid,
      ),
    [orderbook?.tickSize, activeInstrument?.pipSize, displayOrderbook?.midpoint, orderbook?.bestBid],
  );

  // Calculations for depth bar background widths
  const maxTotalQty = useMemo(() => {
    if (!displayOrderbook) return 1;
    let maxQty = 0.0001;
    for (const b of displayOrderbook.bids.slice(0, depth)) {
      if (b.total > maxQty) maxQty = b.total;
    }
    for (const a of displayOrderbook.asks.slice(0, depth)) {
      if (a.total > maxQty) maxQty = a.total;
    }
    return maxQty;
  }, [displayOrderbook, depth]);

  const imbalance = useMemo(() => {
    if (!displayOrderbook) return { bidPct: 50, askPct: 50 };
    const totalBids = displayOrderbook.totalBidQty || 0;
    const totalAsks = displayOrderbook.totalAskQty || 0;
    const sum = totalBids + totalAsks;
    if (sum <= 0) return { bidPct: 50, askPct: 50 };
    const bidPct = Math.round((totalBids / sum) * 100);
    return { bidPct, askPct: 100 - bidPct };
  }, [displayOrderbook]);

  const pricePrecision = useMemo(() => {
    if (aggregationStep > 0) {
      const decs = String(aggregationStep).includes('.')
        ? Math.min(8, String(aggregationStep).split('.')[1]?.length || 0)
        : 0;
      if (activeInstrument?.pricePrecision !== undefined) {
        return Math.max(decs, Math.min(activeInstrument.pricePrecision, decs + 2));
      }
      return decs;
    }
    if (activeInstrument?.pricePrecision !== undefined) return activeInstrument.pricePrecision;
    const p = displayOrderbook?.bestBid || 0;
    if (p >= 1000) return 2;
    if (p >= 1) return 4;
    return 6;
  }, [activeInstrument, displayOrderbook, aggregationStep]);

  const qtyPrecision = useMemo(() => {
    if (activeInstrument?.quantityPrecision !== undefined) return activeInstrument.quantityPrecision;
    return 4;
  }, [activeInstrument]);

  // Maximum visible rows rendered in DOM to keep 60fps, prevent Chromium OOM, and avoid black screens
  const MAX_DOM_VISIBLE_LEVELS = 60;

  // Display asks sorted descending (highest at top, lowest/best ask at bottom just above spread)
  const displayAsks = useMemo(() => {
    if (!displayOrderbook?.asks) return [];
    const sliced = displayOrderbook.asks.slice(0, Math.min(depth, MAX_DOM_VISIBLE_LEVELS));
    // Sort asks descending so best ask sits right next to the spread
    return [...sliced].sort((a, b) => b.price - a.price);
  }, [displayOrderbook, depth]);

  // Display bids sorted descending (best bid at top just below spread)
  const displayBids = useMemo(() => {
    if (!displayOrderbook?.bids) return [];
    return displayOrderbook.bids.slice(0, Math.min(depth, MAX_DOM_VISIBLE_LEVELS));
  }, [displayOrderbook, depth]);

  void pullStackVersion;
  const maxTradedVolume = useMemo(() => {
    let maxV = 0.0001;
    for (const v of tradedVolumeRef.current.values()) {
      if (v.totalVolume > maxV) maxV = v.totalVolume;
    }
    return maxV;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tradedVolVersion, displayAsks, displayBids]);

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

  const handleCenterDOM = useCallback(() => {
    if (spreadRef.current && ladderRef.current) {
      const spreadTop = spreadRef.current.offsetTop || (displayAsks.length * ORDERBOOK_ROW_HEIGHT);
      const ladderHeight = ladderRef.current.clientHeight || 500;
      const targetScroll = Math.max(0, spreadTop - ladderHeight / 2 + 16);
      ladderRef.current.scrollTop = targetScroll;
      virtualWindow.setScrollPosition(targetScroll);
    }
  }, [displayAsks.length, virtualWindow]);

  const activePosition = useMemo(() => {
    return (
      paperPositions.find(
        (p) =>
          p.instrumentId === targetId ||
          p.symbol === targetSymbol ||
          p.symbol?.toUpperCase() === targetSymbol?.toUpperCase()
      ) || null
    );
  }, [paperPositions, targetId, targetSymbol]);

  const activeWorkingOrders = useMemo(() => {
    return paperOrders.filter(
      (o) =>
        o.status === 'OPEN' &&
        (o.instrumentId === targetId ||
          o.symbol === targetSymbol ||
          o.symbol?.toUpperCase() === targetSymbol?.toUpperCase())
    );
  }, [paperOrders, targetId, targetSymbol]);

  const positionPnl = useMemo(() => {
    if (!activePosition) return null;
    const currentPrice =
      orderbook?.midpoint ||
      (activePosition.side === 'BUY' ? orderbook?.bestBid : orderbook?.bestAsk) ||
      activePosition.entryPrice;
    const diff =
      activePosition.side === 'BUY'
        ? currentPrice - activePosition.entryPrice
        : activePosition.entryPrice - currentPrice;
    const pnlUsd = diff * activePosition.qty * (activePosition.multiplier || 1);
    const pnlPct = activePosition.entryPrice > 0 ? (diff / activePosition.entryPrice) * 100 : 0;
    return { pnlUsd, pnlPct, currentPrice };
  }, [activePosition, orderbook]);

  const getWorkingOrderForPrice = useCallback(
    (price: number) => {
      const pipSize = activeInstrument?.pipSize || (targetSymbol.includes('BTC') ? 0.5 : 0.01);
      return (
        activeWorkingOrders.find(
          (o) => Math.abs(o.price - price) <= pipSize * 0.51
        ) || null
      );
    },
    [activeWorkingOrders, activeInstrument, targetSymbol]
  );

  const handleRowClick = useCallback(
    (price: number, side: 'bid' | 'ask') => {
      const orderSide = side === 'bid' ? 'BUY' : 'SELL';
      const pipSize = activeInstrument?.pipSize || (targetSymbol.includes('BTC') ? 0.5 : 0.01);
      const parsedQty = Math.max(0.001, parseFloat(orderQty) || 0.1);

      let stopLoss: number | null = null;
      let takeProfit: number | null = null;

      if (isBracketEnabled && slTicks > 0) {
        stopLoss = orderSide === 'BUY' ? price - slTicks * pipSize : price + slTicks * pipSize;
      }
      if (isBracketEnabled && tpTicks > 0) {
        takeProfit = orderSide === 'BUY' ? price + tpTicks * pipSize : price - tpTicks * pipSize;
      }

      placePaperOrder({
        side: orderSide,
        type: 'LIMIT',
        price,
        qty: parsedQty,
        stopLoss,
        takeProfit,
      });
    },
    [activeInstrument, targetSymbol, orderQty, isBracketEnabled, slTicks, tpTicks, placePaperOrder]
  );

  const handleCancelOrder = useCallback(
    (orderId: string) => {
      cancelPaperOrder(orderId);
    },
    [cancelPaperOrder]
  );

  const handleFlatten = useCallback(() => {
    if (!activePosition) return;
    const exitPrice =
      orderbook?.midpoint ||
      (activePosition.side === 'BUY' ? orderbook?.bestBid : orderbook?.bestAsk) ||
      activePosition.entryPrice;
    closePaperPosition(activePosition.id, exitPrice, 'CLOSE_MARKET');
  }, [activePosition, orderbook, closePaperPosition]);

  const handleCancelAll = useCallback(() => {
    activeWorkingOrders.forEach((o) => cancelPaperOrder(o.id));
  }, [activeWorkingOrders, cancelPaperOrder]);

  const handleMarketOrder = useCallback(
    (side: 'BUY' | 'SELL') => {
      const parsedQty = Math.max(0.001, parseFloat(orderQty) || 0.1);
      const basePrice =
        side === 'BUY'
          ? (orderbook?.bestAsk ?? orderbook?.midpoint ?? 50000)
          : (orderbook?.bestBid ?? orderbook?.midpoint ?? 50000);
      const pipSize = activeInstrument?.pipSize || (targetSymbol.includes('BTC') ? 0.5 : 0.01);

      let stopLoss: number | null = null;
      let takeProfit: number | null = null;

      if (isBracketEnabled && slTicks > 0) {
        stopLoss = side === 'BUY' ? basePrice - slTicks * pipSize : basePrice + slTicks * pipSize;
      }
      if (isBracketEnabled && tpTicks > 0) {
        takeProfit = side === 'BUY' ? basePrice + tpTicks * pipSize : basePrice - tpTicks * pipSize;
      }

      placePaperOrder({
        side,
        type: 'MARKET',
        qty: parsedQty,
        stopLoss,
        takeProfit,
      });
    },
    [orderQty, orderbook, activeInstrument, targetSymbol, isBracketEnabled, slTicks, tpTicks, placePaperOrder]
  );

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
          {isFyersIndex ? (
            <>
              Cash index tickers (<code>{targetSymbol}</code>) are quote-only without L2 depth. Switch to{' '}
              <strong>NSE/MCX Futures</strong> or <strong>Stocks</strong> for 5-level DOM.
            </>
          ) : (
            <>
              Live Level-2 Order Book depth is supported for <strong>Binance</strong>,{' '}
              <strong>CoinDCX</strong> &amp; <strong>FYERS</strong> (Stocks / F&amp;O / MCX) instruments.
            </>
          )}
        </div>
        <div style={{ marginTop: 8, fontSize: 12, opacity: 0.8 }}>
          Select <code>BTCUSDT</code> (Binance / CoinDCX), <code>RELIANCE-EQ</code>, or a Futures contract to view live orderbook.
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
        fontFamily: 'var(--font-ui)',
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
              background: providerBadgeStyle.background,
              color: providerBadgeStyle.color,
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
              color: isReplayActive
                ? '#F59E0B'
                : !isOrderBookEnabled
                  ? '#787B86'
                  : orderbook?.status === 'SYNCHRONIZED'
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
                  : !isOrderBookEnabled
                    ? '#787B86'
                    : orderbook?.status === 'SYNCHRONIZED'
                      ? '#22C55E'
                      : '#F59E0B',
              }}
            />
            {isReplayActive
              ? 'REPLAY'
              : !isOrderBookEnabled
                ? 'PAUSED'
                : orderbook?.status === 'SYNCHRONIZED'
                  ? 'LIVE'
                  : orderbook?.status || 'SYNCING'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {/* Tick Aggregation Step Dropdown */}
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              data-testid="orderbook-agg-trigger"
              title="DOM Tick Grouping / Price Aggregation Step"
              onClick={() => {
                setShowAggMenu((v) => !v);
                setShowDepthMenu(false);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 3,
                background: aggregationStep > 0 ? 'rgba(41, 98, 255, 0.16)' : themeColors.bg,
                border: `1px solid ${aggregationStep > 0 ? '#2962FF' : themeColors.border}`,
                color: aggregationStep > 0 ? '#2962FF' : themeColors.text,
                fontSize: 10.5,
                padding: '2px 6px',
                borderRadius: 4,
                cursor: 'pointer',
              }}
            >
              <span>{aggregationStep > 0 ? `×${aggregationStep}` : 'Raw'}</span>
              <ChevronDown size={10} />
            </button>
            {showAggMenu && (
              <div
                data-testid="orderbook-agg-menu"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: '100%',
                  marginTop: 2,
                  background: themeColors.cardBg,
                  border: `1px solid ${themeColors.border}`,
                  borderRadius: 4,
                  boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
                  zIndex: 22,
                  minWidth: 74,
                }}
              >
                {aggOptions.map((opt) => (
                  <button
                    key={opt.step}
                    type="button"
                    data-testid={`orderbook-agg-${opt.step}`}
                    onClick={() => handleSelectAggregation(opt.step)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      width: '100%',
                      background: 'transparent',
                      border: 'none',
                      color: aggregationStep === opt.step ? themeColors.text : themeColors.subText,
                      fontWeight: 600,
                      padding: '4px 8px',
                      fontSize: 11,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span>{opt.label}</span>
                    {aggregationStep === opt.step && <Check size={11} />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Depth Dropdown */}
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              data-testid="orderbook-depth-trigger"
              onClick={() => {
                setShowDepthMenu((v) => !v);
                setShowAggMenu(false);
              }}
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
                      fontWeight: 600,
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

      {/* 1.5. ATAS Smart Scalper Quick Bar */}
      <div
        data-testid="orderbook-scalper-toolbar"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          padding: '6px 10px',
          background: isDark ? '#161922' : '#f8f9fd',
          borderBottom: `1px solid ${themeColors.border}`,
          fontSize: 11,
        }}
      >
        {/* Controls row: Qty, SL ticks, TP ticks, Center DOM */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ color: themeColors.subText, fontSize: 10, fontWeight: 600 }}>QTY</span>
            <input
              type="text"
              data-testid="orderbook-scalper-qty"
              value={orderQty}
              onChange={(e) => setOrderQty(e.target.value)}
              style={{
                width: 44,
                background: themeColors.bg,
                border: `1px solid ${themeColors.border}`,
                borderRadius: 3,
                color: themeColors.text,
                fontSize: 11,
                padding: '2px 4px',
                textAlign: 'center',
                fontWeight: 600,
              }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 2,
                cursor: 'pointer',
                color: isBracketEnabled ? '#2962FF' : themeColors.subText,
                fontWeight: 600,
                fontSize: 10,
              }}
              title="Auto Bracket Orders with SL and TP"
            >
              <input
                type="checkbox"
                checked={isBracketEnabled}
                onChange={(e) => setIsBracketEnabled(e.target.checked)}
                style={{ width: 11, height: 11, accentColor: '#2962FF' }}
              />
              <span>BRK</span>
            </label>
            {isBracketEnabled && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ color: '#EF4444', fontSize: 10, fontWeight: 600 }}>SL</span>
                <input
                  type="number"
                  data-testid="orderbook-scalper-sl"
                  value={slTicks}
                  onChange={(e) => setSlTicks(Math.max(1, parseInt(e.target.value) || 1))}
                  style={{
                    width: 32,
                    background: themeColors.bg,
                    border: `1px solid ${themeColors.border}`,
                    borderRadius: 3,
                    color: themeColors.text,
                    fontSize: 10,
                    padding: '1px 2px',
                    textAlign: 'center',
                  }}
                  title="Stop Loss in ticks"
                />
                <span style={{ color: '#22C55E', fontSize: 10, fontWeight: 600 }}>TP</span>
                <input
                  type="number"
                  data-testid="orderbook-scalper-tp"
                  value={tpTicks}
                  onChange={(e) => setTpTicks(Math.max(1, parseInt(e.target.value) || 1))}
                  style={{
                    width: 32,
                    background: themeColors.bg,
                    border: `1px solid ${themeColors.border}`,
                    borderRadius: 3,
                    color: themeColors.text,
                    fontSize: 10,
                    padding: '1px 2px',
                    textAlign: 'center',
                  }}
                  title="Take Profit in ticks"
                />
              </div>
            )}
          </div>

          {/* Pro Columns + Reset P/S + Reset Vol Controls */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            <button
              type="button"
              data-testid="orderbook-pro-toggle-btn"
              title="Toggle Pull/Stack & Traded Volume Columns"
              onClick={() => setShowProColumns((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                background: showProColumns ? 'rgba(41, 98, 255, 0.16)' : themeColors.bg,
                border: `1px solid ${showProColumns ? '#2962FF' : themeColors.border}`,
                borderRadius: 3,
                color: showProColumns ? '#2962FF' : themeColors.subText,
                fontSize: 9.5,
                fontWeight: 600,
                padding: '2px 5px',
                cursor: 'pointer',
              }}
            >
              <Layers size={10} />
              <span>Pro</span>
            </button>
            {showProColumns && (
              <>
                <button
                  type="button"
                  data-testid="orderbook-reset-ps-btn"
                  title="Reset Pulling/Stacking Baseline"
                  onClick={handleResetPullStack}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 2,
                    background: themeColors.bg,
                    border: `1px solid ${themeColors.border}`,
                    borderRadius: 3,
                    color: themeColors.subText,
                    fontSize: 9.5,
                    fontWeight: 600,
                    padding: '2px 4px',
                    cursor: 'pointer',
                  }}
                >
                  <RotateCcw size={9} />
                  <span>P/S</span>
                </button>
                <button
                  type="button"
                  data-testid="orderbook-reset-vol-btn"
                  title="Reset Traded Volume Ladder"
                  onClick={handleResetTradedVolume}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 2,
                    background: themeColors.bg,
                    border: `1px solid ${themeColors.border}`,
                    borderRadius: 3,
                    color: themeColors.subText,
                    fontSize: 9.5,
                    fontWeight: 600,
                    padding: '2px 4px',
                    cursor: 'pointer',
                  }}
                >
                  <RotateCcw size={9} />
                  <span>Vol</span>
                </button>
              </>
            )}
          </div>

          {/* Center DOM Button */}
          <button
            type="button"
            data-testid="orderbook-center-btn"
            title="Center DOM Ladder at Spread"
            onClick={handleCenterDOM}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 3,
              background: themeColors.bg,
              border: `1px solid ${themeColors.border}`,
              borderRadius: 3,
              color: '#2962FF',
              fontSize: 10,
              fontWeight: 600,
              padding: '2px 6px',
              cursor: 'pointer',
            }}
          >
            <Crosshair size={10} />
            <span>Center</span>
          </button>
        </div>

        {/* Quick Order Buttons: Market BUY, Market SELL, and Flatten/Cancel All */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            data-testid="orderbook-scalper-buy-mkt"
            onClick={() => handleMarketOrder('BUY')}
            style={{
              flex: 1,
              background: '#089981',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: 3,
              padding: '3px 0',
              fontWeight: 600,
              fontSize: 10,
              cursor: 'pointer',
            }}
          >
            MKT BUY
          </button>
          <button
            type="button"
            data-testid="orderbook-scalper-sell-mkt"
            onClick={() => handleMarketOrder('SELL')}
            style={{
              flex: 1,
              background: '#F23645',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: 3,
              padding: '3px 0',
              fontWeight: 600,
              fontSize: 10,
              cursor: 'pointer',
            }}
          >
            MKT SELL
          </button>
          {activePosition && (
            <button
              type="button"
              data-testid="orderbook-flatten-btn"
              onClick={handleFlatten}
              title="Close Active Position at Market"
              style={{
                background: '#F59E0B',
                color: '#000000',
                border: 'none',
                borderRadius: 3,
                padding: '3px 6px',
                fontWeight: 600,
                fontSize: 10,
                cursor: 'pointer',
              }}
            >
              Flatten
            </button>
          )}
          {activeWorkingOrders.length > 0 && (
            <button
              type="button"
              data-testid="orderbook-cancel-all-btn"
              onClick={handleCancelAll}
              title="Cancel All Working Orders"
              style={{
                background: isDark ? '#2a2e39' : '#e0e3eb',
                color: themeColors.text,
                border: `1px solid ${themeColors.border}`,
                borderRadius: 3,
                padding: '3px 6px',
                fontWeight: 600,
                fontSize: 10,
                cursor: 'pointer',
              }}
            >
              Cancel ({activeWorkingOrders.length})
            </button>
          )}
        </div>

        {/* Active Position / P&L Info Row (if position open) */}
        {activePosition && (
          <div
            data-testid="orderbook-position-banner"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '3px 6px',
              borderRadius: 3,
              background: activePosition.side === 'BUY' ? 'rgba(8, 153, 129, 0.12)' : 'rgba(242, 54, 69, 0.12)',
              border: `1px solid ${activePosition.side === 'BUY' ? 'rgba(8, 153, 129, 0.3)' : 'rgba(242, 54, 69, 0.3)'}`,
              fontSize: 10,
              fontWeight: 600,
            }}
          >
            <span style={{ color: activePosition.side === 'BUY' ? '#089981' : '#F23645' }}>
              {activePosition.side} {activePosition.qty} @ {activePosition.entryPrice.toLocaleString()}
            </span>
            <span
              style={{
                color: (positionPnl?.pnlUsd ?? 0) >= 0 ? '#22C55E' : '#EF4444',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {(positionPnl?.pnlUsd ?? 0) >= 0 ? '+' : ''}
              ${Number.isFinite(positionPnl?.pnlUsd) ? positionPnl!.pnlUsd.toFixed(2) : '0.00'} ({Number.isFinite(positionPnl?.pnlPct) ? positionPnl!.pnlPct.toFixed(2) : '0.00'}%)
            </span>
          </div>
        )}
      </div>

      {/* 2. Table Header */}
      <div
        data-testid="orderbook-table-header"
        style={{
          display: 'grid',
          gridTemplateColumns: showProColumns ? '1.25fr 0.72fr 0.85fr 0.85fr 0.85fr' : '1fr 1fr 1fr',
          padding: showProColumns ? '6px 10px' : '6px 12px',
          fontSize: 11,
          fontWeight: 600,
          color: themeColors.subText,
          borderBottom: `1px solid ${themeColors.subBorder}`,
        }}
      >
        <span>Price</span>
        {showProColumns && <span style={{ textAlign: 'right' }}>P/S</span>}
        <span style={{ textAlign: 'right' }}>Size</span>
        {showProColumns && <span style={{ textAlign: 'right' }}>Vol</span>}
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
        {orderbook?.status === 'UNAVAILABLE' && displayAsks.length === 0 && displayBids.length === 0 && (
          <div
            data-testid="orderbook-unavailable-banner"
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
              {provider === 'FYERS' ? 'FYERS Live Depth Requires Login' : 'Order Book Unavailable'}
            </div>
            <div style={{ color: themeColors.subText }}>
              {orderbook.statusReason || 'Live Level-2 order book is currently unavailable for this instrument.'}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {provider === 'FYERS' && (
                <button
                  type="button"
                  data-testid="orderbook-fyers-auth-btn"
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
                data-testid="orderbook-retry-btn"
                onClick={() => void fetchBook(true)}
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
        )}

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
            const workingOrder = getWorkingOrderForPrice(level.price);
            const baselineQty = baselineLevelsRef.current.get(`ask:${level.price}`);
            const pullStackDelta =
              baselineQty !== undefined ? level.quantity - baselineQty : 0;
            const tradedBucket = tradedVolumeRef.current.get(level.price);
            const iceState = icebergLevelsRef.current.get(level.price);
            return (
              <OrderBookRow
                key={`ask-${level.price}`}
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
                showProColumns={showProColumns}
                pullStackDelta={pullStackDelta}
                tradedVolume={tradedBucket?.totalVolume ?? 0}
                tradedBuyVolume={tradedBucket?.buyVolume ?? 0}
                tradedSellVolume={tradedBucket?.sellVolume ?? 0}
                maxTradedVolume={maxTradedVolume}
                icebergInfo={iceState ? { reloadCount: iceState.reloadCount, executedQty: iceState.executedQty, isActive: iceState.isActive } : null}
                workingOrder={workingOrder ? { id: workingOrder.id, side: workingOrder.side, qty: workingOrder.qty } : null}
                onRowClick={handleRowClick}
                onCancelOrder={handleCancelOrder}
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
                fontWeight: 600,
                color: (displayOrderbook?.bestBid ?? 0) >= (displayOrderbook?.midpoint ?? 0) ? themeColors.bidColor : themeColors.askColor,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {formatOrderBookNumber(displayOrderbook?.midpoint, pricePrecision)}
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
              {formatOrderBookNumber(displayOrderbook?.spread, pricePrecision)}
            </strong>{' '}
            {displayOrderbook?.spreadPct !== null && displayOrderbook?.spreadPct !== undefined ? (
              <span>({formatOrderBookNumber(displayOrderbook.spreadPct, 2)}%)</span>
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
            const workingOrder = getWorkingOrderForPrice(level.price);
            const baselineQty = baselineLevelsRef.current.get(`bid:${level.price}`);
            const pullStackDelta =
              baselineQty !== undefined ? level.quantity - baselineQty : 0;
            const tradedBucket = tradedVolumeRef.current.get(level.price);
            const iceState = icebergLevelsRef.current.get(level.price);
            return (
              <OrderBookRow
                key={`bid-${level.price}`}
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
                showProColumns={showProColumns}
                pullStackDelta={pullStackDelta}
                tradedVolume={tradedBucket?.totalVolume ?? 0}
                tradedBuyVolume={tradedBucket?.buyVolume ?? 0}
                tradedSellVolume={tradedBucket?.sellVolume ?? 0}
                maxTradedVolume={maxTradedVolume}
                icebergInfo={iceState ? { reloadCount: iceState.reloadCount, executedQty: iceState.executedQty, isActive: iceState.isActive } : null}
                workingOrder={workingOrder ? { id: workingOrder.id, side: workingOrder.side, qty: workingOrder.qty } : null}
                onRowClick={handleRowClick}
                onCancelOrder={handleCancelOrder}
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
            <span style={{ fontSize: 10, color: themeColors.subText, fontWeight: 600 }}>Total Bids</span>
            <span style={{ fontSize: 13, fontWeight: 600, color: themeColors.bidColor }}>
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
            <span style={{ fontSize: 10, color: themeColors.subText, fontWeight: 600 }}>Total Asks</span>
            <span style={{ fontSize: 13, fontWeight: 600, color: themeColors.askColor }}>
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

export { OrderBookPanelComponent };
export const OrderBookPanel = React.memo(OrderBookPanelComponent);
