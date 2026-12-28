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
  AutoSrSettings,
  BosChochSettings,
  FiftyTwoWeekLineConfig,
  FiftyTwoWeekLineExtend,
  FiftyTwoWeekLineStyle,
  FiftyTwoWeekTimeframeVisibility,
  FvgSettings,
  ObEqhlSettings,
  OrderBlockSourceMode,
  SmcBreakConfirmMode,
  SmcMitigationMode,
  Tier2SmcTarget,
  Timeframe,
} from '../../types/market';
import type { Tier2SmcComputedBundle } from './Tier2SmcOverlay';

export type Tier2ModalTab = 'inputs' | 'style' | 'coordinates' | 'visibility';
type VisPresetId = 'all' | 'intraday' | 'swing' | 'daily_plus' | 'custom';

export interface Tier2SmcSettingsModalProps {
  target: Tier2SmcTarget | null;
  bosChochSettings: BosChochSettings;
  fvgSettings: FvgSettings;
  obEqhlSettings: ObEqhlSettings;
  autoSrSettings: AutoSrSettings;
  computedBundle?: Tier2SmcComputedBundle | null;
  activeTimeframe?: Timeframe;
  effectivePrecision?: number;
  appTheme?: AppThemeId;
  onUpdateBosChoch: (partial: Partial<BosChochSettings>) => void;
  onResetBosChoch: () => void;
  onUpdateFvg: (partial: Partial<FvgSettings>) => void;
  onResetFvg: () => void;
  onUpdateObEqhl: (partial: Partial<ObEqhlSettings>) => void;
  onResetObEqhl: () => void;
  onUpdateAutoSr: (partial: Partial<AutoSrSettings>) => void;
  onResetAutoSr: () => void;
  onClose: () => void;
}

const SWING_LEN_OPTIONS = [
  { value: '3', label: '3 Bars (Fast / Scalp)' },
  { value: '5', label: '5 Bars (Balanced)' },
  { value: '8', label: '8 Bars (Swing)' },
  { value: '10', label: '10 Bars (Major)' },
  { value: '15', label: '15 Bars (Macro)' },
] as const;

const CONFIRM_MODE_OPTIONS: ReadonlyArray<{ value: SmcBreakConfirmMode; label: string }> = [
  { value: 'close', label: 'Candle Close (Strict)' },
  { value: 'wick', label: 'Wick Sweep (Aggressive)' },
];

const MITIGATION_MODE_OPTIONS: ReadonlyArray<{ value: SmcMitigationMode; label: string }> = [
  { value: 'wick', label: 'First Touch (Wick)' },
  { value: 'midpoint', label: '50% Midpoint (CE)' },
  { value: 'full', label: 'Full Fill (100%)' },
];

const OB_SOURCE_OPTIONS: ReadonlyArray<{ value: OrderBlockSourceMode; label: string }> = [
  { value: 'wick', label: 'Full Candle (High – Low)' },
  { value: 'body', label: 'Candle Body (Open – Close)' },
];

const FVG_GAP_ATR_OPTIONS = [
  { value: '0', label: 'All Gaps (0× ATR)' },
  { value: '0.1', label: 'Filtered (0.10× ATR)' },
  { value: '0.25', label: 'Institutional (0.25× ATR)' },
  { value: '0.5', label: 'Large Displacement (0.50× ATR)' },
] as const;

const EQHL_TOL_OPTIONS = [
  { value: '0.1', label: 'Tight (0.10× ATR)' },
  { value: '0.2', label: 'Standard (0.20× ATR)' },
  { value: '0.3', label: 'Wide (0.30× ATR)' },
  { value: '0.4', label: 'Loose (0.40× ATR)' },
] as const;

const SR_STRENGTH_OPTIONS = [
  { value: '5', label: '5 Bars (Intraday)' },
  { value: '8', label: '8 Bars (Balanced)' },
  { value: '10', label: '10 Bars (Swing)' },
  { value: '15', label: '15 Bars (Major)' },
  { value: '20', label: '20 Bars (Macro)' },
] as const;

const SR_LOOKBACK_OPTIONS = [
  { value: '150', label: 'Last 150 Bars' },
  { value: '300', label: 'Last 300 Bars' },
  { value: '500', label: 'Last 500 Bars' },
  { value: '1000', label: 'Last 1,000 Bars' },
] as const;

const SR_ZONE_ATR_OPTIONS = [
  { value: '0.3', label: 'Tight (0.30× ATR)' },
  { value: '0.5', label: 'Balanced (0.50× ATR)' },
  { value: '0.75', label: 'Wide (0.75× ATR)' },
  { value: '1', label: 'Macro (1.00× ATR)' },
] as const;

const SR_TOUCH_OPTIONS = [
  { value: '1', label: '1+ Touch (All Swings)' },
  { value: '2', label: '2+ Touches (Confirmed)' },
  { value: '3', label: '3+ Touches (Institutional)' },
] as const;

const EXTEND_OPTIONS: ReadonlyArray<{ value: FiftyTwoWeekLineExtend; label: string }> = [
  { value: 'from_level', label: 'From First Touch → Right' },
  { value: 'full', label: 'Full Chart Width' },
  { value: 'right_half', label: 'Right Side Only' },
];

const LABEL_POS_OPTIONS: ReadonlyArray<{ value: 'right' | 'left'; label: string }> = [
  { value: 'right', label: 'Right Edge' },
  { value: 'left', label: 'Left Edge' },
];

const COORD_MODE_OPTIONS: ReadonlyArray<{ value: 'auto' | 'custom'; label: string }> = [
  { value: 'auto', label: 'Auto (Algorithmic)' },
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
            data-tier2-dropdown-menu="true"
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

export const Tier2SmcSettingsModal: React.FC<Tier2SmcSettingsModalProps> = ({
  target,
  bosChochSettings,
  fvgSettings,
  obEqhlSettings,
  autoSrSettings,
  computedBundle = null,
  activeTimeframe = '15m',
  effectivePrecision = 2,
  appTheme = 'dark',
  onUpdateBosChoch,
  onResetBosChoch,
  onUpdateFvg,
  onResetFvg,
  onUpdateObEqhl,
  onResetObEqhl,
  onUpdateAutoSr,
  onResetAutoSr,
  onClose,
}) => {
  const open = target !== null;
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(open);
  const [activeTab, setActiveTab] = useState<Tier2ModalTab>('inputs');

  useEffect(() => {
    if (open) setActiveTab('inputs');
  }, [open, target]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (typeof document !== 'undefined' && document.querySelector('[data-tier2-dropdown-menu="true"]')) {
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
    if (target === 'bos_choch') return bosChochSettings.visibility;
    if (target === 'fvg') return fvgSettings.visibility;
    if (target === 'ob_eqhl') return obEqhlSettings.visibility;
    return autoSrSettings.visibility;
  }, [target, bosChochSettings.visibility, fvgSettings.visibility, obEqhlSettings.visibility, autoSrSettings.visibility]);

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
    target === 'bos_choch'
      ? 'Market Structure (BOS & CHoCH) Settings'
      : target === 'fvg'
        ? 'Fair Value Gaps (FVG) Settings'
        : target === 'ob_eqhl'
          ? 'Order Blocks & EQH/EQL Settings'
          : 'Auto Support & Resistance Settings';

  const handleReset = () => {
    if (target === 'bos_choch') onResetBosChoch();
    else if (target === 'fvg') onResetFvg();
    else if (target === 'ob_eqhl') onResetObEqhl();
    else onResetAutoSr();
  };

  const patchVisibility = (next: FiftyTwoWeekTimeframeVisibility) => {
    if (target === 'bos_choch') onUpdateBosChoch({ visibility: next });
    else if (target === 'fvg') onUpdateFvg({ visibility: next });
    else if (target === 'ob_eqhl') onUpdateObEqhl({ visibility: next });
    else onUpdateAutoSr({ visibility: next });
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
              data-testid={`tier2-${target}-${keyId}-enabled`}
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
            testId={`tier2-${target}-${keyId}-color`}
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
              testId={`tier2-${target}-${keyId}-width-dropdown`}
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
              testId={`tier2-${target}-${keyId}-style-dropdown`}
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
            data-testid={`tier2-${target}-${keyId}-label`}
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
      data-testid="tier2-smc-settings-modal"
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
        data-testid="tier2-smc-settings-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 484,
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
          data-testid="tier2-smc-settings-header"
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
            data-testid="tier2-smc-settings-close"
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
                data-testid={`tier2-tab-${tab.id}`}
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
          {activeTab === 'inputs' && target === 'bos_choch' && (
            <div data-testid="tier2-panel-inputs" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Swing Pivot Length</span>
                  <PortaledDropdown
                    value={String(bosChochSettings.swingLength)}
                    options={SWING_LEN_OPTIONS}
                    testId="tier2-bos-swing-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(v) => onUpdateBosChoch({ swingLength: Number(v) })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Break Confirmation</span>
                  <PortaledDropdown
                    value={bosChochSettings.confirmMode}
                    options={CONFIRM_MODE_OPTIONS}
                    testId="tier2-bos-confirm-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(confirmMode) => onUpdateBosChoch({ confirmMode })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Max Structure Breaks</span>
                  <PortaledDropdown
                    value={String(bosChochSettings.maxEvents)}
                    options={[
                      { value: '8', label: '8 Recent Breaks' },
                      { value: '15', label: '15 Recent Breaks' },
                      { value: '25', label: '25 Recent Breaks' },
                      { value: '40', label: '40 Recent Breaks' },
                    ]}
                    testId="tier2-bos-max-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(v) => onUpdateBosChoch({ maxEvents: Number(v) })}
                  />
                </div>
              </div>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(
                  [
                    { key: 'showBos', label: 'Show Break of Structure (BOS)' },
                    { key: 'showChoch', label: 'Show Change of Character (CHoCH)' },
                    { key: 'showSwingLabels', label: 'Show Swing Tags (HH / HL / LH / LL)' },
                  ] as const
                ).map((row) => (
                  <label key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span>{row.label}</span>
                    <input
                      type="checkbox"
                      data-testid={`tier2-bos-toggle-${row.key}`}
                      checked={Boolean(bosChochSettings[row.key])}
                      onChange={(e) => onUpdateBosChoch({ [row.key]: e.target.checked })}
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'inputs' && target === 'fvg' && (
            <div data-testid="tier2-panel-inputs" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Min Gap Filter</span>
                  <PortaledDropdown
                    value={String(fvgSettings.minGapAtrMult)}
                    options={FVG_GAP_ATR_OPTIONS}
                    testId="tier2-fvg-atr-dropdown"
                    width={220}
                    theme={dropTheme}
                    onChange={(v) => onUpdateFvg({ minGapAtrMult: Number(v) })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Mitigation Rule</span>
                  <PortaledDropdown
                    value={fvgSettings.mitigationMode}
                    options={MITIGATION_MODE_OPTIONS}
                    testId="tier2-fvg-mitigation-dropdown"
                    width={220}
                    theme={dropTheme}
                    onChange={(mitigationMode) => onUpdateFvg({ mitigationMode })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Max Active Boxes</span>
                  <PortaledDropdown
                    value={String(fvgSettings.maxBoxes)}
                    options={[
                      { value: '6', label: '6 Boxes' },
                      { value: '12', label: '12 Boxes' },
                      { value: '20', label: '20 Boxes' },
                      { value: '30', label: '30 Boxes' },
                    ]}
                    testId="tier2-fvg-max-dropdown"
                    width={220}
                    theme={dropTheme}
                    onChange={(v) => onUpdateFvg({ maxBoxes: Number(v) })}
                  />
                </div>
              </div>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(
                  [
                    { key: 'showMidline', label: 'Show 50% Midpoint (Consequent Encroachment)' },
                    { key: 'showMitigated', label: 'Keep Mitigated Gaps Visible (Dimmed)' },
                    { key: 'showLabels', label: 'Show FVG Labels on Boxes' },
                  ] as const
                ).map((row) => (
                  <label key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span>{row.label}</span>
                    <input
                      type="checkbox"
                      data-testid={`tier2-fvg-toggle-${row.key}`}
                      checked={Boolean(fvgSettings[row.key])}
                      onChange={(e) => onUpdateFvg({ [row.key]: e.target.checked })}
                    />
                  </label>
                ))}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <span style={{ color: subText }}>Box Fill Opacity ({Math.round(fvgSettings.fillOpacity * 100)}%)</span>
                  <input
                    type="range"
                    min={0.05}
                    max={0.4}
                    step={0.01}
                    value={fvgSettings.fillOpacity}
                    onChange={(e) => onUpdateFvg({ fillOpacity: Number(e.target.value) })}
                    style={{ width: 150 }}
                  />
                </div>
              </div>
            </div>
          )}

          {activeTab === 'inputs' && target === 'ob_eqhl' && (
            <div data-testid="tier2-panel-inputs" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Swing Pivot Length</span>
                  <PortaledDropdown
                    value={String(obEqhlSettings.swingLength)}
                    options={SWING_LEN_OPTIONS.slice(0, 4)}
                    testId="tier2-ob-swing-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(v) => onUpdateObEqhl({ swingLength: Number(v) })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Order Block Zone</span>
                  <PortaledDropdown
                    value={obEqhlSettings.obSourceMode}
                    options={OB_SOURCE_OPTIONS}
                    testId="tier2-ob-source-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(obSourceMode) => onUpdateObEqhl({ obSourceMode })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>OB Mitigation Rule</span>
                  <PortaledDropdown
                    value={obEqhlSettings.mitigationMode}
                    options={MITIGATION_MODE_OPTIONS}
                    testId="tier2-ob-mitigation-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(mitigationMode) => onUpdateObEqhl({ mitigationMode })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>EQH / EQL Tolerance</span>
                  <PortaledDropdown
                    value={String(obEqhlSettings.eqhlToleranceAtr)}
                    options={EQHL_TOL_OPTIONS}
                    testId="tier2-ob-tol-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(v) => onUpdateObEqhl({ eqhlToleranceAtr: Number(v) })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Max Order Blocks</span>
                  <PortaledDropdown
                    value={String(obEqhlSettings.maxOrderBlocks)}
                    options={[
                      { value: '3', label: '3 Order Blocks' },
                      { value: '6', label: '6 Order Blocks' },
                      { value: '10', label: '10 Order Blocks' },
                      { value: '15', label: '15 Order Blocks' },
                    ]}
                    testId="tier2-ob-maxob-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(v) => onUpdateObEqhl({ maxOrderBlocks: Number(v) })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Max EQH / EQL Pools</span>
                  <PortaledDropdown
                    value={String(obEqhlSettings.maxEqhl)}
                    options={[
                      { value: '4', label: '4 Liquidity Pools' },
                      { value: '6', label: '6 Liquidity Pools' },
                      { value: '10', label: '10 Liquidity Pools' },
                      { value: '14', label: '14 Liquidity Pools' },
                    ]}
                    testId="tier2-ob-maxeqhl-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(v) => onUpdateObEqhl({ maxEqhl: Number(v) })}
                  />
                </div>
              </div>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(
                  [
                    { key: 'showOrderBlocks', label: 'Show Institutional Order Blocks' },
                    { key: 'showObMidline', label: 'Show OB 50% Mean Threshold Line' },
                    { key: 'showMitigatedOb', label: 'Keep Mitigated OBs Visible (Dimmed)' },
                    { key: 'showEqhl', label: 'Show Equal Highs / Equal Lows (EQH/EQL)' },
                    { key: 'showSweeps', label: 'Show Swept Liquidity Rails (⚡ SWEPT)' },
                    { key: 'showLabels', label: 'Show Labels on Chart' },
                  ] as const
                ).map((row) => (
                  <label key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span>{row.label}</span>
                    <input
                      type="checkbox"
                      data-testid={`tier2-ob-toggle-${row.key}`}
                      checked={Boolean(obEqhlSettings[row.key])}
                      onChange={(e) => onUpdateObEqhl({ [row.key]: e.target.checked })}
                    />
                  </label>
                ))}
                {obEqhlSettings.showOrderBlocks && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ color: subText }}>OB Fill Opacity ({Math.round(obEqhlSettings.obFillOpacity * 100)}%)</span>
                    <input
                      type="range"
                      min={0.05}
                      max={0.4}
                      step={0.01}
                      data-testid="tier2-ob-opacity-slider"
                      value={obEqhlSettings.obFillOpacity}
                      onChange={(e) => onUpdateObEqhl({ obFillOpacity: Number(e.target.value) })}
                      style={{ width: 150 }}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'inputs' && target === 'auto_sr' && (
            <div data-testid="tier2-panel-inputs" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Pivot Strength</span>
                  <PortaledDropdown
                    value={String(autoSrSettings.pivotStrength)}
                    options={SR_STRENGTH_OPTIONS}
                    testId="tier2-sr-strength-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(v) => onUpdateAutoSr({ pivotStrength: Number(v) })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Lookback Window</span>
                  <PortaledDropdown
                    value={String(autoSrSettings.lookbackBars)}
                    options={SR_LOOKBACK_OPTIONS}
                    testId="tier2-sr-lookback-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(v) => onUpdateAutoSr({ lookbackBars: Number(v) })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Cluster Zone Width</span>
                  <PortaledDropdown
                    value={String(autoSrSettings.zoneWidthAtr)}
                    options={SR_ZONE_ATR_OPTIONS}
                    testId="tier2-sr-zoneatr-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(v) => onUpdateAutoSr({ zoneWidthAtr: Number(v) })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Min Touches</span>
                  <PortaledDropdown
                    value={String(autoSrSettings.minTouches)}
                    options={SR_TOUCH_OPTIONS}
                    testId="tier2-sr-touches-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(v) => onUpdateAutoSr({ minTouches: Number(v) })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Max Active Zones</span>
                  <PortaledDropdown
                    value={String(autoSrSettings.maxZones)}
                    options={[
                      { value: '4', label: '4 Strongest Zones' },
                      { value: '6', label: '6 Strongest Zones' },
                      { value: '8', label: '8 Strongest Zones' },
                      { value: '10', label: '10 Strongest Zones' },
                    ]}
                    testId="tier2-sr-maxzones-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(v) => onUpdateAutoSr({ maxZones: Number(v) })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Line Span</span>
                  <PortaledDropdown
                    value={autoSrSettings.extendMode}
                    options={EXTEND_OPTIONS}
                    testId="tier2-sr-extend-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(extendMode) => onUpdateAutoSr({ extendMode })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Label Side</span>
                  <PortaledDropdown
                    value={autoSrSettings.labelPosition}
                    options={LABEL_POS_OPTIONS}
                    testId="tier2-sr-labelpos-dropdown"
                    width={215}
                    theme={dropTheme}
                    onChange={(labelPosition) => onUpdateAutoSr({ labelPosition })}
                  />
                </div>
              </div>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(
                  [
                    { key: 'showZones', label: 'Draw Shaded S/R Zone Bands' },
                    { key: 'showRoleReversal', label: 'Highlight S/R Flip (Role Reversal) Zones' },
                    { key: 'showLabels', label: 'Show Level Labels on Chart' },
                    { key: 'showTouchCount', label: 'Show Touch Count Badge (e.g. 3×)' },
                    { key: 'showPriceInLabel', label: 'Show Exact Price in Label' },
                  ] as const
                ).map((row) => (
                  <label key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span>{row.label}</span>
                    <input
                      type="checkbox"
                      data-testid={`tier2-sr-toggle-${row.key}`}
                      checked={Boolean(autoSrSettings[row.key])}
                      onChange={(e) => onUpdateAutoSr({ [row.key]: e.target.checked })}
                    />
                  </label>
                ))}
                {autoSrSettings.showZones && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ color: subText }}>Zone Band Opacity ({Math.round(autoSrSettings.zoneOpacity * 100)}%)</span>
                    <input
                      type="range"
                      min={0.04}
                      max={0.35}
                      step={0.01}
                      data-testid="tier2-sr-opacity-slider"
                      value={autoSrSettings.zoneOpacity}
                      onChange={(e) => onUpdateAutoSr({ zoneOpacity: Number(e.target.value) })}
                      style={{ width: 150 }}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: STYLE */}
          {activeTab === 'style' && target === 'bos_choch' && (
            <div data-testid="tier2-panel-style" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {renderLineStyleCard('bullishLine', 'Bullish BOS & HH/HL', 'Upside structural break & swing tags', bosChochSettings.bullishLine, (p) => onUpdateBosChoch({ bullishLine: { ...bosChochSettings.bullishLine, ...p } }))}
              {renderLineStyleCard('bearishLine', 'Bearish BOS & LH/LL', 'Downside structural break & swing tags', bosChochSettings.bearishLine, (p) => onUpdateBosChoch({ bearishLine: { ...bosChochSettings.bearishLine, ...p } }))}
              {renderLineStyleCard('chochLine', 'Change of Character (CHoCH)', 'Primary trend reversal structural break', bosChochSettings.chochLine, (p) => onUpdateBosChoch({ chochLine: { ...bosChochSettings.chochLine, ...p } }))}
            </div>
          )}

          {activeTab === 'style' && target === 'fvg' && (
            <div data-testid="tier2-panel-style" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {renderLineStyleCard('bullishZone', 'Bullish Fair Value Gap', '3-candle upside imbalance demand box', fvgSettings.bullishZone, (p) => onUpdateFvg({ bullishZone: { ...fvgSettings.bullishZone, ...p } }))}
              {renderLineStyleCard('bearishZone', 'Bearish Fair Value Gap', '3-candle downside imbalance supply box', fvgSettings.bearishZone, (p) => onUpdateFvg({ bearishZone: { ...fvgSettings.bearishZone, ...p } }))}
            </div>
          )}

          {activeTab === 'style' && target === 'ob_eqhl' && (
            <div data-testid="tier2-panel-style" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {renderLineStyleCard('bullObLine', 'Bullish Order Block', 'Institutional demand origin candle', obEqhlSettings.bullObLine, (p) => onUpdateObEqhl({ bullObLine: { ...obEqhlSettings.bullObLine, ...p } }))}
              {renderLineStyleCard('bearObLine', 'Bearish Order Block', 'Institutional supply origin candle', obEqhlSettings.bearObLine, (p) => onUpdateObEqhl({ bearObLine: { ...obEqhlSettings.bearObLine, ...p } }))}
              {renderLineStyleCard('eqhLine', 'Equal Highs (EQH)', 'Buy-side resting liquidity pool', obEqhlSettings.eqhLine, (p) => onUpdateObEqhl({ eqhLine: { ...obEqhlSettings.eqhLine, ...p } }))}
              {renderLineStyleCard('eqlLine', 'Equal Lows (EQL)', 'Sell-side resting liquidity pool', obEqhlSettings.eqlLine, (p) => onUpdateObEqhl({ eqlLine: { ...obEqhlSettings.eqlLine, ...p } }))}
            </div>
          )}

          {activeTab === 'style' && target === 'auto_sr' && (
            <div data-testid="tier2-panel-style" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {renderLineStyleCard('resistanceLine', 'Resistance Zones (R)', 'Supply levels above live price', autoSrSettings.resistanceLine, (p) => onUpdateAutoSr({ resistanceLine: { ...autoSrSettings.resistanceLine, ...p } }))}
              {renderLineStyleCard('supportLine', 'Support Zones (S)', 'Demand levels below live price', autoSrSettings.supportLine, (p) => onUpdateAutoSr({ supportLine: { ...autoSrSettings.supportLine, ...p } }))}
              {renderLineStyleCard('flipLine', 'S/R Flip Zones', 'Multi-touch role-reversal polarity levels', autoSrSettings.flipLine, (p) => onUpdateAutoSr({ flipLine: { ...autoSrSettings.flipLine, ...p } }))}
            </div>
          )}

          {/* TAB 3: COORDINATES */}
          {activeTab === 'coordinates' && target === 'auto_sr' && (
            <div data-testid="tier2-panel-coordinates" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 10 }}>
                <span>Coordinate Mode</span>
                <PortaledDropdown
                  value={autoSrSettings.coordinateMode}
                  options={COORD_MODE_OPTIONS}
                  testId="tier2-sr-coord-mode-dropdown"
                  width={184}
                  theme={dropTheme}
                  onChange={(mode) =>
                    onUpdateAutoSr(
                      mode === 'auto'
                        ? { coordinateMode: 'auto', customResistancePrice: null, customSupportPrice: null }
                        : {
                            coordinateMode: 'custom',
                            customResistancePrice:
                              autoSrSettings.customResistancePrice ?? computedBundle?.autoSr?.nearestResistance ?? null,
                            customSupportPrice:
                              autoSrSettings.customSupportPrice ?? computedBundle?.autoSr?.nearestSupport ?? null,
                          },
                    )
                  }
                />
              </div>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(
                  [
                    { key: 'customResistancePrice', label: 'Key Resistance Price (Y)', auto: computedBundle?.autoSr?.nearestResistance },
                    { key: 'customSupportPrice', label: 'Key Support Price (Y)', auto: computedBundle?.autoSr?.nearestSupport },
                  ] as const
                ).map((row) => {
                  const val = autoSrSettings.coordinateMode === 'custom' && autoSrSettings[row.key] !== null ? autoSrSettings[row.key]! : (row.auto ?? 0);
                  return (
                    <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span>{row.label}</span>
                      <input
                        type="number"
                        step="any"
                        data-testid={`tier2-sr-coord-${row.key}`}
                        value={val > 0 ? Number(val.toFixed(Math.min(6, Math.max(2, effectivePrecision)))) : ''}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v > 0) {
                            onUpdateAutoSr({ coordinateMode: 'custom', [row.key]: v });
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

          {activeTab === 'coordinates' && target !== 'auto_sr' && (() => {
            const mode =
              target === 'bos_choch'
                ? bosChochSettings.coordinateMode
                : target === 'fvg'
                  ? fvgSettings.coordinateMode
                  : obEqhlSettings.coordinateMode;
            const customBars =
              target === 'bos_choch'
                ? bosChochSettings.customLookbackBars
                : target === 'fvg'
                  ? fvgSettings.customLookbackBars
                  : obEqhlSettings.customLookbackBars;
            const defaultBars = target === 'bos_choch' ? 800 : 700;
            const onPatchCoord = (nextMode: 'auto' | 'custom', bars: number | null) => {
              if (target === 'bos_choch') {
                onUpdateBosChoch({ coordinateMode: nextMode, customLookbackBars: bars });
              } else if (target === 'fvg') {
                onUpdateFvg({ coordinateMode: nextMode, customLookbackBars: bars });
              } else {
                onUpdateObEqhl({ coordinateMode: nextMode, customLookbackBars: bars });
              }
            };
            return (
              <div data-testid="tier2-panel-coordinates" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 10 }}>
                  <span>Scan Window Mode</span>
                  <PortaledDropdown
                    value={mode}
                    options={COORD_MODE_OPTIONS}
                    testId={`tier2-${target}-coord-mode-dropdown`}
                    width={184}
                    theme={dropTheme}
                    onChange={(m) => onPatchCoord(m, m === 'auto' ? null : (customBars ?? defaultBars))}
                  />
                </div>
                <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Scan Lookback Bars (X)</span>
                  <input
                    type="number"
                    min={20}
                    max={2000}
                    data-testid={`tier2-${target}-coord-lookback`}
                    value={mode === 'custom' && customBars !== null ? customBars : defaultBars}
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10);
                      if (Number.isFinite(v) && v >= 20) {
                        onPatchCoord('custom', Math.min(2000, v));
                      }
                    }}
                    style={{ ...inputStyle, width: 150 }}
                  />
                </div>
              </div>
            );
          })()}

          {/* TAB 4: VISIBILITY (TIMEFRAME RULES) */}
          {activeTab === 'visibility' && (
            <div data-testid="tier2-panel-visibility" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                data-testid="tier2-tf-status-banner"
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
                  testId="tier2-vis-preset-dropdown"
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
                          data-testid={`tier2-vis-enable-${band.key}`}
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
            data-testid="tier2-smc-settings-reset"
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
            data-testid="tier2-smc-settings-done"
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
