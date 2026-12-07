import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { ScannerWorkspace } from '../components/scanner/ScannerWorkspace';
import { FoBanMwplPanel } from '../components/scanner/FoBanMwplPanel';
import { ScannerLiveEventFeed } from '../components/scanner/ScannerLiveEventFeed';
import { openNseSpotChart } from '../components/scanner/nse-chart-helper';
import { backendClient } from '../services/backend-client';
import { useAppStore, DEFAULT_SCANNER_PREFERENCES, cloneScannerPreferences } from '../store/useAppStore';

vi.mock('../components/chart/CandlestickChartWorkspace', () => ({
  CandlestickChartWorkspace: () => <div data-testid="mocked-candlestick-chart">Chart</div>,
}));

describe('Scanner Page Audit & Real-Time Banner Regression Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE_SPOT:BTCUSDT',
        selectedExchange: 'EXNESS_API',
        tickerSnapshots: {},
        chartTabs: [
          {
            id: 'tab-chart-1',
            title: 'EURUSD · 30m',
            instrumentId: 'EXNESS:FOREX:EURUSD',
            symbol: 'EURUSD',
            timeframe: '30m',
            chartType: 'candlestick',
            tabType: 'chart',
          },
          {
            id: 'tab-scanner-1',
            title: 'Scanner',
            instrumentId: 'SCANNER',
            symbol: 'SCANNER',
            timeframe: '1h',
            chartType: 'candlestick',
            tabType: 'scanner',
          },
        ],
        activeTabId: 'tab-scanner-1',
        instruments: [
          {
            id: 'BINANCE_SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            displayName: 'BTC/USDT',
            assetCategory: 'CRYPTO',
            baseCurrency: 'BTC',
            quoteCurrency: 'USDT',
            dataProvider: 'BINANCE_SPOT',
            productType: 'SPOT',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'CONNECTED',
          },
          {
            id: 'EXNESS:FOREX:BTCUSD',
            symbol: 'BTCUSD',
            displayName: 'BTC/USD CFD',
            assetCategory: 'FOREX',
            baseCurrency: 'BTC',
            quoteCurrency: 'USD',
            dataProvider: 'EXNESS_API',
            productType: 'FOREX',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'CONNECTED',
          },
          {
            id: 'FYERS:OPTIONS:RELIANCE26DEC1450CE',
            symbol: 'RELIANCE26DEC1450CE',
            displayName: 'RELIANCE Call',
            assetCategory: 'OPTIONS',
            baseCurrency: 'RELIANCE',
            quoteCurrency: 'INR',
            dataProvider: 'FYERS',
            productType: 'OPTIONS',
            pipSize: 0.05,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'CONNECTED',
          },
          {
            id: 'FYERS:STOCK:RELIANCE',
            symbol: 'RELIANCE',
            displayName: 'Reliance Industries',
            assetCategory: 'STOCK',
            baseCurrency: 'RELIANCE',
            quoteCurrency: 'INR',
            dataProvider: 'FYERS',
            productType: 'STOCK',
            pipSize: 0.05,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'CONNECTED',
          },
        ],
        scannerPreferences: cloneScannerPreferences(DEFAULT_SCANNER_PREFERENCES),
      });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hydrates all 6 top banner cards in real time via fetchLiveQuotes and opens Binance Spot on BTCUSD click', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      underlying: 'NIFTY',
      provider: 'NSE',
      availableExpiries: [],
      selectedExpiry: '',
      dte: 0,
      spotPrice: 25600,
      spotChange24hPct: 0,
      pcrRatio: 1,
      totalCallOi: 0,
      totalPutOi: 0,
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      strikes: [],
      updatedAtMs: Date.now(),
    });

    vi.spyOn(backendClient, 'fetchLiveQuotes').mockResolvedValue({
      NIFTY50: {
        key: 'NIFTY50',
        instrumentId: 'FYERS:INDEX:NIFTY50',
        symbol: 'NIFTY 50',
        lastPrice: 25712.45,
        changeAbs: 145.3,
        changePercent: 0.57,
        volume: 0,
        source: 'NSE_ALL_INDICES_LIVE',
        updatedAtMs: Date.now(),
      },
      BANKNIFTY: {
        key: 'BANKNIFTY',
        instrumentId: 'FYERS:INDEX:BANKNIFTY',
        symbol: 'BANKNIFTY',
        lastPrice: 63520.8,
        changeAbs: -88.2,
        changePercent: -0.14,
        volume: 0,
        source: 'NSE_ALL_INDICES_LIVE',
        updatedAtMs: Date.now(),
      },
      INDIAVIX: {
        key: 'INDIAVIX',
        instrumentId: 'FYERS:INDEX:INDIAVIX',
        symbol: 'INDIAVIX',
        lastPrice: 14.85,
        changeAbs: -0.42,
        changePercent: -2.75,
        volume: 0,
        source: 'NSE_ALL_INDICES_LIVE',
        updatedAtMs: Date.now(),
      },
      BTCUSDT: {
        key: 'BTCUSDT',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        lastPrice: 96842.5,
        changeAbs: 1850.25,
        changePercent: 1.95,
        volume: 24000,
        source: 'BINANCE_24HR_REST',
        updatedAtMs: Date.now(),
      },
      ETHUSDT: {
        key: 'ETHUSDT',
        instrumentId: 'BINANCE_SPOT:ETHUSDT',
        symbol: 'ETHUSDT',
        lastPrice: 3425.1,
        changeAbs: 65.4,
        changePercent: 1.95,
        volume: 145000,
        source: 'BINANCE_24HR_REST',
        updatedAtMs: Date.now(),
      },
      EURUSD: {
        key: 'EURUSD',
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        lastPrice: 1.08425,
        changeAbs: 0.00215,
        changePercent: 0.2,
        volume: 0,
        source: 'SWISSQUOTE_BBO_LIVE',
        updatedAtMs: Date.now(),
      },
    });

    render(<ScannerWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('scanner-banner-price-nifty50')).toHaveTextContent('₹25,712.45');
      expect(screen.getByTestId('scanner-banner-price-banknifty')).toHaveTextContent('₹63,520.80');
      expect(screen.getByTestId('scanner-banner-price-indiavix')).toHaveTextContent('14.85');
      expect(screen.getByTestId('scanner-banner-price-btcusd')).toHaveTextContent('$96,842.50');
      expect(screen.getByTestId('scanner-banner-price-ethusd')).toHaveTextContent('$3,425.10');
      expect(screen.getByTestId('scanner-banner-price-eurusd')).toHaveTextContent('1.08425');
    });

    // Clicking BTCUSD must open BINANCE_SPOT:BTCUSDT (NOT EXNESS:FOREX:BTCUSD) and switch exchange to BINANCE
    fireEvent.click(screen.getByTestId('scanner-banner-card-btcusd'));
    const st = useAppStore.getState();
    expect(st.activeWorkspace).toBe('chart');
    expect(st.selectedInstrumentId).toBe('BINANCE_SPOT:BTCUSDT');
    expect(st.selectedExchange).toBe('BINANCE');
  });

  it('openNseSpotChart emits FYERS:STOCK and FYERS:INDEX without colliding with derivative contracts', () => {
    openNseSpotChart('RELIANCE');
    expect(useAppStore.getState().selectedInstrumentId).toBe('FYERS:STOCK:RELIANCE');

    openNseSpotChart('TCS');
    expect(useAppStore.getState().selectedInstrumentId).toBe('FYERS:STOCK:TCS');

    openNseSpotChart('NIFTY', { isIndex: true });
    expect(useAppStore.getState().selectedInstrumentId).toBe('FYERS:INDEX:NIFTY50');
  });

  it('FoBanMwplPanel and ScannerLiveEventFeed survive undefined/NaN fields without crashing', async () => {
    vi.spyOn(backendClient, 'fetchFoBanMwpl').mockResolvedValue({
      viewFilter: 'ALL_WATCHLIST',
      sortBy: 'MWPL_PCT',
      banTradeDate: null,
      mwplDate: null,
      bannedSymbols: [],
      summary: {
        totalScripts: 1,
        bannedCount: 0,
        possibleEntrantCount: 0,
        nearBanExitCount: 0,
        oiSpurtsCount: 0,
        topSpurtSymbol: 'INFY',
        topSpurtPct: -4.2,
      },
      items: [
        {
          symbol: 'INFY',
          scripName: undefined as unknown as string,
          mwplLimit: 1000000,
          futEqOi: Number.NaN,
          mwplPct: Number.NaN,
          limitNextDay: '--',
          isBanned: false,
          nearBanExit: false,
          possibleEntrant: false,
          banStatus: 'SAFE',
          liveOiSpurtPct: undefined as unknown as null,
          liveOiChgLots: null,
          spotPrice: 1500,
        },
      ],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(
      <>
        <FoBanMwplPanel />
        <ScannerLiveEventFeed
          alerts={[
            {
              id: 'a-bad-ts',
              sourceEventId: 's1',
              sourceType: 'BIG_TRADE',
              scannerId: 'sc1',
              instrumentId: 'BINANCE_SPOT:BTCUSDT',
              provider: 'BINANCE',
              productType: 'SPOT',
              symbol: 'BTCUSDT',
              timestampMs: Number.NaN,
              ingestedAtMs: Date.now(),
              category: 'VOLUME',
              severity: 'INFO',
              title: 'Malformed Alert',
              message: 'Test guard',
              triggerPrice: Number.NaN,
              quoteNotional: Number.NaN,
              provenance: 'TEST',
              lifecycleState: 'DELIVERED',
              dataQualityState: 'HEALTHY',
              fingerprint: 'fp1',
              suppressionCount: 0,
              chartContext: {
                symbol: 'BTCUSDT',
                instrument_id: 'BINANCE_SPOT:BTCUSDT',
                timestamp_ms: Date.now(),
              },
            },
          ]}
          scanners={[]}
          onOpenChart={vi.fn()}
          onInspectEvent={vi.fn()}
          onInspectScanner={vi.fn()}
          onAcknowledgeAlert={vi.fn()}
          onDismissAlert={vi.fn()}
          onClearAll={vi.fn()}
        />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('fban-row-INFY')).toBeInTheDocument();
      expect(screen.getByText('INFY (-4.2%)')).toBeInTheDocument();
      expect(screen.getByText('Malformed Alert')).toBeInTheDocument();
    });
  });
});
