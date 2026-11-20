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
  RenkoBoxMethod,
  RenkoLockedAnchor,
  RenkoPriceSource,
} from '../types/market';
import { transformCanonicalCandles } from './data-transformer';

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
): number | null {
  const { validCandles } = transformCanonicalCandles(rawCandles);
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

export function buildRenkoAtrLockKey(
  candles: readonly CanonicalCandle[],
  atrPeriod: number,
  atrMultiplier = 1.0,
  seriesKey?: string,
): string | null {
  const first = candles[0];
  const baseKey = seriesKey || (first ? `${first.instrumentId ?? first.symbol}|${first.timeframe}` : '');
  if (!baseKey) return null;
  const safePeriod = Math.max(1, Math.floor(atrPeriod));
  const safeMult =
    typeof atrMultiplier === 'number' && Number.isFinite(atrMultiplier) && atrMultiplier > 0
      ? Number(atrMultiplier.toFixed(4))
      : 1;
  return `${baseKey}|${safePeriod}|${safeMult}`;
}

/**
 * Resolves the effective Renko brick size according to the active sizing mode:
 * - `FIXED`: uses `configuredBoxSize` (must be > 0).
 * - `ATR`: uses locked ATR box size when present, otherwise computes `ATR(atrPeriod) * atrMultiplier`
 *   via Wilder's smoothing over completed candles.
 */
export function resolveEffectiveRenkoBoxSize(options: {
  candles: readonly CanonicalCandle[];
  method: RenkoBoxMethod;
  configuredBoxSize: number;
  atrPeriod: number;
  atrMultiplier?: number;
  pipSize?: number;
  lockedAtrBoxes?: Readonly<Record<string, number>>;
  seriesKey?: string;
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
    );
    const locked = lockKey ? options.lockedAtrBoxes?.[lockKey] : undefined;
    if (typeof locked === 'number' && Number.isFinite(locked) && locked > 0) {
      return locked;
    }

    const atr = calculateWilderAtr(options.candles, options.atrPeriod);
    if (atr === null) {
      return null;
    }
    const atrBoxSize = atr * multiplier;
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

function generateRenkoSegment(
  candles: readonly CanonicalCandle[],
  boxSize: number,
  initialAnchorPrice: number,
  initialLogicalSec: number,
  logicalTimeMap: Map<number, number>,
  startIndex: number,
  source: RenkoPriceSource = 'OHLC',
): RenkoBrick[] {
  const EPSILON = boxSize * 1e-9;
  const MAX_BRICKS_PER_LEG = 5000;

  const bricks: RenkoBrick[] = [];
  let lastBrickClose = initialAnchorPrice;
  let lastDirection: 1 | -1 | 0 = 0;
  let nextLogicalSec = initialLogicalSec;

  for (const candle of candles) {
    const baseSec = Math.floor(candle.openTimeMs / 1000);
    if (baseSec > nextLogicalSec) {
      nextLogicalSec = baseSec;
    }

    const traversalPrices =
      source === 'CLOSE' ? [candle.close] : getDeterministicOhlcTraversalPath(candle);

    for (const price of traversalPrices) {
      let safetyCounter = 0;

      while (safetyCounter < MAX_BRICKS_PER_LEG) {
        const diff = price - lastBrickClose;

        if (lastDirection === 0) {
          if (diff >= boxSize - EPSILON) {
            const brickOpen = lastBrickClose;
            const brickClose = brickOpen + boxSize;
            bricks.push({
              brickIndex: startIndex + bricks.length,
              logicalTimeSec: nextLogicalSec,
              sourceTimeMs: candle.openTimeMs,
              open: brickOpen,
              high: brickClose,
              low: brickOpen,
              close: brickClose,
              volume: null,
              sourceCandleVolume: candle.volume,
              direction: 1,
            });
            logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
            nextLogicalSec += 1;
            lastBrickClose = brickClose;
            lastDirection = 1;
            safetyCounter += 1;
          } else if (diff <= -(boxSize - EPSILON)) {
            const brickOpen = lastBrickClose;
            const brickClose = brickOpen - boxSize;
            bricks.push({
              brickIndex: startIndex + bricks.length,
              logicalTimeSec: nextLogicalSec,
              sourceTimeMs: candle.openTimeMs,
              open: brickOpen,
              high: brickOpen,
              low: brickClose,
              close: brickClose,
              volume: null,
              sourceCandleVolume: candle.volume,
              direction: -1,
            });
            logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
            nextLogicalSec += 1;
            lastBrickClose = brickClose;
            lastDirection = -1;
            safetyCounter += 1;
          } else {
            break;
          }
        } else if (lastDirection === 1) {
          if (diff >= boxSize - EPSILON) {
            const brickOpen = lastBrickClose;
            const brickClose = brickOpen + boxSize;
            bricks.push({
              brickIndex: startIndex + bricks.length,
              logicalTimeSec: nextLogicalSec,
              sourceTimeMs: candle.openTimeMs,
              open: brickOpen,
              high: brickClose,
              low: brickOpen,
              close: brickClose,
              volume: null,
              sourceCandleVolume: candle.volume,
              direction: 1,
            });
            logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
            nextLogicalSec += 1;
            lastBrickClose = brickClose;
            safetyCounter += 1;
          } else if (diff <= -(2 * boxSize - EPSILON)) {
            const brickOpen = lastBrickClose - boxSize;
            const brickClose = brickOpen - boxSize;
            bricks.push({
              brickIndex: startIndex + bricks.length,
              logicalTimeSec: nextLogicalSec,
              sourceTimeMs: candle.openTimeMs,
              open: brickOpen,
              high: brickOpen,
              low: brickClose,
              close: brickClose,
              volume: null,
              sourceCandleVolume: candle.volume,
              direction: -1,
            });
            logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
            nextLogicalSec += 1;
            lastBrickClose = brickClose;
            lastDirection = -1;
            safetyCounter += 1;
          } else {
            break;
          }
        } else {
          if (diff <= -(boxSize - EPSILON)) {
            const brickOpen = lastBrickClose;
            const brickClose = brickOpen - boxSize;
            bricks.push({
              brickIndex: startIndex + bricks.length,
              logicalTimeSec: nextLogicalSec,
              sourceTimeMs: candle.openTimeMs,
              open: brickOpen,
              high: brickOpen,
              low: brickClose,
              close: brickClose,
              volume: null,
              sourceCandleVolume: candle.volume,
              direction: -1,
            });
            logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
            nextLogicalSec += 1;
            lastBrickClose = brickClose;
            safetyCounter += 1;
          } else if (diff >= 2 * boxSize - EPSILON) {
            const brickOpen = lastBrickClose + boxSize;
            const brickClose = brickOpen + boxSize;
            bricks.push({
              brickIndex: startIndex + bricks.length,
              logicalTimeSec: nextLogicalSec,
              sourceTimeMs: candle.openTimeMs,
              open: brickOpen,
              high: brickClose,
              low: brickOpen,
              close: brickClose,
              volume: null,
              sourceCandleVolume: candle.volume,
              direction: 1,
            });
            logicalTimeMap.set(nextLogicalSec, candle.openTimeMs);
            nextLogicalSec += 1;
            lastBrickClose = brickClose;
            lastDirection = 1;
            safetyCounter += 1;
          } else {
            break;
          }
        }
      }
    }
  }

  return bricks;
}

export function calculateRenkoBricks(
  rawCandles: readonly unknown[],
  boxSize: number | null,
  lockedAnchor?: RenkoLockedAnchor | null,
  source: RenkoPriceSource = 'OHLC',
): RenkoCalculationResult {
  const logicalTimeMap = new Map<number, number>();
  const { validCandles } = transformCanonicalCandles(rawCandles);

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
    lockedAnchor.anchorPrice > 0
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
              Math.floor(
                ((source === 'CLOSE' ? olderCandles[0].close : olderCandles[0].open) + EPSILON) /
                  boxSize,
              ) * boxSize,
              Math.floor(olderCandles[0].openTimeMs / 1000),
              logicalTimeMap,
              0,
              source,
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
      );

      return {
        bricks: [...olderBricks, ...forwardBricks],
        boxSize,
        logicalTimeMap,
        insufficientAtrHistory: false,
        resolvedAnchor: lockedAnchor,
      };
    }
  }

  // Grid-aligned anchor on the global { k * boxSize } lattice
  const anchorSeedPrice = source === 'CLOSE' ? validCandles[0].close : validCandles[0].open;
  const initialAnchorPrice =
    Math.floor((anchorSeedPrice + EPSILON) / boxSize) * boxSize;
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
  );

  return {
    bricks,
    boxSize,
    logicalTimeMap,
    insufficientAtrHistory: false,
    resolvedAnchor,
  };
}
