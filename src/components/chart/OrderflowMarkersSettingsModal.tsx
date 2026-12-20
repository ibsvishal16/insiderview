import React, { useEffect } from 'react';
import { RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { DEFAULT_ORDERFLOW_MARKERS_SETTINGS } from '../../types/market';

export const OrderflowMarkersSettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isOrderflowMarkersSettingsModalOpen);
  const setOpen = useAppStore((s) => s.setOrderflowMarkersSettingsModalOpen);
  const settings = useAppStore((s) => s.orderflowMarkersSettings);
  const updateSettings = useAppStore((s) => s.updateOrderflowMarkersSettings);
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
    fontSize: 11,
    color: colors.text,
    cursor: 'pointer',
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
              Orderflow Indicators Settings
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              data-testid="ofm-reset-defaults-btn"
              onClick={() => updateSettings({ ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS })}
              title="Reset all Orderflow Indicator settings to defaults"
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
          {/* Swing Delta Divergence */}
          <div style={sectionStyle}>
            <span style={{ fontSize: 12, fontWeight: 700, color: '#34D399' }}>
              Swing Delta Divergence
            </span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
              <label style={checkRowStyle}>
                <input
                  type="checkbox"
                  data-testid="ofm-div-enabled"
                  checked={settings.divergenceMarkersEnabled}
                  onChange={(e) => updateSettings({ divergenceMarkersEnabled: e.target.checked })}
                />
                On-Chart Delta Divergence Markers (DIV)
              </label>
              <label style={labelStyle}>
                Divergence Pivot Lookback (bars)
                <input
                  type="number"
                  min={2}
                  max={15}
                  data-testid="ofm-div-lookback"
                  value={settings.divergenceLookback}
                  onChange={(e) =>
                    updateSettings({
                      divergenceLookback: Math.min(15, Math.max(2, Math.round(Number(e.target.value) || 5))),
                    })
                  }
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
            justifyContent: 'flex-end',
            padding: '10px 16px',
            borderTop: `1px solid ${colors.border}`,
          }}
        >
          <button
            type="button"
            data-testid="ofm-settings-done-btn"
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
