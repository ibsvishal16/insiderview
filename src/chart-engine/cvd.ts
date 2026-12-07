/**
 * Cumulative Volume Delta (CVD) Engine & Auto-Divergence Detector
 *
 * Mathematical Properties:
 * 1. Delta_t = AskVolume_t - BidVolume_t
 * 2. CVD_t = CVD_{t-1} + Delta_t (with optional UTC session reset at 00:00)
 * 3. Regular Divergence (Reversal / Exhaustion / Absorption):
 *    - Bearish: Price Higher High + CVD Lower High
 *    - Bullish: Price Lower Low + CVD Higher Low
 * 4. Hidden Divergence (Trend Continuation):
 *    - Bearish: Price Lower High + CVD Higher High
 *    - Bullish: Price Higher Low + CVD Lower Low
 */

import type { UTCTimestamp } from 'lightweight-charts';
import type { CanonicalCandle, FootprintCandle } from '../types/market';

export interface LinePoint {
  time: UTCTimestamp;
  value: number;
}

export interface CVDCandlePoint {
  time: UTCTimestamp;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type CVDDivergenceType =
  | 'REGULAR_BEARISH'
  | 'REGULAR_BULLISH'
  | 'HIDDEN_BEARISH'
  | 'HIDDEN_BULLISH';

export interface CVDDivergence {
  type: CVDDivergenceType;
  time: UTCTimestamp;
  price: number;
  cvd: number;
  prevTime: UTCTimestamp;
  prevPrice: number;
  prevCvd: number;
  label: string;
}

export interface CVDOpts {
  resetOnSession?: boolean; // default: true (resets at session open)
  sessionTimezone?: string; // 'UTC' | 'Asia/Kolkata' (09:15 IST) | 'America/New_York' | 'Europe/London' | 'Exchange'
  provider?: string;
  detectDivergence?: boolean; // default: false (signals on chart default off)
  detectHidden?: boolean; // default: true (hidden divergence included when signals are on)
  lookback?: number; // pivot lookback window, default: 5 (range 2 - 15)
  color?: string; // default: '#00BCD4' (cyan)
}

export interface CVDResult {
  cvdLine: LinePoint[];
  cvdCandles: CVDCandlePoint[];
  zeroLine: LinePoint[];
  divergences: CVDDivergence[];
  latestDelta: number;
  latestCVD: number;
  deltaProvenance: 'UNAVAILABLE' | 'ESTIMATED_OHLCV' | 'FOOTPRINT' | 'MIXED';
}

function toUtcSec(openTimeMs: number): UTCTimestamp {
  return Math.floor(openTimeMs / 1000) as UTCTimestamp;
}

const IST_NSE_OPEN_SHIFT_MS = (3 * 60 + 45) * 60_000; // 09:15 IST = 03:45 UTC
const DAY_MS = 86_400_000;

// Module-level cached Intl formatters & day-bucket string caches (eliminates per-candle GC churn)
const sessionDayFormatterCache = new Map<string, Intl.DateTimeFormat>();
const utcDayStringCache = new Map<number, string>();

function formatUtcDayIndex(dayIdx: number): string {
  let cached = utcDayStringCache.get(dayIdx);
  if (cached) return cached;
  cached = new Date(dayIdx * DAY_MS).toISOString().slice(0, 10);
  if (utcDayStringCache.size > 4096) {
    utcDayStringCache.clear();
  }
  utcDayStringCache.set(dayIdx, cached);
  return cached;
}

function getCachedSessionFormatter(tz: string): Intl.DateTimeFormat | null {
  if (sessionDayFormatterCache.has(tz)) {
    return sessionDayFormatterCache.get(tz)!;
  }
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    sessionDayFormatterCache.set(tz, fmt);
    return fmt;
  } catch {
    return null;
  }
}

/**
 * Resolves the canonical trading-session day key (`YYYY-MM-DD`) for VWAP and CVD resets.
 * - `'Asia/Kolkata'` (or `'Exchange'` on `FYERS`): resets at NSE/MCX 09:15 IST (03:45 UTC).
 * - `'America/New_York'` / `'Europe/London'`: resets on local exchange midnight.
 * - `'UTC'` (default): resets at 00:00 UTC.
 */
export function getSessionDayKey(
  timeMs: number,
  resetTimezone?: string,
  provider?: string,
): string {
  const tz =
    resetTimezone === 'Exchange'
      ? provider === 'FYERS'
        ? 'Asia/Kolkata'
        : 'UTC'
      : resetTimezone || 'UTC';

  if (tz === 'Asia/Kolkata') {
    return formatUtcDayIndex(Math.floor((timeMs - IST_NSE_OPEN_SHIFT_MS) / DAY_MS));
  }
  if (tz === 'America/New_York' || tz === 'Europe/London') {
    const fmt = getCachedSessionFormatter(tz);
    if (fmt) {
      return fmt.format(timeMs);
    }
    const offsetMs = tz === 'America/New_York' ? -5 * 3_600_000 : 0;
    return formatUtcDayIndex(Math.floor((timeMs + offsetMs) / DAY_MS));
  }
  return formatUtcDayIndex(Math.floor(timeMs / DAY_MS));
}

/**
 * Computes Cumulative Volume Delta series and detects institutional divergences.
 */
export function computeCVD(
  candles: readonly CanonicalCandle[],
  footprintMap?: Map<number, FootprintCandle>,
  options: CVDOpts = {}
): CVDResult {
  if (candles.length === 0) {
    return {
      cvdLine: [],
      cvdCandles: [],
      zeroLine: [],
      divergences: [],
      latestDelta: 0,
      latestCVD: 0,
      deltaProvenance: 'UNAVAILABLE',
    };
  }

  const resetOnSession = options.resetOnSession ?? true;
  const sessionTimezone = options.sessionTimezone ?? 'UTC';
  const provider = options.provider;
  const detectDivergence = options.detectDivergence ?? false;
  const detectHidden = options.detectHidden ?? true;
  const lookback = Math.max(2, Math.min(15, options.lookback ?? 5));

  const cvdLine: LinePoint[] = new Array(candles.length);
  const cvdCandles: CVDCandlePoint[] = new Array(candles.length);
  const zeroLine: LinePoint[] = new Array(candles.length);
  const cvdValues = new Float64Array(candles.length);
  const sessionKeys: string[] = new Array(candles.length);

  let runningCvd = 0;
  let lastSessionKey = '';
  let latestDelta = 0;
  let usedEstimatedDelta = false;
  let usedFootprintDelta = false;

  const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const timeSec = toUtcSec(c.openTimeMs);
    const currentSessionKey = getSessionDayKey(c.openTimeMs, sessionTimezone, provider);
    sessionKeys[i] = currentSessionKey;

    // Reset at configured session boundary (00:00 UTC or NSE 09:15 IST) if requested
    if (resetOnSession && lastSessionKey !== '' && currentSessionKey !== lastSessionKey) {
      runningCvd = 0;
    }
    lastSessionKey = currentSessionKey;
    const cvdOpen = runningCvd;

    // Determine bar delta:
    // Priority 1: Footprint cluster delta
    // Priority 2: Genuine exchange taker buyVolume / sellVolume on CanonicalCandle (when non-zero)
    // Priority 3: Intrabar OHLCV shape estimation (preserving fractional precision for BTC/ETH/PAXG)
    let delta = 0;
    const fpCandle = footprintMap?.get(c.openTimeMs) ?? footprintMap?.get(timeSec);
    const cBuyVol = typeof c.buyVolume === 'number' && Number.isFinite(c.buyVolume) ? c.buyVolume : 0;
    const cSellVol = typeof c.sellVolume === 'number' && Number.isFinite(c.sellVolume) ? c.sellVolume : 0;
    const hasCandleTakerSplit = cBuyVol + cSellVol > 0;

    if (fpCandle && Number.isFinite(fpCandle.candleDelta)) {
      delta = fpCandle.candleDelta;
      if (fpCandle.isEstimated) {
        usedEstimatedDelta = true;
      } else {
        usedFootprintDelta = true;
      }
    } else if (hasCandleTakerSplit) {
      delta = round6(cBuyVol - cSellVol);
      usedFootprintDelta = true;
    } else {
      // Intrabar estimated delta calculation:
      // Uses candle displacement and wick exhaustion ratio without integer truncation
      const range = c.high - c.low;
      const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 100;
      if (range > 0) {
        const body = c.close - c.open;
        // Directional delta factor (-1.0 to +1.0)
        const factor = body / range;
        delta = round6(vol * factor * 0.65);
      } else {
        delta = 0;
      }
      usedEstimatedDelta = true;
    }

    runningCvd = round6(runningCvd + delta);
    latestDelta = delta;

    // Derive intrabar CVD High/Low excursions from candle upper/lower rejection wicks
    const range = c.high - c.low;
    const bodyMax = Math.max(cvdOpen, runningCvd);
    const bodyMin = Math.min(cvdOpen, runningCvd);
    let cvdHigh = bodyMax;
    let cvdLow = bodyMin;
    if (range > 0) {
      const effVol = fpCandle
        ? fpCandle.totalVolume || Math.abs(delta) || 100
        : Number.isFinite(c.volume) && c.volume > 0
          ? c.volume
          : 100;
      const wickBase = Math.max(Math.abs(delta), effVol * 0.25);
      const upperRatio = Math.max(0, c.high - Math.max(c.open, c.close)) / range;
      const lowerRatio = Math.max(0, Math.min(c.open, c.close) - c.low) / range;
      cvdHigh = round6(bodyMax + upperRatio * wickBase * 0.65);
      cvdLow = round6(bodyMin - lowerRatio * wickBase * 0.65);
    }

    cvdLine[i] = { time: timeSec, value: runningCvd };
    cvdCandles[i] = {
      time: timeSec,
      open: cvdOpen,
      high: cvdHigh,
      low: cvdLow,
      close: runningCvd,
    };
    zeroLine[i] = { time: timeSec, value: 0 };
    cvdValues[i] = runningCvd;
  }

  // Auto-Divergence Detection across Pivot Swings
  const divergences: CVDDivergence[] = [];

  if (detectDivergence && candles.length >= lookback * 2 + 1) {
    const swingHighs: Array<{ idx: number; time: UTCTimestamp; price: number; cvd: number; sessionKey: string }> = [];
    const swingLows: Array<{ idx: number; time: UTCTimestamp; price: number; cvd: number; sessionKey: string }> = [];

    // Find local pivot highs and lows (right-strict tie-breaking avoids duplicate flat-top plateaus)
    for (let i = lookback; i < candles.length - lookback; i++) {
      const currentHigh = candles[i].high;
      const currentLow = candles[i].low;
      let isHigh = true;
      let isLow = true;

      for (let j = i - lookback; j <= i + lookback; j++) {
        if (j === i) continue;
        if (j > i ? candles[j].high >= currentHigh : candles[j].high > currentHigh) isHigh = false;
        if (j > i ? candles[j].low <= currentLow : candles[j].low < currentLow) isLow = false;
      }

      const t = toUtcSec(candles[i].openTimeMs);
      const cvdVal = cvdValues[i];
      const sessKey = sessionKeys[i];

      if (isHigh) {
        swingHighs.push({ idx: i, time: t, price: currentHigh, cvd: cvdVal, sessionKey: sessKey });
      }
      if (isLow) {
        swingLows.push({ idx: i, time: t, price: currentLow, cvd: cvdVal, sessionKey: sessKey });
      }
    }

    // Compare consecutive Swing Highs (Bearish Divergence check)
    for (let k = 1; k < swingHighs.length; k++) {
      const h1 = swingHighs[k - 1];
      const h2 = swingHighs[k];

      // Never compare reset CVD values across a session reset boundary
      if (resetOnSession && h1.sessionKey !== h2.sessionKey) continue;
      // Avoid comparing pivots too far apart (> 40 bars) or too close (< lookback)
      if (h2.idx - h1.idx > 40 || h2.idx - h1.idx < lookback) continue;

      // 1. Regular Bearish Divergence: Price Higher High, CVD Lower High
      if (h2.price > h1.price && h2.cvd < h1.cvd) {
        divergences.push({
          type: 'REGULAR_BEARISH',
          time: h2.time,
          price: h2.price,
          cvd: h2.cvd,
          prevTime: h1.time,
          prevPrice: h1.price,
          prevCvd: h1.cvd,
          label: 'Bearish Div',
        });
      }
      // 2. Hidden Bearish Divergence (only if detectHidden is enabled): Price Lower High, CVD Higher High
      else if (detectHidden && h2.price < h1.price && h2.cvd > h1.cvd) {
        divergences.push({
          type: 'HIDDEN_BEARISH',
          time: h2.time,
          price: h2.price,
          cvd: h2.cvd,
          prevTime: h1.time,
          prevPrice: h1.price,
          prevCvd: h1.cvd,
          label: 'H-Bearish Div',
        });
      }
    }

    // Compare consecutive Swing Lows (Bullish Divergence check)
    for (let k = 1; k < swingLows.length; k++) {
      const l1 = swingLows[k - 1];
      const l2 = swingLows[k];

      if (resetOnSession && l1.sessionKey !== l2.sessionKey) continue;
      if (l2.idx - l1.idx > 40 || l2.idx - l1.idx < lookback) continue;

      // 1. Regular Bullish Divergence: Price Lower Low, CVD Higher Low
      if (l2.price < l1.price && l2.cvd > l1.cvd) {
        divergences.push({
          type: 'REGULAR_BULLISH',
          time: l2.time,
          price: l2.price,
          cvd: l2.cvd,
          prevTime: l1.time,
          prevPrice: l1.price,
          prevCvd: l1.cvd,
          label: 'Bullish Div',
        });
      }
      // 2. Hidden Bullish Divergence (only if detectHidden is enabled): Price Higher Low, CVD Lower Low
      else if (detectHidden && l2.price > l1.price && l2.cvd < l1.cvd) {
        divergences.push({
          type: 'HIDDEN_BULLISH',
          time: l2.time,
          price: l2.price,
          cvd: l2.cvd,
          prevTime: l1.time,
          prevPrice: l1.price,
          prevCvd: l1.cvd,
          label: 'H-Bullish Div',
        });
      }
    }

    // CRITICAL: Sort all divergences strictly ascending by time for binary-search time scale integrity
    divergences.sort((a, b) => (a.time as number) - (b.time as number));
  }

  return {
    cvdLine,
    cvdCandles,
    zeroLine,
    divergences,
    latestDelta,
    latestCVD: runningCvd,
    deltaProvenance: usedEstimatedDelta && usedFootprintDelta
      ? 'MIXED'
      : usedEstimatedDelta
        ? 'ESTIMATED_OHLCV'
        : 'FOOTPRINT',
  };
}
