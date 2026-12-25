/**
 * Strict Contiguous Watermark & Gap Ledger (`continuity-watermark.ts`).
 *
 * Tracks per-series verified continuous spans (`[contiguousFromMs, contiguousToMs]`)
 * and prevents disconnected stale islands (e.g., Dec 5 concatenated onto Dec 23 after
 * an interrupted catch-up or HTTP 429) from ever being stitched into an artificial
 * chart gap-up / gap-down.
 */

import type { StoredCandle } from './types';
import type { SqliteAppStore } from './sqlite-app-store';
import {
  detectForexWeekdayGap,
  isForexCrypto247Symbol,
  isForexNySeries,
} from '../feeds/forex-session-utils';
import { getTimeframeDurationMs, parseCanonicalTimeframe } from '../feeds/timeframe-utils';

export interface SeriesContinuityWatermark {
  instrumentId: string;
  timeframe: string;
  contiguousFromMs: number;
  contiguousToMs: number;
  lastVerifiedAtMs: number;
  unhealedGapStartMs: number | null;
  unhealedGapEndMs: number | null;
}

export interface ContiguousTailExtraction {
  candles: StoredCandle[];
  hasDisconnectedIsland: boolean;
  gapStartMs: number;
  gapEndMs: number;
  droppedOlderIslandCount: number;
}

const WATERMARK_SETTING_KEY = 'candle_continuity_watermarks_v1';
const MAX_PERSISTED_WATERMARKS = 256;
const IST_OFFSET_MS = 19_800_000;

/**
 * Checks whether a time step between two adjacent candles represents an unhealed
 * multi-bar trading-session hole (as opposed to normal weekend, Forex NY rollover,
 * holiday, or NSE/BSE overnight closure).
 */
export function isUnhealedSeriesIslandGap(
  prevMs: number,
  nextMs: number,
  timeframe: string,
  tfMs: number,
  instrumentId: string,
  symbol: string,
): boolean {
  if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs) || nextMs <= prevMs || tfMs <= 0) {
    return false;
  }
  const parsed = parseCanonicalTimeframe(timeframe);
  if (parsed?.unit === 'T') return false;
  const diffMs = nextMs - prevMs;

  // Allow small single-bar hiccups (up to 3 bars) to render naturally without hiding history;
  // strictly isolate severe multi-bar disconnected islands (>= 4 bars or >= 4 hours on sub-hour).
  const minIslandBars = tfMs < 3_600_000 ? 6 : 4;
  if (diffMs < tfMs * minIslandBars) {
    return false;
  }

  const upperId = instrumentId.trim().toUpperCase();
  const upperSym = symbol.trim().toUpperCase();
  const isForexNy =
    (isForexNySeries(upperId) || isForexNySeries(upperSym)) &&
    !isForexCrypto247Symbol(upperSym);

  if (parsed?.unit === 'M' && diffMs <= (parsed.count * 31 + 10) * 86_400_000) {
    return false;
  }
  if (parsed?.unit === 'W' && diffMs <= (parsed.count * 7 + (isForexNy ? 14 : 7)) * 86_400_000) {
    return false;
  }

  if (isForexNy) {
    if (tfMs >= 86_400_000) {
      // Allow up to 5 calendar days for weekends + consecutive Christmas/New Year holidays
      return diffMs > Math.max(tfMs * 4, 5 * 86_400_000);
    }
    const probe: StoredCandle[] = [
      {
        instrumentId: upperId,
        symbol: upperSym,
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe,
        openTimeMs: prevMs,
        open: 1,
        high: 1,
        low: 1,
        close: 1,
        volume: 0,
        isComplete: true,
        source: 'probe',
        updatedAtMs: prevMs,
      },
      {
        instrumentId: upperId,
        symbol: upperSym,
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe,
        openTimeMs: nextMs,
        open: 1,
        high: 1,
        low: 1,
        close: 1,
        volume: 0,
        isComplete: true,
        source: 'probe',
        updatedAtMs: nextMs,
      },
    ];
    const fxGap = detectForexWeekdayGap(probe, tfMs, upperSym, 2);
    if (!fxGap.hasGap) return false;
    return fxGap.missingBarsEstimate >= minIslandBars;
  }

  const isIndian =
    upperId.startsWith('FYERS:') ||
    upperId.startsWith('NSE:') ||
    upperId.startsWith('BSE:') ||
    upperId.startsWith('MCX:');
  if (isIndian) {
    const prevDay = Math.floor((prevMs + IST_OFFSET_MS) / 86_400_000);
    const nextDay = Math.floor((nextMs + IST_OFFSET_MS) / 86_400_000);
    // Indian markets can have 3–4 day extended holiday weekends (Diwali / Holi + Sat/Sun)
    if (nextDay > prevDay && diffMs <= 6 * 86_400_000) {
      return false;
    }
    return diffMs > Math.max(tfMs * minIslandBars, 6 * 86_400_000);
  }

  // 24/7 Crypto: strictly continuous — any gap >= minIslandBars is a real missing-bar island
  return true;
}

/**
 * Scans backwards from the newest candle and isolates the latest contiguous tail whenever
 * a severe unhealed multi-bar island gap (e.g. Dec 5 directly adjacent to Dec 23) exists.
 *
 * Guarantees the chart never stitches two disconnected historical islands across an unhealed
 * gap into a misleading vertical price cliff.
 */
export function extractLatestContiguousTail(
  candles: readonly StoredCandle[],
  timeframe: string,
  instrumentId: string,
  symbol: string,
): ContiguousTailExtraction {
  if (candles.length < 2) {
    return {
      candles: [...candles],
      hasDisconnectedIsland: false,
      gapStartMs: 0,
      gapEndMs: 0,
      droppedOlderIslandCount: 0,
    };
  }
  const tfMs = getTimeframeDurationMs(timeframe);
  if (tfMs <= 0) {
    return {
      candles: [...candles],
      hasDisconnectedIsland: false,
      gapStartMs: 0,
      gapEndMs: 0,
      droppedOlderIslandCount: 0,
    };
  }

  for (let i = candles.length - 1; i >= 1; i -= 1) {
    const prevMs = candles[i - 1].openTimeMs;
    const currMs = candles[i].openTimeMs;
    if (isUnhealedSeriesIslandGap(prevMs, currMs, timeframe, tfMs, instrumentId, symbol)) {
      const tail = candles.slice(i);
      return {
        candles: tail,
        hasDisconnectedIsland: true,
        gapStartMs: prevMs,
        gapEndMs: currMs,
        droppedOlderIslandCount: i,
      };
    }
  }

  return {
    candles: [...candles],
    hasDisconnectedIsland: false,
    gapStartMs: 0,
    gapEndMs: 0,
    droppedOlderIslandCount: 0,
  };
}

export class ContinuityWatermarkLedger {
  private readonly entries = new Map<string, SeriesContinuityWatermark>();
  private appStore: SqliteAppStore | null = null;
  private dirty = false;
  private lastPersistAtMs = 0;

  private makeKey(instrumentId: string, timeframe: string): string {
    return `${instrumentId.trim().toUpperCase()}::${timeframe.trim()}`;
  }

  public attachStore(appStore: SqliteAppStore): void {
    this.appStore = appStore;
    try {
      const saved = appStore.getSetting(WATERMARK_SETTING_KEY);
      const rawMap = saved.value?.entries;
      if (rawMap && typeof rawMap === 'object') {
        for (const [key, val] of Object.entries(rawMap as Record<string, unknown>)) {
          if (!val || typeof val !== 'object') continue;
          const v = val as Partial<SeriesContinuityWatermark>;
          if (
            typeof v.instrumentId === 'string' &&
            typeof v.timeframe === 'string' &&
            typeof v.contiguousFromMs === 'number' &&
            typeof v.contiguousToMs === 'number'
          ) {
            this.entries.set(key, {
              instrumentId: v.instrumentId,
              timeframe: v.timeframe,
              contiguousFromMs: v.contiguousFromMs,
              contiguousToMs: v.contiguousToMs,
              lastVerifiedAtMs: Number(v.lastVerifiedAtMs) || Date.now(),
              unhealedGapStartMs: typeof v.unhealedGapStartMs === 'number' ? v.unhealedGapStartMs : null,
              unhealedGapEndMs: typeof v.unhealedGapEndMs === 'number' ? v.unhealedGapEndMs : null,
            });
          }
        }
      }
    } catch {
      // Non-fatal: start fresh in memory
    }
  }

  public get(instrumentId: string, timeframe: string): SeriesContinuityWatermark | null {
    return this.entries.get(this.makeKey(instrumentId, timeframe)) ?? null;
  }

  public recordVerifiedSeries(
    instrumentId: string,
    symbol: string,
    timeframe: string,
    candles: readonly StoredCandle[],
  ): SeriesContinuityWatermark | null {
    if (candles.length === 0) return null;
    const normInst = instrumentId.trim().toUpperCase();
    const normTf = timeframe.trim();
    const key = this.makeKey(normInst, normTf);
    const tail = extractLatestContiguousTail(candles, normTf, normInst, symbol);
    const contiguousCandles = tail.candles;
    if (contiguousCandles.length === 0) return null;

    const fromMs = contiguousCandles[0].openTimeMs;
    const toMs = contiguousCandles[contiguousCandles.length - 1].openTimeMs;
    const existing = this.entries.get(key);
    const nowMs = Date.now();

    // Expand verified range when new verified slice overlaps or cleanly extends existing contiguous range
    let mergedFrom = fromMs;
    let mergedTo = toMs;
    if (existing && !tail.hasDisconnectedIsland) {
      const tfMs = Math.max(1_000, getTimeframeDurationMs(normTf));
      const overlapsOrTouches =
        fromMs <= existing.contiguousToMs + tfMs * 2 &&
        toMs >= existing.contiguousFromMs - tfMs * 2;
      if (overlapsOrTouches) {
        mergedFrom = Math.min(existing.contiguousFromMs, fromMs);
        mergedTo = Math.max(existing.contiguousToMs, toMs);
      }
    }

    const next: SeriesContinuityWatermark = {
      instrumentId: normInst,
      timeframe: normTf,
      contiguousFromMs: mergedFrom,
      contiguousToMs: mergedTo,
      lastVerifiedAtMs: nowMs,
      unhealedGapStartMs: tail.hasDisconnectedIsland ? tail.gapStartMs : null,
      unhealedGapEndMs: tail.hasDisconnectedIsland ? tail.gapEndMs : null,
    };

    if (this.entries.size >= MAX_PERSISTED_WATERMARKS && !this.entries.has(key)) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.delete(key);
    this.entries.set(key, next);
    this.dirty = true;
    this.maybePersist(false);
    return next;
  }

  public clearSeries(instrumentId?: string, timeframe?: string): void {
    if (!instrumentId) {
      this.entries.clear();
      this.dirty = true;
      this.maybePersist(true);
      return;
    }
    const normInst = instrumentId.trim().toUpperCase();
    if (timeframe) {
      this.entries.delete(this.makeKey(normInst, timeframe));
    } else {
      for (const k of Array.from(this.entries.keys())) {
        if (k.startsWith(`${normInst}::`)) {
          this.entries.delete(k);
        }
      }
    }
    this.dirty = true;
    this.maybePersist(false);
  }

  public flushToDisk(): void {
    this.maybePersist(true);
  }

  private maybePersist(force: boolean): void {
    if (!this.dirty || !this.appStore) return;
    const nowMs = Date.now();
    if (!force && nowMs - this.lastPersistAtMs < 5_000) return;
    this.lastPersistAtMs = nowMs;
    this.dirty = false;
    try {
      const serialized: Record<string, SeriesContinuityWatermark> = {};
      for (const [k, v] of this.entries.entries()) {
        serialized[k] = v;
      }
      this.appStore.saveSetting(
        WATERMARK_SETTING_KEY,
        { version: 1, updatedAtMs: nowMs, entries: serialized },
        'sync',
      );
    } catch {
      // Non-fatal
    }
  }
}
