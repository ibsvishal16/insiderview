/**
 * Periodic Breaks (Day Break, Week Break, Month Break) Engine.
 * Marks ALL day, week, and month boundaries across historical candles on the chart.
 * Powered by the WeakMap-cached market-aware boundary index (zero per-frame Date allocations).
 */

import type { CanonicalCandle, ChartLineStyleId } from '../types/market';
import {
  getOrBuildPeriodBoundaryIndex,
  type PeriodMarketContext,
  type PeriodMarketMode,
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

  const autoTier = autoMode ? resolveAutoBreakTier(timeframe || '1h') : null;
  const effDay = showDayBreak || autoTier === 'day';
  const effWeek = showWeekBreak || autoTier === 'week';
  const effMonth = showMonthBreak || autoTier === 'month';
  const effYear = showYearBreak || autoTier === 'year';

  if (
    !candles.length ||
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

/**
 * Visual render-layer deduplication: collapses coincident pixel-X breaks (keeping highest-priority
 * tier: year > month > week > day) and skips any break already covered by a vertical separator line
 * so semi-transparent SVG lines never double/triple-stack opacity on screen.
 */
export function dedupePeriodicBreaksForRender(
  breaks: readonly PeriodicBreakRenderItem[],
  verticalSeparatorXs?: readonly number[],
): PeriodicBreakRenderItem[] {
  if (!breaks.length) return [];
  const byPixelX = new Map<number, PeriodicBreakRenderItem>();
  for (const b of breaks) {
    if (
      verticalSeparatorXs &&
      verticalSeparatorXs.some((sepX) => Math.abs(sepX - b.x) <= 1.2)
    ) {
      continue;
    }
    byPixelX.set(Math.round(b.x), b);
  }
  return Array.from(byPixelX.values());
}
