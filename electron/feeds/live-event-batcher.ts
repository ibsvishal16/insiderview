/**
 * 60–120 FPS Safe Main-to-Renderer Batched Live Event Emitter (`LiveEventBatcher`).
 *
 * Prevents high-frequency market updates from flooding Electron's IPC structured-clone pipe:
 *  - Coalesces `live_candle_update` by `(instrumentId, timeframe, openTimeMs)` per frame window
 *  - Coalesces `live_orderbook_update` by `instrumentId` per frame window
 *  - Bounds `live_trade_update` bursts per flush while keeping newest ticks
 *  - Never coalesces `live_large_order_alert` (Whale alerts always deliver cleanly)
 */

import type { LargeOrderEvent, StoredCandle, TimeSalesTick } from '../storage/types';
import type { OrderBookSnapshotDTO } from './types';

export interface RendererStreamEvent {
  type: string;
  seq: number;
  timestampMs: number;
  payload: Record<string, unknown>;
}

export type StreamEventSink = (event: RendererStreamEvent) => void;
export type StreamBatchSink = (events: RendererStreamEvent[]) => void;

export interface LiveEventBatcherOptions {
  sink?: StreamEventSink;
  /** Optional single-frame batch sink (reduces N per-frame Electron Mojo IPC sends to 1). */
  batchSink?: StreamBatchSink;
  /** Pack L2 OrderBook bids/asks into compact Float64Array buffers for fast memcpy IPC transfer. */
  packOrderBookBinary?: boolean;
  flushIntervalMs?: number;
  maxTradesPerFlush?: number;
}

export function packOrderBookLevels(
  levels: ReadonlyArray<{ price: number; quantity: number; total: number }>,
): Float64Array {
  const out = new Float64Array(levels.length * 3);
  for (let i = 0; i < levels.length; i += 1) {
    const lv = levels[i];
    const base = i * 3;
    out[base] = lv.price;
    out[base + 1] = lv.quantity;
    out[base + 2] = lv.total;
  }
  return out;
}

export function unpackOrderBookLevels(
  packed: Float64Array | ArrayLike<number> | null | undefined,
): Array<{ price: number; quantity: number; total: number }> {
  if (!packed || typeof packed.length !== 'number' || packed.length < 3) return [];
  const count = Math.floor(packed.length / 3);
  const out = new Array<{ price: number; quantity: number; total: number }>(count);
  for (let i = 0; i < count; i += 1) {
    const base = i * 3;
    out[i] = {
      price: Number(packed[base] ?? 0),
      quantity: Number(packed[base + 1] ?? 0),
      total: Number(packed[base + 2] ?? 0),
    };
  }
  return out;
}

export class LiveEventBatcher {
  private readonly sink: StreamEventSink | null;
  private readonly batchSink: StreamBatchSink | null;
  private readonly packOrderBookBinary: boolean;
  private readonly flushIntervalMs: number;
  private readonly maxTradesPerFlush: number;

  private readonly pendingCandles = new Map<string, Record<string, unknown>>();
  private readonly pendingFootprints = new Map<string, Record<string, unknown>>();
  private readonly pendingReconciliations = new Map<string, Record<string, unknown>>();
  private readonly pendingOrderBooks = new Map<string, OrderBookSnapshotDTO>();
  private readonly pendingQuotes = new Map<string, Record<string, unknown>>();
  private readonly pendingStatusEvents: Array<Record<string, unknown>> = [];
  private readonly pendingTrades: Array<Record<string, unknown>> = [];
  private readonly pendingLargeOrders: LargeOrderEvent[] = [];

  private flushTimer: NodeJS.Timeout | null = null;
  private beforeFlushHook: (() => void) | null = null;
  private isFlushing = false;
  private seq = 0;
  private totalEventsEmitted = 0;
  private totalBatchesEmitted = 0;
  private totalCoalescedDrops = 0;
  private stopped = false;

  constructor(options: LiveEventBatcherOptions) {
    this.sink = options.sink ?? null;
    this.batchSink = options.batchSink ?? null;
    this.packOrderBookBinary = options.packOrderBookBinary ?? Boolean(options.batchSink);
    this.flushIntervalMs = Math.max(16, options.flushIntervalMs ?? 33);
    this.maxTradesPerFlush = Math.max(5, options.maxTradesPerFlush ?? 40);
  }

  public setBeforeFlushHook(hook: (() => void) | null): void {
    this.beforeFlushHook = hook;
  }

  public scheduleDeferredFlush(): void {
    this.scheduleFlush();
  }

  public pushCandleUpdate(
    candle: StoredCandle,
    options?: { completedCandle?: StoredCandle | null; wasRollover?: boolean },
  ): void {
    if (this.stopped) return;
    const key = `${candle.instrumentId}::${candle.timeframe}::${candle.openTimeMs}`;
    const prevPending = this.pendingCandles.get(key);
    if (prevPending) {
      this.totalCoalescedDrops += 1;
    }

    const mappedCandle = {
      instrumentId: candle.instrumentId,
      symbol: candle.symbol,
      provider: candle.provider,
      productType: candle.productType,
      timeframe: candle.timeframe,
      openTimeMs: candle.openTimeMs,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
      ...(typeof candle.buyVolume === 'number' ? { buyVolume: candle.buyVolume } : {}),
      ...(typeof candle.sellVolume === 'number' ? { sellVolume: candle.sellVolume } : {}),
      ...(typeof candle.tradeCount === 'number' ? { tradeCount: candle.tradeCount } : {}),
      isComplete: candle.isComplete,
      source: candle.source,
      ingestedAt: new Date(candle.updatedAtMs).toISOString(),
    };

    const mappedCompleted = options?.completedCandle
      ? {
          instrumentId: options.completedCandle.instrumentId,
          symbol: options.completedCandle.symbol,
          provider: options.completedCandle.provider,
          productType: options.completedCandle.productType,
          timeframe: options.completedCandle.timeframe,
          openTimeMs: options.completedCandle.openTimeMs,
          open: options.completedCandle.open,
          high: options.completedCandle.high,
          low: options.completedCandle.low,
          close: options.completedCandle.close,
          volume: options.completedCandle.volume,
          ...(typeof options.completedCandle.buyVolume === 'number'
            ? { buyVolume: options.completedCandle.buyVolume }
            : {}),
          ...(typeof options.completedCandle.sellVolume === 'number'
            ? { sellVolume: options.completedCandle.sellVolume }
            : {}),
          ...(typeof options.completedCandle.tradeCount === 'number'
            ? { tradeCount: options.completedCandle.tradeCount }
            : {}),
          isComplete: true,
          source: options.completedCandle.source,
          ingestedAt: new Date(options.completedCandle.updatedAtMs).toISOString(),
        }
      : null;

    this.pendingCandles.set(key, {
      instrumentId: candle.instrumentId,
      symbol: candle.symbol,
      productType: candle.productType,
      timeframe: candle.timeframe,
      candle: mappedCandle,
      completedCandle: mappedCompleted ?? prevPending?.completedCandle ?? null,
      wasRollover: Boolean(options?.wasRollover || prevPending?.wasRollover),
    });
    this.scheduleFlush();
  }

  public pushCandlesReconciled(params: {
    instrumentId: string;
    symbol: string;
    timeframe: string;
    candles: readonly StoredCandle[];
  }): void {
    if (this.stopped || params.candles.length === 0) return;
    const key = `${params.instrumentId}::${params.timeframe}`;
    // Cap per-event reconciliation slice to 500 newest bars so giant gap-heals never spike renderer IPC/RAM
    const capped = params.candles.length > 500 ? params.candles.slice(-500) : params.candles;
    const mapped = capped.map((c) => ({
      instrumentId: c.instrumentId,
      symbol: c.symbol,
      productType: c.productType,
      timeframe: c.timeframe,
      openTimeMs: c.openTimeMs,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      buyVolume: c.buyVolume ?? 0,
      sellVolume: c.sellVolume ?? 0,
      tradeCount: c.tradeCount ?? 0,
      isComplete: c.isComplete,
      source: c.source,
      ingestedAt: new Date(c.updatedAtMs || Date.now()).toISOString(),
    }));
    this.pendingReconciliations.set(key, {
      instrumentId: params.instrumentId,
      symbol: params.symbol,
      timeframe: params.timeframe,
      candles: mapped,
    });
    // Drop queued pre-heal candle updates strictly older than the reconciled head so
    // stale frame bars cannot contradict reconciled history.
    let maxReconciledOpenMs = -Infinity;
    for (const c of mapped) {
      if (c.openTimeMs > maxReconciledOpenMs) {
        maxReconciledOpenMs = c.openTimeMs;
      }
    }
    const prefix = `${params.instrumentId}::${params.timeframe}::`;
    for (const [candleKey, pendingPayload] of this.pendingCandles.entries()) {
      if (!candleKey.startsWith(prefix)) continue;
      const pendingOpenMs = Number(
        (pendingPayload.candle as { openTimeMs?: unknown } | undefined)?.openTimeMs ?? NaN,
      );
      if (Number.isFinite(pendingOpenMs) && pendingOpenMs < maxReconciledOpenMs) {
        this.pendingCandles.delete(candleKey);
        this.totalCoalescedDrops += 1;
      }
    }
    this.scheduleFlush();
  }

  public pushOrderBookUpdate(snapshot: OrderBookSnapshotDTO): void {
    if (this.stopped) return;
    const key = snapshot.instrumentId.trim().toUpperCase();
    if (this.pendingOrderBooks.has(key)) {
      this.totalCoalescedDrops += 1;
    }
    this.pendingOrderBooks.set(key, snapshot);
    this.scheduleFlush();
  }

  public pushTradeUpdate(tick: TimeSalesTick, source = 'binance_rest'): void {
    if (this.stopped) return;
    const upperId = tick.instrumentId.toUpperCase();
    const upperProv = tick.provider.toUpperCase();
    const productType = upperId.includes(':OPTIONS:')
      ? 'OPTIONS'
      : upperId.includes(':STOCK:')
        ? 'STOCK'
        : upperProv.includes('FUTURES') || upperId.includes(':FUTURES:') || upperId.includes('_FUTURES:')
          ? 'FUTURES'
          : 'SPOT';
    const record: Record<string, unknown> = {
      tradeId: tick.tradeId,
      hasExplicitTradeId: true,
      instrumentId: tick.instrumentId,
      symbol: tick.symbol,
      provider: tick.provider,
      productType,
      price: tick.price,
      quantity: tick.qty,
      timestampMs: tick.timestampMs,
      receiveTimestampMs: Date.now(),
      aggressorSide: tick.side === 'BUY' || tick.side === 'SELL' ? tick.side : 'UNCLASSIFIED',
      isOutOfOrder: false,
      isDelayed: false,
      source,
    };

    if (this.pendingTrades.length >= this.maxTradesPerFlush) {
      // Preserve institutional block/whale prints over small retail prints when queue saturates
      const dropIdx = this.pendingTrades.findIndex((item) => {
        const p = Number(item.price);
        const q = Number(item.quantity);
        return !Number.isFinite(p) || !Number.isFinite(q) || p * q < 25_000;
      });
      if (dropIdx >= 0) {
        this.pendingTrades.splice(dropIdx, 1);
      } else {
        this.pendingTrades.shift();
      }
      this.totalCoalescedDrops += 1;
    }
    this.pendingTrades.push(record);
    this.scheduleFlush();
  }

  public pushLargeOrderAlert(event: LargeOrderEvent): void {
    if (this.stopped) return;
    if (this.pendingLargeOrders.length >= 50) {
      // Evict smallest-notional whale alert first so mega-prints survive bursts
      let smallestIdx = 0;
      let smallestNotional = this.pendingLargeOrders[0]?.notionalValue ?? Number.POSITIVE_INFINITY;
      for (let i = 1; i < this.pendingLargeOrders.length; i += 1) {
        const val = this.pendingLargeOrders[i]?.notionalValue ?? Number.POSITIVE_INFINITY;
        if (val < smallestNotional) {
          smallestNotional = val;
          smallestIdx = i;
        }
      }
      const incomingVal = Number(event.notionalValue) || 0;
      if (incomingVal <= smallestNotional) {
        this.totalCoalescedDrops += 1;
        return;
      }
      this.pendingLargeOrders.splice(smallestIdx, 1);
      this.totalCoalescedDrops += 1;
    }
    this.pendingLargeOrders.push(event);
    this.scheduleFlush();
  }

  public pushQuoteUpdate(payload: Record<string, unknown>): void {
    if (this.stopped) return;
    const key = String(payload.instrumentId || payload.symbol || '').trim().toUpperCase();
    if (!key) return;
    if (this.pendingQuotes.has(key)) {
      this.totalCoalescedDrops += 1;
    }
    this.pendingQuotes.set(key, payload);
    this.scheduleFlush();
  }

  public pushFootprintUpdate(payload: Record<string, unknown>): void {
    if (this.stopped) return;
    const inst = String(payload.instrumentId || payload.symbol || '').trim().toUpperCase();
    const tf = String(payload.timeframe || '').trim();
    const candle = payload.candle as Record<string, unknown> | undefined;
    const openMs = candle ? String(candle.candleOpenMs ?? 0) : '0';
    if (!inst || !tf || !candle) return;
    const key = `${inst}::${tf}::${openMs}`;
    if (this.pendingFootprints.has(key)) {
      this.totalCoalescedDrops += 1;
    }
    this.pendingFootprints.set(key, payload);
    this.scheduleFlush();
  }

  public pushStreamStatusChanged(payload: Record<string, unknown>): void {
    if (this.stopped) return;
    if (this.pendingStatusEvents.length >= 20) {
      this.pendingStatusEvents.shift();
      this.totalCoalescedDrops += 1;
    }
    this.pendingStatusEvents.push(payload);
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer || this.stopped || this.isFlushing) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushNow();
    }, this.flushIntervalMs);
    if (typeof (this.flushTimer as { unref?: () => void }).unref === 'function') {
      (this.flushTimer as { unref: () => void }).unref();
    }
  }

  /** Synchronously drain all queued batched updates to the renderer event sink. */
  public flushNow(): number {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.stopped) return 0;

    this.isFlushing = true;
    try {
      if (this.beforeFlushHook) {
        try {
          this.beforeFlushHook();
        } catch {
          // Isolate producer hook errors
        }
      }

      let emitted = 0;
      const nowMs = Date.now();
      const frameBatch: RendererStreamEvent[] | null = this.batchSink ? [] : null;

      if (this.pendingStatusEvents.length > 0) {
        const statuses = this.pendingStatusEvents.splice(0, this.pendingStatusEvents.length);
        for (const st of statuses) {
          this.emit('stream_status_changed', st, nowMs, frameBatch);
          emitted += 1;
        }
      }

      // Flush live candle updates BEFORE reconciliations so any pre-heal ticks queued
      // in the same 33ms frame never overwrite healed historical/reconciled bars.
      if (this.pendingCandles.size > 0) {
        const candles = Array.from(this.pendingCandles.values());
        this.pendingCandles.clear();
        for (const payload of candles) {
          this.emit('live_candle_update', payload, nowMs, frameBatch);
          emitted += 1;
        }
      }

      if (this.pendingReconciliations.size > 0) {
        const recs = Array.from(this.pendingReconciliations.values());
        this.pendingReconciliations.clear();
        for (const rec of recs) {
          this.emit('candles_reconciled', rec, nowMs, frameBatch);
          emitted += 1;
        }
      }

      if (this.pendingFootprints.size > 0) {
        const footprints = Array.from(this.pendingFootprints.values());
        this.pendingFootprints.clear();
        for (const fp of footprints) {
          this.emit('live_footprint_update', fp, nowMs, frameBatch);
          emitted += 1;
        }
      }

      if (this.pendingQuotes.size > 0) {
        const quotes = Array.from(this.pendingQuotes.values());
        this.pendingQuotes.clear();
        for (const quote of quotes) {
          this.emit('live_quote_update', quote, nowMs, frameBatch);
          emitted += 1;
        }
      }

      if (this.pendingOrderBooks.size > 0) {
        const books = Array.from(this.pendingOrderBooks.values());
        this.pendingOrderBooks.clear();
        for (const book of books) {
          if (this.packOrderBookBinary) {
            const { bids, asks, ...rest } = book;
            this.emit(
              'live_orderbook_update',
              {
                ...rest,
                bidsPacked: packOrderBookLevels(bids),
                asksPacked: packOrderBookLevels(asks),
              },
              nowMs,
              frameBatch,
            );
          } else {
            this.emit('live_orderbook_update', book as unknown as Record<string, unknown>, nowMs, frameBatch);
          }
          emitted += 1;
        }
      }

      if (this.pendingTrades.length > 0) {
        const trades = this.pendingTrades.splice(0, this.pendingTrades.length);
        for (const trade of trades) {
          this.emit('live_trade_update', trade, nowMs, frameBatch);
          emitted += 1;
        }
      }

      if (this.pendingLargeOrders.length > 0) {
        const whales = this.pendingLargeOrders.splice(0, this.pendingLargeOrders.length);
        for (const whale of whales) {
          this.emit('live_large_order_alert', whale as unknown as Record<string, unknown>, nowMs, frameBatch);
          emitted += 1;
        }
      }

      if (frameBatch && frameBatch.length > 0 && this.batchSink) {
        this.totalBatchesEmitted += 1;
        try {
          this.batchSink(frameBatch);
        } catch {
          // Ignore closed/destroyed renderer sink safely
        }
      }

      return emitted;
    } finally {
      this.isFlushing = false;
    }
  }

  private emit(
    type: string,
    payload: Record<string, unknown>,
    timestampMs: number,
    frameBatch: RendererStreamEvent[] | null,
  ): void {
    this.seq += 1;
    this.totalEventsEmitted += 1;
    const evt: RendererStreamEvent = {
      type,
      seq: this.seq,
      timestampMs,
      payload,
    };
    if (frameBatch) {
      frameBatch.push(evt);
      return;
    }
    if (!this.sink) return;
    try {
      this.sink(evt);
    } catch {
      // Ignore closed/destroyed renderer sink safely
    }
  }

  public stats() {
    return {
      flushIntervalMs: this.flushIntervalMs,
      maxTradesPerFlush: this.maxTradesPerFlush,
      seq: this.seq,
      totalEventsEmitted: this.totalEventsEmitted,
      totalBatchesEmitted: this.totalBatchesEmitted,
      avgEventsPerBatch:
        this.totalBatchesEmitted > 0
          ? Number((this.totalEventsEmitted / this.totalBatchesEmitted).toFixed(1))
          : 0,
      binaryOrderBookPacking: this.packOrderBookBinary,
      totalCoalescedDrops: this.totalCoalescedDrops,
      pendingCandles: this.pendingCandles.size,
      pendingOrderBooks: this.pendingOrderBooks.size,
      pendingTrades: this.pendingTrades.length,
      pendingLargeOrders: this.pendingLargeOrders.length,
    };
  }

  /** Discard all queued unsent events without permanently stopping the batcher (e.g. on renderer crash/reload). */
  public clearPending(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.pendingCandles.clear();
    this.pendingFootprints.clear();
    this.pendingReconciliations.clear();
    this.pendingOrderBooks.clear();
    this.pendingQuotes.clear();
    this.pendingStatusEvents.length = 0;
    this.pendingTrades.length = 0;
    this.pendingLargeOrders.length = 0;
  }

  public stop(): void {
    this.stopped = true;
    this.clearPending();
  }
}
