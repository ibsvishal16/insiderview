import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useAppStore } from '../store/useAppStore';
import {
  getOptionStrikeMeta,
  isIndianOptionSymbol,
  isOptionSymbolLike,
  parseOptionContract,
  recordOptionStrikeMeta,
} from '../services/trading/OptionPricingEngine';
import {
  getCategoryTabsForExchange,
  matchesInstrumentCategory,
  formatInstrumentFeedMeta,
  filterDiscoveryInstruments,
} from '../utils/instrument-discovery';
import type { Instrument } from '../types/market';
import { TopToolbar } from '../components/layout/TopToolbar';

const TEST_INSTRUMENTS: Instrument[] = [
  {
    id: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether Spot',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    productType: 'SPOT',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'BINANCE:FUTURES:ETHUSDT',
    symbol: 'ETHUSDT',
    displayName: 'Ethereum / Tether Futures',
    assetCategory: 'CRYPTO',
    baseCurrency: 'ETH',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    productType: 'FUTURES',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'CONNECTED',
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
    pipSize: 0.0001,
    pricePrecision: 5,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
  {
    id: 'EXNESS:STOCK:AAPL',
    symbol: 'AAPL',
    displayName: 'Apple Inc.',
    assetCategory: 'STOCK',
    baseCurrency: 'AAPL',
    quoteCurrency: 'USD',
    dataProvider: 'EXNESS_API',
    productType: 'STOCK',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
  {
    id: 'EXNESS:INDEX:US30',
    symbol: 'US30',
    displayName: 'Wall Street 30 Index',
    assetCategory: 'INDEX',
    baseCurrency: 'US30',
    quoteCurrency: 'USD',
    dataProvider: 'EXNESS_API',
    productType: 'INDEX',
    pipSize: 1,
    pricePrecision: 1,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
  {
    id: 'EXNESS:STOCK:NVDA',
    symbol: 'NVDA',
    displayName: 'NVIDIA Corporation',
    assetCategory: 'STOCK',
    baseCurrency: 'NVDA',
    quoteCurrency: 'USD',
    dataProvider: 'EXNESS_API',
    productType: 'STOCK',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
  {
    id: 'EXNESS:INDEX:DE30',
    symbol: 'DE30',
    displayName: 'Germany 30 Index (DAX)',
    assetCategory: 'INDEX',
    baseCurrency: 'DE30',
    quoteCurrency: 'EUR',
    dataProvider: 'EXNESS_API',
    productType: 'INDEX',
    pipSize: 0.1,
    pricePrecision: 1,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
  {
    id: 'EXNESS:FOREX:AUDCHF',
    symbol: 'AUDCHF',
    displayName: 'Australian Dollar / Swiss Franc',
    assetCategory: 'FOREX',
    baseCurrency: 'AUD',
    quoteCurrency: 'CHF',
    dataProvider: 'EXNESS_API',
    productType: 'FOREX',
    pipSize: 0.0001,
    pricePrecision: 5,
    isActive: true,
    feedStatus: 'OFFLINE_CATALOG',
  },
];

describe('Search Category Filter Requirements', () => {
  beforeEach(() => {
    useAppStore.setState({
      instruments: TEST_INSTRUMENTS,
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
      selectedExchange: 'BINANCE',
      categoryFilter: 'ALL',
      activeTimeframe: '15m',
      isHeaderSearchOpen: false,
    });
  });

  describe('Tab Definitions by Exchange', () => {
    it('under Binance, provides All, Spot, and Futures without Forex or Crypto boxes', () => {
      const tabs = getCategoryTabsForExchange('BINANCE');
      const tabIds = tabs.map((t) => t.id);
      expect(tabIds).toEqual(['ALL', 'SPOT', 'FUTURES']);
      expect(tabs.map((t) => t.label)).toEqual(['All', 'Spot', 'Futures']);

      // Forex and Crypto must be absent
      expect(tabIds).not.toContain('FOREX');
      expect(tabIds).not.toContain('CRYPTO');
    });

    it('under Exness, shows All, Forex without Stock or Index', () => {
      const tabs = getCategoryTabsForExchange('EXNESS_API');
      const tabIds = tabs.map((t) => t.id);
      expect(tabIds).toEqual(['ALL', 'FOREX']);
      expect(tabs.map((t) => t.label)).toEqual(['All', 'Forex']);

      // Spot, Futures, Stock, Index must be absent
      expect(tabIds).not.toContain('SPOT');
      expect(tabIds).not.toContain('FUTURES');
      expect(tabIds).not.toContain('STOCK');
      expect(tabIds).not.toContain('INDEX');
    });

    it('under All Feeds, shows all active market categories without unbacked Stock or Index', () => {
      const tabs = getCategoryTabsForExchange('ALL');
      const tabIds = tabs.map((t) => t.id);
      expect(tabIds).toEqual(['ALL', 'SPOT', 'FUTURES', 'FOREX', 'CRYPTO']);
      expect(tabIds).not.toContain('STOCK');
      expect(tabIds).not.toContain('INDEX');
    });
  });

  describe('Store Exchange Switching and Category Sanitization', () => {
    it('auto-resets categoryFilter to ALL when switching from FOREX to BINANCE', () => {
      useAppStore.setState({ selectedExchange: 'EXNESS_API', categoryFilter: 'FOREX' });
      expect(useAppStore.getState().categoryFilter).toBe('FOREX');

      useAppStore.getState().setSelectedExchange('BINANCE');
      expect(useAppStore.getState().selectedExchange).toBe('BINANCE');
      expect(useAppStore.getState().categoryFilter).toBe('ALL');
    });

    it('auto-resets categoryFilter to ALL when switching from SPOT to EXNESS_API', () => {
      useAppStore.setState({ selectedExchange: 'BINANCE', categoryFilter: 'SPOT' });
      expect(useAppStore.getState().categoryFilter).toBe('SPOT');

      useAppStore.getState().setSelectedExchange('EXNESS_API');
      expect(useAppStore.getState().selectedExchange).toBe('EXNESS_API');
      expect(useAppStore.getState().categoryFilter).toBe('ALL');
    });

    it('preserves ALL when switching between exchanges', () => {
      useAppStore.setState({ selectedExchange: 'BINANCE', categoryFilter: 'ALL' });
      useAppStore.getState().setSelectedExchange('EXNESS_API');
      expect(useAppStore.getState().categoryFilter).toBe('ALL');
    });
  });

  describe('Category Matching and Meta Classification', () => {
    it('matches STOCK and INDEX instruments accurately', () => {
      const stock = TEST_INSTRUMENTS.find((i) => i.symbol === 'AAPL')!;
      const index = TEST_INSTRUMENTS.find((i) => i.symbol === 'US30')!;
      const forex = TEST_INSTRUMENTS.find((i) => i.symbol === 'EURUSD')!;

      expect(matchesInstrumentCategory(stock, 'STOCK')).toBe(true);
      expect(matchesInstrumentCategory(stock, 'INDEX')).toBe(false);
      expect(matchesInstrumentCategory(index, 'INDEX')).toBe(true);
      expect(matchesInstrumentCategory(index, 'STOCK')).toBe(false);
      expect(matchesInstrumentCategory(forex, 'FOREX')).toBe(true);
    });

    it('formats feed meta badges correctly for stock and index', () => {
      const stock = TEST_INSTRUMENTS.find((i) => i.symbol === 'AAPL')!;
      const index = TEST_INSTRUMENTS.find((i) => i.symbol === 'US30')!;

      const stockMeta = formatInstrumentFeedMeta(stock);
      expect(stockMeta.product).toBe('Stock');
      expect(stockMeta.badgeText).toBe('Dukascopy Stock');
      expect(stockMeta.chipClass).toBe('stock');

      const indexMeta = formatInstrumentFeedMeta(index);
      expect(indexMeta.product).toBe('Index');
      expect(indexMeta.badgeText).toBe('Dukascopy Index');
      expect(indexMeta.chipClass).toBe('index');
    });

    it('filterDiscoveryInstruments isolates instruments under Exness and purges Stock and Index', () => {
      const forexRes = filterDiscoveryInstruments(TEST_INSTRUMENTS, {
        query: '',
        exchange: 'EXNESS_API',
        category: 'FOREX',
      });
      expect(forexRes.items.map((i) => i.symbol)).toEqual(['EURUSD', 'AUDCHF']);

      const stockRes = filterDiscoveryInstruments(TEST_INSTRUMENTS, {
        query: '',
        exchange: 'EXNESS_API',
        category: 'STOCK',
      });
      expect(stockRes.items).toEqual([]);

      const indexRes = filterDiscoveryInstruments(TEST_INSTRUMENTS, {
        query: '',
        exchange: 'EXNESS_API',
        category: 'INDEX',
      });
      expect(indexRes.items).toEqual([]);
    });
  });

  describe('TopToolbar Popover Rendering Integration', () => {
    it('renders All, Spot, and Futures when Binance is selected and hides Forex and Crypto', () => {
      render(<TopToolbar />);

      // Open symbol search dropdown
      fireEvent.click(screen.getByTestId('active-symbol-pill'));

      // Ensure Binance is selected
      fireEvent.click(screen.getByTestId('exchange-pill-binance'));

      // Expected tabs under Binance
      expect(screen.getByTestId('category-tab-all')).toBeInTheDocument();
      expect(screen.getByTestId('category-tab-spot')).toBeInTheDocument();
      expect(screen.getByTestId('category-tab-futures')).toBeInTheDocument();

      // Forex and Crypto must NOT exist in the DOM
      expect(screen.queryByTestId('category-tab-forex')).not.toBeInTheDocument();
      expect(screen.queryByTestId('category-tab-crypto')).not.toBeInTheDocument();

      // Clicking Futures filters to Binance Futures instruments
      fireEvent.click(screen.getByTestId('category-tab-futures'));
      expect(useAppStore.getState().categoryFilter).toBe('FUTURES');
      const futRes = filterDiscoveryInstruments(TEST_INSTRUMENTS, {
        query: '',
        exchange: 'BINANCE',
        category: 'FUTURES',
      });
      expect(futRes.items.length).toBeGreaterThan(0);
      expect(futRes.items.every((i) => i.productType === 'FUTURES' && i.dataProvider.startsWith('BINANCE'))).toBe(true);
    });

    it('renders All and Forex when Exness is selected and hides Stock and Index', () => {
      render(<TopToolbar />);

      // Open symbol search dropdown
      fireEvent.click(screen.getByTestId('active-symbol-pill'));

      // Select Exness
      fireEvent.click(screen.getByTestId('exchange-pill-exness_api'));

      // Expected tabs under Exness
      expect(screen.getByTestId('category-tab-all')).toBeInTheDocument();
      expect(screen.getByTestId('category-tab-forex')).toBeInTheDocument();

      // Spot, Futures, Crypto, Stock, Index must NOT exist under Exness
      expect(screen.queryByTestId('category-tab-stock')).not.toBeInTheDocument();
      expect(screen.queryByTestId('category-tab-index')).not.toBeInTheDocument();
      expect(screen.queryByTestId('category-tab-spot')).not.toBeInTheDocument();
      expect(screen.queryByTestId('category-tab-futures')).not.toBeInTheDocument();
      expect(screen.queryByTestId('category-tab-crypto')).not.toBeInTheDocument();
    });

    it('prioritizes FYERS NIFTY benchmarks and discovers full NSE equity symbols on search', () => {
      const fyersSample: Instrument[] = [
        {
          id: 'FYERS:STOCK:20MICRONS',
          symbol: '20MICRONS',
          displayName: '20 MICRONS LTD',
          assetCategory: 'STOCK',
          baseCurrency: '20MICRONS',
          quoteCurrency: 'INR',
          dataProvider: 'FYERS',
          productType: 'STOCK',
          pipSize: 0.01,
          pricePrecision: 2,
          isActive: true,
          feedStatus: 'OFFLINE_CATALOG',
        },
        {
          id: 'FYERS:STOCK:RELIANCE',
          symbol: 'RELIANCE',
          displayName: 'Reliance Industries Ltd',
          assetCategory: 'STOCK',
          baseCurrency: 'RELIANCE',
          quoteCurrency: 'INR',
          dataProvider: 'FYERS',
          productType: 'STOCK',
          pipSize: 0.05,
          pricePrecision: 2,
          isActive: true,
          feedStatus: 'OFFLINE_CATALOG',
        },
        {
          id: 'FYERS:INDEX:NIFTY50',
          symbol: 'NIFTY 50',
          displayName: 'Nifty 50 Index',
          assetCategory: 'INDEX',
          baseCurrency: 'NIFTY',
          quoteCurrency: 'INR',
          dataProvider: 'FYERS',
          productType: 'INDEX',
          pipSize: 0.05,
          pricePrecision: 2,
          isActive: true,
          feedStatus: 'OFFLINE_CATALOG',
        },
      ];

      const defaultFyers = filterDiscoveryInstruments(fyersSample, {
        query: '',
        exchange: 'FYERS',
        category: 'ALL',
      });
      expect(defaultFyers.items.map((i) => i.symbol)).toEqual(['NIFTY 50', 'RELIANCE', '20MICRONS']);

      const searchMicrons = filterDiscoveryInstruments(fyersSample, {
        query: 'microns',
        exchange: 'FYERS',
        category: 'STOCK',
      });
      expect(searchMicrons.items.map((i) => i.symbol)).toEqual(['20MICRONS']);
    });

    it('exposes Futures and Options tabs under FYERS, filters F&O contracts cleanly, and parses NSE option strikes', async () => {
      expect(getCategoryTabsForExchange('FYERS').map((t) => t.id)).toEqual([
        'ALL',
        'STOCK',
        'INDEX',
        'FUTURES',
        'OPTIONS',
      ]);

      const niftyFuture: Instrument = {
        id: 'FYERS:FUTURES:NIFTY26DECFUT',
        symbol: 'NIFTY26DECFUT',
        displayName: 'NIFTY 29 Dec 26 FUT',
        assetCategory: 'INDEX',
        baseCurrency: 'NIFTY',
        quoteCurrency: 'INR',
        dataProvider: 'FYERS',
        productType: 'FUTURES',
        providerSymbol: 'NSE:NIFTY26DECFUT',
        pipSize: 0.05,
        pricePrecision: 2,
        isActive: true,
        feedStatus: 'CONNECTED',
      };
      const relianceSpot: Instrument = {
        id: 'FYERS:STOCK:RELIANCE',
        symbol: 'RELIANCE',
        displayName: 'Reliance Industries Ltd',
        assetCategory: 'STOCK',
        baseCurrency: 'RELIANCE',
        quoteCurrency: 'INR',
        dataProvider: 'FYERS',
        productType: 'STOCK',
        pipSize: 0.05,
        pricePrecision: 2,
        isActive: true,
        feedStatus: 'CONNECTED',
      };
      const niftyOption: Instrument = {
        id: 'FYERS:OPTIONS:NIFTY26D0125700CE',
        symbol: 'NIFTY26D0125700CE',
        displayName: 'NIFTY 01 Dec 26 25700 CE',
        assetCategory: 'OPTIONS',
        baseCurrency: 'NIFTY',
        quoteCurrency: 'INR',
        dataProvider: 'FYERS',
        productType: 'OPTIONS',
        providerSymbol: 'NSE:NIFTY26D0125700CE',
        pipSize: 0.05,
        pricePrecision: 2,
        isActive: true,
        feedStatus: 'CONNECTED',
      };

      expect(matchesInstrumentCategory(niftyFuture, 'FUTURES')).toBe(true);
      expect(matchesInstrumentCategory(niftyFuture, 'INDEX')).toBe(false);
      expect(matchesInstrumentCategory(niftyFuture, 'STOCK')).toBe(false);
      expect(matchesInstrumentCategory(niftyFuture, 'CRYPTO')).toBe(false);
      expect(matchesInstrumentCategory(relianceSpot, 'STOCK')).toBe(true);
      expect(matchesInstrumentCategory(niftyOption, 'OPTIONS')).toBe(true);
      expect(formatInstrumentFeedMeta(niftyFuture).badgeText).toBe('FYERS Futures');
      expect(formatInstrumentFeedMeta(niftyOption).badgeText).toBe('FYERS Option');

      expect(isOptionSymbolLike('NIFTY26D0125700CE')).toBe(true);
      expect(isOptionSymbolLike('NIFTY26DECFUT')).toBe(false);
      expect(isIndianOptionSymbol('NSE:NIFTY26D0125700CE')).toBe(true);
      const parsedWeekly = parseOptionContract('NSE:NIFTY26D0125700CE');
      expect(parsedWeekly.underlying).toBe('NIFTY');
      expect(parsedWeekly.underlyingLookupSymbol).toBe('NIFTY 50');
      expect(parsedWeekly.strike).toBe(25700);
      expect(parsedWeekly.optionType).toBe('CALL');

      // NSE Option Chain strike quote bridges seamlessly onto FYERS Option symbol for live BS calibration
      recordOptionStrikeMeta('OPTIDXNIFTY01-12-2026CE25700.00', 12.83, 138.57);
      const bridgedMeta = getOptionStrikeMeta('NSE:NIFTY26D0125700CE');
      expect(bridgedMeta?.ltp).toBe(138.57);
      expect(bridgedMeta?.iv).toBe(12.83);

      const searchOptionsMock = vi.fn().mockResolvedValue({
        totalMatches: 1,
        count: 1,
        totalCatalog: 81705,
        instruments: [
          {
            ...niftyOption,
            underlying: 'NIFTY',
            underlyingSpotSymbol: 'NIFTY 50',
            strike: 25700,
            optionType: 'CALL',
            expiryMs: Date.UTC(2026, 11, 1, 10, 0, 0),
          },
        ],
      });

      const prevBridge = (window as any).insiderview;
      (window as any).insiderview = {
        ...(prevBridge || {}),
        fyers: {
          searchOptions: searchOptionsMock,
        },
      };

      try {
        useAppStore.setState({
          instruments: [...TEST_INSTRUMENTS, relianceSpot, niftyFuture],
          selectedExchange: 'FYERS',
          categoryFilter: 'ALL',
          isHeaderSearchOpen: true,
        });

        render(<TopToolbar />);

        expect(screen.getByTestId('category-tab-futures')).toBeInTheDocument();
        expect(screen.getByTestId('category-tab-options')).toBeInTheDocument();

        fireEvent.click(screen.getByTestId('category-tab-futures'));
        expect(screen.getByTestId('header-search-result-FYERS:FUTURES:NIFTY26DECFUT')).toBeInTheDocument();
        expect(screen.queryByTestId('header-search-result-FYERS:STOCK:RELIANCE')).toBeNull();

        fireEvent.click(screen.getByTestId('category-tab-options'));
        await waitFor(() => {
          expect(searchOptionsMock).toHaveBeenCalled();
          expect(
            screen.getByTestId('header-search-result-FYERS:OPTIONS:NIFTY26D0125700CE'),
          ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByTestId('header-search-result-FYERS:OPTIONS:NIFTY26D0125700CE'));
        expect(useAppStore.getState().selectedInstrumentId).toBe('FYERS:OPTIONS:NIFTY26D0125700CE');
        expect(useAppStore.getState().selectedSymbol).toBe('NIFTY26D0125700CE');
        expect(
          useAppStore.getState().instruments.some((i) => i.id === 'FYERS:OPTIONS:NIFTY26D0125700CE'),
        ).toBe(true);
      } finally {
        (window as any).insiderview = prevBridge;
      }
    });
  });
});
