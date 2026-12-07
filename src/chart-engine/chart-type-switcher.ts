/**
 * Chart Type Switching & Derived Pipeline Coordinator.
 *
 * Coordinates switching between:
 * - `candlestick` (Canonical OHLCV)
 * - `line` (Canonical Close Line)
 * - `heikin-ashi` (Derived Heikin Ashi OHLCV)
 * - `renko` (Derived Fixed or Wilder-ATR Renko Bricks)
 *
 * Integrity Rules:
 * - Reuses the cached canonical candle dataset in memory without mutating it.
 * - Never triggers redundant backend requests when switching chart types.
 * - Synchronizes Volume Histogram bars and Crosshair Legend readouts with the active chart type.
 */

import type {
  CandlestickData,
  HistogramData,
  LineData,
  UTCTimestamp,
} from 'lightweight-charts';
import type {
  CanonicalCandle,
  ChartSettings,
  ChartType,
  CrosshairLegendData,
  RenkoLockedAnchor,
} from '../types/market';
import { DEFAULT_CHART_SETTINGS, hexToRgba } from './chart-settings';
import { computeOhlcLegendFromCandle, extractValidSortedCandles } from './data-transformer';
import { calculateHeikinAshi } from './heikin-ashi';
import { buildLineBreakBars } from './line-break';
import { buildLineSeriesData } from './line-series';
import {
  buildRenkoAtrLockKey,
  calculateRenkoBricks,
  resolveEffectiveRenkoBoxSize,
} from './renko';
import {
  buildDeltaBars,
  buildRangeBars,
  buildVolumeBars,
} from './orderflow-bars';
import { buildVolumeHistogramData, isValidVolumeValue } from './volume-series';

export function usesLogicalOrderflowTimeMap(chartType: ChartType): boolean {
  return (
    chartType === 'renko' ||
    chartType === 'line-break' ||
    chartType === 'range-bars' ||
    chartType === 'volume-bars' ||
    chartType === 'delta-bars'
  );
}

export interface ChartPipelineOutput {
  chartType: ChartType;
  candleData: CandlestickData<UTCTimestamp>[];
  lineData: LineData<UTCTimestamp>[];
  volumeData: HistogramData<UTCTimestamp>[];
  derivedIndicatorCandles?: CanonicalCandle[];
  legendsByTimeSec: Map<number, CrosshairLegendData>;
  renkoTimeMap: Map<number, number>;
  effectiveRenkoBoxSize: number | null;
  renkoAtrLockKey: string | null;
  renkoAnchor: RenkoLockedAnchor | null;
  insufficientAtrHistory: boolean;
  renderedCount: number;
}

export function buildChartSeriesForType(params: {
  candles: readonly CanonicalCandle[];
  chartType: ChartType;
  settings?: Partial<ChartSettings>;
  pipSize?: number;
  renkoSeriesKey?: string;
  alreadyValidated?: boolean;
}): ChartPipelineOutput {
  const settings: ChartSettings = {
    ...DEFAULT_CHART_SETTINGS,
    ...params.settings,
  };
  const { validCandles } = extractValidSortedCandles(params.candles, params.alreadyValidated);

  const candleData: CandlestickData<UTCTimestamp>[] = [];
  let lineData: LineData<UTCTimestamp>[] = [];
  let volumeData: HistogramData<UTCTimestamp>[] = [];
  let derivedIndicatorCandles: CanonicalCandle[] | undefined;
  const legendsByTimeSec = new Map<number, CrosshairLegendData>();
  let renkoTimeMap = new Map<number, number>();
  let effectiveRenkoBoxSize: number | null = null;
  let renkoAtrLockKey: string | null = null;
  let renkoAnchor: RenkoLockedAnchor | null = null;
  let insufficientAtrHistory = false;

  const volOptions = {
    bullishColor: settings.bullishColor,
    bearishColor: settings.bearishColor,
    volumeOpacity: settings.volumeOpacity,
  };

  const bullBodyColor = settings.candleBodyVisible
    ? hexToRgba(settings.bullishColor, settings.bullishColorOpacity)
    : 'rgba(0, 0, 0, 0)';
  const bearBodyColor = settings.candleBodyVisible
    ? hexToRgba(settings.bearishColor, settings.bearishColorOpacity)
    : 'rgba(0, 0, 0, 0)';
  const bullBorderColor = settings.bullishBorderColor || settings.bullishColor;
  const bearBorderColor = settings.bearishBorderColor || settings.bearishColor;
  const bullWickColor = settings.bullishWickColor || settings.bullishColor;
  const bearWickColor = settings.bearishWickColor || settings.bearishColor;

  if (
    params.chartType === 'candlestick' ||
    params.chartType === 'hollow-candles' ||
    params.chartType === 'bar' ||
    params.chartType === 'volume-candles' ||
    params.chartType === 'footprint'
  ) {
    let meanVolume = 0;
    if (params.chartType === 'volume-candles' && validCandles.length > 0) {
      let volSum = 0;
      let volCount = 0;
      for (const c of validCandles) {
        if (isValidVolumeValue(c.volume) && c.volume > 0) {
          volSum += c.volume;
          volCount += 1;
        }
      }
      meanVolume = volCount > 0 ? volSum / volCount : 0;
    }

    for (let i = 0; i < validCandles.length; i++) {
      const c = validCandles[i];
      const timeSec = Math.floor(c.openTimeMs / 1000) as UTCTimestamp;
      const barItem: CandlestickData<UTCTimestamp> = {
        time: timeSec,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      };
      const isUp = settings.colorBarsBasedOnPreviousClose
        ? i === 0
          ? c.close >= c.open
          : c.close >= validCandles[i - 1].close
        : c.close >= c.open;

      if (params.chartType === 'footprint') {
        barItem.color = 'rgba(0, 0, 0, 0)';
        barItem.borderColor = 'rgba(0, 0, 0, 0)';
        barItem.wickColor = 'rgba(0, 0, 0, 0)';
      } else if (params.chartType === 'hollow-candles') {
        const isHollow = c.close >= c.open;
        barItem.color = isHollow ? 'rgba(0, 0, 0, 0)' : isUp ? bullBodyColor : bearBodyColor;
        barItem.borderColor = isUp ? bullBorderColor : bearBorderColor;
        barItem.wickColor = isUp ? bullWickColor : bearWickColor;
      } else if (params.chartType === 'bar') {
        barItem.color = isUp ? settings.bullishColor : settings.bearishColor;
      } else if (params.chartType === 'volume-candles') {
        const volRatio =
          meanVolume > 0 && isValidVolumeValue(c.volume) && c.volume > 0
            ? c.volume / meanVolume
            : meanVolume <= 0
              ? 1.0
              : 0.5;
        const volAlpha =
          meanVolume <= 0 ? 1.0 : Math.max(0.16, Math.min(1, 0.2 + volRatio * 0.45));
        const bodyHex = isUp ? settings.bullishColor : settings.bearishColor;
        barItem.color = settings.candleBodyVisible
          ? hexToRgba(bodyHex, volAlpha * (isUp ? settings.bullishColorOpacity : settings.bearishColorOpacity))
          : 'rgba(0, 0, 0, 0)';
        barItem.borderColor = isUp ? bullBorderColor : bearBorderColor;
        barItem.wickColor = isUp ? bullWickColor : bearWickColor;
      } else if (settings.colorBarsBasedOnPreviousClose) {
        barItem.color = isUp ? bullBodyColor : bearBodyColor;
        barItem.borderColor = isUp ? bullBorderColor : bearBorderColor;
        barItem.wickColor = isUp ? bullWickColor : bearWickColor;
      }
      candleData.push(barItem);
      legendsByTimeSec.set(timeSec, computeOhlcLegendFromCandle(c));
    }
    volumeData = buildVolumeHistogramData(validCandles, volOptions).bars;
  } else if (
    params.chartType === 'line' ||
    params.chartType === 'area' ||
    params.chartType === 'baseline'
  ) {
    const lineBuilt = buildLineSeriesData(validCandles, { alreadyValidated: true });
    lineData = lineBuilt.points;
    for (const [k, v] of lineBuilt.legendsByTimeSec.entries()) {
      legendsByTimeSec.set(k, v);
    }
    volumeData = buildVolumeHistogramData(validCandles, volOptions).bars;
  } else if (params.chartType === 'heikin-ashi') {
    const haBars = calculateHeikinAshi(validCandles, { alreadyValidated: true });
    for (let i = 0; i < haBars.length; i++) {
      const b = haBars[i];
      const timeSec = b.timeSec as UTCTimestamp;
      const isBull = settings.colorBarsBasedOnPreviousClose
        ? i === 0
          ? b.close >= b.open
          : b.close >= haBars[i - 1].close
        : b.close >= b.open;
      const barItem: CandlestickData<UTCTimestamp> = {
        time: timeSec,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      };
      if (settings.colorBarsBasedOnPreviousClose) {
        barItem.color = isBull ? bullBodyColor : bearBodyColor;
        barItem.borderColor = isBull ? bullBorderColor : bearBorderColor;
        barItem.wickColor = isBull ? bullWickColor : bearWickColor;
      }
      candleData.push(barItem);
      const change = b.close - b.open;
      const changePercent = b.open > 0 ? (change / b.open) * 100 : 0;
      legendsByTimeSec.set(timeSec, {
        timeMs: b.openTimeMs,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: isValidVolumeValue(b.volume) ? b.volume : null,
        change,
        changePercent,
        isBullish: isBull,
      });
    }
    volumeData = buildVolumeHistogramData(haBars, volOptions).bars;
  } else if (params.chartType === 'line-break') {
    const lbResult = buildLineBreakBars(validCandles, settings.lineBreakCount ?? 3, {
      alreadyValidated: true,
    });
    renkoTimeMap = lbResult.timeMap;
    const baseSym = validCandles[0]?.symbol || 'SYMBOL';
    const baseTf = validCandles[0]?.timeframe || '1m';
    derivedIndicatorCandles = new Array<CanonicalCandle>(lbResult.bars.length);

    for (let i = 0; i < lbResult.bars.length; i++) {
      const b = lbResult.bars[i];
      const timeSec = b.logicalTimeSec as UTCTimestamp;
      const isBull = b.isBullish;
      const bodyColor = isBull ? bullBodyColor : bearBodyColor;
      const borderColor = isBull ? bullBorderColor : bearBorderColor;
      candleData.push({
        time: timeSec,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        color: bodyColor,
        borderColor,
        wickColor: 'rgba(0, 0, 0, 0)',
      });
      const change = b.close - b.open;
      const changePercent = b.open > 0 ? (change / b.open) * 100 : 0;
      legendsByTimeSec.set(timeSec, {
        timeMs: b.sourceTimeMs,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: isValidVolumeValue(b.volume) ? b.volume : null,
        change,
        changePercent,
        isBullish: isBull,
      });
      const buyVol = b.delta >= 0 ? (b.volume + b.delta) * 0.5 : Math.max(0, (b.volume + b.delta) * 0.5);
      const sellVol = Math.max(0, b.volume - buyVol);
      derivedIndicatorCandles[i] = {
        symbol: baseSym,
        timeframe: baseTf,
        openTimeMs: b.logicalTimeSec * 1000,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
        buyVolume: buyVol,
        sellVolume: sellVol,
        isComplete: i < lbResult.bars.length - 1,
        source: 'DERIVED_LINE_BREAK',
        ingestedAt: '',
      };
    }
    volumeData = buildVolumeHistogramData(
      lbResult.bars.map((b) => ({
        timeSec: b.logicalTimeSec,
        open: b.open,
        close: b.close,
        volume: b.volume,
        direction: b.direction,
      })),
      volOptions,
    ).bars;
  } else if (params.chartType === 'renko') {
    effectiveRenkoBoxSize = resolveEffectiveRenkoBoxSize({
      candles: validCandles,
      method: settings.renkoMethod,
      configuredBoxSize: settings.renkoBoxSize,
      atrPeriod: settings.renkoAtrPeriod,
      atrMultiplier: settings.renkoAtrMultiplier,
      atrTimeframe: settings.renkoAtrTimeframe,
      pipSize: params.pipSize,
      lockedAtrBoxes: settings.renkoLockedAtrBoxes,
      seriesKey: params.renkoSeriesKey,
      alreadyValidated: true,
    });
    if (settings.renkoMethod === 'ATR') {
      renkoAtrLockKey = buildRenkoAtrLockKey(
        validCandles,
        settings.renkoAtrPeriod,
        settings.renkoAtrMultiplier,
        params.renkoSeriesKey,
        settings.renkoAtrTimeframe,
      );
    } else if (validCandles.length > 0 && effectiveRenkoBoxSize !== null) {
      const first = validCandles[0];
      const baseKey = params.renkoSeriesKey || `${first.instrumentId ?? first.symbol}|${first.timeframe}`;
      renkoAtrLockKey = `${baseKey}|FIXED|${effectiveRenkoBoxSize}`;
    }
    const lockedAnchor = renkoAtrLockKey ? settings.renkoLockedAnchors?.[renkoAtrLockKey] : null;
    const renkoResult = calculateRenkoBricks(
      validCandles,
      effectiveRenkoBoxSize,
      lockedAnchor,
      settings.renkoSource,
      { alreadyValidated: true, wicks: settings.renkoWicks !== false },
    );
    renkoTimeMap = renkoResult.logicalTimeMap;
    renkoAnchor = renkoResult.resolvedAnchor ?? null;
    insufficientAtrHistory = renkoResult.insufficientAtrHistory;

    const renkoUpColor = settings.renkoBullishColor || settings.bullishColor;
    const renkoDownColor = settings.renkoBearishColor || settings.bearishColor;
    const baseSym = validCandles[0]?.symbol || 'SYMBOL';
    const baseTf = validCandles[0]?.timeframe || '1m';
    derivedIndicatorCandles = new Array<CanonicalCandle>(renkoResult.bricks.length);

    for (let i = 0; i < renkoResult.bricks.length; i++) {
      const brick = renkoResult.bricks[i];
      const timeSec = brick.logicalTimeSec as UTCTimestamp;
      const isBull = brick.direction === 1;
      const brickColor = isBull ? renkoUpColor : renkoDownColor;
      candleData.push({
        time: timeSec,
        open: brick.open,
        high: brick.high,
        low: brick.low,
        close: brick.close,
        color: brickColor,
        borderColor: brickColor,
        wickColor: brickColor,
      });
      const change = brick.close - brick.open;
      const changePercent = brick.open > 0 ? (change / brick.open) * 100 : 0;
      legendsByTimeSec.set(timeSec, {
        timeMs: brick.sourceTimeMs,
        open: brick.open,
        high: brick.high,
        low: brick.low,
        close: brick.close,
        volume: isValidVolumeValue(brick.volume) ? brick.volume : null,
        change,
        changePercent,
        isBullish: isBull,
      });
      derivedIndicatorCandles[i] = {
        symbol: baseSym,
        timeframe: baseTf,
        openTimeMs: brick.logicalTimeSec * 1000,
        open: brick.open,
        high: brick.high,
        low: brick.low,
        close: brick.close,
        volume: isValidVolumeValue(brick.volume) ? brick.volume : 0,
        isComplete: i < renkoResult.bricks.length - 1,
        source: 'DERIVED_RENKO',
        ingestedAt: '',
      };
    }
    volumeData = buildVolumeHistogramData(
      renkoResult.bricks.map((b) => ({
        timeSec: b.logicalTimeSec,
        open: b.open,
        close: b.close,
        volume: b.volume,
        direction: b.direction,
      })),
      volOptions,
    ).bars;
  } else if (
    params.chartType === 'range-bars' ||
    params.chartType === 'volume-bars' ||
    params.chartType === 'delta-bars'
  ) {
    const isRangeWickless = settings.rangeBarWickless !== false;
    const configuredRange =
      settings.rangeBarMode === 'fixed' && settings.rangeBarSize && settings.rangeBarSize > 0
        ? settings.rangeBarSize
        : undefined;
    const configuredVol =
      settings.volumeBarSize && settings.volumeBarSize > 0 ? settings.volumeBarSize : undefined;
    const configuredDelta =
      settings.deltaBarSize && settings.deltaBarSize > 0 ? settings.deltaBarSize : undefined;

    const barRes =
      params.chartType === 'range-bars'
        ? buildRangeBars(validCandles, configuredRange, params.pipSize, isRangeWickless, true)
        : params.chartType === 'volume-bars'
          ? buildVolumeBars(validCandles, configuredVol)
          : buildDeltaBars(validCandles, configuredDelta);
    renkoTimeMap = barRes.timeMap;
    const baseSym = validCandles[0]?.symbol || 'SYMBOL';
    const baseTf = validCandles[0]?.timeframe || '1m';
    derivedIndicatorCandles = new Array<CanonicalCandle>(barRes.bars.length);

    for (let i = 0; i < barRes.bars.length; i++) {
      const b = barRes.bars[i];
      const timeSec = b.logicalTimeSec as UTCTimestamp;
      const isBull =
        params.chartType === 'delta-bars'
          ? b.delta >= 0
          : settings.colorBarsBasedOnPreviousClose
            ? i === 0
              ? b.close >= b.open
              : b.close >= barRes.bars[i - 1].close
            : b.close >= b.open;
      const bodyColor = isBull ? bullBodyColor : bearBodyColor;
      const borderColor = isBull ? bullBorderColor : bearBorderColor;
      const wickColor =
        params.chartType === 'range-bars' && isRangeWickless
          ? 'rgba(0, 0, 0, 0)'
          : isBull
            ? bullWickColor
            : bearWickColor;
      candleData.push({
        time: timeSec,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        color: bodyColor,
        borderColor,
        wickColor,
      });
      const change = b.close - b.open;
      const changePercent = b.open > 0 ? (change / b.open) * 100 : 0;
      legendsByTimeSec.set(timeSec, {
        timeMs: b.sourceTimeMs,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: isValidVolumeValue(b.volume) ? b.volume : null,
        change,
        changePercent,
        isBullish: isBull,
      });
      const buyVol = b.delta >= 0 ? Math.max(0, (b.volume + b.delta) * 0.5) : Math.max(0, (b.volume + b.delta) * 0.5);
      const sellVol = Math.max(0, b.volume - buyVol);
      derivedIndicatorCandles[i] = {
        symbol: baseSym,
        timeframe: baseTf,
        openTimeMs: b.logicalTimeSec * 1000,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
        buyVolume: buyVol,
        sellVolume: sellVol,
        isComplete: i < barRes.bars.length - 1,
        source: `DERIVED_${params.chartType.toUpperCase()}`,
        ingestedAt: '',
      };
    }
    volumeData = buildVolumeHistogramData(
      barRes.bars.map((b) => ({
        timeSec: b.logicalTimeSec,
        open: b.open,
        close: b.close,
        volume: b.volume,
        direction: (b.isBullish ? 1 : -1) as 1 | -1,
      })),
      volOptions,
    ).bars;
  }

  const isLineGroup =
    params.chartType === 'line' ||
    params.chartType === 'area' ||
    params.chartType === 'baseline';
  const renderedCount = isLineGroup ? lineData.length : candleData.length;

  return {
    chartType: params.chartType,
    candleData,
    lineData,
    volumeData,
    derivedIndicatorCandles,
    legendsByTimeSec,
    renkoTimeMap,
    effectiveRenkoBoxSize,
    renkoAtrLockKey,
    renkoAnchor,
    insufficientAtrHistory,
    renderedCount,
  };
}
