import React, { useEffect, useState } from 'react';
import { Layers, RotateCcw, X } from 'lucide-react';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import { useAppStore } from '../../store/useAppStore';
import {
  DEFAULT_MARKET_PROFILE_SETTINGS,
  type MarketProfileSettings,
} from '../../types/market';
import { TradingViewColorPicker } from '../common/TradingViewColorPicker';

type MarketProfileTabId = 'inputs' | 'style' | 'levels' | 'volume' | 'signals';

export const MarketProfileSettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isMarketProfileSettingsOpen);
  const closeSettingsModal = useAppStore((s) => s.closeMarketProfileSettingsModal);
  const globalSettings = useAppStore((s) => s.marketProfileSettings);
  const updateMarketProfileSettings = useAppStore((s) => s.updateMarketProfileSettings);
  const resetMarketProfileSettings = useAppStore((s) => s.resetMarketProfileSettings);

  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';

  const [localDraft, setLocalDraft] = useState<MarketProfileSettings>({
    ...DEFAULT_MARKET_PROFILE_SETTINGS,
  });
  const [activeTab, setActiveTab] = useState<MarketProfileTabId>('inputs');
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(isOpen);

  useEffect(() => {
    if (isOpen) {
      setLocalDraft({ ...globalSettings });
    }
  }, [isOpen, globalSettings]);

  if (!isOpen) return null;

  const handleSave = () => {
    updateMarketProfileSettings(localDraft);
    closeSettingsModal();
  };

  const handleReset = () => {
    setLocalDraft({ ...DEFAULT_MARKET_PROFILE_SETTINGS, enabled: true });
    resetMarketProfileSettings();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Market Profile (TPO) Settings"
      data-testid="market-profile-settings-modal"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.65)',
        backdropFilter: 'blur(4px)',
        display: 'grid',
        placeItems: 'center',
        zIndex: 9999,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) closeSettingsModal();
      }}
    >
      <div
        ref={cardRef}
        data-testid="market-profile-settings-card"
        style={{
          width: '520px',
          maxHeight: '90vh',
          backgroundColor: isDark ? '#131722' : '#ffffff',
          color: isDark ? '#f1f5f9' : '#1e293b',
          border: `1px solid ${isDark ? '#2a2e39' : '#e2e8f0'}`,
          borderRadius: '10px',
          boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.5), 0 8px 10px -6px rgba(0, 0, 0, 0.5)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          ...dragStyle,
        }}
      >
        {/* Header (Movable) */}
        <div
          data-testid="market-profile-settings-header"
          onMouseDown={headerDragProps.onMouseDown}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 18px',
            borderBottom: `1px solid ${isDark ? '#2a2e39' : '#e2e8f0'}`,
            ...headerDragProps.style,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Layers size={17} color="#FF9800" />
            <span style={{ fontSize: '14px', fontWeight: 600, letterSpacing: '0.02em' }}>
              Market Profile & TPO Settings
            </span>
          </div>
          <button
            type="button"
            data-testid="market-profile-modal-close"
            onClick={closeSettingsModal}
            style={{
              background: 'none',
              border: 'none',
              color: isDark ? '#94a3b8' : '#64748b',
              cursor: 'pointer',
              display: 'grid',
              placeItems: 'center',
              padding: '4px',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Tab Headers */}
        <div
          style={{
            display: 'flex',
            borderBottom: `1px solid ${isDark ? '#2a2e39' : '#e2e8f0'}`,
            padding: '0 16px',
            backgroundColor: isDark ? '#181e2e' : '#f8fafc',
          }}
        >
          {(
            [
              { id: 'inputs', label: 'Inputs' },
              { id: 'style', label: 'Style & Colors' },
              { id: 'levels', label: 'VA / POC / IB' },
              { id: 'volume', label: 'Dual Profile' },
              { id: 'signals', label: 'Order Flow' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={`mp-tab-${t.id}`}
              onClick={() => setActiveTab(t.id)}
              style={{
                padding: '10px 14px',
                fontSize: '12px',
                fontWeight: 600,
                color: activeTab === t.id ? '#FF9800' : isDark ? '#94a3b8' : '#64748b',
                border: 'none',
                background: 'none',
                borderBottom: activeTab === t.id ? '2px solid #FF9800' : '2px solid transparent',
                cursor: 'pointer',
                transition: 'all 0.15s ease',
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Tab Content Body */}
        <div
          style={{
            padding: '18px',
            overflowY: 'auto',
            maxHeight: '420px',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
            fontSize: '12px',
          }}
        >
          {/* TAB 1: INPUTS */}
          {activeTab === 'inputs' && (
            <>
              {/* Profile Mode: Merged vs Split */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>Profile Display Mode</span>
                <select
                  data-testid="mp-input-mode"
                  value={localDraft.mode}
                  onChange={(e) => setLocalDraft({ ...localDraft, mode: e.target.value as 'merged' | 'split' })}
                  style={{
                    backgroundColor: isDark ? '#1e222d' : '#f1f5f9',
                    color: isDark ? '#f1f5f9' : '#0f172a',
                    border: `1px solid ${isDark ? '#363a45' : '#cbd5e1'}`,
                    padding: '5px 10px',
                    borderRadius: '6px',
                    outline: 'none',
                    fontWeight: 600,
                  }}
                >
                  <option value="merged">Merged (Classic Bell Curve)</option>
                  <option value="split">Split (30m Period By Period)</option>
                </select>
              </div>

              {/* Bracket Period */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>TPO Bracket Period</span>
                <select
                  data-testid="mp-input-bracket-period"
                  value={localDraft.bracketPeriodMinutes}
                  onChange={(e) => setLocalDraft({ ...localDraft, bracketPeriodMinutes: Number(e.target.value) })}
                  style={{
                    backgroundColor: isDark ? '#1e222d' : '#f1f5f9',
                    color: isDark ? '#f1f5f9' : '#0f172a',
                    border: `1px solid ${isDark ? '#363a45' : '#cbd5e1'}`,
                    padding: '5px 10px',
                    borderRadius: '6px',
                    outline: 'none',
                  }}
                >
                  <option value={15}>15 Minutes</option>
                  <option value={30}>30 Minutes (Standard)</option>
                  <option value={60}>60 Minutes (1 Hour)</option>
                </select>
              </div>

              {/* Value Area Percentage */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>Value Area Percent (%)</span>
                <input
                  type="number"
                  min={50}
                  max={95}
                  step={1}
                  value={localDraft.valueAreaPercent}
                  onChange={(e) => setLocalDraft({ ...localDraft, valueAreaPercent: Math.max(50, Math.min(95, Number(e.target.value))) })}
                  style={{
                    width: '70px',
                    backgroundColor: isDark ? '#1e222d' : '#f1f5f9',
                    color: isDark ? '#f1f5f9' : '#0f172a',
                    border: `1px solid ${isDark ? '#363a45' : '#cbd5e1'}`,
                    padding: '5px 8px',
                    borderRadius: '6px',
                    textAlign: 'center',
                  }}
                />
              </div>

              {/* Tick Multiplier */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>Tick Size Multiplier (Row Step)</span>
                <select
                  value={localDraft.tickSizeMultiplier}
                  onChange={(e) => setLocalDraft({ ...localDraft, tickSizeMultiplier: Number(e.target.value) })}
                  style={{
                    backgroundColor: isDark ? '#1e222d' : '#f1f5f9',
                    color: isDark ? '#f1f5f9' : '#0f172a',
                    border: `1px solid ${isDark ? '#363a45' : '#cbd5e1'}`,
                    padding: '5px 10px',
                    borderRadius: '6px',
                  }}
                >
                  <option value={1}>1x (Fine / Native Tick)</option>
                  <option value={2}>2x Ticks per row</option>
                  <option value={5}>5x Ticks per row</option>
                  <option value={10}>10x Ticks per row (Broad)</option>
                </select>
              </div>

              {/* Width Percent */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>Profile Width (% of Chart)</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="range"
                    min={20}
                    max={75}
                    value={localDraft.widthPercent}
                    onChange={(e) => setLocalDraft({ ...localDraft, widthPercent: Number(e.target.value) })}
                    style={{ width: '100px' }}
                  />
                  <span style={{ width: '35px', textAlign: 'right' }}>{localDraft.widthPercent}%</span>
                </div>
              </div>
            </>
          )}

          {/* TAB 2: STYLE */}
          {activeTab === 'style' && (
            <>
              {/* Color Scheme */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>TPO Color Palette</span>
                <select
                  value={localDraft.colorScheme}
                  onChange={(e) => setLocalDraft({ ...localDraft, colorScheme: e.target.value as any })}
                  style={{
                    backgroundColor: isDark ? '#1e222d' : '#f1f5f9',
                    color: isDark ? '#f1f5f9' : '#0f172a',
                    border: `1px solid ${isDark ? '#363a45' : '#cbd5e1'}`,
                    padding: '5px 10px',
                    borderRadius: '6px',
                  }}
                >
                  <option value="rainbow">Rainbow (Color by 30m Bracket)</option>
                  <option value="atas_dark">Professional Slate</option>
                  <option value="gradient">Time Decay Gradient</option>
                  <option value="monochrome">Monochrome Clean</option>
                </select>
              </div>

              {/* Show TPO Letters */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Show TPO Letters (A, B, C...)</div>
                  <div style={{ fontSize: '11px', color: isDark ? '#94a3b8' : '#64748b' }}>
                    Render text characters inside the profile blocks
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={localDraft.showLetters}
                  onChange={(e) => setLocalDraft({ ...localDraft, showLetters: e.target.checked })}
                  style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                />
              </div>

              {/* Value Area Shading */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>Value Area Shading Fill</span>
                <input
                  type="checkbox"
                  checked={localDraft.valueAreaShading}
                  onChange={(e) => setLocalDraft({ ...localDraft, valueAreaShading: e.target.checked })}
                  style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                />
              </div>
            </>
          )}

          {/* TAB 3: LEVELS (VA / POC / IB) */}
          {activeTab === 'levels' && (
            <>
              {/* TPO POC */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="checkbox"
                    checked={localDraft.showTpoPoc}
                    onChange={(e) => setLocalDraft({ ...localDraft, showTpoPoc: e.target.checked })}
                    style={{ width: '15px', height: '15px' }}
                  />
                  <span style={{ fontWeight: 600 }}>Show TPO Point of Control (POC)</span>
                </div>
                <TradingViewColorPicker
                  color={localDraft.tpoPocColor}
                  onApply={(c: string) => setLocalDraft({ ...localDraft, tpoPocColor: c })}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingLeft: '24px' }}>
                <span style={{ color: isDark ? '#cbd5e1' : '#475569' }}>Extend TPO POC Line to Right</span>
                <input
                  type="checkbox"
                  checked={localDraft.extendTpoPoc}
                  onChange={(e) => setLocalDraft({ ...localDraft, extendTpoPoc: e.target.checked })}
                  style={{ width: '15px', height: '15px' }}
                />
              </div>

              <div style={{ height: '1px', backgroundColor: isDark ? '#2a2e39' : '#e2e8f0', margin: '4px 0' }} />

              {/* Value Area High/Low */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="checkbox"
                    checked={localDraft.showValueArea}
                    onChange={(e) => setLocalDraft({ ...localDraft, showValueArea: e.target.checked })}
                    style={{ width: '15px', height: '15px' }}
                  />
                  <span style={{ fontWeight: 600 }}>Show Value Area Boundaries (VAH / VAL)</span>
                </div>
                <TradingViewColorPicker
                  color={localDraft.vahColor}
                  onApply={(c: string) => setLocalDraft({ ...localDraft, vahColor: c, valColor: c })}
                />
              </div>

              <div style={{ height: '1px', backgroundColor: isDark ? '#2a2e39' : '#e2e8f0', margin: '4px 0' }} />

              {/* Initial Balance */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="checkbox"
                    checked={localDraft.showInitialBalance}
                    onChange={(e) => setLocalDraft({ ...localDraft, showInitialBalance: e.target.checked })}
                    style={{ width: '15px', height: '15px' }}
                  />
                  <span style={{ fontWeight: 600 }}>Initial Balance Bracket (IBH / IBL)</span>
                </div>
                <TradingViewColorPicker
                  color={localDraft.ibColor}
                  onApply={(c: string) => setLocalDraft({ ...localDraft, ibColor: c })}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingLeft: '24px' }}>
                <span style={{ color: isDark ? '#cbd5e1' : '#475569' }}>Show IB Extensions (+1.5x / -1.5x)</span>
                <input
                  type="checkbox"
                  checked={localDraft.showIbExtensions}
                  onChange={(e) => setLocalDraft({ ...localDraft, showIbExtensions: e.target.checked })}
                  style={{ width: '15px', height: '15px' }}
                />
              </div>
            </>
          )}

          {/* TAB 4: DUAL VOLUME PROFILE */}
          {activeTab === 'volume' && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Enable Dual Profile (TPO + Volume)</div>
                  <div style={{ fontSize: '11px', color: isDark ? '#94a3b8' : '#64748b' }}>
                    Render volume histogram bars alongside TPO letter blocks
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={localDraft.showVolumeProfile}
                  onChange={(e) => setLocalDraft({ ...localDraft, showVolumeProfile: e.target.checked })}
                  style={{ width: '16px', height: '16px' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="checkbox"
                    checked={localDraft.showVPoc}
                    onChange={(e) => setLocalDraft({ ...localDraft, showVPoc: e.target.checked })}
                    style={{ width: '15px', height: '15px' }}
                  />
                  <span style={{ fontWeight: 600 }}>Volume Point of Control (VPOC)</span>
                </div>
                <TradingViewColorPicker
                  color={localDraft.vPocColor}
                  onApply={(c: string) => setLocalDraft({ ...localDraft, vPocColor: c })}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingLeft: '24px' }}>
                <span style={{ color: isDark ? '#cbd5e1' : '#475569' }}>Extend VPOC Line to Right</span>
                <input
                  type="checkbox"
                  checked={localDraft.extendVPoc}
                  onChange={(e) => setLocalDraft({ ...localDraft, extendVPoc: e.target.checked })}
                  style={{ width: '15px', height: '15px' }}
                />
              </div>
            </>
          )}

          {/* TAB 5: SIGNALS (ORDER FLOW) */}
          {activeTab === 'signals' && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="checkbox"
                    checked={localDraft.showSinglePrints}
                    onChange={(e) => setLocalDraft({ ...localDraft, showSinglePrints: e.target.checked })}
                    style={{ width: '15px', height: '15px' }}
                  />
                  <div>
                    <div style={{ fontWeight: 600 }}>Highlight Single Prints (Tails)</div>
                    <div style={{ fontSize: '11px', color: isDark ? '#94a3b8' : '#64748b' }}>
                      Identifies aggressive buying & selling rejections at extremes
                    </div>
                  </div>
                </div>
                <TradingViewColorPicker
                  color={localDraft.singlePrintColor}
                  onApply={(c: string) => setLocalDraft({ ...localDraft, singlePrintColor: c })}
                />
              </div>

              <div style={{ height: '1px', backgroundColor: isDark ? '#2a2e39' : '#e2e8f0', margin: '4px 0' }} />

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="checkbox"
                    checked={localDraft.showPoorExtremes}
                    onChange={(e) => setLocalDraft({ ...localDraft, showPoorExtremes: e.target.checked })}
                    style={{ width: '15px', height: '15px' }}
                  />
                  <div>
                    <div style={{ fontWeight: 600 }}>Detect Poor Highs & Poor Lows</div>
                    <div style={{ fontSize: '11px', color: isDark ? '#94a3b8' : '#64748b' }}>
                      Marks unfinished auctions that market typically revisits
                    </div>
                  </div>
                </div>
                <TradingViewColorPicker
                  color={localDraft.poorExtremeColor}
                  onApply={(c: string) => setLocalDraft({ ...localDraft, poorExtremeColor: c })}
                />
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 18px',
            borderTop: `1px solid ${isDark ? '#2a2e39' : '#e2e8f0'}`,
            backgroundColor: isDark ? '#181e2e' : '#f8fafc',
          }}
        >
          <button
            type="button"
            onClick={handleReset}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 12px',
              fontSize: '12px',
              fontWeight: 600,
              backgroundColor: 'transparent',
              color: isDark ? '#94a3b8' : '#64748b',
              border: `1px solid ${isDark ? '#334155' : '#cbd5e1'}`,
              borderRadius: '6px',
              cursor: 'pointer',
            }}
          >
            <RotateCcw size={13} />
            <span>Reset Defaults</span>
          </button>

          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              onClick={closeSettingsModal}
              style={{
                padding: '6px 14px',
                fontSize: '12px',
                fontWeight: 600,
                backgroundColor: 'transparent',
                color: isDark ? '#e2e8f0' : '#475569',
                border: `1px solid ${isDark ? '#334155' : '#cbd5e1'}`,
                borderRadius: '6px',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="market-profile-modal-apply"
              onClick={handleSave}
              style={{
                padding: '6px 16px',
                fontSize: '12px',
                fontWeight: 600,
                backgroundColor: '#FF9800',
                color: '#000000',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
              }}
            >
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
