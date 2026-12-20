/**
 * High-Frequency Zero-React Live Market Event Bus (`LiveMarketBus`).
 *
 * Detaches sub-50ms WebSocket/REST live quotes, candles, and footprint updates from the
 * React/Zustand render tree:
 *  - Canvas chart engines, Footprint overlays, and live OHLC headers subscribe directly
 *    to `liveMarketBus` with zero React reconciliation overhead.
 *  - Zustand `tickerSnapshots` receives coalesced batch updates (`200ms` window) instead of
 *    cloning the full `tickerSnapshots` object on every single incoming tick.
 */

import type {
  CanonicalCandle,
  FootprintLiveUpdateEvent,
  InstrumentTickerSnapshot,
  OrderBookSnapshotView,
  TimeSalesTradeRecord,
} from '../types/market';

export type QuoteListener = (snapshot: InstrumentTickerSnapshot) => void;
export type CandleListener = (candle: CanonicalCandle, instrumentId: string, timeframe: string) => void;
export type FootprintListener = (event: FootprintLiveUpdateEvent) => void;
export type OrderBookListener = (snapshot: OrderBookSnapshotView) => void;
export type TradeListener = (trade: TimeSalesTradeRecord) => void;

export interface LiveMarketBusStats {
  quotesPublished: number;
  candlesPublished: number;
  footprintsPublished: number;
  orderBooksPublished: number;
  tradesPublished: number;
  quoteSubscribers: number;
  candleSubscribers: number;
  footprintSubscribers: number;
  orderBookSubscribers: number;
  tradeSubscribers: number;
  cachedQuotes: number;
  cachedCandles: number;
  cachedOrderBooks: number;
}

const MAX_CACHED_KEYS = 512;

function normalizeKey(v: string): string {
  return v.trim().toUpperCase();
}

/** Canonical timeframe key preserving '1m' (minute) vs '1M' (month) while normalizing '1H'->'1h', '1d'->'1D', '1w'->'1W'. */
function normalizeTfKey(tf: string): string {
  const t = tf.trim();
  if (!t) return '';
  const m = /^(\d+)([smhdwMtT])$/.exec(t);
  if (!m) return t;
  const [, num, unit] = m;
  if (unit === 'M') return `${num}M`;
  if (unit === 'm') return `${num}m`;
  if (unit === 'h' || unit === 'H') return `${num}h`;
  if (unit === 'd' || unit === 'D') return `${num}D`;
  if (unit === 'w' || unit === 'W') return `${num}W`;
  if (unit === 's') return `${num}s`;
  if (unit === 't' || unit === 'T') return `${num}T`;
  return t;
}

export class LiveMarketBus {
  private readonly latestQuotes = new Map<string, InstrumentTickerSnapshot>();
  private readonly latestCandles = new Map<string, CanonicalCandle>();
  private readonly latestOrderBooks = new Map<string, OrderBookSnapshotView>();

  private readonly quoteListeners = new Map<string, Set<QuoteListener>>();
  private readonly anyQuoteListeners = new Set<QuoteListener>();
  private readonly candleListeners = new Map<string, Set<CandleListener>>();
  private readonly footprintListeners = new Map<string, Set<FootprintListener>>();
  private readonly orderBookListeners = new Map<string, Set<OrderBookListener>>();
  private readonly tradeListeners = new Map<string, Set<TradeListener>>();

  private quotesPublished = 0;
  private candlesPublished = 0;
  private footprintsPublished = 0;
  private orderBooksPublished = 0;
  private tradesPublished = 0;

  private setBounded<T>(map: Map<string, T>, key: string, value: T): void {
    if (map.has(key)) {
      // Fast in-place overwrite when below cap avoids V8 Map tombstone churn on every hot tick
      if (map.size < MAX_CACHED_KEYS) {
        map.set(key, value);
        return;
      }
      map.delete(key);
    } else if (map.size >= MAX_CACHED_KEYS) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, value);
  }

  public publishQuote(snapshot: InstrumentTickerSnapshot): void {
    if (!snapshot || !snapshot.instrumentId) return;
    const key = normalizeKey(snapshot.instrumentId);
    this.setBounded(this.latestQuotes, key, snapshot);
    this.quotesPublished += 1;

    const targeted = this.quoteListeners.get(key);
    if (targeted) {
      for (const fn of targeted) {
        try {
          fn(snapshot);
        } catch {
          // Isolate subscriber errors
        }
      }
    }
    if (this.anyQuoteListeners.size > 0) {
      for (const fn of this.anyQuoteListeners) {
        try {
          fn(snapshot);
        } catch {
          // Isolate subscriber errors
        }
      }
    }
  }

  public publishCandle(instrumentId: string, timeframe: string, candle: CanonicalCandle): void {
    if (!instrumentId || !candle || !Number.isFinite(candle.openTimeMs)) return;
    const normInst = normalizeKey(instrumentId);
    const normTf = normalizeTfKey(timeframe);
    const key = `${normInst}::${normTf}`;
    const prev = this.latestCandles.get(key);
    if (prev) {
      if (candle.openTimeMs < prev.openTimeMs) {
        return;
      }
      if (candle.openTimeMs === prev.openTimeMs && prev.isComplete && !candle.isComplete) {
        return;
      }
    }
    this.setBounded(this.latestCandles, key, candle);
    this.candlesPublished += 1;

    const listeners = this.candleListeners.get(key);
    if (listeners) {
      for (const fn of listeners) {
        try {
          fn(candle, normInst, normTf);
        } catch {
          // Isolate subscriber errors
        }
      }
    }
  }

  public publishFootprint(event: FootprintLiveUpdateEvent): void {
    if (!event) return;
    const normInst = normalizeKey(event.instrumentId || event.symbol || '');
    const key = `${normInst}::${normalizeTfKey(String(event.timeframe || ''))}`;
    this.footprintsPublished += 1;

    const listeners = this.footprintListeners.get(key);
    if (listeners) {
      for (const fn of listeners) {
        try {
          fn(event);
        } catch {
          // Isolate subscriber errors
        }
      }
    }
  }

  public publishOrderBook(snapshot: OrderBookSnapshotView): void {
    if (!snapshot || !snapshot.instrumentId) return;
    const key = normalizeKey(snapshot.instrumentId);
    this.setBounded(this.latestOrderBooks, key, snapshot);
    this.orderBooksPublished += 1;
    const listeners = this.orderBookListeners.get(key);
    if (listeners) {
      for (const fn of listeners) {
        try {
          fn(snapshot);
        } catch {
          // Isolate subscriber errors
        }
      }
    }
  }

  public publishTrade(trade: TimeSalesTradeRecord): void {
    if (!trade || !trade.instrumentId) return;
    const key = normalizeKey(trade.instrumentId);
    this.tradesPublished += 1;
    const listeners = this.tradeListeners.get(key);
    if (listeners) {
      for (const fn of listeners) {
        try {
          fn(trade);
        } catch {
          // Isolate subscriber errors
        }
      }
    }
  }

  public subscribeQuote(instrumentId: string | '*', listener: QuoteListener): () => void {
    if (instrumentId === '*') {
      this.anyQuoteListeners.add(listener);
      return () => {
        this.anyQuoteListeners.delete(listener);
      };
    }
    const key = normalizeKey(instrumentId);
    let set = this.quoteListeners.get(key);
    if (!set) {
      set = new Set<QuoteListener>();
      this.quoteListeners.set(key, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.quoteListeners.delete(key);
      }
    };
  }

  public subscribeCandle(
    instrumentId: string,
    timeframe: string,
    listener: CandleListener,
  ): () => void {
    const key = `${normalizeKey(instrumentId)}::${normalizeTfKey(timeframe)}`;
    let set = this.candleListeners.get(key);
    if (!set) {
      set = new Set<CandleListener>();
      this.candleListeners.set(key, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.candleListeners.delete(key);
      }
    };
  }

  public subscribeFootprint(
    instrumentId: string,
    timeframe: string,
    listener: FootprintListener,
  ): () => void {
    const key = `${normalizeKey(instrumentId)}::${normalizeTfKey(timeframe)}`;
    let set = this.footprintListeners.get(key);
    if (!set) {
      set = new Set<FootprintListener>();
      this.footprintListeners.set(key, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.footprintListeners.delete(key);
      }
    };
  }

  public subscribeOrderBook(instrumentId: string, listener: OrderBookListener): () => void {
    const key = normalizeKey(instrumentId);
    let set = this.orderBookListeners.get(key);
    if (!set) {
      set = new Set<OrderBookListener>();
      this.orderBookListeners.set(key, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.orderBookListeners.delete(key);
      }
    };
  }

  public subscribeTrade(instrumentId: string, listener: TradeListener): () => void {
    const key = normalizeKey(instrumentId);
    let set = this.tradeListeners.get(key);
    if (!set) {
      set = new Set<TradeListener>();
      this.tradeListeners.set(key, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.tradeListeners.delete(key);
      }
    };
  }

  public getLatestOrderBook(instrumentId: string): OrderBookSnapshotView | null {
    return this.latestOrderBooks.get(normalizeKey(instrumentId)) ?? null;
  }

  public getLatestQuote(instrumentId: string): InstrumentTickerSnapshot | null {
    return this.latestQuotes.get(normalizeKey(instrumentId)) ?? null;
  }

  public getLatestCandle(instrumentId: string, timeframe: string): CanonicalCandle | null {
    return this.latestCandles.get(`${normalizeKey(instrumentId)}::${normalizeTfKey(timeframe)}`) ?? null;
  }

  public getStats(): LiveMarketBusStats {
    let quoteSubscribers = this.anyQuoteListeners.size;
    for (const set of this.quoteListeners.values()) quoteSubscribers += set.size;
    let candleSubscribers = 0;
    for (const set of this.candleListeners.values()) candleSubscribers += set.size;
    let footprintSubscribers = 0;
    for (const set of this.footprintListeners.values()) footprintSubscribers += set.size;
    let orderBookSubscribers = 0;
    for (const set of this.orderBookListeners.values()) orderBookSubscribers += set.size;
    let tradeSubscribers = 0;
    for (const set of this.tradeListeners.values()) tradeSubscribers += set.size;

    return {
      quotesPublished: this.quotesPublished,
      candlesPublished: this.candlesPublished,
      footprintsPublished: this.footprintsPublished,
      orderBooksPublished: this.orderBooksPublished,
      tradesPublished: this.tradesPublished,
      quoteSubscribers,
      candleSubscribers,
      footprintSubscribers,
      orderBookSubscribers,
      tradeSubscribers,
      cachedQuotes: this.latestQuotes.size,
      cachedCandles: this.latestCandles.size,
      cachedOrderBooks: this.latestOrderBooks.size,
    };
  }

  public clear(): void {
    this.latestQuotes.clear();
    this.latestCandles.clear();
    this.latestOrderBooks.clear();
    this.quoteListeners.clear();
    this.anyQuoteListeners.clear();
    this.candleListeners.clear();
    this.footprintListeners.clear();
    this.orderBookListeners.clear();
    this.tradeListeners.clear();
    this.quotesPublished = 0;
    this.candlesPublished = 0;
    this.footprintsPublished = 0;
    this.orderBooksPublished = 0;
    this.tradesPublished = 0;
  }
}

export const liveMarketBus = new LiveMarketBus();

/**
 * Leading+trailing coalescer for high-frequency quote updates before pushing into Zustand.
 * Publishes to `liveMarketBus` immediately (0ms), while batching React store mutations into
 * bounded `intervalMs` windows (e.g. 200ms) to prevent full-store object cloning on every tick.
 */
export class CoalescedQuoteFlusher {
  private readonly intervalMs: number;
  private readonly onFlush: (batch: Record<string, InstrumentTickerSnapshot>) => void;
  private pending: Record<string, InstrumentTickerSnapshot> = {};
  private pendingCount = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastFlushedAtMs = 0;
  private disposed = false;

  constructor(
    intervalMs: number,
    onFlush: (batch: Record<string, InstrumentTickerSnapshot>) => void,
  ) {
    this.intervalMs = Math.max(16, intervalMs);
    this.onFlush = onFlush;
  }

  public enqueue(key: string, snapshot: InstrumentTickerSnapshot): void {
    if (this.disposed || !key || !snapshot) return;
    const now = Date.now();
    // Leading edge: if idle longer than intervalMs, flush immediately for zero perceived latency
    if (this.pendingCount === 0 && !this.timer && now - this.lastFlushedAtMs >= this.intervalMs) {
      this.lastFlushedAtMs = now;
      this.onFlush({ [key]: snapshot });
      return;
    }
    this.pending[key] = snapshot;
    this.pendingCount += 1;
    if (!this.timer) {
      const waitMs = Math.max(16, this.intervalMs - (now - this.lastFlushedAtMs));
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flushNow();
      }, waitMs);
    }
  }

  public flushNow(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.disposed || this.pendingCount === 0) return;
    const batch = this.pending;
    this.pending = {};
    this.pendingCount = 0;
    this.lastFlushedAtMs = Date.now();
    this.onFlush(batch);
  }

  public dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending = {};
    this.pendingCount = 0;
  }
}

/**
 * Leading+trailing coalescer for React-bound `recordLiveCandleUpdate` bursts.
 * The direct Canvas chart engine (`controller.updateCandle`) still runs unthrottled at 0ms;
 * React state reconciles on leading tick, immediately on candle rollover (flushing the previous
 * bar's final state first!), and on coalesced trailing edge (`intervalMs`, default 60ms).
 */
export class CoalescedCandleFlusher {
  private readonly intervalMs: number;
  private readonly onFlush: (candle: CanonicalCandle) => void;
  private pending: CanonicalCandle | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastFlushedAtMs = 0;
  private lastFlushedOpenTimeMs = -Infinity;
  private lastFlushedIsComplete = false;
  private disposed = false;

  constructor(intervalMs: number, onFlush: (candle: CanonicalCandle) => void) {
    this.intervalMs = Math.max(16, intervalMs);
    this.onFlush = onFlush;
  }

  private emitFlush(candle: CanonicalCandle, now: number): void {
    this.lastFlushedAtMs = now;
    if (candle.openTimeMs > this.lastFlushedOpenTimeMs) {
      this.lastFlushedOpenTimeMs = candle.openTimeMs;
      this.lastFlushedIsComplete = Boolean(candle.isComplete);
    } else if (candle.openTimeMs === this.lastFlushedOpenTimeMs) {
      this.lastFlushedIsComplete = Boolean(this.lastFlushedIsComplete || candle.isComplete);
    }
    this.onFlush(candle);
  }

  public enqueue(candle: CanonicalCandle): void {
    if (this.disposed || !candle || !Number.isFinite(candle.openTimeMs)) return;
    const now = Date.now();
    // Ignore out-of-order updates older than an already flushed or queued bar,
    // and never downgrade an already finalized update for the same timestamp.
    if (this.pending) {
      if (candle.openTimeMs < this.pending.openTimeMs) {
        return;
      }
      if (
        candle.openTimeMs === this.pending.openTimeMs &&
        this.pending.isComplete &&
        !candle.isComplete
      ) {
        return;
      }
      // Rollover guard: if a pending update belongs to an older bar, commit its final close FIRST
      // and then immediately flush the new rollover bar so neither bar is dropped!
      if (candle.openTimeMs > this.pending.openTimeMs) {
        this.flushNow();
        this.emitFlush(candle, now);
        return;
      }
    } else {
      if (candle.openTimeMs < this.lastFlushedOpenTimeMs) {
        return;
      }
      if (
        candle.openTimeMs === this.lastFlushedOpenTimeMs &&
        this.lastFlushedIsComplete &&
        !candle.isComplete
      ) {
        return;
      }
    }
    // Leading edge flushes immediately when idle
    if (!this.timer && now - this.lastFlushedAtMs >= this.intervalMs) {
      this.emitFlush(candle, now);
      return;
    }
    this.pending = candle;
    if (!this.timer) {
      const waitMs = Math.max(16, this.intervalMs - (now - this.lastFlushedAtMs));
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flushNow();
      }, waitMs);
    }
  }

  public flushNow(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.disposed || !this.pending) return;
    const candle = this.pending;
    this.pending = null;
    this.emitFlush(candle, Date.now());
  }

  public dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending = null;
  }
}
