/**
 * Renderer Client for `orderflow-compute.worker.ts` with automatic synchronous fallback.
 *
 * - Uses Vite's `?worker&inline` Blob Worker bundle so it instantiates reliably in BOTH
 *   Vite dev mode AND packaged Electron `file://` builds under `worker-src 'self' blob:`.
 * - Falls back seamlessly to in-process execution in Vitest/JSDOM or if Worker crashes.
 * - Cleanly rejects queued jobs on `dispose()` without freezing the UI thread.
 */

import OrderflowComputeWorker from './orderflow-compute.worker?worker&inline';
import {
  buildRenkoBricksKernel,
  computeVolumeProfileKernel,
  scanFootprintImbalancesKernel,
  type WorkerFootprintCandleInput,
  type WorkerFootprintScanResult,
  type WorkerProfileCandleInput,
  type WorkerRenkoBrick,
  type WorkerRenkoCandleInput,
  type WorkerVolumeProfileResult,
} from './orderflow-kernels';
import type { OrderflowWorkerRequest, OrderflowWorkerResponse } from './orderflow-compute.worker';

export class OrderflowCancelledError extends Error {
  public readonly cancelled = true as const;

  constructor(message = 'Orderflow task superseded by newer request') {
    super(message);
    this.name = 'OrderflowCancelledError';
  }
}

export function isOrderflowCancelledError(err: unknown): err is OrderflowCancelledError {
  return (
    err instanceof OrderflowCancelledError ||
    Boolean(
      err &&
        typeof err === 'object' &&
        ((err as { cancelled?: unknown }).cancelled === true ||
          (err as { name?: unknown }).name === 'OrderflowCancelledError'),
    )
  );
}

interface PendingJob {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  runFallback: () => void;
  timer: ReturnType<typeof setTimeout>;
}

export class OrderflowWorkerClient {
  private worker: Worker | null = null;
  private workerBroken = false;
  private disposed = false;
  private nextId = 1;
  private readonly pending = new Map<number, PendingJob>();
  private jobsCompleted = 0;
  private workerHits = 0;
  private fallbackHits = 0;
  private lastDurationMs = 0;

  private ensureWorker(): Worker | null {
    if (this.workerBroken || this.disposed) return null;
    if (this.worker) return this.worker;
    if (typeof Worker !== 'function') return null;
    try {
      const w = new OrderflowComputeWorker();
      w.onmessage = (ev: MessageEvent<OrderflowWorkerResponse>) => {
        const res = ev.data;
        if (!res || typeof res.id !== 'number') return;
        const job = this.pending.get(res.id);
        if (!job) return;
        this.pending.delete(res.id);
        clearTimeout(job.timer);
        if (res.ok) {
          this.jobsCompleted += 1;
          this.workerHits += 1;
          this.lastDurationMs = res.durationMs;
          job.resolve(res.result);
        } else if (res.cancelled) {
          // Superseded queued task: do not count as completed work or error telemetry
          job.reject(new OrderflowCancelledError(res.error || 'Superseded by newer request'));
        } else {
          this.jobsCompleted += 1;
          this.workerHits += 1;
          this.lastDurationMs = res.durationMs;
          job.reject(new Error(res.error));
        }
      };
      w.onerror = () => {
        this.handleWorkerCrash('Orderflow compute worker crashed; falling back to sync.');
      };
      this.worker = w;
      return w;
    } catch {
      this.workerBroken = true;
      return null;
    }
  }

  private terminateWorker(): void {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore
      }
      this.worker = null;
    }
  }

  private handleWorkerCrash(_reason: string): void {
    this.workerBroken = true;
    this.terminateWorker();
    const queued = Array.from(this.pending.values());
    this.pending.clear();
    for (const job of queued) {
      clearTimeout(job.timer);
      job.runFallback();
    }
  }

  private dispatch<T>(
    op: OrderflowWorkerRequest['op'],
    payload: unknown,
    syncFallback: () => T,
    timeoutMs = 8_000,
    laneKey?: string,
  ): Promise<T> {
    const runSync = (): T => {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const out = syncFallback();
      this.jobsCompleted += 1;
      this.fallbackHits += 1;
      this.lastDurationMs = Number(
        ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(2),
      );
      return out;
    };

    const worker = this.ensureWorker();
    if (!worker) {
      try {
        return Promise.resolve(runSync());
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }

    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const executeFallback = () => {
        try {
          resolve(runSync());
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      };

      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        executeFallback();
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        runFallback: executeFallback,
        timer,
      });

      try {
        const trimmedLane = typeof laneKey === 'string' && laneKey.trim().length > 0 ? laneKey.trim() : undefined;
        const msg = trimmedLane
          ? ({ id, op, laneKey: trimmedLane, payload } as OrderflowWorkerRequest)
          : ({ id, op, payload } as OrderflowWorkerRequest);
        worker.postMessage(msg);
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        this.workerBroken = true;
        this.terminateWorker();
        executeFallback();
      }
    });
  }

  public scanFootprintImbalances(
    params: {
      candles: readonly WorkerFootprintCandleInput[];
      imbalanceRatioPct: number;
      minImbalanceVolume: number;
      stackedMinCount: number;
    },
    laneKey?: string,
  ): Promise<WorkerFootprintScanResult> {
    return this.dispatch(
      'scanFootprintImbalances',
      params,
      () => scanFootprintImbalancesKernel(params),
      8_000,
      laneKey,
    );
  }

  public computeVolumeProfile(
    params: {
      candles: readonly WorkerProfileCandleInput[];
      rowCount?: number;
      valueAreaPct?: number;
    },
    laneKey?: string,
  ): Promise<WorkerVolumeProfileResult> {
    return this.dispatch(
      'computeVolumeProfile',
      params,
      () => computeVolumeProfileKernel(params),
      8_000,
      laneKey,
    );
  }

  public buildRenkoBricks(
    params: {
      candles: readonly WorkerRenkoCandleInput[];
      brickSize: number;
      maxBricks?: number;
    },
    laneKey?: string,
  ): Promise<WorkerRenkoBrick[]> {
    return this.dispatch(
      'buildRenkoBricks',
      params,
      () => buildRenkoBricksKernel(params),
      8_000,
      laneKey,
    );
  }

  public getStats() {
    return {
      workerActive: Boolean(this.worker && !this.workerBroken && !this.disposed),
      jobsCompleted: this.jobsCompleted,
      workerHits: this.workerHits,
      fallbackHits: this.fallbackHits,
      lastDurationMs: this.lastDurationMs,
      pendingJobs: this.pending.size,
    };
  }

  public dispose(): void {
    this.disposed = true;
    this.workerBroken = true;
    this.terminateWorker();
    const queued = Array.from(this.pending.values());
    this.pending.clear();
    for (const job of queued) {
      clearTimeout(job.timer);
      job.reject(new Error('Orderflow worker disposed'));
    }
  }
}

export const orderflowWorkerClient = new OrderflowWorkerClient();
