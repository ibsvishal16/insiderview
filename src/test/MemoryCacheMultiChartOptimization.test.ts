import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  orderBookFormatCache,
  formatOrderBookNumber,
  OrderBookFormatCache,
  DEFAULT_MAX_ENTRIES_PER_PRECISION,
  DEFAULT_MAX_GLOBAL_ENTRIES,
} from '../utils/orderBookFormatCache';
import { rendererFrameCapController } from '../utils/frameRateLimiter';

describe('ISTS-4.3: Memory, OrderBook Cache & Multi-Chart Rendering Optimization', () => {
  let mockRafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  let nextMockRafId = 1;
  let simulatedTime = 1000.0;

  beforeEach(() => {
    orderBookFormatCache.reset();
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
    rendererFrameCapController.setHardwareProfile('balanced');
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

  describe('Workstream 1: OrderBook True-LRU Cache & Memory Bounds', () => {
    it('promotes hot price keys to MRU on hit, preventing eviction during high churn of transient totals', () => {
      const localCache = new OrderBookFormatCache(5, 20); // Small partition capacity of 5

      // 1. Insert hot price levels: 100.0, 101.0, 102.0
      localCache.format(100.0, 2);
      localCache.format(101.0, 2);
      localCache.format(102.0, 2);
      expect(localCache.getStats().cacheSize).toBe(3);

      // 2. Access hot price 100.0 -> Should trigger True LRU promotion to the tail!
      const initialPromotions = localCache.getStats().lruPromotions;
      localCache.format(100.0, 2);
      expect(localCache.getStats().hits).toBe(1);
      expect(localCache.getStats().lruPromotions).toBe(initialPromotions + 1);

      // 3. Now flood partition with 3 new transient totals (e.g. 500.1, 500.2, 500.3)
      // Total entries = 3 existing + 3 new = 6 > capacity of 5 -> triggers eviction!
      localCache.format(500.1, 2);
      localCache.format(500.2, 2);
      localCache.format(500.3, 2);

      const stats = localCache.getStats();
      expect(stats.evictions).toBe(1);

      // 4. Verify 100.0 is STILL in cache (not evicted because it was promoted)!
      const hitsBefore = localCache.getStats().hits;
      localCache.format(100.0, 2);
      expect(localCache.getStats().hits).toBe(hitsBefore + 1); // HIT! Not evicted!

      // 5. Meanwhile, 101.0 (which was never promoted) was the oldest and got evicted!
      const missesBefore = localCache.getStats().misses;
      localCache.format(101.0, 2);
      expect(localCache.getStats().misses).toBe(missesBefore + 1); // MISS! Evicted as expected!
    });

    it('enforces global memory bound across multiple precision partitions deterministically', () => {
      const localCache = new OrderBookFormatCache(10, 8); // Max global 8 entries

      // Add 5 entries to precision 2
      for (let i = 0; i < 5; i++) {
        localCache.format(i * 1.5, 2);
      }
      // Add 5 entries to precision 4
      for (let i = 0; i < 5; i++) {
        localCache.format(i * 0.1234, 4);
      }

      // Total added = 10, but global capacity is strictly 8!
      const stats = localCache.getStats();
      expect(stats.cacheSize).toBeLessThanOrEqual(8);
      expect(stats.evictions).toBeGreaterThanOrEqual(2);
      expect(stats.estimatedMemoryBytes).toBeLessThanOrEqual(8 * 96);
    });

    it('exposes detailed partition breakdown and memory estimates', () => {
      formatOrderBookNumber(50000.5, 2);
      formatOrderBookNumber(50001.0, 2);
      formatOrderBookNumber(0.000123, 6);

      const stats = orderBookFormatCache.getStats();
      expect(stats.partitionsCount).toBe(2); // precision 2 and precision 6
      expect(stats.cacheSize).toBe(3);
      expect(stats.estimatedMemoryBytes).toBe(3 * 96);

      const details = orderBookFormatCache.getPartitionDetails();
      expect(details.length).toBe(2);
      const p2 = details.find((d) => d.precision === 2);
      const p6 = details.find((d) => d.precision === 6);
      expect(p2?.size).toBe(2);
      expect(p6?.size).toBe(1);
    });
  });

  describe('Workstream 6: Hardware-Aware Performance Profiles', () => {
    it('adapts format cache capacity and frame pacing to hardware profiles', () => {
      // 1. Low Resource Profile
      rendererFrameCapController.setHardwareProfile('low-resource');
      expect(rendererFrameCapController.getHardwareProfile()).toBe('low-resource');
      expect(rendererFrameCapController.getPolicy()).toBe('60fps');
      expect(orderBookFormatCache.getStats().maxGlobalEntries).toBe(2048);
      expect(orderBookFormatCache.getStats().maxEntriesPerPrecision).toBe(512);

      // 2. High Performance Profile
      rendererFrameCapController.setHardwareProfile('high-performance');
      expect(rendererFrameCapController.getHardwareProfile()).toBe('high-performance');
      expect(rendererFrameCapController.getPolicy()).toBe('native');
      expect(orderBookFormatCache.getStats().maxGlobalEntries).toBe(8192);
      expect(orderBookFormatCache.getStats().maxEntriesPerPrecision).toBe(2048);

      // 3. Balanced Profile (default)
      rendererFrameCapController.setHardwareProfile('balanced');
      expect(rendererFrameCapController.getHardwareProfile()).toBe('balanced');
      expect(rendererFrameCapController.getPolicy()).toBe('adaptive');
      expect(orderBookFormatCache.getStats().maxGlobalEntries).toBe(DEFAULT_MAX_GLOBAL_ENTRIES);
      expect(orderBookFormatCache.getStats().maxEntriesPerPrecision).toBe(DEFAULT_MAX_ENTRIES_PER_PRECISION);
    });

    it('detects optimal profile safely with fallback when navigator is available', () => {
      const detected = rendererFrameCapController.detectOptimalProfile();
      expect(['low-resource', 'balanced', 'high-performance']).toContain(detected);
    });
  });

  describe('Workstream 2 & 4: Multi-Chart Overlay Scheduling & Coalescing', () => {
    it('coalesces multiple overlay redraw requests for the same chart within a single frame', () => {
      rendererFrameCapController.setEnabled(true, 60);

      let drawCount = 0;
      rendererFrameCapController.scheduleChartOverlay('chart-1', 'footprint', () => {
        drawCount++;
      });
      rendererFrameCapController.scheduleChartOverlay('chart-1', 'footprint', () => {
        drawCount += 10;
      });

      // Step vsync
      stepVsync(16.6);

      // Only coalesced callback executes
      expect(drawCount).toBe(10);
      expect(rendererFrameCapController.getMetrics().duplicateRedrawsAvoided).toBeGreaterThanOrEqual(1);
    });

    it('throttles inactive chart overlays under low-resource profile without affecting active charts', () => {
      rendererFrameCapController.setEnabled(true, 60);
      rendererFrameCapController.setHardwareProfile('low-resource');

      // Register chart-1 active, chart-2 inactive
      rendererFrameCapController.registerChartPanel('chart-1', true);
      rendererFrameCapController.registerChartPanel('chart-2', false);

      let activeDraws = 0;
      let inactiveDraws = 0;

      // First schedule
      rendererFrameCapController.scheduleChartOverlay('chart-1', 'footprint', () => {
        activeDraws++;
      });
      rendererFrameCapController.scheduleChartOverlay('chart-2', 'footprint', () => {
        inactiveDraws++;
      });

      stepVsync(16.6);
      expect(activeDraws).toBe(1);
      expect(inactiveDraws).toBe(1);

      // Immediate second schedule (within 10ms):
      // Active chart should be allowed to schedule next frame
      // Inactive chart under low-resource should be throttled (>33.3ms interval)
      rendererFrameCapController.scheduleChartOverlay('chart-1', 'footprint', () => {
        activeDraws++;
      });
      const throttledHandle = rendererFrameCapController.scheduleChartOverlay('chart-2', 'footprint', () => {
        inactiveDraws++;
      });

      // Handle for throttled background overlay is 0 (coalesced/skipped)
      expect(throttledHandle).toBe(0);

      stepVsync(20.0);
      expect(activeDraws).toBe(2);
      expect(inactiveDraws).toBe(1); // Throttled!
    });
  });
});
