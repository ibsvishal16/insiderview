import { describe, expect, it } from 'vitest';
import {
  computeVolumeBubbles,
  declutterAndPositionBubbles,
  normalizeAndDeduplicateBubbleTrades,
  type PersistedLargeOrderBubble,
} from '../chart-engine';
import type { CanonicalCandle, FootprintCandle, TimeSalesTradeRecord } from '../types/market';

function makeCandles(count: number, startMs = 1795000000000): CanonicalCandle[] {
  return Array.from({ length: count }, (_, i) => ({
    instrumentId: 'COINDCX_FUTURES:BTCUSDT',
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTimeMs: startMs + i * 60_000,
    open: 46000 + i * 5,
    high: 46030 + i * 5,
    low: 45980 + i * 5,
    close: 46010 + i * 5,
    volume: i === 10 ? 180 : i === 18 ? 140 : 12,
    buyVolume: i === 10 ? 150 : i === 18 ? 20 : 6,
    sellVolume: i === 10 ? 30 : i === 18 ? 120 : 6,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-12-06T00:00:00Z',
  }));
}

describe('Dedicated Volume Bubbles Engine (src/chart-engine/volume-bubbles.ts)', () => {
  it('aggregates live Time & Sales with VWAP pricing, deduplicates identical fills, and computes telemetry stats', () => {
    const startMs = 1795000000000;
    const candles = makeCandles(25, startMs);
    const seen = new Set<string>();

    const rawTrades: TimeSalesTradeRecord[] = [
      {
        tradeId: 't-1',
        hasExplicitTradeId: true,
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'COINDCX_FUTURES',
        productType: 'FUTURES',
        timestampMs: startMs + 24 * 60_000 + 1_000,
        receiveTimestampMs: startMs + 24 * 60_000 + 1_000,
        price: 46100,
        quantity: 1.5,
        aggressorSide: 'BUY',
        isOutOfOrder: false,
        isDelayed: false,
        source: 'REST',
      },
      {
        tradeId: 't-2',
        hasExplicitTradeId: true,
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'COINDCX_FUTURES',
        productType: 'FUTURES',
        timestampMs: startMs + 24 * 60_000 + 3_000,
        receiveTimestampMs: startMs + 24 * 60_000 + 3_000,
        price: 46100.8,
        quantity: 2.5,
        aggressorSide: 'BUY',
        isOutOfOrder: false,
        isDelayed: false,
        source: 'REST',
      },
      // Duplicate tradeId should be ignored
      {
        tradeId: 't-2',
        hasExplicitTradeId: true,
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'COINDCX_FUTURES',
        productType: 'FUTURES',
        timestampMs: startMs + 24 * 60_000 + 3_000,
        receiveTimestampMs: startMs + 24 * 60_000 + 3_000,
        price: 46100.8,
        quantity: 2.5,
        aggressorSide: 'BUY',
        isOutOfOrder: false,
        isDelayed: false,
        source: 'REST',
      },
    ];

    const normalized = normalizeAndDeduplicateBubbleTrades(rawTrades, seen);
    expect(normalized).toHaveLength(2);

    const persistedWhales: PersistedLargeOrderBubble[] = [
      {
        key: 'whale:1',
        side: 'SELL',
        qty: 3.0,
        price: 46050,
        notionalValue: 138_150,
        timestampMs: startMs + 5 * 60_000,
      },
    ];

    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(candles[15].openTimeMs, {
      instrumentId: 'COINDCX_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX_FUTURES',
      productType: 'FUTURES',
      timeframe: '1m',
      candleOpenMs: candles[15].openTimeMs,
      tickSize: 0.1,
      captureStartMs: null,
      lastTradeMs: null,
      totalBidVolume: 10,
      totalAskVolume: 90,
      totalUnclassifiedVolume: 0,
      candleDelta: 80,
      totalVolume: 100,
      tradeCount: 25,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE',
      aggressorClassification: 'EXACT',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: candles[15].openTimeMs,
      levels: [
        {
          priceLevel: 46080,
          bidVolume: 5,
          askVolume: 65,
          unclassifiedVolume: 0,
          delta: 60,
          totalVolume: 70,
          tradeCount: 14,
          unclassifiedTradeCount: 0,
        },
      ],
    });

    const result = computeVolumeBubbles({
      candles,
      timeframe: '1m',
      liveTrades: normalized,
      persistedLargeOrders: persistedWhales,
      chartFpMap: fpMap,
      minQty: 0,
      minNotional: 0,
      lookbackDays: 30,
      aggregationMs: 15_000,
      replayCutoffMs: null,
      isInrMarket: false,
      currencySymbol: '$',
      nowMs: startMs + 25 * 60_000,
    });

    // Live VWAP bucket: qty = 1.5 + 2.5 = 4.0, VWAP = (46100*1.5 + 46100.8*2.5)/4 = 46100.5
    const liveBubble = result.candidates.find((c) => c.source === 'LIVE_TRADE');
    expect(liveBubble).toBeDefined();
    expect(liveBubble!.qty).toBeCloseTo(4.0, 6);
    expect(liveBubble!.price).toBeCloseTo(46100.5, 3);
    expect(liveBubble!.isLivePrint).toBe(true);

    // Persisted whale & OHLCV spikes (candles[10] BUY 180, candles[18] SELL 140)
    expect(result.stats.persistedWhaleCount).toBe(1);
    expect(result.stats.ohlcSpikeCount).toBeGreaterThanOrEqual(2);
    expect(result.stats.totalBuyQty).toBeGreaterThan(0);
    expect(result.stats.totalSellQty).toBeGreaterThan(0);
    expect(result.stats.largestBubble).not.toBeNull();

    // Pure coordinate projection & viewport positioning
    const positioned = declutterAndPositionBubbles(result.candidates, {
      candles,
      controller: {
        timeToCoordinate: (sec) => (sec - startMs / 1000) * 0.5 + 50,
        priceToCoordinate: (p) => 400 - (p - 45950),
      },
      plotBounds: { width: 1200, height: 500 },
      minQty: 0,
    });
    expect(positioned.length).toBe(result.candidates.length);
    for (const b of positioned) {
      expect(Number.isFinite(b.x)).toBe(true);
      expect(Number.isFinite(b.y)).toBe(true);
      expect(b.radius).toBeGreaterThanOrEqual(9);
    }
  });
});
