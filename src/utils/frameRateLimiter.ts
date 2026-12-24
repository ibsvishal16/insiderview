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

import { orderBookFormatCache } from './orderBookFormatCache';

export type FramePacingPolicy = 'native' | '120fps' | '90fps' | '60fps' | '30fps' | 'adaptive';
export type HardwarePerformanceProfile = 'low-resource' | 'balanced' | 'high-performance';

export interface HardwareProfileBudgets {
  profile: HardwarePerformanceProfile;
  initialCandleLimit: number;
  secondarySlotLimit: number;
  maxActiveCandles: number;
  maxCachedSeries: number;
  overlayMaxBars: number;
  overlayRedrawIntervalMs: number;
  maxConcurrentCharts: number;
  prefetchThresholdBars: number;
}

const PROFILE_BUDGETS: Record<HardwarePerformanceProfile, HardwareProfileBudgets> = {
  'low-resource': {
    profile: 'low-resource',
    initialCandleLimit: 250,
    secondarySlotLimit: 120,
    maxActiveCandles: 8000,
    maxCachedSeries: 8,
    overlayMaxBars: 120,
    overlayRedrawIntervalMs: 33.3,
    maxConcurrentCharts: 2,
    prefetchThresholdBars: 30,
  },
  balanced: {
    profile: 'balanced',
    initialCandleLimit: 350,
    secondarySlotLimit: 150,
    maxActiveCandles: 20000,
    maxCachedSeries: 16,
    overlayMaxBars: 250,
    overlayRedrawIntervalMs: 16.7,
    maxConcurrentCharts: 4,
    prefetchThresholdBars: 60,
  },
  'high-performance': {
    profile: 'high-performance',
    initialCandleLimit: 500,
    secondarySlotLimit: 250,
    maxActiveCandles: 35000,
    maxCachedSeries: 24,
    overlayMaxBars: 450,
    overlayRedrawIntervalMs: 0,
    maxConcurrentCharts: 4,
    prefetchThresholdBars: 80,
  },
};

export interface FrameLimiterMetrics {
  enabled: boolean;
  policy: FramePacingPolicy;
  hardwareProfile: HardwarePerformanceProfile;
  targetFps: number;
  interactionActive: boolean;
  duplicateRedrawsAvoided: number;
  activePanelsCount: number;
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
  private policy: FramePacingPolicy = 'native';
  private targetFps: number = 60;
  private minIntervalMs: number = 1000 / 60 - 0.7; // ~15.96ms for 60 FPS
  private interactionActive: boolean = false;
  private hardwareProfile: HardwarePerformanceProfile = 'balanced';

  private originalRaf: ((callback: FrameRequestCallback) => number) | null = null;
  private originalCaf: ((handle: number) => void) | null = null;

  private nextCallbackId: number = 1;
  private activeCallbacks: Map<number, FrameCallback> = new Map();
  private namedChannelCallbacks: Map<string, { id: number; cb: FrameCallback }> = new Map();
  private chartPanels: Map<string, { isActive: boolean; lastRenderTime: number }> = new Map();
  private pendingNativeRafId: number | null = null;
  private lastDispatchedTimestamp: number = -1;

  // Telemetry counters
  private totalFramesDispatched: number = 0;
  private totalNativeTicks: number = 0;
  private totalGatedTicks: number = 0;
  private totalCallbacksExecuted: number = 0;
  private duplicateRedrawsAvoided: number = 0;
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
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      this.originalRaf = window.requestAnimationFrame.bind(window);
      this.originalCaf = window.cancelAnimationFrame.bind(window);
    }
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
    (window as any).__setRendererFramePolicy = (policy: FramePacingPolicy, customFps?: number) => {
      this.setPolicy(policy, customFps);
      return this.getMetrics();
    };
    (window as any).__setInteractionActive = (active: boolean) => {
      this.setInteractionActive(active);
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

  public cleanup(): void {
    if (this.pendingNativeRafId !== null && this.originalCaf) {
      this.originalCaf(this.pendingNativeRafId);
      this.pendingNativeRafId = null;
    }
    this.activeCallbacks.clear();
    this.namedChannelCallbacks.clear();
    this.chartPanels.clear();
    this.uninstall();
    this.resetMetrics();
    this.enabled = false;
    this.policy = 'native';
  }

  /**
   * Sets the adaptive frame pacing policy.
   * - 'native': Dispatches at full native refresh rate (e.g. 120/144 Hz) with duplicate-redraw elimination.
   * - '120fps': Caps at 120 FPS (~8.33ms).
   * - '90fps': Caps at 90 FPS (~11.1ms).
   * - '60fps': Caps at 60 FPS (~16.67ms).
   * - '30fps': Caps low-resource machines at 30 FPS (~33.3ms).
   * - 'adaptive': Selects policy dynamically based on screen refresh and hardware.
   */
  public setPolicy(policy: FramePacingPolicy, customFps?: number): void {
    this.policy = policy;
    if (policy === 'native') {
      this.enabled = true;
      this.targetFps = 120;
      this.minIntervalMs = 0; // zero gating on native ticks
    } else if (policy === '120fps') {
      this.setEnabled(true, 120);
    } else if (policy === '90fps') {
      this.setEnabled(true, 90);
    } else if (policy === '60fps') {
      this.setEnabled(true, 60);
    } else if (policy === '30fps') {
      this.setEnabled(true, 30);
    } else if (policy === 'adaptive') {
      const fps = customFps && customFps > 0 ? customFps : 120;
      this.setEnabled(true, fps);
    }
  }

  public getPolicy(): FramePacingPolicy {
    return this.policy;
  }

  /**
   * Interactive bypass for user gestures (pan, zoom, drag).
   * When active, callbacks dispatch immediately on the very next native vsync tick with 0 gating.
   */
  public setInteractionActive(active: boolean): void {
    this.interactionActive = active;
  }

  public isInteractionActive(): boolean {
    return this.interactionActive;
  }

  /**
   * Multi-chart coordination: tracks panel active / focused state.
   */
  public registerChartPanel(chartId: string, isActive: boolean): void {
    const existing = this.chartPanels.get(chartId);
    this.chartPanels.set(chartId, {
      isActive,
      lastRenderTime: existing ? existing.lastRenderTime : 0,
    });
  }

  public unregisterChartPanel(chartId: string): void {
    this.chartPanels.delete(chartId);
    const prefix = `chart-${chartId}-`;
    for (const [channelId, entry] of this.namedChannelCallbacks.entries()) {
      if (channelId.startsWith(prefix)) {
        this.handleCancelAnimationFrame(entry.id);
        this.namedChannelCallbacks.delete(channelId);
      }
    }
  }

  public isChartPanelActive(chartId: string): boolean {
    const panel = this.chartPanels.get(chartId);
    return panel ? panel.isActive : true;
  }

  /**
   * Sets the active hardware performance profile and synchronizes dependent caches.
   */
  public setHardwareProfile(profile: HardwarePerformanceProfile): void {
    this.hardwareProfile = profile;
    if (profile === 'low-resource') {
      this.setPolicy('60fps');
      orderBookFormatCache.setCapacity(512, 2048);
    } else if (profile === 'balanced') {
      this.setPolicy('adaptive');
      orderBookFormatCache.setCapacity(1024, 4096);
    } else if (profile === 'high-performance') {
      this.setPolicy('native');
      orderBookFormatCache.setCapacity(2048, 8192);
    }
  }

  public getHardwareProfile(): HardwarePerformanceProfile {
    return this.hardwareProfile;
  }

  /**
   * Returns concrete rendering, data-window, and overlay budgets for the active
   * (or specified) hardware performance profile.
   */
  public getProfileBudgets(profile: HardwarePerformanceProfile = this.hardwareProfile): Readonly<HardwareProfileBudgets> {
    return PROFILE_BUDGETS[profile] ?? PROFILE_BUDGETS.balanced;
  }

  /**
   * Automatically detects the host machine's hardware capability using measured resources.
   */
  public detectOptimalProfile(): HardwarePerformanceProfile {
    if (typeof navigator === 'undefined') return 'balanced';

    const cores = navigator.hardwareConcurrency || 4;
    const memGb = (navigator as any).deviceMemory || 8;

    if (cores <= 4 || memGb <= 4) {
      return 'low-resource';
    }
    if (cores >= 8 && memGb >= 8) {
      return 'high-performance';
    }
    return 'balanced';
  }

  /**
   * Schedules a coordinated overlay redraw for a specific chart panel.
   * If the chart panel is inactive under low-resource profile, redraw is throttled to 30 FPS.
   */
  public scheduleChartOverlay(chartId: string, overlayType: string, callback: FrameCallback): number {
    const channelId = `chart-${chartId}-${overlayType}`;
    const isActive = this.isChartPanelActive(chartId);

    if (!isActive && this.hardwareProfile === 'low-resource') {
      const panel = this.chartPanels.get(chartId);
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (panel && now - panel.lastRenderTime < 33.3) {
        this.duplicateRedrawsAvoided++;
        return 0;
      }
      if (panel) panel.lastRenderTime = now;
    }

    return this.scheduleNamedFrame(channelId, callback);
  }

  /**
   * Schedule a named frame callback with duplicate-redraw coalescing.
   * If a callback is already pending for this channel within the same frame, it is coalesced.
   */
  public scheduleNamedFrame(channelId: string, callback: FrameCallback): number {
    const existing = this.namedChannelCallbacks.get(channelId);
    if (existing) {
      this.duplicateRedrawsAvoided++;
      existing.cb = callback;
      return existing.id;
    }

    const channelEntry = { id: 0, cb: callback };
    const id = this.handleRequestAnimationFrame((timestamp) => {
      this.namedChannelCallbacks.delete(channelId);
      channelEntry.cb(timestamp);
    });
    channelEntry.id = id;
    this.namedChannelCallbacks.set(channelId, channelEntry);
    return id;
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
      if (this.policy === 'native') {
        this.policy = targetFps === 120 ? '120fps' : targetFps === 90 ? '90fps' : targetFps === 60 ? '60fps' : 'adaptive';
      }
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
    this.namedChannelCallbacks.clear();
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
      policy: this.policy,
      hardwareProfile: this.hardwareProfile,
      targetFps: this.targetFps,
      interactionActive: this.interactionActive,
      duplicateRedrawsAvoided: this.duplicateRedrawsAvoided,
      activePanelsCount: Array.from(this.chartPanels.values()).filter((p) => p.isActive).length,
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
    const nativeRaf =
      this.originalRaf ??
      (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame.bind(window)
        : null);

    if (!this.enabled || !nativeRaf) {
      return nativeRaf ? nativeRaf(callback) : 0;
    }

    const id = this.nextCallbackId++;
    this.activeCallbacks.set(id, callback);

    if (this.pendingNativeRafId === null && nativeRaf) {
      this.pendingNativeRafId = nativeRaf(this.boundNativeTick);
    }

    return id;
  }

  private handleCancelAnimationFrame(handle: number): void {
    const nativeCaf =
      this.originalCaf ??
      (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function'
        ? window.cancelAnimationFrame.bind(window)
        : null);

    this.activeCallbacks.delete(handle);
    for (const [channelId, entry] of this.namedChannelCallbacks.entries()) {
      if (entry.id === handle) {
        this.namedChannelCallbacks.delete(channelId);
      }
    }

    if (!this.enabled || !nativeCaf) {
      if (nativeCaf) nativeCaf(handle);
      return;
    }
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

    const isInteractive = this.interactionActive;
    const isNativePolicy = this.policy === 'native';
    const elapsed = this.lastDispatchedTimestamp < 0 ? this.minIntervalMs : timestamp - this.lastDispatchedTimestamp;

    if (isInteractive || isNativePolicy || elapsed >= this.minIntervalMs) {
      // Target frame time reached or interaction bypass: dispatch callbacks!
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
