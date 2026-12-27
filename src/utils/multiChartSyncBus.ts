import type { ChartTabItem, MultiChartLayoutMode } from '../types/market';

/**
 * Zero-React-Re-Render 60Hz Multi-Chart Crosshair Sync Bus.
 * Allows primary CandlestickChartWorkspace and SecondaryChartSlot instances to mirror
 * crosshair timestamps across 2h / 2v / 3l / 3c / 4x layouts without triggering Zustand re-renders.
 */

export function isSpecialMultiChartTab(
  tab: Pick<ChartTabItem, 'tabType'> | undefined | null,
): boolean {
  return (
    tab?.tabType === 'option-chain' ||
    tab?.tabType === 'scanner' ||
    tab?.tabType === 'journal' ||
    tab?.tabType === 'calendar' ||
    tab?.tabType === 'cot'
  );
}

export function getMultiChartSlotCount(layout: MultiChartLayoutMode | undefined | null): number {
  if (!layout || layout === '1x') return 1;
  if (layout === '4x') return 4;
  if (layout === '3l' || layout === '3c') return 3;
  return 2;
}

/**
 * Deterministic single source of truth for which chart tabs occupy the visible
 * multi-chart grid slots (matching ChartViewportSlot 1:1 across 1x/2h/2v/3l/3c/4x).
 * Excludes non-chart workspace tabs (COT/Calendar/Journal/Scanner/Option Chain) and
 * ensures the active regular chart tab stays inside the visible slots.
 */
export function getVisibleMultiChartTabs(
  chartTabs: readonly ChartTabItem[],
  activeTabId: string | null | undefined,
  layout: MultiChartLayoutMode | undefined | null,
): ChartTabItem[] {
  const slotCount = getMultiChartSlotCount(layout);
  const regular = chartTabs.filter((t) => !isSpecialMultiChartTab(t));
  const visible = regular.slice(0, slotCount);
  if (activeTabId) {
    const activeChart = regular.find((t) => t.id === activeTabId);
    if (activeChart && !visible.some((t) => t.id === activeChart.id) && visible.length > 0) {
      visible[visible.length - 1] = activeChart;
    }
  }
  return visible;
}

export function getVisibleMultiChartTabIds(
  chartTabs: readonly ChartTabItem[],
  activeTabId: string | null | undefined,
  layout: MultiChartLayoutMode | undefined | null,
): Set<string> {
  return new Set(getVisibleMultiChartTabs(chartTabs, activeTabId, layout).map((t) => t.id));
}

export const RESET_REPLAY_STATE = {
  isReplayActive: false,
  isReplaySelecting: false,
  isReplayPlaying: false,
  replayCutIndex: 0,
  replayTickIndex: 0,
  replayCurrentTicks: [] as [],
  replaySubBarTimeframe: null as null,
  replaySubBarCandles: [] as [],
  replaySubBarLoading: false,
  replaySubBarSource: null as null,
  replayFullCandles: [] as [],
} as const;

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
      this.lastEvent.price === event.price &&
      this.lastEvent.symbol === event.symbol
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
