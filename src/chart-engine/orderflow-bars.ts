import type {
  CanonicalCandle,
  FootprintCandle,
  FootprintClusterLevel,
  ProductType,
  RangeBarVariant,
  TimeSalesTradeRecord,
  Timeframe,
} from '../types/market';
import { calculateWilderAtr } from './renko';

export interface DerivedOrderflowBar {
  logicalTimeSec: number;
  sourceTimeMs: number;
  sourceStartMs: number;
  sourceEndMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  tradeCount: number;
  isBullish: boolean;
  /** Point & Figure column metadata */
  pnfBoxSize?: number;
  pnfColumnType?: 'X' | 'O';
  /** Kagi Yang (thick bullish) / Yin (thin bearish) metadata */
  kagiIsYang?: boolean;
  kagiFlipPrice?: number | null;
  kagiPrevClose?: number;
}

export interface OrderflowBarBuildResult {
  bars: DerivedOrderflowBar[];
  threshold: number;
  secondaryThreshold?: number;
  timeMap: Map<number, number>;
}

/** Builds non-time bars from actual executed prints instead of candle-shape estimates. */
export function buildTradeOrderflowBars(
  trades: readonly TimeSalesTradeRecord[],
  mode: 'VOLUME' | 'DELTA' | 'TICK',
  configuredThreshold?: number | null,
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  const validTrades = trades.filter((trade) => Number.isFinite(trade.timestampMs) && trade.timestampMs > 0 &&
    Number.isFinite(trade.price) && trade.price > 0 && Number.isFinite(trade.quantity) && trade.quantity > 0);
  let isSorted = true;
  for (let i = 1; i < validTrades.length; i += 1) {
    if (validTrades[i].timestampMs < validTrades[i - 1].timestampMs) {
      isSorted = false;
      break;
    }
  }
  const sorted = isSorted ? validTrades : validTrades.slice().sort((a, b) => a.timestampMs - b.timestampMs);
  if (sorted.length === 0) return { bars: [], threshold: 0, timeMap };

  const totalVolume = sorted.reduce((sum, trade) => sum + trade.quantity, 0);
  const classified = sorted.filter((trade) => trade.aggressorSide === 'BUY' || trade.aggressorSide === 'SELL');
  const classifiedAbsDelta = classified.reduce((sum, trade) => sum + trade.quantity, 0);
  const autoThreshold = mode === 'VOLUME'
    ? totalVolume / Math.max(1, Math.min(200, sorted.length))
    : mode === 'DELTA'
      ? classifiedAbsDelta / Math.max(1, Math.min(200, sorted.length))
      : Math.max(10, Math.ceil(sorted.length / 200));
  const threshold = configuredThreshold && Number.isFinite(configuredThreshold) && configuredThreshold > 0
    ? mode === 'TICK' ? Math.max(1, Math.round(configuredThreshold)) : configuredThreshold
    : autoThreshold;
  if (!Number.isFinite(threshold) || threshold <= 0 || (mode === 'DELTA' && classified.length === 0)) {
    return { bars: [], threshold: 0, timeMap };
  }

  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;
  let started = false;
  let curOpen = 0;
  let curHigh = -Infinity;
  let curLow = Infinity;
  let curClose = 0;
  let curVolume = 0;
  let curBuy = 0;
  let curSell = 0;
  let curTicks = 0;
  let curDelta = 0;
  let curStartMs = sorted[0].timestampMs;
  let curSourceMs = curStartMs;

  const addPrint = (
    price: number,
    quantity: number,
    side: TimeSalesTradeRecord['aggressorSide'],
    timestampMs: number,
    countTick = true,
  ) => {
    if (!started) {
      curOpen = price;
      curHigh = price;
      curLow = price;
      curStartMs = timestampMs;
      started = true;
    }
    curHigh = Math.max(curHigh, price);
    curLow = Math.min(curLow, price);
    curClose = price;
    curSourceMs = timestampMs;
    curVolume += quantity;
    if (countTick) curTicks += 1;
    if (side === 'BUY') {
      curBuy += quantity;
      curDelta += quantity;
    } else if (side === 'SELL') {
      curSell += quantity;
      curDelta -= quantity;
    }
  };
  const emit = () => {
    const timeSec = nextMonotonicTimeSec(Math.floor(curSourceMs / 1000), lastSec);
    lastSec = timeSec;
    timeMap.set(timeSec, curSourceMs);
    bars.push({
      logicalTimeSec: timeSec,
      sourceTimeMs: curSourceMs,
      sourceStartMs: curStartMs,
      sourceEndMs: curSourceMs,
      open: curOpen,
      high: curHigh,
      low: curLow,
      close: curClose,
      volume: curVolume,
      buyVolume: curBuy,
      sellVolume: curSell,
      delta: curDelta,
      tradeCount: curTicks,
      isBullish: curClose >= curOpen,
    });
    started = false;
    curVolume = 0;
    curBuy = 0;
    curSell = 0;
    curTicks = 0;
    curDelta = 0;
    curHigh = -Infinity;
    curLow = Infinity;
  };

  for (const trade of sorted) {
    if (mode === 'VOLUME') {
      let remaining = trade.quantity;
      let firstSlice = true;
      while (remaining > 1e-12) {
        const portion = Math.min(remaining, Math.max(1e-12, threshold - curVolume));
        addPrint(trade.price, portion, trade.aggressorSide, trade.timestampMs, firstSlice);
        firstSlice = false;
        remaining -= portion;
        if (curVolume >= threshold - 1e-9) emit();
      }
    } else {
      addPrint(trade.price, trade.quantity, trade.aggressorSide, trade.timestampMs);
      const complete = mode === 'TICK'
        ? curTicks >= threshold
        : Math.abs(curDelta) >= threshold;
      if (complete) emit();
    }
  }
  if (started) emit();
  trimBarsToCap(bars, timeMap);
  return { bars, threshold, timeMap };
}

const MAX_DERIVED_ORDERFLOW_BARS = 10_000;
const MAX_SPLITS_PER_CANDLE = 64;

function splitBuySell(volume: number, delta: number): { buyVolume: number; sellVolume: number; delta: number } {
  const safeVol = Number.isFinite(volume) && volume > 0 ? volume : 0;
  if (safeVol <= 0) {
    return { buyVolume: 0, sellVolume: 0, delta: 0 };
  }
  const safeDelta = Number.isFinite(delta) ? Math.max(-safeVol, Math.min(safeVol, delta)) : 0;
  const buyVolume = Math.max(0, Math.min(safeVol, (safeVol + safeDelta) * 0.5));
  const sellVolume = Math.max(0, safeVol - buyVolume);
  return { buyVolume, sellVolume, delta: buyVolume - sellVolume };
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
  const ratio = Math.max(
    -1,
    Math.min(1, ((c.close - c.open) / range) * 0.85 + ((2 * c.close - c.high - c.low) / range) * 0.15),
  );
  return vol * ratio;
}

function estimateCandleTrades(c: CanonicalCandle): number {
  if (typeof c.tradeCount === 'number' && Number.isFinite(c.tradeCount) && c.tradeCount > 0) {
    return Math.max(1, Math.round(c.tradeCount));
  }
  const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
  if (vol > 0) {
    return Math.max(1, Math.round(Math.sqrt(vol) * 4));
  }
  return 1;
}

function nextMonotonicTimeSec(rawSec: number, lastSec: number): number {
  return rawSec > lastSec ? rawSec : lastSec + 1;
}

/**
 * Sample an interpolated price at fraction `t in [0, 1]` along the canonical 3-leg OHLC path:
 * - Bullish candle (`close >= open`): `open -> low -> high -> close`
 * - Bearish candle (`close < open`):  `open -> high -> low -> close`
 */
function sampleCandlePathPrice(c: CanonicalCandle, frac: number): number {
  const f = Math.max(0, Math.min(1, frac));
  const p0 = c.open;
  const p1 = c.close >= c.open ? c.low : c.high;
  const p2 = c.close >= c.open ? c.high : c.low;
  const p3 = c.close;
  if (f <= 0.25) {
    return p0 + (p1 - p0) * (f / 0.25);
  }
  if (f <= 0.75) {
    return p1 + (p2 - p1) * ((f - 0.25) / 0.5);
  }
  return p2 + (p3 - p2) * ((f - 0.75) / 0.25);
}

/** Computes exact slice `{ start, high, low, end }` preserving true candle extrema at `0.25` and `0.75`. */
function sampleCandleSliceRange(c: CanonicalCandle, startFrac: number, endFrac: number): {
  startPrice: number;
  highPrice: number;
  lowPrice: number;
  endPrice: number;
} {
  const s = Math.max(0, Math.min(1, startFrac));
  const e = Math.max(s, Math.min(1, endFrac));
  const startPrice = sampleCandlePathPrice(c, s);
  const endPrice = sampleCandlePathPrice(c, e);
  let highPrice = Math.max(startPrice, endPrice);
  let lowPrice = Math.min(startPrice, endPrice);
  if (s < 0.25 && e > 0.25) {
    const p1 = c.close >= c.open ? c.low : c.high;
    highPrice = Math.max(highPrice, p1);
    lowPrice = Math.min(lowPrice, p1);
  }
  if (s < 0.75 && e > 0.75) {
    const p2 = c.close >= c.open ? c.high : c.low;
    highPrice = Math.max(highPrice, p2);
    lowPrice = Math.min(lowPrice, p2);
  }
  return { startPrice, highPrice, lowPrice, endPrice };
}

function resolveAutoRangeSize(
  candles: readonly CanonicalCandle[],
  pipSize = 0.01,
  alreadyValidated = false,
  atrFactor = 0.28,
): number {
  if (candles.length === 0) return Math.max(pipSize, 1);
  const lastAtr = calculateWilderAtr(candles, 14, { alreadyValidated });
  let raw = lastAtr !== null && Number.isFinite(lastAtr) && lastAtr > 0 ? lastAtr * atrFactor : NaN;
  if (!Number.isFinite(raw) || raw <= 0) {
    let sum = 0;
    for (const c of candles) sum += Math.max(0, c.high - c.low);
    raw = candles.length > 0 ? (sum / candles.length) * (atrFactor * 1.25) : pipSize * 10;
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

function trimBarsToCap(bars: DerivedOrderflowBar[], timeMap: Map<number, number>): void {
  if (bars.length > MAX_DERIVED_ORDERFLOW_BARS) {
    const dropCount = bars.length - MAX_DERIVED_ORDERFLOW_BARS;
    const dropped = bars.splice(0, dropCount);
    for (const d of dropped) {
      timeMap.delete(d.logicalTimeSec);
    }
  }
}

/**
 * Build ATAS Floating Range US / Range X / Range Z Bars:
 * - `range-us`: True floating `high - low >= R`; opens next bar at breakout tick with exact wicks.
 * - `range-x`:  Continuation bar closes on `1x R` move in trend; reversal closes on `1x R` counter-move.
 * - `range-z`:  Continuation `1x R`, reversal requires `reversalMultiplier * R` (default 2x) chop filter!
 */
function buildAtasFloatingRangeBars(
  candles: readonly CanonicalCandle[],
  rangeSize: number,
  variant: 'range-us' | 'range-x' | 'range-z',
  wickless: boolean,
  reversalMultiplier: number,
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  if (candles.length === 0) return { bars: [], threshold: rangeSize, timeMap };

  const revMult = variant === 'range-z' ? Math.max(1.2, Math.min(5, reversalMultiplier || 2.0)) : 1.0;
  const reversalRange = rangeSize * revMult;

  // Pre-bound input candle tail to prevent OOM on ultra-tiny fixed ranges
  let estBars = 0;
  let startIdx = candles.length;
  for (let i = candles.length - 1; i >= 0; i -= 1) {
    const c = candles[i];
    const span = Math.max(0, c.high - c.low);
    const gap = i > 0 ? Math.abs(c.open - candles[i - 1].close) : 0;
    const approx = Math.min(128, Math.max(1, Math.ceil((span * 1.5 + gap) / rangeSize)));
    if (estBars + approx > MAX_DERIVED_ORDERFLOW_BARS && startIdx < candles.length) break;
    estBars += approx;
    startIdx = i;
  }
  const bounded = startIdx > 0 ? candles.slice(startIdx) : candles;

  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;
  const eps = rangeSize * 1e-9;

  let curOpen = bounded[0].open;
  let curHigh = bounded[0].open;
  let curLow = bounded[0].open;
  let curClose = bounded[0].open;
  let curVol = 0;
  let curDelta = 0;
  let curTrades = 0;
  let curStartMs = bounded[0].openTimeMs;
  let curEndMs = bounded[0].openTimeMs;
  let prevDir: 1 | -1 | 0 = 0;

  const emitBar = (
    open: number,
    high: number,
    low: number,
    close: number,
    isBull: boolean,
    startMs: number,
    endMs: number,
    vol: number,
    delta: number,
    trades: number,
  ) => {
    const tSec = nextMonotonicTimeSec(Math.floor(endMs / 1000), lastSec);
    lastSec = tSec;
    timeMap.set(tSec, endMs);
    const outHigh = wickless ? Math.max(open, close) : Math.max(high, open, close);
    const outLow = wickless ? Math.min(open, close) : Math.min(low, open, close);
    const split = splitBuySell(vol, delta);
    bars.push({
      logicalTimeSec: tSec,
      sourceTimeMs: endMs,
      sourceStartMs: startMs,
      sourceEndMs: endMs,
      open,
      high: outHigh,
      low: outLow,
      close,
      volume: vol,
      buyVolume: split.buyVolume,
      sellVolume: split.sellVolume,
      delta: split.delta,
      tradeCount: Math.max(0, Math.round(trades)),
      isBullish: isBull,
    });
  };

  for (let i = 0; i < bounded.length; i += 1) {
    const c = bounded[i];
    const candleVol = Math.max(0, c.volume || 0);
    const candleDelta = estimateCandleDelta(c);
    const candleTrades = estimateCandleTrades(c);
    curEndMs = c.openTimeMs;
    const startBarIdx = bars.length;

    const path =
      c.close >= c.open
        ? [c.open, c.low, c.high, c.close]
        : [c.open, c.high, c.low, c.close];

    for (const target of path) {
      if (!Number.isFinite(target)) continue;
      let guard = 0;
      while (guard < 128) {
        guard += 1;
        curHigh = Math.max(curHigh, target);
        curLow = Math.min(curLow, target);
        curClose = target;

        if (variant === 'range-us') {
          if (curHigh - curLow >= rangeSize - eps) {
            const brokeUp = target >= curLow + rangeSize - eps && target >= curOpen;
            const closePrice = brokeUp ? curLow + rangeSize : curHigh - rangeSize;
            const barHigh = Math.max(curHigh, closePrice);
            const barLow = Math.min(curLow, closePrice);
            emitBar(
              curOpen,
              brokeUp ? closePrice : barHigh,
              brokeUp ? barLow : closePrice,
              closePrice,
              closePrice >= curOpen,
              curStartMs,
              curEndMs,
              0,
              0,
              0,
            );
            prevDir = closePrice >= curOpen ? 1 : -1;
            curOpen = closePrice;
            curHigh = closePrice;
            curLow = closePrice;
            curClose = closePrice;
            curStartMs = curEndMs;
            if (Math.abs(target - closePrice) > eps) continue;
          }
          break;
        }

        // Range X (1x cont / 1x rev) and Range Z (1x cont / revMult * R rev)
        // Measure continuation & reversal strictly relative to `curOpen` so a chop pullback inside
        // `(rangeSize, reversalRange)` can NEVER emit an inverted-polarity bar with `close < curOpen`!
        const upNeed = prevDir === -1 ? reversalRange : rangeSize;
        const downNeed = prevDir === 1 ? reversalRange : rangeSize;

        if (target >= curOpen + upNeed - eps) {
          const closePrice = curOpen + upNeed;
          emitBar(curOpen, Math.max(curOpen, closePrice), curLow, closePrice, true, curStartMs, curEndMs, 0, 0, 0);
          prevDir = 1;
          curOpen = closePrice;
          curHigh = closePrice;
          curLow = closePrice;
          curClose = closePrice;
          curStartMs = curEndMs;
          if (target > closePrice + eps) continue;
          break;
        }
        if (target <= curOpen - downNeed + eps) {
          const closePrice = curOpen - downNeed;
          emitBar(curOpen, curHigh, Math.min(curOpen, closePrice), closePrice, false, curStartMs, curEndMs, 0, 0, 0);
          prevDir = -1;
          curOpen = closePrice;
          curHigh = closePrice;
          curLow = closePrice;
          curClose = closePrice;
          curStartMs = curEndMs;
          if (target < closePrice - eps) continue;
          break;
        }
        break;
      }

      if (guard >= 128) {
        curOpen = target;
        curHigh = target;
        curLow = target;
        curClose = target;
      }
    }

    const emitted = bars.length - startBarIdx;
    if (emitted === 0) {
      curVol += candleVol;
      curDelta += candleDelta;
      curTrades += candleTrades;
    } else if (emitted === 1) {
      const totalV = curVol + candleVol;
      const totalD = curDelta + candleDelta;
      const split = splitBuySell(totalV, totalD);
      bars[startBarIdx].volume = totalV;
      bars[startBarIdx].buyVolume = split.buyVolume;
      bars[startBarIdx].sellVolume = split.sellVolume;
      bars[startBarIdx].delta = split.delta;
      bars[startBarIdx].tradeCount = Math.max(1, Math.round(curTrades + candleTrades));
      curVol = 0;
      curDelta = 0;
      curTrades = 0;
    } else {
      const perV = candleVol / emitted;
      const perD = candleDelta / emitted;
      const perT = candleTrades / emitted;
      for (let k = startBarIdx; k < bars.length; k += 1) {
        const v = perV + (k === startBarIdx ? curVol : 0);
        const d = perD + (k === startBarIdx ? curDelta : 0);
        const split = splitBuySell(v, d);
        bars[k].volume = v;
        bars[k].buyVolume = split.buyVolume;
        bars[k].sellVolume = split.sellVolume;
        bars[k].delta = split.delta;
        bars[k].tradeCount = Math.max(1, Math.round(perT + (k === startBarIdx ? curTrades : 0)));
      }
      curVol = 0;
      curDelta = 0;
      curTrades = 0;
    }

    if (bars.length > MAX_DERIVED_ORDERFLOW_BARS + 2_000) {
      trimBarsToCap(bars, timeMap);
    }
  }

  // Emit live forming trailing bar anchored to the real latest close
  const lastCandle = bounded[bounded.length - 1];
  if (bars.length === 0 || Math.abs(curClose - curOpen) > eps || curVol > 0 || curHigh > curLow + eps) {
    emitBar(
      curOpen,
      Math.max(curHigh, lastCandle.close),
      Math.min(curLow, lastCandle.close),
      lastCandle.close,
      lastCandle.close >= curOpen,
      curStartMs,
      lastCandle.openTimeMs,
      curVol,
      curDelta,
      curTrades,
    );
  }

  trimBarsToCap(bars, timeMap);
  return { bars, threshold: rangeSize, secondaryThreshold: reversalRange, timeMap };
}

/**
 * Build ATAS Range XV (Range + Volume Hybrid) Bars:
 * A bar closes only when BOTH:
 *  1) Price span `(high - low) >= rangeSize` (X)
 *  2) Accumulated volume `>= minVolume` (V)
 * Prevents noisy low-liquidity ghost bars while preserving 100% OHLC & volume conservation.
 */
function buildRangeXVBars(
  candles: readonly CanonicalCandle[],
  rangeSize: number,
  configuredMinVolume?: number | null,
  wickless = false,
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  if (candles.length === 0) return { bars: [], threshold: rangeSize, timeMap };

  const positiveVols = candles.map((c) => (Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0));
  const hasRealVolume = positiveVols.some((v) => v > 0);
  const minVolume =
    configuredMinVolume && Number.isFinite(configuredMinVolume) && configuredMinVolume > 0
      ? configuredMinVolume
      : hasRealVolume
        ? resolveMedianThreshold(positiveVols, 0.85, 1)
        : 0;

  const eps = rangeSize * 1e-9;
  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;

  let started = false;
  let curOpen = candles[0].open;
  let curHigh = candles[0].open;
  let curLow = candles[0].open;
  let curClose = candles[0].open;
  let curVol = 0;
  let curDelta = 0;
  let curTrades = 0;
  let curStartMs = candles[0].openTimeMs;
  let curEndMs = candles[0].openTimeMs;

  const pushBar = (
    open: number,
    high: number,
    low: number,
    close: number,
    startMs: number,
    endMs: number,
    vol: number,
    delta: number,
    trades: number,
  ) => {
    const tSec = nextMonotonicTimeSec(Math.floor(endMs / 1000), lastSec);
    lastSec = tSec;
    timeMap.set(tSec, endMs);
    const outHigh = wickless ? Math.max(open, close) : Math.max(high, open, close);
    const outLow = wickless ? Math.min(open, close) : Math.min(low, open, close);
    const split = splitBuySell(vol, delta);
    bars.push({
      logicalTimeSec: tSec,
      sourceTimeMs: endMs,
      sourceStartMs: startMs,
      sourceEndMs: endMs,
      open,
      high: outHigh,
      low: outLow,
      close,
      volume: vol,
      buyVolume: split.buyVolume,
      sellVolume: split.sellVolume,
      delta: split.delta,
      tradeCount: Math.max(1, Math.round(trades)),
      isBullish: close >= open,
    });
  };

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const cVol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    const cDelta = estimateCandleDelta(c);
    const cTrades = estimateCandleTrades(c);
    if (!started) {
      curOpen = bars.length > 0 ? curOpen : c.open;
      curHigh = Math.max(curOpen, c.high);
      curLow = Math.min(curOpen, c.low);
      curStartMs = c.openTimeMs;
      started = true;
    } else {
      curHigh = Math.max(curHigh, c.high);
      curLow = Math.min(curLow, c.low);
    }
    curClose = c.close;
    curVol += cVol;
    curDelta += cDelta;
    curTrades += cTrades;
    curEndMs = c.openTimeMs;

    const rangeMet = curHigh - curLow >= rangeSize - eps;
    const volMet = minVolume <= 0 || curVol >= minVolume - 1e-9;

    if (rangeMet && volMet) {
      pushBar(curOpen, curHigh, curLow, curClose, curStartMs, curEndMs, curVol, curDelta, curTrades);
      curOpen = curClose;
      curHigh = curClose;
      curLow = curClose;
      curVol = 0;
      curDelta = 0;
      curTrades = 0;
      curStartMs = curEndMs;
      started = false;
    }

    if (bars.length > MAX_DERIVED_ORDERFLOW_BARS + 2_000) {
      trimBarsToCap(bars, timeMap);
    }
  }

  const last = candles[candles.length - 1];
  if (bars.length === 0 || started) {
    pushBar(
      curOpen,
      Math.max(curHigh, last.close),
      Math.min(curLow, last.close),
      last.close,
      curStartMs,
      last.openTimeMs,
      curVol,
      curDelta,
      curTrades,
    );
  }

  trimBarsToCap(bars, timeMap);
  return { bars, threshold: rangeSize, secondaryThreshold: minVolume > 0 ? minVolume : undefined, timeMap };
}

/**
 * Build Range Bars supporting 5 institutional ATAS styles:
 * - `'grid'` (default): GoCharting 1x fixed-grid bricks (backward-compatible)
 * - `'range-us'`: ATAS Classic / US floating Range Bars (`high - low >= R`)
 * - `'range-x'`:  ATAS Range X (directional trend/reversal structure)
 * - `'range-z'`:  ATAS Range Z (asymmetric `1x R` continuation / `2x R` reversal chop filter)
 * - `'range-xv'`: ATAS Range XV (hybrid Range X + Minimum Volume liquidity filter)
 */
export function buildRangeBars(
  candles: readonly CanonicalCandle[],
  configuredRangeSize?: number | null,
  pipSize = 0.01,
  wickless = true,
  alreadyValidated = false,
  variant: RangeBarVariant = 'grid',
  reversalMultiplier = 2.0,
  configuredMinVolume?: number | null,
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  if (candles.length === 0) {
    return { bars: [], threshold: 0, timeMap };
  }
  const rangeSize =
    configuredRangeSize && Number.isFinite(configuredRangeSize) && configuredRangeSize > 0
      ? configuredRangeSize
      : resolveAutoRangeSize(candles, pipSize, alreadyValidated);

  if (variant === 'range-xv') {
    return buildRangeXVBars(candles, rangeSize, configuredMinVolume, wickless);
  }
  if (variant === 'range-us' || variant === 'range-x' || variant === 'range-z') {
    return buildAtasFloatingRangeBars(candles, rangeSize, variant, wickless, reversalMultiplier);
  }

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

  const anchor = Math.round(boundedCandles[0].open / rangeSize) * rangeSize || boundedCandles[0].open;
  let bandLow = anchor;
  let bandHigh = anchor;
  let lastDir: 1 | -1 | 0 = 0;
  let curVol = 0;
  let curDelta = 0;
  let curTrades = 0;
  let formingHigh = anchor;
  let formingLow = anchor;
  let curStartMs = boundedCandles[0].openTimeMs;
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
    trades = curTrades,
  ) => {
    const tSec = nextMonotonicTimeSec(Math.floor(srcMs / 1000), lastSec);
    lastSec = tSec;
    timeMap.set(tSec, srcMs);
    const outOpen = wickless ? (isBull ? lowVal : highVal) : openVal;
    const outClose = closeVal;
    const outHigh = wickless ? Math.max(outOpen, outClose) : Math.max(highVal, formingHigh, outOpen, outClose);
    const outLow = wickless ? Math.min(outOpen, outClose) : Math.min(lowVal, formingLow, outOpen, outClose);
    const split = splitBuySell(vol, delta);
    bars.push({
      logicalTimeSec: tSec,
      sourceTimeMs: srcMs,
      sourceStartMs: curStartMs,
      sourceEndMs: srcMs,
      open: outOpen,
      high: outHigh,
      low: outLow,
      close: outClose,
      volume: vol,
      buyVolume: split.buyVolume,
      sellVolume: split.sellVolume,
      delta: split.delta,
      tradeCount: Math.max(0, Math.round(trades)),
      isBullish: isBull,
    });
    curStartMs = srcMs;
    formingHigh = outClose;
    formingLow = outClose;
  };

  for (let i = 0; i < boundedCandles.length; i++) {
    const c = boundedCandles[i];
    curSourceMs = c.openTimeMs;
    const candleVol = Math.max(0, c.volume || 0);
    const candleDelta = estimateCandleDelta(c);
    const candleTrades = estimateCandleTrades(c);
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
            emitBrick(bandHigh, nextHigh, nextHigh, bandHigh, true, curSourceMs, 0, 0, 0);
            bandLow = bandHigh;
            bandHigh = nextHigh;
            lastDir = 1;
            continue;
          }
          if (target <= bandLow - rangeSize + eps) {
            const nextLow = bandLow - rangeSize;
            emitBrick(bandLow, nextLow, bandLow, nextLow, false, curSourceMs, 0, 0, 0);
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
            emitBrick(bandHigh, nextHigh, nextHigh, bandHigh, true, curSourceMs, 0, 0, 0);
            bandLow = bandHigh;
            bandHigh = nextHigh;
            continue;
          }
          if (target <= bandLow + eps) {
            emitBrick(bandHigh, bandLow, bandHigh, bandLow, false, curSourceMs, 0, 0, 0);
            lastDir = -1;
            continue;
          }
          break;
        }

        if (target <= bandLow - rangeSize + eps) {
          const nextLow = bandLow - rangeSize;
          emitBrick(bandLow, nextLow, bandLow, nextLow, false, curSourceMs, 0, 0, 0);
          bandHigh = bandLow;
          bandLow = nextLow;
          continue;
        }
        if (target >= bandHigh - eps) {
          emitBrick(bandLow, bandHigh, bandHigh, bandLow, true, curSourceMs, 0, 0, 0);
          lastDir = 1;
          continue;
        }
        break;
      }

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
      curTrades += candleTrades;
    } else if (emittedCount === 1) {
      const totalV = curVol + candleVol;
      const totalD = curDelta + candleDelta;
      const split = splitBuySell(totalV, totalD);
      bars[startBarIdx].volume = totalV;
      bars[startBarIdx].buyVolume = split.buyVolume;
      bars[startBarIdx].sellVolume = split.sellVolume;
      bars[startBarIdx].delta = split.delta;
      bars[startBarIdx].tradeCount = Math.max(1, Math.round(curTrades + candleTrades));
      curVol = 0;
      curDelta = 0;
      curTrades = 0;
    } else {
      const perBrickVol = candleVol / emittedCount;
      const perBrickDelta = candleDelta / emittedCount;
      const perBrickTrades = candleTrades / emittedCount;
      for (let bIdx = startBarIdx; bIdx < bars.length; bIdx++) {
        const v = perBrickVol + (bIdx === startBarIdx ? curVol : 0);
        const d = perBrickDelta + (bIdx === startBarIdx ? curDelta : 0);
        const split = splitBuySell(v, d);
        bars[bIdx].volume = v;
        bars[bIdx].buyVolume = split.buyVolume;
        bars[bIdx].sellVolume = split.sellVolume;
        bars[bIdx].delta = split.delta;
        bars[bIdx].tradeCount = Math.max(1, Math.round(perBrickTrades + (bIdx === startBarIdx ? curTrades : 0)));
      }
      curVol = 0;
      curDelta = 0;
      curTrades = 0;
    }

    if (bars.length > MAX_DERIVED_ORDERFLOW_BARS + 2_000) {
      trimBarsToCap(bars, timeMap);
    }
  }

  // Emit trailing forming brick anchored cleanly at the active close
  const finalClose = boundedCandles[boundedCandles.length - 1].close;
  if (bars.length === 0) {
    const isBull = finalClose >= boundedCandles[0].open;
    const fOpen = boundedCandles[0].open;
    emitBrick(fOpen, finalClose, Math.max(fOpen, finalClose), Math.min(fOpen, finalClose), isBull, curSourceMs);
  } else if (lastDir === 1 && finalClose > bandHigh + eps) {
    emitBrick(bandHigh, finalClose, finalClose, bandHigh, true, curSourceMs);
  } else if (lastDir === 1 && finalClose < bandHigh - eps) {
    emitBrick(bandHigh, finalClose, bandHigh, finalClose, false, curSourceMs);
  } else if (lastDir === -1 && finalClose < bandLow - eps) {
    emitBrick(bandLow, finalClose, bandLow, finalClose, false, curSourceMs);
  } else if (lastDir === -1 && finalClose > bandLow + eps) {
    emitBrick(bandLow, finalClose, finalClose, bandLow, true, curSourceMs);
  } else if (curVol > 0 && bars.length > 0) {
    const tip = bars[bars.length - 1];
    const totalV = tip.volume + curVol;
    const totalD = tip.delta + curDelta;
    const split = splitBuySell(totalV, totalD);
    tip.volume = totalV;
    tip.buyVolume = split.buyVolume;
    tip.sellVolume = split.sellVolume;
    tip.delta = split.delta;
    tip.tradeCount += Math.round(curTrades);
    if (!wickless) {
      tip.high = Math.max(tip.high, formingHigh);
      tip.low = Math.min(tip.low, formingLow);
    }
  }

  trimBarsToCap(bars, timeMap);
  return { bars, threshold: rangeSize, timeMap };
}

/**
 * Build ATAS Signature Reversal Bars:
 * - Extends continuously in the active trend direction while price makes new extremes.
 * - Closes and opens a new opposing bar ONLY when:
 *   1. The bar's total move has reached `minTrendMove`, AND
 *   2. Price retraces from the bar's extreme by `>= reversalSize`.
 */
export function buildReversalBars(
  candles: readonly CanonicalCandle[],
  configuredMinMove?: number | null,
  configuredReversalSize?: number | null,
  pipSize = 0.01,
  alreadyValidated = false,
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  if (candles.length === 0) {
    return { bars: [], threshold: 0, secondaryThreshold: 0, timeMap };
  }

  const minMove =
    configuredMinMove && Number.isFinite(configuredMinMove) && configuredMinMove > 0
      ? configuredMinMove
      : resolveAutoRangeSize(candles, pipSize, alreadyValidated, 0.55);
  const rawRev =
    configuredReversalSize && Number.isFinite(configuredReversalSize) && configuredReversalSize > 0
      ? configuredReversalSize
      : resolveAutoRangeSize(candles, pipSize, alreadyValidated, 0.3);
  const reversalSize = Math.min(minMove, Math.max(pipSize || 1e-6, rawRev));
  const eps = reversalSize * 1e-9;

  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;

  let curOpen = candles[0].open;
  let curHigh = candles[0].open;
  let curLow = candles[0].open;
  let trendDir: 1 | -1 | 0 = 0;
  let curVol = 0;
  let curDelta = 0;
  let curTrades = 0;
  let curStartMs = candles[0].openTimeMs;
  let curEndMs = candles[0].openTimeMs;

  const emitBar = (
    open: number,
    high: number,
    low: number,
    close: number,
    isBull: boolean,
    startMs: number,
    endMs: number,
    vol: number,
    delta: number,
    trades: number,
  ) => {
    const tSec = nextMonotonicTimeSec(Math.floor(endMs / 1000), lastSec);
    lastSec = tSec;
    timeMap.set(tSec, endMs);
    const split = splitBuySell(vol, delta);
    bars.push({
      logicalTimeSec: tSec,
      sourceTimeMs: endMs,
      sourceStartMs: startMs,
      sourceEndMs: endMs,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: vol,
      buyVolume: split.buyVolume,
      sellVolume: split.sellVolume,
      delta: split.delta,
      tradeCount: Math.max(0, Math.round(trades)),
      isBullish: isBull,
    });
  };

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const candleVol = Math.max(0, c.volume || 0);
    const candleDelta = estimateCandleDelta(c);
    const candleTrades = estimateCandleTrades(c);
    curEndMs = c.openTimeMs;
    const startBarIdx = bars.length;

    const path =
      c.close >= c.open
        ? [c.open, c.low, c.high, c.close]
        : [c.open, c.high, c.low, c.close];

    for (const target of path) {
      if (!Number.isFinite(target)) continue;
      let guard = 0;
      while (guard < 64) {
        guard += 1;
        // Snapshot extremes BEFORE mutating with `target` so a reversal trigger NEVER pollutes the closed bar's wick!
        const prevHigh = curHigh;
        const prevLow = curLow;

        // 1. Check reversal trigger against prior established trend first
        if (trendDir === 1 && prevHigh - curOpen >= minMove - eps && prevHigh - target >= reversalSize - eps) {
          const triggerPrice = prevHigh - reversalSize;
          emitBar(
            curOpen,
            prevHigh,
            Math.min(prevLow, triggerPrice),
            triggerPrice,
            triggerPrice >= curOpen,
            curStartMs,
            curEndMs,
            0,
            0,
            0,
          );
          curOpen = triggerPrice;
          curHigh = triggerPrice;
          curLow = triggerPrice;
          curStartMs = curEndMs;
          // Reset trendDir = 0 so straight-line continuation requires real `minMove` before reversing again
          trendDir = 0;
          if (target < triggerPrice - eps) continue;
          break;
        }

        if (trendDir === -1 && curOpen - prevLow >= minMove - eps && target - prevLow >= reversalSize - eps) {
          const triggerPrice = prevLow + reversalSize;
          emitBar(
            curOpen,
            Math.max(prevHigh, triggerPrice),
            prevLow,
            triggerPrice,
            triggerPrice >= curOpen,
            curStartMs,
            curEndMs,
            0,
            0,
            0,
          );
          curOpen = triggerPrice;
          curHigh = triggerPrice;
          curLow = triggerPrice;
          curStartMs = curEndMs;
          trendDir = 0;
          if (target > triggerPrice + eps) continue;
          break;
        }

        // 2. Extend active bar extremes & establish trend once price extends by `minMove` from `curOpen`
        curHigh = Math.max(curHigh, target);
        curLow = Math.min(curLow, target);

        if (trendDir === 0) {
          if (curHigh - curOpen >= minMove - eps) {
            trendDir = 1;
          } else if (curOpen - curLow >= minMove - eps) {
            trendDir = -1;
          }
        }
        break;
      }
    }

    const emitted = bars.length - startBarIdx;
    if (emitted === 0) {
      curVol += candleVol;
      curDelta += candleDelta;
      curTrades += candleTrades;
    } else if (emitted === 1) {
      const totalV = curVol + candleVol;
      const totalD = curDelta + candleDelta;
      const split = splitBuySell(totalV, totalD);
      bars[startBarIdx].volume = totalV;
      bars[startBarIdx].buyVolume = split.buyVolume;
      bars[startBarIdx].sellVolume = split.sellVolume;
      bars[startBarIdx].delta = split.delta;
      bars[startBarIdx].tradeCount = Math.max(1, Math.round(curTrades + candleTrades));
      curVol = 0;
      curDelta = 0;
      curTrades = 0;
    } else {
      const perV = candleVol / emitted;
      const perD = candleDelta / emitted;
      const perT = candleTrades / emitted;
      for (let k = startBarIdx; k < bars.length; k += 1) {
        const v = perV + (k === startBarIdx ? curVol : 0);
        const d = perD + (k === startBarIdx ? curDelta : 0);
        const split = splitBuySell(v, d);
        bars[k].volume = v;
        bars[k].buyVolume = split.buyVolume;
        bars[k].sellVolume = split.sellVolume;
        bars[k].delta = split.delta;
        bars[k].tradeCount = Math.max(1, Math.round(perT + (k === startBarIdx ? curTrades : 0)));
      }
      curVol = 0;
      curDelta = 0;
      curTrades = 0;
    }

    if (bars.length > MAX_DERIVED_ORDERFLOW_BARS + 2_000) {
      trimBarsToCap(bars, timeMap);
    }
  }

  // Emit live forming reversal bar
  const finalClose = candles[candles.length - 1].close;
  emitBar(
    curOpen,
    Math.max(curHigh, finalClose),
    Math.min(curLow, finalClose),
    finalClose,
    finalClose >= curOpen,
    curStartMs,
    candles[candles.length - 1].openTimeMs,
    curVol,
    curDelta,
    curTrades,
  );

  trimBarsToCap(bars, timeMap);
  return { bars, threshold: minMove, secondaryThreshold: reversalSize, timeMap };
}

/**
 * Build Volume Bars with ATAS-grade sub-candle carryover splitting:
 * - Closes a bar exactly when accumulated volume reaches `volumeThreshold`.
 * - If a high-volume source candle exceeds the threshold, splits it smoothly along the OHLC path
 *   with 100% volume conservation instead of creating a 5x oversized bar.
 */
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
  let curTrades = 0;
  let started = false;
  let curStartMs = candles[0].openTimeMs;
  let curSourceMs = candles[0].openTimeMs;

  const emit = (srcMs: number, vol: number, delta: number, trades: number) => {
    const tSec = nextMonotonicTimeSec(Math.floor(srcMs / 1000), lastSec);
    lastSec = tSec;
    timeMap.set(tSec, srcMs);
    const split = splitBuySell(vol, delta);
    bars.push({
      logicalTimeSec: tSec,
      sourceTimeMs: srcMs,
      sourceStartMs: curStartMs,
      sourceEndMs: srcMs,
      open: curOpen,
      high: Math.max(curHigh, curOpen, curClose),
      low: Math.min(curLow, curOpen, curClose),
      close: curClose,
      volume: vol,
      buyVolume: split.buyVolume,
      sellVolume: split.sellVolume,
      delta: split.delta,
      tradeCount: Math.max(0, Math.round(trades)),
      isBullish: curClose >= curOpen,
    });
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    let remVol = Math.max(0, c.volume || 0);
    let remDelta = estimateCandleDelta(c);
    let remTrades = estimateCandleTrades(c);
    curSourceMs = c.openTimeMs;

    // Fast path when candle doesn't exceed remaining quota (or has 0 volume)
    if (remVol <= 0 || curVol + remVol <= threshold) {
      if (!started) {
        curOpen = c.open;
        curHigh = c.high;
        curLow = c.low;
        curStartMs = c.openTimeMs;
        started = true;
      } else {
        curHigh = Math.max(curHigh, c.high);
        curLow = Math.min(curLow, c.low);
      }
      curClose = c.close;
      curVol += remVol;
      curDelta += remDelta;
      curTrades += remTrades;

      if (curVol >= threshold) {
        emit(curSourceMs, curVol, curDelta, curTrades);
        curVol = 0;
        curDelta = 0;
        curTrades = 0;
        started = false;
      }
    } else {
      // Sub-candle carryover split along the candle's OHLC path (100% volume conserved)
      const totalCandleVol = remVol;
      let consumedFrac = 0;
      let splits = 0;
      while (remVol > 1e-12 && splits < MAX_SPLITS_PER_CANDLE) {
        const needed = Math.max(1e-12, threshold - curVol);
        const takeVol = splits === MAX_SPLITS_PER_CANDLE - 1 ? remVol : Math.min(remVol, needed);
        const sliceFrac = takeVol / totalCandleVol;
        const sliceStart = consumedFrac;
        consumedFrac = Math.min(1, consumedFrac + sliceFrac);
        const { startPrice, highPrice, lowPrice, endPrice } = sampleCandleSliceRange(c, sliceStart, consumedFrac);

        const takeDelta = remVol > 0 ? remDelta * (takeVol / remVol) : 0;
        const takeTrades = remVol > 0 ? remTrades * (takeVol / remVol) : 0;

        if (!started) {
          curOpen = startPrice;
          curHigh = highPrice;
          curLow = lowPrice;
          curStartMs = c.openTimeMs;
          started = true;
        } else {
          curHigh = Math.max(curHigh, highPrice);
          curLow = Math.min(curLow, lowPrice);
        }
        curClose = endPrice;
        curVol += takeVol;
        curDelta += takeDelta;
        curTrades += takeTrades;
        remVol = Math.max(0, remVol - takeVol);
        remDelta -= takeDelta;
        remTrades = Math.max(0, remTrades - takeTrades);
        splits += 1;

        if (curVol >= threshold - 1e-9) {
          emit(curSourceMs, curVol, curDelta, curTrades);
          curVol = 0;
          curDelta = 0;
          curTrades = 0;
          started = false;
        }
      }
    }

    if (bars.length > MAX_DERIVED_ORDERFLOW_BARS + 2_000) {
      trimBarsToCap(bars, timeMap);
    }
  }

  if (started || bars.length === 0) {
    emit(curSourceMs, curVol, curDelta, curTrades);
  }

  trimBarsToCap(bars, timeMap);
  return { bars, threshold, timeMap };
}

/**
 * Build Delta Bars with ATAS-grade sub-candle carryover splitting:
 * - Closes a bar as soon as cumulative `|Net Delta|` reaches `deltaThreshold`.
 * - Splits high-delta candles proportionally along their OHLC path so delta bars never overshoot 5x.
 */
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
      : resolveMedianThreshold(absDeltaSample, 2.0, 25);

  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;

  let curOpen = candles[0].open;
  let curHigh = candles[0].high;
  let curLow = candles[0].low;
  let curClose = candles[0].close;
  let curVol = 0;
  let curDelta = 0;
  let curTrades = 0;
  let curStartMs = candles[0].openTimeMs;
  let curSourceMs = candles[0].openTimeMs;
  let started = false;

  const emit = (srcMs: number, vol: number, delta: number, trades: number) => {
    const tSec = nextMonotonicTimeSec(Math.floor(srcMs / 1000), lastSec);
    lastSec = tSec;
    timeMap.set(tSec, srcMs);
    const split = splitBuySell(vol, delta);
    bars.push({
      logicalTimeSec: tSec,
      sourceTimeMs: srcMs,
      sourceStartMs: curStartMs,
      sourceEndMs: srcMs,
      open: curOpen,
      high: Math.max(curHigh, curOpen, curClose),
      low: Math.min(curLow, curOpen, curClose),
      close: curClose,
      volume: vol,
      buyVolume: split.buyVolume,
      sellVolume: split.sellVolume,
      delta: split.delta,
      tradeCount: Math.max(0, Math.round(trades)),
      isBullish: split.delta >= 0,
    });
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    let remVol = Math.max(0, c.volume || 0);
    let remDelta = deltas[i];
    let remTrades = estimateCandleTrades(c);
    curSourceMs = c.openTimeMs;

    const absRemDelta = Math.abs(remDelta);
    if (absRemDelta <= 1e-12 || Math.abs(curDelta + remDelta) <= threshold) {
      if (!started) {
        curOpen = c.open;
        curHigh = c.high;
        curLow = c.low;
        curStartMs = c.openTimeMs;
        started = true;
      } else {
        curHigh = Math.max(curHigh, c.high);
        curLow = Math.min(curLow, c.low);
      }
      curClose = c.close;
      curVol += remVol;
      curDelta += remDelta;
      curTrades += remTrades;

      if (Math.abs(curDelta) >= threshold) {
        emit(curSourceMs, curVol, curDelta, curTrades);
        curVol = 0;
        curDelta = 0;
        curTrades = 0;
        started = false;
      }
    } else {
      // Sub-candle carryover split when a strong impulse candle exceeds threshold
      const totalAbsD = absRemDelta;
      const sign = remDelta >= 0 ? 1 : -1;
      let consumedFrac = 0;
      let splits = 0;
      while (Math.abs(remDelta) > 1e-12 && splits < MAX_SPLITS_PER_CANDLE) {
        // Distance to hit +threshold (if sign > 0) or -threshold (if sign < 0)
        const targetAbsNeed = Math.max(1e-12, threshold - curDelta * sign);
        const takeAbsD =
          splits === MAX_SPLITS_PER_CANDLE - 1 ? Math.abs(remDelta) : Math.min(Math.abs(remDelta), targetAbsNeed);
        const takeDelta = takeAbsD * sign;
        const share = Math.abs(remDelta) > 0 ? takeAbsD / Math.abs(remDelta) : 1;
        const takeVol = remVol * share;
        const takeTrades = remTrades * share;

        const sliceFrac = takeAbsD / totalAbsD;
        const sliceStart = consumedFrac;
        consumedFrac = Math.min(1, consumedFrac + sliceFrac);
        const { startPrice, highPrice, lowPrice, endPrice } = sampleCandleSliceRange(c, sliceStart, consumedFrac);

        if (!started) {
          curOpen = startPrice;
          curHigh = highPrice;
          curLow = lowPrice;
          curStartMs = c.openTimeMs;
          started = true;
        } else {
          curHigh = Math.max(curHigh, highPrice);
          curLow = Math.min(curLow, lowPrice);
        }
        curClose = endPrice;
        curVol += takeVol;
        curDelta += takeDelta;
        curTrades += takeTrades;
        remVol = Math.max(0, remVol - takeVol);
        remDelta -= takeDelta;
        remTrades = Math.max(0, remTrades - takeTrades);
        splits += 1;

        if (Math.abs(curDelta) >= threshold - 1e-9) {
          emit(curSourceMs, curVol, curDelta, curTrades);
          curVol = 0;
          curDelta = 0;
          curTrades = 0;
          started = false;
        }
      }
    }

    if (bars.length > MAX_DERIVED_ORDERFLOW_BARS + 2_000) {
      trimBarsToCap(bars, timeMap);
    }
  }

  if (started || bars.length === 0) {
    emit(curSourceMs, curVol, curDelta, curTrades);
  }

  trimBarsToCap(bars, timeMap);
  return { bars, threshold, timeMap };
}

/**
 * Build ATAS Tick Bars where each bar completes after accumulating `tickThreshold` trades/ticks,
 * with sub-candle carryover splitting for high-activity candles.
 */
export function buildTickBars(
  candles: readonly CanonicalCandle[],
  configuredTickThreshold?: number | null,
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  if (candles.length === 0) {
    return { bars: [], threshold: 0, timeMap };
  }
  const tradeCounts = candles.map(estimateCandleTrades);
  const completedCounts: number[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    if (candles[i].isComplete !== false) completedCounts.push(tradeCounts[i]);
  }
  const sample = completedCounts.length >= 5 ? completedCounts : tradeCounts;
  const threshold =
    configuredTickThreshold && Number.isFinite(configuredTickThreshold) && configuredTickThreshold >= 1
      ? Math.max(1, Math.round(configuredTickThreshold))
      : Math.max(10, Math.round(resolveMedianThreshold(sample, 2.0, 100)));

  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;

  let curOpen = candles[0].open;
  let curHigh = candles[0].high;
  let curLow = candles[0].low;
  let curClose = candles[0].close;
  let curVol = 0;
  let curDelta = 0;
  let curTrades = 0;
  let curStartMs = candles[0].openTimeMs;
  let curSourceMs = candles[0].openTimeMs;
  let started = false;

  const emit = (srcMs: number, vol: number, delta: number, trades: number) => {
    const tSec = nextMonotonicTimeSec(Math.floor(srcMs / 1000), lastSec);
    lastSec = tSec;
    timeMap.set(tSec, srcMs);
    const split = splitBuySell(vol, delta);
    bars.push({
      logicalTimeSec: tSec,
      sourceTimeMs: srcMs,
      sourceStartMs: curStartMs,
      sourceEndMs: srcMs,
      open: curOpen,
      high: Math.max(curHigh, curOpen, curClose),
      low: Math.min(curLow, curOpen, curClose),
      close: curClose,
      volume: vol,
      buyVolume: split.buyVolume,
      sellVolume: split.sellVolume,
      delta: split.delta,
      tradeCount: Math.max(1, Math.round(trades)),
      isBullish: curClose >= curOpen,
    });
  };

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    let remTrades = tradeCounts[i];
    let remVol = Math.max(0, c.volume || 0);
    let remDelta = estimateCandleDelta(c);
    curSourceMs = c.openTimeMs;

    if (curTrades + remTrades <= threshold) {
      if (!started) {
        curOpen = c.open;
        curHigh = c.high;
        curLow = c.low;
        curStartMs = c.openTimeMs;
        started = true;
      } else {
        curHigh = Math.max(curHigh, c.high);
        curLow = Math.min(curLow, c.low);
      }
      curClose = c.close;
      curVol += remVol;
      curDelta += remDelta;
      curTrades += remTrades;
      if (curTrades >= threshold) {
        emit(curSourceMs, curVol, curDelta, curTrades);
        curVol = 0;
        curDelta = 0;
        curTrades = 0;
        started = false;
      }
    } else {
      const totalTrades = remTrades;
      let consumedFrac = 0;
      let splits = 0;
      while (remTrades > 1e-6 && splits < MAX_SPLITS_PER_CANDLE) {
        const needed = Math.max(1, threshold - curTrades);
        const takeTrades = splits === MAX_SPLITS_PER_CANDLE - 1 ? remTrades : Math.min(remTrades, needed);
        const share = remTrades > 0 ? takeTrades / remTrades : 1;
        const takeVol = remVol * share;
        const takeDelta = remDelta * share;

        const sliceFrac = takeTrades / totalTrades;
        const sliceStart = consumedFrac;
        consumedFrac = Math.min(1, consumedFrac + sliceFrac);
        const { startPrice, highPrice, lowPrice, endPrice } = sampleCandleSliceRange(c, sliceStart, consumedFrac);

        if (!started) {
          curOpen = startPrice;
          curHigh = highPrice;
          curLow = lowPrice;
          curStartMs = c.openTimeMs;
          started = true;
        } else {
          curHigh = Math.max(curHigh, highPrice);
          curLow = Math.min(curLow, lowPrice);
        }
        curClose = endPrice;
        curVol += takeVol;
        curDelta += takeDelta;
        curTrades += takeTrades;
        remTrades = Math.max(0, remTrades - takeTrades);
        remVol = Math.max(0, remVol - takeVol);
        remDelta -= takeDelta;
        splits += 1;

        if (curTrades >= threshold - 1e-6) {
          emit(curSourceMs, curVol, curDelta, curTrades);
          curVol = 0;
          curDelta = 0;
          curTrades = 0;
          started = false;
        }
      }
    }

    if (bars.length > MAX_DERIVED_ORDERFLOW_BARS + 2_000) {
      trimBarsToCap(bars, timeMap);
    }
  }

  if (started || bars.length === 0) {
    emit(curSourceMs, curVol, curDelta, curTrades);
  }

  trimBarsToCap(bars, timeMap);
  return { bars, threshold, timeMap };
}

/**
 * Synthesizes ATAS-style `FootprintCandle[]` aligned to each derived non-time bar's
 * `logicalTimeSec * 1000` so `FootprintCanvasOverlay` renders crisp Bid×Ask / Delta / Volume
 * clusters natively over Range, Volume, Delta, Tick, and Reversal bars!
 *
 * When real underlying time-based `FootprintCandle` clusters exist in `sourceFootprints`,
 * real exchange price-level Bid/Ask distributions within `[bar.low, bar.high]` are merged first.
 */
export function buildDerivedBarFootprintCandles(params: {
  bars: readonly DerivedOrderflowBar[];
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: ProductType;
  timeframe: Timeframe;
  tickSize: number;
  sourceFootprints?: ReadonlyMap<number, FootprintCandle>;
  replayMaxTimestampMs?: number | null;
  maxBars?: number;
}): FootprintCandle[] {
  const { bars, instrumentId, symbol, provider, productType, timeframe, sourceFootprints, replayMaxTimestampMs } = params;
  if (bars.length === 0) return [];

  const maxBars = Math.max(20, Math.min(1200, params.maxBars ?? 600));
  const slice = bars.length > maxBars ? bars.slice(bars.length - maxBars) : bars;
  const baseStep = Math.max(1e-8, Number.isFinite(params.tickSize) && params.tickSize > 0 ? params.tickSize : 0.01);

  // Pre-sort source real footprints once for fast binary-search window lookups (respecting Replay cutoff!)
  const sortedSourceFps =
    sourceFootprints && sourceFootprints.size > 0
      ? Array.from(sourceFootprints.values())
          .filter((fp) =>
            typeof replayMaxTimestampMs === 'number' && Number.isFinite(replayMaxTimestampMs)
              ? fp.candleOpenMs <= replayMaxTimestampMs
              : true,
          )
          .sort((a, b) => a.candleOpenMs - b.candleOpenMs)
      : [];

  const out: FootprintCandle[] = [];
  const nowMs = Date.now();

  for (let i = 0; i < slice.length; i += 1) {
    const bar = slice[i];
    const span = Math.max(0, bar.high - bar.low);
    // Keep per-bar ladder crisp (6..24 levels) so Footprint text is super readable on any range size
    let effStep = baseStep;
    if (span > 0) {
      const rawLevels = Math.ceil(span / effStep) + 1;
      if (rawLevels > 24) {
        const mult = Math.ceil(rawLevels / 18);
        effStep = Number((baseStep * mult).toFixed(8));
      }
    }
    const snapPrice = (p: number) => Number((Math.round(p / effStep) * effStep).toFixed(8));

    const levelMap = new Map<number, { bid: number; ask: number; trades: number }>();
    let usedRealClusters = false;

    // 1. Merge real underlying tick-level footprint clusters overlapping [sourceStartMs, sourceEndMs] & [bar.low, bar.high]
    if (sortedSourceFps.length > 0) {
      const wStart = bar.sourceStartMs;
      const wEnd = bar.sourceEndMs;
      let lo = 0;
      let hi = sortedSourceFps.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sortedSourceFps[mid].candleOpenMs < wStart) lo = mid + 1;
        else hi = mid;
      }
      for (let j = lo; j < sortedSourceFps.length; j += 1) {
        const fp = sortedSourceFps[j];
        if (fp.candleOpenMs < wStart) continue;
        if (fp.candleOpenMs > wEnd) break;
        if (fp.isEstimated) continue;
        for (const lv of fp.levels) {
          if (lv.priceLevel < bar.low - effStep * 0.5 || lv.priceLevel > bar.high + effStep * 0.5) continue;
          const bucket = snapPrice(lv.priceLevel);
          const acc = levelMap.get(bucket) ?? { bid: 0, ask: 0, trades: 0 };
          acc.bid += Math.max(0, lv.bidVolume);
          acc.ask += Math.max(0, lv.askVolume);
          acc.trades += Math.max(0, lv.tradeCount);
          levelMap.set(bucket, acc);
          usedRealClusters = true;
        }
      }

      // Normalize merged real cluster volume to match `bar.volume` so split/boundary derived bars NEVER N-count volume!
      if (usedRealClusters && levelMap.size > 0 && bar.volume > 0) {
        let mergedTotal = 0;
        for (const acc of levelMap.values()) mergedTotal += acc.bid + acc.ask;
        if (mergedTotal > 0 && Math.abs(mergedTotal - bar.volume) / Math.max(mergedTotal, bar.volume) > 0.02) {
          const scale = bar.volume / mergedTotal;
          for (const acc of levelMap.values()) {
            acc.bid *= scale;
            acc.ask *= scale;
            acc.trades = Math.max(1, Math.round(acc.trades * scale));
          }
        }
      }
    }

    // 2. Fallback: auction-weighted price-ladder distribution conserving exact bar buyVolume/sellVolume
    if (!usedRealClusters || levelMap.size === 0) {
      levelMap.clear();
      const lowP = snapPrice(bar.low);
      const highP = snapPrice(bar.high);
      const prices: number[] = [];
      if (highP <= lowP + effStep * 0.25) {
        prices.push(snapPrice(bar.close));
      } else {
        const steps = Math.min(28, Math.max(2, Math.round((highP - lowP) / effStep) + 1));
        for (let s = 0; s < steps; s += 1) {
          prices.push(snapPrice(lowP + s * effStep));
        }
      }

      const bodyLow = Math.min(bar.open, bar.close);
      const bodyHigh = Math.max(bar.open, bar.close);
      const bodyMid = (bodyLow + bodyHigh) * 0.5;
      const halfSpan = Math.max(effStep, (bar.high - bar.low) * 0.5);

      const askWeights: number[] = [];
      const bidWeights: number[] = [];
      let sumAskW = 0;
      let sumBidW = 0;
      for (const p of prices) {
        const inBody = p >= bodyLow - effStep * 0.5 && p <= bodyHigh + effStep * 0.5;
        const centrality = Math.max(0.25, 1.15 - Math.abs(p - bodyMid) / (halfSpan * 1.4));
        const baseW = (inBody ? 1.55 : 0.65) * centrality;
        // Higher levels tilt ask-aggressor on bullish thrust; lower levels tilt bid-aggressor on sell sweeps
        const relPos = span > 1e-12 ? (p - bar.low) / span : 0.5;
        const askW = baseW * (bar.isBullish ? 0.75 + relPos * 0.7 : 0.65 + (1 - relPos) * 0.45);
        const bidW = baseW * (bar.isBullish ? 0.65 + (1 - relPos) * 0.45 : 0.75 + (1 - relPos) * 0.7);
        askWeights.push(askW);
        bidWeights.push(bidW);
        sumAskW += askW;
        sumBidW += bidW;
      }

      const totalAsk = Math.max(0, bar.buyVolume);
      const totalBid = Math.max(0, bar.sellVolume);
      const totalTrades = Math.max(prices.length, bar.tradeCount || prices.length);
      for (let k = 0; k < prices.length; k += 1) {
        const askVol = sumAskW > 0 ? totalAsk * (askWeights[k] / sumAskW) : totalAsk / prices.length;
        const bidVol = sumBidW > 0 ? totalBid * (bidWeights[k] / sumBidW) : totalBid / prices.length;
        const tr = Math.max(1, Math.round((totalTrades * (askWeights[k] + bidWeights[k])) / Math.max(1e-9, sumAskW + sumBidW)));
        levelMap.set(prices[k], { bid: bidVol, ask: askVol, trades: tr });
      }
    }

    const levels: FootprintClusterLevel[] = [];
    let sumBid = 0;
    let sumAsk = 0;
    let sumTrades = 0;
    const sortedPrices = Array.from(levelMap.keys()).sort((a, b) => a - b);
    for (const p of sortedPrices) {
      const acc = levelMap.get(p)!;
      const totalV = acc.bid + acc.ask;
      if (totalV <= 0 && sortedPrices.length > 1) continue;
      sumBid += acc.bid;
      sumAsk += acc.ask;
      sumTrades += acc.trades;
      levels.push({
        priceLevel: p,
        bidVolume: acc.bid,
        askVolume: acc.ask,
        unclassifiedVolume: 0,
        delta: acc.ask - acc.bid,
        totalVolume: totalV,
        tradeCount: acc.trades,
        unclassifiedTradeCount: 0,
      });
    }

    out.push({
      instrumentId,
      symbol,
      provider,
      productType,
      timeframe,
      candleOpenMs: bar.logicalTimeSec * 1000,
      tickSize: effStep,
      captureStartMs: bar.sourceStartMs,
      lastTradeMs: bar.sourceEndMs,
      totalBidVolume: sumBid,
      totalAskVolume: sumAsk,
      totalUnclassifiedVolume: 0,
      candleDelta: sumAsk - sumBid,
      totalVolume: sumBid + sumAsk,
      tradeCount: Math.max(1, Math.round(sumTrades)),
      unclassifiedTradeCount: 0,
      provenance: usedRealClusters ? 'REAL_TICK_DERIVED_BAR_FP' : 'DERIVED_ORDERFLOW_BAR_FP',
      aggressorClassification: usedRealClusters ? 'EXCHANGE_MAKER_FLAG' : 'PARTIAL_UNCLASSIFIED',
      completenessStatus: usedRealClusters ? 'COMPLETE' : 'ESTIMATED',
      isComplete: i < slice.length - 1,
      hasMissingData: false,
      isEstimated: !usedRealClusters,
      updatedAtMs: nowMs,
      levels,
    });
  }

  return out;
}

/**
 * Build Institutional Point & Figure (PnF) Columns (`X` = rising column, `O` = falling column):
 * - Box size: Auto Wilder-ATR (0.5x ATR snapped to pip grid) or user Fixed box size.
 * - Reversal amount: Classic N-box reversal (default 3 boxes).
 * - Source: Classic High/Low (`'HL'`) with continuation-before-reversal precedence, or `'CLOSE'`.
 * - 100% Volume, Delta, and TradeCount conservation across every column + full Footprint overlay compatibility.
 */
export function buildPointAndFigureBars(
  candles: readonly CanonicalCandle[],
  options?: {
    boxMethod?: 'ATR' | 'FIXED';
    configuredBoxSize?: number | null;
    reversalBoxes?: number;
    source?: 'HL' | 'CLOSE';
    pipSize?: number;
    alreadyValidated?: boolean;
  },
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  if (candles.length === 0) {
    return { bars: [], threshold: 0, timeMap };
  }

  const pipSize = options?.pipSize && options.pipSize > 0 ? options.pipSize : 0.01;
  const revBoxes = Math.max(1, Math.min(10, Math.round(options?.reversalBoxes ?? 3)));
  const source = options?.source === 'CLOSE' ? 'CLOSE' : 'HL';
  const boxSize =
    options?.boxMethod === 'FIXED' &&
    options.configuredBoxSize &&
    Number.isFinite(options.configuredBoxSize) &&
    options.configuredBoxSize > 0
      ? options.configuredBoxSize
      : resolveAutoRangeSize(candles, pipSize, Boolean(options?.alreadyValidated), 0.55);

  const safeBox = Math.max(boxSize, 1e-8);
  const floorBox = (p: number) => Math.floor(p / safeBox + 1e-9) * safeBox;
  const ceilBox = (p: number) => Math.ceil(p / safeBox - 1e-9) * safeBox;
  const eps = safeBox * 1e-7;

  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;

  const first = candles[0];
  let colDir: 1 | -1 | 0 = 0;
  let colOpen = floorBox(first.close);
  let colHigh = colOpen + safeBox;
  let colLow = colOpen;
  let colStartMs = first.openTimeMs;
  let colEndMs = first.openTimeMs;
  let colVol = Number.isFinite(first.volume) && first.volume > 0 ? first.volume : 0;
  let colDelta = estimateCandleDelta(first);
  let colTrades = estimateCandleTrades(first);

  const emitColumn = (
    dir: 1 | -1,
    open: number,
    high: number,
    low: number,
    close: number,
    startMs: number,
    endMs: number,
    vol: number,
    delta: number,
    trades: number,
  ) => {
    const tSec = nextMonotonicTimeSec(Math.floor(endMs / 1000), lastSec);
    lastSec = tSec;
    timeMap.set(tSec, endMs);
    const split = splitBuySell(vol, delta);
    const outHigh = Math.max(open, close, high);
    const outLow = Math.min(open, close, low);
    bars.push({
      logicalTimeSec: tSec,
      sourceTimeMs: endMs,
      sourceStartMs: startMs,
      sourceEndMs: endMs,
      open,
      high: outHigh,
      low: outLow,
      close,
      volume: vol,
      buyVolume: split.buyVolume,
      sellVolume: split.sellVolume,
      delta: split.delta,
      tradeCount: Math.max(1, Math.round(trades)),
      isBullish: dir === 1,
      pnfBoxSize: safeBox,
      pnfColumnType: dir === 1 ? 'X' : 'O',
    });
  };

  for (let i = 1; i < candles.length; i += 1) {
    const c = candles[i];
    const hiPrice = source === 'HL' ? c.high : c.close;
    const loPrice = source === 'HL' ? c.low : c.close;
    const cVol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    const cDelta = estimateCandleDelta(c);
    const cTrades = estimateCandleTrades(c);

    if (colDir === 0) {
      const upTarget = floorBox(hiPrice);
      const downTarget = ceilBox(loPrice);
      if (upTarget >= colOpen + safeBox - eps) {
        colDir = 1;
        colLow = colOpen;
        colHigh = Math.max(colOpen + safeBox, upTarget);
        colVol += cVol;
        colDelta += cDelta;
        colTrades += cTrades;
        colEndMs = c.openTimeMs;
      } else if (downTarget <= colOpen - safeBox + eps) {
        colDir = -1;
        colHigh = colOpen;
        colLow = Math.min(colOpen - safeBox, downTarget);
        colVol += cVol;
        colDelta += cDelta;
        colTrades += cTrades;
        colEndMs = c.openTimeMs;
      } else {
        colVol += cVol;
        colDelta += cDelta;
        colTrades += cTrades;
        colEndMs = c.openTimeMs;
      }
      continue;
    }

    if (colDir === 1) {
      // X Column: check upward continuation first (standard Dorsey/ATAS High-Low PnF rule)
      const nextUp = floorBox(hiPrice);
      if (nextUp >= colHigh + safeBox - eps) {
        colHigh = nextUp;
        colVol += cVol;
        colDelta += cDelta;
        colTrades += cTrades;
        colEndMs = c.openTimeMs;
      } else {
        const nextDown = ceilBox(loPrice);
        if (nextDown <= colHigh - (revBoxes + 1) * safeBox + eps) {
          // Close X column and start new O column 1 box below colHigh (spanning >= revBoxes real O boxes)
          emitColumn(1, colLow, colHigh, colLow, colHigh, colStartMs, colEndMs, colVol, colDelta, colTrades);
          colDir = -1;
          colHigh = colHigh - safeBox;
          colLow = Math.min(colHigh - revBoxes * safeBox, nextDown);
          colStartMs = c.openTimeMs;
          colEndMs = c.openTimeMs;
          colVol = cVol;
          colDelta = cDelta;
          colTrades = cTrades;
        } else {
          colVol += cVol;
          colDelta += cDelta;
          colTrades += cTrades;
          colEndMs = c.openTimeMs;
        }
      }
    } else {
      // O Column: check downward continuation first
      const nextDown = ceilBox(loPrice);
      if (nextDown <= colLow - safeBox + eps) {
        colLow = nextDown;
        colVol += cVol;
        colDelta += cDelta;
        colTrades += cTrades;
        colEndMs = c.openTimeMs;
      } else {
        const nextUp = floorBox(hiPrice);
        if (nextUp >= colLow + (revBoxes + 1) * safeBox - eps) {
          // Close O column and start new X column 1 box above colLow (spanning >= revBoxes real X boxes)
          emitColumn(-1, colHigh, colHigh, colLow, colLow, colStartMs, colEndMs, colVol, colDelta, colTrades);
          colDir = 1;
          colLow = colLow + safeBox;
          colHigh = Math.max(colLow + revBoxes * safeBox, nextUp);
          colStartMs = c.openTimeMs;
          colEndMs = c.openTimeMs;
          colVol = cVol;
          colDelta = cDelta;
          colTrades = cTrades;
        } else {
          colVol += cVol;
          colDelta += cDelta;
          colTrades += cTrades;
          colEndMs = c.openTimeMs;
        }
      }
    }

    if (bars.length > MAX_DERIVED_ORDERFLOW_BARS + 2_000) {
      trimBarsToCap(bars, timeMap);
    }
  }

  // Emit current active column
  const finalDir: 1 | -1 = colDir === 0 ? (candles[candles.length - 1].close >= first.open ? 1 : -1) : colDir;
  if (finalDir === 1) {
    emitColumn(1, colLow, colHigh, colLow, colHigh, colStartMs, colEndMs, colVol, colDelta, colTrades);
  } else {
    emitColumn(-1, colHigh, colHigh, colLow, colLow, colStartMs, colEndMs, colVol, colDelta, colTrades);
  }

  trimBarsToCap(bars, timeMap);
  return { bars, threshold: safeBox, secondaryThreshold: revBoxes, timeMap };
}

/**
 * Build Institutional Japanese Kagi Reversal Chart:
 * - Tracks alternating rising & falling vertical lines connected by horizontal shoulder/waist inflections.
 * - Yang (thick bullish) triggers when price breaks above the prior swing shoulder.
 * - Yin (thin bearish) triggers when price breaks below the prior swing waist.
 * - Records exact mid-column `kagiFlipPrice` so the vector canvas renderer transitions Yang <-> Yin at the exact breakout level!
 */
export function buildKagiBars(
  candles: readonly CanonicalCandle[],
  options?: {
    reversalMode?: 'ATR' | 'FIXED' | 'PERCENT';
    configuredReversalAmount?: number | null;
    pipSize?: number;
    alreadyValidated?: boolean;
  },
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  if (candles.length === 0) {
    return { bars: [], threshold: 0, timeMap };
  }

  const pipSize = options?.pipSize && options.pipSize > 0 ? options.pipSize : 0.01;
  const mode = options?.reversalMode ?? 'ATR';
  const configured = options?.configuredReversalAmount ?? 0;

  let fixedThreshold = 0;
  let percentThreshold = 0;
  if (mode === 'PERCENT') {
    percentThreshold = configured > 0 ? Math.min(25, Math.max(0.05, configured)) : 1.0;
  } else if (mode === 'FIXED' && configured > 0 && Number.isFinite(configured)) {
    fixedThreshold = configured;
  } else {
    fixedThreshold = resolveAutoRangeSize(candles, pipSize, Boolean(options?.alreadyValidated), 1.0);
  }

  const getRevThreshold = (refPrice: number): number => {
    if (mode === 'PERCENT') {
      return Math.max(pipSize, Math.abs(refPrice) * (percentThreshold / 100));
    }
    return Math.max(1e-8, fixedThreshold);
  };

  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;

  const first = candles[0];
  let dir: 1 | -1 | 0 = 0;
  let colOpen = first.close;
  let colClose = first.close;
  let colStartMs = first.openTimeMs;
  let colEndMs = first.openTimeMs;
  let colVol = Number.isFinite(first.volume) && first.volume > 0 ? first.volume : 0;
  let colDelta = estimateCandleDelta(first);
  let colTrades = estimateCandleTrades(first);

  let isYang = first.close >= first.open;
  let prevShoulder = -Infinity;
  let prevWaist = Infinity;
  let colFlipPrice: number | null = null;
  let prevBarClose: number | undefined = undefined;

  const emitKagi = (
    open: number,
    close: number,
    yang: boolean,
    flipPrice: number | null,
    prevClose: number | undefined,
    startMs: number,
    endMs: number,
    vol: number,
    delta: number,
    trades: number,
  ) => {
    const tSec = nextMonotonicTimeSec(Math.floor(endMs / 1000), lastSec);
    lastSec = tSec;
    timeMap.set(tSec, endMs);
    const split = splitBuySell(vol, delta);
    bars.push({
      logicalTimeSec: tSec,
      sourceTimeMs: endMs,
      sourceStartMs: startMs,
      sourceEndMs: endMs,
      open,
      high: Math.max(open, close),
      low: Math.min(open, close),
      close,
      volume: vol,
      buyVolume: split.buyVolume,
      sellVolume: split.sellVolume,
      delta: split.delta,
      tradeCount: Math.max(1, Math.round(trades)),
      isBullish: yang,
      kagiIsYang: yang,
      kagiFlipPrice: flipPrice,
      kagiPrevClose: prevClose,
    });
  };

  for (let i = 1; i < candles.length; i += 1) {
    const c = candles[i];
    const price = c.close;
    const revDist = getRevThreshold(colClose);
    const eps = revDist * 1e-7;
    const cVol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    const cDelta = estimateCandleDelta(c);
    const cTrades = estimateCandleTrades(c);

    if (dir === 0) {
      if (price >= colOpen + revDist - eps) {
        dir = 1;
        colClose = price;
        isYang = true;
        prevWaist = colOpen;
      } else if (price <= colOpen - revDist + eps) {
        dir = -1;
        colClose = price;
        isYang = false;
        prevShoulder = colOpen;
      }
      colVol += cVol;
      colDelta += cDelta;
      colTrades += cTrades;
      colEndMs = c.openTimeMs;
      continue;
    }

    if (dir === 1) {
      if (price > colClose) {
        colClose = price;
        if (!isYang && price > prevShoulder) {
          isYang = true;
          colFlipPrice = prevShoulder;
        }
        colVol += cVol;
        colDelta += cDelta;
        colTrades += cTrades;
        colEndMs = c.openTimeMs;
      } else if (price <= colClose - revDist + eps) {
        // Record shoulder at colClose, emit rising Kagi leg, start falling leg
        const shoulder = colClose;
        emitKagi(colOpen, colClose, isYang, colFlipPrice, prevBarClose, colStartMs, colEndMs, colVol, colDelta, colTrades);
        prevBarClose = colClose;
        prevShoulder = shoulder;
        dir = -1;
        colOpen = shoulder;
        colClose = price;
        colFlipPrice = null;
        if (isYang && price < prevWaist) {
          isYang = false;
          colFlipPrice = prevWaist;
        }
        colStartMs = c.openTimeMs;
        colEndMs = c.openTimeMs;
        colVol = cVol;
        colDelta = cDelta;
        colTrades = cTrades;
      } else {
        colVol += cVol;
        colDelta += cDelta;
        colTrades += cTrades;
        colEndMs = c.openTimeMs;
      }
    } else {
      if (price < colClose) {
        colClose = price;
        if (isYang && price < prevWaist) {
          isYang = false;
          colFlipPrice = prevWaist;
        }
        colVol += cVol;
        colDelta += cDelta;
        colTrades += cTrades;
        colEndMs = c.openTimeMs;
      } else if (price >= colClose + revDist - eps) {
        // Record waist at colClose, emit falling Kagi leg, start rising leg
        const waist = colClose;
        emitKagi(colOpen, colClose, isYang, colFlipPrice, prevBarClose, colStartMs, colEndMs, colVol, colDelta, colTrades);
        prevBarClose = colClose;
        prevWaist = waist;
        dir = 1;
        colOpen = waist;
        colClose = price;
        colFlipPrice = null;
        if (!isYang && price > prevShoulder) {
          isYang = true;
          colFlipPrice = prevShoulder;
        }
        colStartMs = c.openTimeMs;
        colEndMs = c.openTimeMs;
        colVol = cVol;
        colDelta = cDelta;
        colTrades = cTrades;
      } else {
        colVol += cVol;
        colDelta += cDelta;
        colTrades += cTrades;
        colEndMs = c.openTimeMs;
      }
    }

    if (bars.length > MAX_DERIVED_ORDERFLOW_BARS + 2_000) {
      trimBarsToCap(bars, timeMap);
    }
  }

  const finalOpen = dir === 0 && candles.length === 1 ? first.open : colOpen;
  const finalClose = dir === 0 ? candles[candles.length - 1].close : colClose;
  const finalYang = dir === 0 ? finalClose >= finalOpen : isYang;
  emitKagi(finalOpen, finalClose, finalYang, colFlipPrice, prevBarClose, colStartMs, colEndMs, colVol, colDelta, colTrades);
  trimBarsToCap(bars, timeMap);

  const displayThreshold = mode === 'PERCENT' ? percentThreshold : fixedThreshold;
  return { bars, threshold: displayThreshold, timeMap };
}

/**
 * Pure Seconds Timeframe Candle Builder (`1s`, `5s`, `10s`, `15s`, `30s`, custom `Ns`).
 * Aggregates executed trade prints directly into epoch-aligned canonical candles with
 * exact `buyVolume`, `sellVolume`, and `tradeCount`.
 */
export function buildSecondsCandlesFromTrades(
  trades: readonly TimeSalesTradeRecord[],
  intervalSec: number,
  meta: { symbol: string; instrumentId?: string; timeframe: Timeframe; provider?: string },
): CanonicalCandle[] {
  const safeSec = Math.max(1, Math.min(300, Math.round(intervalSec)));
  const bucketMs = safeSec * 1000;
  if (trades.length === 0) return [];

  const valid = trades.filter(
    (t) =>
      Number.isFinite(t.timestampMs) &&
      t.timestampMs > 0 &&
      Number.isFinite(t.price) &&
      t.price > 0 &&
      Number.isFinite(t.quantity) &&
      t.quantity >= 0,
  );
  if (valid.length === 0) return [];

  let sorted = valid;
  for (let i = 1; i < valid.length; i += 1) {
    if (valid[i].timestampMs < valid[i - 1].timestampMs) {
      sorted = valid.slice().sort((a, b) => a.timestampMs - b.timestampMs);
      break;
    }
  }

  const out: CanonicalCandle[] = [];
  let curBucketOpenMs = -1;
  let cur: CanonicalCandle | null = null;

  for (let i = 0; i < sorted.length; i += 1) {
    const t = sorted[i];
    const openMs = Math.floor(t.timestampMs / bucketMs) * bucketMs;
    const isBuy = t.aggressorSide === 'BUY';
    const isSell = t.aggressorSide === 'SELL';

    if (!cur || openMs !== curBucketOpenMs) {
      if (cur) {
        cur.isComplete = true;
        out.push(cur);
      }
      curBucketOpenMs = openMs;
      cur = {
        ...(meta.instrumentId ? { instrumentId: meta.instrumentId } : {}),
        symbol: meta.symbol,
        ...(meta.provider ? { provider: meta.provider } : {}),
        timeframe: meta.timeframe,
        openTimeMs: openMs,
        open: t.price,
        high: t.price,
        low: t.price,
        close: t.price,
        volume: t.quantity,
        buyVolume: isBuy ? t.quantity : 0,
        sellVolume: isSell ? t.quantity : 0,
        tradeCount: 1,
        isComplete: false,
        source: 'LIVE_TRADE_SECONDS',
        ingestedAt: '',
      };
    } else {
      if (t.price > cur.high) cur.high = t.price;
      if (t.price < cur.low) cur.low = t.price;
      cur.close = t.price;
      cur.volume += t.quantity;
      if (isBuy) cur.buyVolume = (cur.buyVolume ?? 0) + t.quantity;
      if (isSell) cur.sellVolume = (cur.sellVolume ?? 0) + t.quantity;
      cur.tradeCount = (cur.tradeCount ?? 0) + 1;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Tick-Exact Range Bars Builder from real executed prints (supports `grid`, `range-us`,
 * `range-x`, `range-z`, and `range-xv` with optional `minVolume` gate).
 */
export function buildTradeRangeBars(
  trades: readonly TimeSalesTradeRecord[],
  configuredRangeSize?: number | null,
  pipSize?: number,
  wickless = false,
  variant: RangeBarVariant = 'grid',
  reversalMultiplier = 2.0,
  minVolume?: number | null,
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  const valid = trades.filter(
    (t) =>
      Number.isFinite(t.timestampMs) &&
      t.timestampMs > 0 &&
      Number.isFinite(t.price) &&
      t.price > 0 &&
      Number.isFinite(t.quantity) &&
      t.quantity >= 0,
  );
  if (valid.length === 0) return { bars: [], threshold: 0, timeMap };

  let sorted = valid;
  for (let i = 1; i < valid.length; i += 1) {
    if (valid[i].timestampMs < valid[i - 1].timestampMs) {
      sorted = valid.slice().sort((a, b) => a.timestampMs - b.timestampMs);
      break;
    }
  }

  let minP = Infinity;
  let maxP = -Infinity;
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i].price < minP) minP = sorted[i].price;
    if (sorted[i].price > maxP) maxP = sorted[i].price;
  }
  const span = Math.max(0, maxP - minP);
  const minTick = pipSize && Number.isFinite(pipSize) && pipSize > 0 ? pipSize : 0.01;
  const autoRange = Math.max(minTick * 5, span > 0 ? span / 40 : sorted[0].price * 0.001);
  const threshold =
    configuredRangeSize && Number.isFinite(configuredRangeSize) && configuredRangeSize > 0
      ? configuredRangeSize
      : autoRange;
  const eps = threshold * 1e-9;
  const revMult = Math.max(1.0, Math.min(5.0, Number.isFinite(reversalMultiplier) ? reversalMultiplier : 2.0));
  const revDist = threshold * revMult;
  const volGate = variant === 'range-xv' && minVolume && minVolume > 0 ? minVolume : 0;

  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;
  let open = sorted[0].price;
  let high = open;
  let low = open;
  let close = open;
  let vol = 0;
  let buy = 0;
  let sell = 0;
  let count = 0;
  let startMs = sorted[0].timestampMs;
  let endMs = startMs;
  let prevDir: number = 0;

  const emitBar = (forceClose?: number) => {
    const c = forceClose ?? close;
    const baseSec = Math.floor(endMs / 1000);
    const logicalSec = baseSec > lastSec ? baseSec : lastSec + 1;
    lastSec = logicalSec;
    const isBull = c >= open;
    const finalHigh = wickless && variant !== 'range-us' ? Math.max(open, c) : Math.max(high, open, c);
    const finalLow = wickless && variant !== 'range-us' ? Math.min(open, c) : Math.min(low, open, c);
    bars.push({
      logicalTimeSec: logicalSec,
      sourceTimeMs: endMs,
      sourceStartMs: startMs,
      sourceEndMs: endMs,
      open,
      high: finalHigh,
      low: finalLow,
      close: c,
      volume: vol,
      buyVolume: buy,
      sellVolume: sell,
      delta: buy - sell,
      tradeCount: Math.max(1, count),
      isBullish: isBull,
    });
    timeMap.set(logicalSec, endMs);
    prevDir = isBull ? 1 : -1;
  };

  for (let i = 0; i < sorted.length; i += 1) {
    const t = sorted[i];
    if (count === 0) {
      open = t.price;
      high = t.price;
      low = t.price;
      startMs = t.timestampMs;
    }
    if (t.price > high) high = t.price;
    if (t.price < low) low = t.price;
    close = t.price;
    endMs = t.timestampMs;
    vol += t.quantity;
    count += 1;
    if (t.aggressorSide === 'BUY') buy += t.quantity;
    else if (t.aggressorSide === 'SELL') sell += t.quantity;

    const currentRange = high - low;
    const meetsVol = vol >= volGate;
    let shouldClose = false;

    if (variant === 'range-x' || variant === 'range-xv' || variant === 'range-z') {
      const upMove = close - open;
      const dnMove = open - close;
      if (prevDir === 1) {
        shouldClose = (upMove >= threshold - eps || dnMove >= revDist - eps) && meetsVol;
      } else if (prevDir === -1) {
        shouldClose = (dnMove >= threshold - eps || upMove >= revDist - eps) && meetsVol;
      } else {
        shouldClose = currentRange >= threshold - eps && meetsVol;
      }
    } else {
      // Standard grid or range-us
      shouldClose = currentRange >= threshold - eps && meetsVol;
    }

    if (shouldClose) {
      emitBar(close);
      // Reset next bar cleanly
      if (variant === 'range-z') {
        open = close;
      } else if (variant === 'range-us') {
        open = close;
      } else {
        open = close;
      }
      high = open;
      low = open;
      vol = 0;
      buy = 0;
      sell = 0;
      count = 0;
      startMs = t.timestampMs;
      if (bars.length > MAX_DERIVED_ORDERFLOW_BARS + 1_000) {
        trimBarsToCap(bars, timeMap);
      }
    }
  }

  if (count > 0) {
    emitBar(close);
  }
  trimBarsToCap(bars, timeMap);
  return { bars, threshold, timeMap };
}

/**
 * Tick-Exact Reversal Bars Builder from real executed trade prints.
 * Bar closes once price trends at least `minMove` from open and then pulls back by `reversalSize`.
 */
export function buildTradeReversalBars(
  trades: readonly TimeSalesTradeRecord[],
  configuredMinMove?: number | null,
  configuredReversalSize?: number | null,
  pipSize?: number,
): OrderflowBarBuildResult {
  const timeMap = new Map<number, number>();
  const valid = trades.filter(
    (t) =>
      Number.isFinite(t.timestampMs) &&
      t.timestampMs > 0 &&
      Number.isFinite(t.price) &&
      t.price > 0 &&
      Number.isFinite(t.quantity) &&
      t.quantity >= 0,
  );
  if (valid.length === 0) return { bars: [], threshold: 0, secondaryThreshold: 0, timeMap };

  let sorted = valid;
  for (let i = 1; i < valid.length; i += 1) {
    if (valid[i].timestampMs < valid[i - 1].timestampMs) {
      sorted = valid.slice().sort((a, b) => a.timestampMs - b.timestampMs);
      break;
    }
  }

  let minP = Infinity;
  let maxP = -Infinity;
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i].price < minP) minP = sorted[i].price;
    if (sorted[i].price > maxP) maxP = sorted[i].price;
  }
  const span = Math.max(0, maxP - minP);
  const minTick = pipSize && Number.isFinite(pipSize) && pipSize > 0 ? pipSize : 0.01;
  const autoMin = Math.max(minTick * 6, span > 0 ? span / 32 : sorted[0].price * 0.0012);
  const minMove =
    configuredMinMove && Number.isFinite(configuredMinMove) && configuredMinMove > 0
      ? configuredMinMove
      : autoMin;
  const revSize =
    configuredReversalSize && Number.isFinite(configuredReversalSize) && configuredReversalSize > 0
      ? configuredReversalSize
      : minMove * 0.5;
  const eps = minMove * 1e-9;

  const bars: DerivedOrderflowBar[] = [];
  let lastSec = 0;
  let open = sorted[0].price;
  let high = open;
  let low = open;
  let close = open;
  let vol = 0;
  let buy = 0;
  let sell = 0;
  let count = 0;
  let startMs = sorted[0].timestampMs;
  let endMs = startMs;

  const emitBar = () => {
    const baseSec = Math.floor(endMs / 1000);
    const logicalSec = baseSec > lastSec ? baseSec : lastSec + 1;
    lastSec = logicalSec;
    bars.push({
      logicalTimeSec: logicalSec,
      sourceTimeMs: endMs,
      sourceStartMs: startMs,
      sourceEndMs: endMs,
      open,
      high,
      low,
      close,
      volume: vol,
      buyVolume: buy,
      sellVolume: sell,
      delta: buy - sell,
      tradeCount: Math.max(1, count),
      isBullish: close >= open,
    });
    timeMap.set(logicalSec, endMs);
  };

  for (let i = 0; i < sorted.length; i += 1) {
    const t = sorted[i];
    if (count === 0) {
      open = t.price;
      high = t.price;
      low = t.price;
      startMs = t.timestampMs;
    }
    if (t.price > high) high = t.price;
    if (t.price < low) low = t.price;
    close = t.price;
    endMs = t.timestampMs;
    vol += t.quantity;
    count += 1;
    if (t.aggressorSide === 'BUY') buy += t.quantity;
    else if (t.aggressorSide === 'SELL') sell += t.quantity;

    const upReached = high - open >= minMove - eps && high - close >= revSize - eps;
    const dnReached = open - low >= minMove - eps && close - low >= revSize - eps;
    if (upReached || dnReached) {
      emitBar();
      open = close;
      high = open;
      low = open;
      vol = 0;
      buy = 0;
      sell = 0;
      count = 0;
      startMs = t.timestampMs;
      if (bars.length > MAX_DERIVED_ORDERFLOW_BARS + 1_000) {
        trimBarsToCap(bars, timeMap);
      }
    }
  }

  if (count > 0) emitBar();
  trimBarsToCap(bars, timeMap);
  return { bars, threshold: minMove, secondaryThreshold: revSize, timeMap };
}

export interface NonTimeBarProgressInfo {
  chartType: string;
  current: number;
  target: number;
  pct: number; // 0 .. 100
  label: string;
  remainingLabel: string;
}

function fmtCompactProgress(v: number): string {
  if (!Number.isFinite(v)) return '0';
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  if (abs >= 100) return String(Math.round(v));
  if (abs >= 1) return v.toFixed(2).replace(/\.?0+$/, '');
  return v.toFixed(4).replace(/\.?0+$/, '');
}

/**
 * Computes ATAS-style live Bar Completion Progress for non-time bars
 * (`volume-bars`, `delta-bars`, `tick-bars`, `range-bars`, `reversal-bars`, `renko`).
 */
export function computeNonTimeBarProgress(params: {
  chartType: string;
  lastBar?: DerivedOrderflowBar | null;
  threshold?: number | null;
  secondaryThreshold?: number | null;
  livePrice?: number | null;
  renkoBoxSize?: number | null;
  renkoVariant?: 'classic' | 'mean' | 'unirenko';
}): NonTimeBarProgressInfo | null {
  const { chartType, lastBar, threshold, secondaryThreshold, livePrice, renkoBoxSize, renkoVariant } = params;

  if (chartType === 'volume-bars' && lastBar && threshold && threshold > 0) {
    const cur = Math.max(0, lastBar.volume);
    const pct = Math.min(100, Math.round((cur / threshold) * 100));
    const rem = Math.max(0, threshold - cur);
    return {
      chartType,
      current: cur,
      target: threshold,
      pct,
      label: `Vol ${fmtCompactProgress(cur)} / ${fmtCompactProgress(threshold)}`,
      remainingLabel: `${fmtCompactProgress(rem)} left`,
    };
  }

  if (chartType === 'delta-bars' && lastBar && threshold && threshold > 0) {
    const cur = Math.abs(lastBar.delta);
    const pct = Math.min(100, Math.round((cur / threshold) * 100));
    const rem = Math.max(0, threshold - cur);
    const sign = lastBar.delta >= 0 ? '+' : '-';
    return {
      chartType,
      current: cur,
      target: threshold,
      pct,
      label: `Δ ${sign}${fmtCompactProgress(cur)} / ${fmtCompactProgress(threshold)}`,
      remainingLabel: `${fmtCompactProgress(rem)} Δ left`,
    };
  }

  if (chartType === 'tick-bars' && lastBar && threshold && threshold > 0) {
    const cur = Math.max(0, Math.round(lastBar.tradeCount));
    const tgt = Math.max(1, Math.round(threshold));
    const pct = Math.min(100, Math.round((cur / tgt) * 100));
    const rem = Math.max(0, tgt - cur);
    return {
      chartType,
      current: cur,
      target: tgt,
      pct,
      label: `Ticks ${cur} / ${tgt}`,
      remainingLabel: `${rem}T left`,
    };
  }

  if (chartType === 'range-bars' && lastBar && threshold && threshold > 0) {
    const cur = Math.max(0, lastBar.high - lastBar.low);
    const pct = Math.min(100, Math.round((cur / threshold) * 100));
    const rem = Math.max(0, threshold - cur);
    return {
      chartType,
      current: cur,
      target: threshold,
      pct,
      label: `Range ${fmtCompactProgress(cur)} / ${fmtCompactProgress(threshold)}`,
      remainingLabel: `${fmtCompactProgress(rem)} left`,
    };
  }

  if (chartType === 'reversal-bars' && lastBar && threshold && threshold > 0) {
    const revTarget = secondaryThreshold && secondaryThreshold > 0 ? secondaryThreshold : threshold * 0.5;
    const move = Math.max(lastBar.high - lastBar.open, lastBar.open - lastBar.low);
    const pullback = Math.max(lastBar.high - lastBar.close, lastBar.close - lastBar.low);
    if (move < threshold) {
      const pct = Math.min(100, Math.round((move / threshold) * 100));
      return {
        chartType,
        current: move,
        target: threshold,
        pct,
        label: `Move ${fmtCompactProgress(move)} / ${fmtCompactProgress(threshold)}`,
        remainingLabel: `${fmtCompactProgress(Math.max(0, threshold - move))} to arm`,
      };
    }
    const pct = Math.min(100, Math.round((pullback / revTarget) * 100));
    return {
      chartType,
      current: pullback,
      target: revTarget,
      pct,
      label: `Rev ${fmtCompactProgress(pullback)} / ${fmtCompactProgress(revTarget)}`,
      remainingLabel: `${fmtCompactProgress(Math.max(0, revTarget - pullback))} to close`,
    };
  }

  if (chartType === 'renko' && lastBar && renkoBoxSize && renkoBoxSize > 0) {
    const refPrice = livePrice && Number.isFinite(livePrice) ? livePrice : lastBar.close;
    const cur = Math.abs(refPrice - lastBar.close);
    const step = renkoVariant === 'mean' ? renkoBoxSize * 0.5 : renkoBoxSize;
    const pct = Math.min(100, Math.round((cur / step) * 100));
    const rem = Math.max(0, step - cur);
    const tag = renkoVariant === 'mean' ? 'Mean Renko' : renkoVariant === 'unirenko' ? 'UniRenko' : 'Renko';
    return {
      chartType,
      current: cur,
      target: step,
      pct,
      label: `${tag} ${fmtCompactProgress(cur)} / ${fmtCompactProgress(step)}`,
      remainingLabel: `${fmtCompactProgress(rem)} to brick`,
    };
  }

  return null;
}

/**
 * Returns true if a bar timestamp falls within Regular Trading Hours (RTH) for the given provider.
 * Daily/Weekly/Monthly bars always return true so higher timeframes are never distorted.
 */
export function isTimestampInRthSession(
  timestampMs: number,
  provider?: string,
  timeframe?: string,
): boolean {
  const tf = (timeframe || '').trim();
  if (tf.endsWith('D') || tf.endsWith('W') || tf.endsWith('M')) {
    return true;
  }
  const prov = (provider || '').toUpperCase();
  const isIndia = prov.includes('FYERS') || prov.includes('SAMCO') || prov.includes('NSE') || prov.includes('BSE');
  const isForex = prov.includes('EXNESS') || prov.includes('DUKASCOPY') || prov.includes('SWISSQUOTE') || prov.includes('FOREX');

  const startMinUtc = isIndia ? 3 * 60 + 45 : isForex ? 7 * 60 : 8 * 60;
  const endMinUtc = isIndia ? 10 * 60 : isForex ? 17 * 60 : 20 * 60;

  const d = new Date(timestampMs);
  const day = d.getUTCDay();
  if ((isIndia || isForex) && (day === 0 || day === 6)) return false;
  const minOfDay = d.getUTCHours() * 60 + d.getUTCMinutes();
  return minOfDay >= startMinUtc && minOfDay <= endMinUtc;
}

/**
 * Pure RTH vs ETH (Regular vs Extended Trading Hours) session candle filter.
 * - `'ETH'` returns all candles unmodified.
 * - Daily/Weekly/Monthly bars are never filtered out.
 * - `'RTH'` filters intraday candles to regular market hours according to exchange/provider:
 *   - `FYERS` / `SAMCO` (India NSE/BSE/MCX): 09:15–15:30 IST (03:45–10:00 UTC)
 *   - `EXNESS_API` / `DUKASCOPY` / Forex: London + NY core session 07:00–17:00 UTC
 *   - Default / Crypto / Global Futures: London + NY institutional session 08:00–20:00 UTC
 */
export function filterCandlesBySessionMode(
  candles: readonly CanonicalCandle[],
  mode: 'ETH' | 'RTH' | undefined,
  provider?: string,
): CanonicalCandle[] {
  if (mode !== 'RTH' || candles.length === 0) {
    return candles as CanonicalCandle[];
  }
  const sampleTf = (candles[0]?.timeframe || '').trim();
  if (sampleTf.endsWith('D') || sampleTf.endsWith('W') || sampleTf.endsWith('M')) {
    return candles as CanonicalCandle[];
  }

  const filtered: CanonicalCandle[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (isTimestampInRthSession(c.openTimeMs, provider ?? c.provider, c.timeframe)) {
      filtered.push(c);
    }
  }
  return filtered.length > 0 ? filtered : (candles as CanonicalCandle[]);
}
