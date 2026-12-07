/**
 * Strict TypeScript Order & Position Store with:
 * - Client-generated UUIDv4 idempotency keys
 * - Enforced Finite State Machine validation (e.g. rejects FILLED -> CANCELLED)
 * - One-Click Trading confirmation guard (`requireConfirmation: boolean`)
 */

import {
  OneClickSafetyConfig,
  OrderStatus,
  OrderSubmissionPayload,
  OrderSubmitOutcome,
  TradingOrder,
  TradingPosition,
  UiOrderIntent,
  assertValidOrderTransition,
} from '../types/trading';
import { calculateSlTpFromPips } from './slTpCalculator';

export function generateUuidV4(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().toLowerCase();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // UUID version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface TradingApiTransport {
  submitOrder(payload: OrderSubmissionPayload): Promise<{
    order: TradingOrder;
    position: TradingPosition | null;
    idempotentReplay: boolean;
  }>;
  cancelOrder(orderId: string): Promise<TradingOrder>;
}

export function parseWsOrder(raw: Record<string, unknown>): TradingOrder {
  return {
    orderId: String(raw.order_id ?? raw.orderId ?? ''),
    idempotencyKey: String(raw.idempotency_key ?? raw.idempotencyKey ?? ''),
    accountId: String(raw.account_id ?? raw.accountId ?? 'default'),
    instrumentId: String(raw.instrument_id ?? raw.instrumentId ?? '').toUpperCase(),
    side: raw.side as TradingOrder['side'],
    orderType: raw.order_type as TradingOrder['orderType'],
    lotSize: Number(raw.lot_size ?? raw.lotSize ?? 0),
    contractSize: Number(raw.contract_size ?? raw.contractSize ?? 100000),
    requestedPrice: raw.requested_price != null ? Number(raw.requested_price) : null,
    fillPrice: raw.fill_price != null ? Number(raw.fill_price) : null,
    filledLotSize: Number(raw.filled_lot_size ?? 0),
    stopLoss: raw.stop_loss != null ? Number(raw.stop_loss) : null,
    takeProfit: raw.take_profit != null ? Number(raw.take_profit) : null,
    slippageApplied: Number(raw.slippage_applied ?? 0),
    status: raw.status as OrderStatus,
    rejectReason: raw.reject_reason != null ? String(raw.reject_reason) : null,
    createdAt: String(raw.created_at ?? ''),
    updatedAt: String(raw.updated_at ?? ''),
    updatedAtMs: Number(raw.updated_at_ms ?? Date.now()),
  };
}

export function parseWsPosition(raw: Record<string, unknown>): TradingPosition {
  return {
    positionId: String(raw.position_id ?? raw.positionId ?? ''),
    accountId: String(raw.account_id ?? raw.accountId ?? 'default'),
    orderId: String(raw.order_id ?? raw.orderId ?? ''),
    instrumentId: String(raw.instrument_id ?? raw.instrumentId ?? '').toUpperCase(),
    side: raw.side as TradingPosition['side'],
    lotSize: Number(raw.lot_size ?? raw.lotSize ?? 0),
    contractSize: Number(raw.contract_size ?? raw.contractSize ?? 100000),
    entryPrice: Number(raw.entry_price ?? raw.entryPrice ?? 0),
    currentPrice: Number(raw.current_price ?? raw.currentPrice ?? 0),
    marginRequired: Number(raw.margin_required ?? 0),
    stopLoss: raw.stop_loss != null ? Number(raw.stop_loss) : null,
    takeProfit: raw.take_profit != null ? Number(raw.take_profit) : null,
    unrealizedPnl: Number(raw.unrealized_pnl ?? 0),
    realizedPnl: Number(raw.realized_pnl ?? 0),
    status: raw.status as TradingPosition['status'],
    closeReason: raw.close_reason != null ? String(raw.close_reason) : null,
    closePrice: raw.close_price != null ? Number(raw.close_price) : null,
    openedAt: String(raw.opened_at ?? ''),
    closedAt: raw.closed_at != null ? String(raw.closed_at) : null,
    updatedAt: String(raw.updated_at ?? ''),
    updatedAtMs: Number(raw.updated_at_ms ?? Date.now()),
  };
}

export class OrderExecutionStore {
  public readonly orders = new Map<string, TradingOrder>();
  public readonly positions = new Map<string, TradingPosition>();
  public pendingConfirmation: OrderSubmissionPayload | null = null;
  public safetyConfig: OneClickSafetyConfig;

  private readonly inFlightIdempotencyKeys = new Set<string>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly api: TradingApiTransport,
    safetyConfig?: Partial<OneClickSafetyConfig>,
  ) {
    this.safetyConfig = {
      requireConfirmation: safetyConfig?.requireConfirmation ?? true,
      defaultSlippagePips: safetyConfig?.defaultSlippagePips ?? 0.2,
    };
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public setRequireConfirmation(requireConfirmation: boolean): void {
    this.safetyConfig = { ...this.safetyConfig, requireConfirmation };
    this.notify();
  }

  public prepareOrderPayload(intent: UiOrderIntent): OrderSubmissionPayload {
    const cleanInst = intent.instrumentId.trim().toUpperCase();
    const orderType = intent.orderType ?? 'MARKET';
    const refEntry =
      orderType === 'MARKET'
        ? intent.entryReferencePrice
        : (intent.requestedPrice ?? intent.entryReferencePrice);

    let stopLoss = intent.stopLossPrice ?? null;
    let takeProfit = intent.takeProfitPrice ?? null;
    if (
      (typeof intent.slPips === 'number' && intent.slPips > 0) ||
      (typeof intent.tpPips === 'number' && intent.tpPips > 0)
    ) {
      const calc = calculateSlTpFromPips({
        instrumentId: cleanInst,
        side: intent.side,
        entryPrice: refEntry,
        slPips: intent.slPips,
        tpPips: intent.tpPips,
        pipSize: intent.pipSize,
        pricePrecision: intent.pricePrecision,
      });
      if (stopLoss === null) stopLoss = calc.stopLoss;
      if (takeProfit === null) takeProfit = calc.takeProfit;
    }

    return {
      idempotency_key: intent.idempotencyKey ?? generateUuidV4(),
      account_id: intent.accountId ?? 'default',
      instrument_id: cleanInst,
      side: intent.side,
      order_type: orderType,
      lot_size: intent.lotSize,
      contract_size: intent.contractSize,
      requested_price: orderType === 'MARKET' ? null : (intent.requestedPrice ?? null),
      stop_loss: stopLoss,
      take_profit: takeProfit,
    };
  }

  /**
   * One-Click Trading UI entry point:
   * - If `requireConfirmation === true`, holds draft for explicit modal/confirm step
   * - If `requireConfirmation === false`, executes immediately with UUIDv4 idempotency guard
   */
  public async submitFromUi(intent: UiOrderIntent): Promise<OrderSubmitOutcome> {
    const payload = this.prepareOrderPayload(intent);
    if (this.safetyConfig.requireConfirmation) {
      this.pendingConfirmation = payload;
      this.notify();
      return { status: 'CONFIRMATION_REQUIRED', draft: payload };
    }
    return this.executePayload(payload);
  }

  public async confirmPendingOrder(): Promise<OrderSubmitOutcome> {
    if (!this.pendingConfirmation) {
      throw new Error('No pending confirmation order to execute');
    }
    const draft = this.pendingConfirmation;
    this.pendingConfirmation = null;
    return this.executePayload(draft);
  }

  public cancelPendingConfirmation(): void {
    this.pendingConfirmation = null;
    this.notify();
  }

  public async requestCancelOrder(orderId: string): Promise<TradingOrder> {
    const existing = this.orders.get(orderId);
    if (existing) {
      assertValidOrderTransition(existing.status, 'CANCELLED');
    }
    const updated = await this.api.cancelOrder(orderId);
    this.applyOrderUpdate(updated);
    return updated;
  }

  public applyOrderUpdate(incoming: TradingOrder): void {
    const existing = this.orders.get(incoming.orderId);
    if (existing) {
      if (incoming.updatedAtMs < existing.updatedAtMs) {
        return; // Ignore out-of-order stale WS message
      }
      if (existing.status !== incoming.status) {
        assertValidOrderTransition(existing.status, incoming.status);
      }
    }
    this.orders.set(incoming.orderId, incoming);
    this.notify();
  }

  public applyPositionUpdate(incoming: TradingPosition): void {
    const existing = this.positions.get(incoming.positionId);
    if (existing && incoming.updatedAtMs < existing.updatedAtMs) {
      return;
    }
    if (existing?.status === 'CLOSED' && incoming.status === 'OPEN') {
      return;
    }
    this.positions.set(incoming.positionId, incoming);
    this.notify();
  }

  private async executePayload(payload: OrderSubmissionPayload): Promise<OrderSubmitOutcome> {
    if (this.inFlightIdempotencyKeys.has(payload.idempotency_key)) {
      throw new Error(`Order submission already in flight for key ${payload.idempotency_key}`);
    }
    this.inFlightIdempotencyKeys.add(payload.idempotency_key);
    try {
      const res = await this.api.submitOrder(payload);
      this.applyOrderUpdate(res.order);
      if (res.position) {
        this.applyPositionUpdate(res.position);
      }
      return {
        status: 'SUBMITTED',
        order: res.order,
        position: res.position,
        idempotentReplay: res.idempotentReplay,
      };
    } finally {
      this.inFlightIdempotencyKeys.delete(payload.idempotency_key);
    }
  }

  private notify(): void {
    for (const cb of this.listeners) {
      cb();
    }
  }

  public dispose(): void {
    this.listeners.clear();
  }
}
