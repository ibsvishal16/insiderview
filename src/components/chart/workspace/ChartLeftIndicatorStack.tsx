import React from 'react';
import {
  Eye,
  EyeOff,
  Settings,
  X,
} from 'lucide-react';
import type { ChartDrawingObject } from '../../../chart-engine';
import { useAppStore } from '../../../store/useAppStore';
import type {
  CanonicalCandle,
  ChartSettings,
  DeltaProfileSettings,
  VolumeProfileSettings,
  IndicatorConfig,
} from '../../../types/market';
import { ChartIndicatorStatusList, type ComputedIndicatorOutput } from '../ChartLiveOverlays';
import type { AppState } from '../../../store/types';
import type { PlotBounds } from './drawingRenderTypes';

export interface ChartLeftIndicatorStackProps {
  chartSettings: ChartSettings;
  isPaperBuySellWidgetOpen: boolean;
  isFootprintActive: boolean;
  isCandleVisible: boolean;
  plotBounds: PlotBounds;
  indicators: IndicatorConfig[];
  precomputedIndicatorMap: Map<string, ComputedIndicatorOutput>;
  candles: CanonicalCandle[];
  effectivePrecision: number;
  toggleIndicator: AppState['toggleIndicator'];
  openIndicatorSettingsModal: AppState['openIndicatorSettingsModal'];
  removeIndicator: AppState['removeIndicator'];
  svpSettings: VolumeProfileSettings;
  openFRVPSettingsModal: AppState['openFRVPSettingsModal'];
  updateSVPSettings: AppState['updateSVPSettings'];
  toggleSVP: AppState['toggleSVP'];
  visibleDrawings: ChartDrawingObject[];
  selectedDrawing: ChartDrawingObject | null;
  frdpSettings: DeltaProfileSettings;
  openDeltaProfileSettingsModal: AppState['openDeltaProfileSettingsModal'];
  updateFRDPSettings: AppState['updateFRDPSettings'];
  adpSettings: DeltaProfileSettings;
  updateADPSettings: AppState['updateADPSettings'];
  avpSettings: VolumeProfileSettings;
  updateAVPSettings: AppState['updateAVPSettings'];
  drawings: ChartDrawingObject[];
  removeDrawing: AppState['removeDrawing'];
  setSelectedDrawingId: AppState['setSelectedDrawingId'];
  volumeBubblesHidden: boolean;
  setVolumeBubblesHidden: React.Dispatch<React.SetStateAction<boolean>>;
  updateChartSettings: AppState['updateChartSettings'];
  setLeftIndicatorStackEl: React.Dispatch<React.SetStateAction<HTMLDivElement | null>>;
}

export const ChartLeftIndicatorStack: React.FC<ChartLeftIndicatorStackProps> = ({
  chartSettings,
  isPaperBuySellWidgetOpen,
  isFootprintActive,
  isCandleVisible,
  plotBounds,
  indicators,
  precomputedIndicatorMap,
  candles,
  effectivePrecision,
  toggleIndicator,
  openIndicatorSettingsModal,
  removeIndicator,
  svpSettings,
  openFRVPSettingsModal,
  updateSVPSettings,
  toggleSVP,
  visibleDrawings,
  selectedDrawing,
  frdpSettings,
  openDeltaProfileSettingsModal,
  updateFRDPSettings,
  adpSettings,
  updateADPSettings,
  avpSettings,
  updateAVPSettings,
  drawings,
  removeDrawing,
  setSelectedDrawingId,
  volumeBubblesHidden,
  setVolumeBubblesHidden,
  updateChartSettings,
  setLeftIndicatorStackEl,
}) => (
        <div
          className="chart-left-indicator-stack"
          data-testid="chart-left-indicator-stack"
          style={{
            position: 'absolute',
            top:
              (chartSettings.tradingShowBuySellButtons ?? true)
                ? isPaperBuySellWidgetOpen
                  ? 82
                  : 68
                : isFootprintActive && isCandleVisible
                  ? 68
                  : 36,
            left: (plotBounds.left || 0) + 10,
            zIndex: 14,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: 4,
            pointerEvents: 'none',
          }}
        >
          <ChartIndicatorStatusList
            indicators={indicators}
            precomputedIndicators={precomputedIndicatorMap}
            candles={candles}
            effectivePrecision={effectivePrecision}
            showTitle={chartSettings.statusShowIndicatorTitles}
            showInputs={chartSettings.statusShowIndicatorInputs}
            showValues={chartSettings.statusShowIndicatorValues}
            topPx={0}
            leftPx={0}
            inlineInStack
            onToggleIndicator={toggleIndicator}
            onOpenSettings={openIndicatorSettingsModal}
            onRemoveIndicator={removeIndicator}
          />

          {svpSettings.enabled && (
            <div
              className={`chart-indicator-status-row${svpSettings.hidden ? ' hidden' : ''}`}
              data-testid="indicator-status-svp"
              style={{ pointerEvents: 'auto' }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                openFRVPSettingsModal('svp');
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  backgroundColor: '#2962FF',
                  flexShrink: 0,
                  opacity: svpSettings.hidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: svpSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                  textDecoration: svpSettings.hidden ? 'line-through' : 'none',
                }}
              >
                Session Volume Profile
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="svp-hide-btn"
                  title={svpSettings.hidden ? 'Show Session Volume Profile' : 'Hide Session Volume Profile'}
                  aria-label={svpSettings.hidden ? 'Show Session Volume Profile' : 'Hide Session Volume Profile'}
                  onClick={(e) => {
                    e.stopPropagation();
                    updateSVPSettings({ hidden: !svpSettings.hidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {svpSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="svp-settings-btn"
                  title="Session Volume Profile Settings"
                  aria-label="Session Volume Profile Settings"
                  onClick={(e) => {
                    e.stopPropagation();
                    openFRVPSettingsModal('svp');
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <Settings size={12} />
                </button>
                <button
                  type="button"
                  className="ind-action-btn danger"
                  data-testid="svp-remove-btn"
                  title="Remove Session Volume Profile"
                  aria-label="Remove Session Volume Profile"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleSVP();
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}

          {visibleDrawings.some((d) => d.tool === 'frdp') && (() => {
            const targetFrdp =
              selectedDrawing?.tool === 'frdp'
                ? selectedDrawing
                : visibleDrawings.find((d) => d.tool === 'frdp');
            return (
              <div
                className={`chart-indicator-status-row${frdpSettings.hidden ? ' hidden' : ''}`}
                data-testid="indicator-status-frdp"
                style={{ pointerEvents: 'auto' }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  openDeltaProfileSettingsModal('frdp', targetFrdp?.id);
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    backgroundColor: '#22C55E',
                    flexShrink: 0,
                    opacity: frdpSettings.hidden ? 0.4 : 1,
                  }}
                />
                <span
                  style={{
                    color: frdpSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)',
                    fontWeight: 600,
                    textDecoration: frdpSettings.hidden ? 'line-through' : 'none',
                  }}
                >
                  Fixed Range Δ Profile
                </span>
                <div className="indicator-status-actions">
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="frdp-hide-btn"
                    title={frdpSettings.hidden ? 'Show Fixed Range Delta Profile' : 'Hide Fixed Range Delta Profile'}
                    aria-label={frdpSettings.hidden ? 'Show Fixed Range Delta Profile' : 'Hide Fixed Range Delta Profile'}
                    onClick={(e) => {
                      e.stopPropagation();
                      updateFRDPSettings({ hidden: !frdpSettings.hidden });
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    {frdpSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                  </button>
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="frdp-settings-btn"
                    title="Fixed Range Delta Profile Settings"
                    aria-label="Fixed Range Delta Profile Settings"
                    onClick={(e) => {
                      e.stopPropagation();
                      openDeltaProfileSettingsModal('frdp', targetFrdp?.id);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <Settings size={12} />
                  </button>
                  <button
                    type="button"
                    className="ind-action-btn danger"
                    data-testid="frdp-remove-btn"
                    title="Remove Fixed Range Delta Profile"
                    aria-label="Remove Fixed Range Delta Profile"
                    onClick={(e) => {
                      e.stopPropagation();
                      drawings
                        .filter((d) => d.tool === 'frdp')
                        .forEach((d) => removeDrawing(d.id));
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            );
          })()}

          {visibleDrawings.some((d) => d.tool === 'adp') && (() => {
            const targetAdp =
              selectedDrawing?.tool === 'adp'
                ? selectedDrawing
                : visibleDrawings.find((d) => d.tool === 'adp');
            return (
              <div
                className={`chart-indicator-status-row${adpSettings.hidden ? ' hidden' : ''}`}
                data-testid="indicator-status-adp"
                style={{ pointerEvents: 'auto' }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  openDeltaProfileSettingsModal('adp', targetAdp?.id);
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    backgroundColor: '#10B981',
                    flexShrink: 0,
                    opacity: adpSettings.hidden ? 0.4 : 1,
                  }}
                />
                <span
                  style={{
                    color: adpSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)',
                    fontWeight: 600,
                    textDecoration: adpSettings.hidden ? 'line-through' : 'none',
                  }}
                >
                  Anchored Δ Profile
                </span>
                <div className="indicator-status-actions">
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="adp-hide-btn"
                    title={adpSettings.hidden ? 'Show Anchored Delta Profile' : 'Hide Anchored Delta Profile'}
                    aria-label={adpSettings.hidden ? 'Show Anchored Delta Profile' : 'Hide Anchored Delta Profile'}
                    onClick={(e) => {
                      e.stopPropagation();
                      updateADPSettings({ hidden: !adpSettings.hidden });
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    {adpSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                  </button>
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="adp-settings-btn"
                    title="Anchored Delta Profile Settings"
                    aria-label="Anchored Delta Profile Settings"
                    onClick={(e) => {
                      e.stopPropagation();
                      openDeltaProfileSettingsModal('adp', targetAdp?.id);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <Settings size={12} />
                  </button>
                  <button
                    type="button"
                    className="ind-action-btn danger"
                    data-testid="adp-remove-btn"
                    title="Remove Anchored Delta Profile"
                    aria-label="Remove Anchored Delta Profile"
                    onClick={(e) => {
                      e.stopPropagation();
                      drawings
                        .filter((d) => d.tool === 'adp')
                        .forEach((d) => removeDrawing(d.id));
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            );
          })()}

          {visibleDrawings.some((d) => d.tool === 'avp') && (() => {
            const targetAvp =
              selectedDrawing?.tool === 'avp'
                ? selectedDrawing
                : visibleDrawings.find((d) => d.tool === 'avp');
            const openAvpSettings = () => {
              if (targetAvp) setSelectedDrawingId(targetAvp.id);
              openFRVPSettingsModal('avp');
            };
            return (
            <div
              className={`chart-indicator-status-row${avpSettings.hidden ? ' hidden' : ''}`}
              data-testid="indicator-status-avp"
              style={{ pointerEvents: 'auto' }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                openAvpSettings();
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  backgroundColor: '#00BCD4',
                  flexShrink: 0,
                  opacity: avpSettings.hidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: avpSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                  textDecoration: avpSettings.hidden ? 'line-through' : 'none',
                }}
              >
                Anchored Volume Profile
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="avp-hide-btn"
                  title={avpSettings.hidden ? 'Show Anchored Volume Profile' : 'Hide Anchored Volume Profile'}
                  aria-label={avpSettings.hidden ? 'Show Anchored Volume Profile' : 'Hide Anchored Volume Profile'}
                  onClick={(e) => {
                    e.stopPropagation();
                    updateAVPSettings({ hidden: !avpSettings.hidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {avpSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="avp-settings-btn"
                  title="Anchored Volume Profile Settings"
                  aria-label="Anchored Volume Profile Settings"
                  onClick={(e) => {
                    e.stopPropagation();
                    openAvpSettings();
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <Settings size={12} />
                </button>
                <button
                  type="button"
                  className="ind-action-btn danger"
                  data-testid="avp-remove-btn"
                  title="Remove Anchored Volume Profile"
                  aria-label="Remove Anchored Volume Profile"
                  onClick={(e) => {
                    e.stopPropagation();
                    drawings
                      .filter((d) => d.tool === 'avp')
                      .forEach((d) => removeDrawing(d.id));
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <X size={12} />
                </button>
              </div>
            </div>
            );
          })()}

          {chartSettings.showLargeOrderBubbles && (
            <div
              className={`chart-indicator-status-row${volumeBubblesHidden ? ' hidden' : ''}`}
              data-testid="indicator-status-volume-bubbles"
              style={{ pointerEvents: 'auto' }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                useAppStore.getState().setSettingsModalOpen(true, 'big-trades');
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  backgroundColor: chartSettings.bigTradesBuyColor || '#22C55E',
                  flexShrink: 0,
                  opacity: volumeBubblesHidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: volumeBubblesHidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                  textDecoration: volumeBubblesHidden ? 'line-through' : 'none',
                }}
              >
                Volume Bubbles
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="volume-bubbles-hide-btn"
                  title={volumeBubblesHidden ? 'Show Volume Bubbles' : 'Hide Volume Bubbles'}
                  aria-label={volumeBubblesHidden ? 'Show Volume Bubbles' : 'Hide Volume Bubbles'}
                  onClick={(e) => {
                    e.stopPropagation();
                    setVolumeBubblesHidden((prev) => !prev);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {volumeBubblesHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="volume-bubbles-settings-btn"
                  title="Volume Bubbles Settings"
                  aria-label="Volume Bubbles Settings"
                  onClick={(e) => {
                    e.stopPropagation();
                    useAppStore.getState().setSettingsModalOpen(true, 'big-trades');
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <Settings size={12} />
                </button>
                <button
                  type="button"
                  className="ind-action-btn danger"
                  data-testid="volume-bubbles-remove-btn"
                  title="Remove Volume Bubbles"
                  aria-label="Remove Volume Bubbles"
                  onClick={(e) => {
                    e.stopPropagation();
                    setVolumeBubblesHidden(false);
                    updateChartSettings({ showLargeOrderBubbles: false });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}

          {/* Portal slot for Volume Profile (VRVP), Delta Profile (VDP), and Market Profile (TPO) HUD pills */}
          <div
            ref={setLeftIndicatorStackEl}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 4,
              pointerEvents: 'none',
            }}
          />
        </div>

);
