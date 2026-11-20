import { render, screen, act, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { backendClient } from '../services/backend-client';
import { useAppStore, DEFAULT_CHART_SETTINGS } from '../store/useAppStore';
import type { CanonicalCandle, Instrument } from '../types/market';

const CATALOG: Instrument[] = [
  {
    id: 'COINDCX:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether (Spot)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'COINDCX',
    productType: 'SPOT',
    providerSymbol: 'BTCUSDT',
    providerPair: 'B-BTC_USDT',
    marginCurrency: null,
    pipSize: 0.01,
    pricePrecision: 2,
    quantityPrecision: 5,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
    lastDiscoveredAt: '2026-11-10T10:00:00Z',
  },
  {
    id: 'COINDCX:FUTURES:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'BTC / USDT Perpetual Futures',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'COINDCX',
    productType: 'FUTURES',
    providerSymbol: 'B-BTC_USDT',
    providerPair: 'B-BTC_USDT',
    marginCurrency: 'USDT',
    pipSize: 0.1,
    pricePrecision: 2,
    quantityPrecision: 3,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
    lastDiscoveredAt: '2026-11-10T10:00:00Z',
  },
];

const INITIAL_SPOT_CANDLES: CanonicalCandle[] = [
  {
    instrumentId: 'COINDCX:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'COINDCX',
    productType: 'SPOT',
    timeframe: '1m',
    openTimeMs: 1794318000000,
    open: 74000.0,
    high: 74050.0,
    low: 73980.0,
    close: 74020.0,
    volume: 12.5,
    isComplete: true,
    source: 'COINDCX_SPOT_HISTORICAL',
    ingestedAt: '2026-11-10T13:40:00Z',
  },
  {
    instrumentId: 'COINDCX:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'COINDCX',
    productType: 'SPOT',
    timeframe: '1m',
    openTimeMs: 1794318060000,
    open: 74020.0,
    high: 74080.0,
    low: 74010.0,
    close: 74060.0,
    volume: 4.0,
    isComplete: false,
    source: 'COINDCX_SPOT_LIVE_WS',
    ingestedAt: '2026-11-10T13:41:05Z',
  },
];

describe('Phase 3.2 — Live WebSocket Streaming & Real-Time Chart Integration', () => {
  let streamEventListeners: Array<
    (event: {
      type: string;
      seq: number;
      timestampMs: number;
      payload: Record<string, unknown>;
    }) => void
  > = [];

  beforeEach(() => {
    streamEventListeners = [];
    backendClient.invalidateCache();
    useAppStore.setState({
      connectionState: 'CONNECTED',
      backendStatus: {
        state: 'CONNECTED',
        port: 55100,
        uptimeSeconds: 15,
        database: {
          connected: true,
          path: 'C:/test/market.sqlite3',
          journalMode: 'wal',
          foreignKeys: true,
          schemaVersion: '2',
          instrumentCount: 2,
        },
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
      },
      instruments: CATALOG,
      selectedInstrumentId: 'COINDCX:SPOT:BTCUSDT',
      indicators: [
        { id: 'volume-test', typeId: 'volume', name: 'Volume', enabled: true, params: {} },
      ],
      selectedSymbol: 'BTCUSDT',
      categoryFilter: 'ALL',
      searchQuery: '',
      isRefreshingCatalog: false,
      activeTimeframe: '1m',
      activeChartType: 'candlestick',
      candles: [],
      dataGaps: [],
      candleCoverage: null,
      candleLoadError: null,
      isLoadingCandles: false,
      crosshairData: null,
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
      isSettingsModalOpen: false,
      isSymbolSearchModalOpen: false,
      streamState: 'DISCONNECTED',
      streamChannel: null,
      streamError: null,
      liveUpdatesCount: 0,
      latestLiveCandle: null,
    });

    window.insiderview = {
      system: {
        getStatus: vi.fn().mockResolvedValue({
          state: 'CONNECTED',
          port: 55100,
          uptimeSeconds: 15,
          database: {
            connected: true,
            path: 'C:/test/market.sqlite3',
            journalMode: 'wal',
            foreignKeys: true,
            schemaVersion: '2',
            instrumentCount: 2,
          },
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        }),
        getDiagnostics: vi.fn().mockResolvedValue({ status: 'healthy' }),
        onStatusChanged: vi.fn().mockReturnValue(() => {}),
      },
      instruments: {
        list: vi.fn().mockResolvedValue({ count: 2, instruments: CATALOG }),
        refresh: vi.fn().mockResolvedValue({ status: 'OK' }),
        providerStatus: vi.fn().mockResolvedValue({}),
      },
      candles: {
        get: vi.fn().mockResolvedValue({
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1m',
          count: INITIAL_SPOT_CANDLES.length,
          candles: INITIAL_SPOT_CANDLES,
          gaps: [],
          coverage: {
            instrumentId: 'COINDCX:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            provider: 'COINDCX',
            productType: 'SPOT',
            timeframe: '1m',
            isAggregated: false,
            sourceTimeframe: '1m',
            retrievedCount: 2,
            gapsDetected: 0,
            volumeUnit: 'BTC (Spot Base Asset)',
            volumeComparableAcrossProducts: false,
          },
        }),
      },
      stream: {
        subscribe: vi.fn().mockResolvedValue({
          status: 'SUBSCRIBED',
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1m',
          channelName: 'B-BTC_USDT@trades',
          streamState: 'CONNECTED',
        }),
        unsubscribe: vi.fn().mockResolvedValue({ status: 'UNSUBSCRIBED' }),
        getStatus: vi.fn().mockResolvedValue({}),
        onEvent: vi.fn().mockImplementation((cb) => {
          streamEventListeners.push(cb);
          return () => {
            streamEventListeners = streamEventListeners.filter((l) => l !== cb);
          };
        }),
      },
      settings: {
        get: vi.fn().mockResolvedValue({ key: 'chart_settings', exists: false, value: null, updatedAt: null }),
        set: vi.fn().mockResolvedValue({ key: 'chart_settings', value: {}, category: 'chart', updatedAt: '' }),
      },
      windowControls: {
        minimize: vi.fn().mockResolvedValue(undefined),
        toggleMaximize: vi.fn().mockResolvedValue(false),
        isMaximized: vi.fn().mockResolvedValue(false),
        close: vi.fn().mockResolvedValue(undefined),
      },
    };
  });

  it('subscribes to live stream after loading historical candles and updates OHLCV in real time without page refresh', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('ohlc-close').textContent).toBe('74060.00');
      expect(screen.getByTestId('live-stream-status').textContent).toContain(
        'WS Stream: CONNECTED (B-BTC_USDT@trades)',
      );
    });

    expect(screen.getByTestId('chart-stream-badge').textContent).toBe('LIVE WS');

    // Emit a live candle update for COINDCX:SPOT:BTCUSDT (1m)
    const updatedLiveCandle: CanonicalCandle = {
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX',
      productType: 'SPOT',
      timeframe: '1m',
      openTimeMs: 1794318060000,
      open: 74020.0,
      high: 74215.5,
      low: 74010.0,
      close: 74195.25,
      volume: 8.75,
      isComplete: false,
      source: 'COINDCX_SPOT_LIVE_WS',
      ingestedAt: '2026-11-10T13:41:20Z',
    };

    act(() => {
      for (const listener of streamEventListeners) {
        listener({
          type: 'live_candle_update',
          seq: 1,
          timestampMs: 1794318080000,
          payload: {
            instrumentId: 'COINDCX:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            productType: 'SPOT',
            timeframe: '1m',
            volumeUnit: 'BTC (Spot Base Asset)',
            candle: updatedLiveCandle,
            completedCandle: null,
            wasRollover: false,
          },
        });
      }
    });

    await waitFor(() => {
      expect(screen.getByTestId('ohlc-high').textContent).toBe('74215.50');
      expect(screen.getByTestId('ohlc-close').textContent).toBe('74195.25');
      expect(screen.getByTestId('ohlc-volume').textContent).toBe('8.75 BTC');
      expect(useAppStore.getState().latestLiveCandle?.isComplete).toBe(false);
      expect(useAppStore.getState().candleCoverage?.volumeUnit).toBe('BTC (Spot Base Asset)');
    });

    // Emit a FUTURES live candle update while viewing SPOT -> must NOT overwrite SPOT chart
    act(() => {
      for (const listener of streamEventListeners) {
        listener({
          type: 'live_candle_update',
          seq: 2,
          timestampMs: 1794318081000,
          payload: {
            instrumentId: 'COINDCX:FUTURES:BTCUSDT',
            symbol: 'BTCUSDT',
            productType: 'FUTURES',
            timeframe: '1m',
            volumeUnit: 'BTC (Futures Contract Qty)',
            candle: {
              ...updatedLiveCandle,
              instrumentId: 'COINDCX:FUTURES:BTCUSDT',
              productType: 'FUTURES',
              close: 99999.99,
            },
          },
        });
      }
    });

    expect(screen.getByTestId('ohlc-close').textContent).toBe('74195.25');
  });

  it('displays visible reconnection status banner when WebSocket transitions to RECONNECTING', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-stream-badge').textContent).toBe('LIVE WS');
    });

    act(() => {
      for (const listener of streamEventListeners) {
        listener({
          type: 'stream_status_changed',
          seq: 3,
          timestampMs: 1794318090000,
          payload: {
            productType: 'SPOT',
            adapterStatus: {
              state: 'RECONNECTING',
              active_channels: ['B-BTC_USDT@trades'],
              last_error: 'Simulated connection drop',
            },
          },
        });
      }
    });

    await waitFor(() => {
      const banner = screen.getByTestId('chart-stream-reconnect-banner');
      expect(banner.textContent).toContain('Live WebSocket RECONNECTING');
      expect(banner.textContent).toContain('Simulated connection drop');
      expect(screen.getByTestId('live-stream-status').textContent).toContain(
        'WS Stream: RECONNECTING',
      );
    });
  });
});
