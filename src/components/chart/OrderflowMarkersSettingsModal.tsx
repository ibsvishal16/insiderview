import React, { useEffect, useState } from 'react';
import { RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import { useAppStore } from '../../store/useAppStore';
import { DEFAULT_ORDERFLOW_MARKERS_SETTINGS } from '../../types/market';

interface BufferedNumberInputProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  fallback: number;
  onCommit: (next: number) => void;
  style: React.CSSProperties;
  testId?: string;
}

/**
 * Local-buffered numeric input so multi-digit edits (e.g. clearing "12" to type "20" or "2.5")
 * are never prematurely clamped mid-keystroke; arrow steppers & blur/Enter commit cleanly.
 */
const BufferedNumberInput: React.FC<BufferedNumberInputProps> = ({
  value,
  min,
  max,
  step = 1,
  fallback,
  onCommit,
  style,
  testId,
}) => {
  const [draft, setDraft] = useState<string>(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = (raw: string) => {
    const parsed = Number(raw);
    const next = Number.isFinite(parsed) && raw.trim() !== '' ? Math.min(max, Math.max(min, parsed)) : fallback;
    setDraft(String(next));
    onCommit(next);
  };

  return (
    <input
      type="number"
      step={step}
      min={min}
      max={max}
      data-testid={testId}
      value={draft}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const parsed = Number(raw);
        if (raw.trim() !== '' && Number.isFinite(parsed) && parsed >= min && parsed <= max) {
          onCommit(parsed);
        }
      }}
      onBlur={() => commit(draft)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit(draft);
        }
      }}
      style={style}
    />
  );
};

export const OrderflowMarkersSettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isOrderflowMarkersSettingsModalOpen);
  const setOpen = useAppStore((s) => s.setOrderflowMarkersSettingsModalOpen);
  const settings = useAppStore((s) => s.orderflowMarkersSettings);
  const updateSettings = useAppStore((s) => s.updateOrderflowMarkersSettings);
  const appTheme = useAppStore((s) => s.appTheme);

  const isDark = appTheme !== 'light';
  const isMidnight = appTheme === 'midnight';
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(isOpen);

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
    sub: isDark ? '#94A3B8' : '#475569',
    inputBg: isMidnight ? '#060A12' : isDark ? '#131722' : '#FFFFFF',
    // WCAG AA compliant section header colors for both Dark & Light themes
    hvnHeading: isDark ? '#38BDF8' : '#0369A1',
    imbHeading: isDark ? '#F59E0B' : '#B45309',
    absHeading: isDark ? '#FB7185' : '#BE123C',
    divHeading: isDark ? '#34D399' : '#047857',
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
    width: '100%',
    boxSizing: 'border-box',
  };

  const checkRowStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 11,
    color: colors.text,
    cursor: 'pointer',
  };

  // Non-destructive Reset: restores thresholds, caps, and colors to defaults while preserving active toggles!
  const handleResetThresholds = () => {
    updateSettings({
      ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
      hvnProfileEnabled: settings.hvnProfileEnabled,
      hvnProfileHidden: settings.hvnProfileHidden,
      imbalanceLevelsEnabled: settings.imbalanceLevelsEnabled,
      imbalanceLevelsHidden: settings.imbalanceLevelsHidden,
      heavyAbsorptionEnabled: settings.heavyAbsorptionEnabled,
      heavyAbsorptionHidden: settings.heavyAbsorptionHidden,
      divergenceMarkersEnabled: settings.divergenceMarkersEnabled,
      divergenceMarkersHidden: settings.divergenceMarkersHidden,
      sweepMarkersEnabled: settings.sweepMarkersEnabled,
    });
  };

  return (
    <div
      data-testid="orderflow-markers-settings-modal"
      onClick={() => setOpen(false)}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10050,
        background: 'rgba(2, 6, 23, 0.58)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        ref={cardRef}
        data-testid="orderflow-markers-settings-card"
        role="dialog"
        aria-modal="true"
        aria-label="Orderflow Indicators Settings"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 560,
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
          ...dragStyle,
        }}
      >
        {/* Header (Movable) */}
        <div
          data-testid="orderflow-markers-settings-header"
          onMouseDown={headerDragProps.onMouseDown}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: `1px solid ${colors.border}`,
            ...headerDragProps.style,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <SlidersHorizontal size={15} color={colors.hvnHeading} />
            <span style={{ fontSize: 13, fontWeight: 700 }}>
              Orderflow Indicators Settings
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              data-testid="ofm-reset-defaults-btn"
              onClick={handleResetThresholds}
              title="Reset thresholds & colors to defaults (keeps active overlays ON)"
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
              aria-label="Close Orderflow Settings"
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
          {/* 1. HVN Profile (Unmitigated High Volume Node Bars) */}
          <div style={sectionStyle}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: colors.hvnHeading }}>
                HVN Profile (High Volume Node Zones)
              </span>
              <label style={checkRowStyle}>
                <input
                  type="checkbox"
                  data-testid="ofm-hvn-enabled"
                  checked={settings.hvnProfileEnabled}
                  onChange={(e) => updateSettings({ hvnProfileEnabled: e.target.checked, hvnProfileHidden: false })}
                />
                Enabled
              </label>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 }}>
              <label style={labelStyle}>
                Min Vol Ratio (× median)
                <BufferedNumberInput
                  step={0.1}
                  min={1.1}
                  max={4.5}
                  fallback={1.6}
                  testId="ofm-hvn-ratio"
                  value={settings.hvnMinRatio}
                  onCommit={(v) => updateSettings({ hvnMinRatio: v })}
                  style={selectStyle}
                />
              </label>
              <label style={labelStyle}>
                Max Active Zones
                <BufferedNumberInput
                  min={3}
                  max={28}
                  fallback={12}
                  testId="ofm-hvn-max-zones"
                  value={settings.hvnMaxZones}
                  onCommit={(v) => updateSettings({ hvnMaxZones: Math.round(v) })}
                  style={selectStyle}
                />
              </label>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10 }}>
                <label style={{ ...labelStyle, flex: 1 }}>
                  Demand
                  <input
                    type="color"
                    value={settings.hvnBuyColor}
                    onChange={(e) => updateSettings({ hvnBuyColor: e.target.value })}
                    style={{ width: '100%', height: 24, border: 'none', background: 'transparent', cursor: 'pointer' }}
                  />
                </label>
                <label style={{ ...labelStyle, flex: 1 }}>
                  Supply
                  <input
                    type="color"
                    value={settings.hvnSellColor}
                    onChange={(e) => updateSettings({ hvnSellColor: e.target.value })}
                    style={{ width: '100%', height: 24, border: 'none', background: 'transparent', cursor: 'pointer' }}
                  />
                </label>
              </div>
            </div>
            <label style={checkRowStyle}>
              <input
                type="checkbox"
                checked={settings.hvnExtendUntilMitigated}
                onChange={(e) => updateSettings({ hvnExtendUntilMitigated: e.target.checked })}
              />
              Extend zones right until broken / mitigated (clean auto-stop)
            </label>
          </div>

          {/* 2. Imbalance Levels (Stacked Imbalance Rays) */}
          <div style={sectionStyle}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: colors.imbHeading }}>
                Imbalance Levels (Stacked Rays)
              </span>
              <label style={checkRowStyle}>
                <input
                  type="checkbox"
                  data-testid="ofm-imbalance-enabled"
                  checked={settings.imbalanceLevelsEnabled}
                  onChange={(e) =>
                    updateSettings({ imbalanceLevelsEnabled: e.target.checked, imbalanceLevelsHidden: false })
                  }
                />
                Enabled
              </label>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(105px, 1fr))', gap: 8 }}>
              <label style={labelStyle}>
                Ratio (×)
                <BufferedNumberInput
                  step={0.5}
                  min={1.8}
                  max={8}
                  fallback={3.0}
                  value={settings.imbalanceMinRatio}
                  onCommit={(v) => updateSettings({ imbalanceMinRatio: v })}
                  style={selectStyle}
                />
              </label>
              <label style={labelStyle}>
                Min Stack
                <BufferedNumberInput
                  min={2}
                  max={8}
                  fallback={3}
                  value={settings.imbalanceMinStack}
                  onCommit={(v) => updateSettings({ imbalanceMinStack: Math.round(v) })}
                  style={selectStyle}
                />
              </label>
              <label style={labelStyle}>
                Max Rays
                <BufferedNumberInput
                  min={4}
                  max={30}
                  fallback={14}
                  value={settings.imbalanceMaxLevels}
                  onCommit={(v) => updateSettings({ imbalanceMaxLevels: Math.round(v) })}
                  style={selectStyle}
                />
              </label>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6 }}>
                <label style={{ ...labelStyle, flex: 1 }}>
                  Buy
                  <input
                    type="color"
                    value={settings.imbalanceBuyColor}
                    onChange={(e) => updateSettings({ imbalanceBuyColor: e.target.value })}
                    style={{ width: '100%', height: 24, border: 'none', background: 'transparent', cursor: 'pointer' }}
                  />
                </label>
                <label style={{ ...labelStyle, flex: 1 }}>
                  Sell
                  <input
                    type="color"
                    value={settings.imbalanceSellColor}
                    onChange={(e) => updateSettings({ imbalanceSellColor: e.target.value })}
                    style={{ width: '100%', height: 24, border: 'none', background: 'transparent', cursor: 'pointer' }}
                  />
                </label>
              </div>
            </div>
            <label style={checkRowStyle}>
              <input
                type="checkbox"
                checked={settings.imbalanceExtendUntilMitigated}
                onChange={(e) => updateSettings({ imbalanceExtendUntilMitigated: e.target.checked })}
              />
              Extend untested rays right until price touches them (exact TP/SL targets)
            </label>
          </div>

          {/* 3. Heavy Absorption (Glowing Wick Circles) */}
          <div style={sectionStyle}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: colors.absHeading }}>
                Heavy Absorption (Wick Circles)
              </span>
              <label style={checkRowStyle}>
                <input
                  type="checkbox"
                  data-testid="ofm-heavy-abs-enabled"
                  checked={settings.heavyAbsorptionEnabled}
                  onChange={(e) =>
                    updateSettings({ heavyAbsorptionEnabled: e.target.checked, heavyAbsorptionHidden: false })
                  }
                />
                Enabled
              </label>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 }}>
              <label style={labelStyle}>
                Min Vol Ratio (× median)
                <BufferedNumberInput
                  step={0.1}
                  min={1.2}
                  max={5.0}
                  fallback={1.7}
                  testId="ofm-heavy-abs-ratio"
                  value={settings.heavyAbsorptionMinRatio}
                  onCommit={(v) => updateSettings({ heavyAbsorptionMinRatio: v })}
                  style={selectStyle}
                />
              </label>
              <label style={labelStyle}>
                Low Wick (Buy Abs)
                <input
                  type="color"
                  value={settings.heavyAbsorptionBuyColor}
                  onChange={(e) => updateSettings({ heavyAbsorptionBuyColor: e.target.value })}
                  style={{ width: '100%', height: 24, border: 'none', background: 'transparent', cursor: 'pointer' }}
                />
              </label>
              <label style={labelStyle}>
                High Wick (Sell Abs)
                <input
                  type="color"
                  value={settings.heavyAbsorptionSellColor}
                  onChange={(e) => updateSettings({ heavyAbsorptionSellColor: e.target.value })}
                  style={{ width: '100%', height: 24, border: 'none', background: 'transparent', cursor: 'pointer' }}
                />
              </label>
            </div>
          </div>

          {/* 4. Swing Delta Divergence */}
          <div style={sectionStyle}>
            <span style={{ fontSize: 12, fontWeight: 700, color: colors.divHeading }}>
              Swing Delta Divergence
            </span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
              <label style={checkRowStyle}>
                <input
                  type="checkbox"
                  data-testid="ofm-divergence-enabled"
                  checked={settings.divergenceMarkersEnabled}
                  onChange={(e) =>
                    updateSettings({
                      divergenceMarkersEnabled: e.target.checked,
                      divergenceMarkersHidden: false,
                    })
                  }
                />
                Delta Divergence (DIV ↑/↓)
              </label>
              <label style={labelStyle}>
                Pivot Lookback (bars)
                <BufferedNumberInput
                  min={2}
                  max={15}
                  fallback={5}
                  testId="ofm-div-lookback"
                  value={settings.divergenceLookback}
                  onCommit={(v) => updateSettings({ divergenceLookback: Math.round(v) })}
                  style={selectStyle}
                />
              </label>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            padding: '10px 14px',
            borderTop: `1px solid ${colors.border}`,
          }}
        >
          <button
            type="button"
            data-testid="ofm-settings-done-btn"
            onClick={() => setOpen(false)}
            style={{
              background: '#2563EB',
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
