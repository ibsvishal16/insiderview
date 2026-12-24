/**
 * Exchange Specification Registry & Pricing Rules Engine
 * Supports:
 * - INDIAN_MARKET (NSE / BSE / MCX via Fyers) in ₹ INR
 * - EXNESS (Forex & Metals CFDs) with Standard/Mini/Micro Lots & Raw Commissions in $ USD
 * - BINANCE_SPOT (Base crypto units, 0.1% maker/taker fee, $5 min notional)
 * - DERIBIT_OPTIONS / CRYPTO_OPTIONS (Contract units, Strike, Expiry, Black-Scholes Greeks)
 * - DERIBIT_FUTURES (Deribit perpetual & dated Futures / historical contract compatibility)
 */

import { Instrument, LiveBrokerId, PaperBrokerProfile } from '../../types/market';

export type ExchangeType =
  | 'INDIAN_MARKET'
  | 'EXNESS'
  | 'COINDCX_SPOT'
  | 'COINDCX_FUTURES'
  | 'BINANCE_SPOT'
  | 'DERIBIT_FUTURES'
  | 'BINANCE_OPTIONS'
  | 'GENERIC';

export interface ExchangeSpecification {
  exchangeType: ExchangeType;
  currency: 'INR' | 'USD' | string;
  currencySymbol: '₹' | '$' | string;
  unitLabel: string; // e.g. 'Lots', 'Shares', 'BTC', 'Contracts'
  defaultQty: number;
  minStep: number;
  contractMultiplier: number;
  typicalSpreadPips: number;
  pipSize: number;
  minNotional: number;
  makerFeeRate: number; // e.g. 0.001 for 0.1%
  takerFeeRate: number;
  fixedFeePerOrder: number; // e.g. ₹20 for Indian brokers, $3.5 for Exness raw
  regulatoryTaxRate: number; // STT, turnover, GST
  lotPresets: number[];
}

export const INDIAN_INDEX_LOT_SIZES: Record<string, number> = {
  NIFTY: 75,
  NIFTY50: 75,
  BANKNIFTY: 30,
  NIFTYBANK: 30,
  FINNIFTY: 65,
  MIDCPNIFTY: 120,
  NIFTYNXT50: 25,
  SENSEX: 20,
  BANKEX: 30,
};

export const INDIAN_FO_EQUITY_LOT_SIZES: Record<string, number> = {
  RELIANCE: 500,
  TCS: 175,
  HDFCBANK: 550,
  ICICIBANK: 700,
  INFY: 400,
  SBIN: 750,
  BHARTIARTL: 475,
  ITC: 1600,
  TATAMOTORS: 550,
  MARUTI: 50,
  BAJFINANCE: 125,
  LT: 150,
};

export interface OptionLotMeta {
  lotSize: number;
  unitLabel: string;
  venueLabel: 'NSE' | 'COINDCX';
  minStep: number;
  defaultLots: number;
  isIntegerLots: boolean;
}

/**
 * Resolves the authoritative 1-Lot / 1-Contract share or unit size across NSE and CoinDCX Crypto options.
 */
export function resolveOptionLotMeta(params: {
  underlying?: string;
  provider?: string;
  contractSymbol?: string;
  backendMultiplier?: number;
}): OptionLotMeta {
  const prov = (params.provider || '').trim().toUpperCase();
  const rawUnd = (params.underlying || '').trim().toUpperCase().replace(/(?:-EQ|-INDEX|USDT|USDC|USD)$/i, '');
  const cleanUnd = rawUnd === 'NIFTY50' ? 'NIFTY' : rawUnd === 'NIFTYBANK' ? 'BANKNIFTY' : rawUnd;
  const contractSym = (params.contractSymbol || '').trim().toUpperCase();

  const isNse =
    prov === 'NSE' ||
    prov === 'FYERS' ||
    prov === 'INDIAN_MARKET' ||
    contractSym.startsWith('NSE:') ||
    contractSym.startsWith('BSE:') ||
    contractSym.startsWith('OPTIDX') ||
    contractSym.startsWith('OPTSTK') ||
    Boolean(INDIAN_INDEX_LOT_SIZES[cleanUnd] || INDIAN_FO_EQUITY_LOT_SIZES[cleanUnd]);

  if (isNse) {
    const backendLot =
      typeof params.backendMultiplier === 'number' && Number.isFinite(params.backendMultiplier) && params.backendMultiplier > 0
        ? params.backendMultiplier
        : undefined;
    const mappedLot = INDIAN_INDEX_LOT_SIZES[cleanUnd] ?? INDIAN_FO_EQUITY_LOT_SIZES[cleanUnd];
    const lotSize = backendLot ?? mappedLot ?? 1;
    return {
      lotSize,
      unitLabel: 'Shares',
      venueLabel: 'NSE',
      minStep: 1,
      defaultLots: 1,
      isIntegerLots: true,
    };
  }

  let lotSize = 1;
  if (cleanUnd === 'ETH') {
    lotSize = 0.1;
  } else if (
    typeof params.backendMultiplier === 'number' &&
    Number.isFinite(params.backendMultiplier) &&
    params.backendMultiplier > 0
  ) {
    lotSize = params.backendMultiplier;
  }
  return {
    lotSize,
    unitLabel: cleanUnd || 'Contracts',
    venueLabel: 'COINDCX',
    minStep: 0.1,
    defaultLots: 1,
    isIntegerLots: false,
  };
}

export const MCX_COMMODITY_LOT_SIZES: Record<string, number> = {
  CRUDEOIL: 100, // 100 Barrels
  CRUDEOILM: 10,
  GOLD: 100, // 100 grams
  GOLDM: 10,
  SILVER: 30, // 30 kg
  SILVERM: 5,
  SILVERMIC: 1,
  NATURALGAS: 1250, // 1250 mmBtu
  COPPER: 2500, // 2500 kg
};

/**
 * Resolves the exchange specification based on the instrument metadata and active symbol.
 */
export function getExchangeSpecification(
  instrument?: Partial<Instrument> | null,
  symbol?: string
): ExchangeSpecification {
  const rawSym = (symbol || instrument?.symbol || '').toUpperCase();
  const rawId = (instrument?.id || '').toUpperCase();
  const sym = rawSym;
  const cleanSym = rawSym.replace(/^(?:BINANCE_SPOT:|BINANCE_FUTURES:|BINANCE:|COINDCX_SPOT:|COINDCX_FUTURES:|COINDCX:|EXNESS_API:|EXNESS:|DERIBIT:|FYERS:|NSE:|BSE:|MCX:)(?:SPOT:|FUTURES:|OPTIONS:|FOREX:|INDEX:|STOCK:)?/i, '');
  const provider = (instrument?.dataProvider || '').toUpperCase();
  const category = (instrument?.assetCategory || '').toUpperCase();
  const productType = (instrument?.productType || '').toUpperCase();

  // 1. Indian Markets (Fyers, NSE, BSE, MCX)
  const isExplicitNonIndian =
    provider.startsWith('BINANCE') ||
    provider.startsWith('COINDCX') ||
    provider === 'EXNESS' ||
    provider === 'EXNESS_API' ||
    provider === 'DERIBIT' ||
    /^(?:BINANCE|BINANCE_SPOT|BINANCE_FUTURES|COINDCX|COINDCX_SPOT|COINDCX_FUTURES|EXNESS|EXNESS_API|DERIBIT):/.test(rawSym) ||
    /^(?:BINANCE|BINANCE_SPOT|BINANCE_FUTURES|COINDCX|COINDCX_SPOT|COINDCX_FUTURES|EXNESS|EXNESS_API|DERIBIT):/.test(rawId);

  const isIndian =
    !isExplicitNonIndian &&
    (provider === 'FYERS' ||
      category === 'INDIAN_EQUITY' ||
      category === 'INDIAN_FNO' ||
      /^(?:NSE|BSE|MCX|FYERS):/.test(rawSym) ||
      /^(?:NSE|BSE|MCX|FYERS):/.test(rawId) ||
      sym.startsWith('NSE_') ||
      sym.startsWith('BSE_') ||
      sym.startsWith('MCX_') ||
      Object.keys(INDIAN_INDEX_LOT_SIZES).some((idx) => cleanSym.includes(idx)) ||
      ['RELIANCE', 'TCS', 'INFY', 'HDFCBANK', 'ICICIBANK', 'SBIN', 'TATAMOTORS'].some((s) => cleanSym.includes(s)));

  if (isIndian) {
    let contractMultiplier = 1;
    let unitLabel = 'Shares';
    let defaultQty = 1;
    let minStep = 1;
    let presets = [1, 5, 10, 25, 50, 100];

    // Check Index Futures/Options (longest keys first so NIFTY50/NIFTYNXT50/BANKNIFTY don't match NIFTY)
    const isIndianDerivatives =
      detectIndianFeeSegment(rawSym) !== 'EQUITY' ||
      detectIndianFeeSegment(rawId) !== 'EQUITY' ||
      category === 'INDIAN_FNO' ||
      productType === 'OPTIONS' ||
      productType === 'FUTURES';

    for (const [idx, lotSize] of Object.entries(INDIAN_INDEX_LOT_SIZES).sort((a, b) => b[0].length - a[0].length)) {
      if (sym.includes(idx)) {
        contractMultiplier = lotSize;
        unitLabel = 'Lots';
        defaultQty = 1;
        minStep = 1;
        presets = [1, 2, 3, 5, 10];
        break;
      }
    }

    // Check Indian F&O Equity Options/Futures lot sizes (keep Cash Equity at 1 share)
    if (contractMultiplier === 1 && isIndianDerivatives) {
      for (const [eqSym, lotSize] of Object.entries(INDIAN_FO_EQUITY_LOT_SIZES)) {
        if (cleanSym.includes(eqSym) || sym.includes(eqSym)) {
          contractMultiplier = lotSize;
          unitLabel = 'Lots';
          defaultQty = 1;
          minStep = 1;
          presets = [1, 2, 3, 5, 10];
          break;
        }
      }
    }

    // Check MCX Commodities (longest keys first so SILVERMIC/SILVERM/GOLDM/CRUDEOILM match before base names,
    // and require derivatives/MCX context so cash equity ETFs like GOLDBEES/SILVERBEES keep 1-share multiplier)
    const isMcxOrCommodityDeriv =
      isIndianDerivatives ||
      rawSym.startsWith('MCX:') ||
      rawId.startsWith('MCX:') ||
      sym.startsWith('MCX_');
    if (contractMultiplier === 1 && isMcxOrCommodityDeriv) {
      for (const [comm, lotSize] of Object.entries(MCX_COMMODITY_LOT_SIZES).sort((a, b) => b[0].length - a[0].length)) {
        if (sym.includes(comm)) {
          contractMultiplier = lotSize;
          unitLabel = 'Lots';
          defaultQty = 1;
          minStep = 1;
          presets = [1, 2, 5, 10];
          break;
        }
      }
    }

    return {
      exchangeType: 'INDIAN_MARKET',
      currency: 'INR',
      currencySymbol: '₹',
      unitLabel,
      defaultQty,
      minStep,
      contractMultiplier,
      typicalSpreadPips: 0.05,
      pipSize: 0.05,
      minNotional: 100, // ₹100
      makerFeeRate: 0,
      takerFeeRate: 0,
      fixedFeePerOrder: 20, // Flat ₹20 brokerage
      regulatoryTaxRate: 0.00035, // STT + NSE turnover + GST approx
      lotPresets: presets,
    };
  }

  // 2. Crypto Options (CoinDCX / Deribit)
  const isOption =
    category === 'OPTIONS' ||
    category === 'CRYPTO_OPTIONS' ||
    productType === 'OPTIONS' ||
    rawSym.startsWith('OPTION:') ||
    rawId.startsWith('OPTION:') ||
    rawId.startsWith('COINDCX:OPTIONS:') ||
    rawId.startsWith('COINDCX_OPT:') ||
    rawId.startsWith('DERIBIT:OPTIONS:') ||
    cleanSym.startsWith('C-') ||
    cleanSym.startsWith('P-') ||
    cleanSym.endsWith('-C') ||
    cleanSym.endsWith('-P') ||
    cleanSym.includes('-CALL-') ||
    cleanSym.includes('-PUT-') ||
    cleanSym.includes('_C_') ||
    cleanSym.includes('_P_');

  if (isOption) {
    let optionMult = 1.0;
    if (cleanSym.includes('ETH')) {
      optionMult = 0.1;
    }

    return {
      exchangeType: 'BINANCE_OPTIONS',
      currency: 'USD',
      currencySymbol: '$',
      unitLabel: 'Contracts',
      defaultQty: 1,
      minStep: 0.1,
      contractMultiplier: optionMult,
      typicalSpreadPips: 1.0,
      pipSize: 0.1,
      minNotional: 1.0,
      makerFeeRate: 0.0002, // 0.02% underlying index fee
      takerFeeRate: 0.0003, // 0.03% underlying index fee (capped at 10% of premium)
      fixedFeePerOrder: 0,
      regulatoryTaxRate: 0,
      lotPresets: [1, 2, 5, 10, 25],
    };
  }

  // 3. Exness (Forex, Metals, Oil & Crypto CFDs)
  const isForex =
    category === 'FOREX' ||
    productType === 'FOREX' ||
    provider === 'EXNESS_API' ||
    provider === 'EXNESS' ||
    rawId.startsWith('EXNESS:') ||
    rawId.startsWith('EXNESS_API:') ||
    /^(EUR|GBP|USD|AUD|NZD|CAD|CHF|JPY)[A-Z]{3}$/.test(cleanSym) ||
    cleanSym === 'XAUUSD' ||
    cleanSym === 'XAGUSD' ||
    cleanSym === 'USOIL' ||
    cleanSym === 'UKOIL';

  if (isForex) {
    const isCryptoCfd = /^(BTC|ETH|SOL|XRP|BNB|ADA|DOGE|LTC|AVAX)(USD|USDT)$/.test(cleanSym);
    let contractMultiplier = 100000; // Standard 100k base currency per 1.0 lot
    let pipSize = 0.0001;
    let typicalSpread = 0.8; // 0.8 pips typical
    let fixedCommission = 3.5; // $3.50/lot Exness Raw commission per side

    if (isCryptoCfd) {
      contractMultiplier = 1; // 1 coin per 1.0 CFD lot
      pipSize = 0.01;
      typicalSpread = cleanSym.startsWith('BTC') ? 2500 : 50; // $25 spread on BTCUSD, $0.50 on alt CFDs
      fixedCommission = 0; // Exness crypto CFDs are spread-only
    } else if (cleanSym.includes('JPY')) {
      pipSize = 0.01;
      typicalSpread = 1.0;
    } else if (cleanSym === 'XAUUSD') {
      contractMultiplier = 100; // 100 Troy Oz per lot
      pipSize = 0.01;
      typicalSpread = 15; // 15 pips * 0.01 = $0.15 typical spread
    } else if (cleanSym === 'XAGUSD') {
      contractMultiplier = 5000;
      pipSize = 0.001;
      typicalSpread = 20; // $0.02 spread
    } else if (cleanSym === 'USOIL' || cleanSym === 'UKOIL') {
      contractMultiplier = 1000; // 1000 barrels
      pipSize = 0.01;
      typicalSpread = 3; // $0.03 spread
    }

    return {
      exchangeType: 'EXNESS',
      currency: 'USD',
      currencySymbol: '$',
      unitLabel: 'Lots',
      defaultQty: 0.1,
      minStep: 0.01,
      contractMultiplier,
      typicalSpreadPips: typicalSpread,
      pipSize,
      minNotional: 1.0,
      makerFeeRate: 0,
      takerFeeRate: 0,
      fixedFeePerOrder: fixedCommission,
      regulatoryTaxRate: 0,
      lotPresets: [0.01, 0.05, 0.1, 0.5, 1.0, 5.0],
    };
  }

  // 4. Crypto Futures (Deribit, Binance Futures, CoinDCX Futures)
  const isCryptoFutures =
    (provider === 'DERIBIT' && (productType === 'FUTURES' || cleanSym.includes('PERPETUAL'))) ||
    productType === 'FUTURES' ||
    category === 'FUTURES' ||
    rawId.includes(':FUTURES:') ||
    rawId.includes('_FUTURES:') ||
    rawSym.includes(':FUTURES:') ||
    cleanSym.includes('PERPETUAL') ||
    cleanSym.includes('PERP');
  const isCoinDcxVenue =
    provider.startsWith('COINDCX') ||
    rawId.startsWith('COINDCX:') ||
    rawId.startsWith('COINDCX_') ||
    rawSym.startsWith('COINDCX:') ||
    rawSym.startsWith('COINDCX_');
  const isInrQuotedCrypto =
    isCoinDcxVenue &&
    (instrument?.quoteCurrency?.toUpperCase() === 'INR' || cleanSym.endsWith('INR'));
  const baseAsset = cleanSym.replace(/(-PERPETUAL|USDT|BUSD|USDC|INR|BTC|FDUSD|_PERP)$/, '') || 'BTC';

  if (isCoinDcxVenue && isCryptoFutures) {
    return {
      exchangeType: 'COINDCX_FUTURES',
      currency: isInrQuotedCrypto ? 'INR' : 'USD',
      currencySymbol: isInrQuotedCrypto ? '₹' : '$',
      unitLabel: baseAsset,
      defaultQty: 0.1,
      minStep: 0.001,
      contractMultiplier: 1,
      typicalSpreadPips: isInrQuotedCrypto ? 1 : 0.01,
      pipSize: instrument?.pipSize && instrument.pipSize > 0 ? instrument.pipSize : isInrQuotedCrypto ? 1 : 0.01,
      minNotional: isInrQuotedCrypto ? 100.0 : 5.0,
      makerFeeRate: 0.0002, // CoinDCX Futures 0.02% maker
      takerFeeRate: 0.0005, // CoinDCX Futures 0.05% taker (+ 18% GST on fee)
      fixedFeePerOrder: 0,
      regulatoryTaxRate: 0,
      lotPresets: [0.001, 0.01, 0.05, 0.1, 0.5, 1.0],
    };
  }

  if (isCryptoFutures) {
    return {
      exchangeType: 'DERIBIT_FUTURES',
      currency: isInrQuotedCrypto ? 'INR' : 'USD',
      currencySymbol: isInrQuotedCrypto ? '₹' : '$',
      unitLabel: provider === 'DERIBIT' ? 'Contracts' : baseAsset,
      defaultQty: provider === 'DERIBIT' ? 10 : 0.1,
      minStep: provider === 'DERIBIT' ? 1 : 0.001,
      contractMultiplier: 1,
      typicalSpreadPips: 0.01,
      pipSize: instrument?.pipSize && instrument.pipSize > 0 ? instrument.pipSize : 0.01,
      minNotional: isInrQuotedCrypto ? 100.0 : 5.0,
      makerFeeRate: 0.0002,
      takerFeeRate: 0.0005,
      fixedFeePerOrder: 0,
      regulatoryTaxRate: 0,
      lotPresets: provider === 'DERIBIT' ? [1, 10, 50, 100, 500] : [0.001, 0.01, 0.05, 0.1, 0.5, 1.0],
    };
  }

  if (isCoinDcxVenue) {
    return {
      exchangeType: 'COINDCX_SPOT',
      currency: isInrQuotedCrypto ? 'INR' : 'USD',
      currencySymbol: isInrQuotedCrypto ? '₹' : '$',
      unitLabel: baseAsset,
      defaultQty: 0.1,
      minStep: 0.0001,
      contractMultiplier: 1,
      typicalSpreadPips: isInrQuotedCrypto ? 1 : 0.01,
      pipSize: instrument?.pipSize && instrument.pipSize > 0 ? instrument.pipSize : isInrQuotedCrypto ? 1 : 0.01,
      minNotional: isInrQuotedCrypto ? 100.0 : 5.0,
      makerFeeRate: 0.001, // CoinDCX Pro Spot 0.10% maker (+ 18% GST on brokerage)
      takerFeeRate: 0.001, // CoinDCX Pro Spot 0.10% taker (+ 18% GST on brokerage)
      fixedFeePerOrder: 0,
      regulatoryTaxRate: 0,
      lotPresets: [0.001, 0.01, 0.05, 0.1, 0.5, 1.0],
    };
  }

  // 6. Crypto Spot (Binance Spot — USDT)
  return {
    exchangeType: 'BINANCE_SPOT',
    currency: isInrQuotedCrypto ? 'INR' : 'USD',
    currencySymbol: isInrQuotedCrypto ? '₹' : '$',
    unitLabel: baseAsset,
    defaultQty: 0.1,
    minStep: 0.0001,
    contractMultiplier: 1,
    typicalSpreadPips: isInrQuotedCrypto ? 1 : 0.01,
    pipSize: instrument?.pipSize && instrument.pipSize > 0 ? instrument.pipSize : isInrQuotedCrypto ? 1 : 0.01,
    minNotional: isInrQuotedCrypto ? 100.0 : 5.0,
    makerFeeRate: 0.001, // 0.10%
    takerFeeRate: 0.001, // 0.10%
    fixedFeePerOrder: 0,
    regulatoryTaxRate: 0,
    lotPresets: [0.001, 0.01, 0.05, 0.1, 0.5, 1.0],
  };
}

const FX_FALLBACK_QUOTE_PER_USD: Readonly<Record<string, number>> = {
  USD: 1,
  JPY: 150,
  CAD: 1.38,
  CHF: 0.88,
  SGD: 1.34,
  INR: 84.5,
  HKD: 7.78,
  EUR: 1 / 1.08,
  GBP: 1 / 1.27,
  AUD: 1 / 0.65,
  NZD: 1 / 0.59,
};

/**
 * Converts a Forex/CFD P&L quoted in the pair's quote currency into Account Currency (USD).
 * Examples:
 * - EURUSD / XAUUSD / BTCUSD: quote is USD -> factor 1.0
 * - USDJPY / USDCAD / USDCHF: base is USD -> factor 1 / currentPrice
 * - EURJPY / EURGBP / AUDCAD: uses live USD cross snapshot if available, else realistic FX rate
 */
export function getForexQuoteToUsdRate(
  symbol: string,
  currentPrice: number,
  snapshots?: Record<string, { lastPrice?: number }>
): number {
  const clean = (symbol || '')
    .toUpperCase()
    .replace(/^(?:EXNESS_API:|EXNESS:|FX:|OANDA:)(?:FOREX:|CFD:)?/i, '')
    .replace(/[^A-Z]/g, '');

  if (!clean || clean.endsWith('USD') || clean.endsWith('USDT') || clean === 'USOIL' || clean === 'UKOIL') {
    return 1;
  }

  if (clean.length === 6) {
    const base = clean.slice(0, 3);
    const quote = clean.slice(3, 6);
    if (base === 'USD') {
      return currentPrice > 0 && Number.isFinite(currentPrice)
        ? 1 / currentPrice
        : 1 / (FX_FALLBACK_QUOTE_PER_USD[quote] ?? 1);
    }

    if (snapshots) {
      const directPair = `${quote}USD`;
      const inversePair = `USD${quote}`;
      for (const prefix of ['', 'EXNESS_API:FOREX:', 'EXNESS:FOREX:']) {
        const directSnap = snapshots[`${prefix}${directPair}`]?.lastPrice;
        if (typeof directSnap === 'number' && Number.isFinite(directSnap) && directSnap > 0) {
          return directSnap;
        }
        const invSnap = snapshots[`${prefix}${inversePair}`]?.lastPrice;
        if (typeof invSnap === 'number' && Number.isFinite(invSnap) && invSnap > 0) {
          return 1 / invSnap;
        }
      }
    }

    const fallbackPerUsd = FX_FALLBACK_QUOTE_PER_USD[quote];
    if (fallbackPerUsd && fallbackPerUsd > 0) {
      return 1 / fallbackPerUsd;
    }
  }

  return 1;
}

/**
 * Calculates realistic execution price factoring in bid/ask spread.
 */
export function calculateExecutionPrice(
  midPrice: number,
  side: 'BUY' | 'SELL',
  spec: ExchangeSpecification,
  spreadOverride?: number
): number {
  if (midPrice <= 0) return midPrice;
  const spread = spreadOverride ?? spec.typicalSpreadPips * spec.pipSize;
  const halfSpread = spread / 2;

  // Buy fills at Ask (higher), Sell fills at Bid (lower)
  const executed = side === 'BUY' ? midPrice + halfSpread : midPrice - halfSpread;
  return Math.max(0.000001, executed);
}

function detectIndianFeeSegment(symbol?: string): 'OPTIONS' | 'FUTURES' | 'EQUITY' {
  const upper = (symbol || '').trim().toUpperCase();
  if (!upper) return 'EQUITY';
  if (
    upper.startsWith('OPTION:') ||
    upper.startsWith('FYERS:OPTIONS:') ||
    upper.startsWith('OPTIDX') ||
    upper.startsWith('OPTSTK') ||
    /\d+(?:\.\d+)?(?:CE|PE)(?:\.\d+)?$/.test(upper) ||
    /\s+(?:CE|PE)$/.test(upper)
  ) {
    return 'OPTIONS';
  }
  if (upper.startsWith('FYERS:FUTURES:') || /\d{2}[A-Z]{3}FUT$/.test(upper) || upper.includes('FUT')) {
    return 'FUTURES';
  }
  return 'EQUITY';
}

/**
 * Computes commissions, brokerage, and statutory charges for an order.
 */
export function calculateOrderFees(
  spec: ExchangeSpecification,
  side: 'BUY' | 'SELL',
  price: number,
  qty: number,
  symbol?: string,
  underlyingSpot?: number,
  isMaker = false
): number {
  const notional = price * qty * spec.contractMultiplier;

  // Fixed commission per lot / order (e.g. ₹20 flat, or Exness $3.50/lot)
  let fixedFee = 0;
  if (spec.exchangeType === 'EXNESS') {
    fixedFee = spec.fixedFeePerOrder * qty;
  } else if (spec.exchangeType === 'INDIAN_MARKET') {
    fixedFee = spec.fixedFeePerOrder; // Flat ₹20 brokerage per executed order
  } else if (spec.exchangeType === 'BINANCE_OPTIONS') {
    fixedFee = spec.fixedFeePerOrder * qty;
  }

  // Percentage turnover / option fee (Maker rate for filled Limit orders, Taker rate for Market)
  const feeRate = isMaker ? spec.makerFeeRate : spec.takerFeeRate;
  let pctFee = notional * feeRate;
  if (spec.exchangeType === 'BINANCE_OPTIONS') {
    // Real Binance / Deribit / Delta Options: 0.02% maker / 0.03% taker of underlying index notional, capped at 10% of option premium
    const spotBasis = underlyingSpot && underlyingSpot > 0 ? underlyingSpot : price;
    const spotNotionalFee = spotBasis * qty * spec.contractMultiplier * feeRate;
    pctFee = notional > 0 ? Math.min(notional * 0.1, spotNotionalFee) : 0;
  }

  // Statutory regulatory taxes matching real broker rules
  let taxes = 0;
  if (spec.exchangeType === 'INDIAN_MARKET') {
    const segment = detectIndianFeeSegment(symbol);
    let exchangeTxnRate = 0.0000297; // Equity Intraday NSE txn (0.00297%)
    let sebiAndIpftRate = 0.000002; // SEBI 0.0001% + IPFT 0.0001%
    let sttRate = 0.00025; // Equity Intraday Sell STT (0.025%)
    let stampRate = 0.00003; // Equity Intraday Buy Stamp Duty (0.003%)

    if (segment === 'OPTIONS') {
      exchangeTxnRate = 0.0003503; // NSE Options txn (0.03503%) on premium
      sebiAndIpftRate = 0.000006; // SEBI 0.0001% + NSE Options IPFT 0.0005%
      sttRate = 0.001; // NSE Options Sell STT (0.1% on premium)
      stampRate = 0.00003; // Stamp duty 0.003% on Buy
    } else if (segment === 'FUTURES') {
      exchangeTxnRate = 0.0000173; // NSE Futures txn (0.00173%)
      sebiAndIpftRate = 0.000002;
      sttRate = 0.0002; // NSE Futures Sell STT (0.02%)
      stampRate = 0.00002; // Stamp duty 0.002% on Buy
    }

    const exchangeTxn = notional * exchangeTxnRate;
    const sebiAndIpft = notional * sebiAndIpftRate;
    const stt = side === 'SELL' ? notional * sttRate : 0;
    const stampDuty = side === 'BUY' ? notional * stampRate : 0;
    // 18% GST on Brokerage + Exchange Txn + SEBI/IPFT
    const gst = (fixedFee + exchangeTxn + sebiAndIpft) * 0.18;
    taxes = exchangeTxn + sebiAndIpft + stt + stampDuty + gst;
  } else if (spec.exchangeType === 'COINDCX_SPOT' || spec.exchangeType === 'COINDCX_FUTURES') {
    // CoinDCX charges 18% GST on trading fee + 1% VDA TDS on Indian INR sell leg is tax-creditable (not PnL loss), so 18% GST on brokerage applies
    taxes = pctFee * 0.18;
  } else if (spec.regulatoryTaxRate > 0) {
    taxes = notional * spec.regulatoryTaxRate;
  }

  return fixedFee + pctFee + taxes;
}

/**
 * Resolves the authoritative broker-matched ExchangeSpecification for Live or Paper Trading.
 * When `broker` is 'FYERS', 'COINDCX', or 'EXNESS', guarantees that exact broker's
 * contract multiplier, lot size, currency, brokerage, and tax schedule are used —
 * even if the chart is displaying a cross-provider symbol!
 */
export function getBrokerSpecification(
  broker: LiveBrokerId | PaperBrokerProfile | null | undefined,
  instrument?: Partial<Instrument> | null,
  symbol?: string,
): ExchangeSpecification {
  if (!broker || broker === 'AUTO') {
    return getExchangeSpecification(instrument, symbol);
  }

  const rawSym = (symbol || instrument?.symbol || '').toUpperCase();
  const cleanSym = rawSym.replace(
    /^(?:BINANCE_SPOT:|BINANCE_FUTURES:|BINANCE:|COINDCX_SPOT:|COINDCX_FUTURES:|COINDCX:|EXNESS_API:|EXNESS:|DERIBIT:|FYERS:|NSE:|BSE:|MCX:)(?:SPOT:|FUTURES:|OPTIONS:|FOREX:|INDEX:|STOCK:)?/i,
    '',
  );

  if (broker === 'FYERS') {
    return getExchangeSpecification(
      {
        ...(instrument || {}),
        dataProvider: 'FYERS',
      },
      rawSym.startsWith('NSE:') || rawSym.startsWith('BSE:') || rawSym.startsWith('MCX:') || rawSym.startsWith('FYERS:')
        ? rawSym
        : `NSE:${cleanSym}`,
    );
  }

  if (broker === 'COINDCX') {
    const isFut =
      instrument?.productType === 'FUTURES' ||
      rawSym.includes('FUTURES') ||
      cleanSym.includes('PERP');
    const isInr =
      instrument?.quoteCurrency?.toUpperCase() === 'INR' || cleanSym.endsWith('INR');
    return getExchangeSpecification(
      {
        ...(instrument || {}),
        id: `COINDCX:${isFut ? 'FUTURES' : 'SPOT'}:${cleanSym}`,
        dataProvider: isFut ? 'COINDCX_FUTURES' : 'COINDCX_SPOT',
        productType: isFut ? 'FUTURES' : 'SPOT',
        quoteCurrency: isInr ? 'INR' : 'USDT',
      },
      `COINDCX:${isFut ? 'FUTURES' : 'SPOT'}:${cleanSym}`,
    );
  }

  // EXNESS
  return getExchangeSpecification(
    {
      ...(instrument || {}),
      id: `EXNESS_API:FOREX:${cleanSym}`,
      dataProvider: 'EXNESS_API',
      assetCategory: 'FOREX',
    },
    `EXNESS_API:FOREX:${cleanSym}`,
  );
}

/**
 * Converts a monetary P&L or fee amount between INR and USD using live USDINR snapshot
 * when available (fallback 84.50 INR/USD) so multi-currency trades never corrupt account equity.
 */
export function convertAmountToAccountCurrency(
  amount: number,
  fromCurrency: string | undefined,
  toCurrency: string | undefined,
  snapshots?: Record<string, { lastPrice?: number }>,
): number {
  if (!Number.isFinite(amount) || amount === 0) return 0;
  const from = (fromCurrency || 'USD').toUpperCase();
  const to = (toCurrency || 'USD').toUpperCase();
  if (from === to) return amount;

  let usdInr = FX_FALLBACK_QUOTE_PER_USD.INR ?? 84.5;
  if (snapshots) {
    for (const key of ['EXNESS_API:FOREX:USDINR', 'EXNESS:FOREX:USDINR', 'NSE:USDINR', 'USDINR']) {
      const px = snapshots[key]?.lastPrice;
      if (typeof px === 'number' && Number.isFinite(px) && px > 40 && px < 200) {
        usdInr = px;
        break;
      }
    }
  }

  if (from === 'INR' && to === 'USD') {
    return amount / usdInr;
  }
  if (from === 'USD' && to === 'INR') {
    return amount * usdInr;
  }
  return amount;
}

/**
 * Computes PnL between Entry and Exit / Current price in Account Currency (₹ INR or $ USD).
 */
export function calculatePnL(
  entryPrice: number,
  currentPrice: number,
  side: 'BUY' | 'SELL',
  qty: number,
  spec: ExchangeSpecification,
  symbol?: string,
  snapshots?: Record<string, { lastPrice?: number }>,
  underlyingSpot?: number
): {
  grossPnl: number;
  netPnl: number;
  pnlPercent: number;
  points: number;
  pips: number;
  estimatedFees: number;
} {
  const points = side === 'BUY' ? currentPrice - entryPrice : entryPrice - currentPrice;
  const pips = spec.pipSize > 0 ? points / spec.pipSize : points;
  const fxFactor =
    spec.exchangeType === 'EXNESS' && symbol
      ? getForexQuoteToUsdRate(symbol, currentPrice, snapshots)
      : 1;
  const entryFxFactor =
    spec.exchangeType === 'EXNESS' && symbol
      ? getForexQuoteToUsdRate(symbol, entryPrice, snapshots)
      : 1;
  const grossPnl = points * qty * spec.contractMultiplier * fxFactor;

  // Round trip fees estimate
  const entryFee = calculateOrderFees(spec, side, entryPrice, qty, symbol, underlyingSpot);
  const exitSide = side === 'BUY' ? 'SELL' : 'BUY';
  const exitFee = calculateOrderFees(spec, exitSide, currentPrice, qty, symbol, underlyingSpot);
  const totalFees = entryFee + exitFee;
  const netPnl = grossPnl - totalFees;

  const notionalEntry = entryPrice * qty * spec.contractMultiplier * entryFxFactor;
  const pnlPercent = notionalEntry > 0 ? (netPnl / notionalEntry) * 100 : 0;

  return {
    grossPnl,
    netPnl,
    pnlPercent,
    points,
    pips,
    estimatedFees: totalFees,
  };
}
