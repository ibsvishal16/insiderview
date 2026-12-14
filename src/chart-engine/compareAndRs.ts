import type { UTCTimestamp } from '../tv-engine';
import type { CanonicalCandle } from '../types/market';

export interface AlignedBenchmarkPoint {
  timeSec: UTCTimestamp;
  primaryClose: number;
  benchmarkClose: number;
}

export interface CompareOverlaySeriesResult {
  points: Array<{ time: UTCTimestamp; value: number }>;
  latestBenchmarkReturnPct: number;
  latestPrimaryReturnPct: number;
  latestOutperformancePct: number;
}

export interface MansfieldRsSeriesResult {
  rsLine: Array<{ time: UTCTimestamp; value: number }>;
  rsHistogram: Array<{ time: UTCTimestamp; value: number; color: string }>;
  signalLine: Array<{ time: UTCTimestamp; value: number }>;
  zeroLine: Array<{ time: UTCTimestamp; value: number }>;
  latestRsValue: number;
  effectiveMaPeriod: number;
}

/**
 * Causally aligns benchmark closes to primary chart candle timestamps.
 * Never looks ahead: for each primary bar at time T, uses the latest benchmark bar <= T.
 */
export function alignBenchmarkCloses(
  primaryCandles: readonly CanonicalCandle[],
  benchmarkCandles: readonly CanonicalCandle[],
): AlignedBenchmarkPoint[] {
  if (primaryCandles.length === 0 || benchmarkCandles.length === 0) return [];
  const sortedBench = [...benchmarkCandles]
    .filter((c) => Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.openTimeMs - b.openTimeMs);
  if (sortedBench.length === 0) return [];

  const aligned: AlignedBenchmarkPoint[] = [];
  let bIdx = 0;
  let lastSec = -Infinity;

  for (let i = 0; i < primaryCandles.length; i += 1) {
    const p = primaryCandles[i];
    if (!Number.isFinite(p.openTimeMs) || !Number.isFinite(p.close) || p.close <= 0) continue;
    const pSec = Math.floor(p.openTimeMs / 1000) as UTCTimestamp;
    if (Number(pSec) <= lastSec) continue;

    while (bIdx + 1 < sortedBench.length && sortedBench[bIdx + 1].openTimeMs <= p.openTimeMs) {
      bIdx += 1;
    }

    // If primary starts slightly earlier than first benchmark bar, skip until benchmark starts
    if (sortedBench[bIdx].openTimeMs > p.openTimeMs) {
      continue;
    }

    aligned.push({
      timeSec: pSec,
      primaryClose: p.close,
      benchmarkClose: sortedBench[bIdx].close,
    });
    lastSec = Number(pSec);
  }

  return aligned;
}

/**
 * Computes Compare Symbol Overlay curve:
 * - `rebased`: scales benchmark curve so it starts at primary's first aligned close (zero axis distortion)
 * - `percent`: cumulative % change of benchmark from start of aligned range (for dedicated % overlay scale)
 */
export function computeCompareOverlaySeries(
  primaryCandles: readonly CanonicalCandle[],
  benchmarkCandles: readonly CanonicalCandle[],
  mode: 'rebased' | 'percent' = 'rebased',
): CompareOverlaySeriesResult | null {
  const aligned = alignBenchmarkCloses(primaryCandles, benchmarkCandles);
  if (aligned.length < 2) return null;

  const basePrimary = aligned[0].primaryClose;
  const baseBenchmark = aligned[0].benchmarkClose;
  if (basePrimary <= 0 || baseBenchmark <= 0) return null;

  const points: Array<{ time: UTCTimestamp; value: number }> = [];
  for (let i = 0; i < aligned.length; i += 1) {
    const pt = aligned[i];
    const value =
      mode === 'percent'
        ? ((pt.benchmarkClose - baseBenchmark) / baseBenchmark) * 100
        : basePrimary * (pt.benchmarkClose / baseBenchmark);
    if (Number.isFinite(value)) {
      points.push({ time: pt.timeSec, value });
    }
  }
  if (points.length === 0) return null;

  const last = aligned[aligned.length - 1];
  const latestPrimaryReturnPct = ((last.primaryClose - basePrimary) / basePrimary) * 100;
  const latestBenchmarkReturnPct = ((last.benchmarkClose - baseBenchmark) / baseBenchmark) * 100;

  return {
    points,
    latestPrimaryReturnPct,
    latestBenchmarkReturnPct,
    latestOutperformancePct: latestPrimaryReturnPct - latestBenchmarkReturnPct,
  };
}

/**
 * Institutional Mansfield Relative Strength (Stan Weinstein):
 *   RP(t) = PrimaryClose(t) / BenchmarkClose(t)
 *   MansfieldRS(t) = ((RP(t) / SMA(RP, N)) - 1) * 100
 * Positive (> 0) = outperforming benchmark (market leader).
 * Negative (< 0) = underperforming benchmark (laggard).
 */
export function computeMansfieldRsSeries(
  primaryCandles: readonly CanonicalCandle[],
  benchmarkCandles: readonly CanonicalCandle[],
  maPeriod = 52,
  signalPeriod = 10,
): MansfieldRsSeriesResult | null {
  const aligned = alignBenchmarkCloses(primaryCandles, benchmarkCandles);
  if (aligned.length < 5) return null;

  const clampedReq = Math.max(5, Math.min(250, Math.round(maPeriod || 52)));
  const effectiveMaPeriod =
    aligned.length >= clampedReq
      ? clampedReq
      : Math.max(3, Math.floor(aligned.length / 2));
  const effectiveSignal = Math.max(2, Math.min(50, Math.round(signalPeriod || 10)));

  const ratios: number[] = aligned.map((pt) => pt.primaryClose / pt.benchmarkClose);
  const rsLine: Array<{ time: UTCTimestamp; value: number }> = [];
  const rsHistogram: Array<{ time: UTCTimestamp; value: number; color: string }> = [];
  const zeroLine: Array<{ time: UTCTimestamp; value: number }> = [];

  let rollingSum = 0;
  for (let i = 0; i < ratios.length; i += 1) {
    rollingSum += ratios[i];
    if (i >= effectiveMaPeriod) {
      rollingSum -= ratios[i - effectiveMaPeriod];
    }
    if (i >= effectiveMaPeriod - 1) {
      const sma = rollingSum / effectiveMaPeriod;
      if (sma > 0 && Number.isFinite(sma)) {
        const rsVal = (ratios[i] / sma - 1) * 100;
        if (Number.isFinite(rsVal)) {
          const time = aligned[i].timeSec;
          rsLine.push({ time, value: rsVal });
          rsHistogram.push({
            time,
            value: rsVal,
            color: rsVal >= 0 ? 'rgba(16, 185, 129, 0.35)' : 'rgba(244, 63, 94, 0.35)',
          });
          zeroLine.push({ time, value: 0 });
        }
      }
    }
  }

  if (rsLine.length === 0) return null;

  // Signal SMA over RS Line
  const signalLine: Array<{ time: UTCTimestamp; value: number }> = [];
  let sigSum = 0;
  for (let i = 0; i < rsLine.length; i += 1) {
    sigSum += rsLine[i].value;
    if (i >= effectiveSignal) {
      sigSum -= rsLine[i - effectiveSignal].value;
    }
    if (i >= effectiveSignal - 1) {
      signalLine.push({
        time: rsLine[i].time,
        value: sigSum / effectiveSignal,
      });
    }
  }

  return {
    rsLine,
    rsHistogram,
    signalLine,
    zeroLine,
    latestRsValue: rsLine[rsLine.length - 1].value,
    effectiveMaPeriod,
  };
}
