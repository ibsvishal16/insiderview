import type { CanonicalCandle } from '../types/market';

export interface VerticalSeparatorRenderItem {
  id: string;
  timeMs: number;
  x: number;
  kind: 'day' | 'week' | 'month';
  label: string;
  color: string;
  dashArray: string;
  strokeWidth: number;
}

export interface PeriodOpenLevelRenderItem {
  id: string;
  kind: 'DO' | 'WO' | 'MO';
  label: string;
  price: number;
  priceText: string;
  y: number;
  startX: number;
  endX: number;
  color: string;
  dashArray: string;
  strokeWidth: number;
  isCurrent: boolean;
}

export interface PeriodSeparatorsRenderData {
  verticalSeparators: VerticalSeparatorRenderItem[];
  openLevels: PeriodOpenLevelRenderItem[];
}

export interface PeriodAnchorOpens {
  dayOpen?: number;
  dayOpenTimeSec?: number;
  weekOpen?: number;
  weekOpenTimeSec?: number;
  monthOpen?: number;
  monthOpenTimeSec?: number;
}

export function getUtcPeriodKeys(timeMs: number): {
  dayKey: number;
  weekKey: number;
  monthKey: number;
} {
  const dayKey = Math.floor(timeMs / 86_400_000);
  const d = new Date(timeMs);
  const dayOfWeek = (d.getUTCDay() + 6) % 7; // 0 = Mon, 6 = Sun
  const weekKey = Math.floor(timeMs / 86_400_000 - dayOfWeek);
  const monthKey = d.getUTCFullYear() * 12 + d.getUTCMonth();
  return { dayKey, weekKey, monthKey };
}

const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function formatPriceLevel(price: number, precision: number): string {
  if (!Number.isFinite(price)) return '0.00';
  const prec = Math.max(0, Math.min(8, precision));
  return price.toLocaleString('en-US', {
    minimumFractionDigits: Math.min(prec, 2),
    maximumFractionDigits: prec,
  });
}

/**
 * Extracts authentic Day Open (DO), Week Open (WO), and Month Open (MO)
 * anchors from a chronological array of Daily (1D) candles.
 */
export function extractPeriodAnchorOpens(
  dailyCandles: readonly CanonicalCandle[],
): PeriodAnchorOpens {
  if (!dailyCandles || dailyCandles.length === 0) return {};

  const lastCandle = dailyCandles[dailyCandles.length - 1];
  const { weekKey: currentWeekKey, monthKey: currentMonthKey } = getUtcPeriodKeys(lastCandle.openTimeMs);

  const dayOpen = lastCandle.open;
  const dayOpenTimeSec = Math.floor(lastCandle.openTimeMs / 1000);

  let weekOpen: number | undefined;
  let weekOpenTimeSec: number | undefined;
  for (let i = 0; i < dailyCandles.length; i++) {
    const c = dailyCandles[i];
    if (getUtcPeriodKeys(c.openTimeMs).weekKey === currentWeekKey) {
      weekOpen = c.open;
      weekOpenTimeSec = Math.floor(c.openTimeMs / 1000);
      break;
    }
  }

  let monthOpen: number | undefined;
  let monthOpenTimeSec: number | undefined;
  for (let i = 0; i < dailyCandles.length; i++) {
    const c = dailyCandles[i];
    if (getUtcPeriodKeys(c.openTimeMs).monthKey === currentMonthKey) {
      monthOpen = c.open;
      monthOpenTimeSec = Math.floor(c.openTimeMs / 1000);
      break;
    }
  }

  return {
    dayOpen,
    dayOpenTimeSec,
    weekOpen,
    weekOpenTimeSec,
    monthOpen,
    monthOpenTimeSec,
  };
}

export function buildPeriodSeparators(params: {
  candles: readonly CanonicalCandle[];
  timeframe: string;
  plotWidth: number;
  plotHeight: number;
  pricePrecision: number;
  anchorOpens?: PeriodAnchorOpens;
  showMonthVertical?: boolean;
  showMonthHorizontal?: boolean;
  showWeekVertical?: boolean;
  showWeekHorizontal?: boolean;
  showDayVertical?: boolean;
  showDayHorizontal?: boolean;
  showDayOpen?: boolean;
  showWeekOpen?: boolean;
  showMonthOpen?: boolean;
  timeToCoordinate: (timeSec: number) => number | null;
  priceToCoordinate: (price: number) => number | null;
}): PeriodSeparatorsRenderData {
  const {
    candles,
    timeframe,
    plotWidth,
    plotHeight,
    pricePrecision,
    anchorOpens,
    showMonthVertical,
    showMonthHorizontal,
    showWeekVertical,
    showWeekHorizontal,
    showDayVertical,
    showDayHorizontal,
    showDayOpen = true,
    showWeekOpen = true,
    showMonthOpen = true,
    timeToCoordinate,
    priceToCoordinate,
  } = params;

  if (!candles.length || plotWidth <= 0 || plotHeight <= 0) {
    return { verticalSeparators: [], openLevels: [] };
  }

  // Determine which separator tiers are relevant based on parent timeframe and user toggle
  const isWeekly = timeframe.endsWith('W');
  const isMonthly = timeframe.endsWith('M');

  const showMonthV = !isMonthly && (showMonthVertical ?? showMonthOpen ?? true);
  const showMonthH = !isMonthly && (showMonthHorizontal ?? showMonthOpen ?? true);

  const showWeekV = !isMonthly && (showWeekVertical ?? showWeekOpen ?? true);
  const showWeekH = !isMonthly && (showWeekHorizontal ?? showWeekOpen ?? true);

  const showDayV = !isWeekly && !isMonthly && (showDayVertical ?? showDayOpen ?? true);
  const showDayH = !isWeekly && !isMonthly && (showDayHorizontal ?? showDayOpen ?? true);

  interface PeriodCandleGroup {
    kind: 'day' | 'week' | 'month';
    openTimeMs: number;
    openPrice: number;
    firstTimeSec: number;
    lastTimeSec: number;
    label: string;
  }

  const dayGroups: PeriodCandleGroup[] = [];
  const weekGroups: PeriodCandleGroup[] = [];
  const monthGroups: PeriodCandleGroup[] = [];

  let prevDayKey = -1;
  let prevWeekKey = -1;
  let prevMonthKey = -1;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const tMs = c.openTimeMs;
    const tSec = Math.floor(tMs / 1000);
    const d = new Date(tMs);
    const { dayKey, weekKey, monthKey } = getUtcPeriodKeys(tMs);

    const isNewDay = i > 0 && dayKey !== prevDayKey;
    const isNewWeek = i > 0 && weekKey !== prevWeekKey;
    const isNewMonth = i > 0 && monthKey !== prevMonthKey;

    if (i === 0 || isNewDay) {
      const dayLabel = `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()}`;
      dayGroups.push({
        kind: 'day',
        openTimeMs: tMs,
        openPrice: c.open,
        firstTimeSec: tSec,
        lastTimeSec: tSec,
        label: dayLabel,
      });
    } else if (dayGroups.length > 0) {
      dayGroups[dayGroups.length - 1].lastTimeSec = tSec;
    }

    if (i === 0 || isNewWeek) {
      const weekLabel = `Week ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]}`;
      weekGroups.push({
        kind: 'week',
        openTimeMs: tMs,
        openPrice: c.open,
        firstTimeSec: tSec,
        lastTimeSec: tSec,
        label: weekLabel,
      });
    } else if (weekGroups.length > 0) {
      weekGroups[weekGroups.length - 1].lastTimeSec = tSec;
    }

    if (i === 0 || isNewMonth) {
      const monthLabel = `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
      monthGroups.push({
        kind: 'month',
        openTimeMs: tMs,
        openPrice: c.open,
        firstTimeSec: tSec,
        lastTimeSec: tSec,
        label: monthLabel,
      });
    } else if (monthGroups.length > 0) {
      monthGroups[monthGroups.length - 1].lastTimeSec = tSec;
    }

    prevDayKey = dayKey;
    prevWeekKey = weekKey;
    prevMonthKey = monthKey;
  }

  // 1. Build vertical separator render items (ONLY for the current period boundaries)
  const verticalSeparators: VerticalSeparatorRenderItem[] = [];

  const addVertical = (
    grp: PeriodCandleGroup | undefined,
    kind: 'day' | 'week' | 'month',
    color: string,
    dashArray: string,
    strokeWidth: number,
  ) => {
    if (!grp) return;
    const x = timeToCoordinate(grp.firstTimeSec);
    if (x === null || x < -20 || x > plotWidth + 20) {
      return;
    }

    verticalSeparators.push({
      id: `sep-${kind}-${grp.openTimeMs}`,
      timeMs: grp.openTimeMs,
      x: Math.round(x) + 0.5,
      kind,
      label: grp.label,
      color,
      dashArray,
      strokeWidth,
    });
  };

  // Month: Blue solid line
  if (showMonthV) {
    const grp = monthGroups[monthGroups.length - 1];
    const timeSec = anchorOpens?.monthOpenTimeSec ?? grp?.firstTimeSec;
    if (timeSec !== undefined) {
      const timeMs = timeSec * 1000;
      const d = new Date(timeMs);
      addVertical({
        kind: 'month',
        openTimeMs: timeMs,
        openPrice: anchorOpens?.monthOpen ?? grp?.openPrice ?? 0,
        firstTimeSec: timeSec,
        lastTimeSec: timeSec,
        label: `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
      }, 'month', '#2962FF', '', 1.5);
    }
  }
  // Week: Green solid line
  if (showWeekV) {
    const grp = weekGroups[weekGroups.length - 1];
    const timeSec = anchorOpens?.weekOpenTimeSec ?? grp?.firstTimeSec;
    if (timeSec !== undefined) {
      const timeMs = timeSec * 1000;
      const d = new Date(timeMs);
      addVertical({
        kind: 'week',
        openTimeMs: timeMs,
        openPrice: anchorOpens?.weekOpen ?? grp?.openPrice ?? 0,
        firstTimeSec: timeSec,
        lastTimeSec: timeSec,
        label: `Week ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]}`,
      }, 'week', '#089981', '', 1.5);
    }
  }
  // Day: Red solid line
  if (showDayV) {
    const grp = dayGroups[dayGroups.length - 1];
    const timeSec = anchorOpens?.dayOpenTimeSec ?? grp?.firstTimeSec;
    if (timeSec !== undefined) {
      const timeMs = timeSec * 1000;
      const d = new Date(timeMs);
      addVertical({
        kind: 'day',
        openTimeMs: timeMs,
        openPrice: anchorOpens?.dayOpen ?? grp?.openPrice ?? 0,
        firstTimeSec: timeSec,
        lastTimeSec: timeSec,
        label: `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()}`,
      }, 'day', '#F23645', '', 1.5);
    }
  }

  // 2. Build horizontal opening-price levels (ONLY current DO, WO, MO)
  const openLevels: PeriodOpenLevelRenderItem[] = [];

  const addLevel = (
    grp: { openPrice: number; firstTimeSec?: number; openTimeMs?: number } | undefined,
    kind: 'DO' | 'WO' | 'MO',
    color: string,
    dashArray: string,
    strokeWidth: number,
  ) => {
    if (!grp || !Number.isFinite(grp.openPrice)) return;
    const y = priceToCoordinate(grp.openPrice);
    if (y === null || y < -20 || y > plotHeight + 20) {
      return;
    }
    const x1Raw = grp.firstTimeSec !== undefined ? timeToCoordinate(grp.firstTimeSec) : null;
    const startX = x1Raw !== null ? Math.max(0, Math.round(x1Raw)) : 0;
    const endX = plotWidth;

    const priceText = formatPriceLevel(grp.openPrice, pricePrecision);
    const openTimeMs = grp.openTimeMs ?? (grp.firstTimeSec ? grp.firstTimeSec * 1000 : 0);
    openLevels.push({
      id: `lvl-${kind}-${openTimeMs}`,
      kind,
      label: `${kind} ${priceText}`,
      price: grp.openPrice,
      priceText,
      y: Math.round(y) + 0.5,
      startX,
      endX,
      color,
      dashArray,
      strokeWidth,
      isCurrent: true,
    });
  };

  // Month: MO line
  if (showMonthH) {
    const grp = monthGroups[monthGroups.length - 1];
    const effectivePrice =
      anchorOpens?.monthOpen !== undefined && Number.isFinite(anchorOpens.monthOpen)
        ? anchorOpens.monthOpen
        : grp?.openPrice;
    const effectiveTimeSec = anchorOpens?.monthOpenTimeSec ?? grp?.firstTimeSec;
    if (effectivePrice !== undefined) {
      addLevel(
        { openPrice: effectivePrice, firstTimeSec: effectiveTimeSec, openTimeMs: grp?.openTimeMs },
        'MO',
        '#2962FF',
        '',
        1.5,
      );
    }
  }
  // Week: WO line
  if (showWeekH) {
    const grp = weekGroups[weekGroups.length - 1];
    const effectivePrice =
      anchorOpens?.weekOpen !== undefined && Number.isFinite(anchorOpens.weekOpen)
        ? anchorOpens.weekOpen
        : grp?.openPrice;
    const effectiveTimeSec = anchorOpens?.weekOpenTimeSec ?? grp?.firstTimeSec;
    if (effectivePrice !== undefined) {
      addLevel(
        { openPrice: effectivePrice, firstTimeSec: effectiveTimeSec, openTimeMs: grp?.openTimeMs },
        'WO',
        '#089981',
        '',
        1.5,
      );
    }
  }
  // Day: DO line
  if (showDayH) {
    const grp = dayGroups[dayGroups.length - 1];
    const effectivePrice =
      anchorOpens?.dayOpen !== undefined && Number.isFinite(anchorOpens.dayOpen)
        ? anchorOpens.dayOpen
        : grp?.openPrice;
    const effectiveTimeSec = anchorOpens?.dayOpenTimeSec ?? grp?.firstTimeSec;
    if (effectivePrice !== undefined) {
      addLevel(
        { openPrice: effectivePrice, firstTimeSec: effectiveTimeSec, openTimeMs: grp?.openTimeMs },
        'DO',
        '#F23645',
        '',
        1.5,
      );
    }
  }

  return { verticalSeparators, openLevels };
}
