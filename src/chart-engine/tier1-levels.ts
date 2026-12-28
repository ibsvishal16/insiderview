/**
 * Tier 1 Institutional Session-Level Engines:
 *  1. CPR (Central Pivot Range) + Standard / Camarilla / Fibonacci Pivots + Virgin CPR
 *  2. Previous Day / Week / Month High-Low-Close (PDH / PDL / PDC, PWH / PWL, PMH / PML)
 *  3. Opening Range Breakout (ORB — 5m / 15m / 30m / 1h + 50% Mid + ±1R / ±2R Targets)
 *
 * Pure, deterministic, replay-safe calculations supporting Indian NSE/MCX (IST),
 * Crypto (UTC), Forex/US (New York / London), and Auto session detection.
 */

import type {
  CanonicalCandle,
  CprPivotsSettings,
  OrbSettings,
  PrevHighLowSettings,
  SessionTimezoneMode,
} from '../types/market';

const MS_PER_MIN = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MIN;
const MS_PER_DAY = 24 * MS_PER_HOUR;

export interface SessionContextHint {
  provider?: string;
  symbol?: string;
  instrumentId?: string;
}

export function resolveEffectiveSessionTimezone(
  mode: SessionTimezoneMode,
  hint?: SessionContextHint,
): 'ist' | 'utc' | 'ny' | 'london' {
  if (mode !== 'auto') return mode;
  const prov = (hint?.provider || '').toUpperCase();
  const id = (hint?.instrumentId || '').toUpperCase();
  const sym = (hint?.symbol || '').toUpperCase();
  if (
    prov.includes('FYERS') ||
    id.includes('NSE:') ||
    id.includes('BSE:') ||
    id.includes('MCX:') ||
    sym.includes('NIFTY') ||
    sym.includes('SENSEX')
  ) {
    return 'ist';
  }
  if (prov.includes('EXNESS') || id.includes('FOREX') || sym === 'XAUUSD' || sym === 'EURUSD') {
    return 'ny';
  }
  return 'utc';
}

function getTzOffsetMinutes(tz: 'ist' | 'utc' | 'ny' | 'london'): number {
  if (tz === 'ist') return 330; // UTC+5:30
  if (tz === 'ny') return -300; // EST baseline (UTC-5)
  return 0; // UTC / London
}

function getLocalParts(utcMs: number, tz: 'ist' | 'utc' | 'ny' | 'london'): {
  year: number;
  month: number;
  day: number;
  dow: number; // 0=Sun..6=Sat
  minutesOfDay: number;
  dayKey: string;
  weekKey: string;
  monthKey: string;
} {
  const offsetMs = getTzOffsetMinutes(tz) * MS_PER_MIN;
  const d = new Date(utcMs + offsetMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const dow = d.getUTCDay();
  const minutesOfDay = d.getUTCHours() * 60 + d.getUTCMinutes();
  const pad = (n: number) => String(n).padStart(2, '0');
  const dayKey = `${year}-${pad(month + 1)}-${pad(day)}`;
  const monthKey = `${year}-${pad(month + 1)}`;

  // ISO Monday-based week key
  const mondayShift = dow === 0 ? -6 : 1 - dow;
  const mondayMs = Date.UTC(year, month, day + mondayShift);
  const mon = new Date(mondayMs);
  const weekKey = `${mon.getUTCFullYear()}-${pad(mon.getUTCMonth() + 1)}-${pad(mon.getUTCDate())}`;

  return { year, month, day, dow, minutesOfDay, dayKey, weekKey, monthKey };
}

interface AggregatedPeriodBar {
  key: string;
  startTimeMs: number;
  endTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

function aggregateByPeriodKey(
  candles: readonly CanonicalCandle[],
  tz: 'ist' | 'utc' | 'ny' | 'london',
  granularity: 'daily' | 'weekly' | 'monthly',
  maxTimeMs: number,
): AggregatedPeriodBar[] {
  const map = new Map<string, AggregatedPeriodBar>();
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (!c || !Number.isFinite(c.openTimeMs) || c.openTimeMs > maxTimeMs) continue;
    if (!Number.isFinite(c.high) || !Number.isFinite(c.low) || !Number.isFinite(c.close)) continue;
    if (c.high <= 0 || c.low <= 0 || c.close <= 0) continue;
    // Preserve canonical calendar trading date for midnight-UTC 1D bars so negative
    // timezone offsets (e.g., NY UTC-5) never shift a daily bar back into the prior day.
    const effectiveTz =
      c.timeframe === '1D' && c.openTimeMs % MS_PER_DAY === 0 ? 'utc' : tz;
    const parts = getLocalParts(c.openTimeMs, effectiveTz);
    const key =
      granularity === 'daily'
        ? parts.dayKey
        : granularity === 'weekly'
          ? parts.weekKey
          : parts.monthKey;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        key,
        startTimeMs: c.openTimeMs,
        endTimeMs: c.openTimeMs,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      });
    } else {
      if (c.openTimeMs < existing.startTimeMs) {
        existing.startTimeMs = c.openTimeMs;
        existing.open = c.open;
      }
      if (c.openTimeMs >= existing.endTimeMs) {
        existing.endTimeMs = c.openTimeMs;
        existing.close = c.close;
      }
      if (c.high > existing.high) existing.high = c.high;
      if (c.low < existing.low) existing.low = c.low;
    }
  }
  return Array.from(map.values()).sort((a, b) => a.startTimeMs - b.startTimeMs);
}

function resolveLatestCandleTime(
  chartCandles: readonly CanonicalCandle[],
  dailyCandles: readonly CanonicalCandle[],
  isReplayActive: boolean,
): { maxTimeMs: number; referencePrice: number } {
  let maxTimeMs = 0;
  let referencePrice = 0;
  for (let i = chartCandles.length - 1; i >= 0; i -= 1) {
    const c = chartCandles[i];
    if (c && Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0) {
      maxTimeMs = c.openTimeMs;
      referencePrice = c.close;
      break;
    }
  }
  if (!isReplayActive && maxTimeMs === 0) {
    for (let i = dailyCandles.length - 1; i >= 0; i -= 1) {
      const c = dailyCandles[i];
      if (c && Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0) {
        maxTimeMs = c.openTimeMs;
        referencePrice = c.close;
        break;
      }
    }
  }
  return { maxTimeMs, referencePrice };
}

// ---------------------------------------------------------------------------
// 1. CPR (Central Pivot Range) + Standard / Camarilla / Fibonacci Pivots
// ---------------------------------------------------------------------------

export interface CprComputedLevel {
  key: string;
  label: string;
  price: number;
  group: 'cpr' | 'pivot' | 'resistance' | 'support' | 'virgin';
}

export interface CprComputedResult {
  periodKey: string;
  sessionStartSec: number;
  autoPrevHigh: number;
  autoPrevLow: number;
  autoPrevClose: number;
  prevHigh: number;
  prevLow: number;
  prevClose: number;
  pivot: number;
  bc: number;
  tc: number;
  cprWidthPct: number;
  isNarrowCpr: boolean;
  virginCpr: { tc: number; bc: number; pivot: number; periodKey: string } | null;
  levels: CprComputedLevel[];
}

export function computeCprPivots(params: {
  dailyCandles: readonly CanonicalCandle[];
  chartCandles: readonly CanonicalCandle[];
  settings: CprPivotsSettings;
  hint?: SessionContextHint;
  isReplayActive?: boolean;
}): CprComputedResult | null {
  const { dailyCandles, chartCandles, settings, hint, isReplayActive = false } = params;
  const tz = resolveEffectiveSessionTimezone(settings.sessionTimezone, hint);
  const { maxTimeMs } = resolveLatestCandleTime(chartCandles, dailyCandles, isReplayActive);
  if (maxTimeMs <= 0) return null;

  const source = !isReplayActive && dailyCandles.length >= 2 ? dailyCandles : chartCandles;
  const periods = aggregateByPeriodKey(source, tz, settings.period, maxTimeMs);
  if (periods.length < 2) {
    // Fallback to chartCandles if dailyCandles didn't yield >= 2 periods
    const fallbackPeriods =
      source !== chartCandles ? aggregateByPeriodKey(chartCandles, tz, settings.period, maxTimeMs) : periods;
    if (fallbackPeriods.length < 2) return null;
    periods.splice(0, periods.length, ...fallbackPeriods);
  }

  const currentPeriod = periods[periods.length - 1];
  const prevPeriod = periods[periods.length - 2];

  // Find actual start time of current session in chartCandles so "From Session Start" anchors cleanly
  let sessionStartSec = Math.floor(currentPeriod.startTimeMs / 1000);
  for (let i = chartCandles.length - 1; i >= 0; i -= 1) {
    const c = chartCandles[i];
    if (!c || !Number.isFinite(c.openTimeMs)) continue;
    const p = getLocalParts(c.openTimeMs, tz);
    const k =
      settings.period === 'daily' ? p.dayKey : settings.period === 'weekly' ? p.weekKey : p.monthKey;
    if (k === currentPeriod.key) {
      sessionStartSec = Math.floor(c.openTimeMs / 1000);
    } else if (c.openTimeMs < currentPeriod.startTimeMs) {
      break;
    }
  }

  const autoPrevHigh = prevPeriod.high;
  const autoPrevLow = prevPeriod.low;
  const autoPrevClose = prevPeriod.close;

  const isCustom = settings.coordinateMode === 'custom';
  const rawH =
    isCustom && settings.customPrevHigh !== null && settings.customPrevHigh > 0
      ? settings.customPrevHigh
      : autoPrevHigh;
  const rawL =
    isCustom && settings.customPrevLow !== null && settings.customPrevLow > 0
      ? settings.customPrevLow
      : autoPrevLow;
  const h = Math.max(rawH, rawL);
  const l = Math.min(rawH, rawL);
  const c =
    isCustom && settings.customPrevClose !== null && settings.customPrevClose > 0
      ? settings.customPrevClose
      : autoPrevClose;

  const pp = (h + l + c) / 3;
  const rawBc = (h + l) / 2;
  const rawTc = pp - rawBc + pp;
  const tc = Math.max(rawTc, rawBc);
  const bc = Math.min(rawTc, rawBc);
  const range = Math.max(0, h - l);
  const cprWidthPct = pp > 0 ? ((tc - bc) / pp) * 100 : 0;
  const isNarrowCpr = cprWidthPct < 0.25;

  const levels: CprComputedLevel[] = [];
  const pfx = settings.period === 'weekly' ? 'W-' : settings.period === 'monthly' ? 'M-' : '';

  if (settings.cprLine.enabled) {
    levels.push(
      { key: 'tc', label: `${pfx}TC`, price: tc, group: 'cpr' },
      { key: 'bc', label: `${pfx}BC`, price: bc, group: 'cpr' },
    );
  }
  if (settings.pivotLine.enabled) {
    levels.push({ key: 'pp', label: `${pfx}${settings.pivotLine.labelText || 'PP'}`, price: pp, group: 'pivot' });
  }

  if (settings.pivotMethod === 'cpr_standard') {
    const r1 = 2 * pp - l;
    const s1 = 2 * pp - h;
    const r2 = pp + range;
    const s2 = pp - range;
    const r3 = h + 2 * (pp - l);
    const s3 = l - 2 * (h - pp);
    if (settings.resistanceLine.enabled) {
      levels.push(
        { key: 'r1', label: `${pfx}R1`, price: r1, group: 'resistance' },
        { key: 'r2', label: `${pfx}R2`, price: r2, group: 'resistance' },
      );
      if (settings.showS3R3) levels.push({ key: 'r3', label: `${pfx}R3`, price: r3, group: 'resistance' });
    }
    if (settings.supportLine.enabled) {
      levels.push(
        { key: 's1', label: `${pfx}S1`, price: s1, group: 'support' },
        { key: 's2', label: `${pfx}S2`, price: s2, group: 'support' },
      );
      if (settings.showS3R3) levels.push({ key: 's3', label: `${pfx}S3`, price: s3, group: 'support' });
    }
  } else if (settings.pivotMethod === 'camarilla') {
    const r1 = c + (range * 1.1) / 12;
    const r2 = c + (range * 1.1) / 6;
    const r3 = c + (range * 1.1) / 4;
    const r4 = c + (range * 1.1) / 2;
    const s1 = c - (range * 1.1) / 12;
    const s2 = c - (range * 1.1) / 6;
    const s3 = c - (range * 1.1) / 4;
    const s4 = c - (range * 1.1) / 2;
    if (settings.resistanceLine.enabled) {
      levels.push(
        { key: 'r1', label: `${pfx}Cam R1`, price: r1, group: 'resistance' },
        { key: 'r2', label: `${pfx}Cam R2`, price: r2, group: 'resistance' },
        { key: 'r3', label: `${pfx}Cam R3`, price: r3, group: 'resistance' },
      );
      if (settings.showS3R3) levels.push({ key: 'r4', label: `${pfx}Cam R4`, price: r4, group: 'resistance' });
    }
    if (settings.supportLine.enabled) {
      levels.push(
        { key: 's1', label: `${pfx}Cam S1`, price: s1, group: 'support' },
        { key: 's2', label: `${pfx}Cam S2`, price: s2, group: 'support' },
        { key: 's3', label: `${pfx}Cam S3`, price: s3, group: 'support' },
      );
      if (settings.showS3R3) levels.push({ key: 's4', label: `${pfx}Cam S4`, price: s4, group: 'support' });
    }
  } else if (settings.pivotMethod === 'fibonacci') {
    const r1 = pp + 0.382 * range;
    const r2 = pp + 0.618 * range;
    const r3 = pp + 1.0 * range;
    const s1 = pp - 0.382 * range;
    const s2 = pp - 0.618 * range;
    const s3 = pp - 1.0 * range;
    if (settings.resistanceLine.enabled) {
      levels.push(
        { key: 'r1', label: `${pfx}Fib R1`, price: r1, group: 'resistance' },
        { key: 'r2', label: `${pfx}Fib R2`, price: r2, group: 'resistance' },
      );
      if (settings.showS3R3) levels.push({ key: 'r3', label: `${pfx}Fib R3`, price: r3, group: 'resistance' });
    }
    if (settings.supportLine.enabled) {
      levels.push(
        { key: 's1', label: `${pfx}Fib S1`, price: s1, group: 'support' },
        { key: 's2', label: `${pfx}Fib S2`, price: s2, group: 'support' },
      );
      if (settings.showS3R3) levels.push({ key: 's3', label: `${pfx}Fib S3`, price: s3, group: 'support' });
    }
  }

  // Virgin CPR detection: check if previous session's CPR (computed from periods[n-3]) was untouched during prevPeriod
  let virginCpr: CprComputedResult['virginCpr'] = null;
  if (settings.showVirginCpr && settings.virginCprLine.enabled && periods.length >= 3) {
    const prevPrev = periods[periods.length - 3];
    const vPp = (prevPrev.high + prevPrev.low + prevPrev.close) / 3;
    const vRawBc = (prevPrev.high + prevPrev.low) / 2;
    const vRawTc = vPp - vRawBc + vPp;
    const vTc = Math.max(vRawTc, vRawBc);
    const vBc = Math.min(vRawTc, vRawBc);
    const touched = prevPeriod.low <= vTc && prevPeriod.high >= vBc;
    if (!touched) {
      virginCpr = { tc: vTc, bc: vBc, pivot: vPp, periodKey: prevPeriod.key };
      levels.push({
        key: 'virgin_cpr',
        label: settings.virginCprLine.labelText || 'Virgin CPR',
        price: vPp,
        group: 'virgin',
      });
    }
  }

  return {
    periodKey: currentPeriod.key,
    sessionStartSec,
    autoPrevHigh,
    autoPrevLow,
    autoPrevClose,
    prevHigh: h,
    prevLow: l,
    prevClose: c,
    pivot: pp,
    bc,
    tc,
    cprWidthPct,
    isNarrowCpr,
    virginCpr,
    levels,
  };
}

// ---------------------------------------------------------------------------
// 2. Previous Day / Week / Month High-Low-Close (PDH/PDL/PDC, PWH/PWL, PMH/PML)
// ---------------------------------------------------------------------------

export interface PrevHighLowComputedResult {
  referencePrice: number;
  autoPdh: number | null;
  autoPdl: number | null;
  autoPdc: number | null;
  autoPwh: number | null;
  autoPwl: number | null;
  autoPmh: number | null;
  autoPml: number | null;
  pdh: number | null;
  pdl: number | null;
  pdc: number | null;
  pwh: number | null;
  pwl: number | null;
  pmh: number | null;
  pml: number | null;
  daySessionStartSec: number;
  weekSessionStartSec: number;
  monthSessionStartSec: number;
}

export function computePrevHighLowLevels(params: {
  dailyCandles: readonly CanonicalCandle[];
  chartCandles: readonly CanonicalCandle[];
  settings: PrevHighLowSettings;
  livePrice?: number | null;
  hint?: SessionContextHint;
  isReplayActive?: boolean;
}): PrevHighLowComputedResult | null {
  const { dailyCandles, chartCandles, settings, livePrice, hint, isReplayActive = false } = params;
  const tz = resolveEffectiveSessionTimezone(settings.sessionTimezone, hint);
  const { maxTimeMs, referencePrice: baseRef } = resolveLatestCandleTime(
    chartCandles,
    dailyCandles,
    isReplayActive,
  );
  if (maxTimeMs <= 0) return null;

  const referencePrice =
    !isReplayActive && typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0
      ? livePrice
      : baseRef;

  const source = !isReplayActive && dailyCandles.length >= 2 ? dailyCandles : chartCandles;
  const days = aggregateByPeriodKey(source, tz, 'daily', maxTimeMs);
  const weeks = aggregateByPeriodKey(source, tz, 'weekly', maxTimeMs);
  const months = aggregateByPeriodKey(source, tz, 'monthly', maxTimeMs);

  const prevDay = days.length >= 2 ? days[days.length - 2] : null;
  const currDay = days.length >= 1 ? days[days.length - 1] : null;
  const prevWeek = weeks.length >= 2 ? weeks[weeks.length - 2] : null;
  const currWeek = weeks.length >= 1 ? weeks[weeks.length - 1] : null;
  const prevMonth = months.length >= 2 ? months[months.length - 2] : null;
  const currMonth = months.length >= 1 ? months[months.length - 1] : null;

  const isCustom = settings.coordinateMode === 'custom';
  const pick = (customVal: number | null, autoVal: number | null): number | null =>
    isCustom && customVal !== null && Number.isFinite(customVal) && customVal > 0 ? customVal : autoVal;

  const autoPdh = prevDay?.high ?? null;
  const autoPdl = prevDay?.low ?? null;
  const autoPdc = prevDay?.close ?? null;
  const autoPwh = prevWeek?.high ?? null;
  const autoPwl = prevWeek?.low ?? null;
  const autoPmh = prevMonth?.high ?? null;
  const autoPml = prevMonth?.low ?? null;

  const pdh = pick(settings.customPdh, autoPdh);
  const pdl = pick(settings.customPdl, autoPdl);
  const pdc = pick(settings.customPdc, autoPdc);
  const pwh = pick(settings.customPwh, autoPwh);
  const pwl = pick(settings.customPwl, autoPwl);
  const pmh = pick(settings.customPmh, autoPmh);
  const pml = pick(settings.customPml, autoPml);

  if (pdh === null && pdl === null && pwh === null && pwl === null && pmh === null && pml === null) {
    return null;
  }

  return {
    referencePrice,
    autoPdh,
    autoPdl,
    autoPdc,
    autoPwh,
    autoPwl,
    autoPmh,
    autoPml,
    pdh,
    pdl,
    pdc,
    pwh,
    pwl,
    pmh,
    pml,
    daySessionStartSec: Math.floor((currDay?.startTimeMs ?? maxTimeMs) / 1000),
    weekSessionStartSec: Math.floor((currWeek?.startTimeMs ?? maxTimeMs) / 1000),
    monthSessionStartSec: Math.floor((currMonth?.startTimeMs ?? maxTimeMs) / 1000),
  };
}

// ---------------------------------------------------------------------------
// 3. Opening Range Breakout (ORB — 5m / 15m / 30m / 1h + Box + ±1R/±2R Targets)
// ---------------------------------------------------------------------------

export interface OrbComputedResult {
  sessionKey: string;
  rangeStartSec: number;
  rangeEndSec: number;
  lastOrbBarSec: number;
  autoOrh: number;
  autoOrl: number;
  orh: number;
  orl: number;
  orm: number;
  rangeSize: number;
  targetUp1: number;
  targetUp2: number;
  targetDown1: number;
  targetDown2: number;
  breakoutState: 'above' | 'below' | 'inside';
}

function getSessionOpenMinute(tz: 'ist' | 'utc' | 'ny' | 'london'): number {
  if (tz === 'ist') return 9 * 60 + 15; // NSE / BSE 09:15 IST
  if (tz === 'ny') return 9 * 60 + 30; // US / NY Open 09:30 EST
  if (tz === 'london') return 8 * 60; // London 08:00 UTC
  return 0; // Crypto UTC 00:00
}

export function computeOrbLevels(params: {
  chartCandles: readonly CanonicalCandle[];
  settings: OrbSettings;
  livePrice?: number | null;
  hint?: SessionContextHint;
  isReplayActive?: boolean;
}): OrbComputedResult | null {
  const { chartCandles, settings, livePrice, hint, isReplayActive = false } = params;
  if (chartCandles.length === 0) return null;

  const tz = resolveEffectiveSessionTimezone(settings.sessionTimezone, hint);
  const openMin = getSessionOpenMinute(tz);
  const durationMs = Math.max(5, settings.durationMinutes) * MS_PER_MIN;

  // Find latest valid candle
  let latestCandle: CanonicalCandle | null = null;
  for (let i = chartCandles.length - 1; i >= 0; i -= 1) {
    const c = chartCandles[i];
    if (c && Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0) {
      latestCandle = c;
      break;
    }
  }
  if (!latestCandle) return null;

  const latestParts = getLocalParts(latestCandle.openTimeMs, tz);
  const sessionKey = latestParts.dayKey;

  // Collect all candles belonging to the latest trading day
  const todayCandles: CanonicalCandle[] = [];
  for (let i = chartCandles.length - 1; i >= 0; i -= 1) {
    const c = chartCandles[i];
    if (!c || !Number.isFinite(c.openTimeMs)) continue;
    const p = getLocalParts(c.openTimeMs, tz);
    if (p.dayKey === sessionKey) {
      todayCandles.push(c);
    } else if (c.openTimeMs < latestCandle.openTimeMs - MS_PER_DAY) {
      break;
    }
  }
  todayCandles.reverse();
  if (todayCandles.length === 0) return null;

  // Determine the opening bar of this session: first candle at or after session open minute (fallback: first candle of the day)
  let anchorCandle = todayCandles[0];
  for (let i = 0; i < todayCandles.length; i += 1) {
    const p = getLocalParts(todayCandles[i].openTimeMs, tz);
    if (p.minutesOfDay >= openMin) {
      anchorCandle = todayCandles[i];
      break;
    }
  }

  const rangeStartMs = anchorCandle.openTimeMs;
  const rangeEndMs = rangeStartMs + durationMs;

  let autoOrh = -Infinity;
  let autoOrl = Infinity;
  let lastOrbBarMs = rangeStartMs;

  for (let i = 0; i < todayCandles.length; i += 1) {
    const c = todayCandles[i];
    if (c.openTimeMs < rangeStartMs) continue;
    if (c.openTimeMs >= rangeEndMs && i > 0 && Number.isFinite(autoOrh)) break;
    if (Number.isFinite(c.high) && c.high > autoOrh) autoOrh = c.high;
    if (Number.isFinite(c.low) && c.low < autoOrl) autoOrl = c.low;
    lastOrbBarMs = c.openTimeMs;
  }

  if (!Number.isFinite(autoOrh) || !Number.isFinite(autoOrl) || autoOrh <= 0 || autoOrl <= 0) {
    return null;
  }

  const isCustom = settings.coordinateMode === 'custom';
  const rawOrh =
    isCustom && settings.customOrh !== null && settings.customOrh > 0 ? settings.customOrh : autoOrh;
  const rawOrl =
    isCustom && settings.customOrl !== null && settings.customOrl > 0 ? settings.customOrl : autoOrl;
  const orh = Math.max(rawOrh, rawOrl);
  const orl = Math.min(rawOrh, rawOrl);

  const orm = (orh + orl) / 2;
  const rangeSize = Math.max(0, orh - orl);
  const mult1 = Math.max(0.25, Math.min(5, settings.targetMultiplier1 || 1));
  const mult2 = Math.max(0.5, Math.min(10, settings.targetMultiplier2 || 2));

  const refPrice =
    !isReplayActive && typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0
      ? livePrice
      : latestCandle.close;
  const breakoutState: OrbComputedResult['breakoutState'] =
    refPrice > orh ? 'above' : refPrice < orl ? 'below' : 'inside';

  return {
    sessionKey,
    rangeStartSec: Math.floor(rangeStartMs / 1000),
    rangeEndSec: Math.floor(Math.max(lastOrbBarMs, rangeEndMs) / 1000),
    lastOrbBarSec: Math.floor(lastOrbBarMs / 1000),
    autoOrh,
    autoOrl,
    orh,
    orl,
    orm,
    rangeSize,
    targetUp1: orh + rangeSize * mult1,
    targetUp2: orh + rangeSize * mult2,
    targetDown1: Math.max(0, orl - rangeSize * mult1),
    targetDown2: Math.max(0, orl - rangeSize * mult2),
    breakoutState,
  };
}
