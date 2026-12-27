import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiquidityRadarEngine } from '../chart-engine/liquidity-radar';
import {
  buildSuperDomLadder,
  buildSuperDomStepOptions,
  computeSuperDomBarPct,
  resolveDefaultSuperDomStep,
  resolveSuperDomClickOrder,
} from '../chart-engine/super-dom-ladder';
import { OrderBookDockPanel } from '../components/layout/OrderBookDockPanel';
import { backendClient } from '../services/backend-client';
import { l2MarketFeedHub } from '../services/l2MarketFeedHub';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_LIQUIDITY_RADAR_SETTINGS,
  type Instrument,
  type OrderBookSnapshotView,
  type TimeSalesResponse,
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

function makeBtcSnapshot(overrides?: Partial<OrderBookSnapshotView>): OrderBookSnapshotView {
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
    aggregationStep: 0.01,
    rawBidCount: 5,
    rawAskCount: 5,
    bestBid: 50000,
    bestAsk: 50005,
    spread: 5,
    spreadPct: 0.01,
    midpoint: 50002.5,
    totalBidQty: 310,
    totalAskQty: 265,
    bids: [
      { price: 50000, quantity: 12, total: 12 },
      { price: 49995, quantity: 18, total: 30 },
      { price: 49985, quantity: 250, total: 280 }, // Intentional gap at 49990!
      { price: 49980, quantity: 15, total: 295 },
      { price: 49975, quantity: 15, total: 310 },
    ],
    asks: [
      { price: 50005, quantity: 10, total: 10 },
      { price: 50010, quantity: 15, total: 25 },
      { price: 50020, quantity: 210, total: 235 }, // Intentional gap at 50015!
      { price: 50025, quantity: 15, total: 250 },
      { price: 50030, quantity: 15, total: 265 },
    ],
    depthCapability: 'FULL_1000',
    metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
    ...overrides,
  };
}

const BTC_TRADES: TimeSalesResponse = {
  instrumentId: BTC_INST.id,
  symbol: BTC_INST.symbol,
  provider: 'BINANCE_SPOT',
  productType: 'SPOT',
  available: true,
  reason: null,
  count: 2,
  trades: [
    {
      tradeId: 'tr-dom-1',
      hasExplicitTradeId: true,
      instrumentId: BTC_INST.id,
      symbol: BTC_INST.symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      price: 50005,
      quantity: 2.5,
      timestampMs: 1_700_000_000_500,
      receiveTimestampMs: 1_700_000_000_510,
      aggressorSide: 'BUY',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'BINANCE',
    },
    {
      tradeId: 'tr-dom-2',
      hasExplicitTradeId: true,
      instrumentId: BTC_INST.id,
      symbol: BTC_INST.symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      price: 50000,
      quantity: 1.2,
      timestampMs: 1_700_000_000_100,
      receiveTimestampMs: 1_700_000_000_110,
      aggressorSide: 'SELL',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'BINANCE',
    },
  ],
};

describe('SuperDOM Ladder Engine — Fixed Tick Grid, Order Intent & Signals', () => {
  it('auto-selects institutional default tick steps for BTC/ETH/Shallow feeds and builds clean options', () => {
    expect(resolveDefaultSuperDomStep(0.01, 50_000, false)).toBe(5);
    expect(resolveDefaultSuperDomStep(0.01, 3_000, false)).toBe(0.25);
    expect(resolveDefaultSuperDomStep(0.05, 24_000, true)).toBe(0.05);

    const btcSteps = buildSuperDomStepOptions(0.01, 50_000, false);
    expect(btcSteps).toContain(0.01);
    expect(btcSteps).toContain(5);
    expect(btcSteps[0]).toBeLessThan(btcSteps[btcSteps.length - 1]);
  });

  it('resolves exact SuperDOM click order types (LIMIT vs STOP) on Bid and Ask columns', () => {
    const buyLimit = resolveSuperDomClickOrder({
      column: 'BID',
      clickedPrice: 49990,
      bestBid: 50000,
      bestAsk: 50005,
      midpoint: 50002.5,
    });
    expect(buyLimit).toMatchObject({ side: 'BUY', orderType: 'LIMIT', price: 49990 });

    const buyStop = resolveSuperDomClickOrder({
      column: 'BID',
      clickedPrice: 50015,
      bestBid: 50000,
      bestAsk: 50005,
      midpoint: 50002.5,
    });
    expect(buyStop).toMatchObject({ side: 'BUY', orderType: 'STOP', price: 50015 });

    const sellLimit = resolveSuperDomClickOrder({
      column: 'ASK',
      clickedPrice: 50020,
      bestBid: 50000,
      bestAsk: 50005,
      midpoint: 50002.5,
    });
    expect(sellLimit).toMatchObject({ side: 'SELL', orderType: 'LIMIT', price: 50020 });

    const sellStop = resolveSuperDomClickOrder({
      column: 'ASK',
      clickedPrice: 49985,
      bestBid: 50000,
      bestAsk: 50005,
      midpoint: 50002.5,
    });
    expect(sellStop).toMatchObject({ side: 'SELL', orderType: 'STOP', price: 49985 });
  });

  it('builds a continuous fixed-price ladder preserving empty liquidity gaps, radar signals, last trade, working orders & position entry', () => {
    const snap = makeBtcSnapshot();
    const engine = new LiquidityRadarEngine();
    engine.ingestOrderBookSnapshot(snap, 1_700_000_000_000);
    const frame = engine.getFrame(1_700_000_000_000);

    const view = buildSuperDomLadder({
      snapshot: snap,
      radarFrame: frame,
      trades: BTC_TRADES.trades,
      step: 5,
      centerPrice: 50000,
      halfLevels: 8,
      workingOrders: [
        { id: 'ord-1', side: 'BUY', type: 'LIMIT', price: 49985, qty: 1.5, isLive: false },
        { id: 'ord-2', side: 'SELL', type: 'LIMIT', price: 50020, qty: 2.0, isLive: false },
      ],
      openPositions: [
        { id: 'pos-1', side: 'BUY', entryPrice: 49995, qty: 1.0, unrealizedPnl: 12.5, isLive: false },
      ],
    });

    // 8 above + center + 8 below = 17 continuous $5 rungs sorted high -> low
    expect(view.rows.length).toBe(17);
    expect(view.rows[0].price).toBe(50040);
    expect(view.rows[view.rows.length - 1].price).toBe(49960);

    // Explicit empty liquidity gap at 49990 (zero bid & zero ask) is preserved on ladder!
    const gapRow = view.rows.find((r) => r.price === 49990);
    expect(gapRow?.bidQty).toBe(0);
    expect(gapRow?.askQty).toBe(0);

    // Best Bid & Best Ask never collide on the same rung
    const bestBidRow = view.rows.find((r) => r.isBestBid);
    const bestAskRow = view.rows.find((r) => r.isBestAsk);
    expect(bestBidRow?.price).toBe(50000);
    expect(bestAskRow?.price).toBe(50005);

    // Last trade highlight & working orders + position entry align cleanly
    const lastTradeRow = view.rows.find((r) => r.isLastTrade);
    expect(lastTradeRow?.price).toBe(50005);
    expect(lastTradeRow?.lastTradeSide).toBe('BUY');

    const buyOrdRow = view.rows.find((r) => r.price === 49985);
    expect(buyOrdRow?.buyOrders.length).toBe(1);
    expect(buyOrdRow?.bidIsWall).toBe(true);

    const posRow = view.rows.find((r) => r.price === 49995);
    expect(posRow?.hasPositionEntry).toBe(true);
    expect(posRow?.positionSide).toBe('BUY');
    expect(view.netPositionSide).toBe('BUY');
    expect(view.totalUnrealizedPnl).toBeCloseTo(12.5, 2);

    // Perceptual bar width keeps mid-size depth clearly visible beside mega-wall
    expect(computeSuperDomBarPct(250, 250)).toBe(100);
    expect(computeSuperDomBarPct(25, 250)).toBeGreaterThan(25);

    // Price off-center flag turns true when market drifts away from pinned center
    const drifted = buildSuperDomLadder({
      snapshot: snap,
      radarFrame: frame,
      step: 5,
      centerPrice: 50060,
      halfLevels: 8,
    });
    expect(drifted.isPriceOffCenter).toBe(true);

    // Dual-layer merge: wideBook fills outer rungs strictly outside snapshot coverage without double-counting near price!
    const dualLayer = buildSuperDomLadder({
      snapshot: snap, // covers bids down to 49975, asks up to 50030
      radarFrame: frame,
      wideBook: {
        symbol: 'BTCUSDT',
        baseAsset: 'BTC',
        venues: ['Binance', 'Coinbase', 'Kraken', 'OKX', 'Bitfinex'],
        venueCount: 5,
        midpoint: 50002.5,
        minPrice: 49500,
        maxPrice: 50500,
        bids: [
          { price: 50000, quantity: 999 }, // inside snapshot -> MUST NOT double-count!
          { price: 49965, quantity: 88 }, // outside snapshot -> fills outer wing!
        ],
        asks: [
          { price: 50005, quantity: 999 }, // inside snapshot -> MUST NOT double-count!
          { price: 50040, quantity: 77 }, // outside snapshot -> fills outer wing!
        ],
        updatedAtMs: 1_700_000_000_000,
        source: 'WORKER_MULTI_VENUE',
      },
      step: 5,
      centerPrice: 50000,
      halfLevels: 10,
    });
    expect(dualLayer.rows.find((r) => r.price === 50000)?.bidQty).toBe(12); // pure snapshot precision!
    expect(dualLayer.rows.find((r) => r.price === 50005)?.askQty).toBe(10); // pure snapshot precision!
    expect(dualLayer.rows.find((r) => r.price === 49965)?.bidQty).toBe(88); // seamless wideBook wing!
    expect(dualLayer.rows.find((r) => r.price === 50040)?.askQty).toBe(77); // seamless wideBook wing!
  });
});

describe('OrderBookDockPanel — Full SuperDOM UI & Safe 1-Click Execution', () => {
  beforeEach(() => {
    try {
      window.localStorage?.removeItem?.('insiderview_orderbook_display_mode_v1');
    } catch {
      // Ignore in test runtimes without persistent localStorage
    }
    l2MarketFeedHub.resetForTests();
    useAppStore.setState({
      instruments: [BTC_INST],
      selectedInstrumentId: BTC_INST.id,
      selectedSymbol: BTC_INST.symbol,
      appTheme: 'nebula',
      isReplayActive: false,
      connectedTradingAccount: 'PAPER',
      paperDefaultQty: 1,
      paperOrders: [],
      paperPositions: [],
      liquidityRadarSettings: { ...DEFAULT_LIQUIDITY_RADAR_SETTINGS },
      tickerSnapshots: {
        [BTC_INST.id]: {
          instrumentId: BTC_INST.id,
          symbol: BTC_INST.symbol,
          lastPrice: 50002.5,
          bidPrice: 50000,
          askPrice: 50005,
          changePercent: 0.4,
          updatedAtMs: Date.now(),
        } as never,
      },
    });
  });

  afterEach(() => {
    cleanup();
    l2MarketFeedHub.resetForTests();
    try {
      window.localStorage?.removeItem?.('insiderview_orderbook_display_mode_v1');
    } catch {
      // Ignore in test runtimes without persistent localStorage
    }
    vi.restoreAllMocks();
  });

  it('switches Book <-> DOM, guards clicks in Watch Mode, and executes 1-Click Limit/Stop, Cancel, Market Buy & Flatten cleanly', async () => {
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(makeBtcSnapshot());
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(BTC_TRADES);

    render(<OrderBookDockPanel />);

    // Default renders classic Book mode cleanly
    await waitFor(() => {
      expect(screen.getByTestId('orderbook-status-badge').textContent).toBe('L2 LIVE');
      expect(screen.getByTestId('orderbook-spread-bar')).toBeInTheDocument();
    });

    // Switch to DOM mode via 1-click segmented switch
    fireEvent.click(screen.getByTestId('orderbook-display-dom'));
    if (typeof window.localStorage?.getItem === 'function') {
      expect(window.localStorage.getItem('insiderview_orderbook_display_mode_v1')).toBe('dom');
    }

    await waitFor(() => {
      expect(screen.getByTestId('superdom-ladder-view')).toBeInTheDocument();
      expect(screen.getAllByTestId('superdom-row').length).toBeGreaterThan(20);
    });

    // Watch Mode default: clicking a bid cell copies price and places ZERO orders!
    const bidCellBelow = screen
      .getAllByTestId('superdom-bid-cell')
      .find((el) => el.getAttribute('data-price') === '49985.00');
    expect(bidCellBelow).toBeTruthy();
    fireEvent.click(bidCellBelow!);
    expect(useAppStore.getState().paperOrders.filter((o) => o.status === 'OPEN').length).toBe(0);

    // Arm 1-Click Trade Mode on Paper Trading
    fireEvent.click(screen.getByTestId('superdom-trade-toggle'));
    expect(screen.getByTestId('superdom-trade-toggle').textContent).toContain('1-Click · PAPER');

    // 1. Click Bid @ 49985 -> places BUY LIMIT and renders working order pill directly on DOM
    fireEvent.click(bidCellBelow!);
    await waitFor(() => {
      const openBuy = useAppStore
        .getState()
        .paperOrders.find((o) => o.status === 'OPEN' && o.side === 'BUY' && o.type === 'LIMIT');
      expect(openBuy?.price).toBe(49985);
      expect(screen.getByTestId('superdom-working-buy-pill')).toBeInTheDocument();
    });

    // 2. Click Ask @ 50020 -> places SELL LIMIT and renders working SELL pill
    const askCellAbove = screen
      .getAllByTestId('superdom-ask-cell')
      .find((el) => el.getAttribute('data-price') === '50020.00');
    expect(askCellAbove).toBeTruthy();
    fireEvent.click(askCellAbove!);
    await waitFor(() => {
      const openSell = useAppStore
        .getState()
        .paperOrders.find((o) => o.status === 'OPEN' && o.side === 'SELL' && o.type === 'LIMIT');
      expect(openSell?.price).toBe(50020);
      expect(screen.getByTestId('superdom-working-sell-pill')).toBeInTheDocument();
    });

    // 3. Click BUY working pill directly -> cancels that specific order
    fireEvent.click(screen.getByTestId('superdom-working-buy-pill'));
    await waitFor(() => {
      expect(screen.queryByTestId('superdom-working-buy-pill')).toBeNull();
      expect(useAppStore.getState().paperOrders.filter((o) => o.status === 'OPEN').length).toBe(1);
    });

    // 4. Click Cxl All -> cancels remaining working SELL order
    fireEvent.click(screen.getByTestId('superdom-cancel-all'));
    await waitFor(() => {
      expect(useAppStore.getState().paperOrders.filter((o) => o.status === 'OPEN').length).toBe(0);
    });

    // 5. Click Buy Mkt -> opens LONG position, renders active Position Strip, then Flatten closes it
    fireEvent.click(screen.getByTestId('superdom-buy-mkt'));
    await waitFor(() => {
      expect(useAppStore.getState().paperPositions.length).toBe(1);
      expect(screen.getByTestId('superdom-position-strip').textContent).toContain('LONG');
    });

    fireEvent.click(screen.getByTestId('superdom-flatten'));
    await waitFor(() => {
      expect(useAppStore.getState().paperPositions.length).toBe(0);
      expect(screen.queryByTestId('superdom-position-strip')).toBeNull();
    });

    // Switch cleanly back to classic Book mode
    fireEvent.click(screen.getByTestId('orderbook-display-book'));
    await waitFor(() => {
      expect(screen.getByTestId('orderbook-spread-bar')).toBeInTheDocument();
    });
  });
});
