/**
 * Pure, deterministic orderflow & chart-transform kernels shared between
 * `orderflow-compute.worker.ts` (off-main-thread Web Worker) and synchronous fallback.
 *
 * Uses flat typed loops and minimal allocations so multi-chart layouts (4-6 charts)
 * keep the Electron renderer UI thread locked at 60-120 FPS even on 10,000+ bar ranges.
 */

export interface WorkerFootprintLevelInput {
  priceLevel: number;
  bidVolume: number;
  askVolume: number;
  totalVolume: number;
}

export interface WorkerFootprintCandleInput {
  candleOpenMs: number;
  tickSize: number;
  levels: WorkerFootprintLevelInput[];
}

export interface WorkerStackedZone {
  candleOpenMs: number;
  side: 'BUY' | 'SELL';
  startPrice: number;
  endPrice: number;
  count: number;
}

export interface WorkerFootprintScanResult {
  buyImbalancesByCandle: Record<number, number[]>;
  sellImbalancesByCandle: Record<number, number[]>;
  stackedZones: WorkerStackedZone[];
  pocByCandle: Record<number, number>;
  cvdByCandle: Record<number, number>;
}

export function scanFootprintImbalancesKernel(params: {
  candles: readonly WorkerFootprintCandleInput[];
  imbalanceRatioPct: number;
  minImbalanceVolume: number;
  stackedMinCount: number;
}): WorkerFootprintScanResult {
  const ratio = Math.max(1.01, (params.imbalanceRatioPct || 300) / 100);
  const minVol = Math.max(0, params.minImbalanceVolume || 0);
  const minStack = Math.max(2, Math.floor(params.stackedMinCount || 3));

  const buyImbalancesByCandle: Record<number, number[]> = {};
  const sellImbalancesByCandle: Record<number, number[]> = {};
  const stackedZones: WorkerStackedZone[] = [];
  const pocByCandle: Record<number, number> = {};
  const cvdByCandle: Record<number, number> = {};

  let runningCvd = 0;

  for (let cIdx = 0; cIdx < params.candles.length; cIdx += 1) {
    const candle = params.candles[cIdx];
    const lvls = candle.levels;
    if (!lvls || lvls.length === 0) {
      cvdByCandle[candle.candleOpenMs] = runningCvd;
      continue;
    }

    // Full O(N) strict descending check before skipping sort (prevents wrong diagonal comparisons)
    let isDescending = true;
    for (let i = 1; i < lvls.length; i += 1) {
      if (lvls[i].priceLevel > lvls[i - 1].priceLevel) {
        isDescending = false;
        break;
      }
    }
    const sorted = isDescending ? lvls : [...lvls].sort((a, b) => b.priceLevel - a.priceLevel);

    const buyPrices: number[] = [];
    const sellPrices: number[] = [];
    let pocPrice = sorted[0].priceLevel;
    let pocVol = -1;
    let barDelta = 0;

    // Diagonal imbalance check respecting candle.tickSize adjacency:
    // - Buying imbalance at P_high: ask(P_high) >= bid(P_high - tickSize) * ratio
    // - Selling imbalance at P_low:  bid(P_low)  >= ask(P_low + tickSize)  * ratio
    // Missing adjacent diagonal level is treated as 0 volume (never compares across multi-tick gaps).
    const step = Number.isFinite(candle.tickSize) && candle.tickSize > 0 ? candle.tickSize : 0;
    const adjTol = step > 0 ? step * 0.25 : Infinity;
    const buyFlags = new Uint8Array(sorted.length);
    const sellFlags = new Uint8Array(sorted.length);

    for (let i = 0; i < sorted.length; i += 1) {
      const cur = sorted[i];
      barDelta += cur.askVolume - cur.bidVolume;
      if (cur.totalVolume > pocVol) {
        pocVol = cur.totalVolume;
        pocPrice = cur.priceLevel;
      }

      const lower = i + 1 < sorted.length ? sorted[i + 1] : null;
      const lowerIsAdjacent =
        lower !== null && (step <= 0 || Math.abs(cur.priceLevel - lower.priceLevel - step) <= adjTol);
      const diagBid = lowerIsAdjacent ? lower!.bidVolume : 0;

      if (cur.askVolume >= minVol && cur.askVolume > 0 && (i + 1 < sorted.length || lowerIsAdjacent)) {
        if (diagBid <= 0 || cur.askVolume >= diagBid * ratio) {
          buyFlags[i] = 1;
          buyPrices.push(cur.priceLevel);
        }
      }

      const upper = i > 0 ? sorted[i - 1] : null;
      const upperIsAdjacent =
        upper !== null && (step <= 0 || Math.abs(upper.priceLevel - cur.priceLevel - step) <= adjTol);
      const diagAsk = upperIsAdjacent ? upper!.askVolume : 0;

      if (cur.bidVolume >= minVol && cur.bidVolume > 0 && (i > 0 || upperIsAdjacent)) {
        if (diagAsk <= 0 || cur.bidVolume >= diagAsk * ratio) {
          sellFlags[i] = 1;
          sellPrices.push(cur.priceLevel);
        }
      }
    }

    runningCvd += barDelta;
    pocByCandle[candle.candleOpenMs] = pocPrice;
    cvdByCandle[candle.candleOpenMs] = runningCvd;
    if (buyPrices.length > 0) buyImbalancesByCandle[candle.candleOpenMs] = buyPrices;
    if (sellPrices.length > 0) sellImbalancesByCandle[candle.candleOpenMs] = sellPrices;

    // Detect contiguous stacked imbalance runs (breaks run across multi-tick price gaps)
    const scanRuns = (flags: Uint8Array, side: 'BUY' | 'SELL') => {
      let runStart = -1;
      for (let i = 0; i <= sorted.length; i += 1) {
        const active = i < sorted.length && flags[i] === 1;
        const gapFromPrev =
          active &&
          runStart !== -1 &&
          i > 0 &&
          step > 0 &&
          Math.abs(sorted[i - 1].priceLevel - sorted[i].priceLevel - step) > adjTol;

        if (gapFromPrev) {
          const runLen = i - runStart;
          if (runLen >= minStack) {
            stackedZones.push({
              candleOpenMs: candle.candleOpenMs,
              side,
              startPrice: sorted[i - 1].priceLevel,
              endPrice: sorted[runStart].priceLevel,
              count: runLen,
            });
          }
          runStart = i;
        } else if (active && runStart === -1) {
          runStart = i;
        } else if (!active && runStart !== -1) {
          const runLen = i - runStart;
          if (runLen >= minStack) {
            stackedZones.push({
              candleOpenMs: candle.candleOpenMs,
              side,
              startPrice: sorted[i - 1].priceLevel,
              endPrice: sorted[runStart].priceLevel,
              count: runLen,
            });
          }
          runStart = -1;
        }
      }
    };
    scanRuns(buyFlags, 'BUY');
    scanRuns(sellFlags, 'SELL');
  }

  return {
    buyImbalancesByCandle,
    sellImbalancesByCandle,
    stackedZones,
    pocByCandle,
    cvdByCandle,
  };
}

export interface WorkerProfileCandleInput {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buyVolume?: number;
  sellVolume?: number;
}

export interface WorkerProfileRow {
  price: number;
  buyVolume: number;
  sellVolume: number;
  totalVolume: number;
  delta: number;
  isPoc: boolean;
  inValueArea: boolean;
}

export interface WorkerVolumeProfileResult {
  rows: WorkerProfileRow[];
  pocPrice: number;
  vahPrice: number;
  valPrice: number;
  totalVolume: number;
  totalDelta: number;
}

export function computeVolumeProfileKernel(params: {
  candles: readonly WorkerProfileCandleInput[];
  rowCount?: number;
  valueAreaPct?: number;
}): WorkerVolumeProfileResult {
  const { candles } = params;
  if (!candles || candles.length === 0) {
    return { rows: [], pocPrice: 0, vahPrice: 0, valPrice: 0, totalVolume: 0, totalDelta: 0 };
  }

  let minP = Infinity;
  let maxP = -Infinity;
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
  }
  if (!Number.isFinite(minP) || !Number.isFinite(maxP) || maxP <= minP) {
    return { rows: [], pocPrice: 0, vahPrice: 0, valPrice: 0, totalVolume: 0, totalDelta: 0 };
  }

  const bins = Math.max(12, Math.min(240, Math.floor(params.rowCount ?? 48)));
  const step = (maxP - minP) / bins;
  const buyBins = new Float64Array(bins);
  const sellBins = new Float64Array(bins);

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const vol = Math.max(0, Number.isFinite(c.volume) ? c.volume : 0);
    if (vol <= 0) continue;

    let buyVol: number;
    let sellVol: number;
    if (
      typeof c.buyVolume === 'number' &&
      typeof c.sellVolume === 'number' &&
      c.buyVolume + c.sellVolume > 0
    ) {
      const ratio = c.buyVolume / (c.buyVolume + c.sellVolume);
      buyVol = vol * ratio;
      sellVol = vol - buyVol;
    } else {
      const range = Math.max(1e-9, c.high - c.low);
      const closePos = Math.max(0, Math.min(1, (c.close - c.low) / range));
      buyVol = vol * (0.35 + closePos * 0.3);
      sellVol = vol - buyVol;
    }

    const loIdx = Math.max(0, Math.min(bins - 1, Math.floor((c.low - minP) / step)));
    const hiIdx = Math.max(loIdx, Math.min(bins - 1, Math.floor((c.high - minP) / step)));
    const spanBins = hiIdx - loIdx + 1;
    const bShare = buyVol / spanBins;
    const sShare = sellVol / spanBins;
    for (let b = loIdx; b <= hiIdx; b += 1) {
      buyBins[b] += bShare;
      sellBins[b] += sShare;
    }
  }

  let pocIdx = 0;
  let maxBinVol = -1;
  let totalVolume = 0;
  let totalDelta = 0;
  const totals = new Float64Array(bins);
  for (let b = 0; b < bins; b += 1) {
    const tv = buyBins[b] + sellBins[b];
    totals[b] = tv;
    totalVolume += tv;
    totalDelta += buyBins[b] - sellBins[b];
    if (tv > maxBinVol) {
      maxBinVol = tv;
      pocIdx = b;
    }
  }

  const vaTarget = totalVolume * Math.max(0.5, Math.min(0.95, (params.valueAreaPct ?? 70) / 100));
  const inVa = new Uint8Array(bins);
  inVa[pocIdx] = 1;
  let vaAcc = totals[pocIdx];
  let lo = pocIdx;
  let hi = pocIdx;

  while (vaAcc < vaTarget && (lo > 0 || hi < bins - 1)) {
    const downVol = lo > 0 ? totals[lo - 1] : -1;
    const upVol = hi < bins - 1 ? totals[hi + 1] : -1;
    if (upVol >= downVol && hi < bins - 1) {
      hi += 1;
      inVa[hi] = 1;
      vaAcc += totals[hi];
    } else if (lo > 0) {
      lo -= 1;
      inVa[lo] = 1;
      vaAcc += totals[lo];
    } else {
      break;
    }
  }

  const rows: WorkerProfileRow[] = new Array(bins);
  for (let b = 0; b < bins; b += 1) {
    const price = minP + (b + 0.5) * step;
    rows[b] = {
      price,
      buyVolume: buyBins[b],
      sellVolume: sellBins[b],
      totalVolume: totals[b],
      delta: buyBins[b] - sellBins[b],
      isPoc: b === pocIdx,
      inValueArea: inVa[b] === 1,
    };
  }

  return {
    rows,
    pocPrice: minP + (pocIdx + 0.5) * step,
    vahPrice: minP + (hi + 1) * step,
    valPrice: minP + lo * step,
    totalVolume,
    totalDelta,
  };
}

export interface WorkerRenkoCandleInput {
  timeSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface WorkerRenkoBrick {
  timeSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  direction: 1 | -1;
}

export function buildRenkoBricksKernel(params: {
  candles: readonly WorkerRenkoCandleInput[];
  brickSize: number;
  maxBricks?: number;
}): WorkerRenkoBrick[] {
  const { candles, brickSize } = params;
  if (!candles || candles.length === 0 || !Number.isFinite(brickSize) || brickSize <= 0) {
    return [];
  }
  const maxBricks = Math.max(100, Math.floor(params.maxBricks ?? 20_000));
  const bricks: WorkerRenkoBrick[] = [];

  let firstValidIdx = -1;
  for (let i = 0; i < candles.length; i += 1) {
    if (Number.isFinite(candles[i].close) && Number.isFinite(candles[i].timeSec)) {
      firstValidIdx = i;
      break;
    }
  }
  if (firstValidIdx < 0) return bricks;

  let anchor = Math.floor(candles[firstValidIdx].close / brickSize) * brickSize;
  let lastDir: 1 | -1 | 0 = 0;
  let lastTimeSec = candles[firstValidIdx].timeSec;
  let accVol = 0;

  for (let i = firstValidIdx; i < candles.length; i += 1) {
    const c = candles[i];
    if (!Number.isFinite(c.close) || !Number.isFinite(c.timeSec)) continue;
    accVol += Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    const price = c.close;
    let delta = price - anchor;

    if (lastDir === 0) {
      if (Math.abs(delta) >= brickSize) {
        const dir: 1 | -1 = delta > 0 ? 1 : -1;
        const steps = Math.min(500, Math.floor(Math.abs(delta) / brickSize));
        const volPerBrick = accVol / steps;
        for (let s = 0; s < steps; s += 1) {
          const open = anchor;
          const close = open + dir * brickSize;
          const t = Math.max(c.timeSec, lastTimeSec + 1);
          bricks.push({
            timeSec: t,
            open,
            high: Math.max(open, close),
            low: Math.min(open, close),
            close,
            volume: volPerBrick,
            direction: dir,
          });
          anchor = close;
          lastTimeSec = t;
          lastDir = dir;
        }
        accVol = 0;
      }
      continue;
    }

    if ((lastDir === 1 && delta >= brickSize) || (lastDir === -1 && delta <= -brickSize)) {
      const steps = Math.min(500, Math.floor(Math.abs(delta) / brickSize));
      const volPerBrick = accVol / steps;
      for (let s = 0; s < steps; s += 1) {
        const open = anchor;
        const close = open + lastDir * brickSize;
        const t = Math.max(c.timeSec, lastTimeSec + 1);
        bricks.push({
          timeSec: t,
          open,
          high: Math.max(open, close),
          low: Math.min(open, close),
          close,
          volume: volPerBrick,
          direction: lastDir,
        });
        anchor = close;
        lastTimeSec = t;
      }
      accVol = 0;
    } else if ((lastDir === 1 && delta <= -2 * brickSize) || (lastDir === -1 && delta >= 2 * brickSize)) {
      const nextDir: 1 | -1 = lastDir === 1 ? -1 : 1;
      // Standard Renko reversal skips the 1-brick prior body before printing first reversal brick
      anchor = anchor + nextDir * brickSize;
      delta = price - anchor;
      const steps = Math.max(1, Math.min(500, Math.floor(Math.abs(delta) / brickSize)));
      const volPerBrick = accVol / steps;
      for (let s = 0; s < steps; s += 1) {
        const open = anchor;
        const close = open + nextDir * brickSize;
        const t = Math.max(c.timeSec, lastTimeSec + 1);
        bricks.push({
          timeSec: t,
          open,
          high: Math.max(open, close),
          low: Math.min(open, close),
          close,
          volume: volPerBrick,
          direction: nextDir,
        });
        anchor = close;
        lastTimeSec = t;
        lastDir = nextDir;
      }
      accVol = 0;
    }

    // Amortized O(1) trim (avoids O(N * maxBricks) per-candle shifting)
    if (bricks.length > maxBricks + 1024) {
      bricks.splice(0, bricks.length - maxBricks);
    }
  }

  return bricks.length > maxBricks ? bricks.slice(-maxBricks) : bricks;
}
