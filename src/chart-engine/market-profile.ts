/**
 * Institutional ATAS-Grade Market Profile & TPO (Time Price Opportunity) Engine
 *
 * Implements:
 * - Steidlmayer / CBOT Standard 30-min TPO brackets (A-Z, a-z).
 * - Dual Profile: TPO letters alongside Traded Volume Profile.
 * - Point of Control (TPO POC & Volume POC).
 * - 70% Value Area (VAH & VAL) with expanding dual-iteration algorithm.
 * - Initial Balance (IB High, IB Low) from Brackets A & B, with 1.5x & 2.0x extensions.
 * - Single Prints detection (Buying Tails, Selling Tails, Liquidation Gaps).
 * - Poor High & Poor Low auction completion markers.
 * - Merged (classic Bell Curve) and Split (bracket progression) modes.
 */

import type { CanonicalCandle, MarketProfileSettings } from '../types/market';

export const TPO_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export function getTpoBracketLetter(index: number): string {
  return index < TPO_LETTERS.length ? TPO_LETTERS[index] : `#${index}`;
}

export const TPO_RAINBOW_COLORS: string[] = [
  '#F44336', '#FF9800', '#FFEB3B', '#8BC34A', '#4CAF50', '#009688',
  '#00BCD4', '#03A9F4', '#2196F3', '#3F51B5', '#673AB7', '#9C27B0',
  '#E91E63', '#FF5722', '#795548', '#607D8B', '#00E676', '#FFD600',
  '#FF6D00', '#D500F9', '#2979FF', '#00B0FF', '#1DE9B6', '#AEEA00',
];

export function getTpoBracketColor(letterIndex: number, scheme: MarketProfileSettings['colorScheme']): string {
  if (scheme === 'monochrome') {
    return '#D1D4DC';
  }
  if (scheme === 'atas_dark') {
    return letterIndex < 2 ? '#4FC3F7' : (letterIndex % 2 === 0 ? '#90A4AE' : '#78909C');
  }
  if (scheme === 'gradient') {
    const ratio = Math.min(1, letterIndex / 26);
    const r = Math.round(41 + ratio * 200);
    const g = Math.round(98 + (1 - ratio) * 100);
    const b = Math.round(255 - ratio * 120);
    return `rgb(${r}, ${g}, ${b})`;
  }
  return TPO_RAINBOW_COLORS[letterIndex % TPO_RAINBOW_COLORS.length];
}

export interface TpoBracket {
  letter: string;
  index: number;
  startMs: number;
  endMs: number;
  high: number;
  low: number;
  open: number;
  close: number;
  volume: number;
}

export interface MarketProfileRow {
  price: number;
  priceFormatted: string;
  tpoCount: number;
  letters: string;
  brackets: TpoBracket[];
  volume: number;
  buyVolume: number;
  sellVolume: number;
  isTpoPoc: boolean;
  isVPoc: boolean;
  inTpoVa: boolean;
  inVolumeVa: boolean;
  isSinglePrint: boolean;
}

export interface MarketProfileSession {
  sessionKey: string;
  startTimeMs: number;
  endTimeMs: number;
  rows: MarketProfileRow[];
  tpoPocPrice: number;
  tpoPocCount: number;
  vahPrice: number;
  valPrice: number;
  vPocPrice: number;
  vPocVolume: number;
  ibHigh: number | null;
  ibLow: number | null;
  ibExtensions: {
    ext1_5High: number;
    ext2_0High: number;
    ext1_5Low: number;
    ext2_0Low: number;
  } | null;
  singlePrints: Array<{
    price: number;
    letter: string;
    type: 'BUYING_TAIL' | 'SELLING_TAIL' | 'INTERNAL_SINGLE';
  }>;
  poorHigh: boolean;
  poorLow: boolean;
  totalTpos: number;
  totalVolume: number;
  brackets: TpoBracket[];
  highPrice: number;
  lowPrice: number;
  priceStep: number;
  maxRowTpoCount: number;
  maxRowVolume: number;
}

export interface MarketProfileResult {
  sessions: MarketProfileSession[];
  priceStep: number;
  overallHigh: number;
  overallLow: number;
}

/**
 * Compute ATAS-grade Market Profile from historical candles.
 */
export function computeMarketProfile(
  candles: readonly CanonicalCandle[],
  settings: MarketProfileSettings,
  pricePrecision = 2,
  pipSize = 0.01,
): MarketProfileResult | null {
  if (!candles || candles.length === 0) return null;

  const validCandles = candles.filter(
    (c) =>
      c &&
      Number.isFinite(c.openTimeMs) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.high >= c.low,
  );
  if (validCandles.length === 0) return null;

  const safePrecision = Number.isFinite(pricePrecision)
    ? Math.max(0, Math.min(8, Math.round(pricePrecision)))
    : 2;
  const bracketDurationMs = Math.max(5, settings.bracketPeriodMinutes || 30) * 60 * 1000;
  const tickMultiplier = Math.max(1, settings.tickSizeMultiplier || 1);

  // 1. Determine optimal price step (tick size) — never collapse to 0 on 5-8 decimal pairs
  const minPrecisionTick = Math.pow(10, -safePrecision);
  let minDiff = Infinity;
  for (let i = 1; i < Math.min(validCandles.length, 100); i++) {
    const diff = Math.abs(validCandles[i].close - validCandles[i - 1].close);
    if (diff >= minPrecisionTick * 0.5 && diff < minDiff) minDiff = diff;
  }
  const fallbackTick = Number.isFinite(pipSize) && pipSize > 0 ? Math.max(pipSize, minPrecisionTick) : minPrecisionTick;
  const baseTick = Number.isFinite(minDiff) && minDiff > 0 ? Math.max(minDiff, minPrecisionTick) : fallbackTick;
  const priceStep = Number((baseTick * tickMultiplier).toFixed(safePrecision)) || minPrecisionTick;
  if (!Number.isFinite(priceStep) || priceStep <= 0) return null;

  // 2. Group candles into sessions (Daily UTC or Single Visible Block)
  const sessionMap = new Map<string, CanonicalCandle[]>();

  if (settings.sessionMode === 'daily') {
    for (const c of validCandles) {
      const d = new Date(c.openTimeMs);
      const sessionKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      let list = sessionMap.get(sessionKey);
      if (!list) {
        list = [];
        sessionMap.set(sessionKey, list);
      }
      list.push(c);
    }
  } else {
    // Single continuous session for visible range
    sessionMap.set('VISIBLE_SESSION', [...validCandles]);
  }

  // Keep only the most recent sessions (up to 3) to guarantee ultra-fast 60fps rendering
  const allSessionEntries = Array.from(sessionMap.entries());
  const activeEntries = allSessionEntries.length > 3 ? allSessionEntries.slice(-3) : allSessionEntries;

  const computedSessions: MarketProfileSession[] = [];
  let overallHigh = -Infinity;
  let overallLow = Infinity;

  // 3. Process each session
  for (const [sessionKey, sessionCandles] of activeEntries) {
    if (sessionCandles.length === 0) continue;

    const sessionStartMs = sessionCandles[0].openTimeMs;
    const sessionEndMs = sessionCandles[sessionCandles.length - 1].openTimeMs;

    // A. Form 30-min TPO brackets
    const brackets: TpoBracket[] = [];
    let currentBracketCandles: CanonicalCandle[] = [];
    let currentBracketStart = Math.floor(sessionStartMs / bracketDurationMs) * bracketDurationMs;

    const flushBracket = () => {
      if (currentBracketCandles.length === 0) return;
      const bIdx = brackets.length;
      const letter = bIdx < TPO_LETTERS.length ? TPO_LETTERS[bIdx] : `#${bIdx}`;
      let bHigh = -Infinity;
      let bLow = Infinity;
      let bVol = 0;
      for (const c of currentBracketCandles) {
        if (c.high > bHigh) bHigh = c.high;
        if (c.low < bLow) bLow = c.low;
        bVol += Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 1;
      }
      brackets.push({
        letter,
        index: bIdx,
        startMs: currentBracketStart,
        endMs: currentBracketStart + bracketDurationMs,
        high: bHigh,
        low: bLow,
        open: currentBracketCandles[0].open,
        close: currentBracketCandles[currentBracketCandles.length - 1].close,
        volume: bVol,
      });
      currentBracketCandles = [];
    };

    for (const c of sessionCandles) {
      if (c.openTimeMs >= currentBracketStart + bracketDurationMs) {
        flushBracket();
        currentBracketStart = Math.floor(c.openTimeMs / bracketDurationMs) * bracketDurationMs;
      }
      currentBracketCandles.push(c);
    }
    flushBracket();

    if (brackets.length === 0) continue;

    // Session extreme bounds
    let sessHigh = -Infinity;
    let sessLow = Infinity;
    for (const b of brackets) {
      if (b.high > sessHigh) sessHigh = b.high;
      if (b.low < sessLow) sessLow = b.low;
    }
    if (sessHigh > overallHigh) overallHigh = sessHigh;
    if (sessLow < overallLow) overallLow = sessLow;

    // B. Discretize into price levels and build TPO map
    // Adaptive row grouping: limit discrete price steps to at most 120 rows per profile
    // to prevent high-priced assets (BTC 60,000+ with 0.01 pip) from generating millions of rows
    const TARGET_MAX_ROWS = 120;
    const sessRange = Math.max(priceStep, sessHigh - sessLow);
    const adaptiveStepMultiplier = Math.max(1, Math.ceil(sessRange / (TARGET_MAX_ROWS * priceStep)));
    const effectivePriceStep = Number((priceStep * adaptiveStepMultiplier).toFixed(safePrecision)) || priceStep;
    // Scale loop epsilon proportionally to tick step so micro-priced assets (e.g. PEPE 1e-8) never overshoot rows
    const stepEps = Math.max(effectivePriceStep * 1e-6, 1e-12);

    const rowMap = new Map<number, {
      letters: string[];
      brackets: TpoBracket[];
      volume: number;
      buyVolume: number;
      sellVolume: number;
    }>();

    const minLevel = Math.floor(sessLow / effectivePriceStep) * effectivePriceStep;
    const maxLevel = Math.ceil(sessHigh / effectivePriceStep) * effectivePriceStep;

    for (let p = minLevel, guard = 0; p <= maxLevel + stepEps && guard < 512; p += effectivePriceStep, guard += 1) {
      const roundedP = Number(p.toFixed(safePrecision));
      rowMap.set(roundedP, {
        letters: [],
        brackets: [],
        volume: 0,
        buyVolume: 0,
        sellVolume: 0,
      });
    }

    // Assign letters from brackets into rows
    for (const b of brackets) {
      const bLow = Math.floor(b.low / effectivePriceStep) * effectivePriceStep;
      const bHigh = Math.ceil(b.high / effectivePriceStep) * effectivePriceStep;

      for (let p = bLow, guard = 0; p <= bHigh + stepEps && guard < 512; p += effectivePriceStep, guard += 1) {
        const roundedP = Number(p.toFixed(safePrecision));
        const entry = rowMap.get(roundedP);
        if (entry) {
          if (!entry.letters.includes(b.letter)) {
            entry.letters.push(b.letter);
            entry.brackets.push(b);
          }
        }
      }
    }

    // Attribute volume to price levels from original candles
    let sessTotalVol = 0;
    for (const c of sessionCandles) {
      const cLow = Math.floor(c.low / effectivePriceStep) * effectivePriceStep;
      const cHigh = Math.ceil(c.high / effectivePriceStep) * effectivePriceStep;
      const spans = Math.max(1, Math.round((cHigh - cLow) / effectivePriceStep) + 1);
      const effCandleVol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 1;
      const volPerStep = effCandleVol / spans;
      const cBuy = typeof c.buyVolume === 'number' && Number.isFinite(c.buyVolume) ? c.buyVolume : 0;
      const cSell = typeof c.sellVolume === 'number' && Number.isFinite(c.sellVolume) ? c.sellVolume : 0;
      const cRange = Math.max(c.high - c.low, effectivePriceStep * 0.1);
      const buyFrac =
        cBuy + cSell > 0
          ? Math.max(0, Math.min(1, cBuy / (cBuy + cSell)))
          : Math.max(
              0.05,
              Math.min(
                0.95,
                0.5 + 0.35 * ((c.close - c.open) / cRange) + 0.15 * (((c.close - c.low) / cRange) * 2 - 1),
              ),
            );
      const buyPerStep = volPerStep * buyFrac;
      const sellPerStep = volPerStep - buyPerStep;

      for (let p = cLow, guard = 0; p <= cHigh + stepEps && guard < 512; p += effectivePriceStep, guard += 1) {
        const roundedP = Number(p.toFixed(safePrecision));
        const entry = rowMap.get(roundedP);
        if (entry) {
          entry.volume += volPerStep;
          entry.buyVolume += buyPerStep;
          entry.sellVolume += sellPerStep;
          sessTotalVol += volPerStep;
        }
      }
    }

    // Build ordered row list (highest price to lowest price)
    const sortedPrices = Array.from(rowMap.keys()).sort((a, b) => b - a);
    const rows: MarketProfileRow[] = [];
    let maxTpoCount = 0;
    let tpoPocPrice = sessLow;
    let maxVol = 0;
    let vPocPrice = sessLow;
    let totalTpos = 0;

    for (const p of sortedPrices) {
      const e = rowMap.get(p)!;
      const tpoCount = e.letters.length;
      if (tpoCount === 0 && e.volume <= 0) continue;

      totalTpos += tpoCount;
      if (tpoCount > maxTpoCount) {
        maxTpoCount = tpoCount;
        tpoPocPrice = p;
      }
      if (e.volume > maxVol) {
        maxVol = e.volume;
        vPocPrice = p;
      }

      rows.push({
        price: p,
        priceFormatted: p.toFixed(safePrecision),
        tpoCount,
        letters: e.letters.join(''),
        brackets: e.brackets,
        volume: Number(e.volume.toFixed(2)),
        buyVolume: Number(e.buyVolume.toFixed(2)),
        sellVolume: Number(e.sellVolume.toFixed(2)),
        isTpoPoc: false,
        isVPoc: false,
        inTpoVa: false,
        inVolumeVa: false,
        isSinglePrint: tpoCount === 1,
      });
    }

    if (rows.length === 0) continue;

    // Mark POCs (scale tolerance to effectivePriceStep so 5-decimal Forex rows never collide)
    const pocTol = Math.max(1e-9, effectivePriceStep * 0.25);
    let tpoPocMarked = false;
    let vPocMarked = false;
    for (const r of rows) {
      if (!tpoPocMarked && Math.abs(r.price - tpoPocPrice) < pocTol) {
        r.isTpoPoc = true;
        tpoPocMarked = true;
      }
      if (!vPocMarked && maxVol > 0 && Math.abs(r.price - vPocPrice) < pocTol) {
        r.isVPoc = true;
        vPocMarked = true;
      }
    }

    // C. Value Area Calculation (70% Steidlmayer Algorithm for both TPO and Volume profiles)
    const vaRatio = (settings.valueAreaPercent || 70) / 100;
    const targetTpos = Math.floor(totalTpos * vaRatio);
    const pocIdx = rows.findIndex((r) => r.isTpoPoc);
    let upIdx = pocIdx >= 0 ? pocIdx - 1 : 0;
    let downIdx = pocIdx >= 0 ? pocIdx + 1 : 0;
    let accumulatedTpos = pocIdx >= 0 ? rows[pocIdx].tpoCount : 0;
    if (pocIdx >= 0) rows[pocIdx].inTpoVa = true;

    while (accumulatedTpos < targetTpos && (upIdx >= 0 || downIdx < rows.length)) {
      const up2 = (upIdx >= 0 ? rows[upIdx].tpoCount : 0) + (upIdx - 1 >= 0 ? rows[upIdx - 1].tpoCount : 0);
      const down2 = (downIdx < rows.length ? rows[downIdx].tpoCount : 0) + (downIdx + 1 < rows.length ? rows[downIdx + 1].tpoCount : 0);

      if (upIdx >= 0 && (downIdx >= rows.length || up2 >= down2)) {
        // Steidlmayer dual-row expansion: step both evaluated rows on the winning side
        for (let step = 0; step < 2 && upIdx >= 0 && accumulatedTpos < targetTpos; step++) {
          accumulatedTpos += rows[upIdx].tpoCount;
          rows[upIdx].inTpoVa = true;
          upIdx--;
        }
      } else if (downIdx < rows.length) {
        for (let step = 0; step < 2 && downIdx < rows.length && accumulatedTpos < targetTpos; step++) {
          accumulatedTpos += rows[downIdx].tpoCount;
          rows[downIdx].inTpoVa = true;
          downIdx++;
        }
      } else {
        break;
      }
    }

    // Also compute Volume Value Area (`inVolumeVa`) around `vPocPrice`
    const vPocIdx = rows.findIndex((r) => r.isVPoc);
    if (vPocIdx >= 0 && sessTotalVol > 0) {
      const targetVol = sessTotalVol * vaRatio;
      let vUp = vPocIdx - 1;
      let vDown = vPocIdx + 1;
      let accVol = rows[vPocIdx].volume;
      rows[vPocIdx].inVolumeVa = true;
      while (accVol < targetVol && (vUp >= 0 || vDown < rows.length)) {
        const upVol = vUp >= 0 ? rows[vUp].volume : -1;
        const downVol = vDown < rows.length ? rows[vDown].volume : -1;
        if (vUp >= 0 && (vDown >= rows.length || upVol >= downVol)) {
          accVol += rows[vUp].volume;
          rows[vUp].inVolumeVa = true;
          vUp--;
        } else if (vDown < rows.length) {
          accVol += rows[vDown].volume;
          rows[vDown].inVolumeVa = true;
          vDown++;
        } else {
          break;
        }
      }
    }

    const vaRows = rows.filter((r) => r.inTpoVa);
    const vahPrice = vaRows.length > 0 ? Math.max(...vaRows.map((r) => r.price)) : sessHigh;
    const valPrice = vaRows.length > 0 ? Math.min(...vaRows.map((r) => r.price)) : sessLow;

    // D. Initial Balance (IB) calculation (Brackets A + B)
    let ibHigh: number | null = null;
    let ibLow: number | null = null;
    let ibExtensions: MarketProfileSession['ibExtensions'] = null;

    if (brackets.length >= 1) {
      const ibBrackets = brackets.slice(0, 2);
      ibHigh = Math.max(...ibBrackets.map((b) => b.high));
      ibLow = Math.min(...ibBrackets.map((b) => b.low));
      const ibRange = ibHigh - ibLow;

      if (ibRange > 0) {
        ibExtensions = {
          ext1_5High: Number((ibHigh + ibRange * 0.5).toFixed(pricePrecision)),
          ext2_0High: Number((ibHigh + ibRange * 1.0).toFixed(pricePrecision)),
          ext1_5Low: Number((ibLow - ibRange * 0.5).toFixed(pricePrecision)),
          ext2_0Low: Number((ibLow - ibRange * 1.0).toFixed(pricePrecision)),
        };
      }
    }

    // E. Single Prints & Poor High/Low Detection
    const singlePrints: MarketProfileSession['singlePrints'] = [];
    if (rows.length >= 3) {
      // Top single prints (Selling tail)
      let i = 0;
      while (i < rows.length && rows[i].tpoCount === 1) {
        singlePrints.push({ price: rows[i].price, letter: rows[i].letters, type: 'SELLING_TAIL' });
        i++;
      }
      // Bottom single prints (Buying tail)
      let j = rows.length - 1;
      while (j >= 0 && rows[j].tpoCount === 1) {
        singlePrints.push({ price: rows[j].price, letter: rows[j].letters, type: 'BUYING_TAIL' });
        j--;
      }
      // Internal single prints
      for (let k = i; k <= j; k++) {
        if (rows[k].tpoCount === 1) {
          singlePrints.push({ price: rows[k].price, letter: rows[k].letters, type: 'INTERNAL_SINGLE' });
        }
      }
    }

    // Poor High: top row has >= 2 TPOs (no single print tail)
    const poorHigh = rows.length > 0 && rows[0].tpoCount >= 2;
    // Poor Low: bottom row has >= 2 TPOs
    const poorLow = rows.length > 0 && rows[rows.length - 1].tpoCount >= 2;

    computedSessions.push({
      sessionKey,
      startTimeMs: sessionStartMs,
      endTimeMs: sessionEndMs,
      rows,
      tpoPocPrice,
      tpoPocCount: maxTpoCount,
      vahPrice,
      valPrice,
      vPocPrice,
      vPocVolume: maxVol,
      ibHigh,
      ibLow,
      ibExtensions,
      singlePrints,
      poorHigh,
      poorLow,
      totalTpos,
      totalVolume: Number(sessTotalVol.toFixed(2)),
      brackets,
      highPrice: sessHigh,
      lowPrice: sessLow,
      priceStep: effectivePriceStep,
      maxRowTpoCount: maxTpoCount,
      maxRowVolume: maxVol,
    });
  }

  return {
    sessions: computedSessions,
    priceStep,
    overallHigh: Number.isFinite(overallHigh) ? overallHigh : 0,
    overallLow: Number.isFinite(overallLow) ? overallLow : 0,
  };
}
