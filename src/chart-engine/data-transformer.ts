/**
 * Candle Data Validation & Lightweight Charts v5 Transformation Layer.
 *
 * Integrity Rules:
 * - Rejects malformed, non-finite, negative, or inverted OHLCV records (`high < low`, etc.).
 * - Deduplicates by `openTimeMs` and sorts strictly ascending.
 * - Converts UTC milliseconds (`openTimeMs`) to Lightweight Charts `UTCTimestamp` (seconds).
 * - Never fabricates or interpolates missing candles.
 */

import type { CandlestickData, UTCTimestamp } from 'lightweight-charts';
import type { CanonicalCandle, CrosshairLegendData } from '../types/market';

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

export function transformCanonicalCandles(
  rawCandles: readonly unknown[],
): TransformedCandleResult {
  const dedupedByTimeSec = new Map<number, CanonicalCandle>();
  let rejectedCount = 0;

  for (const item of rawCandles) {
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
    dedupedByTimeSec.set(timeSec, normalizedItem);
  }

  const sortedEntries = Array.from(dedupedByTimeSec.entries()).sort((a, b) => a[0] - b[0]);

  const validCandles: CanonicalCandle[] = [];
  const chartBars: CandlestickData<UTCTimestamp>[] = [];
  const byTimeSec = new Map<number, CanonicalCandle>();

  for (const [timeSec, candle] of sortedEntries) {
    validCandles.push(candle);
    byTimeSec.set(timeSec, candle);
    chartBars.push({
      time: timeSec as UTCTimestamp,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
    });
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
