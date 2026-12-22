/**
 * Higher-Timeframe (HTF) Candles Overlay Engine.
 *
 * Computes live higher-timeframe candles (e.g., 1H / 4H / 1D alongside a 5m/15m chart)
 * using two complementary layers:
 * 1. Authentic backend HTF candles merged in real-time with active chart live ticks/bars
 *    (guarantees true Daily/Weekly/Monthly Open/High/Low even on short 1m/5m buffers).
 * 2. Market-aware local resampling fallback (UTC Crypto, DST-aware NY 17:00 Forex/Metals,
 *    IST NSE/MCX) — also used exclusively during Bar Replay for zero lookahead bias.
 */

import type { CanonicalCandle } from '../types/market';
import {
  alignForexMultiHourBucketOpenMs,
  formatCandleCloseCountdown,
  getNominalTimeframeDurationSec,
  type CandleCountdownMarketContext,
} from '../utils/timeframe';
import {
  getMarketPeriodKeys,
  resolvePeriodMarketMode,
  type PeriodMarketContext,
  type PeriodMarketMode,
} from './period-separators';

export const HTF_CANDLE_TIMEFRAMES = ['5m', '15m', '30m', '1h', '2h', '4h', '1D', '1W', '1M'] as const;
export type HtfCandleTimeframe = (typeof HTF_CANDLE_TIMEFRAMES)[number];
export type HtfCandlesMode = 'single' | 'custom' | 'auto';

const HTF_SET = new Set<string>(HTF_CANDLE_TIMEFRAMES);
const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
const THIRTY_MIN_MS = 30 * 60_000;
const ONE_HOUR_MS = 3_600_000;
const TWO_HOUR_MS = 2 * 3_600_000;
const FOUR_HOUR_MS = 4 * 3_600_000;

export interface HtfResampledCandle {
  timeframe: HtfCandleTimeframe;
  bucketKey: string;
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isBullish: boolean;
  isCurrent: boolean;
  changePct: number;
  source: 'backend_live' | 'resampled';
}

export interface HtfCandleGroup {
  timeframe: HtfCandleTimeframe;
  label: string;
  candles: HtfResampledCandle[];
  countdownText: string | null;
}

export function formatHtfTimeframeLabel(tf: HtfCandleTimeframe): string {
  switch (tf) {
    case '5m':
      return '5m';
    case '15m':
      return '15m';
    case '30m':
      return '30m';
    case '1h':
      return '1H';
    case '2h':
      return '2H';
    case '4h':
      return '4H';
    case '1D':
      return '1D';
    case '1W':
      return '1W';
    case '1M':
      return '1M';
  }
}

export function parseCustomHtfTimeframes(raw: unknown): HtfCandleTimeframe[] {
  if (typeof raw !== 'string') return ['4h'];
  const tokens = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is HtfCandleTimeframe => HTF_SET.has(s));
  const unique = Array.from(new Set(tokens));
  if (unique.length === 0) return ['4h'];
  return unique
    .sort(
      (a, b) =>
        (getNominalTimeframeDurationSec(a) ?? 0) - (getNominalTimeframeDurationSec(b) ?? 0),
    )
    .slice(0, 3);
}

export function serializeCustomHtfTimeframes(tfs: readonly HtfCandleTimeframe[]): string {
  const unique = Array.from(new Set(tfs.filter((tf) => HTF_SET.has(tf))));
  if (unique.length === 0) return '4h';
  return unique
    .sort(
      (a, b) =>
        (getNominalTimeframeDurationSec(a) ?? 0) - (getNominalTimeframeDurationSec(b) ?? 0),
    )
    .slice(0, 3)
    .join(',');
}

/**
 * Resolves active overlay timeframes:
 * - `'single'`: strictly shows the single timeframe chosen by the user in settings
 * - `'custom'`: shows the 1–3 timeframes explicitly chosen by the user in settings
 * - `'auto'`: smartly selects up to 3 strictly-higher timeframes relative to the chart TF
 */
export function resolveEffectiveHtfTimeframes(
  chartTimeframe: string,
  mode: HtfCandlesMode = 'single',
  customTimeframesCsv = '4h',
): HtfCandleTimeframe[] {
  if (mode === 'single') {
    const picked = parseCustomHtfTimeframes(customTimeframesCsv);
    return picked.length > 0 ? [picked[0]] : ['4h'];
  }

  if (mode === 'custom') {
    return parseCustomHtfTimeframes(customTimeframesCsv).slice(0, 3);
  }

  const chartSec = getNominalTimeframeDurationSec(chartTimeframe) ?? 60;
  let candidates: HtfCandleTimeframe[];
  if (chartSec <= 180) {
    candidates = ['15m', '1h', '4h'];
  } else if (chartSec <= 900) {
    candidates = ['1h', '4h', '1D'];
  } else if (chartSec <= 3600) {
    candidates = ['4h', '1D', '1W'];
  } else if (chartSec <= 14400) {
    candidates = ['1D', '1W', '1M'];
  } else if (chartSec <= 86400) {
    candidates = ['1W', '1M'];
  } else {
    candidates = ['1M'];
  }

  return candidates
    .filter((tf) => {
      const htfSec = getNominalTimeframeDurationSec(tf) ?? 0;
      return htfSec > chartSec;
    })
    .slice(0, 3);
}

/**
 * Computes market-aware canonical bucket key and open timestamp for an HTF timeframe.
 */
export function getHtfBucketInfo(
  openTimeMs: number,
  htf: HtfCandleTimeframe,
  mode: PeriodMarketMode,
): { bucketKey: string; bucketStartMs: number } {
  if (htf === '5m') {
    const start = Math.floor(openTimeMs / 300_000) * 300_000;
    return { bucketKey: `5m:${start}`, bucketStartMs: start };
  }
  if (htf === '15m') {
    const start = Math.floor(openTimeMs / 900_000) * 900_000;
    return { bucketKey: `15m:${start}`, bucketStartMs: start };
  }
  if (htf === '30m') {
    if (mode === 'INDIA_IST') {
      const istMs = openTimeMs + IST_OFFSET_MS;
      const istDayStartUtcMs = Math.floor(istMs / DAY_MS) * DAY_MS - IST_OFFSET_MS;
      const nseOpenMs = istDayStartUtcMs + (9 * 60 + 15) * 60_000;
      if (openTimeMs >= nseOpenMs) {
        const slot = Math.floor((openTimeMs - nseOpenMs) / THIRTY_MIN_MS);
        const start = nseOpenMs + slot * THIRTY_MIN_MS;
        return { bucketKey: `30m:${start}`, bucketStartMs: start };
      }
    }
    const start = Math.floor(openTimeMs / THIRTY_MIN_MS) * THIRTY_MIN_MS;
    return { bucketKey: `30m:${start}`, bucketStartMs: start };
  }
  if (htf === '1h') {
    if (mode === 'INDIA_IST') {
      const istMs = openTimeMs + IST_OFFSET_MS;
      const istDayStartUtcMs = Math.floor(istMs / DAY_MS) * DAY_MS - IST_OFFSET_MS;
      const nseOpenMs = istDayStartUtcMs + (9 * 60 + 15) * 60_000;
      if (openTimeMs >= nseOpenMs) {
        const slot = Math.floor((openTimeMs - nseOpenMs) / ONE_HOUR_MS);
        const start = nseOpenMs + slot * ONE_HOUR_MS;
        return { bucketKey: `1h:${start}`, bucketStartMs: start };
      }
    }
    const start = Math.floor(openTimeMs / ONE_HOUR_MS) * ONE_HOUR_MS;
    return { bucketKey: `1h:${start}`, bucketStartMs: start };
  }
  if (htf === '2h' || htf === '4h') {
    const bucketMs = htf === '2h' ? TWO_HOUR_MS : FOUR_HOUR_MS;
    if (mode === 'FOREX_NY') {
      const start = alignForexMultiHourBucketOpenMs(openTimeMs, bucketMs);
      return { bucketKey: `${htf}:${start}`, bucketStartMs: start };
    }
    if (mode === 'INDIA_IST') {
      const istMs = openTimeMs + IST_OFFSET_MS;
      const istDayStartUtcMs = Math.floor(istMs / DAY_MS) * DAY_MS - IST_OFFSET_MS;
      const nseOpenMs = istDayStartUtcMs + (9 * 60 + 15) * 60_000;
      if (openTimeMs >= nseOpenMs) {
        const slot = Math.floor((openTimeMs - nseOpenMs) / bucketMs);
        const start = nseOpenMs + slot * bucketMs;
        return { bucketKey: `${htf}:${start}`, bucketStartMs: start };
      }
      const start = istDayStartUtcMs + Math.floor((openTimeMs - istDayStartUtcMs) / bucketMs) * bucketMs;
      return { bucketKey: `${htf}:${start}`, bucketStartMs: start };
    }
    const start = Math.floor(openTimeMs / bucketMs) * bucketMs;
    return { bucketKey: `${htf}:${start}`, bucketStartMs: start };
  }

  const keys = getMarketPeriodKeys(openTimeMs, mode);
  if (htf === '1D') {
    return { bucketKey: `1D:${keys.dayKey}`, bucketStartMs: openTimeMs };
  }
  if (htf === '1W') {
    return { bucketKey: `1W:${keys.weekKey}`, bucketStartMs: openTimeMs };
  }
  return { bucketKey: `1M:${keys.monthKey}`, bucketStartMs: openTimeMs };
}

function finalizeBucket(
  timeframe: HtfCandleTimeframe,
  bucketKey: string,
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
  isCurrent: boolean,
  source: 'backend_live' | 'resampled',
): HtfResampledCandle {
  const changePct = open > 0 ? ((close - open) / open) * 100 : 0;
  return {
    timeframe,
    bucketKey,
    openTimeMs,
    open,
    high,
    low,
    close,
    volume,
    isBullish: close >= open,
    isCurrent,
    changePct,
    source,
  };
}

/**
 * Resamples the tail of `candles` into the latest `count` (1..3) higher-timeframe candles.
 * Scans backwards so long intraday histories remain fast (O(tail)).
 */
export function resampleCandlesToHtf(
  candles: readonly CanonicalCandle[],
  htf: HtfCandleTimeframe,
  count: number,
  mode: PeriodMarketMode,
): HtfResampledCandle[] {
  const targetCount = Math.max(1, Math.min(3, Math.round(count)));
  if (!candles.length) return [];

  // Scan backwards to find the start index covering `targetCount` distinct HTF buckets
  const seenKeys: string[] = [];
  let startIdx = 0;
  let lastSeenKey = '';

  for (let i = candles.length - 1; i >= 0; i--) {
    const c = candles[i];
    if (!c || !Number.isFinite(c.openTimeMs) || !Number.isFinite(c.close)) continue;
    const { bucketKey } = getHtfBucketInfo(c.openTimeMs, htf, mode);
    if (bucketKey !== lastSeenKey) {
      if (seenKeys.length >= targetCount) {
        startIdx = i + 1;
        break;
      }
      seenKeys.push(bucketKey);
      lastSeenKey = bucketKey;
    }
    startIdx = i;
  }

  interface MutableBucket {
    bucketKey: string;
    openTimeMs: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }

  const buckets: MutableBucket[] = [];
  let active: MutableBucket | null = null;

  for (let i = startIdx; i < candles.length; i++) {
    const c = candles[i];
    if (
      !c ||
      !Number.isFinite(c.openTimeMs) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close)
    ) {
      continue;
    }
    const { bucketKey, bucketStartMs } = getHtfBucketInfo(c.openTimeMs, htf, mode);
    if (!active || active.bucketKey !== bucketKey) {
      active = {
        bucketKey,
        openTimeMs:
          htf === '5m' ||
          htf === '15m' ||
          htf === '30m' ||
          htf === '1h' ||
          htf === '2h' ||
          htf === '4h'
            ? bucketStartMs
            : c.openTimeMs,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: Number.isFinite(c.volume) ? c.volume : 0,
      };
      buckets.push(active);
    } else {
      if (c.high > active.high) active.high = c.high;
      if (c.low < active.low) active.low = c.low;
      active.close = c.close;
      if (Number.isFinite(c.volume)) active.volume += c.volume;
    }
  }

  const sliced = buckets.slice(-targetCount);
  return sliced.map((b, idx) =>
    finalizeBucket(
      htf,
      b.bucketKey,
      b.openTimeMs,
      b.open,
      b.high,
      b.low,
      b.close,
      b.volume,
      idx === sliced.length - 1,
      'resampled',
    ),
  );
}

/**
 * Merges authentic backend HTF candles with live chart candles for accurate real-time
 * forming candles without lookahead bias during Bar Replay.
 */
export function buildMergedHtfCandles(params: {
  activeCandles: readonly CanonicalCandle[];
  backendHtfCandles?: readonly CanonicalCandle[];
  htf: HtfCandleTimeframe;
  count: number;
  marketMode: PeriodMarketMode;
  isReplayActive?: boolean;
}): HtfResampledCandle[] {
  const {
    activeCandles,
    backendHtfCandles,
    htf,
    count,
    marketMode,
    isReplayActive = false,
  } = params;
  const targetCount = Math.max(1, Math.min(3, Math.round(count)));

  const liveBuckets = resampleCandlesToHtf(activeCandles, htf, targetCount, marketMode);
  if (isReplayActive || !backendHtfCandles || backendHtfCandles.length === 0) {
    return liveBuckets;
  }

  // Keep chronological order from backend tail (targetCount + 2 safety window)
  const validBackend = backendHtfCandles
    .slice(-(targetCount + 2))
    .filter(
      (c) =>
        c &&
        Number.isFinite(c.openTimeMs) &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close),
    );

  if (validBackend.length === 0) {
    return liveBuckets;
  }

  // If the user explicitly picked a timeframe strictly LOWER than the active chart TF
  // (e.g. showing 1H candles on a 1D chart), trust authentic backend candles directly
  // without corrupting them with coarser chart bars.
  const htfSec = getNominalTimeframeDurationSec(htf) ?? 60;
  const activeTfSec =
    activeCandles.length > 0 && activeCandles[activeCandles.length - 1]?.timeframe
      ? getNominalTimeframeDurationSec(activeCandles[activeCandles.length - 1].timeframe) ?? 0
      : 0;
  const isRequestedLowerThanChart = activeTfSec > 0 && htfSec < activeTfSec;

  interface MergedEntry {
    bucketKey: string;
    openTimeMs: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    source: 'backend_live' | 'resampled';
  }

  const mergedOrder: string[] = [];
  const mergedMap = new Map<string, MergedEntry>();

  for (const bc of validBackend) {
    const { bucketKey } = getHtfBucketInfo(bc.openTimeMs, htf, marketMode);
    if (!mergedMap.has(bucketKey)) {
      mergedOrder.push(bucketKey);
    }
    mergedMap.set(bucketKey, {
      bucketKey,
      openTimeMs: bc.openTimeMs,
      open: bc.open,
      high: bc.high,
      low: bc.low,
      close: bc.close,
      volume: Number.isFinite(bc.volume) ? bc.volume : 0,
      source: 'backend_live',
    });
  }

  const latestBackendTimeMs = validBackend[validBackend.length - 1].openTimeMs;

  if (!isRequestedLowerThanChart) {
    for (const lb of liveBuckets) {
      const existing = mergedMap.get(lb.bucketKey);
      if (existing) {
        // Merge live ticks onto authentic backend bar so Open/High/Low never lose earlier session extremes
        existing.high = Math.max(existing.high, lb.high);
        existing.low = Math.min(existing.low, lb.low);
        existing.close = lb.close;
        existing.volume = Math.max(existing.volume, lb.volume);
        existing.source = 'backend_live';
      } else if (lb.openTimeMs > latestBackendTimeMs) {
        // Fresh rollover period arrived on live chart before backend HTF cache refreshed
        mergedOrder.push(lb.bucketKey);
        mergedMap.set(lb.bucketKey, {
          bucketKey: lb.bucketKey,
          openTimeMs: lb.openTimeMs,
          open: lb.open,
          high: lb.high,
          low: lb.low,
          close: lb.close,
          volume: lb.volume,
          source: 'resampled',
        });
      }
    }
  } else if (activeCandles.length > 0 && mergedOrder.length > 0) {
    // Still sync the latest live LTP close onto the rightmost backend lower-TF candle
    const liveLast = activeCandles[activeCandles.length - 1];
    const lastEntry = mergedMap.get(mergedOrder[mergedOrder.length - 1]);
    if (liveLast && lastEntry && Number.isFinite(liveLast.close)) {
      lastEntry.close = liveLast.close;
      if (liveLast.close > lastEntry.high) lastEntry.high = liveLast.close;
      if (liveLast.close < lastEntry.low) lastEntry.low = liveLast.close;
    }
  }

  const finalEntries = mergedOrder
    .map((k) => mergedMap.get(k)!)
    .sort((a, b) => a.openTimeMs - b.openTimeMs)
    .slice(-targetCount);

  return finalEntries.map((entry, idx) =>
    finalizeBucket(
      htf,
      entry.bucketKey,
      entry.openTimeMs,
      entry.open,
      entry.high,
      entry.low,
      entry.close,
      entry.volume,
      idx === finalEntries.length - 1,
      entry.source,
    ),
  );
}

/**
 * Lightweight O(G) countdown updater so 1s timer ticks never re-resample candle arrays.
 */
export function attachHtfCountdowns(
  groups: readonly HtfCandleGroup[],
  params: {
    marketContext?: PeriodMarketContext;
    showTimer?: boolean;
    isReplayActive?: boolean;
    nowMs?: number;
  },
): HtfCandleGroup[] {
  const { marketContext, showTimer = true, isReplayActive = false, nowMs = Date.now() } = params;
  if (!groups.length) return [];
  if (!showTimer || isReplayActive) {
    return groups.some((g) => g.countdownText !== null)
      ? groups.map((g) => ({ ...g, countdownText: null }))
      : (groups as HtfCandleGroup[]);
  }
  const countdownCtx: CandleCountdownMarketContext | string | null | undefined = marketContext;
  return groups.map((g) => {
    const latest = g.candles[g.candles.length - 1];
    const countdownText = latest
      ? formatCandleCloseCountdown(g.timeframe, latest.openTimeMs, nowMs, countdownCtx)
      : null;
    if (countdownText === g.countdownText) return g;
    return { ...g, countdownText };
  });
}

/**
 * Builds all active HTF Candle groups ready for rendering on the chart right margin.
 */
export function buildHtfCandleGroups(params: {
  activeCandles: readonly CanonicalCandle[];
  chartTimeframe: string;
  mode: HtfCandlesMode;
  customTimeframesCsv: string;
  count: number;
  backendCandlesByTf?: Readonly<Partial<Record<HtfCandleTimeframe, readonly CanonicalCandle[]>>>;
  marketContext?: PeriodMarketContext;
  showTimer?: boolean;
  isReplayActive?: boolean;
  nowMs?: number;
}): HtfCandleGroup[] {
  const {
    activeCandles,
    chartTimeframe,
    mode,
    customTimeframesCsv,
    count,
    backendCandlesByTf,
    marketContext,
    showTimer = true,
    isReplayActive = false,
    nowMs = Date.now(),
  } = params;

  if (!activeCandles.length) return [];

  const targetTfs = resolveEffectiveHtfTimeframes(chartTimeframe, mode, customTimeframesCsv);
  if (targetTfs.length === 0) return [];

  const marketMode = resolvePeriodMarketMode(marketContext);
  const countdownCtx: CandleCountdownMarketContext | string | null | undefined =
    typeof marketContext === 'string' || marketContext === null || marketContext === undefined
      ? marketContext
      : marketContext;

  const groups: HtfCandleGroup[] = [];
  for (const tf of targetTfs) {
    const merged = buildMergedHtfCandles({
      activeCandles,
      backendHtfCandles: backendCandlesByTf?.[tf],
      htf: tf,
      count,
      marketMode,
      isReplayActive,
    });
    if (merged.length === 0) continue;

    const latest = merged[merged.length - 1];
    const countdownText =
      showTimer && !isReplayActive
        ? formatCandleCloseCountdown(tf, latest.openTimeMs, nowMs, countdownCtx)
        : null;

    groups.push({
      timeframe: tf,
      label: formatHtfTimeframeLabel(tf),
      candles: merged,
      countdownText,
    });
  }

  return groups;
}
