import { describe, expect, it } from 'vitest';
import {
  HeatmapRibbonRecorder,
  LiquidationClusterBuffer,
  buildRibbonRenderRects,
  deserializeRibbonColumns,
  serializeRibbonColumns,
} from '../chart-engine/heatmap-ribbon';
import {
  clusterWideLiquidityForViewport,
  inferProportionalBaseTick,
} from '../chart-engine/liquidity-radar';
import {
  extractCryptoBaseForMultiVenue,
  mergeDirectVenueBooks,
} from '../services/multiVenueDepthClient';
import {
  parseForceOrderMessage,
  resolveLiquidationStreamSpec,
} from '../services/liquidationFeedClient';
import { computeDeltaProfileFromFootprintCandles } from '../chart-engine/delta-profile';
import { computeMarketProfile } from '../chart-engine/market-profile';
import { computeInstitutionalVolumeBubbles } from '../chart-engine/institutional-volume-bubbles';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_MARKET_PROFILE_SETTINGS,
  DEFAULT_VOLUME_BUBBLE_SETTINGS,
  type CanonicalCandle,
  type FootprintCandle,
  type WideLiquidityBookSnapshot,
} from '../types/market';

function makeCandle(i: number, open: number, high: number, low: number, close: number, volume = 100): CanonicalCandle {
  return {
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTimeMs: 1_700_000_000_000 + i * 60_000,
    open,
    high,
    low,
    close,
    volume,
    isComplete: true,
    source: 'LIVE',
    ingestedAt: new Date(1_700_000_000_000 + i * 60_000).toISOString(),
  };
}

describe('Wave 1 Audit Regressions — A1 (Wide-Book, Ribbon, Liquidations)', () => {
  it('A1-1: serializeRibbonColumns preserves balanced BID and ASK levels instead of dropping Asks', () => {
    const bids = Array.from({ length: 50 }, (_, i) => ({
      price: 50_000 - i * 10,
      qty: 100 + i,
      side: 'BID' as const,
    }));
    const asks = Array.from({ length: 50 }, (_, i) => ({
      price: 50_010 + i * 10,
      qty: 90 + i,
      side: 'ASK' as const,
    }));
    const raw = serializeRibbonColumns([
      {
        timestampMs: 1_700_000_000_000,
        midpoint: 50_005,
        levels: [...bids, ...asks],
        isWide: true,
      },
    ]);
    const restored = deserializeRibbonColumns(raw);
    expect(restored).toHaveLength(1);
    const restoredBids = restored[0].levels.filter((l) => l.side === 'BID');
    const restoredAsks = restored[0].levels.filter((l) => l.side === 'ASK');
    expect(restoredBids.length).toBeGreaterThan(0);
    expect(restoredAsks.length).toBeGreaterThan(0);
    expect(restoredBids.length).toBeLessThanOrEqual(35);
    expect(restoredAsks.length).toBeLessThanOrEqual(35);
  });

  it('A1-2: HeatmapRibbonRecorder returns immutable column array references and caps offline gap smear', () => {
    const rec = new HeatmapRibbonRecorder({ minSampleIntervalMs: 5_000 });
    const ref0 = rec.getColumns();
    const makeWide = (updatedAtMs: number): WideLiquidityBookSnapshot => ({
      symbol: 'BTCUSDT',
      baseAsset: 'BTC',
      venues: ['Binance'],
      venueCount: 1,
      midpoint: 50_050,
      minPrice: 49_000,
      maxPrice: 51_000,
      bids: [{ price: 50_000, quantity: 100 }],
      asks: [{ price: 50_100, quantity: 120 }],
      updatedAtMs,
      source: 'DIRECT_MULTI_VENUE',
    });

    rec.recordWideBook(makeWide(1_700_000_000_000));
    const ref1 = rec.getColumns();
    expect(ref1).not.toBe(ref0);
    expect(ref1).toHaveLength(1);

    // Offline gap of 2 hours between column 1 and column 2 should not smear across 2h
    rec.recordWideBook(makeWide(1_700_007_200_000));
    const rects = buildRibbonRenderRects({
      columns: rec.getColumns(),
      domLeftX: 700,
      plotHeightPx: 400,
      visibleMinPrice: 49_000,
      visibleMaxPrice: 51_000,
      bucketStep: 50,
      rowHeightPx: 10,
      scaleRefQty: 100,
      timeToX: (sec) => (sec - 1_700_000_000) * 0.1,
      priceToY: (p) => 400 - (p - 49_000) * 0.2,
      nowMs: 1_700_007_205_000,
    });
    expect(rects.length).toBeGreaterThan(0);
    for (const r of rects) {
      expect(r.w).toBeLessThanOrEqual(80);
    }
  });

  it('A1-3: LiquidationClusterBuffer computes true notional/qty VWAP and supports 1000PEPE Spot scaling', () => {
    const spec = resolveLiquidationStreamSpec({
      instrumentId: 'BINANCE_SPOT:CRYPTO:PEPEUSDT',
      symbol: 'PEPEUSDT',
      dataProvider: 'BINANCE_SPOT',
    });
    expect(spec).not.toBeNull();
    expect(spec!.streamSymbol).toBe('1000pepeusdt');
    expect(spec!.priceScaleDivisor).toBe(1000);

    const ev = parseForceOrderMessage(
      {
        e: 'forceOrder',
        E: 1_700_000_000_000,
        o: {
          s: '1000PEPEUSDT',
          S: 'SELL',
          ap: '0.012',
          p: '0.012',
          q: '100000',
          l: '100000',
          z: '100000',
          T: 1_700_000_000_000,
        },
      },
      spec!.baseAsset,
      spec!.priceScaleDivisor,
    );
    expect(ev).not.toBeNull();
    expect(ev!.price).toBeCloseTo(0.000012, 8);
    expect(ev!.notionalUsd).toBeCloseTo(1200, 3);
    expect(ev!.side).toBe('LONG');

    // True VWAP check: 10 @ $100 ($1000) + 30 @ $100.1 ($3003) -> $4003 / 40 = $100.075 (within 0.18% band)
    const buf = new LiquidationClusterBuffer();
    const now = Date.now();
    buf.ingest({
      id: 'liq-1',
      baseAsset: 'BTC',
      timestampMs: now - 2_000,
      symbol: 'BTCUSDT',
      side: 'LONG',
      price: 100,
      quantity: 10,
      notionalUsd: 1000,
    });
    buf.ingest({
      id: 'liq-2',
      baseAsset: 'BTC',
      timestampMs: now - 1_000,
      symbol: 'BTCUSDT',
      side: 'LONG',
      price: 100.1,
      quantity: 30,
      notionalUsd: 3003,
    });
    const clusters = buf.getClusters();
    expect(clusters).toHaveLength(1);
    expect(clusters[0].price).toBeCloseTo(100.075, 4);
  });

  it('A1-4: Wide-book rejects non-USD quotes (BTCEUR, EURGBP) and 1000-prefixed Futures, and supports sub-cent PEPE ticks', () => {
    expect(extractCryptoBaseForMultiVenue({ symbol: 'BTCEUR', instrumentId: 'BINANCE_SPOT:CRYPTO:BTCEUR' })).toBeNull();
    expect(extractCryptoBaseForMultiVenue({ symbol: 'EURGBP', instrumentId: 'EXNESS:FOREX:EURGBP' })).toBeNull();
    expect(extractCryptoBaseForMultiVenue({ symbol: '1000PEPEUSDT', instrumentId: 'BINANCE_FUTURES:CRYPTO:1000PEPEUSDT' })).toBeNull();
    expect(extractCryptoBaseForMultiVenue({ symbol: 'BTCUSDT', instrumentId: 'BINANCE_SPOT:CRYPTO:BTCUSDT' })).toBe('BTC');

    const pepeTick = inferProportionalBaseTick(0.000012);
    expect(pepeTick).toBeLessThan(0.00001);
    expect(pepeTick).toBeGreaterThan(0);

    const widePepe: WideLiquidityBookSnapshot = {
      symbol: 'PEPEUSDT',
      baseAsset: 'PEPE',
      midpoint: 0.000012,
      minPrice: 0.00001,
      maxPrice: 0.000014,
      bids: [
        { price: 0.0000118, quantity: 10_000_000 },
        { price: 0.0000115, quantity: 25_000_000 },
      ],
      asks: [
        { price: 0.0000122, quantity: 12_000_000 },
        { price: 0.0000125, quantity: 30_000_000 },
      ],
      venues: ['Binance'],
      venueCount: 1,
      updatedAtMs: Date.now(),
      source: 'DIRECT_MULTI_VENUE',
    };
    const clustered = clusterWideLiquidityForViewport({
      wideBook: widePepe,
      visibleMinPrice: 0.000011,
      visibleMaxPrice: 0.000013,
      plotHeightPx: 400,
      sensitivity: 'balanced',
      baseTick: 0.00000001,
      maxRailsPerSide: 4,
    });
    expect(clustered.bucketStep).toBeLessThan(0.0001);
    expect(clustered.domLevels.length).toBeGreaterThan(0);

    const merged = mergeDirectVenueBooks('BTC', 'BTCUSDT', [
      {
        venue: 'Binance',
        bids: [{ price: 50_000, quantity: 10 }],
        asks: [{ price: 50_100, quantity: 12 }],
        mid: 50_050,
      },
    ]);
    expect(merged).not.toBeNull();
    expect(merged!.midpoint).toBeCloseTo(50_050, 2);
  });
});

describe('Wave 1 Audit Regressions — C1 (Bar Replay Isolation & Synchronous Eval)', () => {
  it('C1-1: closePaperPosition blocks closing live positions while Replay is active', () => {
    const st = useAppStore.getState();
    const initialPositions = st.paperPositions;
    const initialReplay = st.isReplayActive;

    try {
      useAppStore.setState({
        isReplayActive: true,
        paperPositions: [
          {
            id: 'live-pos-1',
            accountId: 'binance_usd',
            instrumentId: 'BINANCE_SPOT:CRYPTO:BTCUSDT',
            symbol: 'BTCUSDT',
            side: 'BUY',
            qty: 1,
            entryPrice: 50_000,
            currentPrice: 50_500,
            unrealizedPnl: 500,
            unrealizedPnlPercent: 1,
            entryTimeMs: 1_700_000_000_000,
            isReplay: false,
          },
        ],
      });

      useAppStore.getState().closePaperPosition('live-pos-1', 50_500, 'MANUAL');
      expect(useAppStore.getState().paperPositions.some((p) => p.id === 'live-pos-1')).toBe(true);
    } finally {
      useAppStore.setState({
        paperPositions: initialPositions,
        isReplayActive: initialReplay,
      });
    }
  });

  it('C1-2: stepReplayForward synchronously evaluates Replay SL/TP on the stepped bar without setTimeout drop', () => {
    const st = useAppStore.getState();
    const snapshot = {
      isReplayActive: st.isReplayActive,
      replayFullCandles: st.replayFullCandles,
      replayCutIndex: st.replayCutIndex,
      replayGranularity: st.replayGranularity,
      candles: st.candles,
      paperPositions: st.paperPositions,
      paperOrders: st.paperOrders,
      paperTradeHistory: st.paperTradeHistory,
      selectedSymbol: st.selectedSymbol,
      selectedInstrumentId: st.selectedInstrumentId,
    };

    try {
      const c0 = makeCandle(0, 50_000, 50_100, 49_900, 50_000);
      const c1 = makeCandle(1, 50_000, 50_200, 49_400, 49_500); // hits SL at 49_600
      useAppStore.setState({
        isReplayActive: true,
        replayGranularity: 'bar',
        replayFullCandles: [c0, c1],
        replayCutIndex: 0,
        candles: [c0],
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE_SPOT:CRYPTO:BTCUSDT',
        paperOrders: [],
        paperPositions: [
          {
            id: 'replay-sl-pos',
            accountId: 'binance_usd',
            instrumentId: 'BINANCE_SPOT:CRYPTO:BTCUSDT',
            symbol: 'BTCUSDT',
            side: 'BUY',
            qty: 0.1,
            entryPrice: 50_000,
            currentPrice: 50_000,
            stopLoss: 49_600,
            unrealizedPnl: 0,
            unrealizedPnlPercent: 0,
            entryTimeMs: c0.openTimeMs,
            isReplay: true,
          },
        ],
      });

      useAppStore.getState().stepReplayForward();
      expect(useAppStore.getState().paperPositions.some((p) => p.id === 'replay-sl-pos')).toBe(false);
    } finally {
      useAppStore.setState(snapshot);
    }
  });
});

describe('Wave 1 Audit Regressions — C2 (Orderflow Overlays & Math Hardening)', () => {
  it('C2-1: computeDeltaProfileFromFootprintCandles caps ticks_per_row buckets at 300 on huge price spans', () => {
    const fp: FootprintCandle = {
      instrumentId: 'BINANCE_SPOT:CRYPTO:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      timeframe: '15m',
      candleOpenMs: 1_700_000_000_000,
      tickSize: 0.01,
      captureStartMs: 1_700_000_000_000,
      lastTradeMs: 1_700_000_900_000,
      totalVolume: 200,
      totalBidVolume: 80,
      totalAskVolume: 120,
      totalUnclassifiedVolume: 0,
      candleDelta: 40,
      tradeCount: 20,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE',
      aggressorClassification: 'EXCHANGE_SIDE',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: 1_700_000_900_000,
      levels: [
        {
          priceLevel: 40_000,
          bidVolume: 40,
          askVolume: 60,
          unclassifiedVolume: 0,
          delta: 20,
          totalVolume: 100,
          tradeCount: 10,
          unclassifiedTradeCount: 0,
        },
        {
          priceLevel: 60_000,
          bidVolume: 40,
          askVolume: 60,
          unclassifiedVolume: 0,
          delta: 20,
          totalVolume: 100,
          tradeCount: 10,
          unclassifiedTradeCount: 0,
        },
      ],
    };
    const res = computeDeltaProfileFromFootprintCandles([fp], {
      rowLayout: 'ticks_per_row',
      ticksPerRow: 1,
      tickSize: 0.01,
      valueAreaPercent: 70,
    });
    expect(res.rows.length).toBeGreaterThan(0);
    expect(res.rows.length).toBeLessThanOrEqual(301);
  });

  it('C2-2: computeMarketProfile handles sub-cent instruments with safePrecision without RangeError or bucket drift', () => {
    const candles = [
      makeCandle(0, 0.000012, 0.0000135, 0.0000115, 0.000013, 1_000_000),
      makeCandle(1, 0.000013, 0.000014, 0.0000122, 0.0000128, 1_200_000),
    ];
    const res = computeMarketProfile(
      candles,
      { ...DEFAULT_MARKET_PROFILE_SETTINGS, enabled: true },
      8,
      0.00000001,
    );
    expect(res).not.toBeNull();
    expect(res!.sessions.length).toBeGreaterThan(0);
    expect(res!.sessions[0].rows.length).toBeGreaterThan(0);
    expect(res!.sessions[0].rows.length).toBeLessThanOrEqual(512);
  });

  it('C2-3: computeInstitutionalVolumeBubbles survives NaN/corrupt candle highs without poisoning ATR', () => {
    const candles: CanonicalCandle[] = [];
    for (let i = 0; i < 40; i++) {
      candles.push(makeCandle(i, 100 + i, 102 + i, 99 + i, 101 + i, 100 + (i === 35 ? 2500 : i * 5)));
    }
    candles[5] = { ...candles[5], high: Number.NaN, low: Number.NaN };

    const result = computeInstitutionalVolumeBubbles({
      candles,
      settings: { ...DEFAULT_VOLUME_BUBBLE_SETTINGS, enabled: true },
      timeframe: '5m',
      instrument: {
        id: 'BINANCE_SPOT:CRYPTO:BTCUSDT',
        symbol: 'BTCUSDT',
        dataProvider: 'BINANCE_SPOT',
        assetCategory: 'CRYPTO',
        productType: 'SPOT',
        pricePrecision: 2,
        pipSize: 0.01,
      },
    });
    expect(result).toBeDefined();
    expect(result.totalBarsScanned).toBeGreaterThan(0);
    for (const b of result.bubbles) {
      expect(Number.isFinite(b.anchorPrice)).toBe(true);
      expect(Number.isFinite(b.totalVolume)).toBe(true);
    }
  });
});
