import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { rendererFrameCapController } from '../utils/frameRateLimiter';

describe('RendererFrameCapController (BENCH-003E / OPT-05)', () => {
  let mockRafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  let nextMockRafId = 1;
  let simulatedTime = 1000.0;

  beforeEach(() => {
    rendererFrameCapController.uninstall(window);
    mockRafQueue = [];
    nextMockRafId = 1;
    simulatedTime = 1000.0;

    // Provide mock native requestAnimationFrame
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextMockRafId++;
      mockRafQueue.push({ id, cb });
      return id;
    };

    window.cancelAnimationFrame = (id: number) => {
      mockRafQueue = mockRafQueue.filter((item) => item.id !== id);
    };

    rendererFrameCapController.install(window);
    rendererFrameCapController.resetMetrics();
    rendererFrameCapController.setEnabled(false);
  });

  afterEach(() => {
    rendererFrameCapController.setEnabled(false);
    rendererFrameCapController.uninstall(window);
    vi.restoreAllMocks();
  });

  const stepVsync = (dtMs: number) => {
    simulatedTime += dtMs;
    const currentQueue = [...mockRafQueue];
    mockRafQueue = [];
    for (const item of currentQueue) {
      item.cb(simulatedTime);
    }
  };

  it('is disabled by default and does not gate callbacks', () => {
    expect(rendererFrameCapController.isEnabled()).toBe(false);

    let called = 0;
    window.requestAnimationFrame(() => {
      called++;
    });

    expect(called).toBe(0);
    stepVsync(8.33); // 120 Hz tick
    expect(called).toBe(1);

    const metrics = rendererFrameCapController.getMetrics();
    expect(metrics.enabled).toBe(false);
    expect(metrics.totalGatedTicks).toBe(0);
  });

  it('gates high-frequency vsync ticks when enabled at 60 FPS', () => {
    rendererFrameCapController.setEnabled(true, 60);
    expect(rendererFrameCapController.isEnabled()).toBe(true);
    expect(rendererFrameCapController.getTargetFps()).toBe(60);

    const callLog: number[] = [];

    // Register a self-scheduling animation loop
    const scheduleNext = () => {
      window.requestAnimationFrame((time) => {
        callLog.push(time);
        scheduleNext();
      });
    };
    scheduleNext();

    // Tick 1 (8.33ms after start) -> Should dispatch (initial frame)
    stepVsync(8.33);
    expect(callLog.length).toBe(1);

    // Tick 2 (8.33ms later -> elapsed 8.33ms < 15.96ms) -> Should be GATED
    stepVsync(8.33);
    expect(callLog.length).toBe(1); // Not dispatched!

    // Tick 3 (8.33ms later -> elapsed 16.66ms >= 15.96ms) -> Should dispatch!
    stepVsync(8.33);
    expect(callLog.length).toBe(2);

    // Tick 4 -> Gated
    stepVsync(8.33);
    expect(callLog.length).toBe(2);

    // Tick 5 -> Dispatched
    stepVsync(8.33);
    expect(callLog.length).toBe(3);

    const metrics = rendererFrameCapController.getMetrics();
    expect(metrics.totalFramesDispatched).toBe(3);
    expect(metrics.totalGatedTicks).toBe(2);
    expect(metrics.totalCallbacksExecuted).toBe(3);
    expect(metrics.meanFps).toBeGreaterThanOrEqual(58);
    expect(metrics.meanFps).toBeLessThanOrEqual(62);
  });

  it('preserves callback execution order and executes all registered callbacks', () => {
    rendererFrameCapController.setEnabled(true, 60);

    const executionOrder: number[] = [];
    window.requestAnimationFrame(() => executionOrder.push(1));
    window.requestAnimationFrame(() => executionOrder.push(2));
    window.requestAnimationFrame(() => executionOrder.push(3));

    stepVsync(16.67);
    expect(executionOrder).toEqual([1, 2, 3]);
  });

  it('cancels scheduled callbacks cleanly with cancelAnimationFrame', () => {
    rendererFrameCapController.setEnabled(true, 60);

    let called1 = false;
    let called2 = false;

    const id1 = window.requestAnimationFrame(() => { called1 = true; });
    window.requestAnimationFrame(() => { called2 = true; });

    window.cancelAnimationFrame(id1);

    stepVsync(16.67);
    expect(called1).toBe(false);
    expect(called2).toBe(true);
  });

  it('flushes pending callbacks immediately when disabled', () => {
    rendererFrameCapController.setEnabled(true, 60);

    let called = false;
    window.requestAnimationFrame(() => {
      called = true;
    });

    expect(called).toBe(false);
    // Disabling flushes without waiting for next tick
    rendererFrameCapController.setEnabled(false);
    expect(called).toBe(true);
    expect(rendererFrameCapController.isEnabled()).toBe(false);
  });

  it('accurately records event-to-render latency', () => {
    rendererFrameCapController.setEnabled(true, 60);

    rendererFrameCapController.recordEventReceived('orderbook');
    rendererFrameCapController.recordEventReceived('candle');

    let rendered = false;
    window.requestAnimationFrame(() => {
      rendered = true;
    });

    stepVsync(16.67);
    expect(rendered).toBe(true);

    const metrics = rendererFrameCapController.getMetrics();
    expect(metrics.eventsReceivedCount).toBe(2);
    expect(metrics.eventsRenderedCount).toBe(2);
    expect(metrics.eventLatencyMeanMs).toBeGreaterThanOrEqual(0);
  });
});
