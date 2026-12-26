import React, { useEffect } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import {
  DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS,
  type VdtPeriodicPeriod,
  type VdtTripleProfileScopeMode,
  type VdtTripleProfileSettings,
} from '../../types/market';

export interface VdtTripleProfileSettingsModalProps {
  open: boolean;
  settings: VdtTripleProfileSettings;
  isLight?: boolean;
  onUpdate: (partial: Partial<VdtTripleProfileSettings>) => void;
  onReset: () => void;
  onClose: () => void;
  onActivateFixedRangeTool?: () => void;
}

const PERIODIC_PERIOD_OPTIONS: ReadonlyArray<{ id: VdtPeriodicPeriod; label: string }> = [
  { id: '15m', label: '15m' },
  { id: '1h', label: '1h' },
  { id: '4h', label: '4h' },
  { id: '1D', label: '1D' },
  { id: '1W', label: '1W' },
  { id: '1M', label: '1M' },
  { id: '3M', label: '3M' },
];

export const VdtTripleProfileSettingsModal: React.FC<VdtTripleProfileSettingsModalProps> = ({
  open,
  settings,
  isLight = false,
  onUpdate,
  onReset,
  onClose,
  onActivateFixedRangeTool,
}) => {
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(open);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const bg = isLight ? '#FFFFFF' : '#0E1320';
  const border = isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(148, 163, 184, 0.18)';
  const text = isLight ? '#0F172A' : '#F1F5F9';
  const subText = isLight ? '#475569' : '#94A3B8';
  const panelBg = isLight ? '#F8FAFC' : '#141B2D';

  const scopes: Array<{ id: VdtTripleProfileScopeMode; label: string }> = [
    { id: 'visible', label: 'Visible Range' },
    { id: 'session', label: 'Current Session' },
    { id: 'periodic', label: 'Periodic' },
    { id: 'last_n', label: 'Last N Bars' },
  ];
  const activePeriod: VdtPeriodicPeriod =
    settings.periodicPeriod ?? DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS.periodicPeriod;
  const safeLookbackBars =
    typeof settings.lookbackBars === 'number' && Number.isFinite(settings.lookbackBars)
      ? settings.lookbackBars
      : DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS.lookbackBars;
  const safeRowCount =
    typeof settings.rowCount === 'number' && Number.isFinite(settings.rowCount)
      ? settings.rowCount
      : DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS.rowCount;
  const safeWidthPercent =
    typeof settings.widthPercent === 'number' && Number.isFinite(settings.widthPercent)
      ? settings.widthPercent
      : DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS.widthPercent;
  const safeConfluencePct = Math.round(
    (typeof settings.confluenceThreshold === 'number' && Number.isFinite(settings.confluenceThreshold)
      ? settings.confluenceThreshold
      : DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS.confluenceThreshold) * 100,
  );

  return (
    <div
      data-testid="vdt-profile-settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label="V·D·T Triple Profile Settings"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10010,
        backgroundColor: 'rgba(2, 6, 18, 0.62)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        ref={cardRef}
        data-testid="vdt-profile-settings-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 420,
          maxWidth: '94vw',
          backgroundColor: bg,
          border: `1px solid ${border}`,
          borderRadius: 12,
          color: text,
          boxShadow: '0 22px 54px rgba(0, 0, 0, 0.5)',
          overflow: 'hidden',
          fontSize: 12.5,
          ...dragStyle,
        }}
      >
        <div
          data-testid="vdt-profile-settings-header"
          onMouseDown={headerDragProps.onMouseDown}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: `1px solid ${border}`,
            ...headerDragProps.style,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: '50%',
                background: 'linear-gradient(135deg, #22D3EE, #34D399, #A78BFA)',
              }}
            />
            <span style={{ fontWeight: 700, fontSize: 13.5 }}>
              V·D·T Triple Profile (Volume · Delta · Time)
            </span>
          </div>
          <button
            type="button"
            aria-label="Close V·D·T Profile Settings"
            onClick={onClose}
            style={{
              background: 'none',
              border: 'none',
              color: subText,
              cursor: 'pointer',
              padding: 4,
              display: 'inline-flex',
            }}
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Scope Selector */}
          <div>
            <div style={{ fontSize: 11, fontWeight: 600, color: subText, marginBottom: 6 }}>
              Calculation Scope
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6 }}>
              {scopes.map((sc) => {
                const active = settings.scope === sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    data-testid={`vdt-scope-${sc.id}`}
                    onClick={() => onUpdate({ scope: sc.id })}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 6,
                      border: `1px solid ${active ? '#22D3EE' : border}`,
                      backgroundColor: active ? 'rgba(34, 211, 238, 0.14)' : panelBg,
                      color: active ? (isLight ? '#0369A1' : '#67E8F9') : text,
                      fontWeight: active ? 700 : 500,
                      fontSize: 11.5,
                      cursor: 'pointer',
                    }}
                  >
                    {sc.label}
                  </button>
                );
              })}
            </div>
          </div>

          {settings.scope === 'periodic' && (
            <div data-testid="vdt-periodic-period-section">
              <div style={{ fontSize: 11, fontWeight: 600, color: subText, marginBottom: 6 }}>
                Periodic Timeframe
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 5 }}>
                {PERIODIC_PERIOD_OPTIONS.map((opt) => {
                  const active = activePeriod === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`vdt-period-${opt.id}`}
                      onClick={() => onUpdate({ periodicPeriod: opt.id })}
                      style={{
                        padding: '5px 4px',
                        borderRadius: 6,
                        border: `1px solid ${active ? '#A78BFA' : border}`,
                        backgroundColor: active ? 'rgba(167, 139, 250, 0.18)' : panelBg,
                        color: active ? (isLight ? '#5B21B6' : '#DDD6FE') : text,
                        fontWeight: active ? 700 : 500,
                        fontSize: 11,
                        cursor: 'pointer',
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {settings.scope === 'last_n' && (
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <span style={{ color: subText }}>Lookback Bars ({safeLookbackBars})</span>
              <input
                type="range"
                min={40}
                max={600}
                step={20}
                value={safeLookbackBars}
                onChange={(e) => onUpdate({ lookbackBars: Number(e.target.value) })}
                style={{ width: 170 }}
              />
            </label>
          )}

          {/* Sliders */}
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <span style={{ color: subText }}>Row Resolution ({safeRowCount} bins)</span>
            <input
              type="range"
              data-testid="vdt-row-count-slider"
              min={20}
              max={80}
              step={4}
              value={safeRowCount}
              onChange={(e) => onUpdate({ rowCount: Number(e.target.value) })}
              style={{ width: 170 }}
            />
          </label>

          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <span style={{ color: subText }}>Stack Width ({safeWidthPercent}%)</span>
            <input
              type="range"
              min={16}
              max={38}
              step={2}
              value={safeWidthPercent}
              onChange={(e) => onUpdate({ widthPercent: Number(e.target.value) })}
              style={{ width: 170 }}
            />
          </label>

          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <span style={{ color: subText }}>
              Confluence Sensitivity ({safeConfluencePct}%)
            </span>
            <input
              type="range"
              min={40}
              max={85}
              step={5}
              value={safeConfluencePct}
              onChange={(e) => onUpdate({ confluenceThreshold: Number(e.target.value) / 100 })}
              style={{ width: 170 }}
            />
          </label>

          {/* Visual Toggles */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: 10,
              borderRadius: 8,
              backgroundColor: panelBg,
              border: `1px solid ${border}`,
            }}
          >
            {(
              [
                ['showTopHud', 'Top Context / Bias / Setup HUD'],
                ['showConfluenceZones', 'Auto Triple-Confluence Zones & Dashed POC'],
                ['showTimeBracket', 'Purple "Hours Here" Time Acceptance Bracket'],
                ['showVwapLine', 'Scoped VWAP Curve'],
                ['dimLvnRows', 'Dim Low-Volume (LVN) Air Pocket Rows'],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  cursor: 'pointer',
                  fontSize: 12,
                }}
              >
                <span>{label}</span>
                <input
                  type="checkbox"
                  data-testid={`vdt-toggle-${key}`}
                  checked={Boolean(settings[key])}
                  onChange={(e) => onUpdate({ [key]: e.target.checked })}
                />
              </label>
            ))}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 16px',
            borderTop: `1px solid ${border}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              onClick={onReset}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 10px',
                borderRadius: 6,
                border: `1px solid ${border}`,
                backgroundColor: 'transparent',
                color: subText,
                cursor: 'pointer',
                fontSize: 11.5,
              }}
            >
              <RotateCcw size={12} />
              <span>Reset</span>
            </button>
            {onActivateFixedRangeTool && (
              <button
                type="button"
                data-testid="vdt-modal-draw-fixed-range-btn"
                onClick={() => {
                  onActivateFixedRangeTool();
                  onClose();
                }}
                style={{
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid rgba(34, 211, 238, 0.45)',
                  backgroundColor: 'rgba(34, 211, 238, 0.12)',
                  color: isLight ? '#0369A1' : '#67E8F9',
                  fontWeight: 600,
                  cursor: 'pointer',
                  fontSize: 11.5,
                }}
              >
                + Fixed Range (Drag)
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '6px 16px',
              borderRadius: 6,
              border: 'none',
              backgroundColor: '#22D3EE',
              color: '#04121E',
              fontWeight: 700,
              fontSize: 12,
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
