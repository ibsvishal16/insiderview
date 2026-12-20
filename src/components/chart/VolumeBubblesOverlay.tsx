import React, {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { backendClient } from '../../services/backend-client';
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
import { SvgBubbleLayer } from './bubble-layout';

export interface VolumeBubblesOverlayHandle {
  syncNow: (useFlushSync?: boolean) => void;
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

const sourceTag = (src: PositionedBubble['source']): string => {
  if (src === 'WHALE_ALERT') return 'WHALE PRINT';
  if (src === 'LIVE_TRADE') return 'LIVE TAPE';
  if (src === 'FOOTPRINT_CLUSTER') return 'FOOTPRINT PEAK';
  return 'VOLUME SPIKE';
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

const getBubbleItemTestId = (b: PositionedBubble): string =>
  b.isLivePrint
    ? b.side === 'BUY'
      ? 'chart-3d-ball-buy'
      : 'chart-3d-ball-sell'
    : b.side === 'BUY'
      ? 'chart-volume-bubble-buy'
      : 'chart-volume-bubble-sell';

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
    const rawUid = useId();
    const scopeId = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');

    const showLargeOrderBubbles = useAppStore((s) => Boolean(s.chartSettings.showLargeOrderBubbles));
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
    const [hoveredBubbleKey, setHoveredBubbleKey] = useState<string | null>(null);
    const handleHoverBubble = useCallback((b: PositionedBubble | null) => {
      setHoveredBubbleKey(b ? b.key : null);
    }, []);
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
    const [paintTick, setPaintTick] = useState(0);
    const isCommittingRef = useRef(true);
    isCommittingRef.current = true;
    const lastLiveTradeEventMsRef = useRef<number>(0);
    const lastViewportSigRef = useRef<string>('');

    useLayoutEffect(() => {
      isCommittingRef.current = false;
    });

    const scheduleCoalescedPaint = useCallback((useFlushSync = false) => {
      if (!enabledRef.current) return;
      const bump = () => setPaintTick((t) => (t + 1) % 1_000_000_000);
      if (useFlushSync && !isCommittingRef.current) {
        try {
          flushSync(bump);
          return;
        } catch {
          // Fall back to scheduled update if called from an unsupported lifecycle context
        }
      }
      bump();
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        syncNow: (useFlushSync = false) => {
          const ctrl = controllerRef.current;
          if (ctrl && typeof ctrl.getViewportSyncSignature === 'function') {
            lastViewportSigRef.current = ctrl.getViewportSyncSignature();
          }
          scheduleCoalescedPaint(useFlushSync);
        },
      }),
      [controllerRef, scheduleCoalescedPaint],
    );

    // Direct controller subscription so scale mode switches (Log / % / Auto), price-axis drags,
    // and pan/zoom always re-project Volume Bubbles immediately even if mounted outside workspace.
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
        scheduleCoalescedPaint(false);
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
    }, [enabled, activeController, scheduleCoalescedPaint]);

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
        setHoveredBubbleKey(null);
      }
    }, [enabled]);

    useEffect(() => {
      setHoveredBubbleKey(null);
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
      setHoveredBubbleKey(null);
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
    const loaded30dKeyRef = useRef<string>('');
    useEffect(() => {
      loaded1mKeyRef.current = '';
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
      const reqInstId = targetInstrumentId;
      const reqSymbol = targetSymbol;

      const loadBase1m = async () => {
        let anySuccess = false;
        try {
          if (typeof backendClient.fetchCandles === 'function') {
            const resp = await backendClient.fetchCandles({
              instrumentId: reqInstId,
              symbol: reqSymbol,
              timeframe: '1m',
              limit: 500,
              ...(replayCutoffMs !== null ? { endTimeMs: replayCutoffMs } : {}),
            });
            if (
              !cancelled &&
              activeTargetRef.current === reqInstId &&
              Array.isArray(resp?.candles) &&
              resp.candles.length > 0
            ) {
              setBase1mState({ owner: reqInstId, items: resp.candles });
              anySuccess = true;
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
              anySuccess = true;
            }
          }
        } catch {
          // Optional historical 1m footprint fetch
        }
        if (!cancelled && anySuccess && activeTargetRef.current === reqInstId) {
          loaded1mKeyRef.current = fetchKey;
        }
      };

      void loadBase1m();
      return () => {
        cancelled = true;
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

    // STAGE 2: Ultra-fast projection-only memo (< 0.2ms on 60/120Hz pan/zoom & Log/% scale toggle!)
    const marketContext = useMemo(
      () => ({
        symbol: targetSymbol,
        provider: instrument?.dataProvider ?? providerFamily,
        instrumentId: targetInstrumentId,
        assetCategory: instrument?.assetCategory ?? null,
      }),
      [targetSymbol, instrument?.dataProvider, instrument?.assetCategory, providerFamily, targetInstrumentId],
    );

    const displayBubbles = useMemo<PositionedBubble[]>(() => {
      void svgTick;
      void paintTick;
      void priceScaleMode;
      void logScale;
      void autoScale;
      if (!enabled || bubbleCandidates.length === 0) return [];
      return declutterAndPositionBubbles(bubbleCandidates, {
        candles,
        controller: controllerRef.current,
        plotBounds,
        minQty,
        sizeMode: bigTradesSizeMode,
        minRadius: bigTradesMinRadius,
        maxRadius: bigTradesMaxRadius,
        isDerivedChart,
        precomputedIntervalMs,
        timeframe,
        marketContext,
      });
    }, [
      enabled,
      bubbleCandidates,
      candles,
      controllerRef,
      plotBounds,
      minQty,
      bigTradesSizeMode,
      bigTradesMinRadius,
      bigTradesMaxRadius,
      isDerivedChart,
      precomputedIntervalMs,
      timeframe,
      marketContext,
      priceScaleMode,
      logScale,
      autoScale,
      svgTick,
      paintTick,
    ]);

    const hoveredBubble = useMemo(
      () => (hoveredBubbleKey ? displayBubbles.find((b) => b.key === hoveredBubbleKey) ?? null : null),
      [displayBubbles, hoveredBubbleKey],
    );

    const isLight = appTheme === 'light';
    const plotW = plotBounds.width || 600;
    const preferLeftHud = hoveredBubble ? hoveredBubble.x + hoveredBubble.radius + 210 > plotW : false;
    const hudLeft = hoveredBubble
      ? Math.max(
          (plotBounds.left ?? 0) + 8,
          Math.min(
            (plotBounds.left ?? 0) + plotW - 210,
            preferLeftHud
              ? (plotBounds.left ?? 0) + hoveredBubble.x - hoveredBubble.radius - 204
              : (plotBounds.left ?? 0) + hoveredBubble.x + hoveredBubble.radius + 10,
          ),
        )
      : 0;
    const hudTop = hoveredBubble
      ? Math.max(
          (plotBounds.top ?? 0) + 8,
          Math.min(
            (plotBounds.top ?? 0) + (plotBounds.height || 400) - 110,
            (plotBounds.top ?? 0) + hoveredBubble.y - 44,
          ),
        )
      : 0;

    return (
      <>
        <SvgBubbleLayer
          testId="volume-bubbles-overlay"
          scopeId={scopeId}
          enabled={enabled && !hidden}
          plotBounds={plotBounds}
          bubbles={displayBubbles}
          opacity={bigTradesOpacity}
          shape={bigTradesShape}
          whaleHighlight={bigTradesWhaleHighlight}
          buyColor={bigTradesBuyColor}
          sellColor={bigTradesSellColor}
          getItemTestId={getBubbleItemTestId}
          onHoverBubble={handleHoverBubble}
        />
        {enabled && hoveredBubble && (
          <div
            data-testid="bigtrade-hover-hud"
            style={{
              position: 'absolute',
              left: hudLeft,
              top: hudTop,
              zIndex: 42,
              pointerEvents: 'none',
              minWidth: 192,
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
                {sourceTag(hoveredBubble.source)}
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
          </div>
        )}
      </>
    );
  }),
);
