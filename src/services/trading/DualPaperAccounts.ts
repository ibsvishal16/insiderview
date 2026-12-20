/**
 * Multi-Broker Paper Trading Accounts Engine (`nse_inr`, `exness_usd`, `coindcx_usd`, `binance_usd`)
 * + Option Utilities.
 *
 * Keeps four completely isolated practice wallets synced across Mobile, Web & Desktop:
 *  - `nse_inr`:     NSE / Indian F&O Account in Indian Rupees (₹5,00,000 default) with Indian lot sizing
 *                   (NIFTY 75, BANKNIFTY 30, FINNIFTY 65, MIDCPNIFTY 120, stock F&O lots) and realistic
 *                   option buying premium / option selling SPAN+Exposure margin rules.
 *  - `exness_usd`:  Exness / Forex & Metals Account in US Dollars ($100,000 default).
 *  - `coindcx_usd`: CoinDCX Spot, Futures & Crypto Options Account in Indian Rupees (₹5,00,000 default).
 *  - `binance_usd`: Binance Spot & Futures / Global Crypto Account in USD/USDT ($100,000 default).
 */

export type PaperAccountId = 'nse_inr' | 'exness_usd' | 'coindcx_usd' | 'binance_usd';

export const PAPER_ACCOUNT_IDS: readonly PaperAccountId[] = [
  'nse_inr',
  'exness_usd',
  'coindcx_usd',
  'binance_usd',
];

export interface PaperAccountMeta {
  id: PaperAccountId;
  label: string;
  shortLabel: string;
  currency: 'USD' | 'INR';
  defaultBalance: number;
  accent: string;
  accentSoft: string;
}

export const DEFAULT_NSE_INR_BALANCE = 500_000;
export const DEFAULT_COINDCX_INR_BALANCE = DEFAULT_NSE_INR_BALANCE;
export const DEFAULT_GLOBAL_USD_BALANCE = 100_000;

export function getPaperAccountCurrency(accountId: PaperAccountId): 'INR' | 'USD' {
  return accountId === 'nse_inr' || accountId === 'coindcx_usd' ? 'INR' : 'USD';
}

export function getPaperAccountDefaultBalance(
  accountId: PaperAccountId,
  usdDefault = DEFAULT_GLOBAL_USD_BALANCE,
  inrDefault = DEFAULT_NSE_INR_BALANCE,
): number {
  return getPaperAccountCurrency(accountId) === 'INR' ? inrDefault : usdDefault;
}

export const PAPER_ACCOUNT_META: Readonly<Record<PaperAccountId, PaperAccountMeta>> = {
  nse_inr: {
    id: 'nse_inr',
    label: 'NSE / Indian F&O (₹)',
    shortLabel: 'NSE (₹)',
    currency: 'INR',
    defaultBalance: DEFAULT_NSE_INR_BALANCE,
    accent: '#F59E0B',
    accentSoft: 'rgba(245, 158, 11, 0.16)',
  },
  exness_usd: {
    id: 'exness_usd',
    label: 'Exness / Forex ($)',
    shortLabel: 'Exness ($)',
    currency: 'USD',
    defaultBalance: DEFAULT_GLOBAL_USD_BALANCE,
    accent: '#38BDF8',
    accentSoft: 'rgba(56, 189, 248, 0.16)',
  },
  coindcx_usd: {
    id: 'coindcx_usd',
    label: 'CoinDCX (₹)',
    shortLabel: 'CoinDCX (₹)',
    currency: 'INR',
    defaultBalance: DEFAULT_COINDCX_INR_BALANCE,
    accent: '#A855F7',
    accentSoft: 'rgba(168, 85, 247, 0.16)',
  },
  binance_usd: {
    id: 'binance_usd',
    label: 'Binance ($)',
    shortLabel: 'Binance ($)',
    currency: 'USD',
    defaultBalance: DEFAULT_GLOBAL_USD_BALANCE,
    accent: '#EAB308',
    accentSoft: 'rgba(234, 179, 8, 0.16)',
  },
};

export interface PaperAccountWallet {
  id: PaperAccountId;
  label: string;
  currency: 'USD' | 'INR';
  initialBalance: number;
  balance: number;
  updatedAtMs: number;
}

export interface SyncedOptionContractMeta {
  provider?: 'NSE' | 'COINDCX';
  underlying: string;
  expiry: string;
  expiryFormatted?: string;
  strike: number;
  side: 'CALL' | 'PUT';
  lotSize: number;
  ltp: number;
  iv: number;
  delta?: number;
  theta?: number;
  gamma?: number;
  vega?: number;
  oi?: number;
  volume?: number;
  bid?: number;
  ask?: number;
  /** Exact UTC settlement timestamp in ms (NSE 15:30 IST / Crypto 08:00 UTC) for continuous Black-Scholes Theta decay */
  expiryMs?: number;
  /** Live underlying spot price captured at option entry for anchored Delta/Gamma/Theta repricing */
  entrySpotPrice?: number;
  /** Exact canonical FYERS contract symbol (e.g. `NSE:BANKNIFTY26DEC64300PE`) for real exchange OHLC & 5-level L2 depth */
  fyersContractSymbol?: string;
}

export interface SyncedPaperPosition {
  id: string;
  accountId: PaperAccountId;
  currency: 'USD' | 'INR';
  instrumentId: string;
  symbol: string;
  displayName?: string;
  side: 'LONG' | 'SHORT';
  /** Total quantity (for NSE F&O options: lots * lotSize) */
  qty: number;
  /** Number of lots for NSE F&O / Options */
  lots?: number;
  /** Units per lot (e.g. NIFTY = 75, BANKNIFTY = 30) */
  lotSize?: number;
  entryPrice: number;
  slPrice?: number | null;
  tpPrice?: number | null;
  marginUsed?: number;
  /** Real broker entry brokerage/commission + statutory taxes in account currency */
  entryFee?: number;
  /** True when opened via resting Limit order (applies real Maker fee e.g. CoinDCX Futures 0.02% vs 0.05% Taker) */
  isMaker?: boolean;
  /** Broker contract multiplier (e.g. 100,000 FX, 100 oz Gold, 75 NIFTY) */
  multiplier?: number;
  openedAtMs: number;
  pricePrecision?: number;
  optionMeta?: SyncedOptionContractMeta;
}

export interface SyncedPaperClosedTrade {
  id: string;
  accountId: PaperAccountId;
  currency: 'USD' | 'INR';
  instrumentId?: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  qty: number;
  lots?: number;
  lotSize?: number;
  entryPrice: number;
  exitPrice: number;
  /** Realized Net P&L in account currency (after brokerage & taxes) */
  pnl: number;
  /** Realized Gross P&L before fees */
  grossPnl?: number;
  /** Total round-trip brokerage, commission & statutory taxes */
  feesPaid?: number;
  reason?: 'CLOSE_MARKET' | 'EXPIRY' | 'SL' | 'TP';
  closedAtMs: number;
}

export interface CloudSyncedPaperAccountsSnapshot {
  activeAccountId: PaperAccountId;
  accounts: Record<PaperAccountId, PaperAccountWallet>;
  positions: SyncedPaperPosition[];
  closedTrades: SyncedPaperClosedTrade[];
  updatedAtMs: number;
}

export const NSE_OPTION_LOT_SIZES: Readonly<Record<string, number>> = {
  NIFTY: 75,
  NIFTY50: 75,
  BANKNIFTY: 30,
  NIFTYBANK: 30,
  FINNIFTY: 65,
  MIDCPNIFTY: 120,
  NIFTYNXT50: 25,
  SENSEX: 20,
  BANKEX: 30,
  RELIANCE: 500,
  HDFCBANK: 550,
  ICICIBANK: 700,
  SBIN: 750,
  TCS: 175,
  INFY: 400,
  BHARTIARTL: 475,
  TATAMOTORS: 550,
  BAJFINANCE: 125,
  LT: 150,
  ITC: 1600,
  AXISBANK: 625,
  KOTAKBANK: 400,
  MARUTI: 50,
  ADANIENT: 300,
  SUNPHARMA: 350,
  'M&M': 200,
  HINDUNILVR: 300,
  TATASTEEL: 5500,
  HAL: 150,
  BEL: 2850,
  DLF: 825,
};

export function createDefaultPaperWallets(
  usdDefault = DEFAULT_GLOBAL_USD_BALANCE,
  inrDefault = DEFAULT_NSE_INR_BALANCE,
  nowMs = 1,
): Record<PaperAccountId, PaperAccountWallet> {
  return {
    nse_inr: {
      id: 'nse_inr',
      label: PAPER_ACCOUNT_META.nse_inr.label,
      currency: 'INR',
      initialBalance: inrDefault,
      balance: inrDefault,
      updatedAtMs: nowMs,
    },
    exness_usd: {
      id: 'exness_usd',
      label: PAPER_ACCOUNT_META.exness_usd.label,
      currency: 'USD',
      initialBalance: usdDefault,
      balance: usdDefault,
      updatedAtMs: nowMs,
    },
    coindcx_usd: {
      id: 'coindcx_usd',
      label: PAPER_ACCOUNT_META.coindcx_usd.label,
      currency: 'INR',
      initialBalance: inrDefault,
      balance: inrDefault,
      updatedAtMs: nowMs,
    },
    binance_usd: {
      id: 'binance_usd',
      label: PAPER_ACCOUNT_META.binance_usd.label,
      currency: 'USD',
      initialBalance: usdDefault,
      balance: usdDefault,
      updatedAtMs: nowMs,
    },
  };
}

export function isValidPaperAccountId(raw: unknown): raw is PaperAccountId {
  return raw === 'nse_inr' || raw === 'exness_usd' || raw === 'coindcx_usd' || raw === 'binance_usd';
}

export function normalizePaperAccountId(
  raw: unknown,
  fallbackInstrument?: {
    instrumentId?: string | null;
    symbol?: string | null;
    provider?: string | null;
    category?: string | null;
    currency?: string | null;
  },
): PaperAccountId {
  if (isValidPaperAccountId(raw)) return raw;
  if (fallbackInstrument) {
    return resolvePaperAccountIdForInstrument(fallbackInstrument);
  }
  return 'exness_usd';
}

/**
 * Safely hydrates a 4-broker wallet map from local storage or cloud sync,
 * seamlessly migrating older 2-wallet (`global_usd` + `nse_inr`) payloads.
 */
export function normalizePaperWalletsRecord(
  raw: unknown,
  usdFallback = DEFAULT_GLOBAL_USD_BALANCE,
  inrFallback = DEFAULT_NSE_INR_BALANCE,
): Record<PaperAccountId, PaperAccountWallet> {
  const defaults = createDefaultPaperWallets(usdFallback, inrFallback, 1);
  if (!raw || typeof raw !== 'object') return defaults;
  const rec = raw as Record<string, Partial<PaperAccountWallet> | undefined>;
  const legacyGlobal = rec.global_usd;
  const out = { ...defaults };

  for (const id of PAPER_ACCOUNT_IDS) {
    const src = rec[id] ?? (id === 'exness_usd' ? legacyGlobal : undefined);
    if (src && typeof src.balance === 'number' && Number.isFinite(src.balance)) {
      const meta = PAPER_ACCOUNT_META[id];
      const isUntouchedLegacyCoinDcxUsd =
        id === 'coindcx_usd' &&
        src.currency === 'USD' &&
        src.balance === DEFAULT_GLOBAL_USD_BALANCE &&
        (src.initialBalance === undefined || src.initialBalance === DEFAULT_GLOBAL_USD_BALANCE);
      out[id] = {
        id,
        label: meta.label,
        currency: meta.currency,
        initialBalance: isUntouchedLegacyCoinDcxUsd
          ? defaults[id].initialBalance
          : typeof src.initialBalance === 'number' && Number.isFinite(src.initialBalance)
            ? src.initialBalance
            : defaults[id].initialBalance,
        balance: isUntouchedLegacyCoinDcxUsd ? defaults[id].balance : src.balance,
        updatedAtMs:
          typeof src.updatedAtMs === 'number' && Number.isFinite(src.updatedAtMs)
            ? src.updatedAtMs
            : defaults[id].updatedAtMs,
      };
    }
  }
  return out;
}

export function normalizeIndianUnderlyingKey(raw: string): string {
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^(?:NSE_OPT|NSE|BSE|MCX|FYERS|OPTION):(?:INDEX:|STOCK:|EQUITY:|FUTURES:|OPTIONS:)?/i, '')
    .replace(/(?:-INDEX|-EQ)$/i, '');
  if (clean === 'NIFTY 50' || clean === 'NIFTY50' || clean === 'NIFTY 50 INDEX') return 'NIFTY';
  if (clean === 'NIFTY BANK' || clean === 'NIFTYBANK') return 'BANKNIFTY';
  if (clean === 'NIFTY FIN SERVICE' || clean === 'NIFTYFINSERVICE') return 'FINNIFTY';
  if (clean === 'NIFTY MID SELECT' || clean === 'NIFTYMIDSELECT') return 'MIDCPNIFTY';
  if (clean === 'NIFTY NEXT 50' || clean === 'NIFTYNEXT50') return 'NIFTYNXT50';
  return clean;
}

const SORTED_NSE_LOT_KEYS = Object.keys(NSE_OPTION_LOT_SIZES).sort((a, b) => b.length - a.length);

const FX_AND_METAL_CODES = new Set([
  'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD', 'SGD', 'HKD',
  'CNH', 'CNY', 'AED', 'SAR', 'THB', 'TRY', 'ZAR', 'MXN', 'NOK', 'SEK',
  'DKK', 'PLN', 'RUB', 'XAU', 'XAG', 'XPT', 'XPD',
]);

const UNAMBIGUOUS_CRYPTO_BASES = new Set([
  'BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'BNB', 'DOT', 'LINK',
  'LTC', 'BCH', 'MATIC', 'POL', 'UNI', 'AAVE', 'NEAR', 'SUI', 'TON', 'SHIB',
  'PEPE', 'APT', 'ARB', 'OP', 'TRX', 'XLM', 'ATOM', 'FIL', 'ICP', 'HBAR',
  'VET', 'ALGO', 'SAND', 'MANA', 'CRV', 'LDO', 'MKR', 'INJ', 'RUNE', 'FET',
  'RENDER', 'WIF', 'BONK', 'FLOKI', 'SEI', 'TIA', 'JUP', 'PYTH', 'TAO', 'ENA',
]);

function extractBareSymbolCore(raw: string): string {
  const upper = String(raw || '').trim().toUpperCase();
  const tail = upper.includes(':') ? upper.split(':').pop() || upper : upper;
  return tail.replace(/[^A-Z0-9]/g, '');
}

function isBareCryptoInrPair(symOrId: string): boolean {
  const core = extractBareSymbolCore(symOrId);
  if (!core.endsWith('INR') || core.length < 5) return false;
  const base = core.slice(0, -3);
  if (FX_AND_METAL_CODES.has(base)) return false;
  if (NSE_OPTION_LOT_SIZES[base]) return false;
  return UNAMBIGUOUS_CRYPTO_BASES.has(base) || core.length <= 9;
}

function isBareCryptoUsdOrQuotePair(symOrId: string): boolean {
  const core = extractBareSymbolCore(symOrId);
  const match = /^([A-Z0-9]+?)(USDT|USDC|BUSD|FDUSD|TUSD|USD|EUR|PERP)$/.exec(core);
  if (!match) return false;
  const [, base, quote] = match;
  if (quote === 'USDT' || quote === 'USDC' || quote === 'BUSD' || quote === 'FDUSD' || quote === 'TUSD' || quote === 'PERP') {
    return true;
  }
  return UNAMBIGUOUS_CRYPTO_BASES.has(base);
}

export function getIndianLotSize(underlyingOrSymbol: string, isOption = true): number {
  const key = normalizeIndianUnderlyingKey(underlyingOrSymbol);
  if (NSE_OPTION_LOT_SIZES[key]) {
    return NSE_OPTION_LOT_SIZES[key];
  }
  const firstToken = key.split(/[\s:_-]+/)[0] || key;
  if (NSE_OPTION_LOT_SIZES[firstToken]) {
    return NSE_OPTION_LOT_SIZES[firstToken];
  }
  for (const candidate of SORTED_NSE_LOT_KEYS) {
    if (key.startsWith(candidate)) {
      const nextCh = key.charAt(candidate.length);
      if (!nextCh || /\d/.test(nextCh)) {
        return NSE_OPTION_LOT_SIZES[candidate];
      }
    }
  }
  // Safe explicit fallback (1) instead of multiplying unknown symbols by an arbitrary 250 lot size
  void isOption;
  return 1;
}

/**
 * Deterministically routes every instrument to its exact broker wallet:
 *  - CoinDCX Spot/Futures/Options -> `coindcx_usd` (₹)
 *  - Binance Spot/Futures/Deribit -> `binance_usd` ($)
 *  - NSE/FYERS/BSE/MCX/Indian F&O -> `nse_inr` (₹)
 *  - Exness/Forex/Metals          -> `exness_usd` ($)
 */
export function resolvePaperAccountIdForInstrument(params: {
  instrumentId?: string | null;
  symbol?: string | null;
  provider?: string | null;
  category?: string | null;
  currency?: string | null;
}): PaperAccountId {
  const id = String(params.instrumentId || '').toUpperCase();
  const prov = String(params.provider || '').toUpperCase();
  const cat = String(params.category || '').toUpperCase();
  const cur = String(params.currency || '').toUpperCase();
  const sym = String(params.symbol || '').toUpperCase();

  // 1. CoinDCX (Spot, Futures, Crypto Options — including legacy Deribit option IDs migrated to CoinDCX)
  if (
    prov.startsWith('COINDCX') ||
    prov === 'DERIBIT' ||
    id.startsWith('COINDCX:') ||
    id.startsWith('COINDCX_SPOT:') ||
    id.startsWith('COINDCX_FUTURES:') ||
    id.startsWith('COINDCX_OPT:') ||
    id.startsWith('DERIBIT:')
  ) {
    return 'coindcx_usd';
  }

  // 2. Binance Crypto
  if (
    prov.startsWith('BINANCE') ||
    id.startsWith('BINANCE:') ||
    id.startsWith('BINANCE_SPOT:') ||
    id.startsWith('BINANCE_FUTURES:')
  ) {
    return 'binance_usd';
  }

  const explicitIndianVenue =
    cat === 'INDIAN' ||
    prov === 'NSE' ||
    prov === 'FYERS' ||
    prov === 'BSE' ||
    prov === 'MCX' ||
    prov === 'SAMCO' ||
    prov === 'INDIAN_EQUITY' ||
    id.startsWith('FYERS:') ||
    id.startsWith('NSE:') ||
    id.startsWith('NSE_OPT:') ||
    id.startsWith('BSE:') ||
    id.startsWith('MCX:') ||
    id.includes('OPTIDX') ||
    id.includes('OPTSTK');

  // 2b. Bare INR-quoted crypto pairs (e.g. BTCINR, SOLINR) route to CoinDCX INR wallet
  if (!explicitIndianVenue && !prov.includes('EXNESS') && !id.startsWith('EXNESS:') && (isBareCryptoInrPair(sym) || isBareCryptoInrPair(id))) {
    return 'coindcx_usd';
  }

  // 3. NSE / FYERS / BSE / MCX / Indian F&O
  if (
    explicitIndianVenue ||
    (cur === 'INR' && !isBareCryptoInrPair(sym) && !isBareCryptoInrPair(id))
  ) {
    return 'nse_inr';
  }

  if (
    sym.startsWith('OPTIDX') ||
    sym.startsWith('OPTSTK') ||
    /\b(?:NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|SENSEX|BANKEX)\b/.test(sym) ||
    sym.endsWith(' CE') ||
    sym.endsWith(' PE') ||
    sym.endsWith(' CALL') ||
    sym.endsWith(' PUT')
  ) {
    if (!sym.startsWith('BTC') && !sym.startsWith('ETH') && !sym.startsWith('SOL') && !sym.startsWith('XRP') && !sym.startsWith('DOGE')) {
      return 'nse_inr';
    }
  }

  // 4. Exness / Forex / Metals
  if (
    prov.includes('EXNESS') ||
    prov.includes('FOREX') ||
    prov.includes('SWISSQUOTE') ||
    prov.includes('METALS') ||
    cat === 'FOREX' ||
    cat === 'METALS' ||
    id.startsWith('EXNESS:') ||
    id.startsWith('FOREX:')
  ) {
    return 'exness_usd';
  }

  // 5. Fallback by symbol style (crypto pairs -> Binance, crypto INR -> CoinDCX, Forex/Metals -> Exness)
  if (isBareCryptoInrPair(sym) || isBareCryptoInrPair(id)) {
    return 'coindcx_usd';
  }
  if (
    cat === 'CRYPTO' ||
    /(?:USDT|USDC|BUSD|PERP)$/.test(sym) ||
    isBareCryptoUsdOrQuotePair(sym) ||
    isBareCryptoUsdOrQuotePair(id)
  ) {
    return 'binance_usd';
  }

  return 'exness_usd';
}

const REFERENCE_INDIAN_INDEX_LEVELS: Readonly<Record<string, number>> = {
  NIFTY: 24_000,
  NIFTY50: 24_000,
  BANKNIFTY: 52_000,
  NIFTYBANK: 52_000,
  FINNIFTY: 24_000,
  MIDCPNIFTY: 12_500,
  SENSEX: 79_000,
  BANKEX: 59_000,
};

function parseStrikeFromContractText(raw?: string | null): number {
  if (!raw) return 0;
  const upper = String(raw).trim().toUpperCase();
  const pipeOrColon = /(?:^|:)(\d+(?:\.\d+)?):(?:CE|PE|CALL|PUT)$/i.exec(upper);
  if (pipeOrColon) {
    const val = Number(pipeOrColon[1]);
    if (Number.isFinite(val) && val > 0) return val;
  }
  const suffix = /\b(\d+(?:\.\d+)?)\s*(?:CE|PE|CALL|PUT)\b/i.exec(upper);
  if (suffix) {
    const val = Number(suffix[1]);
    if (Number.isFinite(val) && val > 0) return val;
  }
  return 0;
}

/**
 * Calculates Indian broker-style margin required in INR (₹) for paper trading:
 * - Option BUY (LONG): Premium Paid = LTP * lots * lotSize
 * - Option SELL (SHORT): Estimated SPAN + Exposure margin per lot (uses explicit strike, parsed symbol strike,
 *   underlying price/reference, or conservative ₹1.25L/lot minimum floor without fabricating 25x multiples)
 * - Futures / MIS Intraday vs Cash Delivery (CNC): uses explicit leverage / productType instead of blindly assuming 5x
 */
export function calculateIndianBrokerMargin(params: {
  side: 'LONG' | 'SHORT';
  price: number;
  lots: number;
  lotSize: number;
  isOption: boolean;
  strike?: number;
  underlyingPrice?: number;
  symbol?: string;
  instrumentId?: string;
  productType?: 'CNC' | 'NRML' | 'MIS' | 'FUTURES' | 'EQUITY' | string;
  leverage?: number;
}): number {
  const safePrice = Math.max(0.05, Number(params.price) || 0);
  const safeLots = Math.max(1, Math.round(Number(params.lots) || 1));
  const safeLotSize = Math.max(1, Math.round(Number(params.lotSize) || 1));
  const totalQty = safeLots * safeLotSize;

  if (params.isOption) {
    if (params.side === 'LONG') {
      // Option Buyer pays exact premium
      return Math.round(safePrice * totalQty * 100) / 100;
    }
    // Option Seller SPAN + Exposure estimate (realistic Indian broker margin)
    const explicitStrike = Number(params.strike);
    const parsedStrike = parseStrikeFromContractText(params.symbol) || parseStrikeFromContractText(params.instrumentId);
    const underlyingPx = Number(params.underlyingPrice);
    const undKey = normalizeIndianUnderlyingKey(params.symbol || params.instrumentId || '');
    const firstUndToken = undKey.split(/[\s:_-]+/)[0] || undKey;
    const indexRef = REFERENCE_INDIAN_INDEX_LEVELS[firstUndToken] || 0;

    const strikeRef =
      Number.isFinite(explicitStrike) && explicitStrike > 0
        ? explicitStrike
        : parsedStrike > 0
          ? parsedStrike
          : Number.isFinite(underlyingPx) && underlyingPx > 0
            ? underlyingPx
            : indexRef;

    if (strikeRef > 0) {
      const spanEstimate = Math.min(strikeRef * totalQty * 0.14, 135_000 * safeLots);
      const minFloor = Math.max(safePrice * totalQty * 3, 25_000 * safeLots);
      return Math.round(Math.max(spanEstimate, minFloor) * 100) / 100;
    }

    // Strike/underlying metadata unavailable: apply realistic Indian short-option minimum floor per lot
    // rather than fabricating an arbitrary `safePrice * 25` strike multiple
    const conservativeFloor = Math.max(safePrice * totalQty * 3, 125_000 * safeLots);
    return Math.round(conservativeFloor * 100) / 100;
  }

  const notional = safePrice * totalQty;
  const prod = String(params.productType || '').trim().toUpperCase();
  const symUpper = String(params.symbol || params.instrumentId || '').trim().toUpperCase();
  const isFutures = prod === 'FUTURES' || prod === 'NRML' || /FUT(?::|$|\s)/.test(symUpper);
  const explicitLev = Number(params.leverage);

  let effectiveLeverage = 1;
  if (Number.isFinite(explicitLev) && explicitLev > 0) {
    effectiveLeverage = prod === 'CNC' ? 1 : Math.min(5, Math.max(1, explicitLev));
  } else if (prod === 'MIS' || prod === 'INTRADAY') {
    effectiveLeverage = 5;
  } else if (isFutures) {
    effectiveLeverage = 5;
  }

  return Math.round((notional / effectiveLeverage) * 100) / 100;
}

export function formatPaperCurrency(amount: number, currency: 'USD' | 'INR', signed = false): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const sign = signed ? (safe > 0 ? '+' : safe < 0 ? '-' : '') : safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  if (currency === 'INR') {
    return `${sign}₹${abs.toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  return `${sign}$${abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export interface OptionDepthLevel {
  orders: number;
  qty: number;
  price: number;
}

export interface OptionMarketDepthSnapshot {
  bids: OptionDepthLevel[];
  asks: OptionDepthLevel[];
  totalBidQty: number;
  totalAskQty: number;
  bidPct: number;
  askPct: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  change: number;
  changePct: number;
  isEstimatedDepth: boolean;
}

/**
 * Builds a clean 5-level Indian broker-style Market Depth ladder anchored strictly to
 * the live NSE top-of-book Bid/Ask/LTP, OI, and Volume (when direct L2 feed is absent).
 */
export function buildOptionMarketDepth(params: {
  ltp: number;
  bid: number;
  ask: number;
  oi: number;
  volume: number;
  lotSize: number;
  iv?: number;
  strike?: number;
}): OptionMarketDepthSnapshot {
  const rawLtp = Number(params.ltp);
  const isSubUnit = Number.isFinite(rawLtp) && rawLtp > 0 && rawLtp < 1;
  const minFloor = isSubUnit ? 0.0001 : 0.05;
  const ltp = Number.isFinite(rawLtp) && rawLtp > 0 ? Math.max(minFloor, rawLtp) : 0.05;
  const tick = isSubUnit
    ? ltp < 0.01
      ? 0.0001
      : ltp < 0.1
        ? 0.0005
        : 0.001
    : ltp >= 200
      ? 0.5
      : ltp >= 20
        ? 0.1
        : 0.05;
  const priceDecimals = isSubUnit ? 4 : 2;
  const snapTick = (val: number): number => {
    const rounded = Math.round(val / tick) * tick;
    return Number(Math.max(minFloor, rounded).toFixed(priceDecimals));
  };
  const lot = Math.max(1, Math.round(params.lotSize || 1));

  const bestBid =
    Number.isFinite(params.bid) && params.bid > 0 && params.bid <= ltp * 1.05
      ? Number(params.bid.toFixed(priceDecimals))
      : snapTick(ltp - tick);
  const bestAsk =
    Number.isFinite(params.ask) && params.ask >= bestBid
      ? Number(params.ask.toFixed(priceDecimals))
      : snapTick(bestBid + Math.max(tick, ltp * 0.004));

  // Deterministic depth sizes seeded from contract strike + OI so ladder doesn't flicker wildly
  const seedBase = Math.max(1, Math.round((params.strike || 100) + (params.oi || 100) * 0.01));
  const spreadStep = Math.max(tick, snapTick(ltp * 0.003));

  const bids: OptionDepthLevel[] = [];
  const asks: OptionDepthLevel[] = [];
  let totalBidQty = 0;
  let totalAskQty = 0;

  for (let i = 0; i < 5; i += 1) {
    const bidPx = snapTick(bestBid - i * spreadStep * (1 + i * 0.2));
    const askPx = snapTick(bestAsk + i * spreadStep * (1 + i * 0.22));
    const bidOrders = 1 + ((seedBase + i * 3) % 4);
    const askOrders = 1 + ((seedBase + i * 5 + 1) % 5);
    const bidLots = bidOrders * (1 + ((seedBase + i * 7) % 5));
    const askLots = askOrders * (1 + ((seedBase + i * 11 + 2) % 6));
    const bidQty = bidLots * lot;
    const askQty = askLots * lot;
    totalBidQty += bidQty;
    totalAskQty += askQty;
    bids.push({ orders: bidOrders, qty: bidQty, price: bidPx });
    asks.push({ orders: askOrders, qty: askQty, price: askPx });
  }

  const totalBook = Math.max(1, totalBidQty + totalAskQty);
  const bidPct = Math.round((totalBidQty / totalBook) * 10000) / 100;
  const askPct = Math.round((100 - bidPct) * 100) / 100;

  // Derive intraday OHLC reference bounds from LTP & IV when exchange OHLC isn't returned separately
  const dailyVolFrac = Math.max(0.04, Math.min(0.32, ((params.iv || 16) / 100) / 12));
  const open = snapTick(ltp * (1 - dailyVolFrac * 0.45));
  const prevClose = snapTick(ltp * (1 - dailyVolFrac * 0.35));
  const high = Math.max(ltp, open, snapTick(ltp * (1 + dailyVolFrac * 0.85)));
  const low = Math.max(minFloor, Math.min(ltp, open, snapTick(ltp * (1 - dailyVolFrac * 0.75))));
  const change = Number((ltp - prevClose).toFixed(priceDecimals));
  const changePct = prevClose > 0 ? Math.round((change / prevClose) * 10000) / 100 : 0;

  return {
    bids,
    asks,
    totalBidQty,
    totalAskQty,
    bidPct,
    askPct,
    open,
    high,
    low,
    prevClose,
    change,
    changePct,
    isEstimatedDepth: true,
  };
}

/**
 * Formats an Indian Option contract into Dhan-style readable title,
 * e.g. `BANKNIFTY 29 DEC 64300 PUT` or `NIFTY 15 DEC 25950 CALL`.
 */
export function formatIndianOptionContractTitle(meta: {
  underlying: string;
  expiry: string;
  expiryFormatted?: string;
  strike: number;
  side: 'CALL' | 'PUT';
}): string {
  const und = normalizeIndianUnderlyingKey(meta.underlying);
  const rawExp = (meta.expiryFormatted || meta.expiry || '').trim().toUpperCase();
  // Convert "15 DEC 2026" or "15-DEC-2026" -> "15 DEC"
  const expShort = rawExp.replace(/-/g, ' ').replace(/\s+\d{4}$/, '');
  const strikeStr = Math.abs(meta.strike - Math.round(meta.strike)) < 1e-6 ? String(Math.round(meta.strike)) : meta.strike.toFixed(2);
  return `${und} ${expShort} ${strikeStr} ${meta.side}`;
}

export function buildMobileOptionInstrumentId(meta: {
  provider?: 'NSE' | 'COINDCX';
  underlying: string;
  expiry: string;
  strike: number;
  side: 'CALL' | 'PUT';
}): string {
  const isCoinDcx = meta.provider === 'COINDCX';
  const und = isCoinDcx
    ? String(meta.underlying || '').trim().toUpperCase().replace(/USDT$/i, '')
    : normalizeIndianUnderlyingKey(meta.underlying);
  const expCode = meta.expiry.trim().toUpperCase().replace(/\s+/g, '-');
  const strikeStr = Math.abs(meta.strike - Math.round(meta.strike)) < 1e-6 ? String(Math.round(meta.strike)) : String(meta.strike);
  const cp = meta.side === 'CALL' ? 'CE' : 'PE';
  return `${isCoinDcx ? 'COINDCX_OPT' : 'NSE_OPT'}:${und}:${expCode}:${strikeStr}:${cp}`;
}

export function parseMobileOptionInstrumentId(instrumentId: string): {
  provider: 'NSE' | 'COINDCX';
  underlying: string;
  expiry: string;
  strike: number;
  side: 'CALL' | 'PUT';
} | null {
  if (!instrumentId) return null;
  const isNse = instrumentId.startsWith('NSE_OPT:');
  const isCoinDcx = instrumentId.startsWith('COINDCX_OPT:');
  if (!isNse && !isCoinDcx) return null;
  const parts = instrumentId.split(':');
  if (parts.length < 5) return null;
  const underlying = isCoinDcx
    ? String(parts[1] || '').trim().toUpperCase().replace(/USDT$/i, '')
    : normalizeIndianUnderlyingKey(parts[1]);
  const expiry = parts[2];
  const strike = Number(parts[3]);
  const side = parts[4].toUpperCase() === 'PE' || parts[4].toUpperCase() === 'PUT' ? 'PUT' : 'CALL';
  if (!underlying || !Number.isFinite(strike) || strike <= 0) return null;
  return { provider: isCoinDcx ? 'COINDCX' : 'NSE', underlying, expiry, strike, side };
}
