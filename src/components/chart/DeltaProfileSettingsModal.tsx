import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import { useAppStore } from '../../store/useAppStore';
import {
  DEFAULT_ADP_SETTINGS,
  DEFAULT_FRDP_SETTINGS,
  DEFAULT_VDP_SETTINGS,
  type DeltaProfileDisplayMode,
  type DeltaProfileRowLayout,
  type DeltaProfileScopeMode,
  type DeltaProfileSettings,
} from '../../types/market';
import { TradingViewColorPicker } from '../common/TradingViewColorPicker';

type DeltaProfileTabId = 'inputs' | 'style' | 'statistics' | 'coordinates';

export const DeltaProfileSettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isDeltaProfileSettingsModalOpen);
  const target = useAppStore((s) => s.deltaProfileSettingsModalTarget);
  const selectedDrawingId = useAppStore((s) => s.selectedDeltaProfileDrawingId);
  const closeDeltaProfileSettingsModal = useAppStore((s) => s.closeDeltaProfileSettingsModal);

  const adpSettings = useAppStore((s) => s.adpSettings);
  const frdpSettings = useAppStore((s) => s.frdpSettings);
  const vdpSettings = useAppStore((s) => s.vdpSettings);
  const updateADPSettings = useAppStore((s) => s.updateADPSettings);
  const updateFRDPSettings = useAppStore((s) => s.updateFRDPSettings);
  const updateVDPSettings = useAppStore((s) => s.updateVDPSettings);

  const drawings = useAppStore((s) => s.drawings);
  const candles = useAppStore((s) => s.candles);
  const updateDrawing = useAppStore((s) => s.updateDrawing);

  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';

  const isVdp = target === 'vdp';
  const isAdp = target === 'adp';
  const toolTitle = isVdp
    ? 'Delta Profile Indicator (Quantitative Orderflow)'
    : isAdp
      ? 'Anchored Delta Profile'
      : 'Fixed Range Delta Profile';

  const globalSettings = isVdp ? vdpSettings : isAdp ? adpSettings : frdpSettings;
  const selectedDrawing =
    drawings.find((d) => d.id === selectedDrawingId) ??
    (!isVdp ? drawings.find((d) => d.tool === (isAdp ? 'adp' : 'frdp')) : undefined);

  // Local draft state initialized when modal opens
  const [localDraft, setLocalDraft] = useState<DeltaProfileSettings>({
    ...(isVdp ? DEFAULT_VDP_SETTINGS : isAdp ? DEFAULT_ADP_SETTINGS : DEFAULT_FRDP_SETTINGS),
  });
  const [activeTab, setActiveTab] = useState<DeltaProfileTabId>('inputs');

  const findNearestCandleIndex = (timeSec: number): number => {
    if (!candles.length) return 0;
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < candles.length; i++) {
      const diff = Math.abs(Math.floor(candles[i].openTimeMs / 1000) - timeSec);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  useEffect(() => {
    if (isOpen) {
      const nextDraft: DeltaProfileSettings = { ...globalSettings };
      if (!isVdp && selectedDrawing && selectedDrawing.points.length > 0 && candles.length > 0) {
        nextDraft.coordinateBar1 = findNearestCandleIndex(selectedDrawing.points[0].timeSec);
        if (selectedDrawing.points.length >= 2) {
          nextDraft.coordinateBar2 = findNearestCandleIndex(selectedDrawing.points[1].timeSec);
        }
      }
      setLocalDraft(nextDraft);
      setActiveTab('inputs');
    }
  }, [isOpen, globalSettings, isVdp, selectedDrawing?.id]);

  const { cardRef: modalRef, dragStyle, headerDragProps } = useDraggableModal(isOpen);

  if (!isOpen) return null;

  const handleSave = () => {
    if (isVdp) {
      updateVDPSettings(localDraft);
    } else if (isAdp) {
      updateADPSettings(localDraft);
    } else {
      updateFRDPSettings(localDraft);
    }

    if (!isVdp && selectedDrawing) {
      let nextPoints = selectedDrawing.points;
      if (candles.length > 0 && typeof localDraft.coordinateBar1 === 'number') {
        const idx1 = Math.max(0, Math.min(candles.length - 1, Math.round(localDraft.coordinateBar1)));
        const c1 = candles[idx1];
        if (!isAdp && selectedDrawing.points.length >= 2 && typeof localDraft.coordinateBar2 === 'number') {
          const idx2 = Math.max(0, Math.min(candles.length - 1, Math.round(localDraft.coordinateBar2)));
          const loIdx = Math.min(idx1, idx2);
          const hiIdx = Math.max(idx1, idx2);
          let pHigh = candles[loIdx].high;
          let pLow = candles[loIdx].low;
          for (let i = loIdx + 1; i <= hiIdx; i++) {
            if (candles[i].high > pHigh) pHigh = candles[i].high;
            if (candles[i].low < pLow) pLow = candles[i].low;
          }
          nextPoints = [
            { timeSec: Math.floor(candles[loIdx].openTimeMs / 1000), price: pHigh },
            { timeSec: Math.floor(candles[hiIdx].openTimeMs / 1000), price: pLow },
          ];
        } else if (c1) {
          const nextTimeSec = Math.floor(c1.openTimeMs / 1000);
          if (selectedDrawing.points[0]?.timeSec !== nextTimeSec) {
            nextPoints = [
              { timeSec: nextTimeSec, price: selectedDrawing.points[0]?.price ?? c1.close },
              ...selectedDrawing.points.slice(1),
            ];
          }
        }
      }
      if (nextPoints !== selectedDrawing.points) {
        updateDrawing(selectedDrawing.id, nextPoints);
      }
    }

    closeDeltaProfileSettingsModal();
  };

  const handleReset = () => {
    const defaults = isVdp
      ? { ...DEFAULT_VDP_SETTINGS, enabled: localDraft.enabled }
      : isAdp
        ? DEFAULT_ADP_SETTINGS
        : DEFAULT_FRDP_SETTINGS;
    setLocalDraft({
      ...defaults,
      hidden: localDraft.hidden,
      coordinateBar1: localDraft.coordinateBar1,
      coordinateBar2: localDraft.coordinateBar2,
    });
  };

  const themeColors = {
    cardBg: isDark ? '#0B0E14' : '#FFFFFF',
    headerBg: isDark ? '#131722' : '#F8FAFC',
    border: isDark ? '#1E222D' : '#E0E3EB',
    subBorder: isDark ? '#2A2E39' : '#D1D4DC',
    text: isDark ? '#E0E3EB' : '#131722',
    subText: isDark ? '#848E9C' : '#555A65',
    inputBg: isDark ? '#131722' : '#FFFFFF',
    inputBorder: isDark ? '#2A2E39' : '#D1D4DC',
    inputText: isDark ? '#E0E3EB' : '#131722',
    tabActiveIndicator: '#22C55E',
    tabActiveText: isDark ? '#FFFFFF' : '#131722',
    footerBg: isDark ? '#131722' : '#F8FAFC',
    btnBg: isDark ? '#1E222D' : '#F0F3FA',
    btnText: isDark ? '#E0E3EB' : '#131722',
    btnBorder: isDark ? '#2A2E39' : '#D1D4DC',
    btnOkBg: '#22C55E',
    btnOkText: '#FFFFFF',
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-testid="delta-profile-settings-modal"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 9999,
        backdropFilter: 'blur(2px)',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) closeDeltaProfileSettingsModal();
      }}
    >
      <div
        ref={modalRef}
        data-testid="delta-profile-settings-card"
        style={{
          width: 480,
          maxHeight: '85vh',
          backgroundColor: themeColors.cardBg,
          border: `1px solid ${themeColors.border}`,
          borderRadius: 8,
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 20px 40px rgba(0,0,0,0.4)',
          overflow: 'hidden',
          color: themeColors.text,
          fontFamily: 'var(--font-ui)',
          fontSize: 13,
          ...dragStyle,
        }}
      >
        {/* Header (Movable) */}
        <div
          data-testid="delta-profile-settings-header"
          onMouseDown={headerDragProps.onMouseDown}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 18px',
            backgroundColor: themeColors.headerBg,
            borderBottom: `1px solid ${themeColors.border}`,
            ...headerDragProps.style,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: '50%',
                backgroundColor: '#22C55E',
              }}
            />
            <span style={{ fontWeight: 600, fontSize: 14 }}>{toolTitle}</span>
          </div>
          <button
            type="button"
            data-testid="delta-profile-settings-close-btn"
            onClick={closeDeltaProfileSettingsModal}
            style={{
              background: 'none',
              border: 'none',
              color: themeColors.subText,
              cursor: 'pointer',
              padding: 4,
              display: 'flex',
              alignItems: 'center',
              borderRadius: 4,
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Tabs */}
        <div
          style={{
            display: 'flex',
            borderBottom: `1px solid ${themeColors.border}`,
            padding: '0 16px',
            backgroundColor: themeColors.headerBg,
            gap: 16,
          }}
        >
          {(isVdp ? (['inputs', 'style'] as DeltaProfileTabId[]) : (['inputs', 'style', 'coordinates'] as DeltaProfileTabId[])).map((tab) => {
            const isActive = activeTab === tab;
            const labels: Record<DeltaProfileTabId, string> = {
              inputs: 'Inputs',
              style: 'Style',
              statistics: 'Statistics',
              coordinates: 'Coordinates',
            };
            return (
              <button
                key={tab}
                type="button"
                data-testid={`delta-profile-tab-${tab}`}
                onClick={() => setActiveTab(tab)}
                style={{
                  padding: '10px 4px',
                  background: 'none',
                  border: 'none',
                  borderBottom: isActive ? `2px solid ${themeColors.tabActiveIndicator}` : '2px solid transparent',
                  color: isActive ? themeColors.tabActiveText : themeColors.subText,
                  fontWeight: 600,
                  cursor: 'pointer',
                  fontSize: 13,
                }}
              >
                {labels[tab]}
              </button>
            );
          })}
        </div>

        {/* Tab Content */}
        <div style={{ padding: '16px 20px', overflowY: 'auto', flex: 1 }}>
          {activeTab === 'inputs' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
              {isVdp && (
                <>
                  {/* Scope Mode */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontWeight: 600 }}>Profile Scope</div>
                      <div style={{ fontSize: 11, color: themeColors.subText }}>
                        Viewport range, daily trading session, or periodic blocks
                      </div>
                    </div>
                    <select
                      data-testid="delta-profile-scope-select"
                      value={localDraft.scopeMode || 'visible'}
                      onChange={(e) =>
                        setLocalDraft((d) => ({
                          ...d,
                          scopeMode: e.target.value as DeltaProfileScopeMode,
                        }))
                      }
                      style={{
                        backgroundColor: themeColors.inputBg,
                        color: themeColors.inputText,
                        border: `1px solid ${themeColors.inputBorder}`,
                        borderRadius: 4,
                        padding: '6px 10px',
                        fontSize: 12,
                        cursor: 'pointer',
                      }}
                    >
                      <option value="visible">Visible Range</option>
                      <option value="session">Daily Session</option>
                      <option value="periodic">Periodic Multi-Block</option>
                    </select>
                  </div>

                  {localDraft.scopeMode === 'periodic' && (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontWeight: 600 }}>Periodic Interval</span>
                      <select
                        data-testid="delta-profile-period-select"
                        value={localDraft.periodicInterval || '4h'}
                        onChange={(e) =>
                          setLocalDraft((d) => ({
                            ...d,
                            periodicInterval: e.target.value as '1h' | '4h' | '1D' | '1W',
                          }))
                        }
                        style={{
                          backgroundColor: themeColors.inputBg,
                          color: themeColors.inputText,
                          border: `1px solid ${themeColors.inputBorder}`,
                          borderRadius: 4,
                          padding: '6px 10px',
                          fontSize: 12,
                        }}
                      >
                        <option value="1h">1 Hour</option>
                        <option value="4h">4 Hours</option>
                        <option value="1D">1 Day</option>
                        <option value="1W">1 Week</option>
                      </select>
                    </div>
                  )}

                  {localDraft.scopeMode === 'session' && (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontWeight: 600 }}>Session Boundary</span>
                      <select
                        data-testid="delta-profile-timezone-select"
                        value={localDraft.sessionTimezone || 'UTC'}
                        onChange={(e) =>
                          setLocalDraft((d) => ({ ...d, sessionTimezone: e.target.value }))
                        }
                        style={{
                          backgroundColor: themeColors.inputBg,
                          color: themeColors.inputText,
                          border: `1px solid ${themeColors.inputBorder}`,
                          borderRadius: 4,
                          padding: '6px 10px',
                          fontSize: 12,
                        }}
                      >
                        <option value="UTC">UTC (00:00 UTC)</option>
                        <option value="Exchange">Exchange Auto</option>
                        <option value="Asia/Kolkata">NSE / IST (09:15 IST)</option>
                        <option value="America/New_York">New York (EST)</option>
                        <option value="Europe/London">London (GMT)</option>
                      </select>
                    </div>
                  )}

                  {/* Mathematical Formula / Display Mode */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontWeight: 600 }}>Formula & Visualization</div>
                      <div style={{ fontSize: 11, color: themeColors.subText }}>
                        Net Δ, Butterfly Bid/Ask, Δ% Conviction, or Cumulative Curve
                      </div>
                    </div>
                    <select
                      data-testid="delta-profile-display-mode-select"
                      value={localDraft.displayMode || 'net_delta'}
                      onChange={(e) =>
                        setLocalDraft((d) => ({
                          ...d,
                          displayMode: e.target.value as DeltaProfileDisplayMode,
                        }))
                      }
                      style={{
                        backgroundColor: themeColors.inputBg,
                        color: themeColors.inputText,
                        border: `1px solid ${themeColors.inputBorder}`,
                        borderRadius: 4,
                        padding: '6px 10px',
                        fontSize: 12,
                        cursor: 'pointer',
                      }}
                    >
                      <option value="net_delta">Net Delta (Ask − Bid)</option>
                      <option value="bid_ask_butterfly">Mirrored Bid / Ask Butterfly</option>
                      <option value="delta_pct">Delta % Conviction (|Δ|/V)</option>
                      <option value="cumulative">Cumulative Price-Level Delta</option>
                    </select>
                  </div>
                </>
              )}

              {/* Row Layout (Available for VDP, FRDP & ADP) */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Row Binning Mode</div>
                  <div style={{ fontSize: 11, color: themeColors.subText }}>
                    Adaptive target rows or fixed ticks per row
                  </div>
                </div>
                <select
                  data-testid="delta-profile-row-layout-select"
                  value={localDraft.rowLayout || 'auto_rows'}
                  onChange={(e) =>
                    setLocalDraft((d) => ({
                      ...d,
                      rowLayout: e.target.value as DeltaProfileRowLayout,
                    }))
                  }
                  style={{
                    backgroundColor: themeColors.inputBg,
                    color: themeColors.inputText,
                    border: `1px solid ${themeColors.inputBorder}`,
                    borderRadius: 4,
                    padding: '6px 10px',
                    fontSize: 12,
                  }}
                >
                  <option value="auto_rows">Auto Target Rows</option>
                  <option value="ticks_per_row">Fixed Ticks / Row</option>
                </select>
              </div>

              {(localDraft.rowLayout ?? 'auto_rows') === 'auto_rows' && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>Target Row Count</div>
                    <div style={{ fontSize: 11, color: themeColors.subText }}>
                      {localDraft.rowsCount ?? 48} discrete price buckets
                    </div>
                  </div>
                  <input
                    type="number"
                    min={16}
                    max={160}
                    data-testid="delta-profile-rows-count-input"
                    value={localDraft.rowsCount ?? 48}
                    onChange={(e) =>
                      setLocalDraft((d) => ({
                        ...d,
                        rowsCount: Math.max(16, Math.min(160, parseInt(e.target.value, 10) || 48)),
                      }))
                    }
                    style={{
                      width: 96,
                      padding: '6px 8px',
                      backgroundColor: themeColors.inputBg,
                      color: themeColors.inputText,
                      border: `1px solid ${themeColors.inputBorder}`,
                      borderRadius: 4,
                    }}
                  />
                </div>
              )}

              {/* Volume Source / Calculation Mode */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Volume Source / Mode</div>
                  <div style={{ fontSize: 11, color: themeColors.subText }}>
                    {localDraft.calculationMode === 'intrabar_1m'
                      ? 'Calculates delta from 1m intrabar volume breakdown'
                      : localDraft.calculationMode === 'real_volume'
                        ? 'Uses genuine exchange executed aggressor trades'
                        : 'Auto-selects real executed trades, fallback to 1m intrabar'}
                  </div>
                </div>
                <select
                  data-testid="delta-profile-calculation-mode-select"
                  value={localDraft.calculationMode || 'auto'}
                  onChange={(e) =>
                    setLocalDraft((d) => ({
                      ...d,
                      calculationMode: e.target.value as 'real_volume' | 'intrabar_1m' | 'auto',
                    }))
                  }
                  style={{
                    backgroundColor: themeColors.inputBg,
                    color: themeColors.inputText,
                    border: `1px solid ${themeColors.inputBorder}`,
                    borderRadius: 4,
                    padding: '6px 10px',
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  <option value="real_volume">Real Volume (Executed Trades)</option>
                  <option value="intrabar_1m">1m Intrabar Volume (Estimated)</option>
                  <option value="auto">Auto (Real Trades or 1m Intrabar)</option>
                </select>
              </div>

              {/* Ticks Per Row */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Price Aggregation (Ticks / Row)</div>
                  <div style={{ fontSize: 11, color: themeColors.subText }}>
                    {localDraft.rowLayout === 'auto_rows'
                      ? 'Active when Row Binning Mode is Fixed Ticks / Row'
                      : 'Integer multiple of exchange tick size'}
                  </div>
                </div>
                <select
                  data-testid="delta-profile-ticks-per-row-select"
                  value={localDraft.ticksPerRow}
                  onChange={(e) =>
                    setLocalDraft((d) => ({
                      ...d,
                      ticksPerRow: Math.max(1, parseInt(e.target.value, 10)),
                    }))
                  }
                  style={{
                    backgroundColor: themeColors.inputBg,
                    color: themeColors.inputText,
                    border: `1px solid ${themeColors.inputBorder}`,
                    borderRadius: 4,
                    padding: '6px 10px',
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  <option value={1}>1 Tick (Exact Precision)</option>
                  <option value={2}>2 Ticks</option>
                  <option value={5}>5 Ticks</option>
                  <option value={10}>10 Ticks</option>
                  <option value={25}>25 Ticks</option>
                  <option value={50}>50 Ticks</option>
                  <option value={100}>100 Ticks</option>
                </select>
              </div>

              {/* Profile Width % */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Profile Width</div>
                  <div style={{ fontSize: 11, color: themeColors.subText }}>
                    Percentage of chart or range ({localDraft.widthPercent}%)
                  </div>
                </div>
                <input
                  type="range"
                  min={10}
                  max={100}
                  step={5}
                  value={localDraft.widthPercent}
                  onChange={(e) =>
                    setLocalDraft((d) => ({ ...d, widthPercent: parseInt(e.target.value, 10) }))
                  }
                  style={{ width: 130, cursor: 'pointer' }}
                />
              </div>

              {/* Quantitative Microstructure Parameters */}
              <div
                style={{
                  borderTop: `1px solid ${themeColors.border}`,
                  paddingTop: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>Delta Value Area (Δ-VA %)</div>
                    <div style={{ fontSize: 11, color: themeColors.subText }}>
                      Steidlmayer dual-row |Δ| concentration ({localDraft.valueAreaPercent ?? 70}%)
                    </div>
                  </div>
                  <input
                    type="number"
                    min={50}
                    max={95}
                    data-testid="delta-profile-va-pct-input"
                    value={localDraft.valueAreaPercent ?? 70}
                    onChange={(e) =>
                      setLocalDraft((d) => ({
                        ...d,
                        valueAreaPercent: Math.max(50, Math.min(95, parseInt(e.target.value, 10) || 70)),
                      }))
                    }
                    style={{
                      width: 90,
                      padding: '5px 8px',
                      backgroundColor: themeColors.inputBg,
                      color: themeColors.inputText,
                      border: `1px solid ${themeColors.inputBorder}`,
                      borderRadius: 4,
                    }}
                  />
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>Diagonal Imbalance Ratio</div>
                    <div style={{ fontSize: 11, color: themeColors.subText }}>
                      Ask[i]/Bid[i−1] dominance multiple (e.g. 3.0x = 300%)
                    </div>
                  </div>
                  <input
                    type="number"
                    min={1.5}
                    max={15}
                    step={0.5}
                    data-testid="delta-profile-imbalance-ratio-input"
                    value={localDraft.imbalanceRatio ?? 3.0}
                    onChange={(e) =>
                      setLocalDraft((d) => ({
                        ...d,
                        imbalanceRatio: Math.max(1.5, Math.min(15, parseFloat(e.target.value) || 3.0)),
                      }))
                    }
                    style={{
                      width: 90,
                      padding: '5px 8px',
                      backgroundColor: themeColors.inputBg,
                      color: themeColors.inputText,
                      border: `1px solid ${themeColors.inputBorder}`,
                      borderRadius: 4,
                    }}
                  />
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>Z-Score Climax Threshold (σ)</div>
                    <div style={{ fontSize: 11, color: themeColors.subText }}>
                      Flags institutional outlier delta levels (|Z| ≥ σ)
                    </div>
                  </div>
                  <input
                    type="number"
                    min={1.0}
                    max={5.0}
                    step={0.25}
                    data-testid="delta-profile-zscore-input"
                    value={localDraft.zScoreThreshold ?? 2.0}
                    onChange={(e) =>
                      setLocalDraft((d) => ({
                        ...d,
                        zScoreThreshold: Math.max(1.0, Math.min(5.0, parseFloat(e.target.value) || 2.0)),
                      }))
                    }
                    style={{
                      width: 90,
                      padding: '5px 8px',
                      backgroundColor: themeColors.inputBg,
                      color: themeColors.inputText,
                      border: `1px solid ${themeColors.inputBorder}`,
                      borderRadius: 4,
                    }}
                  />
                </div>
              </div>

              {/* Show Delta Values */}
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
              >
                <input
                  type="checkbox"
                  checked={localDraft.showDeltaValues}
                  onChange={(e) => setLocalDraft((d) => ({ ...d, showDeltaValues: e.target.checked }))}
                />
                <span>Display Net Delta Values on Bars</span>
              </label>

              {/* Show Delta POC */}
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
              >
                <input
                  type="checkbox"
                  checked={localDraft.showDeltaPoc}
                  onChange={(e) => setLocalDraft((d) => ({ ...d, showDeltaPoc: e.target.checked }))}
                />
                <span>Display Delta Point of Control (Δ-POC)</span>
              </label>

              {/* Show Statistics Summary */}
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
              >
                <input
                  type="checkbox"
                  checked={localDraft.showStats}
                  onChange={(e) => setLocalDraft((d) => ({ ...d, showStats: e.target.checked }))}
                />
                <span>Display Profile Statistics Box</span>
              </label>

              {/* Extend Right */}
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
              >
                <input
                  type="checkbox"
                  checked={localDraft.extendRight}
                  onChange={(e) => setLocalDraft((d) => ({ ...d, extendRight: e.target.checked }))}
                />
                <span>Extend Guidelines & Profile to Right Edge</span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={localDraft.showValueArea ?? true}
                  onChange={(e) => setLocalDraft((d) => ({ ...d, showValueArea: e.target.checked }))}
                />
                <span>Show Absolute Delta Value Area (Δ-VAH / Δ-VAL)</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={localDraft.showImbalances ?? true}
                  onChange={(e) => setLocalDraft((d) => ({ ...d, showImbalances: e.target.checked }))}
                />
                <span>Show Diagonal & Stacked Imbalance Zones</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={localDraft.showAbsorption ?? true}
                  onChange={(e) => setLocalDraft((d) => ({ ...d, showAbsorption: e.target.checked }))}
                />
                <span>Show Passive Limit Absorption Tags (ABS)</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={localDraft.showCentroids ?? true}
                  onChange={(e) => setLocalDraft((d) => ({ ...d, showCentroids: e.target.checked }))}
                />
                <span>Show Buying / Selling Centroids (μ+ / μ−)</span>
              </label>
            </div>
          )}

          {activeTab === 'style' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {(!isVdp || (localDraft.scopeMode ?? 'visible') === 'visible') && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontWeight: 600 }}>Chart Edge Placement</span>
                  <select
                    data-testid="delta-profile-placement-select"
                    value={localDraft.placement || 'right'}
                    onChange={(e) =>
                      setLocalDraft((d) => ({
                        ...d,
                        placement: e.target.value as 'right' | 'left',
                      }))
                    }
                    style={{
                      backgroundColor: themeColors.inputBg,
                      color: themeColors.inputText,
                      border: `1px solid ${themeColors.inputBorder}`,
                      borderRadius: 4,
                      padding: '4px 8px',
                      fontSize: 12,
                    }}
                  >
                    <option value="right">Right Edge</option>
                    <option value="left">Left Edge</option>
                  </select>
                </div>
              )}

              {/* Positive Delta Color */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontWeight: 600 }}>Positive Delta Color (+Ask)</span>
                <TradingViewColorPicker
                  color={localDraft.positiveColor}
                  onApply={(c: string) => setLocalDraft((d) => ({ ...d, positiveColor: c }))}
                />
              </div>

              {/* Negative Delta Color */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontWeight: 600 }}>Negative Delta Color (-Bid)</span>
                <TradingViewColorPicker
                  color={localDraft.negativeColor}
                  onApply={(c: string) => setLocalDraft((d) => ({ ...d, negativeColor: c }))}
                />
              </div>

              {/* Opacity */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Histogram Opacity</div>
                  <div style={{ fontSize: 11, color: themeColors.subText }}>
                    {Math.round(localDraft.opacity * 100)}%
                  </div>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1.0}
                  step={0.05}
                  value={localDraft.opacity}
                  onChange={(e) =>
                    setLocalDraft((d) => ({ ...d, opacity: parseFloat(e.target.value) }))
                  }
                  style={{ width: 130, cursor: 'pointer' }}
                />
              </div>

              {/* Delta POC Line */}
              <div
                style={{
                  borderTop: `1px solid ${themeColors.border}`,
                  paddingTop: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontWeight: 600 }}>Delta POC Color</span>
                  <TradingViewColorPicker
                    color={localDraft.pocColor}
                    onApply={(c: string) => setLocalDraft((d) => ({ ...d, pocColor: c }))}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontWeight: 600 }}>POC Line Style</span>
                  <select
                    value={localDraft.pocLineStyle}
                    onChange={(e) =>
                      setLocalDraft((d) => ({
                        ...d,
                        pocLineStyle: e.target.value as 'solid' | 'dashed',
                      }))
                    }
                    style={{
                      backgroundColor: themeColors.inputBg,
                      color: themeColors.inputText,
                      border: `1px solid ${themeColors.inputBorder}`,
                      borderRadius: 4,
                      padding: '4px 8px',
                      fontSize: 12,
                    }}
                  >
                    <option value="solid">Solid Line</option>
                    <option value="dashed">Dashed Line</option>
                  </select>
                </div>
              </div>

              {/* Range Box & Border (FRDP) */}
              {!isAdp && (
                <div
                  style={{
                    borderTop: `1px solid ${themeColors.border}`,
                    paddingTop: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={localDraft.showBox}
                      onChange={(e) => setLocalDraft((d) => ({ ...d, showBox: e.target.checked }))}
                    />
                    <span style={{ fontWeight: 600 }}>Show Range Background Box</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={localDraft.showBorder}
                      onChange={(e) => setLocalDraft((d) => ({ ...d, showBorder: e.target.checked }))}
                    />
                    <span style={{ fontWeight: 600 }}>Show Boundary Lines</span>
                  </label>
                </div>
              )}
            </div>
          )}

          {activeTab === 'coordinates' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <div style={{ fontWeight: 600 }}>{isAdp ? 'Anchor Bar Index' : 'Start Bar Index (#1)'}</div>
                <div style={{ fontSize: 11, color: themeColors.subText }}>
                  Current bar index: {localDraft.coordinateBar1 ?? 0}
                </div>
                <input
                  type="number"
                  min={0}
                  max={Math.max(0, (candles?.length ?? 1) - 1)}
                  value={localDraft.coordinateBar1 ?? 0}
                  onChange={(e) =>
                    setLocalDraft((d) => ({ ...d, coordinateBar1: parseInt(e.target.value, 10) || 0 }))
                  }
                  style={{
                    width: '100%',
                    marginTop: 4,
                    padding: '6px 8px',
                    backgroundColor: themeColors.inputBg,
                    color: themeColors.inputText,
                    border: `1px solid ${themeColors.inputBorder}`,
                    borderRadius: 4,
                  }}
                />
              </div>

              {!isAdp && (
                <div>
                  <div style={{ fontWeight: 600 }}>End Bar Index (#2)</div>
                  <div style={{ fontSize: 11, color: themeColors.subText }}>
                    Current bar index: {localDraft.coordinateBar2 ?? Math.max(0, (candles?.length ?? 1) - 1)}
                  </div>
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, (candles?.length ?? 1) - 1)}
                    value={localDraft.coordinateBar2 ?? 0}
                    onChange={(e) =>
                      setLocalDraft((d) => ({ ...d, coordinateBar2: parseInt(e.target.value, 10) || 0 }))
                    }
                    style={{
                      width: '100%',
                      marginTop: 4,
                      padding: '6px 8px',
                      backgroundColor: themeColors.inputBg,
                      color: themeColors.inputText,
                      border: `1px solid ${themeColors.inputBorder}`,
                      borderRadius: 4,
                    }}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 18px',
            backgroundColor: themeColors.footerBg,
            borderTop: `1px solid ${themeColors.border}`,
          }}
        >
          <button
            type="button"
            data-testid="delta-profile-settings-reset-btn"
            onClick={handleReset}
            style={{
              padding: '6px 12px',
              backgroundColor: themeColors.btnBg,
              color: themeColors.btnText,
              border: `1px solid ${themeColors.btnBorder}`,
              borderRadius: 4,
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            Reset Defaults
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              data-testid="delta-profile-settings-cancel-btn"
              onClick={closeDeltaProfileSettingsModal}
              style={{
                padding: '6px 14px',
                backgroundColor: themeColors.btnBg,
                color: themeColors.btnText,
                border: `1px solid ${themeColors.btnBorder}`,
                borderRadius: 4,
                cursor: 'pointer',
                fontSize: 12,
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="delta-profile-settings-ok-btn"
              onClick={handleSave}
              style={{
                padding: '6px 16px',
                backgroundColor: themeColors.btnOkBg,
                color: themeColors.btnOkText,
                border: 'none',
                borderRadius: 4,
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: 12,
              }}
            >
              OK
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
