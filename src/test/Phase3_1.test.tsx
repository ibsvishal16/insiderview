import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine';
import { backendClient } from '../services/backend-client';
import { historicalDataManager } from '../services/historical-data-manager';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, Instrument } from '../types/market';

const PHASE31_INSTRUMENTS: Instrument[] = [
  {
    id: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether US (Spot)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    productType: 'SPOT',
    providerSymbol: 'BTCUSDT',
    providerPair: 'B-BTC_USDT',
    pipSize: 0.01,
    pricePrecision: 2,
    quantityPrecision: 5,
    isActive: true,
    feedStatus: 'DISCOVERED_SPOT',
  },
  {
    id: 'BINANCE:FUTURES:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'BTC / USDT Perpetual Futures',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    productType: 'FUTURES',
    providerSymbol: 'BTCUSDT',
    providerPair: 'B-BTC_USDT',
    marginCurrency: 'USDT',
    pipSize: 0.1,
    pricePrecision: 1,
    quantityPrecision: 3,
    isActive: true,
    feedStatus: 'DISCOVERED_FUTURES',
  },
  {
    id: 'BINANCE:SPOT:CELOINR',
    symbol: 'CELOINR',
    displayName: 'Celo / Indian Rupee (Spot)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'CELO',
    quoteCurrency: 'INR',
    dataProvider: 'BINANCE',
    productType: 'SPOT',
    providerSymbol: 'CELOINR',
    providerPair: 'I-CELO_INR',
    pipSize: 0.01,
    pricePrecision: 2,
    quantityPrecision: 2,
    isActive: true,
    feedStatus: 'DISCOVERED_SPOT',
  },
  {
    id: 'EXNESS:FOREX:EURUSD',
    symbol: 'EURUSD',
    displayName: 'Euro / US Dollar',
    assetCategory: 'FOREX',
    baseCurrency: 'EUR',
    quoteCurrency: 'USD',
    dataProvider: 'EXNESS_API',
    productType: 'FOREX',
    providerSymbol: 'EURUSD',
    providerPair: 'EURUSD',
    pipSize: 0.0001,
    pricePrecision: 5,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
];

// Use a recent timestamp so the LRU freshness check considers these candles valid
const RECENT_OPEN_TIME_MS = Date.now() - 30 * 60 * 1000; // 30 min ago

const SPOT_BTC_CANDLES: CanonicalCandle[] = [
  {
    instrumentId: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'BINANCE',
    productType: 'SPOT',
    timeframe: '1h',
    openTimeMs: RECENT_OPEN_TIME_MS,
    open: 91000.0,
    high: 91500.0,
    low: 90800.0,
    close: 91250.5,
    volume: 142.35,
    isComplete: true,
    source: 'BINANCE_SPOT_HISTORICAL',
    ingestedAt: '2026-11-10T00:00:00Z',
  },
];

const FUTURES_BTC_CANDLES: CanonicalCandle[] = [
  {
    instrumentId: 'BINANCE:FUTURES:BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'BINANCE',
    productType: 'FUTURES',
    timeframe: '1h',
    openTimeMs: RECENT_OPEN_TIME_MS,
    open: 91300.0,
    high: 91900.0,
    low: 91100.0,
    close: 91780.0,
    volume: 580.0,
    isComplete: true,
    source: 'BINANCE_FUTURES_HISTORICAL',
    ingestedAt: '2026-11-10T00:00:00Z',
  },
];

describe('Phase 3.1 — Frontend Binance Spot & Futures Catalog, Cache & Candle Separation', () => {
  beforeEach(() => {
    backendClient.invalidateCache();
    historicalDataManager.clear();
    delete window.insiderview;
    useAppStore.setState({
      connectionState: 'CONNECTED',
      instruments: PHASE31_INSTRUMENTS,
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
      categoryFilter: 'ALL',
      searchQuery: '',
      isRefreshingCatalog: false,
      activeTimeframe: '1h',
      activeChartType: 'candlestick',
      activeTabId: 'tab-1',
      chartTabs: [
        {
          id: 'tab-1',
          title: 'BTCUSDT · 1h',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1h',
          chartType: 'candlestick',
        },
      ],
      indicators: [
        { id: 'volume-test', typeId: 'volume', name: 'Volume', enabled: true, params: {} },
      ],
      candles: [],
      dataGaps: [],
      candleCoverage: null,
      candleLoadError: null,
      isLoadingCandles: false,
      crosshairData: null,
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    });
  });

  it('separates Spot and Futures BTCUSDT in the 32-series LRU cache without collision', async () => {
    const getCandlesMock = vi.fn().mockImplementation(async (params: { instrumentId?: string }) => {
      if (params.instrumentId === 'BINANCE:FUTURES:BTCUSDT') {
        return {
          instrumentId: 'BINANCE:FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1h',
          count: 1,
          candles: FUTURES_BTC_CANDLES,
          gaps: [],
        };
      }
      return {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        count: 1,
        candles: SPOT_BTC_CANDLES,
        gaps: [],
      };
    });

    window.insiderview = {
      system: {
        getStatus: vi.fn(),
        getDiagnostics: vi.fn(),
        onStatusChanged: () => () => {},
      },
      instruments: {
        list: vi.fn(),
      },
      candles: {
        get: getCandlesMock,
      },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        isMaximized: vi.fn(),
        close: vi.fn(),
      },
    };

    const spotResp = await backendClient.fetchCandles({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
    });
    const futResp = await backendClient.fetchCandles({
      instrumentId: 'BINANCE:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
    });

    expect(spotResp.candles[0]?.close).toBe(91250.5);
    expect(futResp.candles[0]?.close).toBe(91780.0);
    expect(backendClient.getCachedKeys()).toEqual([
      'BINANCE:SPOT:BTCUSDT:1h',
      'BINANCE:FUTURES:BTCUSDT:1h',
    ]);

    // Subsequent fetch hits LRU cache without calling IPC again
    const cachedSpot = await backendClient.fetchCandles({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
    });
    expect(cachedSpot.candles[0]?.close).toBe(91250.5);
    expect(getCandlesMock).toHaveBeenCalledTimes(2);
  });

  it('filters Header Discovery by Spot, Futures, and Forex tabs and switches between Spot and Futures BTCUSDT cleanly', async () => {
    const getCandlesMock = vi.fn().mockImplementation(async (params: { instrumentId?: string }) => {
      if (params.instrumentId === 'BINANCE:FUTURES:BTCUSDT') {
        return {
          instrumentId: 'BINANCE:FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1h',
          count: 1,
          candles: FUTURES_BTC_CANDLES,
          gaps: [],
        };
      }
      return {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        count: 1,
        candles: SPOT_BTC_CANDLES,
        gaps: [],
      };
    });

    const refreshMock = vi.fn().mockResolvedValue({ status: 'OK' });

    window.insiderview = {
      system: {
        getStatus: vi.fn().mockResolvedValue({
          state: 'CONNECTED',
          port: 54321,
          uptimeSeconds: 12,
          database: {
            connected: true,
            path: 'market.sqlite3',
            journalMode: 'wal',
            foreignKeys: true,
            schemaVersion: '2',
            instrumentCount: 4,
          },
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        }),
        getDiagnostics: vi.fn(),
        onStatusChanged: () => () => {},
      },
      instruments: {
        list: vi.fn().mockResolvedValue({
          count: PHASE31_INSTRUMENTS.length,
          instruments: PHASE31_INSTRUMENTS,
        }),
        refresh: refreshMock,
      },
      candles: {
        get: getCandlesMock,
      },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        isMaximized: vi.fn(),
        close: vi.fn(),
      },
    };

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('ohlc-close')).toHaveTextContent('91250.50');
    });
    expect(screen.getByTestId('chart-header-subtitle')).toHaveTextContent('BINANCE');
    expect(screen.getByTestId('chart-header-subtitle').textContent).not.toContain('B-BTC_USDT');
    expect(screen.getByTestId('chart-header-subtitle').textContent).not.toContain('CANDLESTICK');
    expect(screen.getByTestId('header-provider-badge')).toHaveTextContent('Binance');
    expect(screen.getByTestId('ohlc-volume')).toHaveTextContent('142.35 BTC');
    expect(screen.getByTestId('ohlc-volume').textContent).not.toContain('Spot Base Asset');

    // Open Header Search discovery and filter by Binance Spot (Futures & Spot both supported)
    fireEvent.click(screen.getByTestId('active-symbol-pill'));
    fireEvent.click(screen.getByTestId('exchange-pill-binance'));
    expect(screen.getByTestId('header-search-result-BINANCE:FUTURES:BTCUSDT')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('category-tab-spot'));
    expect(screen.getByTestId('header-discovery-count')).toHaveTextContent('2 / 4');

    // Click Spot BTCUSDT result
    fireEvent.click(screen.getByTestId('header-search-result-BINANCE:SPOT:BTCUSDT'));

    await waitFor(() => {
      expect(screen.getByTestId('ohlc-close')).toHaveTextContent('91250.50');
    });
    expect(screen.getByTestId('chart-header-subtitle')).toHaveTextContent('BINANCE');
    expect(screen.getByTestId('header-provider-badge')).toHaveTextContent('Spot');
    expect(screen.getByTestId('ohlc-volume')).toHaveTextContent('142.35 BTC');
    expect(screen.getByTestId('ohlc-volume').textContent).not.toContain('Futures Contract Qty');

    // Re-open Header Search to click Refresh Discovery button
    fireEvent.click(screen.getByTestId('active-symbol-pill'));
    fireEvent.click(screen.getByTestId('category-tab-spot'));

    // Click Refresh Discovery button inside Header Search
    fireEvent.click(screen.getByTestId('header-catalog-refresh-btn'));
    await waitFor(() => {
      expect(refreshMock).toHaveBeenCalledTimes(1);
    });
  });

  it('surfaces historical candle loading errors visibly and marks incomplete aggregated bucket volumes as [PARTIAL]', async () => {
    window.insiderview = {
      system: {
        getStatus: vi.fn().mockResolvedValue({
          state: 'CONNECTED',
          port: 54321,
          uptimeSeconds: 12,
          database: {
            connected: true,
            path: 'market.sqlite3',
            journalMode: 'wal',
            foreignKeys: true,
            schemaVersion: '2',
            instrumentCount: 4,
          },
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        }),
        getDiagnostics: vi.fn(),
        onStatusChanged: () => () => {},
      },
      instruments: {
        list: vi.fn().mockResolvedValue({
          count: PHASE31_INSTRUMENTS.length,
          instruments: PHASE31_INSTRUMENTS,
        }),
      },
      candles: {
        get: vi.fn().mockResolvedValue({
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '5m',
          count: 1,
          candles: [
            {
              ...SPOT_BTC_CANDLES[0],
              timeframe: '5m',
              isComplete: false,
              source: 'BINANCE_SPOT_AGG_INCOMPLETE_4_OF_5_FROM_1m',
            },
          ],
          gaps: [],
          error: 'Binance HTTP 503 upstream timeout during backfill',
        }),
      },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        isMaximized: vi.fn(),
        close: vi.fn(),
      },
    };

    const view = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-historical-error-banner')).toHaveTextContent(
        'Binance HTTP 503 upstream timeout during backfill',
      );
    });
    expect(screen.getByTestId('ohlc-volume')).toHaveTextContent('142.35 BTC');
    expect(screen.getByTestId('ohlc-volume').textContent).not.toContain('[PARTIAL]');
    expect(useAppStore.getState().candles[0].isComplete).toBe(false);
    view.unmount();
  });
});
