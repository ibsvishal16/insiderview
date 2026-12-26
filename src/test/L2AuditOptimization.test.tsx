import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LiquidityRadarEngine,
  inferSafeBookTickSize,
} from '../chart-engine/liquidity-radar';
import { LiquidityRadarCanvasOverlay } from '../components/chart/LiquidityRadarCanvasOverlay';
import { OrderBookDockPanel } from '../components/layout/OrderBookDockPanel';
import { TimeSalesDockPanel } from '../components/layout/TimeSalesDockPanel';
import { backendClient } from '../services/backend-client';
import {
  buildAggregatedOrderBookView,
  l2MarketFeedHub,
  mergeDeduplicatedTrades,
} from '../services/l2MarketFeedHub';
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
});
