/**
 * Strict TypeScript domain contracts for Idempotent Order FSM, Live Paper Trading Positions,
 * One-Click Trading Safety Guard, and SL/TP Pip Calculations.
 */

export type OrderSide = 'BUY' | 'SELL';
export type OrderType = 'MARKET' | 'LIMIT' | 'STOP';
export type OrderStatus =
  | 'PENDING'
  | 'SENT'
  | 'ACKNOWLEDGED'
  | 'FILLED'
  | 'PARTIALLY_FILLED'
  | 'REJECTED'
  | 'CANCELLED';
export type PositionStatus = 'OPEN' | 'CLOSED';

export const VALID_ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  PENDING: ['SENT', 'REJECTED', 'CANCELLED'],
  SENT: ['ACKNOWLEDGED', 'REJECTED', 'CANCELLED'],
  ACKNOWLEDGED: ['PARTIALLY_FILLED', 'FILLED', 'REJECTED', 'CANCELLED'],
  PARTIALLY_FILLED: ['PARTIALLY_FILLED', 'FILLED', 'CANCELLED'],
  FILLED: [],
  REJECTED: [],
  CANCELLED: [],
};

export class InvalidOrderTransitionError extends Error {
  constructor(
    public readonly fromStatus: OrderStatus,
    public readonly toStatus: OrderStatus,
  ) {
    super(`Invalid order state transition: ${fromStatus} -> ${toStatus}`);
    this.name = 'InvalidOrderTransitionError';
  }
}

export function assertValidOrderTransition(fromStatus: OrderStatus, toStatus: OrderStatus): void {
  const allowed = VALID_ORDER_TRANSITIONS[fromStatus] ?? [];
  if (!allowed.includes(toStatus)) {
    throw new InvalidOrderTransitionError(fromStatus, toStatus);
  }
}

export interface TradingOrder {
  orderId: string;
  idempotencyKey: string;
  accountId: string;
  instrumentId: string;
  side: OrderSide;
  orderType: OrderType;
  lotSize: number;
  contractSize: number;
  requestedPrice: number | null;
  fillPrice: number | null;
  filledLotSize: number;
  stopLoss: number | null;
  takeProfit: number | null;
  slippageApplied: number;
  status: OrderStatus;
  rejectReason: string | null;
  createdAt: string;
  updatedAt: string;
  updatedAtMs: number;
}

export interface TradingPosition {
  positionId: string;
  accountId: string;
  orderId: string;
  instrumentId: string;
  side: OrderSide;
  lotSize: number;
  contractSize: number;
  entryPrice: number;
  currentPrice: number;
  marginRequired: number;
  stopLoss: number | null;
  takeProfit: number | null;
  unrealizedPnl: number;
  realizedPnl: number;
  status: PositionStatus;
  closeReason: string | null;
  closePrice: number | null;
  openedAt: string;
  closedAt: string | null;
  updatedAt: string;
  updatedAtMs: number;
}

export interface TradingAccount {
  accountId: string;
  initialBalance: number;
  balance: number;
  marginUsed: number;
  freeMargin: number;
  unrealizedPnl: number;
  realizedPnl: number;
  equity: number;
  marginLevelPct: number | null;
  leverage: number;
  currency: string;
  openPositionsCount: number;
}

export interface OrderSubmissionPayload {
  idempotency_key: string;
  account_id: string;
  instrument_id: string;
  side: OrderSide;
  order_type: OrderType;
  lot_size: number;
  contract_size?: number;
  requested_price?: number | null;
  stop_loss?: number | null;
  take_profit?: number | null;
}

export interface OneClickSafetyConfig {
  requireConfirmation: boolean;
  defaultSlippagePips?: number;
}

export interface UiOrderIntent {
  accountId?: string;
  instrumentId: string;
  side: OrderSide;
  orderType?: OrderType;
  lotSize: number;
  contractSize?: number;
  entryReferencePrice: number;
  requestedPrice?: number | null;
  stopLossPrice?: number | null;
  takeProfitPrice?: number | null;
  slPips?: number | null;
  tpPips?: number | null;
  pipSize?: number;
  pricePrecision?: number;
  idempotencyKey?: string;
}

export type OrderSubmitOutcome =
  | { status: 'CONFIRMATION_REQUIRED'; draft: OrderSubmissionPayload }
  | {
      status: 'SUBMITTED';
      order: TradingOrder;
      position: TradingPosition | null;
      idempotentReplay: boolean;
    };
