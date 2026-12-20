import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, MoveVertical, ShieldAlert, Target, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { toV2CanonicalInstrumentId, v2Bridge } from '../../services/v2-bridge';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { getBrokerSpecification, calculatePnL } from '../../services/trading/ExchangeSpecEngine';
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
  const placeChartRoutedOrder = useAppStore((s) => s.placeChartRoutedOrder);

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

  const [draggingHandle, setDraggingHandle] = useState<
    'box' | 'entry' | 'stopLoss' | 'takeProfit' | 'resizeRight' | 'hud' | null
  >(null);
  const [, setViewportSyncTick] = useState(0);
  const lastViewportSigRef = useRef<string>('');
  const [boxOffsetX, setBoxOffsetX] = useState<number | null>(null);
  const [boxWidthOverride, setBoxWidthOverride] = useState<number | null>(null);
  const [hudPos, setHudPos] = useState<{ left: number; top: number } | null>(null);
  const [qtyText, setQtyText] = useState<string>('');
  const dragOriginRef = useRef<{
    startClientX: number;
    startClientY: number;
    startLeft: number;
    startWidth: number;
    startEntryPrice: number;
    startTpPrice: number;
    startSlPrice: number;
    startPriceAtCursor: number | null;
    startHudLeft: number;
    startHudTop: number;
  } | null>(null);
  const hudRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Reset custom box/hud position/width when symbol changes or tool is reopened
  useEffect(() => {
    if (!isVisualOrderActive) {
      setBoxOffsetX(null);
      setBoxWidthOverride(null);
      setHudPos(null);
    }
  }, [isVisualOrderActive, selectedSymbol]);

  // Keep qtyText synced when draftVisualOrder is initialized or changed externally
  useEffect(() => {
    if (draftVisualOrder && Number.isFinite(draftVisualOrder.qty)) {
      setQtyText((prev) => {
        const parsedPrev = parseFloat(prev);
        if (Number.isFinite(parsedPrev) && parsedPrev === draftVisualOrder.qty && prev !== '') {
          return prev;
        }
        return String(draftVisualOrder.qty);
      });
    }
  }, [draftVisualOrder?.qty]);

  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const paperBrokerProfile = useAppStore((s) => s.paperBrokerProfile);
  const inst = instruments.find((i) => i.id === selectedInstrumentId || i.symbol === selectedSymbol);
  const activeBroker =
    connectedTradingAccount === 'FYERS' ||
    connectedTradingAccount === 'COINDCX' ||
    connectedTradingAccount === 'EXNESS'
      ? connectedTradingAccount
      : connectedTradingAccount === 'PAPER'
        ? paperBrokerProfile
        : null;
  const spec = getBrokerSpecification(activeBroker, inst, selectedSymbol);

  const controller = controllerRef.current;

  // Re-project entry/SL/TP visual handles on scale mode changes (Log / % / Auto) & chart zoom/pan.
  useEffect(() => {
    const activeCtrl = controllerRef.current;
    if (!isVisualOrderActive || !activeCtrl) return;
    const syncOverlay = () => {
      const nextSig =
        typeof activeCtrl.getViewportSyncSignature === 'function'
          ? activeCtrl.getViewportSyncSignature()
          : `${Date.now()}`;
      if (nextSig && nextSig === lastViewportSigRef.current) return;
      lastViewportSigRef.current = nextSig;
      setViewportSyncTick((t) => (t + 1) % 1_000_000);
    };
    const unsubRange =
      typeof activeCtrl.subscribeVisibleRangeChange === 'function'
        ? activeCtrl.subscribeVisibleRangeChange(syncOverlay)
        : () => {};
    const unsubAfterPaint =
      typeof activeCtrl.subscribeAfterPaint === 'function'
        ? activeCtrl.subscribeAfterPaint(syncOverlay)
        : () => {};
    return () => {
      unsubRange();
      unsubAfterPaint();
    };
  }, [isVisualOrderActive, controller, controllerRef]);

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

  // Compute Long/Short Position-sized box bounds (compact, anchored near latest candle)
  const defaultBoxWidth = Math.min(240, Math.max(170, Math.round(plotBounds.width * 0.22)));
  const boxWidth = Math.min(
    Math.max(140, boxWidthOverride ?? defaultBoxWidth),
    Math.max(140, plotBounds.width - 24),
  );
  const lastCandleTimeSec =
    candles.length > 0 ? Math.floor(candles[candles.length - 1].openTimeMs / 1000) : null;
  const lastCandleX =
    controller && lastCandleTimeSec !== null ? controller.timeToCoordinate(lastCandleTimeSec) : null;
  const defaultBoxLeft =
    lastCandleX !== null && Number.isFinite(lastCandleX)
      ? Math.max(12, Math.min(plotBounds.width - boxWidth - 12, Math.round(lastCandleX - 24)))
      : Math.max(12, Math.round(plotBounds.width * 0.52));
  const boxLeft = Math.max(
    8,
    Math.min(Math.max(8, plotBounds.width - boxWidth - 8), boxOffsetX ?? defaultBoxLeft),
  );

  // Pointer drag event handlers
  const handlePointerDown = (
    handle: 'box' | 'entry' | 'stopLoss' | 'takeProfit' | 'resizeRight' | 'hud',
    e: React.PointerEvent,
  ) => {
    e.stopPropagation();
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    const startPriceAtCursor =
      controller && rect ? controller.coordinateToPrice(e.clientY - rect.top) : null;
    const hudEl = hudRef.current;
    const hudLeftNow =
      hudPos?.left ??
      (hudEl && rect ? hudEl.getBoundingClientRect().left - rect.left : Math.max(12, plotBounds.width - 280));
    const hudTopNow =
      hudPos?.top ??
      (hudEl && rect ? hudEl.getBoundingClientRect().top - rect.top : 20);

    dragOriginRef.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      startLeft: boxLeft,
      startWidth: boxWidth,
      startEntryPrice: draftVisualOrder?.entryPrice ?? 0,
      startTpPrice: draftVisualOrder?.takeProfit ?? 0,
      startSlPrice: draftVisualOrder?.stopLoss ?? 0,
      startPriceAtCursor,
      startHudLeft: hudLeftNow,
      startHudTop: hudTopNow,
    };
    setDraggingHandle(handle);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!draggingHandle || !controller || !draftVisualOrder) return;
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;

      if (draggingHandle === 'hud') {
        const origin = dragOriginRef.current;
        if (origin) {
          const dx = e.clientX - origin.startClientX;
          const dy = e.clientY - origin.startClientY;
          const hudW = hudRef.current?.offsetWidth ?? 264;
          const hudH = hudRef.current?.offsetHeight ?? 240;
          const maxLeft = Math.max(8, plotBounds.width - hudW - 8);
          const maxTop = Math.max(8, plotBounds.height - hudH - 8);
          setHudPos({
            left: Math.max(8, Math.min(maxLeft, Math.round(origin.startHudLeft + dx))),
            top: Math.max(8, Math.min(maxTop, Math.round(origin.startHudTop + dy))),
          });
        }
        return;
      }

      if (draggingHandle === 'resizeRight') {
        const origin = dragOriginRef.current;
        if (origin) {
          const dx = e.clientX - origin.startClientX;
          const maxW = Math.max(140, plotBounds.width - origin.startLeft - 8);
          setBoxWidthOverride(Math.max(140, Math.min(maxW, Math.round(origin.startWidth + dx))));
        }
        return;
      }

      const relativeY = e.clientY - rect.top;
      const newPrice = controller.coordinateToPrice(relativeY);
      if (newPrice === null || !Number.isFinite(newPrice) || newPrice <= 0) return;

      // Precision rounding
      const precision = spec.pipSize < 0.01 ? 4 : spec.pipSize < 1 ? 2 : 1;
      const rounded = Number(newPrice.toFixed(precision));

      if (draggingHandle === 'box') {
        const origin = dragOriginRef.current;
        if (!origin) return;
        const dx = e.clientX - origin.startClientX;
        const maxLeft = Math.max(8, plotBounds.width - origin.startWidth - 8);
        setBoxOffsetX(Math.max(8, Math.min(maxLeft, Math.round(origin.startLeft + dx))));

        const priceDelta =
          origin.startPriceAtCursor !== null && Number.isFinite(origin.startPriceAtCursor)
            ? newPrice - origin.startPriceAtCursor
            : 0;
        const nextEntry = Number((origin.startEntryPrice + priceDelta).toFixed(precision));
        const nextTp = Number((origin.startTpPrice + priceDelta).toFixed(precision));
        const nextSl = Number((origin.startSlPrice + priceDelta).toFixed(precision));
        if (nextEntry > 0 && nextTp > 0 && nextSl > 0) {
          setDraftVisualOrder({
            ...draftVisualOrder,
            entryPrice: nextEntry,
            takeProfit: nextTp,
            stopLoss: nextSl,
          });
        }
        return;
      }

      if (draggingHandle === 'entry') {
        const origin = dragOriginRef.current;
        if (origin) {
          const dx = e.clientX - origin.startClientX;
          if (Math.abs(dx) > 2) {
            const maxLeft = Math.max(8, plotBounds.width - origin.startWidth - 8);
            setBoxOffsetX(Math.max(8, Math.min(maxLeft, Math.round(origin.startLeft + dx))));
          }
        }
        const diff = rounded - draftVisualOrder.entryPrice;
        // Shift SL and TP together when dragging entry
        setDraftVisualOrder({
          ...draftVisualOrder,
          entryPrice: rounded,
          takeProfit: Number((draftVisualOrder.takeProfit + diff).toFixed(precision)),
          stopLoss: Number((draftVisualOrder.stopLoss + diff).toFixed(precision)),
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
    [draggingHandle, controller, draftVisualOrder, spec, plotBounds.width, plotBounds.height, setDraftVisualOrder]
  );

  const handlePointerUp = (e: React.PointerEvent) => {
    if (draggingHandle) {
      setDraggingHandle(null);
      dragOriginRef.current = null;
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

  // Calculations (broker-matched contract multiplier, live FX conversion, & real brokerage/STT/GST)
  const isBuy = side === 'BUY';
  const liveSnapshots = useAppStore.getState().tickerSnapshots;
  const specSymbol = inst?.id || selectedInstrumentId || selectedSymbol;
  const profitPnL = calculatePnL(entryPrice, takeProfit, side, qty, spec, specSymbol, liveSnapshots);
  const lossPnL = calculatePnL(entryPrice, stopLoss, side, qty, spec, specSymbol, liveSnapshots);

  const riskAmount = Math.abs(lossPnL.netPnl);
  const rewardAmount = Math.abs(profitPnL.netPnl);
  const riskRewardRatio = riskAmount > 0 ? (rewardAmount / riskAmount).toFixed(2) : '∞';

  const formatPrice = (p: number | undefined | null) => {
    if (typeof p !== 'number' || !Number.isFinite(p)) return '--';
    return p >= 1000 ? p.toFixed(2) : p >= 1 ? p.toFixed(spec.pipSize < 0.01 ? 4 : 2) : p.toFixed(5);
  };

  const handleExecute = () => {
    if (v2Bridge.isActive() && v2Bridge.client) {
      void v2Bridge.client.tradingStore
        .submitFromUi({
          instrumentId: toV2CanonicalInstrumentId(
            inst?.id || selectedInstrumentId || selectedSymbol,
            inst?.dataProvider,
          ),
          side,
          orderType: 'LIMIT',
          lotSize: qty,
          contractSize: spec.contractMultiplier || undefined,
          entryReferencePrice: entryPrice,
          requestedPrice: entryPrice,
          stopLossPrice: stopLoss,
          takeProfitPrice: takeProfit,
          pipSize: spec.pipSize,
        })
        .catch(() => {});
      toggleVisualOrder();
      return;
    }
    placeChartRoutedOrder({
      side,
      type: 'LIMIT',
      price: entryPrice,
      qty,
      stopLoss,
      takeProfit,
      symbol: selectedSymbol,
      instrumentId: inst?.id || selectedInstrumentId || selectedSymbol,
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
      {/* 1. Shaded Profit Zone (Compact Draggable Long/Short Position Box) */}
      {tpY !== null && entryY !== null && (
        <div
          data-testid="visual-order-profit-zone"
          onPointerDown={(e) => handlePointerDown('box', e)}
          title="Drag box anywhere on chart to move Order"
          style={{
            position: 'absolute',
            top: `${topProfitY}px`,
            left: `${boxLeft}px`,
            width: `${boxWidth}px`,
            height: `${heightProfit}px`,
            backgroundColor: 'rgba(34, 197, 94, 0.14)',
            borderLeft: '1px solid rgba(34, 197, 94, 0.45)',
            borderRight: '1px solid rgba(34, 197, 94, 0.45)',
            borderTop: isBuy ? '1px solid #22c55e' : 'none',
            borderBottom: !isBuy ? '1px solid #22c55e' : 'none',
            pointerEvents: 'auto',
            cursor: draggingHandle === 'box' ? 'grabbing' : 'grab',
          }}
        />
      )}

      {/* 2. Shaded Loss Zone (Compact Draggable Long/Short Position Box) */}
      {slY !== null && entryY !== null && (
        <div
          data-testid="visual-order-loss-zone"
          onPointerDown={(e) => handlePointerDown('box', e)}
          title="Drag box anywhere on chart to move Order"
          style={{
            position: 'absolute',
            top: `${topLossY}px`,
            left: `${boxLeft}px`,
            width: `${boxWidth}px`,
            height: `${heightLoss}px`,
            backgroundColor: 'rgba(239, 68, 68, 0.14)',
            borderLeft: '1px solid rgba(239, 68, 68, 0.45)',
            borderRight: '1px solid rgba(239, 68, 68, 0.45)',
            borderTop: !isBuy ? '1px solid #ef4444' : 'none',
            borderBottom: isBuy ? '1px solid #ef4444' : 'none',
            pointerEvents: 'auto',
            cursor: draggingHandle === 'box' ? 'grabbing' : 'grab',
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
            left: `${boxLeft}px`,
            width: `${boxWidth}px`,
            height: '2px',
            backgroundColor: '#22c55e',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-start',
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
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              backgroundColor: '#22c55e',
              color: '#ffffff',
              padding: '2px 7px',
              borderRadius: '4px',
              fontSize: '10.5px',
              fontWeight: 600,
              boxShadow: '0 2px 8px rgba(0,0,0,0.4)',
              whiteSpace: 'nowrap',
            }}
          >
            <Target size={11} />
            <span>TP: {formatPrice(takeProfit)}</span>
            <span style={{ opacity: 0.9, fontSize: '10px' }}>
              (+{spec.currencySymbol}{Math.abs(profitPnL.netPnl).toFixed(2)})
            </span>
            <MoveVertical size={10} style={{ marginLeft: 1 }} />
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
            left: `${boxLeft}px`,
            width: `${boxWidth}px`,
            height: '2px',
            backgroundColor: '#2962ff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          {/* Draggable Entry Anchor Handle (moves vertically & horizontally) */}
          <div
            data-testid="drag-handle-entry"
            onPointerDown={(e) => handlePointerDown('entry', e)}
            title="Drag to adjust Entry Level or reposition box"
            style={{
              pointerEvents: 'auto',
              cursor: 'move',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              backgroundColor: '#2962ff',
              color: '#ffffff',
              padding: '2px 7px',
              borderRadius: '4px',
              fontSize: '10.5px',
              fontWeight: 600,
              boxShadow: '0 2px 8px rgba(0,0,0,0.4)',
              whiteSpace: 'nowrap',
            }}
          >
            <span>ENTRY: {formatPrice(entryPrice)}</span>
            <MoveVertical size={10} style={{ marginLeft: 1 }} />
          </div>

          {/* Right-edge horizontal resize anchor (Long/Short Position style) */}
          <div
            data-testid="resize-handle-visual-order"
            onPointerDown={(e) => handlePointerDown('resizeRight', e)}
            title="Drag horizontally to resize box width"
            style={{
              pointerEvents: 'auto',
              cursor: 'ew-resize',
              width: '10px',
              height: '10px',
              borderRadius: '50%',
              backgroundColor: '#ffffff',
              border: '2px solid #2962ff',
              marginRight: '-5px',
              boxShadow: '0 1px 4px rgba(0,0,0,0.45)',
              flexShrink: 0,
            }}
          />
        </div>
      )}

      {/* 5. STOP LOSS LINE */}
      {slY !== null && (
        <div
          data-testid="visual-order-sl-line"
          style={{
            position: 'absolute',
            top: `${slY}px`,
            left: `${boxLeft}px`,
            width: `${boxWidth}px`,
            height: '2px',
            backgroundColor: '#ef4444',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-start',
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
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              backgroundColor: '#ef4444',
              color: '#ffffff',
              padding: '2px 7px',
              borderRadius: '4px',
              fontSize: '10.5px',
              fontWeight: 600,
              boxShadow: '0 2px 8px rgba(0,0,0,0.4)',
              whiteSpace: 'nowrap',
            }}
          >
            <ShieldAlert size={11} />
            <span>SL: {formatPrice(stopLoss)}</span>
            <span style={{ opacity: 0.9, fontSize: '10px' }}>
              (-{spec.currencySymbol}{Math.abs(lossPnL.netPnl).toFixed(2)})
            </span>
            <MoveVertical size={10} style={{ marginLeft: 1 }} />
          </div>
        </div>
      )}

      {/* 6. FLOATING HUD BADGE (Draggable, Real-Time Risk/Reward & 1-Click Execution) */}
      <div
        ref={hudRef}
        data-testid="visual-order-hud-badge"
        style={{
          position: 'absolute',
          ...(hudPos ? { left: `${hudPos.left}px`, top: `${hudPos.top}px` } : { top: '20px', right: '20px' }),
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
        {/* Header: Draggable bar + Side Toggle & Close */}
        <div
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest('button')) return;
            handlePointerDown('hud', e);
          }}
          title="Drag header to move order box"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            cursor: draggingHandle === 'hud' ? 'grabbing' : 'grab',
          }}
        >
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
          <span style={{ fontWeight: 600 }}>
            {spec.exchangeType === 'DERIBIT_FUTURES' && inst?.dataProvider?.toUpperCase().startsWith('BINANCE')
              ? 'BINANCE_FUTURES'
              : spec.exchangeType}{' '}
            ({spec.currency})
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span>Quantity ({spec.unitLabel}):</span>
            <input
              type="text"
              inputMode="decimal"
              data-testid="visual-order-qty-input"
              value={qtyText}
              onChange={(e) => {
                const raw = e.target.value.replace(/[^0-9.]/g, '');
                if ((raw.match(/\./g) || []).length > 1) return;
                setQtyText(raw);
                const parsed = parseFloat(raw);
                if (Number.isFinite(parsed) && parsed > 0) {
                  setDraftVisualOrder({ ...draftVisualOrder, qty: parsed });
                }
              }}
              onBlur={() => {
                const parsed = parseFloat(qtyText);
                const clamped =
                  Number.isFinite(parsed) && parsed >= spec.minStep
                    ? parsed
                    : spec.defaultQty || spec.minStep;
                setQtyText(String(clamped));
                setDraftVisualOrder({ ...draftVisualOrder, qty: clamped });
              }}
              style={{
                width: '86px',
                backgroundColor: isDark ? '#0f131c' : '#f1f5f9',
                border: `1px solid ${isDark ? '#334155' : '#cbd5e1'}`,
                borderRadius: '4px',
                color: isDark ? '#ffffff' : '#0f172a',
                padding: '3px 6px',
                fontSize: '11px',
                fontWeight: 600,
                textAlign: 'right',
              }}
            />
          </div>
          {spec.lotPresets.length > 0 && (
            <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {spec.lotPresets.slice(0, 6).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setQtyText(String(preset));
                    setDraftVisualOrder({ ...draftVisualOrder, qty: preset });
                  }}
                  style={{
                    padding: '2px 6px',
                    borderRadius: '4px',
                    fontSize: '10px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: `1px solid ${qty === preset ? '#2962ff' : isDark ? '#334155' : '#cbd5e1'}`,
                    backgroundColor: qty === preset ? '#2962ff' : isDark ? '#0f131c' : '#f1f5f9',
                    color: qty === preset ? '#ffffff' : isDark ? '#cbd5e1' : '#334155',
                  }}
                >
                  {preset}
                </button>
              ))}
            </div>
          )}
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
