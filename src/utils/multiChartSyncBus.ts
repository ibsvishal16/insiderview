/**
 * Zero-React-Re-Render 60Hz Multi-Chart Crosshair Sync Bus.
 * Allows primary CandlestickChartWorkspace and SecondaryChartSlot instances to mirror
 * crosshair timestamps across 2h / 2v / 4x layouts without triggering Zustand re-renders.
 */

export interface MultiChartCrosshairEvent {
  sourceSlotId: string;
  /** Unix timestamp in seconds, or null when crosshair leaves the source chart */
  timeSec: number | null;
  /** Optional cursor price (used when sibling charts share the same symbol) */
  price: number | null;
  /** Symbol of the source chart so siblings know whether price sync applies */
  symbol: string | null;
}

type CrosshairListener = (event: MultiChartCrosshairEvent) => void;

class MultiChartSyncBus {
  private listeners = new Set<CrosshairListener>();
  private lastEvent: MultiChartCrosshairEvent | null = null;

  subscribe(listener: CrosshairListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.lastEvent = null;
      }
    };
  }

  publishCrosshair(event: MultiChartCrosshairEvent): void {
    if (
      this.lastEvent &&
      this.lastEvent.sourceSlotId === event.sourceSlotId &&
      this.lastEvent.timeSec === event.timeSec &&
      this.lastEvent.price === event.price
    ) {
      return;
    }
    this.lastEvent = event;
    this.listeners.forEach((fn) => {
      try {
        fn(event);
      } catch {
        // Isolate listener failures
      }
    });
  }

  clear(sourceSlotId: string, force = false): void {
    // Prevent Pane A's mouseleave from clobbering Pane B's active hover
    if (!force && this.lastEvent && this.lastEvent.sourceSlotId !== sourceSlotId) {
      return;
    }
    this.publishCrosshair({
      sourceSlotId,
      timeSec: null,
      price: null,
      symbol: null,
    });
  }

  clearAll(): void {
    this.lastEvent = null;
    const clearEv: MultiChartCrosshairEvent = {
      sourceSlotId: '__broadcast__',
      timeSec: null,
      price: null,
      symbol: null,
    };
    this.listeners.forEach((fn) => {
      try {
        fn(clearEv);
      } catch {
        // Isolate listener failures
      }
    });
  }

  getListenerCount(): number {
    return this.listeners.size;
  }
}

export const multiChartSyncBus = new MultiChartSyncBus();

export interface SyncedBarMatch {
  index: number;
  timeSec: number;
}

/**
 * Binary-search a sorted ascending array of bar timestamps (seconds) to find
 * the nearest bar timestamp <= targetSec, with left & right boundary checks so
 * out-of-range hovers return `null` instead of freezing/pinning indefinitely.
 */
export function findNearestSyncedBarMatch(
  barTimeSecs: readonly number[],
  targetSec: number,
): SyncedBarMatch | null {
  const n = barTimeSecs.length;
  if (n === 0 || !Number.isFinite(targetSec)) return null;
  if (targetSec < barTimeSecs[0]) return null;

  const estimatedStepSec =
    n >= 2 ? Math.max(1, barTimeSecs[n - 1] - barTimeSecs[n - 2]) : 60;
  if (targetSec > barTimeSecs[n - 1] + estimatedStepSec * 2) return null;

  if (targetSec >= barTimeSecs[n - 1]) {
    return { index: n - 1, timeSec: barTimeSecs[n - 1] };
  }

  let lo = 0;
  let hi = n - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (barTimeSecs[mid] <= targetSec) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return { index: best, timeSec: barTimeSecs[best] };
}

export function findNearestSyncedBarTimeSec(
  barTimeSecs: readonly number[],
  targetSec: number,
): number | null {
  return findNearestSyncedBarMatch(barTimeSecs, targetSec)?.timeSec ?? null;
}
