/**
 * Institutional Runtime Health Watchdog & Background Compute Coordinator (`RuntimeHealthWatchdog`).
 *
 * Provides ATAS-grade process resilience inside Electron Main:
 *  1. Event-loop lag monitoring (`monitorEventLoopDelay` p50 / p95 / p99 / max ms)
 *  2. Main & Renderer RSS/Heap memory-pressure monitoring with cooldown-gated soft mitigation
 *  3. Isolated `worker_threads` compute worker management with bounded auto-respawn and safe inline fallback
 *  4. Sustained renderer `unresponsive` freeze detection & structured telemetry
 */

import fs from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay, IntervalHistogram } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import {
  ComputeWorkerRequest,
  ComputeWorkerResponse,
  executeComputeTask,
} from './workers/compute-worker';

export interface ProcessMetricSample {
  type: string;
  memory?: {
    workingSetSize?: number; // KB in Electron app.getAppMetrics()
  };
}

export interface RuntimeHealthSnapshot {
  startedAtMs: number;
  uptimeSec: number;
  eventLoopLagP50Ms: number;
  eventLoopLagP95Ms: number;
  eventLoopLagP99Ms: number;
  eventLoopLagMaxMs: number;
  mainRssMb: number;
  mainHeapUsedMb: number;
  rendererRssMb: number;
  memoryPressureState: 'NORMAL' | 'ELEVATED' | 'CRITICAL';
  memoryMitigationsTriggered: number;
  lastMitigationAtMs: number | null;
  workerState: 'DISABLED' | 'ONLINE' | 'RESTARTING' | 'FALLBACK_INLINE';
  workerRestarts: number;
  workerTasksCompleted: number;
  unresponsiveCount: number;
  isRendererUnresponsive: boolean;
  lastCheckedAtMs: number;
}

export interface RuntimeHealthWatchdogOptions {
  workerScriptPath?: string;
  enableWorker?: boolean;
  lazySpawnWorker?: boolean;
  sampleIntervalMs?: number;
  mainRssWarnMb?: number;
  rendererRssWarnMb?: number;
  mitigationCooldownMs?: number;
  getAppMetrics?: () => ProcessMetricSample[];
  onMemoryPressure?: (snapshot: RuntimeHealthSnapshot) => Promise<void> | void;
  onLog?: (event: string, message: string, level: 'INFO' | 'WARN' | 'ERROR', meta?: Record<string, unknown>) => void;
}

interface PendingWorkerJob {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class RuntimeHealthWatchdog {
  private readonly workerScriptPath: string;
  private readonly enableWorker: boolean;
  private readonly lazySpawnWorker: boolean;
  private readonly sampleIntervalMs: number;
  private readonly mainRssWarnMb: number;
  private readonly rendererRssWarnMb: number;
  private readonly mitigationCooldownMs: number;
  private readonly getAppMetrics?: () => ProcessMetricSample[];
  private readonly onMemoryPressure?: (snapshot: RuntimeHealthSnapshot) => Promise<void> | void;
  private readonly onLog?: RuntimeHealthWatchdogOptions['onLog'];

  private startedAtMs = Date.now();
  private started = false;
  private stopped = false;
  private histogram: IntervalHistogram | null = null;
  private sampleTimer: NodeJS.Timeout | null = null;
  private respawnTimer: NodeJS.Timeout | null = null;

  private worker: Worker | null = null;
  private workerState: RuntimeHealthSnapshot['workerState'] = 'DISABLED';
  private workerRestarts = 0;
  private lastWorkerSpawnAtMs = 0;
  private workerTasksCompleted = 0;
  private nextJobId = 1;
  private readonly pendingJobs = new Map<number, PendingWorkerJob>();

  private memoryMitigationsTriggered = 0;
  private lastMitigationAtMs: number | null = null;
  private unresponsiveCount = 0;
  private isRendererUnresponsive = false;
  private lastSampledLag = { p50: 0, p95: 0, p99: 0, max: 0 };
  private lastSnapshot: RuntimeHealthSnapshot;

  constructor(options: RuntimeHealthWatchdogOptions = {}) {
    const rawWorkerPath =
      options.workerScriptPath ?? path.join(__dirname, 'workers', 'compute-worker.js');
    // Unpacked Electron ASAR safety: worker_threads cannot execute files directly inside `app.asar` on Windows
    const unpackedCandidate = rawWorkerPath.includes('app.asar') && !rawWorkerPath.includes('app.asar.unpacked')
      ? rawWorkerPath.replace('app.asar', 'app.asar.unpacked')
      : rawWorkerPath;
    this.workerScriptPath =
      unpackedCandidate !== rawWorkerPath && fs.existsSync(unpackedCandidate)
        ? unpackedCandidate
        : rawWorkerPath;
    this.enableWorker = options.enableWorker ?? true;
    this.lazySpawnWorker = options.lazySpawnWorker ?? false;
    this.sampleIntervalMs = Math.max(1_000, options.sampleIntervalMs ?? 5_000);
    this.mainRssWarnMb = Math.max(256, options.mainRssWarnMb ?? 1_024);
    this.rendererRssWarnMb = Math.max(256, options.rendererRssWarnMb ?? 1_400);
    this.mitigationCooldownMs = Math.max(5_000, options.mitigationCooldownMs ?? 60_000);
    this.getAppMetrics = options.getAppMetrics;
    this.onMemoryPressure = options.onMemoryPressure;
    this.onLog = options.onLog;

    this.lastSnapshot = this.buildSnapshot(Date.now());
  }

  public start(): void {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    this.startedAtMs = Date.now();

    try {
      this.histogram = monitorEventLoopDelay({ resolution: 20 });
      this.histogram.enable();
    } catch {
      this.histogram = null;
    }

    if (this.enableWorker && !this.lazySpawnWorker) {
      this.spawnWorker();
    } else if (this.enableWorker) {
      this.workerState = 'DISABLED';
    } else {
      this.workerState = 'DISABLED';
    }

    this.sampleNow();
    this.sampleTimer = setInterval(() => {
      this.sampleNow();
    }, this.sampleIntervalMs);
    if (typeof (this.sampleTimer as { unref?: () => void }).unref === 'function') {
      (this.sampleTimer as { unref: () => void }).unref();
    }
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.started = false;
    if (this.sampleTimer) {
      clearInterval(this.sampleTimer);
      this.sampleTimer = null;
    }
    if (this.respawnTimer) {
      clearTimeout(this.respawnTimer);
      this.respawnTimer = null;
    }
    if (this.histogram) {
      try {
        this.histogram.disable();
      } catch {
        // Non-fatal
      }
      this.histogram = null;
    }
    this.rejectAllPendingJobs(new Error('Watchdog stopped'));
    if (this.worker) {
      const w = this.worker;
      this.worker = null;
      this.workerState = 'DISABLED';
      try {
        await w.terminate();
      } catch {
        // Non-fatal
      }
    }
  }

  public recordWindowUnresponsive(): void {
    this.unresponsiveCount += 1;
    this.isRendererUnresponsive = true;
    this.lastSnapshot = this.buildSnapshot(Date.now());
    this.onLog?.(
      'watchdog_window_unresponsive',
      `Renderer window unresponsive (count=${this.unresponsiveCount}, mainRss=${this.lastSnapshot.mainRssMb}MB, rendererRss=${this.lastSnapshot.rendererRssMb}MB, lagP95=${this.lastSnapshot.eventLoopLagP95Ms}ms)`,
      'WARN',
      this.lastSnapshot as unknown as Record<string, unknown>,
    );
  }

  public recordWindowResponsive(): void {
    if (!this.isRendererUnresponsive) return;
    this.isRendererUnresponsive = false;
    this.lastSnapshot = this.buildSnapshot(Date.now());
    this.onLog?.('watchdog_window_responsive', 'Renderer window recovered responsiveness', 'INFO');
  }

  public getSnapshot(): RuntimeHealthSnapshot {
    this.lastSnapshot = this.buildSnapshot(Date.now());
    return { ...this.lastSnapshot };
  }

  /**
   * Executes a CPU-intensive compute task on the isolated `worker_threads` worker,
   * automatically falling back to safe inline execution when the worker is unavailable or restarting.
   */
  public async runOffThreadTask<T = unknown>(
    type: ComputeWorkerRequest['type'],
    payload?: Record<string, unknown>,
    timeoutMs = 5_000,
  ): Promise<T> {
    if (
      this.enableWorker &&
      this.lazySpawnWorker &&
      !this.stopped &&
      !this.worker &&
      this.workerState === 'DISABLED'
    ) {
      this.spawnWorker();
    }
    if (!this.worker || this.workerState !== 'ONLINE') {
      const result = executeComputeTask(type, payload) as T;
      this.workerTasksCompleted += 1;
      return result;
    }

    const id = this.nextJobId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingJobs.delete(id);
        reject(new Error(`Compute worker task '${type}' timed out after ${timeoutMs}ms`));
      }, Math.max(250, timeoutMs));
      if (typeof (timer as { unref?: () => void }).unref === 'function') {
        (timer as { unref: () => void }).unref();
      }
      this.pendingJobs.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
        timer,
      });

      const req: ComputeWorkerRequest = { id, type, payload };
      try {
        this.worker?.postMessage(req);
      } catch (err) {
        clearTimeout(timer);
        this.pendingJobs.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public sampleNow(): RuntimeHealthSnapshot {
    const now = Date.now();
    const snap = this.buildSnapshot(now);
    this.lastSnapshot = snap;

    // Reset histogram window after sampling so p95 reflects recent responsiveness
    if (this.histogram) {
      try {
        this.histogram.reset();
      } catch {
        // Non-fatal
      }
    }

    if (
      snap.memoryPressureState === 'CRITICAL' &&
      this.onMemoryPressure &&
      (this.lastMitigationAtMs === null || now - this.lastMitigationAtMs >= this.mitigationCooldownMs)
    ) {
      this.lastMitigationAtMs = now;
      this.memoryMitigationsTriggered += 1;
      snap.memoryMitigationsTriggered = this.memoryMitigationsTriggered;
      snap.lastMitigationAtMs = this.lastMitigationAtMs;
      this.lastSnapshot = snap;
      this.onLog?.(
        'watchdog_memory_mitigation',
        `Soft memory mitigation triggered (mainRss=${snap.mainRssMb}MB, rendererRss=${snap.rendererRssMb}MB)`,
        'WARN',
        snap as unknown as Record<string, unknown>,
      );
      void Promise.resolve(this.onMemoryPressure(snap)).catch(() => {});
    }

    return snap;
  }

  private buildSnapshot(now: number): RuntimeHealthSnapshot {
    const mem = process.memoryUsage();
    const mainRssMb = Math.round((mem.rss / (1024 * 1024)) * 10) / 10;
    const mainHeapUsedMb = Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10;

    let rendererRssMb = 0;
    if (this.getAppMetrics) {
      try {
        const metrics = this.getAppMetrics();
        for (const proc of metrics) {
          if (proc.type === 'Tab' || proc.type === 'Renderer') {
            rendererRssMb += Number(proc.memory?.workingSetSize ?? 0) / 1024;
          }
        }
        rendererRssMb = Math.round(rendererRssMb * 10) / 10;
      } catch {
        rendererRssMb = 0;
      }
    }

    const nsToMs = (ns: number): number =>
      Number.isFinite(ns) && ns > 0 ? Math.round((ns / 1e6) * 100) / 100 : 0;

    let p50 = this.lastSampledLag.p50;
    let p95 = this.lastSampledLag.p95;
    let p99 = this.lastSampledLag.p99;
    let maxLag = this.lastSampledLag.max;
    if (this.histogram && this.histogram.count > 0) {
      p50 = nsToMs(this.histogram.percentile(50));
      p95 = nsToMs(this.histogram.percentile(95));
      p99 = nsToMs(this.histogram.percentile(99));
      maxLag = nsToMs(this.histogram.max);
      this.lastSampledLag = { p50, p95, p99, max: maxLag };
    }

    let memoryPressureState: RuntimeHealthSnapshot['memoryPressureState'] = 'NORMAL';
    if (mainRssMb >= this.mainRssWarnMb || rendererRssMb >= this.rendererRssWarnMb) {
      memoryPressureState = 'CRITICAL';
    } else if (
      mainRssMb >= this.mainRssWarnMb * 0.78 ||
      rendererRssMb >= this.rendererRssWarnMb * 0.78
    ) {
      memoryPressureState = 'ELEVATED';
    }

    return {
      startedAtMs: this.startedAtMs,
      uptimeSec: Math.max(0, Math.round((now - this.startedAtMs) / 1000)),
      eventLoopLagP50Ms: p50,
      eventLoopLagP95Ms: p95,
      eventLoopLagP99Ms: p99,
      eventLoopLagMaxMs: maxLag,
      mainRssMb,
      mainHeapUsedMb,
      rendererRssMb,
      memoryPressureState,
      memoryMitigationsTriggered: this.memoryMitigationsTriggered,
      lastMitigationAtMs: this.lastMitigationAtMs,
      workerState: this.workerState,
      workerRestarts: this.workerRestarts,
      workerTasksCompleted: this.workerTasksCompleted,
      unresponsiveCount: this.unresponsiveCount,
      isRendererUnresponsive: this.isRendererUnresponsive,
      lastCheckedAtMs: now,
    };
  }

  private spawnWorker(): void {
    if (this.stopped) return;
    if (!fs.existsSync(this.workerScriptPath)) {
      this.workerState = 'FALLBACK_INLINE';
      return;
    }

    try {
      if (this.worker) {
        const old = this.worker;
        this.worker = null;
        void old.terminate().catch(() => {});
      }
      const worker = new Worker(this.workerScriptPath);
      if (typeof (worker as { unref?: () => void }).unref === 'function') {
        (worker as { unref: () => void }).unref();
      }
      this.worker = worker;
      this.workerState = 'ONLINE';
      this.lastWorkerSpawnAtMs = Date.now();

      worker.on('message', (resp: ComputeWorkerResponse) => {
        const pending = this.pendingJobs.get(resp.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pendingJobs.delete(resp.id);
        if (resp.ok) {
          this.workerTasksCompleted += 1;
          pending.resolve(resp.result);
        } else {
          pending.reject(new Error(resp.error || 'Compute worker task failed'));
        }
      });

      worker.on('error', (err) => {
        this.onLog?.('watchdog_worker_error', `Compute worker error: ${err.message}`, 'WARN');
      });

      worker.on('exit', (code) => {
        if (this.worker !== worker) {
          return;
        }
        this.worker = null;
        this.rejectAllPendingJobs(new Error(`Compute worker exited with code ${code}`));
        if (this.stopped) {
          this.workerState = 'DISABLED';
          return;
        }
        // Reset restart streak if worker ran healthy for >= 5 minutes before exiting
        if (this.lastWorkerSpawnAtMs > 0 && Date.now() - this.lastWorkerSpawnAtMs >= 5 * 60_000) {
          this.workerRestarts = 0;
        }
        this.workerRestarts += 1;
        if (this.workerRestarts <= 5) {
          this.workerState = 'RESTARTING';
          const delayMs = Math.min(15_000, 500 * Math.pow(2, this.workerRestarts - 1));
          this.onLog?.(
            'watchdog_worker_restart',
            `Compute worker exited (code=${code}); scheduling respawn #${this.workerRestarts} in ${delayMs}ms`,
            'WARN',
          );
          this.respawnTimer = setTimeout(() => {
            this.respawnTimer = null;
            this.spawnWorker();
          }, delayMs);
          if (typeof (this.respawnTimer as { unref?: () => void }).unref === 'function') {
            (this.respawnTimer as { unref: () => void }).unref();
          }
        } else {
          this.workerState = 'FALLBACK_INLINE';
          this.onLog?.(
            'watchdog_worker_fallback',
            'Compute worker exceeded max restarts; switching to safe inline fallback',
            'ERROR',
          );
        }
      });
    } catch (err) {
      this.workerState = 'FALLBACK_INLINE';
      this.onLog?.(
        'watchdog_worker_spawn_failed',
        `Compute worker failed to spawn; using inline fallback: ${String(err)}`,
        'WARN',
      );
    }
  }

  private rejectAllPendingJobs(err: Error): void {
    for (const [id, pending] of this.pendingJobs.entries()) {
      clearTimeout(pending.timer);
      pending.reject(err);
      this.pendingJobs.delete(id);
    }
  }
}
