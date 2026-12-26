import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RightMarketDock } from '../components/layout/RightMarketDock';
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

function makeSnapshot(overrides?: Partial<OrderBookSnapshotView>): OrderBookSnapshotView {
  return {
    instrumentId: BTC_INST.id,
    symbol: BTC_INST.symbol,
    provider: 'BINANCE_SPOT',
    productType: 'SPOT',
    tickSize: 0.01,
    status: 'SYNCHRONIZED',
    statusReason: null,
    sequence: 101,
    exchangeTimestampMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    requestedDepth: 40,
    supportedMaxDepth: 1000,
    aggregationStep: 0.01,
    rawBidCount: 5,
    rawAskCount: 5,
    bestBid: 65000.0,
    bestAsk: 65000.5,
    spread: 0.5,
    spreadPct: 0.0008,
    midpoint: 65000.25,
    totalBidQty: 620,
    totalAskQty: 380,
    bids: [
      { price: 65000.0, quantity: 15, total: 15 },
      { price: 64999.99, quantity: 20, total: 35 },
      { price: 64999.98, quantity: 550, total: 585 },
      { price: 64999.97, quantity: 18, total: 603 },
      { price: 64999.96, quantity: 17, total: 620 },
    ],
    asks: [
      { price: 65000.5, quantity: 12, total: 12 },
      { price: 65000.51, quantity: 18, total: 30 },
      { price: 65000.52, quantity: 320, total: 350 },
      { price: 65000.53, quantity: 15, total: 365 },
      { price: 65000.54, quantity: 15, total: 380 },
    ],
    depthCapability: 'FULL_1000',
    metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
    ...overrides,
  };
}

const SAMPLE_TRADES: TimeSalesResponse = {
  instrumentId: BTC_INST.id,
  symbol: BTC_INST.symbol,
  provider: 'BINANCE_SPOT',
  productType: 'SPOT',
  available: true,
  reason: null,
  count: 2,
  trades: [
    {
      tradeId: 't-1001',
      hasExplicitTradeId: true,
      instrumentId: BTC_INST.id,
      symbol: BTC_INST.symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      price: 65000.5,
      quantity: 3.4,
      timestampMs: 1_700_000_000_000,
      receiveTimestampMs: 1_700_000_000_010,
      aggressorSide: 'BUY',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'BINANCE',
    },
    {
      tradeId: 't-1002',
      hasExplicitTradeId: true,
      instrumentId: BTC_INST.id,
      symbol: BTC_INST.symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      price: 65000.0,
      quantity: 1.8,
      timestampMs: 1_700_000_000_500,
      receiveTimestampMs: 1_700_000_000_510,
      aggressorSide: 'SELL',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'BINANCE',
    },
  ],
};

describe('OrderBookDockPanel — Right Market Dock Institutional L2 DOM', () => {
  beforeEach(() => {
    useAppStore.setState({
      instruments: [BTC_INST],
      selectedInstrumentId: BTC_INST.id,
      selectedSymbol: BTC_INST.symbol,
      rightDockTab: 'watchlist',
      appTheme: 'nebula',
      isReplayActive: false,
      liquidityRadarSettings: { ...DEFAULT_LIQUIDITY_RADAR_SETTINGS },
      workspaceLayout: {
        ...useAppStore.getState().workspaceLayout,
        watchlistCollapsed: false,
      },
    });
  });

  afterEach(() => {
    cleanup();
    l2MarketFeedHub.resetForTests();
    vi.restoreAllMocks();
  });

  it('opens the Order Book tab directly from RightMarketDock rail and renders live bids, asks, spread & tape', async () => {
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(makeSnapshot());
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(SAMPLE_TRADES);

    render(<RightMarketDock />);
    const bookTabBtn = screen.getByTestId('right-dock-tab-orderbook');
    expect(bookTabBtn).toBeInTheDocument();

    fireEvent.click(bookTabBtn);
    expect(useAppStore.getState().rightDockTab).toBe('orderbook');

    await waitFor(() => {
      expect(screen.getByTestId('orderbook-dock-panel')).toBeInTheDocument();
      expect(screen.getByTestId('orderbook-status-badge').textContent).toBe('L2 LIVE');
    });

    expect(screen.getAllByTestId('orderbook-row-ask').length).toBe(5);
    expect(screen.getAllByTestId('orderbook-row-bid').length).toBe(5);
    expect(screen.getByTestId('orderbook-spread-bar').textContent).toContain('65000.25');
    // Time & Sales tape is intentionally separated into its own right-dock tab, not inside Order Book
    expect(screen.queryByTestId('orderbook-drawer-tape')).toBeNull();
    expect(screen.getByTestId('orderbook-drawer-signals')).toBeInTheDocument();
  });

  it('supports view mode filtering (Bids / Asks / Both), tick aggregation, manual resync, and Chart Radar toggle', async () => {
    const fetchBookSpy = vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(makeSnapshot());
    const resyncSpy = vi.spyOn(backendClient, 'resyncOrderBook').mockResolvedValue(makeSnapshot());
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(SAMPLE_TRADES);
    vi.spyOn(backendClient, 'saveChartSettings').mockResolvedValue({ ok: true } as never);

    render(<OrderBookDockPanel />);

    await waitFor(() => {
      expect(screen.getAllByTestId('orderbook-row-bid').length).toBe(5);
    });

    // Switch to Bids only
    fireEvent.click(screen.getByTestId('orderbook-mode-bids'));
    expect(screen.queryByTestId('orderbook-asks-list')).toBeNull();
    expect(screen.getByTestId('orderbook-bids-list')).toBeInTheDocument();

    // Switch to Asks only
    fireEvent.click(screen.getByTestId('orderbook-mode-asks'));
    expect(screen.queryByTestId('orderbook-bids-list')).toBeNull();
    expect(screen.getByTestId('orderbook-asks-list')).toBeInTheDocument();

    // Switch back to Both and test instant 0ms client-side tick grouping (ZERO extra network calls!)
    fireEvent.click(screen.getByTestId('orderbook-mode-both'));
    const callsBeforeStepChange = fetchBookSpy.mock.calls.length;
    fireEvent.change(screen.getByTestId('orderbook-agg-select'), { target: { value: '10' } });
    // 5 raw bid ticks (65000.00 + 64999.99..64999.96) aggregate immediately into 2 buckets (65000.00 and 64999.90)
    expect(screen.getAllByTestId('orderbook-row-bid').length).toBe(2);
    expect(fetchBookSpy.mock.calls.length).toBe(callsBeforeStepChange);

    // Click a bid row to copy its exact price cleanly
    fireEvent.click(screen.getAllByTestId('orderbook-row-bid')[0]);
    expect(screen.getByTestId('orderbook-copied-toast').textContent).toContain('65000.00');

    // Click Resync button -> triggers manual resyncOrderBook
    fireEvent.click(screen.getByTestId('orderbook-resync-btn'));
    await waitFor(() => {
      expect(resyncSpy).toHaveBeenCalledTimes(1);
    });

    // Toggle Chart Liquidity Radar directly from Order Book header
    expect(useAppStore.getState().liquidityRadarSettings.enabled).toBe(false);
    fireEvent.click(screen.getByTestId('orderbook-toggle-chart-radar'));
    expect(useAppStore.getState().liquidityRadarSettings.enabled).toBe(true);
  });

  it('shows honest L2 Unavailable state for non-L2 feeds and pauses cleanly during Bar Replay', async () => {
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(
      makeSnapshot({
        status: 'UNAVAILABLE',
        statusReason: 'No L2 feed on OTC Forex',
        bids: [],
        asks: [],
        bestBid: null,
        bestAsk: null,
        midpoint: null,
      }),
    );
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      ...SAMPLE_TRADES,
      available: false,
      trades: [],
      count: 0,
    });

    render(<OrderBookDockPanel />);

    await waitFor(() => {
      expect(screen.getByTestId('orderbook-unavailable-state')).toBeInTheDocument();
      expect(screen.getByTestId('orderbook-status-badge').textContent).toBe('L2 N/A');
    });

    act(() => {
      useAppStore.setState({ isReplayActive: true });
    });

    await waitFor(() => {
      expect(screen.getByTestId('orderbook-replay-notice')).toBeInTheDocument();
      expect(screen.getByTestId('orderbook-status-badge').textContent).toBe('REPLAY');
    });
  });
});
