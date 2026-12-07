import type { Instrument } from '../types/market';

export interface PipMovementResult {
  isExness: boolean;
  pipsStr: string;
  pips: number;
  pipUnit: number;
}

/**
 * Checks if an instrument or symbol context belongs to Exness or Forex.
 */
export function isExnessOrForex(
  instrument?: Partial<Instrument> | null,
  symbol?: string,
  exchange?: string,
  drawingInstrumentId?: string,
): boolean {
  const sym = (symbol || instrument?.symbol || '').toUpperCase();
  const provider = (instrument?.dataProvider || exchange || '').toUpperCase();
  const category = (instrument?.assetCategory || '').toUpperCase();
  const instId = (instrument?.id || drawingInstrumentId || '').toUpperCase();

  if (
    provider === 'EXNESS_API' ||
    provider === 'EXNESS' ||
    instId.startsWith('EXNESS:') ||
    instId.startsWith('EXNESS_API:') ||
    category === 'FOREX' ||
    exchange === 'EXNESS_API'
  ) {
    return true;
  }

  // Commodities & 6-character forex pairs like XAUUSD, USOIL, AUDCAD, EURUSD, GBPJPY (excluding USDT/BUSD)
  if (
    sym === 'XAUUSD' ||
    sym === 'XAGUSD' ||
    sym === 'USOIL' ||
    sym === 'UKOIL' ||
    (sym && /^(EUR|GBP|USD|AUD|NZD|CAD|CHF|JPY)[A-Z]{3}$/.test(sym) && !sym.endsWith('USDT') && !sym.endsWith('BUSD'))
  ) {
    return true;
  }

  return false;
}

/**
 * Returns the pip size for an Exness/Forex pair.
 * For standard pairs (AUDCAD, EURUSD, etc.): 0.0001
 * For JPY pairs: 0.01
 * For Gold (XAUUSD): 0.01
 * For Silver (XAGUSD): 0.001
 * For Oil (USOIL): 0.01
 */
export function getForexPipSize(
  instrument?: Partial<Instrument> | null,
  symbol?: string,
): number {
  if (instrument?.pipSize && instrument.pipSize > 0) {
    return instrument.pipSize;
  }

  const sym = (symbol || instrument?.symbol || '').toUpperCase();
  if (sym.endsWith('JPY')) {
    return 0.01;
  }
  if (sym.startsWith('XAU')) {
    return 0.01;
  }
  if (sym.startsWith('XAG')) {
    return 0.001;
  }
  if (sym.startsWith('USOIL') || sym.startsWith('UKOIL')) {
    return 0.01;
  }
  if (sym === 'BTCUSD' || sym === 'ETHUSD') {
    return 0.01;
  }

  return 0.0001;
}

/**
 * Computes pip movement details for a price difference.
 */
export function formatPipMovement(
  diff: number,
  instrument?: Partial<Instrument> | null,
  symbol?: string,
  exchange?: string,
  drawingInstrumentId?: string,
): PipMovementResult {
  const isExness = isExnessOrForex(instrument, symbol, exchange, drawingInstrumentId);
  if (!isExness) {
    return { isExness: false, pipsStr: '', pips: 0, pipUnit: 0 };
  }

  const pipUnit = getForexPipSize(instrument, symbol);
  const pips = pipUnit > 0 ? diff / pipUnit : 0;
  const absPips = Math.abs(pips);
  const pipsFormatted = absPips > 0 && absPips < 0.1 ? pips.toFixed(2) : pips.toFixed(1);
  const pipsStr = `${pips >= 0 ? '+' : ''}${pipsFormatted} pips`;

  return { isExness: true, pipsStr, pips, pipUnit };
}
