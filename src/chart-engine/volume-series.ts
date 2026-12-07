/**
 * Volume Histogram Series Transformation & Options Module (Lightweight Charts v5).
 *
 * Integrity Rules:
 * - Uses actual candle volume synchronized with the active bar timestamp.
 * - Colors bullish bars (`close >= open` or `direction === 1`) using `bullishColor` + `volumeOpacity`.
 * - Colors bearish bars (`close < open` or `direction === -1`) using `bearishColor` + `volumeOpacity`.
 * - If volume is missing (`null`, `undefined`), non-finite (`NaN`, `Infinity`), or negative (`< 0`),
 *   omits the bar honestly and increments `missingVolumeCount` — never inventing or fabricating values.
 */

import type {
  HistogramData,
  HistogramSeriesPartialOptions,
  UTCTimestamp,
} from 'lightweight-charts';
import { DEFAULT_CHART_SETTINGS, hexToRgba } from './chart-settings';

export interface VolumeBarSource {
  openTimeMs?: number;
  timeSec?: number;
  open: number;
  close: number;
  volume?: number | null;
  volumeAvailable?: boolean;
  direction?: 1 | -1;
}

export interface VolumeHistogramBuildOptions {
  bullishColor?: string;
  bearishColor?: string;
  volumeOpacity?: number;
}

export interface VolumeHistogramBuildResult {
  bars: HistogramData<UTCTimestamp>[];
  missingVolumeCount: number;
}

export function isValidVolumeValue(volume: unknown): volume is number {
  return typeof volume === 'number' && Number.isFinite(volume) && volume >= 0;
}

export function buildVolumeHistogramData(
  sources: readonly VolumeBarSource[],
  options?: VolumeHistogramBuildOptions,
): VolumeHistogramBuildResult {
  const bullishHex = options?.bullishColor ?? DEFAULT_CHART_SETTINGS.bullishColor;
  const bearishHex = options?.bearishColor ?? DEFAULT_CHART_SETTINGS.bearishColor;
  const opacity = options?.volumeOpacity ?? DEFAULT_CHART_SETTINGS.volumeOpacity;

  const bullishRgba = hexToRgba(bullishHex, opacity);
  const bearishRgba = hexToRgba(bearishHex, opacity);

  // Fast linear pass when timestamps are already strictly ascending (true for validated series)
  const fastBars: HistogramData<UTCTimestamp>[] = [];
  let prevTimeSec = -1;
  let missingVolumeCount = 0;
  let needsFallbackDedupe = false;

  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    if (!src || typeof src !== 'object') {
      missingVolumeCount += 1;
      continue;
    }
    const timeSec =
      typeof src.timeSec === 'number' && Number.isFinite(src.timeSec) && src.timeSec > 0
        ? Math.floor(src.timeSec)
        : typeof src.openTimeMs === 'number' &&
            Number.isFinite(src.openTimeMs) &&
            src.openTimeMs > 0
          ? Math.floor(src.openTimeMs / 1000)
          : 0;
    if (timeSec <= 0 || src.volumeAvailable === false || !isValidVolumeValue(src.volume)) {
      missingVolumeCount += 1;
      continue;
    }
    if (timeSec <= prevTimeSec) {
      needsFallbackDedupe = true;
      break;
    }
    prevTimeSec = timeSec;
    const isBullish = src.direction !== undefined ? src.direction === 1 : src.close >= src.open;
    fastBars.push({
      time: timeSec as UTCTimestamp,
      value: src.volume,
      color: isBullish ? bullishRgba : bearishRgba,
    });
  }

  if (!needsFallbackDedupe) {
    return {
      bars: fastBars,
      missingVolumeCount,
    };
  }

  const dedupedByTimeSec = new Map<number, HistogramData<UTCTimestamp>>();
  missingVolumeCount = 0;

  for (const src of sources) {
    if (!src || typeof src !== 'object') {
      missingVolumeCount += 1;
      continue;
    }

    const timeSec =
      typeof src.timeSec === 'number' && Number.isFinite(src.timeSec) && src.timeSec > 0
        ? Math.floor(src.timeSec)
        : typeof src.openTimeMs === 'number' &&
            Number.isFinite(src.openTimeMs) &&
            src.openTimeMs > 0
          ? Math.floor(src.openTimeMs / 1000)
          : 0;

    if (timeSec <= 0) {
      missingVolumeCount += 1;
      continue;
    }

    if (src.volumeAvailable === false || !isValidVolumeValue(src.volume)) {
      missingVolumeCount += 1;
      continue;
    }

    const isBullish =
      src.direction !== undefined ? src.direction === 1 : src.close >= src.open;

    dedupedByTimeSec.set(timeSec, {
      time: timeSec as UTCTimestamp,
      value: src.volume,
      color: isBullish ? bullishRgba : bearishRgba,
    });
  }

  const bars = Array.from(dedupedByTimeSec.entries())
    .sort((a, b) => a[0] - b[0])
    .map((entry) => entry[1]);

  return {
    bars,
    missingVolumeCount,
  };
}

export function createVolumeSeriesOptions(visible: boolean): HistogramSeriesPartialOptions {
  return {
    visible,
    priceFormat: {
      type: 'volume',
    },
    priceScaleId: 'volume',
    priceLineVisible: false,
    lastValueVisible: false,
  };
}

export const VOLUME_PRICE_SCALE_MARGINS = Object.freeze({
  top: 0.8,
  bottom: 0,
});
