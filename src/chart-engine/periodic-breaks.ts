/**
 * Periodic Breaks (Day Break, Week Break, Month Break) Engine.
 * Marks ALL day, week, and month boundaries across historical candles on the chart.
 * Powered by the WeakMap-cached market-aware boundary index (zero per-frame Date allocations).
 */

import type { CanonicalCandle, ChartLineStyleId } from '../types/market';
import {
  getOrBuildPeriodBoundaryIndex,
  isPeriodTierAllowedForTimeframe,
  type PeriodMarketContext,
  type PeriodMarketMode,
  type PeriodTierKind,
} from './period-separators';

export interface PeriodicBreakRenderItem {
  id: string;
  timeSec: number;
  timeMs: number;
  x: number;
  kind: 'day' | 'week' | 'month' | 'year';
  color: string;
  strokeWidth: number;
  dashArray: string;
}

export function getBreakDashArray(style?: ChartLineStyleId): string {
  if (style === 'dashed') return '4,4';
  if (style === 'dotted') return '2,2';
  return '';
}

/**
 * TradingView-style smart timeframe auto-selection for vertical period breaks:
 * - <= 15m (incl. seconds) -> Day breaks
 * - 30m .. 4h (incl. 2h, 3h, 6h, 8h, 12h) -> Week breaks
 * - 1D (incl. multi-day) -> Month breaks
 * - >= 1W -> Year breaks
 */
export function resolveAutoBreakTier(timeframe: string): 'day' | 'week' | 'month' | 'year' {
  const tf = String(timeframe || '').trim();
  if (tf.endsWith('W') || tf.endsWith('M')) return 'year';
  if (tf.endsWith('D') || tf.endsWith('d')) return 'month';
  if (tf.endsWith('h') || tf.endsWith('H')) return 'week';
  if (tf.endsWith('m')) {
    const mins = parseInt(tf, 10);
    if (Number.isFinite(mins) && mins >= 30) return 'week';
    return 'day';
  }
  return 'day';
}

export function buildPeriodicBreaks(params: {
  candles: readonly CanonicalCandle[];
  plotWidth: number;
  plotHeight: number;
  marketContext?: PeriodMarketContext | PeriodMarketMode;
  timeframe?: string;
  autoMode?: boolean;
  showDayBreak: boolean;
  dayBreakColor: string;
  dayBreakWidth: number;
  dayBreakStyle: ChartLineStyleId;
  showWeekBreak: boolean;
  weekBreakColor: string;
  weekBreakWidth: number;
  weekBreakStyle: ChartLineStyleId;
  showMonthBreak: boolean;
  monthBreakColor: string;
  monthBreakWidth: number;
  monthBreakStyle: ChartLineStyleId;
  showYearBreak?: boolean;
  yearBreakColor?: string;
  yearBreakWidth?: number;
  yearBreakStyle?: ChartLineStyleId;
  timeToCoordinate: (timeSec: number) => number | null;
}): PeriodicBreakRenderItem[] {
  const {
    candles,
    plotWidth,
    plotHeight,
    marketContext,
    timeframe,
    autoMode = false,
    showDayBreak,
    dayBreakColor,
    dayBreakWidth,
    dayBreakStyle,
    showWeekBreak,
    weekBreakColor,
    weekBreakWidth,
    weekBreakStyle,
    showMonthBreak,
    monthBreakColor,
    monthBreakWidth,
    monthBreakStyle,
    showYearBreak = false,
    yearBreakColor = '#F59E0B',
    yearBreakWidth = 1,
    yearBreakStyle = 'dashed',
    timeToCoordinate,
  } = params;

  const effectiveTf = timeframe || candles[0]?.timeframe || '';
  const autoTier = autoMode ? resolveAutoBreakTier(effectiveTf || '1h') : null;
  // Strictly suppress All History Breaks on the same or higher timeframe (only show on lower timeframes):
  // Day Break (< 1D), Week Break (< 1W), Month Break (< 1M), Year Break (< 1Y).
  const effDay = (showDayBreak || autoTier === 'day') && isPeriodTierAllowedForTimeframe('day', effectiveTf);
  const effWeek = (showWeekBreak || autoTier === 'week') && isPeriodTierAllowedForTimeframe('week', effectiveTf);
  const effMonth = (showMonthBreak || autoTier === 'month') && isPeriodTierAllowedForTimeframe('month', effectiveTf);
  const effYear = (showYearBreak || autoTier === 'year') && isPeriodTierAllowedForTimeframe('year', effectiveTf);

  if (
    !candles.length ||
    !Number.isFinite(plotWidth) ||
    !Number.isFinite(plotHeight) ||
    plotWidth <= 0 ||
    plotHeight <= 0 ||
    (!effDay && !effWeek && !effMonth && !effYear)
  ) {
    return [];
  }

  const index = getOrBuildPeriodBoundaryIndex(candles, marketContext);
  if (!index) return [];

  const items: PeriodicBreakRenderItem[] = [];
  const dayDash = getBreakDashArray(dayBreakStyle);
  const weekDash = getBreakDashArray(weekBreakStyle);
  const monthDash = getBreakDashArray(monthBreakStyle);
  const yearDash = getBreakDashArray(yearBreakStyle);

  // Render Day -> Week -> Month -> Year so higher-tier boundaries stack cleanly on top when coincident.
  if (effDay) {
    const color = dayBreakColor || '#F23645';
    const width = dayBreakWidth || 1;
    const list = index.dayBoundaries;
    for (let i = 1; i < list.length; i++) {
      const b = list[i];
      const x = timeToCoordinate(b.timeSec);
      if (x !== null && Number.isFinite(x) && x >= -10 && x <= plotWidth + 10) {
        items.push({
          id: `break-day-${b.openTimeMs}`,
          timeSec: b.timeSec,
          timeMs: b.openTimeMs,
          x: Math.round(x) + 0.5,
          kind: 'day',
          color,
          strokeWidth: width,
          dashArray: dayDash,
        });
      }
    }
  }

  if (effWeek) {
    const color = weekBreakColor || '#089981';
    const width = weekBreakWidth || 1;
    const list = index.weekBoundaries;
    for (let i = 1; i < list.length; i++) {
      const b = list[i];
      const x = timeToCoordinate(b.timeSec);
      if (x !== null && Number.isFinite(x) && x >= -10 && x <= plotWidth + 10) {
        items.push({
          id: `break-week-${b.openTimeMs}`,
          timeSec: b.timeSec,
          timeMs: b.openTimeMs,
          x: Math.round(x) + 0.5,
          kind: 'week',
          color,
          strokeWidth: width,
          dashArray: weekDash,
        });
      }
    }
  }

  if (effMonth) {
    const color = monthBreakColor || '#2962FF';
    const width = monthBreakWidth || 1;
    const list = index.monthBoundaries;
    for (let i = 1; i < list.length; i++) {
      const b = list[i];
      const x = timeToCoordinate(b.timeSec);
      if (x !== null && Number.isFinite(x) && x >= -10 && x <= plotWidth + 10) {
        items.push({
          id: `break-month-${b.openTimeMs}`,
          timeSec: b.timeSec,
          timeMs: b.openTimeMs,
          x: Math.round(x) + 0.5,
          kind: 'month',
          color,
          strokeWidth: width,
          dashArray: monthDash,
        });
      }
    }
  }

  if (effYear) {
    const color = yearBreakColor || '#F59E0B';
    const width = yearBreakWidth || 1;
    const list = index.yearBoundaries;
    for (let i = 1; i < list.length; i++) {
      const b = list[i];
      const x = timeToCoordinate(b.timeSec);
      if (x !== null && Number.isFinite(x) && x >= -10 && x <= plotWidth + 10) {
        items.push({
          id: `break-year-${b.openTimeMs}`,
          timeSec: b.timeSec,
          timeMs: b.openTimeMs,
          x: Math.round(x) + 0.5,
          kind: 'year',
          color,
          strokeWidth: width,
          dashArray: yearDash,
        });
      }
    }
  }

  return items;
}

const BREAK_TIER_PRIORITY: Readonly<Record<PeriodTierKind, number>> = {
  day: 1,
  week: 2,
  month: 3,
  year: 4,
};

/**
 * Visual render-layer deduplication: collapses coincident pixel-X breaks (keeping highest-priority
 * tier: year > month > week > day regardless of input order) and skips any break already covered
 * by a vertical separator line so semi-transparent SVG lines never double/triple-stack opacity.
 */
export function dedupePeriodicBreaksForRender(
  breaks: readonly PeriodicBreakRenderItem[],
  verticalSeparatorXs?: readonly number[],
): PeriodicBreakRenderItem[] {
  if (!breaks.length) return [];
  const byPixelX = new Map<number, PeriodicBreakRenderItem>();
  for (const b of breaks) {
    if (!Number.isFinite(b.x)) continue;
    if (
      verticalSeparatorXs &&
      verticalSeparatorXs.some((sepX) => Number.isFinite(sepX) && Math.abs(sepX - b.x) <= 1.2)
    ) {
      continue;
    }
    const pxKey = Math.round(b.x);
    const existing = byPixelX.get(pxKey);
    if (!existing || BREAK_TIER_PRIORITY[b.kind] >= BREAK_TIER_PRIORITY[existing.kind]) {
      byPixelX.set(pxKey, b);
    }
  }
  return Array.from(byPixelX.values());
}
