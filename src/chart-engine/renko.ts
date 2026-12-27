/**
 * Deterministic Fixed-Box and ATR-Based Renko Brick Calculator.
 *
 * Integrity & Intrabar Traversal Rules:
 * - Computed strictly in memory from validated canonical OHLCV candles.
 * - Never mutates or overwrites canonical SQLite OHLCV records.
 * - Deterministic Polarity-Ordered OHLC Traversal Policy:
 *   Historical OHLCV candles do not contain the actual market tick-by-tick sequence.
 *   To account for full intrabar price excursions (`Open`, `High`, `Low`, `Close`)
 *   deterministically without claiming to know the true tick sequence:
 *   1. Anchors the initial reference price at `validCandles[0].open`.
 *   2. For a bullish or flat candle (`candle.close >= candle.open`), traverses:
 *      `[candle.open, candle.high, candle.low, candle.close]`
 *   3. For a bearish candle (`candle.close < candle.open`), traverses:
 *      `[candle.open, candle.low, candle.high, candle.close]`
 *   4. Continuation requires a `>= 1 * boxSize` move from `lastBrickClose` in the active direction.
 *   5. Reversal requires a `>= 2 * boxSize` move from `lastBrickClose` in the opposite direction,
 *      opening the first reversal brick at `lastBrickClose -/+ boxSize` and closing at
 *      `lastBrickClose -/+ 2 * boxSize`, then continuing for any additional `boxSize` multiples.
 * - Volume Integrity Policy:
 *   Because OHLCV bars only provide aggregate candle volume and cannot attribute exact volume
 *   to individual intrabar Renko bricks without tick data:
 *   - `brick.volume` is set to `null` (never duplicating full candle volume across multiple bricks
 *     and never inventing synthetic per-brick volume splits).
 *   - `brick.sourceCandleVolume` preserves the exact canonical source candle volume relationship.
 * - Timestamp Integrity Policy:
 *   Assigns strictly increasing unique `logicalTimeSec` values for Lightweight Charts v5 rendering
 *   while preserving the exact source candle timestamp (`sourceTimeMs`) independently on each brick
 *   and in `logicalTimeMap`.
 */

import type {
  CanonicalCandle,
  RenkoAtrTimeframe,
  RenkoBoxMethod,
  RenkoLockedAnchor,
  RenkoPriceSource,
  RenkoVariant,
  TimeSalesTradeRecord,
} from '../types/market';
import { extractValidSortedCandles } from './data-transformer';

export interface RenkoBrick {
  brickIndex: number;
  logicalTimeSec: number;
  sourceTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /**
   * Per-brick volume is `null` when derived from OHLCV candles because exact
   * per-brick volume attribution requires tick-level trade data.
   * When built from executed trades (`buildTradeRenkoBricks`), holds exact traded volume.
   */
  volume: number | null;
  buyVolume?: number;
  sellVolume?: number;
  tradeCount?: number;
  sourceStartMs?: number;
  /**
   * Preserves the aggregate volume of the source canonical candle without duplicating
   * it into per-brick volume histogram bars.
   */
  sourceCandleVolume: number;
  direction: 1 | -1;
}

export interface RenkoCalculationOptions {
  alreadyValidated?: boolean;
  wicks?: boolean;
  variant?: RenkoVariant;
  unirenkoTrendStep?: number;
  unirenkoReversalStep?: number;
  unirenkoOpenOffsetPct?: number;
}

export interface RenkoCalculationResult {
  bricks: RenkoBrick[];
  boxSize: number | null;
  logicalTimeMap: Map<number, number>; // logicalTimeSec -> sourceTimeMs
  insufficientAtrHistory: boolean;
  resolvedAnchor?: RenkoLockedAnchor | null;
}

/**
 * Returns the deterministic intrabar OHLC price path for a canonical candle.
 * - Bullish / flat (`close >= open`): `[open, high, low, close]`
 * - Bearish (`close < open`): `[open, low, high, close]`
 *
 * Note: This is a deterministic intrabar traversal policy for historical OHLC data,
 * not a claim of the actual market tick sequence.
 */
export function getDeterministicOhlcTraversalPath(
  candle: Pick<CanonicalCandle, 'open' | 'high' | 'low' | 'close'>,
): [number, number, number, number] {
  if (candle.close >= candle.open) {
    return [candle.open, candle.high, candle.low, candle.close];
  }
  return [candle.open, candle.low, candle.high, candle.close];
}

/**
 * Calculates Wilder's Average True Range (ATR) over the provided period.
 * Returns `null` when `validCandles.length < period` (insufficient historical data)
 * or when the computed ATR is non-positive.
 */
export function calculateWilderAtr(
  rawCandles: readonly unknown[],
  period = 14,
  options?: { alreadyValidated?: boolean },
): number | null {
  const { validCandles } = extractValidSortedCandles(rawCandles, options?.alreadyValidated);
  const safePeriod = Math.max(1, Math.floor(period));

  // Prefer completed candles so intrabar live ticks never distort ATR
  const completedCandles = validCandles.filter((c) => c.isComplete !== false);
  const sourceCandles = completedCandles.length >= safePeriod ? completedCandles : validCandles;

  if (sourceCandles.length < safePeriod) {
    return null;
  }

  const trueRanges: number[] = [];
  for (let i = 0; i < sourceCandles.length; i++) {
    const cur = sourceCandles[i];
    if (i === 0) {
      trueRanges.push(cur.high - cur.low);
    } else {
      const prevClose = sourceCandles[i - 1].close;
      const tr = Math.max(
        cur.high - cur.low,
        Math.abs(cur.high - prevClose),
        Math.abs(cur.low - prevClose),
      );
      trueRanges.push(tr);
    }
  }

  let atr =
    trueRanges.slice(0, safePeriod).reduce((acc, v) => acc + v, 0) / safePeriod;
  for (let i = safePeriod; i < trueRanges.length; i++) {
    atr = (atr * (safePeriod - 1) + trueRanges[i]) / safePeriod;
  }
  return Number.isFinite(atr) && atr > 0 ? atr : null;
}

const RENKO_ATR_TF_MS: Record<Exclude<RenkoAtrTimeframe, 'chart'>, number> = {
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1D': 86_400_000,
};

function resampleCandlesForAtr(
  candles: readonly CanonicalCandle[],
  atrTimeframe?: RenkoAtrTimeframe,
): readonly CanonicalCandle[] {
  if (!atrTimeframe || atrTimeframe === 'chart' || candles.length < 2) {
    return candles;
  }
  const bucketMs = RENKO_ATR_TF_MS[atrTimeframe];
  if (!bucketMs) return candles;
  // Infer base timeframe via minimum positive delta over first 20 candles so a weekend gap
  // between candle 0 and candle 1 never tricks intraday charts into skipping HTF ATR resampling!
  let inferredStepMs = Infinity;
  const probeLimit = Math.min(20, candles.length - 1);
  for (let i = 1; i <= probeLimit; i += 1) {
    const dt = candles[i].openTimeMs - candles[i - 1].openTimeMs;
    if (dt > 0 && dt < inferredStepMs) inferredStepMs = dt;
  }
  if (Number.isFinite(inferredStepMs) && inferredStepMs >= bucketMs) {
    return candles;
  }
  const buckets = new Map<number, CanonicalCandle>();
  for (const c of candles) {
    const key = Math.floor(c.openTimeMs / bucketMs) * bucketMs;
    const prev = buckets.get(key);
    if (!prev) {
      buckets.set(key, {
        ...c,
        openTimeMs: key,
      });
    } else {
      prev.high = Math.max(prev.high, c.high);
      prev.low = Math.min(prev.low, c.low);
      prev.close = c.close;
      prev.volume += c.volume;
      prev.isComplete = prev.isComplete !== false && c.isComplete !== false;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
}

export function buildRenkoAtrLockKey(
  candles: readonly CanonicalCandle[],
  atrPeriod: number,
  atrMultiplier = 1.0,
  seriesKey?: string,
  atrTimeframe?: RenkoAtrTimeframe,
): string | null {
  const first = candles[0];
  const baseKey = seriesKey || (first ? `${first.instrumentId ?? first.symbol}|${first.timeframe}` : '');
  if (!baseKey) return null;
  const safePeriod = Math.max(1, Math.floor(atrPeriod));
  const safeMult =
    typeof atrMultiplier === 'number' && Number.isFinite(atrMultiplier) && atrMultiplier > 0
      ? Number(atrMultiplier.toFixed(4))
      : 1;
  const tfSuffix = atrTimeframe && atrTimeframe !== 'chart' ? `|${atrTimeframe}` : '';
  return `${baseKey}|${safePeriod}|${safeMult}${tfSuffix}`;
}

function cleanRenkoPrice(value: number): number {
  return Number.isFinite(value) ? Number(value.toPrecision(12)) : value;
}

/**
 * TradingView-compatible optimal ATR box rounding:
 * - When `pipSize` is provided (e.g. `0.1` for CoinDCX Futures BTCUSDT), aligns to `pipSize`
 *   (or 0.1 for values >= 100 when pipSize <= 0.1) so box sizes like `921.8` match CoinDCX cleanly.
 * - Without `pipSize`: >= 100 -> integer 1, >= 10 -> 0.1, >= 1 -> 0.01, < 1 -> 3 significant digits.
 */
export function roundRenkoAtrBoxSize(rawAtrBox: number, pipSize?: number): number {
  if (!Number.isFinite(rawAtrBox) || rawAtrBox <= 0) {
    return rawAtrBox;
  }
  let step: number;
  if (typeof pipSize === 'number' && Number.isFinite(pipSize) && pipSize > 0) {
    step = rawAtrBox >= 100 ? Math.max(0.1, pipSize) : pipSize;
  } else if (rawAtrBox >= 100) {
    step = 1;
  } else if (rawAtrBox >= 10) {
    step = 0.1;
  } else if (rawAtrBox >= 1) {
    step = 0.01;
  } else {
    const exp = Math.floor(Math.log10(rawAtrBox)) - 2;
    step = Math.pow(10, exp);
  }
  const rounded = Math.round(rawAtrBox / step) * step;
  return rounded > 0 ? cleanRenkoPrice(rounded) : cleanRenkoPrice(rawAtrBox);
}

/**
 * Resolves the effective Renko brick size according to the active sizing mode:
 * - `FIXED`: uses `configuredBoxSize` (must be > 0).
 * - `ATR`: uses locked ATR box size when present, otherwise computes `ATR(atrPeriod) * atrMultiplier`
 *   via Wilder's smoothing over completed candles (optionally resampled to `atrTimeframe`) and rounds cleanly.
 */
export function resolveEffectiveRenkoBoxSize(options: {
  candles: readonly CanonicalCandle[];
  method: RenkoBoxMethod;
  configuredBoxSize: number;
  atrPeriod: number;
  atrMultiplier?: number;
  atrTimeframe?: RenkoAtrTimeframe;
  pipSize?: number;
  lockedAtrBoxes?: Readonly<Record<string, number>>;
  seriesKey?: string;
  alreadyValidated?: boolean;
}): number | null {
  const multiplier =
    typeof options.atrMultiplier === 'number' &&
    Number.isFinite(options.atrMultiplier) &&
    options.atrMultiplier > 0
      ? options.atrMultiplier
      : 1.0;

  if (options.method === 'ATR') {
    const lockKey = buildRenkoAtrLockKey(
      options.candles,
      options.atrPeriod,
      multiplier,
      options.seriesKey,
      options.atrTimeframe,
    );
    const locked = lockKey ? options.lockedAtrBoxes?.[lockKey] : undefined;
    if (typeof locked === 'number' && Number.isFinite(locked) && locked > 0) {
      // Guard against corrupted/stale locked ATR boxes (e.g. legacy 1m ATR locked under 20m)
      // that are orders of magnitude smaller/larger than recent candle volatility and would cause brick OOM.
      let lockSane = true;
      const sampleLen = Math.min(30, options.candles.length);
      if (sampleLen >= 5) {
        let rangeSum = 0;
        let rangeCount = 0;
        for (let i = options.candles.length - sampleLen; i < options.candles.length; i += 1) {
          const r = options.candles[i].high - options.candles[i].low;
          if (Number.isFinite(r) && r > 0) {
            rangeSum += r;
            rangeCount += 1;
          }
        }
        const avgRange = rangeCount > 0 ? rangeSum / rangeCount : 0;
        // Only reject pathologically tiny locked boxes (< 4% of average candle range) that cause brick OOM;
        // larger boxes are always safe (e.g. legitimate 1D ATR applied on a 1m chart).
        if (avgRange > 0 && locked < avgRange * 0.04) {
          lockSane = false;
        }
      }
      if (lockSane) {
        return locked;
      }
    }

    const atrCandles = resampleCandlesForAtr(options.candles, options.atrTimeframe);
    const atr = calculateWilderAtr(atrCandles, options.atrPeriod, {
      alreadyValidated: options.alreadyValidated && atrCandles === options.candles,
    });
    if (atr === null) {
      return null;
    }
    const atrBoxSize = roundRenkoAtrBoxSize(atr * multiplier, options.pipSize);
    return Number.isFinite(atrBoxSize) && atrBoxSize > 0 ? atrBoxSize : null;
  }

  if (Number.isFinite(options.configuredBoxSize) && options.configuredBoxSize > 0) {
    return options.configuredBoxSize;
  }
  if (options.pipSize !== undefined && Number.isFinite(options.pipSize) && options.pipSize > 0) {
    return options.pipSize * 10;
  }
  return null;
}

const MAX_TOTAL_RENKO_BRICKS = 10_000;

function trimCandlesToBrickBudget(
  candles: readonly CanonicalCandle[],
  boxSize: number,
  maxTotalBricks: number,
): readonly CanonicalCandle[] {
  if (candles.length <= 1 || !Number.isFinite(boxSize) || boxSize <= 0) {
    return candles;
  }
  let estBricks = 0;
  let startIdx = candles.length;
  for (let i = candles.length - 1; i >= 0; i -= 1) {
    const c = candles[i];
    const span = Math.max(0, c.high - c.low);
    const gap = i > 0 ? Math.abs(c.open - candles[i - 1].close) : 0;
    const approx = Math.min(500, Math.ceil((span * 2 + gap) / boxSize));
    if (estBricks + approx > maxTotalBricks && startIdx < candles.length) {
      break;
    }
    estBricks += approx;
    startIdx = i;
  }
  return startIdx > 0 ? candles.slice(startIdx) : candles;
}

function generateRenkoSegment(
  candles: readonly CanonicalCandle[],
  boxSize: number,
  initialAnchorPrice: number,
  initialLogicalSec: number,
  logicalTimeMap: Map<number, number>,
  startIndex: number,
  source: RenkoPriceSource = 'OHLC',
  wicks = false,
  maxBricksBudget = MAX_TOTAL_RENKO_BRICKS,
): RenkoBrick[] {
  const EPSILON = boxSize * 1e-9;
  const MAX_BRICKS_PER_LEG = 500;

  const boundedCandles = trimCandlesToBrickBudget(candles, boxSize, maxBricksBudget);
  const anchorForSegment =
    boundedCandles !== candles && boundedCandles.length > 0
      ? cleanRenkoPrice(
          Math.floor(
            ((source === 'CLOSE' ? boundedCandles[0].close : boundedCandles[0].open) + EPSILON) /
              boxSize,
          ) * boxSize,
        ) || cleanRenkoPrice(boundedCandles[0].open)
      : cleanRenkoPrice(initialAnchorPrice);

  const bricks: RenkoBrick[] = [];
  let lastBrickClose = anchorForSegment;
  let pendingHigh = lastBrickClose;
  let pendingLow = lastBrickClose;
  let lastDirection: 1 | -1 | 0 = 0;
  let nextLogicalSec =
    boundedCandles !== candles && boundedCandles.length > 0
      ? Math.max(initialLogicalSec, Math.floor(boundedCandles[0].openTimeMs / 1000))
      : initialLogicalSec;

  for (const candle of boundedCandles) {
    const baseSec = Math.floor(candle.openTimeMs / 1000);
    if (baseSec > nextLogicalSec) {
      nextLogicalSec = baseSec;
    }

    const traversalPrices =
      source === 'CLOSE' ? [candle.close] : getDeterministicOhlcTraversalPath(candle);

    for (const price of traversalPrices) {
      let safetyCounter = 0;
      let emittedOnStep = false;

      while (safetyCounter < MAX_BRICKS_PER_LEG) {
        const diff = price - lastBrickClose;

        if (lastDirection === 0) {
          if (diff >= boxSize - EPSILON) {
            const brickOpen = lastBrickClose;
            const brickClose = cleanRenkoPrice(brickOpen + boxSize);
            const brickLow = wicks ? cleanRenkoPrice(Math.min(brickOpen, pendingLow)) : brickOpen;
            bricks.push({
              brickIndex: startIndex + bricks.length,
              logicalTimeSec: nextLogicalSec,
              sourceTimeMs: candle.openTimeMs,
              open: brickOpen,
              high: brickClose,
              low: brickLow,
              close: brickClose,
              volume: null,
              sourceCandleVolume: candle.volume,
              direction: 1,
            });
            logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
            nextLogicalSec += 1;
            lastBrickClose = brickClose;
            pendingHigh = brickClose;
            pendingLow = brickClose;
            lastDirection = 1;
            emittedOnStep = true;
            safetyCounter += 1;
          } else if (diff <= -(boxSize - EPSILON)) {
            const brickOpen = lastBrickClose;
            const brickClose = cleanRenkoPrice(brickOpen - boxSize);
            const brickHigh = wicks ? cleanRenkoPrice(Math.max(brickOpen, pendingHigh)) : brickOpen;
            bricks.push({
              brickIndex: startIndex + bricks.length,
              logicalTimeSec: nextLogicalSec,
              sourceTimeMs: candle.openTimeMs,
              open: brickOpen,
              high: brickHigh,
              low: brickClose,
              close: brickClose,
              volume: null,
              sourceCandleVolume: candle.volume,
              direction: -1,
            });
            logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
            nextLogicalSec += 1;
            lastBrickClose = brickClose;
            pendingHigh = brickClose;
            pendingLow = brickClose;
            lastDirection = -1;
            emittedOnStep = true;
            safetyCounter += 1;
          } else {
            break;
          }
        } else if (lastDirection === 1) {
          if (diff >= boxSize - EPSILON) {
            const brickOpen = lastBrickClose;
            const brickClose = cleanRenkoPrice(brickOpen + boxSize);
            const brickLow = wicks ? cleanRenkoPrice(Math.min(brickOpen, pendingLow)) : brickOpen;
            bricks.push({
              brickIndex: startIndex + bricks.length,
              logicalTimeSec: nextLogicalSec,
              sourceTimeMs: candle.openTimeMs,
              open: brickOpen,
              high: brickClose,
              low: brickLow,
              close: brickClose,
              volume: null,
              sourceCandleVolume: candle.volume,
              direction: 1,
            });
            logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
            nextLogicalSec += 1;
            lastBrickClose = brickClose;
            pendingHigh = brickClose;
            pendingLow = brickClose;
            emittedOnStep = true;
            safetyCounter += 1;
          } else if (diff <= -(2 * boxSize - EPSILON)) {
            const brickOpen = cleanRenkoPrice(lastBrickClose - boxSize);
            const brickClose = cleanRenkoPrice(brickOpen - boxSize);
            const brickHigh = wicks ? cleanRenkoPrice(Math.max(brickOpen, pendingHigh)) : brickOpen;
            bricks.push({
              brickIndex: startIndex + bricks.length,
              logicalTimeSec: nextLogicalSec,
              sourceTimeMs: candle.openTimeMs,
              open: brickOpen,
              high: brickHigh,
              low: brickClose,
              close: brickClose,
              volume: null,
              sourceCandleVolume: candle.volume,
              direction: -1,
            });
            logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
            nextLogicalSec += 1;
            lastBrickClose = brickClose;
            pendingHigh = brickClose;
            pendingLow = brickClose;
            lastDirection = -1;
            emittedOnStep = true;
            safetyCounter += 1;
          } else {
            break;
          }
        } else {
          if (diff <= -(boxSize - EPSILON)) {
            const brickOpen = lastBrickClose;
            const brickClose = cleanRenkoPrice(brickOpen - boxSize);
            const brickHigh = wicks ? cleanRenkoPrice(Math.max(brickOpen, pendingHigh)) : brickOpen;
            bricks.push({
              brickIndex: startIndex + bricks.length,
              logicalTimeSec: nextLogicalSec,
              sourceTimeMs: candle.openTimeMs,
              open: brickOpen,
              high: brickHigh,
              low: brickClose,
              close: brickClose,
              volume: null,
              sourceCandleVolume: candle.volume,
              direction: -1,
            });
            logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
            nextLogicalSec += 1;
            lastBrickClose = brickClose;
            pendingHigh = brickClose;
            pendingLow = brickClose;
            emittedOnStep = true;
            safetyCounter += 1;
          } else if (diff >= 2 * boxSize - EPSILON) {
            const brickOpen = cleanRenkoPrice(lastBrickClose + boxSize);
            const brickClose = cleanRenkoPrice(brickOpen + boxSize);
            const brickLow = wicks ? cleanRenkoPrice(Math.min(brickOpen, pendingLow)) : brickOpen;
            bricks.push({
              brickIndex: startIndex + bricks.length,
              logicalTimeSec: nextLogicalSec,
              sourceTimeMs: candle.openTimeMs,
              open: brickOpen,
              high: brickClose,
              low: brickLow,
              close: brickClose,
              volume: null,
              sourceCandleVolume: candle.volume,
              direction: 1,
            });
            logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
            nextLogicalSec += 1;
            lastBrickClose = brickClose;
            pendingHigh = brickClose;
            pendingLow = brickClose;
            lastDirection = 1;
            emittedOnStep = true;
            safetyCounter += 1;
          } else {
            break;
          }
        }
      }

      // If an extraordinary price jump exceeded MAX_BRICKS_PER_LEG, resnap cleanly to the box grid near `price`
      if (safetyCounter >= MAX_BRICKS_PER_LEG) {
        const snapped = cleanRenkoPrice(Math.round(price / boxSize) * boxSize);
        if (Number.isFinite(snapped) && snapped > 0) {
          lastBrickClose = snapped;
          pendingHigh = snapped;
          pendingLow = snapped;
        }
      }

      if (!emittedOnStep) {
        if (price > pendingHigh) pendingHigh = price;
        if (price < pendingLow) pendingLow = price;
      }

      // Hard memory ceiling: trim oldest excess bricks in chunks so V8 heap can never OOM
      if (bricks.length > maxBricksBudget + 2_000) {
        const dropCount = bricks.length - maxBricksBudget;
        const dropped = bricks.splice(0, dropCount);
        for (const d of dropped) {
          logicalTimeMap.delete(d.logicalTimeSec);
        }
      }
    }
  }

  if (bricks.length > maxBricksBudget) {
    const dropCount = bricks.length - maxBricksBudget;
    const dropped = bricks.splice(0, dropCount);
    for (const d of dropped) {
      logicalTimeMap.delete(d.logicalTimeSec);
    }
    for (let i = 0; i < bricks.length; i += 1) {
      bricks[i].brickIndex = startIndex + i;
    }
  }

  return bricks;
}

/**
 * Generates Mean/Median Renko (`variant = 'mean'`) or Hybrid/UniRenko (`variant = 'unirenko'`) bricks
 * from canonical OHLCV candles while keeping Classic Renko completely untouched.
 */
function generateAdaptiveRenkoSegment(
  candles: readonly CanonicalCandle[],
  boxSize: number,
  initialAnchorPrice: number,
  initialLogicalSec: number,
  logicalTimeMap: Map<number, number>,
  startIndex: number,
  source: RenkoPriceSource,
  wicks: boolean,
  variant: 'mean' | 'unirenko',
  trendStepMult = 1.0,
  reversalStepMult = 2.0,
  openOffsetPct = 50,
  maxBricksBudget = MAX_TOTAL_RENKO_BRICKS,
): RenkoBrick[] {
  const EPSILON = boxSize * 1e-9;
  const MAX_BRICKS_PER_LEG = 500;
  const isMean = variant === 'mean';
  const trendStep = isMean ? boxSize * 0.5 : boxSize * Math.max(0.25, trendStepMult);
  const reversalStep = isMean ? boxSize * 1.5 : boxSize * Math.max(0.5, reversalStepMult);
  const offsetFrac = isMean ? 0.5 : Math.max(0, Math.min(1, openOffsetPct / 100));

  const boundedCandles = trimCandlesToBrickBudget(candles, Math.min(boxSize, trendStep), maxBricksBudget);
  const bricks: RenkoBrick[] = [];
  let prevOpen = cleanRenkoPrice(initialAnchorPrice);
  let prevClose = cleanRenkoPrice(initialAnchorPrice);
  let pendingHigh = prevClose;
  let pendingLow = prevClose;
  let lastDirection: 1 | -1 | 0 = 0;
  let nextLogicalSec =
    boundedCandles !== candles && boundedCandles.length > 0
      ? Math.max(initialLogicalSec, Math.floor(boundedCandles[0].openTimeMs / 1000))
      : initialLogicalSec;

  const emitBrick = (
    open: number,
    close: number,
    direction: 1 | -1,
    candle: CanonicalCandle,
  ) => {
    const cleanOpen = cleanRenkoPrice(open);
    const cleanClose = cleanRenkoPrice(close);
    const high = wicks
      ? cleanRenkoPrice(Math.max(cleanOpen, cleanClose, pendingHigh))
      : cleanRenkoPrice(Math.max(cleanOpen, cleanClose));
    const low = wicks
      ? cleanRenkoPrice(Math.min(cleanOpen, cleanClose, pendingLow))
      : cleanRenkoPrice(Math.min(cleanOpen, cleanClose));
    bricks.push({
      brickIndex: startIndex + bricks.length,
      logicalTimeSec: nextLogicalSec,
      sourceTimeMs: candle.openTimeMs,
      open: cleanOpen,
      high,
      low,
      close: cleanClose,
      volume: null,
      sourceCandleVolume: candle.volume,
      direction,
    });
    logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
    nextLogicalSec += 1;
    prevOpen = cleanOpen;
    prevClose = cleanClose;
    pendingHigh = cleanClose;
    pendingLow = cleanClose;
    lastDirection = direction;
  };

  for (const candle of boundedCandles) {
    const baseSec = Math.floor(candle.openTimeMs / 1000);
    if (baseSec > nextLogicalSec) {
      nextLogicalSec = baseSec;
    }

    const traversalPrices =
      source === 'CLOSE' ? [candle.close] : getDeterministicOhlcTraversalPath(candle);

    for (const price of traversalPrices) {
      let safetyCounter = 0;
      let emitted = false;

      while (safetyCounter < MAX_BRICKS_PER_LEG) {
        if (lastDirection === 0) {
          const diff = price - prevClose;
          if (diff >= boxSize - EPSILON) {
            emitBrick(prevClose, prevClose + boxSize, 1, candle);
            emitted = true;
            safetyCounter += 1;
          } else if (diff <= -(boxSize - EPSILON)) {
            emitBrick(prevClose, prevClose - boxSize, -1, candle);
            emitted = true;
            safetyCounter += 1;
          } else {
            break;
          }
        } else {
          const prevBody = Math.abs(prevClose - prevOpen) || boxSize;
          const nextOpen = cleanRenkoPrice(prevClose - lastDirection * prevBody * offsetFrac);
          const diff = price - prevClose;

          if (lastDirection === 1) {
            if (diff >= trendStep - EPSILON) {
              emitBrick(nextOpen, prevClose + trendStep, 1, candle);
              emitted = true;
              safetyCounter += 1;
            } else if (diff <= -(reversalStep - EPSILON)) {
              emitBrick(nextOpen, prevClose - reversalStep, -1, candle);
              emitted = true;
              safetyCounter += 1;
            } else {
              break;
            }
          } else {
            if (diff <= -(trendStep - EPSILON)) {
              emitBrick(nextOpen, prevClose - trendStep, -1, candle);
              emitted = true;
              safetyCounter += 1;
            } else if (diff >= reversalStep - EPSILON) {
              emitBrick(nextOpen, prevClose + reversalStep, 1, candle);
              emitted = true;
              safetyCounter += 1;
            } else {
              break;
            }
          }
        }
      }

      if (safetyCounter >= MAX_BRICKS_PER_LEG) {
        const snapped = cleanRenkoPrice(Math.round(price / boxSize) * boxSize);
        if (Number.isFinite(snapped) && snapped > 0) {
          prevOpen = snapped;
          prevClose = snapped;
          pendingHigh = snapped;
          pendingLow = snapped;
        }
      }

      if (!emitted) {
        if (price > pendingHigh) pendingHigh = price;
        if (price < pendingLow) pendingLow = price;
      }

      if (bricks.length > maxBricksBudget + 2_000) {
        const dropCount = bricks.length - maxBricksBudget;
        const dropped = bricks.splice(0, dropCount);
        for (const d of dropped) logicalTimeMap.delete(d.logicalTimeSec);
      }
    }
  }

  if (bricks.length > maxBricksBudget) {
    const dropCount = bricks.length - maxBricksBudget;
    const dropped = bricks.splice(0, dropCount);
    for (const d of dropped) logicalTimeMap.delete(d.logicalTimeSec);
    for (let i = 0; i < bricks.length; i += 1) {
      bricks[i].brickIndex = startIndex + i;
    }
  }

  return bricks;
}

/**
 * Tick-Exact Renko Brick Builder from real executed trade prints.
 * Supports Classic, Mean/Median, and Hybrid/UniRenko variants with exact per-brick
 * executed volume, buyVolume, sellVolume, and tradeCount.
 */
export function buildTradeRenkoBricks(
  trades: readonly TimeSalesTradeRecord[],
  boxSize: number | null,
  options?: {
    wicks?: boolean;
    variant?: RenkoVariant;
    unirenkoTrendStep?: number;
    unirenkoReversalStep?: number;
    unirenkoOpenOffsetPct?: number;
    maxBricks?: number;
  },
): RenkoCalculationResult {
  const logicalTimeMap = new Map<number, number>();
  if (boxSize === null || !Number.isFinite(boxSize) || boxSize <= 0 || trades.length === 0) {
    return {
      bricks: [],
      boxSize,
      logicalTimeMap,
      insufficientAtrHistory: boxSize === null,
      resolvedAnchor: null,
    };
  }

  const valid = trades.filter(
    (t) =>
      Number.isFinite(t.timestampMs) &&
      t.timestampMs > 0 &&
      Number.isFinite(t.price) &&
      t.price > 0 &&
      Number.isFinite(t.quantity) &&
      t.quantity >= 0,
  );
  if (valid.length === 0) {
    return { bricks: [], boxSize, logicalTimeMap, insufficientAtrHistory: false, resolvedAnchor: null };
  }
  let sorted = valid;
  for (let i = 1; i < valid.length; i += 1) {
    if (valid[i].timestampMs < valid[i - 1].timestampMs) {
      sorted = valid.slice().sort((a, b) => a.timestampMs - b.timestampMs);
      break;
    }
  }

  const variant: RenkoVariant = options?.variant ?? 'classic';
  const wicks = options?.wicks !== false;
  const maxBricks = options?.maxBricks ?? MAX_TOTAL_RENKO_BRICKS;
  const EPSILON = boxSize * 1e-9;

  const isClassic = variant === 'classic';
  const isMean = variant === 'mean';
  const trendStep = isClassic
    ? boxSize
    : isMean
      ? boxSize * 0.5
      : boxSize * Math.max(0.25, options?.unirenkoTrendStep ?? 1.0);
  const reversalStep = isClassic
    ? boxSize * 2
    : isMean
      ? boxSize * 1.5
      : boxSize * Math.max(0.5, options?.unirenkoReversalStep ?? 2.0);
  const offsetFrac = isClassic
    ? 0
    : isMean
      ? 0.5
      : Math.max(0, Math.min(1, (options?.unirenkoOpenOffsetPct ?? 50) / 100));

  const seed = sorted[0].price;
  const gridAnchor = cleanRenkoPrice(Math.floor((seed + EPSILON) / boxSize) * boxSize);
  const initialAnchor = gridAnchor > 0 ? gridAnchor : cleanRenkoPrice(seed);

  const bricks: RenkoBrick[] = [];
  let prevOpen = initialAnchor;
  let prevClose = initialAnchor;
  let pendingHigh = initialAnchor;
  let pendingLow = initialAnchor;
  let pendingVol = 0;
  let pendingBuy = 0;
  let pendingSell = 0;
  let pendingCount = 0;
  let pendingStartMs = sorted[0].timestampMs;
  let lastDirection: 1 | -1 | 0 = 0;
  let nextLogicalSec = Math.floor(sorted[0].timestampMs / 1000);

  const emitTradeBrick = (open: number, close: number, dir: 1 | -1, tsMs: number) => {
    const cleanOpen = cleanRenkoPrice(open);
    const cleanClose = cleanRenkoPrice(close);
    const high = wicks
      ? cleanRenkoPrice(Math.max(cleanOpen, cleanClose, pendingHigh))
      : cleanRenkoPrice(Math.max(cleanOpen, cleanClose));
    const low = wicks
      ? cleanRenkoPrice(Math.min(cleanOpen, cleanClose, pendingLow))
      : cleanRenkoPrice(Math.min(cleanOpen, cleanClose));
    const baseSec = Math.floor(tsMs / 1000);
    if (baseSec > nextLogicalSec) nextLogicalSec = baseSec;
    bricks.push({
      brickIndex: bricks.length,
      logicalTimeSec: nextLogicalSec,
      sourceTimeMs: tsMs,
      sourceStartMs: pendingStartMs,
      open: cleanOpen,
      high,
      low,
      close: cleanClose,
      volume: pendingVol,
      buyVolume: pendingBuy,
      sellVolume: pendingSell,
      tradeCount: Math.max(1, pendingCount),
      sourceCandleVolume: pendingVol,
      direction: dir,
    });
    logicalTimeMap.set(nextLogicalSec, tsMs);
    nextLogicalSec += 1;
    prevOpen = cleanOpen;
    prevClose = cleanClose;
    pendingHigh = cleanClose;
    pendingLow = cleanClose;
    pendingVol = 0;
    pendingBuy = 0;
    pendingSell = 0;
    pendingCount = 0;
    pendingStartMs = tsMs;
    lastDirection = dir;
  };

  for (let i = 0; i < sorted.length; i += 1) {
    const t = sorted[i];
    const price = t.price;
    const qty = t.quantity;
    if (pendingCount === 0) pendingStartMs = t.timestampMs;
    pendingVol += qty;
    pendingCount += 1;
    if (t.aggressorSide === 'BUY') pendingBuy += qty;
    else if (t.aggressorSide === 'SELL') pendingSell += qty;
    if (price > pendingHigh) pendingHigh = price;
    if (price < pendingLow) pendingLow = price;

    let guard = 0;
    while (guard < 200) {
      const diff = price - prevClose;
      if (lastDirection === 0) {
        if (diff >= boxSize - EPSILON) {
          emitTradeBrick(prevClose, prevClose + boxSize, 1, t.timestampMs);
          guard += 1;
        } else if (diff <= -(boxSize - EPSILON)) {
          emitTradeBrick(prevClose, prevClose - boxSize, -1, t.timestampMs);
          guard += 1;
        } else {
          break;
        }
      } else if (lastDirection === 1) {
        if (diff >= trendStep - EPSILON) {
          const prevBody = Math.abs(prevClose - prevOpen) || boxSize;
          const nextOpen = isClassic ? prevClose : prevClose - prevBody * offsetFrac;
          emitTradeBrick(nextOpen, prevClose + trendStep, 1, t.timestampMs);
          guard += 1;
        } else if (diff <= -(reversalStep - EPSILON)) {
          const prevBody = Math.abs(prevClose - prevOpen) || boxSize;
          const nextOpen = isClassic ? prevClose - boxSize : prevClose - prevBody * offsetFrac;
          const nextClose = isClassic ? nextOpen - boxSize : prevClose - reversalStep;
          emitTradeBrick(nextOpen, nextClose, -1, t.timestampMs);
          guard += 1;
        } else {
          break;
        }
      } else {
        if (diff <= -(trendStep - EPSILON)) {
          const prevBody = Math.abs(prevClose - prevOpen) || boxSize;
          const nextOpen = isClassic ? prevClose : prevClose + prevBody * offsetFrac;
          emitTradeBrick(nextOpen, prevClose - trendStep, -1, t.timestampMs);
          guard += 1;
        } else if (diff >= reversalStep - EPSILON) {
          const prevBody = Math.abs(prevClose - prevOpen) || boxSize;
          const nextOpen = isClassic ? prevClose + boxSize : prevClose + prevBody * offsetFrac;
          const nextClose = isClassic ? nextOpen + boxSize : prevClose + reversalStep;
          emitTradeBrick(nextOpen, nextClose, 1, t.timestampMs);
          guard += 1;
        } else {
          break;
        }
      }
    }

    // If an extreme flash spike hit the per-trade brick guard, resnap cleanly near `price`
    if (guard >= 200) {
      const snapped = cleanRenkoPrice(Math.round(price / boxSize) * boxSize);
      if (Number.isFinite(snapped) && snapped > 0) {
        prevOpen = snapped;
        prevClose = snapped;
        pendingHigh = snapped;
        pendingLow = snapped;
      }
    }
  }

  if (bricks.length > maxBricks) {
    const drop = bricks.length - maxBricks;
    for (let i = 0; i < drop; i += 1) logicalTimeMap.delete(bricks[i].logicalTimeSec);
    bricks.splice(0, drop);
    for (let i = 0; i < bricks.length; i += 1) bricks[i].brickIndex = i;
  }

  return {
    bricks,
    boxSize,
    logicalTimeMap,
    insufficientAtrHistory: false,
    resolvedAnchor: { anchorTimeMs: sorted[0].timestampMs, anchorPrice: initialAnchor },
  };
}

export function calculateRenkoBricks(
  rawCandles: readonly unknown[],
  boxSize: number | null,
  lockedAnchor?: RenkoLockedAnchor | null,
  source: RenkoPriceSource = 'OHLC',
  options?: RenkoCalculationOptions,
): RenkoCalculationResult {
  const logicalTimeMap = new Map<number, number>();
  const { validCandles } = extractValidSortedCandles(rawCandles, options?.alreadyValidated);
  const wicks = Boolean(options?.wicks);
  const variant: RenkoVariant = options?.variant ?? 'classic';

  if (boxSize === null || !Number.isFinite(boxSize) || boxSize <= 0) {
    return {
      bricks: [],
      boxSize: null,
      logicalTimeMap,
      insufficientAtrHistory: boxSize === null,
      resolvedAnchor: null,
    };
  }

  if (validCandles.length === 0) {
    return {
      bricks: [],
      boxSize,
      logicalTimeMap,
      insufficientAtrHistory: false,
      resolvedAnchor: null,
    };
  }

  const EPSILON = boxSize * 1e-9;

  if (variant === 'mean' || variant === 'unirenko') {
    const trendStepMult = options?.unirenkoTrendStep ?? 1.0;
    const revStepMult = options?.unirenkoReversalStep ?? 2.0;
    const openOffsetPct = options?.unirenkoOpenOffsetPct ?? 50;

    if (
      lockedAnchor &&
      Number.isFinite(lockedAnchor.anchorTimeMs) &&
      Number.isFinite(lockedAnchor.anchorPrice) &&
      lockedAnchor.anchorPrice >= 0
    ) {
      const forwardCandles = validCandles.filter((c) => c.openTimeMs >= lockedAnchor.anchorTimeMs);
      if (forwardCandles.length > 0) {
        const olderCandles = validCandles.filter((c) => c.openTimeMs < lockedAnchor.anchorTimeMs);
        const olderBricks =
          olderCandles.length > 0
            ? generateAdaptiveRenkoSegment(
                olderCandles,
                boxSize,
                cleanRenkoPrice(
                  Math.floor(
                    ((source === 'CLOSE' ? olderCandles[0].close : olderCandles[0].open) + EPSILON) /
                      boxSize,
                  ) * boxSize,
                ) || cleanRenkoPrice(olderCandles[0].open),
                Math.floor(olderCandles[0].openTimeMs / 1000),
                logicalTimeMap,
                0,
                source,
                wicks,
                variant,
                trendStepMult,
                revStepMult,
                openOffsetPct,
              )
            : [];
        const minForwardLogicalSec =
          olderBricks.length > 0
            ? olderBricks[olderBricks.length - 1].logicalTimeSec + 1
            : Math.floor(forwardCandles[0].openTimeMs / 1000);
        const forwardLogicalSec = Math.max(
          Math.floor(forwardCandles[0].openTimeMs / 1000),
          minForwardLogicalSec,
        );
        const forwardBricks = generateAdaptiveRenkoSegment(
          forwardCandles,
          boxSize,
          lockedAnchor.anchorPrice,
          forwardLogicalSec,
          logicalTimeMap,
          olderBricks.length,
          source,
          wicks,
          variant,
          trendStepMult,
          revStepMult,
          openOffsetPct,
        );
        let combined = [...olderBricks, ...forwardBricks];
        if (combined.length > MAX_TOTAL_RENKO_BRICKS) {
          const dropCount = combined.length - MAX_TOTAL_RENKO_BRICKS;
          for (let i = 0; i < dropCount; i += 1) {
            logicalTimeMap.delete(combined[i].logicalTimeSec);
          }
          combined = combined.slice(dropCount).map((b, idx) => ({ ...b, brickIndex: idx }));
        }
        return {
          bricks: combined,
          boxSize,
          logicalTimeMap,
          insufficientAtrHistory: false,
          resolvedAnchor: lockedAnchor,
        };
      }
    }

    const anchorSeedPrice = source === 'CLOSE' ? validCandles[0].close : validCandles[0].open;
    const gridAnchor = cleanRenkoPrice(Math.floor((anchorSeedPrice + EPSILON) / boxSize) * boxSize);
    const initialAnchorPrice = gridAnchor > 0 ? gridAnchor : cleanRenkoPrice(anchorSeedPrice);
    const bricks = generateAdaptiveRenkoSegment(
      validCandles,
      boxSize,
      initialAnchorPrice,
      Math.floor(validCandles[0].openTimeMs / 1000),
      logicalTimeMap,
      0,
      source,
      wicks,
      variant,
      trendStepMult,
      revStepMult,
      openOffsetPct,
    );
    return {
      bricks,
      boxSize,
      logicalTimeMap,
      insufficientAtrHistory: false,
      resolvedAnchor: { anchorTimeMs: validCandles[0].openTimeMs, anchorPrice: initialAnchorPrice },
    };
  }

  if (
    lockedAnchor &&
    Number.isFinite(lockedAnchor.anchorTimeMs) &&
    Number.isFinite(lockedAnchor.anchorPrice) &&
    lockedAnchor.anchorPrice >= 0
  ) {
    const forwardCandles = validCandles.filter(
      (c) => c.openTimeMs >= lockedAnchor.anchorTimeMs,
    );
    if (forwardCandles.length > 0) {
      const olderCandles = validCandles.filter(
        (c) => c.openTimeMs < lockedAnchor.anchorTimeMs,
      );
      const olderBricks =
        olderCandles.length > 0
          ? generateRenkoSegment(
              olderCandles,
              boxSize,
              cleanRenkoPrice(
                Math.floor(
                  ((source === 'CLOSE' ? olderCandles[0].close : olderCandles[0].open) + EPSILON) /
                    boxSize,
                ) * boxSize,
              ) || cleanRenkoPrice(olderCandles[0].open),
              Math.floor(olderCandles[0].openTimeMs / 1000),
              logicalTimeMap,
              0,
              source,
              wicks,
            )
          : [];
      const minForwardLogicalSec =
        olderBricks.length > 0
          ? olderBricks[olderBricks.length - 1].logicalTimeSec + 1
          : Math.floor(forwardCandles[0].openTimeMs / 1000);
      const forwardLogicalSec = Math.max(
        Math.floor(forwardCandles[0].openTimeMs / 1000),
        minForwardLogicalSec,
      );
      const forwardBricks = generateRenkoSegment(
        forwardCandles,
        boxSize,
        lockedAnchor.anchorPrice,
        forwardLogicalSec,
        logicalTimeMap,
        olderBricks.length,
        source,
        wicks,
      );

      let combined = [...olderBricks, ...forwardBricks];
      if (combined.length > MAX_TOTAL_RENKO_BRICKS) {
        const dropCount = combined.length - MAX_TOTAL_RENKO_BRICKS;
        for (let i = 0; i < dropCount; i += 1) {
          logicalTimeMap.delete(combined[i].logicalTimeSec);
        }
        combined = combined.slice(dropCount).map((b, idx) => ({ ...b, brickIndex: idx }));
      }
      return {
        bricks: combined,
        boxSize,
        logicalTimeMap,
        insufficientAtrHistory: false,
        resolvedAnchor: lockedAnchor,
      };
    }
  }

  // Grid-aligned anchor on the global { k * boxSize } lattice (never collapse to 0 when boxSize > price)
  const anchorSeedPrice = source === 'CLOSE' ? validCandles[0].close : validCandles[0].open;
  const gridAnchor = cleanRenkoPrice(Math.floor((anchorSeedPrice + EPSILON) / boxSize) * boxSize);
  const initialAnchorPrice = gridAnchor > 0 ? gridAnchor : cleanRenkoPrice(anchorSeedPrice);
  const resolvedAnchor: RenkoLockedAnchor = {
    anchorTimeMs: validCandles[0].openTimeMs,
    anchorPrice: initialAnchorPrice,
  };
  const bricks = generateRenkoSegment(
    validCandles,
    boxSize,
    initialAnchorPrice,
    Math.floor(validCandles[0].openTimeMs / 1000),
    logicalTimeMap,
    0,
    source,
    wicks,
  );

  return {
    bricks,
    boxSize,
    logicalTimeMap,
    insufficientAtrHistory: false,
    resolvedAnchor,
  };
}
