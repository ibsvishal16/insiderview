/**
 * Institutional Volume Profile Engine (VRVP & FRVP)
 * 
 * Supports:
 * - Binance Crypto: Genuine executed traded volume (`REAL_VOLUME`).
 * - Forex (Exness OTC): Intra-candle derived volume from price movement & tick density (`INTRA_CANDLE_VOLUME`).
 * - Point of Control (POC), Value Area High (VAH), Value Area Low (VAL), and Bull/Bear volume split.
 */

import type { CanonicalCandle } from '../types/market';

export type VolumeProfileType = 'REAL_VOLUME' | 'INTRA_CANDLE_VOLUME';

export interface VolumeProfileRow {
  price: number;
  priceFormatted: string;
  buyVolume: number;
  sellVolume: number;
  totalVolume: number;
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
  priceStep: number;
  lowPrice: number;
  highPrice: number;
  volumeType: VolumeProfileType;
  sourceLabel: string;
  candleCount: number;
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

  const isForex = options.productType === 'FOREX' || options.provider === 'EXNESS_API';
  const isBinance = options.provider === 'BINANCE';

  const volumeType: VolumeProfileType = isForex ? 'INTRA_CANDLE_VOLUME' : 'REAL_VOLUME';
  const sourceLabel = isBinance
    ? 'Binance Real Traded Volume'
    : isForex
      ? 'Forex Intra-Candle Derived Volume'
      : 'Real Traded Volume';

  // 1. Determine price extremes
  let minPrice = Infinity;
  let maxPrice = -Infinity;

  for (const c of candles) {
    if (Number.isFinite(c.low) && c.low < minPrice && c.low > 0) minPrice = c.low;
    if (Number.isFinite(c.high) && c.high > maxPrice && c.high > 0) maxPrice = c.high;
  }

  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice) || maxPrice <= minPrice) {
    return null;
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

  // 3. Distribute volume across price rows for each candle
  for (const c of candles) {
    const cHigh = c.high;
    const cLow = c.low;
    const cOpen = c.open;
    const cClose = c.close;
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

    // Aggressor fraction estimation: body direction + close position
    const bodyRatio = (cClose - cOpen) / cSpan;
    const closePos = ((cClose - cLow) / cSpan) * 2 - 1;
    const buyFrac = Math.max(0.05, Math.min(0.95, 0.5 + 0.35 * bodyRatio + 0.15 * closePos));
    const buyVol = rawVol * buyFrac;
    const sellVol = rawVol * (1 - buyFrac);

    // Body range vs wick range weighting: 70% volume in body, 30% in wicks
    const bodyLow = Math.min(cOpen, cClose);
    const bodyHigh = Math.max(cOpen, cClose);
    const bodySpan = bodyHigh - bodyLow;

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

    let allocatedTotal = 0;
    let allocatedBuy = 0;
    let allocatedSell = 0;

    for (let r = minRowIdx; r <= maxRowIdx; r++) {
      const rowPrice = minPrice + (r + 0.5) * priceStep;
      // Determine if row is within candle body
      const inBody = bodySpan > 0 && rowPrice >= bodyLow && rowPrice <= bodyHigh;
      const weight = inBody ? 0.70 : (bodySpan > 0 ? 0.30 : 1.0);
      const frac = weight / rowsTouched;

      const rVol = rawVol * frac;
      const rBuy = buyVol * frac;
      const rSell = sellVol * frac;

      rowBuyVol[r] += rBuy;
      rowSellVol[r] += rSell;
      rowTotalVol[r] += rVol;

      allocatedTotal += rVol;
      allocatedBuy += rBuy;
      allocatedSell += rSell;
    }

    // Distribute any rounding residue to center row
    const centerRow = Math.min(rowsCount - 1, Math.max(0, Math.floor((minRowIdx + maxRowIdx) / 2)));
    const diffTotal = rawVol - allocatedTotal;
    const diffBuy = buyVol - allocatedBuy;
    const diffSell = sellVol - allocatedSell;
    if (diffTotal > 0) {
      rowTotalVol[centerRow] += diffTotal;
      rowBuyVol[centerRow] += Math.max(0, diffBuy);
      rowSellVol[centerRow] += Math.max(0, diffSell);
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

  // 5. Calculate Value Area (70% Volume Area around POC)
  const targetVaVolume = totalVolume * vaPct;
  const vaIndices = new Set<number>([pocIdx]);
  let accumulatedVaVol = pocVolume;
  let upIdx = pocIdx + 1;
  let downIdx = pocIdx - 1;

  while (accumulatedVaVol < targetVaVolume && (upIdx < rowsCount || downIdx >= 0)) {
    const upVol = upIdx < rowsCount ? rowTotalVol[upIdx] : -1;
    const downVol = downIdx >= 0 ? rowTotalVol[downIdx] : -1;

    if (upVol >= downVol && upIdx < rowsCount) {
      vaIndices.add(upIdx);
      accumulatedVaVol += upVol;
      upIdx++;
    } else if (downIdx >= 0) {
      vaIndices.add(downIdx);
      accumulatedVaVol += downVol;
      downIdx--;
    } else {
      break;
    }
  }

  let minVaIdx = pocIdx;
  let maxVaIdx = pocIdx;
  for (const idx of vaIndices) {
    if (idx < minVaIdx) minVaIdx = idx;
    if (idx > maxVaIdx) maxVaIdx = idx;
  }

  const vahPrice = minPrice + (maxVaIdx + 1) * priceStep;
  const valPrice = minPrice + minVaIdx * priceStep;

  // 6. Build final structured rows
  const rows: VolumeProfileRow[] = [];
  for (let r = 0; r < rowsCount; r++) {
    const rPrice = minPrice + (r + 0.5) * priceStep;
    rows.push({
      price: rPrice,
      priceFormatted: rPrice.toFixed(precision),
      buyVolume: rowBuyVol[r],
      sellVolume: rowSellVol[r],
      totalVolume: rowTotalVol[r],
      isPoc: r === pocIdx,
      inValueArea: vaIndices.has(r),
    });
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
    priceStep,
    lowPrice: minPrice,
    highPrice: maxPrice,
    volumeType,
    sourceLabel,
    candleCount: candles.length,
  };
}
