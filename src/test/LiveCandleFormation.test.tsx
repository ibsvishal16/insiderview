import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backendClient } from '../services/backend-client';
import { HistoricalDataManager } from '../services/historical-data-manager';
import type { CanonicalCandle } from '../types/market';

function makeCandle(
  instrumentId: string,
  symbol: string,
  provider: string,
  productType: 'SPOT' | 'FUTURES' | 'FOREX',
  timeframe: string,
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
  isComplete: boolean = false,
): CanonicalCandle {
  return {
    instrumentId,
    symbol,
    provider,
    productType,
    timeframe,
    openTimeMs,
    open,
    high,
    low,
    close,
    volume,
    isComplete,
    source: `${provider}_LIVE_WS`,
    ingestedAt: new Date(openTimeMs).toISOString(),
  };
}

describe('BUG-LIVE-CANDLE-002: Frontend Live Candle Formation & Incremental Ingestion', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('updates current candle incrementally in HistoricalDataManager without full refetch', async () => {
    const mgr = new HistoricalDataManager({
      initialLimit: 100,
      maxActiveCandles: 500,
    });

    const baseMs = 1700000040000;
    const initialCandle = makeCandle(
      'BINANCE:SPOT:BTCUSDT',
      'BTCUSDT',
      'BINANCE',
      'SPOT',
      '1m',
      baseMs,
      61000.0,
      61000.0,
      61000.0,
      61000.0,
      0.5,
      false,
    );

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      count: 1,
      gaps: [],
      candles: [initialCandle],
      hasMoreBefore: false,
    } as any);

    await mgr.loadInitialWindow({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });

    // Simulate incoming trade tick updating current bar
    const liveUpdate = makeCandle(
      'BINANCE:SPOT:BTCUSDT',
      'BTCUSDT',
      'BINANCE',
      'SPOT',
      '1m',
      baseMs,
      61000.0,
      61500.0,
      60800.0,
      61250.0,
      1.8,
      false,
    );

    const res = mgr.applyLiveCandle('BINANCE:SPOT:BTCUSDT', '1m', liveUpdate);
    expect(res.updatedWindow).toBe(true);
    expect(res.candles).not.toBeNull();
    expect(res.candles!.length).toBe(1);

    const updated = res.candles![0];
    expect(updated.open).toBe(61000.0);
    expect(updated.high).toBe(61500.0);
    expect(updated.low).toBe(60800.0);
    expect(updated.close).toBe(61250.0);
    expect(updated.volume).toBe(1.8);
    expect(updated.isComplete).toBe(false);
  });

  it('resolves key mapping bidirectionally between composite ID and raw symbol', async () => {
    const mgr = new HistoricalDataManager();
    const baseMs = 1700000040000;
    const initialCandle = makeCandle(
      'COINDCX:SPOT:BTCUSDT',
      'BTCUSDT',
      'COINDCX',
      'SPOT',
      '1m',
      baseMs,
      60000.0,
      60000.0,
      60000.0,
      60000.0,
      1.0,
      false,
    );

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      count: 1,
      gaps: [],
      candles: [initialCandle],
      hasMoreBefore: false,
    } as any);

    // Window loaded with symbol 'BTCUSDT'
    await mgr.loadInitialWindow({
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });

    // Incoming backend update with composite ID 'COINDCX:SPOT:BTCUSDT'
    const liveUpdate = makeCandle(
      'COINDCX:SPOT:BTCUSDT',
      'BTCUSDT',
      'COINDCX',
      'SPOT',
      '1m',
      baseMs,
      60000.0,
      60400.0,
      59900.0,
      60350.0,
      2.5,
      false,
    );

    const res = mgr.applyLiveCandle('COINDCX:SPOT:BTCUSDT', '1m', liveUpdate);
    expect(res.updatedWindow).toBe(true);
    expect(res.candles![0].close).toBe(60350.0);
  });

  it('handles timeframe rollover by finalizing previous candle and appending new forming candle', async () => {
    const mgr = new HistoricalDataManager();
    const baseMs = 1700000040000;
    const candle1 = makeCandle(
      'BINANCE:FUTURES:BTCUSDT',
      'BTCUSDT',
      'BINANCE',
      'FUTURES',
      '1m',
      baseMs,
      61000.0,
      61200.0,
      60900.0,
      61150.0,
      5.0,
      false,
    );

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      count: 1,
      gaps: [],
      candles: [candle1],
      hasMoreBefore: false,
    } as any);

    await mgr.loadInitialWindow({
      instrumentId: 'BINANCE:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });

    // Rollover: completed previous candle + new forming candle
    const completedCandle1 = { ...candle1, isComplete: true };
    const candle2 = makeCandle(
      'BINANCE:FUTURES:BTCUSDT',
      'BTCUSDT',
      'BINANCE',
      'FUTURES',
      '1m',
      baseMs + 60000,
      61150.0,
      61300.0,
      61100.0,
      61280.0,
      1.2,
      false,
    );

    const res = mgr.applyLiveCandle(
      'BINANCE:FUTURES:BTCUSDT',
      '1m',
      candle2,
      completedCandle1,
    );

    expect(res.updatedWindow).toBe(true);
    expect(res.candles!.length).toBe(2);
    expect(res.candles![0].isComplete).toBe(true);
    expect(res.candles![0].close).toBe(61150.0);
    expect(res.candles![1].openTimeMs).toBe(baseMs + 60000);
    expect(res.candles![1].isComplete).toBe(false);
    expect(res.candles![1].close).toBe(61280.0);
  });

  it('isolates candle updates by symbol and timeframe', async () => {
    const mgr = new HistoricalDataManager();
    const baseMs = 1700000040000;
    const btcCandle = makeCandle(
      'BINANCE:SPOT:BTCUSDT',
      'BTCUSDT',
      'BINANCE',
      'SPOT',
      '1m',
      baseMs,
      61000.0,
      61000.0,
      61000.0,
      61000.0,
      1.0,
    );

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      count: 1,
      gaps: [],
      candles: [btcCandle],
      hasMoreBefore: false,
    } as any);

    await mgr.loadInitialWindow({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });

    // Apply ETH update to BTC window -> must return updatedWindow: false
    const ethCandle = makeCandle(
      'BINANCE:SPOT:ETHUSDT',
      'ETHUSDT',
      'BINANCE',
      'SPOT',
      '1m',
      baseMs,
      3200.0,
      3250.0,
      3190.0,
      3220.0,
      10.0,
    );

    const resEth = mgr.applyLiveCandle('BINANCE:SPOT:ETHUSDT', '1m', ethCandle);
    expect(resEth.updatedWindow).toBe(false);

    // Apply 5m update to 1m window -> must return updatedWindow: false
    const btc5mCandle = makeCandle(
      'BINANCE:SPOT:BTCUSDT',
      'BTCUSDT',
      'BINANCE',
      'SPOT',
      '5m',
      baseMs,
      61000.0,
      61800.0,
      60900.0,
      61750.0,
      5.0,
    );

    const res5m = mgr.applyLiveCandle('BINANCE:SPOT:BTCUSDT', '5m', btc5mCandle);
    expect(res5m.updatedWindow).toBe(false);

    // Original 1m BTC candle remains intact
    const btcWin = mgr.getSeriesWindow('BINANCE:SPOT:BTCUSDT', '1m');
    expect(btcWin!.candles.length).toBe(1);
    expect(btcWin!.candles[0].close).toBe(61000.0);
  });
});
