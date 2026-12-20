import { isIndianOptionSymbol } from '../services/trading/OptionPricingEngine';
import { getExchangeHoliday } from './marketHolidays';
import { getUsDstNyRolloverUtcHour } from './timeframe';

export type MarketSessionKind = 'CRYPTO' | 'NSE' | 'MCX' | 'FOREX';

export interface MarketSessionCheckParams {
  symbol?: string;
  provider?: string;
  exchange?: string;
  instrumentId?: string;
  assetCategory?: string;
  nowMs?: number;
}

export interface MarketSessionStatus {
  isOpen: boolean;
  reason?: string;
  sessionLabel: string;
  marketKind: MarketSessionKind;
  isHoliday?: boolean;
  holidayName?: string;
}

const IST_OFFSET_MS = 330 * 60_000;

const CRYPTO_247_BASES = new Set([
  'BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'LTC', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT',
  'MATIC', 'POL', 'BCH', 'XLM', 'UNI', 'ATOM', 'TRX', 'TON', 'NEAR', 'SUI', 'APT',
  'ARB', 'OP', 'SHIB', 'PEPE', 'AAVE', 'FIL', 'ETC', 'ICP', 'INJ', 'RNDR', 'FET',
  'WIF', 'BONK', 'TAO', 'STX', 'TIA', 'SEI', 'JUP',
]);

const FX_FIAT_OR_METAL_CODES = new Set([
  'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD',
  'CNH', 'CNY', 'HKD', 'SGD', 'SEK', 'NOK', 'DKK', 'MXN',
  'ZAR', 'TRY', 'PLN', 'HUF', 'CZK', 'ILS', 'THB',
  'XAU', 'XAG', 'XPT', 'XPD',
]);

const FOREX_AND_CFD_SYMBOLS = new Set([
  'USOIL', 'UKOIL', 'BRENT', 'BRENTUSD', 'WTI', 'WTIUSD', 'XTIUSD', 'XBRUSD', 'NGAS', 'XNGUSD',
  'US30', 'US500', 'USTEC', 'SPX500', 'NAS100', 'US100', 'GER40', 'DE40', 'UK100', 'JP225',
  'FRA40', 'AUS200', 'HK50', 'ESP35', 'EU50', 'EUSTX50', 'USDX', 'DXY',
]);

const INDIAN_INDEX_AND_EQUITY_SYMBOLS = new Set([
  'NIFTY', 'NIFTY50', 'BANKNIFTY', 'NIFTYBANK', 'FINNIFTY', 'MIDCPNIFTY', 'NIFTYNXT50',
  'SENSEX', 'BANKEX', 'INDIAVIX',
  'RELIANCE', 'TCS', 'INFY', 'HDFCBANK', 'ICICIBANK', 'SBIN', 'BHARTIARTL', 'TATAMOTORS',
  'BAJFINANCE', 'LT', 'ITC', 'AXISBANK', 'KOTAKBANK', 'MARUTI', 'ADANIENT', 'SUNPHARMA',
  'HINDUNILVR', 'TATASTEEL', 'HAL', 'BEL', 'DLF',
]);

const MCX_COMMODITY_PREFIXES = [
  'CRUDEOIL',
  'CRUDEOILM',
  'NATURALGAS',
  'NATGASMINI',
  'GOLD',
  'GOLDM',
  'GOLDGUINEA',
  'GOLDPETAL',
  'SILVER',
  'SILVERM',
  'SILVERMIC',
  'COPPER',
  'ZINC',
  'ZINCMINI',
  'LEAD',
  'ALUMINIUM',
  'NICKEL',
  'MENTHAOIL',
  'COTTON',
] as const;

function stripBareSymbol(raw: string): string {
  const upper = String(raw || '').trim().toUpperCase();
  const tail = upper.includes(':') ? upper.split(':').pop() || upper : upper;
  return tail.replace(/\.(?:NS|BO)$/i, '').replace(/-(?:EQ|BE|BZ|INDEX|FUT)$/i, '').trim();
}

function isMcxCommoditySymbol(bareSym: string): boolean {
  const compact = bareSym.replace(/[^A-Z0-9]/g, '');
  if (!compact) return false;
  return MCX_COMMODITY_PREFIXES.some(
    (prefix) =>
      compact === prefix ||
      (compact.startsWith(prefix) && /^\d/.test(compact.slice(prefix.length))),
  );
}

function isIndianEquityOrIndexSymbol(bareSym: string): boolean {
  const firstToken = bareSym.split(/[\s_-]+/)[0]?.replace(/[^A-Z0-9&]/g, '') || bareSym;
  return INDIAN_INDEX_AND_EQUITY_SYMBOLS.has(firstToken);
}

function isCryptoOptionSymbol(symUpper: string, idUpper: string): boolean {
  return (
    idUpper.startsWith('DERIBIT:') ||
    idUpper.startsWith('COINDCX:OPTIONS:') ||
    idUpper.startsWith('COINDCX_OPT:') ||
    /^(?:BTC|ETH|SOL|XRP|DOGE)-\d/.test(symUpper) ||
    /^[CP]-(?:BTC|ETH|SOL|XRP|DOGE)-/.test(symUpper)
  );
}

/**
 * Returns structured live market-session state across Crypto (24/7), Indian Equities/F&O (NSE/BSE),
 * MCX Commodities, and Forex / Metals / Global CFDs (DST-aware NY 17:00 rollover).
 */
export function getMarketSessionStatus(params: MarketSessionCheckParams): MarketSessionStatus;
export function getMarketSessionStatus(
  symbol: string,
  providerOrExchange?: string,
  nowMs?: number,
  extra?: Omit<MarketSessionCheckParams, 'symbol' | 'provider' | 'nowMs'>,
): MarketSessionStatus;
export function getMarketSessionStatus(
  paramsOrSymbol: MarketSessionCheckParams | string,
  providerOrExchange?: string,
  nowMsArg?: number,
  extra?: Omit<MarketSessionCheckParams, 'symbol' | 'provider' | 'nowMs'>,
): MarketSessionStatus {
  const resolved: MarketSessionCheckParams =
    typeof paramsOrSymbol === 'string'
      ? {
          symbol: paramsOrSymbol,
          provider: providerOrExchange,
          nowMs: nowMsArg,
          ...extra,
        }
      : paramsOrSymbol;

  const symUpper = String(resolved.symbol || '').trim().toUpperCase();
  const provUpper = [resolved.provider, resolved.exchange]
    .filter((v) => Boolean(v && String(v).trim()))
    .join(' ')
    .trim()
    .toUpperCase();
  const idUpper = String(resolved.instrumentId || '').trim().toUpperCase();
  const catUpper = String(resolved.assetCategory || '').trim().toUpperCase();
  const nowMs =
    typeof resolved.nowMs === 'number' && Number.isFinite(resolved.nowMs) && resolved.nowMs > 0
      ? resolved.nowMs
      : Date.now();

  const bareRaw = stripBareSymbol(symUpper || idUpper);
  const bareId = stripBareSymbol(idUpper || symUpper);
  const bareCompact = bareRaw.replace(/[^A-Z0-9]/g, '');
  const idCompact = bareId.replace(/[^A-Z0-9]/g, '');

  const isExplicitIndianVenue =
    idUpper.startsWith('FYERS:') ||
    idUpper.startsWith('NSE:') ||
    idUpper.startsWith('BSE:') ||
    idUpper.startsWith('MCX:') ||
    idUpper.startsWith('NSE_OPT:') ||
    idUpper.startsWith('OPTION:') ||
    symUpper.startsWith('NSE:') ||
    symUpper.startsWith('BSE:') ||
    symUpper.startsWith('MCX:') ||
    provUpper.includes('FYERS') ||
    provUpper.includes('NSE') ||
    provUpper.includes('BSE') ||
    provUpper.includes('MCX') ||
    provUpper.includes('INDIAN') ||
    provUpper.includes('SAMCO') ||
    catUpper === 'INDIAN_EQUITY' ||
    catUpper === 'INDIAN_FNO' ||
    catUpper === 'INDIAN';

  const isExplicitForexOrCfd =
    !isExplicitIndianVenue &&
    (provUpper.includes('EXNESS') ||
      provUpper.includes('DUKASCOPY') ||
      provUpper.includes('SWISSQUOTE') ||
      provUpper.includes('FOREX') ||
      provUpper.includes('OANDA') ||
      idUpper.startsWith('EXNESS:') ||
      idUpper.startsWith('EXNESS_API:') ||
      idUpper.startsWith('DUKASCOPY:') ||
      idUpper.startsWith('SWISSQUOTE:') ||
      idUpper.startsWith('FOREX:') ||
      idUpper.startsWith('OANDA:') ||
      idUpper.includes(':FOREX:') ||
      idUpper.includes(':METALS:') ||
      idUpper.includes(':COMMODITY:') ||
      idUpper.includes(':CFD:') ||
      catUpper === 'FOREX' ||
      catUpper === 'CFD' ||
      catUpper === 'METALS' ||
      catUpper === 'ENERGY');

  const checkCryptoPair = (compact: string): boolean => {
    if (!compact) return false;
    if (
      compact.endsWith('USDT') ||
      compact.endsWith('USDC') ||
      compact.endsWith('BUSD') ||
      compact.endsWith('FDUSD') ||
      compact.endsWith('TUSD') ||
      compact.endsWith('PERP')
    ) {
      return true;
    }
    if (compact.endsWith('USD') && compact.length > 3) {
      return CRYPTO_247_BASES.has(compact.slice(0, -3));
    }
    if (
      compact.endsWith('INR') &&
      compact.length > 3 &&
      !isExplicitIndianVenue &&
      !FX_FIAT_OR_METAL_CODES.has(compact.slice(0, -3))
    ) {
      const base = compact.slice(0, -3);
      return CRYPTO_247_BASES.has(base) || !isIndianEquityOrIndexSymbol(base);
    }
    return false;
  };

  const isExplicitCryptoVenue =
    idUpper.startsWith('BINANCE:') ||
    idUpper.startsWith('BINANCE_SPOT:') ||
    idUpper.startsWith('BINANCE_FUTURES:') ||
    idUpper.startsWith('COINDCX:') ||
    idUpper.startsWith('COINDCX_SPOT:') ||
    idUpper.startsWith('COINDCX_FUTURES:') ||
    idUpper.startsWith('COINDCX_OPT:') ||
    idUpper.startsWith('BYBIT:') ||
    idUpper.startsWith('OKX:') ||
    idUpper.startsWith('KUCOIN:') ||
    idUpper.startsWith('DERIBIT:') ||
    idUpper.includes(':CRYPTO:') ||
    provUpper.includes('BINANCE') ||
    provUpper.includes('COINDCX') ||
    provUpper.includes('BYBIT') ||
    provUpper.includes('OKX') ||
    provUpper.includes('KUCOIN') ||
    provUpper.includes('DERIBIT') ||
    provUpper === 'CRYPTO' ||
    catUpper === 'CRYPTO' ||
    catUpper === 'CRYPTO_OPTIONS';

  const isCrypto =
    (!isExplicitIndianVenue &&
      (isExplicitCryptoVenue ||
        checkCryptoPair(bareCompact) ||
        checkCryptoPair(idCompact) ||
        isCryptoOptionSymbol(symUpper, idUpper))) ||
    (isExplicitForexOrCfd && (checkCryptoPair(bareCompact) || checkCryptoPair(idCompact)));

  if (isCrypto) {
    return {
      isOpen: true,
      sessionLabel: 'Crypto 24/7',
      marketKind: 'CRYPTO',
    };
  }

  const isSixCharFx = (compact: string): boolean =>
    compact.length === 6 &&
    FX_FIAT_OR_METAL_CODES.has(compact.slice(0, 3)) &&
    FX_FIAT_OR_METAL_CODES.has(compact.slice(3, 6));

  const isForexCfdSymbol =
    !isExplicitIndianVenue &&
    (FOREX_AND_CFD_SYMBOLS.has(bareCompact) ||
      FOREX_AND_CFD_SYMBOLS.has(idCompact) ||
      isSixCharFx(bareCompact) ||
      isSixCharFx(idCompact));

  const isMcx =
    !isExplicitForexOrCfd &&
    !isForexCfdSymbol &&
    (provUpper.includes('MCX') ||
      idUpper.startsWith('MCX:') ||
      symUpper.startsWith('MCX:') ||
      isMcxCommoditySymbol(bareRaw) ||
      isMcxCommoditySymbol(bareId));

  if (isMcx) {
    const sessionLabel = 'MCX: Mon–Fri 09:00–23:30 IST';
    const holiday = getExchangeHoliday('MCX', nowMs);
    if (holiday) {
      return {
        isOpen: false,
        sessionLabel,
        marketKind: 'MCX',
        isHoliday: true,
        holidayName: holiday.name,
        reason: `Market is closed — Exchange Holiday (${holiday.name}). Use Limit/Stop for AMO or enable Replay Mode.`,
      };
    }
    const istDate = new Date(nowMs + IST_OFFSET_MS);
    const istDay = istDate.getUTCDay();
    const istMin = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
    const isOpen = istDay >= 1 && istDay <= 5 && istMin >= 9 * 60 && istMin < 23 * 60 + 30;
    return {
      isOpen,
      sessionLabel,
      marketKind: 'MCX',
      ...(isOpen
        ? {}
        : {
            reason: `Market is closed (${sessionLabel}). Use Limit/Stop for AMO or enable Replay Mode.`,
          }),
    };
  }

  const isIndianMarket =
    !isExplicitForexOrCfd &&
    !isForexCfdSymbol &&
    (isExplicitIndianVenue ||
      isIndianOptionSymbol(symUpper, idUpper) ||
      symUpper.includes('NIFTY') ||
      symUpper.includes('SENSEX') ||
      symUpper.includes('BANKEX') ||
      /-EQ$/i.test(bareRaw) ||
      /-EQ$/i.test(bareId) ||
      isIndianEquityOrIndexSymbol(bareRaw) ||
      isIndianEquityOrIndexSymbol(bareId));

  if (isIndianMarket) {
    const isBse =
      idUpper.startsWith('BSE:') ||
      symUpper.startsWith('BSE:') ||
      provUpper.includes('BSE') ||
      symUpper.includes('SENSEX') ||
      symUpper.includes('BANKEX');
    const sessionLabel = 'NSE: Mon–Fri 09:15–15:30 IST';
    const holiday = getExchangeHoliday(isBse ? 'BSE' : 'NSE', nowMs);
    if (holiday) {
      return {
        isOpen: false,
        sessionLabel,
        marketKind: 'NSE',
        isHoliday: true,
        holidayName: holiday.name,
        reason: `Market is closed — Exchange Holiday (${holiday.name}). Use Limit/Stop for AMO or enable Replay Mode.`,
      };
    }
    const istDate = new Date(nowMs + IST_OFFSET_MS);
    const istDay = istDate.getUTCDay();
    const istMin = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
    const isOpen = istDay >= 1 && istDay <= 5 && istMin >= 9 * 60 + 15 && istMin < 15 * 60 + 30;
    return {
      isOpen,
      sessionLabel,
      marketKind: 'NSE',
      ...(isOpen
        ? {}
        : {
            reason: `Market is closed (${sessionLabel}). Use Limit/Stop for AMO or enable Replay Mode.`,
          }),
    };
  }

  // Forex, Metals & Global CFDs (Sun 17:00 America/New_York – Fri 17:00 America/New_York, DST-aware)
  const sessionLabel = 'Forex/CFD: Sun 17:00–Fri 17:00 ET';
  const forexHoliday = getExchangeHoliday('FOREX', nowMs);
  if (forexHoliday) {
    return {
      isOpen: false,
      sessionLabel,
      marketKind: 'FOREX',
      isHoliday: true,
      holidayName: forexHoliday.name,
      reason: `Market is closed — Exchange Holiday (${forexHoliday.name}). Use Limit/Stop for AMO or enable Replay Mode.`,
    };
  }
  const rolloverHour = getUsDstNyRolloverUtcHour(nowMs);
  const utcDate = new Date(nowMs);
  const utcDay = utcDate.getUTCDay();
  const utcHour = utcDate.getUTCHours();

  const isClosed =
    utcDay === 6 ||
    (utcDay === 5 && utcHour >= rolloverHour) ||
    (utcDay === 0 && utcHour < rolloverHour);

  return {
    isOpen: !isClosed,
    sessionLabel,
    marketKind: 'FOREX',
    ...(isClosed
      ? {
          reason: `Market is closed (${sessionLabel}). Use Limit/Stop for AMO or enable Replay Mode.`,
        }
      : {}),
  };
}

/**
 * Determines whether the live market session is currently open for the given
 * instrument across Crypto (24/7), Indian NSE/BSE/MCX (FYERS), and Forex/CFDs.
 */
export function isMarketSessionOpen(params: MarketSessionCheckParams): boolean {
  return getMarketSessionStatus(params).isOpen;
}
