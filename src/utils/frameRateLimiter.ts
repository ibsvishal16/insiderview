/**
 * EXPERIMENTAL RENDERER FRAME-CAP CONTROLLER (BENCH-003E / OPT-05)
 *
 * Provides an isolated, non-invasive, runtime-configurable rendering frame-rate limiter
 * for the Electron Chromium renderer process.
 *
 * KEY INVARIANTS:
 * 1. DISABLED BY DEFAULT: Production behavior is 100% untouched until explicitly activated.
 * 2. DATA INGESTION PRESERVATION: Does NOT throttle, drop, or delay WebSocket, IPC, or SQLite ingestion.
 * 3. ORDERBOOK CORRECTNESS: OrderBook calculations, sequencing, and state remain byte-for-byte intact.
 * 4. CANDLE AGGREGATION: In-memory and SQLite OHLC aggregation remain strictly preserved.
 * 5. NO TIMERS OR SPINLOCKS: Uses native requestAnimationFrame chaining, avoiding timer drift or CPU overhead.
 * 6. ZERO ACCUMULATED BURST: On high-refresh displays (e.g. 120 Hz), skips intermediate vsync ticks
 *    to dispatch at ~60 FPS (~16.67ms intervals), reducing GPU/compositor and canvas redraw cycles by 50%.
 * 7. OBSERVABILITY: Exposes real-time metrics (mean FPS, 1% low FPS, event-to-render latency p50/p95/p99,
 *    ticks gated vs dispatched, and coalesced frames).
 */

export interface FrameLimiterMetrics {
  enabled: boolean;
  targetFps: number;
  totalFramesDispatched: number;
  totalNativeTicks: number;
  totalGatedTicks: number;
  totalCallbacksExecuted: number;
  meanFps: number;
  fps1PctLow: number;
  frameTimeMeanMs: number;
  frameTimeP95Ms: number;
  frameTimeP99Ms: number;
  recentFrameDeltas: number[];
  eventLatencyMeanMs: number;
  eventLatencyP95Ms: number;
  eventLatencyP99Ms: number;
  eventsReceivedCount: number;
  eventsRenderedCount: number;
}

type FrameCallback = (time: DOMHighResTimeStamp) => void;

class RendererFrameCapController {
  private enabled: boolean = false;
  private targetFps: number = 60;
  private minIntervalMs: number = 1000 / 60 - 0.7; // ~15.96ms for 60 FPS

  private originalRaf: ((callback: FrameRequestCallback) => number) | null = null;
  private originalCaf: ((handle: number) => void) | null = null;

  private nextCallbackId: number = 1;
  private activeCallbacks: Map<number, FrameCallback> = new Map();
  private pendingNativeRafId: number | null = null;
  private lastDispatchedTimestamp: number = -1;

  // Telemetry counters
  private totalFramesDispatched: number = 0;
  private totalNativeTicks: number = 0;
  private totalGatedTicks: number = 0;
  private totalCallbacksExecuted: number = 0;
  private frameDeltas: number[] = [];

  // Latency tracking
  private pendingEventTimestamps: number[] = [];
  private eventLatencies: number[] = [];
  private eventsReceivedCount: number = 0;
  private eventsRenderedCount: number = 0;

  constructor() {
    this.boundNativeTick = this.boundNativeTick.bind(this);
    this.handleRequestAnimationFrame = this.handleRequestAnimationFrame.bind(this);
    this.handleCancelAnimationFrame = this.handleCancelAnimationFrame.bind(this);
  }

  /**
   * Initializes the controller and attaches global control hooks to `window`.
   * Does NOT enable the frame cap by default.
   */
  public init(): void {
    if (typeof window === 'undefined') return;

    this.install(window);

    // Expose control & telemetry hooks on window for CDP / diagnostics / runtime
    (window as any).__rendererFrameCap = this;
    (window as any).__setRendererFrameCap = (enabledOrFps: boolean | number) => {
      if (typeof enabledOrFps === 'number') {
        this.setEnabled(true, enabledOrFps);
      } else {
        this.setEnabled(Boolean(enabledOrFps));
      }
      return this.getMetrics();
    };
    (window as any).__getRendererFrameCapMetrics = () => this.getMetrics();
    (window as any).__resetRendererFrameCapMetrics = () => this.resetMetrics();
  }

  public install(win: Window = window): void {
    if (typeof win === 'undefined' || typeof win.requestAnimationFrame !== 'function') return;

    if (!this.originalRaf) {
      this.originalRaf = win.requestAnimationFrame.bind(win);
      this.originalCaf = win.cancelAnimationFrame.bind(win);
    }

    win.requestAnimationFrame = this.handleRequestAnimationFrame;
    win.cancelAnimationFrame = this.handleCancelAnimationFrame;
  }

  public uninstall(win: Window = window): void {
    if (typeof win === 'undefined') return;
    if (this.originalRaf) {
      win.requestAnimationFrame = this.originalRaf;
      win.cancelAnimationFrame = this.originalCaf!;
      this.originalRaf = null;
      this.originalCaf = null;
    }
  }

  /**
   * Enables or disables the frame rate cap.
   * When disabled, callbacks run directly on native requestAnimationFrame without gating.
   */
  public setEnabled(enabled: boolean, targetFps: number = 60): void {
    this.enabled = enabled;
    if (enabled) {
      this.targetFps = Math.max(10, Math.min(240, targetFps));
      this.minIntervalMs = 1000 / this.targetFps - 0.7;
    } else {
      // When disabling, flush any pending callbacks immediately so zero updates are dropped
      if (this.pendingNativeRafId !== null && this.originalCaf) {
        this.originalCaf(this.pendingNativeRafId);
        this.pendingNativeRafId = null;
      }
      this.flushPendingCallbacks();
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getTargetFps(): number {
    return this.targetFps;
  }

  /**
   * Record that a high-frequency live market event was received.
   */
  public recordEventReceived(_eventType: 'candle' | 'orderbook' | 'ticker'): void {
    this.eventsReceivedCount++;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.pendingEventTimestamps.push(now);
    if (this.pendingEventTimestamps.length > 200) {
      this.pendingEventTimestamps.shift();
    }
  }

  /**
   * Reset all telemetry counters for a fresh diagnostic slice.
   */
  public resetMetrics(): void {
    this.totalFramesDispatched = 0;
    this.totalNativeTicks = 0;
    this.totalGatedTicks = 0;
    this.totalCallbacksExecuted = 0;
    this.frameDeltas = [];
    this.eventLatencies = [];
    this.pendingEventTimestamps = [];
    this.eventsReceivedCount = 0;
    this.eventsRenderedCount = 0;
    this.lastDispatchedTimestamp = -1;
  }

  /**
   * Retrieves comprehensive frame rate, percentile, and latency statistics.
   */
  public getMetrics(): FrameLimiterMetrics {
    const deltas = [...this.frameDeltas];
    let meanFps = 0;
    let fps1PctLow = 0;
    let ftMean = 0;
    let ftP95 = 0;
    let ftP99 = 0;

    if (deltas.length > 0) {
      const sortedDeltas = [...deltas].sort((a, b) => a - b);
      const sumDeltas = sortedDeltas.reduce((acc, v) => acc + v, 0);
      ftMean = sumDeltas / sortedDeltas.length;
      meanFps = ftMean > 0 ? Number((1000 / ftMean).toFixed(2)) : 0;

      ftP95 = sortedDeltas[Math.min(sortedDeltas.length - 1, Math.floor(sortedDeltas.length * 0.95))];
      ftP99 = sortedDeltas[Math.min(sortedDeltas.length - 1, Math.floor(sortedDeltas.length * 0.99))];

      // 1% low FPS represents the worst 1% of frames (99th percentile frame time)
      fps1PctLow = ftP99 > 0 ? Number((1000 / ftP99).toFixed(2)) : meanFps;
    }

    const latencies = [...this.eventLatencies].sort((a, b) => a - b);
    let latMean = 0;
    let latP95 = 0;
    let latP99 = 0;
    if (latencies.length > 0) {
      latMean = Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2));
      latP95 = Number(latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))].toFixed(2));
      latP99 = Number(latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.99))].toFixed(2));
    }

    return {
      enabled: this.enabled,
      targetFps: this.targetFps,
      totalFramesDispatched: this.totalFramesDispatched,
      totalNativeTicks: this.totalNativeTicks,
      totalGatedTicks: this.totalGatedTicks,
      totalCallbacksExecuted: this.totalCallbacksExecuted,
      meanFps,
      fps1PctLow,
      frameTimeMeanMs: Number(ftMean.toFixed(2)),
      frameTimeP95Ms: Number(ftP95.toFixed(2)),
      frameTimeP99Ms: Number(ftP99.toFixed(2)),
      recentFrameDeltas: deltas.slice(-30),
      eventLatencyMeanMs: latMean,
      eventLatencyP95Ms: latP95,
      eventLatencyP99Ms: latP99,
      eventsReceivedCount: this.eventsReceivedCount,
      eventsRenderedCount: this.eventsRenderedCount,
    };
  }

  // --- Internal rAF Interception Mechanism ---

  private handleRequestAnimationFrame(callback: FrameRequestCallback): number {
    if (!this.enabled || !this.originalRaf) {
      return this.originalRaf ? this.originalRaf(callback) : 0;
    }

    const id = this.nextCallbackId++;
    this.activeCallbacks.set(id, callback);

    if (this.pendingNativeRafId === null && this.originalRaf) {
      this.pendingNativeRafId = this.originalRaf(this.boundNativeTick);
    }

    return id;
  }

  private handleCancelAnimationFrame(handle: number): void {
    if (!this.enabled || !this.originalCaf) {
      if (this.originalCaf) this.originalCaf(handle);
      return;
    }

    this.activeCallbacks.delete(handle);
  }

  private boundNativeTick(timestamp: DOMHighResTimeStamp): void {
    this.pendingNativeRafId = null;
    this.totalNativeTicks++;

    if (!this.enabled) {
      this.flushPendingCallbacks(timestamp);
      return;
    }

    if (this.activeCallbacks.size === 0) {
      return;
    }

    const elapsed = this.lastDispatchedTimestamp < 0 ? this.minIntervalMs : timestamp - this.lastDispatchedTimestamp;

    if (elapsed >= this.minIntervalMs) {
      // Target frame time reached: dispatch callbacks!
      if (this.lastDispatchedTimestamp > 0) {
        this.frameDeltas.push(elapsed);
        if (this.frameDeltas.length > 500) {
          this.frameDeltas.shift();
        }
      }
      this.lastDispatchedTimestamp = timestamp;

      // Drain event latency queue
      if (this.pendingEventTimestamps.length > 0) {
        const now = typeof performance !== 'undefined' ? performance.now() : timestamp;
        for (const evT of this.pendingEventTimestamps) {
          const lat = Math.max(0, now - evT);
          this.eventLatencies.push(lat);
          this.eventsRenderedCount++;
        }
        this.pendingEventTimestamps = [];
        if (this.eventLatencies.length > 500) {
          this.eventLatencies = this.eventLatencies.slice(-500);
        }
      }

      // Execute queued callbacks
      const callbacks = Array.from(this.activeCallbacks.values());
      this.activeCallbacks.clear();
      this.totalFramesDispatched++;
      this.totalCallbacksExecuted += callbacks.length;

      for (let i = 0; i < callbacks.length; i++) {
        try {
          callbacks[i](timestamp);
        } catch (err: unknown) {
          if (err instanceof Error && err.message === 'Object is disposed') {
            continue;
          }
          console.error('[FrameRateLimiter] Error in frame callback:', err);
        }
      }

      // If callbacks queued new requests (e.g. animation loop), schedule next native tick
      if (this.activeCallbacks.size > 0 && this.pendingNativeRafId === null && this.originalRaf) {
        this.pendingNativeRafId = this.originalRaf(this.boundNativeTick);
      }
    } else {
      // Too soon for target FPS: gate this tick and defer to the next vsync tick
      this.totalGatedTicks++;
      if (this.originalRaf) {
        this.pendingNativeRafId = this.originalRaf(this.boundNativeTick);
      }
    }
  }

  private flushPendingCallbacks(timestamp?: DOMHighResTimeStamp): void {
    if (this.activeCallbacks.size === 0) return;
    const now = timestamp || (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const callbacks = Array.from(this.activeCallbacks.values());
    this.activeCallbacks.clear();
    for (const cb of callbacks) {
      try {
        cb(now);
      } catch (err: unknown) {
        if (err instanceof Error && err.message === 'Object is disposed') {
          continue;
        }
        console.error('[FrameRateLimiter] Error in flushed callback:', err);
      }
    }
  }
}

export const rendererFrameCapController = new RendererFrameCapController();
export const initRendererFrameCap = (): void => {
  rendererFrameCapController.init();
};
