import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Check, GripHorizontal, Pencil, X } from 'lucide-react';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { isSameInstrumentId } from '../services/cloudSyncClient';
import {
  PAPER_ACCOUNT_META,
  formatPaperCurrency,
  getIndianLotSize,
  getPaperAccountCurrency,
  resolvePaperAccountIdForInstrument,
  type PaperAccountId,
  type SyncedOptionContractMeta,
} from '../services/trading/DualPaperAccounts';
import {
  evaluateMobilePositionLive,
  type MobilePaperPositionLike,
} from '../services/trading/MobilePaperBrokerEngine';
import type { MobileSymbolEntry, WatchlistQuoteItem } from './mobileMarketFeed';
import type { MobilePaperPosition } from './MobileScreens';
import { triggerMobileHaptic } from './mobileNativeBridge';

export interface MobileSymbolOrderSizing {
  accountId: PaperAccountId;
  currency: 'INR' | 'USD';
  exchangeShortLabel: string;
  unitLabel: string;
  shortUnit: string;
  defaultQty: number;
  step: number;
  min: number;
  max: number;
  decimals: number;
  lotMultiplier: number;
  isOption: boolean;
}

export interface MobileDraftOrderPlan {
  instrumentId: string;
  side: 'LONG' | 'SHORT';
  orderMode: 'LIMIT' | 'MARKET';
  entryPrice: number;
  slPrice: number | null;
  tpPrice: number | null;
}

export type MobilePendingOrderType = 'BUY_LIMIT' | 'BUY_STOP' | 'SELL_LIMIT' | 'SELL_STOP';

export interface MobilePendingOrder {
  id: string;
  accountId: PaperAccountId;
  currency: 'INR' | 'USD';
  instrumentId: string;
  symbol: string;
  displayName?: string;
  side: 'LONG' | 'SHORT';
  orderType: MobilePendingOrderType;
  /** Lots count for NSE Options / Exness Forex; units/qty for Crypto & NSE Equity */
  qty: number;
  lots?: number;
  lotSize?: number;
  limitPrice: number;
  slPrice?: number | null;
  tpPrice?: number | null;
  /** Optional per-symbol CoinDCX Futures leverage saved on placement */
  leverage?: number;
  pricePrecision: number;
  createdAtMs: number;
  isAmo?: boolean;
  optionMeta?: SyncedOptionContractMeta;
}

/**
 * Resolves broker- & symbol-aware lot/quantity sizing so the top Buy/Sell bar and
 * MT5 chart order lines always display and route the right units to the symbol's exchange.
 */
export function getMobileSymbolOrderSizing(
  symbol: MobileSymbolEntry,
  livePrice?: number | null,
): MobileSymbolOrderSizing {
  const accountId = resolvePaperAccountIdForInstrument({
    instrumentId: symbol.id,
    symbol: symbol.symbol,
    provider: symbol.provider,
    category: symbol.category,
  });
  const currency = getPaperAccountCurrency(accountId);
  const exchangeShortLabel = PAPER_ACCOUNT_META[accountId].shortLabel;
  const isOption = symbol.productType === 'OPTIONS' || Boolean(symbol.optionMeta);

  if (accountId === 'nse_inr') {
    if (isOption) {
      const lotSize =
        symbol.optionMeta?.lotSize && symbol.optionMeta.lotSize > 1
          ? Math.round(symbol.optionMeta.lotSize)
          : getIndianLotSize(symbol.optionMeta?.underlying || symbol.symbol, true);
      return {
        accountId,
        currency,
        exchangeShortLabel,
        unitLabel: 'Lots',
        shortUnit: 'L',
        defaultQty: 1,
        step: 1,
        min: 1,
        max: 100,
        decimals: 0,
        lotMultiplier: lotSize,
        isOption: true,
      };
    }
    return {
      accountId,
      currency,
      exchangeShortLabel,
      unitLabel: 'Qty',
      shortUnit: 'Qty',
      defaultQty: 1,
      step: 1,
      min: 1,
      max: 10_000,
      decimals: 0,
      lotMultiplier: 1,
      isOption: false,
    };
  }

  if (accountId === 'exness_usd') {
    return {
      accountId,
      currency,
      exchangeShortLabel,
      unitLabel: 'Lots',
      shortUnit: 'L',
      defaultQty: 0.1,
      step: 0.05,
      min: 0.01,
      max: 50,
      decimals: 2,
      lotMultiplier: 1,
      isOption: false,
    };
  }

  if (accountId === 'coindcx_usd') {
    if (isOption) {
      return {
        accountId,
        currency,
        exchangeShortLabel,
        unitLabel: 'Lots',
        shortUnit: 'L',
        defaultQty: 1,
        step: 1,
        min: 1,
        max: 100,
        decimals: 0,
        lotMultiplier: 1,
        isOption: true,
      };
    }
    const px = typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0 ? livePrice : 0;
    const isHigh = px >= 50_000 || symbol.symbol.startsWith('BTC') || symbol.symbol.startsWith('ETH');
    const isMid = !isHigh && px >= 2_000;
    return {
      accountId,
      currency,
      exchangeShortLabel,
      unitLabel: 'Qty',
      shortUnit: 'Qty',
      defaultQty: isHigh ? 0.01 : isMid ? 0.1 : 1,
      step: isHigh ? 0.01 : isMid ? 0.1 : 1,
      min: isHigh ? 0.001 : 0.01,
      max: 10_000,
      decimals: isHigh ? 3 : isMid ? 2 : 1,
      lotMultiplier: 1,
      isOption: false,
    };
  }

  // Binance USD Spot / Futures
  const px = typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0 ? livePrice : 0;
  const isBtc = symbol.symbol.startsWith('BTC') || px >= 10_000;
  const isEth = !isBtc && (symbol.symbol.startsWith('ETH') || symbol.symbol.startsWith('BNB') || px >= 400);
  const isLow = !isBtc && !isEth && px > 0 && px < 10;
  return {
    accountId,
    currency,
    exchangeShortLabel,
    unitLabel: 'Qty',
    shortUnit: 'Qty',
    defaultQty: isBtc ? 0.01 : isEth ? 0.1 : isLow ? 10 : 1,
    step: isBtc ? 0.01 : isEth ? 0.1 : isLow ? 10 : 1,
    min: isBtc ? 0.001 : isEth ? 0.01 : 0.1,
    max: 100_000,
    decimals: isBtc ? 3 : isEth ? 2 : isLow ? 0 : 1,
    lotMultiplier: 1,
    isOption: false,
  };
}

export function stepMobileOrderQty(
  current: number,
  direction: 1 | -1,
  sizing: MobileSymbolOrderSizing,
): number {
  const safeCur = Number.isFinite(current) && current > 0 ? current : sizing.defaultQty;
  let step = sizing.step;
  if (sizing.accountId === 'exness_usd') {
    if (safeCur < 0.1 || (safeCur === 0.1 && direction < 0)) {
      step = 0.01;
    } else if (safeCur >= 1) {
      step = 0.1;
    }
  }
  const raw = safeCur + direction * step;
  const clamped = Math.max(sizing.min, Math.min(sizing.max, raw));
  const factor = Math.pow(10, Math.max(0, sizing.decimals));
  return Math.round(clamped * factor) / factor;
}

export function formatMobileOrderQtyDisplay(qty: number, sizing: MobileSymbolOrderSizing): string {
  const safe = Number.isFinite(qty) && qty > 0 ? qty : sizing.defaultQty;
  if (sizing.decimals === 0) return String(Math.round(safe));
  if (sizing.accountId === 'exness_usd') return safe.toFixed(2);
  return Number(safe.toFixed(sizing.decimals)).toString();
}

export function formatMobileOrderLotSummary(qty: number, sizing: MobileSymbolOrderSizing): string {
  const numStr = formatMobileOrderQtyDisplay(qty, sizing);
  if (sizing.accountId === 'nse_inr' && sizing.isOption) {
    const totalUnits = Math.max(1, Math.round(qty)) * sizing.lotMultiplier;
    return `${numStr}L (${totalUnits})`;
  }
  if (sizing.accountId === 'exness_usd') {
    return `${numStr} Lot`;
  }
  if (sizing.isOption) {
    return `${numStr} Lot`;
  }
  return `${numStr} ${sizing.shortUnit}`;
}

export function resolvePendingOrderType(
  side: 'LONG' | 'SHORT',
  limitPrice: number,
  livePrice: number,
): MobilePendingOrderType {
  if (side === 'LONG') {
    return limitPrice <= livePrice ? 'BUY_LIMIT' : 'BUY_STOP';
  }
  return limitPrice >= livePrice ? 'SELL_LIMIT' : 'SELL_STOP';
}

export function formatPendingOrderTypeLabel(orderType: MobilePendingOrderType): string {
  switch (orderType) {
    case 'BUY_LIMIT':
      return 'BUY LIMIT';
    case 'BUY_STOP':
      return 'BUY STOP';
    case 'SELL_LIMIT':
      return 'SELL LIMIT';
    case 'SELL_STOP':
      return 'SELL STOP';
  }
}

export function computeDefaultOrderPlan(
  symbol: MobileSymbolEntry,
  side: 'LONG' | 'SHORT',
  livePrice: number,
  orderMode: 'LIMIT' | 'MARKET' = 'LIMIT',
): MobileDraftOrderPlan {
  const isFx = symbol.provider === 'EXNESS_API';
  const isOpt = symbol.productType === 'OPTIONS' || Boolean(symbol.optionMeta);
  const pip = symbol.pipSize > 0 ? symbol.pipSize : Math.pow(10, -symbol.pricePrecision);
  const riskSpan = isOpt
    ? Math.max(pip * 4, livePrice * 0.12)
    : isFx
      ? Math.max(pip * 20, livePrice * 0.0025)
      : Math.max(pip * 10, livePrice * 0.008);
  const limitOffset = orderMode === 'LIMIT' ? riskSpan * 0.45 : 0;

  const roundP = (val: number) => {
    const f = Math.pow(10, Math.min(6, Math.max(0, symbol.pricePrecision)));
    return Math.max(pip, Math.round(val * f) / f);
  };

  const entryPrice =
    orderMode === 'LIMIT'
      ? roundP(side === 'LONG' ? livePrice - limitOffset : livePrice + limitOffset)
      : roundP(livePrice);
  const slPrice = roundP(side === 'LONG' ? entryPrice - riskSpan : entryPrice + riskSpan);
  const tpPrice = roundP(side === 'LONG' ? entryPrice + riskSpan * 2 : entryPrice - riskSpan * 2);

  return {
    instrumentId: symbol.id,
    side,
    orderMode,
    entryPrice,
    slPrice,
    tpPrice,
  };
}

export function formatProjectedPnlBadge(amount: number, currency: 'INR' | 'USD'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const normalized = Math.abs(safe) < 0.005 ? 0 : safe;
  return formatPaperCurrency(normalized, currency, true);
}

/**
 * Computes exact broker-aware projected P&L for an already-open (running) position
 * or placed pending order at a candidate SL or TP price using the shared MobilePaperBrokerEngine
 * contract/lot multiplier and USD/INR currency conversion rules.
 *
 * Returns `projectedPnl` (exact price-move P&L = 0 cleanly at breakeven `targetPrice === entryPrice`,
 * positive when a trailing SL is locked in profit) alongside fee-adjusted `netPnl`.
 */
export function estimatePositionTargetPnl(params: {
  position: MobilePaperPositionLike;
  targetPrice: number;
  quotes: Record<string, WatchlistQuoteItem>;
}): { projectedPnl: number; netPnl: number; currency: 'INR' | 'USD' } {
  const { position, targetPrice, quotes } = params;
  const fallbackCurrency: 'INR' | 'USD' =
    position.currency === 'INR' || position.accountId === 'nse_inr' || position.accountId === 'coindcx_usd'
      ? 'INR'
      : 'USD';
  if (
    !position ||
    !Number.isFinite(position.entryPrice) ||
    position.entryPrice <= 0 ||
    !Number.isFinite(targetPrice) ||
    targetPrice <= 0 ||
    !Number.isFinite(position.qty) ||
    position.qty <= 0
  ) {
    return { projectedPnl: 0, netPnl: 0, currency: fallbackCurrency };
  }

  // Evaluate pure target-price P&L (omit optionMeta so Black-Scholes doesn't overwrite targetPrice)
  const evalPos: MobilePaperPositionLike = {
    ...position,
    optionMeta: undefined,
  };
  const evalRes = evaluateMobilePositionLive(evalPos, {
    activeSymbolId: position.instrumentId,
    activeLivePrice: targetPrice,
    exitPriceOverride: targetPrice,
    quotes,
    nowMs: Date.now(),
  });
  const projectedPnl = Math.abs(evalRes.grossPnl) < 0.005 ? 0 : evalRes.grossPnl;
  const netPnl = Math.abs(evalRes.netPnl) < 0.005 ? 0 : evalRes.netPnl;
  return { projectedPnl, netPnl, currency: evalRes.accountCurrency };
}

/**
 * Estimates real-broker Net P&L at a candidate SL or TP price before placing the order.
 */
export function estimateProjectedOrderPnl(params: {
  symbol: MobileSymbolEntry;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  targetPrice: number;
  qtyInput: number;
  sizing: MobileSymbolOrderSizing;
  quotes: Record<string, WatchlistQuoteItem>;
}): { netPnl: number; currency: 'INR' | 'USD' } {
  const { symbol, side, entryPrice, targetPrice, qtyInput, sizing, quotes } = params;
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(targetPrice) ||
    targetPrice <= 0 ||
    !Number.isFinite(qtyInput) ||
    qtyInput <= 0
  ) {
    return { netPnl: 0, currency: sizing.currency };
  }
  const safeLots = sizing.accountId === 'nse_inr' && sizing.isOption ? Math.max(1, Math.round(qtyInput)) : undefined;
  const totalQty =
    sizing.accountId === 'nse_inr' && sizing.isOption
      ? safeLots! * sizing.lotMultiplier
      : sizing.accountId === 'nse_inr'
        ? Math.max(1, Math.round(qtyInput))
        : qtyInput;

  const syntheticPos: MobilePaperPositionLike = {
    id: '__draft_preview__',
    accountId: sizing.accountId,
    currency: sizing.currency,
    instrumentId: symbol.id,
    symbol: symbol.symbol,
    side,
    qty: totalQty,
    lots: safeLots,
    lotSize: sizing.isOption ? sizing.lotMultiplier : undefined,
    entryPrice,
    openedAtMs: Date.now(),
    pricePrecision: symbol.pricePrecision,
    // Omit optionMeta during instantaneous target-price preview so preview evaluates pure target price P&L cleanly
  };

  const evalRes = evaluateMobilePositionLive(syntheticPos, {
    activeSymbolId: symbol.id,
    activeLivePrice: targetPrice,
    quotes,
    nowMs: Date.now(),
  });
  return { netPnl: evalRes.netPnl, currency: evalRes.accountCurrency };
}

type DragTarget =
  | { kind: 'draft'; field: 'entry' | 'sl' | 'tp' }
  | { kind: 'pending'; orderId: string; field: 'limit' | 'sl' | 'tp' }
  | { kind: 'position'; posId: string; field: 'sl' | 'tp' };

interface MobileOrderLinesOverlayProps {
  controller: CandlestickChartController | null;
  activeSymbol: MobileSymbolEntry;
  livePrice: number | null;
  orderQty: number;
  sizing: MobileSymbolOrderSizing;
  quotes: Record<string, WatchlistQuoteItem>;
  hapticsEnabled: boolean;
  draftPlan: MobileDraftOrderPlan | null;
  onUpdateDraftPlan: (next: MobileDraftOrderPlan | null) => void;
  onConfirmDraftPlan: (plan: MobileDraftOrderPlan) => void;
  pendingOrders: MobilePendingOrder[];
  onUpdatePendingOrder: (orderId: string, patch: Partial<Pick<MobilePendingOrder, 'limitPrice' | 'slPrice' | 'tpPrice'>>) => void;
  onCancelPendingOrder: (orderId: string) => void;
  openPositions: MobilePaperPosition[];
  onUpdatePositionSlTp: (posId: string, patch: { slPrice?: number | null; tpPrice?: number | null }) => void;
  onClosePosition: (pos: MobilePaperPosition) => void;
  /** Active per-symbol CoinDCX Futures leverage pill displayed directly on the Limit Entry Line */
  activeFuturesLeverage?: number | null;
  activeFuturesMarginMode?: 'isolated' | 'crossed';
  onOpenFuturesLeveragePicker?: () => void;
}

/**
 * MetaTrader 5-style Interactive On-Chart Order, Pending Limit, SL & TP Lines Overlay:
 *  - Shows draggable Entry/Limit + SL + TP lines BEFORE order placement with live projected ₹/$ P&L & R:R
 *  - Shows active Pending Limit/Stop orders & Open Positions with live SL/TP drag adjustment
 *  - 60-FPS viewport-locked without stealing chart pan/zoom touches on empty chart space
 */
export const MobileOrderLinesOverlay: React.FC<MobileOrderLinesOverlayProps> = memo(
  ({
    controller,
    activeSymbol,
    livePrice,
    orderQty,
    sizing,
    quotes,
    hapticsEnabled,
    draftPlan,
    onUpdateDraftPlan,
    onConfirmDraftPlan,
    pendingOrders,
    onUpdatePendingOrder,
    onCancelPendingOrder,
    openPositions,
    onUpdatePositionSlTp,
    onClosePosition,
    activeFuturesLeverage = null,
    activeFuturesMarginMode = 'isolated',
    onOpenFuturesLeveragePicker,
  }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [, setRenderTick] = useState(0);
    const repaintRafRef = useRef<number | null>(null);
    const lastViewportSigRef = useRef<string>('');
    const dragTargetRef = useRef<{
      target: DragTarget;
      key: string;
      pointerId: number;
      startClientY: number;
      rectTop: number;
      boundsTop: number;
      boundsHeight: number;
      lastPrice: number | null;
      pendingClientY: number | null;
      moveRafId: number | null;
    } | null>(null);
    const dragCleanupRef = useRef<(() => void) | null>(null);
    const [activeDragState, setActiveDragState] = useState<{
      key: string;
      target: DragTarget;
      price: number | null;
    } | null>(null);
    const activeDragKey = activeDragState?.key ?? null;

    const symbolPendingOrders = useMemo(
      () => pendingOrders.filter((o) => isSameInstrumentId(o.instrumentId, activeSymbol.id)),
      [pendingOrders, activeSymbol.id],
    );
    const symbolPositions = useMemo(
      () => openPositions.filter((p) => isSameInstrumentId(p.instrumentId, activeSymbol.id)),
      [openPositions, activeSymbol.id],
    );
    const activeDraft =
      draftPlan && isSameInstrumentId(draftPlan.instrumentId, activeSymbol.id) ? draftPlan : null;

    const hasAnything = Boolean(activeDraft || symbolPendingOrders.length > 0 || symbolPositions.length > 0);

    // Sync line Y-positions with chart pan/zoom/candles ONLY when something is plotted
    useEffect(() => {
      if (!controller || !hasAnything) return;
      lastViewportSigRef.current = controller.getViewportSyncSignature?.() ?? '';
      const schedule = () => {
        if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
          setRenderTick((t) => (t + 1) % 1_000_000);
          return;
        }
        if (repaintRafRef.current !== null) return;
        let completedSync = false;
        const rafId = window.requestAnimationFrame(() => {
          completedSync = true;
          repaintRafRef.current = null;
          const sig = controller.getViewportSyncSignature?.() ?? '';
          if (sig && sig === lastViewportSigRef.current) return;
          lastViewportSigRef.current = sig;
          setRenderTick((t) => (t + 1) % 1_000_000);
        });
        if (!completedSync) {
          repaintRafRef.current = rafId;
        }
      };
      const unsubPaint = controller.subscribeAfterPaint(schedule);
      // Always subscribe to visibleRangeChange as well so Log / % / Auto price-scale toggles
      // immediately re-project order & SL/TP lines even before the next canvas paint frame.
      const unsubRange = controller.subscribeVisibleRangeChange(schedule);
      return () => {
        unsubPaint();
        unsubRange();
        if (repaintRafRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(repaintRafRef.current);
          repaintRafRef.current = null;
        }
      };
    }, [controller, hasAnything]);

    // Safety cleanup: always tear down window listeners, rAF & re-enable chart scroll on unmount
    useEffect(() => {
      return () => {
        if (dragCleanupRef.current) {
          dragCleanupRef.current();
          dragCleanupRef.current = null;
        } else if (dragTargetRef.current) {
          if (
            dragTargetRef.current.moveRafId !== null &&
            typeof window !== 'undefined' &&
            typeof window.cancelAnimationFrame === 'function'
          ) {
            window.cancelAnimationFrame(dragTargetRef.current.moveRafId);
          }
          dragTargetRef.current = null;
          controller?.setScrollEnabled(true);
        }
      };
    }, [controller]);

    const latestHandlersRef = useRef({
      activeDraft,
      activeSymbol,
      livePrice,
      onUpdateDraftPlan,
      onUpdatePendingOrder,
      onUpdatePositionSlTp,
    });
    latestHandlersRef.current = {
      activeDraft,
      activeSymbol,
      livePrice,
      onUpdateDraftPlan,
      onUpdatePendingOrder,
      onUpdatePositionSlTp,
    };

    const clientYToRoundedPriceCached = (
      clientY: number,
      rectTop: number,
      boundsTop: number,
      boundsHeight: number,
    ): number | null => {
      if (!controller || boundsHeight <= 8) return null;
      const localY = Math.max(4, Math.min(boundsHeight - 4, clientY - rectTop - boundsTop));
      const raw = controller.coordinateToPrice(localY);
      if (raw === null || !Number.isFinite(raw) || raw <= 0) return null;
      const prec = latestHandlersRef.current.activeSymbol.pricePrecision;
      const f = Math.pow(10, Math.min(6, Math.max(0, prec)));
      return Math.max(1 / f, Math.round(raw * f) / f);
    };

    const commitDraggedPrice = (target: DragTarget, nextPrice: number) => {
      const h = latestHandlersRef.current;
      if (target.kind === 'draft') {
        const cur = h.activeDraft;
        if (!cur) return;
        if (target.field === 'entry') {
          h.onUpdateDraftPlan({ ...cur, orderMode: 'LIMIT', entryPrice: nextPrice });
        } else if (target.field === 'sl') {
          h.onUpdateDraftPlan({ ...cur, slPrice: nextPrice });
        } else {
          h.onUpdateDraftPlan({ ...cur, tpPrice: nextPrice });
        }
      } else if (target.kind === 'pending') {
        if (target.field === 'limit') {
          h.onUpdatePendingOrder(target.orderId, { limitPrice: nextPrice });
        } else if (target.field === 'sl') {
          h.onUpdatePendingOrder(target.orderId, { slPrice: nextPrice });
        } else {
          h.onUpdatePendingOrder(target.orderId, { tpPrice: nextPrice });
        }
      } else if (target.kind === 'position') {
        if (target.field === 'sl') {
          h.onUpdatePositionSlTp(target.posId, { slPrice: nextPrice });
        } else {
          h.onUpdatePositionSlTp(target.posId, { tpPrice: nextPrice });
        }
      }
    };

    const flushDragPreviewAtY = (clientY: number) => {
      const drag = dragTargetRef.current;
      if (!drag) return;
      const nextPrice = clientYToRoundedPriceCached(
        clientY,
        drag.rectTop,
        drag.boundsTop,
        drag.boundsHeight,
      );
      if (nextPrice === null || nextPrice === drag.lastPrice) return;
      drag.lastPrice = nextPrice;
      setActiveDragState({ key: drag.key, target: drag.target, price: nextPrice });
    };

    const startLineDrag = (target: DragTarget, key: string, e: React.PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (dragCleanupRef.current) {
        dragCleanupRef.current();
        dragCleanupRef.current = null;
      }
      if (!controller || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const dragBounds = controller.getPlotAreaBounds();
      if (dragBounds.height <= 8) return;

      triggerMobileHaptic('light', hapticsEnabled);
      controller.setScrollEnabled(false);
      dragTargetRef.current = {
        target,
        key,
        pointerId: e.pointerId,
        startClientY: e.clientY,
        rectTop: rect.top,
        boundsTop: dragBounds.top,
        boundsHeight: dragBounds.height,
        lastPrice: null,
        pendingClientY: null,
        moveRafId: null,
      };
      setActiveDragState({ key, target, price: null });

      const scheduleMove = (clientY: number) => {
        const drag = dragTargetRef.current;
        if (!drag) return;
        drag.pendingClientY = clientY;
        if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
          flushDragPreviewAtY(clientY);
          return;
        }
        if (drag.moveRafId !== null) return;
        drag.moveRafId = window.requestAnimationFrame(() => {
          const cur = dragTargetRef.current;
          if (!cur) return;
          cur.moveRafId = null;
          if (cur.pendingClientY !== null) {
            flushDragPreviewAtY(cur.pendingClientY);
          }
        });
      };

      const onMove = (ev: PointerEvent) => {
        if (!dragTargetRef.current) return;
        if (
          typeof dragTargetRef.current.pointerId === 'number' &&
          typeof ev.pointerId === 'number' &&
          ev.pointerId !== dragTargetRef.current.pointerId
        ) {
          return;
        }
        ev.preventDefault();
        scheduleMove(ev.clientY);
      };
      const useTouchFallback = typeof window !== 'undefined' && typeof window.PointerEvent === 'undefined';
      const onTouchMove = (ev: TouchEvent) => {
        if (!dragTargetRef.current || ev.touches.length === 0) return;
        ev.preventDefault();
        scheduleMove(ev.touches[0].clientY);
      };

      const cleanupListeners = (commitFinal: boolean) => {
        const cur = dragTargetRef.current;
        dragTargetRef.current = null;
        dragCleanupRef.current = null;
        if (cur) {
          if (
            cur.moveRafId !== null &&
            typeof window !== 'undefined' &&
            typeof window.cancelAnimationFrame === 'function'
          ) {
            window.cancelAnimationFrame(cur.moveRafId);
            cur.moveRafId = null;
          }
          if (commitFinal) {
            const finalPrice =
              cur.pendingClientY !== null
                ? clientYToRoundedPriceCached(
                    cur.pendingClientY,
                    cur.rectTop,
                    cur.boundsTop,
                    cur.boundsHeight,
                  ) ?? cur.lastPrice
                : cur.lastPrice;
            if (finalPrice !== null) {
              commitDraggedPrice(cur.target, finalPrice);
            }
          }
        }
        setActiveDragState(null);
        controller?.setScrollEnabled(true);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        window.removeEventListener('blur', onEnd);
        if (useTouchFallback) {
          window.removeEventListener('touchmove', onTouchMove);
          window.removeEventListener('touchend', onEnd);
          window.removeEventListener('touchcancel', onEnd);
        }
      };

      const onEnd = (ev?: Event) => {
        if (
          ev &&
          typeof PointerEvent !== 'undefined' &&
          ev instanceof PointerEvent &&
          dragTargetRef.current &&
          dragTargetRef.current.pointerId >= 0 &&
          ev.pointerId !== dragTargetRef.current.pointerId
        ) {
          return;
        }
        cleanupListeners(true);
      };
      dragCleanupRef.current = () => cleanupListeners(false);

      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
      window.addEventListener('blur', onEnd);
      if (useTouchFallback) {
        window.addEventListener('touchmove', onTouchMove, { passive: false });
        window.addEventListener('touchend', onEnd);
        window.addEventListener('touchcancel', onEnd);
      }
    };

    // Abort any active SL/TP drag cleanly if user switches symbol mid-drag
    useEffect(() => {
      if (dragCleanupRef.current) {
        dragCleanupRef.current();
        dragCleanupRef.current = null;
      }
    }, [activeSymbol.id]);

    // Memoize live open-position valuations outside `renderTick` so 120Hz chart pan/zoom
    // never re-runs Black-Scholes or FX valuation loops on every frame!
    const memoizedPositionEvals = useMemo(() => {
      const map = new Map<string, ReturnType<typeof evaluateMobilePositionLive>>();
      const nowMs = Date.now();
      for (const rawPos of symbolPositions) {
        map.set(
          rawPos.id,
          evaluateMobilePositionLive(rawPos, {
            activeSymbolId: activeSymbol.id,
            activeLivePrice: livePrice,
            quotes,
            nowMs,
          }),
        );
      }
      return map;
    }, [symbolPositions, activeSymbol.id, livePrice, quotes]);

    const refLivePrice =
      livePrice !== null && Number.isFinite(livePrice) && livePrice > 0 ? livePrice : activeDraft?.entryPrice ?? 0;

    // Apply live local 120Hz drag preview without re-rendering parent MobileApp on every pointermove!
    const previewDraft: MobileDraftOrderPlan | null = useMemo(() => {
      if (!activeDraft) return null;
      if (activeDragState?.target.kind === 'draft' && activeDragState.price !== null) {
        return {
          ...activeDraft,
          orderMode: activeDragState.target.field === 'entry' ? 'LIMIT' : activeDraft.orderMode,
          entryPrice: activeDragState.target.field === 'entry' ? activeDragState.price : activeDraft.entryPrice,
          slPrice: activeDragState.target.field === 'sl' ? activeDragState.price : activeDraft.slPrice,
          tpPrice: activeDragState.target.field === 'tp' ? activeDragState.price : activeDraft.tpPrice,
        };
      }
      return activeDraft;
    }, [activeDraft, activeDragState]);

    const draftSlTpPreviews = useMemo(() => {
      if (!previewDraft) return { slPreview: null, tpPreview: null };
      const entryP =
        previewDraft.orderMode === 'MARKET' && refLivePrice > 0 ? refLivePrice : previewDraft.entryPrice;
      const slPreview =
        previewDraft.slPrice !== null
          ? estimateProjectedOrderPnl({
              symbol: activeSymbol,
              side: previewDraft.side,
              entryPrice: entryP,
              targetPrice: previewDraft.slPrice,
              qtyInput: orderQty,
              sizing,
              quotes,
            })
          : null;
      const tpPreview =
        previewDraft.tpPrice !== null
          ? estimateProjectedOrderPnl({
              symbol: activeSymbol,
              side: previewDraft.side,
              entryPrice: entryP,
              targetPrice: previewDraft.tpPrice,
              qtyInput: orderQty,
              sizing,
              quotes,
            })
          : null;
      return { slPreview, tpPreview };
    }, [previewDraft, refLivePrice, activeSymbol, orderQty, sizing, quotes]);

    if (!controller || !hasAnything) return null;

    const bounds = controller.getPlotAreaBounds();
    if (bounds.width <= 20 || bounds.height <= 20) return null;
    const prec = activeSymbol.pricePrecision;

    const toClampedY = (price: number): { y: number; inView: boolean } | null => {
      const py = controller.priceToCoordinate(price);
      if (py === null || !Number.isFinite(py)) return null;
      const inView = py >= -12 && py <= bounds.height + 12;
      const clamped = Math.max(14, Math.min(bounds.height - 14, py));
      return { y: bounds.top + clamped, inView };
    };

    const renderHorizontalLine = (opts: {
      keyId: string;
      testId: string;
      price: number;
      color: string;
      dashed?: boolean;
      leftContent: React.ReactNode;
      rightContent?: React.ReactNode;
      dragTarget?: DragTarget;
      isDragging?: boolean;
    }) => {
      const coord = toClampedY(opts.price);
      if (!coord) return null;
      const priceText = opts.price.toFixed(prec);
      return (
        <div
          key={opts.keyId}
          data-testid={opts.testId}
          style={{
            position: 'absolute',
            left: bounds.left,
            top: 0,
            width: bounds.width,
            height: 28,
            transform: `translate3d(0, ${Math.round(coord.y - 14)}px, 0)`,
            willChange: 'transform',
            display: 'flex',
            alignItems: 'center',
            pointerEvents: 'none',
            zIndex: opts.isDragging ? 26 : 21,
          }}
        >
          {/* Full-width guide line */}
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: 13,
              height: 0,
              borderTop: `${opts.isDragging ? 2 : 1.5}px ${opts.dashed ? 'dashed' : 'solid'} ${opts.color}`,
              opacity: coord.inView ? 0.95 : 0.55,
              pointerEvents: 'none',
            }}
          />

          {/* Left Draggable Pill (width-constrained so right Place/Cancel/Price actions NEVER clip on 360px screens) */}
          <div
            onPointerDown={
              opts.dragTarget ? (e) => startLineDrag(opts.dragTarget!, opts.keyId, e) : (e) => e.stopPropagation()
            }
            onTouchStart={(e) => e.stopPropagation()}
            style={{
              position: 'relative',
              marginLeft: 4,
              minWidth: 0,
              maxWidth: Math.max(115, bounds.width - 142),
              overflow: 'hidden',
              display: 'inline-flex',
              alignItems: 'center',
              gap: bounds.width < 340 ? 3 : 4,
              padding: bounds.width < 340 ? '3px 5px' : '4px 8px',
              borderRadius: 6,
              backgroundColor: 'rgba(11, 15, 25, 0.95)',
              border: `1.2px solid ${opts.color}`,
              color: '#F8FAFC',
              fontSize: bounds.width < 340 ? 9.5 : 10,
              fontWeight: 800,
              pointerEvents: 'auto',
              touchAction: 'none',
              cursor: opts.dragTarget ? 'ns-resize' : 'default',
              boxShadow: opts.isDragging ? `0 0 0 2px ${opts.color}` : '0 3px 10px rgba(0,0,0,0.45)',
              whiteSpace: 'nowrap',
            }}
          >
            {opts.dragTarget && <GripHorizontal size={11} color={opts.color} style={{ flexShrink: 0 }} />}
            {opts.leftContent}
          </div>

          <div style={{ flex: 1, minWidth: 4 }} />

          {/* Right Action / Draggable Price Badge */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            style={{
              position: 'relative',
              marginRight: 4,
              flexShrink: 0,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              pointerEvents: 'auto',
            }}
          >
            {opts.rightContent}
            <span
              onPointerDown={
                opts.dragTarget ? (e) => startLineDrag(opts.dragTarget!, opts.keyId, e) : undefined
              }
              style={{
                padding: '3.5px 6px',
                borderRadius: 5,
                backgroundColor: opts.color,
                color: '#FFFFFF',
                fontSize: 9.5,
                fontWeight: 800,
                fontVariantNumeric: 'tabular-nums',
                touchAction: opts.dragTarget ? 'none' : undefined,
                cursor: opts.dragTarget ? 'ns-resize' : 'default',
              }}
            >
              {priceText}
            </span>
          </div>
        </div>
      );
    };

    const elements: React.ReactNode[] = [];
    const isNarrowPlot = bounds.width < 340;

    // 1. PRE-ORDER MT5 VISUAL LIMIT / MARKET PLANNER (Shows Entry + SL + TP BEFORE placing!)
    if (previewDraft) {
      const entryP =
        previewDraft.orderMode === 'MARKET' && refLivePrice > 0 ? refLivePrice : previewDraft.entryPrice;
      const isBuy = previewDraft.side === 'LONG';
      const entryColor = isBuy ? '#2962FF' : '#F23645';
      const orderTypeLabel =
        previewDraft.orderMode === 'MARKET'
          ? isBuy
            ? 'BUY MKT'
            : 'SELL MKT'
          : formatPendingOrderTypeLabel(resolvePendingOrderType(previewDraft.side, entryP, refLivePrice));
      const fullLotText = formatMobileOrderLotSummary(orderQty, sizing);
      const lotText = isNarrowPlot ? fullLotText.replace(/\s+(?:Qty|Units)$/i, '') : fullLotText;
      const { slPreview, tpPreview } = draftSlTpPreviews;

      const rrRatio =
        previewDraft.slPrice !== null &&
        previewDraft.tpPrice !== null &&
        Math.abs(entryP - previewDraft.slPrice) > 1e-9
          ? Math.abs(previewDraft.tpPrice - entryP) / Math.abs(entryP - previewDraft.slPrice)
          : null;

      // Subtle shaded Risk / Reward zones between Entry and SL/TP (GPU-composited translate3d)
      const entryCoord = toClampedY(entryP);
      const tpCoord = previewDraft.tpPrice !== null ? toClampedY(previewDraft.tpPrice) : null;
      const slCoord = previewDraft.slPrice !== null ? toClampedY(previewDraft.slPrice) : null;
      if (entryCoord && tpCoord) {
        const zoneTop = Math.round(Math.min(entryCoord.y, tpCoord.y));
        elements.push(
          <div
            key="draft-tp-zone"
            style={{
              position: 'absolute',
              left: bounds.left,
              top: 0,
              width: bounds.width,
              height: Math.max(1, Math.round(Math.abs(tpCoord.y - entryCoord.y))),
              transform: `translate3d(0, ${zoneTop}px, 0)`,
              willChange: 'transform',
              backgroundColor: 'rgba(16, 185, 129, 0.08)',
              pointerEvents: 'none',
              zIndex: 18,
            }}
          />,
        );
      }
      if (entryCoord && slCoord) {
        const zoneTop = Math.round(Math.min(entryCoord.y, slCoord.y));
        elements.push(
          <div
            key="draft-sl-zone"
            style={{
              position: 'absolute',
              left: bounds.left,
              top: 0,
              width: bounds.width,
              height: Math.max(1, Math.round(Math.abs(slCoord.y - entryCoord.y))),
              transform: `translate3d(0, ${zoneTop}px, 0)`,
              willChange: 'transform',
              backgroundColor: 'rgba(242, 54, 69, 0.08)',
              pointerEvents: 'none',
              zIndex: 18,
            }}
          />,
        );
      }

      // TP Line (draggable)
      if (previewDraft.tpPrice !== null) {
        elements.push(
          renderHorizontalLine({
            keyId: 'draft-tp',
            testId: 'mobile-order-line-draft-tp',
            price: previewDraft.tpPrice,
            color: '#10B981',
            dashed: true,
            dragTarget: { kind: 'draft', field: 'tp' },
            isDragging: activeDragKey === 'draft-tp',
            leftContent: (
              <>
                <span style={{ color: '#34D399' }}>TP</span>
                {tpPreview && (
                  <span style={{ fontVariantNumeric: 'tabular-nums', color: '#A7F3D0' }}>
                    {formatPaperCurrency(tpPreview.netPnl, tpPreview.currency, true)}
                  </span>
                )}
                {rrRatio !== null && (
                  <span style={{ color: '#94A3B8', fontSize: 9 }}>({rrRatio.toFixed(1)}R)</span>
                )}
              </>
            ),
            rightContent: (
              <button
                type="button"
                data-testid="mobile-order-line-remove-tp"
                aria-label="Remove Take Profit"
                onClick={() => onUpdateDraftPlan({ ...previewDraft, tpPrice: null })}
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 5,
                  border: '1px solid rgba(16,185,129,0.5)',
                  backgroundColor: 'rgba(11,15,25,0.92)',
                  color: '#34D399',
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={11} />
              </button>
            ),
          }),
        );
      }

      // SL Line (draggable)
      if (previewDraft.slPrice !== null) {
        elements.push(
          renderHorizontalLine({
            keyId: 'draft-sl',
            testId: 'mobile-order-line-draft-sl',
            price: previewDraft.slPrice,
            color: '#EF4444',
            dashed: true,
            dragTarget: { kind: 'draft', field: 'sl' },
            isDragging: activeDragKey === 'draft-sl',
            leftContent: (
              <>
                <span style={{ color: '#FCA5A5' }}>SL</span>
                {slPreview && (
                  <span style={{ fontVariantNumeric: 'tabular-nums', color: '#FECACA' }}>
                    {formatPaperCurrency(slPreview.netPnl, slPreview.currency, true)}
                  </span>
                )}
              </>
            ),
            rightContent: (
              <button
                type="button"
                data-testid="mobile-order-line-remove-sl"
                aria-label="Remove Stop Loss"
                onClick={() => onUpdateDraftPlan({ ...previewDraft, slPrice: null })}
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 5,
                  border: '1px solid rgba(239,68,68,0.5)',
                  backgroundColor: 'rgba(11,15,25,0.92)',
                  color: '#FCA5A5',
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={11} />
              </button>
            ),
          }),
        );
      }

      // Entry / Limit Line (draggable) + Side flip + Place button
      elements.push(
        renderHorizontalLine({
          keyId: 'draft-entry',
          testId: 'mobile-order-line-draft-entry',
          price: entryP,
          color: entryColor,
          dashed: previewDraft.orderMode === 'LIMIT',
          dragTarget: { kind: 'draft', field: 'entry' },
          isDragging: activeDragKey === 'draft-entry',
          leftContent: (
            <>
              <button
                type="button"
                data-testid="mobile-order-line-flip-side"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  const nextSide: 'LONG' | 'SHORT' = isBuy ? 'SHORT' : 'LONG';
                  const slDist = previewDraft.slPrice !== null ? Math.abs(entryP - previewDraft.slPrice) : null;
                  const tpDist = previewDraft.tpPrice !== null ? Math.abs(previewDraft.tpPrice - entryP) : null;
                  const f = Math.pow(10, Math.min(6, Math.max(0, activeSymbol.pricePrecision)));
                  const roundP = (v: number) => Math.max(1 / f, Math.round(v * f) / f);
                  const flipped: MobileDraftOrderPlan = {
                    ...previewDraft,
                    side: nextSide,
                    slPrice: slDist !== null ? roundP(nextSide === 'LONG' ? entryP - slDist : entryP + slDist) : null,
                    tpPrice: tpDist !== null ? roundP(nextSide === 'LONG' ? entryP + tpDist : entryP - tpDist) : null,
                  };
                  onUpdateDraftPlan(flipped);
                }}
                style={{
                  padding: '1px 5px',
                  borderRadius: 4,
                  border: 'none',
                  backgroundColor: entryColor,
                  color: '#FFFFFF',
                  fontSize: 9.5,
                  fontWeight: 900,
                  cursor: 'pointer',
                }}
              >
                {orderTypeLabel}
              </button>
              <span style={{ color: '#CBD5E1', fontSize: 9.5 }}>{lotText}</span>
              {activeFuturesLeverage !== null && activeFuturesLeverage >= 1 && onOpenFuturesLeveragePicker && (
                <button
                  type="button"
                  data-testid="mobile-order-line-leverage-btn"
                  aria-label="Set Leverage for Limit Order"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    triggerMobileHaptic('light', hapticsEnabled);
                    onOpenFuturesLeveragePicker();
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    padding: '1px 5px',
                    borderRadius: 4,
                    border: '1px solid rgba(245,158,11,0.65)',
                    backgroundColor: 'rgba(245,158,11,0.2)',
                    color: '#FBBF24',
                    fontSize: 9,
                    fontWeight: 900,
                    cursor: 'pointer',
                  }}
                >
                  <span>
                    {isNarrowPlot
                      ? `${activeFuturesLeverage}x`
                      : `${activeFuturesMarginMode === 'crossed' ? 'X' : 'ISO'} ${activeFuturesLeverage}x`}
                  </span>
                  <Pencil size={8.5} />
                </button>
              )}
              {previewDraft.slPrice === null && (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    const def = computeDefaultOrderPlan(activeSymbol, previewDraft.side, entryP, 'MARKET');
                    onUpdateDraftPlan({ ...previewDraft, slPrice: def.slPrice });
                  }}
                  style={{
                    padding: '1px 4px',
                    borderRadius: 4,
                    border: '1px solid rgba(239,68,68,0.6)',
                    backgroundColor: 'rgba(239,68,68,0.18)',
                    color: '#FCA5A5',
                    fontSize: 9,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  +SL
                </button>
              )}
              {previewDraft.tpPrice === null && (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    const def = computeDefaultOrderPlan(activeSymbol, previewDraft.side, entryP, 'MARKET');
                    onUpdateDraftPlan({ ...previewDraft, tpPrice: def.tpPrice });
                  }}
                  style={{
                    padding: '1px 4px',
                    borderRadius: 4,
                    border: '1px solid rgba(16,185,129,0.6)',
                    backgroundColor: 'rgba(16,185,129,0.18)',
                    color: '#34D399',
                    fontSize: 9,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  +TP
                </button>
              )}
            </>
          ),
          rightContent: (
            <>
              <button
                type="button"
                data-testid="mobile-order-line-confirm-btn"
                onClick={() => onConfirmDraftPlan({ ...previewDraft, entryPrice: entryP })}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '3px 7px',
                  borderRadius: 5,
                  border: 'none',
                  backgroundColor: '#16A34A',
                  color: '#FFFFFF',
                  fontSize: 10,
                  fontWeight: 900,
                  cursor: 'pointer',
                  boxShadow: '0 2px 8px rgba(22,163,74,0.45)',
                }}
              >
                <Check size={11} />
                <span>Place</span>
              </button>
              <button
                type="button"
                data-testid="mobile-order-line-cancel-draft-btn"
                aria-label="Cancel Order Line"
                onClick={() => onUpdateDraftPlan(null)}
                style={{
                  width: 21,
                  height: 21,
                  borderRadius: 5,
                  border: '1px solid rgba(148,163,184,0.45)',
                  backgroundColor: 'rgba(15,23,42,0.92)',
                  color: '#CBD5E1',
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={11} />
              </button>
            </>
          ),
        }),
      );
    }

    // 2. PLACED PENDING LIMIT / STOP ORDERS ON THIS SYMBOL
    for (const rawOrd of symbolPendingOrders) {
      const ord =
        activeDragState?.target.kind === 'pending' &&
        activeDragState.target.orderId === rawOrd.id &&
        activeDragState.price !== null
          ? {
              ...rawOrd,
              limitPrice: activeDragState.target.field === 'limit' ? activeDragState.price : rawOrd.limitPrice,
              slPrice: activeDragState.target.field === 'sl' ? activeDragState.price : rawOrd.slPrice,
              tpPrice: activeDragState.target.field === 'tp' ? activeDragState.price : rawOrd.tpPrice,
              orderType:
                activeDragState.target.field === 'limit' && refLivePrice > 0
                  ? resolvePendingOrderType(rawOrd.side, activeDragState.price, refLivePrice)
                  : rawOrd.orderType,
            }
          : rawOrd;
      const col = ord.side === 'LONG' ? '#38BDF8' : '#FB7185';
      const ordLotLabel =
        ord.lots && ord.lotSize && ord.lotSize > 1
          ? `${ord.lots}L`
          : ord.accountId === 'exness_usd'
            ? `${ord.qty}L`
            : `${ord.qty}`;

      elements.push(
        renderHorizontalLine({
          keyId: `pending-${ord.id}`,
          testId: `mobile-pending-order-line-${ord.id}`,
          price: ord.limitPrice,
          color: col,
          dashed: true,
          dragTarget: { kind: 'pending', orderId: ord.id, field: 'limit' },
          isDragging: activeDragKey === `pending-${ord.id}`,
          leftContent: (
            <>
              <span style={{ color: col }}>{formatPendingOrderTypeLabel(ord.orderType)}</span>
              {ord.isAmo && (
                <span
                  style={{
                    fontSize: 9,
                    fontWeight: 800,
                    padding: '1px 4px',
                    borderRadius: 3,
                    backgroundColor: 'rgba(245, 158, 11, 0.2)',
                    color: '#FBBF24',
                  }}
                >
                  AMO
                </span>
              )}
              <span style={{ color: '#CBD5E1' }}>{ordLotLabel}</span>
            </>
          ),
          rightContent: (
            <button
              type="button"
              data-testid={`mobile-cancel-pending-order-${ord.id}`}
              aria-label="Cancel Pending Order"
              onClick={() => onCancelPendingOrder(ord.id)}
              style={{
                width: 20,
                height: 20,
                borderRadius: 5,
                border: `1px solid ${col}`,
                backgroundColor: 'rgba(11,15,25,0.92)',
                color: '#F8FAFC',
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={11} />
            </button>
          ),
        }),
      );

      const pendingAsPos: MobilePaperPositionLike = {
        id: ord.id,
        accountId: ord.accountId,
        currency: ord.currency,
        instrumentId: ord.instrumentId,
        symbol: ord.symbol,
        side: ord.side,
        qty: ord.qty,
        lots: ord.lots,
        lotSize: ord.lotSize,
        entryPrice: ord.limitPrice,
        openedAtMs: ord.createdAtMs,
        pricePrecision: ord.pricePrecision,
      };
      if (typeof ord.slPrice === 'number' && Number.isFinite(ord.slPrice) && ord.slPrice > 0) {
        const pendingSlPnl = estimatePositionTargetPnl({
          position: pendingAsPos,
          targetPrice: ord.slPrice,
          quotes,
        });
        const slPnlCol =
          pendingSlPnl.projectedPnl > 0
            ? '#34D399'
            : pendingSlPnl.projectedPnl < 0
              ? '#FECACA'
              : '#CBD5E1';
        elements.push(
          renderHorizontalLine({
            keyId: `pending-sl-${ord.id}`,
            testId: `mobile-pending-sl-line-${ord.id}`,
            price: ord.slPrice,
            color: pendingSlPnl.projectedPnl > 0 ? '#10B981' : '#EF4444',
            dashed: true,
            dragTarget: { kind: 'pending', orderId: ord.id, field: 'sl' },
            isDragging: activeDragKey === `pending-sl-${ord.id}`,
            leftContent: (
              <>
                <span style={{ color: pendingSlPnl.projectedPnl > 0 ? '#34D399' : '#FCA5A5' }}>SL</span>
                <span style={{ fontVariantNumeric: 'tabular-nums', color: slPnlCol }}>
                  ({formatProjectedPnlBadge(pendingSlPnl.projectedPnl, pendingSlPnl.currency)})
                </span>
              </>
            ),
          }),
        );
      }
      if (typeof ord.tpPrice === 'number' && Number.isFinite(ord.tpPrice) && ord.tpPrice > 0) {
        const pendingTpPnl = estimatePositionTargetPnl({
          position: pendingAsPos,
          targetPrice: ord.tpPrice,
          quotes,
        });
        const tpPnlCol =
          pendingTpPnl.projectedPnl > 0
            ? '#A7F3D0'
            : pendingTpPnl.projectedPnl < 0
              ? '#FECACA'
              : '#CBD5E1';
        elements.push(
          renderHorizontalLine({
            keyId: `pending-tp-${ord.id}`,
            testId: `mobile-pending-tp-line-${ord.id}`,
            price: ord.tpPrice,
            color: '#10B981',
            dashed: true,
            dragTarget: { kind: 'pending', orderId: ord.id, field: 'tp' },
            isDragging: activeDragKey === `pending-tp-${ord.id}`,
            leftContent: (
              <>
                <span style={{ color: '#34D399' }}>TP</span>
                <span style={{ fontVariantNumeric: 'tabular-nums', color: tpPnlCol }}>
                  ({formatProjectedPnlBadge(pendingTpPnl.projectedPnl, pendingTpPnl.currency)})
                </span>
              </>
            ),
          }),
        );
      }
    }

    // 3. ACTIVE OPEN POSITIONS ON THIS SYMBOL (with live P&L + draggable SL / TP lines)
    for (const rawPos of symbolPositions) {
      const pos =
        activeDragState?.target.kind === 'position' &&
        activeDragState.target.posId === rawPos.id &&
        activeDragState.price !== null
          ? {
              ...rawPos,
              slPrice: activeDragState.target.field === 'sl' ? activeDragState.price : rawPos.slPrice,
              tpPrice: activeDragState.target.field === 'tp' ? activeDragState.price : rawPos.tpPrice,
            }
          : rawPos;
      const evalRes =
        memoizedPositionEvals.get(rawPos.id) ??
        evaluateMobilePositionLive(pos, {
          activeSymbolId: activeSymbol.id,
          activeLivePrice: livePrice,
          quotes,
          nowMs: Date.now(),
        });
      const isProfit = evalRes.netPnl >= 0;
      const col = pos.side === 'LONG' ? '#10B981' : '#F43F5E';
      const posLotLabel =
        pos.lots && pos.lotSize && pos.lotSize > 1
          ? `${pos.lots}L`
          : evalRes.accountId === 'exness_usd'
            ? `${pos.qty}L`
            : `${pos.qty}`;

      elements.push(
        renderHorizontalLine({
          keyId: `pos-entry-${pos.id}`,
          testId: `mobile-open-pos-line-${pos.id}`,
          price: pos.entryPrice,
          color: col,
          dashed: false,
          leftContent: (
            <>
              <span style={{ color: col }}>
                {pos.side === 'LONG' ? 'BUY' : 'SELL'} {posLotLabel}
              </span>
              <span
                style={{
                  color: isProfit ? '#34D399' : '#FCA5A5',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {formatPaperCurrency(evalRes.netPnl, evalRes.accountCurrency, true)}
              </span>
              {!pos.slPrice && (
                <button
                  type="button"
                  onClick={() => {
                    const anchorPx = refLivePrice > 0 ? refLivePrice : pos.entryPrice;
                    const def = computeDefaultOrderPlan(activeSymbol, pos.side, anchorPx, 'MARKET');
                    onUpdatePositionSlTp(pos.id, { slPrice: def.slPrice });
                  }}
                  style={{
                    padding: '1px 4px',
                    borderRadius: 4,
                    border: '1px solid rgba(239,68,68,0.55)',
                    backgroundColor: 'rgba(239,68,68,0.16)',
                    color: '#FCA5A5',
                    fontSize: 8.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  +SL
                </button>
              )}
              {!pos.tpPrice && (
                <button
                  type="button"
                  onClick={() => {
                    const anchorPx = refLivePrice > 0 ? refLivePrice : pos.entryPrice;
                    const def = computeDefaultOrderPlan(activeSymbol, pos.side, anchorPx, 'MARKET');
                    onUpdatePositionSlTp(pos.id, { tpPrice: def.tpPrice });
                  }}
                  style={{
                    padding: '1px 4px',
                    borderRadius: 4,
                    border: '1px solid rgba(16,185,129,0.55)',
                    backgroundColor: 'rgba(16,185,129,0.16)',
                    color: '#34D399',
                    fontSize: 8.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  +TP
                </button>
              )}
            </>
          ),
          rightContent: (
            <button
              type="button"
              data-testid={`mobile-close-pos-line-${pos.id}`}
              aria-label="Close Position"
              onClick={() => onClosePosition(pos)}
              style={{
                width: 20,
                height: 20,
                borderRadius: 5,
                border: `1px solid ${col}`,
                backgroundColor: 'rgba(11,15,25,0.92)',
                color: '#F8FAFC',
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={11} />
            </button>
          ),
        }),
      );

      const hasValidSl = typeof pos.slPrice === 'number' && Number.isFinite(pos.slPrice) && pos.slPrice > 0;
      const hasValidTp = typeof pos.tpPrice === 'number' && Number.isFinite(pos.tpPrice) && pos.tpPrice > 0;
      const posSlPreview = hasValidSl
        ? estimatePositionTargetPnl({
            position: pos,
            targetPrice: pos.slPrice!,
            quotes,
          })
        : null;
      const posTpPreview = hasValidTp
        ? estimatePositionTargetPnl({
            position: pos,
            targetPrice: pos.tpPrice!,
            quotes,
          })
        : null;
      const posRrRatio =
        hasValidSl &&
        hasValidTp &&
        Math.abs(pos.entryPrice - pos.slPrice!) > 1e-9
          ? Math.abs(pos.tpPrice! - pos.entryPrice) / Math.abs(pos.entryPrice - pos.slPrice!)
          : null;

      if (hasValidSl && posSlPreview) {
        const isTrailingProfit = posSlPreview.projectedPnl > 0;
        const isBreakeven = posSlPreview.projectedPnl === 0;
        const slColor = isTrailingProfit ? '#10B981' : isBreakeven ? '#94A3B8' : '#EF4444';
        const slTextColor = isTrailingProfit ? '#34D399' : isBreakeven ? '#CBD5E1' : '#FCA5A5';
        const slPnlTextColor = isTrailingProfit ? '#A7F3D0' : isBreakeven ? '#CBD5E1' : '#FECACA';
        const slPnlStr = formatProjectedPnlBadge(posSlPreview.projectedPnl, posSlPreview.currency);
        const isDraggingSl = activeDragKey === `pos-sl-${pos.id}`;
        elements.push(
          renderHorizontalLine({
            keyId: `pos-sl-${pos.id}`,
            testId: `mobile-open-pos-sl-${pos.id}`,
            price: pos.slPrice!,
            color: slColor,
            dashed: true,
            dragTarget: { kind: 'position', posId: pos.id, field: 'sl' },
            isDragging: isDraggingSl,
            leftContent: (
              <>
                <span style={{ color: slTextColor }}>SL</span>
                <span
                  data-testid={`mobile-open-pos-sl-pnl-${pos.id}`}
                  data-pnl-sign={isTrailingProfit ? 'profit' : isBreakeven ? 'breakeven' : 'loss'}
                  style={{
                    fontVariantNumeric: 'tabular-nums',
                    color: slPnlTextColor,
                  }}
                >
                  ({slPnlStr})
                </span>
                {!isNarrowPlot && posRrRatio !== null && isDraggingSl && (
                  <span style={{ color: '#94A3B8', fontSize: 9 }}>
                    {posRrRatio.toFixed(1)}R
                  </span>
                )}
              </>
            ),
            rightContent: (
              <button
                type="button"
                aria-label="Clear Stop Loss"
                onClick={() => onUpdatePositionSlTp(pos.id, { slPrice: null })}
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 4,
                  border: `1px solid ${isTrailingProfit ? 'rgba(16,185,129,0.5)' : 'rgba(239,68,68,0.5)'}`,
                  backgroundColor: 'rgba(11,15,25,0.9)',
                  color: slTextColor,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={10} />
              </button>
            ),
          }),
        );
      }

      if (hasValidTp && posTpPreview) {
        const isTpProfit = posTpPreview.projectedPnl > 0;
        const isTpBreakeven = posTpPreview.projectedPnl === 0;
        const tpPnlTextColor = isTpProfit ? '#A7F3D0' : isTpBreakeven ? '#CBD5E1' : '#FECACA';
        const tpPnlStr = formatProjectedPnlBadge(posTpPreview.projectedPnl, posTpPreview.currency);
        elements.push(
          renderHorizontalLine({
            keyId: `pos-tp-${pos.id}`,
            testId: `mobile-open-pos-tp-${pos.id}`,
            price: pos.tpPrice!,
            color: '#10B981',
            dashed: true,
            dragTarget: { kind: 'position', posId: pos.id, field: 'tp' },
            isDragging: activeDragKey === `pos-tp-${pos.id}`,
            leftContent: (
              <>
                <span style={{ color: '#34D399' }}>TP</span>
                <span
                  data-testid={`mobile-open-pos-tp-pnl-${pos.id}`}
                  data-pnl-sign={isTpProfit ? 'profit' : isTpBreakeven ? 'breakeven' : 'loss'}
                  style={{
                    fontVariantNumeric: 'tabular-nums',
                    color: tpPnlTextColor,
                  }}
                >
                  ({tpPnlStr})
                </span>
                {posRrRatio !== null && (
                  <span style={{ color: '#94A3B8', fontSize: 9 }}>
                    {posRrRatio.toFixed(1)}R
                  </span>
                )}
              </>
            ),
            rightContent: (
              <button
                type="button"
                aria-label="Clear Take Profit"
                onClick={() => onUpdatePositionSlTp(pos.id, { tpPrice: null })}
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 4,
                  border: '1px solid rgba(16,185,129,0.5)',
                  backgroundColor: 'rgba(11,15,25,0.9)',
                  color: '#34D399',
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={10} />
              </button>
            ),
          }),
        );
      }

      // Live 60-FPS floating drag HUD when dragging a running position's SL or TP line
      if (
        activeDragState?.target.kind === 'position' &&
        activeDragState.target.posId === pos.id &&
        activeDragState.price !== null
      ) {
        const isSlDrag = activeDragState.target.field === 'sl';
        const dragPreview = isSlDrag ? posSlPreview : posTpPreview;
        if (dragPreview) {
          const dragPnl = dragPreview.projectedPnl;
          const dragPnlStr = formatProjectedPnlBadge(dragPnl, dragPreview.currency);
          const dragColor = dragPnl > 0 ? '#10B981' : dragPnl < 0 ? '#EF4444' : '#94A3B8';
          const dragTextColor = dragPnl > 0 ? '#34D399' : dragPnl < 0 ? '#FCA5A5' : '#CBD5E1';
          elements.push(
            <div
              key={`pos-drag-hud-${pos.id}`}
              data-testid="mobile-drag-pnl-hud"
              style={{
                position: 'absolute',
                left: bounds.left + Math.round(bounds.width * 0.5),
                top: bounds.top + 8,
                transform: 'translateX(-50%)',
                zIndex: 30,
                pointerEvents: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 10px',
                borderRadius: 999,
                backgroundColor: 'rgba(11, 15, 25, 0.96)',
                border: `1.2px solid ${dragColor}`,
                boxShadow: '0 6px 18px rgba(0,0,0,0.45)',
                fontSize: 11,
                fontWeight: 800,
                fontVariantNumeric: 'tabular-nums',
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ color: '#F8FAFC' }}>
                {isSlDrag ? 'SL' : 'TP'} · {activeDragState.price.toFixed(prec)}
              </span>
              <span style={{ color: dragTextColor }}>{dragPnlStr}</span>
              {posRrRatio !== null && (
                <span style={{ color: '#94A3B8', fontSize: 10 }}>
                  R:R {posRrRatio.toFixed(1)}
                </span>
              )}
            </div>,
          );
        }
      }
    }

    return (
      <div
        ref={containerRef}
        data-testid="mobile-order-lines-overlay"
        style={{
          position: 'absolute',
          inset: 0,
          zIndex: 17,
          pointerEvents: 'none',
          overflow: 'hidden',
        }}
      >
        {elements}
      </div>
    );
  },
);

MobileOrderLinesOverlay.displayName = 'MobileOrderLinesOverlay';
