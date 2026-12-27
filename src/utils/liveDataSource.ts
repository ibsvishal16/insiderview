/**
 * Resolves the truthful upstream live market data source display name for chart UI surfaces
 * (OHLC header, status bar, footprint badge) so internal routing aliases like `EXNESS_API`
 * never leak onto the chart and users always see where live data actually originates.
 */

const BINANCE_SPOT_CRYPTO_CFDS = new Set(['BTCUSD', 'ETHUSD']);
const DUKASCOPY_ONLY_COMMODITIES = new Set(['USOIL']);
const METALS_SYMBOLS = new Set(['XAUUSD', 'XAGUSD', 'XPTUSD', 'XPDUSD']);
const COMMODITY_SYMBOLS = new Set(['USOIL', 'UKOIL', 'WTI', 'BRENT', 'NGAS', 'XTIUSD', 'XBRUSD']);
const CRYPTO_USD_CFDS = new Set(['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD', 'BNBUSD', 'DOGEUSD', 'ADAUSD', 'LTCUSD']);

function normalizeSym(symbol?: string | null): string {
  return String(symbol ?? '').trim().toUpperCase();
}

/**
 * Resolves the truthful market-type badge (`CRYPTO`, `METALS`, `COMMODITY`, `FOREX`,
 * `FUT`, `PERP`, `OPT`, `INDEX`, `STOCK`) for OHLC headers so crypto CFDs like
 * `EXNESS:FOREX:BTCUSD` (`BINANCE_SPOT`) or metals (`XAUUSD`) never mislabel as `FOREX`.
 */
export function resolveChartMarketTypeLabel(params: {
  symbol?: string | null;
  productType?: string | null;
  assetCategory?: string | null;
  provider?: string | null;
}): string {
  const prod = String(params.productType ?? '').trim().toUpperCase();
  const cat = String(params.assetCategory ?? '').trim().toUpperCase();
  const sym = normalizeSym(params.symbol);
  const prov = String(params.provider ?? '').trim().toUpperCase();

  if (prod === 'PERP' || prod === 'PERPETUAL') return 'PERP';
  if (prod === 'FUT' || prod === 'FUTURES') return 'FUT';
  if (prod === 'OPT' || prod === 'OPTIONS') return 'OPT';

  // Truthful symbol/provider overrides when catalog groups crypto/metals/oil under EXNESS:FOREX:*
  if (
    CRYPTO_USD_CFDS.has(sym) ||
    sym.endsWith('USDT') ||
    sym.endsWith('USDC') ||
    sym.endsWith('FDUSD') ||
    prov.startsWith('BINANCE') ||
    prov.startsWith('COINDCX') ||
    prov.startsWith('DELTA') ||
    prov.startsWith('DERIBIT')
  ) {
    return 'CRYPTO';
  }
  if (METALS_SYMBOLS.has(sym)) {
    return 'METALS';
  }
  if (COMMODITY_SYMBOLS.has(sym)) {
    return 'COMMODITY';
  }

  if (
    cat === 'FOREX' ||
    cat === 'METALS' ||
    cat === 'CRYPTO' ||
    cat === 'INDEX' ||
    cat === 'EQUITY' ||
    cat === 'STOCK'
  ) {
    return cat;
  }
  if (prod) return prod;
  return '';
}

function isLegacyExnessProvider(provider?: string | null): boolean {
  const norm = String(provider ?? '').trim().toUpperCase();
  return norm === 'EXNESS_API' || norm === 'EXNESS';
}

/**
 * Compact uppercase label for the chart OHLC header subtitle (e.g. `BINANCE_SPOT`,
 * `SWISSQUOTE · DUKASCOPY`, `DUKASCOPY`). Leaves non-Exness providers untouched.
 */
export function resolveChartDataSourceLabel(params: {
  provider?: string | null;
  symbol?: string | null;
  candleSource?: string | null;
}): string {
  const rawProvider = String(params.provider ?? '').trim();
  if (!isLegacyExnessProvider(rawProvider)) {
    return rawProvider;
  }

  const sym = normalizeSym(params.symbol);
  const src = String(params.candleSource ?? '').trim().toLowerCase();

  if (src.includes('binance')) {
    return 'BINANCE_SPOT';
  }
  if (src.includes('swissquote')) {
    return 'SWISSQUOTE';
  }
  if (src.includes('dukascopy')) {
    return DUKASCOPY_ONLY_COMMODITIES.has(sym) ? 'DUKASCOPY' : 'SWISSQUOTE · DUKASCOPY';
  }
  if (src.includes('gateway')) {
    return 'LIVE_REST';
  }

  if (BINANCE_SPOT_CRYPTO_CFDS.has(sym)) {
    return 'BINANCE_SPOT';
  }
  if (DUKASCOPY_ONLY_COMMODITIES.has(sym)) {
    return 'DUKASCOPY';
  }
  return 'SWISSQUOTE · DUKASCOPY';
}

/**
 * Human-readable feed label for the bottom StatusBar live indicator.
 */
export function resolveStatusBarFeedLabel(params: {
  dataProvider?: string | null;
  symbol?: string | null;
}): string {
  const dp = String(params.dataProvider ?? '').trim().toUpperCase();
  if (isLegacyExnessProvider(dp)) {
    const sym = normalizeSym(params.symbol);
    if (BINANCE_SPOT_CRYPTO_CFDS.has(sym)) {
      return 'Binance Spot';
    }
    if (DUKASCOPY_ONLY_COMMODITIES.has(sym)) {
      return 'Dukascopy';
    }
    return 'Swissquote · Dukascopy';
  }
  if (dp.startsWith('COINDCX')) return 'CoinDCX';
  if (dp.startsWith('BINANCE')) return 'Binance';
  if (dp === 'FYERS') return 'FYERS';
  return 'Market';
}

/**
 * Footprint provenance badge label replacing legacy `EXNESS · ...` strings with the real feed name.
 */
export function resolveFootprintProvenanceBadge(params: {
  provenance?: string | null;
  symbol?: string | null;
}): string {
  const prov = String(params.provenance ?? '').trim().toUpperCase();
  const sym = normalizeSym(params.symbol);
  const isBinanceFastPath = BINANCE_SPOT_CRYPTO_CFDS.has(sym);
  const isDukascopyOnly = DUKASCOPY_ONLY_COMMODITIES.has(sym);

  if (prov === 'SWISS_ECN_TICKS' || prov === 'HYBRID_SWISS_ECN_INTRABAR') {
    return 'DUKASCOPY · SWISS ECN';
  }
  if (prov === 'EXNESS_1S_INTRABAR_LIVE') {
    return isBinanceFastPath
      ? 'BINANCE SPOT · 1S LIVE'
      : isDukascopyOnly
        ? 'DUKASCOPY · 1S LIVE'
        : 'SWISSQUOTE · 1S LIVE';
  }
  if (prov === 'EXNESS_REAL_INTRABAR') {
    return isBinanceFastPath ? 'BINANCE SPOT · INTRABAR' : 'DUKASCOPY · INTRABAR';
  }
  if (prov === 'EXNESS_1S_INTRABAR') {
    return isBinanceFastPath ? 'BINANCE SPOT · 1S (30D)' : 'DUKASCOPY · 1S (30D)';
  }
  return 'FOOTPRINT LIVE';
}

/**
 * Formats a TradingView-style live browser/window tab title:
 * e.g. `BTCUSD 49,753.63 ▼ -0.04% · Insiderview` or `Option Chain · Insiderview`.
 */
export function formatBrowserTabTitle(params: {
  activeWorkspace?: string | null;
  symbol?: string | null;
  price?: number | null;
  changePercent?: number | null;
  precision?: number | null;
}): string {
  const ws = String(params.activeWorkspace ?? 'chart').trim().toLowerCase();
  if (ws === 'options') return 'Option Chain · Insiderview';
  if (ws === 'scanner') return 'Market Scanner · Insiderview';
  if (ws === 'journal') return 'Trading Journal · Insiderview';
  if (ws === 'calendar') return 'Economic Calendar · Insiderview';
  if (ws === 'cot') return 'COT Report · Insiderview';

  const sym = String(params.symbol ?? '').trim().toUpperCase();
  const price = params.price;
  if (!sym || typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
    return sym ? `${sym} · Insiderview` : 'Insiderview - Institutional Charting';
  }

  const decimals =
    typeof params.precision === 'number' && Number.isFinite(params.precision)
      ? Math.max(0, Math.min(6, Math.round(params.precision)))
      : price >= 100
        ? 2
        : price >= 1
          ? 4
          : 5;

  const formattedPrice = price.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

  const pct = params.changePercent;
  if (typeof pct === 'number' && Number.isFinite(pct)) {
    const arrow = pct >= 0 ? '▲' : '▼';
    const sign = pct > 0 ? '+' : '';
    return `${sym} ${formattedPrice} ${arrow} ${sign}${pct.toFixed(2)}% · Insiderview`;
  }
  return `${sym} ${formattedPrice} · Insiderview`;
}
