/**
 * OPT-03 / ISTS-4.3: OrderBook Numerical Formatting Cache
 *
 * Provides bounded, high-performance memoized formatting for Level-2 OrderBook
 * numerical values (prices, quantities, cumulative totals, spreads, and percentages).
 *
 * Invariant Guarantees:
 * 1. Output string is 100% byte-for-byte identical to native `.toFixed(precision)`.
 * 2. Caches are strictly partitioned by precision to eliminate cross-precision collisions.
 * 3. True LRU promotion on hit: accessed keys are refreshed to prevent eviction of hot prices.
 * 4. Bounded capacity per precision partition AND global memory ceiling to prevent unbounded growth.
 * 5. Hardware-profile aware dynamic tuning (low-resource, balanced, high-performance).
 * 6. Zero memory leaks during long-running streaming sessions.
 * 7. Full observability: exposes hits, misses, evictions, LRU promotions, size, memory, and hit ratio.
 */

export interface FormatCacheStats {
  hits: number;
  misses: number;
  evictions: number;
  lruPromotions: number;
  totalCalls: number;
  cacheSize: number;
  hitRatioPct: number;
  estimatedMemoryBytes: number;
  partitionsCount: number;
  maxEntriesPerPrecision: number;
  maxGlobalEntries: number;
}

export interface PartitionDetail {
  precision: number;
  size: number;
  estimatedMemoryBytes: number;
}

export const DEFAULT_MAX_ENTRIES_PER_PRECISION = 1024;
export const DEFAULT_MAX_GLOBAL_ENTRIES = 4096;
export const DEFAULT_MAX_PARTITIONS = 16;
// Approximate V8 heap overhead per Map entry: 8B key + 16B string header + chars + 48B Map hash node ~ 96B
const ESTIMATED_BYTES_PER_ENTRY = 96;

export class OrderBookFormatCache {
  private partitions: Map<number, Map<number, string>>;
  private maxEntriesPerPrecision: number;
  private maxGlobalEntries: number;
  private totalSize: number;
  private hits: number;
  private misses: number;
  private evictions: number;
  private lruPromotions: number;
  private bindToWindow: boolean;

  constructor(
    maxEntriesPerPrecision = DEFAULT_MAX_ENTRIES_PER_PRECISION,
    maxGlobalEntries = DEFAULT_MAX_GLOBAL_ENTRIES,
    bindToWindow = false
  ) {
    this.partitions = new Map();
    this.maxEntriesPerPrecision = Math.max(1, maxEntriesPerPrecision);
    this.maxGlobalEntries = Math.max(1, maxGlobalEntries);
    this.totalSize = 0;
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
    this.lruPromotions = 0;
    this.bindToWindow = bindToWindow;
    if (bindToWindow) {
      this.attachWindowInstrumentation();
    }
  }

  /**
   * Sets dynamic capacity based on active hardware performance profile.
   */
  public setCapacity(maxEntriesPerPrecision?: number, maxGlobalEntries?: number): void {
    if (typeof maxEntriesPerPrecision === 'number' && maxEntriesPerPrecision > 0) {
      this.maxEntriesPerPrecision = maxEntriesPerPrecision;
    }
    if (typeof maxGlobalEntries === 'number' && maxGlobalEntries > 0) {
      this.maxGlobalEntries = maxGlobalEntries;
    }
    this.enforceGlobalBound();
  }

  /**
   * Formats a number to a fixed decimal precision using the bounded cache.
   * If value is null, undefined, or non-finite, returns fallback.
   */
  public format(value: number | null | undefined, precision: number, fallback = '--'): string {
    if (value === null || value === undefined || typeof value !== 'number' || !Number.isFinite(value)) {
      return fallback;
    }

    // Normalize precision to integer in range [0, 20]
    const p = Math.max(0, Math.min(20, Math.round(precision)));

    let cache = this.partitions.get(p);
    if (!cache) {
      if (this.partitions.size >= DEFAULT_MAX_PARTITIONS) {
        // Evict oldest partition to prevent partition explosion
        const oldestP = this.partitions.keys().next().value;
        if (oldestP !== undefined) {
          const removed = this.partitions.get(oldestP);
          const removedCount = removed ? removed.size : 0;
          this.evictions += removedCount;
          this.totalSize = Math.max(0, this.totalSize - removedCount);
          this.partitions.delete(oldestP);
        }
      }
      cache = new Map<number, string>();
      this.partitions.set(p, cache);
    }

    // Fast numeric key lookup (avoiding string concatenation overhead)
    // Normalize -0 to 0
    const key = Object.is(value, -0) ? 0 : value;
    const cached = cache.get(key);

    if (cached !== undefined) {
      this.hits++;
      this.lruPromotions++;
      // True LRU Promotion: move accessed key to the tail (most recently used)
      cache.delete(key);
      cache.set(key, cached);
      return cached;
    }

    // Cache miss: compute exact formatted string
    this.misses++;
    const formatted = key.toFixed(p);

    // Enforce global ceiling before insertion if needed
    if (this.totalSize >= this.maxGlobalEntries) {
      this.evictFromLargestPartition();
    }

    // Evict oldest (least recently used) entry in partition if capacity exceeded
    if (cache.size >= this.maxEntriesPerPrecision) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
        this.totalSize = Math.max(0, this.totalSize - 1);
        this.evictions++;
      }
    }

    cache.set(key, formatted);
    this.totalSize++;
    return formatted;
  }

  private getTotalSize(): number {
    return this.totalSize;
  }

  /**
   * Deterministically evicts the least recently used entry from the largest partition.
   */
  private evictFromLargestPartition(): void {
    let largestP: number | null = null;
    let maxPSize = -1;

    for (const [p, map] of this.partitions.entries()) {
      if (map.size > maxPSize) {
        maxPSize = map.size;
        largestP = p;
      }
    }

    if (largestP !== null && maxPSize > 0) {
      const targetMap = this.partitions.get(largestP);
      if (targetMap) {
        const oldestKey = targetMap.keys().next().value;
        if (oldestKey !== undefined) {
          targetMap.delete(oldestKey);
          this.totalSize = Math.max(0, this.totalSize - 1);
          this.evictions++;
        }
      }
    }
  }

  /**
   * Enforces global bounds across all partitions.
   */
  private enforceGlobalBound(): void {
    while (this.totalSize > this.maxGlobalEntries) {
      this.evictFromLargestPartition();
    }
  }

  /**
   * Returns telemetry snapshot for diagnostic profiling and memory monitoring.
   */
  public getStats(): FormatCacheStats {
    const totalSize = this.getTotalSize();
    const totalCalls = this.hits + this.misses;
    const hitRatioPct = totalCalls > 0 ? Number(((this.hits / totalCalls) * 100).toFixed(2)) : 0;
    const estimatedMemoryBytes = totalSize * ESTIMATED_BYTES_PER_ENTRY;

    return {
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      lruPromotions: this.lruPromotions,
      totalCalls,
      cacheSize: totalSize,
      hitRatioPct,
      estimatedMemoryBytes,
      partitionsCount: this.partitions.size,
      maxEntriesPerPrecision: this.maxEntriesPerPrecision,
      maxGlobalEntries: this.maxGlobalEntries,
    };
  }

  /**
   * Returns per-partition detailed memory and sizing statistics.
   */
  public getPartitionDetails(): PartitionDetail[] {
    const details: PartitionDetail[] = [];
    for (const [precision, map] of this.partitions.entries()) {
      details.push({
        precision,
        size: map.size,
        estimatedMemoryBytes: map.size * ESTIMATED_BYTES_PER_ENTRY,
      });
    }
    return details;
  }

  /**
   * Clears all cache partitions and resets telemetry counters.
   */
  public reset(): void {
    this.partitions.clear();
    this.totalSize = 0;
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
    this.lruPromotions = 0;
    if (this.bindToWindow) {
      this.attachWindowInstrumentation();
    }
  }

  /**
   * Binds a zero-overhead lazy getter on `window.__orderBookFormatCacheStats` so CDP
   * and test diagnostics always read live stats without allocating an object on every `format()` call.
   */
  private attachWindowInstrumentation(): void {
    if (typeof window === 'undefined') return;
    try {
      Object.defineProperty(window, '__orderBookFormatCacheStats', {
        configurable: true,
        enumerable: true,
        get: () => this.getStats(),
      });
    } catch {
      (window as any).__orderBookFormatCacheStats = this.getStats();
    }
  }
}

// Singleton format cache instance for OrderBook components
export const orderBookFormatCache = new OrderBookFormatCache(
  DEFAULT_MAX_ENTRIES_PER_PRECISION,
  DEFAULT_MAX_GLOBAL_ENTRIES,
  true
);

/**
 * Convenient standalone formatting function
 */
export function formatOrderBookNumber(
  value: number | null | undefined,
  precision: number,
  fallback = '--'
): string {
  return orderBookFormatCache.format(value, precision, fallback);
}

// Bounded cache for compact trade bubble quantities (e.g. 1.5k, 25, 0.4)
const compactQtyCache = new Map<number, string>();
export function formatCompactQty(qty: number): string {
  if (!Number.isFinite(qty)) return '0';
  const cached = compactQtyCache.get(qty);
  if (cached !== undefined) return cached;
  let res: string;
  if (qty >= 1000) res = `${(qty / 1000).toFixed(1)}k`;
  else if (qty >= 10) res = qty.toFixed(0);
  else res = qty.toFixed(1);

  if (compactQtyCache.size >= 1024) {
    const iter = compactQtyCache.keys();
    for (let i = 0; i < 256; i++) {
      const k = iter.next().value;
      if (k !== undefined) compactQtyCache.delete(k);
    }
  }
  compactQtyCache.set(qty, res);
  return res;
}

