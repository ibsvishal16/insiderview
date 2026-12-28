/**
 * Browser IndexedDB Historical OHLC Cache & Zero-Jump Series Merger for Insiderview Web Terminal.
 *
 * - Persists up to 5,000 candles per (instrumentId, timeframe) locally in IndexedDB
 *   so repeat opens & deep history scrolls are instant with zero Cloudflare D1 storage cost.
 * - Gracefully degrades to an in-memory Map in private browsing or test environments.
 */

import type { CanonicalCandle, Timeframe } from '../types/market';
import { parseTimeframeInput } from '../utils/timeframe';
import {
  isForexWeekendClosedUtcForAlign,
  timeframeToMobileMs,
} from './mobileTimeframeAlign';

const DB_NAME = 'insiderview_web_ohlc_v1';
const DB_VERSION = 1;
const STORE_NAME = 'ohlc_series';
const MAX_CACHED_BARS_PER_SERIES = 5_000;
const MAX_MEMORY_SERIES = 12;
const MAX_IDB_SERIES = 40;
const IDB_SERIES_TTL_MS = 14 * 86_400_000;
const IDB_OPEN_TIMEOUT_MS = 1_500;

interface CachedSeriesRecord {
  key: string;
  updatedAtMs: number;
  candles: CanonicalCandle[];
}

const memoryFallback = new Map<string, CachedSeriesRecord>();
let dbPromise: Promise<IDBDatabase | null> | null = null;
let writeCounter = 0;

function setMemoryLru(key: string, record: CachedSeriesRecord): void {
  if (memoryFallback.has(key)) {
    memoryFallback.delete(key);
  }
  memoryFallback.set(key, record);
  while (memoryFallback.size > MAX_MEMORY_SERIES) {
    const oldestKey = memoryFallback.keys().next().value;
    if (!oldestKey) break;
    memoryFallback.delete(oldestKey);
  }
}

export function getMemoryHistoryCacheSize(): number {
  return memoryFallback.size;
}

function openHistoryDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!db) dbPromise = null;
      resolve(db);
    };
    const timer = setTimeout(() => finish(null), IDB_OPEN_TIMEOUT_MS);
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        }
      };
      req.onblocked = () => finish(null);
      req.onsuccess = () => {
        const db = req.result;
        if (settled) {
          try {
            db.close();
          } catch {
            // ignore
          }
          return;
        }
        db.onclose = () => {
          dbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
          dbPromise = null;
        };
        finish(db);
      };
      req.onerror = () => finish(null);
    } catch {
      finish(null);
    }
  });
  return dbPromise;
}

export function makeSeriesCacheKey(instrumentId: string, timeframe: Timeframe): string {
  return `${instrumentId}::${timeframe}`;
}

const IST_OFFSET_MS = 19_800_000;

function webCacheTfToMs(tf: Timeframe | string): number {
  return timeframeToMobileMs(tf);
}

function classifyCacheMarketKind(instrumentId: string): 'CRYPTO' | 'FOREX' | 'NSE' {
  const upper = String(instrumentId || '').trim().toUpperCase();
  if (
    upper.startsWith('FYERS:') ||
    upper.startsWith('NSE:') ||
    upper.startsWith('NSE_OPT:') ||
    upper.startsWith('BSE:') ||
    upper.startsWith('BSE_OPT:')
  ) {
    return 'NSE';
  }
  if (upper.startsWith('EXNESS:') || upper.startsWith('EXNESS_API:') || upper.includes(':FOREX:')) {
    const bare = (upper.split(':').pop() || '').replace(/[^A-Z0-9]/g, '');
    if (
      bare === 'BTCUSD' ||
      bare === 'ETHUSD' ||
      bare === 'SOLUSD' ||
      bare === 'XRPUSD' ||
      bare === 'BNBUSD' ||
      bare === 'LTCUSD' ||
      bare === 'DOGEUSD' ||
      bare === 'ADAUSD'
    ) {
      return 'CRYPTO';
    }
    return 'FOREX';
  }
  return 'CRYPTO';
}

/**
 * Returns `true` when two consecutive timestamps in a series are separated by an unexplained
 * missing-bar hole (e.g. stale yesterday IndexedDB cache stitched onto today's fresh fetch),
 * while allowing legitimate weekend, overnight, daily maintenance, and exchange holiday closures.
 */
export function hasUnexpectedCandleTimeGap(
  prevOpenMs: number,
  nextOpenMs: number,
  timeframe: Timeframe | string,
  instrumentId: string,
): boolean {
  if (!Number.isFinite(prevOpenMs) || !Number.isFinite(nextOpenMs) || nextOpenMs <= prevOpenMs) {
    return false;
  }
  const diffMs = nextOpenMs - prevOpenMs;
  const tf = String(timeframe || '1h').trim();
  const parsed = parseTimeframeInput(tf);
  const tfMs = webCacheTfToMs(tf);

  if (parsed?.unit === 'T') {
    return false;
  }
  if (parsed?.unit === 's') {
    return diffMs > Math.max(tfMs * 4, 15_000);
  }
  if (parsed?.unit === 'M') {
    const maxMonthDays = parsed.count >= 12 ? parsed.count * 34 : Math.max(45, parsed.count * 35);
    return diffMs > maxMonthDays * 86_400_000;
  }
  if (parsed?.unit === 'W') {
    return diffMs > (parsed.count * 7 + 11) * 86_400_000;
  }

  const kind = classifyCacheMarketKind(instrumentId);
  if (kind === 'CRYPTO') {
    // Allow brief thin-pair inactivity on CoinDCX INR 1m bars while catching multi-bar cache holes
    const isThinInr = String(instrumentId || '').toUpperCase().endsWith('INR');
    const maxMult = isThinInr && tfMs <= 300_000 ? 12 : 2.5;
    return diffMs > Math.max(tfMs * maxMult, tfMs + 60_000);
  }

  if (kind === 'NSE') {
    if (parsed?.unit === 'D') {
      return diffMs > (parsed.count + 9) * 86_400_000;
    }
    const prevIstDay = Math.floor((prevOpenMs + IST_OFFSET_MS) / 86_400_000);
    const nextIstDay = Math.floor((nextOpenMs + IST_OFFSET_MS) / 86_400_000);
    if (prevIstDay === nextIstDay) {
      return diffMs > Math.max(tfMs * 3, 20 * 60_000);
    }
    // Overnight / weekend / long holiday closure (up to 7 calendar days)
    return diffMs > Math.max(8 * 86_400_000, tfMs * 2.5);
  }

  // FOREX / METALS / ENERGY
  if (parsed?.unit === 'D') {
    return diffMs > (parsed.count + 5) * 86_400_000;
  }
  // Normal intra-week trading (including 1-2h daily Gold/Oil maintenance breaks & multi-hour custom TFs)
  if (diffMs <= Math.max(tfMs * 3, 4 * 3_600_000)) {
    return false;
  }
  // Standard Friday -> Sunday/Monday weekend closure (or 3-day Christmas/New Year weekend up to 84h)
  const prevDow = new Date(prevOpenMs).getUTCDay();
  const nextDow = new Date(nextOpenMs).getUTCDay();
  const isWeekendCross =
    (prevDow === 5 && (nextDow === 0 || nextDow === 1) && diffMs <= Math.max(80 * 3_600_000, tfMs + 66 * 3_600_000)) ||
    diffMs <= Math.max(34 * 3_600_000, tfMs + 28 * 3_600_000); // Single-day holiday break (e.g. Christmas Dec 24 -> Dec 26)
  return !isWeekendCross;
}

/**
 * Trims away any disconnected stale history strictly older than the most recent unexplained
 * time hole so charts never stitch yesterday's cache across missing bars onto today's candles.
 */
export function trimToLatestContiguousSegment(
  candles: readonly CanonicalCandle[],
  timeframe: Timeframe | string,
  instrumentId: string,
): CanonicalCandle[] {
  if (candles.length < 2) return [...candles];
  for (let i = candles.length - 1; i >= 1; i -= 1) {
    if (hasUnexpectedCandleTimeGap(candles[i - 1].openTimeMs, candles[i].openTimeMs, timeframe, instrumentId)) {
      return candles.slice(i);
    }
  }
  return [...candles];
}

/**
 * Merges two OHLC arrays sorted ascending by `openTimeMs`, deduplicating overlaps (newer wins),
 * and reports exact `prependedCount` of bars strictly earlier than `existing[0].openTimeMs`
 * so the chart viewport can shift its logical range without any visual jump.
 *
 * When `timeframe` and `instrumentId` are provided, guarantees zero missing-bar holes at the
 * merge boundary: if stale cached bars are separated from fresher bars by an unexplained time
 * gap, the disconnected older tail is discarded so scroll-left pagination fetches true contiguous history.
 */
export function mergeAndDedupeCandles(
  incomingOlderOrFresh: readonly CanonicalCandle[],
  existing: readonly CanonicalCandle[],
  maxBars = 8_000,
  continuity?: { timeframe: Timeframe; instrumentId: string },
): { merged: CanonicalCandle[]; prependedCount: number } {
  const prevFirstTs = existing.length > 0 ? existing[0].openTimeMs : Number.POSITIVE_INFINITY;
  const byTs = new Map<number, CanonicalCandle>();

  for (const bar of incomingOlderOrFresh) {
    if (
      bar &&
      Number.isFinite(bar.openTimeMs) &&
      Number.isFinite(bar.open) &&
      Number.isFinite(bar.high) &&
      Number.isFinite(bar.low) &&
      Number.isFinite(bar.close) &&
      bar.open > 0 &&
      bar.high > 0 &&
      bar.low > 0 &&
      bar.close > 0
    ) {
      byTs.set(bar.openTimeMs, bar);
    }
  }
  for (const bar of existing) {
    if (
      bar &&
      Number.isFinite(bar.openTimeMs) &&
      Number.isFinite(bar.open) &&
      Number.isFinite(bar.high) &&
      Number.isFinite(bar.low) &&
      Number.isFinite(bar.close) &&
      bar.open > 0 &&
      bar.high > 0 &&
      bar.low > 0 &&
      bar.close > 0
    ) {
      // Keep fresher bar if timestamps match (e.g. live forming bar vs historical backfill)
      const prev = byTs.get(bar.openTimeMs);
      if (!prev || bar.ingestedAt >= prev.ingestedAt) {
        byTs.set(bar.openTimeMs, bar);
      }
    }
  }

  let merged = Array.from(byTs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
  if (continuity && merged.length >= 2) {
    merged = trimToLatestContiguousSegment(merged, continuity.timeframe, continuity.instrumentId);
  }
  if (merged.length > maxBars) {
    merged = merged.slice(merged.length - maxBars);
  }

  let prependedCount = 0;
  if (Number.isFinite(prevFirstTs)) {
    for (const bar of merged) {
      if (bar.openTimeMs < prevFirstTs) {
        prependedCount += 1;
      } else {
        break;
      }
    }
  }

  return { merged, prependedCount };
}

export function sanitizeCachedCandlesForSeries(
  candles: readonly CanonicalCandle[],
  instrumentId: string,
  timeframe: Timeframe,
): CanonicalCandle[] {
  const marketKind = classifyCacheMarketKind(instrumentId);
  const tfMs = webCacheTfToMs(timeframe);
  const stripClosedForexSubDaily = marketKind === 'FOREX' && tfMs > 0 && tfMs < 86_400_000;

  const valid = candles.filter((c) => {
    if (
      !c ||
      (c.instrumentId && c.instrumentId !== instrumentId) ||
      (c.timeframe && c.timeframe !== timeframe) ||
      !Number.isFinite(c.openTimeMs) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close) ||
      c.open <= 0 ||
      c.high <= 0 ||
      c.low <= 0 ||
      c.close <= 0
    ) {
      return false;
    }
    // Purge zombie Forex weekend / NY-rollover holiday bars (e.g. Dec 25 Christmas / Jan 1)
    // previously persisted in IndexedDB so refresh NEVER resurrects closed-market garbage!
    if (stripClosedForexSubDaily) {
      const openClosed = isForexWeekendClosedUtcForAlign(c.openTimeMs);
      if (openClosed && isForexWeekendClosedUtcForAlign(c.openTimeMs + tfMs - 1)) {
        return false;
      }
    }
    return true;
  });
  if (valid.length < 3) return valid;

  const upperId = instrumentId.toUpperCase();
  const isOption = upperId.startsWith('NSE_OPT:') || upperId.startsWith('COINDCX_OPT:') || upperId.startsWith('BSE_OPT:');
  if (isOption) {
    // Option premiums routinely move 30%-200%+ intraday/on expiry — never clip valid option wicks/spikes
    return trimToLatestContiguousSegment(valid, timeframe, instrumentId);
  }
  const isCrypto =
    upperId.startsWith('BINANCE_') ||
    upperId.startsWith('BINANCE:') ||
    upperId.startsWith('COINDCX_') ||
    upperId.startsWith('COINDCX:') ||
    upperId.startsWith('DERIBIT:');
  const spikeLimit = isCrypto ? 0.65 : 0.35;
  const isOutlierRatio = (a: number, b: number) => a > 0 && b > 0 && (a / b > 1 + spikeLimit || b / a > 1 + spikeLimit);
  const neighborConsistent = (a: number, b: number) =>
    a > 0 && b > 0 && Math.abs(a - b) / Math.max(a, b) <= 0.35;

  // Drop only isolated 1-bar cross-symbol close spikes while preserving multi-year trend history
  const cleanBars: CanonicalCandle[] = [];
  for (let i = 0; i < valid.length; i += 1) {
    const bar = valid[i];
    const prev = cleanBars.length > 0 ? cleanBars[cleanBars.length - 1] : null;
    const next = i + 1 < valid.length ? valid[i + 1] : null;
    if (prev && next && isOutlierRatio(bar.close, prev.close) && isOutlierRatio(bar.close, next.close) && neighborConsistent(prev.close, next.close)) {
      continue;
    }
    if (!next && prev && isOutlierRatio(bar.close, prev.close) && cleanBars.length >= 2) {
      const prev2 = cleanBars[cleanBars.length - 2];
      if (neighborConsistent(prev.close, prev2.close)) {
        continue;
      }
    }
    cleanBars.push(bar);
  }
  if (cleanBars.length === 0) return [];

  // Heal cross-symbol giant poisoned wicks against immediate previous bar
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < cleanBars.length; i += 1) {
    const bar = cleanBars[i];
    const prevClose = out.length > 0 ? out[out.length - 1].close : bar.close;
    const lowDev = prevClose > 0 ? (prevClose - bar.low) / prevClose : 0;
    const highDev = prevClose > 0 ? (bar.high - prevClose) / prevClose : 0;
    const closeDiff = prevClose > 0 ? Math.abs(bar.close - prevClose) / prevClose : 0;
    const wickLimit = isCrypto ? 0.60 : 0.35;
    if (closeDiff <= 0.25 && (lowDev > wickLimit || highDev > wickLimit)) {
      const safeOpen = Math.abs(bar.open - prevClose) / prevClose > wickLimit ? prevClose : bar.open;
      const clampedLow = lowDev > wickLimit ? Math.min(safeOpen, bar.close) : bar.low;
      const clampedHigh = highDev > wickLimit ? Math.max(safeOpen, bar.close) : bar.high;
      out.push({
        ...bar,
        open: safeOpen,
        high: Math.max(clampedHigh, safeOpen, bar.close),
        low: Math.min(clampedLow, safeOpen, bar.close),
      });
    } else {
      out.push(bar);
    }
  }
  return trimToLatestContiguousSegment(out, timeframe, instrumentId);
}

async function pruneOldIdbSeries(db: IDBDatabase, forceHalfEvict = false): Promise<void> {
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const cutoff = Date.now() - IDB_SERIES_TTL_MS;
      const entries: Array<{ key: string; updatedAtMs: number }> = [];
      const staleKeys: string[] = [];

      // Stream cursor metadata without holding full candle arrays in memory simultaneously
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const rec = cursor.value as Partial<CachedSeriesRecord> | undefined;
          const k = typeof rec?.key === 'string' ? rec.key : String(cursor.key);
          const ts = typeof rec?.updatedAtMs === 'number' && Number.isFinite(rec.updatedAtMs) ? rec.updatedAtMs : 0;
          if (!ts || ts < cutoff) {
            staleKeys.push(k);
          } else {
            entries.push({ key: k, updatedAtMs: ts });
          }
          cursor.continue();
          return;
        }
        for (const k of staleKeys) {
          store.delete(k);
        }
        if (entries.length === 0) return;
        entries.sort((a, b) => a.updatedAtMs - b.updatedAtMs);
        const rawDropCount = forceHalfEvict
          ? Math.max(1, Math.floor(entries.length / 2))
          : Math.max(0, entries.length - MAX_IDB_SERIES);
        const extraDropCount = Math.min(entries.length, rawDropCount);
        for (let i = 0; i < extraDropCount; i += 1) {
          store.delete(entries[i].key);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadCachedWebCandles(
  instrumentId: string,
  timeframe: Timeframe,
): Promise<CanonicalCandle[]> {
  const key = makeSeriesCacheKey(instrumentId, timeframe);
  const cutoff = Date.now() - IDB_SERIES_TTL_MS;
  const mem = memoryFallback.get(key);
  if (mem && mem.candles.length > 0 && (!mem.updatedAtMs || mem.updatedAtMs >= cutoff)) {
    setMemoryLru(key, mem);
    return sanitizeCachedCandlesForSeries(mem.candles, instrumentId, timeframe);
  }

  const db = await openHistoryDb();
  if (!db) return [];

  return new Promise<CanonicalCandle[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const rec = req.result as CachedSeriesRecord | undefined;
        if (
          rec &&
          Array.isArray(rec.candles) &&
          rec.candles.length > 0 &&
          (!rec.updatedAtMs || rec.updatedAtMs >= cutoff)
        ) {
          const cleaned = sanitizeCachedCandlesForSeries(rec.candles, instrumentId, timeframe);
          setMemoryLru(key, { ...rec, candles: cleaned });
          resolve(cleaned);
        } else {
          resolve([]);
        }
      };
      req.onerror = () => resolve([]);
      tx.onabort = () => resolve([]);
    } catch (err) {
      if ((err as { name?: string })?.name === 'InvalidStateError') {
        dbPromise = null;
      }
      resolve([]);
    }
  });
}

export async function saveCachedWebCandles(
  instrumentId: string,
  timeframe: Timeframe,
  candles: readonly CanonicalCandle[],
): Promise<void> {
  if (!candles || candles.length === 0) return;
  const key = makeSeriesCacheKey(instrumentId, timeframe);
  const trimmed =
    candles.length > MAX_CACHED_BARS_PER_SERIES
      ? candles.slice(candles.length - MAX_CACHED_BARS_PER_SERIES)
      : [...candles];
  const record: CachedSeriesRecord = {
    key,
    updatedAtMs: Date.now(),
    candles: trimmed,
  };
  setMemoryLru(key, record);

  const db = await openHistoryDb();
  if (!db) return;

  const putOnce = (targetDb: IDBDatabase) =>
    new Promise<'ok' | 'quota' | 'err'>((resolve) => {
      try {
        const tx = targetDb.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(record);
        tx.oncomplete = () => resolve('ok');
        tx.onerror = () => {
          const name = tx.error?.name || '';
          resolve(name === 'QuotaExceededError' ? 'quota' : 'err');
        };
        tx.onabort = () => {
          const name = tx.error?.name || '';
          resolve(name === 'QuotaExceededError' ? 'quota' : 'err');
        };
      } catch (err) {
        if ((err as { name?: string })?.name === 'InvalidStateError') {
          dbPromise = null;
        }
        resolve('err');
      }
    });

  const status = await putOnce(db);
  if (status === 'quota') {
    await pruneOldIdbSeries(db, true);
    await putOnce(db);
    return;
  }
  writeCounter += 1;
  if (writeCounter % 8 === 0) {
    void pruneOldIdbSeries(db, false);
  }
}
