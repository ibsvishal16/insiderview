import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Settings,
} from 'lucide-react';
import { SolidTrashIcon } from '../../icons/SolidTrashIcon';
import {
  formatHtfTimeframeLabel,
  resolveEffectiveHtfTimeframes,
  type ChartDrawingObject,
} from '../../../chart-engine';
import { backendClient } from '../../../services/backend-client';
import { useAppStore } from '../../../store/useAppStore';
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
  const selectedIndicatorId = useAppStore((s) => s.selectedIndicatorId);
  const selectedVolumeProfileId = useAppStore((s) => s.selectedVolumeProfileId);
  const setSelectedIndicatorId = useAppStore((s) => s.setSelectedIndicatorId);
  const setSelectedVolumeProfileId = useAppStore((s) => s.setSelectedVolumeProfileId);
  const compareOverlayEnabled = useAppStore((s) => s.compareOverlayConfig.enabled);
  const vrvpEnabled = useAppStore((s) => s.volumeProfileSettings.enabled);
  const vdpEnabled = useAppStore((s) => s.vdpSettings.enabled);
  const isMarketProfileActive = useAppStore((s) => s.isMarketProfileActive);
  const divergenceMarkersEnabled = useAppStore((s) => s.orderflowMarkersSettings.divergenceMarkersEnabled);
  const hvnProfileEnabled = useAppStore((s) => s.orderflowMarkersSettings.hvnProfileEnabled);
  const imbalanceLevelsEnabled = useAppStore((s) => s.orderflowMarkersSettings.imbalanceLevelsEnabled);
  const heavyAbsorptionEnabled = useAppStore((s) => s.orderflowMarkersSettings.heavyAbsorptionEnabled);

  const [isStackCollapsed, setIsStackCollapsed] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('insiderview.indicatorStackCollapsed') === '1';
    } catch {
      return false;
    }
  });

  const toggleStackCollapsed = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsStackCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('insiderview.indicatorStackCollapsed', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const selectBuiltInOverlay = (overlayToken: string) => {
    setSelectedIndicatorId(overlayToken);
    setSelectedDrawingId(null);
    setSelectedVolumeProfileId(null);
  };

  const selectVolumeProfileOverlay = (target: 'svp' | 'pvp') => {
    setSelectedVolumeProfileId(target);
    setSelectedIndicatorId(null);
    setSelectedDrawingId(null);
  };

  const [hiddenPeriodSnapshot, setHiddenPeriodSnapshot] = useState<{
    showPeriodSeparators: boolean;
    showDayBreak: boolean;
    showWeekBreak: boolean;
    showMonthBreak: boolean;
  } | null>(null);

  const vdtProfileEnabled = useAppStore((s) => s.vdtProfileSettings.enabled);
  const liquidityRadarEnabled = useAppStore((s) => s.liquidityRadarSettings.enabled);
  const fiftyTwoWeekEnabled = useAppStore((s) => s.fiftyTwoWeekSettings.enabled);
  const cprEnabled = useAppStore((s) => s.cprPivotsSettings.enabled);
  const prevHlcEnabled = useAppStore((s) => s.prevHighLowSettings.enabled);
  const orbEnabled = useAppStore((s) => s.orbSettings.enabled);
  const bosChochEnabled = useAppStore((s) => s.bosChochSettings.enabled);
  const fvgEnabled = useAppStore((s) => s.fvgSettings.enabled);
  const obEqhlEnabled = useAppStore((s) => s.obEqhlSettings.enabled);
  const autoSrEnabled = useAppStore((s) => s.autoSrSettings.enabled);
  const autoFibEnabled = useAppStore((s) => s.autoFibSettings.enabled);
  const candlePatternsEnabled = useAppStore((s) => s.candlePatternsSettings.enabled);
  const linRegChannelEnabled = useAppStore((s) => s.linRegChannelSettings.enabled);
  const zigZagEnabled = useAppStore((s) => s.zigZagSettings.enabled);
  const openVdtProfileSettingsModal = useAppStore((s) => s.openVdtProfileSettingsModal);
  const updateDrawingObject = useAppStore((s) => s.updateDrawingObject);

  const hasLivePeriods = Boolean(
    chartSettings.showPeriodSeparators ||
      chartSettings.showDayBreak ||
      chartSettings.showWeekBreak ||
      chartSettings.showMonthBreak,
  );
  const showPeriodsChip = hasLivePeriods || hiddenPeriodSnapshot !== null;
  const isPeriodsHidden = !hasLivePeriods && hiddenPeriodSnapshot !== null;

  const periodTokens: string[] = [];
  const sepSource = hasLivePeriods
    ? chartSettings.showPeriodSeparators
    : Boolean(hiddenPeriodSnapshot?.showPeriodSeparators);
  if (sepSource) {
    if (chartSettings.showDayVertical || chartSettings.showDayHorizontal) periodTokens.push('DO');
    if (chartSettings.showWeekVertical || chartSettings.showWeekHorizontal) periodTokens.push('WO');
    if (chartSettings.showMonthVertical || chartSettings.showMonthHorizontal) periodTokens.push('MO');
  }
  if (chartSettings.showDayBreak || hiddenPeriodSnapshot?.showDayBreak) periodTokens.push('DB');
  if (chartSettings.showWeekBreak || hiddenPeriodSnapshot?.showWeekBreak) periodTokens.push('WB');
  if (chartSettings.showMonthBreak || hiddenPeriodSnapshot?.showMonthBreak) periodTokens.push('MB');

  const periodChipSummary =
    periodTokens.length > 0
      ? periodTokens.slice(0, 4).join(' · ') + (periodTokens.length > 4 ? ` +${periodTokens.length - 4}` : '')
      : 'Active';

  const hasStandardLegend =
    chartSettings.statusShowIndicatorTitles ||
    chartSettings.statusShowIndicatorInputs ||
    chartSettings.statusShowIndicatorValues;
  const totalActiveIndicatorRows =
    (hasStandardLegend ? indicators.length : 0) +
    (compareOverlayEnabled ? 1 : 0) +
    (svpSettings.enabled ? 1 : 0) +
    (pvpSettings.enabled ? 1 : 0) +
    (volumeBubbleSettings.enabled ? 1 : 0) +
    (visibleDrawings.some((d) => d.tool === 'frdp') ? 1 : 0) +
    (visibleDrawings.some((d) => d.tool === 'frvdt') ? 1 : 0) +
    (visibleDrawings.some((d) => d.tool === 'adp') ? 1 : 0) +
    (visibleDrawings.some((d) => d.tool === 'avp') ? 1 : 0) +
    (chartSettings.showHtfCandles ? 1 : 0) +
    (chartSettings.eventsShowEconomic ? 1 : 0) +
    (showPeriodsChip ? 1 : 0) +
    (vrvpEnabled ? 1 : 0) +
    (vdpEnabled ? 1 : 0) +
    (vdtProfileEnabled ? 1 : 0) +
    (liquidityRadarEnabled ? 1 : 0) +
    (fiftyTwoWeekEnabled ? 1 : 0) +
    (cprEnabled ? 1 : 0) +
    (prevHlcEnabled ? 1 : 0) +
    (orbEnabled ? 1 : 0) +
    (bosChochEnabled ? 1 : 0) +
    (fvgEnabled ? 1 : 0) +
    (obEqhlEnabled ? 1 : 0) +
    (autoSrEnabled ? 1 : 0) +
    (autoFibEnabled ? 1 : 0) +
    (candlePatternsEnabled ? 1 : 0) +
    (linRegChannelEnabled ? 1 : 0) +
    (zigZagEnabled ? 1 : 0) +
    (isMarketProfileActive ? 1 : 0) +
    (divergenceMarkersEnabled ? 1 : 0) +
    (hvnProfileEnabled ? 1 : 0) +
    (imbalanceLevelsEnabled ? 1 : 0) +
    (heavyAbsorptionEnabled ? 1 : 0);

  const effectiveCollapsed = isStackCollapsed && totalActiveIndicatorRows >= 1;
  const showCollapseToggle = totalActiveIndicatorRows >= 1;

  return (
        <div
          className="chart-left-indicator-stack"
          data-testid="chart-left-indicator-stack"
          style={{
            position: 'absolute',
            top:
              (chartSettings.tradingShowBuySellButtons ?? true) && isPaperBuySellWidgetOpen
                ? 80
                : isFootprintActive && isCandleVisible
                  ? 62
                  : 34,
            left: (plotBounds.left || 0) + 10,
            zIndex: 14,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: 4,
            pointerEvents: 'none',
          }}
        >
          <div
            data-testid="indicator-stack-items"
            style={{
              display: effectiveCollapsed ? 'none' : 'flex',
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
              className={`chart-indicator-status-row${svpSettings.hidden ? ' hidden' : ''}${selectedVolumeProfileId === 'svp' ? ' selected' : ''}`}
              data-testid="indicator-status-svp"
              aria-selected={selectedVolumeProfileId === 'svp'}
              title="Click to select (press Delete to remove), Double-click for settings"
              style={{ pointerEvents: 'auto' }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                selectVolumeProfileOverlay('svp');
              }}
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
                  textDecoration: 'none',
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
                  <SolidTrashIcon size={12} />
                </button>
              </div>
            </div>
          )}

          {pvpSettings.enabled && (
            <div
              className={`chart-indicator-status-row${pvpSettings.hidden ? ' hidden' : ''}${selectedVolumeProfileId === 'pvp' ? ' selected' : ''}`}
              data-testid="indicator-status-pvp"
              aria-selected={selectedVolumeProfileId === 'pvp'}
              title="Click to select (press Delete to remove), Double-click for settings"
              style={{ pointerEvents: 'auto' }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                selectVolumeProfileOverlay('pvp');
              }}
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
                  textDecoration: 'none',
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
                  <SolidTrashIcon size={12} />
                </button>
              </div>
            </div>
          )}

          {volumeBubbleSettings.enabled && (
            <div
              className={`chart-indicator-status-row${volumeBubbleSettings.hidden ? ' hidden' : ''}${selectedIndicatorId === '__overlay:volume_bubbles' ? ' selected' : ''}`}
              data-testid="indicator-status-volume-bubbles"
              aria-selected={selectedIndicatorId === '__overlay:volume_bubbles'}
              title="Click to select (press Delete to remove), Double-click for settings"
              style={{ pointerEvents: 'auto' }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                selectBuiltInOverlay('__overlay:volume_bubbles');
              }}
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
                  textDecoration: 'none',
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
                  <SolidTrashIcon size={12} />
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
                className={`chart-indicator-status-row${frdpSettings.hidden ? ' hidden' : ''}${selectedDrawing?.tool === 'frdp' ? ' selected' : ''}`}
                data-testid="indicator-status-frdp"
                aria-selected={selectedDrawing?.tool === 'frdp'}
                title="Click to select (press Delete to remove), Double-click for settings"
                style={{ pointerEvents: 'auto' }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (targetFrdp) {
                    setSelectedDrawingId(targetFrdp.id);
                    setSelectedIndicatorId(null);
                    setSelectedVolumeProfileId(null);
                  }
                }}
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
                    textDecoration: 'none',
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
                    <SolidTrashIcon size={12} />
                  </button>
                </div>
              </div>
            );
          })()}

          {visibleDrawings.some((d) => d.tool === 'frvdt') && (() => {
            const activeFrvdtList = visibleDrawings.filter((d) => d.tool === 'frvdt');
            const targetFrvdt =
              selectedDrawing?.tool === 'frvdt'
                ? selectedDrawing
                : activeFrvdtList[0];
            const frvdtCount = activeFrvdtList.length;
            const allHidden = activeFrvdtList.length > 0 && activeFrvdtList.every((d) => d.visible === false);
            return (
              <div
                className={`chart-indicator-status-row${allHidden ? ' hidden' : ''}${selectedDrawing?.tool === 'frvdt' ? ' selected' : ''}`}
                data-testid="indicator-status-frvdt"
                aria-selected={selectedDrawing?.tool === 'frvdt'}
                title="Click to select (press Delete to remove), Double-click for V·D·T settings"
                style={{ pointerEvents: 'auto' }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (targetFrvdt) {
                    setSelectedDrawingId(targetFrvdt.id);
                    setSelectedIndicatorId(null);
                    setSelectedVolumeProfileId(null);
                  }
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  openVdtProfileSettingsModal();
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: 'linear-gradient(135deg, #22D3EE, #34D399, #A78BFA)',
                    flexShrink: 0,
                    opacity: allHidden ? 0.4 : 1,
                  }}
                />
                <span
                  style={{
                    color: allHidden ? 'var(--text-muted)' : 'var(--text-primary)',
                    fontWeight: 600,
                  }}
                >
                  Fixed Range V·D·T{frvdtCount > 1 ? ` (${frvdtCount})` : ''}
                </span>
                <div className="indicator-status-actions">
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="frvdt-hide-btn"
                    title={allHidden ? 'Show Fixed Range V·D·T Profile' : 'Hide Fixed Range V·D·T Profile'}
                    aria-label={allHidden ? 'Show Fixed Range V·D·T Profile' : 'Hide Fixed Range V·D·T Profile'}
                    onClick={(e) => {
                      e.stopPropagation();
                      const nextVisible = allHidden;
                      activeFrvdtList.forEach((d) => updateDrawingObject(d.id, { visible: nextVisible }));
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    {allHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                  </button>
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="frvdt-settings-btn"
                    title="V·D·T Profile Settings"
                    aria-label="V·D·T Profile Settings"
                    onClick={(e) => {
                      e.stopPropagation();
                      openVdtProfileSettingsModal();
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <Settings size={12} />
                  </button>
                  <button
                    type="button"
                    className="ind-action-btn danger"
                    data-testid="frvdt-remove-btn"
                    title="Remove Fixed Range V·D·T Profile"
                    aria-label="Remove Fixed Range V·D·T Profile"
                    onClick={(e) => {
                      e.stopPropagation();
                      activeFrvdtList.forEach((d) => removeDrawing(d.id));
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <SolidTrashIcon size={12} />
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
                className={`chart-indicator-status-row${adpSettings.hidden ? ' hidden' : ''}${selectedDrawing?.tool === 'adp' ? ' selected' : ''}`}
                data-testid="indicator-status-adp"
                aria-selected={selectedDrawing?.tool === 'adp'}
                title="Click to select (press Delete to remove), Double-click for settings"
                style={{ pointerEvents: 'auto' }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (targetAdp) {
                    setSelectedDrawingId(targetAdp.id);
                    setSelectedIndicatorId(null);
                    setSelectedVolumeProfileId(null);
                  }
                }}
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
                    textDecoration: 'none',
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
                    <SolidTrashIcon size={12} />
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
              className={`chart-indicator-status-row${avpSettings.hidden ? ' hidden' : ''}${selectedDrawing?.tool === 'avp' ? ' selected' : ''}`}
              data-testid="indicator-status-avp"
              aria-selected={selectedDrawing?.tool === 'avp'}
              title="Click to select (press Delete to remove), Double-click for settings"
              style={{ pointerEvents: 'auto' }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (targetAvp) {
                  setSelectedDrawingId(targetAvp.id);
                  setSelectedIndicatorId(null);
                  setSelectedVolumeProfileId(null);
                }
              }}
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
                  textDecoration: 'none',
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
                  <SolidTrashIcon size={12} />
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
                className={`chart-indicator-status-row${htfHidden ? ' hidden' : ''}${selectedIndicatorId === '__overlay:htf_candles' ? ' selected' : ''}`}
                data-testid="indicator-status-htf-candles"
                aria-selected={selectedIndicatorId === '__overlay:htf_candles'}
                title="Click to select (press Delete to remove), Double-click for settings"
                style={{ pointerEvents: 'auto' }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  selectBuiltInOverlay('__overlay:htf_candles');
                }}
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
                    textDecoration: 'none',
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
                    <SolidTrashIcon size={12} />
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
                className={`chart-indicator-status-row${econHidden ? ' hidden' : ''}${selectedIndicatorId === '__overlay:economic_news' ? ' selected' : ''}`}
                data-testid="indicator-status-economic-news"
                aria-selected={selectedIndicatorId === '__overlay:economic_news'}
                title="Click to select (press Delete to remove), Double-click for settings"
                style={{ pointerEvents: 'auto' }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  selectBuiltInOverlay('__overlay:economic_news');
                }}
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
                    textDecoration: 'none',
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
                    <SolidTrashIcon size={12} />
                  </button>
                </div>
              </div>
            );
          })()}

          {showPeriodsChip && (
            <div
              className={`chart-indicator-status-row${isPeriodsHidden ? ' hidden' : ''}${selectedIndicatorId === '__overlay:periods' ? ' selected' : ''}`}
              data-testid="indicator-status-periods"
              aria-selected={selectedIndicatorId === '__overlay:periods'}
              title="Click to select (press Delete to remove), Double-click for settings"
              style={{ pointerEvents: 'auto' }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                selectBuiltInOverlay('__overlay:periods');
              }}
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
                  textDecoration: 'none',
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
                      updateChartSettings({
                        ...hiddenPeriodSnapshot,
                        periodSeparatorAutoMode: false,
                        showYearBreak: false,
                      });
                      setHiddenPeriodSnapshot(null);
                    } else {
                      setHiddenPeriodSnapshot({
                        showPeriodSeparators: chartSettings.showPeriodSeparators,
                        showDayBreak: chartSettings.showDayBreak,
                        showWeekBreak: chartSettings.showWeekBreak,
                        showMonthBreak: chartSettings.showMonthBreak,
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
                  title="Period Separators"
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
                  <SolidTrashIcon size={12} />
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

          {showCollapseToggle && (
            <button
              type="button"
              className={`chart-indicator-collapse-btn${effectiveCollapsed ? ' collapsed' : ''}`}
              data-testid="indicator-stack-collapse-toggle"
              aria-expanded={!effectiveCollapsed}
              title={
                effectiveCollapsed
                  ? totalActiveIndicatorRows > 1
                    ? `Show indicator legend (${totalActiveIndicatorRows})`
                    : 'Show indicator legend'
                  : 'Hide indicator legend'
              }
              aria-label={
                effectiveCollapsed
                  ? 'Show indicator legend'
                  : 'Hide indicator legend'
              }
              onMouseDown={(e) => e.stopPropagation()}
              onClick={toggleStackCollapsed}
            >
              {effectiveCollapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
              {effectiveCollapsed && totalActiveIndicatorRows > 1 && (
                <span data-testid="indicator-stack-count">{totalActiveIndicatorRows}</span>
              )}
            </button>
          )}
        </div>
  );
};
