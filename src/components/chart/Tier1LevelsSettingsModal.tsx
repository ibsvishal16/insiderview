import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, GripHorizontal, RotateCcw, X } from 'lucide-react';
import {
  FIFTY_TWO_WEEK_VISIBILITY_BANDS,
  createDefaultFiftyTwoWeekVisibility,
  isFiftyTwoWeekVisibleOnTimeframe,
} from '../../chart-engine';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import { TradingViewColorPicker } from '../common/TradingViewColorPicker';
import type {
  AppThemeId,
  CprPivotMethod,
  CprPivotPeriod,
  CprPivotsSettings,
  FiftyTwoWeekLineConfig,
  FiftyTwoWeekLineExtend,
  FiftyTwoWeekLineStyle,
  FiftyTwoWeekTimeframeVisibility,
  OrbDurationMinutes,
  OrbSettings,
  PrevHighLowSettings,
  SessionTimezoneMode,
  Timeframe,
} from '../../types/market';
import type { Tier1ComputedBundle, Tier1LevelTarget } from './Tier1LevelsOverlay';

export type Tier1ModalTab = 'inputs' | 'style' | 'coordinates' | 'visibility';
type VisPresetId = 'all' | 'intraday' | 'swing' | 'daily_plus' | 'custom';

export interface Tier1LevelsSettingsModalProps {
  target: Tier1LevelTarget | null;
  cprSettings: CprPivotsSettings;
  prevHlcSettings: PrevHighLowSettings;
  orbSettings: OrbSettings;
  computedLevels?: Tier1ComputedBundle | null;
  activeTimeframe?: Timeframe;
  effectivePrecision?: number;
  appTheme?: AppThemeId;
  onUpdateCpr: (partial: Partial<CprPivotsSettings>) => void;
  onResetCpr: () => void;
  onUpdatePrevHlc: (partial: Partial<PrevHighLowSettings>) => void;
  onResetPrevHlc: () => void;
  onUpdateOrb: (partial: Partial<OrbSettings>) => void;
  onResetOrb: () => void;
  onClose: () => void;
}

const CPR_METHOD_OPTIONS: ReadonlyArray<{ value: CprPivotMethod; label: string }> = [
  { value: 'cpr_standard', label: 'CPR + Standard (R1–R3 / S1–S3)' },
  { value: 'camarilla', label: 'CPR + Camarilla (R1–R4 / S1–S4)' },
  { value: 'fibonacci', label: 'CPR + Fibonacci Pivots' },
  { value: 'cpr_only', label: 'CPR Only (TC / PP / BC)' },
];

const CPR_PERIOD_OPTIONS: ReadonlyArray<{ value: CprPivotPeriod; label: string }> = [
  { value: 'daily', label: 'Daily Pivots' },
  { value: 'weekly', label: 'Weekly Pivots' },
  { value: 'monthly', label: 'Monthly Pivots' },
];

const SESSION_TZ_OPTIONS: ReadonlyArray<{ value: SessionTimezoneMode; label: string }> = [
  { value: 'auto', label: 'Auto (Exchange Session)' },
  { value: 'ist', label: 'India NSE / MCX (IST)' },
  { value: 'utc', label: 'Crypto / Global (UTC)' },
  { value: 'ny', label: 'New York (EST)' },
  { value: 'london', label: 'London (UTC)' },
];

const ORB_DURATION_OPTIONS: ReadonlyArray<{ value: string; label: string; mins: OrbDurationMinutes }> = [
  { value: '5', label: '5 Minutes (Scalp ORB)', mins: 5 },
  { value: '15', label: '15 Minutes (Classic ORB)', mins: 15 },
  { value: '30', label: '30 Minutes (Intraday ORB)', mins: 30 },
  { value: '60', label: '1 Hour (Swing ORB)', mins: 60 },
];

const EXTEND_OPTIONS: ReadonlyArray<{ value: FiftyTwoWeekLineExtend; label: string }> = [
  { value: 'from_level', label: 'From Session Start → Right' },
  { value: 'full', label: 'Full Chart Width' },
  { value: 'right_half', label: 'Right Side Only' },
];

const LABEL_POS_OPTIONS: ReadonlyArray<{ value: 'right' | 'left'; label: string }> = [
  { value: 'right', label: 'Right Edge' },
  { value: 'left', label: 'Left Edge' },
];

const COORD_MODE_OPTIONS: ReadonlyArray<{ value: 'auto' | 'custom'; label: string }> = [
  { value: 'auto', label: 'Auto (Live Session)' },
  { value: 'custom', label: 'Custom (Manual)' },
];

const VIS_PRESET_OPTIONS: ReadonlyArray<{ value: VisPresetId; label: string }> = [
  { value: 'all', label: 'All Timeframes' },
  { value: 'intraday', label: 'Intraday (≤ 4H)' },
  { value: 'swing', label: 'Swing (1H – 1W)' },
  { value: 'daily_plus', label: 'Daily & Above (≥ 1D)' },
  { value: 'custom', label: 'Custom Range' },
];

const LINE_WIDTHS = [1, 2, 3, 4] as const;
const LINE_STYLES: ReadonlyArray<{ id: FiftyTwoWeekLineStyle; label: string; dash: string }> = [
  { id: 'solid', label: 'Solid', dash: '' },
  { id: 'dashed', label: 'Dashed', dash: '6 3' },
  { id: 'dotted', label: 'Dotted', dash: '2 3' },
];

interface DropOpt<T extends string> {
  value: T;
  label: string;
  renderPreview?: () => React.ReactNode;
}

function PortaledDropdown<T extends string>({
  value,
  options,
  onChange,
  disabled = false,
  testId,
  width = 200,
  align = 'right',
  theme,
}: {
  value: T;
  options: ReadonlyArray<DropOpt<T>>;
  onChange: (next: T) => void;
  disabled?: boolean;
  testId: string;
  width?: number | string;
  align?: 'left' | 'right';
  theme: {
    inputBg: string;
    dropdownBg: string;
    border: string;
    text: string;
    subText: string;
    accent: string;
    accentSoft: string;
  };
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ top: 0, left: 0, minWidth: 140 });
  const selected = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const sync = () => {
      const r = triggerRef.current?.getBoundingClientRect();
      if (!r) return;
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
      const estH = Math.min(240, options.length * 32 + 10);
      const mw = Math.max(r.width, 136);
      const fitsBelow = r.bottom + 4 + estH <= vh - 8;
      const top = fitsBelow ? Math.round(r.bottom + 4) : Math.max(8, Math.round(r.top - estH - 4));
      const rawLeft = align === 'right' ? r.right - mw : r.left;
      const left = Math.max(8, Math.min(vw - mw - 8, Math.round(rawLeft)));
      setPos({ top, left, minWidth: Math.round(mw) });
    };
    sync();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current && !triggerRef.current.contains(t) && (!menuRef.current || !menuRef.current.contains(t))) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', sync);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', sync);
    };
  }, [open, align, options.length]);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        data-testid={testId}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          if (!disabled) setOpen((v) => !v);
        }}
        style={{
          width,
          height: 30,
          padding: '0 9px',
          borderRadius: 6,
          border: `1px solid ${open ? theme.accent : theme.border}`,
          background: theme.inputBg,
          color: theme.text,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          fontSize: 12.5,
          fontWeight: 400,
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.55 : 1,
          whiteSpace: 'nowrap',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {selected?.renderPreview?.()}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{selected?.label}</span>
        </span>
        <ChevronDown
          size={13}
          style={{
            color: theme.subText,
            flexShrink: 0,
            transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
            transition: 'transform 120ms ease',
          }}
        />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            data-tier1-dropdown-menu="true"
            data-testid={`${testId}-menu`}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              minWidth: pos.minWidth,
              zIndex: 10055,
              background: theme.dropdownBg,
              border: `1px solid ${theme.border}`,
              borderRadius: 8,
              padding: 4,
              boxShadow: '0 14px 36px rgba(0, 0, 0, 0.48)',
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, Ubuntu, sans-serif",
            }}
          >
            {options.map((opt) => {
              const active = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-testid={`${testId}-opt-${opt.value}`}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  style={{
                    width: '100%',
                    padding: '6px 9px',
                    borderRadius: 5,
                    border: 'none',
                    background: active ? theme.accentSoft : 'transparent',
                    color: active ? theme.text : theme.subText,
                    fontSize: 12.5,
                    fontWeight: active ? 600 : 400,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    textAlign: 'left',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    {opt.renderPreview?.()}
                    <span>{opt.label}</span>
                  </span>
                  {active && <Check size={12} style={{ color: theme.accent, flexShrink: 0 }} />}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}

function detectVisPreset(v: FiftyTwoWeekTimeframeVisibility): VisPresetId {
  if (v.seconds.enabled && v.minutes.enabled && v.hours.enabled && v.hours.max === 24 && v.days.enabled && v.weeks.enabled && v.months.enabled) {
    return 'all';
  }
  if (v.seconds.enabled && v.minutes.enabled && v.hours.enabled && v.hours.max === 4 && !v.days.enabled && !v.weeks.enabled && !v.months.enabled) {
    return 'intraday';
  }
  if (!v.seconds.enabled && !v.minutes.enabled && v.hours.enabled && v.days.enabled && v.weeks.enabled && !v.months.enabled) {
    return 'swing';
  }
  if (!v.seconds.enabled && !v.minutes.enabled && !v.hours.enabled && v.days.enabled && v.weeks.enabled && v.months.enabled) {
    return 'daily_plus';
  }
  return 'custom';
}

function buildPresetVisibility(preset: VisPresetId): FiftyTwoWeekTimeframeVisibility | null {
  if (preset === 'custom') return null;
  if (preset === 'all') return createDefaultFiftyTwoWeekVisibility();
  if (preset === 'intraday') {
    return {
      seconds: { enabled: true, min: 1, max: 59 },
      minutes: { enabled: true, min: 1, max: 59 },
      hours: { enabled: true, min: 1, max: 4 },
      days: { enabled: false, min: 1, max: 366 },
      weeks: { enabled: false, min: 1, max: 52 },
      months: { enabled: false, min: 1, max: 12 },
    };
  }
  if (preset === 'swing') {
    return {
      seconds: { enabled: false, min: 1, max: 59 },
      minutes: { enabled: false, min: 1, max: 59 },
      hours: { enabled: true, min: 1, max: 24 },
      days: { enabled: true, min: 1, max: 366 },
      weeks: { enabled: true, min: 1, max: 52 },
      months: { enabled: false, min: 1, max: 12 },
    };
  }
  return {
    seconds: { enabled: false, min: 1, max: 59 },
    minutes: { enabled: false, min: 1, max: 59 },
    hours: { enabled: false, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  };
}

export const Tier1LevelsSettingsModal: React.FC<Tier1LevelsSettingsModalProps> = ({
  target,
  cprSettings,
  prevHlcSettings,
  orbSettings,
  computedLevels = null,
  activeTimeframe = '15m',
  effectivePrecision = 2,
  appTheme = 'dark',
  onUpdateCpr,
  onResetCpr,
  onUpdatePrevHlc,
  onResetPrevHlc,
  onUpdateOrb,
  onResetOrb,
  onClose,
}) => {
  const open = target !== null;
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(open);
  const [activeTab, setActiveTab] = useState<Tier1ModalTab>('inputs');

  useEffect(() => {
    if (open) setActiveTab('inputs');
  }, [open, target]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Yield to any open portaled dropdown so 1st Escape closes the dropdown, 2nd Escape closes modal
        if (typeof document !== 'undefined' && document.querySelector('[data-tier1-dropdown-menu="true"]')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const activeVisibility = useMemo(() => {
    if (target === 'cpr') return cprSettings.visibility;
    if (target === 'prev_hlc') return prevHlcSettings.visibility;
    return orbSettings.visibility;
  }, [target, cprSettings.visibility, prevHlcSettings.visibility, orbSettings.visibility]);

  const isVisibleOnCurrentTf = useMemo(
    () => isFiftyTwoWeekVisibleOnTimeframe(activeVisibility, activeTimeframe),
    [activeVisibility, activeTimeframe],
  );
  const activeVisPreset = useMemo(() => detectVisPreset(activeVisibility), [activeVisibility]);

  if (!target) return null;

  const isLight = appTheme === 'light';
  const isNebula = appTheme === 'nebula';
  const bg = isLight ? '#FFFFFF' : isNebula ? '#090E22' : '#0E1320';
  const panelBg = isLight ? '#F8FAFC' : isNebula ? '#0F1633' : '#141B2D';
  const inputBg = isLight ? '#FFFFFF' : '#0B101B';
  const dropdownBg = isLight ? '#FFFFFF' : isNebula ? '#0D142E' : '#121826';
  const border = isLight
    ? 'rgba(15, 23, 42, 0.14)'
    : isNebula
      ? 'rgba(124, 92, 255, 0.28)'
      : 'rgba(148, 163, 184, 0.18)';
  const text = isLight ? '#131722' : '#F0F3FA';
  const subText = isLight ? '#64748B' : '#8A94A6';
  const accent = isNebula ? '#36D6B8' : '#2962FF';
  const accentSoft = isNebula ? 'rgba(54, 214, 184, 0.16)' : 'rgba(41, 98, 255, 0.16)';

  const dropTheme = { inputBg, dropdownBg, border, text, subText, accent, accentSoft };
  const inputStyle: React.CSSProperties = {
    background: inputBg,
    color: text,
    border: `1px solid ${border}`,
    borderRadius: 6,
    padding: '5px 8px',
    height: 30,
    fontSize: 12.5,
    fontWeight: 400,
    outline: 'none',
    fontVariantNumeric: 'tabular-nums',
  };

  const title =
    target === 'cpr'
      ? 'CPR & Pivot Points Settings'
      : target === 'prev_hlc'
        ? 'Previous Day / Week / Month H/L Settings'
        : 'Opening Range Breakout (ORB) Settings';

  const handleReset = () => {
    if (target === 'cpr') onResetCpr();
    else if (target === 'prev_hlc') onResetPrevHlc();
    else onResetOrb();
  };

  const patchVisibility = (next: FiftyTwoWeekTimeframeVisibility) => {
    if (target === 'cpr') onUpdateCpr({ visibility: next });
    else if (target === 'prev_hlc') onUpdatePrevHlc({ visibility: next });
    else onUpdateOrb({ visibility: next });
  };

  const renderLineStyleCard = (
    keyId: string,
    label: string,
    subtitle: string,
    cfg: FiftyTwoWeekLineConfig,
    onPatch: (p: Partial<FiftyTwoWeekLineConfig>) => void,
  ) => {
    const widthOpts: DropOpt<string>[] = LINE_WIDTHS.map((w) => ({
      value: String(w),
      label: `${w}px`,
      renderPreview: () => (
        <span style={{ display: 'inline-block', width: 18, height: w, borderRadius: 2, backgroundColor: cfg.color }} />
      ),
    }));
    const styleOpts: DropOpt<FiftyTwoWeekLineStyle>[] = LINE_STYLES.map((st) => ({
      value: st.id,
      label: st.label,
      renderPreview: () => (
        <svg width="22" height="6" viewBox="0 0 22 6" aria-hidden="true">
          <line x1="1" y1="3" x2="21" y2="3" stroke={cfg.color} strokeWidth={Math.min(3, cfg.lineWidth)} strokeDasharray={st.dash || undefined} />
        </svg>
      ),
    }));

    return (
      <div
        key={keyId}
        style={{
          background: panelBg,
          border: `1px solid ${border}`,
          borderRadius: 8,
          padding: 10,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          opacity: cfg.enabled ? 1 : 0.62,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              data-testid={`tier1-${target}-${keyId}-enabled`}
              checked={cfg.enabled}
              onChange={(e) => onPatch({ enabled: e.target.checked })}
            />
            <div>
              <div style={{ fontWeight: 600, fontSize: 13 }}>{label}</div>
              <div style={{ fontSize: 11.5, color: subText }}>{subtitle}</div>
            </div>
          </label>
          <TradingViewColorPicker
            color={cfg.color}
            opacity={cfg.opacity}
            showOpacity={true}
            disabled={!cfg.enabled}
            testId={`tier1-${target}-${keyId}-color`}
            ariaLabel={`${label} color`}
            onApply={(color, opacity) => onPatch({ color, opacity })}
          />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span style={{ fontSize: 11.5, color: subText }}>Thickness</span>
            <PortaledDropdown
              value={String(cfg.lineWidth)}
              options={widthOpts}
              disabled={!cfg.enabled}
              testId={`tier1-${target}-${keyId}-width-dropdown`}
              width="100%"
              align="left"
              theme={dropTheme}
              onChange={(v) => onPatch({ lineWidth: Number(v) })}
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span style={{ fontSize: 11.5, color: subText }}>Line Style</span>
            <PortaledDropdown
              value={cfg.lineStyle}
              options={styleOpts}
              disabled={!cfg.enabled}
              testId={`tier1-${target}-${keyId}-style-dropdown`}
              width="100%"
              align="right"
              theme={dropTheme}
              onChange={(lineStyle) => onPatch({ lineStyle })}
            />
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ fontSize: 11.5, color: subText }}>Label Text</span>
          <input
            type="text"
            maxLength={32}
            disabled={!cfg.enabled}
            data-testid={`tier1-${target}-${keyId}-label`}
            value={cfg.labelText}
            onChange={(e) => onPatch({ labelText: e.target.value })}
            style={{ ...inputStyle, width: 186 }}
          />
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid="tier1-levels-settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10018,
        backgroundColor: 'rgba(2, 6, 18, 0.22)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        ref={cardRef}
        data-testid="tier1-levels-settings-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 480,
          maxWidth: '95vw',
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: bg,
          border: `1px solid ${border}`,
          borderRadius: 12,
          color: text,
          boxShadow: '0 22px 54px rgba(0, 0, 0, 0.52)',
          overflow: 'hidden',
          fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, Ubuntu, sans-serif",
          fontSize: 13,
          fontWeight: 400,
          lineHeight: '18px',
          WebkitFontSmoothing: 'antialiased',
          ...dragStyle,
        }}
      >
        {/* Movable Header */}
        <div
          data-testid="tier1-levels-settings-header"
          onMouseDown={headerDragProps.onMouseDown}
          title="Drag to move settings box"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '11px 14px',
            borderBottom: `1px solid ${border}`,
            ...headerDragProps.style,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <GripHorizontal size={14} style={{ color: subText, flexShrink: 0 }} />
            <span style={{ fontWeight: 600, fontSize: 14 }}>{title}</span>
          </div>
          <button
            type="button"
            aria-label="Close Settings"
            data-testid="tier1-levels-settings-close"
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              color: subText,
              cursor: 'pointer',
              padding: 4,
              borderRadius: 6,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* 4 Tabs */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 2,
            padding: '0 14px',
            borderBottom: `1px solid ${border}`,
            backgroundColor: panelBg,
          }}
        >
          {(
            [
              { id: 'inputs', label: 'Inputs' },
              { id: 'style', label: 'Style' },
              { id: 'coordinates', label: 'Coordinates' },
              { id: 'visibility', label: 'Visibility' },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`tier1-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  borderBottom: active ? `2px solid ${accent}` : '2px solid transparent',
                  color: active ? text : subText,
                  fontWeight: active ? 600 : 400,
                  fontSize: 13,
                  padding: '9px 12px',
                  cursor: 'pointer',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Scrollable Body */}
        <div style={{ padding: 14, overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 11 }}>
          {/* TAB 1: INPUTS */}
          {activeTab === 'inputs' && target === 'cpr' && (
            <div data-testid="tier1-panel-inputs" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Pivot Type</span>
                  <PortaledDropdown
                    value={cprSettings.pivotMethod}
                    options={CPR_METHOD_OPTIONS}
                    testId="tier1-cpr-method-dropdown"
                    width={228}
                    theme={dropTheme}
                    onChange={(pivotMethod) => onUpdateCpr({ pivotMethod })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Pivot Period</span>
                  <PortaledDropdown
                    value={cprSettings.period}
                    options={CPR_PERIOD_OPTIONS}
                    testId="tier1-cpr-period-dropdown"
                    width={228}
                    theme={dropTheme}
                    onChange={(period) => onUpdateCpr({ period })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Session Timezone</span>
                  <PortaledDropdown
                    value={cprSettings.sessionTimezone}
                    options={SESSION_TZ_OPTIONS}
                    testId="tier1-cpr-tz-dropdown"
                    width={228}
                    theme={dropTheme}
                    onChange={(sessionTimezone) => onUpdateCpr({ sessionTimezone })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Line Span</span>
                  <PortaledDropdown
                    value={cprSettings.extendMode}
                    options={EXTEND_OPTIONS}
                    testId="tier1-cpr-extend-dropdown"
                    width={228}
                    theme={dropTheme}
                    onChange={(extendMode) => onUpdateCpr({ extendMode })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Label Side</span>
                  <PortaledDropdown
                    value={cprSettings.labelPosition}
                    options={LABEL_POS_OPTIONS}
                    testId="tier1-cpr-labelpos-dropdown"
                    width={228}
                    theme={dropTheme}
                    onChange={(labelPosition) => onUpdateCpr({ labelPosition })}
                  />
                </div>
              </div>

              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(
                  [
                    { key: 'showLabels', label: 'Show Level Labels on Chart' },
                    { key: 'showPriceInLabel', label: 'Show Exact Price in Label' },
                    { key: 'showCprCloud', label: 'Shade CPR Band (TC – BC Cloud)' },
                    { key: 'showVirginCpr', label: 'Detect & Mark Virgin CPR' },
                    { key: 'showS3R3', label: 'Show R3/S3 (and Camarilla R4/S4)' },
                  ] as const
                ).map((row) => (
                  <label key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span>{row.label}</span>
                    <input
                      type="checkbox"
                      data-testid={`tier1-cpr-toggle-${row.key}`}
                      checked={Boolean(cprSettings[row.key])}
                      onChange={(e) => onUpdateCpr({ [row.key]: e.target.checked })}
                    />
                  </label>
                ))}
                {cprSettings.showCprCloud && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ color: subText }}>CPR Cloud Opacity ({Math.round(cprSettings.cprCloudOpacity * 100)}%)</span>
                    <input
                      type="range"
                      min={0.03}
                      max={0.35}
                      step={0.01}
                      value={cprSettings.cprCloudOpacity}
                      onChange={(e) => onUpdateCpr({ cprCloudOpacity: Number(e.target.value) })}
                      style={{ width: 150 }}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'inputs' && target === 'prev_hlc' && (
            <div data-testid="tier1-panel-inputs" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Session Timezone</span>
                  <PortaledDropdown
                    value={prevHlcSettings.sessionTimezone}
                    options={SESSION_TZ_OPTIONS}
                    testId="tier1-prev-tz-dropdown"
                    width={220}
                    theme={dropTheme}
                    onChange={(sessionTimezone) => onUpdatePrevHlc({ sessionTimezone })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Line Span</span>
                  <PortaledDropdown
                    value={prevHlcSettings.extendMode}
                    options={EXTEND_OPTIONS}
                    testId="tier1-prev-extend-dropdown"
                    width={220}
                    theme={dropTheme}
                    onChange={(extendMode) => onUpdatePrevHlc({ extendMode })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Label Side</span>
                  <PortaledDropdown
                    value={prevHlcSettings.labelPosition}
                    options={LABEL_POS_OPTIONS}
                    testId="tier1-prev-labelpos-dropdown"
                    width={220}
                    theme={dropTheme}
                    onChange={(labelPosition) => onUpdatePrevHlc({ labelPosition })}
                  />
                </div>
              </div>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(
                  [
                    { key: 'showLabels', label: 'Show Level Labels on Chart' },
                    { key: 'showPriceInLabel', label: 'Show Exact Price in Label' },
                    { key: 'showDistancePct', label: 'Show % Distance from Current Price' },
                  ] as const
                ).map((row) => (
                  <label key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span>{row.label}</span>
                    <input
                      type="checkbox"
                      checked={Boolean(prevHlcSettings[row.key])}
                      onChange={(e) => onUpdatePrevHlc({ [row.key]: e.target.checked })}
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'inputs' && target === 'orb' && (
            <div data-testid="tier1-panel-inputs" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Opening Range Duration</span>
                  <PortaledDropdown
                    value={String(orbSettings.durationMinutes)}
                    options={ORB_DURATION_OPTIONS}
                    testId="tier1-orb-duration-dropdown"
                    width={220}
                    theme={dropTheme}
                    onChange={(val) => {
                      const found = ORB_DURATION_OPTIONS.find((o) => o.value === val);
                      if (found) onUpdateOrb({ durationMinutes: found.mins });
                    }}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Session Open</span>
                  <PortaledDropdown
                    value={orbSettings.sessionTimezone}
                    options={SESSION_TZ_OPTIONS}
                    testId="tier1-orb-tz-dropdown"
                    width={220}
                    theme={dropTheme}
                    onChange={(sessionTimezone) => onUpdateOrb({ sessionTimezone })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Line Span</span>
                  <PortaledDropdown
                    value={orbSettings.extendMode}
                    options={EXTEND_OPTIONS}
                    testId="tier1-orb-extend-dropdown"
                    width={220}
                    theme={dropTheme}
                    onChange={(extendMode) => onUpdateOrb({ extendMode })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Label Side</span>
                  <PortaledDropdown
                    value={orbSettings.labelPosition}
                    options={LABEL_POS_OPTIONS}
                    testId="tier1-orb-labelpos-dropdown"
                    width={220}
                    theme={dropTheme}
                    onChange={(labelPosition) => onUpdateOrb({ labelPosition })}
                  />
                </div>
              </div>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(
                  [
                    { key: 'showLabels', label: 'Show Level Labels on Chart' },
                    { key: 'showPriceInLabel', label: 'Show Exact Price in Label' },
                    { key: 'showOrbBox', label: 'Draw Shaded Opening Range Box' },
                    { key: 'showTargets', label: 'Show Breakout Range Targets (±R)' },
                  ] as const
                ).map((row) => (
                  <label key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span>{row.label}</span>
                    <input
                      type="checkbox"
                      checked={Boolean(orbSettings[row.key])}
                      onChange={(e) => onUpdateOrb({ [row.key]: e.target.checked })}
                    />
                  </label>
                ))}
                {orbSettings.showTargets && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, paddingTop: 4 }}>
                    <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ color: subText }}>Target 1 (×R)</span>
                      <input
                        type="number"
                        step="0.25"
                        min={0.25}
                        max={5}
                        data-testid="tier1-orb-mult1"
                        value={orbSettings.targetMultiplier1}
                        onChange={(e) => onUpdateOrb({ targetMultiplier1: Number(e.target.value) })}
                        style={{ ...inputStyle, width: 68, textAlign: 'center' }}
                      />
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ color: subText }}>Target 2 (×R)</span>
                      <input
                        type="number"
                        step="0.25"
                        min={0.5}
                        max={10}
                        data-testid="tier1-orb-mult2"
                        value={orbSettings.targetMultiplier2}
                        onChange={(e) => onUpdateOrb({ targetMultiplier2: Number(e.target.value) })}
                        style={{ ...inputStyle, width: 68, textAlign: 'center' }}
                      />
                    </label>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: STYLE */}
          {activeTab === 'style' && target === 'cpr' && (
            <div data-testid="tier1-panel-style" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {renderLineStyleCard('cprLine', 'CPR Band (TC & BC)', 'Top & Bottom Central Pivot range', cprSettings.cprLine, (p) => onUpdateCpr({ cprLine: { ...cprSettings.cprLine, ...p } }))}
              {renderLineStyleCard('pivotLine', 'Central Pivot (PP)', 'Primary session equilibrium level', cprSettings.pivotLine, (p) => onUpdateCpr({ pivotLine: { ...cprSettings.pivotLine, ...p } }))}
              {renderLineStyleCard('resistanceLine', 'Resistance Pivots (R1–R4)', 'Upper breakout & rejection targets', cprSettings.resistanceLine, (p) => onUpdateCpr({ resistanceLine: { ...cprSettings.resistanceLine, ...p } }))}
              {renderLineStyleCard('supportLine', 'Support Pivots (S1–S4)', 'Lower demand & breakdown targets', cprSettings.supportLine, (p) => onUpdateCpr({ supportLine: { ...cprSettings.supportLine, ...p } }))}
              {renderLineStyleCard('virginCprLine', 'Virgin CPR', 'Untouched prior session CPR magnet', cprSettings.virginCprLine, (p) => onUpdateCpr({ virginCprLine: { ...cprSettings.virginCprLine, ...p } }))}
            </div>
          )}

          {activeTab === 'style' && target === 'prev_hlc' && (
            <div data-testid="tier1-panel-style" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {renderLineStyleCard('pdhLine', 'Previous Day High (PDH)', 'Prior session high', prevHlcSettings.pdhLine, (p) => onUpdatePrevHlc({ pdhLine: { ...prevHlcSettings.pdhLine, ...p } }))}
              {renderLineStyleCard('pdlLine', 'Previous Day Low (PDL)', 'Prior session low', prevHlcSettings.pdlLine, (p) => onUpdatePrevHlc({ pdlLine: { ...prevHlcSettings.pdlLine, ...p } }))}
              {renderLineStyleCard('pdcLine', 'Previous Day Close (PDC)', 'Prior session settlement close', prevHlcSettings.pdcLine, (p) => onUpdatePrevHlc({ pdcLine: { ...prevHlcSettings.pdcLine, ...p } }))}
              {renderLineStyleCard('pwhLine', 'Previous Week High (PWH)', 'Prior ISO week high', prevHlcSettings.pwhLine, (p) => onUpdatePrevHlc({ pwhLine: { ...prevHlcSettings.pwhLine, ...p } }))}
              {renderLineStyleCard('pwlLine', 'Previous Week Low (PWL)', 'Prior ISO week low', prevHlcSettings.pwlLine, (p) => onUpdatePrevHlc({ pwlLine: { ...prevHlcSettings.pwlLine, ...p } }))}
              {renderLineStyleCard('pmhLine', 'Previous Month High (PMH)', 'Prior calendar month high', prevHlcSettings.pmhLine, (p) => onUpdatePrevHlc({ pmhLine: { ...prevHlcSettings.pmhLine, ...p } }))}
              {renderLineStyleCard('pmlLine', 'Previous Month Low (PML)', 'Prior calendar month low', prevHlcSettings.pmlLine, (p) => onUpdatePrevHlc({ pmlLine: { ...prevHlcSettings.pmlLine, ...p } }))}
            </div>
          )}

          {activeTab === 'style' && target === 'orb' && (
            <div data-testid="tier1-panel-style" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {renderLineStyleCard('highLine', 'Opening Range High (ORH)', 'Bullish breakout level', orbSettings.highLine, (p) => onUpdateOrb({ highLine: { ...orbSettings.highLine, ...p } }))}
              {renderLineStyleCard('lowLine', 'Opening Range Low (ORL)', 'Bearish breakdown level', orbSettings.lowLine, (p) => onUpdateOrb({ lowLine: { ...orbSettings.lowLine, ...p } }))}
              {renderLineStyleCard('midLine', 'Opening Range Mid (ORM 50%)', 'Opening range equilibrium', orbSettings.midLine, (p) => onUpdateOrb({ midLine: { ...orbSettings.midLine, ...p } }))}
              {renderLineStyleCard('targetLine', 'Breakout Targets (±R)', 'Range projection targets', orbSettings.targetLine, (p) => onUpdateOrb({ targetLine: { ...orbSettings.targetLine, ...p } }))}
            </div>
          )}

          {/* TAB 3: COORDINATES */}
          {activeTab === 'coordinates' && target === 'cpr' && (
            <div data-testid="tier1-panel-coordinates" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 10 }}>
                <span>Coordinate Mode</span>
                <PortaledDropdown
                  value={cprSettings.coordinateMode}
                  options={COORD_MODE_OPTIONS}
                  testId="tier1-cpr-coord-mode-dropdown"
                  width={176}
                  theme={dropTheme}
                  onChange={(mode) =>
                    onUpdateCpr(
                      mode === 'auto'
                        ? { coordinateMode: 'auto', customPrevHigh: null, customPrevLow: null, customPrevClose: null }
                        : {
                            coordinateMode: 'custom',
                            customPrevHigh: cprSettings.customPrevHigh ?? computedLevels?.cpr?.autoPrevHigh ?? null,
                            customPrevLow: cprSettings.customPrevLow ?? computedLevels?.cpr?.autoPrevLow ?? null,
                            customPrevClose: cprSettings.customPrevClose ?? computedLevels?.cpr?.autoPrevClose ?? null,
                          },
                    )
                  }
                />
              </div>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(
                  [
                    { key: 'customPrevHigh', label: 'Previous High (H)', auto: computedLevels?.cpr?.autoPrevHigh },
                    { key: 'customPrevLow', label: 'Previous Low (L)', auto: computedLevels?.cpr?.autoPrevLow },
                    { key: 'customPrevClose', label: 'Previous Close (C)', auto: computedLevels?.cpr?.autoPrevClose },
                  ] as const
                ).map((row) => {
                  const val = cprSettings.coordinateMode === 'custom' && cprSettings[row.key] !== null ? cprSettings[row.key]! : (row.auto ?? 0);
                  return (
                    <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span>{row.label}</span>
                      <input
                        type="number"
                        step="any"
                        data-testid={`tier1-cpr-coord-${row.key}`}
                        value={val > 0 ? Number(val.toFixed(Math.min(6, Math.max(2, effectivePrecision)))) : ''}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v > 0) {
                            onUpdateCpr({ coordinateMode: 'custom', [row.key]: v });
                          }
                        }}
                        style={{ ...inputStyle, width: 170 }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {activeTab === 'coordinates' && target === 'prev_hlc' && (
            <div data-testid="tier1-panel-coordinates" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 10 }}>
                <span>Coordinate Mode</span>
                <PortaledDropdown
                  value={prevHlcSettings.coordinateMode}
                  options={COORD_MODE_OPTIONS}
                  testId="tier1-prev-coord-mode-dropdown"
                  width={176}
                  theme={dropTheme}
                  onChange={(mode) =>
                    onUpdatePrevHlc(
                      mode === 'auto'
                        ? { coordinateMode: 'auto', customPdh: null, customPdl: null, customPdc: null, customPwh: null, customPwl: null, customPmh: null, customPml: null }
                        : {
                            coordinateMode: 'custom',
                            customPdh: prevHlcSettings.customPdh ?? computedLevels?.prevHlc?.autoPdh ?? null,
                            customPdl: prevHlcSettings.customPdl ?? computedLevels?.prevHlc?.autoPdl ?? null,
                            customPdc: prevHlcSettings.customPdc ?? computedLevels?.prevHlc?.autoPdc ?? null,
                            customPwh: prevHlcSettings.customPwh ?? computedLevels?.prevHlc?.autoPwh ?? null,
                            customPwl: prevHlcSettings.customPwl ?? computedLevels?.prevHlc?.autoPwl ?? null,
                            customPmh: prevHlcSettings.customPmh ?? computedLevels?.prevHlc?.autoPmh ?? null,
                            customPml: prevHlcSettings.customPml ?? computedLevels?.prevHlc?.autoPml ?? null,
                          },
                    )
                  }
                />
              </div>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(
                  [
                    { key: 'customPdh', label: 'PDH Price (Y)', auto: computedLevels?.prevHlc?.autoPdh },
                    { key: 'customPdl', label: 'PDL Price (Y)', auto: computedLevels?.prevHlc?.autoPdl },
                    { key: 'customPdc', label: 'PDC Price (Y)', auto: computedLevels?.prevHlc?.autoPdc },
                    { key: 'customPwh', label: 'PWH Price (Y)', auto: computedLevels?.prevHlc?.autoPwh },
                    { key: 'customPwl', label: 'PWL Price (Y)', auto: computedLevels?.prevHlc?.autoPwl },
                    { key: 'customPmh', label: 'PMH Price (Y)', auto: computedLevels?.prevHlc?.autoPmh },
                    { key: 'customPml', label: 'PML Price (Y)', auto: computedLevels?.prevHlc?.autoPml },
                  ] as const
                ).map((row) => {
                  const val = prevHlcSettings.coordinateMode === 'custom' && prevHlcSettings[row.key] !== null ? prevHlcSettings[row.key]! : (row.auto ?? 0);
                  return (
                    <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span>{row.label}</span>
                      <input
                        type="number"
                        step="any"
                        data-testid={`tier1-prev-coord-${row.key}`}
                        value={val > 0 ? Number(val.toFixed(Math.min(6, Math.max(2, effectivePrecision)))) : ''}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v > 0) {
                            onUpdatePrevHlc({ coordinateMode: 'custom', [row.key]: v });
                          }
                        }}
                        style={{ ...inputStyle, width: 170 }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {activeTab === 'coordinates' && target === 'orb' && (
            <div data-testid="tier1-panel-coordinates" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 10 }}>
                <span>Coordinate Mode</span>
                <PortaledDropdown
                  value={orbSettings.coordinateMode}
                  options={COORD_MODE_OPTIONS}
                  testId="tier1-orb-coord-mode-dropdown"
                  width={176}
                  theme={dropTheme}
                  onChange={(mode) =>
                    onUpdateOrb(
                      mode === 'auto'
                        ? { coordinateMode: 'auto', customOrh: null, customOrl: null }
                        : {
                            coordinateMode: 'custom',
                            customOrh: orbSettings.customOrh ?? computedLevels?.orb?.autoOrh ?? null,
                            customOrl: orbSettings.customOrl ?? computedLevels?.orb?.autoOrl ?? null,
                          },
                    )
                  }
                />
              </div>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(
                  [
                    { key: 'customOrh', label: 'ORH Price (Y)', auto: computedLevels?.orb?.autoOrh },
                    { key: 'customOrl', label: 'ORL Price (Y)', auto: computedLevels?.orb?.autoOrl },
                  ] as const
                ).map((row) => {
                  const val = orbSettings.coordinateMode === 'custom' && orbSettings[row.key] !== null ? orbSettings[row.key]! : (row.auto ?? 0);
                  return (
                    <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span>{row.label}</span>
                      <input
                        type="number"
                        step="any"
                        data-testid={`tier1-orb-coord-${row.key}`}
                        value={val > 0 ? Number(val.toFixed(Math.min(6, Math.max(2, effectivePrecision)))) : ''}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v > 0) {
                            onUpdateOrb({ coordinateMode: 'custom', [row.key]: v });
                          }
                        }}
                        style={{ ...inputStyle, width: 170 }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 4: VISIBILITY (TIMEFRAME RULES) */}
          {activeTab === 'visibility' && (
            <div data-testid="tier1-panel-visibility" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                data-testid="tier1-tf-status-banner"
                style={{
                  padding: '8px 11px',
                  borderRadius: 8,
                  background: isVisibleOnCurrentTf ? 'rgba(16, 185, 129, 0.12)' : 'rgba(245, 158, 11, 0.14)',
                  border: `1px solid ${isVisibleOnCurrentTf ? 'rgba(16, 185, 129, 0.35)' : 'rgba(245, 158, 11, 0.4)'}`,
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: isVisibleOnCurrentTf ? '#10B981' : '#F59E0B',
                }}
              >
                {isVisibleOnCurrentTf
                  ? `Visible on current ${activeTimeframe} timeframe`
                  : `Hidden on current ${activeTimeframe} timeframe`}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: '9px 11px' }}>
                <span>Timeframe Preset</span>
                <PortaledDropdown
                  value={activeVisPreset}
                  options={VIS_PRESET_OPTIONS}
                  testId="tier1-vis-preset-dropdown"
                  width={196}
                  theme={dropTheme}
                  onChange={(preset) => {
                    const nextVis = buildPresetVisibility(preset);
                    if (nextVis) patchVisibility(nextVis);
                  }}
                />
              </div>

              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 9 }}>
                {FIFTY_TWO_WEEK_VISIBILITY_BANDS.map((band) => {
                  const st = activeVisibility[band.key];
                  const updateBand = (p: Partial<{ enabled: boolean; min: number; max: number }>) => {
                    const merged = { ...st, ...p };
                    const minC = Math.max(band.min, Math.min(band.max, Math.round(merged.min)));
                    const maxC = Math.max(minC, Math.min(band.max, Math.round(merged.max)));
                    patchVisibility({
                      ...activeVisibility,
                      [band.key]: { enabled: merged.enabled, min: minC, max: maxC },
                    });
                  };
                  return (
                    <div
                      key={band.key}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '94px 54px 1fr 54px',
                        alignItems: 'center',
                        gap: 8,
                        opacity: st.enabled ? 1 : 0.55,
                      }}
                    >
                      <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          data-testid={`tier1-vis-enable-${band.key}`}
                          checked={st.enabled}
                          onChange={(e) => updateBand({ enabled: e.target.checked })}
                        />
                        <span>{band.label}</span>
                      </label>
                      <input
                        type="number"
                        min={band.min}
                        max={st.max}
                        disabled={!st.enabled}
                        value={st.min}
                        onChange={(e) => updateBand({ min: Number(e.target.value) })}
                        style={{ ...inputStyle, width: 54, textAlign: 'center', padding: '4px 4px' }}
                      />
                      <input
                        type="range"
                        min={band.min}
                        max={band.max}
                        disabled={!st.enabled}
                        value={st.max}
                        onChange={(e) => updateBand({ max: Number(e.target.value) })}
                      />
                      <input
                        type="number"
                        min={st.min}
                        max={band.max}
                        disabled={!st.enabled}
                        value={st.max}
                        onChange={(e) => updateBand({ max: Number(e.target.value) })}
                        style={{ ...inputStyle, width: 54, textAlign: 'center', padding: '4px 4px' }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 14px',
            borderTop: `1px solid ${border}`,
            backgroundColor: panelBg,
          }}
        >
          <button
            type="button"
            data-testid="tier1-levels-settings-reset"
            onClick={handleReset}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 10px',
              borderRadius: 6,
              border: `1px solid ${border}`,
              background: 'transparent',
              color: subText,
              fontSize: 12.5,
              fontWeight: 400,
              cursor: 'pointer',
            }}
          >
            <RotateCcw size={13} />
            <span>Reset Defaults</span>
          </button>
          <button
            type="button"
            data-testid="tier1-levels-settings-done"
            onClick={onClose}
            style={{
              padding: '6px 16px',
              borderRadius: 6,
              border: 'none',
              background: accent,
              color: '#FFFFFF',
              fontSize: 12.5,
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
