import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, MoveVertical, ShieldAlert, Target, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { getExchangeSpecification, calculatePnL } from '../../services/trading/ExchangeSpecEngine';
import type { DraftVisualOrder } from '../../types/market';

interface ChartVisualOrderOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
}

export const ChartVisualOrderOverlay: React.FC<ChartVisualOrderOverlayProps> = ({
  controllerRef,
  plotBounds,
}) => {
  const isVisualOrderActive = useAppStore((s) => s.isVisualOrderActive);
  const draftVisualOrder = useAppStore((s) => s.draftVisualOrder);
  const setDraftVisualOrder = useAppStore((s) => s.setDraftVisualOrder);
  const toggleVisualOrder = useAppStore((s) => s.toggleVisualOrder);
  const placePaperOrder = useAppStore((s) => s.placePaperOrder);

  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const instruments = useAppStore((s) => s.instruments);
  const candles = useAppStore((s) => s.candles);
  const activeSnapPrice = useAppStore((s) => {
    if (!s.isVisualOrderActive || s.draftVisualOrder) return undefined;
    const key = s.selectedInstrumentId || s.selectedSymbol;
    return s.tickerSnapshots[key]?.lastPrice;
  });
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';

  const [draggingHandle, setDraggingHandle] = useState<'entry' | 'stopLoss' | 'takeProfit' | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const inst = instruments.find((i) => i.id === selectedInstrumentId || i.symbol === selectedSymbol);
  const spec = getExchangeSpecification(inst, selectedSymbol);

  const controller = controllerRef.current;

  // Initialize draft order if active but null
  useEffect(() => {
    if (isVisualOrderActive && !draftVisualOrder) {
      const lastCandle = candles.length > 0 ? candles[candles.length - 1] : null;
      const basePrice = activeSnapPrice ?? lastCandle?.close ?? 50000;
      const defaultSpread = basePrice * 0.015; // 1.5% default target / risk

      const initialDraft: DraftVisualOrder = {
        side: 'BUY',
        entryPrice: basePrice,
        takeProfit: basePrice + defaultSpread,
        stopLoss: basePrice - defaultSpread * 0.5,
        qty: spec.defaultQty,
      };
      setDraftVisualOrder(initialDraft);
    }
  }, [isVisualOrderActive, draftVisualOrder, activeSnapPrice, candles, spec, setDraftVisualOrder]);

  // Pointer drag event handlers
  const handlePointerDown = (handle: 'entry' | 'stopLoss' | 'takeProfit', e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setDraggingHandle(handle);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!draggingHandle || !controller || !draftVisualOrder) return;
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;

      const relativeY = e.clientY - rect.top;
      const newPrice = controller.coordinateToPrice(relativeY);
      if (newPrice === null || !Number.isFinite(newPrice) || newPrice <= 0) return;

      // Precision rounding
      const precision = spec.pipSize < 0.01 ? 4 : spec.pipSize < 1 ? 2 : 1;
      const rounded = Number(newPrice.toFixed(precision));

      if (draggingHandle === 'entry') {
        const diff = rounded - draftVisualOrder.entryPrice;
        // Shift SL and TP together when dragging entry
        setDraftVisualOrder({
          ...draftVisualOrder,
          entryPrice: rounded,
          takeProfit: draftVisualOrder.takeProfit + diff,
          stopLoss: draftVisualOrder.stopLoss + diff,
        });
      } else if (draggingHandle === 'takeProfit') {
        setDraftVisualOrder({
          ...draftVisualOrder,
          takeProfit: rounded,
        });
      } else if (draggingHandle === 'stopLoss') {
        setDraftVisualOrder({
          ...draftVisualOrder,
          stopLoss: rounded,
        });
      }
    },
    [draggingHandle, controller, draftVisualOrder, spec, setDraftVisualOrder]
  );

  const handlePointerUp = (e: React.PointerEvent) => {
    if (draggingHandle) {
      setDraggingHandle(null);
      try {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // Safe ignore
      }
    }
  };

  if (!isVisualOrderActive || !draftVisualOrder || !controller || plotBounds.width <= 0 || plotBounds.height <= 0) {
    return null;
  }

  const { entryPrice, stopLoss, takeProfit, side, qty } = draftVisualOrder;

  // Coordinate projections
  const entryY = controller.priceToCoordinate(entryPrice);
  const tpY = controller.priceToCoordinate(takeProfit);
  const slY = controller.priceToCoordinate(stopLoss);

  // Calculations
  const isBuy = side === 'BUY';
  const profitPnL = calculatePnL(entryPrice, takeProfit, side, qty, spec);
  const lossPnL = calculatePnL(entryPrice, stopLoss, side, qty, spec);

  const riskAmount = Math.abs(lossPnL.netPnl);
  const rewardAmount = Math.abs(profitPnL.netPnl);
  const riskRewardRatio = riskAmount > 0 ? (rewardAmount / riskAmount).toFixed(2) : '∞';

  const formatPrice = (p: number) => {
    return p >= 1000 ? p.toFixed(2) : p >= 1 ? p.toFixed(spec.pipSize < 0.01 ? 4 : 2) : p.toFixed(5);
  };

  const handleExecute = () => {
    placePaperOrder({
      side,
      type: 'LIMIT',
      price: entryPrice,
      qty,
      stopLoss,
      takeProfit,
    });
    toggleVisualOrder();
  };

  const handleToggleSide = () => {
    const newSide = isBuy ? 'SELL' : 'BUY';
    // Flip SL and TP relative to entry
    const tpDiff = Math.abs(takeProfit - entryPrice);
    const slDiff = Math.abs(stopLoss - entryPrice);
    setDraftVisualOrder({
      ...draftVisualOrder,
      side: newSide,
      takeProfit: newSide === 'BUY' ? entryPrice + tpDiff : entryPrice - tpDiff,
      stopLoss: newSide === 'BUY' ? entryPrice - slDiff : entryPrice + slDiff,
    });
  };

  // Safe clamping for shaded zone boxes
  const topProfitY = tpY !== null && entryY !== null ? Math.min(tpY, entryY) : 0;
  const heightProfit = tpY !== null && entryY !== null ? Math.abs(tpY - entryY) : 0;
  const topLossY = slY !== null && entryY !== null ? Math.min(slY, entryY) : 0;
  const heightLoss = slY !== null && entryY !== null ? Math.abs(slY - entryY) : 0;

  return (
    <div
      ref={containerRef}
      className="chart-visual-order-overlay"
      data-testid="chart-visual-order-overlay"
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      style={{
        position: 'absolute',
        left: `${plotBounds.left}px`,
        top: `${plotBounds.top}px`,
        width: `${plotBounds.width}px`,
        height: `${plotBounds.height}px`,
        pointerEvents: draggingHandle ? 'auto' : 'none',
        zIndex: 25,
        overflow: 'hidden',
        userSelect: 'none',
      }}
    >
      {/* 1. Shaded Profit Zone */}
      {tpY !== null && entryY !== null && (
        <div
          data-testid="visual-order-profit-zone"
          style={{
            position: 'absolute',
            top: `${topProfitY}px`,
            left: 0,
            width: '100%',
            height: `${heightProfit}px`,
            backgroundColor: 'rgba(34, 197, 94, 0.08)',
            borderTop: isBuy ? '1px dashed #22c55e' : 'none',
            borderBottom: !isBuy ? '1px dashed #22c55e' : 'none',
            pointerEvents: 'none',
          }}
        />
      )}

      {/* 2. Shaded Loss Zone */}
      {slY !== null && entryY !== null && (
        <div
          data-testid="visual-order-loss-zone"
          style={{
            position: 'absolute',
            top: `${topLossY}px`,
            left: 0,
            width: '100%',
            height: `${heightLoss}px`,
            backgroundColor: 'rgba(239, 68, 68, 0.08)',
            borderTop: !isBuy ? '1px dashed #ef4444' : 'none',
            borderBottom: isBuy ? '1px dashed #ef4444' : 'none',
            pointerEvents: 'none',
          }}
        />
      )}

      {/* 3. TAKE PROFIT LINE */}
      {tpY !== null && (
        <div
          data-testid="visual-order-tp-line"
          style={{
            position: 'absolute',
            top: `${tpY}px`,
            left: 0,
            width: '100%',
            height: '2px',
            backgroundColor: '#22c55e',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingRight: '12px',
          }}
        >
          {/* Draggable Anchor Handle */}
          <div
            data-testid="drag-handle-tp"
            onPointerDown={(e) => handlePointerDown('takeProfit', e)}
            title="Drag to change Take Profit"
            style={{
              pointerEvents: 'auto',
              cursor: 'ns-resize',
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              backgroundColor: '#22c55e',
              color: '#ffffff',
              padding: '2px 8px',
              borderRadius: '4px',
              fontSize: '11px',
              fontWeight: 600,
              boxShadow: '0 2px 8px rgba(0,0,0,0.4)',
              marginLeft: '20px',
            }}
          >
            <Target size={12} />
            <span>TP: {formatPrice(takeProfit)}</span>
            <span style={{ opacity: 0.85, fontSize: '10px' }}>
              (+{spec.currencySymbol}{Math.abs(profitPnL.netPnl).toFixed(2)})
            </span>
            <MoveVertical size={11} style={{ marginLeft: 2 }} />
          </div>
        </div>
      )}

      {/* 4. ENTRY LINE */}
      {entryY !== null && (
        <div
          data-testid="visual-order-entry-line"
          style={{
            position: 'absolute',
            top: `${entryY}px`,
            left: 0,
            width: '100%',
            height: '2px',
            backgroundColor: '#2962ff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingRight: '12px',
          }}
        >
          {/* Draggable Entry Anchor Handle */}
          <div
            data-testid="drag-handle-entry"
            onPointerDown={(e) => handlePointerDown('entry', e)}
            title="Drag to adjust Entry Level"
            style={{
              pointerEvents: 'auto',
              cursor: 'ns-resize',
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              backgroundColor: '#2962ff',
              color: '#ffffff',
              padding: '2px 8px',
              borderRadius: '4px',
              fontSize: '11px',
              fontWeight: 600,
              boxShadow: '0 2px 8px rgba(0,0,0,0.4)',
              marginLeft: '20px',
            }}
          >
            <span>ENTRY: {formatPrice(entryPrice)}</span>
            <MoveVertical size={11} style={{ marginLeft: 2 }} />
          </div>
        </div>
      )}

      {/* 5. STOP LOSS LINE */}
      {slY !== null && (
        <div
          data-testid="visual-order-sl-line"
          style={{
            position: 'absolute',
            top: `${slY}px`,
            left: 0,
            width: '100%',
            height: '2px',
            backgroundColor: '#ef4444',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingRight: '12px',
          }}
        >
          {/* Draggable SL Anchor Handle */}
          <div
            data-testid="drag-handle-sl"
            onPointerDown={(e) => handlePointerDown('stopLoss', e)}
            title="Drag to change Stop Loss"
            style={{
              pointerEvents: 'auto',
              cursor: 'ns-resize',
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              backgroundColor: '#ef4444',
              color: '#ffffff',
              padding: '2px 8px',
              borderRadius: '4px',
              fontSize: '11px',
              fontWeight: 600,
              boxShadow: '0 2px 8px rgba(0,0,0,0.4)',
              marginLeft: '20px',
            }}
          >
            <ShieldAlert size={12} />
            <span>SL: {formatPrice(stopLoss)}</span>
            <span style={{ opacity: 0.85, fontSize: '10px' }}>
              (-{spec.currencySymbol}{Math.abs(lossPnL.netPnl).toFixed(2)})
            </span>
            <MoveVertical size={11} style={{ marginLeft: 2 }} />
          </div>
        </div>
      )}

      {/* 6. FLOATING HUD BADGE (Real-Time Risk/Reward & 1-Click Execution) */}
      <div
        data-testid="visual-order-hud-badge"
        style={{
          position: 'absolute',
          top: '20px',
          right: '20px',
          pointerEvents: 'auto',
          backgroundColor: isDark ? '#1a1e29' : '#ffffff',
          border: `1px solid ${isDark ? '#2e3546' : '#cbd5e1'}`,
          borderRadius: '8px',
          boxShadow: isDark ? '0 8px 30px rgba(0,0,0,0.7)' : '0 4px 20px rgba(0,0,0,0.15)',
          padding: '12px',
          minWidth: '260px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          fontSize: '11.5px',
          color: isDark ? '#e2e8f0' : '#1e293b',
          zIndex: 30,
        }}
      >
        {/* Header: Side Toggle & Close */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <button
            type="button"
            data-testid="visual-order-side-toggle"
            onClick={handleToggleSide}
            style={{
              backgroundColor: isBuy ? '#22c55e' : '#ef4444',
              color: '#ffffff',
              border: 'none',
              borderRadius: '4px',
              padding: '3px 8px',
              fontSize: '11px',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            {isBuy ? 'BUY / LONG' : 'SELL / SHORT'} (Click to switch)
          </button>

          <button
            type="button"
            data-testid="visual-order-close-btn"
            onClick={toggleVisualOrder}
            title="Dismiss Visual Order Tool"
            style={{
              background: 'transparent',
              border: 'none',
              color: isDark ? '#94a3b8' : '#64748b',
              cursor: 'pointer',
              padding: 2,
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Market & Units Details */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', opacity: 0.85 }}>
          <span>Exchange / Spec:</span>
          <span style={{ fontWeight: 600 }}>{spec.exchangeType} ({spec.currency})</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span>Quantity ({spec.unitLabel}):</span>
          <input
            type="number"
            value={qty}
            step={spec.minStep}
            min={spec.minStep}
            onChange={(e) => {
              const val = Math.max(spec.minStep, parseFloat(e.target.value) || spec.minStep);
              setDraftVisualOrder({ ...draftVisualOrder, qty: val });
            }}
            style={{
              width: '80px',
              backgroundColor: isDark ? '#0f131c' : '#f1f5f9',
              border: `1px solid ${isDark ? '#334155' : '#cbd5e1'}`,
              borderRadius: '4px',
              color: isDark ? '#ffffff' : '#0f172a',
              padding: '2px 6px',
              fontSize: '11px',
              fontWeight: 600,
              textAlign: 'right',
            }}
          />
        </div>

        <div style={{ borderTop: `1px solid ${isDark ? '#2e3546' : '#e2e8f0'}`, margin: '2px 0' }} />

        {/* Live Risk vs Reward Metrics */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: '#22c55e', fontWeight: 600 }}>
            <span>Target Profit:</span>
            <span>+{spec.currencySymbol}{Math.abs(profitPnL.netPnl).toFixed(2)} ({profitPnL.pnlPercent.toFixed(1)}%)</span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', color: '#ef4444', fontWeight: 600 }}>
            <span>Risk / Stop Loss:</span>
            <span>-{spec.currencySymbol}{Math.abs(lossPnL.netPnl).toFixed(2)} ({lossPnL.pnlPercent.toFixed(1)}%)</span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
            <span>Risk : Reward Ratio:</span>
            <span style={{ color: '#2962ff' }}>1 : {riskRewardRatio}</span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', opacity: 0.75, fontSize: '10.5px' }}>
            <span>Est. Brokerage / Tax:</span>
            <span>{spec.currencySymbol}{profitPnL.estimatedFees.toFixed(2)}</span>
          </div>
        </div>

        {/* 1-Click Order Placement Button */}
        <button
          type="button"
          data-testid="visual-order-place-btn"
          onClick={handleExecute}
          style={{
            backgroundColor: isBuy ? '#2962ff' : '#f23645',
            color: '#ffffff',
            border: 'none',
            borderRadius: '6px',
            padding: '8px 12px',
            fontWeight: 600,
            fontSize: '12px',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '6px',
            marginTop: '4px',
            boxShadow: '0 4px 12px rgba(41, 98, 255, 0.3)',
            transition: 'opacity 0.15s ease',
          }}
        >
          <Check size={14} strokeWidth={3} />
          <span>Place {isBuy ? 'Buy' : 'Sell'} Order ({qty} {spec.unitLabel})</span>
        </button>
      </div>
    </div>
  );
};
