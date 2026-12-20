import React, { useState } from 'react';
import { X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { doesPaperTradeMatchChart } from '../../services/trading/OptionPricingEngine';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';

interface ChartPaperTradingOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
}

export const ChartPaperTradingOverlay: React.FC<ChartPaperTradingOverlayProps> = ({
  controllerRef,
  plotBounds,
}) => {
  const paperPositions = useAppStore((s) => s.paperPositions);
  const paperOrders = useAppStore((s) => s.paperOrders);
  const paperTradeHistory = useAppStore((s) => s.paperTradeHistory);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const closePaperPosition = useAppStore((s) => s.closePaperPosition);
  const cancelPaperOrder = useAppStore((s) => s.cancelPaperOrder);
  const appTheme = useAppStore((s) => s.appTheme);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const [dismissedHistoryIds, setDismissedHistoryIds] = useState<Set<string>>(new Set());

  const isDark = appTheme === 'dark' || appTheme === 'midnight';

  const controller = controllerRef.current;
  if (!controller || plotBounds.width <= 0 || plotBounds.height <= 0) {
    return null;
  }

  const currentInst = selectedInstrumentId || selectedSymbol;

  // Filter positions and orders strictly for the current instrument (or matching Option Strike contract)
  const activePositions = chartSettings.tradingShowOpenPositions !== false
    ? paperPositions.filter((p) => doesPaperTradeMatchChart(p, selectedSymbol, currentInst))
    : [];

  const activeOrders = chartSettings.tradingShowPendingOrders !== false
    ? paperOrders.filter(
        (o) => o.status === 'OPEN' && doesPaperTradeMatchChart(o, selectedSymbol, currentInst),
      )
    : [];

  const showExecutions = Boolean(
    chartSettings.tradingShowExecutedTrades || chartSettings.tradingShowExecutionMarkers,
  );

  const activeHistory = showExecutions
    ? paperTradeHistory.filter(
        (t) => !dismissedHistoryIds.has(t.id) && doesPaperTradeMatchChart(t, selectedSymbol, currentInst),
      )
    : [];

  if (activePositions.length === 0 && activeOrders.length === 0 && activeHistory.length === 0) {
    return null;
  }

  const w = plotBounds.width;
  const h = plotBounds.height;

  const formatPrice = (p: number | undefined | null) => {
    if (typeof p !== 'number' || !Number.isFinite(p)) return '--';
    return p >= 1000 ? p.toFixed(2) : p >= 1 ? p.toFixed(4) : p.toFixed(6);
  };

  const badgeBg = isDark ? '#1e222d' : '#ffffff';
  const badgeTextColor = isDark ? '#f0f3fa' : '#131722';
  const badgeBorder = isDark ? '#363a45' : '#d1d4dc';
  const badgeShadow = isDark ? '0 2px 8px rgba(0,0,0,0.4)' : '0 2px 6px rgba(0,0,0,0.12)';

  return (
    <div
      className="chart-paper-trading-overlay"
      data-testid="chart-paper-trading-overlay"
      style={{
        position: 'absolute',
        left: `${plotBounds.left}px`,
        top: `${plotBounds.top}px`,
        width: `${w}px`,
        height: `${h}px`,
        pointerEvents: 'none',
        zIndex: 15,
        overflow: 'hidden',
      }}
    >
      {/* 1. Open Positions */}
      {activePositions.map((pos) => {
        const y = controller.priceToCoordinate(pos.entryPrice);
        if (y === null || !Number.isFinite(y) || y < -20 || y > h + 20) return null;

        const isBuy = pos.side === 'BUY';
        const isProfitable = pos.unrealizedPnl >= 0;
        const lineColor = isBuy ? '#2962ff' : '#f23645';

        // Stop Loss Y
        const slY = pos.stopLoss ? controller.priceToCoordinate(pos.stopLoss) : null;
        // Take Profit Y
        const tpY = pos.takeProfit ? controller.priceToCoordinate(pos.takeProfit) : null;

        return (
          <React.Fragment key={pos.id}>
            {/* Position Entry Line */}
            {chartSettings.tradingShowPositionLines !== false && (
              <div
                data-testid={`chart-pos-line-${pos.id}`}
                style={{
                  position: 'absolute',
                  top: `${y}px`,
                  left: 0,
                  width: '100%',
                  height: '1px',
                  borderTop: `1.5px dashed ${lineColor}`,
                  pointerEvents: 'none',
                }}
              />
            )}

            {/* Position Line Pill Badge */}
            <div
              data-testid={`chart-pos-badge-${pos.id}`}
              style={{
                position: 'absolute',
                top: `${y - 12}px`,
                left: '20px',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                background: badgeBg,
                border: `1px solid ${lineColor}`,
                borderRadius: '4px',
                padding: '2px 6px',
                fontSize: '10.5px',
                fontWeight: 600,
                color: badgeTextColor,
                boxShadow: badgeShadow,
                pointerEvents: 'auto',
                userSelect: 'none',
              }}
            >
              <span
                style={{
                  color: '#ffffff',
                  background: lineColor,
                  padding: '1px 4px',
                  borderRadius: '2px',
                  fontSize: '9.5px',
                  fontWeight: 600,
                }}
              >
                {pos.side}
                {chartSettings.tradingShowPositionQty !== false && ` ${pos.qty}`}
              </span>

              {chartSettings.tradingShowAvgEntryPrice !== false && (
                <span>@ {formatPrice(pos.entryPrice)}</span>
              )}

              {chartSettings.tradingShowUnrealizedPnl !== false && (
                <span
                  style={{
                    color: isProfitable ? '#22c55e' : '#f23645',
                    fontWeight: 600,
                  }}
                >
                  {isProfitable ? '+' : ''}
                  {(() => {
                    const uPnl = Number.isFinite(pos.unrealizedPnl) ? pos.unrealizedPnl : 0;
                    const uPct = Number.isFinite(pos.unrealizedPnlPercent) ? pos.unrealizedPnlPercent : 0;
                    const amt =
                      pos.currency === 'INR'
                        ? uPnl >= 0 ? `₹${uPnl.toFixed(2)}` : `-₹${Math.abs(uPnl).toFixed(2)}`
                        : uPnl >= 0 ? `$${uPnl.toFixed(2)}` : `-$${Math.abs(uPnl).toFixed(2)}`;
                    return `${amt} (${uPct.toFixed(2)}%)`;
                  })()}
                </span>
              )}

              <button
                type="button"
                data-testid={`chart-close-pos-btn-${pos.id}`}
                title="Close position at market"
                onClick={() => closePaperPosition(pos.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'rgba(242, 54, 69, 0.2)',
                  border: '1px solid #f23645',
                  color: '#f23645',
                  borderRadius: '3px',
                  width: '16px',
                  height: '16px',
                  padding: 0,
                  cursor: 'pointer',
                  marginLeft: '2px',
                }}
              >
                <X size={10} strokeWidth={2.5} />
              </button>
            </div>

            {/* Stop Loss Line */}
            {chartSettings.tradingShowStopLossLines !== false &&
              slY !== null &&
              Number.isFinite(slY) &&
              slY >= 0 &&
              slY <= h && (
                <>
                  <div
                    style={{
                      position: 'absolute',
                      top: `${slY}px`,
                      left: 0,
                      width: '100%',
                      height: '1px',
                      borderTop: '1px dashed #f23645',
                      pointerEvents: 'none',
                      opacity: 0.85,
                    }}
                  />
                  <div
                    style={{
                      position: 'absolute',
                      top: `${slY - 10}px`,
                      right: '120px',
                      background: '#f23645',
                      color: '#ffffff',
                      padding: '1px 6px',
                      borderRadius: '3px',
                      fontSize: '9.5px',
                      fontWeight: 600,
                      pointerEvents: 'none',
                    }}
                  >
                    SL {formatPrice(pos.stopLoss!)}
                  </div>
                </>
              )}

            {/* Take Profit Line */}
            {chartSettings.tradingShowTakeProfitLines !== false &&
              tpY !== null &&
              Number.isFinite(tpY) &&
              tpY >= 0 &&
              tpY <= h && (
                <>
                  <div
                    style={{
                      position: 'absolute',
                      top: `${tpY}px`,
                      left: 0,
                      width: '100%',
                      height: '1px',
                      borderTop: '1px dashed #22c55e',
                      pointerEvents: 'none',
                      opacity: 0.85,
                    }}
                  />
                  <div
                    style={{
                      position: 'absolute',
                      top: `${tpY - 10}px`,
                      right: '120px',
                      background: '#22c55e',
                      color: '#ffffff',
                      padding: '1px 6px',
                      borderRadius: '3px',
                      fontSize: '9.5px',
                      fontWeight: 600,
                      pointerEvents: 'none',
                    }}
                  >
                    TP {formatPrice(pos.takeProfit!)}
                  </div>
                </>
              )}
          </React.Fragment>
        );
      })}

      {/* 2. Working Orders */}
      {activeOrders.map((ord) => {
        const y = controller.priceToCoordinate(ord.price);
        if (y === null || !Number.isFinite(y) || y < -20 || y > h + 20) return null;

        const isBuy = ord.side === 'BUY';
        const tagColor = isBuy ? '#2962ff' : '#f23645';

        return (
          <React.Fragment key={ord.id}>
            {/* Order Line */}
            {chartSettings.tradingShowOrderLines !== false && (
              <div
                data-testid={`chart-order-line-${ord.id}`}
                style={{
                  position: 'absolute',
                  top: `${y}px`,
                  left: 0,
                  width: '100%',
                  height: '1px',
                  borderTop: '1px dotted #787b86',
                  pointerEvents: 'none',
                }}
              />
            )}

            {/* Order Badge */}
            {chartSettings.tradingShowOrderLabels !== false && (
              <div
                data-testid={`chart-order-badge-${ord.id}`}
                style={{
                  position: 'absolute',
                  top: `${y - 11}px`,
                  left: '260px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: badgeBg,
                  border: `1px solid ${badgeBorder}`,
                  borderRadius: '4px',
                  padding: '2px 6px',
                  fontSize: '10px',
                  color: badgeTextColor,
                  boxShadow: badgeShadow,
                  pointerEvents: 'auto',
                  userSelect: 'none',
                }}
              >
                <span
                  style={{
                    color: '#ffffff',
                    background: tagColor,
                    padding: '1px 4px',
                    borderRadius: '2px',
                    fontSize: '9px',
                    fontWeight: 600,
                  }}
                >
                  {ord.side} {ord.type}
                </span>
                {ord.isAmo && (
                  <span
                    style={{
                      color: '#f59e0b',
                      background: 'rgba(245, 158, 11, 0.18)',
                      border: '1px solid rgba(245, 158, 11, 0.4)',
                      padding: '1px 4px',
                      borderRadius: '2px',
                      fontSize: '8.5px',
                      fontWeight: 700,
                    }}
                  >
                    AMO
                  </span>
                )}
                <span>{ord.qty} @ {formatPrice(ord.price)}</span>
                <button
                  type="button"
                  data-testid={`chart-cancel-order-btn-${ord.id}`}
                  title="Cancel Working Order"
                  onClick={() => cancelPaperOrder(ord.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'transparent',
                    border: 'none',
                    color: isDark ? '#787b86' : '#94a3b8',
                    cursor: 'pointer',
                    padding: '1px',
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            )}
          </React.Fragment>
        );
      })}

      {/* 3. Executed Trades Markers on Chart (anchored to execution candle X, only when enabled) */}
      {showExecutions &&
        activeHistory.slice(-8).map((tr) => {
          const y = controller.priceToCoordinate(tr.exitPrice);
          if (y === null || !Number.isFinite(y) || y < -20 || y > h + 20) return null;
          const timeSec = Math.floor((tr.exitTimeMs || tr.entryTimeMs || Date.now()) / 1000);
          const x = controller.timeToCoordinate(timeSec);
          if (x === null || !Number.isFinite(x) || x < -30 || x > w + 30) return null;
          const isBuy = tr.side === 'BUY';
          return (
            <div
              key={`chart-exec-${tr.id}`}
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
                title="Dismiss executed trade marker"
                onClick={(e) => {
                  e.stopPropagation();
                  setDismissedHistoryIds((prev) => new Set(prev).add(tr.id));
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'rgba(255,255,255,0.7)',
                  fontSize: '9px',
                  lineHeight: 1,
                  padding: '0 2px',
                  cursor: 'pointer',
                }}
              >
                ×
              </button>
            </div>
          );
        })}
    </div>
  );
};
