import { describe, it, expect } from 'vitest';
import { resolveChartCandlePrecision } from '../components/chart/CandlestickChartWorkspace';
import type { CanonicalCandle } from '../types/market';

function makeCandle(open: number, high: number, low: number, close: number): CanonicalCandle {
  return {
    instrumentId: 'TEST:PAIR',
    symbol: 'TEST',
    timeframe: '1h',
    openTimeMs: 1_760_000_000_000,
    open,
    high,
    low,
    close,
    volume: 100,
    isComplete: true,
    volumeUnit: 'Base Currency',
    source: 'test',
    ingestedAt: '2026-11-28T00:00:00Z',
  };
}

describe('resolveChartCandlePrecision', () => {
  it('keeps Exness JPY pairs at 3 decimals despite IEEE-754 float noise or mid-pip quotes', () => {
    const chfJpy = { dataProvider: 'EXNESS_API', pricePrecision: 3, pipSize: 0.01 };
    const noisyCandle = makeCandle(190.79600000000002, 190.82100000000003, 190.792, 190.8025);
    expect(
      resolveChartCandlePrecision({
        candles: [noisyCandle],
        activeInstrument: chfJpy,
        selectedSymbol: 'CHFJPY',
      }),
    ).toBe(3);
  });

  it('keeps Exness EURUSD at 5 decimals and FYERS equities at 2 decimals', () => {
    expect(
      resolveChartCandlePrecision({
        candles: [makeCandle(1.0842100000000003, 1.0845, 1.084, 1.08435)],
        activeInstrument: { dataProvider: 'EXNESS_API', pricePrecision: 5, pipSize: 0.0001 },
        selectedSymbol: 'EURUSD',
      }),
    ).toBe(5);

    expect(
      resolveChartCandlePrecision({
        candles: [makeCandle(1280.0500000000002, 1281.0, 1279.5, 1280.45)],
        activeInstrument: { dataProvider: 'FYERS', pricePrecision: 2, pipSize: 0.05 },
        selectedSymbol: 'RELIANCE',
      }),
    ).toBe(2);
  });

  it('ignores IEEE-754 float artifacts on Binance crypto while preserving precision for sub-cent coins', () => {
    expect(
      resolveChartCandlePrecision({
        candles: [makeCandle(94500.25000000001, 94550.5, 94480.0, 94510.75)],
        activeInstrument: { dataProvider: 'BINANCE', pricePrecision: 2, pipSize: 0.01 },
        selectedSymbol: 'BTCUSDT',
      }),
    ).toBe(2);

    expect(
      resolveChartCandlePrecision({
        candles: [makeCandle(0.06425, 0.0649, 0.0638, 0.06455)],
        activeInstrument: { dataProvider: 'BINANCE', pricePrecision: 2, pipSize: 0.01 },
        selectedSymbol: 'DOGEUSDT',
      }),
    ).toBe(5);

    expect(
      resolveChartCandlePrecision({
        candles: [makeCandle(0.00001234, 0.0000125, 0.0000121, 0.00001242)],
        activeInstrument: { dataProvider: 'BINANCE', pricePrecision: 2, pipSize: 0.01 },
        selectedSymbol: '1000PEPEUSDT',
      }),
    ).toBe(8);
  });
});
