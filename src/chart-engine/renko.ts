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
   */
  volume: null;
  /**
   * Preserves the aggregate volume of the source canonical candle without duplicating
   * it into per-brick volume histogram bars.
   */
  sourceCandleVolume: number;
  direction: 1 | -1;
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
  const inferredStepMs = candles[1].openTimeMs - candles[0].openTimeMs;
  if (inferredStepMs >= bucketMs) {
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

export function calculateRenkoBricks(
  rawCandles: readonly unknown[],
  boxSize: number | null,
  lockedAnchor?: RenkoLockedAnchor | null,
  source: RenkoPriceSource = 'OHLC',
  options?: { alreadyValidated?: boolean; wicks?: boolean },
): RenkoCalculationResult {
  const logicalTimeMap = new Map<number, number>();
  const { validCandles } = extractValidSortedCandles(rawCandles, options?.alreadyValidated);
  const wicks = Boolean(options?.wicks);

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
              ),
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
