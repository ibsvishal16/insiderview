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
  source: 'COINDCX_LIVE_SPEC' | 'FALLBACK';
}

export interface CoinDcxOrderAuditInput {
  spec: CoinDcxInstrumentSpec;
  side: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT';
  quantity: number;
  /** Limit price (for LIMIT) or live reference price (for MARKET) in spec.quoteCurrency */
  price: number;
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
  maxLeverageAllowed: number;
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
    return Math.min(8, Math.max(exp, mantissa.length - 1 + exp));
  }
  const fixed = step.toString();
  const idx = fixed.indexOf('.');
  return idx >= 0 ? Math.min(8, fixed.length - idx - 1) : 0;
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
  // Add tiny epsilon to avoid float floor glitches like 0.003 / 0.001 === 2.9999999999999996
  const units = Math.floor((value * scale + 1e-7) / scaledStep);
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

  const maxLeverageAllowed = isFutures
    ? Math.max(1, Math.floor(side === 'BUY' ? spec.maxLeverageLong : spec.maxLeverageShort))
    : 1;
  const requestedLev = Math.round(Number(input.leverage || 1));
  const effectiveLeverage = isFutures ? Math.min(maxLeverageAllowed, Math.max(1, requestedLev || 1)) : 1;
  if (isFutures && requestedLev > maxLeverageAllowed) {
    blockingErrors.push(
      `Max leverage for ${spec.pair} (${side}) on CoinDCX is ${maxLeverageAllowed}x (requested ${requestedLev}x).`,
    );
  }

  const marginCurrency: CoinDcxMarginCurrency = isFutures
    ? input.marginCurrency || spec.marginCurrency || 'INR'
    : spec.quoteCurrency.toUpperCase() === 'INR'
      ? 'INR'
      : 'USDT';
  const marginMode: CoinDcxMarginMode = input.marginMode === 'crossed' ? 'crossed' : 'isolated';
  const walletCurrency = isFutures ? marginCurrency : spec.quoteCurrency.toUpperCase();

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
  if (spec.minNotional > 0 && quantizedQty > 0 && quantizedPrice > 0 && notionalQuote < spec.minNotional - 1e-6) {
    const minQtyForNotional =
      Math.ceil((spec.minNotional / quantizedPrice) / Math.max(spec.quantityIncrement, 1e-8)) *
      Math.max(spec.quantityIncrement, 1e-8);
    blockingErrors.push(
      `Order value (${notionalQuote.toFixed(2)} ${spec.quoteCurrency}) is below CoinDCX minimum (${spec.minNotional} ${spec.quoteCurrency}). Try >= ${Number(minQtyForNotional.toFixed(countStepDecimals(spec.quantityIncrement)))} ${spec.baseCurrency}.`,
    );
  }

  // Validate SL / TP strictly
  const rawSl = typeof input.slPrice === 'number' && Number.isFinite(input.slPrice) && input.slPrice > 0 ? input.slPrice : null;
  const rawTp = typeof input.tpPrice === 'number' && Number.isFinite(input.tpPrice) && input.tpPrice > 0 ? input.tpPrice : null;
  const quantizedSl = rawSl !== null ? quantizeNearestTick(rawSl, spec.priceIncrement) : null;
  const quantizedTp = rawTp !== null ? quantizeNearestTick(rawTp, spec.priceIncrement) : null;

  if (!isFutures && (quantizedSl !== null || quantizedTp !== null)) {
    warnings.push(
      'CoinDCX Spot API does not attach automatic SL/TP on entry orders. Manage SL/TP manually or use CoinDCX Futures.',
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
  const feeRatePct = orderType === 'LIMIT' ? spec.makerFeePct : spec.takerFeePct;
  const estEntryFeeWallet = notionalWallet * (feeRatePct / 100);
  const estSpotSellTdsWallet = !isFutures && side === 'SELL' ? notionalWallet * 0.01 : 0;
  const totalRequiredWallet =
    isFutures || side === 'BUY' ? initialMarginWallet + estEntryFeeWallet : 0;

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

  // Isolated Liquidation Price estimate (includes CoinDCX maintenance margin `safety_percentage`)
  let estLiquidationPrice: number | null = null;
  if (isFutures && quantizedPrice > 0 && effectiveLeverage >= 1) {
    const mmr = Math.max(0.004, Math.min(0.2, (spec.safetyPercentage || 1.5) / 100));
    const rawLiq =
      side === 'BUY'
        ? quantizedPrice * (1 - 1 / effectiveLeverage + mmr)
        : quantizedPrice * (1 + 1 / effectiveLeverage - mmr);
    estLiquidationPrice = rawLiq > 0 ? quantizeNearestTick(rawLiq, spec.priceIncrement) : null;
  }

  // Net SL / TP P&L in wallet currency (including entry + taker exit fee)
  const exitTakerFeeWallet = notionalWallet * (spec.takerFeePct / 100);
  const roundTripFeeWallet = estEntryFeeWallet + exitTakerFeeWallet;
  let estSlPnlWallet: number | null = null;
  let estTpPnlWallet: number | null = null;
  if (isFutures && quantizedPrice > 0 && quantizedQty > 0) {
    if (quantizedSl !== null) {
      const grossQuote =
        side === 'BUY'
          ? (quantizedSl - quantizedPrice) * quantizedQty
          : (quantizedPrice - quantizedSl) * quantizedQty;
      estSlPnlWallet = Number((grossQuote * fxRateApplied - roundTripFeeWallet).toFixed(2));
    }
    if (quantizedTp !== null) {
      const grossQuote =
        side === 'BUY'
          ? (quantizedTp - quantizedPrice) * quantizedQty
          : (quantizedPrice - quantizedTp) * quantizedQty;
      estTpPnlWallet = Number((grossQuote * fxRateApplied - roundTripFeeWallet).toFixed(2));
    }
  }

  if (isFutures && marginMode === 'crossed') {
    warnings.push(`Cross Margin shares your entire ${walletCurrency} Futures wallet as collateral.`);
  }
  if (isFutures && effectiveLeverage >= 10) {
    warnings.push(`High leverage (${effectiveLeverage}x) carries tight liquidation risk.`);
  }
  if (!isFutures && side === 'SELL') {
    warnings.push('Indian Spot crypto sells are subject to 1% VDA TDS on CoinDCX.');
  }

  return {
    valid: blockingErrors.length === 0,
    blockingErrors,
    warnings,
    quantizedQty,
    quantizedPrice,
    quantizedSl,
    quantizedTp,
    effectiveLeverage,
    maxLeverageAllowed,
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
