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
  kind: 'day' | 'week' | 'month';
  color: string;
  strokeWidth: number;
  dashArray: string;
}

export function getBreakDashArray(style?: ChartLineStyleId): string {
  if (style === 'dashed') return '4,4';
  if (style === 'dotted') return '2,2';
  return '';
}

export function buildPeriodicBreaks(params: {
  candles: readonly CanonicalCandle[];
  plotWidth: number;
  plotHeight: number;
  marketContext?: PeriodMarketContext | PeriodMarketMode;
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
  timeToCoordinate: (timeSec: number) => number | null;
}): PeriodicBreakRenderItem[] {
  const {
    candles,
    plotWidth,
    plotHeight,
    marketContext,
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
    timeToCoordinate,
  } = params;

  if (
    !candles.length ||
    plotWidth <= 0 ||
    plotHeight <= 0 ||
    (!showDayBreak && !showWeekBreak && !showMonthBreak)
  ) {
    return [];
  }

  const index = getOrBuildPeriodBoundaryIndex(candles, marketContext);
  if (!index) return [];

  const items: PeriodicBreakRenderItem[] = [];
  const dayDash = getBreakDashArray(dayBreakStyle);
  const weekDash = getBreakDashArray(weekBreakStyle);
  const monthDash = getBreakDashArray(monthBreakStyle);

  // Render Day -> Week -> Month so higher-tier boundaries stack cleanly on top when coincident.
  if (showDayBreak) {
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

  if (showWeekBreak) {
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

  if (showMonthBreak) {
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

  return items;
}
