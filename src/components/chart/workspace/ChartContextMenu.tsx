import React from 'react';
import type { ChartDrawingObject, ChartPoint, DrawingToolId } from '../../../chart-engine';
import type {
  ChartSettings,
  DeltaProfileSettings,
  InstitutionalVolumeBubbleSettings,
  VolumeProfileSettings,
  OrderflowMarkersSettings,
  CompareOverlayConfig,
  IndicatorConfig,
} from '../../../types/market';
import { parseTimeframeInput } from '../../../utils/timeframe';
import type { AppState } from '../../../store/types';
import type { ChartContextMenuState } from './drawingRenderTypes';

export interface ChartContextMenuAndModalsProps {
  quickIntervalText: string | null;
  setQuickIntervalText: React.Dispatch<React.SetStateAction<string | null>>;
  quickIntervalInputRef: React.MutableRefObject<HTMLInputElement | null>;
  handleQuickIntervalSubmit: (e: React.FormEvent) => void;
  parsedQuickInterval: ReturnType<typeof parseTimeframeInput>;
  activeDrawingTool: DrawingToolId;
  draftPoints: ChartPoint[];
  commitPathDraft: () => void;
  contextMenu: ChartContextMenuState | null;
  contextMenuRef: React.MutableRefObject<HTMLDivElement | null>;
  setContextMenu: React.Dispatch<React.SetStateAction<ChartContextMenuState | null>>;
  handleResetChartView: (anchor: { timeSec: number; x: number } | null, source: string) => Promise<void>;
  chartSettings: ChartSettings;
  updateChartSettings: AppState['updateChartSettings'];
  drawings: ChartDrawingObject[];
  visibleDrawings: ChartDrawingObject[];
  drawingsLocked: boolean;
  drawingsHidden: boolean;
  currentInstrumentKey: string;
  selectedInstrumentId: string;
  selectedSymbol: string;
  setSelectedDrawingId: AppState['setSelectedDrawingId'];
  setEditingDrawingId: AppState['setEditingDrawingId'];
  openFRVPSettingsModal: AppState['openFRVPSettingsModal'];
  openDeltaProfileSettingsModal: AppState['openDeltaProfileSettingsModal'];
  openVdtProfileSettingsModal?: AppState['openVdtProfileSettingsModal'];
  removeDrawing: AppState['removeDrawing'];
  toggleDrawingsHidden: AppState['toggleDrawingsHidden'];
  clearDrawings: AppState['clearDrawings'];
  orderflowMarkersSettings: OrderflowMarkersSettings;
  compareOverlayConfig: CompareOverlayConfig;
  activePythonOverlays: AppState['activePythonOverlays'];
  activePythonMarkers: AppState['activePythonMarkers'];
  volumeProfileSettings: VolumeProfileSettings;
  svpSettings: VolumeProfileSettings;
  pvpSettings: VolumeProfileSettings;
  volumeBubbleSettings: InstitutionalVolumeBubbleSettings;
  vdpSettings: DeltaProfileSettings;
  isMarketProfileActive: boolean;
  vdtProfileEnabled?: boolean;
  liquidityRadarEnabled?: boolean;
  fiftyTwoWeekEnabled?: boolean;
  tier1LevelsEnabled?: boolean;
  tier2SmcEnabled?: boolean;
  tier4ProEnabled?: boolean;
  indicators: IndicatorConfig[];
  selectedIndicatorId: string | null;
  removeIndicator: AppState['removeIndicator'];
  clearAllIndicators: AppState['clearAllIndicators'];
  effectivePrecision: number;
  paperDefaultQty: number;
  placeChartRoutedOrder: AppState['placeChartRoutedOrder'];
}

export const ChartContextMenuAndModals: React.FC<ChartContextMenuAndModalsProps> = ({
  quickIntervalText,
  setQuickIntervalText,
  quickIntervalInputRef,
  handleQuickIntervalSubmit,
  parsedQuickInterval,
  activeDrawingTool,
  draftPoints,
  commitPathDraft,
  contextMenu,
  contextMenuRef,
  setContextMenu,
  handleResetChartView,
  chartSettings,
  updateChartSettings,
  drawings,
  visibleDrawings,
  drawingsLocked,
  drawingsHidden,
  currentInstrumentKey,
  selectedInstrumentId,
  selectedSymbol,
  setSelectedDrawingId,
  setEditingDrawingId,
  openFRVPSettingsModal,
  openDeltaProfileSettingsModal,
  openVdtProfileSettingsModal,
  removeDrawing,
  toggleDrawingsHidden,
  clearDrawings,
  orderflowMarkersSettings,
  compareOverlayConfig,
  activePythonOverlays,
  activePythonMarkers,
  volumeProfileSettings,
  svpSettings,
  pvpSettings,
  volumeBubbleSettings,
  vdpSettings,
  isMarketProfileActive,
  vdtProfileEnabled,
  liquidityRadarEnabled,
  fiftyTwoWeekEnabled,
  tier1LevelsEnabled,
  tier2SmcEnabled,
  tier4ProEnabled,
  indicators,
  selectedIndicatorId,
  removeIndicator,
  clearAllIndicators,
  effectivePrecision,
  paperDefaultQty,
  placeChartRoutedOrder,
}) => (
  <>
      {quickIntervalText !== null && (
        <div
          className="interval-quick-backdrop"
          data-testid="interval-quick-input-modal"
          onClick={() => setQuickIntervalText(null)}
        >
          <form
            className="interval-quick-card"
            onSubmit={handleQuickIntervalSubmit}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="interval-quick-title">Change Interval</div>
            <input
              ref={quickIntervalInputRef}
              type="text"
              autoFocus
              value={quickIntervalText}
              onChange={(e) => setQuickIntervalText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && activeDrawingTool === 'path' && draftPoints.length >= 2) {
        e.preventDefault();
        commitPathDraft();
        return;
      }

      if (e.key === 'Escape') {
                  e.preventDefault();
                  setQuickIntervalText(null);
                }
              }}
              placeholder="e.g. 1s, 1, 1h, 1day, 1w, 1month"
              data-testid="interval-quick-input"
              aria-label="Change chart interval"
              className="interval-quick-input"
            />
            <div
              className={`interval-quick-preview ${parsedQuickInterval ? 'valid' : 'hint'}`}
              data-testid="interval-quick-preview"
            >
              {parsedQuickInterval
                ? `→ ${parsedQuickInterval.canonical} (${parsedQuickInterval.label})`
                : 'Type 1 (min), 1s (sec), 1h (hour), 1day (day), 1w (week), 1month (month)'}
            </div>
            <div className="interval-quick-actions">
              <button
                type="button"
                className="interval-quick-btn cancel"
                onClick={() => setQuickIntervalText(null)}
              >
                Esc
              </button>
              <button
                type="submit"
                className="interval-quick-btn apply"
                disabled={!parsedQuickInterval}
                data-testid="interval-quick-apply"
              >
                Enter
              </button>
            </div>
          </form>
        </div>
      )}

      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="chart-context-menu"
          data-testid="chart-context-menu"
          role="menu"
          style={{
            left: `${contextMenu.x}px`,
            top: `${contextMenu.y}px`,
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="context-menu-group-label">Chart</div>
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-reset-chart"
            onClick={() => {
              void handleResetChartView(
                null,
                'context-menu.ctx-reset-chart',
              );
              setContextMenu(null);
            }}
          >
            Reset Chart / Auto Fit
          </button>

          <div className="context-menu-divider" />
          <div className="context-menu-group-label">Grid</div>
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-toggle-horizontal-grid"
            onClick={() => {
              updateChartSettings({ showHorizontalGrid: !chartSettings.showHorizontalGrid });
              setContextMenu(null);
            }}
          >
            <span>Horizontal Grid</span>
            <span className="ctx-badge">{chartSettings.showHorizontalGrid ? 'ON' : 'OFF'}</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-toggle-vertical-grid"
            onClick={() => {
              updateChartSettings({ showVerticalGrid: !chartSettings.showVerticalGrid });
              setContextMenu(null);
            }}
          >
            <span>Vertical Grid</span>
            <span className="ctx-badge">{chartSettings.showVerticalGrid ? 'ON' : 'OFF'}</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-toggle-master-grid"
            onClick={() => {
              updateChartSettings({ showGrid: !chartSettings.showGrid });
              setContextMenu(null);
            }}
          >
            <span>Grid</span>
            <span className="ctx-badge">{chartSettings.showGrid ? 'ON' : 'OFF'}</span>
          </button>

          <div className="context-menu-divider" />
          <div className="context-menu-group-label">Drawings</div>
          {contextMenu.hitDrawingId && (
            <button
              type="button"
              className="context-menu-item"
              data-testid="ctx-drawing-settings"
              onClick={() => {
                const hitId = contextMenu.hitDrawingId!;
                setSelectedDrawingId(hitId);
                const hitObj = drawings.find((d) => d.id === hitId);
                if (hitObj?.tool === 'frvp') {
                  openFRVPSettingsModal('frvp');
                } else if (hitObj?.tool === 'avp') {
                  openFRVPSettingsModal('avp');
                } else if (hitObj?.tool === 'adp') {
                  openDeltaProfileSettingsModal('adp', hitId);
                } else if (hitObj?.tool === 'frdp') {
                  openDeltaProfileSettingsModal('frdp', hitId);
                } else if (hitObj?.tool === 'frvdt') {
                  openVdtProfileSettingsModal?.();
                } else {
                  setEditingDrawingId(hitId);
                }
                setContextMenu(null);
              }}
            >
              Tool Settings...
            </button>
          )}
          {contextMenu.hitDrawingId && !drawingsLocked && (
            <button
              type="button"
              className="context-menu-item danger"
              data-testid="ctx-delete-selected-drawing"
              onClick={() => {
                removeDrawing(contextMenu.hitDrawingId!);
                setContextMenu(null);
              }}
            >
              Delete Selected Drawing
            </button>
          )}
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-toggle-hide-drawings"
            onClick={() => {
              toggleDrawingsHidden();
              setContextMenu(null);
            }}
          >
            {drawingsHidden ? 'Show Drawings' : 'Hide Drawings'}
          </button>
          {visibleDrawings.length > 0 && !drawingsLocked && (
            <button
              type="button"
              className="context-menu-item danger"
              data-testid="ctx-delete-all-drawings"
              onClick={() => {
                clearDrawings(currentInstrumentKey);
                setContextMenu(null);
              }}
            >
              Delete All Drawings
            </button>
          )}

          {(() => {
            const hasAnyOrderflowOrProfile =
              orderflowMarkersSettings.sweepMarkersEnabled ||
              orderflowMarkersSettings.divergenceMarkersEnabled ||
              orderflowMarkersSettings.speedBurstEnabled ||
              orderflowMarkersSettings.hvnProfileEnabled ||
              orderflowMarkersSettings.imbalanceLevelsEnabled ||
              orderflowMarkersSettings.heavyAbsorptionEnabled ||
              compareOverlayConfig.enabled ||
              activePythonOverlays.length > 0 ||
              activePythonMarkers.length > 0 ||
              volumeProfileSettings.enabled ||
              svpSettings.enabled ||
              pvpSettings.enabled ||
              volumeBubbleSettings.enabled ||
              vdpSettings.enabled ||
              isMarketProfileActive ||
              Boolean(vdtProfileEnabled) ||
              Boolean(liquidityRadarEnabled) ||
              Boolean(fiftyTwoWeekEnabled) ||
              Boolean(tier1LevelsEnabled) ||
              Boolean(tier2SmcEnabled) ||
              Boolean(tier4ProEnabled) ||
              visibleDrawings.some(
                (d) =>
                  d.tool === 'avwap' ||
                  d.tool === 'frvp' ||
                  d.tool === 'avp' ||
                  d.tool === 'frdp' ||
                  d.tool === 'adp' ||
                  d.tool === 'frvdt',
              ) ||
              Boolean(chartSettings.showOiLevels) ||
              Boolean(chartSettings.showGexLevels) ||
              Boolean(chartSettings.showVolume) ||
              Boolean(chartSettings.orderflowBarFootprintOverlay);
            const hasAnyActiveIndicators = indicators.length > 0 || hasAnyOrderflowOrProfile;
            if (!selectedIndicatorId && !hasAnyActiveIndicators) return null;
            return (
              <>
                <div className="context-menu-divider" />
                <div className="context-menu-group-label">Indicators</div>
                {selectedIndicatorId &&
                  indicators.some((ind) => ind.id === selectedIndicatorId) && (
                    <button
                      type="button"
                      className="context-menu-item danger"
                      data-testid="ctx-remove-selected-indicator"
                      onClick={() => {
                        removeIndicator(selectedIndicatorId);
                        setContextMenu(null);
                      }}
                    >
                      Remove Selected Indicator
                    </button>
                  )}
                {hasAnyActiveIndicators && (
                  <button
                    type="button"
                    className="context-menu-item danger"
                    data-testid="ctx-remove-all-indicators"
                    onClick={() => {
                      clearAllIndicators();
                      setContextMenu(null);
                    }}
                  >
                    Remove All Indicators
                  </button>
                )}
                {(visibleDrawings.length > 0 || hasAnyActiveIndicators) && (
                  <button
                    type="button"
                    className="context-menu-item danger"
                    data-testid="ctx-remove-both"
                    onClick={() => {
                      clearDrawings(currentInstrumentKey || selectedInstrumentId, selectedSymbol);
                      clearAllIndicators();
                      setContextMenu(null);
                    }}
                  >
                    Remove Drawings &amp; Indicators
                  </button>
                )}
              </>
            );
          })()}

          {contextMenu.priceAtCursor !== null && contextMenu.priceAtCursor !== undefined && (
            <>
              <div className="context-menu-divider" />
              <div className="context-menu-group-label" style={{ color: '#2962FF' }}>
                Trade @ ${contextMenu.priceAtCursor >= 1000 ? contextMenu.priceAtCursor.toFixed(2) : contextMenu.priceAtCursor.toFixed(effectivePrecision)}
              </div>
              <button
                type="button"
                className="context-menu-item"
                data-testid="ctx-trade-buy-limit"
                style={{ color: '#2962FF' }}
                onClick={() => {
                  placeChartRoutedOrder({
                    side: 'BUY',
                    type: 'LIMIT',
                    price: contextMenu.priceAtCursor!,
                    qty: paperDefaultQty,
                  });
                  setContextMenu(null);
                }}
              >
                + Buy Limit ({paperDefaultQty}) @ ${contextMenu.priceAtCursor >= 1000 ? contextMenu.priceAtCursor.toFixed(2) : contextMenu.priceAtCursor.toFixed(effectivePrecision)}
              </button>
              <button
                type="button"
                className="context-menu-item"
                data-testid="ctx-trade-sell-limit"
                style={{ color: '#F23645' }}
                onClick={() => {
                  placeChartRoutedOrder({
                    side: 'SELL',
                    type: 'LIMIT',
                    price: contextMenu.priceAtCursor!,
                    qty: paperDefaultQty,
                  });
                  setContextMenu(null);
                }}
              >
                + Sell Limit ({paperDefaultQty}) @ ${contextMenu.priceAtCursor >= 1000 ? contextMenu.priceAtCursor.toFixed(2) : contextMenu.priceAtCursor.toFixed(effectivePrecision)}
              </button>
            </>
          )}
        </div>
      )}
  </>
);
