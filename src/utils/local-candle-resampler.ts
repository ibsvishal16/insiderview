/**
 * Ultra-fast Renderer-Side In-Memory Candle Resampler (`local-candle-resampler.ts`).
 *
 * Powers `< 5ms` zero-IPC, zero-network instant timeframe switching when a finer
 * continuous base timeframe (`1m`, `5m`, `15m`, `1h`, `1D`) is already resident in
 * `HistoricalDataManager` RAM, aligned cleanly with institutional session schedules
 * (`FOREX_NY` DST-aware 17:00 NY rollover, `NSE_IST` 09:15 IST, and Crypto `UTC`).
 */

import type { CanonicalCandle, Timeframe } from '../types/market';
import {
  getNominalTimeframeDurationSec,
  parseTimeframeInput,
} from './timeframe';

export type LocalResampleSchedule = 'UTC' | 'NSE_IST' | 'FOREX_NY';

const MONDAY_EPOCH_MS = Date.UTC(1970, 0, 5, 0, 0, 0);
const IST_OFFSET_MS = 19_800_000;

function isForex247CryptoSymbol(raw: string): boolean {
  const s = String(raw || '').trim().toUpperCase().split(':').pop() || '';
  return s === 'BTCUSD' || s === 'ETHUSD' || s === 'BTCUSDT' || s === 'ETHUSDT';
}

export function resolveLocalResampleSchedule(instrumentIdOrSymbol: string): LocalResampleSchedule {
  const upper = String(instrumentIdOrSymbol || '').trim().toUpperCase();
  if (
    (upper.startsWith('EXNESS:') || upper.includes(':FOREX:')) &&
    !isForex247CryptoSymbol(upper)
  ) {
    return 'FOREX_NY';
  }
  if (
    upper.startsWith('FYERS:') ||
    upper.startsWith('NSE:') ||
    upper.startsWith('BSE:') ||
    upper.startsWith('MCX:')
  ) {
    return 'NSE_IST';
  }
  return 'UTC';
}

/** NY 17:00 rollover UTC hour: 21:00 UTC during US EDT (2nd Sun Mar -> 1st Sun Nov), 22:00 UTC during EST. */
function getNyRolloverUtcHour(utcMs: number): number {
  const dt = new Date(utcMs);
  const year = dt.getUTCFullYear();
  const mar1Dow = new Date(Date.UTC(year, 2, 1)).getUTCDay();
  const dstStart = Date.UTC(year, 2, 1 + ((7 - mar1Dow) % 7) + 7, 7, 0, 0, 0);
  const nov1Dow = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  const dstEnd = Date.UTC(year, 10, 1 + ((7 - nov1Dow) % 7), 6, 0, 0, 0);
  return utcMs >= dstStart && utcMs < dstEnd ? 21 : 22;
}

function getNyTradingDateUtcMs(utcMs: number): number {
  const rolloverHour = getNyRolloverUtcHour(utcMs);
  const shifted = new Date(utcMs + (24 - rolloverHour) * 3_600_000);
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
}

function alignForexNyMultiHourOpenMs(utcMs: number, bucketMs: number): number {
  const rolloverHour = getNyRolloverUtcHour(utcMs);
  const shifted = new Date(utcMs + (24 - rolloverHour) * 3_600_000);
  const tradingDayStart =
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) -
    (24 - rolloverHour) * 3_600_000;
  const elapsed = Math.max(0, utcMs - tradingDayStart);
  return tradingDayStart + Math.floor(elapsed / bucketMs) * bucketMs;
}

export function alignLocalCandleBucketOpenMs(
  openTimeMs: number,
  targetTimeframe: string,
  targetBucketMs: number,
  schedule: LocalResampleSchedule,
): number {
  const parsed = parseTimeframeInput(targetTimeframe);
  if (!parsed) {
    return Math.floor(openTimeMs / Math.max(1, targetBucketMs)) * Math.max(1, targetBucketMs);
  }

  if (parsed.unit === 'W') {
    const shiftedMs =
      schedule === 'FOREX_NY'
        ? getNyTradingDateUtcMs(openTimeMs)
        : schedule === 'NSE_IST'
          ? openTimeMs + IST_OFFSET_MS
          : openTimeMs;
    const dt = new Date(shiftedMs);
    const dow = dt.getUTCDay();
    const diffToMonday = dow === 0 ? -6 : 1 - dow;
    const mondayMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() + diffToMonday);
    if (parsed.count === 1) return mondayMs;
    const weeks = Math.floor((mondayMs - MONDAY_EPOCH_MS) / 604_800_000);
    return MONDAY_EPOCH_MS + Math.floor(weeks / parsed.count) * parsed.count * 604_800_000;
  }

  if (parsed.unit === 'M') {
    const shiftedMs =
      schedule === 'FOREX_NY'
        ? getNyTradingDateUtcMs(openTimeMs)
        : schedule === 'NSE_IST'
          ? openTimeMs + IST_OFFSET_MS
          : openTimeMs;
    const dt = new Date(shiftedMs);
    const totalMonths = dt.getUTCFullYear() * 12 + dt.getUTCMonth();
    const bucketMonths = Math.floor(totalMonths / parsed.count) * parsed.count;
    return Date.UTC(Math.floor(bucketMonths / 12), bucketMonths % 12, 1);
  }

  if (parsed.unit === 'D') {
    if (schedule === 'FOREX_NY') {
      const dayUtc = getNyTradingDateUtcMs(openTimeMs);
      if (parsed.count === 1) return dayUtc;
      return Math.floor(Math.floor(dayUtc / 86_400_000) / parsed.count) * parsed.count * 86_400_000;
    }
    if (schedule === 'NSE_IST') {
      const dt = new Date(openTimeMs + IST_OFFSET_MS);
      const dayUtc = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
      if (parsed.count === 1) return dayUtc;
      return Math.floor(Math.floor(dayUtc / 86_400_000) / parsed.count) * parsed.count * 86_400_000;
    }
    const dayUtc = Math.floor(openTimeMs / 86_400_000) * 86_400_000;
    if (parsed.count === 1) return dayUtc;
    return Math.floor(Math.floor(dayUtc / 86_400_000) / parsed.count) * parsed.count * 86_400_000;
  }

  if (
    schedule === 'FOREX_NY' &&
    targetBucketMs > 3_600_000 &&
    targetBucketMs < 86_400_000 &&
    targetBucketMs % 3_600_000 === 0
  ) {
    return alignForexNyMultiHourOpenMs(openTimeMs, targetBucketMs);
  }

  if (schedule === 'NSE_IST' && (parsed.unit === 'h' || parsed.unit === 'm')) {
    const ist = new Date(openTimeMs + IST_OFFSET_MS);
    const istMid = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
    const openUtc = istMid - IST_OFFSET_MS + (9 * 60 + 15) * 60_000;
    const step = Math.max(1, targetBucketMs);
    if (openTimeMs >= openUtc) {
      return openUtc + Math.floor((openTimeMs - openUtc) / step) * step;
    }
    return openUtc - Math.ceil((openUtc - openTimeMs) / step) * step;
  }

  if (
    schedule === 'UTC' &&
    targetBucketMs > 3_600_000 &&
    targetBucketMs < 86_400_000 &&
    targetBucketMs % 3_600_000 === 0
  ) {
    const utcDayStartMs = Math.floor(openTimeMs / 86_400_000) * 86_400_000;
    return utcDayStartMs + Math.floor((openTimeMs - utcDayStartMs) / targetBucketMs) * targetBucketMs;
  }

  return Math.floor(openTimeMs / Math.max(1, targetBucketMs)) * Math.max(1, targetBucketMs);
}

/**
 * Returns candidate finer source timeframes in priority order that cleanly divide `targetTimeframe`.
 * Only exact integer divisors are eligible (e.g. `15m` <- `5m`, `3m`, `1m`; `4h` <- `2h`, `1h`, `30m`, `15m`).
 */
export function getCandidateFinerSourceTimeframes(targetTimeframe: string): Timeframe[] {
  const parsed = parseTimeframeInput(targetTimeframe);
  if (!parsed || parsed.unit === 'T' || parsed.unit === 's') return [];
  const targetSec = getNominalTimeframeDurationSec(targetTimeframe);
  if (!targetSec || targetSec <= 60) return [];

  if (parsed.unit === 'm') {
    const candidates: Timeframe[] = ['30m', '15m', '5m', '3m', '1m'];
    return candidates.filter((tf) => {
      const sec = getNominalTimeframeDurationSec(tf);
      return sec !== null && sec < targetSec && targetSec % sec === 0;
    });
  }

  if (parsed.unit === 'h') {
    const candidates: Timeframe[] = ['2h', '1h', '30m', '15m', '5m', '1m'];
    return candidates.filter((tf) => {
      const sec = getNominalTimeframeDurationSec(tf);
      return sec !== null && sec < targetSec && targetSec % sec === 0;
    });
  }

  if (parsed.unit === 'D') {
    if (parsed.count > 1) return ['1D'];
    return ['4h', '1h'];
  }

  if (parsed.unit === 'W' || parsed.unit === 'M') {
    return ['1D'];
  }

  return [];
}

/**
 * Resamples an ordered array of finer `CanonicalCandle` bars into `targetTimeframe`
 * cleanly in `< 3ms` in renderer RAM.
 */
export function resampleCanonicalCandlesLocally(
  sourceCandles: readonly CanonicalCandle[],
  targetTimeframe: Timeframe,
  instrumentIdOrSymbol: string,
  nowMs = Date.now(),
): CanonicalCandle[] {
  if (sourceCandles.length === 0) return [];
  const targetSec = getNominalTimeframeDurationSec(targetTimeframe);
  if (!targetSec || targetSec <= 0) return [];
  const targetBucketMs = targetSec * 1000;
  const schedule = resolveLocalResampleSchedule(instrumentIdOrSymbol);

  const buckets = new Map<number, CanonicalCandle>();
  for (let i = 0; i < sourceCandles.length; i += 1) {
    const c = sourceCandles[i];
    if (!Number.isFinite(c.openTimeMs) || c.openTimeMs <= 0) continue;
    const bucketOpen = alignLocalCandleBucketOpenMs(
      c.openTimeMs,
      targetTimeframe,
      targetBucketMs,
      schedule,
    );
    const existing = buckets.get(bucketOpen);
    if (!existing) {
      buckets.set(bucketOpen, {
        ...c,
        timeframe: targetTimeframe,
        openTimeMs: bucketOpen,
        isComplete: bucketOpen + targetBucketMs <= nowMs && c.isComplete,
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume = (existing.volume || 0) + (c.volume || 0);
      if (typeof c.buyVolume === 'number') {
        existing.buyVolume = (existing.buyVolume ?? 0) + c.buyVolume;
      }
      if (typeof c.sellVolume === 'number') {
        existing.sellVolume = (existing.sellVolume ?? 0) + c.sellVolume;
      }
      if (typeof c.tradeCount === 'number' || typeof existing.tradeCount === 'number') {
        existing.tradeCount = (existing.tradeCount ?? 0) + (c.tradeCount ?? 0);
      }
      existing.isComplete = bucketOpen + targetBucketMs <= nowMs && c.isComplete;
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
}
