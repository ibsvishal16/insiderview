import {
  DEFAULT_KEY_LEVELS_SETTINGS,
  type CanonicalCandle,
  type KeyLevelsSettings,
  type OrbDurationMinutes,
} from '../types/market';
import { getMarketSessionStatus } from './marketHours';
import { getUsDstNyRolloverUtcHour } from './timeframe';

export interface HorizontalLevelSegment {
  id: string;
  kind:
    | 'PDH'
    | 'PDL'
    | 'PDC'
    | 'PWH'
    | 'PWL'
    | 'PMH'
    | 'PML'
    | 'CPR_TC'
    | 'CPR_P'
    | 'CPR_BC'
    | 'CAM_H4'
    | 'CAM_H3'
    | 'CAM_L3'
    | 'CAM_L4'
    | 'ORH'
    | 'ORL';
  label: string;
  price: number;
  startTimeSec: number;
  endTimeSec: number;
  extendRight: boolean;
  color: string;
  dashed: boolean;
  lineWidth: number;
}

export interface KeyLevelZone {
  id: string;
  kind: 'CPR_BAND' | 'VIRGIN_CPR' | 'ORB_BAND';
  label: string;
  topPrice: number;
  bottomPrice: number;
  startTimeSec: number;
  endTimeSec: number;
  extendRight: boolean;
  isNarrow?: boolean;
  color: string;
}

export interface StructuralLevelsResult {
  levels: HorizontalLevelSegment[];
  zones: KeyLevelZone[];
  latestSummary: {
    pdh: number | null;
    pdl: number | null;
    pdc: number | null;
    pwh: number | null;
    pwl: number | null;
    pmh: number | null;
    pml: number | null;
    cprPivot: number | null;
    cprTop: number | null;
    cprBottom: number | null;
    isNarrowCpr: boolean;
    virginCprCount: number;
    camH4: number | null;
    camH3: number | null;
    camL3: number | null;
    camL4: number | null;
    orh: number | null;
    orl: number | null;
  };
}

interface DayBucket {
  dayKey: string;
  dayStartMs: number;
  startSec: number;
  endSec: number;
  high: number;
  low: number;
  close: number;
  open: number;
  candles: CanonicalCandle[];
}

interface PeriodBucket {
  key: string;
  startSec: number;
  endSec: number;
  high: number;
  low: number;
}

const IST_OFFSET_MS = 5.5 * 3_600_000;
const NSE_OPEN_OFFSET_MS = (9 * 60 + 15) * 60_000;
const MCX_OPEN_OFFSET_MS = 9 * 60 * 60_000;

export function sanitizeKeyLevelsSettings(
  raw: Partial<KeyLevelsSettings> | null | undefined,
): KeyLevelsSettings {
  const base = { ...DEFAULT_KEY_LEVELS_SETTINGS };
  if (!raw || typeof raw !== 'object') return base;
  const validOrb: OrbDurationMinutes[] = [5, 15, 30, 60];
  const orbMinutes = validOrb.includes(raw.orbMinutes as OrbDurationMinutes)
    ? (raw.orbMinutes as OrbDurationMinutes)
    : base.orbMinutes;
  const sessionMode =
    raw.sessionMode === 'utc' || raw.sessionMode === 'ist' || raw.sessionMode === 'auto'
      ? raw.sessionMode
      : base.sessionMode;
  const maxHistoricalDays =
    typeof raw.maxHistoricalDays === 'number' && Number.isFinite(raw.maxHistoricalDays)
      ? Math.max(1, Math.min(10, Math.round(raw.maxHistoricalDays)))
      : base.maxHistoricalDays;
  return {
    enabled: Boolean(raw.enabled),
    hidden: Boolean(raw.hidden),
    showPdhPdlPdc: raw.showPdhPdlPdc !== false,
    showPwhPwl: raw.showPwhPwl !== false,
    showPmhPml: Boolean(raw.showPmhPml),
    showCpr: raw.showCpr !== false,
    showVirginCpr: raw.showVirginCpr !== false,
    showCamarilla: Boolean(raw.showCamarilla),
    showOrb: raw.showOrb !== false,
    orbMinutes,
    sessionMode,
    showLabels: raw.showLabels !== false,
    maxHistoricalDays,
  };
}

type StructuralSessionKind = 'UTC' | 'NSE' | 'MCX' | 'FOREX_NY';

function resolveStructuralSessionKind(
  mode: KeyLevelsSettings['sessionMode'],
  provider?: string,
  symbol?: string,
  instrumentId?: string,
): StructuralSessionKind {
  if (mode === 'utc') return 'UTC';
  if (mode === 'ist') {
    const kind = getMarketSessionStatus({ provider, symbol, instrumentId, nowMs: 1_700_000_000_000 }).marketKind;
    return kind === 'MCX' ? 'MCX' : 'NSE';
  }
  const hasCtx = Boolean(provider?.trim() || symbol?.trim() || instrumentId?.trim());
  if (!hasCtx) return 'UTC';
  const kind = getMarketSessionStatus({ provider, symbol, instrumentId, nowMs: 1_700_000_000_000 }).marketKind;
  if (kind === 'NSE') return 'NSE';
  if (kind === 'MCX') return 'MCX';
  if (kind === 'FOREX') return 'FOREX_NY';
  return 'UTC';
}

function getTradingDayKey(
  tsMs: number,
  sessionKind: StructuralSessionKind,
): { key: string; dayStartMs: number } {
  if (sessionKind === 'FOREX_NY') {
    const rolloverHour = getUsDstNyRolloverUtcHour(tsMs);
    const shiftMs = (24 - rolloverHour) * 3_600_000;
    const shifted = tsMs + shiftMs;
    const d = new Date(shifted);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth();
    const day = d.getUTCDate();
    const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const dayStartMs = Date.UTC(y, m, day) - shiftMs;
    return { key, dayStartMs };
  }
  const isIst = sessionKind === 'NSE' || sessionKind === 'MCX';
  const openOffset = sessionKind === 'MCX' ? MCX_OPEN_OFFSET_MS : NSE_OPEN_OFFSET_MS;
  const shifted = tsMs + (isIst ? IST_OFFSET_MS : 0);
  const d = new Date(shifted);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.getUTCDate();
  const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const midnightUtcMs = Date.UTC(y, m, day) - (isIst ? IST_OFFSET_MS : 0);
  const dayStartMs = isIst ? midnightUtcMs + openOffset : midnightUtcMs;
  return { key, dayStartMs };
}

function getIsoWeekKey(tsMs: number, sessionKind: StructuralSessionKind): string {
  const isIst = sessionKind === 'NSE' || sessionKind === 'MCX';
  const shiftMs = isIst
    ? IST_OFFSET_MS
    : sessionKind === 'FOREX_NY'
      ? (24 - getUsDstNyRolloverUtcHour(tsMs)) * 3_600_000
      : 0;
  const shifted = new Date(tsMs + shiftMs);
  const d = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()));
  const dayNum = d.getUTCDay() || 7; // Mon=1 .. Sun=7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function getMonthKey(tsMs: number, sessionKind: StructuralSessionKind): string {
  const isIst = sessionKind === 'NSE' || sessionKind === 'MCX';
  const shiftMs = isIst
    ? IST_OFFSET_MS
    : sessionKind === 'FOREX_NY'
      ? (24 - getUsDstNyRolloverUtcHour(tsMs)) * 3_600_000
      : 0;
  const shifted = new Date(tsMs + shiftMs);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Computes institutional Key Structural Levels for Intraday, Day, Swing, and Positional trading:
 * - Previous Day High / Low / Close (PDH / PDL / PDC)
 * - Previous Week High / Low (PWH / PWL)
 * - Previous Month High / Low (PMH / PML)
 * - Central Pivot Range (TC / Pivot / BC) + Narrow CPR + Virgin (untouched) CPR detection
 * - Camarilla Pivots (H4 / H3 / L3 / L4)
 * - Opening Range Breakout (ORH / ORL for 5m / 15m / 30m / 60m)
 */
export function computeStructuralLevels(params: {
  candles: readonly CanonicalCandle[];
  settings: KeyLevelsSettings;
  provider?: string;
  symbol?: string;
}): StructuralLevelsResult {
  const emptySummary: StructuralLevelsResult['latestSummary'] = {
    pdh: null,
    pdl: null,
    pdc: null,
    pwh: null,
    pwl: null,
    pmh: null,
    pml: null,
    cprPivot: null,
    cprTop: null,
    cprBottom: null,
    isNarrowCpr: false,
    virginCprCount: 0,
    camH4: null,
    camH3: null,
    camL3: null,
    camL4: null,
    orh: null,
    orl: null,
  };

  const { candles, settings } = params;
  if (!settings.enabled || candles.length < 2) {
    return { levels: [], zones: [], latestSummary: emptySummary };
  }

  const sessionKind = resolveStructuralSessionKind(
    settings.sessionMode,
    params.provider ?? candles[0]?.provider,
    params.symbol ?? candles[0]?.symbol,
    candles[0]?.instrumentId,
  );

  // 1. Single-pass bucket candles into Trading Days, ISO Weeks, and Calendar Months
  const days: DayBucket[] = [];
  const weeks: PeriodBucket[] = [];
  const months: PeriodBucket[] = [];

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (!Number.isFinite(c.openTimeMs) || !Number.isFinite(c.high) || !Number.isFinite(c.low)) {
      continue;
    }
    const sec = Math.floor(c.openTimeMs / 1000);
    const { key: dayKey, dayStartMs } = getTradingDayKey(c.openTimeMs, sessionKind);
    const lastDay = days.length > 0 ? days[days.length - 1] : null;
    if (!lastDay || lastDay.dayKey !== dayKey) {
      days.push({
        dayKey,
        dayStartMs,
        startSec: sec,
        endSec: sec,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        candles: [c],
      });
    } else {
      lastDay.endSec = sec;
      if (c.high > lastDay.high) lastDay.high = c.high;
      if (c.low < lastDay.low) lastDay.low = c.low;
      lastDay.close = c.close;
      lastDay.candles.push(c);
    }

    const weekKey = getIsoWeekKey(c.openTimeMs, sessionKind);
    const lastWeek = weeks.length > 0 ? weeks[weeks.length - 1] : null;
    if (!lastWeek || lastWeek.key !== weekKey) {
      weeks.push({ key: weekKey, startSec: sec, endSec: sec, high: c.high, low: c.low });
    } else {
      lastWeek.endSec = sec;
      if (c.high > lastWeek.high) lastWeek.high = c.high;
      if (c.low < lastWeek.low) lastWeek.low = c.low;
    }

    const monthKey = getMonthKey(c.openTimeMs, sessionKind);
    const lastMonth = months.length > 0 ? months[months.length - 1] : null;
    if (!lastMonth || lastMonth.key !== monthKey) {
      months.push({ key: monthKey, startSec: sec, endSec: sec, high: c.high, low: c.low });
    } else {
      lastMonth.endSec = sec;
      if (c.high > lastMonth.high) lastMonth.high = c.high;
      if (c.low < lastMonth.low) lastMonth.low = c.low;
    }
  }

  const levels: HorizontalLevelSegment[] = [];
  const zones: KeyLevelZone[] = [];
  const summary = { ...emptySummary };
  const lastCandleSec = Math.floor(candles[candles.length - 1].openTimeMs / 1000);
  const maxDays = Math.max(1, Math.min(10, Math.round(settings.maxHistoricalDays || 3)));
  const firstRenderDayIdx = Math.max(1, days.length - maxDays);

  // Rolling CPR widths for Narrow CPR detection
  const cprWidths: number[] = [];

  // 2. Daily derived levels: PDH/PDL/PDC, CPR (+ Narrow & Virgin CPR), Camarilla, ORB
  for (let dIdx = 1; dIdx < days.length; dIdx += 1) {
    const prev = days[dIdx - 1];
    const cur = days[dIdx];
    const isLatestDay = dIdx === days.length - 1;
    const withinWindow = dIdx >= firstRenderDayIdx;

    // CPR Math: P = (H+L+C)/3, BC = (H+L)/2, TC = (P - BC) + P
    const pivot = (prev.high + prev.low + prev.close) / 3;
    const rawBc = (prev.high + prev.low) / 2;
    const rawTc = pivot - rawBc + pivot;
    const cprTop = Math.max(rawTc, rawBc);
    const cprBottom = Math.min(rawTc, rawBc);
    const cprWidth = Math.max(0, cprTop - cprBottom);
    const medianWidth =
      cprWidths.length >= 3
        ? [...cprWidths].sort((a, b) => a - b)[Math.floor(cprWidths.length / 2)]
        : 0;
    const isNarrowCpr =
      pivot > 0 &&
      (cprWidth / pivot < 0.0025 || (medianWidth > 0 && cprWidth < medianWidth * 0.55));
    cprWidths.push(cprWidth);

    // Check if this day's CPR was untouched during `cur` day -> Virgin CPR candidate!
    let touchedInSession = false;
    for (let k = 0; k < cur.candles.length; k += 1) {
      const bar = cur.candles[k];
      if (bar.low <= cprTop && bar.high >= cprBottom) {
        touchedInSession = true;
        break;
      }
    }

    if (settings.showVirginCpr && !isLatestDay && !touchedInSession && cprTop > cprBottom) {
      // Check if ANY subsequent day mitigated this Virgin CPR
      let mitigatedSec: number | null = null;
      for (let f = dIdx + 1; f < days.length && mitigatedSec === null; f += 1) {
        const futureDay = days[f];
        if (futureDay.low <= cprTop && futureDay.high >= cprBottom) {
          for (let k = 0; k < futureDay.candles.length; k += 1) {
            const bar = futureDay.candles[k];
            if (bar.low <= cprTop && bar.high >= cprBottom) {
              mitigatedSec = Math.floor(bar.openTimeMs / 1000);
              break;
            }
          }
        }
      }
      if (mitigatedSec === null) {
        summary.virginCprCount += 1;
        zones.push({
          id: `vcpr:${cur.dayKey}`,
          kind: 'VIRGIN_CPR',
          label: `Virgin CPR (${cur.dayKey.slice(5)})`,
          topPrice: cprTop,
          bottomPrice: cprBottom,
          startTimeSec: cur.startSec,
          endTimeSec: lastCandleSec,
          extendRight: true,
          color: '#F59E0B',
        });
      }
    }

    if (!withinWindow) continue;

    if (settings.showPdhPdlPdc) {
      levels.push(
        {
          id: `pdh:${cur.dayKey}`,
          kind: 'PDH',
          label: 'PDH',
          price: prev.high,
          startTimeSec: cur.startSec,
          endTimeSec: cur.endSec,
          extendRight: isLatestDay,
          color: '#22C55E',
          dashed: false,
          lineWidth: 1.4,
        },
        {
          id: `pdl:${cur.dayKey}`,
          kind: 'PDL',
          label: 'PDL',
          price: prev.low,
          startTimeSec: cur.startSec,
          endTimeSec: cur.endSec,
          extendRight: isLatestDay,
          color: '#EF4444',
          dashed: false,
          lineWidth: 1.4,
        },
        {
          id: `pdc:${cur.dayKey}`,
          kind: 'PDC',
          label: 'PDC',
          price: prev.close,
          startTimeSec: cur.startSec,
          endTimeSec: cur.endSec,
          extendRight: isLatestDay,
          color: '#94A3B8',
          dashed: true,
          lineWidth: 1.1,
        },
      );
    }

    if (settings.showCpr) {
      zones.push({
        id: `cpr-band:${cur.dayKey}`,
        kind: 'CPR_BAND',
        label: isNarrowCpr ? 'Narrow CPR' : 'CPR',
        topPrice: cprTop,
        bottomPrice: cprBottom,
        startTimeSec: cur.startSec,
        endTimeSec: cur.endSec,
        extendRight: isLatestDay,
        isNarrow: isNarrowCpr,
        color: isNarrowCpr ? '#A855F7' : '#38BDF8',
      });
      levels.push(
        {
          id: `cpr-tc:${cur.dayKey}`,
          kind: 'CPR_TC',
          label: 'TC',
          price: cprTop,
          startTimeSec: cur.startSec,
          endTimeSec: cur.endSec,
          extendRight: isLatestDay,
          color: '#38BDF8',
          dashed: true,
          lineWidth: 1,
        },
        {
          id: `cpr-p:${cur.dayKey}`,
          kind: 'CPR_P',
          label: isNarrowCpr ? 'P (Narrow)' : 'CPR P',
          price: pivot,
          startTimeSec: cur.startSec,
          endTimeSec: cur.endSec,
          extendRight: isLatestDay,
          color: isNarrowCpr ? '#C084FC' : '#60A5FA',
          dashed: false,
          lineWidth: 1.4,
        },
        {
          id: `cpr-bc:${cur.dayKey}`,
          kind: 'CPR_BC',
          label: 'BC',
          price: cprBottom,
          startTimeSec: cur.startSec,
          endTimeSec: cur.endSec,
          extendRight: isLatestDay,
          color: '#38BDF8',
          dashed: true,
          lineWidth: 1,
        },
      );
    }

    if (settings.showCamarilla) {
      const range = Math.max(0, prev.high - prev.low);
      const h4 = prev.close + (range * 1.1) / 2;
      const h3 = prev.close + (range * 1.1) / 4;
      const l3 = prev.close - (range * 1.1) / 4;
      const l4 = prev.close - (range * 1.1) / 2;
      levels.push(
        {
          id: `cam-h4:${cur.dayKey}`,
          kind: 'CAM_H4',
          label: 'Cam H4',
          price: h4,
          startTimeSec: cur.startSec,
          endTimeSec: cur.endSec,
          extendRight: isLatestDay,
          color: '#F43F5E',
          dashed: false,
          lineWidth: 1.2,
        },
        {
          id: `cam-h3:${cur.dayKey}`,
          kind: 'CAM_H3',
          label: 'Cam H3',
          price: h3,
          startTimeSec: cur.startSec,
          endTimeSec: cur.endSec,
          extendRight: isLatestDay,
          color: '#FB923C',
          dashed: true,
          lineWidth: 1.1,
        },
        {
          id: `cam-l3:${cur.dayKey}`,
          kind: 'CAM_L3',
          label: 'Cam L3',
          price: l3,
          startTimeSec: cur.startSec,
          endTimeSec: cur.endSec,
          extendRight: isLatestDay,
          color: '#34D399',
          dashed: true,
          lineWidth: 1.1,
        },
        {
          id: `cam-l4:${cur.dayKey}`,
          kind: 'CAM_L4',
          label: 'Cam L4',
          price: l4,
          startTimeSec: cur.startSec,
          endTimeSec: cur.endSec,
          extendRight: isLatestDay,
          color: '#10B981',
          dashed: false,
          lineWidth: 1.2,
        },
      );
      if (isLatestDay) {
        summary.camH4 = h4;
        summary.camH3 = h3;
        summary.camL3 = l3;
        summary.camL4 = l4;
      }
    }

    if (isLatestDay) {
      summary.pdh = prev.high;
      summary.pdl = prev.low;
      summary.pdc = prev.close;
      summary.cprPivot = pivot;
      summary.cprTop = cprTop;
      summary.cprBottom = cprBottom;
      summary.isNarrowCpr = isNarrowCpr;
    }
  }

  // 3. Opening Range Breakout (ORB) — works even when only 1 day is loaded!
  if (settings.showOrb && days.length > 0) {
    const orbWindowMs = settings.orbMinutes * 60_000;
    const orbStartIdx = Math.max(0, days.length - maxDays);
    for (let dIdx = orbStartIdx; dIdx < days.length; dIdx += 1) {
      const cur = days[dIdx];
      if (cur.candles.length < 2) continue;
      const anchorStartMs = cur.candles[0].openTimeMs;
      const orbEndMs = anchorStartMs + orbWindowMs;
      let orh = -Infinity;
      let orl = Infinity;
      let count = 0;
      for (let k = 0; k < cur.candles.length; k += 1) {
        const bar = cur.candles[k];
        if (bar.openTimeMs < orbEndMs || count === 0) {
          if (bar.high > orh) orh = bar.high;
          if (bar.low < orl) orl = bar.low;
          count += 1;
        } else {
          break;
        }
      }
      if (count > 0 && Number.isFinite(orh) && Number.isFinite(orl) && orh >= orl) {
        const isLatestDay = dIdx === days.length - 1;
        zones.push({
          id: `orb-band:${cur.dayKey}`,
          kind: 'ORB_BAND',
          label: `ORB ${settings.orbMinutes}m`,
          topPrice: orh,
          bottomPrice: orl,
          startTimeSec: cur.startSec,
          endTimeSec: cur.endSec,
          extendRight: isLatestDay,
          color: '#EAB308',
        });
        levels.push(
          {
            id: `orh:${cur.dayKey}`,
            kind: 'ORH',
            label: `ORH (${settings.orbMinutes}m)`,
            price: orh,
            startTimeSec: cur.startSec,
            endTimeSec: cur.endSec,
            extendRight: isLatestDay,
            color: '#FACC15',
            dashed: true,
            lineWidth: 1.2,
          },
          {
            id: `orl:${cur.dayKey}`,
            kind: 'ORL',
            label: `ORL (${settings.orbMinutes}m)`,
            price: orl,
            startTimeSec: cur.startSec,
            endTimeSec: cur.endSec,
            extendRight: isLatestDay,
            color: '#FACC15',
            dashed: true,
            lineWidth: 1.2,
          },
        );
        if (isLatestDay) {
          summary.orh = orh;
          summary.orl = orl;
        }
      }
    }
  }

  // 4. Previous Week High / Low (PWH / PWL)
  if (settings.showPwhPwl && weeks.length >= 2) {
    const prevWeek = weeks[weeks.length - 2];
    const curWeek = weeks[weeks.length - 1];
    summary.pwh = prevWeek.high;
    summary.pwl = prevWeek.low;
    levels.push(
      {
        id: `pwh:${curWeek.key}`,
        kind: 'PWH',
        label: 'PWH',
        price: prevWeek.high,
        startTimeSec: curWeek.startSec,
        endTimeSec: lastCandleSec,
        extendRight: true,
        color: '#818CF8',
        dashed: false,
        lineWidth: 1.6,
      },
      {
        id: `pwl:${curWeek.key}`,
        kind: 'PWL',
        label: 'PWL',
        price: prevWeek.low,
        startTimeSec: curWeek.startSec,
        endTimeSec: lastCandleSec,
        extendRight: true,
        color: '#C084FC',
        dashed: false,
        lineWidth: 1.6,
      },
    );
  }

  // 5. Previous Month High / Low (PMH / PML)
  if (settings.showPmhPml && months.length >= 2) {
    const prevMonth = months[months.length - 2];
    const curMonth = months[months.length - 1];
    summary.pmh = prevMonth.high;
    summary.pml = prevMonth.low;
    levels.push(
      {
        id: `pmh:${curMonth.key}`,
        kind: 'PMH',
        label: 'PMH',
        price: prevMonth.high,
        startTimeSec: curMonth.startSec,
        endTimeSec: lastCandleSec,
        extendRight: true,
        color: '#F472B6',
        dashed: false,
        lineWidth: 1.8,
      },
      {
        id: `pml:${curMonth.key}`,
        kind: 'PML',
        label: 'PML',
        price: prevMonth.low,
        startTimeSec: curMonth.startSec,
        endTimeSec: lastCandleSec,
        extendRight: true,
        color: '#FB7185',
        dashed: false,
        lineWidth: 1.8,
      },
    );
  }

  return { levels, zones, latestSummary: summary };
}
