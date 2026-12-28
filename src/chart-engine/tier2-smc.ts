/**
 * Tier 2 Smart Money & Price Action Pure Math Engines:
 *  1. Market Structure (`BOS & CHoCH` + `HH / HL / LH / LL`)
 *  2. Fair Value Gaps (`FVG` + 50% CE + O(N) Auto-Mitigation)
 *  3. Order Blocks & Equal Highs/Lows (`OB` + `EQH / EQL` + Liquidity Sweeps)
 *  4. Auto Support & Resistance (`Auto S/R` — Multi-Touch ATR-Clustered Zones + Role Reversal)
 *
 * Pure, deterministic, O(N) optimized, causal (zero lookahead bias), NaN-safe, and replay-safe.
 */

import type {
  AutoSrSettings,
  BosChochSettings,
  CanonicalCandle,
  FvgSettings,
  ObEqhlSettings,
  SmcMitigationMode,
} from '../types/market';

function toSec(ms: number): number {
  return Math.floor(ms / 1000);
}

function isValidBar(c: CanonicalCandle | undefined): c is CanonicalCandle {
  return Boolean(
    c &&
      Number.isFinite(c.openTimeMs) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.high > 0 &&
      c.low > 0 &&
      c.close > 0,
  );
}

/**
 * Computes Wilder ATR(14) array aligned to valid candle indices.
 * Used as a scale-invariant volatility yardstick across Forex, Crypto, Indices, and Stocks.
 */
function computeAtrArray(candles: readonly CanonicalCandle[], period = 14): Float64Array {
  const n = candles.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  const p = Math.max(2, period);
  let sumTr = 0;
  let atr = 0;
  for (let i = 0; i < n; i += 1) {
    const c = candles[i];
    if (!isValidBar(c)) {
      out[i] = atr;
      continue;
    }
    const prevClose = i > 0 && isValidBar(candles[i - 1]) ? candles[i - 1].close : c.open;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
    if (i < p) {
      sumTr += tr;
      atr = sumTr / (i + 1);
    } else {
      atr = (atr * (p - 1) + tr) / p;
    }
    out[i] = atr;
  }
  return out;
}

interface SwingPivot {
  index: number;
  confirmIndex: number;
  timeSec: number;
  price: number;
  kind: 'high' | 'low';
}

/**
 * Causal swing-high / swing-low extractor:
 * Pivot at `k` is confirmed only at bar `k + swingLen` once `swingLen` right-hand bars close.
 * Zero lookahead bias in both live and Bar Replay modes.
 */
function extractCausalSwings(candles: readonly CanonicalCandle[], swingLen: number): SwingPivot[] {
  const n = candles.length;
  const L = Math.max(2, Math.min(30, Math.round(swingLen)));
  if (n < 2 * L + 1) return [];

  const pivots: SwingPivot[] = [];
  for (let k = L; k <= n - 1 - L; k += 1) {
    const c = candles[k];
    if (!isValidBar(c)) continue;
    let isHigh = true;
    let isLow = true;
    for (let j = k - L; j <= k + L; j += 1) {
      if (j === k) continue;
      const cj = candles[j];
      if (!isValidBar(cj)) continue;
      if (j < k) {
        if (cj.high >= c.high) isHigh = false;
        if (cj.low <= c.low) isLow = false;
      } else {
        if (cj.high > c.high) isHigh = false;
        if (cj.low < c.low) isLow = false;
      }
      if (!isHigh && !isLow) break;
    }
    if (isHigh) {
      pivots.push({
        index: k,
        confirmIndex: k + L,
        timeSec: toSec(c.openTimeMs),
        price: c.high,
        kind: 'high',
      });
    }
    if (isLow) {
      pivots.push({
        index: k,
        confirmIndex: k + L,
        timeSec: toSec(c.openTimeMs),
        price: c.low,
        kind: 'low',
      });
    }
  }
  return pivots;
}

function isZoneMitigatedAtBar(
  bar: CanonicalCandle,
  direction: 'bullish' | 'bearish',
  top: number,
  bottom: number,
  mode: SmcMitigationMode,
): boolean {
  const mid = (top + bottom) * 0.5;
  if (direction === 'bullish') {
    if (mode === 'wick') return bar.low <= top;
    if (mode === 'midpoint') return bar.low <= mid;
    return bar.low <= bottom;
  }
  if (mode === 'wick') return bar.high >= bottom;
  if (mode === 'midpoint') return bar.high >= mid;
  return bar.high >= top;
}

// ---------------------------------------------------------------------------
// 1. Market Structure (BOS & CHoCH + HH / HL / LH / LL)
// ---------------------------------------------------------------------------

export interface StructureBreakEvent {
  id: string;
  kind: 'BOS' | 'CHoCH';
  direction: 'bullish' | 'bearish';
  price: number;
  pivotIndex: number;
  pivotTimeSec: number;
  breakIndex: number;
  breakTimeSec: number;
}

export interface SwingStructureTag {
  index: number;
  timeSec: number;
  price: number;
  kind: 'high' | 'low';
  tag: 'HH' | 'HL' | 'LH' | 'LL';
}

export interface BosChochComputedResult {
  trend: 'bullish' | 'bearish' | 'neutral';
  events: StructureBreakEvent[];
  swingTags: SwingStructureTag[];
  bosCount: number;
  chochCount: number;
  lastHighPivotPrice: number | null;
  lastLowPivotPrice: number | null;
}

function runStructureEngine(
  windowCandles: readonly CanonicalCandle[],
  pivots: readonly SwingPivot[],
  confirmMode: 'close' | 'wick',
): {
  trend: 'bullish' | 'bearish' | 'neutral';
  events: StructureBreakEvent[];
  swingTags: SwingStructureTag[];
  lastHighPivotPrice: number | null;
  lastLowPivotPrice: number | null;
} {
  const wn = windowCandles.length;
  if (pivots.length === 0) {
    return {
      trend: 'neutral',
      events: [],
      swingTags: [],
      lastHighPivotPrice: null,
      lastLowPivotPrice: null,
    };
  }

  const confirmedAt = new Map<number, SwingPivot[]>();
  for (const pv of pivots) {
    const arr = confirmedAt.get(pv.confirmIndex);
    if (arr) arr.push(pv);
    else confirmedAt.set(pv.confirmIndex, [pv]);
  }

  const events: StructureBreakEvent[] = [];
  const swingTags: SwingStructureTag[] = [];
  let prevHigh: SwingPivot | null = null;
  let prevLow: SwingPivot | null = null;
  let activeHigh: SwingPivot | null = null;
  let activeLow: SwingPivot | null = null;
  let highBroken = false;
  let lowBroken = false;
  let trend: 'bullish' | 'bearish' | 'neutral' = 'neutral';

  for (let i = 0; i < wn; i += 1) {
    const newlyConfirmed = confirmedAt.get(i);
    if (newlyConfirmed) {
      for (const pv of newlyConfirmed) {
        if (pv.kind === 'high') {
          if (prevHigh) {
            swingTags.push({
              index: pv.index,
              timeSec: pv.timeSec,
              price: pv.price,
              kind: 'high',
              tag: pv.price >= prevHigh.price ? 'HH' : 'LH',
            });
          }
          prevHigh = pv;
          activeHigh = pv;
          highBroken = false;
        } else {
          if (prevLow) {
            swingTags.push({
              index: pv.index,
              timeSec: pv.timeSec,
              price: pv.price,
              kind: 'low',
              tag: pv.price >= prevLow.price ? 'HL' : 'LL',
            });
          }
          prevLow = pv;
          activeLow = pv;
          lowBroken = false;
        }
      }
    }

    const bar = windowCandles[i];
    if (!isValidBar(bar)) continue;
    const upVal = confirmMode === 'wick' ? bar.high : bar.close;
    const dnVal = confirmMode === 'wick' ? bar.low : bar.close;

    const breaksHigh = Boolean(activeHigh && !highBroken && i > activeHigh.index && upVal > activeHigh.price);
    const breaksLow = Boolean(activeLow && !lowBroken && i > activeLow.index && dnVal < activeLow.price);

    // Guard outside engulfing bars: never double-flip trend twice on the exact same candle
    if (breaksHigh && breaksLow) {
      if (bar.close >= bar.open && activeHigh) {
        const kind: 'BOS' | 'CHoCH' = trend === 'bearish' ? 'CHoCH' : 'BOS';
        events.push({
          id: `sb-${kind}-bull-${activeHigh.timeSec}-${toSec(bar.openTimeMs)}`,
          kind,
          direction: 'bullish',
          price: activeHigh.price,
          pivotIndex: activeHigh.index,
          pivotTimeSec: activeHigh.timeSec,
          breakIndex: i,
          breakTimeSec: toSec(bar.openTimeMs),
        });
        trend = 'bullish';
        highBroken = true;
        lowBroken = true;
      } else if (activeLow) {
        const kind: 'BOS' | 'CHoCH' = trend === 'bullish' ? 'CHoCH' : 'BOS';
        events.push({
          id: `sb-${kind}-bear-${activeLow.timeSec}-${toSec(bar.openTimeMs)}`,
          kind,
          direction: 'bearish',
          price: activeLow.price,
          pivotIndex: activeLow.index,
          pivotTimeSec: activeLow.timeSec,
          breakIndex: i,
          breakTimeSec: toSec(bar.openTimeMs),
        });
        trend = 'bearish';
        lowBroken = true;
        highBroken = true;
      }
      continue;
    }

    if (breaksHigh && activeHigh) {
      const kind: 'BOS' | 'CHoCH' = trend === 'bearish' ? 'CHoCH' : 'BOS';
      events.push({
        id: `sb-${kind}-bull-${activeHigh.timeSec}-${toSec(bar.openTimeMs)}`,
        kind,
        direction: 'bullish',
        price: activeHigh.price,
        pivotIndex: activeHigh.index,
        pivotTimeSec: activeHigh.timeSec,
        breakIndex: i,
        breakTimeSec: toSec(bar.openTimeMs),
      });
      trend = 'bullish';
      highBroken = true;
    } else if (breaksLow && activeLow) {
      const kind: 'BOS' | 'CHoCH' = trend === 'bullish' ? 'CHoCH' : 'BOS';
      events.push({
        id: `sb-${kind}-bear-${activeLow.timeSec}-${toSec(bar.openTimeMs)}`,
        kind,
        direction: 'bearish',
        price: activeLow.price,
        pivotIndex: activeLow.index,
        pivotTimeSec: activeLow.timeSec,
        breakIndex: i,
        breakTimeSec: toSec(bar.openTimeMs),
      });
      trend = 'bearish';
      lowBroken = true;
    }
  }

  return {
    trend,
    events,
    swingTags,
    lastHighPivotPrice: prevHigh?.price ?? null,
    lastLowPivotPrice: prevLow?.price ?? null,
  };
}

export function computeBosChoch(
  candles: readonly CanonicalCandle[],
  settings: BosChochSettings,
): BosChochComputedResult | null {
  const n = candles.length;
  if (n < 10) return null;

  const sliceLen =
    settings.coordinateMode === 'custom' && settings.customLookbackBars && settings.customLookbackBars >= 20
      ? Math.min(n, Math.round(settings.customLookbackBars))
      : Math.min(n, 800);
  const offset = n - sliceLen;
  const windowCandles = offset > 0 ? candles.slice(offset) : candles;

  const swingLen = Math.max(2, Math.min(25, Math.round(settings.swingLength || 5)));
  const pivots = extractCausalSwings(windowCandles, swingLen);
  const raw = runStructureEngine(windowCandles, pivots, settings.confirmMode);

  const filtered = raw.events.filter((ev) => {
    if (ev.kind === 'CHoCH') return settings.showChoch && settings.chochLine.enabled;
    if (!settings.showBos) return false;
    return ev.direction === 'bullish' ? settings.bullishLine.enabled : settings.bearishLine.enabled;
  });
  const maxEv = Math.max(2, Math.min(60, Math.round(settings.maxEvents || 15)));
  const capped = filtered.slice(-maxEv);
  const cappedSwings = raw.swingTags.slice(-Math.max(12, maxEv * 2));

  let bosCount = 0;
  let chochCount = 0;
  for (const ev of capped) {
    if (ev.kind === 'BOS') bosCount += 1;
    else chochCount += 1;
  }

  return {
    trend: raw.trend,
    events: capped,
    swingTags: cappedSwings,
    bosCount,
    chochCount,
    lastHighPivotPrice: raw.lastHighPivotPrice,
    lastLowPivotPrice: raw.lastLowPivotPrice,
  };
}

// ---------------------------------------------------------------------------
// 2. Fair Value Gaps (FVG + 50% CE + O(N) Active-List Auto-Mitigation)
// ---------------------------------------------------------------------------

export interface FairValueGapZone {
  id: string;
  direction: 'bullish' | 'bearish';
  top: number;
  bottom: number;
  mid: number;
  startIndex: number;
  startTimeSec: number;
  endTimeSec: number | null; // null = still active (extends to right edge)
  mitigated: boolean;
  gapSize: number;
}

export interface FvgComputedResult {
  zones: FairValueGapZone[];
  activeCount: number;
  bullishActiveCount: number;
  bearishActiveCount: number;
}

export function computeFairValueGaps(
  candles: readonly CanonicalCandle[],
  settings: FvgSettings,
): FvgComputedResult | null {
  const n = candles.length;
  if (n < 3) return null;

  const sliceLen =
    settings.coordinateMode === 'custom' && settings.customLookbackBars && settings.customLookbackBars >= 20
      ? Math.min(n, Math.round(settings.customLookbackBars))
      : Math.min(n, 700);
  const offset = n - sliceLen;
  const windowCandles = offset > 0 ? candles.slice(offset) : candles;
  const wn = windowCandles.length;
  const atrArr = computeAtrArray(windowCandles, 14);
  const minAtrMult = Math.max(0, Math.min(3, Number(settings.minGapAtrMult ?? 0.1)));

  // Single-pass O(N) active-list sweep: each bar tests only currently unmitigated FVGs
  const activePool: FairValueGapZone[] = [];
  const mitigatedPool: FairValueGapZone[] = [];

  for (let i = 2; i < wn; i += 1) {
    const c2 = windowCandles[i];
    if (!isValidBar(c2)) continue;
    const barTimeSec = toSec(c2.openTimeMs);

    // 1. Mitigate any prior active FVGs touched by bar `i` (all prior FVGs have startIndex <= i - 2)
    let writeIdx = 0;
    for (let k = 0; k < activePool.length; k += 1) {
      const z = activePool[k];
      if (isZoneMitigatedAtBar(c2, z.direction, z.top, z.bottom, settings.mitigationMode)) {
        z.mitigated = true;
        z.endTimeSec = barTimeSec;
        if (settings.showMitigated) {
          mitigatedPool.push(z);
        }
      } else {
        activePool[writeIdx++] = z;
      }
    }
    activePool.length = writeIdx;

    // 2. Check if 3-candle pattern (c0, c1, c2) forms a brand-new FVG
    const c0 = windowCandles[i - 2];
    const c1 = windowCandles[i - 1];
    if (!isValidBar(c0) || !isValidBar(c1)) continue;

    const minGap = atrArr[i] * minAtrMult;
    if (c2.low > c0.high && c2.low - c0.high >= minGap && settings.bullishZone.enabled) {
      activePool.push({
        id: `fvg-bullish-${toSec(c1.openTimeMs)}`,
        direction: 'bullish',
        top: c2.low,
        bottom: c0.high,
        mid: (c2.low + c0.high) * 0.5,
        startIndex: i - 1,
        startTimeSec: toSec(c1.openTimeMs),
        endTimeSec: null,
        mitigated: false,
        gapSize: c2.low - c0.high,
      });
    } else if (c2.high < c0.low && c0.low - c2.high >= minGap && settings.bearishZone.enabled) {
      activePool.push({
        id: `fvg-bearish-${toSec(c1.openTimeMs)}`,
        direction: 'bearish',
        top: c0.low,
        bottom: c2.high,
        mid: (c0.low + c2.high) * 0.5,
        startIndex: i - 1,
        startTimeSec: toSec(c1.openTimeMs),
        endTimeSec: null,
        mitigated: false,
        gapSize: c0.low - c2.high,
      });
    }
  }

  const maxBoxes = Math.max(1, Math.min(40, Math.round(settings.maxBoxes || 12)));
  const keptActive = activePool.slice(-maxBoxes);
  const rem = Math.max(0, maxBoxes - keptActive.length);
  const keptMitigated = rem > 0 ? mitigatedPool.slice(-rem) : [];
  const zones = [...keptMitigated, ...keptActive].sort((a, b) => a.startTimeSec - b.startTimeSec);

  let bullishActiveCount = 0;
  let bearishActiveCount = 0;
  for (const z of keptActive) {
    if (z.direction === 'bullish') bullishActiveCount += 1;
    else bearishActiveCount += 1;
  }

  return {
    zones,
    activeCount: keptActive.length,
    bullishActiveCount,
    bearishActiveCount,
  };
}

// ---------------------------------------------------------------------------
// 3. Order Blocks & Equal Highs / Lows (OB + EQH/EQL + Liquidity Sweeps)
// ---------------------------------------------------------------------------

export interface OrderBlockZone {
  id: string;
  direction: 'bullish' | 'bearish';
  top: number;
  bottom: number;
  mid: number;
  startTimeSec: number;
  endTimeSec: number | null; // null = active unmitigated OB
  mitigated: boolean;
  triggerKind: 'BOS' | 'CHoCH';
}

export interface EqualHighLowPool {
  id: string;
  kind: 'EQH' | 'EQL';
  price: number;
  firstTimeSec: number;
  secondTimeSec: number;
  swept: boolean;
  sweepTimeSec: number | null;
}

export interface ObEqhlComputedResult {
  orderBlocks: OrderBlockZone[];
  eqhlPools: EqualHighLowPool[];
  activeObCount: number;
  activeEqhlCount: number;
  sweptCount: number;
}

export function computeOrderBlocksAndEqhl(
  candles: readonly CanonicalCandle[],
  settings: ObEqhlSettings,
): ObEqhlComputedResult | null {
  const n = candles.length;
  if (n < 10) return null;

  const sliceLen =
    settings.coordinateMode === 'custom' && settings.customLookbackBars && settings.customLookbackBars >= 20
      ? Math.min(n, Math.round(settings.customLookbackBars))
      : Math.min(n, 700);
  const offset = n - sliceLen;
  const windowCandles = offset > 0 ? candles.slice(offset) : candles;
  const wn = windowCandles.length;
  const swingLen = Math.max(2, Math.min(20, Math.round(settings.swingLength || 5)));
  const atrArr = computeAtrArray(windowCandles, 14);

  // Single shared swing extraction for both Order Blocks and EQH/EQL (eliminates 2x redundant scan)
  const sharedPivots = extractCausalSwings(windowCandles, swingLen);

  // 3A. Order Blocks anchored to structural breaks + O(N) active-list mitigation
  const activeObsPool: OrderBlockZone[] = [];
  const mitigatedObsPool: OrderBlockZone[] = [];

  if (settings.showOrderBlocks && sharedPivots.length > 0) {
    const struct = runStructureEngine(windowCandles, sharedPivots, 'close');
    const breaksByBar = new Map<number, StructureBreakEvent[]>();
    for (const ev of struct.events.slice(-48)) {
      const arr = breaksByBar.get(ev.breakIndex);
      if (arr) arr.push(ev);
      else breaksByBar.set(ev.breakIndex, [ev]);
    }

    const seenKeys = new Set<string>();
    for (let i = 0; i < wn; i += 1) {
      const bar = windowCandles[i];
      if (isValidBar(bar)) {
        const barSec = toSec(bar.openTimeMs);
        // Mitigate active OBs formed before bar `i`
        let writeIdx = 0;
        for (let k = 0; k < activeObsPool.length; k += 1) {
          const ob = activeObsPool[k];
          if (isZoneMitigatedAtBar(bar, ob.direction, ob.top, ob.bottom, settings.mitigationMode)) {
            ob.mitigated = true;
            ob.endTimeSec = barSec;
            if (settings.showMitigatedOb) mitigatedObsPool.push(ob);
          } else {
            activeObsPool[writeIdx++] = ob;
          }
        }
        activeObsPool.length = writeIdx;
      }

      const evs = breaksByBar.get(i);
      if (!evs) continue;
      for (const ev of evs) {
        if (ev.direction === 'bullish' && !settings.bullObLine.enabled) continue;
        if (ev.direction === 'bearish' && !settings.bearObLine.enabled) continue;

        const searchStart = Math.max(0, Math.min(ev.pivotIndex, ev.breakIndex - 1));
        const searchEnd = Math.max(searchStart, ev.breakIndex - 1);
        let obIdx = -1;
        for (let b = searchEnd; b >= searchStart; b -= 1) {
          const c = windowCandles[b];
          if (!isValidBar(c)) continue;
          const isOpposing = ev.direction === 'bullish' ? c.close < c.open : c.close > c.open;
          if (isOpposing) {
            obIdx = b;
            break;
          }
        }
        if (obIdx < 0) {
          let extreme = ev.direction === 'bullish' ? Infinity : -Infinity;
          for (let b = searchStart; b <= searchEnd; b += 1) {
            const c = windowCandles[b];
            if (!isValidBar(c)) continue;
            if (ev.direction === 'bullish' && c.low < extreme) {
              extreme = c.low;
              obIdx = b;
            } else if (ev.direction === 'bearish' && c.high > extreme) {
              extreme = c.high;
              obIdx = b;
            }
          }
        }
        if (obIdx < 0 || !isValidBar(windowCandles[obIdx])) continue;

        const obBar = windowCandles[obIdx];
        const startTimeSec = toSec(obBar.openTimeMs);
        const dedupeKey = `${ev.direction}:${startTimeSec}`;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);

        const top =
          settings.obSourceMode === 'body' ? Math.max(obBar.open, obBar.close) : obBar.high;
        const bottom =
          settings.obSourceMode === 'body' ? Math.min(obBar.open, obBar.close) : obBar.low;
        if (top <= bottom) continue;

        activeObsPool.push({
          id: `ob-${ev.direction}-${startTimeSec}`,
          direction: ev.direction,
          top,
          bottom,
          mid: (top + bottom) * 0.5,
          startTimeSec,
          endTimeSec: null,
          mitigated: false,
          triggerKind: ev.kind,
        });
      }
    }
  }

  const maxObs = Math.max(1, Math.min(20, Math.round(settings.maxOrderBlocks || 6)));
  const activeObs = activeObsPool.slice(-maxObs);
  const mitObs = mitigatedObsPool.slice(-Math.max(0, maxObs - activeObs.length));
  const finalObs = [...mitObs, ...activeObs].sort((a, b) => a.startTimeSec - b.startTimeSec);

  // 3B. Multi-Swing Equal Highs (EQH) & Equal Lows (EQL) with Intervening-Sweep Guard
  const eqhlPools: EqualHighLowPool[] = [];
  if (settings.showEqhl && sharedPivots.length >= 2) {
    const tolMult = Math.max(0.05, Math.min(1.0, Number(settings.eqhlToleranceAtr ?? 0.2)));
    const highs = sharedPivots.filter((p) => p.kind === 'high');
    const lows = sharedPivots.filter((p) => p.kind === 'low');

    const detectPools = (list: SwingPivot[], kind: 'EQH' | 'EQL') => {
      if ((kind === 'EQH' && !settings.eqhLine.enabled) || (kind === 'EQL' && !settings.eqlLine.enabled)) {
        return;
      }
      const usedFirstIndices = new Set<number>();
      for (let i = 1; i < list.length; i += 1) {
        const cur = list[i];
        const refAtr = Math.max(atrArr[cur.index] || 0, cur.price * 0.0005);
        const tol = refAtr * tolMult;

        // Check up to 4 prior swing pivots (catches double tops/bottoms even with a minor inner swing!)
        let matchedPrev: SwingPivot | null = null;
        for (let pIdx = i - 1; pIdx >= Math.max(0, i - 4); pIdx -= 1) {
          const cand = list[pIdx];
          if (usedFirstIndices.has(cand.index)) continue;
          if (Math.abs(cur.price - cand.price) > tol) continue;

          // Ensure no intervening bar cleanly swept past the level before `cur` formed
          const level = kind === 'EQH' ? Math.max(cand.price, cur.price) : Math.min(cand.price, cur.price);
          let invalidated = false;
          for (let b = cand.index + 1; b < cur.index; b += 1) {
            const cb = windowCandles[b];
            if (!isValidBar(cb)) continue;
            if (kind === 'EQH' ? cb.high > level + tol * 0.25 : cb.low < level - tol * 0.25) {
              invalidated = true;
              break;
            }
          }
          if (!invalidated) {
            matchedPrev = cand;
            break;
          }
        }

        if (!matchedPrev) continue;
        usedFirstIndices.add(matchedPrev.index);

        const level =
          kind === 'EQH'
            ? Math.max(matchedPrev.price, cur.price)
            : Math.min(matchedPrev.price, cur.price);
        let swept = false;
        let sweepTimeSec: number | null = null;
        for (let j = cur.index + 1; j < wn; j += 1) {
          const cj = windowCandles[j];
          if (!isValidBar(cj)) continue;
          if (kind === 'EQH' ? cj.high > level : cj.low < level) {
            swept = true;
            sweepTimeSec = toSec(cj.openTimeMs);
            break;
          }
        }
        if (swept && !settings.showSweeps) continue;
        eqhlPools.push({
          id: `${kind.toLowerCase()}-${matchedPrev.timeSec}-${cur.timeSec}`,
          kind,
          price: level,
          firstTimeSec: matchedPrev.timeSec,
          secondTimeSec: cur.timeSec,
          swept,
          sweepTimeSec,
        });
      }
    };

    detectPools(highs, 'EQH');
    detectPools(lows, 'EQL');
  }

  const maxEqhl = Math.max(2, Math.min(20, Math.round(settings.maxEqhl || 6)));
  eqhlPools.sort((a, b) => a.secondTimeSec - b.secondTimeSec);
  const activeEqhl = eqhlPools.filter((p) => !p.swept).slice(-maxEqhl);
  const sweptEqhl = eqhlPools
    .filter((p) => p.swept)
    .slice(-Math.max(0, maxEqhl - activeEqhl.length));
  const finalEqhl = [...sweptEqhl, ...activeEqhl].sort((a, b) => a.secondTimeSec - b.secondTimeSec);

  return {
    orderBlocks: finalObs,
    eqhlPools: finalEqhl,
    activeObCount: activeObs.length,
    activeEqhlCount: activeEqhl.length,
    sweptCount: finalEqhl.filter((p) => p.swept).length,
  };
}

// ---------------------------------------------------------------------------
// 4. Auto Support & Resistance (Multi-Touch ATR-Clustered Zones + Role Reversal)
// ---------------------------------------------------------------------------

export interface AutoSrZone {
  id: string;
  role: 'support' | 'resistance' | 'flip';
  price: number;
  top: number;
  bottom: number;
  touches: number;
  highTouches: number;
  lowTouches: number;
  firstTimeSec: number;
  lastTimeSec: number;
  strengthScore: number;
}

export interface AutoSrComputedResult {
  referencePrice: number;
  zones: AutoSrZone[];
  nearestResistance: number | null;
  nearestSupport: number | null;
  supportCount: number;
  resistanceCount: number;
}

export function computeAutoSupportResistance(
  candles: readonly CanonicalCandle[],
  settings: AutoSrSettings,
  livePrice?: number | null,
  isReplayActive = false,
): AutoSrComputedResult | null {
  const n = candles.length;
  if (n < 12) return null;

  const lookback = Math.max(50, Math.min(2000, Math.round(settings.lookbackBars || 300)));
  const offset = Math.max(0, n - lookback);
  const windowCandles = offset > 0 ? candles.slice(offset) : candles;
  const wn = windowCandles.length;

  let refPrice = 0;
  for (let i = wn - 1; i >= 0; i -= 1) {
    if (isValidBar(windowCandles[i])) {
      refPrice = windowCandles[i].close;
      break;
    }
  }
  if (!isReplayActive && typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0) {
    refPrice = livePrice;
  }
  if (refPrice <= 0) return null;

  const atrArr = computeAtrArray(windowCandles, 14);
  const currentAtr = Math.max(atrArr[wn - 1] || 0, refPrice * 0.002);
  const clusterRadius = currentAtr * Math.max(0.15, Math.min(2.0, Number(settings.zoneWidthAtr ?? 0.5)));

  const pivotStrength = Math.max(3, Math.min(25, Math.round(settings.pivotStrength || 8)));
  const pivots = extractCausalSwings(windowCandles, pivotStrength);

  interface Cluster {
    sum: number;
    count: number;
    minPrice: number;
    maxPrice: number;
    highTouches: number;
    lowTouches: number;
    firstTimeSec: number;
    lastTimeSec: number;
    lastIdx: number;
  }

  const clusters: Cluster[] = [];
  for (const pv of pivots) {
    let best: Cluster | null = null;
    let bestDist = Infinity;
    for (const cl of clusters) {
      const mean = cl.sum / cl.count;
      const dist = Math.abs(pv.price - mean);
      if (dist <= clusterRadius && dist < bestDist) {
        bestDist = dist;
        best = cl;
      }
    }
    if (best) {
      best.sum += pv.price;
      best.count += 1;
      if (pv.price < best.minPrice) best.minPrice = pv.price;
      if (pv.price > best.maxPrice) best.maxPrice = pv.price;
      if (pv.kind === 'high') best.highTouches += 1;
      else best.lowTouches += 1;
      if (pv.timeSec < best.firstTimeSec) best.firstTimeSec = pv.timeSec;
      if (pv.timeSec > best.lastTimeSec) best.lastTimeSec = pv.timeSec;
      if (pv.index > best.lastIdx) best.lastIdx = pv.index;
    } else {
      clusters.push({
        sum: pv.price,
        count: 1,
        minPrice: pv.price,
        maxPrice: pv.price,
        highTouches: pv.kind === 'high' ? 1 : 0,
        lowTouches: pv.kind === 'low' ? 1 : 0,
        firstTimeSec: pv.timeSec,
        lastTimeSec: pv.timeSec,
        lastIdx: pv.index,
      });
    }
  }

  const minTouches = Math.max(1, Math.min(6, Math.round(settings.minTouches || 2)));
  const maxZones = Math.max(2, Math.min(16, Math.round(settings.maxZones || 6)));
  const halfBand = clusterRadius * 0.35;

  let zones: AutoSrZone[] = clusters
    .filter((cl) => cl.count >= minTouches)
    .map((cl, idx) => {
      const mean = cl.sum / cl.count;
      const top = Math.max(cl.maxPrice, mean + halfBand);
      const bottom = Math.max(0.000001, Math.min(cl.minPrice, mean - halfBand));
      const isFlip = settings.showRoleReversal && cl.highTouches > 0 && cl.lowTouches > 0;
      const role: AutoSrZone['role'] = isFlip
        ? 'flip'
        : mean >= refPrice
          ? 'resistance'
          : 'support';
      const recencyBonus = (cl.lastIdx / Math.max(1, wn)) * 1.4;
      const distPct = Math.abs(mean - refPrice) / refPrice;
      const proximityBonus = Math.max(0, 1.5 - distPct * 12);
      const strengthScore = cl.count * 2.2 + recencyBonus + proximityBonus + (isFlip ? 1.0 : 0);
      return {
        id: `sr-${role}-${idx}-${Math.round(mean * 100)}`,
        role,
        price: mean,
        top,
        bottom,
        touches: cl.count,
        highTouches: cl.highTouches,
        lowTouches: cl.lowTouches,
        firstTimeSec: cl.firstTimeSec,
        lastTimeSec: cl.lastTimeSec,
        strengthScore,
      };
    });

  zones.sort((a, b) => b.strengthScore - a.strengthScore);
  const selected: AutoSrZone[] = [];
  for (const z of zones) {
    if (selected.length >= maxZones) break;
    if (selected.some((s) => Math.abs(s.price - z.price) < clusterRadius * 0.85)) continue;
    selected.push(z);
  }
  zones = selected;

  if (settings.coordinateMode === 'custom') {
    const rawRes =
      settings.customResistancePrice !== null && settings.customResistancePrice > 0
        ? settings.customResistancePrice
        : null;
    const rawSup =
      settings.customSupportPrice !== null && settings.customSupportPrice > 0
        ? settings.customSupportPrice
        : null;
    // Auto-normalize inverted custom Resistance < Support so labels and nearest bounds stay coherent
    const normRes = rawRes !== null && rawSup !== null ? Math.max(rawRes, rawSup) : rawRes;
    const normSup = rawRes !== null && rawSup !== null ? Math.min(rawRes, rawSup) : rawSup;
    const firstSec = isValidBar(windowCandles[0]) ? toSec(windowCandles[0].openTimeMs) : 0;
    const lastSec = isValidBar(windowCandles[wn - 1]) ? toSec(windowCandles[wn - 1].openTimeMs) : 0;
    const customZones: AutoSrZone[] = [];
    if (normRes !== null) {
      customZones.push({
        id: 'sr-custom-resistance',
        role: 'resistance',
        price: normRes,
        top: normRes + halfBand,
        bottom: Math.max(0.000001, normRes - halfBand),
        touches: 1,
        highTouches: 1,
        lowTouches: 0,
        firstTimeSec: firstSec,
        lastTimeSec: lastSec,
        strengthScore: 999,
      });
    }
    if (normSup !== null) {
      customZones.push({
        id: 'sr-custom-support',
        role: 'support',
        price: normSup,
        top: normSup + halfBand,
        bottom: Math.max(0.000001, normSup - halfBand),
        touches: 1,
        highTouches: 0,
        lowTouches: 1,
        firstTimeSec: firstSec,
        lastTimeSec: lastSec,
        strengthScore: 999,
      });
    }
    if (customZones.length > 0) {
      zones = customZones;
    }
  }

  zones.sort((a, b) => b.price - a.price);

  let nearestResistance: number | null = null;
  let nearestSupport: number | null = null;
  let supportCount = 0;
  let resistanceCount = 0;
  for (const z of zones) {
    if (z.price >= refPrice) {
      resistanceCount += 1;
      if (nearestResistance === null || z.price < nearestResistance) nearestResistance = z.price;
    } else {
      supportCount += 1;
      if (nearestSupport === null || z.price > nearestSupport) nearestSupport = z.price;
    }
  }

  return {
    referencePrice: refPrice,
    zones,
    nearestResistance,
    nearestSupport,
    supportCount,
    resistanceCount,
  };
}
