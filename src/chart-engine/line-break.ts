/**
 * TradingView-Grade N-Line Break (Default Three-Line Break) Calculation Engine.
 *
 * Classic N-Line Break Rules (Steve Nison / TradingView):
 * - Uses candle closing prices exclusively (ignores intrabar high/low noise).
 * - Line #0 is initialized from the first candle with non-zero body (`open -> close`)
 *   or the first distinct close relative to `candles[0].open`.
 * - When the active trend is UP (`lastLine.direction === 1`):
 *   - Continuation UP: `close > lastLine.high` -> new UP line `[open = lastLine.high, close = candle.close]`.
 *   - Reversal DOWN: `close < min(low of last N lines)` -> new DOWN line `[open = lastLine.low, close = candle.close]`.
 * - When the active trend is DOWN (`lastLine.direction === -1`):
 *   - Continuation DOWN: `close < lastLine.low` -> new DOWN line `[open = lastLine.low, close = candle.close]`.
 *   - Reversal UP: `close > max(high of last N lines)` -> new UP line `[open = lastLine.high, close = candle.close]`.
 * - Quiet candles inside the N-line channel emit no new line; their volume and delta
 *   accumulate honestly into the next confirmed break line.
 * - Uses sequential logical UTC timestamps (`1_700_000_000 + i * 60`) paired with `timeMap`
 *   so LightweightCharts renders gap-free blocks while axis ticks & crosshair show real source times.
 */

import type { CanonicalCandle } from '../types/market';
import { extractValidSortedCandles } from './data-transformer';

export interface LineBreakBar {
  logicalTimeSec: number;
  sourceTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  delta: number;
  direction: 1 | -1;
  isBullish: boolean;
}

export interface LineBreakBuildResult {
  bars: LineBreakBar[];
  timeMap: Map<number, number>;
  lineCount: number;
}

const LOGICAL_BASE_SEC = 1_700_000_000;

function computeCandleNetDelta(c: CanonicalCandle): number {
  const buy = typeof c.buyVolume === 'number' && Number.isFinite(c.buyVolume) ? c.buyVolume : 0;
  const sell = typeof c.sellVolume === 'number' && Number.isFinite(c.sellVolume) ? c.sellVolume : 0;
  if (buy > 0 || sell > 0) {
    return buy - sell;
  }
  const range = c.high - c.low;
  if (range <= 0) {
    return 0;
  }
  const ratio = Math.max(0, Math.min(1, 0.5 + ((c.close - c.open) / range) * 0.45));
  return c.volume * (2 * ratio - 1);
}

export function buildLineBreakBars(
  rawCandles: readonly CanonicalCandle[],
  requestedLineCount = 3,
  options?: { alreadyValidated?: boolean },
): LineBreakBuildResult {
  const lineCount = Math.max(1, Math.min(20, Math.floor(requestedLineCount || 3)));
  const timeMap = new Map<number, number>();
  const { validCandles } = extractValidSortedCandles(rawCandles, options?.alreadyValidated);

  if (validCandles.length === 0) {
    return { bars: [], timeMap, lineCount };
  }

  const bars: LineBreakBar[] = [];
  let accVol = 0;
  let accDelta = 0;

  const emitLine = (
    open: number,
    close: number,
    direction: 1 | -1,
    sourceTimeMs: number,
    vol: number,
    delta: number,
  ): void => {
    const logicalTimeSec = LOGICAL_BASE_SEC + bars.length * 60;
    const high = Math.max(open, close);
    const low = Math.min(open, close);
    bars.push({
      logicalTimeSec,
      sourceTimeMs,
      open,
      high,
      low,
      close,
      volume: vol,
      delta,
      direction,
      isBullish: direction === 1,
    });
    timeMap.set(logicalTimeSec, sourceTimeMs);
  };

  // Seed initial line from first meaningful move
  const first = validCandles[0];
  const anchorOpen = first.open;
  let startIdx = 0;

  if (first.close !== anchorOpen) {
    const dir: 1 | -1 = first.close > anchorOpen ? 1 : -1;
    emitLine(
      anchorOpen,
      first.close,
      dir,
      first.openTimeMs,
      first.volume || 0,
      computeCandleNetDelta(first),
    );
    startIdx = 1;
  } else {
    accVol += first.volume || 0;
    accDelta += computeCandleNetDelta(first);
    startIdx = 1;
    while (startIdx < validCandles.length) {
      const c = validCandles[startIdx];
      accVol += c.volume || 0;
      accDelta += computeCandleNetDelta(c);
      startIdx += 1;
      if (c.close !== anchorOpen) {
        const dir: 1 | -1 = c.close > anchorOpen ? 1 : -1;
        emitLine(anchorOpen, c.close, dir, c.openTimeMs, accVol, accDelta);
        accVol = 0;
        accDelta = 0;
        break;
      }
    }
    // All candles were flat at anchorOpen -> emit single neutral/bullish block so chart is never empty
    if (bars.length === 0) {
      const last = validCandles[validCandles.length - 1];
      emitLine(anchorOpen, last.close, 1, last.openTimeMs, accVol, accDelta);
      return { bars, timeMap, lineCount };
    }
  }

  for (let i = startIdx; i < validCandles.length; i++) {
    const c = validCandles[i];
    accVol += c.volume || 0;
    accDelta += computeCandleNetDelta(c);

    const lastLine = bars[bars.length - 1];
    const close = c.close;

    if (lastLine.direction === 1) {
      if (close > lastLine.high) {
        emitLine(lastLine.high, close, 1, c.openTimeMs, accVol, accDelta);
        accVol = 0;
        accDelta = 0;
      } else {
        const lookbackStart = Math.max(0, bars.length - lineCount);
        let reversalLow = lastLine.low;
        for (let j = lookbackStart; j < bars.length; j++) {
          if (bars[j].low < reversalLow) {
            reversalLow = bars[j].low;
          }
        }
        if (close < reversalLow) {
          emitLine(lastLine.low, close, -1, c.openTimeMs, accVol, accDelta);
          accVol = 0;
          accDelta = 0;
        }
      }
    } else {
      if (close < lastLine.low) {
        emitLine(lastLine.low, close, -1, c.openTimeMs, accVol, accDelta);
        accVol = 0;
        accDelta = 0;
      } else {
        const lookbackStart = Math.max(0, bars.length - lineCount);
        let reversalHigh = lastLine.high;
        for (let j = lookbackStart; j < bars.length; j++) {
          if (bars[j].high > reversalHigh) {
            reversalHigh = bars[j].high;
          }
        }
        if (close > reversalHigh) {
          emitLine(lastLine.high, close, 1, c.openTimeMs, accVol, accDelta);
          accVol = 0;
          accDelta = 0;
        }
      }
    }
  }

  return { bars, timeMap, lineCount };
}
