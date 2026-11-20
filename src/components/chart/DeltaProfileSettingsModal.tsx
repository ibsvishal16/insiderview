import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import {
  DEFAULT_ADP_SETTINGS,
  DEFAULT_FRDP_SETTINGS,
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
  const updateADPSettings = useAppStore((s) => s.updateADPSettings);
  const updateFRDPSettings = useAppStore((s) => s.updateFRDPSettings);

  const drawings = useAppStore((s) => s.drawings);
  const candles = useAppStore((s) => s.candles);
  const updateDrawing = useAppStore((s) => s.updateDrawing);

  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme === 'dark';

  const isAdp = target === 'adp';
  const toolTitle = isAdp ? 'Anchored Delta Profile' : 'Fixed Range Delta Profile';

  const globalSettings = isAdp ? adpSettings : frdpSettings;
  const selectedDrawing = drawings.find((d) => d.id === selectedDrawingId);

  // Local draft state initialized when modal opens
  const [localDraft, setLocalDraft] = useState<DeltaProfileSettings>({
    ...(isAdp ? DEFAULT_ADP_SETTINGS : DEFAULT_FRDP_SETTINGS),
  });
  const [activeTab, setActiveTab] = useState<DeltaProfileTabId>('inputs');

  useEffect(() => {
    if (isOpen) {
      setLocalDraft({ ...globalSettings });
    }
  }, [isOpen, globalSettings]);

  const modalRef = useRef<HTMLDivElement | null>(null);

  if (!isOpen) return null;

  const handleSave = () => {
    if (isAdp) {
      updateADPSettings(localDraft);
    } else {
      updateFRDPSettings(localDraft);
    }

    if (selectedDrawing) {
      updateDrawing(selectedDrawing.id, selectedDrawing.points);
    }

    closeDeltaProfileSettingsModal();
  };

  const handleReset = () => {
    const defaults = isAdp ? DEFAULT_ADP_SETTINGS : DEFAULT_FRDP_SETTINGS;
    setLocalDraft({ ...defaults });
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
          fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
          fontSize: 13,
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 18px',
            backgroundColor: themeColors.headerBg,
            borderBottom: `1px solid ${themeColors.border}`,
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
          {(['inputs', 'style', 'coordinates'] as DeltaProfileTabId[]).map((tab) => {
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
                  fontWeight: isActive ? 600 : 400,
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Volume Source / Calculation Mode */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 500 }}>Volume Source / Mode</div>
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
                  <div style={{ fontWeight: 500 }}>Price Aggregation (Ticks / Row)</div>
                  <div style={{ fontSize: 11, color: themeColors.subText }}>
                    Integer multiple of exchange tick size
                  </div>
                </div>
                <select
                  data-testid="delta-profile-ticks-per-row-select"
                  value={localDraft.ticksPerRow}
                  onChange={(e) =>
                    setLocalDraft((d) => ({ ...d, ticksPerRow: Math.max(1, parseInt(e.target.value, 10)) }))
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
                  <div style={{ fontWeight: 500 }}>Profile Width</div>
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

              {/* Show Delta Values */}
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  cursor: 'pointer',
                  fontWeight: 500,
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
                  fontWeight: 500,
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
                  fontWeight: 500,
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
                  fontWeight: 500,
                }}
              >
                <input
                  type="checkbox"
                  checked={localDraft.extendRight}
                  onChange={(e) => setLocalDraft((d) => ({ ...d, extendRight: e.target.checked }))}
                />
                <span>Extend Guidelines & Profile to Right Edge</span>
              </label>
            </div>
          )}

          {activeTab === 'style' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Positive Delta Color */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontWeight: 500 }}>Positive Delta Color (+Ask)</span>
                <TradingViewColorPicker
                  color={localDraft.positiveColor}
                  onApply={(c: string) => setLocalDraft((d) => ({ ...d, positiveColor: c }))}
                />
              </div>

              {/* Negative Delta Color */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontWeight: 500 }}>Negative Delta Color (-Bid)</span>
                <TradingViewColorPicker
                  color={localDraft.negativeColor}
                  onApply={(c: string) => setLocalDraft((d) => ({ ...d, negativeColor: c }))}
                />
              </div>

              {/* Opacity */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 500 }}>Histogram Opacity</div>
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
                  <span style={{ fontWeight: 500 }}>Delta POC Color</span>
                  <TradingViewColorPicker
                    color={localDraft.pocColor}
                    onApply={(c: string) => setLocalDraft((d) => ({ ...d, pocColor: c }))}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontWeight: 500 }}>POC Line Style</span>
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
                    <span style={{ fontWeight: 500 }}>Show Range Background Box</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={localDraft.showBorder}
                      onChange={(e) => setLocalDraft((d) => ({ ...d, showBorder: e.target.checked }))}
                    />
                    <span style={{ fontWeight: 500 }}>Show Boundary Lines</span>
                  </label>
                </div>
              )}
            </div>
          )}

          {activeTab === 'coordinates' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <div style={{ fontWeight: 500 }}>{isAdp ? 'Anchor Bar Index' : 'Start Bar Index (#1)'}</div>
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
                  <div style={{ fontWeight: 500 }}>End Bar Index (#2)</div>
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
