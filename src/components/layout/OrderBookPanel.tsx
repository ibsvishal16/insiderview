import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Radio, Check, ChevronDown, Crosshair, Layers, RotateCcw, Shield, ShieldAlert, ArrowLeftRight, ExternalLink } from 'lucide-react';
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
  /** Force live orderbook active when rendered inside a detached popout window */
  forceEnabled?: boolean;
}

const DEPTH_OPTIONS = [10, 20, 50, 100, 200, 500, 1000] as const;
const EMPTY_REPLAY_CANDLES: readonly import('../../types/market').CanonicalCandle[] = [];

const OrderBookPanelComponent: React.FC<OrderBookPanelProps> = ({
  isCollapsed = false,
  forceEnabled = false,
}) => {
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
  const storeOrderBookEnabled = useAppStore((s) => s.isOrderBookEnabled);
  const isOrderBookEnabled = forceEnabled || storeOrderBookEnabled;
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
  const liveOrders = useAppStore((s) => s.liveOrders);
  const paperPositions = useAppStore((s) => s.paperPositions);
  const paperDefaultQty = useAppStore((s) => s.paperDefaultQty);
  const placeChartRoutedOrder = useAppStore((s) => s.placeChartRoutedOrder);
  const [tradeRouteNotice, setTradeRouteNotice] = useState<string | null>(null);
  const cancelPaperOrder = useAppStore((s) => s.cancelPaperOrder);
  const cancelLiveOrder = useAppStore((s) => s.cancelLiveOrder);
  const closePaperPosition = useAppStore((s) => s.closePaperPosition);
  const updatePaperPositionSlTp = useAppStore((s) => s.updatePaperPositionSlTp);
  const smartDomAtmConfig = useAppStore((s) => s.smartDomAtmConfig);
  const setSmartDomAtmConfig = useAppStore((s) => s.setSmartDomAtmConfig);
  const applySmartDomAtmPreset = useAppStore((s) => s.applySmartDomAtmPreset);
  const riskManagerConfig = useAppStore((s) => s.riskManagerConfig);
  const riskManagerState = useAppStore((s) => s.riskManagerState);
  const setRiskManagerConfig = useAppStore((s) => s.setRiskManagerConfig);
  const unlockRiskManager = useAppStore((s) => s.unlockRiskManager);
  const resetDailyRiskStats = useAppStore((s) => s.resetDailyRiskStats);

  const [orderQty, setOrderQty] = useState<string>(() => String(paperDefaultQty || 0.1));
  const [showRiskPanel, setShowRiskPanel] = useState<boolean>(false);
  const slTicks = smartDomAtmConfig.slTicks;
  const tpTicks = smartDomAtmConfig.tpTicks;
  const isBracketEnabled = smartDomAtmConfig.enabled;
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showTradeNotice = useCallback((msg: string, durationMs = 3_000) => {
    setTradeRouteNotice(msg);
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      setTradeRouteNotice(null);
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, []);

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
  const lastIcebergChartEmitRef = useRef<Map<number, { reloadCount: number; ts: number }>>(new Map());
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
    lastIcebergChartEmitRef.current.clear();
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

  // 2b. Restore the last locally captured L2 book at or before the replay cursor.
  useEffect(() => {
    if (!isReplayActive || !isSupported || !isOrderBookEnabled || replayMaxTimestampMs === null) {
      return;
    }
    let cancelled = false;
    const cursorMs = replayMaxTimestampMs;
    void backendClient.fetchOrderBookHistory({
      instrumentId: targetId,
      startTimeMs: Math.max(0, cursorMs - 6 * 60 * 60_000),
      endTimeMs: cursorMs,
      limit: 2_500,
    }).then((history) => {
      if (cancelled) return;
      const historical = [...history].reverse().find((snapshot) => snapshot.timestampMs <= cursorMs);
      if (!historical) {
        setOrderbook({
          instrumentId: targetId,
          symbol: targetSymbol,
          provider,
          productType: activeInstrument?.productType || 'SPOT',
          tickSize: activeInstrument?.pipSize || 0.01,
          status: 'UNAVAILABLE',
          statusReason: 'No locally captured order-book snapshot exists at this replay time.',
          sequence: null,
          exchangeTimestampMs: null,
          updatedAtMs: cursorMs,
          requestedDepth: depth,
          supportedMaxDepth: 0,
          aggregationStep: 0,
          rawBidCount: 0,
          rawAskCount: 0,
          bestBid: null,
          bestAsk: null,
          spread: null,
          spreadPct: null,
          midpoint: null,
          totalBidQty: 0,
          totalAskQty: 0,
          bids: [],
          asks: [],
          metrics: { snapshotCount: 0, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
        });
        return;
      }
      let bidTotal = 0;
      const bids = historical.bids.slice(0, depth).map((level) => {
        bidTotal += level.quantity;
        return { ...level, total: bidTotal };
      });
      let askTotal = 0;
      const asks = historical.asks.slice(0, depth).map((level) => {
        askTotal += level.quantity;
        return { ...level, total: askTotal };
      });
      const bestBid = bids[0]?.price ?? historical.bestBid;
      const bestAsk = asks[0]?.price ?? historical.bestAsk;
      const spread = bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : null;
      const midpoint = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
      setOrderbook({
        instrumentId: historical.instrumentId,
        symbol: historical.symbol,
        provider: historical.provider,
        productType: historical.productType,
        tickSize: historical.tickSize,
        status: 'SYNCHRONIZED',
        statusReason: `Historical L2 snapshot · ${new Date(historical.timestampMs).toLocaleTimeString()}`,
        sequence: historical.sequence,
        exchangeTimestampMs: historical.timestampMs,
        updatedAtMs: historical.timestampMs,
        requestedDepth: depth,
        supportedMaxDepth: Math.max(bids.length, asks.length),
        aggregationStep: 0,
        rawBidCount: bids.length,
        rawAskCount: asks.length,
        bestBid,
        bestAsk,
        spread,
        spreadPct: spread !== null && midpoint ? (spread / midpoint) * 100 : null,
        midpoint,
        totalBidQty: bidTotal,
        totalAskQty: askTotal,
        bids,
        asks,
        metrics: { snapshotCount: 1, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
      });
    }).catch(() => {
      if (!cancelled) setOrderbook(null);
    });
    return () => { cancelled = true; };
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
            const nowTradeMs = trade.timestampMs || Date.now();
            updateIcebergLevelOnTrade(icebergLevelsRef.current, {
              price: bucketPrice,
              tradeQty: trade.quantity,
              visibleQty,
              aggressorSide: trade.aggressorSide,
              nowMs: nowTradeMs,
            });
            // Bridge active DOM Iceberg reloads onto the main price chart (throttled per price level)
            const iceHit = icebergLevelsRef.current.get(bucketPrice);
            if (iceHit && iceHit.isActive && curBook) {
              const prevEmit = lastIcebergChartEmitRef.current.get(bucketPrice);
              if (
                !prevEmit ||
                iceHit.reloadCount > prevEmit.reloadCount ||
                nowTradeMs - prevEmit.ts >= 2_500
              ) {
                lastIcebergChartEmitRef.current.set(bucketPrice, {
                  reloadCount: iceHit.reloadCount,
                  ts: nowTradeMs,
                });
                if (lastIcebergChartEmitRef.current.size > 1000) {
                  const oldestKey = lastIcebergChartEmitRef.current.keys().next().value;
                  if (oldestKey !== undefined) {
                    lastIcebergChartEmitRef.current.delete(oldestKey);
                  }
                }
                useAppStore.getState().recordChartIcebergMarker({
                  instrumentId: curBook.instrumentId,
                  symbol: curBook.symbol,
                  price: bucketPrice,
                  side: iceHit.side,
                  executedQty: iceHit.executedQty,
                  reloadCount: Math.max(1, iceHit.reloadCount),
                  timestampMs: nowTradeMs,
                });
              }
            }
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
    lastIcebergChartEmitRef.current.clear();
    setPullStackVersion((v) => v + 1);
    setTradedVolVersion((v) => v + 1);
  }, []);

  const handleResetPullStack = useCallback(() => {
    baselineLevelsRef.current.clear();
    icebergLevelsRef.current.clear();
    lastIcebergChartEmitRef.current.clear();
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
    const matchesInstrument = (order: { instrumentId: string; symbol: string }) =>
      order.instrumentId === targetId ||
      order.symbol === targetSymbol ||
      order.symbol?.toUpperCase() === targetSymbol?.toUpperCase();
    const paper = paperOrders.filter(
      (o) =>
        o.status === 'OPEN' &&
        matchesInstrument(o)
    );
    const live = liveOrders.filter((o) => o.status === 'OPEN' && matchesInstrument(o));
    return [...paper, ...live];
  }, [paperOrders, liveOrders, targetId, targetSymbol]);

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

  const workingOrderBucketStep = useMemo(() => {
    const pipSize = activeInstrument?.pipSize || (targetSymbol.includes('BTC') ? 0.5 : 0.01);
    return Math.max(pipSize, aggregationStep > 0 ? aggregationStep : pipSize);
  }, [activeInstrument, targetSymbol, aggregationStep]);

  const workingOrdersByBucket = useMemo(() => {
    const map = new Map<
      number,
      { id: string; side: 'BUY' | 'SELL'; qty: number; orderType: string }
    >();
    const step = workingOrderBucketStep > 0 ? workingOrderBucketStep : 0.01;
    for (const o of activeWorkingOrders) {
      const bucket = Math.round(o.price / step);
      if (!map.has(bucket)) {
        const orderType =
          (o as { type?: string; orderType?: string }).type ??
          (o as { orderType?: string }).orderType ??
          'LIMIT';
        map.set(bucket, {
          id: o.id,
          side: o.side,
          qty: o.qty,
          orderType,
        });
      }
    }
    return map;
  }, [activeWorkingOrders, workingOrderBucketStep]);

  const getWorkingOrderForRow = useCallback(
    (price: number, rowSide: 'bid' | 'ask', levelQty: number) => {
      if (workingOrdersByBucket.size === 0) return null;
      const step = workingOrderBucketStep > 0 ? workingOrderBucketStep : 0.01;
      const matched = workingOrdersByBucket.get(Math.round(price / step));
      if (!matched) return null;
      const expectedSide = rowSide === 'bid' ? 'BUY' : 'SELL';
      const queueAhead =
        matched.orderType !== 'STOP' && matched.side === expectedSide
          ? Math.max(0, levelQty - matched.qty)
          : null;
      return {
        id: matched.id,
        side: matched.side,
        qty: matched.qty,
        orderType: matched.orderType,
        queueAhead,
      };
    },
    [workingOrdersByBucket, workingOrderBucketStep],
  );

  const handleRowClick = useCallback(
    (price: number, side: 'bid' | 'ask', event?: React.MouseEvent) => {
      const isStopOrder = Boolean(event?.shiftKey);
      // Standard ATAS Smart DOM: Click = Limit (Bid=BUY, Ask=SELL); Shift+Click = Stop (Ask=BUY STOP, Bid=SELL STOP)
      const orderSide: 'BUY' | 'SELL' = isStopOrder
        ? side === 'ask'
          ? 'BUY'
          : 'SELL'
        : side === 'bid'
          ? 'BUY'
          : 'SELL';
      const orderType: 'LIMIT' | 'STOP' = isStopOrder ? 'STOP' : 'LIMIT';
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

      const result = placeChartRoutedOrder({
        side: orderSide,
        type: orderType,
        price,
        qty: parsedQty,
        stopLoss,
        takeProfit,
        symbol: targetSymbol,
        instrumentId: targetId,
        entryReferencePrice: price,
      });
      showTradeNotice(
        result.ok
          ? result.isAmo && result.message
            ? result.message
            : `${orderType} ${orderSide} @ ${price} routed to ${result.routedTo}.`
          : result.reason || 'Order was blocked.',
      );
    },
    [activeInstrument, targetSymbol, targetId, orderQty, isBracketEnabled, slTicks, tpTicks, placeChartRoutedOrder, showTradeNotice]
  );

  const handleJoinBest = useCallback(
    (side: 'BUY' | 'SELL') => {
      const bestPrice = side === 'BUY' ? orderbook?.bestBid : orderbook?.bestAsk;
      if (!bestPrice || !Number.isFinite(bestPrice) || bestPrice <= 0) {
        showTradeNotice('Waiting for live top-of-book quote.', 2_500);
        return;
      }
      handleRowClick(bestPrice, side === 'BUY' ? 'bid' : 'ask');
    },
    [orderbook, handleRowClick, showTradeNotice]
  );

  const handleMoveToBreakeven = useCallback(() => {
    if (!activePosition) return;
    const pipSize = activeInstrument?.pipSize || (targetSymbol.includes('BTC') ? 0.5 : 0.01);
    const offset = smartDomAtmConfig.breakevenOffsetTicks * pipSize;
    const bePrice =
      activePosition.side === 'BUY'
        ? activePosition.entryPrice + offset
        : activePosition.entryPrice - offset;
    const currentPrice =
      (activePosition.side === 'BUY' ? orderbook?.bestBid : orderbook?.bestAsk) ??
      orderbook?.midpoint ??
      activePosition.currentPrice;
    const isInProfitBeyondBe =
      activePosition.side === 'BUY' ? currentPrice > bePrice : currentPrice < bePrice;
    if (!isInProfitBeyondBe) {
      showTradeNotice('Price has not cleared breakeven yet — cannot move stop.', 2_500);
      return;
    }
    updatePaperPositionSlTp(activePosition.id, bePrice, activePosition.takeProfit ?? null);
    showTradeNotice(`Stop moved to Breakeven (${bePrice.toFixed(pricePrecision)}).`, 2_500);
  }, [activePosition, activeInstrument, targetSymbol, smartDomAtmConfig.breakevenOffsetTicks, orderbook, updatePaperPositionSlTp, pricePrecision, showTradeNotice]);

  const handleReversePosition = useCallback(() => {
    if (!activePosition) return;
    const exitPrice =
      (activePosition.side === 'BUY' ? orderbook?.bestBid : orderbook?.bestAsk) ??
      orderbook?.midpoint ??
      activePosition.entryPrice;
    const reverseSide: 'BUY' | 'SELL' = activePosition.side === 'BUY' ? 'SELL' : 'BUY';
    const reverseEntryRef =
      (reverseSide === 'BUY' ? orderbook?.bestAsk : orderbook?.bestBid) ?? exitPrice;
    const reverseQty = activePosition.qty;
    const closeRes = closePaperPosition(activePosition.id, exitPrice, 'CLOSE_MARKET');
    if (closeRes && !closeRes.ok) {
      showTradeNotice(closeRes.reason || 'Market is closed — position cannot be reversed now.');
      return;
    }
    const pipSize = activeInstrument?.pipSize || (targetSymbol.includes('BTC') ? 0.5 : 0.01);
    const stopLoss =
      isBracketEnabled && slTicks > 0
        ? reverseSide === 'BUY'
          ? reverseEntryRef - slTicks * pipSize
          : reverseEntryRef + slTicks * pipSize
        : null;
    const takeProfit =
      isBracketEnabled && tpTicks > 0
        ? reverseSide === 'BUY'
          ? reverseEntryRef + tpTicks * pipSize
          : reverseEntryRef - tpTicks * pipSize
        : null;
    const res = placeChartRoutedOrder({
      side: reverseSide,
      type: 'MARKET',
      qty: reverseQty,
      stopLoss,
      takeProfit,
      symbol: targetSymbol,
      instrumentId: targetId,
      entryReferencePrice: reverseEntryRef,
    });
    showTradeNotice(
      res.ok ? `Reversed position to ${reverseSide} ${reverseQty}.` : res.reason || 'Reverse blocked by Risk Manager.',
    );
  }, [activePosition, orderbook, closePaperPosition, activeInstrument, targetSymbol, targetId, isBracketEnabled, slTicks, tpTicks, placeChartRoutedOrder, showTradeNotice]);

  const handleCancelOrder = useCallback(
    (orderId: string) => {
      const curLiveOrders = useAppStore.getState().liveOrders;
      if (curLiveOrders.some((order) => order.id === orderId)) cancelLiveOrder(orderId);
      else cancelPaperOrder(orderId);
    },
    [cancelLiveOrder, cancelPaperOrder]
  );

  const handleFlatten = useCallback(() => {
    if (!activePosition) return;
    const exitPrice =
      orderbook?.midpoint ||
      (activePosition.side === 'BUY' ? orderbook?.bestBid : orderbook?.bestAsk) ||
      activePosition.entryPrice;
    const closeRes = closePaperPosition(activePosition.id, exitPrice, 'CLOSE_MARKET');
    if (closeRes && !closeRes.ok) {
      showTradeNotice(closeRes.reason || 'Market is closed — position cannot be closed now.');
    }
  }, [activePosition, orderbook, closePaperPosition]);

  const handleCancelAll = useCallback(() => {
    activeWorkingOrders.forEach((order) => handleCancelOrder(order.id));
  }, [activeWorkingOrders, handleCancelOrder]);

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

      const result = placeChartRoutedOrder({
        side,
        type: 'MARKET',
        qty: parsedQty,
        stopLoss,
        takeProfit,
        symbol: targetSymbol,
        instrumentId: targetId,
        entryReferencePrice: basePrice,
      });
      showTradeNotice(result.ok ? `Order routed to ${result.routedTo}.` : result.reason || 'Order was blocked.');
    },
    [orderQty, orderbook, activeInstrument, targetSymbol, targetId, isBracketEnabled, slTicks, tpTicks, placeChartRoutedOrder, showTradeNotice]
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

          {/* Pop Out Smart DOM to Separate Multi-Monitor Window */}
          {!(typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('panel') === 'dom') && (
            <button
              type="button"
              data-testid="orderbook-popout-btn"
              title="Pop out Smart DOM to a separate monitor window (Ctrl+Shift+D)"
              onClick={() => {
                const st = useAppStore.getState();
                const payload = {
                  panelMode: 'dom',
                  instrumentId: st.selectedInstrumentId,
                  symbol: targetSymbol || st.selectedSymbol,
                  exchange: st.selectedExchange,
                  linkGroup: st.windowLinkGroup,
                };
                if (window.insiderview?.windowControls?.popoutTab) {
                  void window.insiderview.windowControls.popoutTab(payload);
                } else {
                  const q = new URLSearchParams({
                    popout: '1',
                    panel: 'dom',
                    instrumentId: payload.instrumentId || '',
                    symbol: payload.symbol || '',
                    linkGroup: payload.linkGroup || 'BLUE',
                  });
                  window.open(`${window.location.pathname}?${q.toString()}`, '_blank', 'width=390,height=820');
                }
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: themeColors.subText,
                cursor: 'pointer',
                padding: 2,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <ExternalLink size={12} />
            </button>
          )}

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

      {tradeRouteNotice && (
        <div
          role="status"
          data-testid="orderbook-trade-route-notice"
          style={{ padding: '4px 10px', color: themeColors.bidColor, background: themeColors.cardBg, fontSize: 10 }}
        >
          {tradeRouteNotice}
        </div>
      )}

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
                onChange={(e) => {
                  setSmartDomAtmConfig({ enabled: e.target.checked });
                }}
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
                  onChange={(e) => {
                    const parsed = parseInt(e.target.value, 10);
                    setSmartDomAtmConfig({ slTicks: Number.isFinite(parsed) ? Math.max(0, parsed) : 0 });
                  }}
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
                  title="Stop Loss in ticks (0 = off)"
                />
                <span style={{ color: '#22C55E', fontSize: 10, fontWeight: 600 }}>TP</span>
                <input
                  type="number"
                  data-testid="orderbook-scalper-tp"
                  value={tpTicks}
                  onChange={(e) => {
                    const parsed = parseInt(e.target.value, 10);
                    setSmartDomAtmConfig({ tpTicks: Number.isFinite(parsed) ? Math.max(0, parsed) : 0 });
                  }}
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

        {/* Quick Order Buttons: Join Bid/Ask, Market BUY/SELL, Reverse, Flatten, Cancel All */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="orderbook-join-bid-btn"
            onClick={() => handleJoinBest('BUY')}
            title="Place Passive Limit BUY at Best Bid"
            style={{
              background: 'rgba(8, 153, 129, 0.16)',
              color: '#10B981',
              border: '1px solid rgba(8, 153, 129, 0.45)',
              borderRadius: 3,
              padding: '3px 5px',
              fontWeight: 600,
              fontSize: 9.5,
              cursor: 'pointer',
            }}
          >
            J.BID
          </button>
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
          <button
            type="button"
            data-testid="orderbook-join-ask-btn"
            onClick={() => handleJoinBest('SELL')}
            title="Place Passive Limit SELL at Best Ask"
            style={{
              background: 'rgba(242, 54, 69, 0.16)',
              color: '#F43F5E',
              border: '1px solid rgba(242, 54, 69, 0.45)',
              borderRadius: 3,
              padding: '3px 5px',
              fontWeight: 600,
              fontSize: 9.5,
              cursor: 'pointer',
            }}
          >
            J.ASK
          </button>
          {activePosition && (
            <>
              <button
                type="button"
                data-testid="orderbook-move-be-btn"
                onClick={handleMoveToBreakeven}
                title="Move Stop Loss to Breakeven"
                style={{
                  background: 'rgba(56, 189, 248, 0.16)',
                  color: '#38BDF8',
                  border: '1px solid rgba(56, 189, 248, 0.45)',
                  borderRadius: 3,
                  padding: '3px 5px',
                  fontWeight: 700,
                  fontSize: 9.5,
                  cursor: 'pointer',
                }}
              >
                BE
              </button>
              <button
                type="button"
                data-testid="orderbook-reverse-btn"
                onClick={handleReversePosition}
                title="Close & Reverse Position at Market"
                style={{
                  background: 'rgba(168, 85, 247, 0.16)',
                  color: '#C084FC',
                  border: '1px solid rgba(168, 85, 247, 0.45)',
                  borderRadius: 3,
                  padding: '3px 5px',
                  fontWeight: 600,
                  fontSize: 9.5,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 2,
                }}
              >
                <ArrowLeftRight size={9} />
                <span>Rev</span>
              </button>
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
            </>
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

        {/* ATAS ATM Strategy Strip (Auto-BE, Trailing Stop, Partial TP) + Risk Manager Shield */}
        <div
          data-testid="smartdom-atm-strip"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 4,
            flexWrap: 'wrap',
            fontSize: 9.5,
            paddingTop: 2,
            borderTop: `1px solid ${themeColors.subBorder}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            <select
              data-testid="smartdom-atm-preset"
              value={smartDomAtmConfig.preset}
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'SCALP' || v === 'RUNNER') {
                  applySmartDomAtmPreset(v);
                }
              }}
              title="ATAS ATM Strategy Preset"
              style={{
                background: themeColors.bg,
                color: themeColors.text,
                border: `1px solid ${themeColors.border}`,
                borderRadius: 3,
                fontSize: 9.5,
                padding: '1px 3px',
                fontWeight: 600,
              }}
            >
              <option value="SCALP">ATM: Scalp</option>
              <option value="RUNNER">ATM: Runner</option>
              <option value="CUSTOM">ATM: Custom</option>
            </select>

            <button
              type="button"
              data-testid="smartdom-atm-be-toggle"
              onClick={() => setSmartDomAtmConfig({ breakevenEnabled: !smartDomAtmConfig.breakevenEnabled })}
              title={`Auto-Breakeven: move SL to +${smartDomAtmConfig.breakevenOffsetTicks}t after +${smartDomAtmConfig.breakevenTriggerTicks}t profit`}
              style={{
                background: smartDomAtmConfig.breakevenEnabled ? 'rgba(56, 189, 248, 0.16)' : themeColors.bg,
                color: smartDomAtmConfig.breakevenEnabled ? '#38BDF8' : themeColors.subText,
                border: `1px solid ${smartDomAtmConfig.breakevenEnabled ? '#38BDF8' : themeColors.border}`,
                borderRadius: 3,
                padding: '1px 4px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              BE +{smartDomAtmConfig.breakevenTriggerTicks}t
            </button>

            <button
              type="button"
              data-testid="smartdom-atm-trail-toggle"
              onClick={() => setSmartDomAtmConfig({ trailingEnabled: !smartDomAtmConfig.trailingEnabled })}
              title={`Trailing Stop: trail ${smartDomAtmConfig.trailingStopTicks}t behind peak (step ${smartDomAtmConfig.trailingStepTicks}t)`}
              style={{
                background: smartDomAtmConfig.trailingEnabled ? 'rgba(34, 197, 94, 0.16)' : themeColors.bg,
                color: smartDomAtmConfig.trailingEnabled ? '#22C55E' : themeColors.subText,
                border: `1px solid ${smartDomAtmConfig.trailingEnabled ? '#22C55E' : themeColors.border}`,
                borderRadius: 3,
                padding: '1px 4px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Trail {smartDomAtmConfig.trailingStopTicks}t
            </button>

            <button
              type="button"
              data-testid="smartdom-atm-ptp-toggle"
              onClick={() => setSmartDomAtmConfig({ partialTpEnabled: !smartDomAtmConfig.partialTpEnabled })}
              title={`Partial TP: close ${smartDomAtmConfig.partialTpPct}% at +${smartDomAtmConfig.partialTpTicks}t`}
              style={{
                background: smartDomAtmConfig.partialTpEnabled ? 'rgba(251, 191, 36, 0.16)' : themeColors.bg,
                color: smartDomAtmConfig.partialTpEnabled ? '#FBBF24' : themeColors.subText,
                border: `1px solid ${smartDomAtmConfig.partialTpEnabled ? '#FBBF24' : themeColors.border}`,
                borderRadius: 3,
                padding: '1px 4px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              T1 {smartDomAtmConfig.partialTpPct}%
            </button>
          </div>

          <button
            type="button"
            data-testid="smartdom-risk-toggle-btn"
            onClick={() => setShowRiskPanel((v) => !v)}
            title={riskManagerState.locked ? (riskManagerState.reason ?? 'Risk Lock Active') : 'Prop-Firm Daily Risk Manager'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              background: riskManagerState.locked
                ? 'rgba(239, 68, 68, 0.22)'
                : riskManagerConfig.enabled
                  ? 'rgba(16, 185, 129, 0.14)'
                  : themeColors.bg,
              color: riskManagerState.locked
                ? '#F87171'
                : riskManagerConfig.enabled
                  ? '#10B981'
                  : themeColors.subText,
              border: `1px solid ${
                riskManagerState.locked
                  ? '#EF4444'
                  : riskManagerConfig.enabled
                    ? '#10B981'
                    : themeColors.border
              }`,
              borderRadius: 3,
              padding: '1px 5px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {riskManagerState.locked ? <ShieldAlert size={10} /> : <Shield size={10} />}
            <span>{riskManagerState.locked ? 'LOCKED' : riskManagerConfig.enabled ? 'RISK ON' : 'RISK'}</span>
          </button>
        </div>

        {/* Collapsible Prop-Firm Risk Manager Panel */}
        {showRiskPanel && (
          <div
            data-testid="smartdom-risk-panel"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
              padding: '6px 7px',
              borderRadius: 4,
              background: themeColors.bg,
              border: `1px solid ${riskManagerState.locked ? '#EF4444' : themeColors.border}`,
              fontSize: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontWeight: 600, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  data-testid="smartdom-risk-enable-checkbox"
                  checked={riskManagerConfig.enabled}
                  onChange={(e) => setRiskManagerConfig({ enabled: e.target.checked })}
                  style={{ width: 11, height: 11, accentColor: '#10B981' }}
                />
                <span>Daily Risk Lock</span>
              </label>
              <span style={{ color: themeColors.subText, fontVariantNumeric: 'tabular-nums' }}>
                Day P&amp;L:{' '}
                <strong style={{ color: riskManagerState.dailyRealizedPnl >= 0 ? '#22C55E' : '#EF4444' }}>
                  {riskManagerState.dailyRealizedPnl >= 0 ? '+' : ''}
                  {riskManagerState.dailyRealizedPnl.toFixed(0)}
                </strong>{' '}
                · {riskManagerState.dailyTradeCount}T
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2, color: themeColors.subText }}>
                <span>Max Loss</span>
                <input
                  type="number"
                  data-testid="smartdom-risk-max-loss"
                  value={riskManagerConfig.maxDailyLoss}
                  onChange={(e) => setRiskManagerConfig({ maxDailyLoss: Math.max(0, Number(e.target.value) || 0) })}
                  style={{
                    width: '100%',
                    background: themeColors.cardBg,
                    color: themeColors.text,
                    border: `1px solid ${themeColors.border}`,
                    borderRadius: 3,
                    padding: '1px 4px',
                    fontSize: 10,
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2, color: themeColors.subText }}>
                <span>Max Trades</span>
                <input
                  type="number"
                  data-testid="smartdom-risk-max-trades"
                  value={riskManagerConfig.maxDailyTrades}
                  onChange={(e) => setRiskManagerConfig({ maxDailyTrades: Math.max(0, Number(e.target.value) || 0) })}
                  style={{
                    width: '100%',
                    background: themeColors.cardBg,
                    color: themeColors.text,
                    border: `1px solid ${themeColors.border}`,
                    borderRadius: 3,
                    padding: '1px 4px',
                    fontSize: 10,
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2, color: themeColors.subText }}>
                <span>Loss Streak</span>
                <input
                  type="number"
                  data-testid="smartdom-risk-max-streak"
                  value={riskManagerConfig.maxConsecutiveLosses}
                  onChange={(e) =>
                    setRiskManagerConfig({ maxConsecutiveLosses: Math.max(0, Number(e.target.value) || 0) })
                  }
                  style={{
                    width: '100%',
                    background: themeColors.cardBg,
                    color: themeColors.text,
                    border: `1px solid ${themeColors.border}`,
                    borderRadius: 3,
                    padding: '1px 4px',
                    fontSize: 10,
                  }}
                />
              </label>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, color: themeColors.subText, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={riskManagerConfig.autoFlattenOnBreach}
                  onChange={(e) => setRiskManagerConfig({ autoFlattenOnBreach: e.target.checked })}
                  style={{ width: 11, height: 11, accentColor: '#F59E0B' }}
                />
                <span>Auto-Flatten on Breach</span>
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                {riskManagerState.locked && (
                  <button
                    type="button"
                    data-testid="smartdom-risk-unlock-btn"
                    onClick={unlockRiskManager}
                    style={{
                      background: 'rgba(239, 68, 68, 0.2)',
                      color: '#F87171',
                      border: '1px solid #EF4444',
                      borderRadius: 3,
                      padding: '1px 5px',
                      fontSize: 9.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Unlock
                  </button>
                )}
                <button
                  type="button"
                  data-testid="smartdom-risk-reset-btn"
                  onClick={resetDailyRiskStats}
                  style={{
                    background: themeColors.cardBg,
                    color: themeColors.subText,
                    border: `1px solid ${themeColors.border}`,
                    borderRadius: 3,
                    padding: '1px 5px',
                    fontSize: 9.5,
                    cursor: 'pointer',
                  }}
                >
                  Reset Day
                </button>
              </div>
            </div>
            {riskManagerState.locked && riskManagerState.reason && (
              <div data-testid="smartdom-risk-lock-banner" style={{ color: '#F87171', fontWeight: 600 }}>
                {riskManagerState.reason}
              </div>
            )}
          </div>
        )}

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
            const workingOrder = getWorkingOrderForRow(level.price, 'ask', level.quantity);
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
                workingOrder={workingOrder}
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
            const workingOrder = getWorkingOrderForRow(level.price, 'bid', level.quantity);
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
                workingOrder={workingOrder}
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
