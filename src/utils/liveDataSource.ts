/**
 * Resolves the truthful upstream live market data source display name for chart UI surfaces
 * (OHLC header, status bar, footprint badge) so internal routing aliases like `EXNESS_API`
 * never leak onto the chart and users always see where live data actually originates.
 */

const BINANCE_SPOT_CRYPTO_CFDS = new Set(['BTCUSD', 'ETHUSD']);
const DUKASCOPY_ONLY_COMMODITIES = new Set(['USOIL']);

function normalizeSym(symbol?: string | null): string {
  return String(symbol ?? '').trim().toUpperCase();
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
