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
} from '../tv-engine';
import type {
  CanonicalCandle,
  ChartSettings,
  ChartType,
  CrosshairLegendData,
  RenkoLockedAnchor,
  TimeSalesTradeRecord,
} from '../types/market';
import { DEFAULT_CHART_SETTINGS, hexToRgba } from './chart-settings';
import { computeOhlcLegendFromCandle, extractValidSortedCandles } from './data-transformer';
import { calculateHeikinAshi } from './heikin-ashi';
import { buildLineBreakBars } from './line-break';
import { buildLineSeriesData } from './line-series';
import {
  buildRenkoAtrLockKey,
  buildTradeRenkoBricks,
  calculateRenkoBricks,
  resolveEffectiveRenkoBoxSize,
} from './renko';
import {
  buildDeltaBars,
  buildKagiBars,
  buildPointAndFigureBars,
  buildRangeBars,
  buildReversalBars,
  buildTickBars,
  buildTradeOrderflowBars,
  buildTradeRangeBars,
  buildTradeReversalBars,
  buildVolumeBars,
  computeNonTimeBarProgress,
  filterCandlesBySessionMode,
  type DerivedOrderflowBar,
  type NonTimeBarProgressInfo,
} from './orderflow-bars';
import { buildVolumeHistogramData, isValidVolumeValue } from './volume-series';

export function isNonTimeOrderflowBarType(chartType: ChartType): boolean {
  return (
    chartType === 'range-bars' ||
    chartType === 'volume-bars' ||
    chartType === 'delta-bars' ||
    chartType === 'tick-bars' ||
    chartType === 'reversal-bars' ||
    chartType === 'point-and-figure' ||
    chartType === 'kagi'
  );
}

export function usesLogicalOrderflowTimeMap(chartType: ChartType): boolean {
  return (
    chartType === 'renko' ||
    chartType === 'line-break' ||
    isNonTimeOrderflowBarType(chartType)
  );
}

export function supportsOrderflowFootprintOverlay(chartType: ChartType): boolean {
  return usesLogicalOrderflowTimeMap(chartType);
}

export interface ChartPipelineOutput {
  chartType: ChartType;
  candleData: CandlestickData<UTCTimestamp>[];
  lineData: LineData<UTCTimestamp>[];
  volumeData: HistogramData<UTCTimestamp>[];
  derivedIndicatorCandles?: CanonicalCandle[];
  derivedOrderflowBars?: DerivedOrderflowBar[];
  effectiveOrderflowThreshold?: number | null;
  effectiveOrderflowSecondaryThreshold?: number | null;
  nonTimeBarProgress?: NonTimeBarProgressInfo | null;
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
  timeSalesTrades?: readonly TimeSalesTradeRecord[];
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
  const { validCandles: rawValidCandles } = extractValidSortedCandles(params.candles, params.alreadyValidated);
  const validCandles = filterCandlesBySessionMode(
    rawValidCandles,
    settings.sessionFilterMode,
    rawValidCandles[0]?.provider,
  );

  const candleData: CandlestickData<UTCTimestamp>[] = [];
  let lineData: LineData<UTCTimestamp>[] = [];
  let volumeData: HistogramData<UTCTimestamp>[] = [];
  let derivedIndicatorCandles: CanonicalCandle[] | undefined;
  let derivedOrderflowBars: DerivedOrderflowBar[] | undefined;
  let effectiveOrderflowThreshold: number | null = null;
  let effectiveOrderflowSecondaryThreshold: number | null = null;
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
    params.chartType === 'hlc-bars' ||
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
      } else if (params.chartType === 'bar' || params.chartType === 'hlc-bars') {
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
        if (settings.volumeCandlesProportionalWidth !== false) {
          barItem.widthScale = Math.max(0.35, Math.min(1.45, 0.4 + Math.sqrt(volRatio) * 0.55));
        }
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
    params.chartType === 'step-line' ||
    params.chartType === 'price-histogram' ||
    params.chartType === 'area' ||
    params.chartType === 'baseline'
  ) {
    const lineBuilt = buildLineSeriesData(validCandles, { alreadyValidated: true });
    lineData =
      params.chartType === 'price-histogram'
        ? lineBuilt.points.map((pt, idx) => {
            const isUp = idx === 0 ? true : pt.value >= lineBuilt.points[idx - 1].value;
            return {
              ...pt,
              color: hexToRgba(isUp ? settings.bullishColor : settings.bearishColor, 0.72),
            };
          })
        : lineBuilt.points;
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
    const hideBaseForFp = Boolean(settings.orderflowBarFootprintOverlay);
    const baseSym = validCandles[0]?.symbol || 'SYMBOL';
    const baseTf = validCandles[0]?.timeframe || '1m';
    derivedIndicatorCandles = new Array<CanonicalCandle>(lbResult.bars.length);
    derivedOrderflowBars = new Array<DerivedOrderflowBar>(lbResult.bars.length);

    for (let i = 0; i < lbResult.bars.length; i++) {
      const b = lbResult.bars[i];
      const timeSec = b.logicalTimeSec as UTCTimestamp;
      const isBull = b.isBullish;
      const bodyColor = hideBaseForFp ? 'rgba(0, 0, 0, 0)' : isBull ? bullBodyColor : bearBodyColor;
      const borderColor = hideBaseForFp ? 'rgba(0, 0, 0, 0)' : isBull ? bullBorderColor : bearBorderColor;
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
      const safeVol = Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0;
      const safeDelta = Number.isFinite(b.delta) ? b.delta : 0;
      const buyVol = Math.max(0, Math.min(safeVol, (safeVol + safeDelta) * 0.5));
      const sellVol = Math.max(0, safeVol - buyVol);
      const prevTimeMs = i > 0 ? lbResult.bars[i - 1].sourceTimeMs : b.sourceTimeMs;
      derivedOrderflowBars[i] = {
        logicalTimeSec: b.logicalTimeSec,
        sourceTimeMs: b.sourceTimeMs,
        sourceStartMs: Math.min(prevTimeMs, b.sourceTimeMs),
        sourceEndMs: b.sourceTimeMs,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: safeVol,
        buyVolume: buyVol,
        sellVolume: sellVol,
        delta: buyVol - sellVol,
        tradeCount: Math.max(1, Math.round(Math.sqrt(safeVol) * 4)),
        isBullish: isBull,
      };
      derivedIndicatorCandles[i] = {
        symbol: baseSym,
        timeframe: baseTf,
        openTimeMs: b.logicalTimeSec * 1000,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: safeVol,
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
    const renkoVariant = settings.renkoVariant ?? 'classic';
    const useTickExactRenko =
      Boolean(settings.tickExactNonTimeBars) &&
      Boolean(params.timeSalesTrades && params.timeSalesTrades.length > 0);
    const renkoResult = useTickExactRenko
      ? buildTradeRenkoBricks(params.timeSalesTrades!, effectiveRenkoBoxSize, {
          wicks: settings.renkoWicks !== false,
          variant: renkoVariant,
          unirenkoTrendStep: settings.unirenkoTrendStep ?? 1.0,
          unirenkoReversalStep: settings.unirenkoReversalStep ?? 2.0,
          unirenkoOpenOffsetPct: settings.unirenkoOpenOffsetPct ?? 50,
        })
      : calculateRenkoBricks(
          validCandles,
          effectiveRenkoBoxSize,
          lockedAnchor,
          settings.renkoSource,
          {
            alreadyValidated: true,
            wicks: settings.renkoWicks !== false,
            variant: renkoVariant,
            unirenkoTrendStep: settings.unirenkoTrendStep ?? 1.0,
            unirenkoReversalStep: settings.unirenkoReversalStep ?? 2.0,
            unirenkoOpenOffsetPct: settings.unirenkoOpenOffsetPct ?? 50,
          },
        );
    renkoTimeMap = renkoResult.logicalTimeMap;
    renkoAnchor = renkoResult.resolvedAnchor ?? null;
    insufficientAtrHistory = renkoResult.insufficientAtrHistory;

    const renkoUpColor = settings.renkoBullishColor || settings.bullishColor;
    const renkoDownColor = settings.renkoBearishColor || settings.bearishColor;
    const hideRenkoForFp = Boolean(settings.orderflowBarFootprintOverlay);
    const baseSym = validCandles[0]?.symbol || 'SYMBOL';
    const baseTf = validCandles[0]?.timeframe || '1m';
    derivedIndicatorCandles = new Array<CanonicalCandle>(renkoResult.bricks.length);
    derivedOrderflowBars = new Array<DerivedOrderflowBar>(renkoResult.bricks.length);

    for (let i = 0; i < renkoResult.bricks.length; i++) {
      const brick = renkoResult.bricks[i];
      const timeSec = brick.logicalTimeSec as UTCTimestamp;
      const isBull = brick.direction === 1;
      const brickColor = hideRenkoForFp ? 'rgba(0, 0, 0, 0)' : isBull ? renkoUpColor : renkoDownColor;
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
      const safeVol = isValidVolumeValue(brick.volume) ? brick.volume : 0;
      const buyVol = isBull ? safeVol * 0.65 : safeVol * 0.35;
      const sellVol = Math.max(0, safeVol - buyVol);
      const prevTimeMs = i > 0 ? renkoResult.bricks[i - 1].sourceTimeMs : brick.sourceTimeMs;
      derivedOrderflowBars[i] = {
        logicalTimeSec: brick.logicalTimeSec,
        sourceTimeMs: brick.sourceTimeMs,
        sourceStartMs: Math.min(prevTimeMs, brick.sourceTimeMs),
        sourceEndMs: brick.sourceTimeMs,
        open: brick.open,
        high: brick.high,
        low: brick.low,
        close: brick.close,
        volume: safeVol,
        buyVolume: buyVol,
        sellVolume: sellVol,
        delta: buyVol - sellVol,
        tradeCount: Math.max(1, Math.round(Math.sqrt(safeVol) * 4)),
        isBullish: isBull,
      };
      derivedIndicatorCandles[i] = {
        symbol: baseSym,
        timeframe: baseTf,
        openTimeMs: brick.logicalTimeSec * 1000,
        open: brick.open,
        high: brick.high,
        low: brick.low,
        close: brick.close,
        volume: safeVol,
        buyVolume: buyVol,
        sellVolume: sellVol,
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
  } else if (isNonTimeOrderflowBarType(params.chartType)) {
    const rangeVariant = settings.rangeBarVariant ?? 'grid';
    const isRangeWickless =
      rangeVariant === 'grid' ? settings.rangeBarWickless !== false : Boolean(settings.rangeBarWickless && rangeVariant !== 'range-us');
    const configuredRange =
      settings.rangeBarMode === 'fixed' && settings.rangeBarSize && settings.rangeBarSize > 0
        ? settings.rangeBarSize
        : undefined;
    const configuredVol =
      settings.volumeBarSize && settings.volumeBarSize > 0 ? settings.volumeBarSize : undefined;
    const configuredDelta =
      settings.deltaBarSize && settings.deltaBarSize > 0 ? settings.deltaBarSize : undefined;
    const configuredTick =
      settings.tickBarSize && settings.tickBarSize > 0 ? settings.tickBarSize : undefined;
    const configuredRevMin =
      settings.reversalBarMinMove && settings.reversalBarMinMove > 0 ? settings.reversalBarMinMove : undefined;
    const configuredRevSize =
      settings.reversalBarReversalSize && settings.reversalBarReversalSize > 0
        ? settings.reversalBarReversalSize
        : undefined;

    const useTickExact =
      Boolean(settings.tickExactNonTimeBars) &&
      Boolean(params.timeSalesTrades && params.timeSalesTrades.length > 0);
    const barRes =
      params.chartType === 'range-bars'
        ? useTickExact
          ? buildTradeRangeBars(
              params.timeSalesTrades!,
              configuredRange,
              params.pipSize,
              isRangeWickless,
              rangeVariant,
              settings.rangeBarReversalMultiplier ?? 2.0,
              settings.rangeBarMinVolume && settings.rangeBarMinVolume > 0
                ? settings.rangeBarMinVolume
                : undefined,
            )
          : buildRangeBars(
              validCandles,
              configuredRange,
              params.pipSize,
              isRangeWickless,
              true,
              rangeVariant,
              settings.rangeBarReversalMultiplier ?? 2.0,
              settings.rangeBarMinVolume && settings.rangeBarMinVolume > 0
                ? settings.rangeBarMinVolume
                : undefined,
            )
        : params.chartType === 'volume-bars'
          ? params.timeSalesTrades?.length
            ? buildTradeOrderflowBars(params.timeSalesTrades, 'VOLUME', configuredVol)
            : buildVolumeBars(validCandles, configuredVol)
          : params.chartType === 'delta-bars'
            ? params.timeSalesTrades && params.timeSalesTrades.some((trade) => trade.aggressorSide === 'BUY' || trade.aggressorSide === 'SELL')
              ? buildTradeOrderflowBars(params.timeSalesTrades, 'DELTA', configuredDelta)
              : buildDeltaBars(validCandles, configuredDelta)
            : params.chartType === 'tick-bars'
              ? params.timeSalesTrades?.length
                ? buildTradeOrderflowBars(params.timeSalesTrades, 'TICK', configuredTick)
                : buildTickBars(validCandles, configuredTick)
              : params.chartType === 'point-and-figure'
                ? buildPointAndFigureBars(validCandles, {
                    boxMethod: settings.pnfBoxMethod ?? 'ATR',
                    configuredBoxSize: settings.pnfBoxSize,
                    reversalBoxes: settings.pnfReversalBoxes ?? 3,
                    source: settings.pnfSource ?? 'HL',
                    pipSize: params.pipSize,
                    alreadyValidated: true,
                  })
                : params.chartType === 'kagi'
                  ? buildKagiBars(validCandles, {
                      reversalMode: settings.kagiReversalMode ?? 'ATR',
                      configuredReversalAmount: settings.kagiReversalAmount,
                      pipSize: params.pipSize,
                      alreadyValidated: true,
                    })
                  : useTickExact
                    ? buildTradeReversalBars(
                        params.timeSalesTrades!,
                        configuredRevMin,
                        configuredRevSize,
                        params.pipSize,
                      )
                    : buildReversalBars(validCandles, configuredRevMin, configuredRevSize, params.pipSize, true);

    renkoTimeMap = barRes.timeMap;
    derivedOrderflowBars = barRes.bars;
    effectiveOrderflowThreshold = barRes.threshold > 0 ? barRes.threshold : null;
    effectiveOrderflowSecondaryThreshold =
      typeof barRes.secondaryThreshold === 'number' && barRes.secondaryThreshold > 0
        ? barRes.secondaryThreshold
        : null;
    // Hide base LWC candle bodies when Footprint overlay is ON OR when custom vector overlay (PnF X/O, Kagi Yang/Yin) paints them
    const hideBaseBarsForOverlay =
      Boolean(settings.orderflowBarFootprintOverlay) ||
      params.chartType === 'point-and-figure' ||
      params.chartType === 'kagi';
    const baseSym = validCandles[0]?.symbol || 'SYMBOL';
    const baseTf = validCandles[0]?.timeframe || '1m';
    derivedIndicatorCandles = new Array<CanonicalCandle>(barRes.bars.length);

    for (let i = 0; i < barRes.bars.length; i++) {
      const b = barRes.bars[i];
      const timeSec = b.logicalTimeSec as UTCTimestamp;
      const isBull =
        params.chartType === 'delta-bars'
          ? b.delta >= 0
          : params.chartType === 'point-and-figure' || params.chartType === 'kagi'
            ? b.isBullish
            : settings.colorBarsBasedOnPreviousClose
              ? i === 0
                ? b.close >= b.open
                : b.close >= barRes.bars[i - 1].close
              : b.close >= b.open;
      const bodyColor = hideBaseBarsForOverlay
        ? 'rgba(0, 0, 0, 0)'
        : isBull
          ? bullBodyColor
          : bearBodyColor;
      const borderColor = hideBaseBarsForOverlay
        ? 'rgba(0, 0, 0, 0)'
        : isBull
          ? bullBorderColor
          : bearBorderColor;
      const wickColor = hideBaseBarsForOverlay
        ? 'rgba(0, 0, 0, 0)'
        : params.chartType === 'range-bars' && isRangeWickless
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
      derivedIndicatorCandles[i] = {
        symbol: baseSym,
        timeframe: baseTf,
        openTimeMs: b.logicalTimeSec * 1000,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
        buyVolume: b.buyVolume,
        sellVolume: b.sellVolume,
        tradeCount: b.tradeCount,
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
    params.chartType === 'step-line' ||
    params.chartType === 'price-histogram' ||
    params.chartType === 'area' ||
    params.chartType === 'baseline';
  const renderedCount = isLineGroup ? lineData.length : candleData.length;

  const lastDerivedBar =
    derivedOrderflowBars && derivedOrderflowBars.length > 0
      ? derivedOrderflowBars[derivedOrderflowBars.length - 1]
      : null;
  const lastRawClose = validCandles.length > 0 ? validCandles[validCandles.length - 1].close : null;
  const nonTimeBarProgress = computeNonTimeBarProgress({
    chartType: params.chartType,
    lastBar: lastDerivedBar,
    threshold: effectiveOrderflowThreshold,
    secondaryThreshold: effectiveOrderflowSecondaryThreshold,
    livePrice: lastRawClose,
    renkoBoxSize: effectiveRenkoBoxSize,
    renkoVariant: settings.renkoVariant ?? 'classic',
  });

  return {
    chartType: params.chartType,
    candleData,
    lineData,
    volumeData,
    derivedIndicatorCandles,
    derivedOrderflowBars,
    effectiveOrderflowThreshold,
    effectiveOrderflowSecondaryThreshold,
    nonTimeBarProgress,
    legendsByTimeSec,
    renkoTimeMap,
    effectiveRenkoBoxSize,
    renkoAtrLockKey,
    renkoAnchor,
    insufficientAtrHistory,
    renderedCount,
  };
}
