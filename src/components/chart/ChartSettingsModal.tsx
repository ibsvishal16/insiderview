import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Bell,
  Calendar,
  CandlestickChart,
  Check,
  ChevronDown,
  GripHorizontal,
  Info,
  Layers,
  Pencil,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  Volume2,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { DEFAULT_CHART_SETTINGS, sanitizeChartSettings } from '../../chart-engine/chart-settings';
import { playBigTradeChime } from '../../utils/bigTradesAudio';
import { getChartSettingsTimezoneOptions } from '../../utils/timezones';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type {
  BigTradeLabelMode,
  BigTradeShape,
  BigTradeSideFilter,
  BigTradeSizeMode,
  CanvasBackgroundType,
  ChartButtonsVisibility,
  ChartLineStyleId,
  ChartPrecisionSetting,
  ChartSettings,
  ChartTimezoneId,
  ChartType,
  PriceScaleModeId,
  PriceScalePosition,
  RenkoAtrTimeframe,
  RenkoBoxMethod,
  RenkoPriceSource,
  Timeframe,
} from '../../types/market';
import { TradingViewColorPicker } from '../common/TradingViewColorPicker';

type SettingsSectionId =
  | 'symbol'
  | 'renko'
  | 'line-break'
  | 'range-bars'
  | 'volume-bars'
  | 'delta-bars'
  | 'tick-bars'
  | 'reversal-bars'
  | 'point-and-figure'
  | 'kagi'
  | 'big-trades'
  | 'status-line'
  | 'scales'
  | 'canvas'
  | 'trading'
  | 'alerts'
  | 'events';

interface NavSectionMeta {
  id: SettingsSectionId;
  label: string;
  testId: string;
  icon: React.ReactNode;
}

const NAV_SECTIONS: ReadonlyArray<NavSectionMeta> = [
  { id: 'symbol', label: 'Symbol', testId: 'settings-nav-symbol', icon: <CandlestickChart size={15} /> },
  { id: 'renko', label: 'Renko', testId: 'settings-nav-renko', icon: <SlidersHorizontal size={15} /> },
  { id: 'line-break', label: 'Line Break', testId: 'settings-nav-line-break', icon: <SlidersHorizontal size={15} /> },
  { id: 'range-bars', label: 'Range Bars', testId: 'settings-nav-range-bars', icon: <SlidersHorizontal size={15} /> },
  { id: 'volume-bars', label: 'Volume Bars', testId: 'settings-nav-volume-bars', icon: <SlidersHorizontal size={15} /> },
  { id: 'delta-bars', label: 'Delta Bars', testId: 'settings-nav-delta-bars', icon: <SlidersHorizontal size={15} /> },
  { id: 'tick-bars', label: 'Tick Bars', testId: 'settings-nav-tick-bars', icon: <SlidersHorizontal size={15} /> },
  { id: 'reversal-bars', label: 'Reversal Bars', testId: 'settings-nav-reversal-bars', icon: <SlidersHorizontal size={15} /> },
  { id: 'point-and-figure', label: 'Point & Figure', testId: 'settings-nav-point-and-figure', icon: <SlidersHorizontal size={15} /> },
  { id: 'kagi', label: 'Kagi', testId: 'settings-nav-kagi', icon: <SlidersHorizontal size={15} /> },
  { id: 'big-trades', label: 'Big Trades', testId: 'settings-nav-big-trades', icon: <Zap size={15} /> },
  { id: 'status-line', label: 'Status line', testId: 'settings-nav-status-line', icon: <Activity size={15} /> },
  { id: 'scales', label: 'Scales and lines', testId: 'settings-nav-scales', icon: <SlidersHorizontal size={15} /> },
  { id: 'canvas', label: 'Canvas', testId: 'settings-nav-canvas', icon: <Layers size={15} /> },
  { id: 'trading', label: 'Trading', testId: 'settings-nav-trading', icon: <TrendingUp size={15} /> },
  { id: 'alerts', label: 'Alerts', testId: 'settings-nav-alerts', icon: <Bell size={15} /> },
  { id: 'events', label: 'Events', testId: 'settings-nav-events', icon: <Calendar size={15} /> },
];

const PRECISION_OPTIONS: ReadonlyArray<{ value: ChartPrecisionSetting; label: string }> = [
  { value: 'default', label: 'Default' },
  { value: '0', label: '1/1 (0 decimals)' },
  { value: '1', label: '1/10 (1 decimal)' },
  { value: '2', label: '1/100 (2 decimals)' },
  { value: '3', label: '1/1000 (3 decimals)' },
  { value: '4', label: '1/10000 (4 decimals)' },
  { value: '5', label: '1/100000 (5 decimals)' },
  { value: '6', label: '1/1000000 (6 decimals)' },
  { value: '8', label: '1/100000000 (8 decimals)' },
];

const TIMEZONE_OPTIONS: ReadonlyArray<{ value: ChartTimezoneId; label: string }> =
  getChartSettingsTimezoneOptions();

const LINE_STYLE_OPTIONS: ReadonlyArray<{ value: ChartLineStyleId; label: string }> = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
];

const TIMEFRAMES: ReadonlyArray<Timeframe> = [
  '1s',
  '5s',
  '15s',
  '30s',
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '6h',
  '12h',
  '1D',
  '1W',
  '1M',
];
const CHART_TYPES: ReadonlyArray<{ id: ChartType; label: string }> = [
  { id: 'candlestick', label: 'Candlestick' },
  { id: 'hollow-candles', label: 'Hollow Candles' },
  { id: 'bar', label: 'Bar' },
  { id: 'line', label: 'Line' },
  { id: 'area', label: 'Area' },
  { id: 'baseline', label: 'Baseline' },
  { id: 'volume-candles', label: 'Volume Candles' },
  { id: 'heikin-ashi', label: 'Heikin Ashi' },
  { id: 'renko', label: 'Renko' },
  { id: 'line-break', label: 'Line Break' },
  { id: 'range-bars', label: 'Range Bars' },
  { id: 'volume-bars', label: 'Volume Bars' },
  { id: 'delta-bars', label: 'Delta Bars' },
  { id: 'tick-bars', label: 'Tick Bars' },
  { id: 'reversal-bars', label: 'Reversal Bars' },
  { id: 'point-and-figure', label: 'Point & Figure' },
  { id: 'kagi', label: 'Kagi' },
  { id: 'footprint', label: 'Footprint' },
];

const SECTION_DEFAULT_KEYS: Record<SettingsSectionId, ReadonlyArray<keyof ChartSettings>> = {
  symbol: [
    'colorBarsBasedOnPreviousClose',
    'candleBodyVisible',
    'candleBorderVisible',
    'candleWickVisible',
    'bullishColor',
    'bearishColor',
    'bullishColorOpacity',
    'bearishColorOpacity',
    'bullishBorderColor',
    'bearishBorderColor',
    'bullishWickColor',
    'bearishWickColor',
    'lineColor',
    'lineWidth',
    'areaLineColor',
    'areaTopColor',
    'areaBottomColor',
    'baselineBasePrice',
    'baselineTopLineColor',
    'baselineBottomLineColor',
    'barThinBars',
    'barOpenVisible',
    'adjustDataForDividends',
    'precision',
    'timezone',
    'renkoMethod',
    'renkoSource',
    'renkoWicks',
    'renkoBoxSize',
    'renkoAtrPeriod',
    'renkoAtrMultiplier',
    'renkoAtrTimeframe',
    'renkoBullishColor',
    'renkoBearishColor',
    'renkoLockedAtrBoxes',
    'renkoLockedAnchors',
  ],
  renko: [
    'renkoMethod',
    'renkoSource',
    'renkoWicks',
    'renkoBoxSize',
    'renkoAtrPeriod',
    'renkoAtrMultiplier',
    'renkoAtrTimeframe',
    'renkoBullishColor',
    'renkoBearishColor',
    'renkoLockedAtrBoxes',
    'renkoLockedAnchors',
  ],
  'line-break': ['lineBreakCount', 'bullishColor', 'bearishColor', 'bullishBorderColor', 'bearishBorderColor'],
  'range-bars': [
    'rangeBarMode',
    'rangeBarVariant',
    'rangeBarSize',
    'rangeBarMinVolume',
    'rangeBarReversalMultiplier',
    'rangeBarWickless',
    'orderflowBarFootprintOverlay',
    'bullishColor',
    'bearishColor',
  ],
  'volume-bars': ['volumeBarSize', 'orderflowBarFootprintOverlay', 'bullishColor', 'bearishColor'],
  'delta-bars': ['deltaBarSize', 'orderflowBarFootprintOverlay', 'bullishColor', 'bearishColor'],
  'tick-bars': ['tickBarSize', 'orderflowBarFootprintOverlay', 'bullishColor', 'bearishColor'],
  'reversal-bars': [
    'reversalBarMinMove',
    'reversalBarReversalSize',
    'orderflowBarFootprintOverlay',
    'bullishColor',
    'bearishColor',
  ],
  'point-and-figure': [
    'pnfBoxMethod',
    'pnfBoxSize',
    'pnfReversalBoxes',
    'pnfSource',
    'orderflowBarFootprintOverlay',
    'bullishColor',
    'bearishColor',
  ],
  kagi: [
    'kagiReversalMode',
    'kagiReversalAmount',
    'orderflowBarFootprintOverlay',
    'bullishColor',
    'bearishColor',
  ],
  'big-trades': [
    'showLargeOrderBubbles',
    'bigTradesSideFilter',
    'bigTradesMinQty',
    'bigTradesMaxQty',
    'bigTradesMinNotional',
    'bigTradesAggregationMs',
    'bigTradesLookbackDays',
    'bigTradesShape',
    'bigTradesSizeMode',
    'bigTradesLabelMode',
    'bigTradesMinRadius',
    'bigTradesMaxRadius',
    'bigTradesWhaleHighlight',
    'bigTradesBuyColor',
    'bigTradesSellColor',
    'bigTradesOpacity',
    'bigTradesAudioAlert',
  ],
  'status-line': [
    'statusShowSymbol',
    'statusShowExchange',
    'statusShowDescription',
    'statusShowMarketType',
    'statusShowTimeframe',
    'statusShowOhlc',
    'statusShowPriceChange',
    'statusShowPercentChange',
    'statusShowCurrentPrice',
    'statusShowLiveStatus',
    'statusShowVolume',
    'statusShowVolumeUnit',
    'statusShowIndicatorValues',
    'statusShowIndicatorTitles',
    'statusShowIndicatorInputs',
    'statusShowBidAsk',
  ],
  scales: [
    'priceScalePosition',
    'rightPriceScaleVisible',
    'autoScale',
    'lockPriceScale',
    'invertPriceScale',
    'priceScaleMode',
    'logScale',
    'scaleMarginTop',
    'scaleMarginBottom',
    'timeScaleVisible',
    'showDateLabels',
    'showTimeLabels',
    'showSecondsOnAxis',
    'showSessionBreaks',
    'showPeriodSeparators',
    'showMonthVertical',
    'showMonthHorizontal',
    'showWeekVertical',
    'showWeekHorizontal',
    'showDayVertical',
    'showDayHorizontal',
    'showDayOpen',
    'showWeekOpen',
    'showMonthOpen',
    'daySeparatorColor',
    'daySeparatorWidth',
    'daySeparatorStyle',
    'weekSeparatorColor',
    'weekSeparatorWidth',
    'weekSeparatorStyle',
    'monthSeparatorColor',
    'monthSeparatorWidth',
    'monthSeparatorStyle',
    'showDayBreak',
    'dayBreakColor',
    'dayBreakWidth',
    'dayBreakStyle',
    'showWeekBreak',
    'weekBreakColor',
    'weekBreakWidth',
    'weekBreakStyle',
    'showMonthBreak',
    'monthBreakColor',
    'monthBreakWidth',
    'monthBreakStyle',
    'timezone',
    'showGrid',
    'showHorizontalGrid',
    'showVerticalGrid',
    'gridColor',
    'gridOpacity',
    'gridLineStyle',
    'showCurrentPriceLine',
    'showPreviousCloseLine',
    'showHighLowPriceLabels',
    'showCrosshair',
    'crosshairLabelsVisible',
    'crosshairColor',
    'crosshairLineStyle',
  ],
  canvas: [
    'backgroundType',
    'backgroundColor',
    'backgroundGradientTopColor',
    'backgroundGradientBottomColor',
    'showGrid',
    'showHorizontalGrid',
    'showVerticalGrid',
    'gridColor',
    'gridOpacity',
    'gridLineStyle',
    'showCrosshair',
    'crosshairColor',
    'crosshairLineStyle',
    'watermarkVisible',
    'watermarkText',
    'watermarkColor',
    'watermarkOpacity',
    'scaleTextColor',
    'scaleTextSize',
    'scaleLineColor',
    'scaleLineVisible',
    'navButtonsVisibility',
  ],
  trading: [
    'tradingShowBuySellButtons',
    'tradingShowOpenPositions',
    'tradingShowPendingOrders',
    'tradingShowExecutedTrades',
    'tradingShowOrderLines',
    'tradingShowPositionLines',
    'tradingShowStopLossLines',
    'tradingShowTakeProfitLines',
    'tradingShowAvgEntryPrice',
    'tradingShowPositionQty',
    'tradingShowUnrealizedPnl',
    'tradingShowOrderLabels',
    'tradingShowExecutionMarkers',
  ],
  alerts: [
    'alertsShowMarkers',
    'alertsShowLabels',
    'alertsShowPriceLines',
    'alertsShowTriggerMarkers',
    'alertsShowActive',
    'alertsShowExpired',
    'alertsMarkerColor',
    'alertsLineStyle',
    'alertsNotificationsVisible',
  ],
  events: [
    'eventsShowEconomic',
    'eventsShowEarnings',
    'eventsShowDividends',
    'eventsShowSplits',
    'eventsShowOther',
    'eventsMarkersVisible',
    'eventsLabelsVisible',
    'eventsColor',
  ],
};

interface ToggleRowProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  testId?: string;
  disabled?: boolean;
  hint?: string;
  children?: React.ReactNode;
}

const SettingToggleRow: React.FC<ToggleRowProps> = ({
  label,
  checked,
  onChange,
  testId,
  disabled = false,
  hint,
  children,
}) => (
  <div className={`tv-setting-row ${disabled ? 'disabled' : ''}`}>
    <label className="tv-setting-check-label">
      <input
        type="checkbox"
        data-testid={testId}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        {label}
        {hint && <span className="tv-setting-subhint">({hint})</span>}
      </span>
    </label>
    {children && <div className="tv-setting-controls">{children}</div>}
  </div>
);

interface SelectRowProps {
  label: string;
  value: string | number;
  onChange: (value: string) => void;
  testId?: string;
  disabled?: boolean;
  options: ReadonlyArray<{ value: string | number; label: string }>;
}

const SettingSelectRow: React.FC<SelectRowProps> = ({
  label,
  value,
  onChange,
  testId,
  disabled = false,
  options,
}) => (
  <div className={`tv-setting-row ${disabled ? 'disabled' : ''}`}>
    <span>{label}</span>
    <div className="tv-setting-controls">
      <select
        className="tv-setting-select"
        data-testid={testId}
        value={String(value)}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((opt) => (
          <option key={String(opt.value)} value={String(opt.value)}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  </div>
);

interface RenkoNumericInputProps {
  value: number;
  testId: string;
  ariaLabel: string;
  allowDecimal?: boolean;
  min: number;
  max?: number;
  onCommit: (next: number) => void;
}

/**
 * Manual-entry numeric input without browser spinner arrows.
 * Allows intermediate typing states (empty string, trailing decimal) and commits valid values.
 */
const RenkoNumericInput: React.FC<RenkoNumericInputProps> = ({
  value,
  testId,
  ariaLabel,
  allowDecimal = false,
  min,
  max,
  onCommit,
}) => {
  const [draft, setDraft] = useState(String(value));
  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => {
    if (!isFocused) {
      setDraft(String(value));
    }
  }, [value, isFocused]);

  const parseValid = (raw: string): number | null => {
    if (raw === '' || raw.endsWith('.')) return null;
    const num = Number(raw);
    if (!Number.isFinite(num) || num < min) return null;
    if (max !== undefined && num > max) return null;
    return allowDecimal ? num : Math.round(num);
  };

  return (
    <input
      type="text"
      inputMode={allowDecimal ? 'decimal' : 'numeric'}
      aria-label={ariaLabel}
      className="tv-setting-input narrow"
      data-testid={testId}
      value={draft}
      onFocus={() => setIsFocused(true)}
      onChange={(e) => {
        const raw = e.target.value;
        const pattern = allowDecimal ? /^\d*\.?\d*$/ : /^\d*$/;
        if (!pattern.test(raw)) return;
        setDraft(raw);
        const valid = parseValid(raw);
        if (valid !== null) {
          onCommit(valid);
        }
      }}
      onBlur={() => {
        setIsFocused(false);
        const valid = parseValid(draft);
        if (valid !== null) {
          onCommit(valid);
          setDraft(String(valid));
        } else {
          setDraft(String(value));
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        }
      }}
    />
  );
};

interface LineWidthStepperProps {
  value: number;
  disabled?: boolean;
  min?: number;
  max?: number;
  testIdPrefix: string;
  ariaLabel: string;
  onChange: (nextVal: number) => void;
}

const LineWidthStepper: React.FC<LineWidthStepperProps> = ({
  value,
  disabled = false,
  min = 1,
  max = 8,
  testIdPrefix,
  ariaLabel,
  onChange,
}) => {
  return (
    <div
      className={`tv-width-stepper ${disabled ? 'disabled' : ''}`}
      data-testid={testIdPrefix}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
    >
      <button
        type="button"
        className="tv-stepper-btn"
        data-testid={`${testIdPrefix}-decrease`}
        title={`Decrease ${ariaLabel}`}
        aria-label={`Decrease ${ariaLabel}`}
        disabled={disabled || value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
        style={{
          width: 24,
          height: 24,
          padding: 0,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--color-bg-secondary, #1e222d)',
          border: '1px solid var(--color-border, #363c4e)',
          borderRadius: 4,
          color: 'var(--color-text-primary, #d1d4dc)',
          cursor: disabled || value <= min ? 'not-allowed' : 'pointer',
          opacity: disabled || value <= min ? 0.4 : 1,
          fontSize: 13,
          fontWeight: 'bold',
          userSelect: 'none',
        }}
      >
        -
      </button>
      <span
        data-testid={`${testIdPrefix}-value`}
        style={{
          minWidth: 32,
          textAlign: 'center',
          fontSize: 12,
          fontWeight: 600,
          fontFamily: 'var(--font-ui)',
          color: disabled ? 'var(--color-text-muted, #787b86)' : 'var(--color-text-primary, #d1d4dc)',
          userSelect: 'none',
        }}
      >
        {value}px
      </span>
      <button
        type="button"
        className="tv-stepper-btn"
        data-testid={`${testIdPrefix}-increase`}
        title={`Increase ${ariaLabel}`}
        aria-label={`Increase ${ariaLabel}`}
        disabled={disabled || value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
        style={{
          width: 24,
          height: 24,
          padding: 0,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--color-bg-secondary, #1e222d)',
          border: '1px solid var(--color-border, #363c4e)',
          borderRadius: 4,
          color: 'var(--color-text-primary, #d1d4dc)',
          cursor: disabled || value >= max ? 'not-allowed' : 'pointer',
          opacity: disabled || value >= max ? 0.4 : 1,
          fontSize: 13,
          fontWeight: 'bold',
          userSelect: 'none',
        }}
      >
        +
      </button>
    </div>
  );
};

export const ChartSettingsModal: React.FC = () => {
  const isSettingsModalOpen = useAppStore((s) => s.isSettingsModalOpen);
  const settingsModalSection = useAppStore((s) => s.settingsModalSection);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const resetChartSettings = useAppStore((s) => s.resetChartSettings);

  const chartTemplates = useAppStore((s) => s.chartTemplates);
  const saveChartTemplate = useAppStore((s) => s.saveChartTemplate);
  const applyChartTemplate = useAppStore((s) => s.applyChartTemplate);
  const renameChartTemplate = useAppStore((s) => s.renameChartTemplate);
  const deleteChartTemplate = useAppStore((s) => s.deleteChartTemplate);

  const instruments = useAppStore((s) => s.instruments);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const activeChartType = useAppStore((s) => s.activeChartType);
  const setActiveChartType = useAppStore((s) => s.setActiveChartType);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const setActiveTimeframe = useAppStore((s) => s.setActiveTimeframe);
  const paperAccount = useAppStore((s) => s.paperAccount);
  const setPaperBottomPanelOpen = useAppStore((s) => s.setPaperBottomPanelOpen);

  const [activeSection, setActiveSection] = useState<SettingsSectionId>('symbol');
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{ mouseX: number; mouseY: number; origX: number; origY: number } | null>(null);
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [pendingOverwriteConfirm, setPendingOverwriteConfirm] = useState<
    | { kind: 'apply'; id: string; name: string }
    | { kind: 'defaults' }
    | null
  >(null);

  const snapshotOnOpenRef = useRef<ChartSettings | null>(null);
  const prevOpenRef = useRef(false);
  const templateWrapRef = useRef<HTMLDivElement | null>(null);

  const activeInstrument = useMemo(
    () =>
      instruments.find((i) => i.id === selectedInstrumentId) ||
      instruments.find((i) => i.symbol === selectedSymbol) ||
      null,
    [instruments, selectedInstrumentId, selectedSymbol],
  );

  useEffect(() => {
    if (isSettingsModalOpen && !prevOpenRef.current) {
      snapshotOnOpenRef.current = { ...chartSettings };
      setTemplateMenuOpen(false);
      setPendingOverwriteConfirm(null);
      setRenamingId(null);
      setDragOffset({ x: 0, y: 0 });
      const normalizedSection = settingsModalSection === 'orderflow' ? 'big-trades' : settingsModalSection;
      if (
        normalizedSection &&
        NAV_SECTIONS.some((sec) => sec.id === normalizedSection)
      ) {
        setActiveSection(normalizedSection as SettingsSectionId);
      } else if (
        activeChartType === 'renko' ||
        activeChartType === 'line-break' ||
        activeChartType === 'range-bars' ||
        activeChartType === 'volume-bars' ||
        activeChartType === 'delta-bars' ||
        activeChartType === 'tick-bars' ||
        activeChartType === 'reversal-bars' ||
        activeChartType === 'point-and-figure' ||
        activeChartType === 'kagi'
      ) {
        setActiveSection(activeChartType);
      } else {
        setActiveSection('symbol');
      }
    }
    prevOpenRef.current = isSettingsModalOpen;
  }, [isSettingsModalOpen, chartSettings, settingsModalSection, activeChartType]);

  useEffect(() => {
    if (!templateMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (templateWrapRef.current && !templateWrapRef.current.contains(e.target as Node)) {
        setTemplateMenuOpen(false);
        setPendingOverwriteConfirm(null);
        setRenamingId(null);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [templateMenuOpen]);

  useEffect(() => {
    if (!isSettingsModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragStartRef.current) return;
      const dx = e.clientX - dragStartRef.current.mouseX;
      const dy = e.clientY - dragStartRef.current.mouseY;
      setDragOffset({
        x: dragStartRef.current.origX + dx,
        y: dragStartRef.current.origY + dy,
      });
    };
    const onUp = () => {
      if (!dragStartRef.current) return;
      dragStartRef.current = null;
      setIsDragging(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button') || target.closest('input') || target.closest('select')) {
      return;
    }
    e.preventDefault();
    dragStartRef.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      origX: dragOffset.x,
      origY: dragOffset.y,
    };
    setIsDragging(true);
  };

  if (!isSettingsModalOpen) {
    return null;
  }

  const applyAndPersist = (partial: Partial<ChartSettings>) => {
    const merged = sanitizeChartSettings(partial, chartSettings);
    updateChartSettings(merged);
    void backendClient.saveChartSettings(merged);
  };

  const handleCancel = () => {
    const snapshot = snapshotOnOpenRef.current;
    if (snapshot) {
      updateChartSettings(snapshot);
      void backendClient.saveChartSettings(snapshot);
    }
    setTemplateMenuOpen(false);
    setPendingOverwriteConfirm(null);
    setSettingsModalOpen(false);
  };

  const handleOk = () => {
    void backendClient.saveChartSettings(chartSettings);
    setTemplateMenuOpen(false);
    setPendingOverwriteConfirm(null);
    setSettingsModalOpen(false);
  };

  const handleResetSection = (section: SettingsSectionId) => {
    const keys = SECTION_DEFAULT_KEYS[section];
    const patch: Partial<ChartSettings> = {};
    for (const key of keys) {
      (patch as Record<string, unknown>)[key] = DEFAULT_CHART_SETTINGS[key];
    }
    applyAndPersist(patch);
  };

  const handleRestoreDefaultsImmediate = () => {
    resetChartSettings();
    void backendClient.saveChartSettings({ ...DEFAULT_CHART_SETTINGS });
    setPendingOverwriteConfirm(null);
    setTemplateMenuOpen(false);
  };

  const handleSaveTemplate = () => {
    const trimmed = newTemplateName.trim();
    if (!trimmed) return;
    saveChartTemplate(trimmed);
    setNewTemplateName('');
  };

  const providerLabel = activeInstrument
    ? `${activeInstrument.dataProvider} (${activeInstrument.assetCategory})`
    : 'Binance / Exness';

  const activeChartTypeLabel =
    CHART_TYPES.find((t) => t.id === activeChartType)?.label ?? 'Candlestick';
  const currentSectionTitle =
    activeSection === 'symbol'
      ? `Symbol · ${activeChartTypeLabel}`
      : (NAV_SECTIONS.find((s) => s.id === activeSection)?.label ?? 'Settings');

  const renderRenkoControls = () => (
    <>
      <div className="tv-setting-row">
        <span>Brick Colors (Up / Down)</span>
        <div className="tv-setting-controls">
          <TradingViewColorPicker
            color={chartSettings.renkoBullishColor}
            showOpacity={false}
            testId="setting-renko-bullish-color"
            ariaLabel="Renko up brick color"
            onApply={(hex) => applyAndPersist({ renkoBullishColor: hex })}
          />
          <TradingViewColorPicker
            color={chartSettings.renkoBearishColor}
            showOpacity={false}
            testId="setting-renko-bearish-color"
            ariaLabel="Renko down brick color"
            onApply={(hex) => applyAndPersist({ renkoBearishColor: hex })}
          />
        </div>
      </div>
      <SettingToggleRow
        label="Wicks"
        checked={chartSettings.renkoWicks !== false}
        onChange={(v) => applyAndPersist({ renkoWicks: v })}
        testId="setting-renko-wicks"
      />
      <SettingSelectRow
        label="Renko Sizing Method"
        value={chartSettings.renkoMethod}
        testId="setting-renko-method"
        options={[
          { value: 'ATR', label: 'ATR Dynamic (Default 1 × 14)' },
          { value: 'FIXED', label: 'Manual / Fixed Box Size' },
        ]}
        onChange={(val) => applyAndPersist({ renkoMethod: val as RenkoBoxMethod })}
      />
      <div className="tv-setting-row">
        <span>
          Manual Box Size
          {chartSettings.renkoMethod === 'ATR' && (
            <span className="tv-setting-subhint">(auto-switches to Manual)</span>
          )}
        </span>
        <div className="tv-setting-controls">
          <RenkoNumericInput
            value={chartSettings.renkoBoxSize}
            testId="setting-renko-box-size"
            ariaLabel="Renko Manual Box Size"
            allowDecimal
            min={0.0001}
            onCommit={(v) => applyAndPersist({ renkoMethod: 'FIXED', renkoBoxSize: v })}
          />
          {chartSettings.renkoMethod !== 'FIXED' && (
            <button
              type="button"
              className="tv-section-reset-btn"
              data-testid="setting-renko-use-manual"
              title="Switch to Manual Box Size"
              onClick={() => applyAndPersist({ renkoMethod: 'FIXED' })}
            >
              Use Manual
            </button>
          )}
        </div>
      </div>
      <SettingSelectRow
        label="Renko Source"
        value={chartSettings.renkoSource}
        testId="setting-renko-source"
        options={[
          { value: 'CLOSE', label: 'Close (Standard / TradingView)' },
          { value: 'OHLC', label: 'OHLC (Intrabar)' },
        ]}
        onChange={(val) => applyAndPersist({ renkoSource: val as RenkoPriceSource })}
      />
      {chartSettings.renkoMethod === 'ATR' && (
        <>
          <div className="tv-setting-row">
            <span>Renko ATR Multiplier</span>
            <RenkoNumericInput
              value={chartSettings.renkoAtrMultiplier}
              testId="setting-renko-atr-multiplier"
              ariaLabel="Renko ATR Multiplier"
              allowDecimal
              min={0.1}
              max={50}
              onCommit={(v) => applyAndPersist({ renkoAtrMultiplier: v })}
            />
          </div>
          <div className="tv-setting-row">
            <span>Renko ATR Period</span>
            <RenkoNumericInput
              value={chartSettings.renkoAtrPeriod}
              testId="setting-renko-atr-period"
              ariaLabel="Renko ATR Period"
              min={2}
              max={200}
              onCommit={(v) => applyAndPersist({ renkoAtrPeriod: v })}
            />
          </div>
          <SettingSelectRow
            label="Renko ATR Timeframe"
            value={chartSettings.renkoAtrTimeframe ?? 'chart'}
            testId="setting-renko-atr-timeframe"
            options={[
              { value: 'chart', label: 'Chart Timeframe (Default)' },
              { value: '1h', label: '1h (CoinDCX / TV Multi-Month Match)' },
              { value: '4h', label: '4h' },
              { value: '1D', label: '1D' },
            ]}
            onChange={(val) =>
              applyAndPersist({ renkoAtrTimeframe: val as RenkoAtrTimeframe })
            }
          />
          <div className="tv-setting-row">
            <span>Locked ATR Box Cache</span>
            <div className="tv-setting-controls">
              <button
                type="button"
                className="tv-section-reset-btn"
                data-testid="setting-renko-recalc-atr"
                title="Clear locked ATR box size and recalculate from current historical candles"
                onClick={() =>
                  applyAndPersist({
                    renkoLockedAtrBoxes: {},
                    renkoLockedAnchors: {},
                  })
                }
              >
                <RotateCcw size={12} />
                <span>Recalculate ATR Now</span>
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );

  return (
    <div
      className="tv-settings-backdrop"
      data-testid="chart-settings-modal-backdrop"
      onClick={handleCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        className="tv-settings-modal"
        data-testid="chart-settings-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ transform: `translate(${dragOffset.x}px, ${dragOffset.y}px)` }}
      >
        {/* Header (Movable via Mouse Drag) */}
        <div
          className="tv-settings-header"
          data-testid="chart-settings-header"
          onMouseDown={handleHeaderMouseDown}
          style={{ cursor: isDragging ? 'grabbing' : 'grab', userSelect: 'none' }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <GripHorizontal size={15} color="#868993" />
            <h2 className="tv-settings-title">Settings</h2>
          </div>
          <button
            type="button"
            className="tv-settings-close-btn"
            data-testid="close-settings-modal-btn"
            aria-label="Close Settings"
            onClick={handleCancel}
          >
            <X size={18} />
          </button>
        </div>

        {/* Main Split: Fixed Left Navigation + Right Scrollable Pane */}
        <div className="tv-settings-main">
          <nav className="tv-settings-sidebar" data-testid="settings-sidebar" aria-label="Settings Sections">
            {NAV_SECTIONS.map((sec) => (
              <button
                key={sec.id}
                type="button"
                data-testid={sec.testId}
                className={`tv-settings-nav-item ${activeSection === sec.id ? 'active' : ''}`}
                onClick={() => setActiveSection(sec.id)}
              >
                {sec.icon}
                <span>{sec.label}</span>
              </button>
            ))}
          </nav>

          <div className="tv-settings-content" data-testid="settings-content-pane">
            <div className="tv-settings-section-head">
              <h3>{currentSectionTitle}</h3>
              <button
                type="button"
                className="tv-section-reset-btn"
                data-testid="setting-reset-section"
                onClick={() => handleResetSection(activeSection)}
              >
                <RotateCcw size={12} />
                <span>Reset section</span>
              </button>
            </div>

            {/* 1. SYMBOL (Context-aware for active chart style: Candlestick, Hollow, Bar, Line, Area, Baseline, Volume Candles, Heikin Ashi) */}
            {activeSection === 'symbol' && (
              <div data-testid="settings-section-symbol" className="tv-settings-group">
                {activeChartType === 'line' && (
                  <div className="tv-settings-group" data-testid="settings-style-line">
                    <div className="tv-settings-group-label">Line Chart Style</div>
                    <div className="tv-setting-row">
                      <span>Line Color</span>
                      <div className="tv-setting-controls">
                        <TradingViewColorPicker
                          color={chartSettings.lineColor || '#2962FF'}
                          showOpacity={false}
                          testId="setting-line-color"
                          ariaLabel="Line chart color"
                          onApply={(hex) => applyAndPersist({ lineColor: hex })}
                        />
                      </div>
                    </div>
                    <SettingSelectRow
                      label="Line Width"
                      value={String(chartSettings.lineWidth ?? 2)}
                      testId="setting-line-width"
                      options={[
                        { value: '1', label: '1 px (Thin)' },
                        { value: '2', label: '2 px (Standard)' },
                        { value: '3', label: '3 px (Medium)' },
                        { value: '4', label: '4 px (Bold)' },
                      ]}
                      onChange={(val) => applyAndPersist({ lineWidth: Number(val) })}
                    />
                  </div>
                )}

                {activeChartType === 'area' && (
                  <div className="tv-settings-group" data-testid="settings-style-area">
                    <div className="tv-settings-group-label">Area Chart Style</div>
                    <div className="tv-setting-row">
                      <span>Line &amp; Gradient Fill (Line / Top / Bottom)</span>
                      <div className="tv-setting-controls">
                        <TradingViewColorPicker
                          color={chartSettings.areaLineColor || '#2962FF'}
                          showOpacity={false}
                          testId="setting-area-line-color"
                          ariaLabel="Area line color"
                          onApply={(hex) => applyAndPersist({ areaLineColor: hex })}
                        />
                        <TradingViewColorPicker
                          color={chartSettings.areaTopColor || '#2962FF'}
                          showOpacity={false}
                          testId="setting-area-top-color"
                          ariaLabel="Area top fill color"
                          onApply={(hex) => applyAndPersist({ areaTopColor: hex })}
                        />
                        <TradingViewColorPicker
                          color={chartSettings.areaBottomColor || '#2962FF'}
                          showOpacity={false}
                          testId="setting-area-bottom-color"
                          ariaLabel="Area bottom fill color"
                          onApply={(hex) => applyAndPersist({ areaBottomColor: hex })}
                        />
                      </div>
                    </div>
                    <SettingSelectRow
                      label="Line Width"
                      value={String(chartSettings.lineWidth ?? 2)}
                      testId="setting-area-line-width"
                      options={[
                        { value: '1', label: '1 px (Thin)' },
                        { value: '2', label: '2 px (Standard)' },
                        { value: '3', label: '3 px (Medium)' },
                        { value: '4', label: '4 px (Bold)' },
                      ]}
                      onChange={(val) => applyAndPersist({ lineWidth: Number(val) })}
                    />
                  </div>
                )}

                {activeChartType === 'baseline' && (
                  <div className="tv-settings-group" data-testid="settings-style-baseline">
                    <div className="tv-settings-group-label">Baseline Chart Style</div>
                    <div className="tv-setting-row">
                      <span>Base Price Level (0 = Auto)</span>
                      <RenkoNumericInput
                        value={chartSettings.baselineBasePrice ?? 0}
                        testId="setting-baseline-base-price"
                        ariaLabel="Baseline Base Price"
                        allowDecimal
                        min={0}
                        onCommit={(v) => applyAndPersist({ baselineBasePrice: v })}
                      />
                    </div>
                    <div className="tv-setting-row">
                      <span>Top / Bottom Colors</span>
                      <div className="tv-setting-controls">
                        <TradingViewColorPicker
                          color={chartSettings.baselineTopLineColor || chartSettings.bullishColor}
                          showOpacity={false}
                          testId="setting-baseline-top-color"
                          ariaLabel="Baseline top color"
                          onApply={(hex) => applyAndPersist({ baselineTopLineColor: hex })}
                        />
                        <TradingViewColorPicker
                          color={chartSettings.baselineBottomLineColor || chartSettings.bearishColor}
                          showOpacity={false}
                          testId="setting-baseline-bottom-color"
                          ariaLabel="Baseline bottom color"
                          onApply={(hex) => applyAndPersist({ baselineBottomLineColor: hex })}
                        />
                      </div>
                    </div>
                    <SettingSelectRow
                      label="Line Width"
                      value={String(chartSettings.lineWidth ?? 2)}
                      testId="setting-baseline-line-width"
                      options={[
                        { value: '1', label: '1 px (Thin)' },
                        { value: '2', label: '2 px (Standard)' },
                        { value: '3', label: '3 px (Medium)' },
                        { value: '4', label: '4 px (Bold)' },
                      ]}
                      onChange={(val) => applyAndPersist({ lineWidth: Number(val) })}
                    />
                  </div>
                )}

                {activeChartType === 'bar' && (
                  <div className="tv-settings-group" data-testid="settings-style-bar">
                    <div className="tv-settings-group-label">OHLC Bar Style</div>
                    <SettingToggleRow
                      label="Color bars based on previous close"
                      checked={chartSettings.colorBarsBasedOnPreviousClose}
                      onChange={(v) => applyAndPersist({ colorBarsBasedOnPreviousClose: v })}
                      testId="setting-color-prev-close"
                    />
                    <div className="tv-setting-row">
                      <span>Bar Colors (Up / Down)</span>
                      <div className="tv-setting-controls">
                        <TradingViewColorPicker
                          color={chartSettings.bullishColor}
                          showOpacity={false}
                          testId="setting-bullish-color"
                          ariaLabel="Up bar color"
                          onApply={(hex) => applyAndPersist({ bullishColor: hex })}
                        />
                        <TradingViewColorPicker
                          color={chartSettings.bearishColor}
                          showOpacity={false}
                          testId="setting-bearish-color"
                          ariaLabel="Down bar color"
                          onApply={(hex) => applyAndPersist({ bearishColor: hex })}
                        />
                      </div>
                    </div>
                    <SettingToggleRow
                      label="Thin bars"
                      checked={Boolean(chartSettings.barThinBars)}
                      onChange={(v) => applyAndPersist({ barThinBars: v })}
                      testId="setting-bar-thin-bars"
                    />
                    <SettingToggleRow
                      label="Show open ticks"
                      checked={chartSettings.barOpenVisible !== false}
                      onChange={(v) => applyAndPersist({ barOpenVisible: v })}
                      testId="setting-bar-open-visible"
                    />
                  </div>
                )}

                {activeChartType !== 'line' &&
                  activeChartType !== 'area' &&
                  activeChartType !== 'baseline' &&
                  activeChartType !== 'bar' && (
                    <div className="tv-settings-group" data-testid={`settings-style-${activeChartType}`}>
                      <div className="tv-settings-group-label">
                        {activeChartType === 'hollow-candles'
                          ? 'Hollow Candles'
                          : activeChartType === 'heikin-ashi'
                            ? 'Heikin Ashi Candles'
                            : activeChartType === 'volume-candles'
                              ? 'Volume Candles'
                              : 'Candles'}
                      </div>

                      <SettingToggleRow
                        label="Color bars based on previous close"
                        checked={chartSettings.colorBarsBasedOnPreviousClose}
                        onChange={(v) => applyAndPersist({ colorBarsBasedOnPreviousClose: v })}
                        testId="setting-color-prev-close"
                      />

                      <SettingToggleRow
                        label="Body"
                        checked={chartSettings.candleBodyVisible}
                        onChange={(v) => applyAndPersist({ candleBodyVisible: v })}
                        testId="setting-candle-body-visible"
                      >
                        <TradingViewColorPicker
                          color={chartSettings.bullishColor}
                          opacity={chartSettings.bullishColorOpacity}
                          disabled={!chartSettings.candleBodyVisible}
                          testId="setting-bullish-color"
                          ariaLabel="Bullish body color"
                          onApply={(hex, op) =>
                            applyAndPersist({ bullishColor: hex, bullishColorOpacity: op })
                          }
                        />
                        <TradingViewColorPicker
                          color={chartSettings.bearishColor}
                          opacity={chartSettings.bearishColorOpacity}
                          disabled={!chartSettings.candleBodyVisible}
                          testId="setting-bearish-color"
                          ariaLabel="Bearish body color"
                          onApply={(hex, op) =>
                            applyAndPersist({ bearishColor: hex, bearishColorOpacity: op })
                          }
                        />
                      </SettingToggleRow>

                      <SettingToggleRow
                        label="Borders"
                        checked={chartSettings.candleBorderVisible}
                        onChange={(v) => applyAndPersist({ candleBorderVisible: v })}
                        testId="setting-candle-border-visible"
                      >
                        <TradingViewColorPicker
                          color={chartSettings.bullishBorderColor}
                          showOpacity={false}
                          disabled={!chartSettings.candleBorderVisible}
                          testId="setting-bullish-border-color"
                          ariaLabel="Bullish border color"
                          onApply={(hex) => applyAndPersist({ bullishBorderColor: hex })}
                        />
                        <TradingViewColorPicker
                          color={chartSettings.bearishBorderColor}
                          showOpacity={false}
                          disabled={!chartSettings.candleBorderVisible}
                          testId="setting-bearish-border-color"
                          ariaLabel="Bearish border color"
                          onApply={(hex) => applyAndPersist({ bearishBorderColor: hex })}
                        />
                      </SettingToggleRow>

                      <SettingToggleRow
                        label="Wick"
                        checked={chartSettings.candleWickVisible}
                        onChange={(v) => applyAndPersist({ candleWickVisible: v })}
                        testId="setting-candle-wick-visible"
                      >
                        <TradingViewColorPicker
                          color={chartSettings.bullishWickColor}
                          showOpacity={false}
                          disabled={!chartSettings.candleWickVisible}
                          testId="setting-bullish-wick-color"
                          ariaLabel="Bullish wick color"
                          onApply={(hex) => applyAndPersist({ bullishWickColor: hex })}
                        />
                        <TradingViewColorPicker
                          color={chartSettings.bearishWickColor}
                          showOpacity={false}
                          disabled={!chartSettings.candleWickVisible}
                          testId="setting-bearish-wick-color"
                          ariaLabel="Bearish wick color"
                          onApply={(hex) => applyAndPersist({ bearishWickColor: hex })}
                        />
                      </SettingToggleRow>
                    </div>
                  )}

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Data modification</div>

                  <SettingToggleRow
                    label="Adjust data for dividends"
                    checked={false}
                    disabled
                    onChange={() => {}}
                    testId="setting-adjust-dividends"
                    hint={`Unsupported for ${providerLabel}`}
                  />

                  <SettingSelectRow
                    label="Precision"
                    value={chartSettings.precision}
                    testId="setting-precision"
                    options={PRECISION_OPTIONS}
                    onChange={(val) =>
                      applyAndPersist({ precision: val as ChartPrecisionSetting })
                    }
                  />

                  <SettingSelectRow
                    label="Timezone"
                    value={chartSettings.timezone}
                    testId="setting-symbol-timezone"
                    options={TIMEZONE_OPTIONS}
                    onChange={(val) => applyAndPersist({ timezone: val as ChartTimezoneId })}
                  />
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Chart Series</div>
                  <SettingSelectRow
                    label="Chart Type"
                    value={activeChartType}
                    testId="setting-default-chart-type"
                    options={CHART_TYPES.map((t) => ({ value: t.id, label: t.label }))}
                    onChange={(val) => setActiveChartType(val as ChartType)}
                  />
                  <SettingSelectRow
                    label="Timeframe"
                    value={activeTimeframe}
                    testId="setting-default-timeframe"
                    options={TIMEFRAMES.map((tf) => ({ value: tf, label: tf }))}
                    onChange={(val) => setActiveTimeframe(val as Timeframe)}
                  />
                  {activeChartType === 'renko' && renderRenkoControls()}
                </div>
              </div>
            )}

            {/* 1B. RENKO */}
            {activeSection === 'renko' && (
              <div data-testid="settings-section-renko" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Renko Bricks &amp; ATR</div>
                  {renderRenkoControls()}
                  <SettingToggleRow
                    label="Footprint Cluster Overlay (Renko Footprint)"
                    checked={Boolean(chartSettings.orderflowBarFootprintOverlay)}
                    onChange={(v) => applyAndPersist({ orderflowBarFootprintOverlay: v })}
                    testId="setting-renko-footprint-overlay"
                  />
                </div>
              </div>
            )}

            {/* 1C. RANGE BARS */}
            {activeSection === 'range-bars' && (
              <div data-testid="settings-section-range-bars" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Range Bars (ATAS US / X / Z / XV &amp; Grid)</div>
                  <SettingSelectRow
                    label="Range Algorithm"
                    value={chartSettings.rangeBarVariant ?? 'grid'}
                    testId="setting-range-bar-variant"
                    options={[
                      { value: 'grid', label: 'Grid Bricks (1x Standard)' },
                      { value: 'range-us', label: 'Range US (ATAS Floating Wicks)' },
                      { value: 'range-x', label: 'Range X (ATAS Directional)' },
                      { value: 'range-z', label: 'Range Z (ATAS 2x Reversal Filter)' },
                      { value: 'range-xv', label: 'Range XV (ATAS Range + Volume Hybrid)' },
                    ]}
                    onChange={(val) =>
                      applyAndPersist({
                        rangeBarVariant: val as 'grid' | 'range-us' | 'range-x' | 'range-z' | 'range-xv',
                      })
                    }
                  />
                  <SettingSelectRow
                    label="Range Sizing Mode"
                    value={chartSettings.rangeBarMode ?? 'auto'}
                    testId="setting-range-bar-mode"
                    options={[
                      { value: 'auto', label: 'Auto ATR Dynamic' },
                      { value: 'fixed', label: 'Fixed Price Range' },
                    ]}
                    onChange={(val) => {
                      const defaultFixedRange =
                        chartSettings.rangeBarSize && chartSettings.rangeBarSize > 0
                          ? chartSettings.rangeBarSize
                          : Number(((activeInstrument?.pipSize && activeInstrument.pipSize > 0 ? activeInstrument.pipSize : 0.01) * 20).toFixed(6));
                      applyAndPersist({
                        rangeBarMode: val as 'auto' | 'fixed',
                        ...(val === 'fixed' && !(chartSettings.rangeBarSize && chartSettings.rangeBarSize > 0)
                          ? { rangeBarSize: defaultFixedRange }
                          : {}),
                      });
                    }}
                  />
                  {(chartSettings.rangeBarMode ?? 'auto') === 'fixed' && (
                    <div className="tv-setting-row">
                      <span>Fixed Range Size</span>
                      <RenkoNumericInput
                        value={chartSettings.rangeBarSize && chartSettings.rangeBarSize > 0 ? chartSettings.rangeBarSize : 50}
                        testId="setting-range-bar-size"
                        ariaLabel="Fixed Range Size"
                        allowDecimal
                        min={0.0001}
                        onCommit={(v) => applyAndPersist({ rangeBarSize: v })}
                      />
                    </div>
                  )}
                  {(chartSettings.rangeBarVariant ?? 'grid') === 'range-z' && (
                    <div className="tv-setting-row">
                      <span>Range Z Reversal Multiplier</span>
                      <RenkoNumericInput
                        value={chartSettings.rangeBarReversalMultiplier ?? 2.0}
                        testId="setting-range-z-mult"
                        ariaLabel="Range Z Reversal Multiplier"
                        allowDecimal
                        min={1.2}
                        max={5}
                        onCommit={(v) => applyAndPersist({ rangeBarReversalMultiplier: v })}
                      />
                    </div>
                  )}
                  {(chartSettings.rangeBarVariant ?? 'grid') === 'range-xv' && (
                    <div className="tv-setting-row">
                      <span>Range XV Min Volume (0 = Auto)</span>
                      <RenkoNumericInput
                        value={chartSettings.rangeBarMinVolume ?? 0}
                        testId="setting-range-xv-min-vol"
                        ariaLabel="Range XV Min Volume"
                        allowDecimal
                        min={0}
                        onCommit={(v) => applyAndPersist({ rangeBarMinVolume: v })}
                      />
                    </div>
                  )}
                  {(chartSettings.rangeBarVariant ?? 'grid') !== 'range-us' && (
                    <SettingToggleRow
                      label="Wickless Solid Bricks"
                      checked={chartSettings.rangeBarWickless !== false}
                      onChange={(v) => applyAndPersist({ rangeBarWickless: v })}
                      testId="setting-range-bar-wickless"
                    />
                  )}
                  <SettingToggleRow
                    label="Footprint Cluster Overlay (Range Footprint)"
                    checked={Boolean(chartSettings.orderflowBarFootprintOverlay)}
                    onChange={(v) => applyAndPersist({ orderflowBarFootprintOverlay: v })}
                    testId="setting-range-bar-footprint-overlay"
                  />
                  <div className="tv-setting-row">
                    <span>Bar Colors (Up / Down)</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.bullishColor}
                        showOpacity={false}
                        testId="setting-range-bull-color"
                        ariaLabel="Range up bar color"
                        onApply={(hex) => applyAndPersist({ bullishColor: hex })}
                      />
                      <TradingViewColorPicker
                        color={chartSettings.bearishColor}
                        showOpacity={false}
                        testId="setting-range-bear-color"
                        ariaLabel="Range down bar color"
                        onApply={(hex) => applyAndPersist({ bearishColor: hex })}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 1D. VOLUME BARS */}
            {activeSection === 'volume-bars' && (
              <div data-testid="settings-section-volume-bars" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Volume Bars (ATAS Carryover Split)</div>
                  <div className="tv-setting-row">
                    <span>Volume Threshold (0 = Auto)</span>
                    <RenkoNumericInput
                      value={chartSettings.volumeBarSize ?? 0}
                      testId="setting-volume-bar-size"
                      ariaLabel="Volume Bar Threshold"
                      allowDecimal
                      min={0}
                      onCommit={(v) => applyAndPersist({ volumeBarSize: v })}
                    />
                  </div>
                  <SettingToggleRow
                    label="Footprint Cluster Overlay (Volume Footprint)"
                    checked={Boolean(chartSettings.orderflowBarFootprintOverlay)}
                    onChange={(v) => applyAndPersist({ orderflowBarFootprintOverlay: v })}
                    testId="setting-volume-bar-footprint-overlay"
                  />
                  <div className="tv-setting-row">
                    <span>Bar Colors (Up / Down)</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.bullishColor}
                        showOpacity={false}
                        testId="setting-volbar-bull-color"
                        ariaLabel="Volume bar up color"
                        onApply={(hex) => applyAndPersist({ bullishColor: hex })}
                      />
                      <TradingViewColorPicker
                        color={chartSettings.bearishColor}
                        showOpacity={false}
                        testId="setting-volbar-bear-color"
                        ariaLabel="Volume bar down color"
                        onApply={(hex) => applyAndPersist({ bearishColor: hex })}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 1E. DELTA BARS */}
            {activeSection === 'delta-bars' && (
              <div data-testid="settings-section-delta-bars" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Delta Bars (ATAS Orderflow Exhaustion)</div>
                  <div className="tv-setting-row">
                    <span>Net Delta Threshold (0 = Auto)</span>
                    <RenkoNumericInput
                      value={chartSettings.deltaBarSize ?? 0}
                      testId="setting-delta-bar-size"
                      ariaLabel="Delta Bar Threshold"
                      allowDecimal
                      min={0}
                      onCommit={(v) => applyAndPersist({ deltaBarSize: v })}
                    />
                  </div>
                  <SettingToggleRow
                    label="Footprint Cluster Overlay (Delta Footprint)"
                    checked={Boolean(chartSettings.orderflowBarFootprintOverlay)}
                    onChange={(v) => applyAndPersist({ orderflowBarFootprintOverlay: v })}
                    testId="setting-delta-bar-footprint-overlay"
                  />
                  <div className="tv-setting-row">
                    <span>Delta Polarity Colors (+Δ / −Δ)</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.bullishColor}
                        showOpacity={false}
                        testId="setting-deltabar-bull-color"
                        ariaLabel="Positive delta bar color"
                        onApply={(hex) => applyAndPersist({ bullishColor: hex })}
                      />
                      <TradingViewColorPicker
                        color={chartSettings.bearishColor}
                        showOpacity={false}
                        testId="setting-deltabar-bear-color"
                        ariaLabel="Negative delta bar color"
                        onApply={(hex) => applyAndPersist({ bearishColor: hex })}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 1E2. TICK BARS */}
            {activeSection === 'tick-bars' && (
              <div data-testid="settings-section-tick-bars" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Tick Bars (ATAS Trade-Count Bars)</div>
                  <div className="tv-setting-row">
                    <span>Trades / Ticks Per Bar (0 = Auto)</span>
                    <RenkoNumericInput
                      value={chartSettings.tickBarSize ?? 0}
                      testId="setting-tick-bar-size"
                      ariaLabel="Ticks Per Bar"
                      min={0}
                      onCommit={(v) => applyAndPersist({ tickBarSize: Math.round(v) })}
                    />
                  </div>
                  <SettingToggleRow
                    label="Footprint Cluster Overlay (Tick Footprint)"
                    checked={Boolean(chartSettings.orderflowBarFootprintOverlay)}
                    onChange={(v) => applyAndPersist({ orderflowBarFootprintOverlay: v })}
                    testId="setting-tick-bar-footprint-overlay"
                  />
                  <div className="tv-setting-row">
                    <span>Bar Colors (Up / Down)</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.bullishColor}
                        showOpacity={false}
                        testId="setting-tickbar-bull-color"
                        ariaLabel="Tick bar up color"
                        onApply={(hex) => applyAndPersist({ bullishColor: hex })}
                      />
                      <TradingViewColorPicker
                        color={chartSettings.bearishColor}
                        showOpacity={false}
                        testId="setting-tickbar-bear-color"
                        ariaLabel="Tick bar down color"
                        onApply={(hex) => applyAndPersist({ bearishColor: hex })}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 1E3. REVERSAL BARS */}
            {activeSection === 'reversal-bars' && (
              <div data-testid="settings-section-reversal-bars" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Reversal Bars (ATAS Signature)</div>
                  <div className="tv-setting-row">
                    <span>Min Trend Extension (0 = Auto ATR)</span>
                    <RenkoNumericInput
                      value={chartSettings.reversalBarMinMove ?? 0}
                      testId="setting-reversal-min-move"
                      ariaLabel="Reversal Min Trend Extension"
                      allowDecimal
                      min={0}
                      onCommit={(v) => applyAndPersist({ reversalBarMinMove: v })}
                    />
                  </div>
                  <div className="tv-setting-row">
                    <span>Reversal Retrace Size (0 = Auto ATR)</span>
                    <RenkoNumericInput
                      value={chartSettings.reversalBarReversalSize ?? 0}
                      testId="setting-reversal-retrace-size"
                      ariaLabel="Reversal Retrace Size"
                      allowDecimal
                      min={0}
                      onCommit={(v) => applyAndPersist({ reversalBarReversalSize: v })}
                    />
                  </div>
                  <SettingToggleRow
                    label="Footprint Cluster Overlay (Reversal Footprint)"
                    checked={Boolean(chartSettings.orderflowBarFootprintOverlay)}
                    onChange={(v) => applyAndPersist({ orderflowBarFootprintOverlay: v })}
                    testId="setting-reversal-bar-footprint-overlay"
                  />
                  <div className="tv-setting-row">
                    <span>Bar Colors (Up / Down)</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.bullishColor}
                        showOpacity={false}
                        testId="setting-revbar-bull-color"
                        ariaLabel="Reversal bar up color"
                        onApply={(hex) => applyAndPersist({ bullishColor: hex })}
                      />
                      <TradingViewColorPicker
                        color={chartSettings.bearishColor}
                        showOpacity={false}
                        testId="setting-revbar-bear-color"
                        ariaLabel="Reversal bar down color"
                        onApply={(hex) => applyAndPersist({ bearishColor: hex })}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 1E4. POINT & FIGURE (PnF) */}
            {activeSection === 'point-and-figure' && (
              <div data-testid="settings-section-point-and-figure" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Point &amp; Figure (X / O Institutional)</div>
                  <SettingSelectRow
                    label="Box Sizing Method"
                    value={chartSettings.pnfBoxMethod ?? 'ATR'}
                    testId="setting-pnf-box-method"
                    options={[
                      { value: 'ATR', label: 'ATR Dynamic (Auto)' },
                      { value: 'FIXED', label: 'Fixed Box Size' },
                    ]}
                    onChange={(val) =>
                      applyAndPersist({ pnfBoxMethod: val as 'ATR' | 'FIXED' })
                    }
                  />
                  {(chartSettings.pnfBoxMethod ?? 'ATR') === 'FIXED' && (
                    <div className="tv-setting-row">
                      <span>Box Size</span>
                      <RenkoNumericInput
                        value={chartSettings.pnfBoxSize && chartSettings.pnfBoxSize > 0 ? chartSettings.pnfBoxSize : 50}
                        testId="setting-pnf-box-size"
                        ariaLabel="Point and Figure Box Size"
                        allowDecimal
                        min={0.0001}
                        onCommit={(v) => applyAndPersist({ pnfBoxSize: v })}
                      />
                    </div>
                  )}
                  <div className="tv-setting-row">
                    <span>Reversal Amount (Boxes)</span>
                    <RenkoNumericInput
                      value={chartSettings.pnfReversalBoxes ?? 3}
                      testId="setting-pnf-reversal-boxes"
                      ariaLabel="Point and Figure Reversal Boxes"
                      min={1}
                      max={10}
                      onCommit={(v) => applyAndPersist({ pnfReversalBoxes: Math.max(1, Math.min(10, Math.round(v))) })}
                    />
                  </div>
                  <SettingSelectRow
                    label="Price Source"
                    value={chartSettings.pnfSource ?? 'HL'}
                    testId="setting-pnf-source"
                    options={[
                      { value: 'HL', label: 'High / Low (Classic)' },
                      { value: 'CLOSE', label: 'Close' },
                    ]}
                    onChange={(val) =>
                      applyAndPersist({ pnfSource: val as 'HL' | 'CLOSE' })
                    }
                  />
                  <SettingToggleRow
                    label="Footprint Cluster Overlay (PnF Footprint)"
                    checked={Boolean(chartSettings.orderflowBarFootprintOverlay)}
                    onChange={(v) => applyAndPersist({ orderflowBarFootprintOverlay: v })}
                    testId="setting-pnf-footprint-overlay"
                  />
                  <div className="tv-setting-row">
                    <span>Column Colors (X / O)</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.bullishColor}
                        showOpacity={false}
                        testId="setting-pnf-bull-color"
                        ariaLabel="PnF X column color"
                        onApply={(hex) => applyAndPersist({ bullishColor: hex })}
                      />
                      <TradingViewColorPicker
                        color={chartSettings.bearishColor}
                        showOpacity={false}
                        testId="setting-pnf-bear-color"
                        ariaLabel="PnF O column color"
                        onApply={(hex) => applyAndPersist({ bearishColor: hex })}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 1E5. KAGI */}
            {activeSection === 'kagi' && (
              <div data-testid="settings-section-kagi" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Kagi Reversal (Yang / Yin)</div>
                  <SettingSelectRow
                    label="Reversal Mode"
                    value={chartSettings.kagiReversalMode ?? 'ATR'}
                    testId="setting-kagi-reversal-mode"
                    options={[
                      { value: 'ATR', label: 'ATR Dynamic (Auto)' },
                      { value: 'FIXED', label: 'Fixed Price Reversal' },
                      { value: 'PERCENT', label: 'Percentage (%)' },
                    ]}
                    onChange={(val) =>
                      applyAndPersist({
                        kagiReversalMode: val as 'ATR' | 'FIXED' | 'PERCENT',
                      })
                    }
                  />
                  {(chartSettings.kagiReversalMode ?? 'ATR') !== 'ATR' && (
                    <div className="tv-setting-row">
                      <span>
                        {(chartSettings.kagiReversalMode ?? 'ATR') === 'PERCENT'
                          ? 'Reversal (%)'
                          : 'Reversal Amount'}
                      </span>
                      <RenkoNumericInput
                        value={
                          chartSettings.kagiReversalAmount && chartSettings.kagiReversalAmount > 0
                            ? chartSettings.kagiReversalAmount
                            : (chartSettings.kagiReversalMode ?? 'ATR') === 'PERCENT'
                              ? 1.0
                              : 50
                        }
                        testId="setting-kagi-reversal-amount"
                        ariaLabel="Kagi Reversal Amount"
                        allowDecimal
                        min={0.0001}
                        onCommit={(v) => applyAndPersist({ kagiReversalAmount: v })}
                      />
                    </div>
                  )}
                  <SettingToggleRow
                    label="Footprint Cluster Overlay (Kagi Footprint)"
                    checked={Boolean(chartSettings.orderflowBarFootprintOverlay)}
                    onChange={(v) => applyAndPersist({ orderflowBarFootprintOverlay: v })}
                    testId="setting-kagi-footprint-overlay"
                  />
                  <div className="tv-setting-row">
                    <span>Line Colors (Yang / Yin)</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.bullishColor}
                        showOpacity={false}
                        testId="setting-kagi-bull-color"
                        ariaLabel="Kagi Yang color"
                        onApply={(hex) => applyAndPersist({ bullishColor: hex })}
                      />
                      <TradingViewColorPicker
                        color={chartSettings.bearishColor}
                        showOpacity={false}
                        testId="setting-kagi-bear-color"
                        ariaLabel="Kagi Yin color"
                        onApply={(hex) => applyAndPersist({ bearishColor: hex })}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 1F. LINE BREAK */}
            {activeSection === 'line-break' && (
              <div data-testid="settings-section-line-break" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Line Break</div>
                  <div className="tv-setting-row">
                    <span>Number of lines (Reversal lookback)</span>
                    <RenkoNumericInput
                      value={chartSettings.lineBreakCount ?? 3}
                      testId="setting-line-break-count"
                      ariaLabel="Number of lines"
                      min={1}
                      max={20}
                      onCommit={(v) => applyAndPersist({ lineBreakCount: Math.max(1, Math.min(20, Math.round(v))) })}
                    />
                  </div>
                  <SettingToggleRow
                    label="Footprint Cluster Overlay (Line Break Footprint)"
                    checked={Boolean(chartSettings.orderflowBarFootprintOverlay)}
                    onChange={(v) => applyAndPersist({ orderflowBarFootprintOverlay: v })}
                    testId="setting-linebreak-footprint-overlay"
                  />
                  <div className="tv-setting-row">
                    <span>Line Colors (Up / Down)</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.bullishColor}
                        showOpacity={false}
                        testId="setting-linebreak-bull-color"
                        ariaLabel="Up line break color"
                        onApply={(hex) => applyAndPersist({ bullishColor: hex })}
                      />
                      <TradingViewColorPicker
                        color={chartSettings.bearishColor}
                        showOpacity={false}
                        testId="setting-linebreak-bear-color"
                        ariaLabel="Down line break color"
                        onApply={(hex) => applyAndPersist({ bearishColor: hex })}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 1F. BIG TRADES (ATAS Institutional Big Trades & Whale Prints) */}
            {activeSection === 'big-trades' && (
              <div data-testid="settings-section-big-trades" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Big Trades &amp; Whale Filter (ATAS)</div>
                  <SettingToggleRow
                    label="Show Big Trades on Chart"
                    checked={Boolean(chartSettings.showLargeOrderBubbles)}
                    onChange={(v) => applyAndPersist({ showLargeOrderBubbles: v })}
                    testId="setting-bigtrades-enabled"
                  />
                  <SettingSelectRow
                    label="Trade Side Filter"
                    value={chartSettings.bigTradesSideFilter ?? 'ALL'}
                    testId="setting-bigtrades-side-filter"
                    options={[
                      { value: 'ALL', label: 'Both (Buy & Sell)' },
                      { value: 'BUY', label: 'Aggressive Buys Only' },
                      { value: 'SELL', label: 'Aggressive Sells Only' },
                    ]}
                    onChange={(val) =>
                      applyAndPersist({ bigTradesSideFilter: val as BigTradeSideFilter })
                    }
                  />
                  <div className="tv-setting-row">
                    <span>Min Quantity (0 = Auto Adaptive)</span>
                    <RenkoNumericInput
                      value={chartSettings.bigTradesMinQty ?? 0}
                      testId="setting-bigtrades-min-qty"
                      ariaLabel="Big Trades Min Quantity"
                      allowDecimal
                      min={0}
                      onCommit={(v) => applyAndPersist({ bigTradesMinQty: Math.max(0, v) })}
                    />
                  </div>
                  <div className="tv-setting-row">
                    <span>Max Quantity (0 = Unlimited)</span>
                    <RenkoNumericInput
                      value={chartSettings.bigTradesMaxQty ?? 0}
                      testId="setting-bigtrades-max-qty"
                      ariaLabel="Big Trades Max Quantity"
                      allowDecimal
                      min={0}
                      onCommit={(v) => applyAndPersist({ bigTradesMaxQty: Math.max(0, v) })}
                    />
                  </div>
                  <div className="tv-setting-row">
                    <span>Min Notional Value (0 = Auto)</span>
                    <RenkoNumericInput
                      value={chartSettings.bigTradesMinNotional ?? 0}
                      testId="setting-bigtrades-min-notional"
                      ariaLabel="Big Trades Min Notional"
                      min={0}
                      onCommit={(v) => applyAndPersist({ bigTradesMinNotional: Math.max(0, Math.round(v)) })}
                    />
                  </div>
                  <SettingSelectRow
                    label="Split-Order Aggregation Window"
                    value={String(chartSettings.bigTradesAggregationMs ?? 0)}
                    testId="setting-bigtrades-agg-ms"
                    options={[
                      { value: '0', label: 'Auto (15s on Auto / Off on Manual)' },
                      { value: '150', label: '150 ms (HFT Sweep)' },
                      { value: '500', label: '500 ms (Algo Split)' },
                      { value: '1000', label: '1 Second' },
                      { value: '5000', label: '5 Seconds' },
                      { value: '15000', label: '15 Seconds' },
                    ]}
                    onChange={(val) => applyAndPersist({ bigTradesAggregationMs: Number(val) })}
                  />
                  <SettingSelectRow
                    label="Historical Lookback"
                    value={String(chartSettings.bigTradesLookbackDays ?? 30)}
                    testId="setting-bigtrades-lookback-days"
                    options={[
                      { value: '30', label: '30 Days' },
                      { value: '60', label: '60 Days' },
                      { value: '90', label: '90 Days' },
                      { value: '180', label: '180 Days' },
                    ]}
                    onChange={(val) => applyAndPersist({ bigTradesLookbackDays: Number(val) })}
                  />
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Visual Style &amp; Alerts</div>
                  <SettingSelectRow
                    label="Marker Shape"
                    value={chartSettings.bigTradesShape ?? 'circle'}
                    testId="setting-bigtrades-shape"
                    options={[
                      { value: 'circle', label: 'Circle / 3D Sphere' },
                      { value: 'square', label: 'Square / Box (ATAS)' },
                      { value: 'diamond', label: 'Diamond (Whale)' },
                      { value: 'triangle', label: 'Directional Triangle (▲ / ▼)' },
                    ]}
                    onChange={(val) => applyAndPersist({ bigTradesShape: val as BigTradeShape })}
                  />
                  <SettingSelectRow
                    label="Bubble Scaling Mode"
                    value={chartSettings.bigTradesSizeMode ?? 'proportional'}
                    testId="setting-bigtrades-size-mode"
                    options={[
                      { value: 'proportional', label: 'Proportional to Size' },
                      { value: 'fixed', label: 'Fixed Uniform Size' },
                    ]}
                    onChange={(val) => applyAndPersist({ bigTradesSizeMode: val as BigTradeSizeMode })}
                  />
                  <div className="tv-setting-row">
                    <span>Radius Range (Min / Max px)</span>
                    <div className="tv-setting-controls" style={{ gap: 6 }}>
                      <RenkoNumericInput
                        value={chartSettings.bigTradesMinRadius ?? 10}
                        testId="setting-bigtrades-min-radius"
                        ariaLabel="Big Trades Min Radius"
                        min={6}
                        max={20}
                        onCommit={(v) => applyAndPersist({ bigTradesMinRadius: Math.round(v) })}
                      />
                      <span style={{ opacity: 0.6 }}>–</span>
                      <RenkoNumericInput
                        value={chartSettings.bigTradesMaxRadius ?? 20}
                        testId="setting-bigtrades-max-radius"
                        ariaLabel="Big Trades Max Radius"
                        min={10}
                        max={36}
                        onCommit={(v) => applyAndPersist({ bigTradesMaxRadius: Math.round(v) })}
                      />
                    </div>
                  </div>
                  <SettingSelectRow
                    label="Text Label Inside Marker"
                    value={chartSettings.bigTradesLabelMode ?? 'qty'}
                    testId="setting-bigtrades-label-mode"
                    options={[
                      { value: 'qty', label: 'Quantity (e.g. 2.5K)' },
                      { value: 'notional', label: 'Notional Value (e.g. $120K)' },
                      { value: 'both', label: 'Qty · Notional' },
                      { value: 'none', label: 'Hidden (Clean Glyph)' },
                    ]}
                    onChange={(val) => applyAndPersist({ bigTradesLabelMode: val as BigTradeLabelMode })}
                  />
                  <div className="tv-setting-row">
                    <span>Buy / Sell Colors</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.bigTradesBuyColor ?? '#22C55E'}
                        showOpacity={false}
                        testId="setting-bigtrades-buy-color"
                        ariaLabel="Big Trades Buy Color"
                        onApply={(hex) => applyAndPersist({ bigTradesBuyColor: hex })}
                      />
                      <TradingViewColorPicker
                        color={chartSettings.bigTradesSellColor ?? '#EF4444'}
                        showOpacity={false}
                        testId="setting-bigtrades-sell-color"
                        ariaLabel="Big Trades Sell Color"
                        onApply={(hex) => applyAndPersist({ bigTradesSellColor: hex })}
                      />
                    </div>
                  </div>
                  <div className="tv-setting-row">
                    <span>Opacity ({Math.round((chartSettings.bigTradesOpacity ?? 1) * 100)}%)</span>
                    <input
                      type="range"
                      data-testid="setting-bigtrades-opacity"
                      min={0.15}
                      max={1}
                      step={0.05}
                      value={chartSettings.bigTradesOpacity ?? 1}
                      onChange={(e) => applyAndPersist({ bigTradesOpacity: Number(e.target.value) })}
                      style={{ width: 130 }}
                    />
                  </div>
                  <SettingToggleRow
                    label="Highlight Ultra-Whale Prints (Gold Halo)"
                    checked={chartSettings.bigTradesWhaleHighlight !== false}
                    onChange={(v) => applyAndPersist({ bigTradesWhaleHighlight: v })}
                    testId="setting-bigtrades-whale-highlight"
                  />
                  <SettingToggleRow
                    label="Live Audio Alert Chime"
                    checked={Boolean(chartSettings.bigTradesAudioAlert)}
                    onChange={(v) => applyAndPersist({ bigTradesAudioAlert: v })}
                    testId="setting-bigtrades-audio-alert"
                  >
                    <button
                      type="button"
                      className="tv-setting-btn"
                      data-testid="setting-bigtrades-test-chime"
                      title="Test Big Trade Alert Sound"
                      onClick={() => playBigTradeChime('BUY', true, { force: true })}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '3px 8px',
                        fontSize: 11,
                        borderRadius: 4,
                        border: '1px solid var(--color-border, #363c4e)',
                        background: 'var(--color-bg-secondary, #1e222d)',
                        color: 'var(--color-text-primary, #d1d4dc)',
                        cursor: 'pointer',
                      }}
                    >
                      <Volume2 size={12} />
                      <span>Test</span>
                    </button>
                  </SettingToggleRow>
                </div>
              </div>
            )}

            {/* 2. STATUS LINE */}
            {activeSection === 'status-line' && (
              <div data-testid="settings-section-status-line" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Symbol information</div>
                  <SettingToggleRow
                    label="Symbol name"
                    checked={chartSettings.statusShowSymbol}
                    onChange={(v) => applyAndPersist({ statusShowSymbol: v })}
                    testId="setting-status-symbol"
                  />
                  <SettingToggleRow
                    label="Exchange / provider"
                    checked={chartSettings.statusShowExchange}
                    onChange={(v) => applyAndPersist({ statusShowExchange: v })}
                    testId="setting-status-exchange"
                  />
                  <SettingToggleRow
                    label="Instrument description"
                    checked={chartSettings.statusShowDescription}
                    onChange={(v) => applyAndPersist({ statusShowDescription: v })}
                    testId="setting-status-description"
                  />
                  <SettingToggleRow
                    label="Market type"
                    checked={chartSettings.statusShowMarketType}
                    onChange={(v) => applyAndPersist({ statusShowMarketType: v })}
                    testId="setting-status-market-type"
                  />
                  <SettingToggleRow
                    label="Timeframe"
                    checked={chartSettings.statusShowTimeframe}
                    onChange={(v) => applyAndPersist({ statusShowTimeframe: v })}
                    testId="setting-status-timeframe"
                  />
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Price information</div>
                  <SettingToggleRow
                    label="OHLC values"
                    checked={chartSettings.statusShowOhlc}
                    onChange={(v) => applyAndPersist({ statusShowOhlc: v })}
                    testId="setting-status-ohlc"
                  />
                  <SettingToggleRow
                    label="Current price (Close)"
                    checked={chartSettings.statusShowCurrentPrice}
                    onChange={(v) => applyAndPersist({ statusShowCurrentPrice: v })}
                    testId="setting-status-current-price"
                  />
                  <SettingToggleRow
                    label="Price change"
                    checked={chartSettings.statusShowPriceChange}
                    onChange={(v) => applyAndPersist({ statusShowPriceChange: v })}
                    testId="setting-status-price-change"
                  />
                  <SettingToggleRow
                    label="Percentage change"
                    checked={chartSettings.statusShowPercentChange}
                    onChange={(v) => applyAndPersist({ statusShowPercentChange: v })}
                    testId="setting-status-percent-change"
                  />
                  <SettingToggleRow
                    label="LIVE / connection status"
                    checked={chartSettings.statusShowLiveStatus}
                    onChange={(v) => applyAndPersist({ statusShowLiveStatus: v })}
                    testId="setting-status-live"
                  />
                  <SettingToggleRow
                    label="Volume value"
                    checked={chartSettings.statusShowVolume}
                    onChange={(v) => applyAndPersist({ statusShowVolume: v })}
                    testId="setting-status-volume"
                  />
                  <SettingToggleRow
                    label="Volume unit"
                    checked={chartSettings.statusShowVolumeUnit}
                    disabled={!chartSettings.statusShowVolume}
                    onChange={(v) => applyAndPersist({ statusShowVolumeUnit: v })}
                    testId="setting-status-volume-unit"
                  />
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Additional information</div>
                  <SettingToggleRow
                    label="Indicator titles"
                    checked={chartSettings.statusShowIndicatorTitles}
                    onChange={(v) => applyAndPersist({ statusShowIndicatorTitles: v })}
                    testId="setting-status-ind-titles"
                  />
                  <SettingToggleRow
                    label="Indicator inputs"
                    checked={chartSettings.statusShowIndicatorInputs}
                    onChange={(v) => applyAndPersist({ statusShowIndicatorInputs: v })}
                    testId="setting-status-ind-inputs"
                  />
                  <SettingToggleRow
                    label="Indicator values"
                    checked={chartSettings.statusShowIndicatorValues}
                    onChange={(v) => applyAndPersist({ statusShowIndicatorValues: v })}
                    testId="setting-status-ind-values"
                  />
                  <SettingToggleRow
                    label="Bid/Ask values"
                    checked={false}
                    disabled
                    onChange={() => {}}
                    testId="setting-status-bid-ask"
                    hint="No L1 quote feed connected"
                  />
                </div>
              </div>
            )}

            {/* 3. SCALES AND LINES */}
            {activeSection === 'scales' && (
              <div data-testid="settings-section-scales" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Price scale</div>
                  <SettingSelectRow
                    label="Price scale position"
                    value={chartSettings.priceScalePosition}
                    testId="setting-price-scale-position"
                    options={[
                      { value: 'right', label: 'Right' },
                      { value: 'left', label: 'Left' },
                      { value: 'both', label: 'Both' },
                      { value: 'none', label: 'None (Hidden)' },
                    ]}
                    onChange={(val) =>
                      applyAndPersist({
                        priceScalePosition: val as PriceScalePosition,
                        rightPriceScaleVisible: val === 'right' || val === 'both',
                      })
                    }
                  />
                  <SettingToggleRow
                    label="Auto scale (Fits data to screen)"
                    checked={chartSettings.autoScale}
                    onChange={(v) => applyAndPersist({ autoScale: v })}
                    testId="setting-auto-scale"
                  />
                  <SettingToggleRow
                    label="Lock price scale (disable vertical drag zoom)"
                    checked={chartSettings.lockPriceScale}
                    onChange={(v) => applyAndPersist({ lockPriceScale: v })}
                    testId="setting-lock-price-scale"
                  />
                  <SettingToggleRow
                    label="Invert price scale"
                    checked={chartSettings.invertPriceScale}
                    onChange={(v) => applyAndPersist({ invertPriceScale: v })}
                    testId="setting-invert-price-scale"
                  />
                  <SettingSelectRow
                    label="Scale mode"
                    value={chartSettings.priceScaleMode}
                    testId="setting-scale-mode"
                    options={[
                      { value: 'regular', label: 'Regular (Linear)' },
                      { value: 'logarithmic', label: 'Logarithmic' },
                      { value: 'percentage', label: 'Percentage' },
                      { value: 'indexed100', label: 'Indexed to 100' },
                    ]}
                    onChange={(val) => {
                      const mode: PriceScaleModeId =
                        val === 'LOG' ? 'logarithmic' : val === 'LINEAR' ? 'regular' : (val as PriceScaleModeId);
                      applyAndPersist({
                        priceScaleMode: mode,
                        logScale: mode === 'logarithmic',
                      });
                    }}
                  />
                  <div className="tv-setting-row">
                    <span>Top / Bottom Scale Margins ({Math.round(chartSettings.scaleMarginTop * 100)}% / {Math.round(chartSettings.scaleMarginBottom * 100)}%)</span>
                    <div className="tv-setting-controls">
                      <input
                        type="number"
                        className="tv-setting-input narrow"
                        data-testid="setting-scale-margin-top"
                        min={0}
                        max={40}
                        step={1}
                        value={Math.round(chartSettings.scaleMarginTop * 100)}
                        onChange={(e) =>
                          applyAndPersist({
                            scaleMarginTop: Math.max(0, Math.min(0.4, Number(e.target.value) / 100)),
                          })
                        }
                      />
                      <input
                        type="number"
                        className="tv-setting-input narrow"
                        data-testid="setting-scale-margin-bottom"
                        min={0}
                        max={40}
                        step={1}
                        value={Math.round(chartSettings.scaleMarginBottom * 100)}
                        onChange={(e) =>
                          applyAndPersist({
                            scaleMarginBottom: Math.max(0, Math.min(0.4, Number(e.target.value) / 100)),
                          })
                        }
                      />
                    </div>
                  </div>
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Time scale</div>
                  <SettingToggleRow
                    label="Show time axis"
                    checked={chartSettings.timeScaleVisible}
                    onChange={(v) => applyAndPersist({ timeScaleVisible: v })}
                    testId="setting-time-scale-visible"
                  />
                  <SettingToggleRow
                    label="Show date labels"
                    checked={chartSettings.showDateLabels}
                    disabled={!chartSettings.timeScaleVisible}
                    onChange={(v) => applyAndPersist({ showDateLabels: v })}
                    testId="setting-show-date-labels"
                  />
                  <SettingToggleRow
                    label="Show time labels"
                    checked={chartSettings.showTimeLabels}
                    disabled={!chartSettings.timeScaleVisible}
                    onChange={(v) => applyAndPersist({ showTimeLabels: v })}
                    testId="setting-show-time-labels"
                  />
                  <SettingToggleRow
                    label="Show seconds when timeframe supports it"
                    checked={chartSettings.showSecondsOnAxis}
                    disabled={!chartSettings.timeScaleVisible}
                    onChange={(v) => applyAndPersist({ showSecondsOnAxis: v })}
                    testId="setting-show-seconds"
                  />
                  <SettingToggleRow
                    label="Show session breaks (UTC 00:00)"
                    checked={chartSettings.showSessionBreaks}
                    onChange={(v) => applyAndPersist({ showSessionBreaks: v })}
                    testId="setting-show-session-breaks"
                  />
                  <SettingToggleRow
                    label="Period Separators (Master)"
                    checked={chartSettings.showPeriodSeparators}
                    onChange={(v) => applyAndPersist({ showPeriodSeparators: v })}
                    testId="setting-period-separators"
                  />
                  <SettingToggleRow
                    label="Month Vertical Line (V)"
                    checked={chartSettings.showMonthVertical}
                    disabled={!chartSettings.showPeriodSeparators}
                    onChange={(v) => applyAndPersist({ showMonthVertical: v })}
                    testId="setting-month-vertical"
                  />
                  <SettingToggleRow
                    label="Month Open Horizontal Line (H)"
                    checked={chartSettings.showMonthHorizontal}
                    disabled={!chartSettings.showPeriodSeparators}
                    onChange={(v) => applyAndPersist({ showMonthHorizontal: v, showMonthOpen: v })}
                    testId="setting-month-open"
                  />

                  <SettingToggleRow
                    label="Week Vertical Line (V)"
                    checked={chartSettings.showWeekVertical}
                    disabled={!chartSettings.showPeriodSeparators}
                    onChange={(v) => applyAndPersist({ showWeekVertical: v })}
                    testId="setting-week-vertical"
                  />
                  <SettingToggleRow
                    label="Week Open Horizontal Line (H)"
                    checked={chartSettings.showWeekHorizontal}
                    disabled={!chartSettings.showPeriodSeparators}
                    onChange={(v) => applyAndPersist({ showWeekHorizontal: v, showWeekOpen: v })}
                    testId="setting-week-open"
                  />

                  <SettingToggleRow
                    label="Day Vertical Line (V)"
                    checked={chartSettings.showDayVertical}
                    disabled={!chartSettings.showPeriodSeparators}
                    onChange={(v) => applyAndPersist({ showDayVertical: v })}
                    testId="setting-day-vertical"
                  />
                  <SettingToggleRow
                    label="Day Open Horizontal Line (H)"
                    checked={chartSettings.showDayHorizontal}
                    disabled={!chartSettings.showPeriodSeparators}
                    onChange={(v) => applyAndPersist({ showDayHorizontal: v, showDayOpen: v })}
                    testId="setting-day-open"
                  />
                  <SettingSelectRow
                    label="Timezone"
                    value={chartSettings.timezone}
                    testId="setting-scales-timezone"
                    options={TIMEZONE_OPTIONS}
                    onChange={(val) => applyAndPersist({ timezone: val as ChartTimezoneId })}
                  />
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Day, Week &amp; Month Breaks (All Periods)</div>
                  <SettingToggleRow
                    label="Day Break"
                    checked={chartSettings.showDayBreak}
                    onChange={(v) => applyAndPersist({ showDayBreak: v })}
                    testId="setting-day-break"
                  >
                    <TradingViewColorPicker
                      color={chartSettings.dayBreakColor}
                      showOpacity={false}
                      disabled={!chartSettings.showDayBreak}
                      testId="setting-day-break-color"
                      ariaLabel="Day Break line color"
                      onApply={(hex) => applyAndPersist({ dayBreakColor: hex })}
                    />
                    <LineWidthStepper
                      value={chartSettings.dayBreakWidth}
                      disabled={!chartSettings.showDayBreak}
                      testIdPrefix="setting-day-break-width"
                      ariaLabel="Day Break line width"
                      onChange={(w) => applyAndPersist({ dayBreakWidth: w })}
                    />
                    <select
                      className="tv-setting-select"
                      style={{ minWidth: 90, height: 26, fontSize: 12, padding: '0 6px' }}
                      data-testid="setting-day-break-style"
                      value={chartSettings.dayBreakStyle}
                      disabled={!chartSettings.showDayBreak}
                      onChange={(e) =>
                        applyAndPersist({ dayBreakStyle: e.target.value as ChartLineStyleId })
                      }
                    >
                      {LINE_STYLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </SettingToggleRow>

                  <SettingToggleRow
                    label="Week Break"
                    checked={chartSettings.showWeekBreak}
                    onChange={(v) => applyAndPersist({ showWeekBreak: v })}
                    testId="setting-week-break"
                  >
                    <TradingViewColorPicker
                      color={chartSettings.weekBreakColor}
                      showOpacity={false}
                      disabled={!chartSettings.showWeekBreak}
                      testId="setting-week-break-color"
                      ariaLabel="Week Break line color"
                      onApply={(hex) => applyAndPersist({ weekBreakColor: hex })}
                    />
                    <LineWidthStepper
                      value={chartSettings.weekBreakWidth}
                      disabled={!chartSettings.showWeekBreak}
                      testIdPrefix="setting-week-break-width"
                      ariaLabel="Week Break line width"
                      onChange={(w) => applyAndPersist({ weekBreakWidth: w })}
                    />
                    <select
                      className="tv-setting-select"
                      style={{ minWidth: 90, height: 26, fontSize: 12, padding: '0 6px' }}
                      data-testid="setting-week-break-style"
                      value={chartSettings.weekBreakStyle}
                      disabled={!chartSettings.showWeekBreak}
                      onChange={(e) =>
                        applyAndPersist({ weekBreakStyle: e.target.value as ChartLineStyleId })
                      }
                    >
                      {LINE_STYLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </SettingToggleRow>

                  <SettingToggleRow
                    label="Month Break"
                    checked={chartSettings.showMonthBreak}
                    onChange={(v) => applyAndPersist({ showMonthBreak: v })}
                    testId="setting-month-break"
                  >
                    <TradingViewColorPicker
                      color={chartSettings.monthBreakColor}
                      showOpacity={false}
                      disabled={!chartSettings.showMonthBreak}
                      testId="setting-month-break-color"
                      ariaLabel="Month Break line color"
                      onApply={(hex) => applyAndPersist({ monthBreakColor: hex })}
                    />
                    <LineWidthStepper
                      value={chartSettings.monthBreakWidth}
                      disabled={!chartSettings.showMonthBreak}
                      testIdPrefix="setting-month-break-width"
                      ariaLabel="Month Break line width"
                      onChange={(w) => applyAndPersist({ monthBreakWidth: w })}
                    />
                    <select
                      className="tv-setting-select"
                      style={{ minWidth: 90, height: 26, fontSize: 12, padding: '0 6px' }}
                      data-testid="setting-month-break-style"
                      value={chartSettings.monthBreakStyle}
                      disabled={!chartSettings.showMonthBreak}
                      onChange={(e) =>
                        applyAndPersist({ monthBreakStyle: e.target.value as ChartLineStyleId })
                      }
                    >
                      {LINE_STYLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </SettingToggleRow>
                  <SettingSelectRow
                    label="Timezone"
                    value={chartSettings.timezone}
                    testId="setting-scales-timezone"
                    options={TIMEZONE_OPTIONS}
                    onChange={(val) => applyAndPersist({ timezone: val as ChartTimezoneId })}
                  />
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Grid lines</div>
                  <SettingToggleRow
                    label="Master grid lines"
                    checked={chartSettings.showGrid}
                    onChange={(v) => applyAndPersist({ showGrid: v })}
                    testId="setting-show-grid"
                  />
                  <SettingToggleRow
                    label="Horizontal grid lines"
                    checked={chartSettings.showHorizontalGrid}
                    disabled={!chartSettings.showGrid}
                    onChange={(v) => applyAndPersist({ showHorizontalGrid: v })}
                    testId="setting-show-horizontal-grid"
                  />
                  <SettingToggleRow
                    label="Vertical grid lines"
                    checked={chartSettings.showVerticalGrid}
                    disabled={!chartSettings.showGrid}
                    onChange={(v) => applyAndPersist({ showVerticalGrid: v })}
                    testId="setting-show-vertical-grid"
                  />
                  <div className="tv-setting-row">
                    <span>Grid color &amp; line style</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.gridColor}
                        opacity={chartSettings.gridOpacity}
                        testId="setting-grid-color"
                        ariaLabel="Grid color"
                        onApply={(hex, op) =>
                          applyAndPersist({ gridColor: hex, gridOpacity: op })
                        }
                      />
                      <select
                        className="tv-setting-select"
                        style={{ minWidth: 110 }}
                        data-testid="setting-grid-line-style"
                        value={chartSettings.gridLineStyle}
                        onChange={(e) =>
                          applyAndPersist({ gridLineStyle: e.target.value as ChartLineStyleId })
                        }
                      >
                        {LINE_STYLE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Price lines &amp; Crosshair</div>
                  <SettingToggleRow
                    label="Current price line"
                    checked={chartSettings.showCurrentPriceLine}
                    onChange={(v) => applyAndPersist({ showCurrentPriceLine: v })}
                    testId="setting-current-price-line"
                  />
                  <SettingToggleRow
                    label="Previous close price line"
                    checked={chartSettings.showPreviousCloseLine}
                    onChange={(v) => applyAndPersist({ showPreviousCloseLine: v })}
                    testId="setting-prev-close-line"
                  />
                  <SettingToggleRow
                    label="High and low price labels"
                    checked={chartSettings.showHighLowPriceLabels !== false}
                    onChange={(v) => applyAndPersist({ showHighLowPriceLabels: v })}
                    testId="setting-show-high-low-labels"
                  />
                  <SettingToggleRow
                    label="Crosshair visibility"
                    checked={chartSettings.showCrosshair}
                    onChange={(v) => applyAndPersist({ showCrosshair: v })}
                    testId="setting-show-crosshair"
                  >
                    <TradingViewColorPicker
                      color={chartSettings.crosshairColor}
                      showOpacity={false}
                      disabled={!chartSettings.showCrosshair}
                      testId="setting-crosshair-color"
                      ariaLabel="Crosshair color"
                      onApply={(hex) => applyAndPersist({ crosshairColor: hex })}
                    />
                    <select
                      className="tv-setting-select"
                      style={{ minWidth: 110 }}
                      disabled={!chartSettings.showCrosshair}
                      data-testid="setting-crosshair-line-style"
                      value={chartSettings.crosshairLineStyle}
                      onChange={(e) =>
                        applyAndPersist({ crosshairLineStyle: e.target.value as ChartLineStyleId })
                      }
                    >
                      {LINE_STYLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </SettingToggleRow>
                  <SettingToggleRow
                    label="Crosshair price/time labels"
                    checked={chartSettings.crosshairLabelsVisible}
                    disabled={!chartSettings.showCrosshair}
                    onChange={(v) => applyAndPersist({ crosshairLabelsVisible: v })}
                    testId="setting-crosshair-labels"
                  />
                </div>
              </div>
            )}

            {/* 4. CANVAS */}
            {activeSection === 'canvas' && (
              <div data-testid="settings-section-canvas" className="tv-settings-group">
                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Chart basic styles</div>
                  <div className="tv-setting-row">
                    <span>Background</span>
                    <div className="tv-setting-controls">
                      <select
                        className="tv-setting-select"
                        style={{ minWidth: 110 }}
                        data-testid="setting-background-type"
                        value={chartSettings.backgroundType}
                        onChange={(e) =>
                          applyAndPersist({
                            backgroundType: e.target.value as CanvasBackgroundType,
                          })
                        }
                      >
                        <option value="solid">Solid</option>
                        <option value="gradient">Gradient</option>
                      </select>
                      {chartSettings.backgroundType === 'solid' ? (
                        <TradingViewColorPicker
                          color={chartSettings.backgroundColor}
                          showOpacity={false}
                          testId="setting-background-color"
                          ariaLabel="Background color"
                          onApply={(hex) => applyAndPersist({ backgroundColor: hex })}
                        />
                      ) : (
                        <>
                          <TradingViewColorPicker
                            color={chartSettings.backgroundGradientTopColor}
                            showOpacity={false}
                            testId="setting-background-gradient-top"
                            ariaLabel="Gradient top color"
                            onApply={(hex) =>
                              applyAndPersist({ backgroundGradientTopColor: hex })
                            }
                          />
                          <TradingViewColorPicker
                            color={chartSettings.backgroundGradientBottomColor}
                            showOpacity={false}
                            testId="setting-background-gradient-bottom"
                            ariaLabel="Gradient bottom color"
                            onApply={(hex) =>
                              applyAndPersist({ backgroundGradientBottomColor: hex })
                            }
                          />
                        </>
                      )}
                    </div>
                  </div>

                  <SettingToggleRow
                    label="Horizontal grid lines"
                    checked={chartSettings.showHorizontalGrid}
                    onChange={(v) => applyAndPersist({ showHorizontalGrid: v, showGrid: v || chartSettings.showVerticalGrid })}
                    testId="setting-canvas-hgrid"
                  />
                  <SettingToggleRow
                    label="Vertical grid lines"
                    checked={chartSettings.showVerticalGrid}
                    onChange={(v) => applyAndPersist({ showVerticalGrid: v, showGrid: v || chartSettings.showHorizontalGrid })}
                    testId="setting-canvas-vgrid"
                  />
                  <div className="tv-setting-row">
                    <span>Grid color &amp; opacity</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.gridColor}
                        opacity={chartSettings.gridOpacity}
                        testId="setting-canvas-grid-color"
                        ariaLabel="Canvas grid color"
                        onApply={(hex, op) =>
                          applyAndPersist({ gridColor: hex, gridOpacity: op })
                        }
                      />
                    </div>
                  </div>

                  <SettingToggleRow
                    label="Crosshair"
                    checked={chartSettings.showCrosshair}
                    onChange={(v) => applyAndPersist({ showCrosshair: v })}
                    testId="setting-canvas-crosshair"
                  >
                    <TradingViewColorPicker
                      color={chartSettings.crosshairColor}
                      showOpacity={false}
                      disabled={!chartSettings.showCrosshair}
                      testId="setting-canvas-crosshair-color"
                      ariaLabel="Canvas crosshair color"
                      onApply={(hex) => applyAndPersist({ crosshairColor: hex })}
                    />
                    <select
                      className="tv-setting-select"
                      style={{ minWidth: 110 }}
                      disabled={!chartSettings.showCrosshair}
                      data-testid="setting-canvas-crosshair-style"
                      value={chartSettings.crosshairLineStyle}
                      onChange={(e) =>
                        applyAndPersist({ crosshairLineStyle: e.target.value as ChartLineStyleId })
                      }
                    >
                      {LINE_STYLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </SettingToggleRow>

                  <SettingToggleRow
                    label="Watermark"
                    checked={chartSettings.watermarkVisible}
                    onChange={(v) => applyAndPersist({ watermarkVisible: v })}
                    testId="setting-watermark-visible"
                  >
                    <input
                      type="text"
                      className="tv-setting-input"
                      style={{ minWidth: 130, width: 130 }}
                      placeholder={selectedSymbol}
                      disabled={!chartSettings.watermarkVisible}
                      data-testid="setting-watermark-text"
                      value={chartSettings.watermarkText}
                      onChange={(e) => applyAndPersist({ watermarkText: e.target.value })}
                    />
                    <TradingViewColorPicker
                      color={chartSettings.watermarkColor}
                      opacity={chartSettings.watermarkOpacity}
                      disabled={!chartSettings.watermarkVisible}
                      testId="setting-watermark-color"
                      ariaLabel="Watermark color"
                      onApply={(hex, op) =>
                        applyAndPersist({ watermarkColor: hex, watermarkOpacity: op })
                      }
                    />
                  </SettingToggleRow>
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Scales</div>
                  <div className="tv-setting-row">
                    <span>Scale text</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.scaleTextColor}
                        showOpacity={false}
                        testId="setting-scale-text-color"
                        ariaLabel="Scale text color"
                        onApply={(hex) => applyAndPersist({ scaleTextColor: hex })}
                      />
                      <select
                        className="tv-setting-select"
                        style={{ minWidth: 96 }}
                        data-testid="setting-scale-text-size"
                        value={String(chartSettings.scaleTextSize)}
                        onChange={(e) =>
                          applyAndPersist({ scaleTextSize: Number(e.target.value) })
                        }
                      >
                        {[9, 10, 11, 12, 13, 14, 16].map((sz) => (
                          <option key={sz} value={String(sz)}>
                            {sz} px
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <SettingToggleRow
                    label="Scale lines"
                    checked={chartSettings.scaleLineVisible}
                    onChange={(v) => applyAndPersist({ scaleLineVisible: v })}
                    testId="setting-scale-line-visible"
                  >
                    <TradingViewColorPicker
                      color={chartSettings.scaleLineColor}
                      showOpacity={false}
                      disabled={!chartSettings.scaleLineVisible}
                      testId="setting-scale-line-color"
                      ariaLabel="Scale line color"
                      onApply={(hex) => applyAndPersist({ scaleLineColor: hex })}
                    />
                  </SettingToggleRow>
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Buttons</div>
                  <SettingSelectRow
                    label="Navigation controls"
                    value={chartSettings.navButtonsVisibility}
                    testId="setting-nav-buttons"
                    options={[
                      { value: 'always', label: 'Always visible' },
                      { value: 'hover', label: 'Visible on mouse hover' },
                      { value: 'hidden', label: 'Hidden' },
                    ]}
                    onChange={(val) =>
                      applyAndPersist({
                        navButtonsVisibility: val as ChartButtonsVisibility,
                      })
                    }
                  />
                  <div style={{ fontSize: 11.5, color: '#868993' }}>
                    Mouse-wheel zoom and click-drag panning remain enabled in all button modes.
                  </div>
                </div>
              </div>
            )}

            {/* 5. TRADING */}
            {activeSection === 'trading' && (
              <div data-testid="settings-section-trading" className="tv-settings-group">
                <div
                  className="tv-settings-banner"
                  data-testid="trading-connection-banner"
                  style={{
                    background: 'rgba(41, 98, 255, 0.08)',
                    borderColor: 'rgba(41, 98, 255, 0.3)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <Wallet size={18} color="#2962ff" style={{ flexShrink: 0, marginTop: 2 }} />
                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                      <strong style={{ fontSize: '12px' }}>Paper Trading Connected</strong>
                      <span
                        style={{
                          fontSize: '9.5px',
                          background: 'rgba(34, 197, 94, 0.15)',
                          color: '#22c55e',
                          border: '1px solid rgba(34, 197, 94, 0.3)',
                          padding: '1px 5px',
                          borderRadius: '3px',
                          fontWeight: 600,
                        }}
                      >
                        SIMULATED EXECUTION ACTIVE
                      </span>
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-secondary)', lineHeight: 1.4, marginBottom: 8 }}>
                      Balance: <strong>${paperAccount.balance.toLocaleString('en-US', { minimumFractionDigits: 2 })} USD</strong>
                      {' · '}Equity: <strong>${paperAccount.equity.toLocaleString('en-US', { minimumFractionDigits: 2 })} USD</strong>.
                      The checkboxes below directly control the visibility of instant buy/sell buttons, position lines, working orders, stop-loss / take-profit labels, and execution markers on your chart.
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        data-testid="trading-settings-open-panel-btn"
                        onClick={() => {
                          setPaperBottomPanelOpen(true);
                          setSettingsModalOpen(false);
                        }}
                        style={{
                          background: '#2962ff',
                          color: '#ffffff',
                          border: 'none',
                          borderRadius: '4px',
                          padding: '4px 10px',
                          fontSize: '11px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Open Paper Trading Panel
                      </button>
                    </div>
                  </div>
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Buttons &amp; Account Overlays</div>
                  <SettingToggleRow
                    label="Buy / Sell buttons"
                    checked={chartSettings.tradingShowBuySellButtons}
                    onChange={(v) => applyAndPersist({ tradingShowBuySellButtons: v })}
                    testId="setting-trading-buy-sell"
                  />
                  <SettingToggleRow
                    label="Open positions"
                    checked={chartSettings.tradingShowOpenPositions}
                    onChange={(v) => applyAndPersist({ tradingShowOpenPositions: v })}
                    testId="setting-trading-positions"
                  />
                  <SettingToggleRow
                    label="Pending orders"
                    checked={chartSettings.tradingShowPendingOrders}
                    onChange={(v) => applyAndPersist({ tradingShowPendingOrders: v })}
                    testId="setting-trading-orders"
                  />
                  <SettingToggleRow
                    label="Executed trades"
                    checked={chartSettings.tradingShowExecutedTrades}
                    onChange={(v) => {
                      useAppStore.getState().setHistoricalTradeLevelsVisible(v);
                      applyAndPersist({ tradingShowExecutedTrades: v });
                    }}
                    testId="setting-trading-executed"
                  />
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Lines &amp; Labels</div>
                  <SettingToggleRow
                    label="Order lines"
                    checked={chartSettings.tradingShowOrderLines}
                    onChange={(v) => applyAndPersist({ tradingShowOrderLines: v })}
                    testId="setting-trading-order-lines"
                  />
                  <SettingToggleRow
                    label="Position lines"
                    checked={chartSettings.tradingShowPositionLines}
                    onChange={(v) => applyAndPersist({ tradingShowPositionLines: v })}
                    testId="setting-trading-position-lines"
                  />
                  <SettingToggleRow
                    label="Stop-loss lines"
                    checked={chartSettings.tradingShowStopLossLines}
                    onChange={(v) => applyAndPersist({ tradingShowStopLossLines: v })}
                    testId="setting-trading-sl-lines"
                  />
                  <SettingToggleRow
                    label="Take-profit lines"
                    checked={chartSettings.tradingShowTakeProfitLines}
                    onChange={(v) => applyAndPersist({ tradingShowTakeProfitLines: v })}
                    testId="setting-trading-tp-lines"
                  />
                  <SettingToggleRow
                    label="Average entry price"
                    checked={chartSettings.tradingShowAvgEntryPrice}
                    onChange={(v) => applyAndPersist({ tradingShowAvgEntryPrice: v })}
                    testId="setting-trading-avg-entry"
                  />
                  <SettingToggleRow
                    label="Position quantity"
                    checked={chartSettings.tradingShowPositionQty}
                    onChange={(v) => applyAndPersist({ tradingShowPositionQty: v })}
                    testId="setting-trading-qty"
                  />
                  <SettingToggleRow
                    label="Unrealized P&L"
                    checked={chartSettings.tradingShowUnrealizedPnl}
                    onChange={(v) => applyAndPersist({ tradingShowUnrealizedPnl: v })}
                    testId="setting-trading-pnl"
                  />
                  <SettingToggleRow
                    label="Order labels"
                    checked={chartSettings.tradingShowOrderLabels}
                    onChange={(v) => applyAndPersist({ tradingShowOrderLabels: v })}
                    testId="setting-trading-order-labels"
                  />
                  <SettingToggleRow
                    label="Execution markers"
                    checked={chartSettings.tradingShowExecutionMarkers}
                    onChange={(v) => {
                      useAppStore.getState().setHistoricalTradeLevelsVisible(v);
                      applyAndPersist({ tradingShowExecutionMarkers: v });
                    }}
                    testId="setting-trading-exec-markers"
                  />
                </div>
              </div>
            )}

            {/* 6. ALERTS */}
            {activeSection === 'alerts' && (
              <div data-testid="settings-section-alerts" className="tv-settings-group">
                <div className="tv-settings-banner" data-testid="alerts-engine-banner">
                  <Info size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                  <div>
                    <strong>Alert Engine Not Connected:</strong> No local or server-side price alert
                    evaluator is active yet. Alert chart preferences are persisted per user without
                    generating synthetic alert triggers.
                  </div>
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Alert Visibility</div>
                  <SettingToggleRow
                    label="Alert markers on chart"
                    checked={chartSettings.alertsShowMarkers}
                    onChange={(v) => applyAndPersist({ alertsShowMarkers: v })}
                    testId="setting-alerts-markers"
                  />
                  <SettingToggleRow
                    label="Alert labels"
                    checked={chartSettings.alertsShowLabels}
                    onChange={(v) => applyAndPersist({ alertsShowLabels: v })}
                    testId="setting-alerts-labels"
                  />
                  <SettingToggleRow
                    label="Alert price lines"
                    checked={chartSettings.alertsShowPriceLines}
                    onChange={(v) => applyAndPersist({ alertsShowPriceLines: v })}
                    testId="setting-alerts-lines"
                  />
                  <SettingToggleRow
                    label="Alert trigger markers"
                    checked={chartSettings.alertsShowTriggerMarkers}
                    onChange={(v) => applyAndPersist({ alertsShowTriggerMarkers: v })}
                    testId="setting-alerts-triggers"
                  />
                  <SettingToggleRow
                    label="Active alerts"
                    checked={chartSettings.alertsShowActive}
                    onChange={(v) => applyAndPersist({ alertsShowActive: v })}
                    testId="setting-alerts-active"
                  />
                  <SettingToggleRow
                    label="Expired alerts"
                    checked={chartSettings.alertsShowExpired}
                    onChange={(v) => applyAndPersist({ alertsShowExpired: v })}
                    testId="setting-alerts-expired"
                  />
                  <SettingToggleRow
                    label="Alert notification visibility"
                    checked={chartSettings.alertsNotificationsVisible}
                    onChange={(v) => applyAndPersist({ alertsNotificationsVisible: v })}
                    testId="setting-alerts-notifications"
                  />
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Appearance</div>
                  <div className="tv-setting-row">
                    <span>Alert marker color</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.alertsMarkerColor}
                        showOpacity={false}
                        testId="setting-alerts-color"
                        ariaLabel="Alert marker color"
                        onApply={(hex) => applyAndPersist({ alertsMarkerColor: hex })}
                      />
                    </div>
                  </div>
                  <SettingSelectRow
                    label="Alert line style"
                    value={chartSettings.alertsLineStyle}
                    testId="setting-alerts-line-style"
                    options={LINE_STYLE_OPTIONS}
                    onChange={(val) =>
                      applyAndPersist({ alertsLineStyle: val as ChartLineStyleId })
                    }
                  />
                </div>
              </div>
            )}

            {/* 7. EVENTS */}
            {activeSection === 'events' && (
              <div data-testid="settings-section-events" className="tv-settings-group">
                <div className="tv-settings-banner warn" data-testid="events-provider-banner">
                  <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                  <div>
                    <strong>Event Provider Not Connected:</strong> Neither {providerLabel} nor any
                    economic/corporate-action feed is connected. Insiderview will never draw fake
                    earnings, dividend, split, or economic markers.
                  </div>
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Calendar &amp; Corporate Events</div>
                  <SettingToggleRow
                    label="Economic events"
                    checked={chartSettings.eventsShowEconomic}
                    onChange={(v) => applyAndPersist({ eventsShowEconomic: v })}
                    testId="setting-events-economic"
                    hint="Provider unavailable"
                  />
                  <SettingToggleRow
                    label="Earnings"
                    checked={chartSettings.eventsShowEarnings}
                    onChange={(v) => applyAndPersist({ eventsShowEarnings: v })}
                    testId="setting-events-earnings"
                    hint="Not supported for crypto/forex"
                  />
                  <SettingToggleRow
                    label="Dividends"
                    checked={chartSettings.eventsShowDividends}
                    onChange={(v) => applyAndPersist({ eventsShowDividends: v })}
                    testId="setting-events-dividends"
                    hint="Not supported for crypto/forex"
                  />
                  <SettingToggleRow
                    label="Splits"
                    checked={chartSettings.eventsShowSplits}
                    onChange={(v) => applyAndPersist({ eventsShowSplits: v })}
                    testId="setting-events-splits"
                    hint="Not supported for crypto/forex"
                  />
                  <SettingToggleRow
                    label="Other supported instrument events"
                    checked={chartSettings.eventsShowOther}
                    onChange={(v) => applyAndPersist({ eventsShowOther: v })}
                    testId="setting-events-other"
                  />
                </div>

                <div className="tv-settings-group">
                  <div className="tv-settings-group-label">Display &amp; Styling</div>
                  <SettingToggleRow
                    label="Event markers visibility"
                    checked={chartSettings.eventsMarkersVisible}
                    onChange={(v) => applyAndPersist({ eventsMarkersVisible: v })}
                    testId="setting-events-markers"
                  />
                  <SettingToggleRow
                    label="Event labels"
                    checked={chartSettings.eventsLabelsVisible}
                    onChange={(v) => applyAndPersist({ eventsLabelsVisible: v })}
                    testId="setting-events-labels"
                  />
                  <div className="tv-setting-row">
                    <span>Event marker color</span>
                    <div className="tv-setting-controls">
                      <TradingViewColorPicker
                        color={chartSettings.eventsColor}
                        showOpacity={false}
                        testId="setting-events-color"
                        ariaLabel="Event marker color"
                        onApply={(hex) => applyAndPersist({ eventsColor: hex })}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Fixed Footer: Template Dropdown + Cancel + OK */}
        <div className="tv-settings-footer">
          <div className="tv-template-wrap" ref={templateWrapRef}>
            <button
              type="button"
              className="tv-template-btn"
              data-testid="settings-template-btn"
              onClick={() => {
                setTemplateMenuOpen((v) => !v);
                setPendingOverwriteConfirm(null);
              }}
            >
              <span>Template</span>
              <ChevronDown size={14} />
            </button>

            <button
              type="button"
              className="tv-template-btn"
              data-testid="setting-restore-defaults"
              onClick={handleRestoreDefaultsImmediate}
              title="Restore default chart settings"
            >
              <RotateCcw size={13} />
              <span>Defaults</span>
            </button>

            {templateMenuOpen && (
              <div className="tv-template-popover" data-testid="settings-template-menu">
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="text"
                    className="tv-setting-input"
                    style={{ minWidth: 0, flex: 1, height: 28, fontSize: 12 }}
                    placeholder="Save template as..."
                    data-testid="template-save-name-input"
                    value={newTemplateName}
                    onChange={(e) => setNewTemplateName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleSaveTemplate();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="tv-cp-btn apply"
                    data-testid="template-save-confirm-btn"
                    onClick={handleSaveTemplate}
                    title="Save current settings as template"
                  >
                    <Save size={12} />
                  </button>
                </div>

                {chartTemplates.length > 0 ? (
                  <div className="tv-template-list">
                    {chartTemplates.map((tpl) => (
                      <div
                        key={tpl.id}
                        className="tv-template-item"
                        data-testid={`template-row-${tpl.id}`}
                      >
                        {renamingId === tpl.id ? (
                          <input
                            type="text"
                            className="tv-setting-input"
                            style={{ minWidth: 0, flex: 1, height: 24, fontSize: 11.5 }}
                            value={renameDraft}
                            data-testid={`template-rename-input-${tpl.id}`}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && renameDraft.trim()) {
                                renameChartTemplate(tpl.id, renameDraft.trim());
                                setRenamingId(null);
                              }
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            data-testid={`template-apply-${tpl.id}`}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              textAlign: 'left',
                              background: 'transparent',
                              border: 'none',
                              color: '#E0E3EB',
                              cursor: 'pointer',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontSize: 12,
                            }}
                            onClick={() =>
                              setPendingOverwriteConfirm({
                                kind: 'apply',
                                id: tpl.id,
                                name: tpl.name,
                              })
                            }
                          >
                            {tpl.name}
                          </button>
                        )}

                        <div style={{ display: 'inline-flex', gap: 3 }}>
                          {renamingId === tpl.id ? (
                            <button
                              type="button"
                              aria-label="Confirm rename"
                              data-testid={`template-rename-save-${tpl.id}`}
                              onClick={() => {
                                if (renameDraft.trim()) {
                                  renameChartTemplate(tpl.id, renameDraft.trim());
                                }
                                setRenamingId(null);
                              }}
                              style={{ background: 'transparent', border: 'none', color: '#089981', cursor: 'pointer', padding: 2 }}
                            >
                              <Check size={13} />
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label="Rename template"
                              data-testid={`template-rename-${tpl.id}`}
                              onClick={() => {
                                setRenamingId(tpl.id);
                                setRenameDraft(tpl.name);
                              }}
                              style={{ background: 'transparent', border: 'none', color: '#868993', cursor: 'pointer', padding: 2 }}
                            >
                              <Pencil size={12} />
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label="Delete template"
                            data-testid={`template-delete-${tpl.id}`}
                            onClick={() => {
                              deleteChartTemplate(tpl.id);
                              if (pendingOverwriteConfirm?.kind === 'apply' && pendingOverwriteConfirm.id === tpl.id) {
                                setPendingOverwriteConfirm(null);
                              }
                            }}
                            style={{ background: 'transparent', border: 'none', color: '#F23645', cursor: 'pointer', padding: 2 }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: 11.5, color: '#868993', padding: '4px 2px' }}>
                    No saved templates yet.
                  </div>
                )}

                <button
                  type="button"
                  className="tv-template-btn"
                  style={{ height: 28, fontSize: 12, justifyContent: 'center' }}
                  data-testid="template-restore-defaults-btn"
                  onClick={() => setPendingOverwriteConfirm({ kind: 'defaults' })}
                >
                  <RotateCcw size={12} />
                  <span>Restore default settings...</span>
                </button>

                {pendingOverwriteConfirm && (
                  <div className="ctx-confirm-row" data-testid="template-overwrite-confirm">
                    <span>
                      {pendingOverwriteConfirm.kind === 'defaults'
                        ? 'Reset all settings to defaults?'
                        : `Apply "${pendingOverwriteConfirm.name}"?`}
                    </span>
                    <div className="ctx-confirm-actions">
                      <button
                        type="button"
                        className="tv-cp-btn cancel"
                        style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                        data-testid="template-confirm-cancel-btn"
                        onClick={() => setPendingOverwriteConfirm(null)}
                      >
                        No
                      </button>
                      <button
                        type="button"
                        className="tv-cp-btn apply"
                        style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                        data-testid="template-confirm-apply-btn"
                        onClick={() => {
                          if (pendingOverwriteConfirm.kind === 'defaults') {
                            handleRestoreDefaultsImmediate();
                          } else {
                            applyChartTemplate(pendingOverwriteConfirm.id);
                            setPendingOverwriteConfirm(null);
                            setTemplateMenuOpen(false);
                          }
                        }}
                      >
                        Yes
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className="tv-btn-cancel"
              data-testid="setting-cancel-btn"
              onClick={handleCancel}
            >
              Cancel
            </button>
            <button
              type="button"
              className="tv-btn-ok"
              data-testid="setting-done-btn"
              onClick={handleOk}
            >
              OK
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
