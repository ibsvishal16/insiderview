import {
  DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
  type CanonicalCandle,
  type ChartIcebergMarker,
  type ChartSweepMarker,
  type FootprintCandle,
  type OrderflowMarkersSettings,
} from '../types/market';
import { computeCandleOrderFlowMetrics } from '../chart-engine/footprint';

export interface ChartAbsorptionMarker {
  candleOpenMs: number;
  timeSec: number;
  price: number;
  kind: 'SUPPORT' | 'RESISTANCE';
  volume: number;
  delta: number;
  strength: number; // 0.3 .. 1.0
  source: 'footprint' | 'ohlc';
}

export interface ChartDeltaDivergenceMarker {
  candleOpenMs: number;
  timeSec: number;
  price: number;
  direction: 'BULLISH' | 'BEARISH';
  delta: number;
  volume: number;
  strength: number; // 0.35 .. 1.0
  source: 'footprint' | 'ohlc';
}

export interface ChartHistoricalSweepMarker {
  candleOpenMs: number;
  timeSec: number;
  price: number;
  side: 'BUY' | 'SELL';
  levelsSwept: number;
  volume: number;
  source: 'footprint' | 'ohlc';
}

export interface ChartSpeedBurstHighlight {
  candleOpenMs: number;
  timeSec: number;
  high: number;
  low: number;
  side: 'BUY' | 'SELL';
  paceRatio: number; // e.g., 2.4x median
  intensity: number; // 0.3 .. 1.0
}

export function formatCompactOrderflowQty(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(abs >= 10_000 ? 1 : 2)}K`;
  if (abs >= 100) return `${sign}${Math.round(abs)}`;
  if (abs >= 10) return `${sign}${abs.toFixed(1)}`;
  return `${sign}${abs.toFixed(2).replace(/\.?0+$/, '') || '0'}`;
}

function clampFinite(val: unknown, fallback: number, min: number, max: number): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function safeColor(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) return trimmed;
  if (/^rgba?\(\s*[\d.,\s%]+\)$/i.test(trimmed)) return trimmed;
  return fallback;
}

/**
 * Sanitizes persisted or patched OrderflowMarkersSettings so corrupt localStorage
 * or out-of-range values never cause NaN renders or broken thresholds.
 */
export function sanitizeOrderflowMarkersSettings(
  raw: Partial<OrderflowMarkersSettings> | null | undefined,
): OrderflowMarkersSettings {
  const d = DEFAULT_ORDERFLOW_MARKERS_SETTINGS;
  const r = raw ?? {};

  return {
    dynamicLevelsEnabled: false,
    dynamicLevelsHidden: false,
    dynamicLevelsResetMode: r.dynamicLevelsResetMode === 'visible' ? 'visible' : 'daily',
    dynamicLevelsValueAreaPct: Math.round(
      clampFinite(r.dynamicLevelsValueAreaPct, d.dynamicLevelsValueAreaPct, 50, 90),
    ),
    dynamicLevelsShowPoc:
      typeof r.dynamicLevelsShowPoc === 'boolean' ? r.dynamicLevelsShowPoc : d.dynamicLevelsShowPoc,
    dynamicLevelsShowVa:
      typeof r.dynamicLevelsShowVa === 'boolean' ? r.dynamicLevelsShowVa : d.dynamicLevelsShowVa,
    dynamicLevelsShowFill:
      typeof r.dynamicLevelsShowFill === 'boolean' ? r.dynamicLevelsShowFill : d.dynamicLevelsShowFill,
    dynamicLevelsPocColor: safeColor(r.dynamicLevelsPocColor, d.dynamicLevelsPocColor),
    dynamicLevelsVahColor: safeColor(r.dynamicLevelsVahColor, d.dynamicLevelsVahColor),
    dynamicLevelsValColor: safeColor(r.dynamicLevelsValColor, d.dynamicLevelsValColor),

    absorptionMarkersEnabled: false,
    absorptionMarkersHidden: false,
    icebergMarkersEnabled: false,
    absorptionSupportColor: safeColor(r.absorptionSupportColor, d.absorptionSupportColor),
    absorptionResistanceColor: safeColor(r.absorptionResistanceColor, d.absorptionResistanceColor),
    icebergBuyColor: safeColor(r.icebergBuyColor, d.icebergBuyColor),
    icebergSellColor: safeColor(r.icebergSellColor, d.icebergSellColor),
    absorptionMinRatio: Math.round(clampFinite(r.absorptionMinRatio, d.absorptionMinRatio, 1.1, 5) * 10) / 10,

    sweepMarkersEnabled: typeof r.sweepMarkersEnabled === 'boolean' ? r.sweepMarkersEnabled : d.sweepMarkersEnabled,
    divergenceMarkersEnabled:
      typeof r.divergenceMarkersEnabled === 'boolean' ? r.divergenceMarkersEnabled : d.divergenceMarkersEnabled,
    divergenceMarkersHidden: typeof r.divergenceMarkersHidden === 'boolean' ? r.divergenceMarkersHidden : false,
    divergenceLookback: Math.round(clampFinite(r.divergenceLookback, d.divergenceLookback, 2, 15)),
    speedBurstEnabled: typeof r.speedBurstEnabled === 'boolean' ? r.speedBurstEnabled : d.speedBurstEnabled,
    speedBurstMinRatio: Math.round(clampFinite(r.speedBurstMinRatio, d.speedBurstMinRatio, 1.3, 6) * 10) / 10,
    depthHeatmapSpoofEnabled:
      typeof r.depthHeatmapSpoofEnabled === 'boolean' ? r.depthHeatmapSpoofEnabled : d.depthHeatmapSpoofEnabled,

    hvnProfileEnabled: typeof r.hvnProfileEnabled === 'boolean' ? r.hvnProfileEnabled : d.hvnProfileEnabled,
    hvnProfileHidden: typeof r.hvnProfileHidden === 'boolean' ? r.hvnProfileHidden : false,
    hvnMinRatio: Math.round(clampFinite(r.hvnMinRatio, d.hvnMinRatio, 1.1, 4.5) * 10) / 10,
    hvnExtendUntilMitigated:
      typeof r.hvnExtendUntilMitigated === 'boolean' ? r.hvnExtendUntilMitigated : d.hvnExtendUntilMitigated,
    hvnMaxZones: Math.round(clampFinite(r.hvnMaxZones, d.hvnMaxZones, 3, 28)),
    hvnBuyColor: safeColor(r.hvnBuyColor, d.hvnBuyColor),
    hvnSellColor: safeColor(r.hvnSellColor, d.hvnSellColor),

    imbalanceLevelsEnabled:
      typeof r.imbalanceLevelsEnabled === 'boolean' ? r.imbalanceLevelsEnabled : d.imbalanceLevelsEnabled,
    imbalanceLevelsHidden: typeof r.imbalanceLevelsHidden === 'boolean' ? r.imbalanceLevelsHidden : false,
    imbalanceMinRatio: Math.round(clampFinite(r.imbalanceMinRatio, d.imbalanceMinRatio, 1.8, 8.0) * 10) / 10,
    imbalanceMinStack: Math.round(clampFinite(r.imbalanceMinStack, d.imbalanceMinStack, 2, 8)),
    imbalanceExtendUntilMitigated:
      typeof r.imbalanceExtendUntilMitigated === 'boolean'
        ? r.imbalanceExtendUntilMitigated
        : d.imbalanceExtendUntilMitigated,
    imbalanceMaxLevels: Math.round(clampFinite(r.imbalanceMaxLevels, d.imbalanceMaxLevels, 4, 30)),
    imbalanceBuyColor: safeColor(r.imbalanceBuyColor, d.imbalanceBuyColor),
    imbalanceSellColor: safeColor(r.imbalanceSellColor, d.imbalanceSellColor),

    heavyAbsorptionEnabled:
      typeof r.heavyAbsorptionEnabled === 'boolean' ? r.heavyAbsorptionEnabled : d.heavyAbsorptionEnabled,
    heavyAbsorptionHidden: typeof r.heavyAbsorptionHidden === 'boolean' ? r.heavyAbsorptionHidden : false,
    heavyAbsorptionMinRatio:
      Math.round(clampFinite(r.heavyAbsorptionMinRatio, d.heavyAbsorptionMinRatio, 1.2, 5.0) * 10) / 10,
    heavyAbsorptionBuyColor: safeColor(r.heavyAbsorptionBuyColor, d.heavyAbsorptionBuyColor),
    heavyAbsorptionSellColor: safeColor(r.heavyAbsorptionSellColor, d.heavyAbsorptionSellColor),
  };
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Pure Chart Passive Limit Absorption Marker Engine.
 * Identifies institutional buy absorption (passive bids soaking aggressive sells at lows)
 * and sell absorption (passive asks soaking aggressive buys at highs).
 */
export function computeChartAbsorptionMarkers(params: {
  candles: readonly CanonicalCandle[];
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null;
  settings: OrderflowMarkersSettings;
  maxMarkers?: number;
}): ChartAbsorptionMarker[] {
  const { candles, footprintMap, settings, maxMarkers = 120 } = params;
  if (!settings.absorptionMarkersEnabled || candles.length < 3) return [];

  const minRatio = Math.max(1.1, settings.absorptionMinRatio ?? 1.8);
  const vols: number[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    if (Number.isFinite(candles[i].volume) && candles[i].volume > 0) {
      vols.push(candles[i].volume);
    }
  }
  const medVol = computeMedian(vols);
  if (medVol <= 0) return [];

  const fpBySec = new Map<number, FootprintCandle>();
  if (footprintMap && footprintMap.size > 0) {
    footprintMap.forEach((fp) => {
      fpBySec.set(Math.floor(fp.candleOpenMs / 1000), fp);
    });
  }

  const results: ChartAbsorptionMarker[] = [];

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const range = c.high - c.low;
    if (!Number.isFinite(range) || range <= 0 || !Number.isFinite(c.volume) || c.volume < medVol * minRatio) {
      continue;
    }

    const bodyTop = Math.max(c.open, c.close);
    const bodyBot = Math.min(c.open, c.close);
    const upperWickRatio = (c.high - bodyTop) / range;
    const lowerWickRatio = (bodyBot - c.low) / range;
    const bodyRatio = (bodyTop - bodyBot) / range;

    const fp = footprintMap?.get(c.openTimeMs) ?? fpBySec.get(Math.floor(c.openTimeMs / 1000));
    if (fp && fp.levels && fp.levels.length > 0) {
      const barDelta = Number.isFinite(fp.candleDelta) ? fp.candleDelta : 0;
      const barVol = Math.max(fp.totalVolume || c.volume, 1e-9);
      const deltaPct = barDelta / barVol;

      // Support Absorption: negative delta (heavy selling) absorbed into lower wick / bullish close
      if (deltaPct <= -0.12 && (lowerWickRatio >= 0.32 || c.close >= c.open)) {
        let bestLv = fp.levels[0];
        for (let k = 0; k < fp.levels.length; k += 1) {
          const lv = fp.levels[k];
          if (lv.priceLevel <= bodyBot + range * 0.2 && lv.totalVolume > bestLv.totalVolume) {
            bestLv = lv;
          }
        }
        results.push({
          candleOpenMs: c.openTimeMs,
          timeSec: Math.floor(c.openTimeMs / 1000),
          price: bestLv.priceLevel,
          kind: 'SUPPORT',
          volume: c.volume,
          delta: barDelta,
          strength: Math.min(1, (c.volume / (medVol * minRatio)) * 0.65),
          source: 'footprint',
        });
        continue;
      }

      // Resistance Absorption: positive delta (heavy buying) absorbed into upper wick / bearish close
      if (deltaPct >= 0.12 && (upperWickRatio >= 0.32 || c.close <= c.open)) {
        let bestLv = fp.levels[fp.levels.length - 1];
        for (let k = 0; k < fp.levels.length; k += 1) {
          const lv = fp.levels[k];
          if (lv.priceLevel >= bodyTop - range * 0.2 && lv.totalVolume > bestLv.totalVolume) {
            bestLv = lv;
          }
        }
        results.push({
          candleOpenMs: c.openTimeMs,
          timeSec: Math.floor(c.openTimeMs / 1000),
          price: bestLv.priceLevel,
          kind: 'RESISTANCE',
          volume: c.volume,
          delta: barDelta,
          strength: Math.min(1, (c.volume / (medVol * minRatio)) * 0.65),
          source: 'footprint',
        });
        continue;
      }
    } else {
      // OHLC + Volume rejection fallback: high volume + strong rejection wick + compressed body
      if (bodyRatio <= 0.42 && lowerWickRatio >= 0.44 && lowerWickRatio > upperWickRatio * 1.4) {
        results.push({
          candleOpenMs: c.openTimeMs,
          timeSec: Math.floor(c.openTimeMs / 1000),
          price: c.low + (bodyBot - c.low) * 0.35,
          kind: 'SUPPORT',
          volume: c.volume,
          delta: 0,
          strength: Math.min(1, (c.volume / (medVol * minRatio)) * 0.55),
          source: 'ohlc',
        });
      } else if (bodyRatio <= 0.42 && upperWickRatio >= 0.44 && upperWickRatio > lowerWickRatio * 1.4) {
        results.push({
          candleOpenMs: c.openTimeMs,
          timeSec: Math.floor(c.openTimeMs / 1000),
          price: c.high - (c.high - bodyTop) * 0.35,
          kind: 'RESISTANCE',
          volume: c.volume,
          delta: 0,
          strength: Math.min(1, (c.volume / (medVol * minRatio)) * 0.55),
          source: 'ohlc',
        });
      }
    }
  }

  if (results.length > maxMarkers) {
    return results.slice(results.length - maxMarkers);
  }
  return results;
}

/**
 * Binary-search `candles` (sorted ascending by openTimeMs) to locate the bar
 * containing `timestampMs`, returning `Math.floor(candle.openTimeMs / 1000)` or `null`
 * if `timestampMs` is outside the loaded candle span.
 */
export function findContainingCandleOpenSec(
  candles: readonly CanonicalCandle[],
  timestampMs: number,
): number | null {
  const n = candles.length;
  if (n === 0 || !Number.isFinite(timestampMs)) return null;
  if (timestampMs < candles[0].openTimeMs) return null;

  const estimatedTfMs =
    n >= 2
      ? Math.max(1_000, candles[n - 1].openTimeMs - candles[n - 2].openTimeMs)
      : 60_000;
  if (timestampMs > candles[n - 1].openTimeMs + estimatedTfMs * 2) return null;

  let lo = 0;
  let hi = n - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].openTimeMs <= timestampMs) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.floor(candles[best].openTimeMs / 1000);
}

/**
 * Bounded per-symbol ring-buffer upsert for live DOM Iceberg chart markers.
 * Merges reloads at the exact same symbol & price within 60 seconds so the chart stays clean.
 */
export function upsertChartIcebergMarker(
  existing: readonly ChartIcebergMarker[],
  incoming: Omit<ChartIcebergMarker, 'id'>,
  maxItems = 200,
): ChartIcebergMarker[] {
  const cap = Math.max(10, maxItems);
  const priceTol = Math.max(1e-8, Math.abs(incoming.price) * 1e-6);
  const mergeWindowMs = 60_000;

  for (let i = existing.length - 1; i >= 0; i -= 1) {
    const item = existing[i];
    if (
      item.instrumentId === incoming.instrumentId &&
      Math.abs(item.price - incoming.price) <= priceTol &&
      Math.abs(incoming.timestampMs - item.timestampMs) <= mergeWindowMs
    ) {
      const next = existing.slice();
      next[i] = {
        ...item,
        side: incoming.side !== 'MIXED' ? incoming.side : item.side,
        executedQty: Math.max(item.executedQty, incoming.executedQty),
        reloadCount: Math.max(item.reloadCount, incoming.reloadCount),
        timestampMs: Math.max(item.timestampMs, incoming.timestampMs),
      };
      return next;
    }
  }

  const created: ChartIcebergMarker = {
    ...incoming,
    id: `ice-${incoming.instrumentId}-${incoming.price}-${incoming.timestampMs}`,
  };
  const next = [...existing, created];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/**
 * Bounded per-symbol ring-buffer upsert for live Tape Sweep chart markers.
 * Merges consecutive sweeps at the same symbol/side/price within 10 seconds.
 */
export function upsertChartSweepMarker(
  existing: readonly ChartSweepMarker[],
  incoming: Omit<ChartSweepMarker, 'id'>,
  maxItems = 200,
): ChartSweepMarker[] {
  const cap = Math.max(10, maxItems);
  const priceTol = Math.max(1e-8, Math.abs(incoming.price) * 1e-5);
  const mergeWindowMs = 10_000;

  for (let i = existing.length - 1; i >= 0; i -= 1) {
    const item = existing[i];
    if (
      item.instrumentId === incoming.instrumentId &&
      item.side === incoming.side &&
      Math.abs(item.price - incoming.price) <= priceTol &&
      Math.abs(incoming.timestampMs - item.timestampMs) <= mergeWindowMs
    ) {
      const next = existing.slice();
      next[i] = {
        ...item,
        totalQty: Math.max(item.totalQty, incoming.totalQty),
        fillCount: Math.max(item.fillCount, incoming.fillCount),
        priceLevelsSwept: Math.max(item.priceLevelsSwept, incoming.priceLevelsSwept),
        timestampMs: Math.max(item.timestampMs, incoming.timestampMs),
      };
      return next;
    }
  }

  const created: ChartSweepMarker = {
    ...incoming,
    id: `swp-${incoming.instrumentId}-${incoming.side}-${incoming.price}-${incoming.timestampMs}`,
  };
  const next = [...existing, created];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

function resolveBarDelta(
  c: CanonicalCandle,
  fp: FootprintCandle | undefined,
): { delta: number; volume: number; source: 'footprint' | 'ohlc' } {
  if (fp && Number.isFinite(fp.candleDelta)) {
    return {
      delta: fp.candleDelta,
      volume: Math.max(fp.totalVolume || c.volume || 0, 0),
      source: 'footprint',
    };
  }
  const cBuy = typeof c.buyVolume === 'number' && Number.isFinite(c.buyVolume) ? c.buyVolume : 0;
  const cSell = typeof c.sellVolume === 'number' && Number.isFinite(c.sellVolume) ? c.sellVolume : 0;
  if (cBuy + cSell > 0) {
    return { delta: cBuy - cSell, volume: cBuy + cSell, source: 'footprint' };
  }
  const range = c.high - c.low;
  const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
  const delta = range > 0 ? vol * ((c.close - c.open) / range) * 0.65 : 0;
  return { delta, volume: vol, source: 'ohlc' };
}

/**
 * Pure ATAS-style On-Chart Delta Divergence Detector.
 * - Bearish Divergence (`DIV ↓`): Local swing high (highest high over `lookback` bars) with
 *   negative bar delta (aggressive selling absorbed/reversing the high) OR price higher-high
 *   with materially weaker delta than the prior swing high.
 * - Bullish Divergence (`DIV ↑`): Local swing low (lowest low over `lookback` bars) with
 *   positive bar delta (aggressive buying stepping in at lows) OR price lower-low with
 *   materially stronger delta than the prior swing low.
 */
export function computeChartDeltaDivergenceMarkers(params: {
  candles: readonly CanonicalCandle[];
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null;
  settings: OrderflowMarkersSettings;
  maxMarkers?: number;
}): ChartDeltaDivergenceMarker[] {
  const { candles, footprintMap, settings, maxMarkers = 80 } = params;
  const n = candles.length;
  if (!settings.divergenceMarkersEnabled || n < 5) return [];

  const lookback = Math.max(2, Math.min(15, Math.round(settings.divergenceLookback ?? 5)));
  const fpBySec = new Map<number, FootprintCandle>();
  if (footprintMap && footprintMap.size > 0) {
    footprintMap.forEach((fp) => {
      fpBySec.set(Math.floor(fp.candleOpenMs / 1000), fp);
    });
  }

  const deltas = new Float64Array(n);
  const vols = new Float64Array(n);
  const sources: Array<'footprint' | 'ohlc'> = new Array(n);
  const posVols: number[] = [];

  for (let i = 0; i < n; i += 1) {
    const c = candles[i];
    const fp = footprintMap?.get(c.openTimeMs) ?? fpBySec.get(Math.floor(c.openTimeMs / 1000));
    const resolved = resolveBarDelta(c, fp);
    deltas[i] = resolved.delta;
    vols[i] = resolved.volume;
    sources[i] = resolved.source;
    if (resolved.volume > 0) posVols.push(resolved.volume);
  }
  const medVol = computeMedian(posVols);
  const results: ChartDeltaDivergenceMarker[] = [];

  let prevPivotHighIdx = -1;
  let prevPivotLowIdx = -1;
  let lastBearishDivIdx = -10;
  let lastBullishDivIdx = -10;

  for (let i = lookback; i < n - 1; i += 1) {
    const c = candles[i];
    const vol = vols[i];
    if (medVol > 0 && vol < medVol * 0.65) continue;

    let isPivotHigh = true;
    let isPivotLow = true;
    const rightBound = Math.min(n - 1, i + Math.min(2, lookback));
    for (let k = i - lookback; k <= rightBound; k += 1) {
      if (k === i) continue;
      if (candles[k].high > c.high) isPivotHigh = false;
      if (candles[k].low < c.low) isPivotLow = false;
      if (!isPivotHigh && !isPivotLow) break;
    }

    const d = deltas[i];
    const deltaRatio = vol > 0 ? d / vol : 0;

    if (isPivotHigh) {
      const candleFinishedNegativeDelta = d < 0 && Math.abs(deltaRatio) >= 0.08;
      const classicPriceHhLowerDelta =
        prevPivotHighIdx >= 0 &&
        c.high > candles[prevPivotHighIdx].high &&
        d < deltas[prevPivotHighIdx] * 0.65 &&
        c.close <= c.high - (c.high - c.low) * 0.25;

      if ((candleFinishedNegativeDelta || classicPriceHhLowerDelta) && i - lastBearishDivIdx >= 2) {
        results.push({
          candleOpenMs: c.openTimeMs,
          timeSec: Math.floor(c.openTimeMs / 1000),
          price: c.high,
          direction: 'BEARISH',
          delta: d,
          volume: vol,
          strength: Math.min(1, Math.max(0.4, Math.abs(deltaRatio) * 2.2)),
          source: sources[i],
        });
        lastBearishDivIdx = i;
      }
      prevPivotHighIdx = i;
    }

    if (isPivotLow) {
      const candleFinishedPositiveDelta = d > 0 && Math.abs(deltaRatio) >= 0.08;
      const classicPriceLlHigherDelta =
        prevPivotLowIdx >= 0 &&
        c.low < candles[prevPivotLowIdx].low &&
        d > deltas[prevPivotLowIdx] * 0.65 &&
        c.close >= c.low + (c.high - c.low) * 0.25;

      if ((candleFinishedPositiveDelta || classicPriceLlHigherDelta) && i - lastBullishDivIdx >= 2) {
        results.push({
          candleOpenMs: c.openTimeMs,
          timeSec: Math.floor(c.openTimeMs / 1000),
          price: c.low,
          direction: 'BULLISH',
          delta: d,
          volume: vol,
          strength: Math.min(1, Math.max(0.4, Math.abs(deltaRatio) * 2.2)),
          source: sources[i],
        });
        lastBullishDivIdx = i;
      }
      prevPivotLowIdx = i;
    }
  }

  return results.length > maxMarkers ? results.slice(results.length - maxMarkers) : results;
}

/**
 * Pure Historical On-Chart Sweep / Stop-Run Detector.
 * Uses Footprint consecutive stacked imbalances (3+ levels swept cleanly in one direction)
 * or falls back to high-velocity OHLC range-expansion impulse bars when Footprint is absent.
 */
export function computeChartSweepMarkers(params: {
  candles: readonly CanonicalCandle[];
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null;
  tickSize: number;
  settings: OrderflowMarkersSettings;
  maxMarkers?: number;
}): ChartHistoricalSweepMarker[] {
  const { candles, footprintMap, tickSize, settings, maxMarkers = 80 } = params;
  const n = candles.length;
  if (!settings.sweepMarkersEnabled || n < 4) return [];

  const effectiveTick = tickSize > 0 && Number.isFinite(tickSize) ? tickSize : 0.01;
  const fpBySec = new Map<number, FootprintCandle>();
  if (footprintMap && footprintMap.size > 0) {
    footprintMap.forEach((fp) => {
      fpBySec.set(Math.floor(fp.candleOpenMs / 1000), fp);
    });
  }

  const vols: number[] = [];
  const ranges: number[] = [];
  for (let i = 0; i < n; i += 1) {
    if (Number.isFinite(candles[i].volume) && candles[i].volume > 0) vols.push(candles[i].volume);
    const r = candles[i].high - candles[i].low;
    if (Number.isFinite(r) && r > 0) ranges.push(r);
  }
  const medVol = computeMedian(vols);
  const medRange = computeMedian(ranges);

  const results: ChartHistoricalSweepMarker[] = [];

  for (let i = 0; i < n; i += 1) {
    const c = candles[i];
    const fp = footprintMap?.get(c.openTimeMs) ?? fpBySec.get(Math.floor(c.openTimeMs / 1000));

    if (fp && fp.levels && fp.levels.length >= 3) {
      const step = fp.tickSize > 0 ? fp.tickSize : effectiveTick;
      const metrics = computeCandleOrderFlowMetrics(fp, {
        tickStep: step,
        imbalanceRatio: 3,
        imbalanceMinVolume: 0,
        highlightStackedImbalance: true,
        stackedImbalanceMinLevels: 3,
        ohlcIsBearish: c.close < c.open,
      });

      let buyRun = 0;
      let maxBuyRun = 0;
      let buySweepPrice = c.close;
      let sellRun = 0;
      let maxSellRun = 0;
      let sellSweepPrice = c.close;

      for (let k = 0; k < metrics.levels.length; k += 1) {
        const lv = metrics.levels[k];
        if (lv.isAskImbalance && lv.totalVolume > 0) {
          buyRun += 1;
          if (buyRun > maxBuyRun) {
            maxBuyRun = buyRun;
            buySweepPrice = lv.priceLevel;
          }
        } else {
          buyRun = 0;
        }
        if (lv.isBidImbalance && lv.totalVolume > 0) {
          sellRun += 1;
          if (sellRun > maxSellRun) {
            maxSellRun = sellRun;
            sellSweepPrice = lv.priceLevel;
          }
        } else {
          sellRun = 0;
        }
      }

      if (maxBuyRun >= 3 && maxBuyRun >= maxSellRun) {
        results.push({
          candleOpenMs: c.openTimeMs,
          timeSec: Math.floor(c.openTimeMs / 1000),
          price: buySweepPrice,
          side: 'BUY',
          levelsSwept: maxBuyRun,
          volume: fp.totalVolume || c.volume,
          source: 'footprint',
        });
        continue;
      }
      if (maxSellRun >= 3) {
        results.push({
          candleOpenMs: c.openTimeMs,
          timeSec: Math.floor(c.openTimeMs / 1000),
          price: sellSweepPrice,
          side: 'SELL',
          levelsSwept: maxSellRun,
          volume: fp.totalVolume || c.volume,
          source: 'footprint',
        });
        continue;
      }
    } else if (medVol > 0 && medRange > 0) {
      // OHLC momentum sweep fallback: expansion bar (>= 1.8x median range & >= 2.1x median volume & strong body >= 62%)
      const range = c.high - c.low;
      const body = Math.abs(c.close - c.open);
      if (
        range >= medRange * 1.8 &&
        c.volume >= medVol * 2.1 &&
        range > 0 &&
        body / range >= 0.62
      ) {
        const isBuy = c.close > c.open;
        results.push({
          candleOpenMs: c.openTimeMs,
          timeSec: Math.floor(c.openTimeMs / 1000),
          price: isBuy ? c.high : c.low,
          side: isBuy ? 'BUY' : 'SELL',
          levelsSwept: Math.max(3, Math.round(range / effectiveTick)),
          volume: c.volume,
          source: 'ohlc',
        });
      }
    }
  }

  return results.length > maxMarkers ? results.slice(results.length - maxMarkers) : results;
}

/**
 * Pure ATAS Speed of Tape Candle-Highlight Engine.
 * Flags candles whose volume/trade arrival velocity exceeds `speedBurstMinRatio` × rolling 20-bar median.
 */
export function computeSpeedBurstHighlights(params: {
  candles: readonly CanonicalCandle[];
  settings: OrderflowMarkersSettings;
  lookback?: number;
  maxHighlights?: number;
}): ChartSpeedBurstHighlight[] {
  const { candles, settings, lookback = 20, maxHighlights = 150 } = params;
  const n = candles.length;
  if (!settings.speedBurstEnabled || n < 5) return [];

  const minRatio = Math.max(1.3, settings.speedBurstMinRatio ?? 2.2);
  const safeLookback = Math.max(5, Math.min(60, Math.round(lookback)));
  const results: ChartSpeedBurstHighlight[] = [];
  const sortedWindow: number[] = [];

  const binaryInsert = (val: number) => {
    let lo = 0;
    let hi = sortedWindow.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sortedWindow[mid] < val) lo = mid + 1;
      else hi = mid;
    }
    sortedWindow.splice(lo, 0, val);
  };
  const binaryRemove = (val: number) => {
    let lo = 0;
    let hi = sortedWindow.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (sortedWindow[mid] < val) lo = mid + 1;
      else if (sortedWindow[mid] > val) hi = mid - 1;
      else {
        sortedWindow.splice(mid, 1);
        return;
      }
    }
  };

  for (let i = 0; i < n; i += 1) {
    const c = candles[i];
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;

    if (sortedWindow.length >= 4 && vol > 0) {
      const wLen = sortedWindow.length;
      const median =
        wLen % 2 === 1
          ? sortedWindow[wLen >>> 1]
          : (sortedWindow[(wLen >>> 1) - 1] + sortedWindow[wLen >>> 1]) * 0.5;
      if (median > 0) {
        const paceRatio = Math.min(10, vol / median);
        if (paceRatio >= minRatio) {
          const rounded = Math.round(paceRatio * 10) / 10;
          results.push({
            candleOpenMs: c.openTimeMs,
            timeSec: Math.floor(c.openTimeMs / 1000),
            high: c.high,
            low: c.low,
            side: c.close >= c.open ? 'BUY' : 'SELL',
            paceRatio: rounded,
            intensity: Math.min(1, Math.max(0.35, (paceRatio - minRatio) / 3 + 0.45)),
          });
        }
      }
    }

    if (vol > 0) binaryInsert(vol);
    if (i >= safeLookback) {
      const outVol = candles[i - safeLookback].volume;
      if (Number.isFinite(outVol) && outVol > 0) binaryRemove(outVol);
    }
  }

  return results.length > maxHighlights ? results.slice(results.length - maxHighlights) : results;
}
