/**
 * Candle Data Validation & Lightweight Charts v5 Transformation Layer.
 *
 * Integrity Rules:
 * - Rejects malformed, non-finite, negative, or inverted OHLCV records (`high < low`, etc.).
 * - Deduplicates by `openTimeMs` and sorts strictly ascending.
 * - Converts UTC milliseconds (`openTimeMs`) to Lightweight Charts `UTCTimestamp` (seconds).
 * - Never fabricates or interpolates missing candles.
 */

import type { CandlestickData, UTCTimestamp } from '../tv-engine';
import type { CanonicalCandle, CrosshairLegendData } from '../types/market';
import { mergeCandlePreservingRange } from '../utils/candle-merge';

export interface TransformedCandleResult {
  validCandles: CanonicalCandle[];
  chartBars: CandlestickData<UTCTimestamp>[];
  byTimeSec: Map<number, CanonicalCandle>;
  rejectedCount: number;
}

export function isValidCanonicalCandle(candle: unknown): candle is CanonicalCandle {
  if (!candle || typeof candle !== 'object') {
    return false;
  }
  const c = candle as Partial<CanonicalCandle>;
  if (typeof c.symbol !== 'string' || c.symbol.trim().length < 2) {
    return false;
  }
  if (typeof c.openTimeMs !== 'number' || !Number.isFinite(c.openTimeMs) || c.openTimeMs <= 0) {
    return false;
  }
  if (
    typeof c.open !== 'number' ||
    typeof c.high !== 'number' ||
    typeof c.low !== 'number' ||
    typeof c.close !== 'number' ||
    (c.volume !== null && c.volume !== undefined && typeof c.volume !== 'number')
  ) {
    return false;
  }
  if (
    !Number.isFinite(c.open) ||
    !Number.isFinite(c.high) ||
    !Number.isFinite(c.low) ||
    !Number.isFinite(c.close) ||
    (typeof c.volume === 'number' && !Number.isFinite(c.volume))
  ) {
    return false;
  }
  if (c.open <= 0 || c.high <= 0 || c.low <= 0 || c.close <= 0 || (typeof c.volume === 'number' && c.volume < 0)) {
    return false;
  }
  if (c.high < Math.max(c.open, c.close, c.low)) {
    return false;
  }
  if (c.low > Math.min(c.open, c.close, c.high)) {
    return false;
  }
  return true;
}

function resolveCandleFreshnessMs(candle: CanonicalCandle): number {
  const explicit = (candle as { updatedAtMs?: unknown }).updatedAtMs;
  if (typeof explicit === 'number' && Number.isFinite(explicit)) {
    return explicit;
  }
  if (typeof candle.ingestedAt === 'string' && candle.ingestedAt) {
    const parsed = Date.parse(candle.ingestedAt);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return 0;
}

function mergeBucketCollision(existing: CanonicalCandle, incoming: CanonicalCandle): CanonicalCandle {
  if (existing.isComplete !== incoming.isComplete) {
    return mergeCandlePreservingRange(existing, incoming);
  }
  const existingFreshMs = resolveCandleFreshnessMs(existing);
  const incomingFreshMs = resolveCandleFreshnessMs(incoming);
  if (existingFreshMs > incomingFreshMs) {
    return mergeCandlePreservingRange(incoming, existing);
  }
  return mergeCandlePreservingRange(existing, incoming);
}

export function extractValidSortedCandles(
  rawCandles: readonly unknown[],
  alreadyValidated = false,
): { validCandles: CanonicalCandle[]; rejectedCount: number } {
  if (alreadyValidated) {
    const typed = rawCandles as readonly CanonicalCandle[];
    let isStrictlyAscending = true;
    let prevSec = 0;
    for (let i = 0; i < typed.length; i++) {
      const openMs = typed[i]?.openTimeMs;
      if (typeof openMs !== 'number' || !Number.isFinite(openMs) || openMs <= 0) {
        isStrictlyAscending = false;
        break;
      }
      const tSec = Math.floor(openMs / 1000);
      if (tSec <= prevSec) {
        isStrictlyAscending = false;
        break;
      }
      prevSec = tSec;
    }
    if (isStrictlyAscending) {
      return { validCandles: typed as CanonicalCandle[], rejectedCount: 0 };
    }
  }
  const len = rawCandles.length;
  if (len === 0) {
    return { validCandles: [], rejectedCount: 0 };
  }

  // Fast monotonic O(N) path (zero Map allocation & zero Array.sort when already strictly ascending)
  const fastValid: CanonicalCandle[] = [];
  let prevTimeSec = -1;
  let rejectedCount = 0;
  let needsFallbackDedupeOrSort = false;

  for (let i = 0; i < len; i++) {
    const item = rawCandles[i];
    if (!isValidCanonicalCandle(item)) {
      rejectedCount += 1;
      continue;
    }
    const timeSec = Math.floor(item.openTimeMs / 1000);
    if (timeSec <= 0) {
      rejectedCount += 1;
      continue;
    }
    if (timeSec <= prevTimeSec) {
      needsFallbackDedupeOrSort = true;
      break;
    }
    prevTimeSec = timeSec;
    const normalizedItem: CanonicalCandle =
      item.volume === null || item.volume === undefined
        ? { ...item, volume: 0, volumeAvailable: false }
        : item;
    fastValid.push(normalizedItem);
  }

  if (!needsFallbackDedupeOrSort) {
    return { validCandles: fastValid, rejectedCount };
  }

  // Fallback path for out-of-order or duplicate timestamps: merge collisions via mergeCandlePreservingRange
  const dedupedByTimeSec = new Map<number, CanonicalCandle>();
  rejectedCount = 0;

  for (let i = 0; i < len; i++) {
    const item = rawCandles[i];
    if (!isValidCanonicalCandle(item)) {
      rejectedCount += 1;
      continue;
    }
    const timeSec = Math.floor(item.openTimeMs / 1000);
    if (timeSec <= 0) {
      rejectedCount += 1;
      continue;
    }
    const normalizedItem: CanonicalCandle =
      item.volume === null || item.volume === undefined
        ? { ...item, volume: 0, volumeAvailable: false }
        : item;
    const existing = dedupedByTimeSec.get(timeSec);
    dedupedByTimeSec.set(
      timeSec,
      existing ? mergeBucketCollision(existing, normalizedItem) : normalizedItem,
    );
  }

  const sortedEntries = Array.from(dedupedByTimeSec.entries()).sort((a, b) => a[0] - b[0]);
  const validCandles = new Array<CanonicalCandle>(sortedEntries.length);
  for (let i = 0; i < sortedEntries.length; i++) {
    validCandles[i] = sortedEntries[i][1];
  }

  return { validCandles, rejectedCount };
}

export function transformCanonicalCandles(
  rawCandles: readonly unknown[],
  options?: { alreadyValidated?: boolean },
): TransformedCandleResult {
  const { validCandles, rejectedCount } = extractValidSortedCandles(
    rawCandles,
    options?.alreadyValidated,
  );

  const chartBars = new Array<CandlestickData<UTCTimestamp>>(validCandles.length);
  const byTimeSec = new Map<number, CanonicalCandle>();

  for (let i = 0; i < validCandles.length; i++) {
    const candle = validCandles[i];
    const timeSec = Math.floor(candle.openTimeMs / 1000);
    byTimeSec.set(timeSec, candle);
    chartBars[i] = {
      time: timeSec as UTCTimestamp,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
    };
  }

  return {
    validCandles,
    chartBars,
    byTimeSec,
    rejectedCount,
  };
}

export function computeOhlcLegendFromCandle(candle: CanonicalCandle): CrosshairLegendData {
  const change = candle.close - candle.open;
  const changePercent = candle.open > 0 ? (change / candle.open) * 100 : 0;
  return {
    timeMs: candle.openTimeMs,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
    change,
    changePercent,
    isBullish: candle.close >= candle.open,
  };
}
