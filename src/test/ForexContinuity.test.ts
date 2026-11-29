import { describe, it, expect, beforeEach, vi } from 'vitest';
import { isCandleSeriesContinuous, isForexMarketClosedAt } from '../utils/timeframe';
import { HistoricalDataManager } from '../services/historical-data-manager';
import { backendClient } from '../services/backend-client';
import type { CanonicalCandle } from '../types/market';

function makeFxCandle(openTimeMs: number, timeframe: string = '1h'): CanonicalCandle {
  return {
    instrumentId: 'EXNESS:FOREX:EURUSD',
    symbol: 'EURUSD',
    timeframe,
    openTimeMs,
    open: 1.084,
    high: 1.085,
    low: 1.083,
    close: 1.0845,
    volume: 0,
    isComplete: true,
    source: 'EXNESS_API_REST',
    ingestedAt: '2026-11-26T00:00:00.000Z',
  };
}

describe('Forex Candle Series Continuity & Cache Invalidation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('permits legitimate Fri->Sun weekend closures but detects weekday missing candles', () => {
    const fri20 = Date.UTC(2026, 10, 13, 20, 0, 0);
    const fri21 = Date.UTC(2026, 10, 13, 21, 0, 0);
    const sun22 = Date.UTC(2026, 10, 15, 22, 0, 0);
    const sun23 = Date.UTC(2026, 10, 15, 23, 0, 0);

    expect(
      isCandleSeriesContinuous(
        [
          { openTimeMs: fri20 },
          { openTimeMs: fri21 },
          { openTimeMs: sun22 },
          { openTimeMs: sun23 },
        ],
        '1h',
        'EXNESS:FOREX:EURUSD',
      ),
    ).toBe(true);

    // Saturday market closed check against Friday close candle
    const satNoon = Date.UTC(2026, 10, 14, 12, 0, 0);
    expect(isForexMarketClosedAt(satNoon, fri21, 'EXNESS:FOREX:EURUSD')).toBe(true);

    // Weekday missing hour gap (Wed 11:00 -> Wed 13:00) must fail continuity
    const wed11 = Date.UTC(2026, 10, 25, 11, 0, 0);
    const wed13 = Date.UTC(2026, 10, 25, 13, 0, 0);
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: wed11 }, { openTimeMs: wed13 }],
        '1h',
        'EXNESS:FOREX:EURUSD',
      ),
    ).toBe(false);

    // XAUUSD daily break (21:45 -> 23:00 on 15m) is normal and continuous
    const xau2145 = Date.UTC(2026, 10, 10, 21, 45, 0);
    const xau2300 = Date.UTC(2026, 10, 10, 23, 0, 0);
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: xau2145 }, { openTimeMs: xau2300 }],
        '15m',
        'EXNESS:FOREX:XAUUSD',
      ),
    ).toBe(true);
  });

  it('evicts gapped Forex RAM series in HistoricalDataManager and reloads clean bars', async () => {
    const hdm = new HistoricalDataManager();
    const baseHour = Math.floor(Date.now() / 3_600_000) * 3_600_000;

    // Seed broken Forex response on first load (gap at baseHour - 2h)
    const fetchSpy = vi
      .spyOn(backendClient, 'fetchCandles')
      .mockResolvedValueOnce({
        instrumentId: 'EXNESS:FOREX:GBPUSD',
        symbol: 'GBPUSD',
        timeframe: '1h',
        count: 3,
        candles: [
          makeFxCandle(baseHour - 4 * 3_600_000, '1h'),
          makeFxCandle(baseHour - 3 * 3_600_000, '1h'),
          // Missing baseHour - 2h and - 1h!
          makeFxCandle(baseHour, '1h'),
        ],
        gaps: [],
        hasMoreBefore: false,
      })
      .mockResolvedValueOnce({
        instrumentId: 'EXNESS:FOREX:GBPUSD',
        symbol: 'GBPUSD',
        timeframe: '1h',
        count: 5,
        candles: [
          makeFxCandle(baseHour - 4 * 3_600_000, '1h'),
          makeFxCandle(baseHour - 3 * 3_600_000, '1h'),
          makeFxCandle(baseHour - 2 * 3_600_000, '1h'),
          makeFxCandle(baseHour - 1 * 3_600_000, '1h'),
          makeFxCandle(baseHour, '1h'),
        ],
        gaps: [],
        hasMoreBefore: false,
      });

    await hdm.loadInitialWindow({
      instrumentId: 'EXNESS:FOREX:GBPUSD',
      symbol: 'GBPUSD',
      timeframe: '1h',
    });

    // Cached series contains weekday gap -> must NOT return broken cached bars!
    expect(hdm.getSeriesWindow('EXNESS:FOREX:GBPUSD', '1h')).toBeNull();

    const healed = await hdm.loadInitialWindow({
      instrumentId: 'EXNESS:FOREX:GBPUSD',
      symbol: 'GBPUSD',
      timeframe: '1h',
    });
    expect(healed.candles).toHaveLength(5);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(hdm.getSeriesWindow('EXNESS:FOREX:GBPUSD', '1h')).not.toBeNull();
  });
});
