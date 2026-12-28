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
  AutoFibSettings,
  CandlePatternDirectionFilter,
  CandlePatternsSettings,
  FiftyTwoWeekLineConfig,
  FiftyTwoWeekLineStyle,
  FiftyTwoWeekTimeframeVisibility,
  LinRegChannelSettings,
  LinRegSourceMode,
  Tier4OverlayTarget,
  Timeframe,
  ZigZagMode,
  ZigZagSettings,
} from '../../types/market';
import type { Tier4OverlayComputedBundle } from './Tier4ProOverlay';

export type Tier4ModalTab = 'inputs' | 'style' | 'coordinates' | 'visibility';
type VisPresetId = 'all' | 'intraday' | 'swing' | 'daily_plus' | 'custom';

export interface Tier4ProSettingsModalProps {
  target: Tier4OverlayTarget | null;
  autoFibSettings: AutoFibSettings;
  candlePatternsSettings: CandlePatternsSettings;
  linRegChannelSettings: LinRegChannelSettings;
  zigZagSettings: ZigZagSettings;
  computedBundle?: Tier4OverlayComputedBundle | null;
  activeTimeframe?: Timeframe;
  effectivePrecision?: number;
  appTheme?: AppThemeId;
  onUpdateAutoFib: (partial: Partial<AutoFibSettings>) => void;
  onResetAutoFib: () => void;
  onUpdateCandlePatterns: (partial: Partial<CandlePatternsSettings>) => void;
  onResetCandlePatterns: () => void;
  onUpdateLinRegChannel: (partial: Partial<LinRegChannelSettings>) => void;
  onResetLinRegChannel: () => void;
  onUpdateZigZag: (partial: Partial<ZigZagSettings>) => void;
  onResetZigZag: () => void;
  onClose: () => void;
}

const FIB_LOOKBACK_OPTIONS = [
  { value: '50', label: 'Last 50 Bars (Scalp)' },
  { value: '100', label: 'Last 100 Bars (Intraday)' },
  { value: '120', label: 'Last 120 Bars (Standard)' },
  { value: '200', label: 'Last 200 Bars (Swing)' },
  { value: '300', label: 'Last 300 Bars (Macro)' },
] as const;

const LABEL_POS_OPTIONS: ReadonlyArray<{ value: 'right' | 'left'; label: string }> = [
  { value: 'right', label: 'Right Edge' },
  { value: 'left', label: 'Left Edge' },
];

const PATTERN_DIR_OPTIONS: ReadonlyArray<{ value: CandlePatternDirectionFilter; label: string }> = [
  { value: 'all', label: 'All Patterns (Bull + Bear + Neutral)' },
  { value: 'bullish', label: 'Bullish Reversals Only' },
  { value: 'bearish', label: 'Bearish Reversals Only' },
];

const MAX_LABELS_OPTIONS = [
  { value: '10', label: '10 Labels (Clean)' },
  { value: '25', label: '25 Labels (Balanced)' },
  { value: '40', label: '40 Labels (Extended)' },
  { value: '60', label: '60 Labels (Full)' },
] as const;

const LINREG_LEN_OPTIONS = [
  { value: '30', label: '30 Bars (Fast)' },
  { value: '50', label: '50 Bars (Intraday)' },
  { value: '100', label: '100 Bars (Standard)' },
  { value: '150', label: '150 Bars (Swing)' },
  { value: '200', label: '200 Bars (Macro)' },
  { value: '300', label: '300 Bars (Long Trend)' },
] as const;

const LINREG_SOURCE_OPTIONS: ReadonlyArray<{ value: LinRegSourceMode; label: string }> = [
  { value: 'close', label: 'Close' },
  { value: 'hlc3', label: 'HLC3 (Typical)' },
  { value: 'hl2', label: 'HL2 (Median)' },
  { value: 'ohlc4', label: 'OHLC4' },
];

const LINREG_MULT_OPTIONS = [
  { value: '1', label: '1.0σ (Tight)' },
  { value: '1.5', label: '1.5σ (Medium)' },
  { value: '2', label: '2.0σ (Standard)' },
  { value: '2.5', label: '2.5σ (Wide)' },
  { value: '3', label: '3.0σ (Extreme)' },
] as const;

const ZIGZAG_MODE_OPTIONS: ReadonlyArray<{ value: ZigZagMode; label: string }> = [
  { value: 'percent', label: 'Percentage Deviation (%)' },
  { value: 'atr', label: 'ATR Volatility Adaptive' },
];

const ZIGZAG_PCT_OPTIONS = [
  { value: '0.5', label: '0.50% (Scalp / Forex)' },
  { value: '1', label: '1.00% (Intraday)' },
  { value: '2', label: '2.00% (Active Swing)' },
  { value: '3', label: '3.00% (Standard)' },
  { value: '5', label: '5.00% (Major Swing)' },
  { value: '8', label: '8.00% (Macro)' },
] as const;

const ZIGZAG_ATR_OPTIONS = [
  { value: '1.5', label: '1.5× ATR (Sensitive)' },
  { value: '2', label: '2.0× ATR (Balanced)' },
  { value: '2.5', label: '2.5× ATR (Standard)' },
  { value: '3.5', label: '3.5× ATR (Major)' },
  { value: '5', label: '5.0× ATR (Macro)' },
] as const;

const ZIGZAG_DEPTH_OPTIONS = [
  { value: '3', label: '3 Bars (Fast)' },
  { value: '5', label: '5 Bars (Balanced)' },
  { value: '8', label: '8 Bars (Swing)' },
  { value: '12', label: '12 Bars (Major)' },
] as const;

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
  isLight,
  width = '100%',
  testId,
}: {
  value: T;
  options: ReadonlyArray<DropOpt<T>>;
  onChange: (next: T) => void;
  disabled?: boolean;
  isLight: boolean;
  width?: number | string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; width: number }>({
    left: 0,
    top: 0,
    width: 160,
  });
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const selected = options.find((o) => o.value === value) ?? null;

  useEffect(() => {
    if (!open) return;
    const updatePos = () => {
      const rect = btnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const estH = Math.min(240, options.length * 32 + 12);
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
      const openUp = rect.bottom + estH > vh - 12 && rect.top - estH > 12;
      setMenuPos({
        left: Math.max(8, Math.min(vw - Math.max(rect.width, 130) - 8, rect.left)),
        top: openUp ? rect.top - estH - 4 : rect.bottom + 4,
        width: Math.max(rect.width, 130),
      });
    };
    updatePos();
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', updatePos);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', updatePos);
    };
  }, [open, options.length]);

  const bg = isLight ? '#F8FAFC' : '#0F1524';
  const border = open ? '#2962FF' : isLight ? '#CBD5E1' : '#263047';
  const text = isLight ? '#0F172A' : '#E2E8F0';
  const menuBg = isLight ? '#FFFFFF' : '#131A2B';

  return (
    <div style={{ position: 'relative', width }}>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        data-testid={testId}
        onClick={(e) => {
          e.stopPropagation();
          if (!disabled) setOpen((v) => !v);
        }}
        style={{
          width: '100%',
          height: 30,
          padding: '0 8px',
          borderRadius: 6,
          background: bg,
          border: `1px solid ${border}`,
          color: text,
          fontSize: 12,
          fontWeight: 500,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.5 : 1,
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {selected?.renderPreview ? selected.renderPreview() : null}
          <span>{selected?.label ?? value}</span>
        </span>
        <ChevronDown
          size={13}
          style={{
            flexShrink: 0,
            opacity: 0.75,
            transform: open ? 'rotate(180deg)' : 'none',
            transition: 'transform 120ms ease',
          }}
        />
      </button>
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            data-tier4-dropdown-menu="true"
            data-testid={testId ? `${testId}-menu` : undefined}
            style={{
              position: 'fixed',
              left: menuPos.left,
              top: menuPos.top,
              minWidth: menuPos.width,
              maxHeight: 240,
              overflowY: 'auto',
              background: menuBg,
              border: `1px solid ${isLight ? '#CBD5E1' : '#2A3550'}`,
              borderRadius: 7,
              padding: 4,
              boxShadow: isLight ? '0 12px 30px rgba(15,23,42,0.16)' : '0 14px 36px rgba(0,0,0,0.6)',
              zIndex: 10050,
            }}
          >
            {options.map((opt) => {
              const active = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  data-testid={testId ? `${testId}-opt-${opt.value}` : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  style={{
                    width: '100%',
                    padding: '6px 8px',
                    borderRadius: 5,
                    border: 'none',
                    background: active ? 'rgba(41, 98, 255, 0.16)' : 'transparent',
                    color: active ? '#60A5FA' : text,
                    fontSize: 12,
                    fontWeight: active ? 600 : 500,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    {opt.renderPreview ? opt.renderPreview() : null}
                    <span>{opt.label}</span>
                  </span>
                  {active && <Check size={13} color="#2962FF" />}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </div>
  );
}

function detectVisibilityPreset(vis: FiftyTwoWeekTimeframeVisibility): VisPresetId {
  if (
    vis.seconds.enabled &&
    vis.minutes.enabled &&
    vis.hours.enabled &&
    vis.days.enabled &&
    vis.weeks.enabled &&
    vis.months.enabled &&
    vis.hours.max >= 24 &&
    vis.days.max >= 366
  ) {
    return 'all';
  }
  if (
    vis.seconds.enabled &&
    vis.minutes.enabled &&
    vis.hours.enabled &&
    vis.hours.max <= 4 &&
    !vis.days.enabled &&
    !vis.weeks.enabled &&
    !vis.months.enabled
  ) {
    return 'intraday';
  }
  if (
    !vis.seconds.enabled &&
    !vis.minutes.enabled &&
    vis.hours.enabled &&
    vis.days.enabled &&
    vis.weeks.enabled &&
    !vis.months.enabled
  ) {
    return 'swing';
  }
  if (
    !vis.seconds.enabled &&
    !vis.minutes.enabled &&
    !vis.hours.enabled &&
    vis.days.enabled &&
    vis.weeks.enabled &&
    vis.months.enabled
  ) {
    return 'daily_plus';
  }
  return 'custom';
}

function buildVisibilityForPreset(preset: VisPresetId): FiftyTwoWeekTimeframeVisibility {
  const base = createDefaultFiftyTwoWeekVisibility();
  if (preset === 'intraday') {
    return {
      ...base,
      hours: { enabled: true, min: 1, max: 4 },
      days: { ...base.days, enabled: false },
      weeks: { ...base.weeks, enabled: false },
      months: { ...base.months, enabled: false },
    };
  }
  if (preset === 'swing') {
    return {
      ...base,
      seconds: { ...base.seconds, enabled: false },
      minutes: { ...base.minutes, enabled: false },
      months: { ...base.months, enabled: false },
    };
  }
  if (preset === 'daily_plus') {
    return {
      ...base,
      seconds: { ...base.seconds, enabled: false },
      minutes: { ...base.minutes, enabled: false },
      hours: { ...base.hours, enabled: false },
    };
  }
  return base;
}

export const Tier4ProSettingsModal: React.FC<Tier4ProSettingsModalProps> = ({
  target,
  autoFibSettings,
  candlePatternsSettings,
  linRegChannelSettings,
  zigZagSettings,
  computedBundle,
  activeTimeframe = '15m',
  effectivePrecision = 2,
  appTheme = 'dark',
  onUpdateAutoFib,
  onResetAutoFib,
  onUpdateCandlePatterns,
  onResetCandlePatterns,
  onUpdateLinRegChannel,
  onResetLinRegChannel,
  onUpdateZigZag,
  onResetZigZag,
  onClose,
}) => {
  const isOpen = target !== null;
  const [activeTab, setActiveTab] = useState<Tier4ModalTab>('inputs');
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(isOpen);

  useEffect(() => {
    if (isOpen) setActiveTab('inputs');
  }, [isOpen, target]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (typeof document !== 'undefined' && document.querySelector('[data-tier4-dropdown-menu="true"]')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, false);
    return () => window.removeEventListener('keydown', onKey, false);
  }, [isOpen, onClose]);

  const isLight = appTheme === 'light';
  const isNebula = appTheme === 'nebula';
  const isMidnight = appTheme === 'midnight';
  const cardBg = isLight ? '#FFFFFF' : isNebula ? '#090E22' : isMidnight ? '#0A0D14' : '#131926';
  const borderCol = isLight
    ? '#E2E8F0'
    : isNebula
      ? 'rgba(124, 92, 255, 0.28)'
      : '#232C40';
  const textCol = isLight ? '#0F172A' : '#E5E7EB';
  const subText = isLight ? '#64748B' : '#94A3B8';
  const inputBg = isLight ? '#F8FAFC' : isNebula ? '#0F1633' : '#0E1422';
  const inputBorder = isLight
    ? '#CBD5E1'
    : isNebula
      ? 'rgba(124, 92, 255, 0.35)'
      : '#263047';

  const currentVisibility: FiftyTwoWeekTimeframeVisibility = useMemo(() => {
    if (target === 'auto_fib') return autoFibSettings.visibility;
    if (target === 'candle_patterns') return candlePatternsSettings.visibility;
    if (target === 'linreg_channel') return linRegChannelSettings.visibility;
    return zigZagSettings.visibility;
  }, [
    target,
    autoFibSettings.visibility,
    candlePatternsSettings.visibility,
    linRegChannelSettings.visibility,
    zigZagSettings.visibility,
  ]);

  const isVisibleOnCurrentTf = useMemo(
    () => isFiftyTwoWeekVisibleOnTimeframe(currentVisibility, activeTimeframe),
    [currentVisibility, activeTimeframe],
  );

  if (!isOpen || !target) return null;

  const titleMap: Record<Tier4OverlayTarget, string> = {
    auto_fib: 'Auto Fibonacci Retracement',
    candle_patterns: 'Candlestick Patterns',
    linreg_channel: 'Linear Regression Channel',
    zigzag: 'ZigZag Swing Structure',
  };

  const handleReset = () => {
    if (target === 'auto_fib') onResetAutoFib();
    else if (target === 'candle_patterns') onResetCandlePatterns();
    else if (target === 'linreg_channel') onResetLinRegChannel();
    else onResetZigZag();
  };

  const updateVisibility = (next: FiftyTwoWeekTimeframeVisibility) => {
    if (target === 'auto_fib') onUpdateAutoFib({ visibility: next });
    else if (target === 'candle_patterns') onUpdateCandlePatterns({ visibility: next });
    else if (target === 'linreg_channel') onUpdateLinRegChannel({ visibility: next });
    else onUpdateZigZag({ visibility: next });
  };

  const renderLineRow = (
    key: string,
    title: string,
    cfg: FiftyTwoWeekLineConfig,
    onPatch: (patch: Partial<FiftyTwoWeekLineConfig>) => void,
    colorOnly = false,
  ) => (
    <div
      key={key}
      data-testid={`tier4-style-row-${key}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '10px 12px',
        borderRadius: 7,
        background: isLight ? '#F8FAFC' : '#0E1422',
        border: `1px solid ${borderCol}`,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12.5, fontWeight: 600, color: textCol }}>
          <input
            type="checkbox"
            checked={cfg.enabled}
            data-testid={`tier4-line-enable-${key}`}
            onChange={(e) => onPatch({ enabled: e.target.checked })}
            style={{ accentColor: '#2962FF', width: 14, height: 14 }}
          />
          <span>{title}</span>
        </label>
        <TradingViewColorPicker
          color={cfg.color}
          disabled={!cfg.enabled}
          testId={`tier4-line-color-${key}`}
          onApply={(color) => onPatch({ color })}
        />
      </div>
      {!colorOnly && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <PortaledDropdown
            value={String(cfg.lineWidth)}
            disabled={!cfg.enabled}
            isLight={isLight}
            testId={`tier4-line-width-${key}`}
            options={LINE_WIDTHS.map((w) => ({
              value: String(w),
              label: `${w}px`,
              renderPreview: () => (
                <span style={{ display: 'inline-block', width: 20, height: w, background: cfg.color, borderRadius: 1 }} />
              ),
            }))}
            onChange={(v) => onPatch({ lineWidth: Number(v) as 1 | 2 | 3 | 4 })}
          />
          <PortaledDropdown
            value={cfg.lineStyle}
            disabled={!cfg.enabled}
            isLight={isLight}
            testId={`tier4-line-style-${key}`}
            options={LINE_STYLES.map((s) => ({
              value: s.id,
              label: s.label,
              renderPreview: () => (
                <svg width="24" height="6" viewBox="0 0 24 6">
                  <line
                    x1="0"
                    y1="3"
                    x2="24"
                    y2="3"
                    stroke={cfg.color}
                    strokeWidth="2"
                    strokeDasharray={s.dash || undefined}
                  />
                </svg>
              ),
            }))}
            onChange={(v) => onPatch({ lineStyle: v })}
          />
        </div>
      )}
    </div>
  );

  const activeVisPreset = detectVisibilityPreset(currentVisibility);

  return (
    <div
      data-testid="tier4-pro-settings-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9998,
        background: 'rgba(0, 0, 0, 0.35)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={cardRef}
        data-testid="tier4-pro-settings-modal"
        style={{
          position: 'relative',
          width: 452,
          maxWidth: '94vw',
          maxHeight: '86vh',
          background: cardBg,
          border: `1px solid ${borderCol}`,
          borderRadius: 10,
          boxShadow: isLight ? '0 16px 40px rgba(15,23,42,0.18)' : '0 20px 56px rgba(0,0,0,0.65)',
          color: textCol,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          fontFamily: 'var(--font-ui)',
          ...dragStyle,
        }}
      >
        {/* Draggable Header */}
        <div
          data-testid="tier4-pro-settings-header"
          {...headerDragProps}
          style={{
            ...headerDragProps.style,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '13px 16px 10px',
            borderBottom: `1px solid ${borderCol}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <GripHorizontal size={15} color={subText} />
            <span style={{ fontSize: 15, fontWeight: 600 }}>{titleMap[target]}</span>
          </div>
          <button
            type="button"
            data-testid="tier4-pro-settings-close"
            onClick={onClose}
            style={{ background: 'none', border: 'none', color: subText, cursor: 'pointer', padding: 3 }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div
          style={{
            display: 'flex',
            gap: 20,
            padding: '0 16px',
            borderBottom: `1px solid ${borderCol}`,
          }}
        >
          {(['inputs', 'style', 'coordinates', 'visibility'] as Tier4ModalTab[]).map((tab) => {
            const active = activeTab === tab;
            return (
              <button
                key={tab}
                type="button"
                data-testid={`tier4-tab-${tab}`}
                onClick={() => setActiveTab(tab)}
                style={{
                  background: 'none',
                  border: 'none',
                  borderBottom: active ? '2px solid #2962FF' : '2px solid transparent',
                  padding: '9px 0',
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: active ? textCol : subText,
                  cursor: 'pointer',
                  textTransform: 'capitalize',
                }}
              >
                {tab}
              </button>
            );
          })}
        </div>

        {/* Tab Body */}
        <div
          style={{
            padding: '14px 16px',
            overflowY: 'auto',
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            fontSize: 12.5,
          }}
        >
          {/* TAB 1: INPUTS */}
          {activeTab === 'inputs' && target === 'auto_fib' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Swing Lookback</span>
                <PortaledDropdown
                  value={String(autoFibSettings.lookbackBars)}
                  isLight={isLight}
                  width={210}
                  testId="tier4-fib-lookback-dropdown"
                  options={FIB_LOOKBACK_OPTIONS}
                  onChange={(v) => onUpdateAutoFib({ lookbackBars: Number(v) })}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Label Position</span>
                <PortaledDropdown
                  value={autoFibSettings.labelPosition}
                  isLight={isLight}
                  width={210}
                  testId="tier4-fib-labelpos-dropdown"
                  options={LABEL_POS_OPTIONS}
                  onChange={(v) => onUpdateAutoFib({ labelPosition: v })}
                />
              </div>
              {(
                [
                  { key: 'showGoldenPocket', label: 'Highlight Golden Pocket (0.618 – 0.65)' },
                  { key: 'showExtensions', label: 'Show Extensions (1.272 & 1.618)' },
                  { key: 'showDiagonalLeg', label: 'Show Anchor Impulse Diagonal Leg' },
                  { key: 'extendRight', label: 'Extend Fib Levels to Right Edge' },
                  { key: 'reverseDirection', label: 'Reverse Retracement Direction' },
                  { key: 'showLabels', label: 'Show Ratio Labels' },
                  { key: 'showPrices', label: 'Show Exact Prices in Labels' },
                ] as const
              ).map((item) => (
                <label
                  key={item.key}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}
                >
                  <span style={{ color: textCol }}>{item.label}</span>
                  <input
                    type="checkbox"
                    data-testid={`tier4-fib-${item.key}`}
                    checked={Boolean(autoFibSettings[item.key])}
                    onChange={(e) => onUpdateAutoFib({ [item.key]: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 15, height: 15 }}
                  />
                </label>
              ))}
            </>
          )}

          {activeTab === 'inputs' && target === 'candle_patterns' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Direction Filter</span>
                <PortaledDropdown
                  value={candlePatternsSettings.directionFilter}
                  isLight={isLight}
                  width={220}
                  testId="tier4-patterns-dir-dropdown"
                  options={PATTERN_DIR_OPTIONS}
                  onChange={(v) => onUpdateCandlePatterns({ directionFilter: v })}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Max Visible Badges</span>
                <PortaledDropdown
                  value={String(candlePatternsSettings.maxLabels)}
                  isLight={isLight}
                  width={220}
                  testId="tier4-patterns-max-dropdown"
                  options={MAX_LABELS_OPTIONS}
                  onChange={(v) => onUpdateCandlePatterns({ maxLabels: Number(v) })}
                />
              </div>
              {(
                [
                  { key: 'showEngulfing', label: 'Bullish & Bearish Engulfing (ENG↑ / ENG↓)' },
                  { key: 'showHammerStar', label: 'Hammer & Shooting Star Pin Bars (HAM / STAR)' },
                  { key: 'showMorningEveningStar', label: 'Morning Star & Evening Star (M★ / E★)' },
                  { key: 'showInsideBar', label: 'Inside Bar Breakouts (IB)' },
                  { key: 'showDoji', label: 'Doji Indecision Candles (DOJI)' },
                  { key: 'trendFilter', label: 'Context Trend Filter (Reduce Noise)' },
                ] as const
              ).map((item) => (
                <label
                  key={item.key}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}
                >
                  <span style={{ color: textCol }}>{item.label}</span>
                  <input
                    type="checkbox"
                    data-testid={`tier4-patterns-${item.key}`}
                    checked={Boolean(candlePatternsSettings[item.key])}
                    onChange={(e) => onUpdateCandlePatterns({ [item.key]: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 15, height: 15 }}
                  />
                </label>
              ))}
            </>
          )}

          {activeTab === 'inputs' && target === 'linreg_channel' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Regression Window</span>
                <PortaledDropdown
                  value={String(linRegChannelSettings.length)}
                  isLight={isLight}
                  width={210}
                  testId="tier4-linreg-length-dropdown"
                  options={LINREG_LEN_OPTIONS}
                  onChange={(v) => onUpdateLinRegChannel({ length: Number(v) })}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Price Source</span>
                <PortaledDropdown
                  value={linRegChannelSettings.source}
                  isLight={isLight}
                  width={210}
                  testId="tier4-linreg-source-dropdown"
                  options={LINREG_SOURCE_OPTIONS}
                  onChange={(v) => onUpdateLinRegChannel({ source: v })}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Upper Deviation</span>
                <PortaledDropdown
                  value={String(linRegChannelSettings.upperMult)}
                  isLight={isLight}
                  width={210}
                  testId="tier4-linreg-upper-dropdown"
                  options={LINREG_MULT_OPTIONS}
                  onChange={(v) => onUpdateLinRegChannel({ upperMult: Number(v) })}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Lower Deviation</span>
                <PortaledDropdown
                  value={String(linRegChannelSettings.lowerMult)}
                  isLight={isLight}
                  width={210}
                  testId="tier4-linreg-lower-dropdown"
                  options={LINREG_MULT_OPTIONS}
                  onChange={(v) => onUpdateLinRegChannel({ lowerMult: Number(v) })}
                />
              </div>
              {(
                [
                  { key: 'showInnerBands', label: 'Show ±1.0σ Inner Dotted Rails' },
                  { key: 'extendRight', label: 'Extend Channel Rays to Right Edge' },
                  { key: 'showFill', label: 'Shade Channel Background Fill' },
                  { key: 'showRSquared', label: 'Show Pearson R² Fit Badge' },
                ] as const
              ).map((item) => (
                <label
                  key={item.key}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}
                >
                  <span style={{ color: textCol }}>{item.label}</span>
                  <input
                    type="checkbox"
                    data-testid={`tier4-linreg-${item.key}`}
                    checked={Boolean(linRegChannelSettings[item.key])}
                    onChange={(e) => onUpdateLinRegChannel({ [item.key]: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 15, height: 15 }}
                  />
                </label>
              ))}
            </>
          )}

          {activeTab === 'inputs' && target === 'zigzag' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Reversal Mode</span>
                <PortaledDropdown
                  value={zigZagSettings.mode}
                  isLight={isLight}
                  width={210}
                  testId="tier4-zigzag-mode-dropdown"
                  options={ZIGZAG_MODE_OPTIONS}
                  onChange={(v) => onUpdateZigZag({ mode: v })}
                />
              </div>
              {zigZagSettings.mode === 'percent' ? (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <span style={{ fontWeight: 600 }}>Deviation Threshold (%)</span>
                  <PortaledDropdown
                    value={String(zigZagSettings.deviationPct)}
                    isLight={isLight}
                    width={210}
                    testId="tier4-zigzag-pct-dropdown"
                    options={ZIGZAG_PCT_OPTIONS}
                    onChange={(v) => onUpdateZigZag({ deviationPct: Number(v) })}
                  />
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <span style={{ fontWeight: 600 }}>ATR Multiplier</span>
                  <PortaledDropdown
                    value={String(zigZagSettings.atrMult)}
                    isLight={isLight}
                    width={210}
                    testId="tier4-zigzag-atr-dropdown"
                    options={ZIGZAG_ATR_OPTIONS}
                    onChange={(v) => onUpdateZigZag({ atrMult: Number(v) })}
                  />
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Minimum Pivot Depth</span>
                <PortaledDropdown
                  value={String(zigZagSettings.depth)}
                  isLight={isLight}
                  width={210}
                  testId="tier4-zigzag-depth-dropdown"
                  options={ZIGZAG_DEPTH_OPTIONS}
                  onChange={(v) => onUpdateZigZag({ depth: Number(v) })}
                />
              </div>
              {(
                [
                  { key: 'showPercentLabels', label: 'Show Leg % Change Tags' },
                  { key: 'showPriceLabels', label: 'Show Pivot Price Tags' },
                  { key: 'showPointsDelta', label: 'Show Exact Points Move' },
                  { key: 'showUnconfirmedLeg', label: 'Show Live Trailing Leg (Dashed)' },
                ] as const
              ).map((item) => (
                <label
                  key={item.key}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}
                >
                  <span style={{ color: textCol }}>{item.label}</span>
                  <input
                    type="checkbox"
                    data-testid={`tier4-zigzag-${item.key}`}
                    checked={Boolean(zigZagSettings[item.key])}
                    onChange={(e) => onUpdateZigZag({ [item.key]: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 15, height: 15 }}
                  />
                </label>
              ))}
            </>
          )}

          {/* TAB 2: STYLE */}
          {activeTab === 'style' && target === 'auto_fib' && (
            <>
              {renderLineRow('anchor', '0 / 1 Anchor Bounds', autoFibSettings.anchorLine, (p) =>
                onUpdateAutoFib({ anchorLine: { ...autoFibSettings.anchorLine, ...p } }),
              )}
              {renderLineRow('golden', '0.5 & 0.618 Golden Pocket', autoFibSettings.goldenLine, (p) =>
                onUpdateAutoFib({ goldenLine: { ...autoFibSettings.goldenLine, ...p } }),
              )}
              {renderLineRow('retracement', '0.236 / 0.382 / 0.786 Retracements', autoFibSettings.retracementLine, (p) =>
                onUpdateAutoFib({ retracementLine: { ...autoFibSettings.retracementLine, ...p } }),
              )}
              {renderLineRow('extension', '1.272 & 1.618 Extensions', autoFibSettings.extensionLine, (p) =>
                onUpdateAutoFib({ extensionLine: { ...autoFibSettings.extensionLine, ...p } }),
              )}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ color: subText }}>
                  Golden Pocket Fill Opacity ({Math.round(autoFibSettings.goldenPocketOpacity * 100)}%)
                </span>
                <input
                  type="range"
                  min={0.03}
                  max={0.35}
                  step={0.01}
                  data-testid="tier4-fib-opacity-slider"
                  value={autoFibSettings.goldenPocketOpacity}
                  onChange={(e) => onUpdateAutoFib({ goldenPocketOpacity: Number(e.target.value) })}
                  style={{ width: 150, accentColor: '#2962FF' }}
                />
              </div>
            </>
          )}

          {activeTab === 'style' && target === 'candle_patterns' && (
            <>
              {renderLineRow(
                'bullish',
                'Bullish Pattern Badges',
                candlePatternsSettings.bullishStyle,
                (p) => onUpdateCandlePatterns({ bullishStyle: { ...candlePatternsSettings.bullishStyle, ...p } }),
                true,
              )}
              {renderLineRow(
                'bearish',
                'Bearish Pattern Badges',
                candlePatternsSettings.bearishStyle,
                (p) => onUpdateCandlePatterns({ bearishStyle: { ...candlePatternsSettings.bearishStyle, ...p } }),
                true,
              )}
              {renderLineRow(
                'neutral',
                'Neutral Badges (Doji / Inside Bar)',
                candlePatternsSettings.neutralStyle,
                (p) => onUpdateCandlePatterns({ neutralStyle: { ...candlePatternsSettings.neutralStyle, ...p } }),
                true,
              )}
            </>
          )}

          {activeTab === 'style' && target === 'linreg_channel' && (
            <>
              {renderLineRow('mid', 'Regression Midline', linRegChannelSettings.midLine, (p) =>
                onUpdateLinRegChannel({ midLine: { ...linRegChannelSettings.midLine, ...p } }),
              )}
              {renderLineRow('upper', 'Upper Channel Line', linRegChannelSettings.upperLine, (p) =>
                onUpdateLinRegChannel({ upperLine: { ...linRegChannelSettings.upperLine, ...p } }),
              )}
              {renderLineRow('lower', 'Lower Channel Line', linRegChannelSettings.lowerLine, (p) =>
                onUpdateLinRegChannel({ lowerLine: { ...linRegChannelSettings.lowerLine, ...p } }),
              )}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ color: subText }}>
                  Channel Fill Opacity ({Math.round(linRegChannelSettings.fillOpacity * 100)}%)
                </span>
                <input
                  type="range"
                  min={0.02}
                  max={0.35}
                  step={0.01}
                  data-testid="tier4-linreg-opacity-slider"
                  value={linRegChannelSettings.fillOpacity}
                  onChange={(e) => onUpdateLinRegChannel({ fillOpacity: Number(e.target.value) })}
                  style={{ width: 150, accentColor: '#2962FF' }}
                />
              </div>
            </>
          )}

          {activeTab === 'style' && target === 'zigzag' && (
            <>
              {renderLineRow('bullishLeg', 'Bullish Swing Leg', zigZagSettings.bullishLeg, (p) =>
                onUpdateZigZag({ bullishLeg: { ...zigZagSettings.bullishLeg, ...p } }),
              )}
              {renderLineRow('bearishLeg', 'Bearish Swing Leg', zigZagSettings.bearishLeg, (p) =>
                onUpdateZigZag({ bearishLeg: { ...zigZagSettings.bearishLeg, ...p } }),
              )}
            </>
          )}

          {/* TAB 3: COORDINATES */}
          {activeTab === 'coordinates' && target === 'auto_fib' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Anchor Coordinate Mode</span>
                <PortaledDropdown
                  value={autoFibSettings.coordinateMode}
                  isLight={isLight}
                  width={200}
                  testId="tier4-coord-mode-dropdown"
                  options={COORD_MODE_OPTIONS}
                  onChange={(mode) => {
                    if (mode === 'custom') {
                      const autoHi = computedBundle?.autoFib?.anchorHighPrice ?? null;
                      const autoLo = computedBundle?.autoFib?.anchorLowPrice ?? null;
                      onUpdateAutoFib({
                        coordinateMode: 'custom',
                        customHighPrice: autoFibSettings.customHighPrice ?? autoHi,
                        customLowPrice: autoFibSettings.customLowPrice ?? autoLo,
                      });
                    } else {
                      onUpdateAutoFib({ coordinateMode: 'auto' });
                    }
                  }}
                />
              </div>
              {autoFibSettings.coordinateMode === 'custom' ? (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: subText }}>Anchor High Price</span>
                    <input
                      type="number"
                      step="any"
                      data-testid="tier4-fib-custom-high"
                      value={autoFibSettings.customHighPrice ?? ''}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        onUpdateAutoFib({ customHighPrice: Number.isFinite(v) && v > 0 ? v : null });
                      }}
                      style={{
                        padding: '6px 9px',
                        borderRadius: 6,
                        background: inputBg,
                        border: `1px solid ${inputBorder}`,
                        color: textCol,
                      }}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11.5, color: subText }}>Anchor Low Price</span>
                    <input
                      type="number"
                      step="any"
                      data-testid="tier4-fib-custom-low"
                      value={autoFibSettings.customLowPrice ?? ''}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        onUpdateAutoFib({ customLowPrice: Number.isFinite(v) && v > 0 ? v : null });
                      }}
                      style={{
                        padding: '6px 9px',
                        borderRadius: 6,
                        background: inputBg,
                        border: `1px solid ${inputBorder}`,
                        color: textCol,
                      }}
                    />
                  </label>
                </div>
              ) : (
                <div style={{ fontSize: 12, color: subText, lineHeight: 1.5 }}>
                  Auto-anchored to Swing High (
                  {computedBundle?.autoFib
                    ? computedBundle.autoFib.anchorHighPrice.toFixed(effectivePrecision)
                    : '—'}
                  ) &amp; Swing Low (
                  {computedBundle?.autoFib
                    ? computedBundle.autoFib.anchorLowPrice.toFixed(effectivePrecision)
                    : '—'}
                  ). Switch to Custom to lock manual prices.
                </div>
              )}
            </>
          )}

          {activeTab === 'coordinates' && target !== 'auto_fib' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Window Coordinate Mode</span>
                <PortaledDropdown
                  value={
                    target === 'candle_patterns'
                      ? candlePatternsSettings.coordinateMode
                      : target === 'linreg_channel'
                        ? linRegChannelSettings.coordinateMode
                        : zigZagSettings.coordinateMode
                  }
                  isLight={isLight}
                  width={200}
                  testId="tier4-coord-mode-dropdown"
                  options={COORD_MODE_OPTIONS}
                  onChange={(mode) => {
                    if (target === 'candle_patterns') {
                      onUpdateCandlePatterns({
                        coordinateMode: mode,
                        ...(mode === 'custom' && !candlePatternsSettings.customLookbackBars
                          ? { customLookbackBars: 200 }
                          : {}),
                      });
                    } else if (target === 'linreg_channel') {
                      onUpdateLinRegChannel({
                        coordinateMode: mode,
                        ...(mode === 'custom' && !linRegChannelSettings.customLength
                          ? { customLength: linRegChannelSettings.length }
                          : {}),
                      });
                    } else {
                      onUpdateZigZag({
                        coordinateMode: mode,
                        ...(mode === 'custom' && !zigZagSettings.customLookbackBars
                          ? { customLookbackBars: 300 }
                          : {}),
                      });
                    }
                  }}
                />
              </div>
              {((target === 'candle_patterns' && candlePatternsSettings.coordinateMode === 'custom') ||
                (target === 'linreg_channel' && linRegChannelSettings.coordinateMode === 'custom') ||
                (target === 'zigzag' && zigZagSettings.coordinateMode === 'custom')) && (
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <span style={{ color: textCol }}>
                    {target === 'linreg_channel' ? 'Custom Regression Bars' : 'Custom Scan Lookback Bars'}
                  </span>
                  <input
                    type="number"
                    min={target === 'linreg_channel' ? 10 : 20}
                    max={target === 'linreg_channel' ? 1000 : 2000}
                    data-testid="tier4-custom-lookback-input"
                    value={
                      target === 'candle_patterns'
                        ? (candlePatternsSettings.customLookbackBars ?? 200)
                        : target === 'linreg_channel'
                          ? (linRegChannelSettings.customLength ?? linRegChannelSettings.length)
                          : (zigZagSettings.customLookbackBars ?? 300)
                    }
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10);
                      if (!Number.isFinite(v)) return;
                      if (target === 'candle_patterns') onUpdateCandlePatterns({ customLookbackBars: v });
                      else if (target === 'linreg_channel') onUpdateLinRegChannel({ customLength: v });
                      else onUpdateZigZag({ customLookbackBars: v });
                    }}
                    style={{
                      width: 120,
                      padding: '6px 9px',
                      borderRadius: 6,
                      background: inputBg,
                      border: `1px solid ${inputBorder}`,
                      color: textCol,
                    }}
                  />
                </label>
              )}
            </>
          )}

          {/* TAB 4: VISIBILITY */}
          {activeTab === 'visibility' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontWeight: 600 }}>Timeframe Preset</span>
                <PortaledDropdown
                  value={activeVisPreset}
                  isLight={isLight}
                  width={200}
                  testId="tier4-vis-preset-dropdown"
                  options={VIS_PRESET_OPTIONS}
                  onChange={(preset) => {
                    if (preset !== 'custom') updateVisibility(buildVisibilityForPreset(preset));
                  }}
                />
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  padding: '6px 10px',
                  borderRadius: 6,
                  background: isVisibleOnCurrentTf
                    ? 'rgba(16, 185, 129, 0.12)'
                    : 'rgba(245, 158, 11, 0.14)',
                  color: isVisibleOnCurrentTf ? '#10B981' : '#F59E0B',
                  fontWeight: 600,
                }}
              >
                Current Timeframe ({activeTimeframe}): {isVisibleOnCurrentTf ? 'Visible' : 'Hidden'}
              </div>
              {FIFTY_TWO_WEEK_VISIBILITY_BANDS.map((band) => {
                const cur = currentVisibility[band.key];
                return (
                  <div
                    key={band.key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', minWidth: 96 }}>
                      <input
                        type="checkbox"
                        data-testid={`tier4-vis-${band.key}`}
                        checked={cur.enabled}
                        onChange={(e) =>
                          updateVisibility({
                            ...currentVisibility,
                            [band.key]: { ...cur, enabled: e.target.checked },
                          })
                        }
                        style={{ accentColor: '#2962FF', width: 14, height: 14 }}
                      />
                      <span>{band.label}</span>
                    </label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: subText }}>
                      <span>{band.min}</span>
                      <input
                        type="range"
                        disabled={!cur.enabled}
                        min={band.min}
                        max={band.max}
                        value={cur.max}
                        onChange={(e) =>
                          updateVisibility({
                            ...currentVisibility,
                            [band.key]: { ...cur, max: Number(e.target.value) },
                          })
                        }
                        style={{ width: 120, accentColor: '#2962FF' }}
                      />
                      <span style={{ minWidth: 26, textAlign: 'right' }}>{cur.max}</span>
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '11px 16px',
            borderTop: `1px solid ${borderCol}`,
          }}
        >
          <button
            type="button"
            data-testid="tier4-pro-reset-btn"
            onClick={handleReset}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              background: 'none',
              border: `1px solid ${borderCol}`,
              borderRadius: 6,
              padding: '5px 10px',
              color: subText,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <RotateCcw size={12} />
            Reset Defaults
          </button>
          <button
            type="button"
            data-testid="tier4-pro-done-btn"
            onClick={onClose}
            style={{
              background: '#2962FF',
              border: 'none',
              borderRadius: 6,
              padding: '6px 18px',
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
