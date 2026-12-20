/**
 * Audited Real-Money Calculation & Pre-Trade Validation Engine for CoinDCX Spot & Perpetual Futures.
 *
 * Shared between Cloudflare Worker (`coindcxTrading.ts`) and Mobile UI (`MobileCoinDcxLivePanel.tsx`)
 * so displayed margin, fees, liquidation price, SL/TP impact, and step quantization match 100%
 * between client preview and server enforcement.
 */

export type CoinDcxMarginCurrency = 'INR' | 'USDT';
export type CoinDcxMarketType = 'FUTURES' | 'SPOT';
export type CoinDcxMarginMode = 'isolated' | 'crossed';

export interface CoinDcxInstrumentSpec {
  marketType: CoinDcxMarketType;
  pair: string;
  symbol: string;
  status: string;
  exitOnly: boolean;
  quoteCurrency: string;
  baseCurrency: string;
  marginCurrency: CoinDcxMarginCurrency;
  /** CoinDCX official Futures USDT->INR conversion rate from `/derivatives/futures/data/conversions` */
  usdtInrConversionRate: number | null;
  livePrice: number | null;
  liveMarkPrice: number | null;
  minQuantity: number;
  maxQuantity: number;
  maxMarketOrderQuantity: number | null;
  quantityIncrement: number;
  priceIncrement: number;
  minPrice: number;
  maxPrice: number;
  /** Minimum order value in quoteCurrency (USDT for Futures, INR or USDT for Spot) */
  minNotional: number;
  maxLeverageLong: number;
  maxLeverageShort: number;
  /** Maker fee percentage (e.g. 0.0236 means 0.0236% including 18% GST on CoinDCX Futures) */
  makerFeePct: number;
  /** Taker fee percentage (e.g. 0.059 means 0.059% including 18% GST on CoinDCX Futures) */
  takerFeePct: number;
  /** Maintenance margin / safety percentage (e.g. 1.5 means 1.5%) */
  safetyPercentage: number;
  liquidationFeePct: number;
  /** CoinDCX tiered leverage map: leverage -> max position notional in quoteCurrency (USDT) */
  dynamicPositionLeverageDetails?: Record<string, number> | null;
  /** CoinDCX tiered maintenance margin map: max position notional (USDT) -> safety margin % */
  dynamicSafetyMarginDetails?: Record<string, number> | null;
  source: 'COINDCX_LIVE_SPEC' | 'FALLBACK';
}

export interface CoinDcxOrderAuditInput {
  spec: CoinDcxInstrumentSpec;
  side: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT';
  quantity: number;
  /** Limit price (for LIMIT) or live reference price (for MARKET) in spec.quoteCurrency */
  price: number;
  /** When true (client UI preview), prefer live `price` over potentially cached `spec.liveMarkPrice` */
  preferInputPrice?: boolean;
  leverage?: number;
  marginCurrency?: CoinDcxMarginCurrency;
  marginMode?: CoinDcxMarginMode;
  slPrice?: number | null;
  tpPrice?: number | null;
  /** Available margin wallet balance (Futures) or available quote/base Spot balance */
  availableWalletBalance?: number | null;
  /** For Spot SELL orders: available quantity of baseCurrency (e.g. BTC) */
  availableBaseBalance?: number | null;
}

export interface CoinDcxOrderAuditResult {
  valid: boolean;
  blockingErrors: string[];
  warnings: string[];
  quantizedQty: number;
  quantizedPrice: number;
  quantizedSl: number | null;
  quantizedTp: number | null;
  effectiveLeverage: number;
  /** Highest leverage allowed for the current order's notional bracket (or pair max when qty=0) */
  maxLeverageAllowed: number;
  /** Highest leverage supported on this script's lowest position-size tier (e.g. BTC 150x, AAVE 100x, TRUMP 30x) */
  pairMaxLeverage: number;
  /** Sorted CoinDCX leverage tiers for this script (e.g. [2,3,4,5,10,15,20,30,40,50,100,150]) */
  leverageTiers: number[];
  /** Max position notional (in quoteCurrency USDT) allowed at the chosen leverage, or null if untiered */
  activeTierMaxNotionalQuote: number | null;
  /** Max position notional (in walletCurrency) allowed at the chosen leverage, or null if untiered */
  activeTierMaxNotionalWallet: number | null;
  /** Effective tiered maintenance margin percentage applied to liquidation calculation */
  effectiveSafetyMarginPct: number;
  /** Minimum wallet amount (margin + entry fee) required to open a minimum valid order at effectiveLeverage */
  minOrderPayWallet: number;
  marginMode: CoinDcxMarginMode;
  walletCurrency: string;
  fxRateApplied: number;
  /** Notional order size in spec.quoteCurrency (e.g. USDT on B-BTC_USDT, INR on BTCINR) */
  notionalQuote: number;
  /** Notional order size converted to walletCurrency */
  notionalWallet: number;
  /** Initial margin required in walletCurrency (equals notionalWallet on Spot BUY) */
  initialMarginWallet: number;
  feeRatePct: number;
  estEntryFeeWallet: number;
  /** Estimated 1% VDA TDS on Indian Spot SELL */
  estSpotSellTdsWallet: number;
  /** Total wallet balance needed to open the trade (margin + entry fee) */
  totalRequiredWallet: number;
  /** Isolated margin estimated liquidation price in spec.quoteCurrency */
  estLiquidationPrice: number | null;
  /** Net P&L in walletCurrency if SL hits (including entry + exit taker fees) */
  estSlPnlWallet: number | null;
  /** Net P&L in walletCurrency if TP hits (including entry + exit fees) */
  estTpPnlWallet: number | null;
}

export function countStepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 4;
  if (Number.isInteger(step)) return 0;
  const s = step.toExponential();
  const expMatch = /e-(\d+)$/i.exec(s);
  if (expMatch) {
    const exp = Number(expMatch[1]);
    const mantissa = s.split('e')[0].replace('.', '').replace(/0+$/, '');
    return Math.min(12, Math.max(exp, mantissa.length - 1 + exp));
  }
  const fixed = step.toString();
  const idx = fixed.indexOf('.');
  return idx >= 0 ? Math.min(12, fixed.length - idx - 1) : 0;
}

/**
 * Floors quantity strictly down to the nearest valid exchange `step` so the order NEVER
 * silently rounds UP to a larger real-money position than the user requested.
 */
export function quantizeDownToStep(value: number, step: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(step) || step <= 0) return Number(value.toFixed(6));
  const decimals = countStepDecimals(step);
  const scale = Math.pow(10, decimals);
  const scaledStep = Math.max(1, Math.round(step * scale));
  // Relative IEEE-754 tolerance (e.g. 0.003 / 0.001 = 2.9999999999999996) without ever rounding 0.99999995 up to 1
  const scaledVal = value * scale;
  const relEps = 1e-12 * Math.max(1, Math.abs(scaledVal));
  const units = Math.floor((scaledVal + relEps) / scaledStep);
  return Number(((units * scaledStep) / scale).toFixed(decimals));
}

/**
 * Rounds price cleanly to the nearest valid exchange tick increment.
 */
export function quantizeNearestTick(value: number, tick: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(tick) || tick <= 0) return Number(value.toFixed(4));
  const decimals = countStepDecimals(tick);
  const scale = Math.pow(10, decimals);
  const scaledTick = Math.max(1, Math.round(tick * scale));
  const units = Math.round((value * scale) / scaledTick);
  return Number((Math.max(1, units) * scaledTick / scale).toFixed(decimals));
}

export interface CoinDcxLeverageTierEntry {
  leverage: number;
  maxNotionalQuote: number;
}

export function parseCoinDcxDynamicLeverageTiers(
  details?: Record<string, number> | null,
): CoinDcxLeverageTierEntry[] {
  if (!details || typeof details !== 'object') return [];
  const entries: CoinDcxLeverageTierEntry[] = [];
  for (const [k, v] of Object.entries(details)) {
    const lev = Math.floor(Number(k));
    const maxNotional = Number(v);
    if (Number.isFinite(lev) && lev >= 1 && Number.isFinite(maxNotional) && maxNotional > 0) {
      entries.push({ leverage: lev, maxNotionalQuote: maxNotional });
    }
  }
  entries.sort((a, b) => a.leverage - b.leverage);
  return entries;
}

/**
 * Computes CoinDCX's progressive (marginal) tiered Maintenance Margin percentage from
 * `dynamic_safety_margin_details` (e.g. 50K * 1.5% + 10K * 2% = 950 / 60K = 1.5833%).
 */
export function resolveCoinDcxEffectiveSafetyMarginPct(
  spec: CoinDcxInstrumentSpec,
  notionalQuote: number,
): number {
  const details = spec.dynamicSafetyMarginDetails;
  if (details && typeof details === 'object') {
    const tiers: Array<{ maxNotional: number; pct: number }> = [];
    for (const [k, v] of Object.entries(details)) {
      if (!k.trim()) continue;
      const cap = Number(k);
      const pct = Number(v);
      if (Number.isFinite(cap) && cap > 0 && Number.isFinite(pct) && pct > 0) {
        tiers.push({ maxNotional: cap, pct });
      }
    }
    if (tiers.length > 0) {
      tiers.sort((a, b) => a.maxNotional - b.maxNotional);
      const refNotional = Number.isFinite(notionalQuote) && notionalQuote > 0 ? notionalQuote : 1;
      let remaining = refNotional;
      let prevCap = 0;
      let weightedMaint = 0;
      for (const t of tiers) {
        if (remaining <= 0) break;
        const sliceCap = Math.max(0, t.maxNotional - prevCap);
        const slice = Math.min(remaining, sliceCap);
        weightedMaint += slice * t.pct;
        remaining -= slice;
        prevCap = t.maxNotional;
      }
      if (remaining > 0) {
        weightedMaint += remaining * tiers[tiers.length - 1].pct;
      }
      return Number((weightedMaint / refNotional).toFixed(4));
    }
  }
  return Number.isFinite(spec.safetyPercentage) && spec.safetyPercentage > 0 ? spec.safetyPercentage : 1.5;
}

export function resolveCoinDcxDynamicLeverageInfo(
  spec: CoinDcxInstrumentSpec,
  side: 'BUY' | 'SELL',
  notionalQuote = 0,
): {
  pairMaxLeverage: number;
  bracketMaxLeverage: number;
  tiers: CoinDcxLeverageTierEntry[];
} {
  if (spec.marketType !== 'FUTURES') {
    return { pairMaxLeverage: 1, bracketMaxLeverage: 1, tiers: [] };
  }
  const rawStatic = Number(side === 'BUY' ? spec.maxLeverageLong : spec.maxLeverageShort);
  const staticMax = Number.isFinite(rawStatic) && rawStatic >= 1 ? Math.floor(rawStatic) : 1;
  const tiers = parseCoinDcxDynamicLeverageTiers(spec.dynamicPositionLeverageDetails);
  if (tiers.length === 0) {
    return { pairMaxLeverage: staticMax, bracketMaxLeverage: staticMax, tiers: [] };
  }
  const pairMaxLeverage = tiers[tiers.length - 1].leverage;
  if (!Number.isFinite(notionalQuote) || notionalQuote <= 0) {
    return { pairMaxLeverage, bracketMaxLeverage: pairMaxLeverage, tiers };
  }
  // Find highest leverage tier whose maxNotionalQuote covers this order's notionalQuote
  let bracketMax = 0;
  for (let i = tiers.length - 1; i >= 0; i -= 1) {
    if (notionalQuote <= tiers[i].maxNotionalQuote + 1e-6) {
      bracketMax = tiers[i].leverage;
      break;
    }
  }
  return { pairMaxLeverage, bracketMaxLeverage: bracketMax, tiers };
}

export function resolveCoinDcxMaxNotionalForLeverage(
  tiers: CoinDcxLeverageTierEntry[],
  leverage: number,
): number | null {
  if (!tiers.length || !Number.isFinite(leverage) || leverage < 1) return null;
  const sorted = [...tiers]
    .filter((t) => Number.isFinite(t.leverage) && t.leverage >= 1 && Number.isFinite(t.maxNotionalQuote) && t.maxNotionalQuote > 0)
    .sort((a, b) => a.leverage - b.leverage);
  if (sorted.length === 0) return null;

  const exact = sorted.find((t) => Math.abs(t.leverage - leverage) < 1e-9);
  if (exact) return exact.maxNotionalQuote;

  const highest = sorted[sorted.length - 1];
  if (leverage > highest.leverage) {
    // Requested leverage exceeds the script's highest dynamic leverage tier
    return 0;
  }

  // CoinDCX leverage tiers define max position notional allowed *up to* each tier's leverage:
  // pick the tightest covering tier (`t.leverage >= leverage`) so intermediate requests never exceed bracket caps.
  const coveringTier = sorted.find((t) => t.leverage >= leverage);
  return coveringTier ? coveringTier.maxNotionalQuote : highest.maxNotionalQuote;
}

export function computeCoinDcxOrderAudit(input: CoinDcxOrderAuditInput): CoinDcxOrderAuditResult {
  const { spec, side, orderType } = input;
  const isFutures = spec.marketType === 'FUTURES';
  const blockingErrors: string[] = [];
  const warnings: string[] = [];

  if (spec.status && spec.status.toLowerCase() !== 'active') {
    blockingErrors.push(`${spec.pair} is currently "${spec.status}" on CoinDCX.`);
  }
  if (spec.exitOnly) {
    blockingErrors.push(`${spec.pair} is in exit-only mode on CoinDCX (new positions disabled).`);
  }

  const marginCurrency: CoinDcxMarginCurrency = isFutures
    ? input.marginCurrency || spec.marginCurrency || 'INR'
    : spec.quoteCurrency.toUpperCase() === 'INR'
      ? 'INR'
      : 'USDT';
  const marginMode: CoinDcxMarginMode = input.marginMode === 'crossed' ? 'crossed' : 'isolated';
  const walletCurrency = isFutures ? marginCurrency : spec.quoteCurrency.toUpperCase();

  // CoinDCX official Futures rule: Cross margin is supported ONLY on USDT-margined Futures
  if (isFutures && marginCurrency === 'INR' && marginMode === 'crossed') {
    blockingErrors.push(
      'Cross margin is only supported on USDT-margined CoinDCX Futures. Switch to Isolated margin or USDT wallet.',
    );
  }

  // FX rate: Futures pairs (B-BTC_USDT) are quoted in USDT; INR wallet multiplies by CoinDCX official USDTINR rate
  let fxRateApplied = 1;
  if (isFutures && marginCurrency === 'INR' && spec.quoteCurrency.toUpperCase() !== 'INR') {
    if (
      typeof spec.usdtInrConversionRate === 'number' &&
      Number.isFinite(spec.usdtInrConversionRate) &&
      spec.usdtInrConversionRate > 10
    ) {
      fxRateApplied = spec.usdtInrConversionRate;
    } else {
      blockingErrors.push('Live CoinDCX USDT/INR conversion rate unavailable — refresh before placing INR Futures trade.');
    }
  }

  const rawQty = Number(input.quantity);
  const quantizedQty = quantizeDownToStep(rawQty, spec.quantityIncrement);
  if (!Number.isFinite(rawQty) || rawQty <= 0 || quantizedQty <= 0) {
    blockingErrors.push(
      `Quantity must be at least ${spec.minQuantity} ${spec.baseCurrency} (step ${spec.quantityIncrement}).`,
    );
  } else if (quantizedQty < spec.minQuantity - 1e-12) {
    blockingErrors.push(
      `Minimum quantity on CoinDCX for ${spec.pair} is ${spec.minQuantity} ${spec.baseCurrency}.`,
    );
  }
  if (quantizedQty > spec.maxQuantity && spec.maxQuantity > 0) {
    blockingErrors.push(`Maximum order quantity for ${spec.pair} is ${spec.maxQuantity} ${spec.baseCurrency}.`);
  }
  if (
    orderType === 'MARKET' &&
    typeof spec.maxMarketOrderQuantity === 'number' &&
    spec.maxMarketOrderQuantity > 0 &&
    quantizedQty > spec.maxMarketOrderQuantity
  ) {
    blockingErrors.push(
      `Maximum MARKET order size for ${spec.pair} is ${spec.maxMarketOrderQuantity} ${spec.baseCurrency}. Use LIMIT or reduce qty.`,
    );
  }
  if (quantizedQty > 0 && Math.abs(rawQty - quantizedQty) > spec.quantityIncrement * 0.01) {
    warnings.push(`Quantity rounded down to valid CoinDCX step: ${quantizedQty} ${spec.baseCurrency}.`);
  }

  const refRawPrice =
    orderType === 'LIMIT'
      ? Number(input.price)
      : input.preferInputPrice && Number.isFinite(Number(input.price)) && Number(input.price) > 0
        ? Number(input.price)
        : Number(spec.liveMarkPrice || spec.livePrice || input.price);
  const quantizedPrice = quantizeNearestTick(refRawPrice, spec.priceIncrement);
  if (!Number.isFinite(quantizedPrice) || quantizedPrice <= 0) {
    blockingErrors.push('Valid live/limit price is required.');
  } else if (orderType === 'LIMIT') {
    if (spec.minPrice > 0 && quantizedPrice < spec.minPrice) {
      blockingErrors.push(`Limit price cannot be below CoinDCX min price (${spec.minPrice}).`);
    }
    if (spec.maxPrice > 0 && quantizedPrice > spec.maxPrice) {
      blockingErrors.push(`Limit price cannot exceed CoinDCX max price (${spec.maxPrice}).`);
    }
  }

  const notionalQuote = quantizedQty * quantizedPrice;
  if (!Number.isFinite(notionalQuote) || (quantizedQty > 0 && quantizedPrice > 0 && notionalQuote <= 0)) {
    blockingErrors.push('Order notional value is out of valid finite range.');
  }
  if (spec.minNotional > 0 && quantizedQty > 0 && quantizedPrice > 0 && Number.isFinite(notionalQuote) && notionalQuote < spec.minNotional - 1e-6) {
    const step = Math.max(spec.quantityIncrement, 1e-12);
    const minQtyForNotional = Math.ceil(spec.minNotional / quantizedPrice / step - 1e-10) * step;
    blockingErrors.push(
      `Order value (${notionalQuote.toFixed(2)} ${spec.quoteCurrency}) is below CoinDCX minimum (${spec.minNotional} ${spec.quoteCurrency}). Try >= ${Number(minQtyForNotional.toFixed(countStepDecimals(spec.quantityIncrement)))} ${spec.baseCurrency}.`,
    );
  }

  // Dynamic per-script & per-position-size CoinDCX leverage validation
  const levInfo = resolveCoinDcxDynamicLeverageInfo(spec, side, notionalQuote);
  const pairMaxLeverage = levInfo.pairMaxLeverage;
  const maxLeverageAllowed = levInfo.bracketMaxLeverage;
  const leverageTiers = levInfo.tiers.map((t) => t.leverage);
  const requestedLev = Math.round(Number(input.leverage || 1));
  const effectiveLeverage = isFutures ? Math.min(pairMaxLeverage, Math.max(1, requestedLev || 1)) : 1;
  const activeTierMaxNotionalQuote = isFutures
    ? resolveCoinDcxMaxNotionalForLeverage(levInfo.tiers, effectiveLeverage)
    : null;
  const activeTierMaxNotionalWallet =
    activeTierMaxNotionalQuote !== null ? Number((activeTierMaxNotionalQuote * fxRateApplied).toFixed(2)) : null;

  if (isFutures && requestedLev > pairMaxLeverage) {
    blockingErrors.push(
      `Max leverage for ${spec.pair} (${side}) on CoinDCX is ${pairMaxLeverage}x (requested ${requestedLev}x).`,
    );
  } else if (isFutures && notionalQuote > 0 && maxLeverageAllowed === 0) {
    const maxCap = levInfo.tiers[0]?.maxNotionalQuote ?? 0;
    const sym = walletCurrency === 'INR' ? '₹' : '$';
    blockingErrors.push(
      `Order exceeds CoinDCX maximum position size for ${spec.pair} (${sym}${(maxCap * fxRateApplied).toFixed(0)} / $${maxCap.toLocaleString('en-US')}) — reduce quantity.`,
    );
  } else if (
    isFutures &&
    notionalQuote > 0 &&
    ((activeTierMaxNotionalQuote !== null && notionalQuote > activeTierMaxNotionalQuote + 1e-6) ||
      effectiveLeverage > maxLeverageAllowed)
  ) {
    const sym = walletCurrency === 'INR' ? '₹' : '$';
    const maxW = activeTierMaxNotionalQuote !== null ? (activeTierMaxNotionalQuote * fxRateApplied).toFixed(0) : '0';
    blockingErrors.push(
      `At ${effectiveLeverage}x, CoinDCX max position for ${spec.pair} is ${sym}${maxW} ($${(activeTierMaxNotionalQuote ?? 0).toLocaleString('en-US')}) — lower leverage to <= ${maxLeverageAllowed}x or reduce qty.`,
    );
  }

  // Validate SL / TP strictly — never silently drop invalid non-null values
  const hasSlInput = input.slPrice !== undefined && input.slPrice !== null;
  const hasTpInput = input.tpPrice !== undefined && input.tpPrice !== null;
  const numSl = hasSlInput ? Number(input.slPrice) : null;
  const numTp = hasTpInput ? Number(input.tpPrice) : null;
  if (hasSlInput && (!Number.isFinite(numSl) || (numSl as number) <= 0)) {
    blockingErrors.push('Invalid Stop Loss price — enter a positive number or clear SL.');
  }
  if (hasTpInput && (!Number.isFinite(numTp) || (numTp as number) <= 0)) {
    blockingErrors.push('Invalid Take Profit price — enter a positive number or clear TP.');
  }
  const rawSl = numSl !== null && Number.isFinite(numSl) && numSl > 0 ? numSl : null;
  const rawTp = numTp !== null && Number.isFinite(numTp) && numTp > 0 ? numTp : null;
  const quantizedSl = rawSl !== null ? quantizeNearestTick(rawSl, spec.priceIncrement) : null;
  const quantizedTp = rawTp !== null ? quantizeNearestTick(rawTp, spec.priceIncrement) : null;

  if (!isFutures && (quantizedSl !== null || quantizedTp !== null)) {
    warnings.push(
      'CoinDCX Spot API does not attach automatic SL/TP on entry orders (attached Spot brackets are omitted on Worker or rejected on Desktop direct Spot execution — manage Spot exits manually or use CoinDCX Futures).',
    );
  } else if (isFutures && orderType === 'LIMIT' && (quantizedSl !== null || quantizedTp !== null)) {
    blockingErrors.push(
      'CoinDCX Futures LIMIT orders do not support attached stopLoss/takeProfit brackets; clear SL/TP or use MARKET order to avoid unhedged execution.',
    );
  }
  if (isFutures && quantizedPrice > 0) {
    if (quantizedSl !== null) {
      const badSl = side === 'BUY' ? quantizedSl >= quantizedPrice : quantizedSl <= quantizedPrice;
      if (badSl) {
        blockingErrors.push(
          side === 'BUY'
            ? `Stop Loss (${quantizedSl}) must be strictly below entry/mark price (${quantizedPrice}) for BUY.`
            : `Stop Loss (${quantizedSl}) must be strictly above entry/mark price (${quantizedPrice}) for SELL.`,
        );
      }
    }
    if (quantizedTp !== null) {
      const badTp = side === 'BUY' ? quantizedTp <= quantizedPrice : quantizedTp >= quantizedPrice;
      if (badTp) {
        blockingErrors.push(
          side === 'BUY'
            ? `Take Profit (${quantizedTp}) must be strictly above entry/mark price (${quantizedPrice}) for BUY.`
            : `Take Profit (${quantizedTp}) must be strictly below entry/mark price (${quantizedPrice}) for SELL.`,
        );
      }
    }
  }

  // Exact financial math in wallet currency
  const notionalWallet = notionalQuote * fxRateApplied;
  const initialMarginWallet = isFutures
    ? notionalWallet / effectiveLeverage
    : side === 'BUY'
      ? notionalWallet
      : 0;
  // Marketable LIMIT orders crossing live price execute as Taker on CoinDCX (no post-only)
  const liveRefForFee = Number(spec.liveMarkPrice || spec.livePrice || 0);
  const isMarketableLimit =
    orderType === 'LIMIT' &&
    liveRefForFee > 0 &&
    ((side === 'BUY' && quantizedPrice >= liveRefForFee) || (side === 'SELL' && quantizedPrice <= liveRefForFee));
  const feeRatePct = orderType === 'LIMIT' && !isMarketableLimit ? spec.makerFeePct : spec.takerFeePct;
  const estEntryFeeWallet = notionalWallet * (feeRatePct / 100);
  // Indian Section 194S 1% VDA TDS applies on INR Spot SELL and BOTH sides of Crypto-to-Crypto (USDT) Spot trades.
  // On INR Spot SELL, TDS is deducted from INR sell proceeds; on Crypto-to-Crypto Spot BUY, it is required from the quote wallet.
  const isSpotTdsApplicable = !isFutures && (side === 'SELL' || spec.quoteCurrency.toUpperCase() !== 'INR');
  const estSpotSellTdsWallet = isSpotTdsApplicable ? Math.max(0, notionalWallet - estEntryFeeWallet) * 0.01 : 0;
  const isQuoteWalletTds = !isFutures && side === 'BUY' && isSpotTdsApplicable;
  const totalRequiredWallet =
    isFutures || side === 'BUY'
      ? initialMarginWallet + estEntryFeeWallet + (isQuoteWalletTds ? estSpotSellTdsWallet : 0)
      : 0;

  // Balance sufficiency guard when live wallet balance is known
  if (isFutures || side === 'BUY') {
    if (
      typeof input.availableWalletBalance === 'number' &&
      Number.isFinite(input.availableWalletBalance) &&
      totalRequiredWallet > input.availableWalletBalance + 1e-6
    ) {
      const sym = walletCurrency === 'INR' ? '₹' : '$';
      blockingErrors.push(
        `Insufficient ${walletCurrency} ${isFutures ? 'Futures' : 'Spot'} balance: need ~${sym}${totalRequiredWallet.toFixed(2)}, available ${sym}${input.availableWalletBalance.toFixed(2)}.`,
      );
    }
  } else if (!isFutures && side === 'SELL') {
    if (
      typeof input.availableBaseBalance === 'number' &&
      Number.isFinite(input.availableBaseBalance) &&
      quantizedQty > input.availableBaseBalance + 1e-12
    ) {
      blockingErrors.push(
        `Insufficient ${spec.baseCurrency} Spot balance: trying to sell ${quantizedQty}, available ${input.availableBaseBalance}.`,
      );
    }
  }

  // Minimum valid wallet outlay (ceiled to cent so displayed Min ₹ always passes CoinDCX validation)
  let minOrderPayWallet = 0;
  if (quantizedPrice > 0 && (isFutures || side === 'BUY')) {
    const step = Math.max(spec.quantityIncrement, 1e-12);
    const minByNotional =
      spec.minNotional > 0 ? Math.ceil(spec.minNotional / quantizedPrice / step - 1e-10) * step : 0;
    const minValidQty = Math.max(spec.minQuantity, minByNotional);
    const minNotionalWallet = minValidQty * quantizedPrice * fxRateApplied;
    const minMargin = isFutures ? minNotionalWallet / effectiveLeverage : minNotionalWallet;
    const minFee = minNotionalWallet * (feeRatePct / 100);
    const minTds = isQuoteWalletTds ? Math.max(0, minNotionalWallet - minFee) * 0.01 : 0;
    minOrderPayWallet = Math.ceil((minMargin + minFee + minTds) * 100 - 1e-9) / 100;
  }

  // Isolated Liquidation Price estimate using CoinDCX progressive tiered `dynamic_safety_margin_details`
  // plus entry/exit fee buffer and exchange `liquidationFeePct` so high-leverage liq distance is never overstated
  const effectiveSafetyMarginPct = isFutures
    ? resolveCoinDcxEffectiveSafetyMarginPct(spec, notionalQuote)
    : 0;
  let estLiquidationPrice: number | null = null;
  if (isFutures && marginMode === 'isolated' && quantizedPrice > 0 && effectiveLeverage >= 1) {
    const mmr = Math.max(0.0025, Math.min(0.2, effectiveSafetyMarginPct / 100));
    const entryExitFeeRate =
      Math.max(0, (Number(feeRatePct) || 0) + (Number(spec.takerFeePct) || 0)) / 100;
    const liqFeeRate =
      Number.isFinite(spec.liquidationFeePct) && spec.liquidationFeePct > 0
        ? Math.min(0.1, spec.liquidationFeePct / 100)
        : 0;
    const netBuffer = 1 / effectiveLeverage - mmr - entryExitFeeRate - liqFeeRate;
    if (netBuffer <= 0) {
      const totalDrainPct = (mmr + entryExitFeeRate + liqFeeRate) * 100;
      warnings.push(
        `At ${effectiveLeverage}x, initial margin (${(100 / effectiveLeverage).toFixed(2)}%) is at/below maintenance + liquidation/fee buffer (${totalDrainPct.toFixed(2)}%) — immediate liquidation risk.`,
      );
    } else {
      const rawLiq =
        side === 'BUY'
          ? quantizedPrice * (1 - netBuffer)
          : quantizedPrice * (1 + netBuffer);
      estLiquidationPrice = rawLiq > 0 ? quantizeNearestTick(rawLiq, spec.priceIncrement) : null;
    }
  }

  // Net SL / TP P&L in wallet currency (entry fee on entry notional + exit taker fee on actual exit notional)
  let estSlPnlWallet: number | null = null;
  let estTpPnlWallet: number | null = null;
  if (isFutures && quantizedPrice > 0 && quantizedQty > 0) {
    if (quantizedSl !== null) {
      const grossQuote =
        side === 'BUY'
          ? (quantizedSl - quantizedPrice) * quantizedQty
          : (quantizedPrice - quantizedSl) * quantizedQty;
      const slExitFeeWallet = quantizedSl * quantizedQty * fxRateApplied * (spec.takerFeePct / 100);
      estSlPnlWallet = Number((grossQuote * fxRateApplied - estEntryFeeWallet - slExitFeeWallet).toFixed(2));
    }
    if (quantizedTp !== null) {
      const grossQuote =
        side === 'BUY'
          ? (quantizedTp - quantizedPrice) * quantizedQty
          : (quantizedPrice - quantizedTp) * quantizedQty;
      const tpExitFeeWallet = quantizedTp * quantizedQty * fxRateApplied * (spec.takerFeePct / 100);
      estTpPnlWallet = Number((grossQuote * fxRateApplied - estEntryFeeWallet - tpExitFeeWallet).toFixed(2));
    }
  }

  if (isFutures && marginMode === 'crossed') {
    warnings.push(`Cross Margin shares your entire ${walletCurrency} Futures wallet as collateral.`);
  }
  if (isFutures && effectiveLeverage >= 10) {
    warnings.push(`High leverage (${effectiveLeverage}x) carries tight liquidation risk.`);
  }
  if (isSpotTdsApplicable) {
    warnings.push(
      spec.quoteCurrency.toUpperCase() === 'INR'
        ? 'Indian Spot crypto sells are subject to 1% VDA TDS on CoinDCX.'
        : 'Indian crypto-to-crypto (USDT) Spot trades are subject to 1% VDA TDS on CoinDCX.',
    );
  }

  return {
    valid: blockingErrors.length === 0,
    blockingErrors,
    warnings,
    quantizedQty,
    quantizedPrice,
    quantizedSl: isFutures ? quantizedSl : null,
    quantizedTp: isFutures ? quantizedTp : null,
    effectiveLeverage,
    maxLeverageAllowed,
    pairMaxLeverage,
    leverageTiers,
    activeTierMaxNotionalQuote,
    activeTierMaxNotionalWallet,
    effectiveSafetyMarginPct,
    minOrderPayWallet,
    marginMode,
    walletCurrency,
    fxRateApplied,
    notionalQuote: Number(notionalQuote.toFixed(4)),
    notionalWallet: Number(notionalWallet.toFixed(2)),
    initialMarginWallet: Number(initialMarginWallet.toFixed(2)),
    feeRatePct,
    estEntryFeeWallet: Number(estEntryFeeWallet.toFixed(2)),
    estSpotSellTdsWallet: Number(estSpotSellTdsWallet.toFixed(2)),
    totalRequiredWallet: Number(totalRequiredWallet.toFixed(2)),
    estLiquidationPrice,
    estSlPnlWallet,
    estTpPnlWallet,
  };
}
