import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HistoricalDataManager } from '../services/historical-data-manager';
import { backendClient } from '../services/backend-client';
import { rendererFrameCapController } from '../utils/frameRateLimiter';
import { isCandleSeriesContinuous } from '../utils/timeframe';
import type { CanonicalCandle } from '../types/market';

function makeCandle(openTimeMs: number, timeframe = '15m'): CanonicalCandle {
  return {
    instrumentId: 'BINANCE:SPOT:BTCUSD',
    symbol: 'BTCUSD',
    timeframe: timeframe as CanonicalCandle['timeframe'],
    openTimeMs,
    open: 90000,
    high: 90100,
    low: 89900,
    close: 90050,
    volume: 12.5,
    isComplete: true,
    source: 'BINANCE_SPOT',
    ingestedAt: new Date(openTimeMs).toISOString(),
  };
}

describe('Phase 2 Wave 2 Performance Optimizations', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    rendererFrameCapController.setHardwareProfile('balanced');
  });

  it('deduplicates concurrent loadInitialWindow calls in HistoricalDataManager (BN-02)', async () => {
    const hdm = new HistoricalDataManager();
    const now = Date.now();
    const bars = Array.from({ length: 10 }, (_, idx) =>
      makeCandle(now - (10 - idx) * 900_000, '15m'),
    );

    const fetchSpy = vi.spyOn(backendClient, 'fetchCandles').mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({
              instrumentId: 'BINANCE:SPOT:BTCUSD',
              symbol: 'BTCUSD',
              timeframe: '15m',
              count: bars.length,
              candles: bars,
              gaps: [],
              hasMoreBefore: false,
            });
          }, 25);
        }),
    );

    const [r1, r2] = await Promise.all([
      hdm.loadInitialWindow({ instrumentId: 'BINANCE:SPOT:BTCUSD', symbol: 'BTCUSD', timeframe: '15m' }),
      hdm.loadInitialWindow({ instrumentId: 'BINANCE:SPOT:BTCUSD', symbol: 'BTCUSD', timeframe: '15m' }),
    ]);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(r1.candles).toHaveLength(10);
    expect(r2.candles).toHaveLength(10);
  });

  it('preserves cache continuity when gaps are covered by recorded DataGap metadata while still invalidating unexplained gaps (BN-03)', () => {
    const t0 = 1_760_000_000_000;
    const step = 900_000;
    const gappedBars = [makeCandle(t0), makeCandle(t0 + step * 3)];

    // Without recorded DataGap, must still detect discontinuity
    expect(isCandleSeriesContinuous(gappedBars, '15m', 'BINANCE:SPOT:BTCUSD')).toBe(false);

    // With explicit DataGap covering missing window, continuity is preserved
    expect(
      isCandleSeriesContinuous(gappedBars, '15m', 'BINANCE:SPOT:BTCUSD', [
        { gapStartMs: t0 + step, gapEndMs: t0 + step * 2 },
      ]),
    ).toBe(true);
  });

  it('provides distinct resource budgets across hardware profiles and propagates into HistoricalDataManager (BN-05)', () => {
    const low = rendererFrameCapController.getProfileBudgets('low-resource');
    const bal = rendererFrameCapController.getProfileBudgets('balanced');
    const high = rendererFrameCapController.getProfileBudgets('high-performance');

    expect(low.initialCandleLimit).toBeLessThan(bal.initialCandleLimit);
    expect(bal.initialCandleLimit).toBeLessThan(high.initialCandleLimit);
    expect(low.maxActiveCandles).toBeLessThan(bal.maxActiveCandles);
    expect(bal.maxActiveCandles).toBeLessThan(high.maxActiveCandles);
    expect(low.overlayMaxBars).toBeLessThan(high.overlayMaxBars);
    expect(low.maxConcurrentCharts).toBeLessThanOrEqual(high.maxConcurrentCharts);

    const hdm = new HistoricalDataManager();
    hdm.applyHardwareProfileBudgets(low);
    expect(hdm.getConfig().initialLimit).toBe(low.initialCandleLimit);
    expect(hdm.getConfig().maxActiveCandles).toBe(low.maxActiveCandles);
  });
});
