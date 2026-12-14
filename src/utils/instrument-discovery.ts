import type {
  CategoryFilter,
  ExchangeFilter,
  Instrument,
} from '../types/market';
import { resolveStatusBarFeedLabel } from './liveDataSource';

export const EXCHANGE_PILLS: ReadonlyArray<{ id: ExchangeFilter; label: string }> = [
  { id: 'ALL', label: 'All Feeds' },
  { id: 'FYERS', label: 'FYERS (NSE & BSE)' },
  { id: 'BINANCE', label: 'Binance' },
  { id: 'COINDCX', label: 'CoinDCX' },
  { id: 'EXNESS_API', label: 'Swissquote · Dukascopy' },
];

export const FYERS_CATEGORY_TABS: ReadonlyArray<{ id: CategoryFilter; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'STOCK', label: 'Stocks' },
  { id: 'INDEX', label: 'Indices' },
  { id: 'FUTURES', label: 'Futures' },
  { id: 'OPTIONS', label: 'Options' },
];

export const BINANCE_CATEGORY_TABS: ReadonlyArray<{ id: CategoryFilter; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'SPOT', label: 'Spot' },
];

export const COINDCX_CATEGORY_TABS: ReadonlyArray<{ id: CategoryFilter; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'SPOT', label: 'Spot' },
  { id: 'FUTURES', label: 'Futures' },
];

export const EXNESS_CATEGORY_TABS: ReadonlyArray<{ id: CategoryFilter; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'FOREX', label: 'Forex' },
];

export const ALL_FEEDS_CATEGORY_TABS: ReadonlyArray<{ id: CategoryFilter; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'SPOT', label: 'Spot' },
  { id: 'FUTURES', label: 'Futures' },
  { id: 'FOREX', label: 'Forex' },
  { id: 'CRYPTO', label: 'Crypto' },
];

export function getCategoryTabsForExchange(
  exchange: ExchangeFilter,
): ReadonlyArray<{ id: CategoryFilter; label: string }> {
  switch (exchange) {
    case 'FYERS':
      return FYERS_CATEGORY_TABS;
    case 'BINANCE':
      return BINANCE_CATEGORY_TABS;
    case 'COINDCX':
      return COINDCX_CATEGORY_TABS;
    case 'EXNESS_API':
      return EXNESS_CATEGORY_TABS;
    case 'ALL':
    default:
      return ALL_FEEDS_CATEGORY_TABS;
  }
}

export const CATEGORY_TABS: ReadonlyArray<{ id: CategoryFilter; label: string }> =
  ALL_FEEDS_CATEGORY_TABS;

export interface InstrumentFeedMeta {
  provider: string;
  product: string;
  badgeText: string;
  chipClass: 'spot' | 'futures' | 'forex' | 'stock' | 'index' | 'options';
  isLiveSupported: boolean;
}

/**
 * Normalizes provider and market classification labels for header search,
 * header badges, and user watchlist rows.
 */
export function formatInstrumentFeedMeta(
  inst: Instrument | undefined,
): InstrumentFeedMeta {
  if (!inst) {
    return {
      provider: 'Binance',
      product: 'Spot',
      badgeText: 'Binance Spot',
      chipClass: 'spot',
      isLiveSupported: true,
    };
  }
  if (inst.dataProvider === 'FYERS') {
    const prod = (inst.productType as string) || '';
    const cat = (inst.assetCategory as string) || '';
    if (prod === 'OPTIONS' || cat === 'OPTIONS') {
      return {
        provider: 'FYERS',
        product: 'Option',
        badgeText: 'FYERS Option',
        chipClass: 'options',
        isLiveSupported: true,
      };
    }
    if (prod === 'FUTURES') {
      return {
        provider: 'FYERS',
        product: 'Futures',
        badgeText: 'FYERS Futures',
        chipClass: 'futures',
        isLiveSupported: true,
      };
    }
    const isIndex = cat === 'INDEX' || prod === 'INDEX';
    return {
      provider: 'FYERS',
      product: isIndex ? 'Index' : 'Stock',
      badgeText: isIndex ? 'FYERS Index' : 'FYERS Stock',
      chipClass: isIndex ? 'index' : 'stock',
      isLiveSupported: true,
    };
  }
  if (inst.assetCategory === 'STOCK' || (inst.productType as string) === 'STOCK') {
    const provider =
      inst.dataProvider === 'EXNESS_API' || inst.dataProvider === 'EXNESS'
        ? 'Dukascopy'
        : inst.dataProvider || 'Dukascopy';
    return {
      provider,
      product: 'Stock',
      badgeText: `${provider} Stock`,
      chipClass: 'stock',
      isLiveSupported: false,
    };
  }
  if (inst.assetCategory === 'INDEX' || (inst.productType as string) === 'INDEX') {
    const provider =
      inst.dataProvider === 'EXNESS_API' || inst.dataProvider === 'EXNESS'
        ? 'Dukascopy'
        : inst.dataProvider || 'Dukascopy';
    return {
      provider,
      product: 'Index',
      badgeText: `${provider} Index`,
      chipClass: 'index',
      isLiveSupported: false,
    };
  }
  if (
    inst.dataProvider === 'EXNESS_API' ||
    inst.dataProvider === 'EXNESS' ||
    inst.productType === 'FOREX' ||
    inst.assetCategory === 'FOREX'
  ) {
    const liveFeedLabel = resolveStatusBarFeedLabel({
      dataProvider: 'EXNESS_API',
      symbol: inst.symbol,
    });
    return {
      provider: liveFeedLabel,
      product: 'Forex',
      badgeText: liveFeedLabel,
      chipClass: 'forex',
      isLiveSupported: true,
    };
  }
  if (inst.dataProvider?.toUpperCase().startsWith('COINDCX')) {
    const isFut = inst.productType === 'FUTURES' || inst.dataProvider.toUpperCase() === 'COINDCX_FUTURES';
    return {
      provider: 'CoinDCX',
      product: isFut ? 'Futures' : 'Spot',
      badgeText: isFut ? 'CoinDCX Futures' : 'CoinDCX Spot',
      chipClass: isFut ? 'futures' : 'spot',
      isLiveSupported: true,
    };
  }
  if (inst.dataProvider?.toUpperCase().startsWith('BINANCE')) {
    const isFut = inst.productType === 'FUTURES' || inst.dataProvider.toUpperCase() === 'BINANCE_FUTURES';
    return {
      provider: 'Binance',
      product: isFut ? 'Futures' : 'Spot',
      badgeText: isFut ? 'Binance Futures' : 'Binance Spot',
      chipClass: isFut ? 'futures' : 'spot',
      isLiveSupported: true,
    };
  }
  if (inst.dataProvider === 'DERIBIT' && inst.productType === 'FUTURES') {
    return {
      provider: 'Deribit',
      product: 'Futures',
      badgeText: 'Deribit Futures',
      chipClass: 'futures',
      isLiveSupported: true,
    };
  }
  if (inst.productType === 'FUTURES') {
    const provLabel = inst.dataProvider || 'Binance';
    return {
      provider: provLabel,
      product: 'Futures',
      badgeText: `${provLabel} Futures`,
      chipClass: 'futures',
      isLiveSupported: inst.dataProvider === 'BINANCE' || inst.dataProvider === 'DERIBIT',
    };
  }
  const provLabel = inst.dataProvider || 'Binance';
  return {
    provider: provLabel,
    product: 'Spot',
    badgeText: `${provLabel} Spot`,
    chipClass: 'spot',
    isLiveSupported: inst.dataProvider === 'BINANCE',
  };
}

export function matchesInstrumentCategory(
  inst: Instrument,
  categoryFilter: CategoryFilter,
): boolean {
  if (categoryFilter === 'ALL') return true;
  if (categoryFilter === 'SPOT') {
    return inst.productType === 'SPOT';
  }
  if (categoryFilter === 'FUTURES') {
    return inst.productType === 'FUTURES';
  }
  if (categoryFilter === 'OPTIONS') {
    return (
      inst.assetCategory === 'OPTIONS' ||
      (inst.productType as string) === 'OPTIONS'
    );
  }
  if (categoryFilter === 'CRYPTO') {
    return (
      inst.assetCategory === 'CRYPTO' ||
      (inst.dataProvider !== 'FYERS' &&
        (inst.productType === 'SPOT' || inst.productType === 'FUTURES'))
    );
  }
  const isDerivative =
    inst.productType === 'FUTURES' ||
    (inst.productType as string) === 'OPTIONS' ||
    inst.assetCategory === 'OPTIONS';
  if (categoryFilter === 'US_STOCKS') {
    return (
      !isDerivative &&
      inst.quoteCurrency === 'USD' &&
      (inst.assetCategory === 'STOCK' || (inst.productType as string) === 'STOCK')
    );
  }
  if (categoryFilter === 'NSE_STOCKS') {
    return (
      !isDerivative &&
      inst.quoteCurrency !== 'USD' &&
      (inst.assetCategory === 'STOCK' || (inst.productType as string) === 'STOCK')
    );
  }
  if (categoryFilter === 'STOCK') {
    return (
      !isDerivative &&
      (inst.assetCategory === 'STOCK' ||
        (inst.productType as string) === 'STOCK')
    );
  }
  if (categoryFilter === 'INDEX') {
    return (
      !isDerivative &&
      (inst.assetCategory === 'INDEX' ||
        (inst.productType as string) === 'INDEX')
    );
  }
  return inst.assetCategory === categoryFilter || (inst.productType as string) === categoryFilter;
}

export function matchesInstrumentExchange(
  inst: Instrument,
  exchangeFilter: ExchangeFilter,
): boolean {
  if (exchangeFilter === 'ALL') return true;
  const prov = (inst.dataProvider || '').toUpperCase();
  if (exchangeFilter === 'EXNESS_API') {
    return prov === 'EXNESS_API' || prov === 'EXNESS';
  }
  if (exchangeFilter === 'BINANCE') {
    return prov === 'BINANCE' || prov.startsWith('BINANCE_');
  }
  if (exchangeFilter === 'COINDCX') {
    return prov === 'COINDCX' || prov.startsWith('COINDCX_');
  }
  return prov === exchangeFilter;
}

/**
 * Preferred default display order for FYERS NSE & BSE discovery when query is empty,
 * so major indices and liquid blue-chips appear first alongside all 3,700+ NSE stocks.
 */
const FYERS_PRIORITY_SYMBOLS: Readonly<Record<string, number>> = {
  'NIFTY 50': 0,
  BANKNIFTY: 1,
  FINNIFTY: 2,
  MIDCPNIFTY: 3,
  SENSEX: 4,
  BANKEX: 5,
  INDIAVIX: 6,
  'NIFTY 100': 7,
  'NIFTY 200': 8,
  'NIFTY 500': 9,
  RELIANCE: 10,
  TCS: 11,
  HDFCBANK: 12,
  ICICIBANK: 13,
  INFY: 14,
  SBIN: 15,
  BHARTIARTL: 16,
  ITC: 17,
  MARUTI: 18,
  BAJFINANCE: 19,
  LT: 20,
  TMPV: 21,
  ETERNAL: 22,
};

/**
 * Exact 32-script display order for Exness discovery when query is empty.
 */
const EXNESS_PRIORITY_SYMBOLS: Readonly<Record<string, number>> = {
  BTCUSD: 0,
  ETHUSD: 1,
  XAUUSD: 2,
  XAGUSD: 3,
  USOIL: 4,
  EURUSD: 5,
  GBPUSD: 6,
  NZDUSD: 7,
  AUDUSD: 8,
  EURGBP: 9,
  EURAUD: 10,
  GBPAUD: 11,
  USDCAD: 12,
  NZDCAD: 13,
  GBPCAD: 14,
  EURCAD: 15,
  AUDCAD: 16,
  EURJPY: 17,
  NZDJPY: 18,
  GBPJPY: 19,
  USDJPY: 20,
  CADJPY: 21,
  CHFJPY: 22,
  AUDJPY: 23,
  USDCHF: 24,
  EURCHF: 25,
  CADCHF: 26,
  GBPCHF: 27,
  AUDCHF: 28,
  NZDCHF: 29,
  GBPNZD: 30,
  EURNZD: 31,
  AUDNZD: 32,
};

/**
 * Filters and ranks the instrument catalog by provider, market type, and query.
 */
export function filterDiscoveryInstruments(
  instruments: readonly Instrument[],
  options: {
    query: string;
    exchange: ExchangeFilter;
    category: CategoryFilter;
    limit?: number;
  },
): { totalMatches: number; items: Instrument[] } {
  const q = options.query.trim().toLowerCase();
  const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const filtered = instruments.filter((inst) => {
    // Exclude removed Delta Exchange entries while keeping Binance, CoinDCX, FYERS, and Exness active
    const provUpper = (inst.dataProvider || '').toUpperCase();
    const idUpper = (inst.id || '').toUpperCase();
    if (
      provUpper === 'DELTA' ||
      provUpper === 'DELTA_INDIA' ||
      idUpper.startsWith('DELTA:') ||
      idUpper.startsWith('DELTA_INDIA:')
    ) {
      return false;
    }
    // Purge unbacked Stock and Index instruments unless from FYERS provider
    if (
      (inst.assetCategory === 'STOCK' ||
        inst.assetCategory === 'INDEX' ||
        (inst.productType as string) === 'STOCK' ||
        (inst.productType as string) === 'INDEX') &&
      inst.dataProvider !== 'FYERS'
    ) {
      return false;
    }
    if (!matchesInstrumentCategory(inst, options.category)) return false;
    if (!matchesInstrumentExchange(inst, options.exchange)) return false;
    if (!qTokens.length) return true;
    const feedMeta = formatInstrumentFeedMeta(inst);
    const haystack = `${inst.symbol} ${inst.displayName} ${inst.dataProvider} ${inst.productType || ''} ${feedMeta.provider} ${feedMeta.badgeText} ${inst.providerSymbol || ''}`.toLowerCase();
    return qTokens.every((tok) => haystack.includes(tok));
  });

  if (q) {
    const providerRank: Record<string, number> = {
      FYERS: 0,
      BINANCE: 1,
      BINANCE_SPOT: 1,
      BINANCE_FUTURES: 1,
      COINDCX: 2,
      COINDCX_SPOT: 2,
      COINDCX_FUTURES: 2,
      EXNESS_API: 3,
    };
    filtered.sort((a, b) => {
      const aSym = a.symbol.toLowerCase();
      const bSym = b.symbol.toLowerCase();
      const aExact = aSym === q ? 0 : aSym.startsWith(q) ? 1 : 2;
      const bExact = bSym === q ? 0 : bSym.startsWith(q) ? 1 : 2;
      if (aExact !== bExact) return aExact - bExact;
      if (aSym === bSym) {
        const ra = providerRank[a.dataProvider] ?? 9;
        const rb = providerRank[b.dataProvider] ?? 9;
        if (ra !== rb) return ra - rb;
      }
      return aSym.localeCompare(bSym);
    });
  } else if (options.exchange === 'FYERS') {
    filtered.sort((a, b) => {
      const aSym = a.symbol.toUpperCase();
      const bSym = b.symbol.toUpperCase();
      const aBase = (a.baseCurrency || '').toUpperCase();
      const bBase = (b.baseCurrency || '').toUpperCase();
      const ap =
        FYERS_PRIORITY_SYMBOLS[aSym] ??
        (aBase === 'NIFTY' ? 0.5 : FYERS_PRIORITY_SYMBOLS[aBase] !== undefined ? FYERS_PRIORITY_SYMBOLS[aBase] + 0.5 : undefined);
      const bp =
        FYERS_PRIORITY_SYMBOLS[bSym] ??
        (bBase === 'NIFTY' ? 0.5 : FYERS_PRIORITY_SYMBOLS[bBase] !== undefined ? FYERS_PRIORITY_SYMBOLS[bBase] + 0.5 : undefined);
      if (ap !== undefined || bp !== undefined) {
        if (ap !== undefined && bp !== undefined) return ap - bp;
        return ap !== undefined ? -1 : 1;
      }
      const aIdx = a.assetCategory === 'INDEX' ? 0 : 1;
      const bIdx = b.assetCategory === 'INDEX' ? 0 : 1;
      if (aIdx !== bIdx) return aIdx - bIdx;
      return aSym.localeCompare(bSym);
    });
  } else if (options.exchange === 'EXNESS_API' || options.category === 'FOREX') {
    filtered.sort((a, b) => {
      const aSym = a.symbol.toUpperCase();
      const bSym = b.symbol.toUpperCase();
      const ap = EXNESS_PRIORITY_SYMBOLS[aSym];
      const bp = EXNESS_PRIORITY_SYMBOLS[bSym];
      if (ap !== undefined || bp !== undefined) {
        if (ap !== undefined && bp !== undefined) return ap - bp;
        return ap !== undefined ? -1 : 1;
      }
      return aSym.localeCompare(bSym);
    });
  }

  const limit = options.limit !== undefined ? options.limit : 80;
  return {
    totalMatches: filtered.length,
    items: limit > 0 ? filtered.slice(0, limit) : filtered,
  };
}

export interface SymbolAvatarMeta {
  text: string;
  bg: string;
}

export function getSymbolAvatar(inst: Instrument): SymbolAvatarMeta {
  const sym = (inst.symbol || '').toUpperCase();
  const base = (inst.baseCurrency || sym.slice(0, 3)).toUpperCase();

  if (sym.startsWith('XAU') || base === 'XAU') return { text: 'AU', bg: '#d97706' };
  if (sym.startsWith('XAG') || base === 'XAG') return { text: 'AG', bg: '#64748b' };
  if (sym.includes('OIL') || base === 'CL' || sym === 'USOIL') return { text: 'CL', bg: '#ea580c' };
  if (base.startsWith('EUR')) return { text: 'EU', bg: '#059669' };
  if (base.startsWith('GBP')) return { text: 'GB', bg: '#0d9488' };
  if (base.startsWith('USD')) return { text: 'US', bg: '#0284c7' };
  if (base.startsWith('AUD')) return { text: 'AU', bg: '#059669' };
  if (base.startsWith('NZD')) return { text: 'NZ', bg: '#0d9488' };
  if (base.startsWith('CAD')) return { text: 'CA', bg: '#0284c7' };
  if (base.startsWith('CHF')) return { text: 'CH', bg: '#6366f1' };
  if (base.startsWith('JPY')) return { text: 'JP', bg: '#8b5cf6' };
  if (base.startsWith('BTC')) return { text: 'BT', bg: '#f59e0b' };
  if (base.startsWith('ETH')) return { text: 'ET', bg: '#6366f1' };
  if (base.startsWith('SOL')) return { text: 'SO', bg: '#8b5cf6' };
  if (base.startsWith('XRP')) return { text: 'XP', bg: '#0284c7' };
  if (base.startsWith('BNB')) return { text: 'BN', bg: '#eab308' };

  const rawText = (base.length >= 2 ? base.slice(0, 2) : sym.slice(0, 2)).toUpperCase();
  const text = rawText || 'ST';
  const colors = ['#059669', '#0d9488', '#0284c7', '#6366f1', '#8b5cf6', '#d97706', '#ea580c'];
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash << 5) - hash + text.charCodeAt(i);
  const bg = colors[Math.abs(hash) % colors.length];
  return { text, bg };
}
