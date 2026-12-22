import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { backendClient } from '../../services/backend-client';
import { mirrorWhalesToCloudArchive } from '../../services/cloudTickArchiveClient';
import {
  computeReplayCutoffTimestampMs,
  getNominalTimeframeDurationSec,
} from '../../utils/timeframe';
import { usesLogicalOrderflowTimeMap } from '../../chart-engine/chart-type-switcher';
import { useAppStore } from '../../store/useAppStore';
import {
  matchesOrderflowTarget,
  normalizeOrderflowProvider,
} from '../../utils/orderflowTarget';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import type {
  CanonicalCandle,
  ChartType,
  FootprintCandle,
  Instrument,
  Timeframe,
  TimeSalesTradeRecord,
} from '../../types/market';
import {
  VOLUME_BUBBLES_DAY_MS as DAY_MS,
  VOLUME_BUBBLES_MIN_LOOKBACK_DAYS as MIN_LOOKBACK_DAYS,
  computeVolumeBubbles,
  declutterAndPositionBubbles,
  formatBubblePrice,
  formatBubbleTimestamp,
  formatCompactNotional,
  isForexInstrument,
  normalizeAndDeduplicateBubbleTrades,
  type BubbleCandidate,
  type PersistedLargeOrderBubble,
  type PositionedBubble,
  type StoredBubbleTrade,
} from '../../chart-engine/volume-bubbles';
import { playBigTradeChime } from '../../utils/bigTradesAudio';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
import {
  drawBubblesToCanvas,
  hitTestCanvasBubble,
  type CanvasBubbleRenderStyle,
} from './bubble-layout';

export interface VolumeBubblesOverlayHandle {
  syncNow: (useFlushSync?: boolean) => void;
  getRenderedBubbles: () => readonly PositionedBubble[];
}

interface VolumeBubblesOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
  footprintCandlesMapRef: React.MutableRefObject<Map<number, FootprintCandle>>;
  instrument: Instrument | null;
  selectedSymbol: string;
  timeframe?: Timeframe;
  activeChartType?: ChartType;
  footprintVersion?: number;
  hidden?: boolean;
  svgTick: number;
}

const sourceTag = (b: PositionedBubble): string => {
  if (b.source === 'WHALE_ALERT') return 'WHALE PRINT';
  if (b.source === 'LIVE_TRADE') {
    return b.isSweep && b.priceLevelsSwept >= 2
      ? `SWEEP · ${b.priceLevelsSwept} LVLS`
      : 'LIVE TAPE';
  }
  if (b.source === 'FOOTPRINT_CLUSTER') return 'FOOTPRINT PEAK';
  return 'BAR SPIKE (EST)';
};

function mergeRetainedLiveTrades(
  prev: StoredBubbleTrade[],
  additions: StoredBubbleTrade[],
  seenKeys: Set<string>,
): StoredBubbleTrade[] {
  const merged = [...prev, ...additions];
  let next: StoredBubbleTrade[];
  if (merged.length <= 400) {
    next = merged;
  } else {
    // Retain top 80 largest notional whale prints + 320 most recent trades so dust never evicts whales
    const recent = merged.slice(-320);
    const recentKeys = new Set(recent.map((r) => r.key));
    const olderWhales = merged
      .slice(0, -320)
      .filter((r) => !recentKeys.has(r.key))
      .sort((a, b) => b.trade.quantity * b.trade.price - a.trade.quantity * a.trade.price)
      .slice(0, 80);
    next = [...olderWhales, ...recent].sort((a, b) => a.trade.timestampMs - b.trade.timestampMs);
  }
  if (seenKeys.size > 1600) {
    const retained = new Set<string>();
    for (let i = 0; i < next.length; i++) {
      retained.add(next[i].key);
    }
    seenKeys.clear();
    for (const k of retained) {
      seenKeys.add(k);
    }
  }
  return next;
}

const EMPTY_LIVE_TRADES: StoredBubbleTrade[] = [];
const EMPTY_PERSISTED_ORDERS: PersistedLargeOrderBubble[] = [];
const EMPTY_CANONICAL_CANDLES: CanonicalCandle[] = [];
const EMPTY_FP_MAP: Map<number, FootprintCandle> = new Map();

export const VolumeBubblesOverlay = React.memo(
  forwardRef<VolumeBubblesOverlayHandle, VolumeBubblesOverlayProps>(
  function VolumeBubblesOverlay(
    {
      controllerRef,
      plotBounds,
      candles,
      footprintCandlesMapRef,
      instrument,
      selectedSymbol,
      timeframe = '1m',
      activeChartType = 'candlestick',
      footprintVersion = 0,
      hidden = false,
      svgTick,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const displayBubblesRef = useRef<PositionedBubble[]>([]);

    const showLargeOrderBubbles = useAppStore((s) => Boolean(s.chartSettings.showLargeOrderBubbles));
    const largeOrderBubblesHidden = useAppStore((s) => Boolean(s.chartSettings.largeOrderBubblesHidden));
    const bigTradesMinQty = useAppStore((s) => s.chartSettings.bigTradesMinQty ?? 0);
    const bigTradesMaxQty = useAppStore((s) => s.chartSettings.bigTradesMaxQty ?? 0);
    const bigTradesMinNotional = useAppStore((s) => s.chartSettings.bigTradesMinNotional ?? 0);
    const bigTradesLookbackDays = useAppStore((s) => s.chartSettings.bigTradesLookbackDays ?? MIN_LOOKBACK_DAYS);
    const bigTradesAggregationMs = useAppStore((s) => s.chartSettings.bigTradesAggregationMs ?? 0);
    const bigTradesSideFilter = useAppStore((s) => s.chartSettings.bigTradesSideFilter ?? 'ALL');
    const bigTradesShape = useAppStore((s) => s.chartSettings.bigTradesShape ?? 'circle');
    const bigTradesSizeMode = useAppStore((s) => s.chartSettings.bigTradesSizeMode ?? 'proportional');
    const bigTradesLabelMode = useAppStore((s) => s.chartSettings.bigTradesLabelMode ?? 'qty');
    const bigTradesMinRadius = useAppStore((s) => s.chartSettings.bigTradesMinRadius ?? 10);
    const bigTradesMaxRadius = useAppStore((s) => s.chartSettings.bigTradesMaxRadius ?? 20);
    const bigTradesWhaleHighlight = useAppStore((s) => s.chartSettings.bigTradesWhaleHighlight !== false);
    const bigTradesBuyColor = useAppStore((s) => s.chartSettings.bigTradesBuyColor ?? '#22C55E');
    const bigTradesSellColor = useAppStore((s) => s.chartSettings.bigTradesSellColor ?? '#EF4444');
    const bigTradesAudioAlert = useAppStore((s) => Boolean(s.chartSettings.bigTradesAudioAlert));
    const bigTradesOpacity = useAppStore((s) => s.chartSettings.bigTradesOpacity ?? 1);
    const priceScaleMode = useAppStore((s) => s.chartSettings.priceScaleMode);
    const logScale = useAppStore((s) => Boolean(s.chartSettings.logScale));
    const autoScale = useAppStore((s) => s.chartSettings.autoScale !== false);
    const appTheme = useAppStore((s) => s.appTheme);
    const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
    const isReplayActive = useAppStore((s) => s.isReplayActive);
    const connectionState = useAppStore((s) => s.connectionState);
    const [hoveredBubble, setHoveredBubble] = useState<PositionedBubble | null>(null);
    const hoveredBubbleRef = useRef<PositionedBubble | null>(null);
    hoveredBubbleRef.current = hoveredBubble;
    const alertedLiveKeysRef = useRef<Set<string>>(new Set());
    const hasSeededLiveAlertsRef = useRef<boolean>(false);
    const liveAlertFloorMsRef = useRef<number>(Date.now());
    const wasReplayActiveRef = useRef<boolean>(isReplayActive);
    const replayCutoffMs = useMemo(
      () => computeReplayCutoffTimestampMs(candles, isReplayActive, timeframe),
      [candles, isReplayActive, timeframe],
    );
    const targetInstrumentId = instrument?.id || selectedInstrumentId || selectedSymbol;
    const targetSymbol = instrument?.symbol || selectedSymbol;
    const providerFamily = normalizeOrderflowProvider(instrument?.dataProvider, targetInstrumentId);
    const isInrMarket =
      providerFamily === 'FYERS' ||
      String(instrument?.quoteCurrency || '').toUpperCase() === 'INR' ||
      targetSymbol.toUpperCase().endsWith('INR') ||
      targetInstrumentId.toUpperCase().startsWith('MCX:');
    const currencySymbol = isInrMarket ? '₹' : '$';
    const enabled = showLargeOrderBubbles && !isForexInstrument(instrument, targetInstrumentId);
    const enabledRef = useRef(enabled);
    enabledRef.current = enabled;
    const lastLiveTradeEventMsRef = useRef<number>(0);
    const lastViewportSigRef = useRef<string>('');
    const repaintCanvasRef = useRef<() => void>(() => {});

    useImperativeHandle(
      ref,
      () => ({
        syncNow: () => {
          const ctrl = controllerRef.current;
          if (ctrl && typeof ctrl.getViewportSyncSignature === 'function') {
            lastViewportSigRef.current = ctrl.getViewportSyncSignature();
          }
          repaintCanvasRef.current();
        },
        getRenderedBubbles: () => displayBubblesRef.current,
      }),
      [controllerRef],
    );

    // Direct controller subscription so scale mode switches (Log / % / Auto), price-axis drags,
    // and pan/zoom repaint the HiDPI canvas imperatively with ZERO React re-renders.
    const activeController = controllerRef.current;
    useEffect(() => {
      if (!enabled || !activeController) return;
      const onViewportOrScaleChanged = () => {
        if (!enabledRef.current) return;
        const nextSig =
          typeof activeController.getViewportSyncSignature === 'function'
            ? activeController.getViewportSyncSignature()
            : '';
        if (nextSig && nextSig === lastViewportSigRef.current) return;
        lastViewportSigRef.current = nextSig;
        repaintCanvasRef.current();
      };
      const unsubRange =
        typeof activeController.subscribeVisibleRangeChange === 'function'
          ? activeController.subscribeVisibleRangeChange(onViewportOrScaleChanged)
          : () => {};
      const unsubAfterPaint =
        typeof activeController.subscribeAfterPaint === 'function'
          ? activeController.subscribeAfterPaint(onViewportOrScaleChanged)
          : () => {};
      return () => {
        unsubRange();
        unsubAfterPaint();
      };
    }, [enabled, activeController]);

    const minQty = Math.max(0, Number(bigTradesMinQty) || 0);
    const maxQty = Math.max(0, Number(bigTradesMaxQty) || 0);
    const minNotional = Math.max(0, Number(bigTradesMinNotional) || 0);
    const lookbackDays = Math.max(MIN_LOOKBACK_DAYS, Number(bigTradesLookbackDays) || MIN_LOOKBACK_DAYS);
    const aggMs = Math.max(0, Number(bigTradesAggregationMs) || 0);

    // Owner-scoped state guarantees ZERO stale-symbol bubble render frame during symbol switches
    const [liveTradesState, setLiveTradesState] = useState<{ owner: string; items: StoredBubbleTrade[] }>({
      owner: targetInstrumentId,
      items: [],
    });
    const [bubbleDataRevision, setBubbleDataRevision] = useState(0);
    const bubbleRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastBubbleRefreshAtRef = useRef(Date.now());
    const [persistedState, setPersistedState] = useState<{ owner: string; items: PersistedLargeOrderBubble[] }>({
      owner: targetInstrumentId,
      items: [],
    });
    const [base1mState, setBase1mState] = useState<{ owner: string; items: CanonicalCandle[] }>({
      owner: targetInstrumentId,
      items: [],
    });
    const [history30dState, setHistory30dState] = useState<{ owner: string; items: CanonicalCandle[] }>({
      owner: targetInstrumentId,
      items: [],
    });
    const [base1mFpState, setBase1mFpState] = useState<{ owner: string; map: Map<number, FootprintCandle> }>(() => ({
      owner: targetInstrumentId,
      map: EMPTY_FP_MAP,
    }));

    const liveTrades = liveTradesState.owner === targetInstrumentId ? liveTradesState.items : EMPTY_LIVE_TRADES;
    const persistedLargeOrders = persistedState.owner === targetInstrumentId ? persistedState.items : EMPTY_PERSISTED_ORDERS;
    const base1mCandles = base1mState.owner === targetInstrumentId ? base1mState.items : EMPTY_CANONICAL_CANDLES;
    const history30dCandles = history30dState.owner === targetInstrumentId ? history30dState.items : EMPTY_CANONICAL_CANDLES;
    const base1mFpMap = base1mFpState.owner === targetInstrumentId ? base1mFpState.map : EMPTY_FP_MAP;

    const seenKeysRef = useRef<Set<string>>(new Set());
    const activeTargetRef = useRef<string>(targetInstrumentId);

    // Clear hover state whenever overlay is disabled or timeframe changes
    useEffect(() => {
      if (!enabled) {
        setHoveredBubble(null);
      }
    }, [enabled]);

    useEffect(() => {
      setHoveredBubble(null);
    }, [timeframe]);

    // Suppress stale replay-exit burst chimes when transitioning out of Replay
    useEffect(() => {
      if (wasReplayActiveRef.current && !isReplayActive) {
        hasSeededLiveAlertsRef.current = false;
        liveAlertFloorMsRef.current = Date.now();
      }
      wasReplayActiveRef.current = isReplayActive;
    }, [isReplayActive]);

    // Immediately clear cached state on instrument switch
    useEffect(() => {
      activeTargetRef.current = targetInstrumentId;
      seenKeysRef.current.clear();
      alertedLiveKeysRef.current.clear();
      hasSeededLiveAlertsRef.current = false;
      liveAlertFloorMsRef.current = Date.now();
      setHoveredBubble(null);
      setLiveTradesState({ owner: targetInstrumentId, items: [] });
      setPersistedState({ owner: targetInstrumentId, items: [] });
      setBase1mState({ owner: targetInstrumentId, items: [] });
      setHistory30dState({ owner: targetInstrumentId, items: [] });
      setBase1mFpState({ owner: targetInstrumentId, map: new Map() });
    }, [targetInstrumentId]);

    // 1. Load 30-day persisted institutional whale trades from local DuckDB/Parquet storage
    const loadedWhaleKeyRef = useRef<string>('');
    useEffect(() => {
      loadedWhaleKeyRef.current = '';
    }, [targetInstrumentId, lookbackDays, minNotional]);

    useEffect(() => {
      if (!enabled) return;
      if (typeof backendClient.fetchLargeOrders !== 'function') return;

      const whaleKey = `${targetInstrumentId}::${lookbackDays}::${minNotional}::${replayCutoffMs ?? 'live'}`;
      if (loadedWhaleKeyRef.current === whaleKey) return;

      let cancelled = false;
      const reqInstId = targetInstrumentId;
      const nowMs = replayCutoffMs ?? Date.now();
      const startTimeMs = nowMs - lookbackDays * DAY_MS;
      // Strict Bar Replay cutoff: never fetch persisted whale orders beyond replayCutoffMs
      const strictEndTimeMs = replayCutoffMs !== null ? replayCutoffMs : nowMs + DAY_MS;

      void backendClient
        .fetchLargeOrders({
          instrumentId: reqInstId,
          startTimeMs,
          endTimeMs: strictEndTimeMs,
          limit: 1500,
          minNotionalValue: minNotional > 0 ? minNotional : undefined,
        })
        ?.then((res) => {
          if (cancelled || activeTargetRef.current !== reqInstId) return;
          const rows = Array.isArray(res?.events) ? res.events : [];
          const mapped: PersistedLargeOrderBubble[] = [];
          const seenEvKeys = new Set<string>();
          for (const ev of rows) {
            if (!ev || !Number.isFinite(ev.price) || !Number.isFinite(ev.qty) || ev.qty <= 0 || ev.price <= 0) {
              continue;
            }
            if (replayCutoffMs !== null && ev.timestampMs > replayCutoffMs) {
              continue;
            }
            const side = ev.side === 'SELL' ? 'SELL' : 'BUY';
            const key = `whale:${ev.eventId || `${ev.timestampMs}:${ev.price}:${ev.qty}:${side}`}`;
            if (seenEvKeys.has(key)) continue;
            seenEvKeys.add(key);
            mapped.push({
              key,
              side,
              qty: ev.qty,
              price: ev.price,
              notionalValue: Number.isFinite(ev.notionalValue) && ev.notionalValue > 0 ? ev.notionalValue : ev.price * ev.qty,
              timestampMs: ev.timestampMs,
            });
          }
          setPersistedState({ owner: reqInstId, items: mapped });
          if (rows.length > 0 || connectionState === 'CONNECTED') {
            loadedWhaleKeyRef.current = whaleKey;
          }
        })
        ?.catch(() => {});

      return () => {
        cancelled = true;
      };
    }, [enabled, targetInstrumentId, lookbackDays, minNotional, replayCutoffMs, connectionState]);

    // 2. Fetch timeframe-independent base 1m candles + 1m Footprint clusters (recent intraday precision)
    //    AND 30-day 1h institutional baseline candles (so bubbles cover >= 30 full days on every timeframe)
    const hasRealCandles = candles.length >= 2;
    const chartSpanMs = useMemo(() => {
      if (candles.length < 2) return 0;
      return Math.max(0, candles[candles.length - 1].openTimeMs - candles[0].openTimeMs);
    }, [candles]);
    const loaded1mKeyRef = useRef<string>('');
    const base1mRetryCountRef = useRef<number>(0);
    const loaded30dKeyRef = useRef<string>('');
    useEffect(() => {
      loaded1mKeyRef.current = '';
      base1mRetryCountRef.current = 0;
      loaded30dKeyRef.current = '';
    }, [targetInstrumentId, targetSymbol, instrument?.dataProvider, lookbackDays]);

    useEffect(() => {
      if (!enabled || !hasRealCandles || timeframe === '1m') {
        return;
      }

      const fetchKey = `${targetInstrumentId}::${targetSymbol}::${instrument?.dataProvider ?? ''}::${replayCutoffMs ?? 'live'}`;
      if (loaded1mKeyRef.current === fetchKey) {
        return;
      }

      let cancelled = false;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      const reqInstId = targetInstrumentId;
      const reqSymbol = targetSymbol;

      const loadBase1m = async () => {
        let gotBase1m = false;
        let gotBase1mFp = false;
        try {
          if (typeof backendClient.fetchCandles === 'function') {
            const resp = await backendClient.fetchCandles({
              instrumentId: reqInstId,
              symbol: reqSymbol,
              timeframe: '1m',
              limit: 500,
              autoBackfill: true,
              ...(replayCutoffMs !== null ? { endTimeMs: replayCutoffMs } : {}),
            });
            if (
              !cancelled &&
              activeTargetRef.current === reqInstId &&
              Array.isArray(resp?.candles) &&
              resp.candles.length > 0
            ) {
              setBase1mState({ owner: reqInstId, items: resp.candles });
              gotBase1m = resp.candles.length >= 20;
            }
          }
        } catch {
          // Retain fallback to active chart candles gracefully
        }

        try {
          const isOrderflowProvider =
            providerFamily === 'BINANCE' || providerFamily === 'COINDCX' || providerFamily === 'FYERS';
          if (isOrderflowProvider && typeof backendClient.fetchFootprintClusters === 'function') {
            const fpResp = await backendClient.fetchFootprintClusters({
              instrumentId: reqInstId,
              symbol: reqSymbol,
              timeframe: '1m',
              limit: 260,
              ...(replayCutoffMs !== null ? { endTimeMs: replayCutoffMs } : {}),
            });
            if (
              !cancelled &&
              activeTargetRef.current === reqInstId &&
              Array.isArray(fpResp?.candles) &&
              fpResp.candles.length > 0
            ) {
              const nextMap = new Map<number, FootprintCandle>();
              for (const c of fpResp.candles) {
                nextMap.set(c.candleOpenMs, c);
              }
              setBase1mFpState({ owner: reqInstId, map: nextMap });
              gotBase1mFp = true;
            }
          }
        } catch {
          // Optional historical 1m footprint fetch
        }
        if (cancelled || activeTargetRef.current !== reqInstId) return;

        if (gotBase1m) {
          loaded1mKeyRef.current = fetchKey;
          base1mRetryCountRef.current = 0;
        } else if (base1mRetryCountRef.current < 2) {
          // Retry briefly when background sync (e.g. Forex catch-up) delayed initial 1m backfill
          base1mRetryCountRef.current += 1;
          retryTimer = setTimeout(() => {
            if (!cancelled && activeTargetRef.current === reqInstId && loaded1mKeyRef.current !== fetchKey) {
              void loadBase1m();
            }
          }, 5_000);
        } else if (gotBase1mFp) {
          loaded1mKeyRef.current = fetchKey;
        }
      };

      void loadBase1m();
      return () => {
        cancelled = true;
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
      };
    }, [enabled, hasRealCandles, timeframe, targetInstrumentId, targetSymbol, instrument?.dataProvider, providerFamily, replayCutoffMs, connectionState]);

    // Fetch 30-day 1h historical baseline whenever chart spans > 6 hours (runs once per symbol/lookback, never on every tick!)
    const latestChartMsRef = useRef<number>(Date.now());
    if (candles.length > 0) {
      latestChartMsRef.current = candles[candles.length - 1].openTimeMs;
    }
    const needs30dHistory = enabled && hasRealCandles && chartSpanMs >= 6 * 3_600_000;

    useEffect(() => {
      if (!needs30dHistory) {
        return;
      }
      if (typeof backendClient.fetchCandles !== 'function') return;

      const key30d = `${targetInstrumentId}::${lookbackDays}::${replayCutoffMs ?? 'live'}`;
      if (loaded30dKeyRef.current === key30d) return;
      loaded30dKeyRef.current = key30d;

      let cancelled = false;
      let resolved = false;
      const reqInstId = targetInstrumentId;
      const reqSymbol = targetSymbol;
      const latestChartMs = replayCutoffMs ?? latestChartMsRef.current;
      const startTimeMs = latestChartMs - lookbackDays * DAY_MS;
      const barCount = Math.min(2000, Math.max(720, lookbackDays * 24));
      const strict30dEndMs = replayCutoffMs !== null ? replayCutoffMs : latestChartMs + 3_600_000;

      void backendClient
        .fetchCandles({
          instrumentId: reqInstId,
          symbol: reqSymbol,
          timeframe: '1h',
          limit: barCount,
          startTimeMs,
          endTimeMs: strict30dEndMs,
        })
        ?.then((resp) => {
          resolved = true;
          if (
            !cancelled &&
            activeTargetRef.current === reqInstId &&
            Array.isArray(resp?.candles) &&
            resp.candles.length > 0
          ) {
            setHistory30dState({ owner: reqInstId, items: resp.candles });
          } else if (!cancelled && loaded30dKeyRef.current === key30d) {
            loaded30dKeyRef.current = '';
          }
        })
        ?.catch(() => {
          if (loaded30dKeyRef.current === key30d) {
            loaded30dKeyRef.current = '';
          }
        });

      return () => {
        cancelled = true;
        if (!resolved && loaded30dKeyRef.current === key30d) {
          loaded30dKeyRef.current = '';
        }
      };
    }, [needs30dHistory, targetInstrumentId, targetSymbol, lookbackDays, replayCutoffMs, connectionState]);

    // 3. Real-time IPC stream listener (`live_large_order_alert` & `live_trade_update`) with 400ms batching
    useEffect(() => {
      if (!enabled || isReplayActive) return;
      if (typeof window === 'undefined' || !window.insiderview?.stream?.onEvent) return;

      const reqInstId = targetInstrumentId;
      const targetSpec = {
        instrumentId: targetInstrumentId,
        symbol: targetSymbol,
        provider: providerFamily,
        productType: instrument?.productType,
      };

      const pendingRawTrades: TimeSalesTradeRecord[] = [];
      const pendingWhales: PersistedLargeOrderBubble[] = [];
      let flushTimer: ReturnType<typeof setTimeout> | null = null;

      const scheduleFlush = () => {
        if (flushTimer !== null) return;
        flushTimer = setTimeout(() => {
          flushTimer = null;
          if (activeTargetRef.current !== reqInstId) {
            pendingRawTrades.length = 0;
            pendingWhales.length = 0;
            return;
          }
          if (pendingRawTrades.length > 0) {
            const rawBatch = pendingRawTrades.splice(0, pendingRawTrades.length);
            const additions = normalizeAndDeduplicateBubbleTrades(rawBatch, seenKeysRef.current);
            if (additions.length > 0) {
              setLiveTradesState((prev) => ({
                owner: reqInstId,
                items: mergeRetainedLiveTrades(
                  prev.owner === reqInstId ? prev.items : [],
                  additions,
                  seenKeysRef.current,
                ),
              }));
            }
          }
          if (pendingWhales.length > 0) {
            const wBatch = pendingWhales.splice(0, pendingWhales.length);
            mirrorWhalesToCloudArchive(
              wBatch.map((w) => ({
                eventId: w.key.replace(/^whale:/, ''),
                instrumentId: reqInstId,
                symbol: targetSymbol,
                provider: providerFamily,
                timestampMs: w.timestampMs,
                price: w.price,
                qty: w.qty,
                notionalValue: w.notionalValue,
                side: w.side,
              })),
            );
            setPersistedState((prev) => {
              const baseItems = prev.owner === reqInstId ? prev.items : [];
              const existingKeys = new Set(baseItems.map((p) => p.key));
              const fresh = wBatch.filter((w) => !existingKeys.has(w.key));
              if (fresh.length === 0) return prev;
              return { owner: reqInstId, items: [...baseItems, ...fresh].slice(-1500) };
            });
          }
        }, 400);
      };

      const unsubscribe = window.insiderview.stream.onEvent((event) => {
        if (!event?.payload || activeTargetRef.current !== reqInstId) return;

        if (event.type === 'live_large_order_alert') {
          const ev = event.payload as Record<string, unknown>;
          if (
            !matchesOrderflowTarget(
              {
                instrumentId: typeof ev.instrumentId === 'string' ? ev.instrumentId : undefined,
                symbol: typeof ev.symbol === 'string' ? ev.symbol : undefined,
                provider: typeof ev.provider === 'string' ? ev.provider : undefined,
              },
              targetSpec,
            )
          ) {
            return;
          }
          const price = Number(ev.price);
          const qty = Number(ev.qty);
          const timestampMs = Number(ev.timestampMs || Date.now());
          if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty <= 0) return;
          const key = `whale:${String(ev.eventId || `${timestampMs}:${price}:${qty}:${ev.side === 'SELL' ? 'SELL' : 'BUY'}`)}`;
          pendingWhales.push({
            key,
            side: ev.side === 'SELL' ? 'SELL' : 'BUY',
            qty,
            price,
            notionalValue: Number(ev.notionalValue) || price * qty,
            timestampMs,
          });
          scheduleFlush();
        } else if (event.type === 'live_trade_update') {
          const rawTr = event.payload as unknown as Record<string, unknown>;
          const trPrice = Number(rawTr?.price);
          const trQty = Number(rawTr?.quantity !== undefined ? rawTr.quantity : rawTr?.qty);
          if (
            !rawTr ||
            !Number.isFinite(trPrice) ||
            !Number.isFinite(trQty) ||
            trPrice <= 0 ||
            trQty <= 0 ||
            !matchesOrderflowTarget(
              {
                instrumentId: typeof rawTr.instrumentId === 'string' ? rawTr.instrumentId : undefined,
                symbol: typeof rawTr.symbol === 'string' ? rawTr.symbol : undefined,
                provider: typeof rawTr.provider === 'string' ? rawTr.provider : undefined,
                productType: typeof rawTr.productType === 'string' ? rawTr.productType : undefined,
              },
              targetSpec,
            )
          ) {
            return;
          }
          const rawSide = String(rawTr.aggressorSide ?? rawTr.side ?? 'UNCLASSIFIED').toUpperCase();
          const tr: TimeSalesTradeRecord = {
            ...(rawTr as unknown as TimeSalesTradeRecord),
            price: trPrice,
            quantity: trQty,
            timestampMs: Number.isFinite(Number(rawTr.timestampMs)) ? Number(rawTr.timestampMs) : Date.now(),
            aggressorSide: rawSide === 'BUY' ? 'BUY' : rawSide === 'SELL' ? 'SELL' : 'UNCLASSIFIED',
            hasExplicitTradeId: Boolean(rawTr.hasExplicitTradeId ?? rawTr.tradeId),
          };
          lastLiveTradeEventMsRef.current = Date.now();
          pendingRawTrades.push(tr);
          scheduleFlush();
        }
      });

      return () => {
        unsubscribe();
        if (flushTimer !== null) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
      };
    }, [enabled, isReplayActive, targetInstrumentId, targetSymbol, providerFamily, instrument?.productType]);

    // 4. Poll live Time & Sales with per-effect in-flight mutex & provider-isolated race protection (paused in Replay)
    useEffect(() => {
      if (!enabled || isReplayActive) {
        return;
      }

      let cancelled = false;
      let localInFlight = false;
      const reqInstId = targetInstrumentId;
      const reqSymbol = targetSymbol;
      const targetSpec = {
        instrumentId: targetInstrumentId,
        symbol: targetSymbol,
        provider: providerFamily,
        productType: instrument?.productType,
      };

      const pollOnce = async () => {
        if (cancelled || localInFlight) return;
        localInFlight = true;
        try {
          const resp = await backendClient.fetchTimeSales({
            instrumentId: reqInstId,
            symbol: reqSymbol,
            limit: 120,
            seedRecent: true,
          });
          if (cancelled || activeTargetRef.current !== reqInstId) {
            return;
          }
          if (
            resp?.instrumentId &&
            !matchesOrderflowTarget(
              {
                instrumentId: resp.instrumentId,
                symbol: resp.symbol,
                provider: resp.provider,
                productType: resp.productType,
              },
              targetSpec,
            )
          ) {
            return;
          }
          const incoming = Array.isArray(resp?.trades) ? resp.trades : [];
          if (incoming.length === 0) return;

          const additions = normalizeAndDeduplicateBubbleTrades(incoming, seenKeysRef.current);

          if (additions.length > 0) {
            setLiveTradesState((prev) => ({
              owner: reqInstId,
              items: mergeRetainedLiveTrades(
                prev.owner === reqInstId ? prev.items : [],
                additions,
                seenKeysRef.current,
              ),
            }));
          }
        } catch {
          // Preserve existing rendered bubbles on transient API/network errors
        } finally {
          localInFlight = false;
        }
      };

      void pollOnce();
      const timer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        if (Date.now() - lastLiveTradeEventMsRef.current < 4000) return;
        void pollOnce();
      }, 3000);

      return () => {
        cancelled = true;
        window.clearInterval(timer);
      };
    }, [enabled, isReplayActive, targetInstrumentId, targetSymbol, providerFamily, instrument?.productType]);

    const firstCandleMs = candles.length > 0 ? candles[0].openTimeMs : 0;
    const lastCandle = candles.length > 0 ? candles[candles.length - 1] : null;
    const lastCandleMs = lastCandle ? lastCandle.openTimeMs : 0;
    const candleStructuralKey = `${candles.length}:${firstCandleMs}:${lastCandleMs}:${candles.length <= 2 && lastCandle ? lastCandle.volume : 0}`;
    const candlesRef = useRef(candles);
    candlesRef.current = candles;
    // Live tape and footprint updates arrive faster than this historical scan needs to run.
    // Coalesce only the bubble calculation; ingestion and the footprint canvas remain live.
    const bubbleRefreshIntervalMs =
      rendererFrameCapController.getHardwareProfile() === 'low-resource'
        ? 1000
        : rendererFrameCapController.getHardwareProfile() === 'balanced'
          ? 500
          : 250;
    useEffect(() => {
      if (!enabled || isReplayActive || bubbleRefreshTimerRef.current !== null) return;
      const elapsed = Date.now() - lastBubbleRefreshAtRef.current;
      const refresh = () => {
        bubbleRefreshTimerRef.current = null;
        lastBubbleRefreshAtRef.current = Date.now();
        setBubbleDataRevision((revision) => revision + 1);
      };
      if (elapsed >= bubbleRefreshIntervalMs) refresh();
      else bubbleRefreshTimerRef.current = setTimeout(refresh, bubbleRefreshIntervalMs - elapsed);
    }, [enabled, isReplayActive, liveTrades, footprintVersion, bubbleRefreshIntervalMs]);

    useEffect(() => () => {
      if (bubbleRefreshTimerRef.current !== null) clearTimeout(bubbleRefreshTimerRef.current);
      bubbleRefreshTimerRef.current = null;
    }, []);

    const precomputedIntervalMs = useMemo(() => {
      void candleStructuralKey;
      const nominalSec = getNominalTimeframeDurationSec(timeframe);
      if (nominalSec && nominalSec > 0) return nominalSec * 1000;
      const cur = candlesRef.current;
      if (cur.length >= 2) {
        const diff = cur[cur.length - 1].openTimeMs - cur[cur.length - 2].openTimeMs;
        if (diff > 0) return diff;
      }
      return 60_000;
    }, [candleStructuralKey, timeframe]);

    // STAGE 1: Data-only memo delegated to dedicated Volume Bubbles Engine. High-rate
    // trade/footprint changes are coalesced by bubbleDataRevision above.
    const bubbleCandidates = useMemo<BubbleCandidate[]>(() => {
      if (!enabled) return [];
      void candleStructuralKey;
      void bubbleDataRevision;
      return computeVolumeBubbles({
        candles: candlesRef.current,
        timeframe,
        liveTrades,
        persistedLargeOrders,
        base1mCandles,
        history30dCandles,
        base1mFpMap,
        chartFpMap: footprintCandlesMapRef.current,
        minQty,
        maxQty,
        minNotional,
        sideFilter: bigTradesSideFilter,
        labelMode: bigTradesLabelMode,
        whaleHighlight: bigTradesWhaleHighlight,
        lookbackDays,
        aggregationMs: aggMs,
        replayCutoffMs,
        isInrMarket,
        currencySymbol,
      }).candidates;
    }, [
      enabled,
      targetInstrumentId,
      persistedLargeOrders,
      candleStructuralKey,
      timeframe,
      base1mCandles,
      history30dCandles,
      base1mFpMap,
      footprintCandlesMapRef,
      bubbleDataRevision,
      minQty,
      maxQty,
      minNotional,
      bigTradesSideFilter,
      bigTradesLabelMode,
      bigTradesWhaleHighlight,
      lookbackDays,
      aggMs,
      replayCutoffMs,
      isInrMarket,
      currencySymbol,
    ]);

    // Audio chime ONLY on truly new live prints occurring after the current live session started (never on async seed or Replay exit)
    useEffect(() => {
      if (!enabled || !bigTradesAudioAlert || isReplayActive) return;
      const liveCandidates = bubbleCandidates.filter((c) => c.isLivePrint);
      if (!hasSeededLiveAlertsRef.current) {
        hasSeededLiveAlertsRef.current = true;
        for (const c of liveCandidates) {
          alertedLiveKeysRef.current.add(c.key);
        }
        return;
      }
      const floorMs = liveAlertFloorMsRef.current - 5_000;
      let newestFresh: BubbleCandidate | null = null;
      for (const c of liveCandidates) {
        if (alertedLiveKeysRef.current.has(c.key)) continue;
        alertedLiveKeysRef.current.add(c.key);
        if (c.timestampMs < floorMs) continue;
        if (!newestFresh || (c.notional ?? c.qty * c.price) > (newestFresh.notional ?? newestFresh.qty * newestFresh.price)) {
          newestFresh = c;
        }
      }
      if (alertedLiveKeysRef.current.size > 1000) {
        alertedLiveKeysRef.current = new Set(liveCandidates.map((c) => c.key));
      }
      if (newestFresh) {
        playBigTradeChime(newestFresh.side, Boolean(newestFresh.isWhale), { channel: 'bubbles' });
      }
    }, [enabled, bigTradesAudioAlert, isReplayActive, bubbleCandidates]);

    const isDerivedChart = usesLogicalOrderflowTimeMap(activeChartType);

    // STAGE 2: Imperative HiDPI Canvas projection & painting (< 0.3ms on 60/120Hz pan/zoom & Log/% scale toggle!)
    const marketContext = useMemo(
      () => ({
        symbol: targetSymbol,
        provider: instrument?.dataProvider ?? providerFamily,
        instrumentId: targetInstrumentId,
        assetCategory: instrument?.assetCategory ?? null,
      }),
      [targetSymbol, instrument?.dataProvider, instrument?.assetCategory, providerFamily, targetInstrumentId],
    );

    const canvasVisible = enabled && !hidden && !largeOrderBubblesHidden;
    const layerOpacity =
      typeof bigTradesOpacity === 'number' && Number.isFinite(bigTradesOpacity)
        ? Math.max(0.1, Math.min(1, bigTradesOpacity))
        : 1;

    const renderParamsRef = useRef<{
      visible: boolean;
      candidates: BubbleCandidate[];
      candles: CanonicalCandle[];
      plotBounds: { left: number; top: number; width: number; height: number };
      minQty: number;
      sizeMode: typeof bigTradesSizeMode;
      minRadius: number;
      maxRadius: number;
      isDerivedChart: boolean;
      precomputedIntervalMs: number;
      timeframe: Timeframe;
      marketContext: typeof marketContext;
      style: CanvasBubbleRenderStyle;
    }>({
      visible: canvasVisible,
      candidates: bubbleCandidates,
      candles,
      plotBounds,
      minQty,
      sizeMode: bigTradesSizeMode,
      minRadius: bigTradesMinRadius,
      maxRadius: bigTradesMaxRadius,
      isDerivedChart,
      precomputedIntervalMs,
      timeframe,
      marketContext,
      style: {
        shape: bigTradesShape,
        whaleHighlight: bigTradesWhaleHighlight,
        buyColor: bigTradesBuyColor,
        sellColor: bigTradesSellColor,
        opacity: layerOpacity,
      },
    });

    renderParamsRef.current = {
      visible: canvasVisible,
      candidates: bubbleCandidates,
      candles,
      plotBounds,
      minQty,
      sizeMode: bigTradesSizeMode,
      minRadius: bigTradesMinRadius,
      maxRadius: bigTradesMaxRadius,
      isDerivedChart,
      precomputedIntervalMs,
      timeframe,
      marketContext,
      style: {
        shape: bigTradesShape,
        whaleHighlight: bigTradesWhaleHighlight,
        buyColor: bigTradesBuyColor,
        sellColor: bigTradesSellColor,
        opacity: layerOpacity,
      },
    };

    const recomputeAndPaintCanvas = useCallback(() => {
      const p = renderParamsRef.current;
      const positioned =
        p.visible && p.candidates.length > 0
          ? declutterAndPositionBubbles(p.candidates, {
              candles: p.candles,
              controller: controllerRef.current,
              plotBounds: p.plotBounds,
              minQty: p.minQty,
              sizeMode: p.sizeMode,
              minRadius: p.minRadius,
              maxRadius: p.maxRadius,
              isDerivedChart: p.isDerivedChart,
              precomputedIntervalMs: p.precomputedIntervalMs,
              timeframe: p.timeframe,
              marketContext: p.marketContext,
            })
          : [];
      displayBubblesRef.current = positioned;
      drawBubblesToCanvas(canvasRef.current, p.plotBounds, positioned, p.visible, p.style);

      // Keep hover HUD synchronized if the currently hovered bubble moved or scrolled out of view
      const prevHovered = hoveredBubbleRef.current;
      if (prevHovered) {
        const updated = positioned.find((b) => b.key === prevHovered.key) ?? null;
        if (
          !updated ||
          Math.abs(updated.x - prevHovered.x) > 0.5 ||
          Math.abs(updated.y - prevHovered.y) > 0.5
        ) {
          setHoveredBubble(updated);
        }
      }
    }, [controllerRef]);

    repaintCanvasRef.current = recomputeAndPaintCanvas;

    useLayoutEffect(() => {
      void svgTick;
      void priceScaleMode;
      void logScale;
      void autoScale;
      recomputeAndPaintCanvas();
    }, [
      recomputeAndPaintCanvas,
      canvasVisible,
      bubbleCandidates,
      candles,
      plotBounds,
      minQty,
      bigTradesSizeMode,
      bigTradesMinRadius,
      bigTradesMaxRadius,
      isDerivedChart,
      precomputedIntervalMs,
      timeframe,
      marketContext,
      bigTradesShape,
      bigTradesWhaleHighlight,
      bigTradesBuyColor,
      bigTradesSellColor,
      layerOpacity,
      priceScaleMode,
      logScale,
      autoScale,
      svgTick,
    ]);

    // Zero-overhead passive hover hit-testing on the chart container without stealing pointer events from pan/zoom
    useEffect(() => {
      if (!canvasVisible) return;
      const canvas = canvasRef.current;
      const host = canvas?.parentElement;
      if (!canvas || !host) return;

      const onMouseMove = (e: MouseEvent) => {
        const bubbles = displayBubblesRef.current;
        if (bubbles.length === 0) {
          if (hoveredBubbleRef.current !== null) setHoveredBubble(null);
          return;
        }
        const rect = canvas.getBoundingClientRect();
        const localX = e.clientX - rect.left;
        const localY = e.clientY - rect.top;
        if (localX < 0 || localY < 0 || localX > rect.width || localY > rect.height) {
          if (hoveredBubbleRef.current !== null) setHoveredBubble(null);
          return;
        }
        const matched = hitTestCanvasBubble(bubbles, localX, localY);
        const prevKey = hoveredBubbleRef.current?.key ?? null;
        const nextKey = matched?.key ?? null;
        if (prevKey !== nextKey) {
          setHoveredBubble(matched);
        }
      };

      const onMouseLeave = () => {
        if (hoveredBubbleRef.current !== null) setHoveredBubble(null);
      };

      host.addEventListener('mousemove', onMouseMove, { passive: true });
      host.addEventListener('mouseleave', onMouseLeave, { passive: true });
      return () => {
        host.removeEventListener('mousemove', onMouseMove);
        host.removeEventListener('mouseleave', onMouseLeave);
      };
    }, [canvasVisible]);

    const isLight = appTheme === 'light';
    const plotW = plotBounds.width || 600;
    const preferLeftHud = hoveredBubble ? hoveredBubble.x + hoveredBubble.radius + 224 > plotW : false;
    const hudLeft = hoveredBubble
      ? Math.max(
          (plotBounds.left ?? 0) + 8,
          Math.min(
            (plotBounds.left ?? 0) + plotW - 224,
            preferLeftHud
              ? (plotBounds.left ?? 0) + hoveredBubble.x - hoveredBubble.radius - 218
              : (plotBounds.left ?? 0) + hoveredBubble.x + hoveredBubble.radius + 10,
          ),
        )
      : 0;
    const hudTop = hoveredBubble
      ? Math.max(
          (plotBounds.top ?? 0) + 8,
          Math.min(
            (plotBounds.top ?? 0) + (plotBounds.height || 400) - 134,
            (plotBounds.top ?? 0) + hoveredBubble.y - 52,
          ),
        )
      : 0;

    const showHoveredSplit =
      hoveredBubble !== null &&
      Number.isFinite(hoveredBubble.buyRatio) &&
      hoveredBubble.buyRatio > 0.01 &&
      hoveredBubble.buyRatio < 0.99;
    const buyPct = hoveredBubble ? Math.round(hoveredBubble.buyRatio * 100) : 0;
    const sellPct = hoveredBubble ? Math.max(0, 100 - buyPct) : 0;
    const netDeltaPct = buyPct - sellPct;

    return (
      <>
        <canvas
          ref={canvasRef}
          data-testid="volume-bubbles-overlay"
          data-renderer="canvas"
          style={{
            position: 'absolute',
            top: plotBounds.top ?? 0,
            left: plotBounds.left ?? 0,
            width: plotBounds.width || '100%',
            height: plotBounds.height || '100%',
            pointerEvents: 'none',
            zIndex: 15,
            opacity: layerOpacity,
            contain: 'strict',
          }}
        />
        {canvasVisible && hoveredBubble && (
          <div
            data-testid="bigtrade-hover-hud"
            style={{
              position: 'absolute',
              left: hudLeft,
              top: hudTop,
              zIndex: 42,
              pointerEvents: 'none',
              minWidth: 208,
              padding: '7px 10px',
              borderRadius: 8,
              background: isLight ? 'rgba(255,255,255,0.96)' : 'rgba(13, 18, 29, 0.94)',
              border: `1px solid ${hoveredBubble.isWhale ? 'rgba(251, 191, 36, 0.6)' : hoveredBubble.side === 'BUY' ? 'rgba(34, 197, 94, 0.45)' : 'rgba(239, 68, 68, 0.45)'}`,
              boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
              backdropFilter: 'blur(8px)',
              color: isLight ? '#0f172a' : '#e2e8f0',
              fontSize: 11,
              fontFamily: 'var(--font-ui)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
              <span
                style={{
                  fontWeight: 700,
                  fontSize: 10.5,
                  color: hoveredBubble.side === 'BUY' ? bigTradesBuyColor : bigTradesSellColor,
                }}
              >
                {hoveredBubble.side === 'BUY' ? '▲ BIG BUY' : '▼ BIG SELL'}
                {hoveredBubble.isWhale ? ' · WHALE' : ''}
              </span>
              <span
                style={{
                  fontSize: 9,
                  fontWeight: 600,
                  padding: '1px 5px',
                  borderRadius: 4,
                  background: isLight ? 'rgba(15,23,42,0.06)' : 'rgba(148,163,184,0.14)',
                  color: isLight ? '#475569' : '#94a3b8',
                }}
              >
                {sourceTag(hoveredBubble)}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', rowGap: 2, columnGap: 10, fontSize: 10.5 }}>
              <span style={{ opacity: 0.65 }}>Price</span>
              <span style={{ textAlign: 'right', fontWeight: 600 }}>{formatBubblePrice(hoveredBubble.price, instrument?.pricePrecision ?? 4)}</span>
              <span style={{ opacity: 0.65 }}>Size</span>
              <span style={{ textAlign: 'right', fontWeight: 600 }}>
                {hoveredBubble.qty >= 100 ? hoveredBubble.qty.toLocaleString('en-US', { maximumFractionDigits: 2 }) : hoveredBubble.qty.toFixed(3)}
                {hoveredBubble.fillCount > 1 ? ` (${hoveredBubble.fillCount} fills)` : ''}
              </span>
              <span style={{ opacity: 0.65 }}>Notional</span>
              <span style={{ textAlign: 'right', fontWeight: 700, color: hoveredBubble.isWhale ? '#FBBF24' : undefined }}>
                {formatCompactNotional(hoveredBubble.notional, currencySymbol) || '—'}
              </span>
              <span style={{ opacity: 0.65 }}>Time</span>
              <span style={{ textAlign: 'right', opacity: 0.85 }}>{formatBubbleTimestamp(hoveredBubble.timestampMs, true)}</span>
            </div>
            {showHoveredSplit && (
              <div style={{ marginTop: 6, paddingTop: 5, borderTop: isLight ? '1px solid rgba(15,23,42,0.08)' : '1px solid rgba(148,163,184,0.14)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, marginBottom: 3 }}>
                  <span style={{ color: bigTradesBuyColor, fontWeight: 600 }}>{buyPct}% Buy</span>
                  <span style={{ opacity: 0.75, fontWeight: 600 }}>
                    {netDeltaPct > 0 ? `Δ +${netDeltaPct}%` : netDeltaPct < 0 ? `Δ ${netDeltaPct}%` : 'Δ 0%'}
                  </span>
                  <span style={{ color: bigTradesSellColor, fontWeight: 600 }}>{sellPct}% Sell</span>
                </div>
                <div
                  style={{
                    display: 'flex',
                    width: '100%',
                    height: 4,
                    borderRadius: 99,
                    overflow: 'hidden',
                    background: isLight ? 'rgba(15,23,42,0.1)' : 'rgba(148,163,184,0.2)',
                  }}
                >
                  <div style={{ width: `${buyPct}%`, background: bigTradesBuyColor }} />
                  <div style={{ width: `${sellPct}%`, background: bigTradesSellColor }} />
                </div>
              </div>
            )}
          </div>
        )}
      </>
    );
  }),
);
