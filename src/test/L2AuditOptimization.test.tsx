import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  mergeDirectVenueBooks,
} from '../services/multiVenueDepthClient';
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
});
