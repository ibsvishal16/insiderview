/**
 * OPT-03: OrderBook Numerical Formatting Cache
 *
 * Provides bounded, high-performance memoized formatting for Level-2 OrderBook
 * numerical values (prices, quantities, cumulative totals, spreads, and percentages).
 *
 * Invariant Guarantees:
 * 1. Output string is 100% byte-for-byte identical to native `.toFixed(precision)`.
 * 2. Caches are strictly partitioned by precision to eliminate cross-precision collisions.
 * 3. Bounded capacity per precision partition with strict O(1) FIFO/LRU eviction.
 * 4. Zero memory leaks during long-running streaming sessions.
 * 5. Full observability: exposes hits, misses, evictions, size, and hit ratio.
 */

export interface FormatCacheStats {
  hits: number;
  misses: number;
  evictions: number;
  totalCalls: number;
  cacheSize: number;
  hitRatioPct: number;
}

const DEFAULT_MAX_ENTRIES_PER_PRECISION = 1024;
const DEFAULT_MAX_PARTITIONS = 16;

class OrderBookFormatCache {
  private partitions: Map<number, Map<number, string>>;
  private maxEntriesPerPrecision: number;
  private hits: number;
  private misses: number;
  private evictions: number;

  constructor(maxEntriesPerPrecision = DEFAULT_MAX_ENTRIES_PER_PRECISION) {
    this.partitions = new Map();
    this.maxEntriesPerPrecision = maxEntriesPerPrecision;
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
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
          this.evictions += removed ? removed.size : 0;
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
      this.syncWindowInstrumentation();
      return cached;
    }

    // Cache miss: compute exact formatted string
    this.misses++;
    const formatted = key.toFixed(p);

    // Evict oldest entry in partition if capacity exceeded
    if (cache.size >= this.maxEntriesPerPrecision) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
        this.evictions++;
      }
    }

    cache.set(key, formatted);
    this.syncWindowInstrumentation();
    return formatted;
  }

  /**
   * Returns telemetry snapshot for diagnostic profiling
   */
  public getStats(): FormatCacheStats {
    let totalSize = 0;
    for (const p of this.partitions.values()) {
      totalSize += p.size;
    }

    const totalCalls = this.hits + this.misses;
    const hitRatioPct = totalCalls > 0 ? Number(((this.hits / totalCalls) * 100).toFixed(2)) : 0;

    return {
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      totalCalls,
      cacheSize: totalSize,
      hitRatioPct,
    };
  }

  /**
   * Clears all cache partitions and resets telemetry counters
   */
  public reset(): void {
    this.partitions.clear();
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
    this.syncWindowInstrumentation();
  }

  /**
   * Syncs stats to window object for CDP diagnostic queries
   */
  private syncWindowInstrumentation(): void {
    if (typeof window !== 'undefined') {
      (window as any).__orderBookFormatCacheStats = this.getStats();
    }
  }
}

// Singleton format cache instance for OrderBook components
export const orderBookFormatCache = new OrderBookFormatCache();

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
