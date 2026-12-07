import { useAppStore } from '../../store/useAppStore';

const NSE_INDEX_ID_MAP: Readonly<Record<string, { id: string; symbol: string }>> = {
  NIFTY: { id: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY 50' },
  NIFTY50: { id: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY 50' },
  'NIFTY 50': { id: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY 50' },
  BANKNIFTY: { id: 'FYERS:INDEX:BANKNIFTY', symbol: 'BANKNIFTY' },
  NIFTYBANK: { id: 'FYERS:INDEX:BANKNIFTY', symbol: 'BANKNIFTY' },
  'NIFTY BANK': { id: 'FYERS:INDEX:BANKNIFTY', symbol: 'BANKNIFTY' },
  FINNIFTY: { id: 'FYERS:INDEX:FINNIFTY', symbol: 'FINNIFTY' },
  MIDCPNIFTY: { id: 'FYERS:INDEX:MIDCPNIFTY', symbol: 'MIDCPNIFTY' },
  NIFTYNXT50: { id: 'FYERS:INDEX:NIFTYNXT50', symbol: 'NIFTY NEXT 50' },
  'NIFTY NEXT 50': { id: 'FYERS:INDEX:NIFTYNXT50', symbol: 'NIFTY NEXT 50' },
  INDIAVIX: { id: 'FYERS:INDEX:INDIAVIX', symbol: 'INDIAVIX' },
  'INDIA VIX': { id: 'FYERS:INDEX:INDIAVIX', symbol: 'INDIAVIX' },
  SENSEX: { id: 'FYERS:INDEX:SENSEX', symbol: 'SENSEX' },
  BANKEX: { id: 'FYERS:INDEX:BANKEX', symbol: 'BANKEX' },
};

/**
 * Resolves and opens an NSE equity or index spot chart cleanly without subscribing
 * scanner panels to the 3,000+ global `instruments` array and without colliding
 * with FYERS Futures/Options derivatives or invalid `FYERS:EQUITY:` prefixes.
 */
export function openNseSpotChart(
  rawSymbol: string,
  options?: { isIndex?: boolean; timeframe?: '1m' | '5m' | '15m' | '1h' | '1D' },
): void {
  const clean = String(rawSymbol || '')
    .trim()
    .toUpperCase()
    .replace(/^NSE:/, '')
    .replace(/^FYERS:(?:INDEX|STOCK|EQUITY):/, '')
    .replace(/-(?:EQ|INDEX)$/, '');
  if (!clean) return;

  const store = useAppStore.getState();
  const instruments = store.instruments;
  const idxDef = NSE_INDEX_ID_MAP[clean];
  const isIndex = Boolean(options?.isIndex || idxDef);
  const tf = options?.timeframe ?? '5m';

  const matched = instruments.find((i) => {
    const prov = (i.dataProvider || '').toUpperCase();
    if (prov !== 'FYERS' && prov !== 'NSE') return false;
    const prod = (i.productType || '').toUpperCase();
    const cat = (i.assetCategory || '').toUpperCase();
    if (prod === 'OPTIONS' || prod === 'FUTURES' || cat === 'OPTIONS') return false;

    if (isIndex) {
      if (idxDef && i.id.toUpperCase() === idxDef.id) return true;
      return (
        (prod === 'INDEX' || cat === 'INDEX') &&
        (i.symbol.toUpperCase() === clean ||
          i.symbol.toUpperCase().replace(/\s+/g, '') === clean.replace(/\s+/g, ''))
      );
    }

    const symUpper = i.symbol.toUpperCase();
    return (
      i.id.toUpperCase() === `FYERS:STOCK:${clean}` ||
      symUpper === clean ||
      (i.baseCurrency?.toUpperCase() === clean && (prod === 'STOCK' || cat === 'STOCK' || !prod))
    );
  });

  const instrumentId = matched?.id || (isIndex ? idxDef?.id || `FYERS:INDEX:${clean.replace(/\s+/g, '')}` : `FYERS:STOCK:${clean}`);
  const symbol = matched?.symbol || (isIndex ? idxDef?.symbol || clean : clean);

  store.addChartTab({
    symbol,
    instrumentId,
    title: `${symbol} · ${tf}`,
    timeframe: tf,
    chartType: 'candlestick',
    exchange: 'FYERS',
  });
  store.setActiveWorkspace('chart');
}
