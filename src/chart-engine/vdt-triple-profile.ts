/**
 * Institutional V·D·T Triple Profile Engine (VOLUME · DELTA · TIME)
 *
 * Computes a synchronized 3-column Auction Market Theory & Orderflow profile on a single
 * shared price grid so Volume, Net Aggressive Delta, and Time-at-Price (TPO) align 1:1:
 *  1. VOLUME  — Total executed volume per price bin (POC / HVN / LVN air pockets)
 *  2. DELTA   — Net aggressive Buy - Sell volume per price bin (Green Buyers vs Red Sellers)
 *  3. TIME    — Actual elapsed duration (minutes/hours) price spent accepting each level
 *
 * Automatically detects:
 *  - Triple-Confluence Institutional Zones where High Volume + Strong Directional Delta + High Time align
 *  - Longest Contiguous Acceptance Window ("Hours Here" time bracket under the accumulation/distribution base)
 *  - Scoped VWAP Curve
 *  - Contextual HUD Summary (`CONTEXT`, `BIAS`, `SETUP`)
 */

import type {
  CanonicalCandle,
  FootprintCandle,
  VdtPeriodicPeriod,
  VdtTripleProfileSettings,
} from '../types/market';
import {
  formatPeriodicHeaderTag,
  getPeriodDurationMinutes,
  getPeriodicKey,
  resolvePeriodicMarketMode,
} from '../utils/periodicVolumeProfile';

export type VdtDataProvenance = 'EXACT_FOOTPRINT' | 'CANDLE_DELTA' | 'OHLCV_EST';

export interface VdtReplayGuard {
  active: boolean;
  lastOpenMs: number;
  lastIsComplete: boolean;
}

export interface VdtProfileRow {
  index: number;
  priceLow: number;
  priceHigh: number;
  priceMid: number;
  priceFormatted: string;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  absDelta: number;
  timeMs: number;
  timeBars: number;
  volNorm: number;
  deltaNorm: number;
  timeNorm: number;
  confluenceScore: number;
  isVolumePoc: boolean;
  isTimePoc: boolean;
  isLvn: boolean;
  isTripleConfluence: boolean;
}

export interface VdtConfluenceZone {
  id: string;
  side: 'BUYERS' | 'SELLERS';
  lowPrice: number;
  highPrice: number;
  pocPrice: number;
  totalVolume: number;
  netDelta: number;
  timeMs: number;
  hoursSpent: number;
  durationLabel: string;
  bracketStartMs: number;
  bracketEndMs: number;
  score: number;
  isPrimary: boolean;
}

export interface VdtVwapPoint {
  openTimeMs: number;
  value: number;
}

export interface VdtHudSummary {
  contextLabel: string;
  contextSide: 'BUYERS' | 'SELLERS' | 'NEUTRAL';
  biasLabel: 'LONG' | 'SHORT' | '—';
  setupLabel: string;
  lastPrice: number;
  vwapPrice: number | null;
  primaryZone: VdtConfluenceZone | null;
  inLvnAirPocket: boolean;
  totalVolume: number;
  netDelta: number;
  totalHours: number;
  provenance: VdtDataProvenance;
}

export interface VdtTripleProfileResult {
  rows: VdtProfileRow[];
  zones: VdtConfluenceZone[];
  vwapPoints: VdtVwapPoint[];
  hud: VdtHudSummary;
  minPrice: number;
  maxPrice: number;
  priceStep: number;
  maxVolume: number;
  maxAbsDelta: number;
  maxTimeMs: number;
  candleCount: number;
  startTimeMs: number;
  endTimeMs: number;
}

/** O(log N) first index with `candles[i].openTimeMs >= targetMs`. */
export function lowerBoundCandlesByTime(
  candles: readonly CanonicalCandle[],
  targetMs: number,
): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candles[mid].openTimeMs < targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** O(log N) first index with `candles[i].openTimeMs > targetMs` (exclusive upper bound). */
export function upperBoundCandlesByTime(
  candles: readonly CanonicalCandle[],
  targetMs: number,
): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candles[mid].openTimeMs <= targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export function formatVdtCompactVolume(val: number): string {
  if (!Number.isFinite(val)) return '0';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  if (abs >= 10) return `${sign}${abs.toFixed(0)}`;
  return `${sign}${abs.toFixed(2)}`;
}

export function formatVdtDuration(timeMs: number): string {
  if (!Number.isFinite(timeMs) || timeMs <= 0) return '0m';
  const totalMins = Math.max(1, Math.round(timeMs / 60_000));
  if (totalMins < 60) return `${totalMins}m`;
  const hrs = totalMins / 60;
  if (hrs >= 24) {
    const days = hrs / 24;
    return `${days >= 10 ? Math.round(days) : days.toFixed(1)}d`;
  }
  return `${hrs >= 10 ? Math.round(hrs) : hrs.toFixed(1)}h`;
}

export function formatVdtHoursHereLabel(timeMs: number): string {
  if (!Number.isFinite(timeMs) || timeMs <= 0) return '1m Here';
  const hrs = timeMs / 3_600_000;
  if (hrs >= 24) {
    const days = hrs / 24;
    return `${days >= 10 ? Math.round(days) : days.toFixed(1)}d Here`;
  }
  if (hrs >= 1.5) return `${hrs >= 10 ? Math.round(hrs) : hrs.toFixed(1)}h Here`;
  const mins = Math.max(1, Math.round(timeMs / 60_000));
  return `${mins}m Here`;
}

function estimateCandleBuySell(c: CanonicalCandle): { buyVol: number; sellVol: number; exact: boolean } {
  const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
  if (vol <= 0) return { buyVol: 0, sellVol: 0, exact: false };
  const hasReal =
    typeof c.buyVolume === 'number' &&
    typeof c.sellVolume === 'number' &&
    Number.isFinite(c.buyVolume) &&
    Number.isFinite(c.sellVolume) &&
    c.buyVolume >= 0 &&
    c.sellVolume >= 0 &&
    c.buyVolume + c.sellVolume > 0;
  if (hasReal) {
    const sum = c.buyVolume! + c.sellVolume!;
    const scale = vol / sum;
    return { buyVol: c.buyVolume! * scale, sellVol: c.sellVolume! * scale, exact: true };
  }
  const cLow = Math.min(c.low, c.high);
  const cHigh = Math.max(c.low, c.high);
  const range = cHigh - cLow;
  // Flat candle (high === low): neutral 50/50 split instead of artificial bearish bias
  if (!(range > 1e-12)) {
    const bodyBias = c.close > c.open ? 0.58 : c.close < c.open ? 0.42 : 0.5;
    const buyRatio = 0.5 * 0.65 + bodyBias * 0.35;
    return { buyVol: vol * buyRatio, sellVol: vol * (1 - buyRatio), exact: false };
  }
  const closePos = Math.max(0.05, Math.min(0.95, (c.close - cLow) / range));
  const bodyBias = c.close > c.open ? 0.58 : c.close < c.open ? 0.42 : 0.5;
  const buyRatio = Math.max(0.08, Math.min(0.92, closePos * 0.65 + bodyBias * 0.35));
  return { buyVol: vol * buyRatio, sellVol: vol * (1 - buyRatio), exact: false };
}

function resolveBarDurationMs(candles: readonly CanonicalCandle[], fallbackMinutes: number): number {
  const hasNominal = Number.isFinite(fallbackMinutes) && fallbackMinutes > 0;
  const nominalMs = hasNominal ? Math.max(1_000, Math.round(fallbackMinutes * 60_000)) : 60_000;
  if (candles.length >= 2) {
    const diffs: number[] = [];
    const sampleMax = Math.min(candles.length - 1, 40);
    const minAccept = hasNominal ? Math.max(1_000, nominalMs * 0.5) : 1_000;
    const maxAccept = hasNominal ? Math.min(7 * 86_400_000, nominalMs * 2.5) : 7 * 86_400_000;
    for (let i = 1; i <= sampleMax; i += 1) {
      const d = candles[i].openTimeMs - candles[i - 1].openTimeMs;
      if (d >= minAccept && d <= maxAccept) diffs.push(d);
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      return diffs[Math.floor(diffs.length / 2)];
    }
  }
  return nominalMs;
}

function findLongestContiguousWindow(
  candles: readonly CanonicalCandle[],
  lowPrice: number,
  highPrice: number,
  barDurationMs: number,
): { startMs: number; endMs: number; barsCount: number } {
  let bestStart = 0;
  let bestEnd = 0;
  let bestBars = 0;

  let curStart = -1;
  let curEnd = -1;
  let curBars = 0;
  let missStreak = 0;

  const pad = Math.max(1e-9, (highPrice - lowPrice) * 0.15);
  const zLow = lowPrice - pad;
  const zHigh = highPrice + pad;

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (!Number.isFinite(c.low) || !Number.isFinite(c.high) || !Number.isFinite(c.openTimeMs)) {
      continue;
    }
    const cLow = Math.min(c.low, c.high);
    const cHigh = Math.max(c.low, c.high);
    const touches = cHigh >= zLow && cLow <= zHigh;

    if (touches) {
      if (curStart < 0) curStart = c.openTimeMs;
      curEnd = c.openTimeMs + barDurationMs;
      curBars += 1;
      missStreak = 0;
      if (curBars > bestBars) {
        bestBars = curBars;
        bestStart = curStart;
        bestEnd = curEnd;
      }
    } else if (curStart >= 0) {
      missStreak += 1;
      if (missStreak > 1) {
        curStart = -1;
        curEnd = -1;
        curBars = 0;
        missStreak = 0;
      }
    }
  }

  if (bestBars === 0 && candles.length > 0) {
    const firstValid = candles.find((c) => Number.isFinite(c.openTimeMs)) ?? candles[0];
    return {
      startMs: firstValid.openTimeMs,
      endMs: firstValid.openTimeMs + barDurationMs,
      barsCount: 1,
    };
  }
  return { startMs: bestStart, endMs: bestEnd, barsCount: bestBars };
}

function canUseFootprintForCandle(
  c: CanonicalCandle,
  fp: FootprintCandle | undefined,
  replayGuard?: VdtReplayGuard | null,
  expectedSymbol?: string | null,
): fp is FootprintCandle {
  if (!fp || !Array.isArray(fp.levels) || fp.levels.length === 0) return false;
  if (replayGuard?.active) {
    if (c.isComplete === false) return false;
    if (c.openTimeMs > replayGuard.lastOpenMs) return false;
    if (!replayGuard.lastIsComplete && c.openTimeMs >= replayGuard.lastOpenMs) return false;
  }
  const fpSym = typeof fp.symbol === 'string' && fp.symbol.trim() ? fp.symbol.trim().toUpperCase() : '';
  const targetSym =
    typeof expectedSymbol === 'string' && expectedSymbol.trim()
      ? expectedSymbol.trim().toUpperCase()
      : typeof c.symbol === 'string' && c.symbol.trim()
        ? c.symbol.trim().toUpperCase()
        : '';
  if (fpSym && targetSym && fpSym !== targetSym) return false;
  return true;
}

export function computeVdtTripleProfile(params: {
  candles: readonly CanonicalCandle[];
  footprintMap?: Map<number, FootprintCandle> | null;
  settings: VdtTripleProfileSettings;
  pricePrecision?: number;
  timeframeMinutes?: number;
  minCandles?: number;
  replayGuard?: VdtReplayGuard | null;
  expectedSymbol?: string | null;
}): VdtTripleProfileResult | null {
  const {
    candles,
    footprintMap,
    settings,
    pricePrecision = 2,
    timeframeMinutes = 15,
    minCandles = 3,
    replayGuard = null,
    expectedSymbol = null,
  } = params;
  if (!candles || candles.length < Math.max(1, minCandles)) return null;

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  let validCandleCount = 0;
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.close) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.openTimeMs)
    ) {
      continue;
    }
    const cLow = Math.min(c.low, c.high);
    const cHigh = Math.max(c.low, c.high);
    if (cLow < minPrice) minPrice = cLow;
    if (cHigh > maxPrice) maxPrice = cHigh;
    validCandleCount += 1;
  }
  if (
    validCandleCount < Math.max(1, minCandles) ||
    !Number.isFinite(minPrice) ||
    !Number.isFinite(maxPrice) ||
    maxPrice <= minPrice
  ) {
    return null;
  }

  const rawRowCount =
    typeof settings.rowCount === 'number' && Number.isFinite(settings.rowCount)
      ? settings.rowCount
      : 44;
  const rowCount = Math.max(16, Math.min(96, Math.round(rawRowCount)));
  const priceSpan = maxPrice - minPrice;
  const priceStep = priceSpan / rowCount;
  const barDurationMs = resolveBarDurationMs(candles, timeframeMinutes);

  const volArr = new Float64Array(rowCount);
  const buyArr = new Float64Array(rowCount);
  const sellArr = new Float64Array(rowCount);
  const timeMsArr = new Float64Array(rowCount);
  const timeBarsArr = new Uint32Array(rowCount);

  let exactFpCandles = 0;
  let realDeltaCandles = 0;
  let cumPv = 0;
  let cumVol = 0;
  let fallbackTypicalSum = 0;
  let fallbackTypicalCount = 0;
  const vwapPoints: VdtVwapPoint[] = [];

  let firstValidCandle: CanonicalCandle | null = null;
  let lastValidCandle: CanonicalCandle | null = null;

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.close) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.openTimeMs)
    ) {
      continue;
    }
    if (!firstValidCandle) firstValidCandle = c;
    lastValidCandle = c;

    const cLow = Math.min(c.low, c.high);
    const cHigh = Math.max(c.low, c.high);

    // Scoped VWAP progression — zero-volume bars never hijack fractional-volume VWAP
    const typical = (cHigh + cLow + c.close) / 3;
    const realVol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    if (realVol > 0) {
      cumPv += typical * realVol;
      cumVol += realVol;
      vwapPoints.push({ openTimeMs: c.openTimeMs, value: cumPv / cumVol });
    } else if (cumVol > 0) {
      vwapPoints.push({ openTimeMs: c.openTimeMs, value: cumPv / cumVol });
    } else {
      fallbackTypicalSum += typical;
      fallbackTypicalCount += 1;
      vwapPoints.push({
        openTimeMs: c.openTimeMs,
        value: fallbackTypicalSum / fallbackTypicalCount,
      });
    }

    // 1. TIME column (TPO acceptance per price row):
    // Rows inside candle body get full acceptance weight; wick rows get lighter touch weight.
    const lowIdx = Math.max(0, Math.min(rowCount - 1, Math.floor((cLow - minPrice) / priceStep)));
    const highIdx = Math.max(0, Math.min(rowCount - 1, Math.floor((cHigh - minPrice) / priceStep)));
    const bodyLow = Math.min(c.open, c.close);
    const bodyHigh = Math.max(c.open, c.close);

    for (let r = lowIdx; r <= highIdx; r += 1) {
      const rMid = minPrice + (r + 0.5) * priceStep;
      const inBody = rMid >= bodyLow - priceStep * 0.5 && rMid <= bodyHigh + priceStep * 0.5;
      timeMsArr[r] += inBody ? barDurationMs : barDurationMs * 0.45;
      timeBarsArr[r] += 1;
    }

    // 2. VOLUME & DELTA columns:
    // Prefer exact Footprint cluster levels when available & replay-safe; preserve unclassifiedVolume.
    const fp = footprintMap?.get(c.openTimeMs);
    if (canUseFootprintForCandle(c, fp, replayGuard, expectedSymbol)) {
      let fpAddedVol = 0;
      let fpClassifiedVol = 0;
      for (let l = 0; l < fp.levels.length; l += 1) {
        const lvl = fp.levels[l];
        if (!Number.isFinite(lvl.priceLevel)) continue;
        const bVol = Number.isFinite(lvl.bidVolume) && lvl.bidVolume > 0 ? lvl.bidVolume : 0;
        const aVol = Number.isFinite(lvl.askVolume) && lvl.askVolume > 0 ? lvl.askVolume : 0;
        const unclass =
          Number.isFinite(lvl.unclassifiedVolume) && lvl.unclassifiedVolume > 0
            ? lvl.unclassifiedVolume
            : 0;
        const declaredTotal =
          Number.isFinite(lvl.totalVolume) && lvl.totalVolume > 0 ? lvl.totalVolume : 0;
        const tVol = Math.max(bVol + aVol + unclass, declaredTotal);
        if (tVol <= 0) continue;
        const bin = Math.max(0, Math.min(rowCount - 1, Math.floor((lvl.priceLevel - minPrice) / priceStep)));
        const extraUnclass = Math.max(0, tVol - (bVol + aVol));
        buyArr[bin] += aVol + extraUnclass * 0.5;
        sellArr[bin] += bVol + extraUnclass * 0.5;
        volArr[bin] += tVol;
        fpAddedVol += tVol;
        fpClassifiedVol += bVol + aVol;
      }
      if (fpAddedVol > 0) {
        if (fpClassifiedVol > 0) exactFpCandles += 1;
        continue;
      }
    }

    const est = estimateCandleBuySell(c);
    if (est.exact) realDeltaCandles += 1;
    const touchedCount = highIdx - lowIdx + 1;
    if (touchedCount <= 0 || est.buyVol + est.sellVol <= 0) continue;

    // Weight body bins 2x vs wick bins while conserving exact Σ buy = est.buyVol, Σ sell = est.sellVol
    let weightSum = 0;
    for (let r = lowIdx; r <= highIdx; r += 1) {
      const rMid = minPrice + (r + 0.5) * priceStep;
      const inBody = rMid >= bodyLow - priceStep * 0.5 && rMid <= bodyHigh + priceStep * 0.5;
      weightSum += inBody ? 2.0 : 1.0;
    }
    if (weightSum <= 0) continue;
    for (let r = lowIdx; r <= highIdx; r += 1) {
      const rMid = minPrice + (r + 0.5) * priceStep;
      const inBody = rMid >= bodyLow - priceStep * 0.5 && rMid <= bodyHigh + priceStep * 0.5;
      const w = (inBody ? 2.0 : 1.0) / weightSum;
      const bAdd = est.buyVol * w;
      const sAdd = est.sellVol * w;
      buyArr[r] += bAdd;
      sellArr[r] += sAdd;
      volArr[r] += bAdd + sAdd;
    }
  }

  if (!firstValidCandle || !lastValidCandle) return null;

  let maxVolume = 0;
  let maxAbsDelta = 0;
  let maxTimeMs = 0;
  let vPocIdx = 0;
  let tPocIdx = 0;
  let totalVolume = 0;
  let netDelta = 0;

  for (let r = 0; r < rowCount; r += 1) {
    const v = volArr[r];
    const d = buyArr[r] - sellArr[r];
    const ad = Math.abs(d);
    const t = timeMsArr[r];
    totalVolume += v;
    netDelta += d;
    if (v > maxVolume) {
      maxVolume = v;
      vPocIdx = r;
    }
    if (ad > maxAbsDelta) maxAbsDelta = ad;
    if (t > maxTimeMs) {
      maxTimeMs = t;
      tPocIdx = r;
    }
  }

  const safeMaxVol = maxVolume > 0 ? maxVolume : 1;
  const safeMaxDelta = maxAbsDelta > 0 ? maxAbsDelta : 1;
  const safeMaxTime = maxTimeMs > 0 ? maxTimeMs : 1;
  const rawThresh =
    typeof settings.confluenceThreshold === 'number' && Number.isFinite(settings.confluenceThreshold)
      ? settings.confluenceThreshold
      : 0.58;
  const thresh = Math.max(0.35, Math.min(0.9, rawThresh));

  const rows: VdtProfileRow[] = new Array(rowCount);
  for (let r = 0; r < rowCount; r += 1) {
    const priceLow = minPrice + r * priceStep;
    const priceHigh = priceLow + priceStep;
    const priceMid = (priceLow + priceHigh) * 0.5;
    const v = volArr[r];
    const b = buyArr[r];
    const s = sellArr[r];
    const d = b - s;
    const ad = Math.abs(d);
    const t = timeMsArr[r];

    const volNorm = v / safeMaxVol;
    const deltaNorm = maxAbsDelta > 0 ? ad / safeMaxDelta : 0;
    const timeNorm = t / safeMaxTime;
    const confluenceScore = volNorm * 0.38 + deltaNorm * 0.32 + timeNorm * 0.3;

    const isTripleConfluence =
      maxAbsDelta > 0 &&
      volNorm >= thresh &&
      deltaNorm >= thresh * 0.65 &&
      timeNorm >= thresh * 0.75;
    const isLvn = volNorm <= 0.2 && timeNorm <= 0.28;

    const safePrecision = Number.isFinite(pricePrecision)
      ? Math.max(0, Math.min(8, Math.round(pricePrecision)))
      : 2;

    rows[r] = {
      index: r,
      priceLow,
      priceHigh,
      priceMid,
      priceFormatted: priceMid.toFixed(safePrecision),
      volume: v,
      buyVolume: b,
      sellVolume: s,
      delta: d,
      absDelta: ad,
      timeMs: t,
      timeBars: timeBarsArr[r],
      volNorm,
      deltaNorm,
      timeNorm,
      confluenceScore,
      isVolumePoc: r === vPocIdx && maxVolume > 0,
      isTimePoc: r === tPocIdx && maxTimeMs > 0,
      isLvn,
      isTripleConfluence,
    };
  }

  // Group contiguous triple-confluence rows (same dominant delta direction) into clean institutional zones
  const rawZones: VdtConfluenceZone[] = [];
  let r = 0;
  while (r < rowCount) {
    if (!rows[r].isTripleConfluence) {
      r += 1;
      continue;
    }
    const side: 'BUYERS' | 'SELLERS' = rows[r].delta >= 0 ? 'BUYERS' : 'SELLERS';
    let end = r;
    while (
      end + 1 < rowCount &&
      rows[end + 1].isTripleConfluence &&
      (rows[end + 1].delta >= 0 ? 'BUYERS' : 'SELLERS') === side
    ) {
      end += 1;
    }

    let zVol = 0;
    let zDelta = 0;
    let zMaxRowVol = -1;
    let zPocPrice = rows[r].priceMid;
    let zScoreSum = 0;
    let zPeakTimeMs = 0;
    for (let k = r; k <= end; k += 1) {
      zVol += rows[k].volume;
      zDelta += rows[k].delta;
      zScoreSum += rows[k].confluenceScore;
      if (rows[k].timeMs > zPeakTimeMs) zPeakTimeMs = rows[k].timeMs;
      if (rows[k].volume > zMaxRowVol) {
        zMaxRowVol = rows[k].volume;
        zPocPrice = rows[k].priceMid;
      }
    }

    const lowPrice = rows[r].priceLow;
    const highPrice = rows[end].priceHigh;
    const span = findLongestContiguousWindow(candles, lowPrice, highPrice, barDurationMs);
    const effectiveTimeMs = Math.max(zPeakTimeMs, span.barsCount * barDurationMs);

    rawZones.push({
      id: `vdt_zone_${side}_${r}_${end}`,
      side,
      lowPrice,
      highPrice,
      pocPrice: zPocPrice,
      totalVolume: zVol,
      netDelta: zDelta,
      timeMs: effectiveTimeMs,
      hoursSpent: effectiveTimeMs / 3_600_000,
      durationLabel: formatVdtHoursHereLabel(effectiveTimeMs),
      bracketStartMs: span.startMs,
      bracketEndMs: span.endMs,
      score: zScoreSum / (end - r + 1),
      isPrimary: false,
    });
    r = end + 1;
  }

  // Fallback: promote Volume POC band (+/- 1 neighbor) ONLY when delta is genuinely directional (>= 5% imbalance)
  if (rawZones.length === 0 && maxVolume > 0) {
    const startIdx = Math.max(0, vPocIdx - 1);
    const endIdx = Math.min(rowCount - 1, vPocIdx + 1);
    let zVol = 0;
    let zDelta = 0;
    let zTime = 0;
    for (let k = startIdx; k <= endIdx; k += 1) {
      zVol += rows[k].volume;
      zDelta += rows[k].delta;
      if (rows[k].timeMs > zTime) zTime = rows[k].timeMs;
    }
    if (zVol > 0 && Math.abs(zDelta) / zVol >= 0.05) {
      const side: 'BUYERS' | 'SELLERS' = zDelta > 0 ? 'BUYERS' : 'SELLERS';
      const lowPrice = rows[startIdx].priceLow;
      const highPrice = rows[endIdx].priceHigh;
      const span = findLongestContiguousWindow(candles, lowPrice, highPrice, barDurationMs);
      const effectiveTimeMs = Math.max(zTime, span.barsCount * barDurationMs);
      rawZones.push({
        id: `vdt_zone_poc_${vPocIdx}`,
        side,
        lowPrice,
        highPrice,
        pocPrice: rows[vPocIdx].priceMid,
        totalVolume: zVol,
        netDelta: zDelta,
        timeMs: effectiveTimeMs,
        hoursSpent: effectiveTimeMs / 3_600_000,
        durationLabel: formatVdtHoursHereLabel(effectiveTimeMs),
        bracketStartMs: span.startMs,
        bracketEndMs: span.endMs,
        score: rows[vPocIdx].confluenceScore,
        isPrimary: true,
      });
    }
  }

  rawZones.sort((a, b) => b.score * b.totalVolume - a.score * a.totalVolume);
  const zones = rawZones.slice(0, 3).map((z, idx) => ({ ...z, isPrimary: idx === 0 }));
  const primaryZone = zones[0] ?? null;

  // Determine current price position relative to LVN air pocket and primary confluence zone
  const lastPrice = lastValidCandle.close;
  const lastRowIdx = Math.max(0, Math.min(rowCount - 1, Math.floor((lastPrice - minPrice) / priceStep)));
  const inLvnAirPocket = Boolean(rows[lastRowIdx]?.isLvn);
  const vwapPrice = vwapPoints.length > 0 ? vwapPoints[vwapPoints.length - 1].value : null;

  let contextLabel = 'BALANCED AUCTION';
  let contextSide: 'BUYERS' | 'SELLERS' | 'NEUTRAL' = 'NEUTRAL';
  let biasLabel: 'LONG' | 'SHORT' | '—' = '—';

  if (primaryZone) {
    const midRange = (minPrice + maxPrice) * 0.5;
    const zoneHeight = Math.max(priceStep, primaryZone.highPrice - primaryZone.lowPrice);
    const nearPrimary =
      lastPrice >= primaryZone.lowPrice - zoneHeight * 0.75 &&
      lastPrice <= primaryZone.highPrice + zoneHeight * 0.75;

    if (primaryZone.side === 'BUYERS') {
      contextSide = 'BUYERS';
      contextLabel = primaryZone.pocPrice <= midRange ? 'BUYERS AT L2' : 'BUYERS AT HVN';
      biasLabel = nearPrimary && !inLvnAirPocket ? 'LONG' : '—';
    } else {
      contextSide = 'SELLERS';
      contextLabel = primaryZone.pocPrice >= midRange ? 'SELLERS AT SUPPLY' : 'SELLERS AT HVN';
      biasLabel = nearPrimary && !inLvnAirPocket ? 'SHORT' : '—';
    }
  }

  const provenance: VdtDataProvenance =
    exactFpCandles >= Math.max(1, Math.floor(validCandleCount * 0.25))
      ? 'EXACT_FOOTPRINT'
      : realDeltaCandles >= Math.max(1, Math.floor(validCandleCount * 0.5))
        ? 'CANDLE_DELTA'
        : 'OHLCV_EST';

  const startTimeMs = firstValidCandle.openTimeMs;
  const endTimeMs = lastValidCandle.openTimeMs + barDurationMs;

  return {
    rows,
    zones,
    vwapPoints,
    hud: {
      contextLabel,
      contextSide,
      biasLabel,
      setupLabel: 'VOLUME · DELTA · TIME',
      lastPrice,
      vwapPrice,
      primaryZone,
      inLvnAirPocket,
      totalVolume,
      netDelta,
      totalHours: Math.max(barDurationMs, endTimeMs - startTimeMs) / 3_600_000,
      provenance,
    },
    minPrice,
    maxPrice,
    priceStep,
    maxVolume,
    maxAbsDelta,
    maxTimeMs,
    candleCount: validCandleCount,
    startTimeMs,
    endTimeMs,
  };
}

export interface VdtPeriodicRawBucket {
  key: string;
  firstIdx: number;
  lastIdx: number;
  candles: CanonicalCandle[];
  label: string;
  compactLabel: string;
}

export interface VdtPeriodicBucket {
  key: string;
  label: string;
  compactLabel: string;
  startTimeMs: number;
  endTimeMs: number;
  nextBucketStartMs: number | null;
  candles: CanonicalCandle[];
  result: VdtTripleProfileResult;
}

export interface VdtPeriodicProfileResult {
  period: VdtPeriodicPeriod;
  buckets: VdtPeriodicBucket[];
  latestResult: VdtTripleProfileResult | null;
  timeframeTooLarge: boolean;
}

/**
 * Groups candles into ordered DST/session-aware periodic buckets (memoizable across pan/zoom frames).
 */
export function groupCandlesByVdtPeriod(
  candles: readonly CanonicalCandle[],
  period: VdtPeriodicPeriod,
  isForexNy = false,
  isIndianMarket = false,
): VdtPeriodicRawBucket[] {
  if (!candles || candles.length === 0) return [];
  const marketMode = resolvePeriodicMarketMode('auto', isForexNy, isIndianMarket);
  const rawBuckets: VdtPeriodicRawBucket[] = [];

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (!Number.isFinite(c.openTimeMs)) continue;
    const key = getPeriodicKey(c.openTimeMs, period, isForexNy, isIndianMarket, 1, 'auto');
    const last = rawBuckets[rawBuckets.length - 1];
    if (last && last.key === key) {
      last.lastIdx = i;
      last.candles.push(c);
    } else {
      rawBuckets.push({
        key,
        firstIdx: i,
        lastIdx: i,
        candles: [c],
        label: formatPeriodicHeaderTag(c.openTimeMs, period, marketMode, false),
        compactLabel: formatPeriodicHeaderTag(c.openTimeMs, period, marketMode, true),
      });
    }
  }
  return rawBuckets;
}

function getOrComputeCachedBucket(
  rb: VdtPeriodicRawBucket,
  cache: Map<string, VdtTripleProfileResult | null> | undefined,
  cacheKeyPrefix: string,
  footprintMap: Map<number, FootprintCandle> | null | undefined,
  computeFn: () => VdtTripleProfileResult | null,
): VdtTripleProfileResult | null {
  if (!cache) return computeFn();
  const first = rb.candles[0];
  const last = rb.candles[rb.candles.length - 1];
  const fpSize = footprintMap?.size ?? 0;
  const lastFp = footprintMap ? footprintMap.get(last.openTimeMs) : undefined;
  const fpSig = fpSize > 0
    ? `${fpSize}:${lastFp?.totalAskVolume ?? ''}:${lastFp?.totalBidVolume ?? ''}`
    : '0';
  const key = `${cacheKeyPrefix}|${rb.key}|${rb.candles.length}|${first.openTimeMs}|${last.openTimeMs}|${last.close}|${last.high}|${last.low}|${last.volume}|${last.buyVolume ?? ''}|${last.isComplete ? 1 : 0}|fp:${fpSig}`;
  if (cache.has(key)) {
    const hit = cache.get(key) ?? null;
    // Refresh LRU recency
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const computed = computeFn();
  if (cache.size >= 128) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, computed);
  return computed;
}

/**
 * Computes synchronized multi-period V·D·T Triple Profiles (15m, 1h, 4h, 1D, 1W, 1M, 3M).
 * Uses binary search on pre-grouped buckets and per-bucket LRU caching for 60-FPS pan/zoom.
 */
export function computePeriodicVdtTripleProfiles(params: {
  candles: readonly CanonicalCandle[];
  footprintMap?: Map<number, FootprintCandle> | null;
  settings: VdtTripleProfileSettings;
  pricePrecision?: number;
  timeframeMinutes?: number;
  isForexNy?: boolean;
  isIndianMarket?: boolean;
  visibleIndexRange?: { from: number; to: number } | null;
  maxVisibleBuckets?: number;
  preGroupedBuckets?: readonly VdtPeriodicRawBucket[] | null;
  bucketCache?: Map<string, VdtTripleProfileResult | null>;
  cacheKeyPrefix?: string;
  replayGuard?: VdtReplayGuard | null;
  expectedSymbol?: string | null;
}): VdtPeriodicProfileResult {
  const {
    candles,
    footprintMap,
    settings,
    pricePrecision = 2,
    timeframeMinutes = 15,
    isForexNy = false,
    isIndianMarket = false,
    visibleIndexRange = null,
    maxVisibleBuckets = 24,
    preGroupedBuckets = null,
    bucketCache,
    cacheKeyPrefix = '',
    replayGuard = null,
    expectedSymbol = null,
  } = params;

  const period: VdtPeriodicPeriod = settings.periodicPeriod ?? '1D';
  const periodMinutes = getPeriodDurationMinutes(period, 1);

  if (timeframeMinutes >= periodMinutes) {
    return {
      period,
      buckets: [],
      latestResult: null,
      timeframeTooLarge: true,
    };
  }

  if (!candles || candles.length === 0) {
    return {
      period,
      buckets: [],
      latestResult: null,
      timeframeTooLarge: false,
    };
  }

  const rawBuckets =
    preGroupedBuckets ?? groupCandlesByVdtPeriod(candles, period, isForexNy, isIndianMarket);
  if (rawBuckets.length === 0) {
    return {
      period,
      buckets: [],
      latestResult: null,
      timeframeTooLarge: false,
    };
  }

  let startBucketIdx = 0;
  let endBucketIdx = rawBuckets.length - 1;
  if (
    visibleIndexRange &&
    Number.isFinite(visibleIndexRange.from) &&
    Number.isFinite(visibleIndexRange.to)
  ) {
    const visFrom = Math.max(0, Math.floor(visibleIndexRange.from));
    const visTo = Math.min(candles.length - 1, Math.ceil(visibleIndexRange.to));
    // Panned completely off the data into whitespace -> return empty instead of 24 off-screen buckets
    if (visFrom > visTo) {
      return {
        period,
        buckets: [],
        latestResult: null,
        timeframeTooLarge: false,
      };
    }

    // O(log B) binary search for first bucket with lastIdx >= visFrom
    let lo = 0;
    let hi = rawBuckets.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rawBuckets[mid].lastIdx < visFrom) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    const firstMatch = lo < rawBuckets.length && rawBuckets[lo].firstIdx <= visTo ? lo : -1;
    if (firstMatch === -1) {
      return {
        period,
        buckets: [],
        latestResult: null,
        timeframeTooLarge: false,
      };
    }

    // O(log B) binary search for last bucket with firstIdx <= visTo
    let lo2 = firstMatch;
    let hi2 = rawBuckets.length - 1;
    let lastMatch = firstMatch;
    while (lo2 <= hi2) {
      const mid = (lo2 + hi2) >>> 1;
      if (rawBuckets[mid].firstIdx <= visTo) {
        lastMatch = mid;
        lo2 = mid + 1;
      } else {
        hi2 = mid - 1;
      }
    }

    startBucketIdx = Math.max(0, firstMatch - 1);
    endBucketIdx = Math.min(rawBuckets.length - 1, lastMatch + 1);
  }

  // Cap rendered buckets to preserve 60-FPS smoothness when zoomed far out
  if (endBucketIdx - startBucketIdx + 1 > maxVisibleBuckets) {
    startBucketIdx = endBucketIdx - maxVisibleBuckets + 1;
  }

  const buckets: VdtPeriodicBucket[] = [];
  for (let b = startBucketIdx; b <= endBucketIdx; b += 1) {
    const rb = rawBuckets[b];
    if (rb.candles.length < 1) continue;
    const res = getOrComputeCachedBucket(rb, bucketCache, cacheKeyPrefix, footprintMap, () =>
      computeVdtTripleProfile({
        candles: rb.candles,
        footprintMap,
        settings,
        pricePrecision,
        timeframeMinutes,
        minCandles: 1,
        replayGuard,
        expectedSymbol,
      }),
    );
    if (!res) continue;
    const firstCandleMs = rb.candles[0].openTimeMs;
    const nextBucketStartMs =
      b + 1 < rawBuckets.length ? rawBuckets[b + 1].candles[0].openTimeMs : null;
    buckets.push({
      key: rb.key,
      label: rb.label,
      compactLabel: rb.compactLabel,
      startTimeMs: firstCandleMs,
      endTimeMs: res.endTimeMs,
      nextBucketStartMs,
      candles: rb.candles,
      result: res,
    });
  }

  return {
    period,
    buckets,
    latestResult: buckets.length > 0 ? buckets[buckets.length - 1].result : null,
    timeframeTooLarge: false,
  };
}
