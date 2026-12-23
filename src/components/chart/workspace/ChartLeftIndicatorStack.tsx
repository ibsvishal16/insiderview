import React, { useState } from 'react';
import {
  Eye,
  EyeOff,
  Settings,
  X,
} from 'lucide-react';
import {
  formatHtfTimeframeLabel,
  resolveAutoBreakTier,
  resolveEffectiveHtfTimeframes,
  type ChartDrawingObject,
} from '../../../chart-engine';
import { backendClient } from '../../../services/backend-client';
import type {
  CanonicalCandle,
  ChartSettings,
  DeltaProfileSettings,
  InstitutionalVolumeBubbleSettings,
  VolumeProfileSettings,
  IndicatorConfig,
} from '../../../types/market';
import { resolveEffectiveBubbleMode } from '../../../chart-engine/institutional-volume-bubbles';
import { ChartIndicatorStatusList, type ComputedIndicatorOutput } from '../ChartLiveOverlays';
import {
  formatPeriodicPeriodLabel,
  getPeriodDurationMinutes,
  getTimeframeDurationMinutes,
} from '../../../utils/periodicVolumeProfile';
import type { AppState } from '../../../store/types';
import type { PlotBounds } from './drawingRenderTypes';

export interface ChartLeftIndicatorStackProps {
  chartSettings: ChartSettings;
  updateChartSettings?: AppState['updateChartSettings'];
  isPaperBuySellWidgetOpen: boolean;
  isFootprintActive: boolean;
  isCandleVisible: boolean;
  plotBounds: PlotBounds;
  indicators: IndicatorConfig[];
  precomputedIndicatorMap: Map<string, ComputedIndicatorOutput>;
  candles: CanonicalCandle[];
  activeTimeframe?: string;
  effectivePrecision: number;
  toggleIndicator: AppState['toggleIndicator'];
  openIndicatorSettingsModal: AppState['openIndicatorSettingsModal'];
  removeIndicator: AppState['removeIndicator'];
  svpSettings: VolumeProfileSettings;
  openFRVPSettingsModal: AppState['openFRVPSettingsModal'];
  updateSVPSettings: AppState['updateSVPSettings'];
  toggleSVP: AppState['toggleSVP'];
  pvpSettings: VolumeProfileSettings;
  updatePVPSettings: AppState['updatePVPSettings'];
  togglePVP: AppState['togglePVP'];
  volumeBubbleSettings: InstitutionalVolumeBubbleSettings;
  updateVolumeBubbleSettings: AppState['updateVolumeBubbleSettings'];
  toggleVolumeBubbles: AppState['toggleVolumeBubbles'];
  setVolumeBubbleSettingsModalOpen: AppState['setVolumeBubbleSettingsModalOpen'];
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
  setLeftIndicatorStackEl: React.Dispatch<React.SetStateAction<HTMLDivElement | null>>;
}

export const ChartLeftIndicatorStack: React.FC<ChartLeftIndicatorStackProps> = ({
  chartSettings,
  updateChartSettings,
  isPaperBuySellWidgetOpen,
  isFootprintActive,
  isCandleVisible,
  plotBounds,
  indicators,
  precomputedIndicatorMap,
  candles,
  activeTimeframe = '1D',
  effectivePrecision,
  toggleIndicator,
  openIndicatorSettingsModal,
  removeIndicator,
  svpSettings,
  openFRVPSettingsModal,
  updateSVPSettings,
  toggleSVP,
  pvpSettings,
  updatePVPSettings,
  togglePVP,
  volumeBubbleSettings,
  updateVolumeBubbleSettings,
  toggleVolumeBubbles,
  setVolumeBubbleSettingsModalOpen,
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
  setLeftIndicatorStackEl,
}) => {
  const [hiddenPeriodSnapshot, setHiddenPeriodSnapshot] = useState<{
    showPeriodSeparators: boolean;
    periodSeparatorAutoMode: boolean;
    showDayBreak: boolean;
    showWeekBreak: boolean;
    showMonthBreak: boolean;
    showYearBreak: boolean;
  } | null>(null);

  const hasLivePeriods = Boolean(
    chartSettings.showPeriodSeparators ||
      chartSettings.periodSeparatorAutoMode ||
      chartSettings.showDayBreak ||
      chartSettings.showWeekBreak ||
      chartSettings.showMonthBreak ||
      chartSettings.showYearBreak,
  );
  const showPeriodsChip = hasLivePeriods || hiddenPeriodSnapshot !== null;
  const isPeriodsHidden = !hasLivePeriods && hiddenPeriodSnapshot !== null;

  const periodTokens: string[] = [];
  if (chartSettings.periodSeparatorAutoMode || hiddenPeriodSnapshot?.periodSeparatorAutoMode) {
    periodTokens.push(`AUTO:${resolveAutoBreakTier(activeTimeframe).slice(0, 1).toUpperCase()}`);
  }
  const sepSource = hasLivePeriods
    ? chartSettings.showPeriodSeparators
    : Boolean(hiddenPeriodSnapshot?.showPeriodSeparators);
  if (sepSource) {
    if (chartSettings.showDayVertical || chartSettings.showDayHorizontal) periodTokens.push('DO');
    if (chartSettings.showPrevDayHighLow) periodTokens.push('PDH/L');
    if (chartSettings.showWeekVertical || chartSettings.showWeekHorizontal) periodTokens.push('WO');
    if (chartSettings.showPrevWeekHighLow) periodTokens.push('PWH/L');
    if (chartSettings.showMonthVertical || chartSettings.showMonthHorizontal) periodTokens.push('MO');
    if (chartSettings.showPrevMonthHighLow) periodTokens.push('PMH/L');
    if (chartSettings.showYearVertical || chartSettings.showYearHorizontal) periodTokens.push('YO');
    if (chartSettings.showPrevYearHighLow) periodTokens.push('PYH/L');
  }
  if (chartSettings.showDayBreak || hiddenPeriodSnapshot?.showDayBreak) periodTokens.push('DB');
  if (chartSettings.showWeekBreak || hiddenPeriodSnapshot?.showWeekBreak) periodTokens.push('WB');
  if (chartSettings.showMonthBreak || hiddenPeriodSnapshot?.showMonthBreak) periodTokens.push('MB');
  if (chartSettings.showYearBreak || hiddenPeriodSnapshot?.showYearBreak) periodTokens.push('YB');

  const periodChipSummary =
    periodTokens.length > 0
      ? periodTokens.slice(0, 4).join(' · ') + (periodTokens.length > 4 ? ` +${periodTokens.length - 4}` : '')
      : 'Active';

  return (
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
                {!svpSettings.hidden && getTimeframeDurationMinutes(activeTimeframe) >= 1440 && (
                  <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                    (TF &lt; 1D)
                  </span>
                )}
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

          {pvpSettings.enabled && (
            <div
              className={`chart-indicator-status-row${pvpSettings.hidden ? ' hidden' : ''}`}
              data-testid="indicator-status-pvp"
              style={{ pointerEvents: 'auto' }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                openFRVPSettingsModal('pvp');
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  backgroundColor: '#A855F7',
                  flexShrink: 0,
                  opacity: pvpSettings.hidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: pvpSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                  textDecoration: pvpSettings.hidden ? 'line-through' : 'none',
                }}
              >
                Periodic Volume Profile ({formatPeriodicPeriodLabel(pvpSettings)})
                {!pvpSettings.hidden &&
                  getTimeframeDurationMinutes(activeTimeframe) >=
                    getPeriodDurationMinutes(pvpSettings.period ?? '1W', pvpSettings.periodMultiplier ?? 1) && (
                    <span
                      data-testid="pvp-status-tf-hint"
                      style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}
                    >
                      (TF &lt; {formatPeriodicPeriodLabel(pvpSettings)})
                    </span>
                  )}
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="pvp-hide-btn"
                  title={pvpSettings.hidden ? 'Show Periodic Volume Profile' : 'Hide Periodic Volume Profile'}
                  aria-label={pvpSettings.hidden ? 'Show Periodic Volume Profile' : 'Hide Periodic Volume Profile'}
                  onClick={(e) => {
                    e.stopPropagation();
                    updatePVPSettings({ hidden: !pvpSettings.hidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {pvpSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="pvp-settings-btn"
                  title="Periodic Volume Profile Settings"
                  aria-label="Periodic Volume Profile Settings"
                  onClick={(e) => {
                    e.stopPropagation();
                    openFRVPSettingsModal('pvp');
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <Settings size={12} />
                </button>
                <button
                  type="button"
                  className="ind-action-btn danger"
                  data-testid="pvp-remove-btn"
                  title="Remove Periodic Volume Profile"
                  aria-label="Remove Periodic Volume Profile"
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePVP();
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}

          {volumeBubbleSettings.enabled && (
            <div
              className={`chart-indicator-status-row${volumeBubbleSettings.hidden ? ' hidden' : ''}`}
              data-testid="indicator-status-volume-bubbles"
              style={{ pointerEvents: 'auto' }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setVolumeBubbleSettingsModalOpen(true);
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  backgroundColor: '#089981',
                  flexShrink: 0,
                  opacity: volumeBubbleSettings.hidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: volumeBubbleSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                  textDecoration: volumeBubbleSettings.hidden ? 'line-through' : 'none',
                }}
              >
                Big Trade Bubbles (
                {resolveEffectiveBubbleMode(volumeBubbleSettings.mode, activeTimeframe).toUpperCase()})
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="vb-hide-btn"
                  title={volumeBubbleSettings.hidden ? 'Show Big Trade Bubbles' : 'Hide Big Trade Bubbles'}
                  aria-label={volumeBubbleSettings.hidden ? 'Show Big Trade Bubbles' : 'Hide Big Trade Bubbles'}
                  onClick={(e) => {
                    e.stopPropagation();
                    updateVolumeBubbleSettings({ hidden: !volumeBubbleSettings.hidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {volumeBubbleSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="vb-settings-btn"
                  title="Big Trade Bubbles Settings"
                  aria-label="Big Trade Bubbles Settings"
                  onClick={(e) => {
                    e.stopPropagation();
                    setVolumeBubbleSettingsModalOpen(true);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <Settings size={12} />
                </button>
                <button
                  type="button"
                  className="ind-action-btn danger"
                  data-testid="vb-remove-btn"
                  title="Remove Big Trade Bubbles"
                  aria-label="Remove Big Trade Bubbles"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleVolumeBubbles();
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

          {chartSettings.showHtfCandles && (() => {
            const htfTfs = resolveEffectiveHtfTimeframes(
              activeTimeframe,
              chartSettings.htfCandlesMode || 'single',
              chartSettings.htfCandlesCustomTimeframes || '4h',
            );
            const htfHidden = Boolean(chartSettings.htfCandlesHidden);
            return (
              <div
                className={`chart-indicator-status-row${htfHidden ? ' hidden' : ''}`}
                data-testid="indicator-status-htf-candles"
                style={{ pointerEvents: 'auto' }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  window.dispatchEvent(new CustomEvent('insiderview:open-htf-settings'));
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    backgroundColor: '#2962FF',
                    flexShrink: 0,
                    opacity: htfHidden ? 0.4 : 1,
                  }}
                />
                <span
                  style={{
                    color: htfHidden ? 'var(--text-muted)' : 'var(--text-primary)',
                    fontWeight: 600,
                    textDecoration: htfHidden ? 'line-through' : 'none',
                  }}
                >
                  HTF Candles
                  {htfTfs.length > 0 ? (
                    <span> ({htfTfs.map(formatHtfTimeframeLabel).join(' · ')})</span>
                  ) : (
                    <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                      (TF &lt; HTF)
                    </span>
                  )}
                </span>
                <div className="indicator-status-actions">
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="htf-hide-btn"
                    title={htfHidden ? 'Show HTF Candles' : 'Hide HTF Candles'}
                    aria-label={htfHidden ? 'Show HTF Candles' : 'Hide HTF Candles'}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!updateChartSettings) return;
                      updateChartSettings({ htfCandlesHidden: !htfHidden });
                      void backendClient.saveChartSettings();
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    {htfHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                  </button>
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="htf-settings-btn"
                    title="HTF Candles Settings"
                    aria-label="HTF Candles Settings"
                    onClick={(e) => {
                      e.stopPropagation();
                      window.dispatchEvent(new CustomEvent('insiderview:open-htf-settings'));
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <Settings size={12} />
                  </button>
                  <button
                    type="button"
                    className="ind-action-btn danger"
                    data-testid="htf-remove-btn"
                    title="Remove HTF Candles"
                    aria-label="Remove HTF Candles"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!updateChartSettings) return;
                      updateChartSettings({ showHtfCandles: false, htfCandlesHidden: false });
                      void backendClient.saveChartSettings();
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            );
          })()}

          {chartSettings.eventsShowEconomic && (() => {
            const econHidden = Boolean(chartSettings.economicNewsHidden);
            const tierLabel =
              chartSettings.economicNewsImpactFilter === 'all'
                ? 'All'
                : chartSettings.economicNewsImpactFilter === 'high_medium'
                  ? 'High+Med'
                  : 'High';
            return (
              <div
                className={`chart-indicator-status-row${econHidden ? ' hidden' : ''}`}
                data-testid="indicator-status-economic-news"
                style={{ pointerEvents: 'auto' }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  window.dispatchEvent(new CustomEvent('insiderview:open-economic-news-settings'));
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    backgroundColor: '#F23645',
                    flexShrink: 0,
                    opacity: econHidden ? 0.4 : 1,
                  }}
                />
                <span
                  style={{
                    color: econHidden ? 'var(--text-muted)' : 'var(--text-primary)',
                    fontWeight: 600,
                    textDecoration: econHidden ? 'line-through' : 'none',
                  }}
                >
                  Economic News ({tierLabel})
                </span>
                <div className="indicator-status-actions">
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="econ-hide-btn"
                    title={econHidden ? 'Show Economic News' : 'Hide Economic News'}
                    aria-label={econHidden ? 'Show Economic News' : 'Hide Economic News'}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!updateChartSettings) return;
                      updateChartSettings({ economicNewsHidden: !econHidden });
                      void backendClient.saveChartSettings();
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    {econHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                  </button>
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="econ-settings-btn"
                    title="Economic News Settings & Calendar"
                    aria-label="Economic News Settings"
                    onClick={(e) => {
                      e.stopPropagation();
                      window.dispatchEvent(new CustomEvent('insiderview:open-economic-news-settings'));
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <Settings size={12} />
                  </button>
                  <button
                    type="button"
                    className="ind-action-btn danger"
                    data-testid="econ-remove-btn"
                    title="Remove Economic News"
                    aria-label="Remove Economic News"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!updateChartSettings) return;
                      updateChartSettings({ eventsShowEconomic: false, economicNewsHidden: false });
                      void backendClient.saveChartSettings();
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            );
          })()}

          {showPeriodsChip && (
            <div
              className={`chart-indicator-status-row${isPeriodsHidden ? ' hidden' : ''}`}
              data-testid="indicator-status-periods"
              style={{ pointerEvents: 'auto' }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                window.dispatchEvent(new CustomEvent('insiderview:open-periods-flyout'));
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  backgroundColor: chartSettings.daySeparatorColor || '#F23645',
                  flexShrink: 0,
                  opacity: isPeriodsHidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: isPeriodsHidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                  textDecoration: isPeriodsHidden ? 'line-through' : 'none',
                }}
              >
                Periods ({periodChipSummary})
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="periods-hide-btn"
                  title={isPeriodsHidden ? 'Show Period Separators' : 'Hide Period Separators'}
                  aria-label={isPeriodsHidden ? 'Show Period Separators' : 'Hide Period Separators'}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!updateChartSettings) return;
                    if (isPeriodsHidden && hiddenPeriodSnapshot) {
                      updateChartSettings(hiddenPeriodSnapshot);
                      setHiddenPeriodSnapshot(null);
                    } else {
                      setHiddenPeriodSnapshot({
                        showPeriodSeparators: chartSettings.showPeriodSeparators,
                        periodSeparatorAutoMode: chartSettings.periodSeparatorAutoMode,
                        showDayBreak: chartSettings.showDayBreak,
                        showWeekBreak: chartSettings.showWeekBreak,
                        showMonthBreak: chartSettings.showMonthBreak,
                        showYearBreak: chartSettings.showYearBreak,
                      });
                      updateChartSettings({
                        showPeriodSeparators: false,
                        periodSeparatorAutoMode: false,
                        showDayBreak: false,
                        showWeekBreak: false,
                        showMonthBreak: false,
                        showYearBreak: false,
                      });
                    }
                    void backendClient.saveChartSettings();
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {isPeriodsHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="periods-settings-btn"
                  title="Period Separators & Key Levels Matrix"
                  aria-label="Period Separators Settings"
                  onClick={(e) => {
                    e.stopPropagation();
                    window.dispatchEvent(new CustomEvent('insiderview:open-periods-flyout'));
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <Settings size={12} />
                </button>
                <button
                  type="button"
                  className="ind-action-btn danger"
                  data-testid="periods-remove-btn"
                  title="Turn Off All Period Separators"
                  aria-label="Remove Period Separators"
                  onClick={(e) => {
                    e.stopPropagation();
                    setHiddenPeriodSnapshot(null);
                    if (!updateChartSettings) return;
                    updateChartSettings({
                      showPeriodSeparators: false,
                      periodSeparatorAutoMode: false,
                      showDayBreak: false,
                      showWeekBreak: false,
                      showMonthBreak: false,
                      showYearBreak: false,
                      showPrevDayHighLow: false,
                      showPrevWeekHighLow: false,
                      showPrevMonthHighLow: false,
                      showPrevYearHighLow: false,
                      showYearVertical: false,
                      showYearHorizontal: false,
                    });
                    void backendClient.saveChartSettings();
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
};
