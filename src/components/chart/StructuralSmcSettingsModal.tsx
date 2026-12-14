import React, { useEffect } from 'react';
import { RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import {
  DEFAULT_KEY_LEVELS_SETTINGS,
  DEFAULT_SMC_SETTINGS,
  type OrbDurationMinutes,
} from '../../types/market';

export const StructuralSmcSettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isStructuralSmcSettingsModalOpen);
  const activeTab = useAppStore((s) => s.structuralSmcSettingsTab);
  const setOpen = useAppStore((s) => s.setStructuralSmcSettingsModalOpen);
  const keyLevels = useAppStore((s) => s.keyLevelsSettings);
  const updateKeyLevels = useAppStore((s) => s.updateKeyLevelsSettings);
  const smc = useAppStore((s) => s.smcSettings);
  const updateSmc = useAppStore((s) => s.updateSmcSettings);
  const appTheme = useAppStore((s) => s.appTheme);

  const isDark = appTheme !== 'light';
  const isMidnight = appTheme === 'midnight';

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, setOpen]);

  if (!isOpen) return null;

  const colors = {
    bg: isMidnight ? '#0B101D' : isDark ? '#181C27' : '#FFFFFF',
    card: isMidnight ? '#0F1627' : isDark ? '#1E222D' : '#F8FAFC',
    border: isMidnight ? '#1E293B' : isDark ? '#2A2E39' : '#E2E8F0',
    text: isDark ? '#E2E8F0' : '#0F172A',
    sub: isDark ? '#94A3B8' : '#64748B',
    inputBg: isMidnight ? '#060A12' : isDark ? '#131722' : '#FFFFFF',
  };

  const sectionStyle: React.CSSProperties = {
    background: colors.card,
    border: `1px solid ${colors.border}`,
    borderRadius: 8,
    padding: '10px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  };

  const labelStyle: React.CSSProperties = {
    fontSize: 11,
    color: colors.sub,
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  };

  const selectStyle: React.CSSProperties = {
    background: colors.inputBg,
    border: `1px solid ${colors.border}`,
    color: colors.text,
    borderRadius: 5,
    padding: '4px 7px',
    fontSize: 11,
    outline: 'none',
  };

  const checkRowStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 11.5,
    color: colors.text,
    cursor: 'pointer',
  };

  return (
    <div
      data-testid="structural-smc-settings-modal"
      onClick={() => setOpen(false)}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10055,
        background: 'rgba(2, 6, 23, 0.58)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Key Levels & Smart Money Concepts Settings"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 540,
          maxWidth: '95vw',
          maxHeight: '86vh',
          background: colors.bg,
          border: `1px solid ${colors.border}`,
          borderRadius: 10,
          boxShadow: '0 24px 60px rgba(0,0,0,0.5)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: colors.text,
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <SlidersHorizontal size={15} color="#38BDF8" />
            <span style={{ fontSize: 13, fontWeight: 700 }}>
              Key Structural Levels &amp; Smart Money Concepts
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              data-testid="structural-smc-reset-btn"
              onClick={() => {
                if (activeTab === 'levels') {
                  updateKeyLevels({ ...DEFAULT_KEY_LEVELS_SETTINGS, enabled: keyLevels.enabled });
                } else {
                  updateSmc({ ...DEFAULT_SMC_SETTINGS, enabled: smc.enabled });
                }
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                background: 'transparent',
                border: `1px solid ${colors.border}`,
                color: colors.sub,
                borderRadius: 5,
                padding: '4px 8px',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              <RotateCcw size={11} /> Reset
            </button>
            <button
              type="button"
              aria-label="Close Settings"
              onClick={() => setOpen(false)}
              style={{
                background: 'transparent',
                border: 'none',
                color: colors.sub,
                cursor: 'pointer',
                padding: 4,
                display: 'flex',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div
          style={{
            display: 'flex',
            gap: 6,
            padding: '10px 16px 0',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          {(
            [
              { id: 'levels', label: 'Key Levels (PDH/CPR/Cam/ORB)' },
              { id: 'smc', label: 'Smart Money Concepts (SMC)' },
            ] as const
          ).map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`structural-smc-tab-${tab.id}`}
                onClick={() => setOpen(true, tab.id)}
                style={{
                  padding: '6px 12px 8px',
                  fontSize: 12,
                  fontWeight: selected ? 700 : 500,
                  color: selected ? '#38BDF8' : colors.sub,
                  background: 'transparent',
                  border: 'none',
                  borderBottom: selected ? '2px solid #38BDF8' : '2px solid transparent',
                  cursor: 'pointer',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div
          style={{
            padding: 14,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {activeTab === 'levels' ? (
            <>
              <div style={sectionStyle}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#38BDF8' }}>
                    Previous Period Levels &amp; Pivots
                  </span>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="kl-enabled"
                      checked={keyLevels.enabled}
                      onChange={(e) => updateKeyLevels({ enabled: e.target.checked })}
                    />
                    Enabled
                  </label>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="kl-pdh"
                      checked={keyLevels.showPdhPdlPdc}
                      onChange={(e) => updateKeyLevels({ showPdhPdlPdc: e.target.checked })}
                    />
                    PDH / PDL / PDC (Daily)
                  </label>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="kl-pwh"
                      checked={keyLevels.showPwhPwl}
                      onChange={(e) => updateKeyLevels({ showPwhPwl: e.target.checked })}
                    />
                    PWH / PWL (Weekly)
                  </label>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="kl-pmh"
                      checked={keyLevels.showPmhPml}
                      onChange={(e) => updateKeyLevels({ showPmhPml: e.target.checked })}
                    />
                    PMH / PML (Monthly)
                  </label>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="kl-cpr"
                      checked={keyLevels.showCpr}
                      onChange={(e) => updateKeyLevels({ showCpr: e.target.checked })}
                    />
                    CPR (TC / Pivot / BC + Narrow)
                  </label>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="kl-vcpr"
                      checked={keyLevels.showVirginCpr}
                      onChange={(e) => updateKeyLevels({ showVirginCpr: e.target.checked })}
                    />
                    Virgin CPR (Untouched Prior CPR)
                  </label>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="kl-camarilla"
                      checked={keyLevels.showCamarilla}
                      onChange={(e) => updateKeyLevels({ showCamarilla: e.target.checked })}
                    />
                    Camarilla Pivots (H3/H4/L3/L4)
                  </label>
                </div>
              </div>

              <div style={sectionStyle}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#FACC15' }}>
                  Opening Range Breakout (ORB) &amp; Session
                </span>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="kl-orb"
                      checked={keyLevels.showOrb}
                      onChange={(e) => updateKeyLevels({ showOrb: e.target.checked })}
                    />
                    Show ORB (ORH/ORL)
                  </label>
                  <label style={labelStyle}>
                    ORB Duration
                    <select
                      data-testid="kl-orb-minutes"
                      value={keyLevels.orbMinutes}
                      onChange={(e) =>
                        updateKeyLevels({ orbMinutes: Number(e.target.value) as OrbDurationMinutes })
                      }
                      style={selectStyle}
                    >
                      <option value={5}>5 Minutes</option>
                      <option value={15}>15 Minutes</option>
                      <option value={30}>30 Minutes</option>
                      <option value={60}>60 Minutes</option>
                    </select>
                  </label>
                  <label style={labelStyle}>
                    Session Boundary
                    <select
                      data-testid="kl-session-mode"
                      value={keyLevels.sessionMode}
                      onChange={(e) =>
                        updateKeyLevels({ sessionMode: e.target.value as 'auto' | 'utc' | 'ist' })
                      }
                      style={selectStyle}
                    >
                      <option value="auto">Auto (NSE IST / Global UTC)</option>
                      <option value="ist">NSE IST (09:15)</option>
                      <option value="utc">UTC (00:00)</option>
                    </select>
                  </label>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      checked={keyLevels.showLabels}
                      onChange={(e) => updateKeyLevels({ showLabels: e.target.checked })}
                    />
                    Show right-edge price badges
                  </label>
                  <label style={{ ...labelStyle, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    History Days
                    <input
                      type="number"
                      min={1}
                      max={10}
                      data-testid="kl-history-days"
                      value={keyLevels.maxHistoricalDays}
                      onChange={(e) =>
                        updateKeyLevels({
                          maxHistoricalDays: Math.max(1, Math.min(10, Math.round(Number(e.target.value) || 3))),
                        })
                      }
                      style={{ ...selectStyle, width: 54 }}
                    />
                  </label>
                </div>
              </div>
            </>
          ) : (
            <>
              <div style={sectionStyle}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#10B981' }}>
                    Market Structure, Liquidity &amp; Zones
                  </span>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="smc-enabled"
                      checked={smc.enabled}
                      onChange={(e) => updateSmc({ enabled: e.target.checked })}
                    />
                    Enabled
                  </label>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="smc-structure"
                      checked={smc.showStructure}
                      onChange={(e) => updateSmc({ showStructure: e.target.checked })}
                    />
                    Market Structure (BOS / CHoCH)
                  </label>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="smc-fvg"
                      checked={smc.showFvg}
                      onChange={(e) => updateSmc({ showFvg: e.target.checked })}
                    />
                    Fair Value Gaps (FVG)
                  </label>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="smc-ob"
                      checked={smc.showOrderBlocks}
                      onChange={(e) => updateSmc({ showOrderBlocks: e.target.checked })}
                    />
                    Institutional Order Blocks (OB)
                  </label>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="smc-eqhl"
                      checked={smc.showEqualHighsLows}
                      onChange={(e) => updateSmc({ showEqualHighsLows: e.target.checked })}
                    />
                    Equal Highs / Lows (EQH / EQL)
                  </label>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="smc-fvg-unmit"
                      checked={smc.fvgOnlyUnmitigated}
                      onChange={(e) => updateSmc({ fvgOnlyUnmitigated: e.target.checked })}
                    />
                    Only Unmitigated FVGs
                  </label>
                  <label style={checkRowStyle}>
                    <input
                      type="checkbox"
                      data-testid="smc-ob-unmit"
                      checked={smc.obOnlyUnmitigated}
                      onChange={(e) => updateSmc({ obOnlyUnmitigated: e.target.checked })}
                    />
                    Only Unmitigated Order Blocks
                  </label>
                </div>
              </div>

              <div style={sectionStyle}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#38BDF8' }}>
                  Detection Sensitivity
                </span>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                  <label style={labelStyle}>
                    Swing Lookback (bars)
                    <input
                      type="number"
                      min={2}
                      max={20}
                      data-testid="smc-swing-lookback"
                      value={smc.swingLookback}
                      onChange={(e) =>
                        updateSmc({
                          swingLookback: Math.max(2, Math.min(20, Math.round(Number(e.target.value) || 5))),
                        })
                      }
                      style={selectStyle}
                    />
                  </label>
                  <label style={labelStyle}>
                    FVG Min Size (× ATR)
                    <input
                      type="number"
                      min={0}
                      max={3}
                      step={0.05}
                      data-testid="smc-fvg-atr"
                      value={smc.fvgMinAtrRatio}
                      onChange={(e) =>
                        updateSmc({
                          fvgMinAtrRatio: Math.max(0, Math.min(3, Number(e.target.value) || 0.25)),
                        })
                      }
                      style={selectStyle}
                    />
                  </label>
                  <label style={labelStyle}>
                    Max Active Zones
                    <input
                      type="number"
                      min={2}
                      max={25}
                      data-testid="smc-max-zones"
                      value={smc.maxActiveZones}
                      onChange={(e) =>
                        updateSmc({
                          maxActiveZones: Math.max(2, Math.min(25, Math.round(Number(e.target.value) || 8))),
                        })
                      }
                      style={selectStyle}
                    />
                  </label>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            padding: '10px 16px',
            borderTop: `1px solid ${colors.border}`,
          }}
        >
          <button
            type="button"
            data-testid="structural-smc-done-btn"
            onClick={() => setOpen(false)}
            style={{
              background: '#2962FF',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: 6,
              padding: '6px 16px',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
