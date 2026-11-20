import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { OrderBookPanel } from '../components/layout/OrderBookPanel';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import type { OrderBookSnapshotView } from '../types/market';

const mockOrderBookData: OrderBookSnapshotView = {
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
  requestedDepth: 20,
  supportedMaxDepth: 1000,
  aggregationStep: 0,
  rawBidCount: 20,
  rawAskCount: 20,
  bestBid: 95400.0,
  bestAsk: 95401.0,
  spread: 1.0,
  spreadPct: 0.001,
  midpoint: 95400.5,
  totalBidQty: 15.5,
  totalAskQty: 12.3,
  bids: [
    { price: 95400.0, quantity: 2.5, total: 2.5 },
    { price: 95399.0, quantity: 3.0, total: 5.5 },
    { price: 95398.0, quantity: 5.0, total: 10.5 },
    { price: 95397.0, quantity: 5.0, total: 15.5 },
  ],
  asks: [
    { price: 95401.0, quantity: 1.8, total: 1.8 },
    { price: 95402.0, quantity: 2.5, total: 4.3 },
    { price: 95403.0, quantity: 3.0, total: 7.3 },
    { price: 95404.0, quantity: 5.0, total: 12.3 },
  ],
  metrics: { snapshotCount: 1, updateCount: 10, gapResyncCount: 0, staleEventsCount: 0 },
};

describe('Live Level-2 Order Book Dock & Panel Integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(mockOrderBookData);
    vi.spyOn(backendClient, 'resyncOrderBook').mockResolvedValue(mockOrderBookData);

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        rightDockTab: 'watchlist',
        workspaceLayout: {
          watchlistWidth: 320,
          watchlistCollapsed: false,
          leftPanelWidth: 236,
          leftPanelCollapsed: false,
        },
      });
    });
  });

  it('renders Orderbook tab button directly on the right vertical rail below Indicators', () => {
    render(<RightMarketDock />);

    const indicatorsBtn = screen.getByTestId('header-indicators-btn');
    const orderbookBtn = screen.getByTestId('right-dock-tab-orderbook');

    expect(indicatorsBtn).toBeInTheDocument();
    expect(orderbookBtn).toBeInTheDocument();
    expect(orderbookBtn).toHaveTextContent(/book/i);
  });

  it('clicking Orderbook tab expands dock and opens the live Orderbook panel', async () => {
    render(<RightMarketDock />);

    const orderbookBtn = screen.getByTestId('right-dock-tab-orderbook');
    fireEvent.click(orderbookBtn);

    expect(useAppStore.getState().rightDockTab).toBe('orderbook');
    expect(useAppStore.getState().workspaceLayout.watchlistCollapsed).toBe(false);

    await waitFor(() => {
      expect(screen.getByTestId('orderbook-panel')).toBeInTheDocument();
    });

    expect(screen.getByTestId('orderbook-header')).toHaveTextContent(/BTCUSDT/);
    expect(screen.getByTestId('orderbook-header')).toHaveTextContent(/BINANCE/);
    expect(screen.getByTestId('orderbook-header')).toHaveTextContent(/LIVE/);
  });

  it('renders accurate Bid and Ask rows, center Spread, and Imbalance meter', async () => {
    render(<OrderBookPanel isCollapsed={false} />);

    await waitFor(() => {
      expect(screen.getByTestId('orderbook-spread-bar')).toBeInTheDocument();
    });

    expect(screen.getByTestId('orderbook-spread-bar')).toHaveTextContent('95400.50');
    expect(screen.getByTestId('orderbook-spread-bar')).toHaveTextContent('Spread');

    // Asks & Bids containers
    expect(screen.getByTestId('orderbook-asks-container')).toBeInTheDocument();
    expect(screen.getByTestId('orderbook-bids-container')).toBeInTheDocument();

    // Verify best ask (95401.00) and best bid (95400.00) exist
    expect(screen.getByTestId('orderbook-ask-row-0')).toBeInTheDocument();
    expect(screen.getByTestId('orderbook-bid-row-0')).toBeInTheDocument();

    // Bottom Total summary cards ("niche se total aaye")
    const bottomTotal = screen.getByTestId('orderbook-bottom-total');
    expect(bottomTotal).toBeInTheDocument();
    expect(screen.getByTestId('orderbook-total-bids-card')).toHaveTextContent('Total Bids');
    expect(screen.getByTestId('orderbook-total-asks-card')).toHaveTextContent('Total Asks');

    // Imbalance meter
    const imbalance = screen.getByTestId('orderbook-imbalance-meter');
    expect(imbalance).toBeInTheDocument();
    expect(imbalance).toHaveTextContent(/Bids/);
    expect(imbalance).toHaveTextContent(/Asks/);
  });

  it('allows user to change depth via dropdown selector and supports up to 1000 levels', async () => {
    render(<OrderBookPanel isCollapsed={false} />);

    const trigger = screen.getByTestId('orderbook-depth-trigger');
    expect(trigger).toHaveTextContent('50'); // Balanced default for instant 60fps rendering
    fireEvent.click(trigger);

    const depth1000Btn = screen.getByTestId('orderbook-depth-1000');
    expect(depth1000Btn).toBeInTheDocument();

    fireEvent.click(depth1000Btn);
    expect(trigger).toHaveTextContent('1000');

    await waitFor(() => {
      expect(backendClient.fetchOrderBook).toHaveBeenCalledWith(
        expect.objectContaining({ depth: 1000 })
      );
    });
  });

  it('runs continuously in background when dock is collapsed', async () => {
    act(() => {
      useAppStore.setState({
        rightDockTab: 'orderbook',
        workspaceLayout: {
          watchlistWidth: 320,
          watchlistCollapsed: true, // Collapsed!
          leftPanelWidth: 236,
          leftPanelCollapsed: false,
        },
      });
    });

    render(<RightMarketDock />);

    // Orderbook should still be invoked even though collapsed!
    await waitFor(() => {
      expect(backendClient.fetchOrderBook).toHaveBeenCalled();
    });
  });

  it('shows honest unsupported notice when instrument is Forex without Level 2 orderbook', async () => {
    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'EXNESS:FOREX:EURUSD',
      });
    });

    render(<OrderBookPanel isCollapsed={false} />);

    expect(screen.getByTestId('orderbook-unsupported-panel')).toBeInTheDocument();
    expect(screen.getByTestId('orderbook-unsupported-panel')).toHaveTextContent(/Level-2 Depth Unavailable/i);
  });

  it('toggles Order Book ON and OFF from the dock header', async () => {
    act(() => {
      useAppStore.setState({
        rightDockTab: 'orderbook',
        isOrderBookEnabled: true,
      });
    });

    render(<RightMarketDock />);

    const toggleBtn = screen.getByTestId('toggle-orderbook-btn');
    expect(toggleBtn).toBeInTheDocument();
    expect(toggleBtn).toHaveTextContent('ON');

    act(() => {
      fireEvent.click(toggleBtn);
    });
    expect(useAppStore.getState().isOrderBookEnabled).toBe(false);
    expect(toggleBtn).toHaveTextContent('OFF');

    act(() => {
      fireEvent.click(toggleBtn);
    });
    expect(useAppStore.getState().isOrderBookEnabled).toBe(true);
    expect(toggleBtn).toHaveTextContent('ON');
  });

  it('shows PAUSED status in OrderBookPanel when isOrderBookEnabled is false', async () => {
    act(() => {
      useAppStore.setState({
        isOrderBookEnabled: false,
      });
    });

    render(<OrderBookPanel isCollapsed={false} />);

    expect(screen.getByTestId('orderbook-header')).toHaveTextContent(/PAUSED/);
  });

  it('Test A: transitions status badge to STALE after 3 seconds of feed inactivity', async () => {
    vi.useFakeTimers();
    let streamCallback: ((event: any) => void) | null = null;
    (window as any).insiderview = {
      stream: {
        onEvent: vi.fn((cb) => {
          streamCallback = cb;
          return () => { streamCallback = null; };
        }),
      },
    };

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        isOrderBookEnabled: true,
      });
    });

    render(<OrderBookPanel isCollapsed={false} />);

    // 1. Initial snapshot arrives via stream, setting status to LIVE
    act(() => {
      if (streamCallback) {
        streamCallback({
          type: 'live_orderbook_update',
          payload: { ...mockOrderBookData, status: 'SYNCHRONIZED' },
        });
      }
    });

    // Advance throttle timer (100ms)
    act(() => {
      vi.advanceTimersByTime(150);
    });

    const badge = screen.getByTestId('orderbook-status-badge');
    expect(badge).toHaveTextContent(/LIVE/);

    // 2. Feed goes completely silent; advance time by 3100ms
    act(() => {
      vi.advanceTimersByTime(3100);
    });

    // 3. Confirm visible status transitions to STALE
    expect(badge).toHaveTextContent(/STALE/);

    vi.useRealTimers();
  });

  it('Test B: transitions status badge to STALE when a sequence gap event arrives', async () => {
    vi.useFakeTimers();
    let streamCallback: ((event: any) => void) | null = null;
    (window as any).insiderview = {
      stream: {
        onEvent: vi.fn((cb) => {
          streamCallback = cb;
          return () => { streamCallback = null; };
        }),
      },
    };

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        isOrderBookEnabled: true,
      });
    });

    render(<OrderBookPanel isCollapsed={false} />);

    // 1. Synchronized initial state
    act(() => {
      if (streamCallback) {
        streamCallback({
          type: 'live_orderbook_update',
          payload: { ...mockOrderBookData, status: 'SYNCHRONIZED' },
        });
      }
    });
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByTestId('orderbook-status-badge')).toHaveTextContent(/LIVE/);

    // 2. Sequence gap update emitted by engine
    act(() => {
      if (streamCallback) {
        streamCallback({
          type: 'live_orderbook_update',
          payload: {
            ...mockOrderBookData,
            status: 'STALE',
            statusReason: 'Order-book sequence gap detected (expected <= 101, got 105)',
          },
        });
      }
    });
    act(() => {
      vi.advanceTimersByTime(150);
    });

    // 3. Confirm UI reflects STALE and does not display LIVE
    expect(screen.getByTestId('orderbook-status-badge')).toHaveTextContent(/STALE/);

    vi.useRealTimers();
  });

  it('Test C: recovers to LIVE with updated ladder levels after replacement snapshot', async () => {
    vi.useFakeTimers();
    let streamCallback: ((event: any) => void) | null = null;
    (window as any).insiderview = {
      stream: {
        onEvent: vi.fn((cb) => {
          streamCallback = cb;
          return () => { streamCallback = null; };
        }),
      },
    };

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        isOrderBookEnabled: true,
      });
    });

    render(<OrderBookPanel isCollapsed={false} />);

    // 1. Inject STALE book
    act(() => {
      if (streamCallback) {
        streamCallback({
          type: 'live_orderbook_update',
          payload: { ...mockOrderBookData, status: 'STALE', statusReason: 'Gap' },
        });
      }
    });
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByTestId('orderbook-status-badge')).toHaveTextContent(/STALE/);

    // 2. Recovery snapshot arrives with updated bestBid = 96000.0, bestAsk = 96001.0
    const recoverySnapshot: OrderBookSnapshotView = {
      ...mockOrderBookData,
      status: 'SYNCHRONIZED',
      statusReason: null,
      sequence: 12400,
      bestBid: 96000.0,
      bestAsk: 96001.0,
      bids: [{ price: 96000.0, quantity: 4.0, total: 4.0 }],
      asks: [{ price: 96001.0, quantity: 3.0, total: 3.0 }],
    };

    act(() => {
      if (streamCallback) {
        streamCallback({
          type: 'live_orderbook_update',
          payload: recoverySnapshot,
        });
      }
    });
    act(() => {
      vi.advanceTimersByTime(150);
    });

    // 3. Confirm status transitions back to LIVE
    expect(screen.getByTestId('orderbook-status-badge')).toHaveTextContent(/LIVE/);

    // 4. Confirm DOM ladder reflects updated recovery price level
    expect(screen.getByTestId('orderbook-bid-row-0')).toHaveTextContent('96000.00');
    expect(screen.getByTestId('orderbook-ask-row-0')).toHaveTextContent('96001.00');

    vi.useRealTimers();
  });

  it('records watchdog state transition events and cleans up timer on unmount', () => {
    vi.useFakeTimers();
    (window as any).__orderBookWatchdogEvents = [];

    let streamCallback: ((event: any) => void) | null = null;
    (window as any).insiderview = {
      stream: {
        onEvent: vi.fn().mockImplementation((cb: (event: any) => void) => {
          streamCallback = cb;
          return () => {};
        }),
      },
    };

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        isOrderBookEnabled: true,
      });
    });

    const { unmount } = render(<OrderBookPanel isCollapsed={false} />);

    // Inject initial valid book
    act(() => {
      if (streamCallback) {
        streamCallback({
          type: 'live_orderbook_update',
          payload: { ...mockOrderBookData, status: 'SYNCHRONIZED' },
        });
      }
    });

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByTestId('orderbook-status-badge')).toHaveTextContent(/LIVE/);

    // Advance by 3200ms of feed silence
    act(() => {
      vi.advanceTimersByTime(3200);
    });

    // Verify watchdog transition was recorded
    expect(screen.getByTestId('orderbook-status-badge')).toHaveTextContent(/STALE/);
    const events = (window as any).__orderBookWatchdogEvents;
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events[0].fromStatus).toBe('SYNCHRONIZED');
    expect(events[0].toStatus).toBe('STALE');
    expect(events[0].elapsedSinceLastWs).toBeGreaterThanOrEqual(3000);

    // Verify unmount clean-up
    expect(() => unmount()).not.toThrow();
    vi.useRealTimers();
  });
});
