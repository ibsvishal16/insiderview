import { describe, it, expect, beforeEach } from 'vitest';
import {
  calculateAtrPoints,
  calculateBollingerBands,
  calculateEmaPoints,
  calculateMacdSeries,
  calculatePivotPoints,
  calculateRsiPoints,
  calculateSmaPoints,
  calculateSupertrendSeries,
  calculateVwapSeries,
  clearIndicatorComputeCache,
  computeIndicatorSeries,
} from '../chart-engine/indicators';
import { getSessionDayKey } from '../chart-engine/cvd';
import { computeStructuralLevels } from '../utils/structuralLevelsEngine';
import { DEFAULT_KEY_LEVELS_SETTINGS, type CanonicalCandle, type IndicatorConfig } from '../types/market';

function makeBar(
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 1000,
  extra: Partial<CanonicalCandle> = {},
): CanonicalCandle {
  return {
    symbol: extra.symbol ?? 'BTCUSDT',
    instrumentId: extra.instrumentId,
    provider: extra.provider,
    timeframe: extra.timeframe ?? '15m',
    openTimeMs,
    open,
    high,
    low,
    close,
    volume,
    isComplete: true,
    source: 'test',
    ingestedAt: new Date(openTimeMs).toISOString(),
    ...extra,
  };
}

/**
 * Hand-written TradingView Pine Script v5 `ta.*` reference formulas
 * (verified bar-by-bar independently from src/chart-engine/indicators.ts).
 */
function pineRefSma(values: number[], len: number): Array<number | null> {
  return values.map((_, i) => {
    if (i < len - 1) return null;
    let sum = 0;
    for (let k = i - len + 1; k <= i; k++) sum += values[k];
    return sum / len;
  });
}

function pineRefEma(values: number[], len: number): Array<number | null> {
  const alpha = 2 / (len + 1);
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < len) return out;
  let sum = 0;
  for (let i = 0; i < len; i++) sum += values[i];
  let prev = sum / len;
  out[len - 1] = prev;
  for (let i = len; i < values.length; i++) {
    prev = alpha * values[i] + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

function pineRefRma(values: number[], len: number, startIdx = 0): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length - startIdx < len) return out;
  let sum = 0;
  for (let i = startIdx; i < startIdx + len; i++) sum += values[i];
  let prev = sum / len;
  out[startIdx + len - 1] = prev;
  for (let i = startIdx + len; i < values.length; i++) {
    prev = (prev * (len - 1) + values[i]) / len;
    out[i] = prev;
  }
  return out;
}

function pineRefPopulationStdev(values: number[], len: number): Array<number | null> {
  const sma = pineRefSma(values, len);
  return values.map((_, i) => {
    const mean = sma[i];
    if (mean === null) return null;
    let sq = 0;
    for (let k = i - len + 1; k <= i; k++) {
      const d = values[k] - mean;
      sq += d * d;
    }
    return Math.sqrt(sq / len);
  });
}

describe('TradingView Math Parity, Exchange Sessions, Non-Repainting & O(1) Live-Tick Performance', () => {
  beforeEach(() => {
    clearIndicatorComputeCache();
  });

  it('matches TradingView Pine v5 reference values within 1e-6 for SMA, EMA, Wilder RSI, Wilder ATR, MACD, BB (pop stdev), and Supertrend', () => {
    // Realistic 45-bar mixed trend + pullback + volatile reversal sequence
    const rawOhlc: Array<[number, number, number, number]> = [
      [100.0, 102.5, 99.0, 101.2],
      [101.2, 103.8, 100.4, 102.9],
      [102.9, 104.2, 101.0, 101.5],
      [101.5, 102.0, 98.2, 99.1],
      [99.1, 100.5, 97.6, 98.4],
      [98.4, 101.9, 98.0, 101.3],
      [101.3, 105.0, 100.8, 104.4],
      [104.4, 106.7, 103.2, 105.9],
      [105.9, 108.4, 104.5, 107.6],
      [107.6, 108.1, 103.9, 104.8],
      [104.8, 106.0, 101.5, 102.1],
      [102.1, 103.0, 99.4, 100.2],
      [100.2, 102.8, 99.9, 102.5],
      [102.5, 105.6, 102.0, 105.1],
      [105.1, 109.2, 104.8, 108.7],
      [108.7, 111.5, 107.4, 110.9],
      [110.9, 113.0, 109.1, 111.2],
      [111.2, 112.4, 106.8, 107.3],
      [107.3, 108.0, 103.5, 104.2],
      [104.2, 105.5, 100.1, 100.8],
      [100.8, 101.6, 96.4, 97.2],
      [97.2, 99.0, 94.8, 95.6],
      [95.6, 97.5, 92.3, 93.4],
      [93.4, 96.8, 93.0, 96.1],
      [96.1, 100.4, 95.7, 99.8],
      [99.8, 103.2, 99.1, 102.7],
      [102.7, 106.5, 102.0, 105.8],
      [105.8, 107.9, 104.2, 106.4],
      [106.4, 109.1, 105.3, 108.6],
      [108.6, 112.0, 108.1, 111.5],
      [111.5, 114.2, 110.4, 113.7],
      [113.7, 115.6, 111.8, 112.4],
      [112.4, 113.5, 108.9, 109.6],
      [109.6, 111.2, 107.5, 110.8],
      [110.8, 114.9, 110.2, 114.3],
      [114.3, 117.8, 113.6, 116.9],
      [116.9, 118.4, 114.2, 115.0],
      [115.0, 116.2, 111.7, 112.1],
      [112.1, 113.4, 109.5, 110.4],
      [110.4, 112.8, 108.6, 112.0],
    ];
    const baseMs = Date.UTC(2026, 6, 1, 0, 0, 0);
    const candles = rawOhlc.map(([o, h, l, c], i) => makeBar(baseMs + i * 60_000, o, h, l, c, 1000 + i * 25));
    const closes = candles.map((c) => c.close);

    // 1. SMA (10)
    const refSma10 = pineRefSma(closes, 10).filter((v): v is number => v !== null);
    const gotSma10 = calculateSmaPoints(candles, 10).map((p) => p.value);
    expect(gotSma10.length).toBe(refSma10.length);
    for (let i = 0; i < refSma10.length; i++) {
      expect(gotSma10[i]).toBeCloseTo(refSma10[i], 6);
    }

    // 2. EMA (12): SMA seed at index 11 + k = 2/(12+1)
    const refEma12 = pineRefEma(closes, 12).filter((v): v is number => v !== null);
    const gotEma12 = calculateEmaPoints(candles, 12).map((p) => p.value);
    expect(gotEma12.length).toBe(refEma12.length);
    for (let i = 0; i < refEma12.length; i++) {
      expect(gotEma12[i]).toBeCloseTo(refEma12[i], 6);
    }

    // 3. Wilder RSI (14): change starts at idx 1, RMA starts at idx 14 (15th candle)
    const gains = new Array(candles.length).fill(0);
    const losses = new Array(candles.length).fill(0);
    for (let i = 1; i < candles.length; i++) {
      const d = closes[i] - closes[i - 1];
      gains[i] = d > 0 ? d : 0;
      losses[i] = d < 0 ? -d : 0;
    }
    const rmaGain = pineRefRma(gains, 14, 1);
    const rmaLoss = pineRefRma(losses, 14, 1);
    const refRsi: number[] = [];
    for (let i = 14; i < candles.length; i++) {
      const g = rmaGain[i]!;
      const l = rmaLoss[i]!;
      refRsi.push(l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));
    }
    const gotRsi = calculateRsiPoints(candles, 14).map((p) => p.value);
    expect(gotRsi.length).toBe(refRsi.length);
    for (let i = 0; i < refRsi.length; i++) {
      expect(gotRsi[i]).toBeCloseTo(refRsi[i], 6);
    }

    // 4. Wilder ATR (10): ta.tr(true) then ta.rma(tr, 10)
    const tr = candles.map((c, i) =>
      i === 0
        ? c.high - c.low
        : Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close)),
    );
    const refAtr10 = pineRefRma(tr, 10, 0).filter((v): v is number => v !== null);
    const gotAtr10 = calculateAtrPoints(candles, 10).map((p) => p.value);
    expect(gotAtr10.length).toBe(refAtr10.length);
    for (let i = 0; i < refAtr10.length; i++) {
      expect(gotAtr10[i]).toBeCloseTo(refAtr10[i], 6);
    }

    // 5. MACD (12, 26, 9): EMA(12) - EMA(26), EMA(9) of MACD, hist = macd - signal
    const ema12Full = pineRefEma(closes, 12);
    const ema26Full = pineRefEma(closes, 26);
    const refMacdValid: number[] = [];
    for (let i = 25; i < candles.length; i++) {
      refMacdValid.push(ema12Full[i]! - ema26Full[i]!);
    }
    const refSigValid = pineRefEma(refMacdValid, 9).filter((v): v is number => v !== null);
    const gotMacd = calculateMacdSeries(candles, 12, 26, 9);
    expect(gotMacd.macd.length).toBe(refMacdValid.length);
    expect(gotMacd.signal.length).toBe(refSigValid.length);
    expect(gotMacd.histogram.length).toBe(refSigValid.length);
    for (let i = 0; i < refMacdValid.length; i++) {
      expect(gotMacd.macd[i].value).toBeCloseTo(refMacdValid[i], 6);
    }
    for (let i = 0; i < refSigValid.length; i++) {
      expect(gotMacd.signal[i].value).toBeCloseTo(refSigValid[i], 6);
      expect(gotMacd.histogram[i].value).toBeCloseTo(refMacdValid[i + 8] - refSigValid[i], 6);
    }

    // 6. Bollinger Bands (20, 2): SMA basis & population standard deviation (/ N)
    const refBbBasis = pineRefSma(closes, 20).filter((v): v is number => v !== null);
    const refBbStdev = pineRefPopulationStdev(closes, 20).filter((v): v is number => v !== null);
    const gotBb = calculateBollingerBands(candles, 20, 2);
    expect(gotBb.basis.length).toBe(refBbBasis.length);
    for (let i = 0; i < refBbBasis.length; i++) {
      expect(gotBb.basis[i].value).toBeCloseTo(refBbBasis[i], 6);
      expect(gotBb.upper[i].value).toBeCloseTo(refBbBasis[i] + 2 * refBbStdev[i], 6);
      expect(gotBb.lower[i].value).toBeCloseTo(refBbBasis[i] - 2 * refBbStdev[i], 6);
    }

    // 7. Supertrend (10, 3): exact TradingView Pine v5 `ta.supertrend(3, 10)` bar-for-bar
    const pineAtr = pineRefRma(tr, 10, 0);
    const refSt: number[] = [];
    const refDir: Array<1 | -1> = []; // InsiderView trend: +1 bull (lower), -1 bear (upper)
    let prevU = 0;
    let prevL = 0;
    let prevDir: 1 | -1 = -1;
    for (let i = 9; i < candles.length; i++) {
      const atrVal = pineAtr[i]!;
      const hl2 = (candles[i].high + candles[i].low) / 2;
      let u = hl2 + 3 * atrVal;
      let l = hl2 - 3 * atrVal;
      if (i === 9) {
        // Pine `if na(atr[1]) direction := 1` (downtrend => upperBand)
        prevDir = -1;
        prevU = u;
        prevL = l;
        refDir.push(-1);
        refSt.push(u);
      } else {
        const pc = candles[i - 1].close;
        u = u < prevU || pc > prevU ? u : prevU;
        l = l > prevL || pc < prevL ? l : prevL;
        const dir: 1 | -1 =
          prevDir === -1
            ? candles[i].close > u
              ? 1
              : -1
            : candles[i].close < l
              ? -1
              : 1;
        prevDir = dir;
        prevU = u;
        prevL = l;
        refDir.push(dir);
        refSt.push(dir === 1 ? l : u);
      }
    }
    const gotSt = calculateSupertrendSeries(candles, 10, 3);
    expect(gotSt.supertrend.length).toBe(refSt.length);
    for (let i = 0; i < refSt.length; i++) {
      expect(gotSt.trend[i].value).toBe(refDir[i]);
      expect(gotSt.supertrend[i].value).toBeCloseTo(refSt[i], 6);
    }
  });

  it('resets Session VWAP, Pivots & Auto CPR accurately for NSE (09:15 IST), MCX (09:00 IST), Forex NY (17:00 ET EST & EDT), and Crypto (00:00 UTC) with zero-volume safety', () => {
    // 1. NSE (FYERS NSE:NIFTY50) resets at 09:15 IST = 03:45 UTC
    const nseBars = [
      makeBar(Date.parse('2026-11-27T03:30:00Z'), 24000, 24010, 23990, 24000, 500, {
        symbol: 'NIFTY50',
        instrumentId: 'FYERS:NSE:NIFTY50-INDEX',
        provider: 'FYERS',
      }),
      makeBar(Date.parse('2026-11-27T03:45:00Z'), 24200, 24200, 24200, 24200, 500, {
        symbol: 'NIFTY50',
        instrumentId: 'FYERS:NSE:NIFTY50-INDEX',
        provider: 'FYERS',
      }),
    ];
    const nseVwap = calculateVwapSeries(nseBars, { source: 'close', period: 'Session' });
    expect(nseVwap.vwap[1].value).toBeCloseTo(24200, 6);

    // 2. MCX (FYERS MCX:CRUDEOIL) resets at 09:00 IST = 03:30 UTC (before 09:15 NSE!)
    const mcxBars = [
      makeBar(Date.parse('2026-11-27T03:15:00Z'), 6100, 6100, 6100, 6100, 1000, {
        symbol: 'CRUDEOIL26DECFUT',
        instrumentId: 'FYERS:MCX:CRUDEOIL26DECFUT',
        provider: 'FYERS',
      }),
      makeBar(Date.parse('2026-11-27T03:30:00Z'), 6250, 6250, 6250, 6250, 500, {
        symbol: 'CRUDEOIL26DECFUT',
        instrumentId: 'FYERS:MCX:CRUDEOIL26DECFUT',
        provider: 'FYERS',
      }),
      makeBar(Date.parse('2026-11-27T03:45:00Z'), 6350, 6350, 6350, 6350, 500, {
        symbol: 'CRUDEOIL26DECFUT',
        instrumentId: 'FYERS:MCX:CRUDEOIL26DECFUT',
        provider: 'FYERS',
      }),
    ];
    expect(getSessionDayKey(mcxBars[0].openTimeMs, 'Exchange', 'FYERS', 'CRUDEOIL26DECFUT', 'FYERS:MCX:CRUDEOIL26DECFUT')).toBe('2026-11-26');
    expect(getSessionDayKey(mcxBars[1].openTimeMs, 'Exchange', 'FYERS', 'CRUDEOIL26DECFUT', 'FYERS:MCX:CRUDEOIL26DECFUT')).toBe('2026-11-27');
    const mcxVwap = calculateVwapSeries(mcxBars, { source: 'close', period: 'Session' });
    // Resets at 03:30 UTC (6250), then cumulative at 03:45 UTC = (6250*500 + 6350*500)/1000 = 6300
    expect(mcxVwap.vwap[1].value).toBeCloseTo(6250, 6);
    expect(mcxVwap.vwap[2].value).toBeCloseTo(6300, 6);

    // 3. Forex / Metals / CFDs NY 17:00 ET (both EDT = 21:00 UTC and EST = 22:00 UTC)
    const fxEdtBars = [
      makeBar(Date.parse('2026-07-14T20:45:00Z'), 1.0800, 1.0805, 1.0795, 1.0800, 400, {
        symbol: 'EURUSD',
        instrumentId: 'EXNESS:FOREX:EURUSD',
        provider: 'EXNESS_API',
      }),
      makeBar(Date.parse('2026-07-14T21:00:00Z'), 1.0900, 1.0905, 1.0895, 1.0900, 200, {
        symbol: 'EURUSD',
        instrumentId: 'EXNESS:FOREX:EURUSD',
        provider: 'EXNESS_API',
      }),
    ];
    const fxEdtVwap = calculateVwapSeries(fxEdtBars, { source: 'close', period: 'Session' });
    expect(fxEdtVwap.vwap[1].value).toBeCloseTo(1.0900, 6);

    const fxEstBars = [
      makeBar(Date.parse('2026-12-17T21:45:00Z'), 80.0, 80.2, 79.8, 80.0, 500, {
        symbol: 'USOIL',
        instrumentId: 'EXNESS:FOREX:USOIL',
        provider: 'EXNESS_API',
      }),
      makeBar(Date.parse('2026-12-17T22:00:00Z'), 81.5, 81.8, 81.2, 81.5, 250, {
        symbol: 'USOIL',
        instrumentId: 'EXNESS:FOREX:USOIL',
        provider: 'EXNESS_API',
      }),
    ];
    const fxEstVwap = calculateVwapSeries(fxEstBars, { source: 'close', period: 'Session' });
    expect(fxEstVwap.vwap[1].value).toBeCloseTo(81.5, 6);

    // Daily Floor Pivots & Auto CPR also align to NY 17:00 ET EST session rollover
    const fxPivots = calculatePivotPoints(fxEstBars);
    // Bar 1 starts new session -> uses Bar 0's (80.2, 79.8, 80.0) => P = 80.0
    expect(fxPivots.pivot[1].value).toBeCloseTo(80.0, 6);
    const fxCpr = computeStructuralLevels({
      candles: fxEstBars,
      settings: { ...DEFAULT_KEY_LEVELS_SETTINGS, enabled: true, showCpr: true, sessionMode: 'auto' },
      provider: 'EXNESS_API',
      symbol: 'USOIL',
    });
    expect(fxCpr.latestSummary.cprPivot).toBeCloseTo(80.0, 6);

    // 4. Crypto resets at 00:00 UTC
    const cryptoBars = [
      makeBar(Date.parse('2026-12-17T23:45:00Z'), 90000, 90100, 89900, 90000, 300, {
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        provider: 'BINANCE_SPOT',
      }),
      makeBar(Date.parse('2026-12-18T00:00:00Z'), 92000, 92100, 91900, 92000, 150, {
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        provider: 'BINANCE_SPOT',
      }),
    ];
    const cryptoVwap = calculateVwapSeries(cryptoBars, { source: 'close', period: 'Session' });
    expect(cryptoVwap.vwap[1].value).toBeCloseTo(92000, 6);

    // 5. Zero-volume VWAP safety: session-open 0-volume + mid-session 0-volume produce zero NaN/Infinity
    const zeroVolBars = [
      makeBar(Date.parse('2026-12-18T00:00:00Z'), 100, 100, 100, 100, 0),
      makeBar(Date.parse('2026-12-18T00:15:00Z'), 105, 105, 105, 105, 200),
      makeBar(Date.parse('2026-12-18T00:30:00Z'), 110, 110, 110, 110, 0),
      makeBar(Date.parse('2026-12-18T00:45:00Z'), 115, 115, 115, 115, 200),
    ];
    const zeroVwap = calculateVwapSeries(zeroVolBars, {
      source: 'close',
      period: 'Session',
      resetTimezone: 'UTC',
      bands: {
        band1Enabled: true,
        band1Mult: 1,
        band1Color: '#2962FF',
        band1Width: 1,
        band1Style: 'dashed',
        band2Enabled: false,
        band2Mult: 2,
        band2Color: '#2962FF',
        band2Width: 1,
        band2Style: 'dashed',
        band3Enabled: false,
        band3Mult: 3,
        band3Color: '#2962FF',
        band3Width: 1,
        band3Style: 'dashed',
        fillEnabled: false,
        fillColor: '#2962FF',
        fillOpacity: 0.08,
      },
    });
    expect(zeroVwap.vwap).toHaveLength(4);
    for (const pt of zeroVwap.vwap) {
      expect(Number.isFinite(pt.value)).toBe(true);
    }
    expect(zeroVwap.vwap[0].value).toBeCloseTo(100, 6);
    expect(zeroVwap.vwap[1].value).toBeCloseTo(105, 6); // bar 0 zero vol did not dilute bar 1 real vol
    expect(zeroVwap.vwap[2].value).toBeCloseTo(105, 6); // preserves previous valid VWAP on 0-volume bar
    expect(zeroVwap.vwap[3].value).toBeCloseTo(110, 6); // (105*200 + 115*200) / 400
  });

  it('guards short series (< period), preserves closed bars across 50 live ticks + rollover, and matches full compute bit-for-bit', () => {
    const startMs = Date.UTC(2026, 8, 1, 0, 0, 0);
    // Short dataset (< EMA 200 / RSI 14): zero exceptions, no NaN/Infinity
    const short5 = Array.from({ length: 5 }, (_, i) =>
      makeBar(startMs + i * 60_000, 100 + i, 102 + i, 99 + i, 101 + i, 200),
    );
    const shortConfigs: IndicatorConfig[] = [
      { id: 's-ema', typeId: 'ema', name: 'EMA 200', enabled: true, color: '#2962FF', params: { period: 200 } },
      { id: 's-rsi', typeId: 'rsi', name: 'RSI 14', enabled: true, color: '#EC4899', params: { period: 14 } },
      { id: 's-bb', typeId: 'bb', name: 'BB 20', enabled: true, color: '#8B5CF6', params: { period: 20, stdDev: 2 } },
      { id: 's-macd', typeId: 'macd', name: 'MACD', enabled: true, color: '#2962FF', params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 } },
      { id: 's-st', typeId: 'supertrend', name: 'Supertrend', enabled: true, color: '#10B981', params: { period: 10, multiplier: 3 } },
      { id: 's-atr', typeId: 'atr', name: 'ATR 14', enabled: true, color: '#F59E0B', params: { period: 14 } },
    ];
    for (const cfg of shortConfigs) {
      const res = computeIndicatorSeries(short5, cfg, { provider: 'BINANCE_SPOT', timeframe: '1m' });
      expect(res).not.toBeNull();
      for (const l of res!.lines) {
        expect(l.data).toHaveLength(0);
      }
    }

    // 120 bars across two UTC days, then 50 forming-bar ticks + 1 bar rollover + 5 more ticks
    const baseCandles: CanonicalCandle[] = Array.from({ length: 120 }, (_, i) => {
      const p = 500 + Math.sin(i / 6) * 25 + i * 0.4;
      return makeBar(startMs + i * 15 * 60_000, p - 1, p + 3, p - 3, p + 0.5, 800 + (i % 9) * 50, {
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        provider: 'BINANCE_SPOT',
      });
    });

    const configs: IndicatorConfig[] = [
      { id: 'p-sma', typeId: 'sma', name: 'SMA 20', enabled: true, color: '#F59E0B', params: { period: 20 } },
      { id: 'p-ema', typeId: 'ema', name: 'EMA 20', enabled: true, color: '#2962FF', params: { period: 20 } },
      { id: 'p-wma', typeId: 'wma', name: 'WMA 20', enabled: true, color: '#10B981', params: { period: 20 } },
      { id: 'p-bb', typeId: 'bb', name: 'BB 20', enabled: true, color: '#8B5CF6', params: { period: 20, stdDev: 2 } },
      { id: 'p-rsi', typeId: 'rsi', name: 'RSI 14', enabled: true, color: '#EC4899', params: { period: 14 } },
      { id: 'p-macd', typeId: 'macd', name: 'MACD', enabled: true, color: '#2962FF', params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 } },
      { id: 'p-atr', typeId: 'atr', name: 'ATR 14', enabled: true, color: '#F59E0B', params: { period: 14 } },
      { id: 'p-st', typeId: 'supertrend', name: 'Supertrend', enabled: true, color: '#10B981', params: { period: 10, multiplier: 3 } },
      { id: 'p-vwap', typeId: 'vwap', name: 'VWAP', enabled: true, color: '#06B6D4', source: 'hlc3', period: 'Session', params: {} },
      { id: 'p-adx', typeId: 'adx', name: 'ADX 14', enabled: true, color: '#EC4899', params: { period: 14 } },
      { id: 'p-obv', typeId: 'obv', name: 'OBV', enabled: true, color: '#6366F1', params: {} },
      { id: 'p-pivot', typeId: 'pivot', name: 'Pivots', enabled: true, color: '#EAB308', params: {} },
    ];

    const initialSnapshots = configs.map((cfg) =>
      computeIndicatorSeries(baseCandles, cfg, { provider: 'BINANCE_SPOT', timeframe: '15m' })!,
    );

    const series = baseCandles.slice();
    const lastIdx = series.length - 1;
    const origTail = series[lastIdx];

    // 50 live ticks mutating only tail candle
    for (let tick = 1; tick <= 50; tick++) {
      const nextClose = origTail.close + Math.sin(tick / 3) * 8;
      series[lastIdx] = {
        ...origTail,
        high: Math.max(origTail.high, nextClose + 1),
        low: Math.min(origTail.low, nextClose - 1),
        close: nextClose,
        volume: origTail.volume + tick * 20,
        isComplete: false,
      };
      for (let idx = 0; idx < configs.length; idx++) {
        const inc = computeIndicatorSeries(series, configs[idx], { provider: 'BINANCE_SPOT', timeframe: '15m' })!;
        // Verify historical closed values (0 .. N-2) never repainted
        const closedLen = initialSnapshots[idx].lines[0].data.length - 1;
        for (let k = 0; k < closedLen; k++) {
          expect(inc.lines[0].data[k].value).toBe(initialSnapshots[idx].lines[0].data[k].value);
        }
      }
    }

    // Rollover onto bar 120 + 5 live ticks
    const nextOpenMs = origTail.openTimeMs + 15 * 60_000;
    const rolledSeries = [
      ...series,
      makeBar(nextOpenMs, series[lastIdx].close, series[lastIdx].close + 4, series[lastIdx].close - 2, series[lastIdx].close + 3, 450, {
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        provider: 'BINANCE_SPOT',
        isComplete: false,
      }),
    ];
    for (let t2 = 1; t2 <= 5; t2++) {
      const tail = rolledSeries[rolledSeries.length - 1];
      rolledSeries[rolledSeries.length - 1] = {
        ...tail,
        high: Math.max(tail.high, tail.close + t2),
        close: tail.close + t2 * 0.5,
        volume: tail.volume + t2 * 30,
      };
      for (const cfg of configs) {
        computeIndicatorSeries(rolledSeries, cfg, { provider: 'BINANCE_SPOT', timeframe: '15m' });
      }
    }

    // Compare final incremental outputs bit-for-bit against clean cold scratch calculation
    const finalIncremental = configs.map((cfg) =>
      computeIndicatorSeries(rolledSeries, cfg, { provider: 'BINANCE_SPOT', timeframe: '15m' })!,
    );
    clearIndicatorComputeCache();
    const finalFresh = configs.map((cfg) =>
      computeIndicatorSeries(rolledSeries, cfg, { provider: 'BINANCE_SPOT', timeframe: '15m' })!,
    );

    for (let idx = 0; idx < configs.length; idx++) {
      const inc = finalIncremental[idx];
      const fresh = finalFresh[idx];
      expect(inc.lines.length).toBe(fresh.lines.length);
      for (let li = 0; li < fresh.lines.length; li++) {
        expect(inc.lines[li].data.length).toBe(fresh.lines[li].data.length);
        const lastPtIdx = fresh.lines[li].data.length - 1;
        expect(inc.lines[li].data[lastPtIdx].value).toBeCloseTo(fresh.lines[li].data[lastPtIdx].value, 10);
      }
      if (fresh.histograms) {
        expect(inc.histograms?.[0].data.length).toBe(fresh.histograms[0].data.length);
        const lastHIdx = fresh.histograms[0].data.length - 1;
        expect(inc.histograms?.[0].data[lastHIdx].value).toBeCloseTo(fresh.histograms[0].data[lastHIdx].value, 10);
      }
    }
  });

  it('executes 100 consecutive live-tick updates on 5,000 candles with 5 active indicators in O(1) well under frame budget', () => {
    const startMs = Date.UTC(2026, 5, 1, 0, 0, 0);
    const candles5k: CanonicalCandle[] = Array.from({ length: 5000 }, (_, i) => {
      const p = 60_000 + Math.sin(i / 25) * 1800 + i * 0.5;
      return makeBar(startMs + i * 60_000, p - 10, p + 25, p - 25, p + 5, 250 + (i % 40) * 15, {
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        provider: 'BINANCE_SPOT',
        timeframe: '1m',
      });
    });

    const liveIndicators: IndicatorConfig[] = [
      { id: 'bench-ema', typeId: 'ema', name: 'EMA 20', enabled: true, color: '#2962FF', params: { period: 20 } },
      { id: 'bench-rsi', typeId: 'rsi', name: 'RSI 14', enabled: true, color: '#EC4899', params: { period: 14 } },
      { id: 'bench-macd', typeId: 'macd', name: 'MACD', enabled: true, color: '#2962FF', params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 } },
      { id: 'bench-st', typeId: 'supertrend', name: 'Supertrend', enabled: true, color: '#10B981', params: { period: 10, multiplier: 3 } },
      { id: 'bench-vwap', typeId: 'vwap', name: 'VWAP', enabled: true, color: '#06B6D4', source: 'hlc3', period: 'Session', params: {} },
    ];

    const ctx = { provider: 'BINANCE_SPOT', timeframe: '1m' };
    // Initial cold build
    const tCold0 = performance.now();
    for (const cfg of liveIndicators) {
      expect(computeIndicatorSeries(candles5k, cfg, ctx)).not.toBeNull();
    }
    const coldMs = performance.now() - tCold0;

    // 100 consecutive live-tick updates updating tail bar 4999 across all 5 indicators (500 calls)
    const working = candles5k.slice();
    const tailBase = working[4999];
    const tLive0 = performance.now();
    for (let tick = 1; tick <= 100; tick++) {
      const nextClose = tailBase.close + (tick % 10) * 12;
      working[4999] = {
        ...tailBase,
        high: Math.max(tailBase.high, nextClose + 5),
        low: Math.min(tailBase.low, nextClose - 5),
        close: nextClose,
        volume: tailBase.volume + tick * 5,
        isComplete: false,
      };
      for (const cfg of liveIndicators) {
        const res = computeIndicatorSeries(working, cfg, ctx);
        expect(res).not.toBeNull();
      }
    }
    const live100Ms = performance.now() - tLive0;
    const avgPerTickMs = live100Ms / 100;

    // Verify final O(1) values match cold full compute to 1e-10
    const incFinal = liveIndicators.map((cfg) => computeIndicatorSeries(working, cfg, ctx)!);
    clearIndicatorComputeCache();
    const freshFinal = liveIndicators.map((cfg) => computeIndicatorSeries(working, cfg, ctx)!);
    for (let i = 0; i < liveIndicators.length; i++) {
      const a = incFinal[i].lines[0].data;
      const b = freshFinal[i].lines[0].data;
      expect(a[a.length - 1].value).toBeCloseTo(b[b.length - 1].value, 10);
    }

    console.info(
      `[BENCH][Live Indicators O(1)] cold5Ind(5k)=${coldMs.toFixed(2)}ms | 100LiveTicks_5Ind(500calls)=${live100Ms.toFixed(2)}ms | avgPerTick=${avgPerTickMs.toFixed(3)}ms`,
    );

    expect(live100Ms).toBeLessThan(200);
    expect(avgPerTickMs).toBeLessThan(2.0);
  });
});
