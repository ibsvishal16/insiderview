import { isIndianOptionSymbol } from '../services/trading/OptionPricingEngine';

export interface MarketSessionCheckParams {
  symbol?: string;
  provider?: string;
  instrumentId?: string;
  assetCategory?: string;
  nowMs?: number;
}

const IST_OFFSET_MS = 330 * 60_000;

/**
 * Determines whether the live market session is currently open for the given
 * instrument across Crypto (24/7), Indian NSE/BSE/MCX (FYERS), and Forex/CFDs.
 */
export function isMarketSessionOpen({
  symbol = '',
  provider = '',
  instrumentId = '',
  assetCategory = '',
  nowMs = Date.now(),
}: MarketSessionCheckParams): boolean {
  const symUpper = symbol.trim().toUpperCase();
  const provUpper = provider.trim().toUpperCase();
  const idUpper = instrumentId.trim().toUpperCase();
  const catUpper = assetCategory.trim().toUpperCase();

  const bareSym = (idUpper.split(':').pop() || symUpper).trim();
  const isCrypto247Symbol =
    bareSym === 'BTCUSD' ||
    bareSym === 'ETHUSD' ||
    bareSym === 'SOLUSD' ||
    bareSym === 'XRPUSD' ||
    bareSym === 'BNBUSD' ||
    bareSym === 'LTCUSD' ||
    bareSym === 'DOGEUSD' ||
    bareSym === 'ADAUSD';

  const isExplicitForexOrCfd =
    !isCrypto247Symbol &&
    (provUpper.includes('EXNESS') ||
      idUpper.startsWith('EXNESS:') ||
      idUpper.startsWith('EXNESS_API:') ||
      catUpper === 'FOREX' ||
      catUpper === 'CFD');

  const isCrypto =
    isCrypto247Symbol ||
    (!isExplicitForexOrCfd &&
      (catUpper === 'CRYPTO' ||
        catUpper === 'CRYPTO_OPTIONS' ||
        provUpper.includes('BINANCE') ||
        provUpper.includes('DERIBIT') ||
        idUpper.startsWith('BINANCE:') ||
        idUpper.startsWith('DERIBIT:')));

  if (isCrypto) {
    return true;
  }

  const isIndianMarket =
    !isExplicitForexOrCfd &&
    (provUpper.includes('NSE') ||
      provUpper.includes('BSE') ||
      provUpper.includes('MCX') ||
      provUpper.includes('FYERS') ||
      idUpper.startsWith('NSE:') ||
      idUpper.startsWith('BSE:') ||
      idUpper.startsWith('MCX:') ||
      idUpper.startsWith('FYERS:') ||
      catUpper === 'INDIAN_EQUITY' ||
      catUpper === 'INDIAN_FNO' ||
      isIndianOptionSymbol(symUpper, idUpper) ||
      symUpper.includes('NIFTY') ||
      symUpper.includes('SENSEX') ||
      symUpper.includes('BANKEX'));

  if (isIndianMarket) {
    const istDate = new Date(nowMs + IST_OFFSET_MS);
    const istDay = istDate.getUTCDay();
    if (istDay === 0 || istDay === 6) {
      return false;
    }
    const istMin = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
    const isMcx = provUpper.includes('MCX') || idUpper.startsWith('MCX:');
    if (isMcx) {
      // MCX commodities trade 09:00 - 23:30 IST Mon-Fri
      return istMin >= 9 * 60 && istMin < 23 * 60 + 30;
    }
    // NSE / BSE Equities, Indices & Options trade 09:15 - 15:30 IST Mon-Fri
    return istMin >= 9 * 60 + 15 && istMin < 15 * 60 + 30;
  }

  // Forex / CFD / Metals (Exness, EURUSD, XAUUSD, USOIL, etc.)
  // Closes Friday 22:00 UTC, Opens Sunday 22:00 UTC
  const utcDate = new Date(nowMs);
  const utcDay = utcDate.getUTCDay();
  const utcHour = utcDate.getUTCHours();

  if (utcDay === 6) {
    return false;
  }
  if (utcDay === 5 && utcHour >= 22) {
    return false;
  }
  if (utcDay === 0 && utcHour < 22) {
    return false;
  }
  return true;
}
