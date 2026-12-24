import React from 'react';
import { Bell, Zap } from 'lucide-react';
import { formatPriceLevel, getBreakDashArray, type CandlestickChartController } from '../../chart-engine';
import { isSameInstrumentId } from '../../services/cloudSyncClient';
import { useAppStore } from '../../store/useAppStore';
import type { AppThemeId, ChartSettings, PriceAlertItem } from '../../types/market';
import type { PlotBounds } from './workspace/drawingRenderTypes';
import { useControllerViewportSync } from './workspace/useControllerViewportSync';

export interface ChartAlertsOverlayProps {
  chartSettings: ChartSettings;
  effectiveInstrumentId?: string;
  selectedSymbol: string;
  effectivePrecision: number;
  appTheme: AppThemeId;
  plotBounds: PlotBounds;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  svgTick: number;
}

function alertMatchesActiveChart(
  alert: PriceAlertItem,
  selectedSymbol: string,
  effectiveInstrumentId?: string,
): boolean {
  const symUpper = (selectedSymbol || '').trim().toUpperCase();
  const instUpper = (effectiveInstrumentId || '').trim().toUpperCase();
  const aSym = (alert.symbol || '').trim().toUpperCase();
  const aInst = (alert.instrumentId || '').trim().toUpperCase();
  // When both sides carry qualified provider IDs, enforce canonical provider/product match
  // so BINANCE:FUTURES:BTCUSDT or COINDCX alerts never leak onto BINANCE:SPOT:BTCUSDT charts.
  if (instUpper.includes(':') && aInst.includes(':')) {
    return isSameInstrumentId(instUpper, aInst);
  }
  if (instUpper && aInst && (aInst === instUpper || isSameInstrumentId(instUpper, aInst))) {
    return true;
  }
  if (symUpper && aSym && aSym === symUpper && !aInst.includes(':')) {
    return true;
  }
  return false;
}

export const ChartAlertsOverlay: React.FC<ChartAlertsOverlayProps> = React.memo(
  ({
    chartSettings,
    effectiveInstrumentId,
    selectedSymbol,
    effectivePrecision,
    appTheme,
    plotBounds,
    controllerRef,
    svgTick,
  }) => {
    const alerts = useAppStore((s) => s.alerts);
    const setRightDockTab = useAppStore((s) => s.setRightDockTab);
    const setWorkspaceLayout = useAppStore((s) => s.setWorkspaceLayout);

    const showLines = Boolean(chartSettings.alertsShowPriceLines);
    const showMarkers = Boolean(chartSettings.alertsShowMarkers);
    const showLabels = Boolean(chartSettings.alertsShowLabels);
    const showTriggerMarkers = Boolean(chartSettings.alertsShowTriggerMarkers);
    const showActive = Boolean(chartSettings.alertsShowActive);
    const showExpired = Boolean(chartSettings.alertsShowExpired);

    const isOverlayEnabled = Boolean(
      (showLines || showMarkers || showLabels || showTriggerMarkers) &&
        (showActive || showExpired || showTriggerMarkers) &&
        alerts.length > 0 &&
        plotBounds.width > 40 &&
        plotBounds.height > 40,
    );
    const viewportSyncTick = useControllerViewportSync(
      controllerRef,
      isOverlayEnabled,
      effectiveInstrumentId || selectedSymbol,
    );

    if (!isOverlayEnabled) {
      return null;
    }

    const ctrl = controllerRef.current;
    if (!ctrl) return null;
    void svgTick;
    void viewportSyncTick;

    const matchingAlerts = alerts.filter((a) => {
      if (!alertMatchesActiveChart(a, selectedSymbol, effectiveInstrumentId)) return false;
      if (a.sourceKind?.startsWith('indicator_')) return false;
      if (!Number.isFinite(a.targetPrice) || a.targetPrice <= 0) return false;
      const isActive = a.status === 'ACTIVE';
      const isExpiredOrTriggered = a.status === 'TRIGGERED' || a.status === 'DISABLED';
      if (isActive && showActive) return true;
      if (isExpiredOrTriggered && (showExpired || (a.status === 'TRIGGERED' && showTriggerMarkers))) {
        return true;
      }
      return false;
    });

    if (matchingAlerts.length === 0) return null;

    const effW = plotBounds.width;
    const effH = plotBounds.height;
    const isLight = appTheme === 'light';
    const rawColor = chartSettings.alertsMarkerColor || '#F59E0B';
    const baseColor =
      isLight && rawColor.toUpperCase() === '#F59E0B' ? '#D97706' : rawColor;
    const dashArray = getBreakDashArray(chartSettings.alertsLineStyle || 'dashed');
    const pillBg = isLight ? '#FFFBEB' : 'rgba(19, 23, 34, 0.94)';
    const textCol = isLight ? '#0F172A' : '#E2E8F0';

    const openAlertsDock = () => {
      setRightDockTab('alerts');
      setWorkspaceLayout({ watchlistCollapsed: false });
    };

    return (
      <div
        className="chart-alerts-overlay"
        data-testid="chart-alerts-overlay"
        style={{
          position: 'absolute',
          left: `${plotBounds.left}px`,
          top: `${plotBounds.top}px`,
          width: `${effW}px`,
          height: `${effH}px`,
          zIndex: 11,
          pointerEvents: 'none',
          overflow: 'hidden',
        }}
      >
        <svg
          style={{
            position: 'absolute',
            inset: 0,
            width: `${effW}px`,
            height: `${effH}px`,
            pointerEvents: 'none',
          }}
        >
          {matchingAlerts.map((alert) => {
            const isActive = alert.status === 'ACTIVE';
            const isTriggered = alert.status === 'TRIGGERED';
            const yRaw = ctrl.priceToCoordinate(alert.targetPrice);
            if (yRaw === null || !Number.isFinite(yRaw) || yRaw < -12 || yRaw > effH + 12) {
              return null;
            }
            const y = Math.round(yRaw) + 0.5;
            const color = isActive ? baseColor : isTriggered ? '#22C55E' : '#787B86';
            const shouldDrawLineOrBadge = (isActive && showActive) || (!isActive && showExpired);

            const trigSec =
              isTriggered && showTriggerMarkers && Number.isFinite(alert.updatedAtMs)
                ? Math.floor((alert.updatedAtMs as number) / 1000)
                : null;
            const trigXRaw = trigSec !== null ? ctrl.timeToCoordinate(trigSec) : null;
            const hasTrigX =
              trigXRaw !== null && Number.isFinite(trigXRaw) && trigXRaw >= 0 && trigXRaw <= effW;

            return (
              <g key={alert.id} data-testid={`chart-alert-item-${alert.id}`}>
                {shouldDrawLineOrBadge && showLines && (
                  <line
                    data-testid={`chart-alert-line-${alert.id}`}
                    x1={0}
                    y1={y}
                    x2={effW}
                    y2={y}
                    stroke={color}
                    strokeWidth={isActive ? 1.25 : 1}
                    strokeDasharray={dashArray || undefined}
                    strokeOpacity={isActive ? 0.88 : 0.45}
                  />
                )}

                {shouldDrawLineOrBadge && showMarkers && (
                  <g
                    data-testid={`chart-alert-marker-${alert.id}`}
                    style={{ pointerEvents: 'auto', cursor: 'pointer' }}
                    onClick={(e) => {
                      e.stopPropagation();
                      openAlertsDock();
                    }}
                  >
                    <circle
                      cx={effW - 14}
                      cy={y}
                      r={7}
                      fill={color}
                      fillOpacity={isActive ? 0.95 : 0.55}
                      stroke={isLight ? '#FFFFFF' : '#131722'}
                      strokeWidth={1.2}
                    />
                    <text
                      x={effW - 14}
                      y={y + 0.5}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FFFFFF"
                      fontSize={8.5}
                      fontWeight={700}
                      fontFamily="var(--font-ui)"
                    >
                      !
                    </text>
                  </g>
                )}

                {hasTrigX && (
                  <g data-testid={`chart-alert-trigger-marker-${alert.id}`}>
                    <circle
                      cx={Math.round(trigXRaw!) + 0.5}
                      cy={y}
                      r={6}
                      fill="#22C55E"
                      stroke={isLight ? '#FFFFFF' : '#131722'}
                      strokeWidth={1.2}
                    />
                  </g>
                )}
              </g>
            );
          })}
        </svg>

        {/* Alert Labels & Trigger Badges */}
        {matchingAlerts.map((alert) => {
          const isActive = alert.status === 'ACTIVE';
          const isTriggered = alert.status === 'TRIGGERED';
          const shouldDrawLabel =
            showLabels && ((isActive && showActive) || (!isActive && showExpired));
          const yRaw = ctrl.priceToCoordinate(alert.targetPrice);
          if (yRaw === null || !Number.isFinite(yRaw) || yRaw < 8 || yRaw > effH - 8) {
            return null;
          }
          const color = isActive ? baseColor : isTriggered ? '#22C55E' : '#787B86';
          const priceStr = formatPriceLevel(alert.targetPrice, effectivePrecision);
          const textLabel = alert.message?.trim()
            ? `${alert.message.trim().slice(0, 24)} · ${priceStr}`
            : `Alert ${priceStr}`;

          return (
            <React.Fragment key={`lbl-${alert.id}`}>
              {shouldDrawLabel && (
                <button
                  type="button"
                  data-testid={`chart-alert-label-${alert.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    openAlertsDock();
                  }}
                  title={`${alert.symbol} ${alert.condition} ${priceStr} (${alert.status}) — Click to manage in Alerts Panel`}
                  style={{
                    position: 'absolute',
                    top: `${Math.round(yRaw - 10)}px`,
                    right: showMarkers ? '28px' : '12px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '2px 7px',
                    borderRadius: '4px',
                    border: `1px solid ${color}`,
                    backgroundColor: pillBg,
                    color: textCol,
                    fontFamily: 'var(--font-ui)',
                    fontSize: '10px',
                    fontWeight: 600,
                    opacity: isActive ? 1 : 0.65,
                    cursor: 'pointer',
                    pointerEvents: 'auto',
                  }}
                >
                  {isTriggered ? (
                    <Zap size={10} color={color} />
                  ) : (
                    <Bell size={10} color={color} />
                  )}
                  <span>{textLabel}</span>
                </button>
              )}
            </React.Fragment>
          );
        })}
      </div>
    );
  },
);

ChartAlertsOverlay.displayName = 'ChartAlertsOverlay';
