import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backendClient } from '../services/backend-client';
import { historicalDataManager } from '../services/historical-data-manager';
import type { CanonicalCandle } from '../types/market';
import { isQuoteOrLiveCandleSource, mergeCandlePreservingRange } from '../utils/candle-merge';
import { isMarketSessionOpen } from '../utils/marketHours';
import { formatCandleCloseCountdown, isCandleSeriesContinuous } from '../utils/timeframe';

function makeCandle(overrides: Partial<CanonicalCandle> = {}): CanonicalCandle {
  return {
    openTimeMs: Date.UTC(2026, 11, 1, 0, 0, 0),
    open: 100,
    high: 105,
    low: 95,
    close: 102,
    volume: 1000,
    isComplete: false,
    source: 'EXNESS_API_REST',
    ingestedAt: '2026-12-01T12:00:00.000Z',
    instrumentId: 'EXNESS:FOREX:EURUSD',
    symbol: 'EURUSD',
    timeframe: '1D',
    ...overrides,
  };
}

describe('Cross-Provider Candle Integrity Verification', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    (backendClient as unknown as { seriesCache: Map<string, unknown> }).seriesCache?.clear?.();
  });

  it('classifies quote-only and locally tick-formed live sources accurately without misclassifying native BINANCE_SPOT_WS', () => {
    expect(isQuoteOrLiveCandleSource('EXNESS_API_LIVE_QUOTES')).toBe(true);
    expect(isQuoteOrLiveCandleSource('fyers_ws')).toBe(true);
    expect(isQuoteOrLiveCandleSource('BINANCE_SPOT_LIVE')).toBe(true);
    expect(isQuoteOrLiveCandleSource('BINANCE_SPOT_LIVE_PARTIAL_RECONNECT_GAP')).toBe(true);

    // Native exchange klines & REST/aggregated series are authoritative
    expect(isQuoteOrLiveCandleSource('BINANCE_SPOT_WS')).toBe(false);
    expect(isQuoteOrLiveCandleSource('BINANCE_SPOT_REST')).toBe(false);
    expect(isQuoteOrLiveCandleSource('EXNESS_API_REST')).toBe(false);
    expect(isQuoteOrLiveCandleSource('fyers_rest')).toBe(false);
    expect(isQuoteOrLiveCandleSource('FYERS_AGGREGATION')).toBe(false);
  });

  it('restores FYERS/NSE authoritative open when fyers_rest arrives after fyers_ws live tick', async () => {
    const liveTickFirst = makeCandle({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      open: 1504.5,
      high: 1505.0,
      low: 1504.0,
      close: 1504.8,
      volume: 150,
      isComplete: false,
      source: 'fyers_ws',
    });
    const restAuthoritative = makeCandle({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      open: 1500.0,
      high: 1506.0,
      low: 1492.0,
      close: 1504.2,
      volume: 42000,
      isComplete: false,
      source: 'fyers_rest',
    });

    const merged = mergeCandlePreservingRange(liveTickFirst, restAuthoritative);
    expect(merged.open).toBeCloseTo(1500.0, 4);
    expect(merged.low).toBeCloseTo(1492.0, 4);
    expect(merged.high).toBeCloseTo(1506.0, 4);
    expect(merged.source).toBe('fyers_rest');

    // Subsequent fyers_ws tick must preserve 1500.0 open and 1492.0 low
    const tickNext = makeCandle({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      open: 1507.0,
      high: 1507.0,
      low: 1507.0,
      close: 1507.0,
      volume: 42300,
      isComplete: false,
      source: 'fyers_ws',
    });
    const afterNext = mergeCandlePreservingRange(merged, tickNext);
    expect(afterNext.open).toBeCloseTo(1500.0, 4);
    expect(afterNext.low).toBeCloseTo(1492.0, 4);
    expect(afterNext.high).toBeCloseTo(1507.0, 4);
    expect(afterNext.close).toBeCloseTo(1507.0, 4);
  });

  it('restores BINANCE_SPOT_WS authoritative kline open over partial BINANCE_SPOT_LIVE and preserves kline updates', () => {
    const partialLocal = makeCandle({
      instrumentId: 'BINANCE:SPOT:BTCUSD',
      symbol: 'BTCUSD',
      open: 95400,
      high: 95450,
      low: 95350,
      close: 95420,
      volume: 2.5,
      isComplete: false,
      source: 'BINANCE_SPOT_LIVE',
    });
    const exchangeKline = makeCandle({
      instrumentId: 'BINANCE:SPOT:BTCUSD',
      symbol: 'BTCUSD',
      open: 95000,
      high: 95600,
      low: 94800,
      close: 95510,
      volume: 325.4,
      isComplete: false,
      source: 'BINANCE_SPOT_WS',
    });

    const restored = mergeCandlePreservingRange(partialLocal, exchangeKline);
    expect(restored.open).toBe(95000);
    expect(restored.low).toBe(94800);
    expect(restored.high).toBe(95600);
    expect(restored.source).toBe('BINANCE_SPOT_WS');
  });

  it('maintains HistoricalDataManager & BackendClient seriesCache parity across Binance, Exness, and NSE', async () => {
    for (const [id, sym, src, p0] of [
      ['EXNESS:FOREX:XAUUSD', 'XAUUSD', 'EXNESS_API_LIVE_QUOTES', 2650],
      ['BINANCE:SPOT:SOLUSD', 'SOLUSD', 'BINANCE_SPOT_WS', 220],
      ['FYERS:INDEX:NIFTY50', 'NIFTY 50', 'fyers_ws', 24000],
    ] as const) {
      const restBar = makeCandle({
        instrumentId: id,
        symbol: sym,
        open: p0,
        high: p0 + 5,
        low: p0 - 4,
        close: p0 + 2,
        isComplete: false,
        source: id.startsWith('EXNESS') ? 'EXNESS_API_REST' : id.startsWith('BINANCE') ? 'BINANCE_SPOT_REST' : 'fyers_rest',
      });
      vi.spyOn(backendClient, 'fetchCandles').mockResolvedValueOnce({
        instrumentId: id,
        symbol: sym,
        timeframe: '1D',
        count: 1,
        candles: [restBar],
        gaps: [],
        hasMoreBefore: false,
      });

      await historicalDataManager.loadInitialWindow({
        instrumentId: id,
        symbol: sym,
        timeframe: '1D',
        bypassCache: true,
      });
      (backendClient as unknown as { seriesCache: Map<string, { candles: CanonicalCandle[]; gaps: never[]; cachedAtMs: number }> }).seriesCache.set(
        `${id.toUpperCase()}:1D`,
        { candles: [restBar], gaps: [], cachedAtMs: Date.now() },
      );

      const liveBar = makeCandle({
        instrumentId: id,
        symbol: sym,
        open: p0 + 99,
        high: p0 + 9,
        low: p0 + 1,
        close: p0 + 8,
        isComplete: false,
        source: src,
      });
      backendClient.upsertCachedCandle(id, '1D', liveBar);
      const applied = historicalDataManager.applyLiveCandle(id, '1D', liveBar);
      expect(applied.appliedCandle?.open).toBe(p0);
      expect(applied.appliedCandle?.low).toBe(p0 - 4);
      expect(applied.appliedCandle?.high).toBe(p0 + 9);
      expect(applied.appliedCandle?.close).toBe(p0 + 8);
    }
  });

  it('verifies provider market hours, weekend continuity, and multi-timeframe countdowns', () => {
    const satNoonUtc = Date.UTC(2026, 10, 28, 12, 0, 0);
    expect(isMarketSessionOpen({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', provider: 'EXNESS_API', assetCategory: 'FOREX', nowMs: satNoonUtc })).toBe(false);
    expect(isMarketSessionOpen({ instrumentId: 'EXNESS:FOREX:BTCUSD', symbol: 'BTCUSD', provider: 'EXNESS_API', assetCategory: 'FOREX', nowMs: satNoonUtc })).toBe(true);
    expect(isMarketSessionOpen({ instrumentId: 'BINANCE:SPOT:BTCUSD', symbol: 'BTCUSD', provider: 'BINANCE', assetCategory: 'CRYPTO', nowMs: satNoonUtc })).toBe(true);
    expect(isMarketSessionOpen({ instrumentId: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY 50', provider: 'FYERS', assetCategory: 'INDEX', nowMs: Date.UTC(2026, 11, 1, 5, 30, 0) })).toBe(true); // 11:00 IST Tue

    // Forex daily break vs Binance 24/7 vs NSE overnight continuity
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: Date.UTC(2026, 10, 27, 21, 0) }, { openTimeMs: Date.UTC(2026, 10, 29, 22, 0) }],
        '1h',
        'EXNESS:FOREX:EURUSD',
      ),
    ).toBe(true);
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: Date.UTC(2026, 10, 27, 21, 0) }, { openTimeMs: Date.UTC(2026, 10, 29, 22, 0) }],
        '1h',
        'BINANCE:SPOT:BTCUSD',
      ),
    ).toBe(false);
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: Date.UTC(2026, 10, 27, 0, 0) }, { openTimeMs: Date.UTC(2026, 10, 30, 0, 0) }],
        '1D',
        'FYERS:STOCK:RELIANCE',
      ),
    ).toBe(true);

    // Non-empty countdown across all 14 supported timeframes
    for (const tf of ['1m', '5m', '15m', '30m', '1h', '2h', '3h', '4h', '6h', '8h', '12h', '1D', '1W', '1M']) {
      const txt = formatCandleCloseCountdown(tf, Date.UTC(2026, 11, 1, 0, 0), Date.UTC(2026, 11, 1, 12, 0));
      expect(txt).toBeTruthy();
    }
  });
});
