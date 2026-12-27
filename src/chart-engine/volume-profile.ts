/**
 * Institutional Volume Profile Engine (VRVP & FRVP)
 * 
 * Supports:
 * - Binance Crypto: Genuine executed traded volume (`REAL_VOLUME`).
 * - Forex (Exness OTC): Intra-candle derived volume from price movement & tick density (`INTRA_CANDLE_VOLUME`).
 * - Point of Control (POC), Value Area High (VAH), Value Area Low (VAL), and Bull/Bear volume split.
 */

import type { CanonicalCandle, FootprintCandle } from '../types/market';

export type VolumeProfileType = 'REAL_VOLUME' | 'INTRA_CANDLE_VOLUME';
export type VolumeProfileNodeType = 'hvn' | 'lvn' | 'normal';
export type VolumeProfileShape = 'D' | 'P' | 'b' | 'B';

export const DEFAULT_VP_HVN_Z = 0.95;
export const DEFAULT_VP_LVN_Z = -0.55;

export interface VolumeProfileNode {
  rowIndex: number;
  price: number;
  priceLow: number;
  priceHigh: number;
  volume: number;
  smoothedVolume: number;
  zScore: number;
  type: 'hvn' | 'lvn';
}

export interface VolumeProfileRow {
  price: number;
  priceFormatted: string;
  buyVolume: number;
  sellVolume: number;
  totalVolume: number;
  smoothedVolume: number;
  zScore: number;
  nodeType: VolumeProfileNodeType;
  isPoc: boolean;
  inValueArea: boolean;
}

export interface VolumeProfileResult {
  rows: VolumeProfileRow[];
  pocPrice: number;
  pocVolume: number;
  vahPrice: number;
  valPrice: number;
  totalVolume: number;
  totalBuyVolume: number;
  totalSellVolume: number;
  valueAreaVolume: number;
  maxRowVolume: number;
  maxSmoothedVolume: number;
  priceStep: number;
  lowPrice: number;
  highPrice: number;
  volumeType: VolumeProfileType;
  sourceLabel: string;
  candleCount: number;
  // Institutional Pro Analytics
  hvnNodes: VolumeProfileNode[];
  lvnNodes: VolumeProfileNode[];
  profileShape: VolumeProfileShape;
  profileShapeLabel: string;
  meanRowVolume: number;
  stdRowVolume: number;
  usedFootprintData: boolean;
}

export interface VolumeProfileComputeOptions {
  rowsCount?: number;
  rowSize?: number;
  rowsLayout?: 'number_of_rows' | 'ticks_per_row';
  volumeMode?: 'up_down' | 'total' | 'delta';
  valueAreaPercent?: number; // 0 - 100, default 70
  provider?: string;
  productType?: string;
  pipSize?: number;
  pricePrecision?: number;
  startBarIndex?: number;
  endBarIndex?: number;
  // Institutional Pro Options
  smoothingStrength?: 0 | 3 | 5; // Gaussian kernel size (0 = raw, 3 = light, 5 = institutional smooth)
  hvnZThreshold?: number; // default 1.25
  lvnZThreshold?: number; // default -0.65
  footprintCandlesMap?: Map<number, FootprintCandle>;
}

export interface DevelopingPocPoint {
  timeSec: number;
  pocPrice: number;
  vahPrice: number;
  valPrice: number;
  sessionIndex?: number;
}

export interface NakedPocLevel {
  sessionId: string;
  price: number;
  startTimeMs: number;
  mitigated: boolean;
  mitigatedTimeMs: number | null;
  pocVolume: number;
}

/**
 * Format volume into compact tabular representation (e.g. 1.25M, 45.2K, 320.5).
 */
export function formatVolumeProfileVolume(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  if (value < 0.01) return value.toExponential(2);
  if (value < 1) return value.toFixed(3);
  return value.toFixed(1);
}

/**
 * Compute institutional Volume Profile across a set of candles.
 */
export function computeVolumeProfile(
  candles: CanonicalCandle[],
  options: VolumeProfileComputeOptions = {},
): VolumeProfileResult | null {
  if (!candles || candles.length === 0) {
    return null;
  }

  const vaPct = Math.max(0.1, Math.min(0.99, (options.valueAreaPercent ?? 70) / 100));
  const precision = options.pricePrecision ?? 2;
  const pipSize = options.pipSize && options.pipSize > 0 ? options.pipSize : 0.0001;

  const provUpper = (options.provider || '').toUpperCase();
  const isForex = options.productType === 'FOREX' || provUpper === 'EXNESS_API' || provUpper === 'EXNESS';
  const isBinance = provUpper === 'BINANCE' || provUpper.startsWith('BINANCE_');
  const isCoinDcx = provUpper === 'COINDCX' || provUpper.startsWith('COINDCX_');
  const isFyers = provUpper === 'FYERS';

  const volumeType: VolumeProfileType = isForex ? 'INTRA_CANDLE_VOLUME' : 'REAL_VOLUME';
  const sourceLabel = isBinance
    ? 'Binance Real Traded Volume'
    : isCoinDcx
      ? 'CoinDCX Real Traded Volume'
      : isFyers
        ? 'FYERS NSE/BSE Traded Volume'
        : isForex
          ? 'Forex Intra-Candle Derived Volume'
          : 'Real Traded Volume';

  const footprintMap = options.footprintCandlesMap;

  // 1. Determine price extremes (expand across valid footprint clusters so out-of-range clusters never pile onto edge rows)
  let minPrice = Infinity;
  let maxPrice = -Infinity;

  for (const c of candles) {
    if (Number.isFinite(c.low) && c.low < minPrice && c.low > 0) minPrice = c.low;
    if (Number.isFinite(c.high) && c.high > maxPrice && c.high > 0) maxPrice = c.high;
    // Skip footprint lookup for an actively forming candle (e.g. Bar Replay sub-bar/tick step)
    // so the completed future bar's clusters never leak into the profile before the bar closes.
    const fpCandle = c.isComplete !== false ? footprintMap?.get(c.openTimeMs) : undefined;
    if (fpCandle?.levels?.length) {
      for (const lvl of fpCandle.levels) {
        if (!Number.isFinite(lvl.priceLevel) || lvl.priceLevel <= 0) continue;
        const bVol = Number.isFinite(lvl.askVolume) && lvl.askVolume > 0 ? lvl.askVolume : 0;
        const sVol = Number.isFinite(lvl.bidVolume) && lvl.bidVolume > 0 ? lvl.bidVolume : 0;
        if (bVol + sVol <= 0) continue;
        if (lvl.priceLevel < minPrice) minPrice = lvl.priceLevel;
        if (lvl.priceLevel > maxPrice) maxPrice = lvl.priceLevel;
      }
    }
  }

  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice) || maxPrice < minPrice) {
    return null;
  }
  if (maxPrice === minPrice) {
    const pad = Math.max(pipSize * 5, minPrice * 0.0005, 1e-6);
    minPrice = Math.max(1e-8, minPrice - pad);
    maxPrice = maxPrice + pad;
  }

  let rowsCount: number;
  if (options.rowsLayout === 'ticks_per_row') {
    const ticks = Math.max(1, options.rowSize ?? 10);
    const tickStep = ticks * pipSize;
    rowsCount = Math.min(300, Math.max(10, Math.round((maxPrice - minPrice) / tickStep)));
  } else {
    rowsCount = Math.max(10, Math.min(300, options.rowSize ?? options.rowsCount ?? 70));
  }

  const priceSpan = maxPrice - minPrice;
  const priceStep = priceSpan / rowsCount;

  // 2. Initialize price rows
  const rowBuyVol = new Float64Array(rowsCount);
  const rowSellVol = new Float64Array(rowsCount);
  const rowTotalVol = new Float64Array(rowsCount);
  let usedFootprintData = false;

  // 3. Distribute volume across price rows for each candle
  for (const c of candles) {
    // 3a. Institutional Footprint-backed exact bid/ask price clusters when available
    // Skip footprint lookup for an actively forming candle (e.g. Bar Replay sub-bar/tick step)
    // so the completed future bar's clusters never leak into the profile before the bar closes.
    const fpCandle = c.isComplete !== false ? footprintMap?.get(c.openTimeMs) : undefined;
    if (fpCandle && fpCandle.levels && fpCandle.levels.length > 0) {
      let fpDistributed = false;
      for (const lvl of fpCandle.levels) {
        if (!Number.isFinite(lvl.priceLevel) || lvl.priceLevel <= 0) continue;
        const bVol = Number.isFinite(lvl.askVolume) && lvl.askVolume > 0 ? lvl.askVolume : 0;
        const sVol = Number.isFinite(lvl.bidVolume) && lvl.bidVolume > 0 ? lvl.bidVolume : 0;
        const tot = bVol + sVol;
        if (tot <= 0) continue;
        const rawIdx = Math.floor((lvl.priceLevel - minPrice) / priceStep);
        if (rawIdx < 0 || rawIdx > rowsCount) continue;
        const rIdx = rawIdx >= rowsCount ? rowsCount - 1 : rawIdx;
        rowBuyVol[rIdx] += bVol;
        rowSellVol[rIdx] += sVol;
        rowTotalVol[rIdx] += tot;
        fpDistributed = true;
      }
      if (fpDistributed) {
        usedFootprintData = true;
        continue;
      }
    }

    const cHigh = c.high;
    const cLow = c.low;
    const cOpen = c.open;
    const cClose = c.close;
    if (
      !Number.isFinite(cHigh) ||
      !Number.isFinite(cLow) ||
      !Number.isFinite(cOpen) ||
      !Number.isFinite(cClose) ||
      cLow <= 0 ||
      cHigh < cLow
    ) {
      continue;
    }
    const cSpan = Math.max(cHigh - cLow, priceStep * 0.1);

    // Candle volume determination
    let rawVol = 0;
    if (volumeType === 'REAL_VOLUME') {
      rawVol = typeof c.volume === 'number' && Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 1.0;
    } else {
      // Intra-candle volume derived from price movement & pip density
      const pips = Math.max(1, Math.round(cSpan / pipSize));
      rawVol = typeof c.volume === 'number' && Number.isFinite(c.volume) && c.volume > 0 ? c.volume : pips;
    }

    if (rawVol <= 0) continue;

    // Aggressor fraction: prefer genuine exchange buyVolume/sellVolume when available; else intrabar estimation
    const cBuy = typeof c.buyVolume === 'number' && Number.isFinite(c.buyVolume) ? c.buyVolume : 0;
    const cSell = typeof c.sellVolume === 'number' && Number.isFinite(c.sellVolume) ? c.sellVolume : 0;
    let buyFrac: number;
    if (volumeType === 'REAL_VOLUME' && cBuy + cSell > 0) {
      buyFrac = Math.max(0, Math.min(1, cBuy / (cBuy + cSell)));
    } else {
      const bodyRatio = (cClose - cOpen) / cSpan;
      const closePos = ((cClose - cLow) / cSpan) * 2 - 1;
      buyFrac = Math.max(0.05, Math.min(0.95, 0.5 + 0.35 * bodyRatio + 0.15 * closePos));
    }
    const buyVol = rawVol * buyFrac;
    const sellVol = rawVol * (1 - buyFrac);

    // Find row index range touched by this candle
    const minRowIdx = Math.max(0, Math.min(rowsCount - 1, Math.floor((cLow - minPrice) / priceStep)));
    const maxRowIdx = Math.max(0, Math.min(rowsCount - 1, Math.floor((cHigh - minPrice) / priceStep)));
    const rowsTouched = maxRowIdx - minRowIdx + 1;

    if (rowsTouched <= 1) {
      rowBuyVol[minRowIdx] += buyVol;
      rowSellVol[minRowIdx] += sellVol;
      rowTotalVol[minRowIdx] += rawVol;
      continue;
    }

    // Normalize body vs wick shares so total body weight = 0.70 and total wick weight = 0.30
    const shares = computeNormalizedBodyWickShares(
      minRowIdx,
      maxRowIdx,
      minPrice,
      priceStep,
      cOpen,
      cClose,
    );

    for (let r = minRowIdx; r <= maxRowIdx; r++) {
      const rowPrice = minPrice + (r + 0.5) * priceStep;
      const inBody = shares.hasBody && rowPrice >= shares.bodyLow && rowPrice <= shares.bodyHigh;
      const frac = inBody ? shares.bodyShare : shares.wickShare;

      rowBuyVol[r] += buyVol * frac;
      rowSellVol[r] += sellVol * frac;
      rowTotalVol[r] += rawVol * frac;
    }
  }

  // 4. Calculate total volume and locate POC (Point of Control)
  let totalVolume = 0;
  let totalBuyVolume = 0;
  let totalSellVolume = 0;
  let maxRowVolume = 0;
  let pocIdx = 0;

  for (let r = 0; r < rowsCount; r++) {
    const v = rowTotalVol[r];
    totalVolume += v;
    totalBuyVolume += rowBuyVol[r];
    totalSellVolume += rowSellVol[r];
    if (v > maxRowVolume) {
      maxRowVolume = v;
      pocIdx = r;
    }
  }

  if (totalVolume <= 0 || maxRowVolume <= 0) {
    return null;
  }

  const pocPrice = minPrice + (pocIdx + 0.5) * priceStep;
  const pocVolume = maxRowVolume;

  // 5. Calculate Value Area (70% Volume Area around POC) using contiguous bounds (zero Set allocation)
  const targetVaVolume = totalVolume * vaPct;
  let accumulatedVaVol = pocVolume;
  let minVaIdx = pocIdx;
  let maxVaIdx = pocIdx;
  let upIdx = pocIdx + 1;
  let downIdx = pocIdx - 1;

  while (accumulatedVaVol < targetVaVolume && (upIdx < rowsCount || downIdx >= 0)) {
    const upVol = upIdx < rowsCount ? rowTotalVol[upIdx] : -1;
    const downVol = downIdx >= 0 ? rowTotalVol[downIdx] : -1;

    if (upVol >= downVol && upIdx < rowsCount) {
      maxVaIdx = upIdx;
      accumulatedVaVol += upVol;
      upIdx++;
    } else if (downIdx >= 0) {
      minVaIdx = downIdx;
      accumulatedVaVol += downVol;
      downIdx--;
    } else {
      break;
    }
  }

  const vahPrice = minPrice + (maxVaIdx + 1) * priceStep;
  const valPrice = minPrice + minVaIdx * priceStep;

  // 5b. Gaussian Kernel Smoothing to eliminate retail tick-rounding noise
  const kernelSize = options.smoothingStrength ?? 3;
  const smoothedVol = new Float64Array(rowsCount);
  if (kernelSize === 5) {
    const k5 = [0.0625, 0.25, 0.375, 0.25, 0.0625];
    for (let r = 0; r < rowsCount; r++) {
      let acc = 0;
      let wSum = 0;
      for (let d = -2; d <= 2; d++) {
        const idx = r + d;
        if (idx >= 0 && idx < rowsCount) {
          const w = k5[d + 2];
          acc += rowTotalVol[idx] * w;
          wSum += w;
        }
      }
      smoothedVol[r] = wSum > 0 ? acc / wSum : rowTotalVol[r];
    }
  } else if (kernelSize === 3) {
    const k3 = [0.25, 0.5, 0.25];
    for (let r = 0; r < rowsCount; r++) {
      let acc = 0;
      let wSum = 0;
      for (let d = -1; d <= 1; d++) {
        const idx = r + d;
        if (idx >= 0 && idx < rowsCount) {
          const w = k3[d + 1];
          acc += rowTotalVol[idx] * w;
          wSum += w;
        }
      }
      smoothedVol[r] = wSum > 0 ? acc / wSum : rowTotalVol[r];
    }
  } else {
    smoothedVol.set(rowTotalVol);
  }

  // 5c. Statistical Z-Score + HVN (Acceptance) / LVN (Rejection) Detection
  let activeRowsCount = 0;
  let sumSmoothed = 0;
  let maxSmoothedVolume = 0;
  for (let r = 0; r < rowsCount; r++) {
    const sv = smoothedVol[r];
    if (sv > maxSmoothedVolume) maxSmoothedVolume = sv;
    if (sv > 0) {
      sumSmoothed += sv;
      activeRowsCount++;
    }
  }
  const meanRowVolume = activeRowsCount > 0 ? sumSmoothed / activeRowsCount : 0;
  let varSum = 0;
  for (let r = 0; r < rowsCount; r++) {
    const sv = smoothedVol[r];
    if (sv > 0) {
      const diff = sv - meanRowVolume;
      varSum += diff * diff;
    }
  }
  const stdRowVolume = activeRowsCount > 1 ? Math.sqrt(varSum / activeRowsCount) : 0;

  const hvnZThreshold = options.hvnZThreshold ?? DEFAULT_VP_HVN_Z;
  const lvnZThreshold = options.lvnZThreshold ?? DEFAULT_VP_LVN_Z;
  const rowZScores = new Float64Array(rowsCount);
  const rowNodeTypes: VolumeProfileNodeType[] = new Array(rowsCount).fill('normal');

  for (let r = 0; r < rowsCount; r++) {
    rowZScores[r] = stdRowVolume > 1e-9 ? (smoothedVol[r] - meanRowVolume) / stdRowVolume : 0;
  }

  // Identify local HVN peaks & LVN valleys with minimum spacing so adjacent bins merge cleanly
  const minNodeSpacing = Math.max(2, Math.floor(rowsCount * 0.06));
  const rawHvns: VolumeProfileNode[] = [];
  const rawLvns: VolumeProfileNode[] = [];

  for (let r = 1; r < rowsCount - 1; r++) {
    const sv = smoothedVol[r];
    const z = rowZScores[r];
    const prev = smoothedVol[r - 1];
    const next = smoothedVol[r + 1];

    if (sv > 0 && z >= hvnZThreshold && sv >= prev && sv >= next) {
      rawHvns.push({
        rowIndex: r,
        price: minPrice + (r + 0.5) * priceStep,
        priceLow: minPrice + r * priceStep,
        priceHigh: minPrice + (r + 1) * priceStep,
        volume: rowTotalVol[r],
        smoothedVolume: sv,
        zScore: z,
        type: 'hvn',
      });
    } else if (sv > 0 && z <= lvnZThreshold && sv <= prev && sv <= next) {
      // Ensure LVN is a true interior valley (flanked by meaningful volume above & below)
      let hasUpperVol = false;
      let hasLowerVol = false;
      for (let u = r + 1; u < rowsCount; u++) {
        if (smoothedVol[u] > meanRowVolume * 0.9) {
          hasUpperVol = true;
          break;
        }
      }
      for (let d = r - 1; d >= 0; d--) {
        if (smoothedVol[d] > meanRowVolume * 0.9) {
          hasLowerVol = true;
          break;
        }
      }
      if (hasUpperVol && hasLowerVol) {
        rawLvns.push({
          rowIndex: r,
          price: minPrice + (r + 0.5) * priceStep,
          priceLow: minPrice + r * priceStep,
          priceHigh: minPrice + (r + 1) * priceStep,
          volume: rowTotalVol[r],
          smoothedVolume: sv,
          zScore: z,
          type: 'lvn',
        });
      }
    }
  }

  // Greedy non-maximum suppression by Z-score strength
  rawHvns.sort((a, b) => b.zScore - a.zScore);
  const hvnNodes: VolumeProfileNode[] = [];
  for (const cand of rawHvns) {
    if (hvnNodes.every((kept) => Math.abs(kept.rowIndex - cand.rowIndex) >= minNodeSpacing)) {
      hvnNodes.push(cand);
      rowNodeTypes[cand.rowIndex] = 'hvn';
      if (hvnNodes.length >= 4) break;
    }
  }

  rawLvns.sort((a, b) => a.zScore - b.zScore);
  const lvnNodes: VolumeProfileNode[] = [];
  for (const cand of rawLvns) {
    if (lvnNodes.every((kept) => Math.abs(kept.rowIndex - cand.rowIndex) >= minNodeSpacing)) {
      lvnNodes.push(cand);
      rowNodeTypes[cand.rowIndex] = 'lvn';
      if (lvnNodes.length >= 3) break;
    }
  }

  // 5d. Profile Shape Classification (D / P / b / B)
  const pocRelativePos = priceSpan > 0 ? (pocPrice - minPrice) / priceSpan : 0.5;
  let profileShape: VolumeProfileShape = 'D';
  let profileShapeLabel = 'D-Shape (Balanced)';

  // Check B-Shape (Double Distribution): 2+ strong HVNs separated by an LVN and >= 20% height apart
  const hasDoubleDist =
    hvnNodes.length >= 2 &&
    lvnNodes.length >= 1 &&
    Math.abs(hvnNodes[0].price - hvnNodes[1].price) >= priceSpan * 0.2 &&
    lvnNodes.some(
      (lvn) =>
        lvn.price > Math.min(hvnNodes[0].price, hvnNodes[1].price) &&
        lvn.price < Math.max(hvnNodes[0].price, hvnNodes[1].price),
    );

  if (hasDoubleDist) {
    profileShape = 'B';
    profileShapeLabel = 'B-Shape (Double Dist.)';
  } else if (pocRelativePos >= 0.65) {
    profileShape = 'P';
    profileShapeLabel = 'P-Shape (Short Cover)';
  } else if (pocRelativePos <= 0.35) {
    profileShape = 'b';
    profileShapeLabel = 'b-Shape (Liquidation)';
  }

  // 6. Build final structured rows
  const rows: VolumeProfileRow[] = new Array(rowsCount);
  for (let r = 0; r < rowsCount; r++) {
    const rPrice = minPrice + (r + 0.5) * priceStep;
    rows[r] = {
      price: rPrice,
      priceFormatted: rPrice.toFixed(precision),
      buyVolume: rowBuyVol[r],
      sellVolume: rowSellVol[r],
      totalVolume: rowTotalVol[r],
      smoothedVolume: smoothedVol[r],
      zScore: rowZScores[r],
      nodeType: rowNodeTypes[r],
      isPoc: r === pocIdx,
      inValueArea: r >= minVaIdx && r <= maxVaIdx,
    };
  }

  return {
    rows,
    pocPrice,
    pocVolume,
    vahPrice,
    valPrice,
    totalVolume,
    totalBuyVolume,
    totalSellVolume,
    valueAreaVolume: accumulatedVaVol,
    maxRowVolume,
    maxSmoothedVolume,
    priceStep,
    lowPrice: minPrice,
    highPrice: maxPrice,
    volumeType,
    sourceLabel: usedFootprintData ? 'Footprint Executed Volume' : sourceLabel,
    candleCount: candles.length,
    hvnNodes,
    lvnNodes,
    profileShape,
    profileShapeLabel,
    meanRowVolume,
    stdRowVolume,
    usedFootprintData,
  };
}

/**
 * Compute Developing POC (dPOC) + Developing Value Area (dVAH / dVAL) step path across a sequence of candles.
 * Shows how institutional fair value and the 70% value area migrated bar-by-bar during the range/session.
 */
export function computeDevelopingPocPath(
  candles: CanonicalCandle[],
  options: Pick<
    VolumeProfileComputeOptions,
    'rowsCount' | 'rowSize' | 'rowsLayout' | 'pipSize' | 'provider' | 'productType' | 'valueAreaPercent'
  > = {},
): DevelopingPocPoint[] {
  if (!candles || candles.length < 2) return [];
  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const c of candles) {
    if (Number.isFinite(c.low) && c.low < minPrice && c.low > 0) minPrice = c.low;
    if (Number.isFinite(c.high) && c.high > maxPrice && c.high > 0) maxPrice = c.high;
  }
  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice) || maxPrice <= minPrice) return [];

  const pipSize = options.pipSize && options.pipSize > 0 ? options.pipSize : 0.0001;
  const provUpper = (options.provider || '').toUpperCase();
  const isForex = options.productType === 'FOREX' || provUpper === 'EXNESS_API' || provUpper === 'EXNESS';
  const vaPct = Math.max(10, Math.min(95, options.valueAreaPercent ?? 70)) / 100;

  let rowsCount: number;
  if (options.rowsLayout === 'ticks_per_row') {
    const ticks = Math.max(1, options.rowSize ?? 10);
    rowsCount = Math.min(300, Math.max(10, Math.round((maxPrice - minPrice) / (ticks * pipSize))));
  } else {
    rowsCount = Math.max(10, Math.min(300, options.rowSize ?? options.rowsCount ?? 70));
  }

  const priceStep = (maxPrice - minPrice) / rowsCount;
  const rowVol = new Float64Array(rowsCount);
  const points: DevelopingPocPoint[] = [];

  let pocIdx = 0;
  let maxVol = 0;
  let cumTotalVol = 0;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close) ||
      c.low <= 0 ||
      c.high < c.low
    ) {
      continue;
    }
    const cSpan = Math.max(c.high - c.low, priceStep * 0.1);
    const vol =
      Number.isFinite(c.volume) && c.volume > 0
        ? c.volume
        : isForex
          ? Math.max(1, Math.round(cSpan / pipSize))
          : 1;
    const minRow = Math.max(0, Math.min(rowsCount - 1, Math.floor((c.low - minPrice) / priceStep)));
    const maxRow = Math.max(0, Math.min(rowsCount - 1, Math.floor((c.high - minPrice) / priceStep)));
    const shares = computeNormalizedBodyWickShares(
      minRow,
      maxRow,
      minPrice,
      priceStep,
      c.open,
      c.close,
    );

    for (let r = minRow; r <= maxRow; r++) {
      const rp = minPrice + (r + 0.5) * priceStep;
      const inBody = shares.hasBody && rp >= shares.bodyLow && rp <= shares.bodyHigh;
      const frac = inBody ? shares.bodyShare : shares.wickShare;
      const addV = vol * frac;
      rowVol[r] += addV;
      cumTotalVol += addV;
      if (rowVol[r] > maxVol) {
        maxVol = rowVol[r];
        pocIdx = r;
      }
    }

    // Expand 70% Value Area outward from running POC (standard Market Profile algorithm)
    let loIdx = pocIdx;
    let hiIdx = pocIdx;
    let vaVol = rowVol[pocIdx];
    const targetVaVol = cumTotalVol * vaPct;
    while (vaVol < targetVaVol && (loIdx > 0 || hiIdx < rowsCount - 1)) {
      const upVol = hiIdx + 1 < rowsCount ? rowVol[hiIdx + 1] : -1;
      const dnVol = loIdx - 1 >= 0 ? rowVol[loIdx - 1] : -1;
      if (upVol >= dnVol && hiIdx + 1 < rowsCount) {
        hiIdx += 1;
        vaVol += rowVol[hiIdx];
      } else if (loIdx - 1 >= 0) {
        loIdx -= 1;
        vaVol += rowVol[loIdx];
      } else {
        break;
      }
    }

    const pocPrice = minPrice + (pocIdx + 0.5) * priceStep;
    const vahPrice = minPrice + (hiIdx + 1) * priceStep;
    const valPrice = minPrice + loIdx * priceStep;
    const timeSec = Math.floor(c.openTimeMs / 1000);
    const prev = points.length > 0 ? points[points.length - 1] : null;
    const eps = priceStep * 0.25;
    if (
      !prev ||
      Math.abs(prev.pocPrice - pocPrice) > eps ||
      Math.abs(prev.vahPrice - vahPrice) > eps ||
      Math.abs(prev.valPrice - valPrice) > eps ||
      i === candles.length - 1
    ) {
      points.push({ timeSec, pocPrice, vahPrice, valPrice });
    }
  }

  return points;
}

export type VolumeProfileSessionMode = 'AUTO' | 'UTC' | 'NSE_IST' | 'FOREX_NY';

function computeNormalizedBodyWickShares(
  minRowIdx: number,
  maxRowIdx: number,
  minPrice: number,
  priceStep: number,
  open: number,
  close: number,
): { bodyShare: number; wickShare: number; bodyLow: number; bodyHigh: number; hasBody: boolean } {
  const bodyLow = Math.min(open, close);
  const bodyHigh = Math.max(open, close);
  if (bodyHigh - bodyLow <= 0) {
    return {
      bodyShare: 0,
      wickShare: 1 / Math.max(1, maxRowIdx - minRowIdx + 1),
      bodyLow,
      bodyHigh,
      hasBody: false,
    };
  }
  let bodyRows = 0;
  let wickRows = 0;
  for (let r = minRowIdx; r <= maxRowIdx; r++) {
    const rowPrice = minPrice + (r + 0.5) * priceStep;
    if (rowPrice >= bodyLow && rowPrice <= bodyHigh) {
      bodyRows += 1;
    } else {
      wickRows += 1;
    }
  }
  const bodyShare = bodyRows > 0 ? (wickRows > 0 ? 0.7 / bodyRows : 1.0 / bodyRows) : 0;
  const wickShare = wickRows > 0 ? (bodyRows > 0 ? 0.3 / wickRows : 1.0 / wickRows) : 0;
  return { bodyShare, wickShare, bodyLow, bodyHigh, hasBody: true };
}

function isUsEasternDstUtcMs(utcMs: number): boolean {
  const d = new Date(utcMs);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  if (m < 2 || m > 10) return false;
  if (m > 2 && m < 10) return true;
  if (m === 2) {
    const firstDow = new Date(Date.UTC(y, 2, 1)).getUTCDay();
    const firstSun = 1 + ((7 - firstDow) % 7);
    const secondSun = firstSun + 7;
    return utcMs >= Date.UTC(y, 2, secondSun, 7, 0, 0, 0);
  }
  const firstDow = new Date(Date.UTC(y, 10, 1)).getUTCDay();
  const firstSun = 1 + ((7 - firstDow) % 7);
  return utcMs < Date.UTC(y, 10, firstSun, 6, 0, 0, 0);
}

function resolveDevelopingSessionMode(options: {
  sessionMode?: VolumeProfileSessionMode;
  instrumentId?: string;
  provider?: string;
  productType?: string;
}): Exclude<VolumeProfileSessionMode, 'AUTO'> {
  if (options.sessionMode && options.sessionMode !== 'AUTO') {
    return options.sessionMode;
  }
  const provider = String(options.provider ?? '').trim().toUpperCase();
  const productType = String(options.productType ?? '').trim().toUpperCase();
  const instrumentId = String(options.instrumentId ?? '').trim().toUpperCase();

  if (
    provider.includes('FYERS') ||
    provider.includes('NSE') ||
    provider.includes('BSE') ||
    provider.includes('INDIA') ||
    instrumentId.startsWith('NSE:') ||
    instrumentId.startsWith('BSE:') ||
    instrumentId.startsWith('MCX:') ||
    instrumentId.endsWith('.NS') ||
    instrumentId.endsWith('.BO') ||
    productType === 'EQUITY' ||
    productType === 'NSE' ||
    productType === 'INDIAN_EQUITY'
  ) {
    return 'NSE_IST';
  }

  if (
    provider.includes('EXNESS') ||
    provider.includes('DUKASCOPY') ||
    provider.includes('FOREX') ||
    provider === 'FX' ||
    instrumentId.startsWith('EXNESS:') ||
    instrumentId.startsWith('DUKASCOPY:') ||
    instrumentId.startsWith('FX:') ||
    productType === 'FOREX' ||
    productType === 'FX'
  ) {
    return 'FOREX_NY';
  }

  return 'UTC';
}

function computeSessionDayKey(
  openTimeMs: number,
  mode: Exclude<VolumeProfileSessionMode, 'AUTO'>,
  tzOffsetMs?: number,
): number {
  if (typeof tzOffsetMs === 'number' && Number.isFinite(tzOffsetMs)) {
    return Math.floor((openTimeMs + tzOffsetMs) / 86_400_000);
  }
  if (mode === 'NSE_IST') {
    // IST (+05:30) market open at 09:15 IST === 03:45 UTC (13_500_000 ms)
    return Math.floor((openTimeMs - 13_500_000) / 86_400_000);
  }
  if (mode === 'FOREX_NY') {
    // DST-aware NY 17:00 rollover: 21:00 UTC in EDT (+3h shift), 22:00 UTC in EST (+2h shift)
    const rolloverShiftMs = isUsEasternDstUtcMs(openTimeMs) ? 10_800_000 : 7_200_000;
    return Math.floor((openTimeMs + rolloverShiftMs) / 86_400_000);
  }
  return Math.floor(openTimeMs / 86_400_000);
}

/**
 * ATAS Dynamic Levels:
 * Computes Developing POC / VAH / VAL reset cleanly at each exchange/session boundary
 * (DST-aware NY 17:00 rollover for Forex, 09:15 IST for Indian equities, UTC midnight for Crypto,
 * or custom `tzOffsetMs`; across the entire visible range when resetMode === 'visible').
 */
export function computeSessionDevelopingLevels(
  candles: CanonicalCandle[],
  options: Pick<
    VolumeProfileComputeOptions,
    'rowsCount' | 'rowSize' | 'rowsLayout' | 'pipSize' | 'provider' | 'productType' | 'valueAreaPercent'
  > & {
    resetMode?: 'daily' | 'visible';
    instrumentId?: string;
    tzOffsetMs?: number;
    sessionMode?: VolumeProfileSessionMode;
  } = {},
): DevelopingPocPoint[] {
  if (!candles || candles.length < 2) return [];
  if (options.resetMode === 'visible') {
    return computeDevelopingPocPath(candles, options).map((pt) => ({ ...pt, sessionIndex: 0 }));
  }

  const sessionMode = resolveDevelopingSessionMode(options);
  const dayBuckets = new Map<number, CanonicalCandle[]>();
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const dayKey = computeSessionDayKey(c.openTimeMs, sessionMode, options.tzOffsetMs);
    let bucket = dayBuckets.get(dayKey);
    if (!bucket) {
      bucket = [];
      dayBuckets.set(dayKey, bucket);
    }
    bucket.push(c);
  }

  const sortedDays = Array.from(dayBuckets.keys()).sort((a, b) => a - b);
  const out: DevelopingPocPoint[] = [];
  for (let sIdx = 0; sIdx < sortedDays.length; sIdx += 1) {
    const sessCandles = dayBuckets.get(sortedDays[sIdx]);
    if (!sessCandles || sessCandles.length < 2) continue;
    const pts = computeDevelopingPocPath(sessCandles, options);
    for (let k = 0; k < pts.length; k += 1) {
      out.push({ ...pts[k], sessionIndex: sIdx });
    }
  }
  return out;
}

/**
 * Compute Naked (Untested) POC rays from prior sessions/periods.
 * Uses binary search to locate the first candle after each session end (O(S * log N)),
 * and detects both direct bar touches (low <= poc <= high) and overnight/session price gaps across the POC.
 */
export function computeNakedPocLevels(
  sessions: ReadonlyArray<{ id: string; pocPrice: number; pocVolume: number; endTimeMs: number }>,
  allCandles: CanonicalCandle[],
): NakedPocLevel[] {
  if (!sessions.length || !allCandles.length) return [];
  const levels: NakedPocLevel[] = [];
  const n = allCandles.length;

  const findFirstAfter = (targetMs: number): number => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (allCandles[mid].openTimeMs <= targetMs) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  for (const sess of sessions) {
    if (!Number.isFinite(sess.pocPrice) || sess.pocPrice <= 0) continue;
    let mitigated = false;
    let mitigatedTimeMs: number | null = null;
    const startIdx = findFirstAfter(sess.endTimeMs);
    let prevClose = startIdx > 0 ? allCandles[startIdx - 1].close : NaN;

    for (let i = startIdx; i < n; i++) {
      const c = allCandles[i];
      const directTouch = c.low <= sess.pocPrice && c.high >= sess.pocPrice;
      const gapCross =
        Number.isFinite(prevClose) &&
        ((prevClose < sess.pocPrice && c.open > sess.pocPrice) ||
          (prevClose > sess.pocPrice && c.open < sess.pocPrice));
      if (directTouch || gapCross) {
        mitigated = true;
        mitigatedTimeMs = c.openTimeMs;
        break;
      }
      prevClose = c.close;
    }
    levels.push({
      sessionId: sess.id,
      price: sess.pocPrice,
      startTimeMs: sess.endTimeMs,
      mitigated,
      mitigatedTimeMs,
      pocVolume: sess.pocVolume,
    });
  }

  return levels;
}
