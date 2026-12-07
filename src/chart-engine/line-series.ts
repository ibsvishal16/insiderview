/**
 * Line Series Transformation & Options Module (Lightweight Charts v5).
 *
 * Integrity Rules:
 * - Maps canonical candle close prices directly to `LineData<UTCTimestamp>`.
 * - Preserves original UTC candle timestamps (converted from milliseconds to seconds).
 * - Handles empty datasets honestly by returning an empty array (`[]`).
 * - Never mutates input canonical candles.
 */

import {
  LineStyle,
  PriceLineSource,
  type LineData,
  type LineSeriesPartialOptions,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { CanonicalCandle, CrosshairLegendData } from '../types/market';
import { computeOhlcLegendFromCandle, extractValidSortedCandles } from './data-transformer';

export interface LineSeriesBuildResult {
  points: LineData<UTCTimestamp>[];
  validCandles: CanonicalCandle[];
  legendsByTimeSec: Map<number, CrosshairLegendData>;
  rejectedCount: number;
}

export function buildLineSeriesData(
  rawCandles: readonly unknown[],
  options?: { alreadyValidated?: boolean },
): LineSeriesBuildResult {
  const { validCandles, rejectedCount } = extractValidSortedCandles(
    rawCandles,
    options?.alreadyValidated,
  );
  const points = new Array<LineData<UTCTimestamp>>(validCandles.length);
  const legendsByTimeSec = new Map<number, CrosshairLegendData>();

  for (let i = 0; i < validCandles.length; i++) {
    const candle = validCandles[i];
    const timeSec = Math.floor(candle.openTimeMs / 1000) as UTCTimestamp;
    points[i] = {
      time: timeSec,
      value: candle.close,
    };
    legendsByTimeSec.set(timeSec, computeOhlcLegendFromCandle(candle));
  }

  return {
    points,
    validCandles,
    legendsByTimeSec,
    rejectedCount,
  };
}

export function createLineSeriesOptions(params: {
  lineColor?: string;
  pricePrecision: number;
  pipSize: number;
  visible?: boolean;
  hasData?: boolean;
}): LineSeriesPartialOptions {
  const color = params.lineColor ?? '#2962FF';
  const visible = params.visible ?? true;
  const hasData = params.hasData ?? false;

  return {
    visible,
    color,
    lineWidth: 2,
    priceLineVisible: visible && hasData,
    priceLineSource: PriceLineSource.LastBar,
    priceLineWidth: 1,
    priceLineStyle: LineStyle.Dotted,
    priceLineColor: color,
    lastValueVisible: visible && hasData,
    priceFormat: {
      type: 'price',
      precision: params.pricePrecision,
      minMove: params.pipSize,
    },
  };
}
