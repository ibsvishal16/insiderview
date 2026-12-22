import { describe, expect, it, vi } from 'vitest';
import {
  computeVolumeBubbles,
  declutterAndPositionBubbles,
  normalizeAndDeduplicateBubbleTrades,
  type PersistedLargeOrderBubble,
  type StoredBubbleTrade,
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

  it('produces identical live-tape bubbles across two PCs regardless of session duration or retail dust count', () => {
    const startMs = 1795000000000;
    const candles = makeCandles(30, startMs);

    const makeLiveTrade = (id: string, qty: number, price: number, offsetMs: number): StoredBubbleTrade => ({
      key: `id:${id}`,
      trade: {
        tradeId: id,
        hasExplicitTradeId: true,
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'COINDCX_FUTURES',
        productType: 'FUTURES',
        timestampMs: startMs + 29 * 60_000 + offsetMs,
        receiveTimestampMs: startMs + 29 * 60_000 + offsetMs,
        price,
        quantity: qty,
        aggressorSide: 'SELL',
        isOutOfOrder: false,
        isDelayed: false,
        source: 'LIVE_WS',
      },
    });

    // Two institutional prints seen on BOTH PCs
    const sharedInstitutional: StoredBubbleTrade[] = [
      makeLiveTrade('inst-1', 4.6, 46100, 1_000),
      makeLiveTrade('inst-2', 3.5, 46020, 20_000),
    ];

    // PC #1 just opened (only saw the 2 institutional prints + 3 small prints)
    const pc1Trades: StoredBubbleTrade[] = [
      ...sharedInstitutional,
      makeLiveTrade('pc1-s1', 0.2, 46080, 5_000),
      makeLiveTrade('pc1-s2', 0.15, 46060, 10_000),
      makeLiveTrade('pc1-s3', 0.1, 46050, 12_000),
    ];

    // PC #2 was open longer and accumulated 60 tiny retail dust ticks alongside the same 2 institutional prints
    const pc2Trades: StoredBubbleTrade[] = [
      ...sharedInstitutional,
      ...Array.from({ length: 60 }, (_, idx) =>
        makeLiveTrade(`dust-${idx}`, 0.01, 46040 + (idx % 5), 35_000 + idx * 400),
      ),
    ];

    const resPc1 = computeVolumeBubbles({
      candles,
      timeframe: '1m',
      liveTrades: pc1Trades,
      persistedLargeOrders: [],
      minQty: 0,
      minNotional: 0,
      lookbackDays: 30,
      aggregationMs: 0,
      replayCutoffMs: null,
      isInrMarket: false,
      currencySymbol: '$',
      nowMs: startMs + 30 * 60_000,
    });
    const resPc2 = computeVolumeBubbles({
      candles,
      timeframe: '1m',
      liveTrades: pc2Trades,
      persistedLargeOrders: [],
      minQty: 0,
      minNotional: 0,
      lookbackDays: 30,
      aggregationMs: 0,
      replayCutoffMs: null,
      isInrMarket: false,
      currencySymbol: '$',
      nowMs: startMs + 30 * 60_000,
    });

    const pc1LiveQtys = resPc1.candidates
      .filter((c) => c.source === 'LIVE_TRADE')
      .map((c) => Number(c.qty.toFixed(2)))
      .sort((a, b) => b - a);
    const pc2LiveQtys = resPc2.candidates
      .filter((c) => c.source === 'LIVE_TRADE')
      .map((c) => Number(c.qty.toFixed(2)))
      .sort((a, b) => b - a);

    expect(pc1LiveQtys).toEqual([4.6, 3.5]);
    expect(pc2LiveQtys).toEqual(pc1LiveQtys);
  });

  it('deduplicates identical cross-device whale prints captured under different local UUIDs while keeping distinct prints', () => {
    const startMs = 1795000000000;
    const candles = makeCandles(30, startMs);

    const mergedWhales: PersistedLargeOrderBubble[] = [
      // Captured on Laptop #1 at 04:00
      {
        key: 'whale:laptop1-uuid-a',
        side: 'SELL',
        qty: 7.3,
        price: 46020,
        notionalValue: 7.3 * 46020,
        timestampMs: startMs + 5 * 60_000,
      },
      // Same exact print captured on PC #2 350ms apart with a different local UUID -> MUST deduplicate!
      {
        key: 'whale:pc2-uuid-b',
        side: 'SELL',
        qty: 7.3,
        price: 46022,
        notionalValue: 7.3 * 46022,
        timestampMs: startMs + 5 * 60_000 + 350,
      },
      // Distinct print at 08:00 -> MUST be kept!
      {
        key: 'whale:pc2-uuid-c',
        side: 'BUY',
        qty: 4.6,
        price: 46100,
        notionalValue: 4.6 * 46100,
        timestampMs: startMs + 22 * 60_000,
      },
    ];

    const res = computeVolumeBubbles({
      candles,
      timeframe: '1m',
      liveTrades: [],
      persistedLargeOrders: mergedWhales,
      minQty: 0,
      minNotional: 0,
      lookbackDays: 30,
      aggregationMs: 0,
      replayCutoffMs: null,
      isInrMarket: false,
      currencySymbol: '$',
      nowMs: startMs + 30 * 60_000,
    });

    const whaleBubbles = res.candidates.filter((c) => c.source === 'WHALE_ALERT');
    expect(whaleBubbles).toHaveLength(2);
    expect(whaleBubbles.map((w) => w.qty).sort((a, b) => b - a)).toEqual([7.3, 4.6]);
  });

  it('always union-merges local DuckDB (>=3 whales & local footprint) with Cloud Tick Archive in BackendClient', async () => {
    const cloudArchiveMod = await import('../services/cloudTickArchiveClient');
    const { backendClient } = await import('../services/backend-client');

    const baseMs = 1795000000000;
    const prevInsiderview = (window as unknown as Record<string, unknown>).insiderview;

    const whaleSpy = vi.spyOn(cloudArchiveMod, 'fetchCloudWhaleArchive').mockResolvedValue([
      // Cloud-only print captured on Laptop #1 (missing on PC #2!)
      {
        eventId: 'cloud-laptop1-0400',
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'COINDCX_FUTURES',
        timestampMs: baseMs + 4 * 3_600_000,
        price: 45500,
        qty: 7.3,
        notionalValue: 332_150,
        side: 'SELL',
      },
      // Duplicate of local PC #2 print under a different eventId -> must collapse cleanly!
      {
        eventId: 'cloud-dup-of-local',
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'COINDCX_FUTURES',
        timestampMs: baseMs + 8 * 3_600_000 + 200,
        price: 45410,
        qty: 4.6,
        notionalValue: 208_886,
        side: 'BUY',
      },
    ]);

    const makeFp = (openMs: number, tradeCount: number, provenance: string): FootprintCandle => ({
      instrumentId: 'COINDCX_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX_FUTURES',
      productType: 'FUTURES',
      timeframe: '1m',
      candleOpenMs: openMs,
      tickSize: 1,
      captureStartMs: openMs,
      lastTradeMs: openMs + 30_000,
      totalBidVolume: 10,
      totalAskVolume: 30,
      totalUnclassifiedVolume: 0,
      candleDelta: 20,
      totalVolume: 40,
      tradeCount,
      unclassifiedTradeCount: 0,
      provenance,
      aggressorClassification: 'EXCHANGE_MAKER_FLAG',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      isEstimated: false,
      updatedAtMs: openMs,
      levels: [
        {
          priceLevel: 45800,
          bidVolume: 10,
          askVolume: 30,
          unclassifiedVolume: 0,
          delta: 20,
          totalVolume: 40,
          tradeCount,
          unclassifiedTradeCount: 0,
        },
      ],
    });

    const fpSpy = vi.spyOn(cloudArchiveMod, 'fetchCloudFootprintArchive').mockResolvedValue({
      tickSize: 1,
      candles: [
        makeFp(baseMs + 5 * 3_600_000, 40, 'CLOUD_TICK_ARCHIVE_30D'), // Missing locally on Laptop #1!
        makeFp(baseMs + 7 * 3_600_000, 25, 'CLOUD_TICK_ARCHIVE_30D'), // Overlaps local (local has 55 trades -> local wins!)
      ],
    });

    try {
      (window as unknown as Record<string, unknown>).insiderview = {
        storage: {
          // Local DuckDB already has 4 prints (>=3 previously skipped cloud merge!)
          getLargeOrders: vi.fn().mockResolvedValue({
            count: 4,
            source: 'DUCKDB_LOCAL',
            events: [
              {
                eventId: 'local-1',
                instrumentId: 'COINDCX_FUTURES:BTCUSDT',
                symbol: 'BTCUSDT',
                provider: 'COINDCX_FUTURES',
                timestampMs: baseMs + 8 * 3_600_000,
                price: 45410,
                qty: 4.6,
                notionalValue: 208_886,
                side: 'BUY',
              },
              {
                eventId: 'local-2',
                instrumentId: 'COINDCX_FUTURES:BTCUSDT',
                symbol: 'BTCUSDT',
                provider: 'COINDCX_FUTURES',
                timestampMs: baseMs + 8 * 3_600_000 + 60_000,
                price: 45430,
                qty: 3.4,
                notionalValue: 154_462,
                side: 'BUY',
              },
              {
                eventId: 'local-3',
                instrumentId: 'COINDCX_FUTURES:BTCUSDT',
                symbol: 'BTCUSDT',
                provider: 'COINDCX_FUTURES',
                timestampMs: baseMs + 8 * 3_600_000 + 120_000,
                price: 45450,
                qty: 3.7,
                notionalValue: 168_165,
                side: 'SELL',
              },
              {
                eventId: 'local-4',
                instrumentId: 'COINDCX_FUTURES:BTCUSDT',
                symbol: 'BTCUSDT',
                provider: 'COINDCX_FUTURES',
                timestampMs: baseMs + 8 * 3_600_000 + 180_000,
                price: 45420,
                qty: 3.5,
                notionalValue: 158_970,
                side: 'BUY',
              },
            ],
          }),
        },
        footprint: {
          // Local DuckDB already has 1 bar (previously returned early without merging cloud!)
          get: vi.fn().mockResolvedValue({
            instrumentId: 'COINDCX_FUTURES:BTCUSDT',
            symbol: 'BTCUSDT',
            provider: 'COINDCX_FUTURES',
            productType: 'FUTURES',
            timeframe: '1m',
            tickSize: 1,
            count: 1,
            candles: [makeFp(baseMs + 7 * 3_600_000, 55, 'DUCKDB_LOCAL')],
            hasData: true,
            historicalFootprintAvailable: true,
            aggressorMethod: 'EXCHANGE_MAKER_FLAG',
            provenance: 'DUCKDB_LOCAL',
            limitation: '',
            availability: {
              instrumentId: 'COINDCX_FUTURES:BTCUSDT',
              timeframe: '1m',
              hasCapturedFootprint: true,
              capturedCandleCount: 1,
              capturedClusterCount: 1,
              earliestCandleMs: baseMs + 7 * 3_600_000,
              latestCandleMs: baseMs + 7 * 3_600_000,
              aggressorClassification: 'EXCHANGE_MAKER_FLAG',
              limitation: '',
            },
          }),
        },
      };

      const whales = await backendClient.fetchLargeOrders({
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        limit: 100,
      });
      expect(whales.source).toBe('LOCAL+CLOUD_ARCHIVE_30D');
      // 4 local + 1 unique cloud (7.3) = 5 total (duplicate 4.6 collapsed cleanly!)
      expect(whales.events).toHaveLength(5);
      expect(whales.events.some((e) => e.eventId === 'cloud-laptop1-0400' && e.qty === 7.3)).toBe(true);

      const fpRes = await backendClient.fetchFootprintClusters({
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        limit: 260,
      });
      expect(fpRes.provenance).toBe('LOCAL+CLOUD_ARCHIVE_30D');
      // 05:00 from Cloud + 07:00 richer local (55 trades) = 2 total bars!
      expect(fpRes.candles).toHaveLength(2);
      expect(fpRes.candles[0].candleOpenMs).toBe(baseMs + 5 * 3_600_000);
      expect(fpRes.candles[1].candleOpenMs).toBe(baseMs + 7 * 3_600_000);
      expect(fpRes.candles[1].tradeCount).toBe(55);
    } finally {
      whaleSpy.mockRestore();
      fpSpy.mockRestore();
      (window as unknown as Record<string, unknown>).insiderview = prevInsiderview;
    }
  });
});
