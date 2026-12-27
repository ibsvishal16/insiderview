import React, { useMemo, useState } from 'react';
import {
  Eye,
  EyeOff,
  Lock,
  Plus,
  Settings,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  formatDrawingInstrumentBadge,
  getDrawingSummaryText,
  getDrawingToolLabel,
  type ChartDrawingObject,
} from '../../chart-engine/drawing-tools';
import { isSameInstrumentId, matchesInstrumentDrawing } from '../../services/cloudSyncClient';
import { useAppStore } from '../../store/useAppStore';

type ObjectTreeScope = 'chart' | 'all';

export const ObjectTreePanel: React.FC = React.memo(() => {
  const drawings = useAppStore((s) => s.drawings);
  const selectedDrawingId = useAppStore((s) => s.selectedDrawingId);
  const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);
  const setEditingDrawingId = useAppStore((s) => s.setEditingDrawingId);
  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const openDeltaProfileSettingsModal = useAppStore((s) => s.openDeltaProfileSettingsModal);
  const removeDrawing = useAppStore((s) => s.removeDrawing);
  const clearDrawings = useAppStore((s) => s.clearDrawings);
  const updateDrawingObject = useAppStore((s) => s.updateDrawingObject);
  const drawingsHidden = useAppStore((s) => s.drawingsHidden);
  const toggleDrawingsHidden = useAppStore((s) => s.toggleDrawingsHidden);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const instruments = useAppStore((s) => s.instruments);
  const setSelectedInstrument = useAppStore((s) => s.setSelectedInstrument);
  const indicators = useAppStore((s) => s.indicators);
  const toggleIndicator = useAppStore((s) => s.toggleIndicator);
  const removeIndicator = useAppStore((s) => s.removeIndicator);
  const openIndicatorSettingsModal = useAppStore((s) => s.openIndicatorSettingsModal);
  const setIndicatorsModalOpen = useAppStore((s) => s.setIndicatorsModalOpen);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const volumeBubbleSettings = useAppStore((s) => s.volumeBubbleSettings);
  const toggleVolumeBubbles = useAppStore((s) => s.toggleVolumeBubbles);
  const setVolumeBubbleSettingsModalOpen = useAppStore((s) => s.setVolumeBubbleSettingsModalOpen);
  const volumeProfileSettings = useAppStore((s) => s.volumeProfileSettings);
  const toggleVolumeProfile = useAppStore((s) => s.toggleVolumeProfile);
  const svpSettings = useAppStore((s) => s.svpSettings);
  const toggleSVP = useAppStore((s) => s.toggleSVP);
  const pvpSettings = useAppStore((s) => s.pvpSettings);
  const togglePVP = useAppStore((s) => s.togglePVP);
  const vdpSettings = useAppStore((s) => s.vdpSettings);
  const toggleVDP = useAppStore((s) => s.toggleVDP);
  const marketProfileSettings = useAppStore((s) => s.marketProfileSettings);
  const toggleMarketProfile = useAppStore((s) => s.toggleMarketProfile);
  const vdtProfileSettings = useAppStore((s) => s.vdtProfileSettings);
  const toggleVdtProfile = useAppStore((s) => s.toggleVdtProfile);
  const updateVdtProfileSettings = useAppStore((s) => s.updateVdtProfileSettings);
  const openVdtProfileSettingsModal = useAppStore((s) => s.openVdtProfileSettingsModal);
  const liquidityRadarSettings = useAppStore((s) => s.liquidityRadarSettings);
  const toggleLiquidityRadar = useAppStore((s) => s.toggleLiquidityRadar);
  const updateLiquidityRadarSettings = useAppStore((s) => s.updateLiquidityRadarSettings);
  const openLiquidityRadarSettingsModal = useAppStore((s) => s.openLiquidityRadarSettingsModal);
  const activePythonOverlays = useAppStore((s) => s.activePythonOverlays);
  const removeActivePythonOverlay = useAppStore((s) => s.removeActivePythonOverlay);
  const compareOverlayConfig = useAppStore((s) => s.compareOverlayConfig);
  const updateCompareOverlayConfig = useAppStore((s) => s.updateCompareOverlayConfig);
  const setCompareModalOpen = useAppStore((s) => s.setCompareModalOpen);

  const [scope, setScope] = useState<ObjectTreeScope>('chart');

  const currentInstrumentKey = selectedInstrumentId || `SYM:${selectedSymbol}`;

  const chartDrawings = useMemo(
    () =>
      drawings.filter((d) =>
        matchesInstrumentDrawing(d.instrumentId, currentInstrumentKey, selectedSymbol),
      ),
    [drawings, currentInstrumentKey, selectedSymbol],
  );

  const displayedDrawings = useMemo(() => {
    const source = scope === 'all' ? drawings : chartDrawings;
    return [...source].sort((a, b) => (b.updatedAtMs ?? b.createdAtMs ?? 0) - (a.updatedAtMs ?? a.createdAtMs ?? 0));
  }, [scope, drawings, chartDrawings]);

  const handleSelectDrawing = (d: ChartDrawingObject) => {
    const belongsToCurrent = matchesInstrumentDrawing(
      d.instrumentId,
      currentInstrumentKey,
      selectedSymbol,
    );
    if (!belongsToCurrent) {
      // Two-pass lookup: canonical provider/product match FIRST so Futures never switches to Spot!
      const badgeSym = formatDrawingInstrumentBadge(d.instrumentId).toUpperCase();
      const targetInst =
        instruments.find((inst) => isSameInstrumentId(inst.id, d.instrumentId)) ??
        instruments.find((inst) => inst.symbol.toUpperCase() === badgeSym);
      if (targetInst) {
        setSelectedInstrument(targetInst);
      }
    }
    setSelectedDrawingId(d.id);
  };

  const handleOpenDrawingSettings = (d: ChartDrawingObject) => {
    handleSelectDrawing(d);
    if (d.tool === 'frvp' || d.tool === 'avp') {
      openFRVPSettingsModal(d.tool);
    } else if (d.tool === 'frdp' || d.tool === 'adp') {
      openDeltaProfileSettingsModal(d.tool, d.id);
    } else if (d.tool === 'frvdt') {
      openVdtProfileSettingsModal();
    } else {
      setEditingDrawingId(d.id);
    }
  };

  const activeOverlays = useMemo(() => {
    const list: Array<{
      id: string;
      name: string;
      color: string;
      visible: boolean;
      onToggle: () => void;
      onSettings?: () => void;
      onRemove: () => void;
    }> = [];
    if (volumeBubbleSettings.enabled) {
      list.push({
        id: 'overlay-big-trade-bubbles',
        name: 'Big Trade Bubbles',
        color: '#22C55E',
        visible: true,
        onToggle: () => toggleVolumeBubbles(),
        onSettings: () => setVolumeBubbleSettingsModalOpen(true),
        onRemove: () => toggleVolumeBubbles(),
      });
    }
    if (chartSettings.showHtfCandles) {
      const hidden = Boolean(chartSettings.htfCandlesHidden);
      list.push({
        id: 'overlay-htf-candles',
        name: `HTF Candles (${chartSettings.htfCandlesMode === 'custom' ? chartSettings.htfCandlesCustomTimeframes || 'Custom' : chartSettings.htfCandlesMode === 'single' ? chartSettings.htfCandlesCustomTimeframes || 'Single' : 'Auto'})`,
        color: '#38BDF8',
        visible: !hidden,
        onToggle: () => updateChartSettings({ htfCandlesHidden: !hidden }),
        onSettings: () => window.dispatchEvent(new CustomEvent('insiderview:open-htf-settings')),
        onRemove: () => updateChartSettings({ showHtfCandles: false, htfCandlesHidden: false }),
      });
    }
    if (chartSettings.showCotSubPane) {
      const hidden = Boolean(chartSettings.cotSubPaneHidden);
      list.push({
        id: 'overlay-cot-subpane',
        name: `COT Sub-Pane (${(chartSettings.cotReportMode || 'legacy').toUpperCase()})`,
        color: '#A855F7',
        visible: !hidden,
        onToggle: () => updateChartSettings({ cotSubPaneHidden: !hidden }),
        onRemove: () => updateChartSettings({ showCotSubPane: false, cotSubPaneHidden: false }),
      });
    }
    if (chartSettings.eventsShowEconomic) {
      list.push({
        id: 'overlay-economic-news',
        name: 'Economic Calendar Events',
        color: '#F59E0B',
        visible: true,
        onToggle: () => updateChartSettings({ eventsShowEconomic: false }),
        onSettings: () => window.dispatchEvent(new CustomEvent('insiderview:open-economic-news-settings')),
        onRemove: () => updateChartSettings({ eventsShowEconomic: false }),
      });
    }
    if (
      chartSettings.showPeriodSeparators ||
      chartSettings.showDayBreak ||
      chartSettings.showWeekBreak ||
      chartSettings.showMonthBreak
    ) {
      list.push({
        id: 'overlay-period-separators',
        name: 'Period Separators',
        color: '#94A3B8',
        visible: true,
        onToggle: () =>
          updateChartSettings({
            showPeriodSeparators: false,
            periodSeparatorAutoMode: false,
            showDayBreak: false,
            showWeekBreak: false,
            showMonthBreak: false,
            showYearBreak: false,
          }),
        onSettings: () => window.dispatchEvent(new CustomEvent('insiderview:open-periods-flyout')),
        onRemove: () =>
          updateChartSettings({
            showPeriodSeparators: false,
            periodSeparatorAutoMode: false,
            showDayBreak: false,
            showWeekBreak: false,
            showMonthBreak: false,
            showYearBreak: false,
          }),
      });
    }
    if (chartSettings.showTradingSessions) {
      list.push({
        id: 'overlay-trading-sessions',
        name: 'Trading Sessions (Killzones)',
        color: '#6366F1',
        visible: true,
        onToggle: () => updateChartSettings({ showTradingSessions: false }),
        onRemove: () => updateChartSettings({ showTradingSessions: false }),
      });
    }
    if (volumeProfileSettings.enabled) {
      list.push({
        id: 'overlay-vrvp',
        name: 'Visible Range Volume Profile (VRVP)',
        color: '#2962FF',
        visible: true,
        onToggle: () => toggleVolumeProfile(),
        onSettings: () => openFRVPSettingsModal('vrvp'),
        onRemove: () => toggleVolumeProfile(),
      });
    }
    if (svpSettings.enabled) {
      list.push({
        id: 'overlay-svp',
        name: 'Session Volume Profile (SVP)',
        color: '#06B6D4',
        visible: true,
        onToggle: () => toggleSVP(),
        onSettings: () => openFRVPSettingsModal('svp'),
        onRemove: () => toggleSVP(),
      });
    }
    if (pvpSettings.enabled) {
      list.push({
        id: 'overlay-pvp',
        name: 'Periodic Volume Profile (PVP)',
        color: '#14B8A6',
        visible: true,
        onToggle: () => togglePVP(),
        onSettings: () => openFRVPSettingsModal('pvp'),
        onRemove: () => togglePVP(),
      });
    }
    if (vdpSettings.enabled) {
      list.push({
        id: 'overlay-vdp',
        name: 'Visible Delta Profile (VDP)',
        color: '#10B981',
        visible: true,
        onToggle: () => toggleVDP(),
        onSettings: () => openDeltaProfileSettingsModal('vdp'),
        onRemove: () => toggleVDP(),
      });
    }
    if (marketProfileSettings.enabled) {
      list.push({
        id: 'overlay-tpo',
        name: 'Market Profile (TPO)',
        color: '#EC4899',
        visible: true,
        onToggle: () => toggleMarketProfile(),
        onRemove: () => toggleMarketProfile(),
      });
    }
    if (vdtProfileSettings.enabled) {
      list.push({
        id: 'overlay-vdt-profile',
        name:
          vdtProfileSettings.scope === 'periodic'
            ? `V·D·T Triple Profile (${vdtProfileSettings.periodicPeriod ?? '1D'})`
            : 'V·D·T Triple Profile (Vol · Delta · Time)',
        color: '#22D3EE',
        visible: !vdtProfileSettings.hidden,
        onToggle: () => updateVdtProfileSettings({ hidden: !vdtProfileSettings.hidden }),
        onSettings: () => openVdtProfileSettingsModal(),
        onRemove: () => toggleVdtProfile(),
      });
    }
    if (liquidityRadarSettings.enabled) {
      list.push({
        id: 'overlay-liquidity-radar',
        name: 'Liquidity Radar (Spoof-Aware DOM & Rails)',
        color: '#36D6B8',
        visible: !liquidityRadarSettings.hidden,
        onToggle: () => updateLiquidityRadarSettings({ hidden: !liquidityRadarSettings.hidden }),
        onSettings: () => openLiquidityRadarSettingsModal(),
        onRemove: () => toggleLiquidityRadar(),
      });
    }
    if (compareOverlayConfig.enabled && compareOverlayConfig.benchmarkSymbol) {
      const hidden = Boolean(compareOverlayConfig.hidden);
      list.push({
        id: 'overlay-compare-symbol',
        name: `Compare: ${compareOverlayConfig.benchmarkSymbol}`,
        color: compareOverlayConfig.color || '#F59E0B',
        visible: !hidden,
        onToggle: () => updateCompareOverlayConfig({ hidden: !hidden }),
        onSettings: () => setCompareModalOpen(true),
        onRemove: () => updateCompareOverlayConfig({ enabled: false, hidden: false }),
      });
    }
    for (const py of activePythonOverlays) {
      list.push({
        id: `overlay-py-${py.scriptId}`,
        name: `Python: ${py.scriptName}`,
        color: '#FBBF24',
        visible: true,
        onToggle: () => removeActivePythonOverlay(py.scriptId),
        onRemove: () => removeActivePythonOverlay(py.scriptId),
      });
    }
    return list;
  }, [
    volumeBubbleSettings.enabled,
    chartSettings.showHtfCandles,
    chartSettings.htfCandlesHidden,
    chartSettings.htfCandlesMode,
    chartSettings.htfCandlesCustomTimeframes,
    chartSettings.showCotSubPane,
    chartSettings.cotSubPaneHidden,
    chartSettings.cotReportMode,
    chartSettings.eventsShowEconomic,
    chartSettings.showPeriodSeparators,
    chartSettings.showDayBreak,
    chartSettings.showWeekBreak,
    chartSettings.showMonthBreak,
    chartSettings.showYearBreak,
    chartSettings.showTradingSessions,
    volumeProfileSettings.enabled,
    svpSettings.enabled,
    pvpSettings.enabled,
    vdpSettings.enabled,
    marketProfileSettings.enabled,
    vdtProfileSettings.enabled,
    vdtProfileSettings.hidden,
    vdtProfileSettings.scope,
    vdtProfileSettings.periodicPeriod,
    liquidityRadarSettings.enabled,
    liquidityRadarSettings.hidden,
    compareOverlayConfig.enabled,
    compareOverlayConfig.hidden,
    compareOverlayConfig.benchmarkSymbol,
    compareOverlayConfig.color,
    activePythonOverlays,
    toggleVolumeBubbles,
    setVolumeBubbleSettingsModalOpen,
    updateChartSettings,
    toggleVolumeProfile,
    toggleSVP,
    togglePVP,
    toggleVDP,
    toggleMarketProfile,
    toggleVdtProfile,
    updateVdtProfileSettings,
    openVdtProfileSettingsModal,
    toggleLiquidityRadar,
    updateLiquidityRadarSettings,
    openLiquidityRadarSettingsModal,
    updateCompareOverlayConfig,
    setCompareModalOpen,
    openFRVPSettingsModal,
    openDeltaProfileSettingsModal,
    removeActivePythonOverlay,
  ]);

  const handleClearScope = () => {
    if (scope === 'all') {
      clearDrawings();
    } else {
      clearDrawings(currentInstrumentKey, selectedSymbol);
    }
  };

  return (
    <div
      data-testid="desktop-object-tree-panel"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflowY: 'auto',
        padding: '10px',
        gap: '12px',
        fontSize: '12px',
      }}
    >
      {/* Scope Switcher + Global Drawing Actions */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '4px',
            padding: '3px',
            borderRadius: '8px',
            background: 'var(--bg-elevated, rgba(255,255,255,0.04))',
            border: '1px solid var(--border-subtle, rgba(255,255,255,0.08))',
          }}
        >
          <button
            type="button"
            data-testid="object-tree-scope-chart"
            onClick={() => setScope('chart')}
            style={{
              padding: '5px 6px',
              borderRadius: '6px',
              border: 'none',
              background: scope === 'chart' ? 'var(--accent-soft, rgba(41,98,255,0.22))' : 'transparent',
              color: scope === 'chart' ? 'var(--accent-primary, #60a5fa)' : 'var(--text-secondary, #94a3b8)',
              fontSize: '11px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            This Chart ({chartDrawings.length})
          </button>
          <button
            type="button"
            data-testid="object-tree-scope-all"
            onClick={() => setScope('all')}
            style={{
              padding: '5px 6px',
              borderRadius: '6px',
              border: 'none',
              background: scope === 'all' ? 'var(--accent-soft, rgba(41,98,255,0.22))' : 'transparent',
              color: scope === 'all' ? 'var(--accent-primary, #60a5fa)' : 'var(--text-secondary, #94a3b8)',
              fontSize: '11px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            All Charts ({drawings.length})
          </button>
        </div>

        {/* Drawings Header Row */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
          <span
            style={{
              fontSize: '10.5px',
              fontWeight: 800,
              letterSpacing: '0.05em',
              textTransform: 'uppercase',
              color: 'var(--text-muted, #94a3b8)',
            }}
          >
            Drawings ({displayedDrawings.length})
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <button
              type="button"
              data-testid="object-tree-toggle-hide-all"
              onClick={toggleDrawingsHidden}
              title={drawingsHidden ? 'Show All Drawings' : 'Hide All Drawings'}
              aria-label={drawingsHidden ? 'Show All Drawings' : 'Hide All Drawings'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '3px 7px',
                borderRadius: '5px',
                border: '1px solid var(--border-subtle, rgba(255,255,255,0.1))',
                background: drawingsHidden ? 'rgba(245,158,11,0.16)' : 'transparent',
                color: drawingsHidden ? '#fbbf24' : 'var(--text-secondary, #cbd5e1)',
                fontSize: '10.5px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {drawingsHidden ? <EyeOff size={12} /> : <Eye size={12} />}
              <span>{drawingsHidden ? 'Hidden' : 'Visible'}</span>
            </button>

            {displayedDrawings.length > 0 && (
              <button
                type="button"
                data-testid="object-tree-clear-all"
                onClick={handleClearScope}
                title={scope === 'all' ? 'Delete all drawings across all symbols' : 'Delete all drawings on this chart'}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '3px',
                  padding: '3px 7px',
                  borderRadius: '5px',
                  border: '1px solid rgba(239,68,68,0.35)',
                  background: 'rgba(239,68,68,0.12)',
                  color: '#f87171',
                  fontSize: '10.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <Trash2 size={11} />
                <span>Clear</span>
              </button>
            )}
          </div>
        </div>

        {/* Drawings List */}
        {displayedDrawings.length === 0 ? (
          <div
            data-testid="object-tree-empty-drawings"
            style={{
              padding: '14px 10px',
              borderRadius: '8px',
              background: 'var(--bg-elevated, rgba(255,255,255,0.03))',
              border: '1px dashed var(--border-subtle, rgba(255,255,255,0.1))',
              color: 'var(--text-muted, #94a3b8)',
              textAlign: 'center',
              fontSize: '11.5px',
              lineHeight: 1.45,
            }}
          >
            <div>
              {scope === 'chart'
                ? `No drawings on ${selectedSymbol}.`
                : 'No drawings saved yet.'}
            </div>
            {scope === 'chart' && drawings.length > 0 && (
              <button
                type="button"
                onClick={() => setScope('all')}
                style={{
                  marginTop: '6px',
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--accent-primary, #60a5fa)',
                  fontSize: '11px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
              >
                View all {drawings.length} drawing{drawings.length > 1 ? 's' : ''}
              </button>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
            {displayedDrawings.map((d) => {
              const isSelected = selectedDrawingId === d.id;
              const isVisible = d.visible !== false;
              const summary = getDrawingSummaryText(d);
              const symBadge = formatDrawingInstrumentBadge(d.instrumentId);
              return (
                <div
                  key={d.id}
                  data-testid={`desktop-object-tree-drawing-${d.id}`}
                  onClick={() => handleSelectDrawing(d)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '6px',
                    padding: '6px 8px',
                    borderRadius: '7px',
                    background: isSelected
                      ? 'var(--accent-soft, rgba(41,98,255,0.18))'
                      : 'var(--bg-elevated, rgba(255,255,255,0.04))',
                    border: `1px solid ${
                      isSelected
                        ? 'var(--accent-primary, #3b82f6)'
                        : 'var(--border-subtle, rgba(255,255,255,0.08))'
                    }`,
                    opacity: isVisible ? 1 : 0.55,
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0, flex: 1 }}>
                    <span
                      style={{
                        width: '8px',
                        height: '8px',
                        borderRadius: '999px',
                        backgroundColor: d.color || '#38bdf8',
                        flexShrink: 0,
                      }}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '5px',
                          fontWeight: 650,
                          color: 'var(--text-primary, #f8fafc)',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {getDrawingToolLabel(d.tool)}
                        </span>
                        {scope === 'all' && (
                          <span
                            style={{
                              fontSize: '9.5px',
                              fontWeight: 700,
                              padding: '1px 4px',
                              borderRadius: '4px',
                              background: 'rgba(148,163,184,0.16)',
                              color: 'var(--text-secondary, #cbd5e1)',
                              flexShrink: 0,
                            }}
                          >
                            {symBadge}
                          </span>
                        )}
                      </div>
                      {summary && (
                        <div
                          style={{
                            fontSize: '10px',
                            color: 'var(--text-muted, #94a3b8)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {summary}
                        </div>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', flexShrink: 0 }}>
                    <button
                      type="button"
                      data-testid={`desktop-object-tree-visible-${d.id}`}
                      title={isVisible ? 'Hide Drawing' : 'Show Drawing'}
                      aria-label={isVisible ? 'Hide Drawing' : 'Show Drawing'}
                      onClick={(e) => {
                        e.stopPropagation();
                        updateDrawingObject(d.id, { visible: !isVisible });
                      }}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: isVisible ? 'var(--text-secondary, #94a3b8)' : '#fbbf24',
                        padding: '3px',
                        borderRadius: '4px',
                        cursor: 'pointer',
                      }}
                    >
                      {isVisible ? <Eye size={12} /> : <EyeOff size={12} />}
                    </button>
                    <button
                      type="button"
                      data-testid={`desktop-object-tree-lock-${d.id}`}
                      title={d.locked ? 'Unlock Drawing' : 'Lock Drawing'}
                      aria-label={d.locked ? 'Unlock Drawing' : 'Lock Drawing'}
                      onClick={(e) => {
                        e.stopPropagation();
                        updateDrawingObject(d.id, { locked: !d.locked });
                      }}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: d.locked ? '#fbbf24' : 'var(--text-secondary, #94a3b8)',
                        padding: '3px',
                        borderRadius: '4px',
                        cursor: 'pointer',
                      }}
                    >
                      {d.locked ? <Lock size={12} /> : <Unlock size={12} />}
                    </button>
                    <button
                      type="button"
                      data-testid={`desktop-object-tree-settings-${d.id}`}
                      title="Drawing Settings"
                      aria-label="Drawing Settings"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenDrawingSettings(d);
                      }}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--text-secondary, #94a3b8)',
                        padding: '3px',
                        borderRadius: '4px',
                        cursor: 'pointer',
                      }}
                    >
                      <Settings size={12} />
                    </button>
                    <button
                      type="button"
                      data-testid={`desktop-object-tree-delete-${d.id}`}
                      title="Delete Drawing"
                      aria-label="Delete Drawing"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeDrawing(d.id);
                      }}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: '#f87171',
                        padding: '3px',
                        borderRadius: '4px',
                        cursor: 'pointer',
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Active Indicators Tree */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          paddingTop: '10px',
          borderTop: '1px solid var(--border-subtle, rgba(255,255,255,0.08))',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span
            style={{
              fontSize: '10.5px',
              fontWeight: 800,
              letterSpacing: '0.05em',
              textTransform: 'uppercase',
              color: 'var(--text-muted, #94a3b8)',
            }}
          >
            Indicators ({indicators.length})
          </span>
          <button
            type="button"
            data-testid="object-tree-add-indicator"
            onClick={() => setIndicatorsModalOpen(true)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '3px',
              border: 'none',
              background: 'transparent',
              color: 'var(--accent-primary, #60a5fa)',
              fontSize: '11px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <Plus size={12} />
            <span>Add</span>
          </button>
        </div>

        {indicators.length === 0 ? (
          <div style={{ fontSize: '11px', color: 'var(--text-muted, #94a3b8)' }}>
            No active indicators on this chart.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {indicators.map((ind) => (
              <div
                key={ind.id}
                data-testid={`desktop-object-tree-indicator-${ind.id}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '6px',
                  padding: '5px 8px',
                  borderRadius: '6px',
                  background: 'var(--bg-elevated, rgba(255,255,255,0.03))',
                  border: '1px solid var(--border-subtle, rgba(255,255,255,0.08))',
                  opacity: ind.enabled ? 1 : 0.55,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                  <span
                    style={{
                      width: '7px',
                      height: '7px',
                      borderRadius: '999px',
                      backgroundColor: ind.color || '#38bdf8',
                      flexShrink: 0,
                    }}
                  />
                  <span
                    style={{
                      fontWeight: 600,
                      color: 'var(--text-primary, #f8fafc)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {ind.name}
                  </span>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', flexShrink: 0 }}>
                  <button
                    type="button"
                    title={ind.enabled ? 'Hide Indicator' : 'Show Indicator'}
                    aria-label={ind.enabled ? 'Hide Indicator' : 'Show Indicator'}
                    onClick={() => toggleIndicator(ind.id)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--text-secondary, #94a3b8)',
                      padding: '3px',
                      cursor: 'pointer',
                    }}
                  >
                    {ind.enabled ? <Eye size={12} /> : <EyeOff size={12} />}
                  </button>
                  <button
                    type="button"
                    data-testid={`desktop-object-tree-indicator-settings-${ind.id}`}
                    title="Indicator Settings"
                    aria-label="Indicator Settings"
                    onClick={() => openIndicatorSettingsModal(ind.id)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--text-secondary, #94a3b8)',
                      padding: '3px',
                      cursor: 'pointer',
                    }}
                  >
                    <Settings size={12} />
                  </button>
                  <button
                    type="button"
                    title="Remove Indicator"
                    aria-label="Remove Indicator"
                    onClick={() => removeIndicator(ind.id)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: '#f87171',
                      padding: '3px',
                      cursor: 'pointer',
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Chart Overlays & Institutional Layers Tree */}
      <div
        data-testid="desktop-object-tree-overlays"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          paddingTop: '10px',
          borderTop: '1px solid var(--border-subtle, rgba(255,255,255,0.08))',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span
            style={{
              fontSize: '10.5px',
              fontWeight: 800,
              letterSpacing: '0.05em',
              textTransform: 'uppercase',
              color: 'var(--text-muted, #94a3b8)',
            }}
          >
            Chart Layers ({activeOverlays.length})
          </span>
        </div>

        {activeOverlays.length === 0 ? (
          <div style={{ fontSize: '11px', color: 'var(--text-muted, #94a3b8)' }}>
            No active chart overlays or institutional layers.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {activeOverlays.map((ov) => (
              <div
                key={ov.id}
                data-testid={`desktop-object-tree-${ov.id}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '6px',
                  padding: '5px 8px',
                  borderRadius: '6px',
                  background: 'var(--bg-elevated, rgba(255,255,255,0.03))',
                  border: '1px solid var(--border-subtle, rgba(255,255,255,0.08))',
                  opacity: ov.visible ? 1 : 0.55,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                  <span
                    style={{
                      width: '7px',
                      height: '7px',
                      borderRadius: '999px',
                      backgroundColor: ov.color,
                      flexShrink: 0,
                    }}
                  />
                  <span
                    style={{
                      fontWeight: 600,
                      color: 'var(--text-primary, #f8fafc)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {ov.name}
                  </span>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', flexShrink: 0 }}>
                  <button
                    type="button"
                    title={ov.visible ? 'Hide Layer' : 'Show Layer'}
                    aria-label={ov.visible ? 'Hide Layer' : 'Show Layer'}
                    onClick={ov.onToggle}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--text-secondary, #94a3b8)',
                      padding: '3px',
                      cursor: 'pointer',
                    }}
                  >
                    {ov.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                  </button>
                  {ov.onSettings && (
                    <button
                      type="button"
                      title="Layer Settings"
                      aria-label="Layer Settings"
                      onClick={ov.onSettings}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--text-secondary, #94a3b8)',
                        padding: '3px',
                        cursor: 'pointer',
                      }}
                    >
                      <Settings size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    title="Disable Layer"
                    aria-label="Disable Layer"
                    onClick={ov.onRemove}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: '#f87171',
                      padding: '3px',
                      cursor: 'pointer',
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
