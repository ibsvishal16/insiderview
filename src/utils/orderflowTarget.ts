export type OrderflowProviderFamily = 'BINANCE' | 'COINDCX' | 'FYERS' | 'EXNESS' | 'OTHER';

export function normalizeOrderflowProvider(
  rawProvider?: string | null,
  instrumentId?: string | null,
): OrderflowProviderFamily {
  const prov = (rawProvider || '').trim().toUpperCase();
  const id = (instrumentId || '').trim().toUpperCase();

  if (prov.startsWith('BINANCE') || id.startsWith('BINANCE')) return 'BINANCE';
  if (prov.startsWith('COINDCX') || id.startsWith('COINDCX')) return 'COINDCX';
  if (prov.startsWith('FYERS') || id.startsWith('FYERS:') || id.startsWith('NSE:') || id.startsWith('BSE:')) {
    return 'FYERS';
  }
  if (prov.startsWith('EXNESS') || id.startsWith('EXNESS')) return 'EXNESS';
  return 'OTHER';
}

export function inferOrderflowProductFamily(
  productType?: string | null,
  instrumentId?: string | null,
  rawProvider?: string | null,
): string | null {
  const prod = (productType || '').trim().toUpperCase();
  const id = (instrumentId || '').trim().toUpperCase();
  const prov = (rawProvider || '').trim().toUpperCase();

  if (prod === 'INDEX' || id.includes(':INDEX:') || id.endsWith('-INDEX')) return 'INDEX';
  if (prod === 'OPTIONS' || prod === 'OPT' || id.includes(':OPTIONS:') || id.includes(':OPT:')) return 'OPTIONS';
  if (prod === 'STOCK' || prod === 'EQUITY' || id.includes(':STOCK:') || id.includes(':EQ:')) return 'STOCK';
  if (
    prod === 'FUTURES' ||
    prod === 'FUT' ||
    prod === 'PERPETUAL' ||
    prov.includes('FUTURES') ||
    id.includes('_FUTURES:') ||
    id.includes(':FUTURES:') ||
    id.includes(':FUT:')
  ) {
    return 'FUTURES';
  }
  if (prod === 'SPOT' || prov.includes('SPOT') || id.includes('_SPOT:') || id.includes(':SPOT:')) {
    return 'SPOT';
  }
  return null;
}

function extractSymbolToken(instrumentId?: string | null, symbol?: string | null): string {
  const sym = (symbol || '').trim().toUpperCase();
  if (sym && !sym.includes(':')) return sym;
  const raw = (instrumentId || sym || '').trim().toUpperCase();
  if (!raw) return '';
  return raw.includes(':') ? raw.split(':').pop() || raw : raw;
}

/**
 * Matches a live orderbook/trade event payload against the active panel target
 * while preventing cross-exchange (Binance vs CoinDCX) and cross-segment
 * (Spot vs Futures) event leakage on shared tickers like BTCUSDT.
 */
export function matchesOrderflowTarget(
  payload: {
    instrumentId?: string | null;
    symbol?: string | null;
    provider?: string | null;
    productType?: string | null;
  },
  target: {
    instrumentId: string;
    symbol: string;
    provider: OrderflowProviderFamily;
    productType?: string | null;
  },
): boolean {
  const targetIdUpper = target.instrumentId.trim().toUpperCase();
  const payloadIdUpper = (payload.instrumentId || '').trim().toUpperCase();

  // 1. Direct normalized instrument ID match
  if (payloadIdUpper && payloadIdUpper === targetIdUpper) {
    return true;
  }

  const payloadProvider = normalizeOrderflowProvider(payload.provider, payload.instrumentId);
  const targetProvider = target.provider;

  // Reject immediately if payload explicitly belongs to a different exchange
  if (payloadProvider !== 'OTHER' && targetProvider !== 'OTHER' && payloadProvider !== targetProvider) {
    return false;
  }

  const payloadSymbol = extractSymbolToken(payload.instrumentId, payload.symbol);
  const targetSymbol = extractSymbolToken(target.instrumentId, target.symbol);
  if (!payloadSymbol || !targetSymbol || payloadSymbol !== targetSymbol) {
    return false;
  }

  // Reject cross-segment leakage (e.g. BINANCE_SPOT:BTCUSDT vs BINANCE_FUTURES:BTCUSDT)
  const payloadProduct = inferOrderflowProductFamily(
    payload.productType,
    payload.instrumentId,
    payload.provider,
  );
  const targetProduct = inferOrderflowProductFamily(
    target.productType,
    target.instrumentId,
    target.provider,
  );
  if (payloadProduct && targetProduct && payloadProduct !== targetProduct) {
    return false;
  }

  return true;
}

export function getProviderBadgeStyle(provider: OrderflowProviderFamily): {
  background: string;
  color: string;
} {
  if (provider === 'BINANCE') {
    return { background: 'rgba(243, 186, 47, 0.15)', color: '#F3BA2F' };
  }
  if (provider === 'COINDCX') {
    return { background: 'rgba(56, 189, 248, 0.16)', color: '#38BDF8' };
  }
  if (provider === 'FYERS') {
    return { background: 'rgba(16, 185, 129, 0.15)', color: '#10B981' };
  }
  return { background: 'rgba(41, 98, 255, 0.15)', color: '#2962FF' };
}

/**
 * Returns true if the instrument is an OTC Forex / Spot Metal / Energy CFD feed
 * (Exness / Swissquote / Dukascopy) without centralized exchange trade tape.
 */
export function isForexInstrument(
  instrument: { assetCategory?: string | null; productType?: string | null; dataProvider?: string | null; id?: string | null } | null | undefined,
  instrumentId?: string | null,
): boolean {
  const category = String(instrument?.assetCategory || '').trim().toUpperCase();
  const product = String(instrument?.productType || '').trim().toUpperCase();
  const provider = String(instrument?.dataProvider || '').trim().toUpperCase();
  if (
    category === 'FOREX' ||
    product === 'FOREX' ||
    provider === 'EXNESS_API' ||
    provider === 'SWISSQUOTE' ||
    provider === 'DUKASCOPY'
  ) {
    return true;
  }
  if (
    category === 'CRYPTO' ||
    category === 'STOCK' ||
    category === 'INDEX' ||
    category === 'OPTIONS' ||
    product === 'SPOT' ||
    product === 'FUTURES' ||
    product === 'STOCK' ||
    product === 'INDEX' ||
    product === 'OPTIONS'
  ) {
    return false;
  }
  const instKey = String(instrumentId || instrument?.id || '').trim().toUpperCase();
  return (
    instKey.startsWith('EXNESS:') ||
    instKey.startsWith('EXNESS_API:') ||
    instKey.startsWith('SWISSQUOTE:') ||
    instKey.startsWith('DUKASCOPY:')
  );
}
