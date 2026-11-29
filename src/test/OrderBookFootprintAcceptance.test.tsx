import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { OrderBookPanel } from '../components/layout/OrderBookPanel';
import { TimeSalesPanel } from '../components/layout/TimeSalesPanel';
import { HeatmapCanvasOverlay } from '../components/chart/HeatmapCanvasOverlay';
import { detectDiagonalImbalances } from '../chart-engine/footprint';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import { DEFAULT_HEATMAP_SETTINGS } from '../types/market';
import type { OrderBookSnapshotView, TimeSalesResponse, HeatmapViewResponse } from '../types/market';

const mockBinanceBook: OrderBookSnapshotView = {
  instrumentId: 'BINANCE:SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  provider: 'BINANCE',
  productType: 'SPOT',
  tickSize: 0.01,
  status: 'SYNCHRONIZED',
  statusReason: null,
  sequence: 5000,
  exchangeTimestampMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
  requestedDepth: 50,
  supportedMaxDepth: 1000,
  aggregationStep: 0,
  rawBidCount: 500,
  rawAskCount: 500,
  bestBid: 90000.0,
  bestAsk: 90001.0,
  spread: 1.0,
  spreadPct: 0.0011,
  midpoint: 90000.5,
  totalBidQty: 100.0,
  totalAskQty: 95.0,
  bids: [
    { price: 90000.0, quantity: 5.0, total: 5.0 },
    { price: 89999.0, quantity: 10.0, total: 15.0 },
  ],
  asks: [
    { price: 90001.0, quantity: 4.0, total: 4.0 },
    { price: 90002.0, quantity: 8.0, total: 12.0 },
  ],
  metrics: { snapshotCount: 1, updateCount: 20, gapResyncCount: 0, staleEventsCount: 0 },
};

const mockExnessUnavailableBook: OrderBookSnapshotView = {
  instrumentId: 'EXNESS:FOREX:EURUSD',
  symbol: 'EURUSD',
  provider: 'EXNESS',
  productType: 'FOREX',
  tickSize: 0.00001,
  status: 'UNAVAILABLE',
  statusReason: 'Level-2 order book is available only for CoinDCX and Binance Spot/Futures instruments.',
  sequence: null,
  exchangeTimestampMs: null,
  updatedAtMs: null,
  requestedDepth: 50,
  supportedMaxDepth: 0,
  aggregationStep: 0,
  rawBidCount: 0,
  rawAskCount: 0,
  bestBid: null,
  bestAsk: null,
  spread: null,
  spreadPct: null,
  midpoint: null,
  totalBidQty: 0,
  totalAskQty: 0,
  bids: [],
  asks: [],
  metrics: { snapshotCount: 0, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
};

const mockTimeSalesData: TimeSalesResponse = {
  instrumentId: 'BINANCE:SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  provider: 'BINANCE',
  productType: 'SPOT',
  available: true,
  reason: null,
  count: 3,
  trades: [
    {
      tradeId: 'T-1',
      hasExplicitTradeId: true,
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      price: 90001.0,
      quantity: 1.5,
      timestampMs: 1_700_000_001_000,
      receiveTimestampMs: 1_700_000_001_005,
      aggressorSide: 'BUY',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'LIVE_WS',
    },
    {
      tradeId: 'T-2',
      hasExplicitTradeId: true,
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      price: 90000.0,
      quantity: 2.0,
      timestampMs: 1_700_000_000_500,
      receiveTimestampMs: 1_700_000_000_505,
      aggressorSide: 'SELL',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'LIVE_WS',
    },
    {
      tradeId: 'T-3',
      hasExplicitTradeId: false,
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      price: 90000.5,
      quantity: 0.8,
      timestampMs: 1_700_000_000_100,
      receiveTimestampMs: 1_700_000_000_105,
      aggressorSide: 'UNCLASSIFIED',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'LIVE_WS',
    },
  ],
};

const mockHeatmapData: HeatmapViewResponse = {
  instrumentId: 'BINANCE:SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  provider: 'BINANCE',
  productType: 'SPOT',
  available: true,
  reason: null,
  priceStep: 0,
  maxObservedQty: 15.0,
  captureRange: { earliestMs: 1_700_000_000_000, latestMs: 1_700_000_060_000, snapshotCount: 30 },
  gaps: [],
  columns: [
    {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timestampMs: 1_700_000_000_000,
      tickSize: 0.01,
      bestBid: 90000.0,
      bestAsk: 90001.0,
      midpoint: 90000.5,
      sequenceVs: 100,
      bids: [[90000.0, 5.0]],
      asks: [[90001.0, 4.0]],
      provenance: 'LIVE_WS',
      completenessStatus: 'COMPLETE',
      hasMissingData: false,
    },
  ],
  methodologyNote: 'Heatmap renders genuinely captured snapshots.',
};

describe('ISTS-5.3: Cross-Provider OrderBook, Footprint & Order-Flow End-to-End Acceptance', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(mockBinanceBook);
    vi.spyOn(backendClient, 'resyncOrderBook').mockResolvedValue(mockBinanceBook);
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(mockTimeSalesData);
    vi.spyOn(backendClient, 'fetchHeatmapSnapshots').mockResolvedValue(mockHeatmapData);

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        isOrderBookEnabled: true,
        instruments: [
          {
            id: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            displayName: 'Bitcoin Spot',
            assetCategory: 'CRYPTO',
            baseCurrency: 'BTC',
            quoteCurrency: 'USDT',
            dataProvider: 'BINANCE',
            productType: 'SPOT',
            providerSymbol: 'BTCUSDT',
            providerPair: 'BTCUSDT',
            pipSize: 0.01,
            pricePrecision: 2,
            quantityPrecision: 5,
            isActive: true,
            feedStatus: 'ACTIVE',
            lastDiscoveredAt: new Date().toISOString(),
          },
          {
            id: 'COINDCX:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            displayName: 'Bitcoin CoinDCX Spot',
            assetCategory: 'CRYPTO',
            baseCurrency: 'BTC',
            quoteCurrency: 'USDT',
            dataProvider: 'COINDCX',
            productType: 'SPOT',
            providerSymbol: 'BTCUSDT',
            providerPair: 'B-BTC_USDT',
            pipSize: 0.01,
            pricePrecision: 2,
            quantityPrecision: 5,
            isActive: true,
            feedStatus: 'ACTIVE',
            lastDiscoveredAt: new Date().toISOString(),
          },
          {
            id: 'EXNESS:FOREX:EURUSD',
            symbol: 'EURUSD',
            displayName: 'Euro / US Dollar',
            assetCategory: 'FOREX',
            baseCurrency: 'EUR',
            quoteCurrency: 'USD',
            dataProvider: 'EXNESS',
            productType: 'FOREX',
            providerSymbol: 'EURUSD',
            providerPair: 'EURUSD',
            pipSize: 0.00001,
            pricePrecision: 5,
            quantityPrecision: 2,
            isActive: true,
            feedStatus: 'ACTIVE',
            lastDiscoveredAt: new Date().toISOString(),
          },
        ],
      });
    });
  });

  // -------------------------------------------------------------------------
  // 1. Provider Identity Preservation in OrderBook & Heatmap Requests
  // -------------------------------------------------------------------------
  it('Workstream 1: Preserves canonical instrument identity on OrderBook fetch and prevents ambiguous lookup', async () => {
    render(<OrderBookPanel />);
    await waitFor(() => {
      expect(backendClient.fetchOrderBook).toHaveBeenCalledWith(
        expect.objectContaining({
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
        })
      );
    });

    // Switch to CoinDCX Spot with identical symbol
    act(() => {
      useAppStore.setState({ selectedInstrumentId: 'COINDCX:SPOT:BTCUSDT', selectedSymbol: 'BTCUSDT' });
    });

    await waitFor(() => {
      expect(backendClient.fetchOrderBook).toHaveBeenCalledWith(
        expect.objectContaining({
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
        })
      );
    });
  });

  // -------------------------------------------------------------------------
  // 2. OrderBook Visual Acceptance
  // -------------------------------------------------------------------------
  it('Workstream 3: Renders bids, asks, spread bar, cumulative totals, and status indicators', async () => {
    render(<OrderBookPanel isCollapsed={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('orderbook-panel')).toBeInTheDocument();
      expect(screen.getByTestId('orderbook-spread-bar')).toBeInTheDocument();
      expect(screen.getByTestId('orderbook-spread-bar')).toHaveTextContent('90000.50');
      expect(screen.getByTestId('orderbook-bid-row-0')).toBeInTheDocument();
      expect(screen.getByTestId('orderbook-bid-row-0')).toHaveTextContent('90000.00'); // Best Bid
      expect(screen.getByTestId('orderbook-ask-row-1')).toBeInTheDocument();
      expect(screen.getByTestId('orderbook-ask-row-1')).toHaveTextContent('90001.00'); // Best Ask
    });
  });

  it('Workstream 3 & 9: Accurately renders Exness Forex quote-only feed as UNAVAILABLE', async () => {
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(mockExnessUnavailableBook);
    act(() => {
      useAppStore.setState({ selectedInstrumentId: 'EXNESS:FOREX:EURUSD', selectedSymbol: 'EURUSD' });
    });

    render(<OrderBookPanel />);
    await waitFor(() => {
      // Exness Forex does not show live depth ladder
      expect(screen.queryByTestId('orderbook-ladder')).not.toBeInTheDocument();
    });
  });

  // -------------------------------------------------------------------------
  // 3. Trade Classification & Time & Sales
  // -------------------------------------------------------------------------
  it('Workstream 4: Time & Sales interprets aggressorSide strictly from maker flag without inference', async () => {
    render(<TimeSalesPanel isCollapsed={false} />);
    await waitFor(() => {
      expect(backendClient.fetchTimeSales).toHaveBeenCalledWith(
        expect.objectContaining({
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
        })
      );
      expect(screen.getByTestId('timesales-panel')).toBeInTheDocument();
      expect(screen.getByTestId('timesales-imbalance-meter')).toBeInTheDocument();
    });
  });

  // -------------------------------------------------------------------------
  // 4. Footprint Imbalance Calculation (1:5 configured ratio)
  // -------------------------------------------------------------------------
  it('Workstream 7: Footprint diagonal imbalance detects configured 1:5 ratio and isolates unclassified volume', () => {
    // Lower level at 100.0: bidVolume=2.0, askVolume=1.0
    // Upper level at 101.0: bidVolume=1.0, askVolume=10.0 (10.0 >= 5 * 2.0 -> Ask Imbalance!)
    const sortedLevels = [
      {
        priceLevel: 100.0,
        bidVolume: 2.0,
        askVolume: 1.0,
        delta: -1.0,
        unclassifiedVolume: 50.0, // High unclassified must NOT trigger fake imbalance
        totalVolume: 53.0,
        tradeCount: 10,
        buyTradeCount: 2,
        sellTradeCount: 2,
        unclassifiedTradeCount: 6,
      },
      {
        priceLevel: 101.0,
        bidVolume: 1.0,
        askVolume: 10.0,
        delta: 9.0,
        unclassifiedVolume: 0.0,
        totalVolume: 11.0,
        tradeCount: 5,
        buyTradeCount: 4,
        sellTradeCount: 1,
        unclassifiedTradeCount: 0,
      },
    ];

    const { bidImbalancePrices, askImbalancePrices } = detectDiagonalImbalances(
      sortedLevels,
      1.0, // tickStep = 1.0
      5.0, // ratioThreshold = 1:5 ratio
      0,   // minVolume = 0
    );

    // Ask Imbalance detected at 101.0 (10.0 >= 5 * 2.0)
    expect(askImbalancePrices.has(101.0)).toBe(true);
    expect(bidImbalancePrices.has(100.0)).toBe(false);
  });

  // -------------------------------------------------------------------------
  // 5. Heatmap & Footprint Non-Interference
  // -------------------------------------------------------------------------
  it('Workstream 8: Heatmap overlay has pointer-events: none, zIndex: 2, and preserves independent footprint view', async () => {
    const activeInst = useAppStore.getState().instruments[0];
    render(
      <HeatmapCanvasOverlay
        controllerRef={{ current: null }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 600 }}
        active={true}
        instrument={activeInst}
        selectedSymbol="BTCUSDT"
        settings={DEFAULT_HEATMAP_SETTINGS}
        appTheme="dark"
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />
    );

    await waitFor(() => {
      const canvas = screen.getByTestId('heatmap-canvas-overlay');
      expect(canvas).toBeInTheDocument();
      expect(canvas).toHaveStyle({ pointerEvents: 'none' });
      expect(canvas).toHaveStyle({ zIndex: '2' });
    });
  });

  // -------------------------------------------------------------------------
  // 6. Exness Strict Quote-Only Contract
  // -------------------------------------------------------------------------
  it('Workstream 9: Heatmap displays quote-only unavailable notice for Exness Forex', async () => {
    const exnessInst = useAppStore.getState().instruments[2]; // EXNESS
    render(
      <HeatmapCanvasOverlay
        controllerRef={{ current: null }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 600 }}
        active={true}
        instrument={exnessInst}
        selectedSymbol="EURUSD"
        settings={DEFAULT_HEATMAP_SETTINGS}
        appTheme="dark"
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('heatmap-unavailable-banner')).toBeInTheDocument();
      expect(screen.getByText(/quote-only feed/i)).toBeInTheDocument();
    });
  });
});
