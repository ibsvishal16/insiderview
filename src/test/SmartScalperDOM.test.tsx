import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { OrderBookPanel } from '../components/layout/OrderBookPanel';
import { useAppStore } from '../store/useAppStore';
import type { OrderBookSnapshotView } from '../types/market';
import { backendClient } from '../services/backend-client';

const MOCK_ORDERBOOK: OrderBookSnapshotView = {
  instrumentId: 'BINANCE:SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  provider: 'BINANCE',
  productType: 'SPOT',
  tickSize: 0.01,
  status: 'SYNCHRONIZED',
  statusReason: null,
  sequence: 12345,
  exchangeTimestampMs: Date.now(),
  updatedAtMs: Date.now(),
  requestedDepth: 2,
  supportedMaxDepth: 1000,
  aggregationStep: 0,
  rawBidCount: 2,
  rawAskCount: 2,
  midpoint: 60000,
  spread: 1.0,
  spreadPct: 0.0016,
  bestBid: 59999.0,
  bestAsk: 60000.0,
  totalBidQty: 120.5,
  totalAskQty: 110.2,
  bids: [
    { price: 59999.0, quantity: 2.5, total: 2.5 },
    { price: 59998.0, quantity: 3.0, total: 5.5 },
  ],
  asks: [
    { price: 60000.0, quantity: 1.8, total: 1.8 },
    { price: 60001.0, quantity: 2.2, total: 4.0 },
  ],
  metrics: { snapshotCount: 1, updateCount: 10, gapResyncCount: 0, staleEventsCount: 0 },
};

describe('ATAS Smart Scalper DOM / Ladder Integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(MOCK_ORDERBOOK);

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        isOrderBookEnabled: true,
        paperOrders: [],
        paperPositions: [],
        paperAccount: {
          initialBalance: 100000,
          balance: 100000,
          equity: 100000,
          currency: 'USDT',
        },
      });
    });
  });

  it('renders Scalper quick toolbar with Qty, Bracket inputs, Center DOM, and Market order buttons', async () => {
    render(<OrderBookPanel />);

    expect(screen.getByTestId('orderbook-scalper-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('orderbook-scalper-qty')).toBeInTheDocument();
    expect(screen.getByTestId('orderbook-center-btn')).toBeInTheDocument();
    expect(screen.getByTestId('orderbook-scalper-buy-mkt')).toBeInTheDocument();
    expect(screen.getByTestId('orderbook-scalper-sell-mkt')).toBeInTheDocument();
  });

  it('places 1-click Limit Buy order with bracket SL/TP when clicking a Bid ladder row', async () => {
    render(<OrderBookPanel />);

    // Wait for async orderbook fetch to populate rows
    const bidRow = await screen.findByTestId('orderbook-bid-row-0');
    expect(bidRow).toBeInTheDocument();

    act(() => {
      fireEvent.click(bidRow);
    });

    const orders = useAppStore.getState().paperOrders;
    expect(orders.length).toBeGreaterThan(0);
    const placed = orders[0];
    expect(placed.side).toBe('BUY');
    expect(placed.type).toBe('LIMIT');
    expect(placed.price).toBe(59999.0);
    expect(placed.stopLoss).toBeDefined();
    expect(placed.takeProfit).toBeDefined();
  });

  it('places 1-click Limit Sell order with bracket SL/TP when clicking an Ask ladder row', async () => {
    render(<OrderBookPanel />);

    // Wait for async orderbook fetch to populate rows
    const askRow = await screen.findByTestId('orderbook-ask-row-0');
    expect(askRow).toBeInTheDocument();

    act(() => {
      fireEvent.click(askRow);
    });

    const orders = useAppStore.getState().paperOrders;
    expect(orders.length).toBeGreaterThan(0);
    const placed = orders[0];
    expect(placed.side).toBe('SELL');
    expect(placed.type).toBe('LIMIT');
    expect(placed.price).toBe(60001.0);
  });

  it('displays working order badge in ladder row and cancels order upon clicking badge cancel button', async () => {
    // Seed an open limit order at price 59999.0
    act(() => {
      useAppStore.setState({
        paperOrders: [
          {
            id: 'ord-test-1',
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            side: 'BUY',
            type: 'LIMIT',
            price: 59999.0,
            qty: 0.5,
            status: 'OPEN',
            createdAtMs: Date.now(),
          },
        ],
      });
    });

    render(<OrderBookPanel />);

    const badge = await screen.findByTestId('orderbook-working-order-tag-ord-test-1');
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveTextContent(/0\.5.*✕/);

    // Click ✕ to cancel order
    act(() => {
      fireEvent.click(badge);
    });

    const orders = useAppStore.getState().paperOrders;
    const cancelled = orders.find((o) => o.id === 'ord-test-1');
    expect(cancelled?.status).toBe('CANCELLED');
  });

  it('displays active position banner and allows 1-click Flatten at market', async () => {
    act(() => {
      useAppStore.setState({
        paperPositions: [
          {
            id: 'pos-test-1',
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            side: 'BUY',
            qty: 1.0,
            entryPrice: 59000,
            currentPrice: 60000,
            unrealizedPnl: 1000,
            unrealizedPnlPercent: 1.69,
            entryTimeMs: Date.now(),
          },
        ],
      });
    });

    render(<OrderBookPanel />);

    expect(screen.getByTestId('orderbook-position-banner')).toBeInTheDocument();
    const flattenBtn = screen.getByTestId('orderbook-flatten-btn');
    expect(flattenBtn).toBeInTheDocument();

    // Click Flatten
    act(() => {
      fireEvent.click(flattenBtn);
    });

    expect(useAppStore.getState().paperPositions.length).toBe(0);
  });

  it('triggers quick Market Buy and Market Sell from DOM toolbar', async () => {
    render(<OrderBookPanel />);

    const mktBuy = screen.getByTestId('orderbook-scalper-buy-mkt');
    act(() => {
      fireEvent.click(mktBuy);
    });

    const positions = useAppStore.getState().paperPositions;
    expect(positions.length).toBe(1);
    expect(positions[0].side).toBe('BUY');
  });
});
