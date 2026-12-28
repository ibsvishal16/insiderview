import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, GripHorizontal, RotateCcw, X } from 'lucide-react';
import {
  FIFTY_TWO_WEEK_VISIBILITY_BANDS,
  computeFiftyTwoWeekHighLow,
  createDefaultFiftyTwoWeekVisibility,
  formatDatetimeLocalInput,
  formatShortLevelDate,
  isFiftyTwoWeekVisibleOnTimeframe,
  parseDatetimeLocalInput,
  type FiftyTwoWeekComputedLevels,
} from '../../chart-engine';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import { TradingViewColorPicker } from '../common/TradingViewColorPicker';
import type {
  AppThemeId,
  CanonicalCandle,
  FiftyTwoWeekHighLowSettings,
  FiftyTwoWeekLineConfig,
  FiftyTwoWeekLineExtend,
  FiftyTwoWeekLineStyle,
  FiftyTwoWeekTimeframeVisibility,
  Timeframe,
} from '../../types/market';

export type FiftyTwoWeekSettingsTab = 'inputs' | 'style' | 'coordinates' | 'visibility';
type VisibilityPresetId = 'all' | 'intraday' | 'swing' | 'daily_plus' | 'custom';

export interface FiftyTwoWeekSettingsModalProps {
  open: boolean;
  settings: FiftyTwoWeekHighLowSettings;
  computedLevels?: FiftyTwoWeekComputedLevels | null;
  candles?: readonly CanonicalCandle[];
  activeTimeframe?: Timeframe;
  effectivePrecision?: number;
  appTheme?: AppThemeId;
  onUpdate: (partial: Partial<FiftyTwoWeekHighLowSettings>) => void;
  onReset: () => void;
  onClose: () => void;
}

const LOOKBACK_OPTIONS: ReadonlyArray<{ value: string; label: string; weeks?: number }> = [
  { value: '13', label: '13 Weeks (3M)', weeks: 13 },
  { value: '26', label: '26 Weeks (6M)', weeks: 26 },
  { value: '52', label: '52 Weeks (1Y)', weeks: 52 },
  { value: '104', label: '104 Weeks (2Y)', weeks: 104 },
  { value: 'custom', label: 'Custom Weeks' },
];

const SOURCE_OPTIONS: ReadonlyArray<{ value: 'hl' | 'close'; label: string }> = [
  { value: 'hl', label: 'High / Low (Wicks)' },
  { value: 'close', label: 'Close Price' },
];

const EXTEND_OPTIONS: ReadonlyArray<{ value: FiftyTwoWeekLineExtend; label: string }> = [
  { value: 'full', label: 'Full Chart Width' },
  { value: 'from_level', label: 'From 52W Bar → Right' },
  { value: 'right_half', label: 'Right Side Only' },
];

const LABEL_POSITION_OPTIONS: ReadonlyArray<{ value: 'right' | 'left'; label: string }> = [
  { value: 'right', label: 'Right Edge' },
  { value: 'left', label: 'Left Edge' },
];

const COORD_MODE_OPTIONS: ReadonlyArray<{ value: 'auto' | 'custom'; label: string }> = [
  { value: 'auto', label: 'Auto (Live 52W)' },
  { value: 'custom', label: 'Custom (Manual)' },
];

const VISIBILITY_PRESET_OPTIONS: ReadonlyArray<{ value: VisibilityPresetId; label: string }> = [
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

interface DropdownOption<T extends string> {
  value: T;
  label: string;
  renderPreview?: () => React.ReactNode;
}

interface SettingsDropdownProps<T extends string> {
  value: T;
  options: ReadonlyArray<DropdownOption<T>>;
  onChange: (next: T) => void;
  disabled?: boolean;
  testId: string;
  width?: number | string;
  align?: 'left' | 'right';
  theme: {
    inputBg: string;
    dropdownBg: string;
    hoverBg: string;
    border: string;
    text: string;
    subText: string;
    accent: string;
    accentSoft: string;
  };
}

function SettingsDropdown<T extends string>({
  value,
  options,
  onChange,
  disabled = false,
  testId,
  width = 176,
  align = 'right',
  theme,
}: SettingsDropdownProps<T>) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; minWidth: number }>({
    top: 0,
    left: 0,
    minWidth: 140,
  });

  const selected = options.find((opt) => opt.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
      const estMenuHeight = Math.min(240, options.length * 34 + 10);
      const minWidth = Math.max(rect.width, 132);
      const fitsBelow = rect.bottom + 4 + estMenuHeight <= vh - 8;
      const top = fitsBelow
        ? Math.round(rect.bottom + 4)
        : Math.max(8, Math.round(rect.top - estMenuHeight - 4));
      const rawLeft = align === 'right' ? rect.right - minWidth : rect.left;
      const left = Math.max(8, Math.min(vw - minWidth - 8, Math.round(rawLeft)));
      setMenuPos({ top, left, minWidth: Math.round(minWidth) });
    };

    updatePosition();

    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', onDocMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', updatePosition);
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
          fontSize: 12,
          fontWeight: 500,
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
            data-testid={`${testId}-menu`}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: menuPos.top,
              left: menuPos.left,
              minWidth: menuPos.minWidth,
              zIndex: 10050,
              background: theme.dropdownBg,
              border: `1px solid ${theme.border}`,
              borderRadius: 8,
              padding: 4,
              boxShadow: '0 14px 36px rgba(0, 0, 0, 0.48)',
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
            }}
          >
            {options.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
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
                    background: isSelected ? theme.accentSoft : 'transparent',
                    color: isSelected ? theme.text : theme.subText,
                    fontSize: 12,
                    fontWeight: isSelected ? 600 : 500,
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
                  {isSelected && <Check size={12} style={{ color: theme.accent, flexShrink: 0 }} />}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}

function findNearestCandleBarIndex(candles: readonly CanonicalCandle[], timeSec: number): number {
  if (!candles.length || !Number.isFinite(timeSec) || timeSec <= 0) return 0;
  const targetMs = timeSec * 1000;
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < candles.length; i += 1) {
    const diff = Math.abs(candles[i].openTimeMs - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function detectVisibilityPreset(v: FiftyTwoWeekTimeframeVisibility): VisibilityPresetId {
  if (
    v.seconds.enabled &&
    v.minutes.enabled &&
    v.minutes.min === 1 &&
    v.minutes.max === 59 &&
    v.hours.enabled &&
    v.hours.min === 1 &&
    v.hours.max === 24 &&
    v.days.enabled &&
    v.weeks.enabled &&
    v.months.enabled
  ) {
    return 'all';
  }
  if (
    v.seconds.enabled &&
    v.minutes.enabled &&
    v.hours.enabled &&
    v.hours.max === 4 &&
    !v.days.enabled &&
    !v.weeks.enabled &&
    !v.months.enabled
  ) {
    return 'intraday';
  }
  if (
    !v.seconds.enabled &&
    !v.minutes.enabled &&
    v.hours.enabled &&
    v.days.enabled &&
    v.weeks.enabled &&
    !v.months.enabled
  ) {
    return 'swing';
  }
  if (
    !v.seconds.enabled &&
    !v.minutes.enabled &&
    !v.hours.enabled &&
    v.days.enabled &&
    v.weeks.enabled &&
    v.months.enabled
  ) {
    return 'daily_plus';
  }
  return 'custom';
}

export const FiftyTwoWeekSettingsModal: React.FC<FiftyTwoWeekSettingsModalProps> = ({
  open,
  settings,
  computedLevels = null,
  candles = [],
  activeTimeframe = '1D',
  effectivePrecision = 2,
  appTheme = 'dark',
  onUpdate,
  onReset,
  onClose,
}) => {
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(open);
  const [activeTab, setActiveTab] = useState<FiftyTwoWeekSettingsTab>('inputs');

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

  const fallbackLevels = useMemo(() => {
    if (computedLevels) return computedLevels;
    if (!open || candles.length === 0) return null;
    return computeFiftyTwoWeekHighLow({
      dailyCandles: [],
      chartCandles: candles,
      settings,
    });
  }, [computedLevels, open, candles, settings]);

  const levels = computedLevels ?? fallbackLevels;
  const isCurrentlyVisibleOnTf = useMemo(
    () => isFiftyTwoWeekVisibleOnTimeframe(settings.visibility, activeTimeframe),
    [settings.visibility, activeTimeframe],
  );
  const activeVisibilityPreset = useMemo(
    () => detectVisibilityPreset(settings.visibility),
    [settings.visibility],
  );

  if (!open) return null;

  const isLight = appTheme === 'light';
  const isNebula = appTheme === 'nebula';
  const bg = isLight ? '#FFFFFF' : isNebula ? '#090E22' : '#0E1320';
  const panelBg = isLight ? '#F8FAFC' : isNebula ? '#0F1633' : '#141B2D';
  const inputBg = isLight ? '#FFFFFF' : '#0B101B';
  const dropdownBg = isLight ? '#FFFFFF' : isNebula ? '#0D142E' : '#121826';
  const hoverBg = isLight ? '#F1F5F9' : '#1B2336';
  const border = isLight
    ? 'rgba(15, 23, 42, 0.14)'
    : isNebula
      ? 'rgba(124, 92, 255, 0.28)'
      : 'rgba(148, 163, 184, 0.18)';
  const text = isLight ? '#0F172A' : '#F1F5F9';
  const subText = isLight ? '#475569' : '#94A3B8';
  const accent = isNebula ? '#36D6B8' : '#2962FF';
  const accentSoft = isNebula ? 'rgba(54, 214, 184, 0.16)' : 'rgba(41, 98, 255, 0.16)';

  const dropdownTheme = {
    inputBg,
    dropdownBg,
    hoverBg,
    border,
    text,
    subText,
    accent,
    accentSoft,
  };

  const lookbackDropdownValue = LOOKBACK_OPTIONS.some((o) => o.weeks === settings.lookbackWeeks)
    ? String(settings.lookbackWeeks)
    : 'custom';

  const effectiveHighPrice =
    settings.coordinateMode === 'custom' && settings.customHighPrice !== null
      ? settings.customHighPrice
      : (levels?.highPrice ?? 0);
  const effectiveLowPrice =
    settings.coordinateMode === 'custom' && settings.customLowPrice !== null
      ? settings.customLowPrice
      : (levels?.lowPrice ?? 0);
  const effectiveHighTimeSec =
    settings.coordinateMode === 'custom' && settings.customHighTimeSec !== null
      ? settings.customHighTimeSec
      : (levels?.highTimeSec ?? 0);
  const effectiveLowTimeSec =
    settings.coordinateMode === 'custom' && settings.customLowTimeSec !== null
      ? settings.customLowTimeSec
      : (levels?.lowTimeSec ?? 0);

  const highBarIndex = findNearestCandleBarIndex(candles, effectiveHighTimeSec);
  const lowBarIndex = findNearestCandleBarIndex(candles, effectiveLowTimeSec);

  const updateLine = (
    key: 'highLine' | 'lowLine' | 'midLine',
    patch: Partial<FiftyTwoWeekLineConfig>,
  ) => {
    onUpdate({
      [key]: {
        ...settings[key],
        ...patch,
      },
    });
  };

  const updateCustomCoord = (patch: {
    customHighPrice?: number | null;
    customHighTimeSec?: number | null;
    customLowPrice?: number | null;
    customLowTimeSec?: number | null;
  }) => {
    onUpdate({
      coordinateMode: 'custom',
      customHighPrice:
        patch.customHighPrice !== undefined
          ? patch.customHighPrice
          : (settings.customHighPrice ?? levels?.autoHighPrice ?? null),
      customHighTimeSec:
        patch.customHighTimeSec !== undefined
          ? patch.customHighTimeSec
          : (settings.customHighTimeSec ?? levels?.autoHighTimeSec ?? null),
      customLowPrice:
        patch.customLowPrice !== undefined
          ? patch.customLowPrice
          : (settings.customLowPrice ?? levels?.autoLowPrice ?? null),
      customLowTimeSec:
        patch.customLowTimeSec !== undefined
          ? patch.customLowTimeSec
          : (settings.customLowTimeSec ?? levels?.autoLowTimeSec ?? null),
    });
  };

  const applyVisibilityPreset = (preset: VisibilityPresetId) => {
    if (preset === 'custom') return;
    const base = createDefaultFiftyTwoWeekVisibility();
    if (preset === 'all') {
      onUpdate({ visibility: base });
      return;
    }
    if (preset === 'intraday') {
      onUpdate({
        visibility: {
          seconds: { enabled: true, min: 1, max: 59 },
          minutes: { enabled: true, min: 1, max: 59 },
          hours: { enabled: true, min: 1, max: 4 },
          days: { enabled: false, min: 1, max: 366 },
          weeks: { enabled: false, min: 1, max: 52 },
          months: { enabled: false, min: 1, max: 12 },
        },
      });
      return;
    }
    if (preset === 'swing') {
      onUpdate({
        visibility: {
          seconds: { enabled: false, min: 1, max: 59 },
          minutes: { enabled: false, min: 1, max: 59 },
          hours: { enabled: true, min: 1, max: 24 },
          days: { enabled: true, min: 1, max: 366 },
          weeks: { enabled: true, min: 1, max: 52 },
          months: { enabled: false, min: 1, max: 12 },
        },
      });
      return;
    }
    onUpdate({
      visibility: {
        seconds: { enabled: false, min: 1, max: 59 },
        minutes: { enabled: false, min: 1, max: 59 },
        hours: { enabled: false, min: 1, max: 24 },
        days: { enabled: true, min: 1, max: 366 },
        weeks: { enabled: true, min: 1, max: 52 },
        months: { enabled: true, min: 1, max: 12 },
      },
    });
  };

  const updateVisibilityBand = (
    bandKey: keyof FiftyTwoWeekTimeframeVisibility,
    patch: Partial<{ enabled: boolean; min: number; max: number }>,
    minLimit: number,
    maxLimit: number,
  ) => {
    const current = settings.visibility[bandKey];
    const merged = { ...current, ...patch };
    const clampedMin = Math.max(minLimit, Math.min(maxLimit, Math.round(merged.min)));
    const clampedMax = Math.max(clampedMin, Math.min(maxLimit, Math.round(merged.max)));
    onUpdate({
      visibility: {
        ...settings.visibility,
        [bandKey]: {
          enabled: merged.enabled,
          min: clampedMin,
          max: clampedMax,
        },
      },
    });
  };

  const lineCards: Array<{
    key: 'highLine' | 'lowLine' | 'midLine';
    title: string;
    subtitle: string;
  }> = [
    { key: 'highLine', title: '52W High Line', subtitle: 'Upper resistance / yearly high level' },
    { key: 'lowLine', title: '52W Low Line', subtitle: 'Lower support / yearly low level' },
    { key: 'midLine', title: '52W Midpoint (50%)', subtitle: 'Equilibrium midpoint between High & Low' },
  ];

  const inputStyle: React.CSSProperties = {
    background: inputBg,
    color: text,
    border: `1px solid ${border}`,
    borderRadius: 6,
    padding: '5px 8px',
    height: 30,
    fontSize: 12,
    outline: 'none',
    fontVariantNumeric: 'tabular-nums',
  };

  return (
    <div
      data-testid="fifty-two-week-settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label="52-Week High/Low Settings"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10015,
        backgroundColor: 'rgba(2, 6, 18, 0.22)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        ref={cardRef}
        data-testid="fifty-two-week-settings-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 476,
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
          fontSize: 12.5,
          ...dragStyle,
        }}
      >
        {/* Draggable Header Bar */}
        <div
          data-testid="fifty-two-week-settings-header"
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
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: '50%',
                background: `linear-gradient(135deg, ${settings.highLine.color} 50%, ${settings.lowLine.color} 50%)`,
                flexShrink: 0,
              }}
            />
            <span style={{ fontWeight: 700, fontSize: 13.5 }}>
              {settings.lookbackWeeks}-Week High / Low Settings
            </span>
          </div>
          <button
            type="button"
            aria-label="Close 52-Week High/Low Settings"
            data-testid="fifty-two-week-settings-close"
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

        {/* TradingView-style 4 Tabs */}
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
                data-testid={`fifty-two-week-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  borderBottom: active ? `2px solid ${accent}` : '2px solid transparent',
                  color: active ? text : subText,
                  fontWeight: active ? 700 : 500,
                  fontSize: 12,
                  padding: '9px 12px',
                  cursor: 'pointer',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Scrollable Tab Content */}
        <div style={{ padding: 14, overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* TAB 1: INPUTS */}
          {activeTab === 'inputs' && (
            <div data-testid="fifty-two-week-panel-inputs" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 600 }}>Lookback Period</span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <SettingsDropdown
                      value={lookbackDropdownValue}
                      options={LOOKBACK_OPTIONS}
                      testId="fifty-two-week-lookback-dropdown"
                      width={148}
                      theme={dropdownTheme}
                      onChange={(val) => {
                        const preset = LOOKBACK_OPTIONS.find((o) => o.value === val);
                        if (preset?.weeks) {
                          onUpdate({ lookbackWeeks: preset.weeks });
                        }
                      }}
                    />
                    <input
                      type="number"
                      min={1}
                      max={260}
                      title="Custom lookback weeks"
                      data-testid="fifty-two-week-lookback-input"
                      value={settings.lookbackWeeks}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v) && v >= 1) {
                          onUpdate({ lookbackWeeks: Math.max(1, Math.min(260, Math.round(v))) });
                        }
                      }}
                      style={{ ...inputStyle, width: 58, textAlign: 'center' }}
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 600 }}>Price Source</span>
                  <SettingsDropdown
                    value={settings.source}
                    options={SOURCE_OPTIONS}
                    testId="fifty-two-week-source-dropdown"
                    width={212}
                    theme={dropdownTheme}
                    onChange={(source) => onUpdate({ source })}
                  />
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 600 }}>Line Span</span>
                  <SettingsDropdown
                    value={settings.extendMode}
                    options={EXTEND_OPTIONS}
                    testId="fifty-two-week-extend-dropdown"
                    width={212}
                    theme={dropdownTheme}
                    onChange={(extendMode) => onUpdate({ extendMode })}
                  />
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 600 }}>Label Side</span>
                  <SettingsDropdown
                    value={settings.labelPosition}
                    options={LABEL_POSITION_OPTIONS}
                    testId="fifty-two-week-label-pos-dropdown"
                    width={212}
                    theme={dropdownTheme}
                    onChange={(labelPosition) => onUpdate({ labelPosition })}
                  />
                </div>
              </div>

              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontWeight: 600, fontSize: 11.5, color: subText, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Labels &amp; Shaded Zone
                </div>
                {(
                  [
                    { key: 'showLabels', label: 'Show Level Labels on Chart' },
                    { key: 'showPriceInLabel', label: 'Show Exact Price in Label' },
                    { key: 'showDistancePct', label: 'Show % Distance from Current Price' },
                    { key: 'showDateInLabel', label: 'Show Date Formed in Label' },
                    { key: 'showShadedZone', label: 'Shade 52W High–Low Range Band' },
                  ] as const
                ).map((row) => (
                  <label
                    key={row.key}
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}
                  >
                    <span>{row.label}</span>
                    <input
                      type="checkbox"
                      data-testid={`fifty-two-week-toggle-${row.key}`}
                      checked={Boolean(settings[row.key])}
                      onChange={(e) => onUpdate({ [row.key]: e.target.checked })}
                    />
                  </label>
                ))}
                {settings.showShadedZone && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingTop: 4 }}>
                    <span style={{ color: subText }}>Zone Opacity ({Math.round(settings.shadedZoneOpacity * 100)}%)</span>
                    <input
                      type="range"
                      min={0.02}
                      max={0.28}
                      step={0.01}
                      data-testid="fifty-two-week-zone-opacity"
                      value={settings.shadedZoneOpacity}
                      onChange={(e) => onUpdate({ shadedZoneOpacity: Number(e.target.value) })}
                      style={{ width: 150 }}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: STYLE (LINE CUSTOMIZATION WITH DROPDOWNS) */}
          {activeTab === 'style' && (
            <div data-testid="fifty-two-week-panel-style" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {lineCards.map((card) => {
                const cfg = settings[card.key];
                const widthOptions: DropdownOption<string>[] = LINE_WIDTHS.map((w) => ({
                  value: String(w),
                  label: `${w}px`,
                  renderPreview: () => (
                    <span
                      style={{
                        display: 'inline-block',
                        width: 18,
                        height: w,
                        borderRadius: 2,
                        backgroundColor: cfg.color,
                      }}
                    />
                  ),
                }));
                const styleOptions: DropdownOption<FiftyTwoWeekLineStyle>[] = LINE_STYLES.map((st) => ({
                  value: st.id,
                  label: st.label,
                  renderPreview: () => (
                    <svg width="22" height="6" viewBox="0 0 22 6" aria-hidden="true">
                      <line
                        x1="1"
                        y1="3"
                        x2="21"
                        y2="3"
                        stroke={cfg.color}
                        strokeWidth={Math.min(3, cfg.lineWidth)}
                        strokeDasharray={st.dash || undefined}
                      />
                    </svg>
                  ),
                }));

                return (
                  <div
                    key={card.key}
                    data-testid={`fifty-two-week-style-${card.key}`}
                    style={{
                      background: panelBg,
                      border: `1px solid ${border}`,
                      borderRadius: 8,
                      padding: 11,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 9,
                      opacity: cfg.enabled ? 1 : 0.65,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', minWidth: 0 }}>
                        <input
                          type="checkbox"
                          data-testid={`fifty-two-week-${card.key}-enabled`}
                          checked={cfg.enabled}
                          onChange={(e) => updateLine(card.key, { enabled: e.target.checked })}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700 }}>{card.title}</div>
                          <div style={{ fontSize: 11, color: subText }}>{card.subtitle}</div>
                        </div>
                      </label>
                      <TradingViewColorPicker
                        color={cfg.color}
                        opacity={cfg.opacity}
                        showOpacity={true}
                        disabled={!cfg.enabled}
                        testId={`fifty-two-week-${card.key}-color`}
                        ariaLabel={`${card.title} color`}
                        onApply={(color, opacity) => updateLine(card.key, { color, opacity })}
                      />
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span style={{ fontSize: 11, color: subText }}>Thickness</span>
                        <SettingsDropdown
                          value={String(cfg.lineWidth)}
                          options={widthOptions}
                          disabled={!cfg.enabled}
                          testId={`fifty-two-week-${card.key}-width-dropdown`}
                          width="100%"
                          align="left"
                          theme={dropdownTheme}
                          onChange={(val) => updateLine(card.key, { lineWidth: Number(val) })}
                        />
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span style={{ fontSize: 11, color: subText }}>Line Style</span>
                        <SettingsDropdown
                          value={cfg.lineStyle}
                          options={styleOptions}
                          disabled={!cfg.enabled}
                          testId={`fifty-two-week-${card.key}-style-dropdown`}
                          width="100%"
                          align="right"
                          theme={dropdownTheme}
                          onChange={(lineStyle) => updateLine(card.key, { lineStyle })}
                        />
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 11.5, color: subText }}>Label Text</span>
                      <input
                        type="text"
                        maxLength={32}
                        disabled={!cfg.enabled}
                        data-testid={`fifty-two-week-${card.key}-label`}
                        value={cfg.labelText}
                        onChange={(e) => updateLine(card.key, { labelText: e.target.value })}
                        style={{ ...inputStyle, width: 196 }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* TAB 3: COORDINATES */}
          {activeTab === 'coordinates' && (
            <div data-testid="fifty-two-week-panel-coordinates" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 10 }}>
                <div>
                  <div style={{ fontWeight: 700 }}>Coordinate Mode</div>
                  <div style={{ fontSize: 11, color: subText }}>
                    Auto tracks live {settings.lookbackWeeks}W High/Low; Custom pins exact coordinates
                  </div>
                </div>
                <SettingsDropdown
                  value={settings.coordinateMode}
                  options={COORD_MODE_OPTIONS}
                  testId="fifty-two-week-coord-mode-dropdown"
                  width={166}
                  theme={dropdownTheme}
                  onChange={(mode) => {
                    if (mode === 'auto') {
                      onUpdate({
                        coordinateMode: 'auto',
                        customHighPrice: null,
                        customHighTimeSec: null,
                        customLowPrice: null,
                        customLowTimeSec: null,
                      });
                    } else {
                      updateCustomCoord({});
                    }
                  }}
                />
              </div>

              {/* 52W High Coordinates */}
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontWeight: 700, color: settings.highLine.color }}>52W High Coordinate</span>
                  {levels && (
                    <span style={{ fontSize: 11, color: subText }}>
                      Auto: {levels.autoHighPrice.toFixed(effectivePrecision)} · {formatShortLevelDate(levels.autoHighTimeSec)}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Price (Y)</span>
                  <input
                    type="number"
                    step="any"
                    data-testid="fifty-two-week-coord-high-price"
                    value={effectiveHighPrice > 0 ? Number(effectiveHighPrice.toFixed(Math.min(6, Math.max(2, effectivePrecision)))) : ''}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val > 0) {
                        updateCustomCoord({ customHighPrice: val });
                      }
                    }}
                    style={{ ...inputStyle, width: 196 }}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Date / Time (X · UTC)</span>
                  <input
                    type="datetime-local"
                    data-testid="fifty-two-week-coord-high-time"
                    value={formatDatetimeLocalInput(effectiveHighTimeSec || null)}
                    onChange={(e) => {
                      const ts = parseDatetimeLocalInput(e.target.value);
                      if (ts !== null) {
                        updateCustomCoord({ customHighTimeSec: ts });
                      }
                    }}
                    style={{ ...inputStyle, width: 196 }}
                  />
                </div>
                {candles.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ color: subText }}>Bar Index (X)</span>
                    <input
                      type="number"
                      step={1}
                      min={0}
                      max={Math.max(0, candles.length - 1)}
                      data-testid="fifty-two-week-coord-high-bar"
                      value={highBarIndex}
                      onChange={(e) => {
                        const idx = Math.max(0, Math.min(candles.length - 1, Math.round(Number(e.target.value))));
                        const target = candles[idx];
                        if (target) {
                          updateCustomCoord({ customHighTimeSec: Math.floor(target.openTimeMs / 1000) });
                        }
                      }}
                      style={{ ...inputStyle, width: 110, textAlign: 'center' }}
                    />
                  </div>
                )}
              </div>

              {/* 52W Low Coordinates */}
              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontWeight: 700, color: settings.lowLine.color }}>52W Low Coordinate</span>
                  {levels && (
                    <span style={{ fontSize: 11, color: subText }}>
                      Auto: {levels.autoLowPrice.toFixed(effectivePrecision)} · {formatShortLevelDate(levels.autoLowTimeSec)}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Price (Y)</span>
                  <input
                    type="number"
                    step="any"
                    data-testid="fifty-two-week-coord-low-price"
                    value={effectiveLowPrice > 0 ? Number(effectiveLowPrice.toFixed(Math.min(6, Math.max(2, effectivePrecision)))) : ''}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val > 0) {
                        updateCustomCoord({ customLowPrice: val });
                      }
                    }}
                    style={{ ...inputStyle, width: 196 }}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Date / Time (X · UTC)</span>
                  <input
                    type="datetime-local"
                    data-testid="fifty-two-week-coord-low-time"
                    value={formatDatetimeLocalInput(effectiveLowTimeSec || null)}
                    onChange={(e) => {
                      const ts = parseDatetimeLocalInput(e.target.value);
                      if (ts !== null) {
                        updateCustomCoord({ customLowTimeSec: ts });
                      }
                    }}
                    style={{ ...inputStyle, width: 196 }}
                  />
                </div>
                {candles.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ color: subText }}>Bar Index (X)</span>
                    <input
                      type="number"
                      step={1}
                      min={0}
                      max={Math.max(0, candles.length - 1)}
                      data-testid="fifty-two-week-coord-low-bar"
                      value={lowBarIndex}
                      onChange={(e) => {
                        const idx = Math.max(0, Math.min(candles.length - 1, Math.round(Number(e.target.value))));
                        const target = candles[idx];
                        if (target) {
                          updateCustomCoord({ customLowTimeSec: Math.floor(target.openTimeMs / 1000) });
                        }
                      }}
                      style={{ ...inputStyle, width: 110, textAlign: 'center' }}
                    />
                  </div>
                )}
              </div>

              {settings.coordinateMode === 'custom' && (
                <button
                  type="button"
                  data-testid="fifty-two-week-snap-auto-btn"
                  onClick={() =>
                    onUpdate({
                      coordinateMode: 'auto',
                      customHighPrice: null,
                      customHighTimeSec: null,
                      customLowPrice: null,
                      customLowTimeSec: null,
                    })
                  }
                  style={{
                    padding: '7px 12px',
                    borderRadius: 7,
                    border: `1px solid ${accent}`,
                    background: accentSoft,
                    color: text,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Snap Back to Auto {settings.lookbackWeeks}W High / Low
                </button>
              )}
            </div>
          )}

          {/* TAB 4: VISIBILITY (TIMEFRAME RULES) */}
          {activeTab === 'visibility' && (
            <div data-testid="fifty-two-week-panel-visibility" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div
                data-testid="fifty-two-week-tf-status-banner"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 11px',
                  borderRadius: 8,
                  background: isCurrentlyVisibleOnTf
                    ? 'rgba(16, 185, 129, 0.12)'
                    : 'rgba(245, 158, 11, 0.14)',
                  border: `1px solid ${
                    isCurrentlyVisibleOnTf
                      ? 'rgba(16, 185, 129, 0.35)'
                      : 'rgba(245, 158, 11, 0.4)'
                  }`,
                  fontSize: 12,
                  fontWeight: 600,
                  color: isCurrentlyVisibleOnTf ? '#10B981' : '#F59E0B',
                }}
              >
                <span>
                  {isCurrentlyVisibleOnTf
                    ? `Visible on current ${activeTimeframe} timeframe`
                    : `Hidden on current ${activeTimeframe} timeframe`}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: '9px 11px' }}>
                <span style={{ fontWeight: 600 }}>Timeframe Preset</span>
                <SettingsDropdown
                  value={activeVisibilityPreset}
                  options={VISIBILITY_PRESET_OPTIONS}
                  testId="fifty-two-week-vis-preset-dropdown"
                  width={196}
                  theme={dropdownTheme}
                  onChange={applyVisibilityPreset}
                />
              </div>

              <div style={{ background: panelBg, border: `1px solid ${border}`, borderRadius: 8, padding: 11, display: 'flex', flexDirection: 'column', gap: 9 }}>
                {FIFTY_TWO_WEEK_VISIBILITY_BANDS.map((band) => {
                  const st = settings.visibility[band.key];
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
                      <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer', fontWeight: 500 }}>
                        <input
                          type="checkbox"
                          data-testid={`fifty-two-week-vis-enable-${band.key}`}
                          checked={st.enabled}
                          onChange={(e) =>
                            updateVisibilityBand(band.key, { enabled: e.target.checked }, band.min, band.max)
                          }
                        />
                        <span>{band.label}</span>
                      </label>
                      <input
                        type="number"
                        min={band.min}
                        max={st.max}
                        disabled={!st.enabled}
                        data-testid={`fifty-two-week-vis-min-${band.key}`}
                        value={st.min}
                        onChange={(e) =>
                          updateVisibilityBand(band.key, { min: Number(e.target.value) }, band.min, band.max)
                        }
                        style={{ ...inputStyle, width: 54, textAlign: 'center', padding: '4px 4px' }}
                      />
                      <input
                        type="range"
                        min={band.min}
                        max={band.max}
                        disabled={!st.enabled}
                        data-testid={`fifty-two-week-vis-slider-${band.key}`}
                        value={st.max}
                        onChange={(e) =>
                          updateVisibilityBand(band.key, { max: Number(e.target.value) }, band.min, band.max)
                        }
                      />
                      <input
                        type="number"
                        min={st.min}
                        max={band.max}
                        disabled={!st.enabled}
                        data-testid={`fifty-two-week-vis-max-${band.key}`}
                        value={st.max}
                        onChange={(e) =>
                          updateVisibilityBand(band.key, { max: Number(e.target.value) }, band.min, band.max)
                        }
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
            data-testid="fifty-two-week-settings-reset"
            onClick={onReset}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 10px',
              borderRadius: 6,
              border: `1px solid ${border}`,
              background: 'transparent',
              color: subText,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <RotateCcw size={13} />
            <span>Reset Defaults</span>
          </button>
          <button
            type="button"
            data-testid="fifty-two-week-settings-done"
            onClick={onClose}
            style={{
              padding: '6px 16px',
              borderRadius: 6,
              border: 'none',
              background: accent,
              color: '#FFFFFF',
              fontSize: 12,
              fontWeight: 700,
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
