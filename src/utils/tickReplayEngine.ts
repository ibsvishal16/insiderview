import type { CanonicalCandle } from '../types/market';

export type ReplayGranularity = 'bar' | 'tick';

export interface ReplayMicroTick {
  tickIndex: number;
  totalTicks: number;
  timestampMs: number;
  price: number;
  volume: number;
  aggressorSide: 'BUY' | 'SELL';
  /** Running OHLCV snapshot after this tick is applied */
  formingCandle: CanonicalCandle;
}

/**
 * Reconstructs a deterministic, realistic intra-bar micro-tick sequence from a CanonicalCandle.
 * Guarantees exact OHLCV preservation:
 * - Tick 0 opens at `candle.open`
 * - Running high reaches exact `candle.high`
 * - Running low reaches exact `candle.low`
 * - Final tick closes at `candle.close` with cumulative volume === `candle.volume`
 */
export function buildIntraBarTicks(
  candle: CanonicalCandle,
  ticksPerBar = 12,
  barDurationMs = 60_000,
): ReplayMicroTick[] {
  const steps = Math.max(4, Math.min(60, Math.floor(ticksPerBar)));
  const { open, high, low, close } = candle;
  const totalVol = Number.isFinite(candle.volume) && candle.volume > 0 ? candle.volume : steps;
  const safeHigh = Math.max(open, high, low, close);
  const safeLow = Math.min(open, high, low, close);
  const isBullish = close >= open;

  // Waypoints: bullish goes open -> low -> high -> close; bearish goes open -> high -> low -> close
  const firstExtreme = isBullish ? safeLow : safeHigh;
  const secondExtreme = isBullish ? safeHigh : safeLow;

  const idxFirst = Math.max(1, Math.floor(steps * 0.28));
  const idxSecond = Math.max(idxFirst + 1, Math.floor(steps * 0.72));
  const lastIdx = steps - 1;

  // Build interpolated price trajectory hitting exact open, firstExtreme, secondExtreme, close
  const prices = new Array<number>(steps);
  for (let i = 0; i < steps; i += 1) {
    if (i === 0) {
      prices[i] = open;
    } else if (i < idxFirst) {
      const t = i / idxFirst;
      prices[i] = open + (firstExtreme - open) * t;
    } else if (i === idxFirst) {
      prices[i] = firstExtreme;
    } else if (i < idxSecond) {
      const t = (i - idxFirst) / (idxSecond - idxFirst);
      prices[i] = firstExtreme + (secondExtreme - firstExtreme) * t;
    } else if (i === idxSecond) {
      prices[i] = secondExtreme;
    } else if (i < lastIdx) {
      const t = (i - idxSecond) / (lastIdx - idxSecond);
      prices[i] = secondExtreme + (close - secondExtreme) * t;
    } else {
      prices[i] = close;
    }
  }

  // Distribute volume with realistic U-shaped / impulse weighting (heavier near extremes & close)
  const weights = new Array<number>(steps);
  let weightSum = 0;
  for (let i = 0; i < steps; i += 1) {
    const isKey = i === 0 || i === idxFirst || i === idxSecond || i === lastIdx;
    const w = isKey ? 1.45 : 0.85;
    weights[i] = w;
    weightSum += w;
  }

  const dur = Math.max(1_000, barDurationMs);
  const ticks: ReplayMicroTick[] = [];
  let runningHigh = open;
  let runningLow = open;
  let runningVol = 0;

  for (let i = 0; i < steps; i += 1) {
    const price = prices[i];
    const prevPrice = i > 0 ? prices[i - 1] : open;
    const isLast = i === lastIdx;
    const tickVol = isLast ? Math.max(0, totalVol - runningVol) : (totalVol * weights[i]) / weightSum;
    runningVol = isLast ? totalVol : runningVol + tickVol;

    if (price > runningHigh) runningHigh = price;
    if (price < runningLow) runningLow = price;

    const aggressorSide: 'BUY' | 'SELL' =
      price > prevPrice ? 'BUY' : price < prevPrice ? 'SELL' : isBullish ? 'BUY' : 'SELL';
    const ts = candle.openTimeMs + Math.floor((dur * i) / steps);

    const formingCandle: CanonicalCandle = {
      ...candle,
      open,
      high: isLast ? safeHigh : runningHigh,
      low: isLast ? safeLow : runningLow,
      close: isLast ? close : price,
      volume: runningVol,
      isComplete: isLast ? candle.isComplete : false,
    };

    ticks.push({
      tickIndex: i,
      totalTicks: steps,
      timestampMs: ts,
      price,
      volume: tickVol,
      aggressorSide,
      formingCandle,
    });
  }

  return ticks;
}
