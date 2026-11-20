import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useAppStore } from '../store/useAppStore';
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
    id: 'COINDCX:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether Spot',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'COINDCX',
    productType: 'SPOT',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'CONNECTED',
  },
  {
    id: 'COINDCX:FUTURES:ETHUSDT',
    symbol: 'ETHUSDT',
    displayName: 'Ethereum / Tether Futures',
    assetCategory: 'CRYPTO',
    baseCurrency: 'ETH',
    quoteCurrency: 'USDT',
    dataProvider: 'COINDCX',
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
      selectedInstrumentId: 'COINDCX:SPOT:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
      selectedExchange: 'COINDCX',
      categoryFilter: 'ALL',
      activeTimeframe: '15m',
      isHeaderSearchOpen: false,
    });
  });

  describe('Tab Definitions by Exchange', () => {
    it('under CoinDCX, removes Forex and Crypto boxes and provides All, Spot, Futures', () => {
      const tabs = getCategoryTabsForExchange('COINDCX');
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
    it('auto-resets categoryFilter to ALL when switching from FOREX to COINDCX', () => {
      useAppStore.setState({ selectedExchange: 'EXNESS_API', categoryFilter: 'FOREX' });
      expect(useAppStore.getState().categoryFilter).toBe('FOREX');

      useAppStore.getState().setSelectedExchange('COINDCX');
      expect(useAppStore.getState().selectedExchange).toBe('COINDCX');
      expect(useAppStore.getState().categoryFilter).toBe('ALL');
    });

    it('auto-resets categoryFilter to ALL when switching from SPOT to EXNESS_API', () => {
      useAppStore.setState({ selectedExchange: 'COINDCX', categoryFilter: 'SPOT' });
      expect(useAppStore.getState().categoryFilter).toBe('SPOT');

      useAppStore.getState().setSelectedExchange('EXNESS_API');
      expect(useAppStore.getState().selectedExchange).toBe('EXNESS_API');
      expect(useAppStore.getState().categoryFilter).toBe('ALL');
    });

    it('preserves ALL when switching between exchanges', () => {
      useAppStore.setState({ selectedExchange: 'COINDCX', categoryFilter: 'ALL' });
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
      expect(stockMeta.badgeText).toBe('Exness Stock');
      expect(stockMeta.chipClass).toBe('stock');

      const indexMeta = formatInstrumentFeedMeta(index);
      expect(indexMeta.product).toBe('Index');
      expect(indexMeta.badgeText).toBe('Exness Index');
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
    it('renders only All, Spot, Futures when CoinDCX is selected and hides Forex and Crypto', () => {
      render(<TopToolbar />);

      // Open symbol search dropdown
      fireEvent.click(screen.getByTestId('active-symbol-pill'));

      // Ensure CoinDCX is selected
      fireEvent.click(screen.getByTestId('exchange-pill-coindcx'));

      // Expected tabs under CoinDCX
      expect(screen.getByTestId('category-tab-all')).toBeInTheDocument();
      expect(screen.getByTestId('category-tab-spot')).toBeInTheDocument();
      expect(screen.getByTestId('category-tab-futures')).toBeInTheDocument();

      // Forex and Crypto must NOT exist in the DOM
      expect(screen.queryByTestId('category-tab-forex')).not.toBeInTheDocument();
      expect(screen.queryByTestId('category-tab-crypto')).not.toBeInTheDocument();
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
  });
});
