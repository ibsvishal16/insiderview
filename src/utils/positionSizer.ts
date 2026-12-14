import type { PaperOrderSide, PaperOrderType } from '../types/market';

export const RISK_PERCENT_PRESETS = [0.25, 0.5, 1, 2, 3, 5] as const;

export interface PositionSizingInput {
  side: PaperOrderSide;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  accountEquity: number;
  /** Risk fraction of account equity (e.g., 0.01 = 1%) */
  riskFraction: number;
  currentMarketPrice?: number | null;
  /** Optional quantity step (e.g. 1 for NSE equities, 0.01 for FX lots, lotSize for F&O) */
  qtyStep?: number;
}

export interface PositionSizingResult {
  valid: boolean;
  side: PaperOrderSide;
  orderType: PaperOrderType;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  stopDistance: number;
  targetDistance: number;
  riskAmount: number;
  estimatedProfit: number;
  riskRewardRatio: number;
  recommendedQty: number;
}

function roundOrderQty(rawQty: number, qtyStep?: number): number {
  if (!Number.isFinite(rawQty) || rawQty <= 0) return 0;
  if (typeof qtyStep === 'number' && Number.isFinite(qtyStep) && qtyStep > 0) {
    const stepped = Math.floor(rawQty / qtyStep) * qtyStep;
    const clamped = stepped > 0 ? stepped : qtyStep;
    return Math.round(clamped * 10_000) / 10_000;
  }
  if (rawQty >= 100) return Math.round(rawQty * 10) / 10;
  if (rawQty >= 10) return Math.round(rawQty * 100) / 100;
  if (rawQty >= 1) return Math.round(rawQty * 1000) / 1000;
  return Math.max(0.0001, Math.round(rawQty * 10_000) / 10_000);
}

/**
 * Pure institutional Position Sizing & Order Classification calculator for on-chart
 * Long / Short Position tools.
 */
export function computePositionSizing(input: PositionSizingInput): PositionSizingResult {
  const { side, entryPrice, stopPrice, targetPrice } = input;
  const accountEquity =
    Number.isFinite(input.accountEquity) && input.accountEquity > 0 ? input.accountEquity : 0;
  const riskFraction =
    Number.isFinite(input.riskFraction) ? Math.max(0, Math.min(1, input.riskFraction)) : 0.01;

  const stopDistance = Math.abs(entryPrice - stopPrice);
  const targetDistance = Math.abs(targetPrice - entryPrice);
  const validGeometry =
    Number.isFinite(entryPrice) &&
    entryPrice > 0 &&
    Number.isFinite(stopPrice) &&
    stopPrice > 0 &&
    Number.isFinite(targetPrice) &&
    targetPrice > 0 &&
    stopDistance > 0 &&
    (side === 'BUY'
      ? stopPrice < entryPrice && targetPrice > entryPrice
      : stopPrice > entryPrice && targetPrice < entryPrice);

  const riskAmount = accountEquity * riskFraction;
  const rawQty = validGeometry && stopDistance > 0 ? riskAmount / stopDistance : 0;
  const recommendedQty = roundOrderQty(rawQty, input.qtyStep);
  const riskRewardRatio = stopDistance > 0 ? targetDistance / stopDistance : 0;
  const estimatedProfit = recommendedQty * targetDistance;

  let orderType: PaperOrderType = 'MARKET';
  const livePrice = input.currentMarketPrice;
  if (typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0 && entryPrice > 0) {
    const pctDiff = Math.abs(entryPrice - livePrice) / livePrice;
    if (pctDiff > 0.0015) {
      if (side === 'BUY') {
        orderType = entryPrice < livePrice ? 'LIMIT' : 'STOP';
      } else {
        orderType = entryPrice > livePrice ? 'LIMIT' : 'STOP';
      }
    }
  }

  return {
    valid: validGeometry && recommendedQty > 0,
    side,
    orderType,
    entryPrice,
    stopPrice,
    targetPrice,
    stopDistance,
    targetDistance,
    riskAmount,
    estimatedProfit,
    riskRewardRatio,
    recommendedQty,
  };
}
