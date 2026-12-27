import React, { useState, useEffect, useCallback, useRef } from 'react';
import { X, GripVertical } from 'lucide-react';
import { useAppStore, formatPnlAmount, formatPnlPercent } from '../../store/useAppStore';
import { doesPaperTradeMatchChart } from '../../services/trading/OptionPricingEngine';
import type { CandlestickChartController } from '../../chart-engine';

interface ChartTradingOverlayProps {
  controller: CandlestickChartController | null;
  plotBounds: { left: number; top: number; width: number; height: number };
  pricePrecision?: number;
  pipSize?: number;
}

interface DragTarget {
  type: 'SL' | 'TP' | 'ORDER' | 'ORDER_SL' | 'ORDER_TP';
  id: string; // position id or order id
  side: 'BUY' | 'SELL';
  entryPrice?: number;
  qty: number;
  initialPrice: number;
  currentPrice: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
}

export const ChartTradingOverlay: React.FC<ChartTradingOverlayProps> = ({
  controller,
  plotBounds,
  pricePrecision = 2,
  pipSize = 0.01,
}) => {
  const paperPositions = useAppStore((s) => s.paperPositions);
  const paperOrders = useAppStore((s) => s.paperOrders);
  const paperTradeHistory = useAppStore((s) => s.paperTradeHistory);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const isHistoricalTradeLevelsVisible = useAppStore((s) => s.isHistoricalTradeLevelsVisible);
  const closePaperPosition = useAppStore((s) => s.closePaperPosition);
  const updatePaperPositionSlTp = useAppStore((s) => s.updatePaperPositionSlTp);
  const updatePaperOrderPrice = useAppStore((s) => s.updatePaperOrderPrice);
  const updatePaperOrderSlTp = useAppStore((s) => s.updatePaperOrderSlTp);
  const cancelPaperOrder = useAppStore((s) => s.cancelPaperOrder);

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [dragTarget, setDragTarget] = useState<DragTarget | null>(null);
  const [, setViewportSyncTick] = useState(0);
  const lastViewportSigRef = useRef<string>('');
  const [dismissedHistoryIds, setDismissedHistoryIds] = useState<Set<string>>(() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage?.getItem('insiderview_dismissed_exec_markers') : null;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return new Set(parsed.map(String));
      }
    } catch {}
    return new Set();
  });
  const dragTargetRef = useRef<DragTarget | null>(null);
  dragTargetRef.current = dragTarget;

  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const replayLastCandleMs = useAppStore((s) =>
    s.isReplayActive && s.candles.length > 0 ? s.candles[s.candles.length - 1]?.openTimeMs ?? null : null,
  );
  const currentInst = selectedInstrumentId || selectedSymbol;
  const activePositions = paperPositions.filter(
    (p) => Boolean(p.isReplay) === isReplayActive && doesPaperTradeMatchChart(p, selectedSymbol, currentInst),
  );
  const activeOrders = paperOrders.filter(
    (o) =>
      o.status === 'OPEN' &&
      Boolean(o.isReplay) === isReplayActive &&
      doesPaperTradeMatchChart(o, selectedSymbol, currentInst),
  );
  const activeHistory = paperTradeHistory.filter((t) => {
    if (!doesPaperTradeMatchChart(t, selectedSymbol, currentInst)) return false;
    if (isReplayActive) {
      if (!t.isReplay) return false;
      if (replayLastCandleMs != null && t.entryTimeMs > replayLastCandleMs) return false;
    } else if (t.isReplay) {
      return false;
    }
    return true;
  });

  const formatPrice = (val: number | undefined | null) => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '--';
    return val >= 1000 ? val.toFixed(2) : val >= 1 ? val.toFixed(pricePrecision) : val.toFixed(6);
  };

  const roundToPip = useCallback(
    (val: number) => {
      const step = pipSize > 0 ? pipSize : 0.01;
      return Math.round(val / step) * step;
    },
    [pipSize],
  );

  // Drag handlers with pixel-perfect viewport offset subtraction and pan freeze
  const handleStartDrag = (
    e: React.MouseEvent,
    target: DragTarget,
  ) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.nativeEvent) {
      e.nativeEvent.stopImmediatePropagation?.();
      e.nativeEvent.stopPropagation?.();
      e.nativeEvent.preventDefault?.();
    }
    if (typeof controller?.setScrollAndPanDisabled === 'function') {
      controller.setScrollAndPanDisabled(true);
    }
    setDragTarget(target);
  };

  const handleWindowMouseMove = useCallback(
    (e: MouseEvent) => {
      const currentDrag = dragTargetRef.current;
      if (!currentDrag || !controller) return;

      const overlayEl = overlayRef.current;
      const overlayRect = overlayEl?.getBoundingClientRect();
      const chartY = overlayRect ? e.clientY - overlayRect.top : e.clientY - (plotBounds.top || 0);
      const rawPrice = controller.coordinateToPrice(chartY);
      if (rawPrice !== null && Number.isFinite(rawPrice) && rawPrice > 0) {
        const rounded = roundToPip(rawPrice);
        setDragTarget((prev) => (prev ? { ...prev, currentPrice: rounded } : null));
      }
    },
    [controller, plotBounds.top, roundToPip],
  );

  const handleWindowMouseUp = useCallback(() => {
    if (typeof controller?.setScrollAndPanDisabled === 'function') {
      controller.setScrollAndPanDisabled(false);
    }
    const currentDrag = dragTargetRef.current;
    if (currentDrag) {
      if (currentDrag.type === 'SL') {
        updatePaperPositionSlTp(currentDrag.id, currentDrag.currentPrice, currentDrag.takeProfit);
      } else if (currentDrag.type === 'TP') {
        updatePaperPositionSlTp(currentDrag.id, currentDrag.stopLoss, currentDrag.currentPrice);
      } else if (currentDrag.type === 'ORDER') {
        updatePaperOrderPrice(currentDrag.id, currentDrag.currentPrice);
      } else if (currentDrag.type === 'ORDER_SL') {
        updatePaperOrderSlTp(currentDrag.id, currentDrag.currentPrice, currentDrag.takeProfit);
      } else if (currentDrag.type === 'ORDER_TP') {
        updatePaperOrderSlTp(currentDrag.id, currentDrag.stopLoss, currentDrag.currentPrice);
      }
      setDragTarget(null);
    }
  }, [controller, updatePaperPositionSlTp, updatePaperOrderPrice, updatePaperOrderSlTp]);

  useEffect(() => {
    return () => {
      if (typeof controller?.setScrollAndPanDisabled === 'function') {
        controller.setScrollAndPanDisabled(false);
      }
    };
  }, [controller]);

  // Re-project paper/live positions, orders, SL, and TP lines whenever the
  // chart price scale transforms (e.g. Log / % / Auto toggle, vertical zoom/pan).
  const hasOverlayLevels =
    activePositions.length > 0 ||
    activeOrders.length > 0 ||
    (isHistoricalTradeLevelsVisible && activeHistory.length > 0);
  useEffect(() => {
    if (!controller || !hasOverlayLevels) return;
    const syncOverlay = () => {
      const nextSig =
        typeof controller.getViewportSyncSignature === 'function'
          ? controller.getViewportSyncSignature()
          : `${Date.now()}`;
      if (nextSig && nextSig === lastViewportSigRef.current) return;
      lastViewportSigRef.current = nextSig;
      setViewportSyncTick((t) => (t + 1) % 1_000_000);
    };
    const unsubRange =
      typeof controller.subscribeVisibleRangeChange === 'function'
        ? controller.subscribeVisibleRangeChange(syncOverlay)
        : () => {};
    const unsubAfterPaint =
      typeof controller.subscribeAfterPaint === 'function'
        ? controller.subscribeAfterPaint(syncOverlay)
        : () => {};
    return () => {
      unsubRange();
      unsubAfterPaint();
    };
  }, [controller, hasOverlayLevels]);

  useEffect(() => {
    if (dragTarget) {
      window.addEventListener('mousemove', handleWindowMouseMove);
      window.addEventListener('mouseup', handleWindowMouseUp);
    }
    return () => {
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
    };
  }, [dragTarget, handleWindowMouseMove, handleWindowMouseUp]);

  const plotW = plotBounds.width > 0 ? plotBounds.width : 1000;
  const plotH = plotBounds.height > 0 ? plotBounds.height : 600;

  if (!controller) return null;

  return (
    <div
      ref={overlayRef}
      className="chart-trading-overlay"
      data-testid="chart-trading-overlay"
      data-interactive-overlay="true"
      style={{
        position: 'absolute',
        left: `${plotBounds.left || 0}px`,
        top: `${plotBounds.top || 0}px`,
        width: `${plotW}px`,
        height: `${plotH}px`,
        pointerEvents: dragTarget ? 'auto' : 'none',
        zIndex: 15,
        overflow: 'hidden',
        userSelect: 'none',
      }}
    >
      {/* 1. Open Position Lines & Badges */}
      {chartSettings.tradingShowPositionLines &&
        activePositions.map((pos) => {
          const y = controller.priceToCoordinate(pos.entryPrice);
          if (y === null || !Number.isFinite(y) || y < -30 || y > plotH + 30) return null;

          const isBuy = pos.side === 'BUY';
          const lineColor = isBuy ? '#2962FF' : '#F23645';
          const isProfitable = pos.unrealizedPnl >= 0;

          return (
            <div
              key={`pos-layer-${pos.id}`}
              className="chart-position-line-group"
              data-testid={`chart-position-line-${pos.id}`}
            >
              {/* Horizontal line */}
              <div
                style={{
                  position: 'absolute',
                  top: `${y}px`,
                  left: 0,
                  width: `${plotW}px`,
                  height: '1.5px',
                  background: lineColor,
                  pointerEvents: 'none',
                }}
              />

              {/* Position Info Badge */}
              <div
                className="chart-trading-badge position-badge"
                data-testid={`chart-position-badge-${pos.id}`}
                style={{
                  position: 'absolute',
                  top: `${y - 12}px`,
                  left: '24px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: lineColor,
                  color: '#FFFFFF',
                  padding: '2px 8px',
                  borderRadius: '4px',
                  fontSize: '11px',
                  fontWeight: 600,
                  boxShadow: '0 2px 6px rgba(0, 0, 0, 0.4)',
                  pointerEvents: 'auto',
                  lineHeight: '18px',
                }}
              >
                <span>
                  {pos.side} {pos.qty}
                </span>
                {chartSettings.tradingShowAvgEntryPrice && (
                  <span style={{ opacity: 0.9 }}>
                    @ {pos.currency === 'INR' ? '₹' : '$'}{formatPrice(pos.entryPrice)}
                  </span>
                )}
                {chartSettings.tradingShowUnrealizedPnl && (
                  <span
                    style={{
                      background: 'rgba(0, 0, 0, 0.25)',
                      padding: '1px 5px',
                      borderRadius: '3px',
                      color: isProfitable ? '#4ade80' : '#fca5a5',
                    }}
                  >
                    {pos.currency === 'INR'
                      ? `${(Number.isFinite(pos.unrealizedPnl) ? pos.unrealizedPnl : 0) >= 0 ? '+' : '-'}₹${Math.abs(Number.isFinite(pos.unrealizedPnl) ? pos.unrealizedPnl : 0).toFixed(2)}`
                      : formatPnlAmount(Number.isFinite(pos.unrealizedPnl) ? pos.unrealizedPnl : 0)}{' '}
                    ({formatPnlPercent(Number.isFinite(pos.unrealizedPnlPercent) ? pos.unrealizedPnlPercent : 0)})
                  </span>
                )}

                {/* Quick Add SL Button if not set */}
                {!pos.stopLoss && (
                  <button
                    type="button"
                    data-testid={`add-sl-btn-${pos.id}`}
                    title="Add Stop Loss (draggable)"
                    onClick={() => {
                      const pSize = pipSize > 0 ? pipSize : 0.0001;
                      const slOffset = pos.entryPrice > 50 ? pos.entryPrice * 0.01 : 15 * pSize;
                      const defSl = isBuy ? pos.entryPrice - slOffset : pos.entryPrice + slOffset;
                      updatePaperPositionSlTp(pos.id, roundToPip(defSl), pos.takeProfit);
                    }}
                    style={{
                      background: 'rgba(255, 255, 255, 0.2)',
                      border: '1px solid rgba(255, 255, 255, 0.4)',
                      color: '#ffffff',
                      borderRadius: '3px',
                      padding: '0 4px',
                      fontSize: '9.5px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      lineHeight: '14px',
                    }}
                  >
                    +SL
                  </button>
                )}

                {/* Quick Add TP Button if not set */}
                {!pos.takeProfit && (
                  <button
                    type="button"
                    data-testid={`add-tp-btn-${pos.id}`}
                    title="Add Take Profit (draggable)"
                    onClick={() => {
                      const pSize = pipSize > 0 ? pipSize : 0.0001;
                      const tpOffset = pos.entryPrice > 50 ? pos.entryPrice * 0.02 : 25 * pSize;
                      const defTp = isBuy ? pos.entryPrice + tpOffset : pos.entryPrice - tpOffset;
                      updatePaperPositionSlTp(pos.id, pos.stopLoss, roundToPip(defTp));
                    }}
                    style={{
                      background: 'rgba(255, 255, 255, 0.2)',
                      border: '1px solid rgba(255, 255, 255, 0.4)',
                      color: '#ffffff',
                      borderRadius: '3px',
                      padding: '0 4px',
                      fontSize: '9.5px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      lineHeight: '14px',
                    }}
                  >
                    +TP
                  </button>
                )}

                {/* Close Position Button */}
                <button
                  type="button"
                  data-testid={`close-position-btn-${pos.id}`}
                  title="Close Position at Market"
                  onClick={() => closePaperPosition(pos.id)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#ffffff',
                    cursor: 'pointer',
                    padding: 0,
                    display: 'flex',
                    alignItems: 'center',
                    marginLeft: 2,
                    opacity: 0.85,
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.opacity = '1')}
                  onMouseLeave={(e) => (e.currentTarget.style.opacity = '0.85')}
                >
                  <X size={13} />
                </button>
              </div>

              {/* Price Scale Tag (Right Edge) */}
              <div
                style={{
                  position: 'absolute',
                  top: `${y - 9}px`,
                  right: 0,
                  background: lineColor,
                  color: '#ffffff',
                  fontSize: '10px',
                  fontWeight: 600,
                  padding: '1px 5px',
                  borderRadius: '3px 0 0 3px',
                  boxShadow: '0 1px 4px rgba(0, 0, 0, 0.3)',
                  pointerEvents: 'none',
                }}
              >
                ${formatPrice(pos.entryPrice)}
              </div>
            </div>
          );
        })}

      {/* 2. Position Stop-Loss (SL) Lines & Draggable Badges */}
      {chartSettings.tradingShowStopLossLines &&
        activePositions
          .filter((p) => p.stopLoss && p.stopLoss > 0)
          .map((pos) => {
            const isDraggingThis = dragTarget?.id === pos.id && dragTarget.type === 'SL';
            const slPrice = isDraggingThis ? dragTarget.currentPrice : (pos.stopLoss as number);
            const y = controller.priceToCoordinate(slPrice);
            if (y === null || !Number.isFinite(y) || y < -30 || y > plotH + 30) return null;

            const mult = pos.multiplier ?? 1;
            const diff =
              pos.side === 'BUY'
                ? (slPrice - pos.entryPrice) * pos.qty * mult
                : (pos.entryPrice - slPrice) * pos.qty * mult;

            return (
              <div
                key={`sl-layer-${pos.id}`}
                className="chart-sl-line-group"
                data-testid={`chart-sl-line-${pos.id}`}
              >
                {/* Red dashed line */}
                <div
                  style={{
                    position: 'absolute',
                    top: `${y}px`,
                    left: 0,
                    width: `${plotW}px`,
                    height: '1.5px',
                    borderTop: '1.5px dashed #F23645',
                    pointerEvents: 'none',
                  }}
                />

                {/* Draggable SL Badge */}
                <div
                  className="chart-trading-badge sl-badge"
                  data-testid={`chart-sl-badge-${pos.id}`}
                  style={{
                    position: 'absolute',
                    top: `${y - 12}px`,
                    left: '24px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    background: '#F23645',
                    color: '#FFFFFF',
                    padding: '2px 8px',
                    borderRadius: '4px',
                    fontSize: '11px',
                    fontWeight: 600,
                    boxShadow: '0 2px 6px rgba(0, 0, 0, 0.4)',
                    pointerEvents: 'auto',
                    cursor: 'ns-resize',
                    lineHeight: '18px',
                  }}
                  onMouseDown={(e) =>
                    handleStartDrag(e, {
                      type: 'SL',
                      id: pos.id,
                      side: pos.side,
                      entryPrice: pos.entryPrice,
                      qty: pos.qty,
                      initialPrice: slPrice,
                      currentPrice: slPrice,
                      takeProfit: pos.takeProfit,
                    })
                  }
                >
                  <GripVertical size={12} style={{ opacity: 0.7 }} />
                  <span>SL: ${formatPrice(slPrice)}</span>
                  <span
                    style={{
                      background: 'rgba(0, 0, 0, 0.25)',
                      padding: '1px 4px',
                      borderRadius: '3px',
                      fontSize: '10px',
                    }}
                  >
                    {formatPnlAmount(diff)}
                  </span>

                  {/* Cancel SL Button */}
                  <button
                    type="button"
                    data-testid={`cancel-sl-btn-${pos.id}`}
                    title="Remove Stop Loss"
                    onClick={(e) => {
                      e.stopPropagation();
                      updatePaperPositionSlTp(pos.id, null, pos.takeProfit);
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#ffffff',
                      cursor: 'pointer',
                      padding: 0,
                      display: 'flex',
                      alignItems: 'center',
                      marginLeft: 2,
                      opacity: 0.85,
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>

                {/* Price Scale Tag */}
                <div
                  style={{
                    position: 'absolute',
                    top: `${y - 9}px`,
                    right: 0,
                    background: '#F23645',
                    color: '#ffffff',
                    fontSize: '10px',
                    fontWeight: 600,
                    padding: '1px 5px',
                    borderRadius: '3px 0 0 3px',
                    boxShadow: '0 1px 4px rgba(0, 0, 0, 0.3)',
                    pointerEvents: 'none',
                  }}
                >
                  SL ${formatPrice(slPrice)}
                </div>
              </div>
            );
          })}

      {/* 3. Position Take-Profit (TP) Lines & Draggable Badges */}
      {chartSettings.tradingShowTakeProfitLines &&
        activePositions
          .filter((p) => p.takeProfit && p.takeProfit > 0)
          .map((pos) => {
            const isDraggingThis = dragTarget?.id === pos.id && dragTarget.type === 'TP';
            const tpPrice = isDraggingThis ? dragTarget.currentPrice : (pos.takeProfit as number);
            const y = controller.priceToCoordinate(tpPrice);
            if (y === null || !Number.isFinite(y) || y < -30 || y > plotH + 30) return null;

            const mult = pos.multiplier ?? 1;
            const diff =
              pos.side === 'BUY'
                ? (tpPrice - pos.entryPrice) * pos.qty * mult
                : (pos.entryPrice - tpPrice) * pos.qty * mult;

            return (
              <div
                key={`tp-layer-${pos.id}`}
                className="chart-tp-line-group"
                data-testid={`chart-tp-line-${pos.id}`}
              >
                {/* Green dashed line */}
                <div
                  style={{
                    position: 'absolute',
                    top: `${y}px`,
                    left: 0,
                    width: `${plotW}px`,
                    height: '1.5px',
                    borderTop: '1.5px dashed #089981',
                    pointerEvents: 'none',
                  }}
                />

                {/* Draggable TP Badge */}
                <div
                  className="chart-trading-badge tp-badge"
                  data-testid={`chart-tp-badge-${pos.id}`}
                  style={{
                    position: 'absolute',
                    top: `${y - 12}px`,
                    left: '24px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    background: '#089981',
                    color: '#FFFFFF',
                    padding: '2px 8px',
                    borderRadius: '4px',
                    fontSize: '11px',
                    fontWeight: 600,
                    boxShadow: '0 2px 6px rgba(0, 0, 0, 0.4)',
                    pointerEvents: 'auto',
                    cursor: 'ns-resize',
                    lineHeight: '18px',
                  }}
                  onMouseDown={(e) =>
                    handleStartDrag(e, {
                      type: 'TP',
                      id: pos.id,
                      side: pos.side,
                      entryPrice: pos.entryPrice,
                      qty: pos.qty,
                      initialPrice: tpPrice,
                      currentPrice: tpPrice,
                      stopLoss: pos.stopLoss,
                    })
                  }
                >
                  <GripVertical size={12} style={{ opacity: 0.7 }} />
                  <span>TP: ${formatPrice(tpPrice)}</span>
                  <span
                    style={{
                      background: 'rgba(0, 0, 0, 0.25)',
                      padding: '1px 4px',
                      borderRadius: '3px',
                      fontSize: '10px',
                    }}
                  >
                    {formatPnlAmount(diff)}
                  </span>

                  {/* Cancel TP Button */}
                  <button
                    type="button"
                    data-testid={`cancel-tp-btn-${pos.id}`}
                    title="Remove Take Profit"
                    onClick={(e) => {
                      e.stopPropagation();
                      updatePaperPositionSlTp(pos.id, pos.stopLoss, null);
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#ffffff',
                      cursor: 'pointer',
                      padding: 0,
                      display: 'flex',
                      alignItems: 'center',
                      marginLeft: 2,
                      opacity: 0.85,
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>

                {/* Price Scale Tag */}
                <div
                  style={{
                    position: 'absolute',
                    top: `${y - 9}px`,
                    right: 0,
                    background: '#089981',
                    color: '#ffffff',
                    fontSize: '10px',
                    fontWeight: 600,
                    padding: '1px 5px',
                    borderRadius: '3px 0 0 3px',
                    boxShadow: '0 1px 4px rgba(0, 0, 0, 0.3)',
                    pointerEvents: 'none',
                  }}
                >
                  TP ${formatPrice(tpPrice)}
                </div>
              </div>
            );
          })}

      {/* 4. Open Pending Orders (Limit / Stop) with Draggable Handles & +SL/+TP */}
      {chartSettings.tradingShowOrderLines &&
        activeOrders.map((ord) => {
          const isDraggingThis = dragTarget?.id === ord.id && dragTarget.type === 'ORDER';
          const ordPrice = isDraggingThis ? dragTarget.currentPrice : ord.price;
          const y = controller.priceToCoordinate(ordPrice);
          if (y === null || !Number.isFinite(y) || y < -30 || y > plotH + 30) return null;

          const isBuy = ord.side === 'BUY';
          const borderColor = isBuy ? '#2962FF' : '#F23645';

          return (
            <div
              key={`ord-layer-${ord.id}`}
              className="chart-order-line-group"
              data-testid={`chart-order-line-${ord.id}`}
            >
              {/* Dotted horizontal line */}
              <div
                style={{
                  position: 'absolute',
                  top: `${y}px`,
                  left: 0,
                  width: `${plotW}px`,
                  height: '1px',
                  borderTop: `1.5px dotted ${borderColor}`,
                  pointerEvents: 'none',
                }}
              />

              {/* Draggable Order Badge */}
              <div
                className="chart-trading-badge order-badge"
                data-testid={`chart-order-badge-${ord.id}`}
                style={{
                  position: 'absolute',
                  top: `${y - 12}px`,
                  left: '24px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: '#1e222d',
                  border: `1px solid ${borderColor}`,
                  color: '#FFFFFF',
                  padding: '2px 8px',
                  borderRadius: '4px',
                  fontSize: '11px',
                  fontWeight: 600,
                  boxShadow: '0 2px 6px rgba(0, 0, 0, 0.45)',
                  pointerEvents: 'auto',
                  cursor: 'ns-resize',
                  lineHeight: '18px',
                }}
                onMouseDown={(e) =>
                  handleStartDrag(e, {
                    type: 'ORDER',
                    id: ord.id,
                    side: ord.side,
                    qty: ord.qty,
                    initialPrice: ordPrice,
                    currentPrice: ordPrice,
                  })
                }
              >
                <GripVertical size={12} color={borderColor} />
                <span style={{ color: borderColor }}>
                  {ord.type} {ord.side}
                </span>
                {ord.isAmo && (
                  <span
                    style={{
                      color: '#f59e0b',
                      background: 'rgba(245, 158, 11, 0.18)',
                      border: '1px solid rgba(245, 158, 11, 0.4)',
                      padding: '0 4px',
                      borderRadius: '2px',
                      fontSize: '9px',
                      fontWeight: 700,
                    }}
                  >
                    AMO
                  </span>
                )}
                <span>
                  {ord.qty} @ ${formatPrice(ordPrice)}
                </span>

                {/* Quick Add SL Button on Pending Order */}
                {!ord.stopLoss && (
                  <button
                    type="button"
                    data-testid={`order-add-sl-btn-${ord.id}`}
                    title="Add Stop Loss to Pending Order"
                    onClick={(e) => {
                      e.stopPropagation();
                      const pSize = pipSize > 0 ? pipSize : 0.0001;
                      const slOffset = ord.price > 50 ? ord.price * 0.01 : 15 * pSize;
                      const defSl = isBuy ? ord.price - slOffset : ord.price + slOffset;
                      updatePaperOrderSlTp(ord.id, roundToPip(defSl), ord.takeProfit);
                    }}
                    style={{
                      background: 'rgba(242, 54, 69, 0.25)',
                      border: '1px solid #f23645',
                      color: '#ffffff',
                      borderRadius: '3px',
                      padding: '0 4px',
                      fontSize: '9.5px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      lineHeight: '14px',
                    }}
                  >
                    +SL
                  </button>
                )}

                {/* Quick Add TP Button on Pending Order */}
                {!ord.takeProfit && (
                  <button
                    type="button"
                    data-testid={`order-add-tp-btn-${ord.id}`}
                    title="Add Take Profit to Pending Order"
                    onClick={(e) => {
                      e.stopPropagation();
                      const pSize = pipSize > 0 ? pipSize : 0.0001;
                      const tpOffset = ord.price > 50 ? ord.price * 0.02 : 25 * pSize;
                      const defTp = isBuy ? ord.price + tpOffset : ord.price - tpOffset;
                      updatePaperOrderSlTp(ord.id, ord.stopLoss, roundToPip(defTp));
                    }}
                    style={{
                      background: 'rgba(8, 153, 129, 0.25)',
                      border: '1px solid #089981',
                      color: '#ffffff',
                      borderRadius: '3px',
                      padding: '0 4px',
                      fontSize: '9.5px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      lineHeight: '14px',
                    }}
                  >
                    +TP
                  </button>
                )}

                {/* Cancel Order Button */}
                <button
                  type="button"
                  data-testid={`cancel-order-btn-${ord.id}`}
                  title="Cancel Pending Order"
                  onClick={(e) => {
                    e.stopPropagation();
                    cancelPaperOrder(ord.id);
                  }}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#787b86',
                    cursor: 'pointer',
                    padding: 0,
                    display: 'flex',
                    alignItems: 'center',
                    marginLeft: 2,
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.color = '#f23645')}
                  onMouseLeave={(e) => (e.currentTarget.style.color = '#787b86')}
                >
                  <X size={13} />
                </button>
              </div>

              {/* Price Scale Tag */}
              <div
                style={{
                  position: 'absolute',
                  top: `${y - 9}px`,
                  right: 0,
                  background: '#1e222d',
                  border: `1px solid ${borderColor}`,
                  color: borderColor,
                  fontSize: '10px',
                  fontWeight: 600,
                  padding: '1px 5px',
                  borderRadius: '3px 0 0 3px',
                  boxShadow: '0 1px 4px rgba(0, 0, 0, 0.3)',
                  pointerEvents: 'none',
                }}
              >
                ${formatPrice(ordPrice)}
              </div>
            </div>
          );
        })}

      {/* 5. Pending Order Stop-Loss (SL) Lines */}
      {chartSettings.tradingShowStopLossLines &&
        activeOrders
          .filter((o) => o.stopLoss && o.stopLoss > 0)
          .map((ord) => {
            const isDraggingThis = dragTarget?.id === ord.id && dragTarget.type === 'ORDER_SL';
            const slPrice = isDraggingThis ? dragTarget.currentPrice : (ord.stopLoss as number);
            const y = controller.priceToCoordinate(slPrice);
            if (y === null || !Number.isFinite(y) || y < -30 || y > plotH + 30) return null;

            return (
              <div
                key={`ord-sl-layer-${ord.id}`}
                className="chart-sl-line-group"
                data-testid={`chart-order-sl-line-${ord.id}`}
              >
                {/* Red dotted line */}
                <div
                  style={{
                    position: 'absolute',
                    top: `${y}px`,
                    left: 0,
                    width: `${plotW}px`,
                    height: '1.5px',
                    borderTop: '1.5px dotted #F23645',
                    pointerEvents: 'none',
                  }}
                />

                {/* Draggable Order SL Badge */}
                <div
                  className="chart-trading-badge sl-badge"
                  data-testid={`chart-order-sl-badge-${ord.id}`}
                  style={{
                    position: 'absolute',
                    top: `${y - 12}px`,
                    left: '24px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    background: '#F23645',
                    color: '#FFFFFF',
                    padding: '2px 8px',
                    borderRadius: '4px',
                    fontSize: '11px',
                    fontWeight: 600,
                    boxShadow: '0 2px 6px rgba(0, 0, 0, 0.4)',
                    pointerEvents: 'auto',
                    cursor: 'ns-resize',
                    lineHeight: '18px',
                  }}
                  onMouseDown={(e) =>
                    handleStartDrag(e, {
                      type: 'ORDER_SL',
                      id: ord.id,
                      side: ord.side,
                      qty: ord.qty,
                      initialPrice: slPrice,
                      currentPrice: slPrice,
                      takeProfit: ord.takeProfit,
                    })
                  }
                >
                  <GripVertical size={12} style={{ opacity: 0.7 }} />
                  <span>Ord SL: ${formatPrice(slPrice)}</span>

                  {/* Cancel Order SL */}
                  <button
                    type="button"
                    data-testid={`cancel-order-sl-btn-${ord.id}`}
                    title="Remove Order Stop Loss"
                    onClick={(e) => {
                      e.stopPropagation();
                      updatePaperOrderSlTp(ord.id, null, ord.takeProfit);
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#ffffff',
                      cursor: 'pointer',
                      padding: 0,
                      display: 'flex',
                      alignItems: 'center',
                      marginLeft: 2,
                      opacity: 0.85,
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>

                <div
                  style={{
                    position: 'absolute',
                    top: `${y - 9}px`,
                    right: 0,
                    background: '#F23645',
                    color: '#ffffff',
                    fontSize: '10px',
                    fontWeight: 600,
                    padding: '1px 5px',
                    borderRadius: '3px 0 0 3px',
                    boxShadow: '0 1px 4px rgba(0, 0, 0, 0.3)',
                    pointerEvents: 'none',
                  }}
                >
                  Ord SL ${formatPrice(slPrice)}
                </div>
              </div>
            );
          })}

      {/* 6. Pending Order Take-Profit (TP) Lines */}
      {chartSettings.tradingShowTakeProfitLines &&
        activeOrders
          .filter((o) => o.takeProfit && o.takeProfit > 0)
          .map((ord) => {
            const isDraggingThis = dragTarget?.id === ord.id && dragTarget.type === 'ORDER_TP';
            const tpPrice = isDraggingThis ? dragTarget.currentPrice : (ord.takeProfit as number);
            const y = controller.priceToCoordinate(tpPrice);
            if (y === null || !Number.isFinite(y) || y < -30 || y > plotH + 30) return null;

            return (
              <div
                key={`ord-tp-layer-${ord.id}`}
                className="chart-tp-line-group"
                data-testid={`chart-order-tp-line-${ord.id}`}
              >
                {/* Green dotted line */}
                <div
                  style={{
                    position: 'absolute',
                    top: `${y}px`,
                    left: 0,
                    width: `${plotW}px`,
                    height: '1.5px',
                    borderTop: '1.5px dotted #089981',
                    pointerEvents: 'none',
                  }}
                />

                {/* Draggable Order TP Badge */}
                <div
                  className="chart-trading-badge tp-badge"
                  data-testid={`chart-order-tp-badge-${ord.id}`}
                  style={{
                    position: 'absolute',
                    top: `${y - 12}px`,
                    left: '24px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    background: '#089981',
                    color: '#FFFFFF',
                    padding: '2px 8px',
                    borderRadius: '4px',
                    fontSize: '11px',
                    fontWeight: 600,
                    boxShadow: '0 2px 6px rgba(0, 0, 0, 0.4)',
                    pointerEvents: 'auto',
                    cursor: 'ns-resize',
                    lineHeight: '18px',
                  }}
                  onMouseDown={(e) =>
                    handleStartDrag(e, {
                      type: 'ORDER_TP',
                      id: ord.id,
                      side: ord.side,
                      qty: ord.qty,
                      initialPrice: tpPrice,
                      currentPrice: tpPrice,
                      stopLoss: ord.stopLoss,
                    })
                  }
                >
                  <GripVertical size={12} style={{ opacity: 0.7 }} />
                  <span>Ord TP: ${formatPrice(tpPrice)}</span>

                  {/* Cancel Order TP */}
                  <button
                    type="button"
                    data-testid={`cancel-order-tp-btn-${ord.id}`}
                    title="Remove Order Take Profit"
                    onClick={(e) => {
                      e.stopPropagation();
                      updatePaperOrderSlTp(ord.id, ord.stopLoss, null);
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#ffffff',
                      cursor: 'pointer',
                      padding: 0,
                      display: 'flex',
                      alignItems: 'center',
                      marginLeft: 2,
                      opacity: 0.85,
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>

                <div
                  style={{
                    position: 'absolute',
                    top: `${y - 9}px`,
                    right: 0,
                    background: '#089981',
                    color: '#ffffff',
                    fontSize: '10px',
                    fontWeight: 600,
                    padding: '1px 5px',
                    borderRadius: '3px 0 0 3px',
                    boxShadow: '0 1px 4px rgba(0, 0, 0, 0.3)',
                    pointerEvents: 'none',
                  }}
                >
                  Ord TP ${formatPrice(tpPrice)}
                </div>
              </div>
            );
          })}

      {/* 7. Active Entry & Executed Trade Markers on Chart */}
      {chartSettings.tradingShowPositionLines !== false &&
        activePositions.map((pos) => {
          const entryY = controller.priceToCoordinate(pos.entryPrice);
          const entrySec = Math.floor((pos.entryTimeMs || 0) / 1000);
          const entryX =
            entrySec > 0 && typeof controller.timeToCoordinate === 'function'
              ? controller.timeToCoordinate(entrySec)
              : null;
          if (
            entryY === null ||
            entryX === null ||
            !Number.isFinite(entryY) ||
            !Number.isFinite(entryX) ||
            entryY < -20 ||
            entryY > plotH + 20 ||
            entryX < -20 ||
            entryX > plotW + 20
          ) {
            return null;
          }
          const isBuy = pos.side === 'BUY';
          return (
            <div
              key={`chart-pos-entry-marker-${pos.id}`}
              data-testid={`chart-pos-entry-marker-${pos.id}`}
              title={`Entry ${pos.side} ${pos.qty} @ ${pos.currency === 'INR' ? '₹' : '$'}${formatPrice(pos.entryPrice)}`}
              style={{
                position: 'absolute',
                top: `${entryY - 9}px`,
                left: `${entryX - 18}px`,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '3px',
                background: isBuy ? '#2962FF' : '#F23645',
                color: '#ffffff',
                borderRadius: '3px',
                padding: '1px 5px',
                fontSize: '9px',
                fontWeight: 600,
                boxShadow: '0 1px 4px rgba(0,0,0,0.35)',
                pointerEvents: 'none',
                zIndex: 6,
              }}
            >
              <span>{isBuy ? '▲' : '▼'} ENTRY</span>
            </div>
          );
        })}

      {/* 8. Historical Traded Levels & Markers on Chart (strictly controlled by Paper Trading toggle) */}
      {isHistoricalTradeLevelsVisible &&
        activeHistory.slice(-8).map((tr) => {
          if (dismissedHistoryIds.has(tr.id)) return null;
          const y = controller.priceToCoordinate(tr.exitPrice);
          if (y === null || !Number.isFinite(y) || y < -20 || y > plotH + 20) return null;
          const timeSec = Math.floor((tr.exitTimeMs || tr.entryTimeMs || Date.now()) / 1000);
          const x = controller.timeToCoordinate(timeSec);
          if (x === null || !Number.isFinite(x) || x < -30 || x > plotW + 30) return null;
          const isBuy = tr.side === 'BUY';
          const levelColor = isBuy ? 'rgba(34, 197, 94, 0.72)' : 'rgba(242, 54, 69, 0.72)';
          return (
            <React.Fragment key={`chart-exec-${tr.id}`}>
              <div
                data-testid={`chart-exec-level-${tr.id}`}
                style={{
                  position: 'absolute',
                  top: `${y}px`,
                  left: 0,
                  width: `${plotW}px`,
                  height: '1px',
                  borderTop: `1px dashed ${levelColor}`,
                  pointerEvents: 'none',
                  zIndex: 4,
                }}
              />
              <div
                data-testid={`chart-exec-marker-${tr.id}`}
                title={`Executed ${tr.side} ${tr.qty} ${tr.symbol} @ ${formatPrice(tr.exitPrice)} (P&L: ${(Number.isFinite(tr.realizedPnl) ? tr.realizedPnl : 0) >= 0 ? '+' : ''}$${(Number.isFinite(tr.realizedPnl) ? tr.realizedPnl : 0).toFixed(2)})`}
                style={{
                  position: 'absolute',
                  top: `${y - 9}px`,
                  left: `${x - 22}px`,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  background: isBuy ? 'rgba(34, 197, 94, 0.92)' : 'rgba(242, 54, 69, 0.92)',
                  color: '#ffffff',
                  borderRadius: '3px',
                  padding: '1px 5px',
                  fontSize: '9.5px',
                  fontWeight: 600,
                  boxShadow: '0 1px 4px rgba(0,0,0,0.3)',
                  pointerEvents: 'auto',
                  userSelect: 'none',
                  zIndex: 5,
                }}
              >
                <span>{isBuy ? '▲' : '▼'} {tr.side} {tr.qty}</span>
                <button
                  type="button"
                  title="Dismiss trade marker"
                  onClick={(e) => {
                    e.stopPropagation();
                    setDismissedHistoryIds((prev) => {
                      const next = new Set(prev).add(tr.id);
                      try {
                        if (typeof window !== 'undefined' && window.localStorage) {
                          window.localStorage.setItem(
                            'insiderview_dismissed_exec_markers',
                            JSON.stringify(Array.from(next).slice(-200)),
                          );
                        }
                      } catch {}
                      return next;
                    });
                  }}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'rgba(255, 255, 255, 0.8)',
                    cursor: 'pointer',
                    padding: 0,
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  <X size={10} />
                </button>
              </div>
            </React.Fragment>
          );
        })}
    </div>
  );
};
