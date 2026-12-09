import type { CanonicalCandle } from '../types/market';
import { calculateWilderAtr } from './renko';

export interface DerivedOrderflowBar {
  logicalTimeSec: number;
  sourceTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  delta: number;
  isBullish: boolean;
}

export interface OrderflowBarBuildResult {
  bars: DerivedOrderflowBar[];
  threshold: number;
  timeMap: Map<number, number>;
}

function estimateCandleDelta(c: CanonicalCandle): number {
  if (
    typeof c.buyVolume === 'number' &&
    typeof c.sellVolume === 'number' &&
    Number.isFinite(c.buyVolume) &&
    Number.isFinite(c.sellVolume) &&
    (c.buyVolume > 0 || c.sellVolume > 0)
  ) {
    return c.buyVolume - c.sellVolume;
  }
  const rec = c as CanonicalCandle & { askVolume?: number; bidVolume?: number };
  if (
    typeof rec.askVolume === 'number' &&
    typeof rec.bidVolume === 'number' &&
    Number.isFinite(rec.askVolume) &&
    Number.isFinite(rec.bidVolume)
  ) {
    return rec.askVolume - rec.bidVolume;
  }
  const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
  if (vol <= 0) return 0;
  const range = c.high - c.low;
  if (range <= 1e-12) {
    if (c.close > c.open) return vol * 0.5;
    if (c.close < c.open) return -vol * 0.5;
    return 0;
  }
  const ratio = Math.max(-1, Math.min(1, ((c.close - c.open) / range) * 0.85 + ((2 * c.close - c.high - c.low) / range) * 0.15));
  return vol * ratio;
}

function nextMonotonicTimeSec(rawSec: number, lastSec: number): number {
  return rawSec > lastSec ? rawSec : lastSec + 1;
}

function resolveAutoRangeSize(
  candles: readonly CanonicalCandle[],
  pipSize = 0.01,
  alreadyValidated = false,
): number {
  if (candles.length === 0) return Math.max(pipSize, 1);
  const lastAtr = calculateWilderAtr(candles, 14, { alreadyValidated });
  // Match GoCharting ATR(14) RangeBar granularity (~0.28x candle ATR so 30m BTC yields ~100-150 USD bricks)
  let raw = lastAtr !== null && Number.isFinite(lastAtr) && lastAtr > 0 ? lastAtr * 0.28 : NaN;
  if (!Number.isFinite(raw) || raw <= 0) {
    let sum = 0;
    for (const c of candles) sum += Math.max(0, c.high - c.low);
    raw = candles.length > 0 ? (sum / candles.length) * 0.35 : pipSize * 10;
  }
  const minStep = Math.max(pipSize || 0.0001, 1e-6);
  const steps = Math.max(1, Math.round(raw / minStep));
  return Number((steps * minStep).toFixed(8));
}

function resolveMedianThreshold(values: number[], multiplier: number, fallback: number): number {
  const positives = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (positives.length === 0) return fallback;
  const median = positives[Math.floor(positives.length / 2)];
  return Math.max(1e-6, median * multiplier);
}

/**
 * Build GoCharting-style 1x Range Bars:
 * - Continuation UP: next green brick steps cleanly [bandHigh, bandHigh + R]
 * - Reversal DOWN (1x R drop): red brick shares peak band [bandLow, bandHigh]
 * - Continuation DOWN: next red brick steps cleanly [bandLow - R, bandLow]
 * - Reversal UP (1x R bounce): green brick shares trough band [bandLow, bandHigh]
 */
const MAX_DERIVED_ORDERFLOW_BARS = 10_000;

export function buildRangeBars(
  candles: readonly CanonicalCandle[],
  configuredRangeSize?: number | null,
  pipSize = 0.01,
  wickless = true,
  alreadyValidated = false,
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  if (candles.length === 0) {
    return { bars: [], threshold: 0, timeMap };
  }
  const rangeSize =
    configuredRangeSize && Number.isFinite(configuredRangeSize) && configuredRangeSize > 0
      ? configuredRangeSize
      : resolveAutoRangeSize(candles, pipSize, alreadyValidated);

  // Pre-bound input candle tail if fixed rangeSize is tiny relative to multi-thousand-candle history (prevents OOM)
  let estRangeBars = 0;
  let startCandleIdx = candles.length;
  for (let i = candles.length - 1; i >= 0; i -= 1) {
    const c = candles[i];
    const span = Math.max(0, c.high - c.low);
    const gap = i > 0 ? Math.abs(c.open - candles[i - 1].close) : 0;
    const approx = Math.min(256, Math.ceil((span * 2 + gap) / rangeSize));
    if (estRangeBars + approx > MAX_DERIVED_ORDERFLOW_BARS && startCandleIdx < candles.length) {
      break;
    }
    estRangeBars += approx;
    startCandleIdx = i;
  }
  const boundedCandles = startCandleIdx > 0 ? candles.slice(startCandleIdx) : candles;

  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;

  // Snap starting anchor cleanly onto range grid for crisp round levels
  const anchor = Math.round(boundedCandles[0].open / rangeSize) * rangeSize || boundedCandles[0].open;
  let bandLow = anchor;
  let bandHigh = anchor;
  let lastDir: 1 | -1 | 0 = 0;
  let curVol = 0;
  let curDelta = 0;
  let formingHigh = anchor;
  let formingLow = anchor;
  let curSourceMs = boundedCandles[0].openTimeMs;
  const eps = rangeSize * 1e-9;

  const emitBrick = (
    openVal: number,
    closeVal: number,
    highVal: number,
    lowVal: number,
    isBull: boolean,
    srcMs: number,
    vol = curVol,
    delta = curDelta,
  ) => {
    const tSec = nextMonotonicTimeSec(Math.floor(srcMs / 1000), lastSec);
    lastSec = tSec;
    timeMap.set(tSec, srcMs);
    const outOpen = wickless ? (isBull ? lowVal : highVal) : openVal;
    const outClose = closeVal;
    const outHigh = wickless ? Math.max(outOpen, outClose) : Math.max(highVal, formingHigh, outOpen, outClose);
    const outLow = wickless ? Math.min(outOpen, outClose) : Math.min(lowVal, formingLow, outOpen, outClose);
    bars.push({
      logicalTimeSec: tSec,
      sourceTimeMs: srcMs,
      open: outOpen,
      high: outHigh,
      low: outLow,
      close: outClose,
      volume: vol,
      delta,
      isBullish: isBull,
    });
    formingHigh = outClose;
    formingLow = outClose;
  };

  for (let i = 0; i < boundedCandles.length; i++) {
    const c = boundedCandles[i];
    curSourceMs = c.openTimeMs;
    const candleVol = Math.max(0, c.volume || 0);
    const candleDelta = estimateCandleDelta(c);
    const startBarIdx = bars.length;

    const path =
      c.close >= c.open
        ? [c.open, c.low, c.high, c.close]
        : [c.open, c.high, c.low, c.close];

    for (const target of path) {
      if (!Number.isFinite(target)) continue;
      formingHigh = Math.max(formingHigh, target);
      formingLow = Math.min(formingLow, target);
      let guard = 0;

      while (guard < 256) {
        guard += 1;
        if (lastDir === 0) {
          if (target >= bandHigh + rangeSize - eps) {
            const nextHigh = bandHigh + rangeSize;
            emitBrick(bandHigh, nextHigh, nextHigh, bandHigh, true, curSourceMs, 0, 0);
            bandLow = bandHigh;
            bandHigh = nextHigh;
            lastDir = 1;
            continue;
          }
          if (target <= bandLow - rangeSize + eps) {
            const nextLow = bandLow - rangeSize;
            emitBrick(bandLow, nextLow, bandLow, nextLow, false, curSourceMs, 0, 0);
            bandHigh = bandLow;
            bandLow = nextLow;
            lastDir = -1;
            continue;
          }
          break;
        }

        if (lastDir === 1) {
          if (target >= bandHigh + rangeSize - eps) {
            const nextHigh = bandHigh + rangeSize;
            emitBrick(bandHigh, nextHigh, nextHigh, bandHigh, true, curSourceMs, 0, 0);
            bandLow = bandHigh;
            bandHigh = nextHigh;
            continue;
          }
          if (target <= bandLow + eps) {
            // GoCharting 1x reversal brick shares [bandLow, bandHigh] peak band
            emitBrick(bandHigh, bandLow, bandHigh, bandLow, false, curSourceMs, 0, 0);
            lastDir = -1;
            continue;
          }
          break;
        }

        // lastDir === -1
        if (target <= bandLow - rangeSize + eps) {
          const nextLow = bandLow - rangeSize;
          emitBrick(bandLow, nextLow, bandLow, nextLow, false, curSourceMs, 0, 0);
          bandHigh = bandLow;
          bandLow = nextLow;
          continue;
        }
        if (target >= bandHigh - eps) {
          // GoCharting 1x reversal brick shares [bandLow, bandHigh] trough band
          emitBrick(bandLow, bandHigh, bandHigh, bandLow, true, curSourceMs, 0, 0);
          lastDir = 1;
          continue;
        }
        break;
      }

      // If an extraordinary price jump exceeded guard=256 bricks, resnap band cleanly without losing sync
      if (guard >= 256) {
        const snapped = Math.round(target / rangeSize) * rangeSize;
        bandLow = snapped - rangeSize;
        bandHigh = snapped;
      }
    }

    const emittedCount = bars.length - startBarIdx;
    if (emittedCount === 0) {
      curVol += candleVol;
      curDelta += candleDelta;
    } else if (emittedCount === 1) {
      bars[startBarIdx].volume = curVol + candleVol;
      bars[startBarIdx].delta = curDelta + candleDelta;
      curVol = 0;
      curDelta = 0;
    } else {
      // Pro-rate multi-brick candle volume & delta evenly across emitted bricks (zero 0-volume phantom bricks)
      const perBrickVol = candleVol / emittedCount;
      const perBrickDelta = candleDelta / emittedCount;
      for (let bIdx = startBarIdx; bIdx < bars.length; bIdx++) {
        bars[bIdx].volume = perBrickVol + (bIdx === startBarIdx ? curVol : 0);
        bars[bIdx].delta = perBrickDelta + (bIdx === startBarIdx ? curDelta : 0);
      }
      curVol = 0;
      curDelta = 0;
    }

    if (bars.length > MAX_DERIVED_ORDERFLOW_BARS + 2_000) {
      const dropCount = bars.length - MAX_DERIVED_ORDERFLOW_BARS;
      const dropped = bars.splice(0, dropCount);
      for (const d of dropped) {
        timeMap.delete(d.logicalTimeSec);
      }
    }
  }

  // Emit trailing forming brick anchored cleanly at the active close
  const finalClose = boundedCandles[boundedCandles.length - 1].close;
  if (bars.length === 0) {
    const isBull = finalClose >= boundedCandles[0].open;
    const fOpen = boundedCandles[0].open;
    emitBrick(fOpen, finalClose, Math.max(fOpen, finalClose), Math.min(fOpen, finalClose), isBull, curSourceMs);
    curVol = 0;
    curDelta = 0;
  } else if (lastDir === 1 && finalClose > bandHigh + eps) {
    emitBrick(bandHigh, finalClose, finalClose, bandHigh, true, curSourceMs);
    curVol = 0;
    curDelta = 0;
  } else if (lastDir === 1 && finalClose < bandHigh - eps) {
    emitBrick(bandHigh, finalClose, bandHigh, finalClose, false, curSourceMs);
    curVol = 0;
    curDelta = 0;
  } else if (lastDir === -1 && finalClose < bandLow - eps) {
    emitBrick(bandLow, finalClose, bandLow, finalClose, false, curSourceMs);
    curVol = 0;
    curDelta = 0;
  } else if (lastDir === -1 && finalClose > bandLow + eps) {
    emitBrick(bandLow, finalClose, finalClose, bandLow, true, curSourceMs);
    curVol = 0;
    curDelta = 0;
  } else if (curVol > 0 && bars.length > 0) {
    // Trailing inside-band activity settled right on bandHigh/bandLow: fold volume & delta into active tip bar
    const tip = bars[bars.length - 1];
    tip.volume += curVol;
    tip.delta += curDelta;
    if (!wickless) {
      tip.high = Math.max(tip.high, formingHigh);
      tip.low = Math.min(tip.low, formingLow);
    }
    curVol = 0;
    curDelta = 0;
  }

  if (bars.length > MAX_DERIVED_ORDERFLOW_BARS) {
    const dropCount = bars.length - MAX_DERIVED_ORDERFLOW_BARS;
    const dropped = bars.splice(0, dropCount);
    for (const d of dropped) {
      timeMap.delete(d.logicalTimeSec);
    }
  }

  return { bars, threshold: rangeSize, timeMap };
}

/** Build Volume Bars where each bar completes after accumulating `volumeThreshold` volume. */
export function buildVolumeBars(
  candles: readonly CanonicalCandle[],
  configuredThreshold?: number | null,
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  if (candles.length === 0) {
    return { bars: [], threshold: 0, timeMap };
  }
  const completedForVol = candles.filter((c) => c.isComplete !== false);
  const volSample = completedForVol.length >= 5 ? completedForVol : candles;
  const threshold =
    configuredThreshold && Number.isFinite(configuredThreshold) && configuredThreshold > 0
      ? configuredThreshold
      : resolveMedianThreshold(
          volSample.map((c) => Math.max(0, c.volume || 0)),
          2.2,
          100,
        );

  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;

  let curOpen = candles[0].open;
  let curHigh = candles[0].high;
  let curLow = candles[0].low;
  let curClose = candles[0].close;
  let curVol = 0;
  let curDelta = 0;
  let started = false;
  let curSourceMs = candles[0].openTimeMs;

  const emit = (srcMs: number, vol: number, delta: number) => {
    const tSec = nextMonotonicTimeSec(Math.floor(srcMs / 1000), lastSec);
    lastSec = tSec;
    timeMap.set(tSec, srcMs);
    bars.push({
      logicalTimeSec: tSec,
      sourceTimeMs: srcMs,
      open: curOpen,
      high: curHigh,
      low: curLow,
      close: curClose,
      volume: vol,
      delta,
      isBullish: curClose >= curOpen,
    });
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const v = Math.max(0, c.volume || 0);
    const d = estimateCandleDelta(c);
    if (!started) {
      curOpen = c.open;
      curHigh = c.high;
      curLow = c.low;
      started = true;
    } else {
      curHigh = Math.max(curHigh, c.high);
      curLow = Math.min(curLow, c.low);
    }
    curClose = c.close;
    curVol += v;
    curDelta += d;
    curSourceMs = c.openTimeMs;

    if (curVol >= threshold) {
      emit(curSourceMs, curVol, curDelta);
      curVol = 0;
      curDelta = 0;
      started = false;
    }
  }

  if (started || bars.length === 0) {
    emit(curSourceMs, curVol, curDelta);
  }

  return { bars, threshold, timeMap };
}

/** Build Delta Bars where each bar completes once cumulative |Delta| reaches `deltaThreshold`. */
export function buildDeltaBars(
  candles: readonly CanonicalCandle[],
  configuredThreshold?: number | null,
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  if (candles.length === 0) {
    return { bars: [], threshold: 0, timeMap };
  }
  const deltas = candles.map(estimateCandleDelta);
  const completedAbsDeltas: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    if (candles[i].isComplete !== false) {
      completedAbsDeltas.push(Math.abs(deltas[i]));
    }
  }
  const absDeltaSample = completedAbsDeltas.length >= 5 ? completedAbsDeltas : deltas.map((d) => Math.abs(d));
  const threshold =
    configuredThreshold && Number.isFinite(configuredThreshold) && configuredThreshold > 0
      ? configuredThreshold
      : resolveMedianThreshold(
          absDeltaSample,
          2.0,
          25,
        );

  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;

  let curOpen = candles[0].open;
  let curHigh = candles[0].high;
  let curLow = candles[0].low;
  let curClose = candles[0].close;
  let curVol = 0;
  let curDelta = 0;
  let curSourceMs = candles[0].openTimeMs;
  let started = false;

  const emit = (srcMs: number, vol: number, delta: number) => {
    const tSec = nextMonotonicTimeSec(Math.floor(srcMs / 1000), lastSec);
    lastSec = tSec;
    timeMap.set(tSec, srcMs);
    bars.push({
      logicalTimeSec: tSec,
      sourceTimeMs: srcMs,
      open: curOpen,
      high: curHigh,
      low: curLow,
      close: curClose,
      volume: vol,
      delta,
      isBullish: delta >= 0,
    });
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const v = Math.max(0, c.volume || 0);
    const d = deltas[i];
    if (!started) {
      curOpen = c.open;
      curHigh = c.high;
      curLow = c.low;
      started = true;
    } else {
      curHigh = Math.max(curHigh, c.high);
      curLow = Math.min(curLow, c.low);
    }
    curClose = c.close;
    curVol += v;
    curDelta += d;
    curSourceMs = c.openTimeMs;

    if (Math.abs(curDelta) >= threshold) {
      emit(curSourceMs, curVol, curDelta);
      curVol = 0;
      curDelta = 0;
      started = false;
    }
  }

  if (started || bars.length === 0) {
    emit(curSourceMs, curVol, curDelta);
  }

  return { bars, threshold, timeMap };
}
