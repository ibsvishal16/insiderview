/**
 * Real-Broker Paper Trading P&L, Brokerage/Taxes & Continuous Black-Scholes Theta Decay Engine
 * for Mobile & Web (100% parity with Desktop ExchangeSpecEngine + OptionPricingEngine).
 *
 * Supports all 4 isolated broker wallets:
 *  - `nse_inr`     (FYERS / NSE F&O & Equities in ₹): ₹20/leg flat + NSE txn + SEBI/IPFT + Sell STT + Buy Stamp + 18% GST
 *  - `exness_usd`  (Exness Forex & Metals in $): 100,000 FX lot, 100 oz XAUUSD, 5,000 oz XAGUSD, JPY/cross USD conversion + $3.50/lot Raw comm
 *  - `coindcx_usd` (CoinDCX Crypto Spot/Futures/Options in ₹): 0.10% Pro Spot / 0.05% Futures Taker (0.02% Limit Maker) + 18% GST (+ live USDINR conversion on USDT pairs)
 *  - `binance_usd` (Binance Spot & Perps in $): 0.10% Spot / 0.05% Futures taker fee
 *
 * Options Continuous Time Decay (Theta):
 *  - Uses `evaluateAnchoredOptionPrice` + `evaluateOptionWithDecay` (Black-Scholes)
 *  - Continuously decays extrinsic value over holding time (`nowMs > openedAtMs`)
 *  - Updates live Delta/Gamma/Theta/Vega from underlying spot movement
 *  - Automatically settles expired contracts at intrinsic value (`OTM -> 0`, `ITM -> intrinsic`)
 */

import { isSameInstrumentId } from '../cloudSyncClient';
import { getMarketSessionStatus } from '../../utils/marketHours';
import {
  calculateIndianBrokerMargin,
  normalizePaperAccountId,
  type PaperAccountId,
  type SyncedOptionContractMeta,
} from './DualPaperAccounts';
import {
  calculateOrderFees,
  convertAmountToAccountCurrency,
  getBrokerSpecification,
  getExchangeSpecification,
  getForexQuoteToUsdRate,
  type ExchangeSpecification,
} from './ExchangeSpecEngine';
import {
  evaluateAnchoredOptionPrice,
  evaluateOptionWithDecay,
  isIndianOptionUnderlying,
  normalizeOptionUnderlyingKey,
  parseOptionExpiryTimestampMs,
  type OptionContractDetails,
} from './OptionPricingEngine';

export interface MobilePaperPositionLike {
  id: string;
  accountId?: PaperAccountId;
  currency?: 'USD' | 'INR';
  instrumentId: string;
  symbol: string;
  displayName?: string;
  side: 'LONG' | 'SHORT';
  qty: number;
  lots?: number;
  lotSize?: number;
  marginUsed?: number;
  entryFee?: number;
  isMaker?: boolean;
  multiplier?: number;
  entryPrice: number;
  openedAtMs: number;
  pricePrecision?: number;
  optionMeta?: SyncedOptionContractMeta;
}

export interface MobileQuoteLike {
  price: number;
}

export interface ResolvedMobileBrokerSpec {
  accountId: PaperAccountId;
  accountCurrency: 'INR' | 'USD';
  quoteCurrency: 'INR' | 'USD';
  spec: ExchangeSpecification;
  /** Effective quantity passed to ExchangeSpecEngine (avoids double-multiplying NSE lotSize) */
  engineQty: number;
  /** Display contract multiplier (e.g. 100000 EURUSD, 100 XAUUSD, 30 BANKNIFTY, 1 BTC) */
  displayMultiplier: number;
  /** Symbol hint guaranteed to trigger OPTIONS/FUTURES/EQUITY fee schedules accurately */
  feeSymbol: string;
  isOption: boolean;
  isForexMetals: boolean;
}

export interface MobileOptionLiveAnalytics {
  delta: number;
  gamma: number;
  /** Signed daily option-buyer theta per unit (negative value); position daily theta = thetaPerDay * qty * (LONG ? 1 : -1) */
  thetaPerDay: number;
  /** Signed daily theta P&L in account currency for this position (negative for buyer, positive for seller) */
  positionThetaPerDay: number;
  vega: number;
  /** Pure cumulative time-decay P&L since entry in account currency (negative for buyer, positive for seller) */
  thetaDecayPnl: number;
  expiryMs: number;
  remainingMs: number;
  dteLabel: string;
  isExpired: boolean;
  spotUsed: number;
  isModelDecayed: boolean;
}

export interface MobilePositionLiveValuation {
  accountId: PaperAccountId;
  accountCurrency: 'INR' | 'USD';
  markPrice: number;
  grossPnl: number;
  entryFee: number;
  estExitFee: number;
  totalFees: number;
  netPnl: number;
  pnlPercent: number;
  displayMultiplier: number;
  brokerLabel: string;
  optionAnalytics: MobileOptionLiveAnalytics | null;
}

function round2(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

const FX_SNAPSHOT_CURRENCIES = [
  'INR', 'JPY', 'CHF', 'CAD', 'GBP', 'EUR', 'AUD', 'NZD', 'SGD', 'HKD', 'CNH', 'MXN', 'ZAR', 'TRY', 'SEK', 'NOK',
] as const;
const FX_SNAPSHOT_KEYS: readonly string[] = [
  'NSE:USDINR',
  ...FX_SNAPSHOT_CURRENCIES.flatMap((ccy) =>
    ['', 'EXNESS_API:FOREX:', 'EXNESS:FOREX:'].flatMap((prefix) => [`${prefix}USD${ccy}`, `${prefix}${ccy}USD`]),
  ),
];
const fxSnapshotCache = new WeakMap<
  Record<string, MobileQuoteLike>,
  Record<string, { lastPrice?: number }>
>();

export function buildMobileQuoteSnapshots(
  quotes: Record<string, MobileQuoteLike>,
  activeSymbolId?: string,
  activeLivePrice?: number | null,
): Record<string, { lastPrice?: number }> {
  let base = fxSnapshotCache.get(quotes);
  if (!base) {
    base = {};
    for (let i = 0; i < FX_SNAPSHOT_KEYS.length; i += 1) {
      const k = FX_SNAPSHOT_KEYS[i];
      const q = quotes[k];
      if (q && Number.isFinite(q.price) && q.price > 0) {
        base[k] = { lastPrice: q.price };
      }
    }
    fxSnapshotCache.set(quotes, base);
  }
  if (activeSymbolId && typeof activeLivePrice === 'number' && Number.isFinite(activeLivePrice) && activeLivePrice > 0) {
    if (base[activeSymbolId]?.lastPrice === activeLivePrice) {
      return base;
    }
    return { ...base, [activeSymbolId]: { lastPrice: activeLivePrice } };
  }
  return base;
}

export function resolveMobileBrokerSpec(params: {
  accountId?: PaperAccountId;
  instrumentId: string;
  symbol: string;
  qty: number;
  side?: 'LONG' | 'SHORT';
  lots?: number;
  lotSize?: number;
  multiplier?: number;
  currency?: 'USD' | 'INR';
  optionMeta?: SyncedOptionContractMeta;
}): ResolvedMobileBrokerSpec {
  const accountId = normalizePaperAccountId(params.accountId, {
    instrumentId: params.instrumentId,
    symbol: params.symbol,
    currency: params.currency,
  });
  const upperId = String(params.instrumentId || '').toUpperCase();
  const upperSym = String(params.symbol || '').toUpperCase();
  const isOption =
    Boolean(params.optionMeta) ||
    upperId.startsWith('NSE_OPT:') ||
    upperId.startsWith('COINDCX_OPT:');

  if (accountId === 'nse_inr') {
    const baseSpec = getBrokerSpecification(
      'FYERS',
      {
        id: params.instrumentId,
        symbol: params.symbol,
        productType: isOption ? 'OPTIONS' : 'STOCK',
        quoteCurrency: 'INR',
      },
      params.symbol,
    );
    // Mobile NSE option positions already store total units (`qty = lots * lotSize`), so set engine contractMultiplier = 1
    // to prevent double-multiplying. Preserve explicit non-option contract multiplier (e.g. synced Futures/MCX lots).
    const effectiveNonOptMult =
      !isOption && typeof params.multiplier === 'number' && Number.isFinite(params.multiplier) && params.multiplier > 1
        ? params.multiplier
        : 1;
    const spec: ExchangeSpecification = {
      ...baseSpec,
      contractMultiplier: isOption ? 1 : effectiveNonOptMult,
      currency: 'INR',
      currencySymbol: '₹',
    };
    const feeSymbol = isOption
      ? `${params.optionMeta?.underlying || upperSym} ${params.optionMeta?.side === 'PUT' ? 'PE' : 'CE'}`
      : params.symbol;
    return {
      accountId,
      accountCurrency: 'INR',
      quoteCurrency: 'INR',
      spec,
      engineQty: params.qty,
      displayMultiplier: isOption
        ? Math.max(1, params.lotSize || params.optionMeta?.lotSize || 1)
        : effectiveNonOptMult,
      feeSymbol,
      isOption,
      isForexMetals: false,
    };
  }

  if (accountId === 'exness_usd') {
    const spec = getBrokerSpecification(
      'EXNESS',
      {
        id: params.instrumentId,
        symbol: params.symbol,
        assetCategory: 'FOREX',
      },
      params.symbol,
    );
    return {
      accountId,
      accountCurrency: 'USD',
      quoteCurrency: 'USD',
      spec,
      engineQty: params.qty,
      displayMultiplier: spec.contractMultiplier,
      feeSymbol: params.symbol,
      isOption: false,
      isForexMetals: true,
    };
  }

  if (accountId === 'coindcx_usd') {
    // Real CoinDCX Spot does not support short-selling; SHORT positions, perpetuals & CoinDCX options
    // execute on CoinDCX Derivatives fee schedule (0.05% taker / 0.02% maker + 18% GST = 0.059%)
    const isFutOrOpt =
      isOption ||
      params.side === 'SHORT' ||
      upperId.includes('FUTURES') ||
      upperSym.includes('PERP');
    // CoinDCX Crypto Options (BTC/ETH/SOL/XRP/DOGE) are USD/USDC-quoted;
    // only INR-paired Spot/Futures symbols are INR-quoted (USD-quoted options convert to INR wallet via USDINR FX).
    const isInrQuoted =
      !isOption &&
      (upperSym.endsWith('INR') || upperId.endsWith('INR'));
    const baseSpec = getBrokerSpecification(
      'COINDCX',
      {
        id: params.instrumentId,
        symbol: params.symbol,
        productType: isFutOrOpt ? 'FUTURES' : 'SPOT',
        quoteCurrency: isInrQuoted ? 'INR' : 'USDT',
      },
      params.symbol,
    );
    const spec: ExchangeSpecification = {
      ...baseSpec,
      contractMultiplier: 1,
      currency: isInrQuoted ? 'INR' : 'USD',
      currencySymbol: isInrQuoted ? '₹' : '$',
    };
    return {
      accountId,
      accountCurrency: 'INR',
      quoteCurrency: isInrQuoted ? 'INR' : 'USD',
      spec,
      engineQty: params.qty,
      displayMultiplier: isOption ? Math.max(1, params.lotSize || params.optionMeta?.lotSize || 1) : 1,
      feeSymbol: params.symbol,
      isOption,
      isForexMetals: false,
    };
  }

  // binance_usd
  const isFut = upperId.includes('FUTURES') || upperSym.includes('PERP');
  const spec = getExchangeSpecification(
    {
      id: params.instrumentId,
      symbol: params.symbol,
      dataProvider: isFut ? 'BINANCE_FUTURES' : 'BINANCE_SPOT',
      productType: isFut ? 'FUTURES' : 'SPOT',
      quoteCurrency: 'USDT',
    },
    params.symbol,
  );
  return {
    accountId: 'binance_usd',
    accountCurrency: 'USD',
    quoteCurrency: 'USD',
    spec,
    engineQty: params.qty,
    displayMultiplier: spec.contractMultiplier,
    feeSymbol: params.symbol,
    isOption: false,
    isForexMetals: false,
  };
}

export function resolveOptionExpiryMs(meta: SyncedOptionContractMeta, openedAtMs: number): number {
  if (typeof meta.expiryMs === 'number' && Number.isFinite(meta.expiryMs) && meta.expiryMs > 0) {
    return meta.expiryMs;
  }
  const isIndian = meta.provider !== 'COINDCX' && isIndianOptionUnderlying(meta.underlying);
  return parseOptionExpiryTimestampMs(meta.expiryFormatted || meta.expiry, {
    isIndian,
    fallbackDteDays: 7,
    referenceNowMs: openedAtMs,
  });
}

/**
 * Resolves live underlying spot price for an open option contract from active chart or watchlist quotes.
 */
export function resolveOptionUnderlyingSpot(
  meta: SyncedOptionContractMeta,
  activeSymbolId: string | undefined,
  activeLivePrice: number | null | undefined,
  quotes: Record<string, MobileQuoteLike>,
): number {
  const isCoinDcx = meta.provider === 'COINDCX';
  const undKey = normalizeOptionUnderlyingKey(meta.underlying);

  const candidateIds: string[] = isCoinDcx
    ? [
        `COINDCX_SPOT:${undKey}USDT`,
        `COINDCX:FUTURES:${undKey}USDT`,
        `BINANCE_SPOT:${undKey}USDT`,
        `BINANCE_FUTURES:${undKey}USDT`,
        `BINANCE:SPOT:${undKey}USDT`,
      ]
    : undKey === 'NIFTY'
      ? ['FYERS:INDEX:NIFTY50', 'NSE:NIFTY50-INDEX', 'FYERS:INDEX:NIFTY']
      : undKey === 'BANKNIFTY'
        ? ['FYERS:INDEX:BANKNIFTY', 'NSE:NIFTYBANK-INDEX', 'FYERS:INDEX:NIFTYBANK']
        : [
            `FYERS:INDEX:${undKey}`,
            `FYERS:STOCK:${undKey}`,
            `NSE:${undKey}-INDEX`,
            `NSE:${undKey}-EQ`,
          ];

  // 1. Check active chart if user is viewing the underlying symbol
  if (activeSymbolId && typeof activeLivePrice === 'number' && Number.isFinite(activeLivePrice) && activeLivePrice > 0) {
    const activeUpper = activeSymbolId.toUpperCase();
    if (!activeUpper.startsWith('NSE_OPT:') && !activeUpper.startsWith('COINDCX_OPT:')) {
      if (candidateIds.some((cid) => isSameInstrumentId(cid, activeSymbolId))) {
        return activeLivePrice;
      }
      if (normalizeOptionUnderlyingKey(activeSymbolId) === undKey) {
        return activeLivePrice;
      }
    }
  }

  // 2. Check watchlist quotes
  for (const cid of candidateIds) {
    const direct = quotes[cid]?.price;
    if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) {
      return direct;
    }
  }
  for (const [k, q] of Object.entries(quotes)) {
    if (!q || !Number.isFinite(q.price) || q.price <= 0) continue;
    const upperK = k.toUpperCase();
    if (upperK.startsWith('NSE_OPT:') || upperK.startsWith('COINDCX_OPT:')) continue;
    if (candidateIds.some((cid) => isSameInstrumentId(cid, k))) {
      return q.price;
    }
    if (normalizeOptionUnderlyingKey(k) === undKey) {
      return q.price;
    }
  }

  // 3. Fallback to entrySpotPrice (preserves pure Black-Scholes Theta time decay even when spot feed is offline)
  if (typeof meta.entrySpotPrice === 'number' && Number.isFinite(meta.entrySpotPrice) && meta.entrySpotPrice > 0) {
    return meta.entrySpotPrice;
  }

  // 4. Infer realistic entry spot from strike & entry delta if missing (legacy synced positions)
  return meta.strike > 0 ? meta.strike : 100;
}

export function formatRemainingDteLabel(remainingMs: number): string {
  if (remainingMs <= 0) return 'EXPIRED';
  const totalMins = Math.floor(remainingMs / 60_000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days >= 1) return `${days}d ${hours}h`;
  if (hours >= 1) return `${hours}h ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

export function calculateMobileEntryFeeAndMargin(params: {
  accountId?: PaperAccountId;
  instrumentId: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  price: number;
  qty: number;
  lots?: number;
  lotSize?: number;
  /** Optional per-symbol leverage override for CoinDCX Futures paper margin */
  leverage?: number;
  isMaker?: boolean;
  optionMeta?: SyncedOptionContractMeta;
  quotes?: Record<string, MobileQuoteLike>;
  activeSymbolId?: string;
  activeLivePrice?: number | null;
}): {
  entryFee: number;
  marginRequired: number;
  displayMultiplier: number;
  accountCurrency: 'INR' | 'USD';
} {
  const resolved = resolveMobileBrokerSpec({
    accountId: params.accountId,
    instrumentId: params.instrumentId,
    symbol: params.symbol,
    qty: params.qty,
    side: params.side,
    lots: params.lots,
    lotSize: params.lotSize,
    optionMeta: params.optionMeta,
  });
  const snapshots = buildMobileQuoteSnapshots(params.quotes || {}, params.activeSymbolId, params.activeLivePrice);
  const rawSide: 'BUY' | 'SELL' = params.side === 'LONG' ? 'BUY' : 'SELL';
  const rawFee = calculateOrderFees(
    resolved.spec,
    rawSide,
    params.price,
    resolved.engineQty,
    resolved.feeSymbol,
    params.optionMeta?.entrySpotPrice,
    Boolean(params.isMaker),
  );
  const entryFee = round2(
    convertAmountToAccountCurrency(rawFee, resolved.quoteCurrency, resolved.accountCurrency, snapshots),
  );

  let marginRequired = 0;
  if (resolved.accountId === 'nse_inr') {
    const safeLots = resolved.isOption ? Math.max(1, params.lots || 1) : Math.max(1, Math.round(params.qty));
    const safeLotSz = resolved.isOption ? Math.max(1, params.lotSize || params.optionMeta?.lotSize || 1) : 1;
    marginRequired = calculateIndianBrokerMargin({
      side: params.side,
      price: params.price,
      lots: safeLots,
      lotSize: safeLotSz,
      isOption: resolved.isOption,
      strike: params.optionMeta?.strike,
      underlyingPrice: params.optionMeta?.entrySpotPrice,
      symbol: params.symbol,
      instrumentId: params.instrumentId,
    });
  } else if (resolved.accountId === 'exness_usd') {
    // Exness standard 1:100 leverage paper margin in USD
    const fxFactor = getForexQuoteToUsdRate(params.symbol, params.price, snapshots);
    const notionalUsd = params.price * params.qty * resolved.spec.contractMultiplier * fxFactor;
    marginRequired = round2(Math.max(5, notionalUsd / 100));
  } else if (resolved.accountId === 'coindcx_usd') {
    const rawNotional = params.price * params.qty;
    const inrNotional = convertAmountToAccountCurrency(rawNotional, resolved.quoteCurrency, 'INR', snapshots);
    if (resolved.isOption) {
      // Option buyer pays premium; option seller puts up 2.5x premium collateral (minimum ₹10,000/lot)
      marginRequired =
        params.side === 'LONG'
          ? round2(inrNotional)
          : round2(Math.max(inrNotional * 2.5, 10_000 * Math.max(1, params.lots || 1)));
    } else if (resolved.spec.exchangeType === 'COINDCX_FUTURES') {
      const lev =
        typeof params.leverage === 'number' && Number.isFinite(params.leverage) && params.leverage >= 1
          ? Math.min(200, Math.round(params.leverage))
          : 5;
      marginRequired = round2(inrNotional / lev);
    } else {
      marginRequired = round2(inrNotional / 5); // 5x intraday spot margin
    }
  } else {
    // binance_usd
    const rawNotional = params.price * params.qty;
    marginRequired =
      resolved.spec.exchangeType === 'DERIBIT_FUTURES'
        ? round2(rawNotional / 10)
        : round2(rawNotional);
  }

  return {
    entryFee,
    marginRequired: Math.max(0.01, marginRequired),
    displayMultiplier: resolved.displayMultiplier,
    accountCurrency: resolved.accountCurrency,
  };
}

/**
 * Evaluates a Mobile/Web Paper Position with:
 * - Real-broker contract multipliers (Exness 100k FX / 100 oz Gold / NSE lot size)
 * - Real-broker round-trip brokerage, commissions & statutory taxes (FYERS / Exness / CoinDCX / Binance)
 * - Continuous Black-Scholes Theta time decay & live spot repricing for options
 * - Automatic expiration settlement (OTM -> 0, ITM -> intrinsic)
 */
export function evaluateMobilePositionLive(
  pos: MobilePaperPositionLike,
  ctx: {
    activeSymbolId?: string;
    activeLivePrice?: number | null;
    quotes: Record<string, MobileQuoteLike>;
    nowMs?: number;
    exitPriceOverride?: number;
  },
): MobilePositionLiveValuation {
  const nowMs = ctx.nowMs ?? Date.now();
  const resolved = resolveMobileBrokerSpec({
    accountId: pos.accountId,
    instrumentId: pos.instrumentId,
    symbol: pos.symbol,
    qty: pos.qty,
    side: pos.side,
    lots: pos.lots,
    lotSize: pos.lotSize,
    multiplier: pos.multiplier,
    currency: pos.currency,
    optionMeta: pos.optionMeta,
  });
  const snapshots = buildMobileQuoteSnapshots(ctx.quotes, ctx.activeSymbolId, ctx.activeLivePrice);
  const rawSide: 'BUY' | 'SELL' = pos.side === 'LONG' ? 'BUY' : 'SELL';
  const exitSide: 'BUY' | 'SELL' = pos.side === 'LONG' ? 'SELL' : 'BUY';

  // 1. Resolve live exchange quote for this exact instrument (if currently open or in watchlist)
  let directFeedPrice: number | undefined;
  if (ctx.exitPriceOverride !== undefined && Number.isFinite(ctx.exitPriceOverride) && ctx.exitPriceOverride >= 0) {
    directFeedPrice = ctx.exitPriceOverride;
  } else if (
    ctx.activeSymbolId &&
    isSameInstrumentId(pos.instrumentId, ctx.activeSymbolId) &&
    typeof ctx.activeLivePrice === 'number' &&
    Number.isFinite(ctx.activeLivePrice) &&
    ctx.activeLivePrice > 0
  ) {
    directFeedPrice = ctx.activeLivePrice;
  }
  if (directFeedPrice === undefined) {
    const exactQ = ctx.quotes[pos.instrumentId]?.price;
    if (typeof exactQ === 'number' && Number.isFinite(exactQ) && exactQ > 0) {
      directFeedPrice = exactQ;
    } else {
      for (const [k, q] of Object.entries(ctx.quotes)) {
        if (q && Number.isFinite(q.price) && q.price > 0 && isSameInstrumentId(k, pos.instrumentId)) {
          directFeedPrice = q.price;
          break;
        }
      }
    }
  }

  let markPrice = directFeedPrice !== undefined ? directFeedPrice : pos.entryPrice;
  let optionAnalytics: MobileOptionLiveAnalytics | null = null;
  let spotForOptionFee: number | undefined;

  // 2. Continuous Black-Scholes Theta Time Decay & Expiry Repricing for Option Contracts
  if (pos.optionMeta) {
    const meta = pos.optionMeta;
    const isIndian = meta.provider !== 'COINDCX' && isIndianOptionUnderlying(meta.underlying);
    const expiryMs = resolveOptionExpiryMs(meta, pos.openedAtMs);
    const spotNow = resolveOptionUnderlyingSpot(meta, ctx.activeSymbolId, ctx.activeLivePrice, ctx.quotes);
    const anchorSpot =
      typeof meta.entrySpotPrice === 'number' && Number.isFinite(meta.entrySpotPrice) && meta.entrySpotPrice > 0
        ? meta.entrySpotPrice
        : spotNow;
    spotForOptionFee = spotNow;

    const ivPct =
      typeof meta.iv === 'number' && Number.isFinite(meta.iv) && meta.iv > 1
        ? meta.iv
        : isIndian
          ? 16
          : 55;

    const details: OptionContractDetails = {
      strike: meta.strike,
      optionType: meta.side,
      expiryMs,
      iv: ivPct,
      riskFreeRate: isIndian ? 0.07 : 0.045,
      underlyingSymbol: meta.underlying,
      contractSymbol: pos.symbol,
      entrySpotPrice: anchorSpot,
      lastExchangeQuote: pos.entryPrice,
      lastExchangeQuoteAtMs: pos.openedAtMs,
      lastExchangeSpot: anchorSpot,
    };

    const bsLive = evaluateAnchoredOptionPrice(details, spotNow, nowMs, pos.entryPrice, pos.openedAtMs);
    const remainingMs = Math.max(0, expiryMs - nowMs);

    // Pure time decay holding Spot constant at anchorSpot from openedAtMs -> nowMs
    const bsAtEntrySpotOpen = evaluateOptionWithDecay(details, anchorSpot, Math.min(pos.openedAtMs, expiryMs - 1000));
    const bsAtEntrySpotNow = evaluateOptionWithDecay(details, anchorSpot, nowMs);
    const pureThetaPerUnit = bsAtEntrySpotNow.currentMarkPrice - bsAtEntrySpotOpen.currentMarkPrice; // <= 0
    const rawThetaDecayPnl = (pos.side === 'LONG' ? pureThetaPerUnit : -pureThetaPerUnit) * pos.qty;
    const thetaDecayPnl = round2(
      convertAmountToAccountCurrency(rawThetaDecayPnl, resolved.quoteCurrency, resolved.accountCurrency, snapshots),
    );

    const rawDailyThetaPnl = (pos.side === 'LONG' ? bsLive.greeks.theta : -bsLive.greeks.theta) * pos.qty;
    const positionThetaPerDay = round2(
      convertAmountToAccountCurrency(rawDailyThetaPnl, resolved.quoteCurrency, resolved.accountCurrency, snapshots),
    );

    // Determine mark price:
    // - If explicit exitPriceOverride provided: use it
    // - If expired: settle strictly at Black-Scholes intrinsic value (OTM = 0, ITM = intrinsic)
    // - If live exchange quote is actively moving on the open strike chart: blend live quote;
    //   otherwise (Trade tab / other charts / static feed) apply continuous anchored Black-Scholes Theta + Spot decay!
    const roundOptMark = (v: number): number => {
      if (!Number.isFinite(v) || v <= 0) return 0;
      return v < 1 ? Math.round(v * 10_000) / 10_000 : round2(v);
    };
    let isModelDecayed = false;
    if (ctx.exitPriceOverride !== undefined && Number.isFinite(ctx.exitPriceOverride)) {
      markPrice = ctx.exitPriceOverride;
    } else if (bsLive.isExpired) {
      markPrice = roundOptMark(bsLive.currentMarkPrice);
      isModelDecayed = true;
    } else if (directFeedPrice !== undefined && Math.abs(directFeedPrice - pos.entryPrice) > 1e-6) {
      // Live exchange option quote moved — still incorporate elapsed pure time decay if viewing static mock/candle
      markPrice = directFeedPrice;
    } else {
      markPrice = roundOptMark(bsLive.currentMarkPrice);
      isModelDecayed = true;
    }

    optionAnalytics = {
      delta: Math.round(bsLive.greeks.delta * 1000) / 1000,
      gamma: Math.round(bsLive.greeks.gamma * 100000) / 100000,
      thetaPerDay: round2(bsLive.greeks.theta),
      positionThetaPerDay,
      vega: round2(bsLive.greeks.vega),
      thetaDecayPnl,
      expiryMs,
      remainingMs,
      dteLabel: formatRemainingDteLabel(remainingMs),
      isExpired: bsLive.isExpired,
      spotUsed: spotNow,
      isModelDecayed,
    };
  }

  // 3. Broker-Accurate Gross P&L (with exact Forex/Metals contractMultiplier + Quote-to-USD FX conversion)
  const priceDiff = pos.side === 'LONG' ? markPrice - pos.entryPrice : pos.entryPrice - markPrice;
  const fxFactor =
    resolved.spec.exchangeType === 'EXNESS'
      ? getForexQuoteToUsdRate(pos.symbol, markPrice, snapshots)
      : 1;
  const entryFxFactor =
    resolved.spec.exchangeType === 'EXNESS'
      ? getForexQuoteToUsdRate(pos.symbol, pos.entryPrice, snapshots)
      : 1;
  const rawGrossPnl = priceDiff * resolved.engineQty * resolved.spec.contractMultiplier * fxFactor;
  const grossPnl = round2(
    convertAmountToAccountCurrency(rawGrossPnl, resolved.quoteCurrency, resolved.accountCurrency, snapshots),
  );

  // 4. Broker-Accurate Entry + Exit Fees & Statutory Taxes
  const rawEntryFee = calculateOrderFees(
    resolved.spec,
    rawSide,
    pos.entryPrice,
    resolved.engineQty,
    resolved.feeSymbol,
    spotForOptionFee,
    Boolean(pos.isMaker),
  );
  const computedEntryFee = round2(
    convertAmountToAccountCurrency(rawEntryFee, resolved.quoteCurrency, resolved.accountCurrency, snapshots),
  );
  const hasStoredEntryFee =
    typeof pos.entryFee === 'number' && Number.isFinite(pos.entryFee) && pos.entryFee >= 0;
  // Auto-correct legacy CoinDCX positions that stored the old inflated 0.20% Spot fee
  const entryFee = hasStoredEntryFee
    ? resolved.accountId === 'coindcx_usd' && computedEntryFee > 0 && pos.entryFee! > computedEntryFee * 1.05
      ? computedEntryFee
      : pos.entryFee!
    : computedEntryFee;

  // On expired OTM option (markPrice === 0), real Indian/crypto brokers charge zero exit brokerage/STT
  const rawExitFee =
    optionAnalytics?.isExpired && markPrice <= 0
      ? 0
      : calculateOrderFees(
          resolved.spec,
          exitSide,
          markPrice,
          resolved.engineQty,
          resolved.feeSymbol,
          spotForOptionFee,
          false,
        );
  const estExitFee = round2(
    convertAmountToAccountCurrency(rawExitFee, resolved.quoteCurrency, resolved.accountCurrency, snapshots),
  );
  const totalFees = round2(entryFee + estExitFee);
  const netPnl = round2(grossPnl - totalFees);

  const rawEntryNotional = pos.entryPrice * resolved.engineQty * resolved.spec.contractMultiplier * entryFxFactor;
  const entryNotionalAcct = convertAmountToAccountCurrency(
    rawEntryNotional,
    resolved.quoteCurrency,
    resolved.accountCurrency,
    snapshots,
  );
  const denom =
    typeof pos.marginUsed === 'number' && Number.isFinite(pos.marginUsed) && pos.marginUsed > 0
      ? pos.marginUsed
      : entryNotionalAcct;
  const pnlPercent = denom > 0 ? round2((netPnl / denom) * 100) : 0;

  const brokerLabel =
    resolved.accountId === 'nse_inr'
      ? 'FYERS/NSE'
      : resolved.accountId === 'exness_usd'
        ? 'Exness'
        : resolved.accountId === 'coindcx_usd'
          ? resolved.spec.exchangeType === 'COINDCX_FUTURES'
            ? pos.isMaker
              ? 'CoinDCX Fut (0.02%/0.05%+GST)'
              : 'CoinDCX Fut (0.05%+GST)'
            : 'CoinDCX Spot (0.10%+GST)'
          : resolved.spec.exchangeType === 'DERIBIT_FUTURES'
            ? 'Binance Fut'
            : 'Binance Spot';

  return {
    accountId: resolved.accountId,
    accountCurrency: resolved.accountCurrency,
    markPrice,
    grossPnl,
    entryFee,
    estExitFee,
    totalFees,
    netPnl,
    pnlPercent,
    displayMultiplier: resolved.displayMultiplier,
    brokerLabel,
    optionAnalytics,
  };
}

export interface MobilePendingOrderEvalItem {
  id: string;
  accountId?: PaperAccountId;
  instrumentId: string;
  symbol: string;
  orderType: 'BUY_LIMIT' | 'BUY_STOP' | 'SELL_LIMIT' | 'SELL_STOP';
  limitPrice: number;
  isAmo?: boolean;
}

export interface MobilePositionSlTpEvalItem {
  id: string;
  accountId?: PaperAccountId;
  instrumentId: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  slPrice?: number | null;
  tpPrice?: number | null;
}

export function resolveMobileSessionProviderHint(accountId?: PaperAccountId): {
  provider?: string;
  assetCategory?: string;
} {
  if (accountId === 'nse_inr') return { provider: 'FYERS', assetCategory: 'INDIAN_FNO' };
  if (accountId === 'exness_usd') return { provider: 'EXNESS', assetCategory: 'FOREX' };
  if (accountId === 'coindcx_usd') return { provider: 'COINDCX', assetCategory: 'CRYPTO' };
  if (accountId === 'binance_usd') return { provider: 'BINANCE', assetCategory: 'CRYPTO' };
  return {};
}

/**
 * Evaluates Mobile pending Limit/Stop/AMO orders and open position SL/TP exits against live quotes
 * while enforcing market hours (pauses ALL fills and SL/TP triggers when market is closed unless
 * `isReplayMode` is active).
 */
export function evaluateMobilePendingOrdersAndPositions<
  TPend extends MobilePendingOrderEvalItem,
  TPos extends MobilePositionSlTpEvalItem,
>(params: {
  pendingOrders: readonly TPend[];
  positions: readonly TPos[];
  resolveLivePrice: (instrumentId: string) => number | null;
  nowMs?: number;
  isReplayMode?: boolean;
  skipPendingIds?: ReadonlySet<string>;
  skipPositionIds?: ReadonlySet<string>;
}): {
  triggeredOrders: Array<{ ord: TPend; fillPx: number }>;
  triggeredSlTp: Array<{ pos: TPos; reason: 'SL' | 'TP'; exitPrice: number }>;
} {
  const nowMs = params.nowMs ?? Date.now();
  const isReplayMode = Boolean(params.isReplayMode);
  const triggeredOrders: Array<{ ord: TPend; fillPx: number }> = [];
  const triggeredSlTp: Array<{ pos: TPos; reason: 'SL' | 'TP'; exitPrice: number }> = [];

  for (const ord of params.pendingOrders) {
    if (params.skipPendingIds?.has(ord.id)) continue;
    if (!isReplayMode) {
      const hint = resolveMobileSessionProviderHint(ord.accountId);
      const sess = getMarketSessionStatus({
        symbol: ord.symbol,
        instrumentId: ord.instrumentId,
        provider: hint.provider,
        assetCategory: hint.assetCategory,
        nowMs,
      });
      if (!sess.isOpen) continue;
    }
    const px = params.resolveLivePrice(ord.instrumentId);
    if (px === null || !Number.isFinite(px) || px <= 0) continue;
    const hit =
      (ord.orderType === 'BUY_LIMIT' && px <= ord.limitPrice) ||
      (ord.orderType === 'BUY_STOP' && px >= ord.limitPrice) ||
      (ord.orderType === 'SELL_LIMIT' && px >= ord.limitPrice) ||
      (ord.orderType === 'SELL_STOP' && px <= ord.limitPrice);
    if (hit) {
      const realisticFillPx =
        ord.orderType === 'BUY_LIMIT'
          ? Math.min(px, ord.limitPrice)
          : ord.orderType === 'SELL_LIMIT'
            ? Math.max(px, ord.limitPrice)
            : ord.orderType === 'BUY_STOP'
              ? Math.max(px, ord.limitPrice)
              : Math.min(px, ord.limitPrice);
      triggeredOrders.push({ ord, fillPx: realisticFillPx });
    }
  }

  for (const pos of params.positions) {
    if (params.skipPositionIds?.has(pos.id)) continue;
    const hasSl = typeof pos.slPrice === 'number' && Number.isFinite(pos.slPrice) && pos.slPrice > 0;
    const hasTp = typeof pos.tpPrice === 'number' && Number.isFinite(pos.tpPrice) && pos.tpPrice > 0;
    if (!hasSl && !hasTp) continue;
    if (!isReplayMode) {
      const hint = resolveMobileSessionProviderHint(pos.accountId);
      const sess = getMarketSessionStatus({
        symbol: pos.symbol,
        instrumentId: pos.instrumentId,
        provider: hint.provider,
        assetCategory: hint.assetCategory,
        nowMs,
      });
      if (!sess.isOpen) continue;
    }
    const px = params.resolveLivePrice(pos.instrumentId);
    if (px === null || !Number.isFinite(px) || px <= 0) continue;

    if (pos.side === 'LONG') {
      if (hasSl && px <= pos.slPrice!) {
        triggeredSlTp.push({ pos, reason: 'SL', exitPrice: Math.min(px, pos.slPrice!) });
      } else if (hasTp && px >= pos.tpPrice!) {
        triggeredSlTp.push({ pos, reason: 'TP', exitPrice: Math.max(px, pos.tpPrice!) });
      }
    } else {
      if (hasSl && px >= pos.slPrice!) {
        triggeredSlTp.push({ pos, reason: 'SL', exitPrice: Math.max(px, pos.slPrice!) });
      } else if (hasTp && px <= pos.tpPrice!) {
        triggeredSlTp.push({ pos, reason: 'TP', exitPrice: Math.min(px, pos.tpPrice!) });
      }
    }
  }

  return { triggeredOrders, triggeredSlTp };
}
