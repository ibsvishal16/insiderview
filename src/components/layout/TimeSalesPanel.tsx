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
  Pause,
  Play,
  Volume2,
  VolumeX,
  Copy,
  Layers,
  ExternalLink,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { liveMarketBus } from '../../services/live-market-bus';
import { computeReplayCutoffTimestampMs } from '../../utils/timeframe';
import { useAppStore } from '../../store/useAppStore';
import type { TimeSalesTradeRecord } from '../../types/market';
import {
  aggregateTapeSweeps,
  computeSmartTapeAnalytics,
  type ReconstructedTapeRow,
} from '../../utils/orderflowDom';
import { formatCompactNotional } from '../../chart-engine/volume-bubbles';
import { playBigTradeChime } from '../../utils/bigTradesAudio';
import {
  formatZoneWallClock,
  resolveEffectiveIanaTimezone,
  resolveExchangeIanaTimezone,
} from '../../utils/timezones';
import {
  getProviderBadgeStyle,
  matchesOrderflowTarget,
  normalizeOrderflowProvider,
} from '../../utils/orderflowTarget';

export interface TimeSalesPanelProps {
  isCollapsed?: boolean;
  /** Force live tape active when rendered inside a detached popout window */
  forceEnabled?: boolean;
}

const LIMIT_OPTIONS = [50, 100, 200, 500] as const;
const SWEEP_WINDOW_OPTIONS = [75, 250, 500, 1000] as const;
const EMPTY_REPLAY_CANDLES: readonly import('../../types/market').CanonicalCandle[] = [];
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
  syntheticSuffix?: number,
): TimeSalesTradeRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const price = Number(r.price);
  const quantity = Number(r.quantity !== undefined ? r.quantity : r.qty);
  if (!Number.isFinite(price) || !Number.isFinite(quantity) || quantity <= 0) {
    return null;
  }
  const rawTs = Number(r.timestampMs);
  const timestampMs = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : Date.now();
  const rawSide = String(r.aggressorSide ?? r.side ?? 'UNCLASSIFIED').toUpperCase();
  const aggressorSide: 'BUY' | 'SELL' | 'UNCLASSIFIED' =
    rawSide === 'BUY' ? 'BUY' : rawSide === 'SELL' ? 'SELL' : 'UNCLASSIFIED';
  const explicitId = typeof r.tradeId === 'string' && r.tradeId.length > 0 ? r.tradeId : '';
  const tradeId = explicitId || `${timestampMs}-${price}-${quantity}${syntheticSuffix !== undefined ? `#${syntheticSuffix}` : ''}`;
  return {
    tradeId,
    hasExplicitTradeId: typeof r.hasExplicitTradeId === 'boolean' ? r.hasExplicitTradeId : Boolean(explicitId),
    instrumentId: typeof r.instrumentId === 'string' && r.instrumentId ? r.instrumentId : fallbackInstrumentId,
    symbol: typeof r.symbol === 'string' && r.symbol ? r.symbol : fallbackSymbol,
    provider: typeof r.provider === 'string' ? r.provider : '',
    productType: typeof r.productType === 'string' ? r.productType : '',
    price,
    quantity,
    timestampMs,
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

const FORMATTED_TIME_CACHE = new Map<string, string>();

function formatTradeTime(ts: number, ianaZone = 'UTC', includeMs = false): string {
  if (!ts || !Number.isFinite(ts)) return includeMs ? '--:--:--.---' : '--:--:--';
  const cacheKey = `${ianaZone}:${includeMs ? 1 : 0}:${ts}`;
  const cached = FORMATTED_TIME_CACHE.get(cacheKey);
  if (cached !== undefined) return cached;
  const d = new Date(ts);
  const hms = formatZoneWallClock(ianaZone, d, true);
  const out = includeMs ? `${hms}.${String(d.getUTCMilliseconds()).padStart(3, '0')}` : hms;
  if (FORMATTED_TIME_CACHE.size >= 2000) {
    FORMATTED_TIME_CACHE.clear();
  }
  FORMATTED_TIME_CACHE.set(cacheKey, out);
  return out;
}

function escapeCsvCell(value: string | number): string {
  const s = String(value);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

interface TapeRowProps {
  t: ReconstructedTapeRow;
  idx: number;
  maxQty: number;
  pricePrecision: number;
  qtyPrecision: number;
  currencySymbol: string;
  effectiveIanaZone: string;
  showMilliseconds: boolean;
  isDark: boolean;
  themeColors: {
    subText: string;
    text: string;
    buyColor: string;
    sellColor: string;
    buyBarBg: string;
    sellBarBg: string;
    blockOrderGold: string;
  };
}

const TapeRow = React.memo<TapeRowProps>(({
  t,
  idx,
  maxQty,
  pricePrecision,
  qtyPrecision,
  currencySymbol,
  effectiveIanaZone,
  showMilliseconds,
  isDark,
  themeColors,
}) => {
  const isBuy = t.aggressorSide === 'BUY';
  const isSell = t.aggressorSide === 'SELL';
  const priceColor = isBuy ? themeColors.buyColor : isSell ? themeColors.sellColor : themeColors.subText;
  const barBg = isBuy ? themeColors.buyBarBg : isSell ? themeColors.sellBarBg : 'transparent';
  const barWidthPct = Math.min(100, Math.round((t.quantity / maxQty) * 100));
  const isBlockOrder = t.isBlockOrder;
  const isWhale = t.isWhale;
  const notionalLabel = formatCompactNotional(t.notional, currencySymbol) || `${currencySymbol}0`;

  return (
    <div
      data-testid={`timesales-row-${idx}`}
      data-whale={isWhale ? 'true' : 'false'}
      data-iceberg={t.isIceberg ? 'true' : 'false'}
      style={{
        position: 'relative',
        display: 'grid',
        gridTemplateColumns: '1.1fr 1fr 0.85fr 0.75fr',
        padding: '3px 10px',
        fontSize: 11,
        fontVariantNumeric: 'tabular-nums',
        lineHeight: '16px',
        alignItems: 'center',
        borderLeft: isWhale
          ? '2px solid #FBBF24'
          : t.isIceberg
            ? '2px solid #38BDF8'
            : '2px solid transparent',
        background: isWhale
          ? isDark
            ? 'rgba(251, 191, 36, 0.11)'
            : 'rgba(217, 119, 6, 0.11)'
          : t.isSweep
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
      <span
        style={{
          color: themeColors.subText,
          fontSize: 10,
          zIndex: 1,
          display: 'flex',
          alignItems: 'center',
          gap: 3,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          minWidth: 0,
        }}
      >
        {formatTradeTime(t.timestampMs, effectiveIanaZone, showMilliseconds)}
        {isBlockOrder && (
          <span title={isWhale ? 'Whale Print' : 'Block Order'} style={{ display: 'inline-flex', flexShrink: 0 }}>
            <Zap size={9} style={{ color: isWhale ? '#FBBF24' : themeColors.blockOrderGold }} />
          </span>
        )}
        {t.isIceberg && (
          <span
            data-testid="timesales-iceberg-badge"
            title={`Hidden Iceberg Reload (${t.fillCount} fills at ${safeToFixed(t.price, pricePrecision)})`}
            style={{
              fontSize: 8,
              padding: '0 3px',
              borderRadius: 2,
              background: 'rgba(56, 189, 248, 0.22)',
              color: '#38BDF8',
              fontWeight: 700,
              flexShrink: 0,
            }}
          >
            ICE
          </span>
        )}
        {t.isSweep && (
          <span
            data-testid="timesales-sweep-badge"
            title={`Reconstructed Sweep (${t.fillCount} fills across ${t.priceLevelsSwept} price level${t.priceLevelsSwept > 1 ? 's' : ''})`}
            style={{
              fontSize: 8.5,
              padding: '0 3px',
              borderRadius: 2,
              background: isBuy ? 'rgba(16, 185, 129, 0.22)' : 'rgba(244, 63, 94, 0.22)',
              color: isBuy ? themeColors.buyColor : themeColors.sellColor,
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            ×{t.fillCount}{t.priceLevelsSwept > 1 ? `·${t.priceLevelsSwept}L` : ''}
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
          color: isWhale ? '#FBBF24' : isBlockOrder ? themeColors.blockOrderGold : themeColors.text,
          zIndex: 1,
          fontWeight: 600,
        }}
      >
        {safeToFixed(t.quantity, qtyPrecision)}
      </span>
      <span
        style={{
          textAlign: 'right',
          color: isWhale ? '#FBBF24' : themeColors.subText,
          fontSize: 10,
          fontWeight: isWhale ? 700 : 500,
          zIndex: 1,
        }}
      >
        {notionalLabel}
      </span>
    </div>
  );
});

export const TimeSalesPanel: React.FC<TimeSalesPanelProps> = ({
  isCollapsed = false,
  forceEnabled = false,
}) => {
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const instruments = useAppStore((s) => s.instruments);
  const appTheme = useAppStore((s) => s.appTheme);
  const chartTimezone = useAppStore((s) => s.chartSettings.timezone);
  const storeTimeSalesEnabled = useAppStore((s) => s.isTimeSalesEnabled);
  const isTimeSalesEnabled = forceEnabled || storeTimeSalesEnabled;
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const replayCandles = useAppStore((s) => (s.isReplayActive ? s.candles : EMPTY_REPLAY_CANDLES));
  const chartSweepMarkersEnabled = useAppStore((s) => s.orderflowMarkersSettings.sweepMarkersEnabled);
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
  const [maxSize, setMaxSize] = useState<number>(0);
  const [minValue, setMinValue] = useState<number>(0);
  const [bigOnly, setBigOnly] = useState<boolean>(false);
  const [showFilterBar, setShowFilterBar] = useState<boolean>(true);
  const [aggregateSweeps, setAggregateSweeps] = useState<boolean>(false);
  const [sweepWindowMs, setSweepWindowMs] = useState<number>(75);
  const [groupByPrice, setGroupByPrice] = useState<boolean>(false);
  const [showMilliseconds, setShowMilliseconds] = useState<boolean>(false);
  const [audioAlertsEnabled, setAudioAlertsEnabled] = useState<boolean>(false);
  const [isTapeFrozen, setIsTapeFrozen] = useState<boolean>(false);
  const [frozenQueuedCount, setFrozenQueuedCount] = useState<number>(0);
  const [copiedFeedback, setCopiedFeedback] = useState<boolean>(false);
  const [isResyncing, setIsResyncing] = useState<boolean>(false);
  const [showLimitMenu, setShowLimitMenu] = useState<boolean>(false);
  const [isConnected, setIsConnected] = useState<boolean>(true);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);

  const seenTradeIdsRef = useRef<Set<string>>(new Set());
  const emittedSweepIdsRef = useRef<Set<string>>(new Set());
  const lastWsEventMsRef = useRef<number>(0);
  const tradeQueueRef = useRef<TimeSalesTradeRecord[]>([]);
  const frozenBufferRef = useRef<TimeSalesTradeRecord[]>([]);
  const isTapeFrozenRef = useRef<boolean>(false);
  isTapeFrozenRef.current = isTapeFrozen;
  const isCollapsedRef = useRef<boolean>(isCollapsed);
  isCollapsedRef.current = isCollapsed;
  const isReplayActiveRef = useRef<boolean>(isReplayActive);
  isReplayActiveRef.current = isReplayActive;
  const audioAlertsRef = useRef<boolean>(false);
  audioAlertsRef.current = audioAlertsEnabled;
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafCommitRef = useRef<number | null>(null);
  const fetchSeqRef = useRef<number>(0);
  const syntheticSeqRef = useRef<number>(0);
  const frozenCountTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [velocityNowMs, setVelocityNowMs] = useState<number>(() => Date.now());

  const activeInstrument = useMemo(() => {
    return instruments.find((i) => i.id === selectedInstrumentId) || null;
  }, [instruments, selectedInstrumentId]);

  const targetId = activeInstrument?.id || selectedInstrumentId || 'BINANCE:SPOT:BTCUSDT';
  const targetSymbol = activeInstrument?.symbol || targetId.split(':').pop() || 'BTCUSDT';
  const provider = normalizeOrderflowProvider(activeInstrument?.dataProvider, targetId);
  const isInrMarket =
    provider === 'FYERS' ||
    String(activeInstrument?.quoteCurrency || '').toUpperCase() === 'INR' ||
    targetSymbol.toUpperCase().endsWith('INR') ||
    targetId.toUpperCase().startsWith('MCX:');
  const currencySymbol = isInrMarket ? '₹' : '$';
  const blockMinNotional = isInrMarket ? 500_000 : 25_000;
  const whaleMinNotional = isInrMarket ? 2_000_000 : 100_000;
  const effectiveIanaZone = useMemo(
    () => resolveEffectiveIanaTimezone(chartTimezone, resolveExchangeIanaTimezone(activeInstrument)),
    [chartTimezone, activeInstrument],
  );
  const providerBadgeStyle = getProviderBadgeStyle(provider);
  const isFyersIndex =
    provider === 'FYERS' &&
    (activeInstrument?.productType === 'INDEX' || targetId.startsWith('FYERS:INDEX:') || targetId.endsWith('-INDEX'));

  const isSupported =
    !isFyersIndex &&
    (provider === 'BINANCE' || provider === 'COINDCX' || provider === 'FYERS');

  // Reset seen trades & freeze buffer on instrument switch
  useEffect(() => {
    seenTradeIdsRef.current.clear();
    lastWsEventMsRef.current = 0;
    tradeQueueRef.current = [];
    frozenBufferRef.current = [];
    if (frozenCountTimerRef.current) {
      clearTimeout(frozenCountTimerRef.current);
      frozenCountTimerRef.current = null;
    }
    setFrozenQueuedCount(0);
    setIsTapeFrozen(false);
    setTrades([]);
    setUnavailableReason(null);
    setIsConnected(true);
  }, [targetId]);

  useEffect(() => {
    return () => {
      if (frozenCountTimerRef.current) {
        clearTimeout(frozenCountTimerRef.current);
        frozenCountTimerRef.current = null;
      }
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  const toggleTapeFreeze = useCallback(() => {
    const wasFrozen = isTapeFrozenRef.current;
    if (wasFrozen) {
      if (frozenCountTimerRef.current) {
        clearTimeout(frozenCountTimerRef.current);
        frozenCountTimerRef.current = null;
      }
      if (frozenBufferRef.current.length > 0) {
        const flushed = frozenBufferRef.current.splice(0, frozenBufferRef.current.length).reverse();
        setTrades((prev) => {
          const merged = [...flushed];
          const ids = new Set<string>();
          for (const t of merged) {
            if (t.tradeId) ids.add(t.tradeId);
          }
          for (const p of prev) {
            if (!p.tradeId || !ids.has(p.tradeId)) {
              if (p.tradeId) ids.add(p.tradeId);
              merged.push(p);
            }
          }
          merged.sort((a, b) => b.timestampMs - a.timestampMs);
          return merged.slice(0, limit);
        });
      }
      setFrozenQueuedCount(0);
    }
    setIsTapeFrozen(!wasFrozen);
  }, [limit]);

  // 1. Fetch Time & Sales snapshot
  const fetchTrades = useCallback(
    async (forceRefresh = false) => {
      if (!isSupported || (isReplayActive && !forceRefresh)) return;
      if (isTapeFrozenRef.current && !forceRefresh) return;
      const seq = ++fetchSeqRef.current;
      try {
        if (forceRefresh) setIsResyncing(true);
        const data = await backendClient.fetchTimeSales({
          instrumentId: targetId,
          symbol: targetSymbol,
          limit,
          seedRecent: true,
        });
        if (seq !== fetchSeqRef.current) return;
        if (isTapeFrozenRef.current && !forceRefresh) return;

        if (data && data.available === false) {
          setUnavailableReason(data.reason || 'Live Time & Sales tape is currently unavailable.');
          setIsConnected(false);
        } else if (data && data.trades && Array.isArray(data.trades)) {
          setUnavailableReason(null);
          const normalizedIncoming = data.trades
            .map((raw, i) => normalizeTradeRecord(raw, targetId, targetSymbol, i))
            .filter((t): t is TimeSalesTradeRecord => t !== null);
          for (const t of normalizedIncoming) {
            if (t.tradeId) seenTradeIdsRef.current.add(t.tradeId);
          }
          setTrades((prev) => {
            const merged = [...normalizedIncoming];
            const mergedIds = new Set<string>();
            for (const t of merged) {
              if (t.tradeId) mergedIds.add(t.tradeId);
            }
            // Keep existing live trades if they were newer than REST snapshot
            for (const p of prev) {
              if (!p.tradeId || !mergedIds.has(p.tradeId)) {
                if (p.tradeId) mergedIds.add(p.tradeId);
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
    let disposed = false;

    const unsubscribe = window.insiderview.stream.onEvent((event) => {
      if (event.type === 'live_trade_update' && event.payload) {
        syntheticSeqRef.current = (syntheticSeqRef.current + 1) % 1_000_000;
        const normalized = normalizeTradeRecord(event.payload, targetId, targetSymbol, syntheticSeqRef.current);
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
          liveMarketBus.publishTrade(payload);

          if (
            audioAlertsRef.current &&
            !isCollapsedRef.current &&
            !isTapeFrozenRef.current &&
            !isReplayActiveRef.current &&
            (payload.aggressorSide === 'BUY' || payload.aggressorSide === 'SELL')
          ) {
            const notional = payload.quantity * payload.price;
            if (notional >= blockMinNotional || payload.quantity >= 1.0) {
              playBigTradeChime(payload.aggressorSide, notional >= whaleMinNotional, { channel: 'timesales' });
            }
          }

          if (isTapeFrozenRef.current) {
            frozenBufferRef.current.push(payload);
            if (frozenBufferRef.current.length > limit) {
              frozenBufferRef.current.splice(0, frozenBufferRef.current.length - limit);
            }
            if (!frozenCountTimerRef.current) {
              frozenCountTimerRef.current = setTimeout(() => {
                frozenCountTimerRef.current = null;
                if (!disposed) {
                  setFrozenQueuedCount(frozenBufferRef.current.length);
                }
              }, 200);
            }
            return;
          }

          // O(1) bounded append (replaces O(N) unshift + prevents unbounded memory growth when tab is hidden)
          tradeQueueRef.current.push(payload);
          if (tradeQueueRef.current.length > limit) {
            tradeQueueRef.current.splice(0, tradeQueueRef.current.length - limit);
          }

          if (!flushTimerRef.current && rafCommitRef.current === null) {
            flushTimerRef.current = setTimeout(() => {
              flushTimerRef.current = null;
              if (disposed) return;
              const commit = () => {
                rafCommitRef.current = null;
                if (disposed) return;
                const queued = tradeQueueRef.current;
                tradeQueueRef.current = [];
                if (queued.length > 0) {
                  // Newest trade first
                  queued.reverse();
                  setUnavailableReason(null);
                  setIsConnected(true);
                  setTrades((prev) => {
                    const next = [...queued, ...prev];
                    return next.slice(0, limit);
                  });
                }
              };
              const isHidden = typeof document !== 'undefined' && document.hidden;
              if (!isHidden && typeof requestAnimationFrame === 'function') {
                rafCommitRef.current = requestAnimationFrame(commit);
              } else {
                commit();
              }
            }, 100);
          }
        }
      }
    });

    return () => {
      disposed = true;
      tradeQueueRef.current = [];
      unsubscribe();
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      if (rafCommitRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafCommitRef.current);
        rafCommitRef.current = null;
      }
    };
  }, [targetId, targetSymbol, provider, activeInstrument?.productType, limit, isTimeSalesEnabled, isReplayActive, blockMinNotional, whaleMinNotional]);

  // 4. Smart polling fallback (only polls when WS is inactive, tape is unfrozen, and Replay is off)
  useEffect(() => {
    if (!isSupported || !isTimeSalesEnabled || isReplayActive || isTapeFrozen) return;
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
  }, [fetchTrades, isSupported, isCollapsed, isTimeSalesEnabled, isReplayActive, isTapeFrozen]);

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

  // Reconstruct ATAS Sweep & Split-Order rows BEFORE filtering so multi-fill sweeps survive minSize/minValue & BUY/SELL boundaries stay intact
  const reconstructedAllRows = useMemo(
    () =>
      aggregateTapeSweeps(replayScopedTrades.slice(0, limit), aggregateSweeps, sweepWindowMs, {
        groupByPrice,
        blockMinQty: 1.0,
        blockMinNotional,
        whaleMinNotional,
      }),
    [replayScopedTrades, limit, aggregateSweeps, sweepWindowMs, groupByPrice, blockMinNotional, whaleMinNotional],
  );

  // Filter reconstructed rows by Side, Min/Max Size, Min Value, and Big/Whale toggle
  const tapeRows = useMemo(() => {
    let list = reconstructedAllRows;
    if (filter !== 'ALL') {
      list = list.filter((r) => r.aggressorSide === filter);
    }
    if (minSize > 0) {
      list = list.filter((r) => r.quantity >= minSize);
    }
    if (maxSize > 0) {
      list = list.filter((r) => r.quantity <= maxSize);
    }
    if (minValue > 0) {
      list = list.filter((r) => r.notional >= minValue);
    }
    if (bigOnly) {
      list = list.filter((r) => r.isBlockOrder || r.isWhale || r.isIceberg);
    }
    return list;
  }, [reconstructedAllRows, filter, minSize, maxSize, minValue, bigOnly]);

  // Institutional Smart Tape Analytics (Speed-of-Tape with idle decay, Whales, Icebergs, Sweeps, Largest Print)
  const smartAnalytics = useMemo(
    () => computeSmartTapeAnalytics(replayScopedTrades, reconstructedAllRows, velocityNowMs),
    [replayScopedTrades, reconstructedAllRows, velocityNowMs],
  );
  const tapeVelocity = smartAnalytics.velocity;

  useEffect(() => {
    setVelocityNowMs(Date.now());
  }, [replayScopedTrades]);

  // Bridge reconstructed live multi-level Tape Sweeps into on-chart Sweep Markers when enabled
  // Works automatically even if the user left the Tape UI's visual Sweep-merge toggle OFF!
  useEffect(() => {
    if (!chartSweepMarkersEnabled) return;
    const instId = activeInstrument?.id ?? selectedInstrumentId;
    const sym = activeInstrument?.symbol ?? '';
    if (!instId || !sym || replayScopedTrades.length < 2) return;

    const sweepCandidates = aggregateSweeps
      ? reconstructedAllRows
      : aggregateTapeSweeps(replayScopedTrades.slice(0, 60), true, sweepWindowMs, {
          groupByPrice: false,
          blockMinQty: 1.0,
          blockMinNotional,
          whaleMinNotional,
        });

    const store = useAppStore.getState();
    const emitted = emittedSweepIdsRef.current;
    for (let i = 0; i < Math.min(sweepCandidates.length, 25); i += 1) {
      const r = sweepCandidates[i];
      if (!r.isSweep || (r.priceLevelsSwept ?? 0) < 2) continue;
      const key = `${instId}:${r.aggressorSide}:${r.price}:${r.timestampMs}`;
      if (emitted.has(key)) continue;
      emitted.add(key);
      if (emitted.size > 300) {
        const firstKey = emitted.values().next().value;
        if (firstKey !== undefined) emitted.delete(firstKey);
      }
      store.recordChartSweepMarker({
        instrumentId: instId,
        symbol: sym,
        price: r.price,
        side: r.aggressorSide === 'SELL' ? 'SELL' : 'BUY',
        totalQty: r.quantity,
        fillCount: r.fillCount ?? 2,
        priceLevelsSwept: r.priceLevelsSwept ?? 2,
        timestampMs: r.timestampMs,
      });
    }
  }, [
    chartSweepMarkersEnabled,
    aggregateSweeps,
    reconstructedAllRows,
    replayScopedTrades,
    sweepWindowMs,
    blockMinNotional,
    whaleMinNotional,
    activeInstrument?.id,
    activeInstrument?.symbol,
    selectedInstrumentId,
  ]);

  useEffect(() => {
    if (!isTimeSalesEnabled || isCollapsed || isReplayActive || isTapeFrozen) return;
    if (tapeVelocity.tradesPerSec <= 0) return;
    const timer = setInterval(() => {
      setVelocityNowMs(Date.now());
    }, 2000);
    return () => clearInterval(timer);
  }, [isTimeSalesEnabled, isCollapsed, isReplayActive, isTapeFrozen, tapeVelocity.tradesPerSec]);

  // Max trade/sweep size for proportional bar
  const maxQty = useMemo(() => {
    let m = 0.0001;
    for (const r of tapeRows) {
      if (r.quantity > m) m = r.quantity;
    }
    return m;
  }, [tapeRows]);

  // Volume & Delta metrics (computed from visible reconstructed tape rows)
  const metrics = useMemo(() => {
    let buyVol = 0;
    let sellVol = 0;
    let buyCount = 0;
    let sellCount = 0;

    for (const t of tapeRows) {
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
  }, [tapeRows]);

  const hasActiveFilter = minSize > 0 || maxSize > 0 || minValue > 0 || filter !== 'ALL' || bigOnly;

  const clearFilters = useCallback(() => {
    setMinSize(0);
    setMaxSize(0);
    setMinValue(0);
    setBigOnly(false);
    setFilter('ALL');
  }, []);

  const handleCopyCsv = useCallback(() => {
    if (tapeRows.length === 0) return;
    const header = 'TimeLocal,TimeUTC,Side,Price,Size,Notional,Fills,Flags';
    const body = tapeRows.map((r) => {
      const flags = [r.isWhale ? 'WHALE' : r.isBlockOrder ? 'BLOCK' : '', r.isIceberg ? 'ICEBERG' : '', r.isSweep ? `SWEEP(${r.priceLevelsSwept}L)` : '']
        .filter(Boolean)
        .join('|');
      const localTime = formatTradeTime(r.timestampMs, effectiveIanaZone, true);
      const isoUtc = Number.isFinite(r.timestampMs) ? new Date(r.timestampMs).toISOString() : '';
      return [
        escapeCsvCell(localTime),
        escapeCsvCell(isoUtc),
        escapeCsvCell(r.aggressorSide),
        escapeCsvCell(r.price),
        escapeCsvCell(r.quantity),
        escapeCsvCell(Math.round(r.notional)),
        escapeCsvCell(r.fillCount),
        escapeCsvCell(flags),
      ].join(',');
    });
    const csvText = [header, ...body].join('\n');
    const markCopied = () => {
      setCopiedFeedback(true);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedFeedback(false);
      }, 1500);
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard
        .writeText(csvText)
        .then(markCopied)
        .catch(() => {});
      return;
    }
    if (typeof document !== 'undefined') {
      try {
        const ta = document.createElement('textarea');
        ta.value = csvText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        markCopied();
      } catch {
        // Ignore clipboard fallback failures in headless/restricted contexts
      }
    }
  }, [tapeRows, effectiveIanaZone]);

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

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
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

          {/* Pop Out Smart Tape to Separate Multi-Monitor Window */}
          {!(typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('panel') === 'tape') && (
            <button
              type="button"
              data-testid="timesales-popout-btn"
              title="Pop out Smart Tape to a separate monitor window (Ctrl+Shift+T)"
              onClick={() => {
                const st = useAppStore.getState();
                const payload = {
                  panelMode: 'tape',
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
                    panel: 'tape',
                    instrumentId: payload.instrumentId || '',
                    symbol: payload.symbol || '',
                    linkGroup: payload.linkGroup || 'BLUE',
                  });
                  window.open(`${window.location.pathname}?${q.toString()}`, '_blank', 'width=430,height=720');
                }
              }}
              style={{
                background: themeColors.bg,
                border: `1px solid ${themeColors.border}`,
                color: themeColors.subText,
                cursor: 'pointer',
                padding: '2px 5px',
                borderRadius: 4,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <ExternalLink size={11} />
            </button>
          )}

          {/* Pause / Freeze Tape Button */}
          <button
            type="button"
            data-testid="timesales-pause-btn"
            title={isTapeFrozen ? `Resume Smart Tape (${frozenQueuedCount} queued)` : 'Freeze / Pause Smart Tape to inspect prints'}
            onClick={toggleTapeFreeze}
            style={{
              background: isTapeFrozen ? 'rgba(245, 158, 11, 0.18)' : themeColors.bg,
              border: `1px solid ${isTapeFrozen ? '#F59E0B' : themeColors.border}`,
              color: isTapeFrozen ? '#FBBF24' : themeColors.subText,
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
            {isTapeFrozen ? <Play size={10} /> : <Pause size={10} />}
            {isTapeFrozen && frozenQueuedCount > 0 && <span>+{frozenQueuedCount}</span>}
          </button>

          {/* Sweep Aggregator Toggle */}
          <button
            type="button"
            data-testid="timesales-sweep-toggle-btn"
            title={`Reconstruct & Merge Multi-Fill Market Sweeps (<=${sweepWindowMs}ms same-side)`}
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

          {/* Audio Alert Toggle */}
          <button
            type="button"
            data-testid="timesales-audio-toggle-btn"
            title={audioAlertsEnabled ? 'Mute Whale Print Audio Alerts' : 'Enable Audio Chime on Whale / Block Prints'}
            onClick={() => {
              const next = !audioAlertsEnabled;
              setAudioAlertsEnabled(next);
              if (next) {
                playBigTradeChime('BUY', false, { force: true, channel: 'timesales' });
              }
            }}
            style={{
              background: audioAlertsEnabled ? 'rgba(245, 158, 11, 0.16)' : themeColors.bg,
              border: `1px solid ${audioAlertsEnabled ? '#F59E0B' : themeColors.border}`,
              color: audioAlertsEnabled ? '#FBBF24' : themeColors.subText,
              padding: '3px 5px',
              borderRadius: 4,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            {audioAlertsEnabled ? <Volume2 size={11} /> : <VolumeX size={11} />}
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
          {/* Row 1: Min / Max Size Filter */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ fontSize: 10, color: themeColors.subText, fontWeight: 500 }}>Size</span>
              <input
                type="number"
                data-testid="timesales-min-size-input"
                min="0"
                step="any"
                value={minSize || ''}
                placeholder="Min"
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  setMinSize(Number.isFinite(val) && val >= 0 ? val : 0);
                }}
                style={{
                  width: 46,
                  padding: '2px 4px',
                  fontSize: 10.5,
                  fontVariantNumeric: 'tabular-nums',
                  background: themeColors.bg,
                  border: `1px solid ${minSize > 0 ? '#2962FF' : themeColors.border}`,
                  color: themeColors.text,
                  borderRadius: 5,
                  outline: 'none',
                  textAlign: 'right',
                }}
              />
              <span style={{ fontSize: 10, color: themeColors.subText }}>–</span>
              <input
                type="number"
                data-testid="timesales-max-size-input"
                min="0"
                step="any"
                value={maxSize || ''}
                placeholder="Max"
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  setMaxSize(Number.isFinite(val) && val >= 0 ? val : 0);
                }}
                style={{
                  width: 46,
                  padding: '2px 4px',
                  fontSize: 10.5,
                  fontVariantNumeric: 'tabular-nums',
                  background: themeColors.bg,
                  border: `1px solid ${maxSize > 0 ? '#2962FF' : themeColors.border}`,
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
                    padding: '2px 5px',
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

          {/* Row 2: Min Notional Value Filter + ATAS Smart Controls */}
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
                    padding: '2px 5px',
                    fontSize: 10,
                    fontWeight: minValue === val ? 600 : 500,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {val === 0 ? `Any ${currencySymbol}` : `${currencySymbol}${val >= 1000 ? `${val / 1000}k` : val}+`}
                </button>
              ))}
              {/* 1-Click Big / Whale Only Toggle */}
              <button
                type="button"
                data-testid="timesales-big-only-btn"
                title="Show only Whale, Block, and Iceberg institutional prints"
                onClick={() => setBigOnly((v) => !v)}
                style={{
                  background: bigOnly ? 'rgba(245, 158, 11, 0.2)' : 'transparent',
                  color: bigOnly ? '#FBBF24' : themeColors.subText,
                  border: `1px solid ${bigOnly ? 'rgba(245, 158, 11, 0.55)' : themeColors.border}`,
                  borderRadius: 5,
                  padding: '2px 6px',
                  fontSize: 10,
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                Big Only
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              {/* Sweep Window & Price-Grouping controls when Sweep is ON */}
              {aggregateSweeps && (
                <>
                  <select
                    data-testid="timesales-sweep-window-select"
                    title="Split-Order / Sweep Aggregation Window"
                    value={sweepWindowMs}
                    onChange={(e) => setSweepWindowMs(Number(e.target.value))}
                    style={{
                      background: themeColors.bg,
                      border: `1px solid ${themeColors.border}`,
                      color: themeColors.text,
                      borderRadius: 4,
                      fontSize: 10,
                      padding: '1px 4px',
                      outline: 'none',
                    }}
                  >
                    {SWEEP_WINDOW_OPTIONS.map((w) => (
                      <option key={w} value={w}>
                        {w >= 1000 ? `${w / 1000}s` : `${w}ms`}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    data-testid="timesales-group-price-btn"
                    title={groupByPrice ? 'Grouping same-price algo splits (click for multi-level sweeps)' : 'Merging multi-level sweeps (click to group exact same price only)'}
                    onClick={() => setGroupByPrice((v) => !v)}
                    style={{
                      background: groupByPrice ? 'rgba(56, 189, 248, 0.16)' : themeColors.bg,
                      border: `1px solid ${groupByPrice ? '#38BDF8' : themeColors.border}`,
                      color: groupByPrice ? '#38BDF8' : themeColors.subText,
                      borderRadius: 4,
                      padding: '1px 5px',
                      fontSize: 9.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 2,
                    }}
                  >
                    <Layers size={9} />
                    <span>{groupByPrice ? 'Same Px' : 'Multi-L'}</span>
                  </button>
                </>
              )}

              {/* Milliseconds Timestamp Toggle */}
              <button
                type="button"
                data-testid="timesales-ms-toggle-btn"
                title="Toggle millisecond precision (.mmm) on tape timestamps"
                onClick={() => setShowMilliseconds((v) => !v)}
                style={{
                  background: showMilliseconds ? 'rgba(41, 98, 255, 0.15)' : themeColors.bg,
                  border: `1px solid ${showMilliseconds ? '#2962FF' : themeColors.border}`,
                  color: showMilliseconds ? '#60a5fa' : themeColors.subText,
                  borderRadius: 4,
                  padding: '1px 5px',
                  fontSize: 9.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                .ms
              </button>

              {/* Copy CSV Snapshot */}
              <button
                type="button"
                data-testid="timesales-export-btn"
                title="Copy visible Smart Tape prints as CSV"
                onClick={handleCopyCsv}
                style={{
                  background: themeColors.bg,
                  border: `1px solid ${copiedFeedback ? '#22C55E' : themeColors.border}`,
                  color: copiedFeedback ? '#22C55E' : themeColors.subText,
                  borderRadius: 4,
                  padding: '2px 5px',
                  fontSize: 9.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 2,
                }}
              >
                {copiedFeedback ? <Check size={9} /> : <Copy size={9} />}
                <span>{copiedFeedback ? 'Copied' : 'CSV'}</span>
              </button>

              {/* Speed-of-Tape Velocity Pill */}
              <span
                data-testid="timesales-speed-meter"
                title={`Speed of Tape (Trades/sec · Vol/sec · ${formatCompactNotional(tapeVelocity.notionalPerSec, currencySymbol) || `${currencySymbol}0`}/s over 5s)`}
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
                {tapeRows.length}/{reconstructedAllRows.length}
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

          {/* Row 3: Smart Tape Institutional Telemetry Strip (Whales, Icebergs, Largest Print) */}
          <div
            data-testid="timesales-smart-telemetry"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              fontSize: 9.5,
              color: themeColors.subText,
              fontVariantNumeric: 'tabular-nums',
              paddingTop: 2,
              borderTop: `1px solid ${themeColors.subBorder}`,
            }}
          >
            <span>
              Whales: <strong style={{ color: smartAnalytics.whaleCount > 0 ? '#FBBF24' : themeColors.text }}>{smartAnalytics.whaleCount}</strong>
              {' · '}
              Icebergs: <strong style={{ color: smartAnalytics.icebergCount > 0 ? '#38BDF8' : themeColors.text }}>{smartAnalytics.icebergCount}</strong>
            </span>
            <span>
              Max:{' '}
              <strong
                style={{
                  color: smartAnalytics.largestPrint
                    ? smartAnalytics.largestPrint.aggressorSide === 'BUY'
                      ? themeColors.buyColor
                      : themeColors.sellColor
                    : themeColors.text,
                }}
              >
                {smartAnalytics.largestPrint
                  ? formatCompactNotional(smartAnalytics.largestPrint.notional, currencySymbol) || safeToFixed(smartAnalytics.largestPrint.quantity, 2, '0')
                  : '—'}
              </strong>
            </span>
          </div>
        </div>
      )}

      {/* 3. Table Header (4 Columns: Time | Price | Size | Value) */}
      <div
        data-testid="timesales-table-header"
        style={{
          display: 'grid',
          gridTemplateColumns: '1.1fr 1fr 0.85fr 0.75fr',
          padding: '6px 10px',
          fontSize: 10.5,
          fontWeight: 600,
          color: themeColors.subText,
          borderBottom: `1px solid ${themeColors.subBorder}`,
        }}
      >
        <span>Time</span>
        <span style={{ textAlign: 'center' }}>Price</span>
        <span style={{ textAlign: 'right' }}>Size</span>
        <span style={{ textAlign: 'right' }}>Value</span>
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
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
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
          tapeRows.map((t, idx) => (
            <TapeRow
              key={t.rowKey}
              t={t}
              idx={idx}
              maxQty={maxQty}
              pricePrecision={pricePrecision}
              qtyPrecision={qtyPrecision}
              currencySymbol={currencySymbol}
              effectiveIanaZone={effectiveIanaZone}
              showMilliseconds={showMilliseconds}
              isDark={isDark}
              themeColors={themeColors}
            />
          ))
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
