/**
 * ATAS-Style Institutional Orderflow Trio Engine
 *  1. HVN Profile      — Unmitigated High Volume Node horizontal bars (`113 | 66%` split fill)
 *  2. Imbalance Levels — Unmitigated Stacked Bid/Ask Imbalance rays (`5x | 29`, `8x | 27`)
 *  3. Heavy Absorption — Glowing wick-anchored passive limit absorption circles (`178`, `86`)
 *
 * Strictly causal (ZERO lookahead bias, ZERO Bar Replay leaks, O(N log W) median & O(N) sweep):
 *  - Tier 1 (Real Executed Footprint / Exchange Trades): Uses exact per-price Bid×Ask clusters,
 *    tick-adjacent diagonal stacked imbalances, and wick-band footprint absorption when `footprintMap` is available.
 *  - Tier 2 (Real-Volume / OHLCV Microstructure): Uses `buyVolume`/`sellVolume`/`takerBuyBaseVolume`
 *    or price-rejection microstructure (with 0-volume OTC Forex range-activity fallback) so clean zones
 *    render on normal Candlestick charts across Crypto, NSE Stocks/F&O, and Forex.
 */

import type {
  CanonicalCandle,
  FootprintCandle,
  OrderflowMarkersSettings,
} from '../types/market';

export interface AtasHvnZone {
  id: string;
  barIndex: number;
  startTimeMs: number;
  startTimeSec: number;
  endTimeSec: number | null; // null = active/unmitigated (extends to chart right edge)
  mitigated: boolean;
  priceLow: number;
  priceHigh: number;
  centerPrice: number;
  totalVolume: number;
  buyPct: number; // 0..100
  dominantPct: number; // 50..100
  dominantSide: 'BUY' | 'SELL';
  label: string; // e.g. "113 | 66%"
  source: 'footprint' | 'ohlc';
}

export interface AtasImbalanceLevel {
  id: string;
  barIndex: number;
  startTimeMs: number;
  startTimeSec: number;
  endTimeSec: number | null; // null = untested/unmitigated ray (extends to chart right edge)
  mitigated: boolean;
  price: number;
  bandLow: number;
  bandHigh: number;
  side: 'BUY' | 'SELL';
  stackCount: number; // e.g. 5 -> "5x"
  volume: number;
  label: string; // e.g. "5x | 29" or "8x | 27"
  source: 'footprint' | 'ohlc';
}

export interface AtasHeavyAbsorptionCircle {
  id: string;
  barIndex: number;
  candleOpenMs: number;
  timeSec: number;
  price: number;
  /** BUY_ABSORPTION = passive limit buyers absorbed aggressive market sellers at lows (bullish reversal, red circle in ATAS) */
  /** SELL_ABSORPTION = passive limit sellers absorbed aggressive market buyers at highs (bearish reversal, green circle in ATAS) */
  side: 'BUY_ABSORPTION' | 'SELL_ABSORPTION';
  absorbedVolume: number;
  delta: number;
  intensity: number; // 0.35 .. 1.0 (scales circle radius cleanly)
  onZoneConfluence: boolean; // true when aligned with an active HVN or Imbalance zone
  label: string; // e.g. "178", "86", "1.4K"
  source: 'footprint' | 'ohlc';
}

export interface AtasOrderflowTrioResult {
  hvnZones: AtasHvnZone[];
  imbalanceLevels: AtasImbalanceLevel[];
  absorptionCircles: AtasHeavyAbsorptionCircle[];
}

interface SharedAtasPrecompute {
  confirmedEnd: number;
  effVols: number[];
  medVols: number[];
  atrs: number[];
  fpBySec: Map<number, FootprintCandle> | null;
  maxFootprintOpenMs: number | null;
  syntheticRangeMode: boolean;
}

export function formatAtasCompactVol(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000_000) {
    return `${(abs / 1_000_000_000_000).toFixed(abs >= 10_000_000_000_000 ? 1 : 2).replace(/\.?0+$/, '')}T`;
  }
  if (abs >= 1_000_000_000) {
    return `${(abs / 1_000_000_000).toFixed(abs >= 10_000_000_000 ? 1 : 2).replace(/\.?0+$/, '')}B`;
  }
  if (abs >= 1_000_000) return `${(abs / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2)}M`;
  if (abs >= 10_000) return `${(abs / 1_000).toFixed(1)}K`;
  if (abs >= 1_000) return `${(abs / 1_000).toFixed(2).replace(/\.?0+$/, '')}K`;
  if (abs >= 10) return String(Math.round(abs));
  if (abs >= 1) return abs.toFixed(1).replace(/\.0$/, '');
  return abs.toFixed(2).replace(/\.?0+$/, '') || '0';
}

function priceEps(refPrice: number): number {
  const abs = Math.abs(refPrice);
  if (!Number.isFinite(abs) || abs <= 0) return 1e-12;
  return Math.max(abs * 1e-6, 1e-12);
}

function stablePriceKey(price: number): string {
  if (!Number.isFinite(price)) return '0';
  return price.toPrecision(6);
}

function estimateBarAtr(candles: readonly CanonicalCandle[], period = 14): number[] {
  const n = candles.length;
  const out = new Array<number>(n).fill(0);
  if (n === 0) return out;
  let running = 0;
  let validBars = 0;
  let prevClose: number | null = null;
  for (let i = 0; i < n; i += 1) {
    const c = candles[i];
    const hasHighLow = Number.isFinite(c.high) && Number.isFinite(c.low);
    const hl = hasHighLow ? Math.max(0, c.high - c.low) : 0;
    let tr = hl;
    if (prevClose !== null && hasHighLow) {
      tr = Math.max(hl, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
    }
    if (!Number.isFinite(tr) || tr < 0) {
      tr = 0;
    }
    if (hasHighLow) {
      validBars += 1;
      if (validBars <= period) {
        running += tr;
        out[i] = running / validBars;
      } else {
        running = (running * (period - 1) + tr) / period;
        out[i] = running;
      }
    } else {
      out[i] = validBars > 0 ? (validBars <= period ? running / validBars : running) : 0;
    }
    if (Number.isFinite(c.close)) {
      prevClose = c.close;
    }
  }
  return out;
}

function deriveCandleBuySell(
  candle: CanonicalCandle,
  fp?: FootprintCandle | null,
  fallbackTotalVol?: number,
): { buyVol: number; sellVol: number; totalVol: number; source: 'footprint' | 'ohlc' } {
  if (fp && Number.isFinite(fp.totalAskVolume) && Number.isFinite(fp.totalBidVolume)) {
    const ask = Math.max(0, fp.totalAskVolume);
    const bid = Math.max(0, fp.totalBidVolume);
    const tot = ask + bid;
    if (tot > 0) {
      return { buyVol: ask, sellVol: bid, totalVol: tot, source: 'footprint' };
    }
  }

  const rawVol = Number.isFinite(candle.volume) && candle.volume > 0 ? candle.volume : 0;
  const totalVol = rawVol > 0 ? rawVol : Math.max(0, fallbackTotalVol ?? 0);
  if (
    typeof candle.buyVolume === 'number' &&
    typeof candle.sellVolume === 'number' &&
    Number.isFinite(candle.buyVolume) &&
    Number.isFinite(candle.sellVolume) &&
    candle.buyVolume + candle.sellVolume > 0
  ) {
    const buy = Math.max(0, candle.buyVolume);
    const sell = Math.max(0, candle.sellVolume);
    return { buyVol: buy, sellVol: sell, totalVol: buy + sell, source: 'ohlc' };
  }

  const rawTakerBuy = (candle as { takerBuyBaseVolume?: number }).takerBuyBaseVolume;
  if (
    typeof rawTakerBuy === 'number' &&
    Number.isFinite(rawTakerBuy) &&
    rawTakerBuy >= 0 &&
    totalVol > 0 &&
    rawTakerBuy <= totalVol * 1.05
  ) {
    const buy = Math.min(totalVol, rawTakerBuy);
    return { buyVol: buy, sellVol: Math.max(0, totalVol - buy), totalVol, source: 'ohlc' };
  }

  const range = Math.max(priceEps(candle.close), candle.high - candle.low);
  const closePos = Math.max(0, Math.min(1, (candle.close - candle.low) / range));
  const bodyBias = (candle.close - candle.open) / range;
  const buyShare = Math.max(0.12, Math.min(0.88, 0.5 + bodyBias * 0.34 + (closePos - 0.5) * 0.16));
  return {
    buyVol: totalVol * buyShare,
    sellVol: totalVol * (1 - buyShare),
    totalVol,
    source: 'ohlc',
  };
}

function buildFootprintSecLookup(
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null,
  maxFootprintOpenMs?: number | null,
): Map<number, FootprintCandle> | null {
  if (!footprintMap || footprintMap.size === 0) return null;
  const hasCap = typeof maxFootprintOpenMs === 'number' && Number.isFinite(maxFootprintOpenMs);
  const bySec = new Map<number, FootprintCandle>();
  footprintMap.forEach((fp) => {
    if (fp && Number.isFinite(fp.candleOpenMs)) {
      if (hasCap && fp.candleOpenMs > (maxFootprintOpenMs as number)) return;
      bySec.set(Math.floor(fp.candleOpenMs / 1000), fp);
    }
  });
  return bySec.size > 0 ? bySec : null;
}

function lookupSafeFootprint(
  openTimeMs: number,
  timeSec: number,
  footprintMap: ReadonlyMap<number, FootprintCandle> | null | undefined,
  fpBySec: Map<number, FootprintCandle> | null,
  maxFootprintOpenMs: number | null,
): FootprintCandle | null {
  if (maxFootprintOpenMs !== null && openTimeMs > maxFootprintOpenMs) return null;
  const direct = footprintMap?.get(openTimeMs);
  if (direct) {
    if (maxFootprintOpenMs !== null && direct.candleOpenMs > maxFootprintOpenMs) return null;
    return direct;
  }
  const bySec = fpBySec?.get(timeSec) ?? null;
  if (bySec && maxFootprintOpenMs !== null && bySec.candleOpenMs > maxFootprintOpenMs) return null;
  return bySec;
}

/**
 * Strictly causal O(N log W) rolling median over positive effective volumes.
 * Uses ONLY prior bars (`0..i-1`) once at least 2 prior samples exist so bar `i`
 * never inflates its own baseline AND zero future candles are ever inspected!
 */
function computeCausalRollingMedians(values: readonly number[], lookback = 44): number[] {
  const n = values.length;
  const out = new Array<number>(n).fill(0);
  if (n === 0) return out;

  const sorted: number[] = [];
  const ring = new Array<number>(lookback);
  let ringHead = 0;
  let ringCount = 0;

  const insertSorted = (v: number) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sorted[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    sorted.splice(lo, 0, v);
  };

  const removeSorted = (v: number) => {
    let lo = 0;
    let hi = sorted.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (sorted[mid] < v) lo = mid + 1;
      else if (sorted[mid] > v) hi = mid - 1;
      else {
        sorted.splice(mid, 1);
        return;
      }
    }
  };

  const currentMedian = (): number => {
    const len = sorted.length;
    if (len === 0) return 0;
    const mid = len >>> 1;
    return len % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
  };

  for (let i = 0; i < n; i += 1) {
    const v = values[i];
    // Read strictly causal baseline from prior bars before inserting bar i
    const priorMed = sorted.length >= 2 ? currentMedian() : 0;

    if (Number.isFinite(v) && v > 0) {
      if (ringCount === lookback) {
        removeSorted(ring[ringHead]);
      } else {
        ringCount += 1;
      }
      ring[ringHead] = v;
      ringHead = (ringHead + 1) % lookback;
      insertSorted(v);
    }

    out[i] = priorMed > 0 ? priorMed : currentMedian();
  }

  return out;
}

function buildSharedPrecompute(
  candles: readonly CanonicalCandle[],
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null,
  maxFootprintOpenMs?: number | null,
): SharedAtasPrecompute {
  const n = candles.length;
  // Exclude a trailing incomplete forming candle from pattern generation & close-based mitigation
  // so live ticks / sub-bar replay never flicker zones mid-candle.
  const confirmedEnd = n > 0 && candles[n - 1].isComplete === false ? n - 1 : n;
  const atrs = estimateBarAtr(candles, 14);

  let anyPosVol = false;
  for (let i = 0; i < n; i += 1) {
    if (Number.isFinite(candles[i].volume) && candles[i].volume > 0) {
      anyPosVol = true;
      break;
    }
  }

  // Forex 0-volume OTC fallback: normalize bar range into synthetic tick-activity units
  const effVols = new Array<number>(n);
  if (anyPosVol) {
    for (let i = 0; i < n; i += 1) {
      effVols[i] = Number.isFinite(candles[i].volume) && candles[i].volume > 0 ? candles[i].volume : 0;
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      const c = candles[i];
      const baseAtr = Math.max(atrs[i], priceEps(c.close));
      const rng = Math.max(0, c.high - c.low);
      effVols[i] = rng > 0 ? Math.max(1, (rng / baseAtr) * 25) : 0;
    }
  }

  const medVols = computeCausalRollingMedians(effVols, 44);
  const cap =
    typeof maxFootprintOpenMs === 'number' && Number.isFinite(maxFootprintOpenMs)
      ? maxFootprintOpenMs
      : null;
  const fpBySec = buildFootprintSecLookup(footprintMap, cap);

  return {
    confirmedEnd,
    effVols,
    medVols,
    atrs,
    fpBySec,
    maxFootprintOpenMs: cap,
    syntheticRangeMode: !anyPosVol,
  };
}

function computeAtasHvnZonesInternal(params: {
  candles: readonly CanonicalCandle[];
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null;
  settings: Pick<
    OrderflowMarkersSettings,
    'hvnProfileEnabled' | 'hvnMinRatio' | 'hvnExtendUntilMitigated' | 'hvnMaxZones'
  >;
  pre: SharedAtasPrecompute;
}): { selected: AtasHvnZone[]; allZones: AtasHvnZone[] } {
  const { candles, footprintMap, settings, pre } = params;
  const n = pre.confirmedEnd;
  if (!settings.hvnProfileEnabled || n < 5) return { selected: [], allZones: [] };

  const minRatio = Math.max(1.1, settings.hvnMinRatio || 1.6);
  const maxZones = Math.max(3, Math.min(28, Math.round(settings.hvnMaxZones || 12)));
  const extendUntilMitigated = settings.hvnExtendUntilMitigated !== false;

  const { effVols, medVols, atrs, fpBySec, maxFootprintOpenMs } = pre;
  const allZones: AtasHvnZone[] = [];
  // O(N) active unmitigated set maintained during the single forward scan
  const activeZones: AtasHvnZone[] = [];

  for (let i = 2; i < n; i += 1) {
    const c = candles[i];
    const timeSec = Math.floor(c.openTimeMs / 1000);

    // 1. Mitigate any prior active HVN zones formed at least 2 bars ago (strictly causal O(active))
    if (extendUntilMitigated && activeZones.length > 0) {
      let write = 0;
      for (let a = 0; a < activeZones.length; a += 1) {
        const z = activeZones[a];
        if (i >= z.barIndex + 2) {
          const brokeDown = z.dominantSide === 'BUY' && c.close < z.priceLow;
          const brokeUp = z.dominantSide === 'SELL' && c.close > z.priceHigh;
          if (brokeDown || brokeUp) {
            z.mitigated = true;
            z.endTimeSec = timeSec;
            continue;
          }
        }
        activeZones[write++] = z;
      }
      activeZones.length = write;
    }

    // 2. Causal HVN detection on bar i (no future lookahead!)
    const volI = effVols[i];
    const medV = medVols[i];
    const atr = Math.max(atrs[i], priceEps(c.close));
    if (medV <= 0 || volI < medV * minRatio) continue;

    // Causal prominence vs immediate previous bar (prevents consecutive bar double-stamping without peeking at i+1)
    const prevV = effVols[i - 1] ?? 0;
    if (prevV > 0 && volI < prevV * 0.92) continue;

    const fp = lookupSafeFootprint(c.openTimeMs, timeSec, footprintMap, fpBySec, maxFootprintOpenMs);

    let centerPrice = (c.open + c.close + (c.high + c.low + c.close) / 3) / 3;
    let halfBand = Math.max(atr * 0.14, (c.high - c.low) * 0.14, priceEps(c.close));
    let nodeVol = volI;
    let buyVol = 0;
    let sellVol = 0;
    let source: 'footprint' | 'ohlc' = 'ohlc';

    if (fp && Array.isArray(fp.levels) && fp.levels.length > 0) {
      let pocLv = fp.levels[0];
      for (let k = 1; k < fp.levels.length; k += 1) {
        if (fp.levels[k].totalVolume > pocLv.totalVolume) {
          pocLv = fp.levels[k];
        }
      }
      if (Number.isFinite(pocLv.priceLevel) && pocLv.priceLevel > 0 && pocLv.totalVolume > 0) {
        const askV = Math.max(0, pocLv.askVolume || 0);
        const bidV = Math.max(0, pocLv.bidVolume || 0);
        centerPrice = pocLv.priceLevel;
        halfBand = Math.max((fp.tickSize || 0) * 0.65, atr * 0.13, priceEps(c.close));
        nodeVol = pocLv.totalVolume;
        if (askV + bidV > 0) {
          buyVol = askV;
          sellVol = bidV;
        } else {
          // Pure unclassified footprint volume -> infer directional share from candle structure
          const flow = deriveCandleBuySell(c, null, pocLv.totalVolume);
          buyVol = flow.buyVol;
          sellVol = flow.sellVol;
        }
        source = 'footprint';
      }
    }

    if (source === 'ohlc') {
      const flow = deriveCandleBuySell(c, fp, volI);
      buyVol = flow.buyVol;
      sellVol = flow.sellVol;
      nodeVol = flow.totalVol;
      const bodyTop = Math.max(c.open, c.close);
      const bodyBot = Math.min(c.open, c.close);
      centerPrice =
        buyVol >= sellVol ? bodyBot + (bodyTop - bodyBot) * 0.38 : bodyTop - (bodyTop - bodyBot) * 0.38;
    }

    const totSide = Math.max(1e-12, buyVol + sellVol);
    const buyPct = Math.round((buyVol / totSide) * 100);
    const dominantSide: 'BUY' | 'SELL' = buyPct >= 50 ? 'BUY' : 'SELL';
    const dominantPct = dominantSide === 'BUY' ? buyPct : 100 - buyPct;
    const priceLow = centerPrice - halfBand;
    const priceHigh = centerPrice + halfBand;

    const endTimeSec = extendUntilMitigated
      ? null
      : Math.floor(candles[Math.min(n - 1, i + 18)].openTimeMs / 1000);

    const zone: AtasHvnZone = {
      id: `hvn_${c.openTimeMs}`,
      barIndex: i,
      startTimeMs: c.openTimeMs,
      startTimeSec: timeSec,
      endTimeSec,
      mitigated: false,
      priceLow,
      priceHigh,
      centerPrice,
      totalVolume: nodeVol,
      buyPct,
      dominantPct,
      dominantSide,
      label: `${formatAtasCompactVol(nodeVol)} | ${dominantPct}%`,
      source,
    };

    allZones.push(zone);
    if (extendUntilMitigated) {
      activeZones.push(zone);
    }
  }

  // Prioritize active unmitigated zones + most recent mitigated zones, deduplicating close price overlaps
  const unmitigated = allZones.filter((z) => !z.mitigated);
  const mitigatedList = allZones.filter((z) => z.mitigated);
  const selected: AtasHvnZone[] = [];
  const latestAtr = Math.max(atrs[n - 1] || 0, priceEps(candles[n - 1].close) * 100);
  const minSep = latestAtr * 0.42;

  for (let i = unmitigated.length - 1; i >= 0 && selected.length < maxZones; i -= 1) {
    const z = unmitigated[i];
    const collides = selected.some((ex) => !ex.mitigated && Math.abs(ex.centerPrice - z.centerPrice) < minSep);
    if (!collides) selected.push(z);
  }

  const mitigatedSlots = Math.min(4, Math.max(2, Math.floor(maxZones * 0.35)));
  let addedMit = 0;
  for (let i = mitigatedList.length - 1; i >= 0 && selected.length < maxZones && addedMit < mitigatedSlots; i -= 1) {
    const z = mitigatedList[i];
    if (n - 1 - z.barIndex <= 90) {
      selected.push(z);
      addedMit += 1;
    }
  }

  selected.sort((a, b) => a.barIndex - b.barIndex);
  return { selected, allZones };
}

/**
 * 1. HVN Profile Engine — High Volume Node horizontal zones with Volume + Dominant % split.
 * Automatically terminates bars when price decisively breaks through them (ATAS mitigation).
 */
export function computeAtasHvnZones(params: {
  candles: readonly CanonicalCandle[];
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null;
  maxFootprintOpenMs?: number | null;
  settings: Pick<
    OrderflowMarkersSettings,
    'hvnProfileEnabled' | 'hvnMinRatio' | 'hvnExtendUntilMitigated' | 'hvnMaxZones'
  >;
}): AtasHvnZone[] {
  if (!params.settings.hvnProfileEnabled || params.candles.length < 5) return [];
  const pre = buildSharedPrecompute(params.candles, params.footprintMap, params.maxFootprintOpenMs);
  return computeAtasHvnZonesInternal({ ...params, pre }).selected;
}

function computeAtasImbalanceLevelsInternal(params: {
  candles: readonly CanonicalCandle[];
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null;
  settings: Pick<
    OrderflowMarkersSettings,
    | 'imbalanceLevelsEnabled'
    | 'imbalanceMinRatio'
    | 'imbalanceMinStack'
    | 'imbalanceExtendUntilMitigated'
    | 'imbalanceMaxLevels'
  >;
  pre: SharedAtasPrecompute;
}): { selected: AtasImbalanceLevel[]; allLevels: AtasImbalanceLevel[] } {
  const { candles, footprintMap, settings, pre } = params;
  const n = pre.confirmedEnd;
  if (!settings.imbalanceLevelsEnabled || n < 5) return { selected: [], allLevels: [] };

  const minRatio = Math.max(1.8, settings.imbalanceMinRatio || 3.0);
  const minStack = Math.max(2, Math.min(8, Math.round(settings.imbalanceMinStack || 3)));
  const maxLevels = Math.max(4, Math.min(30, Math.round(settings.imbalanceMaxLevels || 14)));
  const extendUntilMitigated = settings.imbalanceExtendUntilMitigated !== false;

  const { effVols, medVols, atrs, fpBySec, maxFootprintOpenMs } = pre;
  const allLevels: AtasImbalanceLevel[] = [];
  const activeLevels: AtasImbalanceLevel[] = [];

  for (let i = 2; i < n; i += 1) {
    const c = candles[i];
    const timeSec = Math.floor(c.openTimeMs / 1000);

    // 1. Mitigate untested rays touched by bar i (strictly causal single-pass O(active))
    if (extendUntilMitigated && activeLevels.length > 0) {
      let write = 0;
      for (let a = 0; a < activeLevels.length; a += 1) {
        const lv = activeLevels[a];
        if (i >= lv.barIndex + 2 && c.low <= lv.bandHigh && c.high >= lv.bandLow) {
          lv.mitigated = true;
          lv.endTimeSec = timeSec;
          continue;
        }
        activeLevels[write++] = lv;
      }
      activeLevels.length = write;
    }

    const atr = Math.max(atrs[i], priceEps(c.close));
    const fp = lookupSafeFootprint(c.openTimeMs, timeSec, footprintMap, fpBySec, maxFootprintOpenMs);

    const pushLevel = (lv: AtasImbalanceLevel) => {
      if (!extendUntilMitigated) {
        lv.endTimeSec = Math.floor(candles[Math.min(n - 1, i + 15)].openTimeMs / 1000);
      }
      allLevels.push(lv);
      if (extendUntilMitigated) activeLevels.push(lv);
    };

    if (fp && Array.isArray(fp.levels) && fp.levels.length >= minStack + 1) {
      const sorted = fp.levels.slice().sort((a, b) => a.priceLevel - b.priceLevel);
      const maxTickGap = fp.tickSize > 0 ? fp.tickSize * 1.55 : Infinity;
      let buyRun: typeof sorted = [];
      let sellRun: typeof sorted = [];

      const flushRun = (run: typeof sorted, side: 'BUY' | 'SELL') => {
        if (run.length < minStack) return;
        const bandLow = run[0].priceLevel;
        const bandHigh = run[run.length - 1].priceLevel;
        const price = (bandLow + bandHigh) * 0.5;
        const vol = run.reduce(
          (acc, lv) => acc + (side === 'BUY' ? Math.max(0, lv.askVolume) : Math.max(0, lv.bidVolume)),
          0,
        );
        if (vol <= 0) return;
        pushLevel({
          id: `imb_${side}_${c.openTimeMs}_${stablePriceKey(price)}`,
          barIndex: i,
          startTimeMs: c.openTimeMs,
          startTimeSec: timeSec,
          endTimeSec: null,
          mitigated: false,
          price,
          bandLow,
          bandHigh,
          side,
          stackCount: run.length,
          volume: vol,
          label: `${run.length}x | ${formatAtasCompactVol(vol)}`,
          source: 'footprint',
        });
      };

      for (let k = 1; k < sorted.length; k += 1) {
        const cur = sorted[k];
        const below = sorted[k - 1];
        const adjacent = cur.priceLevel - below.priceLevel <= maxTickGap;
        if (!adjacent) {
          flushRun(buyRun, 'BUY');
          buyRun = [];
          flushRun(sellRun, 'SELL');
          sellRun = [];
          continue;
        }

        const buyImb =
          cur.askVolume > 0 &&
          (below.bidVolume > 0
            ? cur.askVolume >= below.bidVolume * minRatio
            : cur.askVolume >= (fp.totalVolume / sorted.length) * 1.4);
        const sellImb =
          below.bidVolume > 0 &&
          (cur.askVolume > 0
            ? below.bidVolume >= cur.askVolume * minRatio
            : below.bidVolume >= (fp.totalVolume / sorted.length) * 1.4);

        if (buyImb) {
          buyRun.push(cur);
        } else {
          flushRun(buyRun, 'BUY');
          buyRun = [];
        }
        if (sellImb) {
          sellRun.push(below);
        } else {
          flushRun(sellRun, 'SELL');
          sellRun = [];
        }
      }
      flushRun(buyRun, 'BUY');
      flushRun(sellRun, 'SELL');
      continue;
    }

    // Tier 2 (OHLCV / Real-Volume Microstructure Imbalance Detection)
    const volI = effVols[i];
    const medV = medVols[i];
    const range = c.high - c.low;
    if (medV <= 0 || range <= 0 || volI < medV * 1.35) continue;

    const body = Math.abs(c.close - c.open);
    const bodyRatio = body / range;
    if (bodyRatio < 0.52 || range < atr * 0.72) continue;

    const flow = deriveCandleBuySell(c, null, volI);
    const isBull = c.close > c.open;
    const dominantVol = isBull ? flow.buyVol : flow.sellVol;
    const opposingVol = Math.max(1e-12, isBull ? flow.sellVol : flow.buyVol);
    const effRatio = dominantVol / opposingVol;
    const proxyMinRatio = Math.max(1.55, Math.min(2.8, minRatio * 0.62));
    if (effRatio < proxyMinRatio) continue;

    const strengthScore = (range / atr) * (volI / medV);
    const stackCount = Math.max(minStack, Math.min(9, Math.round(minStack + (strengthScore - 1.2) * 1.6)));
    const halfBand = Math.max(atr * 0.08, body * 0.1, priceEps(c.close));
    const price = isBull ? c.open + body * 0.34 : c.open - body * 0.34;

    pushLevel({
      id: `imb_${isBull ? 'BUY' : 'SELL'}_${c.openTimeMs}_${stablePriceKey(price)}`,
      barIndex: i,
      startTimeMs: c.openTimeMs,
      startTimeSec: timeSec,
      endTimeSec: null,
      mitigated: false,
      price,
      bandLow: price - halfBand,
      bandHigh: price + halfBand,
      side: isBull ? 'BUY' : 'SELL',
      stackCount,
      volume: dominantVol,
      label: `${stackCount}x | ${formatAtasCompactVol(dominantVol)}`,
      source: 'ohlc',
    });
  }

  const untested = allLevels.filter((c) => !c.mitigated);
  const tested = allLevels.filter((c) => c.mitigated);
  const selected: AtasImbalanceLevel[] = [];
  const latestAtr = Math.max(atrs[n - 1] || 0, priceEps(candles[n - 1].close) * 100);
  const minSep = latestAtr * 0.32;

  for (let i = untested.length - 1; i >= 0 && selected.length < maxLevels; i -= 1) {
    const lv = untested[i];
    const collides = selected.some(
      (ex) => !ex.mitigated && ex.side === lv.side && Math.abs(ex.price - lv.price) < minSep,
    );
    if (!collides) selected.push(lv);
  }

  const testedCap = Math.min(5, Math.max(2, Math.floor(maxLevels * 0.35)));
  let addedTested = 0;
  for (let i = tested.length - 1; i >= 0 && selected.length < maxLevels && addedTested < testedCap; i -= 1) {
    const lv = tested[i];
    if (n - 1 - lv.barIndex <= 80) {
      selected.push(lv);
      addedTested += 1;
    }
  }

  selected.sort((a, b) => a.barIndex - b.barIndex);
  return { selected, allLevels };
}

/**
 * 2. Imbalance Levels Engine — Stacked Buy/Sell Imbalance Rays (`5x | 29`, `8x | 27`).
 * Extends untested rays to the right edge as surgical TP/SL targets & auto-stops when price touches them.
 */
export function computeAtasImbalanceLevels(params: {
  candles: readonly CanonicalCandle[];
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null;
  maxFootprintOpenMs?: number | null;
  settings: Pick<
    OrderflowMarkersSettings,
    | 'imbalanceLevelsEnabled'
    | 'imbalanceMinRatio'
    | 'imbalanceMinStack'
    | 'imbalanceExtendUntilMitigated'
    | 'imbalanceMaxLevels'
  >;
}): AtasImbalanceLevel[] {
  if (!params.settings.imbalanceLevelsEnabled || params.candles.length < 5) return [];
  const pre = buildSharedPrecompute(params.candles, params.footprintMap, params.maxFootprintOpenMs);
  return computeAtasImbalanceLevelsInternal({ ...params, pre }).selected;
}

function computeAtasHeavyAbsorptionCirclesInternal(params: {
  candles: readonly CanonicalCandle[];
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null;
  settings: Pick<OrderflowMarkersSettings, 'heavyAbsorptionEnabled' | 'heavyAbsorptionMinRatio'>;
  activeHvnZones?: readonly AtasHvnZone[];
  activeImbalanceLevels?: readonly AtasImbalanceLevel[];
  maxCircles?: number;
  pre: SharedAtasPrecompute;
}): AtasHeavyAbsorptionCircle[] {
  const {
    candles,
    footprintMap,
    settings,
    activeHvnZones = [],
    activeImbalanceLevels = [],
    maxCircles = 40,
    pre,
  } = params;
  const n = pre.confirmedEnd;
  if (!settings.heavyAbsorptionEnabled || n < 5) return [];

  const minRatio = Math.max(1.2, settings.heavyAbsorptionMinRatio || 1.7);
  const { effVols, medVols, atrs, fpBySec, maxFootprintOpenMs } = pre;

  const circles: AtasHeavyAbsorptionCircle[] = [];

  for (let i = 2; i < n; i += 1) {
    const c = candles[i];
    const volI = effVols[i];
    const medV = medVols[i];
    const range = c.high - c.low;
    if (!Number.isFinite(range) || range <= 0 || medV <= 0) continue;
    if (volI < medV * minRatio) continue;

    const atr = Math.max(atrs[i], range, priceEps(c.close));
    const bodyTop = Math.max(c.open, c.close);
    const bodyBot = Math.min(c.open, c.close);
    const lowerWick = bodyBot - c.low;
    const upperWick = c.high - bodyTop;
    const lowerWickRatio = lowerWick / range;
    const upperWickRatio = upperWick / range;
    const closePos = (c.close - c.low) / range;

    const timeSec = Math.floor(c.openTimeMs / 1000);
    const fp = lookupSafeFootprint(c.openTimeMs, timeSec, footprintMap, fpBySec, maxFootprintOpenMs);

    let detectedSide: 'BUY_ABSORPTION' | 'SELL_ABSORPTION' | null = null;
    let anchorPrice = c.close;
    let absorbedVol = volI;
    let barDelta = 0;
    let source: 'footprint' | 'ohlc' = 'ohlc';

    if (fp && Array.isArray(fp.levels) && fp.levels.length > 0) {
      barDelta = Number.isFinite(fp.candleDelta) ? fp.candleDelta : 0;
      const totVol = Math.max(1e-12, fp.totalVolume || volI);
      const deltaPct = barDelta / totVol;

      // Passive Buy Absorption at lows: heavy negative delta (sellers hitting bids) + wick rejection / bullish defense
      if (deltaPct <= -0.09 && (lowerWickRatio >= 0.26 || closePos >= 0.48)) {
        detectedSide = 'BUY_ABSORPTION';
        const wickUpperCap = bodyBot + range * 0.22;
        let bestLv: (typeof fp.levels)[number] | null = null;
        let lowestLv = fp.levels[0];
        for (let k = 0; k < fp.levels.length; k += 1) {
          const lv = fp.levels[k];
          if (lv.priceLevel < lowestLv.priceLevel) lowestLv = lv;
          if (lv.priceLevel <= wickUpperCap && (!bestLv || lv.bidVolume > bestLv.bidVolume)) {
            bestLv = lv;
          }
        }
        const chosen = bestLv ?? lowestLv;
        anchorPrice = chosen.priceLevel;
        absorbedVol = Math.max(chosen.totalVolume, Math.abs(barDelta));
        source = 'footprint';
      } else if (deltaPct >= 0.09 && (upperWickRatio >= 0.26 || closePos <= 0.52)) {
        // Passive Sell Absorption at highs: heavy positive delta (buyers lifting offers) + wick rejection / bearish defense
        detectedSide = 'SELL_ABSORPTION';
        const wickLowerCap = bodyTop - range * 0.22;
        let bestLv: (typeof fp.levels)[number] | null = null;
        let highestLv = fp.levels[0];
        for (let k = 0; k < fp.levels.length; k += 1) {
          const lv = fp.levels[k];
          if (lv.priceLevel > highestLv.priceLevel) highestLv = lv;
          if (lv.priceLevel >= wickLowerCap && (!bestLv || lv.askVolume > bestLv.askVolume)) {
            bestLv = lv;
          }
        }
        const chosen = bestLv ?? highestLv;
        anchorPrice = chosen.priceLevel;
        absorbedVol = Math.max(chosen.totalVolume, Math.abs(barDelta));
        source = 'footprint';
      }
    }

    if (!detectedSide) {
      // Strictly causal OHLCV wick-rejection / high-volume absorption (zero future-bar lookahead!)
      const flow = deriveCandleBuySell(c, fp, volI);
      barDelta = flow.buyVol - flow.sellVol;
      const bodyRatio = (bodyTop - bodyBot) / range;

      // Support Absorption: strong lower rejection wick OR extreme-volume tight-body stop-run defending lows
      if (
        (lowerWickRatio >= 0.34 && lowerWick > upperWick * 1.25 && closePos >= 0.42) ||
        (volI >= medV * (minRatio * 1.4) && lowerWickRatio >= 0.28 && bodyRatio <= 0.32 && closePos >= 0.55)
      ) {
        detectedSide = 'BUY_ABSORPTION';
        anchorPrice = c.low + lowerWick * 0.25;
        absorbedVol = Math.max(flow.sellVol, volI * 0.55);
      } else if (
        (upperWickRatio >= 0.34 && upperWick > lowerWick * 1.25 && closePos <= 0.58) ||
        (volI >= medV * (minRatio * 1.4) && upperWickRatio >= 0.28 && bodyRatio <= 0.32 && closePos <= 0.45)
      ) {
        detectedSide = 'SELL_ABSORPTION';
        anchorPrice = c.high - upperWick * 0.25;
        absorbedVol = Math.max(flow.buyVol, volI * 0.55);
      }
    }

    if (!detectedSide) continue;

    // Check confluence with active HVN zone or Imbalance Level at bar i (ATAS A+ setup halo!)
    const confTol = atr * 0.85;
    const onZoneConfluence =
      activeHvnZones.some(
        (z) =>
          z.barIndex < i &&
          (!z.mitigated || (z.endTimeSec !== null && z.endTimeSec >= timeSec)) &&
          anchorPrice >= z.priceLow - confTol &&
          anchorPrice <= z.priceHigh + confTol,
      ) ||
      activeImbalanceLevels.some(
        (lv) =>
          lv.barIndex < i &&
          (!lv.mitigated || (lv.endTimeSec !== null && lv.endTimeSec >= timeSec)) &&
          Math.abs(anchorPrice - lv.price) <= confTol,
      );

    const volRatio = volI / (medV * minRatio);
    const intensity = Math.max(0.35, Math.min(1.0, 0.45 + (volRatio - 1) * 0.35 + (onZoneConfluence ? 0.15 : 0)));

    circles.push({
      id: `habs_${detectedSide}_${c.openTimeMs}`,
      barIndex: i,
      candleOpenMs: c.openTimeMs,
      timeSec,
      price: anchorPrice,
      side: detectedSide,
      absorbedVolume: absorbedVol,
      delta: barDelta,
      intensity,
      onZoneConfluence,
      label: formatAtasCompactVol(absorbedVol),
      source,
    });
  }

  if (circles.length > maxCircles) {
    return circles.slice(circles.length - maxCircles);
  }
  return circles;
}

/**
 * 3. Heavy Absorption Engine — Glowing Wick-Anchored Passive Limit Absorption Circles.
 *  - Red circle at bottom wick (`BUY_ABSORPTION`): aggressive sellers soaked by passive limit buyers.
 *  - Green circle at top wick (`SELL_ABSORPTION`): aggressive buyers soaked by passive limit sellers.
 */
export function computeAtasHeavyAbsorptionCircles(params: {
  candles: readonly CanonicalCandle[];
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null;
  maxFootprintOpenMs?: number | null;
  settings: Pick<OrderflowMarkersSettings, 'heavyAbsorptionEnabled' | 'heavyAbsorptionMinRatio'>;
  activeHvnZones?: readonly AtasHvnZone[];
  activeImbalanceLevels?: readonly AtasImbalanceLevel[];
  maxCircles?: number;
}): AtasHeavyAbsorptionCircle[] {
  if (!params.settings.heavyAbsorptionEnabled || params.candles.length < 5) return [];
  const pre = buildSharedPrecompute(params.candles, params.footprintMap, params.maxFootprintOpenMs);
  return computeAtasHeavyAbsorptionCirclesInternal({ ...params, pre });
}

/**
 * Single-pass aggregator computing all 3 ATAS Orderflow Trio layers while sharing
 * precomputed rolling medians, ATRs, and Footprint lookup (3x faster than separate calls).
 */
export function computeAtasOrderflowTrio(params: {
  candles: readonly CanonicalCandle[];
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null;
  maxFootprintOpenMs?: number | null;
  settings: OrderflowMarkersSettings;
}): AtasOrderflowTrioResult {
  const { candles, footprintMap, maxFootprintOpenMs, settings } = params;
  const wantHvn = Boolean(settings.hvnProfileEnabled);
  const wantImb = Boolean(settings.imbalanceLevelsEnabled);
  const wantAbs = Boolean(settings.heavyAbsorptionEnabled);
  if ((!wantHvn && !wantImb && !wantAbs) || candles.length < 5) {
    return { hvnZones: [], imbalanceLevels: [], absorptionCircles: [] };
  }

  const pre = buildSharedPrecompute(candles, footprintMap, maxFootprintOpenMs);
  const hvn = wantHvn
    ? computeAtasHvnZonesInternal({ candles, footprintMap, settings, pre })
    : { selected: [], allZones: [] };
  const imb = wantImb
    ? computeAtasImbalanceLevelsInternal({ candles, footprintMap, settings, pre })
    : { selected: [], allLevels: [] };
  const absorptionCircles = wantAbs
    ? computeAtasHeavyAbsorptionCirclesInternal({
        candles,
        footprintMap,
        settings,
        activeHvnZones: hvn.allZones,
        activeImbalanceLevels: imb.allLevels,
        pre,
      })
    : [];

  return {
    hvnZones: hvn.selected,
    imbalanceLevels: imb.selected,
    absorptionCircles,
  };
}
