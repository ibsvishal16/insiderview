import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from '../App';
import { useAppStore } from '../store/useAppStore';
import type { Instrument } from '../types/market';

const SAMPLE_INSTRUMENTS: Instrument[] = [
  {
    id: 'fx-eurusd',
    symbol: 'EURUSD',
    displayName: 'Euro / US Dollar',
    assetCategory: 'FOREX',
    baseCurrency: 'EUR',
    quoteCurrency: 'USD',
    dataProvider: 'EXNESS_API',
    pipSize: 0.0001,
    pricePrecision: 5,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
  {
    id: 'fx-gbpusd',
    symbol: 'GBPUSD',
    displayName: 'British Pound / US Dollar',
    assetCategory: 'FOREX',
    baseCurrency: 'GBP',
    quoteCurrency: 'USD',
    dataProvider: 'EXNESS_API',
    pipSize: 0.0001,
    pricePrecision: 5,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
  {
    id: 'crypto-btcusdt',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether US',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
  {
    id: 'crypto-ethusdt',
    symbol: 'ETHUSDT',
    displayName: 'Ethereum / Tether US',
    assetCategory: 'CRYPTO',
    baseCurrency: 'ETH',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
];

describe('Insiderview Desktop Phase 1 UI Shell', () => {
  beforeEach(() => {
    delete window.insiderview;
    useAppStore.setState({
      connectionState: 'STARTING',
      backendStatus: {
        state: 'STARTING',
        port: null,
        uptimeSeconds: null,
        database: null,
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
      },
      instruments: SAMPLE_INSTRUMENTS,
      selectedSymbol: 'BTCUSDT',
      categoryFilter: 'ALL',
      searchQuery: '',
      activeTimeframe: '1h',
      activeChartType: 'candlestick',
    });
  });

  it('renders all 6 core layout regions of the desktop shell', async () => {
    render(<App />);

    expect(await screen.findByTestId('app-titlebar')).toBeInTheDocument();
    expect(screen.getByTestId('top-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('left-drawing-toolbar')).toBeInTheDocument();
    expect(await screen.findByTestId('chart-workspace')).toBeInTheDocument();
    expect(screen.getByTestId('right-watchlist')).toBeInTheDocument();
    expect(screen.getByTestId('app-statusbar')).toBeInTheDocument();
  });

  it('keeps the right Watchlist clean and performs catalog discovery & filtering in Header Search', async () => {
    render(<App />);

    // Right-side Watchlist never displays full catalog or discovery filters by default
    expect(await screen.findByTestId('watchlist-empty-state')).toBeInTheDocument();
    expect(screen.getByTestId('watchlist-visible-count')).toHaveTextContent(
      '0 instruments in Default Watchlist',
    );
    expect(screen.queryByTestId('watchlist-item-EURUSD')).not.toBeInTheDocument();
    expect(screen.queryByTestId('watchlist-search-input')).not.toBeInTheDocument();
    const selectEl = screen.getByTestId('watchlist-collection-select') as HTMLSelectElement;
    expect(Array.from(selectEl.options).some((opt) => opt.value === 'ALL_CATALOG')).toBe(false);

    // Open Header Search discovery popover
    fireEvent.click(screen.getByTestId('active-symbol-pill'));
    expect(screen.getByTestId('symbol-search-dropdown')).toBeInTheDocument();
    expect(screen.getByTestId('header-discovery-count')).toHaveTextContent('4 / 4');
    expect(screen.getByTestId('header-search-result-fx-eurusd')).toBeInTheDocument();
    expect(screen.getByTestId('header-search-result-crypto-btcusdt')).toBeInTheDocument();

    // Filter by FOREX category
    fireEvent.click(screen.getByTestId('category-tab-forex'));
    expect(screen.getByTestId('header-discovery-count')).toHaveTextContent('2 / 4');
    expect(screen.getByTestId('header-search-result-fx-eurusd')).toBeInTheDocument();
    expect(screen.queryByTestId('header-search-result-crypto-btcusdt')).not.toBeInTheDocument();

    // Filter by CRYPTO category
    fireEvent.click(screen.getByTestId('category-tab-crypto'));
    expect(screen.getByTestId('header-discovery-count')).toHaveTextContent('2 / 4');
    expect(screen.getByTestId('header-search-result-crypto-btcusdt')).toBeInTheDocument();
    expect(screen.queryByTestId('header-search-result-fx-eurusd')).not.toBeInTheDocument();

    // Filter by Binance provider + search by text
    fireEvent.click(screen.getByTestId('category-tab-all'));
    fireEvent.click(screen.getByTestId('exchange-pill-binance'));
    const searchInput = screen.getByTestId('header-symbol-search-input');
    fireEvent.change(searchInput, { target: { value: 'Ethereum' } });
    expect(screen.getByTestId('header-discovery-count')).toHaveTextContent('1 / 4');
    expect(screen.getByTestId('header-search-result-crypto-ethusdt')).toBeInTheDocument();

    // Selecting an instrument opens it in chart and updates active symbol pill
    fireEvent.click(screen.getByTestId('header-search-result-crypto-ethusdt'));
    expect(screen.getByTestId('active-symbol-pill')).toHaveTextContent('ETHUSDT');
    expect(screen.queryByTestId('symbol-search-dropdown')).not.toBeInTheDocument();
  });

  it('updates backend status indicator across Starting, Connected, Disconnected, and Error states', async () => {
    render(<App />);

    // 1. Starting
    expect(await screen.findByTestId('backend-connection-status')).toHaveTextContent('Backend Starting');

    // 2. Connected
    act(() => {
      useAppStore.getState().setBackendStatus({
        state: 'CONNECTED',
        port: 51234,
        uptimeSeconds: 5.2,
        database: {
          connected: true,
          path: 'C:\\Users\\test\\AppData\\Roaming\\InsiderviewDesktop\\data\\market.sqlite3',
          journalMode: 'wal',
          foreignKeys: true,
          schemaVersion: '1',
          instrumentCount: 35,
        },
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
      });
    });
    expect(screen.getByTestId('backend-connection-status')).toHaveTextContent('Connected');
    expect(screen.getByTestId('app-statusbar')).toHaveTextContent('127.0.0.1:51234');
    expect(screen.getByTestId('app-statusbar')).toHaveTextContent('WAL · v1');

    // 3. Disconnected
    act(() => {
      useAppStore.getState().setConnectionState('DISCONNECTED');
    });
    expect(screen.getByTestId('backend-connection-status')).toHaveTextContent('Disconnected');

    // 4. Error
    act(() => {
      useAppStore.getState().setConnectionState('ERROR', 'Health check timeout');
    });
    expect(screen.getByTestId('backend-connection-status')).toHaveTextContent('Error');
    expect(screen.getByTestId('backend-error-message')).toHaveTextContent('Health check timeout');
  });
});
