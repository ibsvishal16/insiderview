/**
 * Decoupled 60 FPS Chart Render Buffer + Backfill-vs-Live Recency Merger.
 *
 * - Buffers incoming WS updates & REST backfill bars in an O(1) memory Map
 * - Enforces Guardrail #1: REST backfill NEVER overwrites fresher live WS updates
 *   for the same (instrumentId, timeframe, bucketStartMs)
 * - Flushes coalesced updates inside a single `requestAnimationFrame` loop (<= 60fps)
 */

import { CanonicalUtcCandle } from '../types/marketSync';

export function buildCandleBucketKey(
  candle: Pick<CanonicalUtcCandle, 'instrumentId' | 'timeframe' | 'bucketStartMs'>,
): string {
  return `${candle.instrumentId.toUpperCase()}::${candle.timeframe}::${Math.trunc(candle.bucketStartMs)}`;
}

/**
 * Deterministic recency merge guaranteeing backfill bars never overwrite newer live ticks
 * on the same `bucketStartMs`.
 */
export function mergeCanonicalCandleByRecency(
  existing: CanonicalUtcCandle | undefined,
  incoming: CanonicalUtcCandle,
): CanonicalUtcCandle {
  if (!existing) {
    return incoming;
  }

  // 1. Compare live monotonic sequence when both carry one
  if (typeof existing.seq === 'number' && typeof incoming.seq === 'number') {
    if (incoming.seq < existing.seq) {
      return existing;
    }
    if (incoming.seq > existing.seq) {
      return incoming;
    }
  }

  // 2. Compare authoritative exchange / update timestamps strictly in UTC ms
  if (incoming.updatedAtMs < existing.updatedAtMs) {
    return existing;
  }
  if (incoming.updatedAtMs > existing.updatedAtMs) {
    return incoming;
  }

  // 3. Equal timestamps: preserve richer trade count / finalized bar, protecting live ticks without seq
  if (incoming.tradeCount < existing.tradeCount) {
    return existing;
  }
  if (incoming.tradeCount === existing.tradeCount && existing.isFinal && !incoming.isFinal) {
    return existing;
  }
  if (typeof existing.seq === 'number' && typeof incoming.seq !== 'number') {
    // Live tick carries seq while historical backfill does not; keep live when timestamps tie
    return existing;
  }

  return incoming;
}

export interface RafScheduleHost {
  requestAnimationFrame(cb: (frameTimeMs: number) => void): number;
  cancelAnimationFrame(id: number): void;
  nowMs(): number;
}

function defaultHost(): RafScheduleHost {
  const raf =
    typeof globalThis.requestAnimationFrame === 'function'
      ? globalThis.requestAnimationFrame.bind(globalThis)
      : (cb: (t: number) => void): number =>
          Number(setTimeout(() => cb(performance.now()), 16));
  const cancel =
    typeof globalThis.cancelAnimationFrame === 'function'
      ? globalThis.cancelAnimationFrame.bind(globalThis)
      : (id: number): void => {
          clearTimeout(id);
        };
  return {
    requestAnimationFrame: raf,
    cancelAnimationFrame: cancel,
    nowMs: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  };
}

export interface RafBufferMetrics {
  enqueuedCount: number;
  coalescedCount: number;
  flushedBatches: number;
  flushedCandles: number;
  backfillRejectedStaleCount: number;
  pendingCount: number;
}

export class RafChartRenderBuffer {
  private readonly pendingMap = new Map<string, CanonicalUtcCandle>();
  private readonly committedMap = new Map<string, CanonicalUtcCandle>();
  private readonly host: RafScheduleHost;
  private readonly minIntervalMs: number;

  private rafId: number | null = null;
  private lastFlushHostMs = -Infinity;
  private disposed = false;

  public metrics: RafBufferMetrics = {
    enqueuedCount: 0,
    coalescedCount: 0,
    flushedBatches: 0,
    flushedCandles: 0,
    backfillRejectedStaleCount: 0,
    pendingCount: 0,
  };

  constructor(
    private readonly onFlush: (candles: CanonicalUtcCandle[]) => void,
    options?: {
      maxFps?: number;
      host?: RafScheduleHost;
      maxCommittedKeys?: number;
    },
  ) {
    const maxFps = Math.max(1, Math.min(120, options?.maxFps ?? 60));
    // Slight epsilon avoids missing native 60Hz vsync frames running at ~16.5ms
    this.minIntervalMs = Math.max(0, 1000 / maxFps - 0.5);
    this.host = options?.host ?? defaultHost();
    this.maxCommittedKeys = Math.max(200, options?.maxCommittedKeys ?? 20_000);
  }

  private readonly maxCommittedKeys: number;

  public enqueue(candle: CanonicalUtcCandle): boolean {
    if (this.disposed) return false;

    const key = buildCandleBucketKey(candle);
    const baseline = this.pendingMap.get(key) ?? this.committedMap.get(key);
    const merged = mergeCanonicalCandleByRecency(baseline, candle);

    this.metrics.enqueuedCount += 1;
    if (merged !== candle && baseline !== undefined) {
      this.metrics.backfillRejectedStaleCount += 1;
      return false;
    }

    if (this.pendingMap.has(key)) {
      this.metrics.coalescedCount += 1;
    }
    this.pendingMap.set(key, merged);
    this.metrics.pendingCount = this.pendingMap.size;
    this.ensureScheduled();
    return true;
  }

  public enqueueMany(candles: readonly CanonicalUtcCandle[]): number {
    let accepted = 0;
    for (const c of candles) {
      if (this.enqueue(c)) accepted += 1;
    }
    return accepted;
  }

  public getLatestCandle(
    instrumentId: string,
    timeframe: string,
    bucketStartMs: number,
  ): CanonicalUtcCandle | undefined {
    const key = buildCandleBucketKey({ instrumentId, timeframe, bucketStartMs });
    return this.pendingMap.get(key) ?? this.committedMap.get(key);
  }

  public flushNow(): CanonicalUtcCandle[] {
    if (this.pendingMap.size === 0) {
      return [];
    }
    const batch = Array.from(this.pendingMap.values()).sort(
      (a, b) => a.bucketStartMs - b.bucketStartMs,
    );
    this.pendingMap.clear();
    this.metrics.pendingCount = 0;

    for (const item of batch) {
      const k = buildCandleBucketKey(item);
      this.committedMap.set(k, item);
      if (this.committedMap.size > this.maxCommittedKeys) {
        const oldestKey = this.committedMap.keys().next().value;
        if (oldestKey !== undefined) {
          this.committedMap.delete(oldestKey);
        }
      }
    }

    this.metrics.flushedBatches += 1;
    this.metrics.flushedCandles += batch.length;
    this.lastFlushHostMs = this.host.nowMs();
    this.onFlush(batch);
    return batch;
  }

  private ensureScheduled(): void {
    if (this.disposed || this.rafId !== null || this.pendingMap.size === 0) {
      return;
    }
    this.rafId = this.host.requestAnimationFrame((frameTimeMs: number) => {
      this.rafId = null;
      if (this.disposed) return;

      const now = Number.isFinite(frameTimeMs) ? frameTimeMs : this.host.nowMs();
      if (now - this.lastFlushHostMs < this.minIntervalMs) {
        this.ensureScheduled();
        return;
      }
      this.flushNow();
      if (this.pendingMap.size > 0) {
        this.ensureScheduled();
      }
    });
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      this.host.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.pendingMap.clear();
    this.metrics.pendingCount = 0;
  }
}
