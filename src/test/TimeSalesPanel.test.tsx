import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { TimeSalesPanel } from '../components/layout/TimeSalesPanel';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import type { TimeSalesResponse } from '../types/market';

describe('TimeSalesPanel & Right Rail Integration', () => {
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
        tradeId: 't-101',
        hasExplicitTradeId: true,
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        price: 95402.5,
        quantity: 1.25,
        timestampMs: 1794941000000,
        receiveTimestampMs: 1794941000050,
        aggressorSide: 'BUY',
        isOutOfOrder: false,
        isDelayed: false,
        source: 'LIVE_WS',
      },
      {
        tradeId: 't-102',
        hasExplicitTradeId: true,
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        price: 95401.0,
        quantity: 0.75,
        timestampMs: 1794940999000,
        receiveTimestampMs: 1794940999050,
        aggressorSide: 'SELL',
        isOutOfOrder: false,
        isDelayed: false,
        source: 'LIVE_WS',
      },
      {
        tradeId: 't-103',
        hasExplicitTradeId: true,
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        price: 95403.0,
        quantity: 2.0,
        timestampMs: 1794940998000,
        receiveTimestampMs: 1794940998050,
        aggressorSide: 'BUY',
        isOutOfOrder: false,
        isDelayed: false,
        source: 'LIVE_WS',
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(mockTimeSalesData);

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

  it('renders Time and Sales tab button directly on the right vertical rail below Book', () => {
    render(<RightMarketDock />);

    const orderbookBtn = screen.getByTestId('right-dock-tab-orderbook');
    const timesalesBtn = screen.getByTestId('right-dock-tab-timesales');

    expect(orderbookBtn).toBeInTheDocument();
    expect(timesalesBtn).toBeInTheDocument();
    expect(timesalesBtn).toHaveTextContent(/time and sales/i);
  });

  it('clicking Tape tab expands dock and opens the live Time & Sales panel', async () => {
    render(<RightMarketDock />);

    const timesalesBtn = screen.getByTestId('right-dock-tab-timesales');
    fireEvent.click(timesalesBtn);

    expect(useAppStore.getState().rightDockTab).toBe('timesales');
    expect(useAppStore.getState().workspaceLayout.watchlistCollapsed).toBe(false);

    await waitFor(() => {
      expect(screen.getByTestId('timesales-panel')).toBeInTheDocument();
    });

    expect(screen.getByTestId('timesales-header')).toHaveTextContent(/BTCUSDT/);
    expect(screen.getByTestId('timesales-header')).toHaveTextContent(/BINANCE/);
    expect(screen.getByTestId('timesales-header')).toHaveTextContent(/LIVE/);
  });

  it('renders accurate trade rows and bottom summary cards with Total and Delta', async () => {
    render(<TimeSalesPanel isCollapsed={false} />);

    await waitFor(() => {
      expect(screen.getByTestId('timesales-list')).toBeInTheDocument();
    });

    // Verify trade rows exist
    expect(screen.getByTestId('timesales-row-0')).toBeInTheDocument();
    expect(screen.getByTestId('timesales-row-1')).toBeInTheDocument();
    expect(screen.getByTestId('timesales-row-2')).toBeInTheDocument();

    // Bottom Total summary cards ("niche se total aaye")
    const bottomTotal = screen.getByTestId('timesales-bottom-total');
    expect(bottomTotal).toBeInTheDocument();
    expect(screen.getByTestId('timesales-total-buy-card')).toHaveTextContent('Buy Vol');
    expect(screen.getByTestId('timesales-total-sell-card')).toHaveTextContent('Sell Vol');
    expect(bottomTotal).toHaveTextContent('Tape Delta');
    expect(bottomTotal).toHaveTextContent('Total Vol');

    // Imbalance meter
    const imbalance = screen.getByTestId('timesales-imbalance-meter');
    expect(imbalance).toBeInTheDocument();
    expect(imbalance).toHaveTextContent(/Buys/);
    expect(imbalance).toHaveTextContent(/Sells/);
  });

  it('allows user to filter trades by BUY, SELL, or ALL', async () => {
    render(<TimeSalesPanel isCollapsed={false} />);

    await waitFor(() => {
      expect(screen.getByTestId('timesales-row-0')).toBeInTheDocument();
    });

    const buyFilterBtn = screen.getByTestId('timesales-filter-buy');
    fireEvent.click(buyFilterBtn);

    // Only BUY trades (t-101 and t-103 = 2 rows)
    expect(screen.queryByTestId('timesales-row-2')).not.toBeInTheDocument();

    const allFilterBtn = screen.getByTestId('timesales-filter-all');
    fireEvent.click(allFilterBtn);
    expect(screen.getByTestId('timesales-row-2')).toBeInTheDocument();
  });

  it('filters trades by minimum order size threshold and quick chips', async () => {
    render(<TimeSalesPanel isCollapsed={false} />);

    await waitFor(() => {
      expect(screen.getByTestId('timesales-row-0')).toBeInTheDocument();
    });

    // Click 1.0+ chip: should keep t-101 (1.25) and t-103 (2.0), but filter out t-102 (0.75)
    const chip1 = screen.getByTestId('timesales-size-chip-1');
    fireEvent.click(chip1);

    expect(screen.getByTestId('timesales-filter-count')).toHaveTextContent('2/3');
    expect(screen.getByTestId('timesales-row-0')).toBeInTheDocument(); // t-101
    expect(screen.getByTestId('timesales-row-1')).toBeInTheDocument(); // t-103
    expect(screen.queryByTestId('timesales-row-2')).not.toBeInTheDocument();

    // Use clear button to reset
    const clearBtn = screen.getByTestId('timesales-clear-filters-btn');
    fireEvent.click(clearBtn);

    expect(screen.getByTestId('timesales-filter-count')).toHaveTextContent('3/3');
    expect(screen.getByTestId('timesales-row-2')).toBeInTheDocument();

    // Type custom threshold in min size input: e.g. 1.5
    const input = screen.getByTestId('timesales-min-size-input');
    fireEvent.change(input, { target: { value: '1.5' } });

    // Only t-103 (2.0) matches
    expect(screen.getByTestId('timesales-filter-count')).toHaveTextContent('1/3');
    expect(screen.getByTestId('timesales-row-0')).toBeInTheDocument();
    expect(screen.queryByTestId('timesales-row-1')).not.toBeInTheDocument();
  });

  it('runs continuously in background when dock is collapsed', async () => {
    act(() => {
      useAppStore.setState({
        rightDockTab: 'timesales',
        workspaceLayout: {
          watchlistWidth: 320,
          watchlistCollapsed: true, // Collapsed!
          leftPanelWidth: 236,
          leftPanelCollapsed: false,
        },
      });
    });

    render(<RightMarketDock />);

    // Time & Sales should still fetch and stream even though collapsed
    await waitFor(() => {
      expect(backendClient.fetchTimeSales).toHaveBeenCalled();
    });
  });

  it('shows honest unsupported notice when instrument is Forex without Level 2 tape', async () => {
    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'EXNESS:FOREX:EURUSD',
      });
    });

    render(<TimeSalesPanel isCollapsed={false} />);

    expect(screen.getByTestId('timesales-unsupported-panel')).toBeInTheDocument();
    expect(screen.getByTestId('timesales-unsupported-panel')).toHaveTextContent(/Time & Sales Unavailable/i);
  });

  it('toggles Time & Sales ON and OFF from the dock header', async () => {
    act(() => {
      useAppStore.setState({
        rightDockTab: 'timesales',
        isTimeSalesEnabled: true,
      });
    });

    render(<RightMarketDock />);

    const toggleBtn = screen.getByTestId('toggle-timesales-btn');
    expect(toggleBtn).toBeInTheDocument();
    expect(toggleBtn).toHaveTextContent('ON');

    act(() => {
      fireEvent.click(toggleBtn);
    });
    expect(useAppStore.getState().isTimeSalesEnabled).toBe(false);
    expect(toggleBtn).toHaveTextContent('OFF');

    act(() => {
      fireEvent.click(toggleBtn);
    });
    expect(useAppStore.getState().isTimeSalesEnabled).toBe(true);
    expect(toggleBtn).toHaveTextContent('ON');
  });

  it('shows PAUSED status in TimeSalesPanel when isTimeSalesEnabled is false', async () => {
    act(() => {
      useAppStore.setState({
        isTimeSalesEnabled: false,
      });
    });

    render(<TimeSalesPanel isCollapsed={false} />);

    expect(screen.getByTestId('timesales-header')).toHaveTextContent(/PAUSED/);
  });
});
