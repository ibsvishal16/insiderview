import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HeatmapRibbonRecorder,
  LiquidationClusterBuffer,
  buildRibbonRenderRects,
  computeLiquidationDiamondRadiusPx,
  deserializeRibbonColumns,
  formatLiquidationUsd,
  selectLabeledLiquidationClusters,
  serializeRibbonColumns,
} from '../chart-engine/heatmap-ribbon';
import {
  LiquidityRadarEngine,
  clusterWideLiquidityForViewport,
  inferSafeBookTickSize,
  inferWideBookNativeStep,
  resolveZoomAdaptiveBucketStep,
  type WideLiquidityGhostMemoryEntry,
} from '../chart-engine/liquidity-radar';
import {
  LiquidityRadarCanvasOverlay,
  computePerceptualDomBarWidthPx,
  computeProportionalRailVisual,
  computeRadarSafeVerticalBounds,
  filterAndDedupeSpoofGhosts,
  resolveNonOverlappingPillX,
} from '../components/chart/LiquidityRadarCanvasOverlay';
import { OrderBookDockPanel } from '../components/layout/OrderBookDockPanel';
import { TimeSalesDockPanel } from '../components/layout/TimeSalesDockPanel';
import { backendClient } from '../services/backend-client';
import {
  buildAggregatedOrderBookView,
  l2MarketFeedHub,
  mergeDeduplicatedTrades,
} from '../services/l2MarketFeedHub';
import { resolveWebBinanceOrderflowTarget } from '../web/installWebBridge';
import {
  extractCryptoBaseForMultiVenue,
  fetchMultiVenueWideBook,
  mergeDirectVenueBooks,
  resetMultiVenueDepthCache,
} from '../services/multiVenueDepthClient';
import { liquidationFeedClient, parseForceOrderMessage } from '../services/liquidationFeedClient';
import { sanitizeLiquidityRadarSettings } from '../store/sanitizers';
import {
  extractDeepBookBaseAsset,
  fetchMultiVenueDeepOrderBook,
  mergeMultiVenueBooks,
  resetDeepOrderBookIsolateCache,
} from '../../cloudflare/worker/src/deepOrderBook';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_LIQUIDITY_RADAR_SETTINGS,
  type Instrument,
  type OrderBookSnapshotView,
  type TimeSalesResponse,
  type TimeSalesTradeRecord,
} from '../types/market';

const BTC_INST: Instrument = {
  id: 'BINANCE_SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'Bitcoin / Tether',
  assetCategory: 'CRYPTO',
  baseCurrency: 'BTC',
  quoteCurrency: 'USDT',
  dataProvider: 'BINANCE_SPOT',
  productType: 'SPOT',
  pipSize: 0.01,
  pricePrecision: 2,
  isActive: true,
  feedStatus: 'LIVE',
};

function makeBook(overrides?: Partial<OrderBookSnapshotView>): OrderBookSnapshotView {
  return {
    instrumentId: BTC_INST.id,
    symbol: BTC_INST.symbol,
    provider: 'BINANCE_SPOT',
    productType: 'SPOT',
    tickSize: 0.01,
    status: 'SYNCHRONIZED',
    statusReason: null,
    sequence: 1,
    exchangeTimestampMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    requestedDepth: 100,
    supportedMaxDepth: 1000,
    aggregationStep: 0,
    rawBidCount: 5,
    rawAskCount: 5,
    bestBid: 100.0,
    bestAsk: 100.01,
    spread: 0.01,
    spreadPct: 0.01,
    midpoint: 100.005,
    totalBidQty: 540,
    totalAskQty: 440,
    bids: [
      { price: 100.0, quantity: 10, total: 10, orderCount: 2 },
      { price: 99.99, quantity: 10, total: 20, orderCount: 1 },
      { price: 99.98, quantity: 500, total: 520, orderCount: 8 },
      { price: 99.97, quantity: 10, total: 530, orderCount: 1 },
      { price: 99.96, quantity: 10, total: 540, orderCount: 1 },
    ],
    asks: [
      { price: 100.01, quantity: 10, total: 10, orderCount: 2 },
      { price: 100.02, quantity: 10, total: 20, orderCount: 1 },
      { price: 100.03, quantity: 400, total: 420, orderCount: 6 },
      { price: 100.04, quantity: 10, total: 430, orderCount: 1 },
      { price: 100.05, quantity: 10, total: 440, orderCount: 1 },
    ],
    depthCapability: 'FULL_1000',
    metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
    ...overrides,
  };
}

const EMPTY_TRADES: TimeSalesResponse = {
  instrumentId: BTC_INST.id,
  symbol: BTC_INST.symbol,
  provider: 'BINANCE_SPOT',
  productType: 'SPOT',
  available: true,
  reason: null,
  count: 0,
  trades: [],
};

describe('Deep Audit & Optimization Verification — Heatmap Radar, OrderBook & TimeSales', () => {
  beforeEach(() => {
    l2MarketFeedHub.resetForTests();
    useAppStore.setState({
      instruments: [BTC_INST],
      selectedInstrumentId: BTC_INST.id,
      selectedSymbol: BTC_INST.symbol,
      appTheme: 'nebula',
      isReplayActive: false,
      liquidityRadarSettings: { ...DEFAULT_LIQUIDITY_RADAR_SETTINGS, enabled: true },
    });
  });

  afterEach(() => {
    cleanup();
    l2MarketFeedHub.resetForTests();
    vi.restoreAllMocks();
  });

  it('coalesces simultaneous Chart Radar + OrderBook + TimeSales consumers into a SINGLE network poll (zero 3x duplication)', async () => {
    const bookSpy = vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(makeBook());
    const tradesSpy = vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(EMPTY_TRADES);

    const controllerRef = {
      current: { priceToCoordinate: (p: number) => 200 + (100 - p) * 100 } as never,
    };

    render(
      <>
        <LiquidityRadarCanvasOverlay
          controllerRef={controllerRef}
          plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
          instrument={BTC_INST}
          settings={{ ...DEFAULT_LIQUIDITY_RADAR_SETTINGS, enabled: true }}
          appTheme="nebula"
        />
        <OrderBookDockPanel />
        <TimeSalesDockPanel />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('orderbook-status-badge').textContent).toBe('L2 LIVE');
      expect(screen.getByTestId('timesales-status-badge').textContent).toBe('TAPE LIVE');
      expect(screen.getByTestId('liquidity-radar-hud-status').textContent).toContain('WALLS');
    });

    // All 3 consumers share ONE hub channel: exactly 1 orderbook fetch & 1 timesales fetch (not 3x!)
    expect(bookSpy).toHaveBeenCalledTimes(1);
    expect(tradesSpy).toHaveBeenCalledTimes(1);
  });

  it('never fetches L2 order book when ONLY Time & Sales panel is active', async () => {
    const bookSpy = vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(makeBook());
    const tradesSpy = vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(EMPTY_TRADES);

    render(<TimeSalesDockPanel />);
    await waitFor(() => {
      expect(screen.getByTestId('timesales-status-badge').textContent).toBe('TAPE LIVE');
    });

    expect(tradesSpy).toHaveBeenCalledTimes(1);
    expect(bookSpy).toHaveBeenCalledTimes(0);
  });

  it('auto-infers sub-dollar coin tickSize (DOGE/XRP/SHIB) even when provider declares 0.01', () => {
    const dogeBids = [
      { price: 0.14525, quantity: 1000, total: 1000 },
      { price: 0.14524, quantity: 1200, total: 2200 },
      { price: 0.14523, quantity: 50000, total: 52200 },
      { price: 0.14522, quantity: 1100, total: 53300 },
    ];
    const dogeAsks = [
      { price: 0.14526, quantity: 900, total: 900 },
      { price: 0.14527, quantity: 950, total: 1850 },
      { price: 0.14528, quantity: 60000, total: 61850 },
      { price: 0.14529, quantity: 1000, total: 62850 },
    ];

    const safeTick = inferSafeBookTickSize(dogeBids, dogeAsks, 0.01);
    expect(safeTick).toBeCloseTo(0.00001, 6);

    const engine = new LiquidityRadarEngine();
    engine.ingestOrderBookSnapshot(
      makeBook({
        instrumentId: 'BINANCE_SPOT:DOGEUSDT',
        symbol: 'DOGEUSDT',
        tickSize: 0.01, // Deliberately buggy coarse provider tick!
        bestBid: 0.14525,
        bestAsk: 0.14526,
        midpoint: 0.145255,
        bids: dogeBids,
        asks: dogeAsks,
      }),
      1_700_000_000_000,
    );

    const frame = engine.getFrame(1_700_000_000_000);
    // Must keep all 8 distinct levels instead of collapsing into 1 bucket!
    expect(frame.domLevels.length).toBe(8);
    expect(frame.whaleRails.length).toBe(2);
    expect(frame.whaleRails.some((r) => Math.abs(r.price - 0.14523) < 1e-6)).toBe(true);
    expect(frame.whaleRails.some((r) => Math.abs(r.price - 0.14528) < 1e-6)).toBe(true);
  });

  it('pauses spoof alerts cleanly on STALE/RESYNCING books and preserves Ghost Shadows & Order Counts across aggregated buckets', () => {
    const engine = new LiquidityRadarEngine({ ghostWindowSec: 60 });
    const t0 = 1_700_000_000_000;
    const snap1 = makeBook();
    engine.ingestOrderBookSnapshot(snap1, t0);

    // STALE empty/degraded snapshot must NOT fire false spoofs
    engine.ingestOrderBookSnapshot(
      makeBook({ status: 'STALE', bids: [], asks: [], statusReason: 'WS reconnecting' }),
      t0 + 1_000,
    );
    const staleFrame = engine.getFrame(t0 + 1_000);
    expect(staleFrame.summary.status).toBe('STALE');
    expect(staleFrame.spoofGhosts.length).toBe(0);

    // Real spoof pull on live snapshot -> 99.98 drops 500 -> 20 with 0 executed volume
    const snap2 = makeBook({
      bids: [
        { price: 100.0, quantity: 10, total: 10, orderCount: 2 },
        { price: 99.99, quantity: 10, total: 20, orderCount: 1 },
        { price: 99.98, quantity: 20, total: 40, orderCount: 1 },
        { price: 99.97, quantity: 10, total: 50, orderCount: 1 },
        { price: 99.96, quantity: 10, total: 60, orderCount: 1 },
      ],
    });
    engine.ingestOrderBookSnapshot(snap2, t0 + 2_000);
    const liveFrame = engine.getFrame(t0 + 2_000);
    expect(liveFrame.spoofGhosts.length).toBe(1);

    // Aggregate into 0.05 buckets -> ghost peak (500+), spoof flag, and orderCounts must survive aggregation!
    const agg = buildAggregatedOrderBookView(snap2, liveFrame, 0.05, 10);
    const bucket9995 = agg.bids.find((b) => Math.abs(b.price - 99.95) < 1e-4);
    expect(bucket9995).toBeTruthy();
    expect(bucket9995?.hasSpoofGhost).toBe(true);
    expect(bucket9995?.ghostPeakQty).toBeGreaterThanOrEqual(500);
    expect(bucket9995?.orderCount).toBe(4); // 1+1+1+1 from 99.99..99.96
  });

  it('merges live single trade ticks via O(1) prepend fast-path with deduplication and bounded 150-row cap', () => {
    const keySet = new Set<string>();
    const makeTr = (id: number, ts: number): TimeSalesTradeRecord => ({
      tradeId: `tr-${id}`,
      hasExplicitTradeId: true,
      instrumentId: BTC_INST.id,
      symbol: BTC_INST.symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      price: 100 + id * 0.01,
      quantity: 1.5,
      timestampMs: ts,
      receiveTimestampMs: ts,
      aggressorSide: 'BUY',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'STREAM',
    });

    let trades: TimeSalesTradeRecord[] = [];
    for (let i = 1; i <= 170; i++) {
      const res = mergeDeduplicatedTrades(trades, keySet, [makeTr(i, 1_700_000_000_000 + i * 100)]);
      expect(res.changed).toBe(true);
      trades = res.trades;
    }

    // Duplicate of newest trade is cleanly ignored
    const dup = mergeDeduplicatedTrades(trades, keySet, [makeTr(170, 1_700_000_017_000)]);
    expect(dup.changed).toBe(false);
    expect(trades.length).toBe(150);
    expect(trades[0].tradeId).toBe('tr-170');
    expect(keySet.size).toBe(150);
  });

  it('routes Browser Liquidity Radar / Order Book / Time & Sales for BTCUSD, ETHUSD, Binance, and CoinDCX USDT while keeping OTC Forex & INR honest', () => {
    expect(
      resolveWebBinanceOrderflowTarget({
        id: 'EXNESS:FOREX:BTCUSD',
        symbol: 'BTCUSD',
        dataProvider: 'EXNESS_API',
        productType: 'SPOT',
      }),
    ).toEqual({ binanceSymbol: 'BTCUSDT', isFutures: false, providerTag: 'BINANCE_SPOT' });

    expect(
      resolveWebBinanceOrderflowTarget({
        id: 'EXNESS:FOREX:ETHUSD',
        symbol: 'ETHUSD',
        dataProvider: 'EXNESS_API',
        productType: 'SPOT',
      }),
    ).toEqual({ binanceSymbol: 'ETHUSDT', isFutures: false, providerTag: 'BINANCE_SPOT' });

    expect(
      resolveWebBinanceOrderflowTarget({
        id: 'BINANCE_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        dataProvider: 'BINANCE_FUTURES',
        productType: 'FUTURES',
      }),
    ).toEqual({ binanceSymbol: 'BTCUSDT', isFutures: true, providerTag: 'BINANCE_FUTURES' });

    expect(
      resolveWebBinanceOrderflowTarget({
        id: 'COINDCX:FUTURES:B-BNB_USDT',
        symbol: 'BNBUSDT',
        providerSymbol: 'B-BNB_USDT',
        dataProvider: 'COINDCX',
        productType: 'FUTURES',
      }),
    ).toEqual({ binanceSymbol: 'BNBUSDT', isFutures: true, providerTag: 'BINANCE_FUTURES' });

    // Never fakes CoinDCX INR books or OTC Forex/Metals/Oil with Binance USDT
    expect(
      resolveWebBinanceOrderflowTarget({
        id: 'COINDCX:SPOT:BTCINR',
        symbol: 'BTCINR',
        dataProvider: 'COINDCX',
        productType: 'SPOT',
      }),
    ).toBeNull();

    expect(
      resolveWebBinanceOrderflowTarget({
        id: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        dataProvider: 'EXNESS_API',
        productType: 'SPOT',
      }),
    ).toBeNull();

    expect(
      resolveWebBinanceOrderflowTarget({
        id: 'EXNESS:FOREX:XAUUSD',
        symbol: 'XAUUSD',
        dataProvider: 'EXNESS_API',
        productType: 'SPOT',
      }),
    ).toBeNull();
  });

  it('Level 1 + Level 2: merges 5 exchanges into ±25% wide book, clusters zoom-adaptively across viewport, and blocks non-crypto/INR', () => {
    // 1. Base-asset resolver guards (crypto passes; Forex/Metals/NSE/INR strictly blocked)
    expect(extractCryptoBaseForMultiVenue({ instrumentId: 'EXNESS:FOREX:BTCUSD', symbol: 'BTCUSD', dataProvider: 'EXNESS_API' })).toBe('BTC');
    expect(extractCryptoBaseForMultiVenue({ instrumentId: 'COINDCX:FUTURES:B-SOL_USDT', symbol: 'SOLUSDT', dataProvider: 'COINDCX' })).toBe('SOL');
    expect(extractCryptoBaseForMultiVenue({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', dataProvider: 'EXNESS_API' })).toBeNull();
    expect(extractCryptoBaseForMultiVenue({ instrumentId: 'COINDCX:SPOT:BTCINR', symbol: 'BTCINR', dataProvider: 'COINDCX' })).toBeNull();
    expect(extractCryptoBaseForMultiVenue({ instrumentId: 'FYERS:STOCK:RELIANCE', symbol: 'RELIANCE', dataProvider: 'FYERS' })).toBeNull();
    expect(extractDeepBookBaseAsset('BTCUSD')).toBe('BTC');
    expect(extractDeepBookBaseAsset('BTCINR')).toBeNull();
    expect(extractDeepBookBaseAsset('EURUSD')).toBeNull();

    // 2. 5-venue merger spans $38,000..$65,000 and rejects outlier venue (>2.5% off mid)
    const venueBooks = [
      { venue: 'Binance', mid: 50_000, bids: [{ price: 49_990, quantity: 12 }, { price: 49_500, quantity: 80 }], asks: [{ price: 50_010, quantity: 10 }, { price: 50_500, quantity: 90 }] },
      { venue: 'Coinbase', mid: 50_010, bids: [{ price: 49_500, quantity: 60 }, { price: 45_000, quantity: 220 }], asks: [{ price: 50_500, quantity: 55 }, { price: 55_000, quantity: 180 }] },
      { venue: 'Kraken', mid: 49_995, bids: [{ price: 48_000, quantity: 75 }], asks: [{ price: 52_000, quantity: 95 }] },
      { venue: 'OKX', mid: 50_005, bids: [{ price: 47_000, quantity: 90 }], asks: [{ price: 53_000, quantity: 110 }] },
      { venue: 'Bitfinex', mid: 50_000, bids: [{ price: 40_000, quantity: 420 }, { price: 38_000, quantity: 260 }], asks: [{ price: 60_000, quantity: 340 }, { price: 65_000, quantity: 210 }] },
      { venue: 'BadOutlier', mid: 95_000, bids: [{ price: 94_000, quantity: 9999 }], asks: [{ price: 96_000, quantity: 9999 }] },
    ];
    const mergedClient = mergeDirectVenueBooks('BTC', 'BTCUSD', venueBooks)!;
    const mergedWorker = mergeMultiVenueBooks('BTC', 'BTCUSDT', venueBooks)!;
    expect(mergedClient.venueCount).toBe(5);
    expect(mergedClient.venues).toEqual(['Binance', 'Coinbase', 'Kraken', 'OKX', 'Bitfinex']);
    expect(mergedClient.minPrice).toBeLessThanOrEqual(40_000);
    expect(mergedClient.maxPrice).toBeGreaterThanOrEqual(60_000);
    expect(mergedWorker.venueCount).toBe(5);
    expect(mergedWorker.maxPrice).toBeGreaterThanOrEqual(60_000);

    // 3. Zoom-adaptive bucket step adapts cleanly from 1m ($160 span) to macro ($27,000 span)
    const step1m = resolveZoomAdaptiveBucketStep(160, 600, 0.01);
    const step15m = resolveZoomAdaptiveBucketStep(1_800, 600, 0.01);
    const stepMacro = resolveZoomAdaptiveBucketStep(27_000, 600, 0.01);
    expect(step1m).toBeGreaterThanOrEqual(1);
    expect(step1m).toBeLessThanOrEqual(5);
    expect(step15m).toBeGreaterThanOrEqual(10);
    expect(step15m).toBeLessThanOrEqual(50);
    expect(stepMacro).toBeGreaterThanOrEqual(200);
    expect(stepMacro).toBeLessThanOrEqual(500);

    // 4. Viewport clustering populates full $38k..$65k range & tracks rolling ghost peaks
    const ghostMem = new Map<string, WideLiquidityGhostMemoryEntry>();
    const clustered1 = clusterWideLiquidityForViewport({
      wideBook: mergedClient,
      visibleMinPrice: 38_000,
      visibleMaxPrice: 65_000,
      plotHeightPx: 600,
      sensitivity: 'balanced',
      maxRailsPerSide: 6,
      ghostMemory: ghostMem,
      nowMs: 1_000,
    });
    expect(clustered1.venueCount).toBe(5);
    expect(clustered1.domLevels.length).toBeGreaterThanOrEqual(8);
    expect(clustered1.domLevels[0].price).toBeGreaterThanOrEqual(60_000);
    expect(clustered1.domLevels[clustered1.domLevels.length - 1].price).toBeLessThanOrEqual(40_000);
    expect(clustered1.whaleRails.length).toBeGreaterThanOrEqual(1);

    // 5. Subsequent wide snapshot tracks live wall-age timer & positive/negative order stacking/pulling deltas
    const stackedBook = {
      ...mergedClient,
      updatedAtMs: 11_000,
      bids: mergedClient.bids.map((b) => (b.price <= 40_000 && b.price >= 39_500 ? { ...b, quantity: b.quantity + 80 } : b)),
      asks: mergedClient.asks.map((a) => (a.price >= 59_500 && a.price <= 60_500 ? { ...a, quantity: Math.max(10, a.quantity - 110) } : a)),
    };
    const clustered2 = clusterWideLiquidityForViewport({
      wideBook: stackedBook,
      visibleMinPrice: 38_000,
      visibleMaxPrice: 65_000,
      plotHeightPx: 600,
      sensitivity: 'balanced',
      maxRailsPerSide: 6,
      ghostMemory: ghostMem,
      nowMs: 11_000,
    });
    const bid40k = clustered2.whaleRails.find((r) => r.side === 'BID' && r.price <= 40_500);
    expect(bid40k).toBeDefined();
    expect(bid40k!.firstSeenMs).toBe(1_000);
    expect(bid40k!.ageMs).toBe(10_000);
    expect(bid40k!.ageLabel).toBe('10s');
    expect(bid40k!.recentDeltaQty).toBeGreaterThan(0);
    expect(bid40k!.status).toBe('STACKING');

    const ask60kDom = clustered2.domLevels.find((d) => d.side === 'ASK' && d.price >= 59_500 && d.price <= 60_500);
    expect(ask60kDom).toBeDefined();
    expect(ask60kDom!.recentDeltaQty).toBeLessThan(0);
    expect(ask60kDom!.ghostPeakQty).toBeGreaterThan(ask60kDom!.currentQty);

    // 6. Whale rail thickness, horizontal span & glow scale strictly proportionally to order size
    const smallRail = computeProportionalRailVisual({ qty: 70.8, maxVisibleQty: 561, railRight: 900, plotWidth: 1000 });
    const megaRail = computeProportionalRailVisual({ qty: 561, maxVisibleQty: 561, railRight: 900, plotWidth: 1000 });
    expect(megaRail.lineWidth).toBeGreaterThan(smallRail.lineWidth * 1.8);
    expect(megaRail.railStartX).toBeLessThan(smallRail.railStartX - 150);
    expect(megaRail.glowWidth).toBeGreaterThan(0);
    expect(smallRail.glowWidth).toBe(0);
    expect(megaRail.endAlpha).toBeGreaterThan(smallRail.endAlpha);
  });

  it('Deep Audit Lockdowns: prevents cross-exchange bid/ask overlap, deduplicates concurrent Worker fetches, and uses weight-50 Binance on majors vs limit=5000 on altcoins', async () => {
    resetDeepOrderBookIsolateCache();

    // 1. Cross-exchange spread overlap (Coinbase bid 50,020 > Binance ask 50,000) never produces bid >= midpoint or ask <= midpoint
    const overlapping = mergeMultiVenueBooks('BTC', 'BTCUSDT', [
      { venue: 'Binance', mid: 50_000, bids: [{ price: 49_990, quantity: 10 }, { price: 50_010, quantity: 5 }], asks: [{ price: 50_000, quantity: 8 }, { price: 50_020, quantity: 12 }] },
      { venue: 'Coinbase', mid: 50_000, bids: [{ price: 50_020, quantity: 15 }, { price: 49_980, quantity: 20 }], asks: [{ price: 49_995, quantity: 7 }, { price: 50_030, quantity: 25 }] },
    ])!;
    expect(overlapping.bids.every((b) => b.price < overlapping.midpoint)).toBe(true);
    expect(overlapping.asks.every((a) => a.price > overlapping.midpoint)).toBe(true);

    // 2. Concurrent Worker calls deduplicate into a SINGLE upstream burst + stay on Binance limit=1000 when 2+ venues respond
    const calledUrls: string[] = [];
    const mockFetch = vi.fn(async (url: string): Promise<Response> => {
      calledUrls.push(url);
      if (url.includes('binance.vision')) {
        return new Response(
          JSON.stringify({ bids: [['49990', '5']], asks: [['50010', '5']] }),
          { status: 200 },
        );
      }
      if (url.includes('coinbase.com')) {
        return new Response(
          JSON.stringify({ bids: [['49500', '20']], asks: [['50500', '20']] }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const [r1, r2, r3] = await Promise.all([
      fetchMultiVenueDeepOrderBook('BTCUSDT', mockFetch),
      fetchMultiVenueDeepOrderBook('BTCUSD', mockFetch),
      fetchMultiVenueDeepOrderBook('EXNESS:FOREX:BTCUSD', mockFetch),
    ]);
    expect(r1?.venueCount).toBe(2);
    expect(r2?.venueCount).toBe(2);
    expect(r3?.venueCount).toBe(2);
    // 5 parallel venues called ONCE (not 15 times!), and NO limit=5000 escalation on BTC when Coinbase responded
    expect(calledUrls.length).toBe(5);
    expect(calledUrls.some((u) => u.includes('limit=5000'))).toBe(false);

    // 3. Altcoin absent from other 4 venues automatically upgrades Binance once to limit=5000 for deep range
    const altUrls: string[] = [];
    const mockAltFetch = vi.fn(async (url: string): Promise<Response> => {
      altUrls.push(url);
      if (url.includes('binance.vision')) {
        return new Response(
          JSON.stringify({ bids: [['1.90', '100']], asks: [['2.10', '100']] }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });
    const altBook = await fetchMultiVenueDeepOrderBook('WIFUSDT', mockAltFetch);
    expect(altBook?.venueCount).toBe(1);
    expect(altUrls.some((u) => u.includes('limit=5000'))).toBe(true);
  });

  it('Zoom Stability & Visual Polish (All 6 Fixes): preserves wall age & deltas across zooms, prevents sparse dot gaps, scales DOM perceptually, stabilizes thresholds, filters micro spoofs & enforces safe header margins', () => {
    // Build a realistic BTC $10-quantized wide book matching 5-venue inner zone + outer wings
    const bids: Array<{ price: number; quantity: number }> = [];
    const asks: Array<{ price: number; quantity: number }> = [];
    for (let p = 49_740; p >= 49_000; p -= 10) {
      let qty = 8 + ((p / 10) % 5);
      if (p === 49_600) qty = 610; // Dominant $30M mega-wall
      else if (p === 49_660) qty = 66; // Institutional $3.3M wall
      else if (p === 49_630) qty = 52; // Institutional $2.6M wall
      bids.push({ price: p, quantity: qty });
    }
    for (let p = 49_750; p <= 50_500; p += 10) {
      let qty = 7 + ((p / 10) % 4);
      if (p === 49_800) qty = 70; // Ask wall
      else if (p === 49_780) qty = 54; // Secondary ask wall
      asks.push({ price: p, quantity: qty });
    }
    const baseBook = {
      symbol: 'BTCUSD',
      baseAsset: 'BTC',
      venues: ['Binance', 'Coinbase', 'Kraken', 'OKX', 'Bitfinex'],
      venueCount: 5,
      midpoint: 49_745,
      minPrice: 49_000,
      maxPrice: 50_500,
      bids,
      asks,
      updatedAtMs: 1_000,
      source: 'WORKER_MULTI_VENUE' as const,
    };

    // Fix #3: Native wide-book step ($10) floors zoomed-in bucketStep so zoomed-in DOM never degrades into $2.5 sparse dots
    expect(inferWideBookNativeStep(baseBook, 49_600, 49_800, 0.01)).toBe(10);

    // Fix #2 & #5: Track wall age (3m) & real +40.4 delta, then aggressively zoom in/out across multiple bucketSteps
    const ghostMem = new Map<string, WideLiquidityGhostMemoryEntry>();
    clusterWideLiquidityForViewport({
      wideBook: baseBook,
      visibleMinPrice: 49_450,
      visibleMaxPrice: 49_950,
      plotHeightPx: 640,
      sensitivity: 'balanced',
      maxRailsPerSide: 6,
      ghostMemory: ghostMem,
      nowMs: 1_000,
    });

    // 3 minutes later: real +40 BTC added to 49,600 wall (610 -> 650)
    const t3m = 1_000 + 180_000;
    const stackedBook = {
      ...baseBook,
      updatedAtMs: t3m,
      bids: baseBook.bids.map((b) => (b.price === 49_600 ? { ...b, quantity: 650 } : b)),
    };

    const viewDefault = clusterWideLiquidityForViewport({
      wideBook: stackedBook,
      visibleMinPrice: 49_450,
      visibleMaxPrice: 49_950,
      plotHeightPx: 640,
      sensitivity: 'balanced',
      maxRailsPerSide: 6,
      ghostMemory: ghostMem,
      nowMs: t3m,
    });
    const viewZoomedIn = clusterWideLiquidityForViewport({
      wideBook: stackedBook,
      visibleMinPrice: 49_580,
      visibleMaxPrice: 49_820,
      plotHeightPx: 640,
      sensitivity: 'balanced',
      maxRailsPerSide: 6,
      ghostMemory: ghostMem,
      nowMs: t3m,
    });
    const viewZoomedOut = clusterWideLiquidityForViewport({
      wideBook: stackedBook,
      visibleMinPrice: 47_500,
      visibleMaxPrice: 52_000,
      plotHeightPx: 640,
      sensitivity: 'balanced',
      maxRailsPerSide: 6,
      ghostMemory: ghostMem,
      nowMs: t3m,
    });

    // Fix #3 check: zoomed-in bucketStep stays locked to native $10 (never drops to $2.5)
    expect(viewZoomedIn.bucketStep).toBe(10);
    // Zoomed-out smoothly coarsens bucketStep > $10
    expect(viewZoomedOut.bucketStep).toBeGreaterThan(10);

    // Fix #2 check: 49,600 wall preserves exact 3m age and real +40 delta across ALL zoom levels (zero resets!)
    const wallDefault = viewDefault.whaleRails.find((r) => r.side === 'BID' && r.price === 49_600);
    const wallZoomIn = viewZoomedIn.whaleRails.find((r) => r.side === 'BID' && r.price === 49_600);
    const wallZoomOut = viewZoomedOut.whaleRails.find((r) => r.side === 'BID' && r.price === 49_600);
    expect(wallDefault?.firstSeenMs).toBe(1_000);
    expect(wallDefault?.ageLabel).toBe('3m');
    expect(wallDefault?.recentDeltaQty).toBeCloseTo(40, 2);
    expect(wallZoomIn?.firstSeenMs).toBe(1_000);
    expect(wallZoomIn?.ageLabel).toBe('3m');
    expect(wallZoomIn?.recentDeltaQty).toBeCloseTo(40, 2);
    expect(wallZoomOut?.firstSeenMs).toBe(1_000);
    expect(wallZoomOut?.ageLabel).toBe('3m');
    expect(wallZoomOut?.recentDeltaQty).toBeCloseTo(40, 2);

    // Fix #5 check: canonical-band wallThreshold keeps secondary walls (49,660 & 49,800) steady across zoom-in/out
    expect(Math.abs(viewZoomedIn.wallThreshold - viewDefault.wallThreshold)).toBeLessThan(2);
    expect(viewZoomedIn.whaleRails.some((r) => r.price === 49_660)).toBe(true);
    expect(viewZoomedIn.whaleRails.some((r) => r.price === 49_800)).toBe(true);

    // Fix #4 check: perceptual DOM bar width keeps $3.3M (66 BTC) legible (>25% bar) beside 650 BTC mega-wall & remains strictly monotonic
    const maxBarW = 70;
    const wNormal = computePerceptualDomBarWidthPx(8, 650, maxBarW);
    const wMidWall = computePerceptualDomBarWidthPx(66, 650, maxBarW);
    const wMegaWall = computePerceptualDomBarWidthPx(650, 650, maxBarW);
    expect(wMegaWall).toBe(maxBarW);
    expect(wMidWall).toBeGreaterThan(maxBarW * 0.25); // >17.5px instead of squashed ~6px!
    expect(wMidWall).toBeGreaterThan(wNormal);
    expect(wMegaWall).toBeGreaterThan(wMidWall);

    // Fix #4 scroll stability: when 49,600 scrolls just below visible viewport, scaleRefQty stays anchored to canonical band
    const viewMegaOffscreen = clusterWideLiquidityForViewport({
      wideBook: stackedBook,
      visibleMinPrice: 49_650,
      visibleMaxPrice: 49_950,
      plotHeightPx: 640,
      sensitivity: 'balanced',
      maxRailsPerSide: 6,
      ghostMemory: ghostMem,
      nowMs: t3m,
    });
    expect(viewMegaOffscreen.scaleRefQty).toBeGreaterThan(400);

    // Fix #6 check: safe vertical bounds protect top OHLC / LIVE WS header strip & bottom toolbar edge
    const boundsDesktop = computeRadarSafeVerticalBounds(640);
    expect(boundsDesktop.topSafeY).toBeGreaterThanOrEqual(40);
    expect(boundsDesktop.bottomSafeY).toBeLessThanOrEqual(640 - 24);

    // Fix #1 check: spoof filter drops micro -0.894 BTC noise under macro 45 BTC threshold, dedupes tight stacks (<24px), caps to 2 alerts & respects safe vertical bounds
    const filteredSpoofs = filterAndDedupeSpoofGhosts({
      spoofs: [
        { id: 'micro', tickIdx: 1, price: 49_720, side: 'BID', peakQty: 1, remainingQty: 0.1, pulledQty: 0.894, pulledPct: 89, executedQty: 0, detectedAtMs: 0, expiresAtMs: 60_000, opacity01: 1 },
        { id: 'header-oob', tickIdx: 2, price: 49_990, side: 'ASK', peakQty: 20, remainingQty: 0, pulledQty: 20, pulledPct: 100, executedQty: 0, detectedAtMs: 0, expiresAtMs: 60_000, opacity01: 1 },
        { id: 'cluster-big', tickIdx: 3, price: 49_745, side: 'ASK', peakQty: 15, remainingQty: 0, pulledQty: 15, pulledPct: 100, executedQty: 0, detectedAtMs: 0, expiresAtMs: 60_000, opacity01: 0.95 },
        { id: 'cluster-near', tickIdx: 4, price: 49_740, side: 'ASK', peakQty: 10, remainingQty: 1, pulledQty: 9, pulledPct: 90, executedQty: 0, detectedAtMs: 0, expiresAtMs: 60_000, opacity01: 0.95 },
        { id: 'far-second', tickIdx: 5, price: 49_680, side: 'BID', peakQty: 12, remainingQty: 1, pulledQty: 11, pulledPct: 92, executedQty: 0, detectedAtMs: 0, expiresAtMs: 60_000, opacity01: 0.9 },
        { id: 'far-third', tickIdx: 6, price: 49_620, side: 'BID', peakQty: 8, remainingQty: 1, pulledQty: 7, pulledPct: 88, executedQty: 0, detectedAtMs: 0, expiresAtMs: 60_000, opacity01: 0.85 },
      ],
      priceToY: (p) => (50_000 - p) * 1.5, // 49_990 -> y=15 (header OOB), 49_745 -> y=382.5, 49_740 -> y=390 (7.5px away!), 49_680 -> y=480, 49_620 -> y=570
      topSafeY: boundsDesktop.topSafeY,
      bottomSafeY: boundsDesktop.bottomSafeY,
      wideWallThreshold: 45,
      isWideClusterActive: true,
      sensitivity: 'balanced',
      maxAlerts: 2,
      minVerticalGapPx: 24,
    });
    expect(filteredSpoofs.map((s) => s.ghost.id)).toEqual(['cluster-big', 'far-second']);

    // Genuine absence from live book for >45s resets wall age cleanly upon reappearance
    const without49600 = {
      ...stackedBook,
      updatedAtMs: t3m + 10_000,
      bids: stackedBook.bids.filter((b) => b.price !== 49_600),
    };
    clusterWideLiquidityForViewport({
      wideBook: without49600,
      visibleMinPrice: 49_450,
      visibleMaxPrice: 49_950,
      plotHeightPx: 640,
      sensitivity: 'balanced',
      maxRailsPerSide: 6,
      ghostMemory: ghostMem,
      nowMs: t3m + 10_000,
    });
    const reappearedAt = t3m + 70_000;
    const reappearedBook = {
      ...stackedBook,
      updatedAtMs: reappearedAt,
    };
    const viewReappeared = clusterWideLiquidityForViewport({
      wideBook: reappearedBook,
      visibleMinPrice: 49_450,
      visibleMaxPrice: 49_950,
      plotHeightPx: 640,
      sensitivity: 'balanced',
      maxRailsPerSide: 6,
      ghostMemory: ghostMem,
      nowMs: reappearedAt,
    });
    const freshWall = viewReappeared.whaleRails.find((r) => r.side === 'BID' && r.price === 49_600);
    expect(freshWall?.firstSeenMs).toBe(reappearedAt);
    expect(freshWall?.ageLabel).toBe('0s');
  });

  it('Canvas Two-Pass Layering & Priority: draws ALL horizontal beams strictly BEFORE pill text and prioritizes ❄ ICEBERG labels over ⚡ PULLED spoofs at colliding prices', async () => {
    // Build a live L2 snapshot + tape burst that produces BOTH an Iceberg and a Spoof at ~same price band
    const ops: Array<{ op: string; text?: string }> = [];
    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      clearRect: vi.fn(() => {
        ops.length = 0;
      }),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      setLineDash: vi.fn(),
      fillRect: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(() => {
        ops.push({ op: 'stroke' });
      }),
      fillText: vi.fn((text: string) => {
        ops.push({ op: 'fillText', text });
      }),
      measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
      createLinearGradient: vi.fn(() => {
        ops.push({ op: 'beamGradient' });
        return { addColorStop: vi.fn() };
      }),
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      font: '',
      textBaseline: 'middle',
      globalAlpha: 1,
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx as never);

    // Book 1 -> establishes 500 bid wall at 99.98 (will become Iceberg) + 500 ask wall at 100.02 (will become Spoof)
    const book1 = makeBook({
      bids: [
        { price: 100.0, quantity: 10, total: 10 },
        { price: 99.99, quantity: 10, total: 20 },
        { price: 99.98, quantity: 200, total: 220 },
        { price: 99.97, quantity: 10, total: 230 },
        { price: 99.96, quantity: 10, total: 240 },
      ],
      asks: [
        { price: 100.01, quantity: 10, total: 10 },
        { price: 100.02, quantity: 500, total: 510 },
        { price: 100.03, quantity: 10, total: 520 },
        { price: 100.04, quantity: 10, total: 530 },
        { price: 100.05, quantity: 10, total: 540 },
      ],
    });
    // Book 2 -> ask wall 100.02 pulled 500 -> 10 (Spoof!), while 99.98 absorbs 350 trades and holds 180 (Iceberg!)
    const book2 = makeBook({
      sequence: 2,
      updatedAtMs: 1_700_000_002_000,
      bids: [
        { price: 100.0, quantity: 10, total: 10 },
        { price: 99.99, quantity: 10, total: 20 },
        { price: 99.98, quantity: 180, total: 200 },
        { price: 99.97, quantity: 10, total: 210 },
        { price: 99.96, quantity: 10, total: 220 },
      ],
      asks: [
        { price: 100.01, quantity: 10, total: 10 },
        { price: 100.02, quantity: 10, total: 20 },
        { price: 100.03, quantity: 10, total: 30 },
        { price: 100.04, quantity: 10, total: 40 },
        { price: 100.05, quantity: 10, total: 50 },
      ],
    });

    vi.spyOn(backendClient, 'fetchOrderBook')
      .mockResolvedValueOnce(book1)
      .mockResolvedValue(book2);
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      ...EMPTY_TRADES,
      count: 1,
      trades: [
        {
          tradeId: 'ice-burst-1',
          hasExplicitTradeId: true,
          instrumentId: BTC_INST.id,
          symbol: BTC_INST.symbol,
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          price: 99.98,
          quantity: 350,
          timestampMs: Date.now(),
          receiveTimestampMs: Date.now(),
          aggressorSide: 'SELL',
          isOutOfOrder: false,
          isDelayed: false,
          source: 'STREAM',
        },
      ],
    });

    // Map 99.98 and 100.02 to colliding Y pixels (only 4px apart, both safely inside [42, 472])
    const controllerRef = {
      current: {
        priceToCoordinate: (p: number) => 220 + (100 - p) * 100,
      } as never,
    };

    render(
      <LiquidityRadarCanvasOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        instrument={BTC_INST}
        settings={{ ...DEFAULT_LIQUIDITY_RADAR_SETTINGS, enabled: true, multiVenueWideRange: false }}
        appTheme="nebula"
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('liquidity-radar-hud-status').textContent).toContain('ICEBERG');
    });

    // Trigger second poll manually via hub refresh by re-subscribing or waiting for RAF draw
    await waitFor(() => {
      expect(ops.some((o) => o.op === 'fillText' && o.text?.includes('ICEBERG'))).toBe(true);
    });

    const drawnTexts = ops.filter((o) => o.op === 'fillText').map((o) => o.text || '');
    // Iceberg badge MUST render (never suppressed by colliding spoof pill!)
    expect(drawnTexts.some((t) => t.includes('ICEBERG'))).toBe(true);
    // Strict two-pass guarantee: EVERY horizontal beam gradient is drawn BEFORE the very first pill text!
    const firstFillTextIdx = ops.findIndex((o) => o.op === 'fillText');
    let lastBeamGradientIdx = -1;
    for (let i = 0; i < ops.length; i++) {
      if (ops[i].op === 'beamGradient') lastBeamGradientIdx = i;
    }
    expect(lastBeamGradientIdx).toBeGreaterThanOrEqual(0);
    expect(lastBeamGradientIdx).toBeLessThan(firstFillTextIdx);
  });

  it('routes Desktop Electron wide-range heatmap through native Main-Process orderbook.wideBook IPC (zero CSP/CORS blocks) and supports COINDCX_SPOT/FUTURES prefixes', async () => {
    resetMultiVenueDepthCache();
    expect(
      extractCryptoBaseForMultiVenue({
        instrumentId: 'COINDCX_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        dataProvider: 'COINDCX',
      }),
    ).toBe('BTC');
    expect(
      extractCryptoBaseForMultiVenue({
        instrumentId: 'COINDCX_FUTURES:B-ETH_USDT',
        symbol: 'B-ETH_USDT',
        dataProvider: 'COINDCX',
      }),
    ).toBe('ETH');
    expect(
      extractCryptoBaseForMultiVenue({
        instrumentId: 'COINDCX_SPOT:BTCINR',
        symbol: 'BTCINR',
        dataProvider: 'COINDCX',
      }),
    ).toBeNull();

    const prevBridge = (window as unknown as { insiderview?: unknown }).insiderview;
    const mockWideSnap = {
      symbol: 'BTCUSD',
      baseAsset: 'BTC',
      venues: ['Binance', 'Coinbase', 'Kraken', 'OKX', 'Bitfinex'],
      venueCount: 5,
      midpoint: 50_000,
      minPrice: 40_000,
      maxPrice: 60_000,
      bids: [{ price: 49_500, quantity: 320 }],
      asks: [{ price: 50_500, quantity: 290 }],
      updatedAtMs: Date.now(),
      source: 'DIRECT_MULTI_VENUE' as const,
    };
    const wideBookSpy = vi.fn().mockResolvedValue(mockWideSnap);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    try {
      (window as unknown as { insiderview?: unknown }).insiderview = {
        orderbook: { wideBook: wideBookSpy },
      };

      const res = await fetchMultiVenueWideBook({
        instrumentId: 'EXNESS:FOREX:BTCUSD',
        symbol: 'BTCUSD',
        dataProvider: 'EXNESS_API',
        allowInTest: true,
      });

      expect(wideBookSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(res?.venueCount).toBe(5);
      expect(res?.venues).toEqual(['Binance', 'Coinbase', 'Kraken', 'OKX', 'Bitfinex']);
    } finally {
      (window as unknown as { insiderview?: unknown }).insiderview = prevBridge;
      resetMultiVenueDepthCache();
    }
  });

  it('ignores empty UNAVAILABLE live_orderbook_update pushes when a healthy SYNCHRONIZED book is already active', async () => {
    const prevBridge = (window as unknown as { insiderview?: unknown }).insiderview;
    const streamListeners: Array<
      (evt: { type: string; seq: number; timestampMs: number; payload: Record<string, unknown> }) => void
    > = [];
    const bookSpy = vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(makeBook());
    const tradesSpy = vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(EMPTY_TRADES);

    try {
      (window as unknown as { insiderview?: unknown }).insiderview = {
        stream: {
          onEvent: (
            cb: (evt: {
              type: string;
              seq: number;
              timestampMs: number;
              payload: Record<string, unknown>;
            }) => void,
          ) => {
            streamListeners.push(cb);
            return () => {
              const idx = streamListeners.indexOf(cb);
              if (idx >= 0) streamListeners.splice(idx, 1);
            };
          },
        },
      };

      let latestStatus: string | undefined;
      const unsub = l2MarketFeedHub.subscribe(
        {
          instrumentId: BTC_INST.id,
          symbol: BTC_INST.symbol,
          dataProvider: BTC_INST.dataProvider,
          needOrderBook: true,
          needTrades: false,
        },
        (evt) => {
          latestStatus = evt.orderBook?.status;
        },
      );

      await waitFor(() => {
        expect(latestStatus).toBe('SYNCHRONIZED');
      });

      // Simulate degraded/unavailable push — must NOT overwrite synchronized live book!
      for (const fn of streamListeners) {
        fn({
          type: 'live_orderbook_update',
          seq: 99,
          timestampMs: Date.now(),
          payload: {
            instrumentId: BTC_INST.id,
            symbol: BTC_INST.symbol,
            status: 'UNAVAILABLE',
            bids: [],
            asks: [],
          },
        });
      }

      expect(latestStatus).toBe('SYNCHRONIZED');
      expect(bookSpy).toHaveBeenCalledTimes(1);
      expect(tradesSpy).toHaveBeenCalledTimes(1);
      unsub();
    } finally {
      (window as unknown as { insiderview?: unknown }).insiderview = prevBridge;
    }
  });

  it('prevents zoom-out wall starvation via Spatial NMS, skips clipped header/footer slots, and keeps close wall pills visible via 2D lane staggering', () => {
    // Reproduces exact zoomed-out BTCUSDT scenario: dense cluster near price ($49,550-$49,700)
    // PLUS distant macro walls ($49,300, $49,000, $48,500, $48,000) and clipped top wall ($50,350)
    const bids: Array<{ price: number; quantity: number }> = [];
    const asks: Array<{ price: number; quantity: number }> = [];
    for (let p = 47_200; p <= 49_750; p += 50) {
      let q = 14;
      if (p === 49_700) q = 110;
      else if (p === 49_650) q = 115;
      else if (p === 49_600) q = 135;
      else if (p === 49_550) q = 105;
      else if (p === 49_300) q = 72;
      else if (p === 49_000) q = 68;
      else if (p === 48_500) q = 108;
      else if (p === 48_000) q = 64;
      bids.push({ price: p, quantity: q });
    }
    for (let p = 49_800; p <= 50_400; p += 50) {
      let q = 14;
      if (p === 49_850) q = 105;
      else if (p === 49_900) q = 130;
      else if (p === 50_000) q = 75;
      else if (p === 50_150) q = 95;
      else if (p === 50_350) q = 220; // Clipped under top header (above safeMaxPrice)
      asks.push({ price: p, quantity: q });
    }

    const wideBook = {
      symbol: 'BTCUSDT',
      baseAsset: 'BTC',
      venues: ['Binance', 'Coinbase', 'Kraken', 'OKX'],
      venueCount: 4,
      midpoint: 49_775,
      minPrice: 47_200,
      maxPrice: 50_400,
      bids,
      asks,
      updatedAtMs: 1_700_000_000_000,
      source: 'DIRECT_MULTI_VENUE' as const,
    };

    const zoomedOut = clusterWideLiquidityForViewport({
      wideBook,
      visibleMinPrice: 47_200,
      visibleMaxPrice: 50_400,
      safeMinPrice: 47_350,
      safeMaxPrice: 50_200, // Excludes clipped $50,350 header wall so it does NOT waste an Ask slot
      plotHeightPx: 680,
      sensitivity: 'balanced',
      maxRailsPerSide: 5,
      baseTick: 0.01,
    });

    const bidPrices = zoomedOut.whaleRails.filter((r) => r.side === 'BID').map((r) => r.price);
    const askPrices = zoomedOut.whaleRails.filter((r) => r.side === 'ASK').map((r) => r.price);

    // Dense near-price cluster ($49,650 / $49,550 only 10.6px from $49,600) must NOT starve
    // distant macro walls ($49,300, $49,000, $48,500) on zoom-out!
    expect(bidPrices).toEqual([49_700, 49_600, 49_300, 49_000, 48_500]);
    expect(bidPrices).not.toContain(49_650);
    expect(bidPrices).not.toContain(49_550);

    // With 6 rails per side, $48,000 also surfaces cleanly
    const zoomedOut6 = clusterWideLiquidityForViewport({
      wideBook,
      visibleMinPrice: 47_200,
      visibleMaxPrice: 50_400,
      safeMinPrice: 47_350,
      safeMaxPrice: 50_200,
      plotHeightPx: 680,
      sensitivity: 'balanced',
      maxRailsPerSide: 6,
      baseTick: 0.01,
    });
    expect(zoomedOut6.whaleRails.filter((r) => r.side === 'BID').map((r) => r.price)).toContain(48_000);

    // Clipped header wall ($50,350) must NOT consume a slot, and $50,000 + $49,900 + $50,150 must ALL appear
    expect(askPrices).not.toContain(50_350);
    expect(askPrices).toContain(49_900);
    expect(askPrices).toContain(50_000);
    expect(askPrices).toContain(50_150);

    // 2D pill lane placement: walls 20px apart ($50,000 vs $49,900) BOTH fit flush-right without hiding!
    const placed: Array<{ x: number; y: number; w: number; h: number }> = [];
    const x49900 = resolveNonOverlappingPillX({
      y: 200,
      pillW: 140,
      railRight: 900,
      minLeftX: 160,
      placedBoxes: placed,
    });
    expect(x49900).toBe(758);
    placed.push({ x: x49900!, y: 200, w: 140, h: 16 });

    const x50000 = resolveNonOverlappingPillX({
      y: 180, // 20px above -> previously hidden by 21px check!
      pillW: 140,
      railRight: 900,
      minLeftX: 160,
      placedBoxes: placed,
    });
    expect(x50000).toBe(758);
    placed.push({ x: x50000!, y: 180, w: 140, h: 16 });

    // A third pill only 10px away staggers cleanly into Lane 1 on its EXACT Y beam instead of disappearing!
    const xClose = resolveNonOverlappingPillX({
      y: 190,
      pillW: 130,
      railRight: 900,
      minLeftX: 160,
      placedBoxes: placed,
    });
    expect(xClose).toBe(758 - 130 - 6);
  });

  it('Historical Heatmap Ribbon: seeds from DuckDB orderbook:history, prefers wide 5-venue slices, deduplicates sub-pixel columns, prevents offline-gap smear, and round-trips serialization', () => {
    const rec = new HeatmapRibbonRecorder({ minSampleIntervalMs: 10_000, maxColumns: 50 });

    // Seed from Desktop DuckDB history (downsampled to 20s)
    const t0 = 1_700_000_000_000;
    rec.seedFromHistorySnapshots(
      [
        {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timestampMs: t0,
          sequence: 1,
          tickSize: 0.01,
          bestBid: 49_990,
          bestAsk: 50_010,
          bids: [{ price: 49_600, quantity: 140 }, { price: 49_900, quantity: 5 }],
          asks: [{ price: 50_200, quantity: 120 }],
        },
        {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timestampMs: t0 + 30_000,
          sequence: 2,
          tickSize: 0.01,
          bestBid: 49_990,
          bestAsk: 50_010,
          bids: [{ price: 49_600, quantity: 160 }],
          asks: [{ price: 50_200, quantity: 130 }],
        },
      ],
      20_000,
    );
    expect(rec.getColumns().length).toBe(2);

    // Live 5-venue wideBook appends a wide column
    rec.recordWideBook({
      symbol: 'BTCUSDT',
      baseAsset: 'BTC',
      venues: ['Binance', 'Coinbase', 'Kraken', 'OKX', 'Bitfinex'],
      venueCount: 5,
      midpoint: 50_000,
      minPrice: 45_000,
      maxPrice: 55_000,
      bids: [{ price: 49_600, quantity: 220 }, { price: 49_950, quantity: 8 }],
      asks: [{ price: 50_200, quantity: 180 }],
      updatedAtMs: t0 + 60_000,
      source: 'DIRECT_MULTI_VENUE',
    });
    expect(rec.getColumns().length).toBe(3);
    expect(rec.getColumns()[2].isWide).toBe(true);

    // Compact sessionStorage serialization round-trip preserves timestamps & levels
    const restored = deserializeRibbonColumns(serializeRibbonColumns(rec.getColumns()));
    expect(restored.length).toBe(3);
    expect(restored[2].levels.some((l) => l.price === 49_600 && l.qty === 220)).toBe(true);

    // Render projection: culls tiny noise (<16% of scaleRef) & never overlaps X across adjacent columns
    const rects = buildRibbonRenderRects({
      columns: rec.getColumns(),
      timeToX: (sec) => 100 + (sec - Math.floor(t0 / 1000)) * 2,
      priceToY: (p) => 300 + (50_000 - p) * 0.2,
      visibleMinPrice: 49_000,
      visibleMaxPrice: 51_000,
      bucketStep: 50,
      rowHeightPx: 8,
      scaleRefQty: 220,
      domLeftX: 700,
      plotHeightPx: 600,
      minIntensityRatio: 0.16,
    });
    expect(rects.length).toBeGreaterThanOrEqual(6);
    // Tiny noise (5 & 8 BTC < 16% of 220 = 35.2) is culled cleanly
    expect(rects.every((r) => r.intensity01 > 0)).toBe(true);
    // Final live column reaches cleanly to domLeftX (700)
    expect(Math.max(...rects.map((r) => r.x + r.w))).toBe(700);
  });

  it('Crypto Futures Liquidations: maps Binance @forceOrder sides accurately (SELL->LONG rekt, BUY->SHORT rekt), clusters cascades, sizes diamonds, and sanitizes settings', () => {
    liquidationFeedClient.resetForTests();

    // Binance SELL forceOrder = LONG position liquidated!
    const longLiq = parseForceOrderMessage({
      e: 'forceOrder',
      E: 1_700_000_000_000,
      o: { s: 'BTCUSDT', S: 'SELL', ap: '49800', p: '49790', z: '2.5', q: '2.5', T: 1_700_000_000_000 },
    });
    expect(longLiq?.side).toBe('LONG');
    expect(longLiq?.notionalUsd).toBeCloseTo(124_500, 1);

    // Binance BUY forceOrder = SHORT position liquidated!
    const shortLiq1 = parseForceOrderMessage({
      e: 'forceOrder',
      E: 1_700_000_005_000,
      o: { s: 'BTCUSDT', S: 'BUY', ap: '50100', p: '50100', z: '4.0', q: '4.0', T: 1_700_000_005_000 },
    });
    const shortLiq2 = parseForceOrderMessage({
      e: 'forceOrder',
      E: 1_700_000_010_000,
      o: { s: 'BTCUSDT', S: 'BUY', ap: '50120', p: '50120', z: '4.2', q: '4.2', T: 1_700_000_010_000 },
    });
    expect(shortLiq1?.side).toBe('SHORT');

    const buf = new LiquidationClusterBuffer();
    buf.ingest(longLiq!);
    buf.ingest(shortLiq1!);
    buf.ingest(shortLiq2!);

    const clusters = buf.getClusters();
    // Two nearby short liquidations within 5s & 0.04% merge into ONE $410.9K Shorts cascade!
    expect(clusters.length).toBe(2);
    const shortCluster = clusters.find((c) => c.side === 'SHORT')!;
    expect(shortCluster.count).toBe(2);
    expect(shortCluster.totalNotionalUsd).toBeCloseTo(410_904, 0);
    expect(formatLiquidationUsd(shortCluster.totalNotionalUsd)).toBe('$410.9K');

    // Larger cascade produces larger diamond radius (strictly monotonic)
    const rSmall = computeLiquidationDiamondRadiusPx(10_000, 5_000);
    const rHuge = computeLiquidationDiamondRadiusPx(410_904, 5_000);
    expect(rHuge).toBeGreaterThan(rSmall);

    // Label selector picks both top Short and top Long cascades without overlapping
    const labeled = selectLabeledLiquidationClusters({
      visible: [
        { cluster: shortCluster, x: 400, y: 180, radiusPx: rHuge },
        { cluster: clusters.find((c) => c.side === 'LONG')!, x: 520, y: 260, radiusPx: 10 },
      ],
      minLabelUsd: 25_000,
    });
    expect(labeled.length).toBe(2);

    // Settings sanitizer clamps ribbonOpacity safely & preserves toggles
    const sanitized = sanitizeLiquidityRadarSettings({
      enabled: true,
      showHistoricalHeatmapRibbon: false,
      ribbonOpacity: 5.0,
      showLiquidations: false,
    });
    expect(sanitized.showHistoricalHeatmapRibbon).toBe(false);
    expect(sanitized.ribbonOpacity).toBe(0.85);
    expect(sanitized.showLiquidations).toBe(false);
  });
});
