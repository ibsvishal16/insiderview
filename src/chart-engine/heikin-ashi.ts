/**
 * Deterministic Heikin Ashi Calculation Pipeline.
 *
 * Integrity Rules:
 * - Computed strictly in memory from validated canonical OHLCV candles.
 * - Never mutates or overwrites canonical SQLite OHLCV records.
 * - Standard TradingView Heikin Ashi Formulas:
 *   HA_Close_t = (O_t + H_t + L_t + C_t) / 4
 *   HA_Open_0  = (O_0 + C_0) / 2
 *   HA_Open_t  = (HA_Open_{t-1} + HA_Close_{t-1}) / 2
 *   HA_High_t  = max(H_t, HA_Open_t, HA_Close_t)
 *   HA_Low_t   = min(L_t, HA_Open_t, HA_Close_t)
 */

import type { CanonicalCandle } from '../types/market';
import { extractValidSortedCandles } from './data-transformer';

export interface HeikinAshiBar {
  symbol: string;
  timeframe: CanonicalCandle['timeframe'];
  openTimeMs: number;
  timeSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
  canonicalOpen: number;
  canonicalHigh: number;
  canonicalLow: number;
  canonicalClose: number;
}

export function calculateHeikinAshi(
  rawCandles: readonly unknown[],
  options?: { alreadyValidated?: boolean },
): HeikinAshiBar[] {
  const { validCandles } = extractValidSortedCandles(rawCandles, options?.alreadyValidated);
  if (validCandles.length === 0) {
    return [];
  }

  const result = new Array<HeikinAshiBar>(validCandles.length);

  for (let i = 0; i < validCandles.length; i++) {
    const c = validCandles[i];
    const haClose = (c.open + c.high + c.low + c.close) / 4;
    const haOpen =
      i === 0 ? (c.open + c.close) / 2 : (result[i - 1].open + result[i - 1].close) / 2;
    const haHigh = Math.max(c.high, haOpen, haClose);
    const haLow = Math.min(c.low, haOpen, haClose);

    result[i] = {
      symbol: c.symbol,
      timeframe: c.timeframe,
      openTimeMs: c.openTimeMs,
      timeSec: Math.floor(c.openTimeMs / 1000),
      open: haOpen,
      high: haHigh,
      low: haLow,
      close: haClose,
      volume: c.volume,
      isComplete: c.isComplete,
      canonicalOpen: c.open,
      canonicalHigh: c.high,
      canonicalLow: c.low,
      canonicalClose: c.close,
    };
  }

  return result;
}
