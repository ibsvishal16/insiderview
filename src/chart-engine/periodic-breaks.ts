/**
 * Periodic Breaks (Day Break, Week Break, Month Break) Engine.
 * Marks ALL day, week, and month boundaries across historical candles on the chart.
 */

import type { CanonicalCandle, ChartLineStyleId } from '../types/market';
import { getUtcPeriodKeys } from './period-separators';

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

  const items: PeriodicBreakRenderItem[] = [];
  const dayDash = getBreakDashArray(dayBreakStyle);
  const weekDash = getBreakDashArray(weekBreakStyle);
  const monthDash = getBreakDashArray(monthBreakStyle);

  let prevDayKey = -1;
  let prevWeekKey = -1;
  let prevMonthKey = -1;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const tMs = c.openTimeMs;
    const tSec = Math.floor(tMs / 1000);
    const { dayKey, weekKey, monthKey } = getUtcPeriodKeys(tMs);

    const isNewDay = i > 0 && dayKey !== prevDayKey;
    const isNewWeek = i > 0 && weekKey !== prevWeekKey;
    const isNewMonth = i > 0 && monthKey !== prevMonthKey;

    if (showMonthBreak && isNewMonth) {
      const x = timeToCoordinate(tSec);
      if (x !== null && x >= -10 && x <= plotWidth + 10) {
        items.push({
          id: `break-month-${tMs}`,
          timeSec: tSec,
          timeMs: tMs,
          x: Math.round(x) + 0.5,
          kind: 'month',
          color: monthBreakColor || '#2962FF',
          strokeWidth: monthBreakWidth || 1,
          dashArray: monthDash,
        });
      }
    }

    if (showWeekBreak && isNewWeek) {
      const x = timeToCoordinate(tSec);
      if (x !== null && x >= -10 && x <= plotWidth + 10) {
        items.push({
          id: `break-week-${tMs}`,
          timeSec: tSec,
          timeMs: tMs,
          x: Math.round(x) + 0.5,
          kind: 'week',
          color: weekBreakColor || '#089981',
          strokeWidth: weekBreakWidth || 1,
          dashArray: weekDash,
        });
      }
    }

    if (showDayBreak && isNewDay) {
      const x = timeToCoordinate(tSec);
      if (x !== null && x >= -10 && x <= plotWidth + 10) {
        items.push({
          id: `break-day-${tMs}`,
          timeSec: tSec,
          timeMs: tMs,
          x: Math.round(x) + 0.5,
          kind: 'day',
          color: dayBreakColor || '#F23645',
          strokeWidth: dayBreakWidth || 1,
          dashArray: dayDash,
        });
      }
    }

    prevDayKey = dayKey;
    prevWeekKey = weekKey;
    prevMonthKey = monthKey;
  }

  return items;
}
