/**
 * Bottom-Left Chart Date Range Quick-Jump Presets (`1D` .. `2Y`) & Go-to-Date Resolver.
 *
 * Intentionally capped at 2 Years (`MAX_DATE_RANGE_DAYS = 730`) so every preset loads cleanly
 * across Crypto (Binance/CoinDCX), Indian markets (NSE/MCX via FYERS), and Forex/Metals
 * without triggering multi-year pagination stalls or broker API rate limits.
 */

import type { CanonicalCandle, Timeframe } from '../types/market';

export const DATE_RANGE_DAY_MS = 86_400_000;
export const MAX_DATE_RANGE_DAYS = 730; // Strict 2-Year cap
export const MAX_DATE_RANGE_MS = MAX_DATE_RANGE_DAYS * DATE_RANGE_DAY_MS;

export type DateRangePresetId = '1D' | '5D' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | '2Y';

export interface DateRangePresetSpec {
  id: DateRangePresetId;
  label: string;
  tooltip: string;
  defaultTimeframe: Timeframe;
  /** Timeframes already suitable for this range (preserved without forced switching) */
  compatibleTimeframes: readonly Timeframe[];
  /** Nominal span in days (null for calendar YTD) */
  spanDays: number | null;
}

export const DATE_RANGE_PRESETS: readonly DateRangePresetSpec[] = [
  {
    id: '1D',
    label: '1D',
    tooltip: '1 Day (5m)',
    defaultTimeframe: '5m',
    compatibleTimeframes: ['1m', '3m', '5m', '15m'],
    spanDays: 1,
  },
  {
    id: '5D',
    label: '5D',
    tooltip: '5 Days (15m)',
    defaultTimeframe: '15m',
    compatibleTimeframes: ['5m', '15m', '30m'],
    spanDays: 5,
  },
  {
    id: '1M',
    label: '1M',
    tooltip: '1 Month (1h)',
    defaultTimeframe: '1h',
    compatibleTimeframes: ['15m', '30m', '1h', '2h'],
    spanDays: 30,
  },
  {
    id: '3M',
    label: '3M',
    tooltip: '3 Months (4h)',
    defaultTimeframe: '4h',
    compatibleTimeframes: ['1h', '2h', '4h', '1D'],
    spanDays: 90,
  },
  {
    id: '6M',
    label: '6M',
    tooltip: '6 Months (1D)',
    defaultTimeframe: '1D',
    compatibleTimeframes: ['4h', '1D'],
    spanDays: 180,
  },
  {
    id: 'YTD',
    label: 'YTD',
    tooltip: 'Year to Date (1D)',
    defaultTimeframe: '1D',
    compatibleTimeframes: ['4h', '1D'],
    spanDays: null,
  },
  {
    id: '1Y',
    label: '1Y',
    tooltip: '1 Year (1D)',
    defaultTimeframe: '1D',
    compatibleTimeframes: ['1D', '1W'],
    spanDays: 365,
  },
  {
    id: '2Y',
    label: '2Y',
    tooltip: '2 Years (1D)',
    defaultTimeframe: '1D',
    compatibleTimeframes: ['1D', '1W'],
    spanDays: MAX_DATE_RANGE_DAYS,
  },
];

export interface ResolvedDateRangeTarget {
  preset: DateRangePresetId;
  startMs: number;
  endMs: number;
  targetTimeframe: Timeframe;
  shouldSwitchTimeframe: boolean;
}

/**
 * Resolves the exact `[startMs, endMs]` window and smart target timeframe for a preset.
 * `anchorMs` is the active series end timestamp (or active Replay cursor timestamp so
 * Bar Replay never jumps past the cursor into future data).
 */
export function resolveDateRangeTarget(
  presetId: DateRangePresetId,
  currentTimeframe: Timeframe,
  anchorMs: number,
): ResolvedDateRangeTarget {
  const safeAnchorMs = Number.isFinite(anchorMs) && anchorMs > 0 ? anchorMs : Date.now();
  const spec = DATE_RANGE_PRESETS.find((p) => p.id === presetId) ?? DATE_RANGE_PRESETS[0];

  let startMs: number;
  if (presetId === 'YTD') {
    const d = new Date(safeAnchorMs);
    const jan1Utc = Date.UTC(d.getUTCFullYear(), 0, 1, 0, 0, 0, 0);
    // Keep at least 1 day visible on Jan 1 and never exceed 2Y cap
    startMs = Math.min(safeAnchorMs - DATE_RANGE_DAY_MS, jan1Utc);
  } else {
    const days = Math.min(MAX_DATE_RANGE_DAYS, Math.max(1, spec.spanDays ?? 1));
    startMs = safeAnchorMs - days * DATE_RANGE_DAY_MS;
  }

  // Enforce strict 2-year maximum lookback
  const minAllowedMs = safeAnchorMs - MAX_DATE_RANGE_MS;
  if (startMs < minAllowedMs) startMs = minAllowedMs;

  const isCompatible = spec.compatibleTimeframes.includes(currentTimeframe);
  const targetTimeframe = isCompatible ? currentTimeframe : spec.defaultTimeframe;

  return {
    preset: presetId,
    startMs,
    endMs: safeAnchorMs,
    targetTimeframe,
    shouldSwitchTimeframe: targetTimeframe !== currentTimeframe,
  };
}

/**
 * Resolves a Go-to-Date target timestamp (strictly clamped within `[anchorMs - 2Y, anchorMs]`)
 * and suggests a sensible timeframe only if the current timeframe is too fine to reach that far back.
 */
export function resolveGoToDateTarget(
  rawTargetMs: number,
  currentTimeframe: Timeframe,
  anchorMs: number,
): {
  targetMs: number;
  clampedToMin: boolean;
  clampedToMax: boolean;
  targetTimeframe: Timeframe;
  shouldSwitchTimeframe: boolean;
} {
  const safeAnchorMs = Number.isFinite(anchorMs) && anchorMs > 0 ? anchorMs : Date.now();
  const minAllowedMs = safeAnchorMs - MAX_DATE_RANGE_MS;
  const safeRaw = Number.isFinite(rawTargetMs) ? rawTargetMs : safeAnchorMs;

  const clampedToMin = safeRaw < minAllowedMs;
  const clampedToMax = safeRaw > safeAnchorMs;
  const targetMs = Math.max(minAllowedMs, Math.min(safeAnchorMs, safeRaw));
  const ageDays = Math.max(0, (safeAnchorMs - targetMs) / DATE_RANGE_DAY_MS);

  let targetTimeframe: Timeframe = currentTimeframe;
  const isUltraFine = currentTimeframe === '1m' || currentTimeframe === '3m' || currentTimeframe === '5m';
  const isIntradayFine = isUltraFine || currentTimeframe === '15m' || currentTimeframe === '30m';

  if (ageDays > 150 && (isIntradayFine || currentTimeframe === '1h' || currentTimeframe === '2h')) {
    targetTimeframe = '1D';
  } else if (ageDays > 35 && isIntradayFine) {
    targetTimeframe = '4h';
  } else if (ageDays > 7 && isUltraFine) {
    targetTimeframe = '1h';
  }

  return {
    targetMs,
    clampedToMin,
    clampedToMax,
    targetTimeframe,
    shouldSwitchTimeframe: targetTimeframe !== currentTimeframe,
  };
}

function toIsoUtcDate(tsMs: number): string {
  const d = new Date(tsMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getGoToDateInputBounds(anchorMs: number): {
  minIsoDate: string;
  maxIsoDate: string;
  defaultIsoDate: string;
} {
  const safeAnchorMs = Number.isFinite(anchorMs) && anchorMs > 0 ? anchorMs : Date.now();
  const minMs = safeAnchorMs - MAX_DATE_RANGE_MS;
  return {
    minIsoDate: toIsoUtcDate(minMs),
    maxIsoDate: toIsoUtcDate(safeAnchorMs),
    defaultIsoDate: toIsoUtcDate(safeAnchorMs),
  };
}

/**
 * Binary-searches sorted timestamps (in ms or sec) for the first index >= target.
 */
export function lowerBoundTimestamp(values: readonly number[], target: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Maps a `[startMs, endMs]` time window to logical bar indices on a candle array,
 * adding subtle right breathing room so the latest candle stays cleanly readable.
 */
export function computeLogicalRangeForTimeWindow(
  candles: readonly Pick<CanonicalCandle, 'openTimeMs'>[],
  startMs: number,
  endMs: number,
  rightPadBars = 4,
): { from: number; to: number } | null {
  const n = candles.length;
  if (n === 0 || !Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;

  const times = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    times[i] = candles[i].openTimeMs;
  }

  let fromIdx = lowerBoundTimestamp(times, startMs);
  if (fromIdx >= n) fromIdx = Math.max(0, n - 1);

  let toIdx = lowerBoundTimestamp(times, endMs);
  if (toIdx >= n) toIdx = n - 1;
  if (toIdx < fromIdx) toIdx = fromIdx;

  // Ensure at least 6 bars visible so the chart never collapses into a single stretched candle
  if (toIdx - fromIdx < 5 && n > 5) {
    fromIdx = Math.max(0, toIdx - 5);
  }

  const span = Math.max(1, toIdx - fromIdx);
  const dynamicPad = Math.max(2, Math.min(rightPadBars, Math.round(span * 0.06)));
  return {
    from: Math.max(-2, fromIdx - 1),
    to: toIdx + dynamicPad,
  };
}

/**
 * Maps a single target timestamp to a centered logical viewport around the nearest bar.
 */
export function computeLogicalRangeCenteredOnDate(
  candles: readonly Pick<CanonicalCandle, 'openTimeMs'>[],
  targetMs: number,
  visibleBars = 80,
): { from: number; to: number; matchedIndex: number; matchedTimeMs: number } | null {
  const n = candles.length;
  if (n === 0 || !Number.isFinite(targetMs)) return null;

  const times = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    times[i] = candles[i].openTimeMs;
  }

  let idx = lowerBoundTimestamp(times, targetMs);
  if (idx >= n) {
    idx = n - 1;
  } else if (idx > 0 && Math.abs(times[idx - 1] - targetMs) < Math.abs(times[idx] - targetMs)) {
    idx = idx - 1;
  }

  const half = Math.max(10, Math.round(Math.min(Math.max(20, visibleBars), Math.max(20, n)) * 0.5));
  const from = idx - half;
  const to = idx + half;

  return {
    from,
    to,
    matchedIndex: idx,
    matchedTimeMs: times[idx],
  };
}
