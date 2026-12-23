/**
 * Real-Time Tick-by-Tick Live Footprint Candle Assembler (`LiveFootprintAssembler`).
 *
 * Maintains bounded in-memory forming `FootprintCandleDTO` buckets for active subscribed
 * `(instrumentId, timeframe)` leases:
 *  - Zero-alloc O(1) hot path on `ingestTick()` (marks dirty buckets instead of cloning/sorting every tick)
 *  - `drainDirtyPayloads()` serializes only dirty buckets once per 33ms `LiveEventBatcher` flush (30 Hz)
 *  - Uses `alignTimeframeBucketOpenMs()` so `1W` (Monday UTC) and `1M` (1st of month) match exchange bars
 *  - Adaptive tickSize sync (`setSeriesTickSize`) + automatic bin coarsening (2x step) if a bar ever
 *    exceeds `maxLevelsPerCandle`, ensuring ZERO dropped volume during extreme volatility spikes
 */

import type { TimeSalesTick } from '../storage/types';
import { alignTimeframeBucketOpenMs, getTimeframeDurationMs } from '../feeds/timeframe-utils';
import {
  isForexCrypto247Symbol,
  isForexMultiHourIntervalMs,
} from '../feeds/forex-session-utils';
import type { FootprintCandleDTO, FootprintClusterLevelDTO } from './orderflow-engine';

export interface ActiveFootprintSpec {
  timeframe: string;
  tickSize: number;
  pricePrecision?: number;
  provenance?: string;
  aggressorClassification?: string;
}

export interface FootprintLiveUpdatePayload {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: string;
  timeframe: string;
  candle: FootprintCandleDTO;
}

interface ActiveBucketState {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: string;
  timeframe: string;
  candleOpenMs: number;
  tickSize: number;
  precision: number;
  captureStartMs: number;
  lastTradeMs: number;
  totalBidVolume: number;
  totalAskVolume: number;
  totalUnclassifiedVolume: number;
  tradeCount: number;
  unclassifiedTradeCount: number;
  provenance: string;
  aggressorClassification: string;
  levels: Map<number, FootprintClusterLevelDTO>;
  dirty: boolean;
}

function inferPrecision(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 2;
  const s = step.toFixed(8).replace(/0+$/, '');
  const dot = s.indexOf('.');
  return dot < 0 ? 0 : Math.min(8, s.length - dot - 1);
}

function roundToPrecision(val: number, prec: number): number {
  const factor = 10 ** Math.max(0, Math.min(8, prec));
  const rounded = Math.round(val * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

function inferProductType(instrumentId: string, provider: string): string {
  const upper = instrumentId.toUpperCase();
  const prov = provider.toUpperCase();
  if (upper.includes(':OPTIONS:')) return 'OPTIONS';
  if (upper.includes(':INDEX:')) return 'INDEX';
  if (upper.includes(':STOCK:')) return 'STOCK';
  if (upper.includes(':FOREX:') || prov.includes('EXNESS')) return 'FOREX';
  if (prov.includes('FUTURES') || upper.includes(':FUTURES:')) return 'FUTURES';
  return 'SPOT';
}

/**
 * Choose an institutional adaptive initial tick step when `OrderflowEngine` hasn't yet reported
 * a series step (avoids binning $90,000 BTCUSDT into microscopic $0.01 rows).
 */
export function chooseAdaptiveLiveTickSize(price: number, baseTick: number, tfMs: number): number {
  const safeBase = Number.isFinite(baseTick) && baseTick > 0 ? baseTick : 0.01;
  if (!Number.isFinite(price) || price <= 0) return safeBase;
  // Estimate typical single-bar span (~0.08% on 1m scaling with sqrt(tf)) and aim for ~18 levels/bar
  const tfScale = Math.sqrt(Math.max(1, tfMs / 60_000));
  const estSpan = price * 0.0008 * Math.min(12, tfScale);
  const rawStep = estSpan / 18;
  if (rawStep <= safeBase) return safeBase;
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return Number(Math.max(safeBase, nice * mag).toFixed(8));
}

export class LiveFootprintAssembler {
  private readonly buckets = new Map<string, ActiveBucketState>();
  private readonly recentPreviousBuckets = new Map<string, ActiveBucketState>();
  private readonly completedDirtyPayloads: FootprintLiveUpdatePayload[] = [];
  private readonly knownSeriesTickSize = new Map<string, number>();
  private readonly maxSeries: number;
  private readonly maxLevelsPerCandle: number;
  private readonly maxCompletedQueue: number;
  private onBarCompleted?: ((candle: FootprintCandleDTO) => void) | null = null;
  private droppedCompletedPayloads = 0;
  private droppedLateTicks = 0;
  private appliedLateTicks = 0;
  private tickSizeCoarsenCount = 0;
  private lastWarnAtMs = new Map<string, number>();

  constructor(options?: {
    maxSeries?: number;
    maxLevelsPerCandle?: number;
    maxCompletedQueue?: number;
    onBarCompleted?: (candle: FootprintCandleDTO) => void;
  }) {
    this.maxSeries = Math.max(8, options?.maxSeries ?? 64);
    this.maxLevelsPerCandle = Math.max(64, options?.maxLevelsPerCandle ?? 400);
    this.maxCompletedQueue = Math.max(512, options?.maxCompletedQueue ?? this.maxSeries * 8);
    this.onBarCompleted = options?.onBarCompleted ?? null;
  }

  private warnRateLimited(contextKey: string, message: string): void {
    const now = Date.now();
    const last = this.lastWarnAtMs.get(contextKey) ?? 0;
    if (now - last < 10_000) return;
    this.lastWarnAtMs.set(contextKey, now);
    console.warn(`[LiveFootprintAssembler] ${message}`);
  }

  private recordSeriesTickSize(key: string, tickSize: number): void {
    if (!Number.isFinite(tickSize) || tickSize <= 0) return;
    const maxEntries = Math.max(256, this.maxSeries * 4);
    if (this.knownSeriesTickSize.has(key)) {
      this.knownSeriesTickSize.delete(key);
    } else if (this.knownSeriesTickSize.size >= maxEntries) {
      const oldest = this.knownSeriesTickSize.keys().next().value;
      if (oldest !== undefined) this.knownSeriesTickSize.delete(oldest);
    }
    this.knownSeriesTickSize.set(key, tickSize);
  }

  private enqueueCompletedPayload(payload: FootprintLiveUpdatePayload): void {
    const existingIdx = this.completedDirtyPayloads.findIndex(
      (p) =>
        p.instrumentId === payload.instrumentId &&
        p.timeframe === payload.timeframe &&
        p.candle.candleOpenMs === payload.candle.candleOpenMs,
    );
    if (existingIdx >= 0) {
      this.completedDirtyPayloads[existingIdx] = payload;
      return;
    }
    if (this.completedDirtyPayloads.length >= this.maxCompletedQueue) {
      this.completedDirtyPayloads.shift();
      this.droppedCompletedPayloads += 1;
      this.warnRateLimited(
        'completed_queue_overflow',
        `completedDirtyPayloads cap (${this.maxCompletedQueue}) reached; evicted oldest completed bar (totalDropped=${this.droppedCompletedPayloads})`,
      );
    }
    this.completedDirtyPayloads.push(payload);
  }

  private shouldPersistCompletedBar(state: ActiveBucketState, tfMs: number): boolean {
    // Only persist to DuckDB footprint_clusters when capture started near bar open with >=2 trades
    // so mid-bar partial subscriptions never masquerade as full bar history.
    const maxStartLagMs = Math.min(15_000, Math.max(2_000, tfMs * 0.05));
    return state.captureStartMs - state.candleOpenMs <= maxStartLagMs && state.tradeCount >= 2;
  }

  private applyTickToBucketState(key: string, state: ActiveBucketState, tick: TimeSalesTick): void {
    let priceLevel = roundToPrecision(
      Math.floor(tick.price / state.tickSize + 1e-9) * state.tickSize,
      state.precision,
    );
    let lvl = state.levels.get(priceLevel);
    if (!lvl) {
      // Auto-coarsen tickSize (2x) if bar hits level cap instead of silently dropping trade volume!
      if (state.levels.size >= this.maxLevelsPerCandle) {
        const prevTickSize = state.tickSize;
        const doubledStep = Number((prevTickSize * 2).toFixed(8));
        this.rebinBucket(state, doubledStep);
        this.recordSeriesTickSize(key, state.tickSize);
        this.tickSizeCoarsenCount += 1;
        this.warnRateLimited(
          `coarsen:${key}`,
          `Coarsened tickSize for ${key} from ${prevTickSize} to ${state.tickSize} after hitting ${this.maxLevelsPerCandle} price levels`,
        );
        priceLevel = roundToPrecision(
          Math.floor(tick.price / state.tickSize + 1e-9) * state.tickSize,
          state.precision,
        );
        lvl = state.levels.get(priceLevel);
      }
      if (!lvl) {
        lvl = {
          priceLevel,
          bidVolume: 0,
          askVolume: 0,
          unclassifiedVolume: 0,
          delta: 0,
          totalVolume: 0,
          tradeCount: 0,
          unclassifiedTradeCount: 0,
        };
        state.levels.set(priceLevel, lvl);
      }
    }

    if (tick.side === 'BUY') {
      lvl.askVolume += tick.qty;
      state.totalAskVolume += tick.qty;
    } else if (tick.side === 'SELL') {
      lvl.bidVolume += tick.qty;
      state.totalBidVolume += tick.qty;
    } else {
      lvl.unclassifiedVolume += tick.qty;
      lvl.unclassifiedTradeCount += 1;
      state.totalUnclassifiedVolume += tick.qty;
      state.unclassifiedTradeCount += 1;
    }

    lvl.totalVolume = lvl.bidVolume + lvl.askVolume + lvl.unclassifiedVolume;
    lvl.delta = lvl.askVolume - lvl.bidVolume;
    lvl.tradeCount += 1;
    state.tradeCount += 1;
    if (tick.timestampMs < state.captureStartMs) state.captureStartMs = tick.timestampMs;
    if (tick.timestampMs > state.lastTradeMs) state.lastTradeMs = tick.timestampMs;
  }

  public setOnBarCompleted(cb: ((candle: FootprintCandleDTO) => void) | null): void {
    this.onBarCompleted = cb;
  }

  /** Synchronize the exact ladder tickSize computed by `OrderflowEngine` for a series. */
  public setSeriesTickSize(instrumentId: string, timeframe: string, tickSize: number): void {
    if (!Number.isFinite(tickSize) || tickSize <= 0) return;
    const key = `${instrumentId.trim().toUpperCase()}::${timeframe.trim()}`;
    this.recordSeriesTickSize(key, tickSize);
    const active = this.buckets.get(key);
    if (active && Math.abs(active.tickSize - tickSize) > 1e-12) {
      this.rebinBucket(active, tickSize);
      active.dirty = true;
    }
    const prev = this.recentPreviousBuckets.get(key);
    if (prev && Math.abs(prev.tickSize - tickSize) > 1e-12) {
      this.rebinBucket(prev, tickSize);
    }
  }

  /**
   * Mutate in-memory forming candle buckets in O(1) without cloning/sorting on every tick.
   * Returns `true` if at least one active bucket became dirty (call `drainDirtyPayloads()` on frame flush).
   */
  public ingestTickFast(tick: TimeSalesTick, specs: readonly ActiveFootprintSpec[]): boolean {
    if (
      !tick ||
      !Number.isFinite(tick.price) ||
      tick.price <= 0 ||
      !Number.isFinite(tick.qty) ||
      tick.qty <= 0 ||
      !Number.isFinite(tick.timestampMs) ||
      specs.length === 0
    ) {
      return false;
    }

    let anyDirty = false;
    const instUpper = tick.instrumentId.trim().toUpperCase();
    const productType = inferProductType(instUpper, tick.provider);

    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i];
      const tf = spec.timeframe.trim();
      const tfMs = getTimeframeDurationMs(tf);
      if (!Number.isFinite(tfMs) || tfMs <= 0) continue;

      const key = `${instUpper}::${tf}`;
      const syncedStep = this.knownSeriesTickSize.get(key);
      const tickSize =
        syncedStep ??
        (Number.isFinite(spec.tickSize) && spec.tickSize > 0
          ? spec.tickSize
          : chooseAdaptiveLiveTickSize(tick.price, 0.01, tfMs));
      const precision = Math.max(spec.pricePrecision ?? 0, inferPrecision(tickSize));
      const isForexNy = productType === 'FOREX' && !isForexCrypto247Symbol(tick.symbol);
      const isNseIst =
        instUpper.startsWith('FYERS:') ||
        instUpper.startsWith('NSE:') ||
        instUpper.startsWith('BSE:') ||
        instUpper.startsWith('MCX:');
      let openMs: number;
      if (isForexNy && (tfMs === 86_400_000 || isForexMultiHourIntervalMs(tfMs))) {
        openMs = alignTimeframeBucketOpenMs(tick.timestampMs, tf, tfMs, 0, 'FOREX_NY');
        if (tfMs === 86_400_000 && new Date(openMs).getUTCDay() === 0) {
          openMs += 86_400_000;
        }
      } else if (isNseIst) {
        openMs = alignTimeframeBucketOpenMs(tick.timestampMs, tf, tfMs, 19_800_000, 'NSE_IST');
      } else {
        openMs = alignTimeframeBucketOpenMs(tick.timestampMs, tf, tfMs, 0, 'UTC');
      }

      let state = this.buckets.get(key);
      if (state && openMs < state.candleOpenMs) {
        const recentPrev = this.recentPreviousBuckets.get(key);
        if (recentPrev && recentPrev.candleOpenMs === openMs) {
          this.applyTickToBucketState(key, recentPrev, tick);
          const latePayload = this.toPayload(recentPrev);
          latePayload.candle.isComplete = true;
          this.enqueueCompletedPayload(latePayload);
          this.appliedLateTicks += 1;
          if (this.shouldPersistCompletedBar(recentPrev, tfMs) && this.onBarCompleted) {
            try {
              this.onBarCompleted(latePayload.candle);
            } catch {
              // Non-fatal persistence callback isolation
            }
          }
          anyDirty = true;
        } else {
          this.droppedLateTicks += 1;
          this.warnRateLimited(
            `late_tick_drop:${key}`,
            `Dropped out-of-order late tick for ${key} (tickOpenMs=${openMs} < activeOpenMs=${state.candleOpenMs}, totalDropped=${this.droppedLateTicks})`,
          );
        }
        continue;
      }

      if (!state || state.candleOpenMs !== openMs) {
        if (state && state.candleOpenMs < openMs && state.levels.size > 0) {
          state.dirty = false;
          const completedPayload = this.toPayload(state);
          completedPayload.candle.isComplete = true;
          this.enqueueCompletedPayload(completedPayload);

          // Retain recently closed bar briefly so minor out-of-order ticks (<1 bar late) still reconcile cleanly.
          if (this.recentPreviousBuckets.has(key)) {
            this.recentPreviousBuckets.delete(key);
          } else if (this.recentPreviousBuckets.size >= this.maxSeries) {
            const oldestPrev = this.recentPreviousBuckets.keys().next().value;
            if (oldestPrev !== undefined) this.recentPreviousBuckets.delete(oldestPrev);
          }
          this.recentPreviousBuckets.set(key, state);

          if (this.shouldPersistCompletedBar(state, tfMs) && this.onBarCompleted) {
            try {
              this.onBarCompleted(completedPayload.candle);
            } catch {
              // Non-fatal persistence callback isolation
            }
          }
        }
        state = {
          instrumentId: instUpper,
          symbol: tick.symbol,
          provider: tick.provider,
          productType,
          timeframe: tf,
          candleOpenMs: openMs,
          tickSize,
          precision,
          captureStartMs: tick.timestampMs,
          lastTradeMs: tick.timestampMs,
          totalBidVolume: 0,
          totalAskVolume: 0,
          totalUnclassifiedVolume: 0,
          tradeCount: 0,
          unclassifiedTradeCount: 0,
          provenance: spec.provenance ?? (productType === 'FOREX' ? 'SWISS_ECN_TICKS' : 'LIVE_WS_TRADES'),
          aggressorClassification:
            spec.aggressorClassification ??
            (productType === 'FOREX' ? 'SWISS_ECN_QUOTE_RULE' : 'EXCHANGE_MAKER_FLAG'),
          levels: new Map<number, FootprintClusterLevelDTO>(),
          dirty: false,
        };
        if (this.buckets.has(key)) {
          this.buckets.delete(key);
        } else if (this.buckets.size >= this.maxSeries) {
          const oldest = this.buckets.keys().next().value;
          if (oldest !== undefined) this.buckets.delete(oldest);
        }
        this.buckets.set(key, state);
      }

      this.applyTickToBucketState(key, state, tick);
      state.dirty = true;
      anyDirty = true;
    }

    return anyDirty;
  }

  /**
   * Convenience wrapper (used by direct callers/tests): ingests tick and immediately drains dirty payloads.
   */
  public ingestTick(
    tick: TimeSalesTick,
    specs: readonly ActiveFootprintSpec[],
  ): FootprintLiveUpdatePayload[] {
    if (!this.ingestTickFast(tick, specs)) return [];
    return this.drainDirtyPayloads();
  }

  /** Serialize & sort ONLY dirty forming buckets once per 30Hz batch flush. */
  public drainDirtyPayloads(): FootprintLiveUpdatePayload[] {
    const out: FootprintLiveUpdatePayload[] =
      this.completedDirtyPayloads.length > 0
        ? this.completedDirtyPayloads.splice(0, this.completedDirtyPayloads.length)
        : [];
    for (const state of this.buckets.values()) {
      if (!state.dirty) continue;
      state.dirty = false;
      out.push(this.toPayload(state));
    }
    return out;
  }

  public pruneInactive(activeKeys: ReadonlySet<string>): void {
    for (const key of this.buckets.keys()) {
      if (!activeKeys.has(key)) {
        this.buckets.delete(key);
      }
    }
    for (const key of this.knownSeriesTickSize.keys()) {
      if (!activeKeys.has(key)) {
        this.knownSeriesTickSize.delete(key);
      }
    }
    for (const key of this.recentPreviousBuckets.keys()) {
      if (!activeKeys.has(key)) {
        this.recentPreviousBuckets.delete(key);
      }
    }
  }

  public getStats(): {
    activeBuckets: number;
    knownTickSizes: number;
    droppedCompletedPayloads: number;
    droppedLateTicks: number;
    appliedLateTicks: number;
    tickSizeCoarsenCount: number;
  } {
    return {
      activeBuckets: this.buckets.size,
      knownTickSizes: this.knownSeriesTickSize.size,
      droppedCompletedPayloads: this.droppedCompletedPayloads,
      droppedLateTicks: this.droppedLateTicks,
      appliedLateTicks: this.appliedLateTicks,
      tickSizeCoarsenCount: this.tickSizeCoarsenCount,
    };
  }

  public clear(): void {
    this.buckets.clear();
    this.recentPreviousBuckets.clear();
    this.knownSeriesTickSize.clear();
    this.completedDirtyPayloads.length = 0;
  }

  public getActiveBucketCount(): number {
    return this.buckets.size;
  }

  private rebinBucket(state: ActiveBucketState, nextTickSize: number): void {
    const safeNext = Number.isFinite(nextTickSize) && nextTickSize > 0 ? nextTickSize : state.tickSize;
    const nextPrec = Math.max(inferPrecision(safeNext), 0);
    const merged = new Map<number, FootprintClusterLevelDTO>();
    for (const old of state.levels.values()) {
      const snapped = roundToPrecision(Math.floor(old.priceLevel / safeNext + 1e-9) * safeNext, nextPrec);
      const existing = merged.get(snapped);
      if (existing) {
        existing.bidVolume += old.bidVolume;
        existing.askVolume += old.askVolume;
        existing.unclassifiedVolume += old.unclassifiedVolume;
        existing.totalVolume += old.totalVolume;
        existing.delta = existing.askVolume - existing.bidVolume;
        existing.tradeCount += old.tradeCount;
        existing.unclassifiedTradeCount += old.unclassifiedTradeCount;
      } else {
        merged.set(snapped, { ...old, priceLevel: snapped });
      }
    }
    state.tickSize = safeNext;
    state.precision = nextPrec;
    state.levels = merged;
  }

  private toPayload(state: ActiveBucketState): FootprintLiveUpdatePayload {
    const levels = Array.from(state.levels.values())
      .map((l) => ({ ...l }))
      .sort((a, b) => b.priceLevel - a.priceLevel);

    const candle: FootprintCandleDTO = {
      instrumentId: state.instrumentId,
      symbol: state.symbol,
      provider: state.provider,
      productType: state.productType,
      timeframe: state.timeframe,
      candleOpenMs: state.candleOpenMs,
      tickSize: state.tickSize,
      captureStartMs: state.captureStartMs,
      lastTradeMs: state.lastTradeMs,
      totalBidVolume: state.totalBidVolume,
      totalAskVolume: state.totalAskVolume,
      totalUnclassifiedVolume: state.totalUnclassifiedVolume,
      candleDelta: state.totalAskVolume - state.totalBidVolume,
      totalVolume: state.totalBidVolume + state.totalAskVolume + state.totalUnclassifiedVolume,
      tradeCount: state.tradeCount,
      unclassifiedTradeCount: state.unclassifiedTradeCount,
      provenance: state.provenance,
      aggressorClassification: state.aggressorClassification,
      completenessStatus: 'COMPLETE',
      integrityStatus: 'LIVE_WS_TICK_STREAM',
      isComplete: false,
      hasMissingData: false,
      isEstimated: false,
      updatedAtMs: state.lastTradeMs,
      levels,
    };

    return {
      instrumentId: state.instrumentId,
      symbol: state.symbol,
      provider: state.provider,
      productType: state.productType,
      timeframe: state.timeframe,
      candle,
    };
  }
}
