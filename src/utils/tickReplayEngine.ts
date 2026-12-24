import type { CanonicalCandle, Timeframe } from '../types/market';
import { getNominalTimeframeDurationSec } from './timeframe';

export type ReplayGranularity = 'bar' | 'subbar' | 'tick';
export type ReplaySubBarSource = 'real' | 'synthetic';

export interface ReplayMicroTick {
  tickIndex: number;
  totalTicks: number;
  timestampMs: number;
  price: number;
  /** Previous step price before this step (for accurate single-step SL/TP evaluation) */
  prevPrice: number;
  /** Single-step high (excludes historical earlier highs inside the same bar so no phantom SL/TP fills) */
  stepHigh: number;
  /** Single-step low (excludes historical earlier lows inside the same bar so no phantom SL/TP fills) */
  stepLow: number;
  volume: number;
  aggressorSide: 'BUY' | 'SELL';
  /** Running OHLCV snapshot after this tick is applied */
  formingCandle: CanonicalCandle;
  /** Whether this step came from real lower-timeframe historical candles or synthetic OHLC interpolation */
  source?: ReplaySubBarSource;
  /** 0-based index of the real sub-bar (e.g. minute 0..14 inside a 15m candle) */
  subBarIndex?: number;
  /** Total sub-bars inside the parent candle (e.g. 15 for 1m inside 15m) */
  totalSubBars?: number;
}

/**
 * Computes exact duration in ms of a single candle from its timeframe (immune to weekend/holiday gaps
 * and exact for 28/29/30/31-day calendar months like '1M').
 */
export function resolveCandleDurationMs(candle: Pick<CanonicalCandle, 'openTimeMs' | 'timeframe'>, fallbackMs = 60_000): number {
  const tf = String(candle.timeframe || '').trim();
  const monthMatch = /^(\d+)M$/.exec(tf);
  if (monthMatch) {
    const months = Math.max(1, Number(monthMatch[1]));
    const d = new Date(candle.openTimeMs);
    const nextMonthMs = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth() + months,
      d.getUTCDate(),
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
    );
    if (Number.isFinite(nextMonthMs) && nextMonthMs > candle.openTimeMs) {
      return nextMonthMs - candle.openTimeMs;
    }
  }
  const nominalSec = getNominalTimeframeDurationSec(tf);
  if (nominalSec && Number.isFinite(nominalSec) && nominalSec > 0) {
    return nominalSec * 1000;
  }
  return Math.max(1_000, fallbackMs);
}

/**
 * Maps a chart's active parent timeframe to TradingView-style real sub-bar replay granularity:
 * - 1W -> 4h, 1D -> 1h, 4h..12h -> 15m, 1h..3h -> 5m, 2m..45m -> 1m, <=1m -> null (smooth micro-ticks).
 */
export function resolveSubBarTimeframe(parentTimeframe: Timeframe | string): Timeframe | null {
  const sec = getNominalTimeframeDurationSec(parentTimeframe);
  if (!sec || !Number.isFinite(sec) || sec <= 60) {
    return null;
  }
  if (sec >= 7 * 86400) return '4h';
  if (sec >= 86400) return '1h';
  if (sec >= 4 * 3600) return '15m';
  if (sec >= 3600) return '5m';
  return '1m';
}

/**
 * O(log N) binary-search slice of sorted lower-timeframe sub-candles strictly within
 * `[parentOpenMs, parentEndMs)`.
 */
export function sliceSubBarsForParent(
  parentOpenMs: number,
  parentEndMs: number,
  sortedSubCandles: readonly CanonicalCandle[],
): CanonicalCandle[] {
  const n = sortedSubCandles.length;
  if (n === 0 || !(parentEndMs > parentOpenMs)) return [];
  if (
    sortedSubCandles[n - 1].openTimeMs < parentOpenMs ||
    sortedSubCandles[0].openTimeMs >= parentEndMs
  ) {
    return [];
  }
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedSubCandles[mid].openTimeMs < parentOpenMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const out: CanonicalCandle[] = [];
  for (let i = lo; i < n; i += 1) {
    const c = sortedSubCandles[i];
    if (c.openTimeMs >= parentEndMs) break;
    if (
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close)
    ) {
      out.push(c);
    }
  }
  return out;
}

/**
 * Reconstructs a deterministic, realistic intra-bar micro-tick sequence from a CanonicalCandle.
 * Guarantees exact OHLCV preservation and weekend/holiday-safe timestamps.
 */
export function buildIntraBarTicks(
  candle: CanonicalCandle,
  ticksPerBar = 12,
  barDurationMs?: number,
): ReplayMicroTick[] {
  const steps = Math.max(4, Math.min(60, Math.floor(ticksPerBar)));
  const { open, high, low, close } = candle;
  const totalVol = Number.isFinite(candle.volume) && candle.volume > 0 ? candle.volume : steps;
  const safeHigh = Math.max(open, high, low, close);
  const safeLow = Math.min(open, high, low, close);
  const isBullish = close >= open;

  const firstExtreme = isBullish ? safeLow : safeHigh;
  const secondExtreme = isBullish ? safeHigh : safeLow;

  const idxFirst = Math.max(1, Math.floor(steps * 0.28));
  const idxSecond = Math.max(idxFirst + 1, Math.floor(steps * 0.72));
  const lastIdx = steps - 1;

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

  const weights = new Array<number>(steps);
  let weightSum = 0;
  for (let i = 0; i < steps; i += 1) {
    const isKey = i === 0 || i === idxFirst || i === idxSecond || i === lastIdx;
    const w = isKey ? 1.45 : 0.85;
    weights[i] = w;
    weightSum += w;
  }

  // Always derive duration from candle's nominal timeframe first so weekend/holiday gaps never distort timestamps
  const dur = resolveCandleDurationMs(candle, barDurationMs ?? 60_000);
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
      prevPrice,
      stepHigh: Math.max(prevPrice, price),
      stepLow: Math.min(prevPrice, price),
      volume: tickVol,
      aggressorSide,
      formingCandle,
      source: 'synthetic',
      subBarIndex: i,
      totalSubBars: steps,
    });
  }

  return ticks;
}

/**
 * Builds TradingView-style Multi-Timeframe Sub-Bar Smooth Replay ticks for `parentCandle`
 * using real lower-timeframe candles (`sortedSubCandles`, e.g. real 1m candles inside a 15m bar).
 *
 * Guarantees:
 * - Strictly monotonic timestamps derived from each sub-bar's actual timeframe (never overflows into next sub-bar)
 * - Single-step `stepHigh`/`stepLow` isolated per step so Paper Trading SL/TP never phantom-fills on earlier bar extremes
 * - Exact parent OHLCV reconciliation on the final step (zero drift vs closed parent candle)
 * - Seamless synthetic fallback when real sub-bars are unavailable
 */
export function buildSubBarReplayTicks(
  parentCandle: CanonicalCandle,
  sortedSubCandles: readonly CanonicalCandle[],
  parentDurationMs?: number,
  fallbackTicksPerBar = 12,
): { ticks: ReplayMicroTick[]; source: ReplaySubBarSource } {
  const dur = resolveCandleDurationMs(parentCandle, parentDurationMs ?? 60_000);
  const parentEndMs = parentCandle.openTimeMs + dur;
  const subBars = sliceSubBarsForParent(
    parentCandle.openTimeMs,
    parentEndMs,
    sortedSubCandles,
  );

  if (subBars.length === 0) {
    return {
      ticks: buildIntraBarTicks(parentCandle, Math.max(8, fallbackTicksPerBar), dur),
      source: 'synthetic',
    };
  }

  const parentOpen = parentCandle.open;
  const parentSafeHigh = Math.max(parentCandle.open, parentCandle.high, parentCandle.low, parentCandle.close);
  const parentSafeLow = Math.min(parentCandle.open, parentCandle.high, parentCandle.low, parentCandle.close);
  const parentTotalVol =
    Number.isFinite(parentCandle.volume) && parentCandle.volume > 0 ? parentCandle.volume : 0;

  const subVolTotal = subBars.reduce(
    (acc, s) => acc + (Number.isFinite(s.volume) && s.volume > 0 ? s.volume : 0),
    0,
  );
  const volScale =
    parentTotalVol > 0 && subVolTotal > 0 ? parentTotalVol / subVolTotal : 1;

  const stepsPerSubBar = subBars.length <= 6 ? 3 : subBars.length <= 18 ? 2 : 1;

  interface RawStep {
    price: number;
    touchHigh: number;
    touchLow: number;
    vol: number;
    timestampMs: number;
    subBarIndex: number;
  }

  const rawSteps: RawStep[] = [];
  const totalSubBars = subBars.length;

  for (let sIdx = 0; sIdx < totalSubBars; sIdx += 1) {
    const sub = subBars[sIdx];
    const nextSub = sIdx + 1 < totalSubBars ? subBars[sIdx + 1] : null;
    const nominalSubDurMs = resolveCandleDurationMs(sub, Math.max(1_000, Math.floor(dur / Math.max(1, totalSubBars))));
    // Cap each sub-bar's visual span to never cross into the next sub-bar or past parentEndMs
    const maxAllowedSpanMs = nextSub
      ? Math.max(1_000, nextSub.openTimeMs - sub.openTimeMs - 1)
      : Math.max(1_000, parentEndMs - sub.openTimeMs - 1);
    const subSpanMs = Math.min(nominalSubDurMs, maxAllowedSpanMs);

    const subHi = Math.max(sub.open, sub.high, sub.low, sub.close);
    const subLo = Math.min(sub.open, sub.high, sub.low, sub.close);
    const subBull = sub.close >= sub.open;
    const subVol =
      subVolTotal > 0
        ? Math.max(0, (Number.isFinite(sub.volume) ? sub.volume : 0) * volScale)
        : parentTotalVol / totalSubBars;

    if (stepsPerSubBar === 3) {
      const firstExt = subBull ? subLo : subHi;
      const secondExt = subBull ? subHi : subLo;
      rawSteps.push(
        {
          price: firstExt,
          touchHigh: Math.max(sub.open, firstExt),
          touchLow: Math.min(sub.open, firstExt),
          vol: subVol * 0.3,
          timestampMs: sub.openTimeMs + Math.floor(subSpanMs * 0.25),
          subBarIndex: sIdx,
        },
        {
          price: secondExt,
          touchHigh: Math.max(firstExt, secondExt),
          touchLow: Math.min(firstExt, secondExt),
          vol: subVol * 0.4,
          timestampMs: sub.openTimeMs + Math.floor(subSpanMs * 0.65),
          subBarIndex: sIdx,
        },
        {
          price: sub.close,
          touchHigh: Math.max(secondExt, sub.close),
          touchLow: Math.min(secondExt, sub.close),
          vol: subVol * 0.3,
          timestampMs: sub.openTimeMs + Math.floor(subSpanMs * 0.95),
          subBarIndex: sIdx,
        },
      );
    } else if (stepsPerSubBar === 2) {
      const midTarget = subBull
        ? Math.abs(subLo - sub.open) > Math.abs(subHi - sub.close)
          ? subLo
          : subHi
        : Math.abs(subHi - sub.open) > Math.abs(subLo - sub.close)
          ? subHi
          : subLo;
      rawSteps.push(
        {
          price: midTarget,
          touchHigh: Math.max(sub.open, midTarget),
          touchLow: Math.min(sub.open, midTarget),
          vol: subVol * 0.48,
          timestampMs: sub.openTimeMs + Math.floor(subSpanMs * 0.45),
          subBarIndex: sIdx,
        },
        {
          price: sub.close,
          touchHigh: subHi,
          touchLow: subLo,
          vol: subVol * 0.52,
          timestampMs: sub.openTimeMs + Math.floor(subSpanMs * 0.95),
          subBarIndex: sIdx,
        },
      );
    } else {
      rawSteps.push({
        price: sub.close,
        touchHigh: subHi,
        touchLow: subLo,
        vol: subVol,
        timestampMs: sub.openTimeMs + Math.floor(subSpanMs * 0.95),
        subBarIndex: sIdx,
      });
    }
  }

  const totalTicks = rawSteps.length;
  const ticks: ReplayMicroTick[] = new Array(totalTicks);
  let runningHigh = parentOpen;
  let runningLow = parentOpen;
  let runningVol = 0;
  let lastTimestampMs = parentCandle.openTimeMs;

  for (let i = 0; i < totalTicks; i += 1) {
    const step = rawSteps[i];
    const isLast = i === totalTicks - 1;
    const prevPrice = i > 0 ? ticks[i - 1].price : parentOpen;

    const clampedHigh = Math.min(parentSafeHigh, Math.max(parentSafeLow, step.touchHigh));
    const clampedLow = Math.max(parentSafeLow, Math.min(parentSafeHigh, step.touchLow));
    const clampedPrice = Math.max(parentSafeLow, Math.min(parentSafeHigh, step.price));

    if (clampedHigh > runningHigh) runningHigh = clampedHigh;
    if (clampedLow < runningLow) runningLow = clampedLow;
    if (clampedPrice > runningHigh) runningHigh = clampedPrice;
    if (clampedPrice < runningLow) runningLow = clampedPrice;

    const tickVol = isLast
      ? Math.max(0, parentTotalVol > 0 ? parentTotalVol - runningVol : step.vol)
      : step.vol;
    runningVol = isLast && parentTotalVol > 0 ? parentTotalVol : runningVol + tickVol;

    const finalPrice = isLast ? parentCandle.close : clampedPrice;
    const stepHigh = Math.max(
      prevPrice,
      finalPrice,
      clampedHigh,
      isLast && parentSafeHigh > runningHigh ? parentSafeHigh : -Infinity,
    );
    const stepLow = Math.min(
      prevPrice,
      finalPrice,
      clampedLow,
      isLast && parentSafeLow < runningLow ? parentSafeLow : Infinity,
    );
    const monotonicTs = Math.max(lastTimestampMs, step.timestampMs);
    lastTimestampMs = monotonicTs;

    const aggressorSide: 'BUY' | 'SELL' =
      finalPrice > prevPrice
        ? 'BUY'
        : finalPrice < prevPrice
          ? 'SELL'
          : parentCandle.close >= parentOpen
            ? 'BUY'
            : 'SELL';

    const formingCandle: CanonicalCandle = {
      ...parentCandle,
      open: parentOpen,
      high: isLast ? parentSafeHigh : runningHigh,
      low: isLast ? parentSafeLow : runningLow,
      close: finalPrice,
      volume: runningVol,
      isComplete: isLast ? parentCandle.isComplete : false,
    };

    ticks[i] = {
      tickIndex: i,
      totalTicks,
      timestampMs: monotonicTs,
      price: finalPrice,
      prevPrice,
      stepHigh,
      stepLow,
      volume: tickVol,
      aggressorSide,
      formingCandle,
      source: 'real',
      subBarIndex: step.subBarIndex,
      totalSubBars,
    };
  }

  return { ticks, source: 'real' };
}
