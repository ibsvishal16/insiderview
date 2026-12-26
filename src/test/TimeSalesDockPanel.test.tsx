import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { TimeSalesDockPanel } from '../components/layout/TimeSalesDockPanel';
import { backendClient } from '../services/backend-client';
import { l2MarketFeedHub } from '../services/l2MarketFeedHub';
import { useAppStore } from '../store/useAppStore';
import type { Instrument, TimeSalesResponse } from '../types/market';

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

const SAMPLE_TAPE: TimeSalesResponse = {
  instrumentId: BTC_INST.id,
  symbol: BTC_INST.symbol,
  provider: 'BINANCE_SPOT',
  productType: 'SPOT',
  available: true,
  reason: null,
  count: 5,
  trades: [
    {
      tradeId: 'tr-5',
      hasExplicitTradeId: true,
      instrumentId: BTC_INST.id,
      symbol: BTC_INST.symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      price: 65001.25,
      quantity: 25.0, // Big print (>= 3x median 2.0)
      timestampMs: 1_700_000_005_000,
      receiveTimestampMs: 1_700_000_005_010,
      aggressorSide: 'BUY',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'BINANCE',
    },
    {
      tradeId: 'tr-4',
      hasExplicitTradeId: true,
      instrumentId: BTC_INST.id,
      symbol: BTC_INST.symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      price: 65000.8,
      quantity: 2.0,
      timestampMs: 1_700_000_004_000,
      receiveTimestampMs: 1_700_000_004_010,
      aggressorSide: 'SELL',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'BINANCE',
    },
    {
      tradeId: 'tr-3',
      hasExplicitTradeId: true,
      instrumentId: BTC_INST.id,
      symbol: BTC_INST.symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      price: 65000.5,
      quantity: 1.5,
      timestampMs: 1_700_000_003_000,
      receiveTimestampMs: 1_700_000_003_010,
      aggressorSide: 'BUY',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'BINANCE',
    },
    {
      tradeId: 'tr-2',
      hasExplicitTradeId: true,
      instrumentId: BTC_INST.id,
      symbol: BTC_INST.symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      price: 65000.1,
      quantity: 3.0,
      timestampMs: 1_700_000_002_000,
      receiveTimestampMs: 1_700_000_002_010,
      aggressorSide: 'SELL',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'BINANCE',
    },
    {
      tradeId: 'tr-1',
      hasExplicitTradeId: true,
      instrumentId: BTC_INST.id,
      symbol: BTC_INST.symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      price: 65000.0,
      quantity: 1.0,
      timestampMs: 1_700_000_001_000,
      receiveTimestampMs: 1_700_000_001_010,
      aggressorSide: 'BUY',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'BINANCE',
    },
  ],
};

describe('TimeSalesDockPanel — Dedicated Right Market Dock Tape', () => {
  beforeEach(() => {
    useAppStore.setState({
      instruments: [BTC_INST],
      selectedInstrumentId: BTC_INST.id,
      selectedSymbol: BTC_INST.symbol,
      rightDockTab: 'watchlist',
      appTheme: 'nebula',
      isReplayActive: false,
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

  it('opens Time & Sales directly from RightMarketDock rail and displays live trades, delta & big prints', async () => {
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(SAMPLE_TAPE);

    render(<RightMarketDock />);
    const tapeBtn = screen.getByTestId('right-dock-tab-timesales');
    expect(tapeBtn).toBeInTheDocument();

    fireEvent.click(tapeBtn);
    expect(useAppStore.getState().rightDockTab).toBe('timesales');

    await waitFor(() => {
      expect(screen.getByTestId('timesales-dock-panel')).toBeInTheDocument();
      expect(screen.getByTestId('timesales-status-badge').textContent).toBe('TAPE LIVE');
    });

    const rows = screen.getAllByTestId('timesales-trade-row');
    expect(rows.length).toBe(5);
    expect(screen.getAllByTestId('timesales-big-badge').length).toBe(1);
    expect(screen.getByTestId('timesales-delta-summary').textContent).toContain('+22.5');
  });

  it('supports Side filter (Buy/Sell), Big-only toggle, Min Qty filter, and Freeze/Resume pause', async () => {
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(SAMPLE_TAPE);

    render(<TimeSalesDockPanel />);
    await waitFor(() => {
      expect(screen.getAllByTestId('timesales-trade-row').length).toBe(5);
    });

    // Sell filter -> only 2 sell prints
    fireEvent.click(screen.getByTestId('timesales-filter-sell'));
    expect(screen.getAllByTestId('timesales-trade-row').length).toBe(2);

    // Buy filter -> 3 buy prints
    fireEvent.click(screen.getByTestId('timesales-filter-buy'));
    expect(screen.getAllByTestId('timesales-trade-row').length).toBe(3);

    // Big only -> only the 25.0 whale buy print
    fireEvent.click(screen.getByTestId('timesales-filter-big'));
    expect(screen.getAllByTestId('timesales-trade-row').length).toBe(1);

    // Reset to All + Big off, test Min Qty >= 3
    fireEvent.click(screen.getByTestId('timesales-filter-big'));
    fireEvent.click(screen.getByTestId('timesales-filter-all'));
    fireEvent.change(screen.getByTestId('timesales-min-qty-input'), { target: { value: '3' } });
    expect(screen.getAllByTestId('timesales-trade-row').length).toBe(2);

    // Freeze / Resume toggle
    fireEvent.click(screen.getByTestId('timesales-pause-btn'));
    expect(screen.getByTestId('timesales-status-badge').textContent).toBe('PAUSED');
    fireEvent.click(screen.getByTestId('timesales-pause-btn'));
    expect(screen.getByTestId('timesales-status-badge').textContent).toBe('TAPE LIVE');
  });

  it('shows honest TAPE N/A state when unavailable and pauses during Bar Replay', async () => {
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      ...SAMPLE_TAPE,
      available: false,
      reason: 'Tick tape not available on this feed',
      count: 0,
      trades: [],
    });

    render(<TimeSalesDockPanel />);

    await waitFor(() => {
      expect(screen.getByTestId('timesales-unavailable-state')).toBeInTheDocument();
      expect(screen.getByTestId('timesales-status-badge').textContent).toBe('TAPE N/A');
    });

    act(() => {
      useAppStore.setState({ isReplayActive: true });
    });

    await waitFor(() => {
      expect(screen.getByTestId('timesales-replay-notice')).toBeInTheDocument();
      expect(screen.getByTestId('timesales-status-badge').textContent).toBe('REPLAY');
    });
  });
});
