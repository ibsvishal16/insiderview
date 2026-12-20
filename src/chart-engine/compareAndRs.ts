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
