import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { OrderBookPanel } from '../components/layout/OrderBookPanel';
import { TimeSalesPanel } from '../components/layout/TimeSalesPanel';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import type { OrderBookSnapshotView, TimeSalesResponse } from '../types/market';

const mockFyersBook: OrderBookSnapshotView = {
  instrumentId: 'FYERS:STOCK:RELIANCE',
  symbol: 'RELIANCE',
  provider: 'FYERS',
  productType: 'STOCK',
  tickSize: 0.05,
  status: 'SYNCHRONIZED',
  statusReason: null,
  sequence: 42,
  exchangeTimestampMs: 1_760_000_000_000,
  updatedAtMs: 1_760_000_000_000,
  requestedDepth: 50,
  supportedMaxDepth: 5,
  aggregationStep: 0,
  rawBidCount: 5,
  rawAskCount: 5,
  bestBid: 1280.0,
  bestAsk: 1280.1,
  spread: 0.1,
  spreadPct: 0.0078,
  midpoint: 1280.05,
  totalBidQty: 1500,
  totalAskQty: 1800,
  bids: [
    { price: 1280.0, quantity: 100, total: 100 },
    { price: 1279.95, quantity: 200, total: 300 },
    { price: 1279.9, quantity: 300, total: 600 },
    { price: 1279.85, quantity: 400, total: 1000 },
    { price: 1279.8, quantity: 500, total: 1500 },
  ],
  asks: [
    { price: 1280.1, quantity: 120, total: 120 },
    { price: 1280.15, quantity: 240, total: 360 },
    { price: 1280.2, quantity: 360, total: 720 },
    { price: 1280.25, quantity: 480, total: 1200 },
    { price: 1280.3, quantity: 600, total: 1800 },
  ],
  metrics: { snapshotCount: 1, updateCount: 14, gapResyncCount: 0, staleEventsCount: 0 },
};

const mockFyersTape: TimeSalesResponse = {
  instrumentId: 'FYERS:STOCK:RELIANCE',
  symbol: 'RELIANCE',
  provider: 'FYERS',
  productType: 'STOCK',
  available: true,
  reason: null,
  count: 2,
  trades: [
    {
      tradeId: 'fyers:FYERS:STOCK:RELIANCE:1760000001000:2',
      hasExplicitTradeId: false,
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      provider: 'FYERS',
      productType: 'STOCK',
      price: 1280.1,
      quantity: 250,
      timestampMs: 1_760_000_001_000,
      receiveTimestampMs: 1_760_000_001_020,
      aggressorSide: 'BUY',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'LIVE_WS',
    },
    {
      tradeId: 'fyers:FYERS:STOCK:RELIANCE:1760000000500:1',
      hasExplicitTradeId: false,
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      provider: 'FYERS',
      productType: 'STOCK',
      price: 1280.0,
      quantity: 150,
      timestampMs: 1_760_000_000_500,
      receiveTimestampMs: 1_760_000_000_520,
      aggressorSide: 'SELL',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'LIVE_WS',
    },
  ],
};

describe('FYERS 5-Level DOM & Quote-Rule Time & Sales Unlock', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(mockFyersBook);
    vi.spyOn(backendClient, 'resyncOrderBook').mockResolvedValue(mockFyersBook);
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(mockFyersTape);

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'FYERS:STOCK:RELIANCE',
        selectedSymbol: 'RELIANCE',
        isOrderBookEnabled: true,
        isTimeSalesEnabled: true,
        isReplayActive: false,
        instruments: [
          {
            id: 'FYERS:STOCK:RELIANCE',
            symbol: 'RELIANCE',
            displayName: 'Reliance Industries',
            assetCategory: 'STOCK',
            baseCurrency: 'RELIANCE',
            quoteCurrency: 'INR',
            dataProvider: 'FYERS',
            productType: 'STOCK',
            providerSymbol: 'NSE:RELIANCE-EQ',
            providerPair: 'NSE:RELIANCE-EQ',
            pipSize: 0.05,
            pricePrecision: 2,
            quantityPrecision: 0,
            isActive: true,
            feedStatus: 'ACTIVE',
            lastDiscoveredAt: new Date().toISOString(),
          },
          {
            id: 'FYERS:INDEX:NIFTY50',
            symbol: 'NIFTY50',
            displayName: 'Nifty 50 Index',
            assetCategory: 'INDEX',
            baseCurrency: 'NIFTY50',
            quoteCurrency: 'INR',
            dataProvider: 'FYERS',
            productType: 'INDEX',
            providerSymbol: 'NSE:NIFTY50-INDEX',
            providerPair: 'NSE:NIFTY50-INDEX',
            pipSize: 0.05,
            pricePrecision: 2,
            quantityPrecision: 0,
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

  it('unlocks 5-level OrderBook DOM and Quote-Rule Time & Sales for FYERS Equity/F&O/MCX', async () => {
    render(
      <>
        <OrderBookPanel isCollapsed={false} />
        <TimeSalesPanel isCollapsed={false} />
      </>
    );

    await waitFor(() => {
      expect(backendClient.fetchOrderBook).toHaveBeenCalledWith(
        expect.objectContaining({
          instrumentId: 'FYERS:STOCK:RELIANCE',
          symbol: 'RELIANCE',
        })
      );
      expect(backendClient.fetchTimeSales).toHaveBeenCalledWith(
        expect.objectContaining({
          instrumentId: 'FYERS:STOCK:RELIANCE',
          symbol: 'RELIANCE',
        })
      );
      expect(screen.getByTestId('orderbook-panel')).toBeInTheDocument();
      expect(screen.getByTestId('orderbook-bid-row-0')).toHaveTextContent('1280.00');
      expect(screen.getByTestId('orderbook-bid-row-4')).toHaveTextContent('1279.80');
      expect(screen.getByTestId('timesales-panel')).toBeInTheDocument();
      expect(screen.getByTestId('timesales-panel')).toHaveTextContent('1280.10');
    });
  });

  it('keeps FYERS cash INDEX and EXNESS FOREX honestly quote-only without calling depth endpoints', async () => {
    act(() => {
      useAppStore.setState({ selectedInstrumentId: 'FYERS:INDEX:NIFTY50', selectedSymbol: 'NIFTY50' });
    });
    const { rerender } = render(<OrderBookPanel isCollapsed={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('orderbook-unsupported-panel')).toHaveTextContent('NIFTY50');
    });
    expect(backendClient.fetchOrderBook).not.toHaveBeenCalled();

    act(() => {
      useAppStore.setState({ selectedInstrumentId: 'EXNESS:FOREX:EURUSD', selectedSymbol: 'EURUSD' });
    });
    rerender(<OrderBookPanel isCollapsed={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('orderbook-unsupported-panel')).toBeInTheDocument();
    });
    expect(backendClient.fetchOrderBook).not.toHaveBeenCalled();
  });
});
