/**
 * Pip-to-price and price-to-pip calculators for One-Click SELL/BUY and Order Line controls.
 */

import { OrderSide } from '../types/trading';

export function inferPipSize(instrumentId: string): number {
  const clean = instrumentId.trim().toUpperCase();
  const sym = clean.includes(':') ? clean.split(':')[1] : clean;
  if (sym.endsWith('JPY')) return 0.01;
  if (sym.includes('XAU') || sym.includes('XAG') || sym.includes('BTC') || sym.includes('ETH')) {
    return 0.1;
  }
  if (clean.startsWith('NSE:') || clean.startsWith('BSE:')) return 0.05;
  return 0.0001;
}

export function inferPricePrecision(pipSize: number): number {
  if (pipSize >= 0.1) return 2;
  if (pipSize >= 0.01) return 3;
  return 5;
}

export function roundPrice(value: number, precision: number): number {
  const factor = Math.pow(10, Math.max(0, Math.min(10, precision)));
  return Math.round(value * factor) / factor;
}

export interface SlTpPipCalcParams {
  instrumentId: string;
  side: OrderSide;
  entryPrice: number;
  slPips?: number | null;
  tpPips?: number | null;
  pipSize?: number;
  pricePrecision?: number;
}

export interface SlTpPrices {
  stopLoss: number | null;
  takeProfit: number | null;
  pipSize: number;
}

/** Convert Stop-Loss and Take-Profit pip distances into direction-validated prices. */
export function calculateSlTpFromPips(params: SlTpPipCalcParams): SlTpPrices {
  if (!Number.isFinite(params.entryPrice) || params.entryPrice <= 0) {
    throw new RangeError(`Invalid entryPrice: ${params.entryPrice}`);
  }
  const pipSize =
    params.pipSize && params.pipSize > 0 ? params.pipSize : inferPipSize(params.instrumentId);
  const precision =
    typeof params.pricePrecision === 'number'
      ? params.pricePrecision
      : inferPricePrecision(pipSize);

  let stopLoss: number | null = null;
  let takeProfit: number | null = null;

  if (typeof params.slPips === 'number' && Number.isFinite(params.slPips)) {
    if (params.slPips <= 0) {
      throw new RangeError(`slPips must be > 0, got ${params.slPips}`);
    }
    const offset = params.slPips * pipSize;
    const rawSl = params.side === 'BUY' ? params.entryPrice - offset : params.entryPrice + offset;
    if (rawSl <= 0) {
      throw new RangeError(`Computed Stop Loss <= 0 (${rawSl})`);
    }
    stopLoss = roundPrice(rawSl, precision);
  }

  if (typeof params.tpPips === 'number' && Number.isFinite(params.tpPips)) {
    if (params.tpPips <= 0) {
      throw new RangeError(`tpPips must be > 0, got ${params.tpPips}`);
    }
    const offset = params.tpPips * pipSize;
    const rawTp = params.side === 'BUY' ? params.entryPrice + offset : params.entryPrice - offset;
    if (rawTp <= 0) {
      throw new RangeError(`Computed Take Profit <= 0 (${rawTp})`);
    }
    takeProfit = roundPrice(rawTp, precision);
  }

  if (params.side === 'BUY') {
    if (stopLoss !== null && stopLoss >= params.entryPrice) {
      throw new RangeError(`BUY Stop Loss (${stopLoss}) must be below entry (${params.entryPrice})`);
    }
    if (takeProfit !== null && takeProfit <= params.entryPrice) {
      throw new RangeError(`BUY Take Profit (${takeProfit}) must be above entry (${params.entryPrice})`);
    }
  } else {
    if (stopLoss !== null && stopLoss <= params.entryPrice) {
      throw new RangeError(`SELL Stop Loss (${stopLoss}) must be above entry (${params.entryPrice})`);
    }
    if (takeProfit !== null && takeProfit >= params.entryPrice) {
      throw new RangeError(`SELL Take Profit (${takeProfit}) must be below entry (${params.entryPrice})`);
    }
  }

  return { stopLoss, takeProfit, pipSize };
}

/** Convert absolute chart Order Line drag prices back into signed pip offsets. */
export function calculatePricesToPips(params: {
  instrumentId: string;
  side: OrderSide;
  entryPrice: number;
  targetPrice: number;
  pipSize?: number;
}): number {
  const pipSize =
    params.pipSize && params.pipSize > 0 ? params.pipSize : inferPipSize(params.instrumentId);
  const diff =
    params.side === 'BUY'
      ? params.targetPrice - params.entryPrice
      : params.entryPrice - params.targetPrice;
  return Math.round((diff / pipSize) * 10) / 10;
}
