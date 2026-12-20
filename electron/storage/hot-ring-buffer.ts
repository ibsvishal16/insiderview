/**
 * Tier 1: Ultra-Fast In-Memory Circular Ring-Buffer & Bounded LRU Market Cache.
 *
 * - Zero `Array.shift()` O(N) re-indexing: fixed-capacity circular array with O(1) push & tail slice.
 * - Candle Ring-Buffer supports O(1) in-place update when incoming bar matches the latest `openTimeMs`
 *   (forming live candle), or binary-search merge for out-of-order candle updates.
 * - Bounded LRU eviction prevents unbounded memory growth across multi-symbol browsing.
 */

import { getTimeframeDurationMs, parseCanonicalTimeframe } from '../feeds/timeframe-utils';
import { isForexCrypto247Symbol, isGapPurelyForexWeekend } from '../feeds/forex-session-utils';
import type {
  LargeOrderEvent,
  QuoteSnapshot,
  StoredCandle,
  TimeSalesTick,
} from './types';

function shouldReplaceCachedCandle(existing: StoredCandle, incoming: StoredCandle): boolean {
  if (existing.isComplete && !incoming.isComplete) {
    return false;
  }
  return incoming.updatedAtMs >= existing.updatedAtMs || (Boolean(incoming.isComplete) && !existing.isComplete);
}

function hasInteriorRangeGap(
  candles: readonly StoredCandle[],
  instrumentId: string,
  timeframe: string,
): boolean {
  if (candles.length < 2) return false;
  const parsed = parseCanonicalTimeframe(timeframe);
  const tfMs = getTimeframeDurationMs(timeframe);
  if (parsed?.unit === 'T' || tfMs <= 0) return false;

  const upperId = instrumentId.trim().toUpperCase();
  const isExnessForex = upperId.startsWith('EXNESS:') && !isForexCrypto247Symbol(upperId);
  const isIndian =
    !isExnessForex &&
    (upperId.startsWith('FYERS:') ||
      upperId.startsWith('NSE:') ||
      upperId.startsWith('BSE:') ||
      upperId.startsWith('MCX:'));
  const maxStandardStepMs = Math.max(tfMs * 1.5, tfMs + 1_000);

  for (let i = 1; i < candles.length; i += 1) {
    const prevMs = candles[i - 1].openTimeMs;
    const currMs = candles[i].openTimeMs;
    const diffMs = currMs - prevMs;
    if (!Number.isFinite(diffMs) || diffMs <= 0) continue;
    if (diffMs <= maxStandardStepMs) continue;

    if (parsed?.unit === 'M' && diffMs <= (parsed.count * 31 + 5) * 86_400_000) continue;
    if (parsed?.unit === 'W' && diffMs <= (parsed.count * 7 + (isExnessForex || isIndian ? 7 : 1)) * 86_400_000) {
      continue;
    }

    if (isExnessForex) {
      if (tfMs === 86_400_000) {
        const prevDow = new Date(prevMs).getUTCDay();
        const currDow = new Date(currMs).getUTCDay();
        if (prevDow === 5 && (currDow === 0 || currDow === 1) && diffMs <= 5 * 86_400_000) {
          continue;
        }
      } else {
        if (isGapPurelyForexWeekend(prevMs, currMs, tfMs, upperId)) continue;
        const prevHr = new Date(prevMs).getUTCHours();
        const currHr = new Date(currMs).getUTCHours();
        if (prevHr >= 17 && (currHr === 22 || currHr === 23 || currHr === 0) && diffMs <= Math.max(tfMs * 2, 130 * 60_000)) {
          continue;
        }
      }
    }

    if (isIndian) {
      const prevIstDay = Math.floor((prevMs + 19_800_000) / 86_400_000);
      const currIstDay = Math.floor((currMs + 19_800_000) / 86_400_000);
      const maxClosedDays = parsed?.unit === 'D' ? parsed.count + 6 : 6;
      if (currIstDay > prevIstDay && diffMs <= maxClosedDays * 86_400_000) {
        continue;
      }
    }

    return true;
  }

  return false;
}

export class CircularRingBuffer<T> {
  private readonly buffer: Array<T | undefined>;
  private head = 0; // Index of oldest element when size > 0
  private count = 0;

  public readonly capacity: number;
  public hydratedFromDisk = false;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error(`CircularRingBuffer capacity must be >= 1 (received ${capacity})`);
    }
    this.capacity = capacity;
    this.buffer = new Array<T | undefined>(capacity);
  }

  public get size(): number {
    return this.count;
  }

  public clear(): void {
    this.buffer.fill(undefined);
    this.head = 0;
    this.count = 0;
    this.hydratedFromDisk = false;
  }

  /** O(1) append; overwrites oldest slot when full. */
  public push(item: T): void {
    if (this.count < this.capacity) {
      const writeIdx = (this.head + this.count) % this.capacity;
      this.buffer[writeIdx] = item;
      this.count += 1;
    } else {
      this.buffer[this.head] = item;
      this.head = (this.head + 1) % this.capacity;
    }
  }

  /** O(1) read at logical index `0 .. size - 1` (oldest -> newest). */
  public getAt(logicalIndex: number): T | undefined {
    if (logicalIndex < 0 || logicalIndex >= this.count) return undefined;
    return this.buffer[(this.head + logicalIndex) % this.capacity];
  }

  /** O(1) overwrite at logical index `0 .. size - 1`. */
  public setAt(logicalIndex: number, item: T): void {
    if (logicalIndex < 0 || logicalIndex >= this.count) {
      throw new RangeError(`Index ${logicalIndex} out of bounds (size=${this.count})`);
    }
    this.buffer[(this.head + logicalIndex) % this.capacity] = item;
  }

  public peekLast(): T | undefined {
    if (this.count === 0) return undefined;
    return this.buffer[(this.head + this.count - 1) % this.capacity];
  }

  public peekFirst(): T | undefined {
    if (this.count === 0) return undefined;
    return this.buffer[this.head];
  }

  /** Return up to `limit` newest items in chronological order (oldest -> newest). */
  public toRecentArray(limit?: number): T[] {
    if (this.count === 0) return [];
    const take = limit !== undefined && limit > 0 ? Math.min(limit, this.count) : this.count;
    const startOffset = this.count - take;
    const out = new Array<T>(take);
    for (let i = 0; i < take; i++) {
      out[i] = this.buffer[(this.head + startOffset + i) % this.capacity] as T;
    }
    return out;
  }

  /** Return up to `limit` newest items in reverse-chronological order (newest -> oldest, ideal for Time & Sales tape). */
  public toNewestFirstArray(limit?: number): T[] {
    if (this.count === 0) return [];
    const take = limit !== undefined && limit > 0 ? Math.min(limit, this.count) : this.count;
    const out = new Array<T>(take);
    for (let i = 0; i < take; i++) {
      const logicalIdx = this.count - 1 - i;
      out[i] = this.buffer[(this.head + logicalIdx) % this.capacity] as T;
    }
    return out;
  }
}

export interface MarketHotCacheOptions {
  maxCandleSeries?: number;
  candleRingCapacity?: number;
  maxTickStreams?: number;
  tickRingCapacity?: number;
  maxLargeOrderStreams?: number;
  largeOrderRingCapacity?: number;
  maxQuotes?: number;
}

export function normalizeSeriesKey(instrumentId: string, timeframe: string): string {
  return `${instrumentId.trim().toUpperCase()}::${timeframe.trim()}`;
}

export function normalizeStreamKey(instrumentId: string): string {
  return instrumentId.trim().toUpperCase();
}

export class MarketHotCache {
  private readonly maxCandleSeries: number;
  private readonly candleRingCapacity: number;
  private readonly maxTickStreams: number;
  private readonly tickRingCapacity: number;
  private readonly maxLargeOrderStreams: number;
  private readonly largeOrderRingCapacity: number;
  private readonly maxQuotes: number;

  // JavaScript Map preserves insertion order -> delete+set gives O(1) LRU promotion
  private readonly candleSeries = new Map<string, CircularRingBuffer<StoredCandle>>();
  private readonly tickStreams = new Map<string, CircularRingBuffer<TimeSalesTick>>();
  private readonly largeOrderStreams = new Map<string, CircularRingBuffer<LargeOrderEvent>>();
  private readonly globalLargeOrders: CircularRingBuffer<LargeOrderEvent>;
  private readonly quotes = new Map<string, QuoteSnapshot>();

  public cacheHits = 0;
  public cacheMisses = 0;

  constructor(options?: MarketHotCacheOptions) {
    this.maxCandleSeries = Math.max(1, options?.maxCandleSeries ?? 64);
    this.candleRingCapacity = Math.max(10, options?.candleRingCapacity ?? 4_500);
    this.maxTickStreams = Math.max(1, options?.maxTickStreams ?? 64);
    this.tickRingCapacity = Math.max(10, options?.tickRingCapacity ?? 1_000);
    this.maxLargeOrderStreams = Math.max(1, options?.maxLargeOrderStreams ?? 64);
    this.largeOrderRingCapacity = Math.max(10, options?.largeOrderRingCapacity ?? 500);
    this.maxQuotes = Math.max(32, options?.maxQuotes ?? 512);
    this.globalLargeOrders = new CircularRingBuffer<LargeOrderEvent>(this.largeOrderRingCapacity * 2);
  }

  private touchLru<V>(map: Map<string, V>, key: string, maxEntries: number, factory: () => V): V {
    const existing = map.get(key);
    if (existing !== undefined) {
      map.delete(key);
      map.set(key, existing);
      return existing;
    }
    if (map.size >= maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.delete(oldestKey);
      }
    }
    const created = factory();
    map.set(key, created);
    return created;
  }

  /**
   * Upsert a single candle into the series ring-buffer:
   * - Fast path O(1): appends strictly newer `openTimeMs`, or updates latest `openTimeMs` in-place.
   * - Out-of-order path O(log N): binary searches within ring-buffer; updates matching bucket in-place
   *   if incoming `updatedAtMs >= existing.updatedAtMs`.
   */
  public upsertCandle(candle: StoredCandle): void {
    const key = normalizeSeriesKey(candle.instrumentId, candle.timeframe);
    const ring = this.touchLru(
      this.candleSeries,
      key,
      this.maxCandleSeries,
      () => new CircularRingBuffer<StoredCandle>(this.candleRingCapacity),
    );

    const last = ring.peekLast();
    if (!last || candle.openTimeMs > last.openTimeMs) {
      ring.push(candle);
      return;
    }

    if (candle.openTimeMs === last.openTimeMs) {
      if (shouldReplaceCachedCandle(last, candle)) {
        ring.setAt(ring.size - 1, candle);
      }
      return;
    }

    // Binary search for matching bucket inside ring
    let lo = 0;
    let hi = ring.size - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const midBar = ring.getAt(mid)!;
      if (midBar.openTimeMs === candle.openTimeMs) {
        if (shouldReplaceCachedCandle(midBar, candle)) {
          ring.setAt(mid, candle);
        }
        return;
      }
      if (midBar.openTimeMs < candle.openTimeMs) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    // Out-of-order missing historical bar: rebuild sorted window cleanly
    const wasHydrated = ring.hydratedFromDisk;
    const all = ring.toRecentArray();
    all.splice(lo, 0, candle);
    ring.clear();
    ring.hydratedFromDisk = wasHydrated;
    const startIdx = Math.max(0, all.length - ring.capacity);
    for (let i = startIdx; i < all.length; i++) {
      ring.push(all[i]);
    }
  }

  /**
   * Hydrate or merge a batch of sorted/unsorted candles into the hot cache in O((N + M) log(N + M))
   * per series (never O(N * capacity) per out-of-order bar).
   */
  public upsertCandlesBatch(candles: readonly StoredCandle[]): void {
    if (candles.length === 0) return;
    if (candles.length <= 4) {
      for (const c of candles) {
        this.upsertCandle(c);
      }
      return;
    }

    const bySeries = new Map<string, StoredCandle[]>();
    for (const c of candles) {
      const key = normalizeSeriesKey(c.instrumentId, c.timeframe);
      let list = bySeries.get(key);
      if (!list) {
        list = [];
        bySeries.set(key, list);
      }
      list.push(c);
    }

    for (const [key, batch] of bySeries.entries()) {
      const ring = this.touchLru(
        this.candleSeries,
        key,
        this.maxCandleSeries,
        () => new CircularRingBuffer<StoredCandle>(this.candleRingCapacity),
      );

      // Fast append path: empty ring or all incoming candles are strictly newer than existing tail
      const sortedBatch = batch.length > 1 ? [...batch].sort((a, b) => a.openTimeMs - b.openTimeMs) : batch;
      const existingLast = ring.peekLast();
      if (!existingLast || sortedBatch[0].openTimeMs > existingLast.openTimeMs) {
        // Deduplicate within batch and push only the tail that fits in ring capacity
        const deduped = new Map<number, StoredCandle>();
        for (const c of sortedBatch) {
          const prev = deduped.get(c.openTimeMs);
          if (!prev || shouldReplaceCachedCandle(prev, c)) {
            deduped.set(c.openTimeMs, c);
          }
        }
        const vals = Array.from(deduped.values());
        const startIdx = Math.max(0, vals.length - ring.capacity);
        for (let i = startIdx; i < vals.length; i += 1) {
          ring.push(vals[i]);
        }
        continue;
      }

      // Single sorted merge with existing ring contents
      const merged = new Map<number, StoredCandle>();
      const existing = ring.toRecentArray();
      for (const c of existing) {
        merged.set(c.openTimeMs, c);
      }
      for (const c of sortedBatch) {
        const prev = merged.get(c.openTimeMs);
        if (!prev || shouldReplaceCachedCandle(prev, c)) {
          merged.set(c.openTimeMs, c);
        }
      }
      const allSorted = Array.from(merged.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
      const wasHydrated = ring.hydratedFromDisk;
      ring.clear();
      ring.hydratedFromDisk = wasHydrated;
      const startIdx = Math.max(0, allSorted.length - ring.capacity);
      for (let i = startIdx; i < allSorted.length; i += 1) {
        ring.push(allSorted[i]);
      }
    }
  }

  /**
   * Read recent candles directly from RAM if cached and covering the requested window.
   * Returns `null` on cache miss so the caller can fall back to DuckDB + Parquet.
   */
  public getRecentCandles(
    instrumentId: string,
    timeframe: string,
    limit = 500,
  ): StoredCandle[] | null {
    const key = normalizeSeriesKey(instrumentId, timeframe);
    const ring = this.candleSeries.get(key);
    if (!ring || ring.size === 0) {
      this.cacheMisses += 1;
      return null;
    }
    // Promote in LRU
    this.candleSeries.delete(key);
    this.candleSeries.set(key, ring);
    this.cacheHits += 1;
    return ring.toRecentArray(limit);
  }

  /**
   * Serve bounded historical range queries directly from RAM when the hydrated ring-buffer
   * already covers `[startTimeMs, endTimeMs]` without hitting DuckDB SQL locks.
   */
  public getCandlesInRange(
    instrumentId: string,
    timeframe: string,
    startTimeMs?: number,
    endTimeMs?: number,
    limit = 500,
  ): StoredCandle[] | null {
    const key = normalizeSeriesKey(instrumentId, timeframe);
    const ring = this.candleSeries.get(key);
    if (!ring || ring.size === 0 || !ring.hydratedFromDisk) {
      this.cacheMisses += 1;
      return null;
    }
    const oldest = ring.peekFirst();
    const newest = ring.peekLast();
    if (!oldest || !newest) {
      this.cacheMisses += 1;
      return null;
    }

    if (typeof startTimeMs === 'number' && startTimeMs > 0) {
      // If ring hit capacity and oldest bar is still newer than requested start, fall back to DuckDB
      if (oldest.openTimeMs > startTimeMs && ring.size >= ring.capacity) {
        this.cacheMisses += 1;
        return null;
      }
      if (oldest.openTimeMs > startTimeMs + 1) {
        // Older bars beyond ring's first cached bar might exist in DuckDB unless ring didn't reach capacity
        this.cacheMisses += 1;
        return null;
      }
    }
    if (typeof endTimeMs === 'number' && endTimeMs > 0 && newest.openTimeMs < endTimeMs - 1) {
      // Newer bars not yet pushed might still exist in DuckDB if ring holds stale tail
      this.cacheMisses += 1;
      return null;
    }

    const all = ring.toRecentArray();
    const filtered = all.filter((c) => {
      if (typeof startTimeMs === 'number' && startTimeMs > 0 && c.openTimeMs < startTimeMs) return false;
      if (typeof endTimeMs === 'number' && endTimeMs > 0 && c.openTimeMs > endTimeMs) return false;
      return true;
    });
    // For open-start backward pagination (scroll-left with only `endTimeMs`), the hot ring only
    // holds recent bars — if it cannot satisfy `limit`, fall back to DuckDB/Parquet on disk!
    if ((typeof startTimeMs !== 'number' || startTimeMs <= 0) && filtered.length < limit) {
      this.cacheMisses += 1;
      return null;
    }

    const resultSlice = filtered.slice(-Math.max(1, limit));
    if (hasInteriorRangeGap(resultSlice, instrumentId, timeframe)) {
      this.cacheMisses += 1;
      return null;
    }

    this.candleSeries.delete(key);
    this.candleSeries.set(key, ring);
    this.cacheHits += 1;
    return resultSlice;
  }

  public hasCandleSeries(instrumentId: string, timeframe: string): boolean {
    const ring = this.candleSeries.get(normalizeSeriesKey(instrumentId, timeframe));
    return Boolean(ring && ring.size > 0);
  }

  public isCandleSeriesHydrated(instrumentId: string, timeframe: string): boolean {
    return Boolean(this.candleSeries.get(normalizeSeriesKey(instrumentId, timeframe))?.hydratedFromDisk);
  }

  public markCandleSeriesHydrated(instrumentId: string, timeframe: string): void {
    const key = normalizeSeriesKey(instrumentId, timeframe);
    const ring = this.touchLru(
      this.candleSeries,
      key,
      this.maxCandleSeries,
      () => new CircularRingBuffer<StoredCandle>(this.candleRingCapacity),
    );
    ring.hydratedFromDisk = true;
  }

  public isTickStreamHydrated(instrumentId: string): boolean {
    return Boolean(this.tickStreams.get(normalizeStreamKey(instrumentId))?.hydratedFromDisk);
  }

  public markTickStreamHydrated(instrumentId: string): void {
    const key = normalizeStreamKey(instrumentId);
    const ring = this.touchLru(
      this.tickStreams,
      key,
      this.maxTickStreams,
      () => new CircularRingBuffer<TimeSalesTick>(this.tickRingCapacity),
    );
    ring.hydratedFromDisk = true;
  }

  public isLargeOrderStreamHydrated(instrumentId?: string): boolean {
    if (!instrumentId) {
      return this.globalLargeOrders.hydratedFromDisk;
    }
    return Boolean(this.largeOrderStreams.get(normalizeStreamKey(instrumentId))?.hydratedFromDisk);
  }

  public markLargeOrderStreamHydrated(instrumentId?: string): void {
    if (!instrumentId) {
      this.globalLargeOrders.hydratedFromDisk = true;
      return;
    }
    const key = normalizeStreamKey(instrumentId);
    const ring = this.touchLru(
      this.largeOrderStreams,
      key,
      this.maxLargeOrderStreams,
      () => new CircularRingBuffer<LargeOrderEvent>(this.largeOrderRingCapacity),
    );
    ring.hydratedFromDisk = true;
  }

  private putBoundedQuote(key: string, snapshot: QuoteSnapshot): void {
    if (this.quotes.has(key)) {
      this.quotes.delete(key);
    } else if (this.quotes.size >= this.maxQuotes) {
      const oldestKey = this.quotes.keys().next().value;
      if (oldestKey !== undefined) {
        this.quotes.delete(oldestKey);
      }
    }
    this.quotes.set(key, snapshot);
  }

  public pushTick(tick: TimeSalesTick): void {
    const key = normalizeStreamKey(tick.instrumentId);
    const ring = this.touchLru(
      this.tickStreams,
      key,
      this.maxTickStreams,
      () => new CircularRingBuffer<TimeSalesTick>(this.tickRingCapacity),
    );
    ring.push(tick);

    const prevQuote = this.quotes.get(key);
    this.putBoundedQuote(key, {
      instrumentId: key,
      symbol: tick.symbol,
      lastPrice: tick.price,
      bid: prevQuote?.bid,
      ask: prevQuote?.ask,
      changeAbs: prevQuote?.changeAbs ?? 0,
      changePercent: prevQuote?.changePercent ?? 0,
      volume24h: prevQuote?.volume24h ?? 0,
      updatedAtMs: tick.timestampMs,
    });
  }

  public pushTicksBatch(ticks: readonly TimeSalesTick[]): void {
    for (const t of ticks) {
      this.pushTick(t);
    }
  }

  /** Returns newest-first Time & Sales tape from RAM, or `null` on cache miss. */
  public getRecentTicks(instrumentId: string, limit = 100): TimeSalesTick[] | null {
    const key = normalizeStreamKey(instrumentId);
    const ring = this.tickStreams.get(key);
    if (!ring || ring.size === 0) {
      this.cacheMisses += 1;
      return null;
    }
    this.tickStreams.delete(key);
    this.tickStreams.set(key, ring);
    this.cacheHits += 1;
    return ring.toNewestFirstArray(limit);
  }

  public pushLargeOrder(event: LargeOrderEvent): void {
    const key = normalizeStreamKey(event.instrumentId);
    const ring = this.touchLru(
      this.largeOrderStreams,
      key,
      this.maxLargeOrderStreams,
      () => new CircularRingBuffer<LargeOrderEvent>(this.largeOrderRingCapacity),
    );
    ring.push(event);
    this.globalLargeOrders.push(event);
  }

  public pushLargeOrdersBatch(events: readonly LargeOrderEvent[]): void {
    for (const ev of events) {
      this.pushLargeOrder(ev);
    }
  }

  /** Returns newest-first Large Orders (per-instrument or global across all symbols). */
  public getRecentLargeOrders(instrumentId?: string, limit = 100): LargeOrderEvent[] | null {
    if (!instrumentId) {
      if (this.globalLargeOrders.size === 0) {
        this.cacheMisses += 1;
        return null;
      }
      this.cacheHits += 1;
      return this.globalLargeOrders.toNewestFirstArray(limit);
    }
    const key = normalizeStreamKey(instrumentId);
    const ring = this.largeOrderStreams.get(key);
    if (!ring || ring.size === 0) {
      this.cacheMisses += 1;
      return null;
    }
    this.largeOrderStreams.delete(key);
    this.largeOrderStreams.set(key, ring);
    this.cacheHits += 1;
    return ring.toNewestFirstArray(limit);
  }

  public setQuote(snapshot: QuoteSnapshot): void {
    this.putBoundedQuote(normalizeStreamKey(snapshot.instrumentId), snapshot);
  }

  public getQuote(instrumentId: string): QuoteSnapshot | undefined {
    const key = normalizeStreamKey(instrumentId);
    const hit = this.quotes.get(key);
    if (hit !== undefined) {
      this.quotes.delete(key);
      this.quotes.set(key, hit);
    }
    return hit;
  }

  public clearSeries(instrumentId: string, timeframe: string): boolean {
    const key = normalizeSeriesKey(instrumentId, timeframe);
    return this.candleSeries.delete(key);
  }

  /**
   * Selectively removes specific open timestamps from a cached series while preserving
   * `hydratedFromDisk` and all remaining valid aligned bars in RAM.
   */
  public removeCandleOpenTimes(
    instrumentId: string,
    timeframe: string,
    openTimesMs: readonly number[],
  ): number {
    if (openTimesMs.length === 0) return 0;
    const key = normalizeSeriesKey(instrumentId, timeframe);
    const ring = this.candleSeries.get(key);
    if (!ring || ring.size === 0) return 0;

    const dropSet = new Set<number>(openTimesMs.map((t) => Math.trunc(t)));
    const wasHydrated = ring.hydratedFromDisk;
    const all = ring.toRecentArray();
    const kept: StoredCandle[] = [];
    let removed = 0;
    for (const c of all) {
      if (dropSet.has(Math.trunc(c.openTimeMs))) {
        removed += 1;
      } else {
        kept.push(c);
      }
    }
    if (removed === 0) return 0;
    ring.clear();
    ring.hydratedFromDisk = wasHydrated;
    for (const c of kept) {
      ring.push(c);
    }
    return removed;
  }

  public clearInstrument(instrumentId: string): void {
    const norm = normalizeStreamKey(instrumentId);
    const prefix = `${norm}::`;
    for (const key of Array.from(this.candleSeries.keys())) {
      if (key.startsWith(prefix)) {
        this.candleSeries.delete(key);
      }
    }
    this.tickStreams.delete(norm);
    this.largeOrderStreams.delete(norm);
    this.quotes.delete(norm);
    if (this.globalLargeOrders.size > 0) {
      const kept = this.globalLargeOrders
        .toRecentArray()
        .filter((ev) => normalizeStreamKey(ev.instrumentId) !== norm);
      this.globalLargeOrders.clear();
      for (const ev of kept) {
        this.globalLargeOrders.push(ev);
      }
    }
  }

  public clearAll(): void {
    this.candleSeries.clear();
    this.tickStreams.clear();
    this.largeOrderStreams.clear();
    this.globalLargeOrders.clear();
    this.quotes.clear();
    this.cacheHits = 0;
    this.cacheMisses = 0;
  }

  public stats() {
    let totalCachedCandles = 0;
    for (const r of this.candleSeries.values()) totalCachedCandles += r.size;

    let totalCachedTicks = 0;
    for (const r of this.tickStreams.values()) totalCachedTicks += r.size;

    let totalCachedLargeOrders = 0;
    for (const r of this.largeOrderStreams.values()) totalCachedLargeOrders += r.size;

    return {
      candleSeriesCount: this.candleSeries.size,
      totalCachedCandles,
      timeSalesStreamsCount: this.tickStreams.size,
      totalCachedTicks,
      largeOrderStreamsCount: this.largeOrderStreams.size,
      totalCachedLargeOrders,
      quotesCount: this.quotes.size,
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
    };
  }
}
