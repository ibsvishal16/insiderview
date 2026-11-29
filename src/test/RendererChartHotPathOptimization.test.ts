import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { rendererFrameCapController } from '../utils/frameRateLimiter';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { DEFAULT_CHART_SETTINGS } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

const SAMPLE_CANDLES: CanonicalCandle[] = [
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1700000000000,
    open: 65000.0,
    high: 66000.0,
    low: 64500.0,
    close: 65500.0,
    volume: 100,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T00:00:00.000Z',
  },
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1700003600000,
    open: 65500.0,
    high: 67000.0,
    low: 65200.0,
    close: 66800.0,
    volume: 150,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T01:00:00.000Z',
  },
];

describe('RendererChartHotPathOptimization (ISTS-4.2)', () => {
  let mockRafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  let nextMockRafId = 1;
  let simulatedTime = 1000.0;
  let chartContainer: HTMLDivElement | null = null;

  beforeEach(() => {
    rendererFrameCapController.setEnabled(false);
    rendererFrameCapController.uninstall(window);
    mockRafQueue = [];
    nextMockRafId = 1;
    simulatedTime = 1000.0;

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
  });

  afterEach(() => {
    rendererFrameCapController.setInteractionActive(false);
    rendererFrameCapController.setEnabled(false);
    rendererFrameCapController.uninstall(window);
    if (chartContainer && chartContainer.parentNode) {
      chartContainer.parentNode.removeChild(chartContainer);
      chartContainer = null;
    }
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

  it('coalesces duplicate named frame scheduling requests in the same tick', () => {
    rendererFrameCapController.setEnabled(true, 60);

    let callCount = 0;
    const cancel1 = rendererFrameCapController.scheduleNamedFrame('orderbook-update', () => {
      callCount++;
    });
    const cancel2 = rendererFrameCapController.scheduleNamedFrame('orderbook-update', () => {
      callCount += 10;
    });

    expect(typeof cancel1).toBe('number');
    expect(typeof cancel2).toBe('number');

    stepVsync(16.6);
    // Only the coalesced latest callback for 'orderbook-update' executes
    expect(callCount).toBe(10);
    const metrics = rendererFrameCapController.getMetrics();
    expect(metrics.duplicateRedrawsAvoided).toBeGreaterThanOrEqual(1);
  });

  it('supports interactive gesture bypass to ensure 0-lag pointer drag/wheel', () => {
    rendererFrameCapController.setPolicy('60fps');

    const callLog: number[] = [];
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

    // Tick 2 (8.33ms later -> elapsed 8.33ms < 15.96ms) -> Gated in 60fps mode
    stepVsync(8.33);
    expect(callLog.length).toBe(1);

    // Now engage active interaction (pan/zoom drag)
    rendererFrameCapController.setInteractionActive(true);

    // Tick 3 (only 4ms later) -> dispatches immediately due to interactive bypass!
    stepVsync(4.0);
    expect(callLog.length).toBe(2);

    rendererFrameCapController.setInteractionActive(false);
  });

  it('correctly adapts frame pacing policy and calculates minIntervalMs', () => {
    rendererFrameCapController.setPolicy('120fps');
    expect(rendererFrameCapController.getPolicy()).toBe('120fps');
    expect(rendererFrameCapController.getTargetFps()).toBe(120);

    rendererFrameCapController.setPolicy('90fps');
    expect(rendererFrameCapController.getPolicy()).toBe('90fps');
    expect(rendererFrameCapController.getTargetFps()).toBe(90);

    rendererFrameCapController.setPolicy('60fps');
    expect(rendererFrameCapController.getPolicy()).toBe('60fps');
    expect(rendererFrameCapController.getTargetFps()).toBe(60);

    rendererFrameCapController.setPolicy('adaptive');
    expect(rendererFrameCapController.getPolicy()).toBe('adaptive');
  });

  it('tracks registered chart panels and cleans up properly', () => {
    rendererFrameCapController.setEnabled(true, 60);
    rendererFrameCapController.registerChartPanel('chart-1', true);
    rendererFrameCapController.registerChartPanel('chart-2', true);

    let called = false;
    rendererFrameCapController.scheduleNamedFrame('test-frame', () => {
      called = true;
    });

    rendererFrameCapController.cleanup();
    stepVsync(16.6);
    // Scheduled frame cancelled by cleanup
    expect(called).toBe(false);
  });

  it('CandlestickChartController caches coordinate projections and invalidates correctly', () => {
    chartContainer = document.createElement('div');
    Object.defineProperty(chartContainer, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(chartContainer, 'clientHeight', { value: 600, configurable: true });
    chartContainer.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 600,
      width: 1000,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    document.body.appendChild(chartContainer);

    const controller = new CandlestickChartController({
      container: chartContainer,
      settings: DEFAULT_CHART_SETTINGS,
    });

    controller.setCandles(SAMPLE_CANDLES);

    // Verify coordinate cache statistics start empty after setCandles
    expect(controller.getCoordinateCacheStats().pointCacheSize).toBe(0);

    // Price coordinate caching
    const pr1 = controller.priceToCoordinate(65500);
    const pr2 = controller.priceToCoordinate(65500);
    expect(pr1).toBe(pr2);
    expect(controller.getCoordinateCacheStats().priceCacheSize).toBe(1);

    // Point coordinate caching
    const p1 = controller.pointToCoordinate(1700000000, 65500);
    const p2 = controller.pointToCoordinate(1700000000, 65500);
    expect(p2).toEqual(p1);
    expect(controller.getCoordinateCacheStats().pointCacheSize).toBe(1);

    // Test invalidation
    controller.invalidateCoordinateCache();
    expect(controller.getCoordinateCacheStats().pointCacheSize).toBe(0);
    expect(controller.getCoordinateCacheStats().priceCacheSize).toBe(0);
    expect(controller.getCoordinateCacheStats().timeCacheSize).toBe(0);

    controller.dispose();
  });
});
