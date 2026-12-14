import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Maximize2, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { IndicatorConfig } from '../../types/market';
import { TradingViewColorPicker } from '../common/TradingViewColorPicker';

export type IndicatorSettingsTabId = 'options' | 'appearance' | 'view';

const VWAP_SOURCES: Array<{ id: string; label: string }> = [
  { id: 'hlc3', label: 'HLC3' },
  { id: 'close', label: 'Close' },
  { id: 'open', label: 'Open' },
  { id: 'high', label: 'High' },
  { id: 'low', label: 'Low' },
  { id: 'hl2', label: 'HL2' },
  { id: 'ohlc4', label: 'OHLC4' },
  { id: 'haOpen', label: 'Heikin Ashi Open' },
  { id: 'haHigh', label: 'Heikin Ashi High' },
  { id: 'haLow', label: 'Heikin Ashi Low' },
  { id: 'haClose', label: 'Heikin Ashi Close' },
];

const VWAP_PERIODS: Array<{ id: string; label: string }> = [
  { id: 'Session', label: 'Session' },
  { id: 'Daily', label: 'Daily' },
  { id: 'Weekly', label: 'Weekly' },
  { id: 'Monthly', label: 'Monthly' },
  { id: 'Quarterly', label: 'Quarterly' },
  { id: 'Yearly', label: 'Yearly' },
];

const TIMEZONES: Array<{ id: string; label: string }> = [
  { id: 'UTC', label: 'UTC' },
  { id: 'Exchange', label: 'Exchange' },
  { id: 'Asia/Kolkata', label: 'Asia/Kolkata (IST, UTC+5:30)' },
  { id: 'America/New_York', label: 'America/New_York (EST, UTC-5)' },
  { id: 'Europe/London', label: 'Europe/London (GMT, UTC+0)' },
];

const MTF_TIMEFRAMES: Array<{ id: NonNullable<IndicatorConfig['mtfTimeframe']>; label: string }> = [
  { id: 'chart', label: 'Same as chart' },
  { id: '5m', label: '5 Minutes (5m)' },
  { id: '15m', label: '15 Minutes (15m)' },
  { id: '30m', label: '30 Minutes (30m)' },
  { id: '1h', label: '1 Hour (1h)' },
  { id: '4h', label: '4 Hours (4h)' },
  { id: '1D', label: '1 Day (1D)' },
  { id: '1W', label: '1 Week (1W)' },
];

const LINE_WIDTHS = [1, 2, 3, 4] as const;
const LINE_STYLES = [
  { id: 'solid', label: 'Solid' },
  { id: 'dashed', label: 'Dashed' },
  { id: 'dotted', label: 'Dotted' },
] as const;

/** Segmented Line / Candles style switcher shared between CVD Options and Appearance tabs. */
function CvdChartStyleToggle({
  value,
  onChange,
  testIdPrefix,
  inputBg,
  inputBorder,
  textColor,
}: {
  value: IndicatorConfig['plotType'];
  onChange: (next: 'line' | 'candles') => void;
  testIdPrefix: string;
  inputBg: string;
  inputBorder: string;
  textColor: string;
}) {
  return (
    <div
      style={{
        display: 'inline-flex',
        padding: 2,
        borderRadius: 4,
        background: inputBg,
        border: `1px solid ${inputBorder}`,
        gap: 2,
      }}
    >
      {(
        [
          { id: 'line', label: 'Line' },
          { id: 'candles', label: 'Candles' },
        ] as const
      ).map((mode) => {
        const active = (value ?? 'line') === mode.id;
        return (
          <button
            key={mode.id}
            type="button"
            data-testid={`${testIdPrefix}-${mode.id}`}
            onClick={() => onChange(mode.id)}
            style={{
              padding: '4px 12px',
              borderRadius: 3,
              border: 'none',
              cursor: 'pointer',
              fontSize: 12,
              fontWeight: 600,
              background: active ? '#2962FF' : 'transparent',
              color: active ? '#FFFFFF' : textColor,
            }}
          >
            {mode.label}
          </button>
        );
      })}
    </div>
  );
}

export function getDefaultIndicatorConfig(typeId: string): Partial<IndicatorConfig> {
  if (typeId === 'vwap') {
    return {
      color: '#2962FF',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      source: 'hlc3',
      period: 'Session',
      resetTimezone: 'UTC',
      showLastValue: true,
      showName: true,
      params: {},
      bands: {
        band1Enabled: true,
        band1Mult: 1,
        band1Color: '#2962FF',
        band1Width: 1,
        band1Style: 'dashed',
        band2Enabled: true,
        band2Mult: 2,
        band2Color: '#2962FF',
        band2Width: 1,
        band2Style: 'dashed',
        band3Enabled: false,
        band3Mult: 3,
        band3Color: '#2962FF',
        band3Width: 1,
        band3Style: 'dashed',
        fillEnabled: false,
        fillColor: '#2962FF',
        fillOpacity: 0.08,
      },
      visibility: {
        seconds: true,
        minutes: { enabled: true, min: 1, max: 59 },
        hours: { enabled: true, min: 1, max: 24 },
        days: { enabled: true, min: 1, max: 366 },
        weeks: { enabled: true, min: 1, max: 52 },
        months: { enabled: true, min: 1, max: 12 },
      },
    };
  }
  if (typeId === 'cvd') {
    return {
      color: '#00BCD4',
      upColor: '#089981',
      downColor: '#F23645',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      resetTimezone: 'UTC',
      showLastValue: true,
      showName: true,
      params: { resetSession: 1, detectDivergence: 0, detectHidden: 1, lookback: 5 },
      visibility: {
        seconds: true,
        minutes: { enabled: true, min: 1, max: 59 },
        hours: { enabled: true, min: 1, max: 24 },
        days: { enabled: true, min: 1, max: 366 },
        weeks: { enabled: true, min: 1, max: 52 },
        months: { enabled: true, min: 1, max: 12 },
      },
    };
  }
  if (typeId === 'bar_delta') {
    return {
      color: '#089981',
      upColor: '#089981',
      downColor: '#F23645',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'candles',
      showLastValue: true,
      showName: true,
      params: {},
      visibility: {
        seconds: true,
        minutes: { enabled: true, min: 1, max: 59 },
        hours: { enabled: true, min: 1, max: 24 },
        days: { enabled: true, min: 1, max: 366 },
        weeks: { enabled: true, min: 1, max: 52 },
        months: { enabled: true, min: 1, max: 12 },
      },
    };
  }
  if (typeId === 'macd') {
    return {
      color: '#2962FF',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      source: 'close',
      showLastValue: true,
      showName: true,
      params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 },
      visibility: {
        seconds: true,
        minutes: { enabled: true, min: 1, max: 59 },
        hours: { enabled: true, min: 1, max: 24 },
        days: { enabled: true, min: 1, max: 366 },
        weeks: { enabled: true, min: 1, max: 52 },
        months: { enabled: true, min: 1, max: 12 },
      },
    };
  }
  if (typeId === 'bb') {
    return {
      color: '#8B5CF6',
      lineWidth: 1,
      lineStyle: 'solid',
      plotType: 'line',
      source: 'close',
      showLastValue: true,
      showName: true,
      params: { period: 20, stdDev: 2 },
      visibility: {
        seconds: true,
        minutes: { enabled: true, min: 1, max: 59 },
        hours: { enabled: true, min: 1, max: 24 },
        days: { enabled: true, min: 1, max: 366 },
        weeks: { enabled: true, min: 1, max: 52 },
        months: { enabled: true, min: 1, max: 12 },
      },
    };
  }
  if (typeId === 'supertrend') {
    return {
      color: '#10B981',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { period: 10, multiplier: 3 },
      visibility: {
        seconds: true,
        minutes: { enabled: true, min: 1, max: 59 },
        hours: { enabled: true, min: 1, max: 24 },
        days: { enabled: true, min: 1, max: 366 },
        weeks: { enabled: true, min: 1, max: 52 },
        months: { enabled: true, min: 1, max: 12 },
      },
    };
  }
  if (typeId === 'stoch') {
    return {
      color: '#8B5CF6',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { kPeriod: 14, dPeriod: 3, smoothK: 3 },
      visibility: {
        seconds: true,
        minutes: { enabled: true, min: 1, max: 59 },
        hours: { enabled: true, min: 1, max: 24 },
        days: { enabled: true, min: 1, max: 366 },
        weeks: { enabled: true, min: 1, max: 52 },
        months: { enabled: true, min: 1, max: 12 },
      },
    };
  }
  if (typeId === 'ichimoku') {
    return {
      color: '#3B82F6',
      lineWidth: 1,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { tenkanPeriod: 9, kijunPeriod: 26, senkouBPeriod: 52 },
      visibility: {
        seconds: true,
        minutes: { enabled: true, min: 1, max: 59 },
        hours: { enabled: true, min: 1, max: 24 },
        days: { enabled: true, min: 1, max: 366 },
        weeks: { enabled: true, min: 1, max: 52 },
        months: { enabled: true, min: 1, max: 12 },
      },
    };
  }
  if (typeId === 'pace_of_tape') {
    return {
      color: '#FACC15',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { lookback: 20 },
      visibility: {
        seconds: true,
        minutes: { enabled: true, min: 1, max: 59 },
        hours: { enabled: true, min: 1, max: 24 },
        days: { enabled: true, min: 1, max: 366 },
        weeks: { enabled: true, min: 1, max: 52 },
        months: { enabled: true, min: 1, max: 12 },
      },
    };
  }
  return {
    color: '#2962FF',
    lineWidth: 2,
    lineStyle: 'solid',
    plotType: 'line',
    source:
      typeId === 'sma' ||
      typeId === 'ema' ||
      typeId === 'wma' ||
      typeId === 'hma' ||
      typeId === 'rsi'
        ? 'close'
        : undefined,
    showLastValue: true,
    showName: true,
    params:
      typeId === 'volume' || typeId === 'bar_statistics' || typeId === 'obv' || typeId === 'pivot'
        ? {}
        : typeId === 'rsi' || typeId === 'atr' || typeId === 'adx'
          ? { period: 14 }
          : { period: 20 },
    visibility: {
      seconds: true,
      minutes: { enabled: true, min: 1, max: 59 },
      hours: { enabled: true, min: 1, max: 24 },
      days: { enabled: true, min: 1, max: 366 },
      weeks: { enabled: true, min: 1, max: 52 },
      months: { enabled: true, min: 1, max: 12 },
    },
  };
}

export const IndicatorSettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isIndicatorSettingsModalOpen);
  const editingIndicatorId = useAppStore((s) => s.editingIndicatorId);
  const indicators = useAppStore((s) => s.indicators);
  const updateIndicator = useAppStore((s) => s.updateIndicator);
  const closeIndicatorSettingsModal = useAppStore((s) => s.closeIndicatorSettingsModal);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';

  const indicator = indicators.find((ind) => ind.id === editingIndicatorId);

  const [activeTab, setActiveTab] = useState<IndicatorSettingsTabId>('options');
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [showTemplateDropdown, setShowTemplateDropdown] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  // Draft state initialized from current indicator
  const [draft, setDraft] = useState<IndicatorConfig | null>(null);
  const [showSourceDropdown, setShowSourceDropdown] = useState(false);
  const [showPeriodDropdown, setShowPeriodDropdown] = useState(false);
  const [showTimezoneDropdown, setShowTimezoneDropdown] = useState(false);
  const [showLineWidthDropdown, setShowLineWidthDropdown] = useState(false);
  const [showLineStyleDropdown, setShowLineStyleDropdown] = useState(false);

  useEffect(() => {
    if (isOpen && indicator) {
      const isVwapIndicator =
        indicator.typeId === 'vwap' || indicator.id.toLowerCase().includes('vwap');
      setDraft({
        ...indicator,
        mtfTimeframe: indicator.mtfTimeframe ?? 'chart',
        lineWidth: indicator.lineWidth ?? 2,
        lineStyle: indicator.lineStyle ?? 'solid',
        plotType: indicator.plotType ?? 'line',
        upColor: indicator.upColor ?? '#089981',
        downColor: indicator.downColor ?? '#F23645',
        source: indicator.source ?? (isVwapIndicator ? 'hlc3' : 'close'),
        period: indicator.period ?? 'Session',
        resetTimezone: indicator.resetTimezone ?? 'UTC',
        showLastValue: indicator.showLastValue ?? true,
        showName: indicator.showName ?? true,
        bands: {
          band1Enabled: indicator.bands?.band1Enabled ?? true,
          band1Mult: indicator.bands?.band1Mult ?? 1,
          band1Color: indicator.bands?.band1Color ?? '#2962FF',
          band1Width: indicator.bands?.band1Width ?? 1,
          band1Style: indicator.bands?.band1Style ?? 'dashed',
          band2Enabled: indicator.bands?.band2Enabled ?? true,
          band2Mult: indicator.bands?.band2Mult ?? 2,
          band2Color: indicator.bands?.band2Color ?? '#2962FF',
          band2Width: indicator.bands?.band2Width ?? 1,
          band2Style: indicator.bands?.band2Style ?? 'dashed',
          band3Enabled: indicator.bands?.band3Enabled ?? false,
          band3Mult: indicator.bands?.band3Mult ?? 3,
          band3Color: indicator.bands?.band3Color ?? '#2962FF',
          band3Width: indicator.bands?.band3Width ?? 1,
          band3Style: indicator.bands?.band3Style ?? 'dashed',
          fillEnabled: indicator.bands?.fillEnabled ?? false,
          fillColor: indicator.bands?.fillColor ?? '#2962FF',
          fillOpacity: indicator.bands?.fillOpacity ?? 0.08,
        },
        visibility: {
          seconds: indicator.visibility?.seconds ?? true,
          minutes: {
            enabled: indicator.visibility?.minutes?.enabled ?? true,
            min: indicator.visibility?.minutes?.min ?? 1,
            max: indicator.visibility?.minutes?.max ?? 59,
          },
          hours: {
            enabled: indicator.visibility?.hours?.enabled ?? true,
            min: indicator.visibility?.hours?.min ?? 1,
            max: indicator.visibility?.hours?.max ?? 24,
          },
          days: {
            enabled: indicator.visibility?.days?.enabled ?? true,
            min: indicator.visibility?.days?.min ?? 1,
            max: indicator.visibility?.days?.max ?? 366,
          },
          weeks: {
            enabled: indicator.visibility?.weeks?.enabled ?? true,
            min: indicator.visibility?.weeks?.min ?? 1,
            max: indicator.visibility?.weeks?.max ?? 52,
          },
          months: {
            enabled: indicator.visibility?.months?.enabled ?? true,
            min: indicator.visibility?.months?.min ?? 1,
            max: indicator.visibility?.months?.max ?? 12,
          },
        },
      });
      setActiveTab('options');
    } else {
      setPos(null);
    }
    // Only re-initialize draft when modal opens or switches to a different indicator id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, editingIndicatorId]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      const maxW = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const maxH = typeof window !== 'undefined' ? window.innerHeight : 800;
      const cardHeight = cardRef.current ? cardRef.current.offsetHeight : 520;
      const cardWidth = cardRef.current ? cardRef.current.offsetWidth : 440;
      const maxX = Math.max(10, maxW - cardWidth - 16);
      const maxY = Math.max(10, maxH - cardHeight - 16);
      setPos({
        x: Math.max(10, Math.min(maxX, dragRef.current.origX + dx)),
        y: Math.max(10, Math.min(maxY, dragRef.current.origY + dy)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  if (!isOpen || !indicator || !draft) {
    return null;
  }

  const isVwap = indicator.typeId === 'vwap' || indicator.id.toLowerCase().includes('vwap');
  const modalTitle = isVwap ? 'VWAP' : indicator.name || 'Indicator Settings';

  const themeColors = {
    cardBg: isDark ? '#1E222D' : '#FFFFFF',
    headerBg: isDark ? '#1E222D' : '#FFFFFF',
    border: isDark ? '#2A2E39' : '#E0E3EB',
    subBorder: isDark ? '#363A45' : '#D1D4DC',
    text: isDark ? '#E0E3EB' : '#131722',
    subText: isDark ? '#848E9C' : '#787B86',
    inputBg: isDark ? '#131722' : '#FFFFFF',
    inputBorder: isDark ? '#2A2E39' : '#D1D4DC',
    inputText: isDark ? '#E0E3EB' : '#131722',
    tabActiveIndicator: '#2962FF',
    tabActiveText: isDark ? '#FFFFFF' : '#131722',
    footerBg: isDark ? '#1E222D' : '#FFFFFF',
    btnBg: isDark ? '#2A2E39' : '#F0F3FA',
    btnText: isDark ? '#E0E3EB' : '#131722',
    btnBorder: isDark ? '#363A45' : '#D1D4DC',
    btnOkBg: '#2962FF',
    btnOkText: '#FFFFFF',
    dropdownBg: isDark ? '#1E222D' : '#FFFFFF',
    dropdownHover: isDark ? '#2A3547' : '#F0F3FA',
  };

  const handleApply = () => {
    if (editingIndicatorId && draft) {
      updateIndicator(editingIndicatorId, draft);
    }
    closeIndicatorSettingsModal();
  };

  const handleResetDefaults = () => {
    if (!draft) return;
    const defaults = getDefaultIndicatorConfig(draft.typeId || 'vwap');
    const updated: IndicatorConfig = {
      ...draft,
      ...defaults,
      mtfTimeframe: 'chart',
      id: draft.id,
      name: draft.name,
      enabled: draft.enabled,
    };
    setDraft(updated);
    if (editingIndicatorId) {
      updateIndicator(editingIndicatorId, updated);
    }
  };

  return (
    <div
      data-testid="indicator-settings-modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(0, 0, 0, 0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          closeIndicatorSettingsModal();
        }
      }}
    >
      <div
        ref={cardRef}
        data-testid="indicator-settings-modal"
        style={{
          position: pos ? 'fixed' : 'relative',
          left: pos ? `${pos.x}px` : undefined,
          top: pos ? `${pos.y}px` : undefined,
          margin: pos ? 0 : 'auto',
          width: 440,
          maxWidth: '94vw',
          maxHeight: '88vh',
          background: themeColors.cardBg,
          border: `1px solid ${themeColors.border}`,
          borderRadius: 8,
          boxShadow: isDark ? '0 12px 36px rgba(0, 0, 0, 0.6)' : '0 12px 36px rgba(0, 0, 0, 0.15)',
          display: 'flex',
          flexDirection: 'column',
          color: themeColors.text,
          fontFamily: 'var(--font-ui)',
          overflow: 'hidden',
          userSelect: 'none',
        }}
        onClick={() => {
          setShowSourceDropdown(false);
          setShowPeriodDropdown(false);
          setShowTimezoneDropdown(false);
          setShowLineWidthDropdown(false);
          setShowLineStyleDropdown(false);
        }}
      >
        {/* Header (Draggable) */}
        <div
          data-testid="indicator-settings-modal-header"
          onMouseDown={(e) => {
            if ((e.target as HTMLElement).closest('button') || (e.target as HTMLElement).closest('input')) return;
            e.preventDefault();
            const rect = cardRef.current?.getBoundingClientRect();
            if (!rect) return;
            dragRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origX: pos ? pos.x : rect.left,
              origY: pos ? pos.y : rect.top,
            };
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px 10px',
            borderBottom: `1px solid ${themeColors.border}`,
            cursor: 'move',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              data-testid="indicator-settings-title"
              style={{ fontSize: 16, fontWeight: 600, color: themeColors.text }}
            >
              {modalTitle}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="win-btn"
              title="Expand / Float"
              style={{ color: themeColors.subText, background: 'none', border: 'none', cursor: 'pointer' }}
            >
              <Maximize2 size={13} />
            </button>
            <button
              type="button"
              data-testid="indicator-settings-close-btn"
              onClick={closeIndicatorSettingsModal}
              style={{
                color: themeColors.subText,
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                padding: 2,
                display: 'inline-flex',
                alignItems: 'center',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Navigation Tabs (Options, Appearance, View) */}
        <div
          data-testid="indicator-settings-tabs"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 24,
            padding: '0 18px',
            borderBottom: `1px solid ${themeColors.border}`,
          }}
        >
          {(['options', 'appearance', 'view'] as IndicatorSettingsTabId[]).map((tab) => {
            const isActive = activeTab === tab;
            const label = tab.charAt(0).toUpperCase() + tab.slice(1);
            return (
              <button
                key={tab}
                type="button"
                data-testid={`indicator-tab-${tab}`}
                onClick={() => setActiveTab(tab)}
                style={{
                  background: 'none',
                  border: 'none',
                  borderBottom: isActive ? `2px solid ${themeColors.tabActiveIndicator}` : '2px solid transparent',
                  padding: '10px 0',
                  fontSize: 13,
                  fontWeight: 600,
                  color: isActive ? themeColors.tabActiveText : themeColors.subText,
                  cursor: 'pointer',
                  transition: 'color 0.1s, border-color 0.1s',
                }}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Tab Content Body */}
        <div
          data-testid="indicator-settings-body"
          style={{
            padding: '16px 20px',
            overflowY: 'auto',
            flex: 1,
            maxHeight: '60vh',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            fontSize: 13,
          }}
        >
          {/* TAB 1: OPTIONS */}
          {activeTab === 'options' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* Universal Multi-Timeframe (MTF) Selector */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <label
                  htmlFor="indicator-mtf-timeframe-select"
                  style={{ color: themeColors.text, fontWeight: 600 }}
                >
                  Timeframe (MTF)
                </label>
                <select
                  id="indicator-mtf-timeframe-select"
                  data-testid="indicator-mtf-timeframe-select"
                  value={draft.mtfTimeframe ?? 'chart'}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      mtfTimeframe: e.target.value as NonNullable<IndicatorConfig['mtfTimeframe']>,
                    })
                  }
                  style={{
                    width: 220,
                    padding: '6px 10px',
                    borderRadius: 4,
                    background: themeColors.inputBg,
                    border: `1px solid ${themeColors.inputBorder}`,
                    color: themeColors.inputText,
                    fontSize: 13,
                    outline: 'none',
                    cursor: 'pointer',
                  }}
                >
                  {MTF_TIMEFRAMES.map((tf) => (
                    <option key={tf.id} value={tf.id}>
                      {tf.label}
                    </option>
                  ))}
                </select>
              </div>
              {isVwap ? (
                <>
                  {/* Source Dropdown */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <label style={{ color: themeColors.text, fontWeight: 600 }}>Source</label>
                    <div style={{ position: 'relative', width: 220 }}>
                      <button
                        type="button"
                        data-testid="vwap-source-trigger"
                        onClick={(e) => {
                          e.stopPropagation();
                          setShowSourceDropdown((v) => !v);
                          setShowPeriodDropdown(false);
                          setShowTimezoneDropdown(false);
                        }}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '6px 10px',
                          borderRadius: 4,
                          background: themeColors.inputBg,
                          border: `1px solid ${themeColors.inputBorder}`,
                          color: themeColors.inputText,
                          fontSize: 13,
                          cursor: 'pointer',
                        }}
                      >
                        <span>{VWAP_SOURCES.find((s) => s.id === draft.source)?.label ?? 'HLC3'}</span>
                        <ChevronDown size={14} color={themeColors.subText} />
                      </button>

                      {showSourceDropdown && (
                        <div
                          data-testid="vwap-source-dropdown"
                          style={{
                            position: 'absolute',
                            top: '100%',
                            left: 0,
                            right: 0,
                            marginTop: 4,
                            zIndex: 100,
                            background: themeColors.dropdownBg,
                            border: `1px solid ${themeColors.border}`,
                            borderRadius: 4,
                            boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
                            maxHeight: 180,
                            overflowY: 'auto',
                          }}
                        >
                          {VWAP_SOURCES.map((src) => (
                            <div
                              key={src.id}
                              data-testid={`vwap-source-opt-${src.id}`}
                              onClick={() => {
                                setDraft({ ...draft, source: src.id as IndicatorConfig['source'] });
                                setShowSourceDropdown(false);
                              }}
                              style={{
                                padding: '6px 12px',
                                cursor: 'pointer',
                                fontSize: 13,
                                color: draft.source === src.id ? '#2962FF' : themeColors.text,
                                fontWeight: 600,
                              }}
                            >
                              {src.label}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Period Dropdown */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <label style={{ color: themeColors.text, fontWeight: 600 }}>Period</label>
                    <div style={{ position: 'relative', width: 220 }}>
                      <button
                        type="button"
                        data-testid="vwap-period-trigger"
                        onClick={(e) => {
                          e.stopPropagation();
                          setShowPeriodDropdown((v) => !v);
                          setShowSourceDropdown(false);
                          setShowTimezoneDropdown(false);
                        }}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '6px 10px',
                          borderRadius: 4,
                          background: themeColors.inputBg,
                          border: `1px solid ${themeColors.inputBorder}`,
                          color: themeColors.inputText,
                          fontSize: 13,
                          cursor: 'pointer',
                        }}
                      >
                        <span>{draft.period || 'Session'}</span>
                        <ChevronDown size={14} color={themeColors.subText} />
                      </button>

                      {showPeriodDropdown && (
                        <div
                          data-testid="vwap-period-dropdown"
                          style={{
                            position: 'absolute',
                            top: '100%',
                            left: 0,
                            right: 0,
                            marginTop: 4,
                            zIndex: 100,
                            background: themeColors.dropdownBg,
                            border: `1px solid ${themeColors.border}`,
                            borderRadius: 4,
                            boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
                          }}
                        >
                          {VWAP_PERIODS.map((p) => (
                            <div
                              key={p.id}
                              data-testid={`vwap-period-opt-${p.id}`}
                              onClick={() => {
                                setDraft({ ...draft, period: p.id as IndicatorConfig['period'] });
                                setShowPeriodDropdown(false);
                              }}
                              style={{
                                padding: '6px 12px',
                                cursor: 'pointer',
                                fontSize: 13,
                                color: draft.period === p.id ? '#2962FF' : themeColors.text,
                                fontWeight: 600,
                              }}
                            >
                              {p.label}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Reset TimeZone */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <label style={{ color: themeColors.text, fontWeight: 600 }}>Reset TimeZone</label>
                    <div style={{ position: 'relative', width: 220 }}>
                      <button
                        type="button"
                        data-testid="vwap-timezone-trigger"
                        onClick={(e) => {
                          e.stopPropagation();
                          setShowTimezoneDropdown((v) => !v);
                          setShowSourceDropdown(false);
                          setShowPeriodDropdown(false);
                        }}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '6px 10px',
                          borderRadius: 4,
                          background: themeColors.inputBg,
                          border: `1px solid ${themeColors.inputBorder}`,
                          color: themeColors.inputText,
                          fontSize: 13,
                          cursor: 'pointer',
                        }}
                      >
                        <span>{TIMEZONES.find((tz) => tz.id === draft.resetTimezone)?.label ?? 'UTC'}</span>
                        <ChevronDown size={14} color={themeColors.subText} />
                      </button>

                      {showTimezoneDropdown && (
                        <div
                          data-testid="vwap-timezone-dropdown"
                          style={{
                            position: 'absolute',
                            top: '100%',
                            left: 0,
                            right: 0,
                            marginTop: 4,
                            zIndex: 100,
                            background: themeColors.dropdownBg,
                            border: `1px solid ${themeColors.border}`,
                            borderRadius: 4,
                            boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
                          }}
                        >
                          {TIMEZONES.map((tz) => (
                            <div
                              key={tz.id}
                              data-testid={`vwap-timezone-opt-${tz.id}`}
                              onClick={() => {
                                setDraft({ ...draft, resetTimezone: tz.id });
                                setShowTimezoneDropdown(false);
                              }}
                              style={{
                                padding: '6px 12px',
                                cursor: 'pointer',
                                fontSize: 13,
                                color: draft.resetTimezone === tz.id ? '#2962FF' : themeColors.text,
                                fontWeight: 600,
                              }}
                            >
                              {tz.label}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Standard Deviations Multipliers */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                    <label style={{ color: themeColors.text, fontWeight: 600 }}>Bands Deviations</label>
                    <div style={{ display: 'flex', gap: 10 }}>
                      <div style={{ flex: 1 }}>
                        <span style={{ fontSize: 11, color: themeColors.subText }}>Band #1</span>
                        <input
                          type="number"
                          step="0.5"
                          data-testid="vwap-band1-mult"
                          value={draft.bands?.band1Mult ?? 1}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              bands: { ...draft.bands!, band1Mult: parseFloat(e.target.value) || 1 },
                            })
                          }
                          style={{
                            width: '100%',
                            padding: '5px 8px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                      <div style={{ flex: 1 }}>
                        <span style={{ fontSize: 11, color: themeColors.subText }}>Band #2</span>
                        <input
                          type="number"
                          step="0.5"
                          data-testid="vwap-band2-mult"
                          value={draft.bands?.band2Mult ?? 2}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              bands: { ...draft.bands!, band2Mult: parseFloat(e.target.value) || 2 },
                            })
                          }
                          style={{
                            width: '100%',
                            padding: '5px 8px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                      <div style={{ flex: 1 }}>
                        <span style={{ fontSize: 11, color: themeColors.subText }}>Band #3</span>
                        <input
                          type="number"
                          step="0.5"
                          data-testid="vwap-band3-mult"
                          value={draft.bands?.band3Mult ?? 3}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              bands: { ...draft.bands!, band3Mult: parseFloat(e.target.value) || 3 },
                            })
                          }
                          style={{
                            width: '100%',
                            padding: '5px 8px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Reset Defaults button inside Options tab (matching reference screenshot) */}
                  <div style={{ marginTop: 16, display: 'flex', justifyContent: 'center' }}>
                    <button
                      type="button"
                      data-testid="vwap-options-reset-defaults-btn"
                      onClick={handleResetDefaults}
                      style={{
                        padding: '6px 20px',
                        background: themeColors.btnBg,
                        border: `1px solid ${themeColors.btnBorder}`,
                        borderRadius: 4,
                        color: themeColors.text,
                        fontSize: 13,
                        fontWeight: 600,
                        cursor: 'pointer',
                        boxShadow: isDark ? '0 1px 3px rgba(0,0,0,0.3)' : '0 1px 3px rgba(0,0,0,0.08)',
                      }}
                    >
                      Reset Defaults
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {/* Indicator Specific Parameters */}
                  {draft.typeId === 'macd' ? (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Fast Length</label>
                        <input
                          type="number"
                          data-testid="indicator-param-fast-period"
                          value={draft.params?.fastPeriod ?? 12}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, fastPeriod: parseInt(e.target.value, 10) || 12 },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Slow Length</label>
                        <input
                          type="number"
                          data-testid="indicator-param-slow-period"
                          value={draft.params?.slowPeriod ?? 26}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, slowPeriod: parseInt(e.target.value, 10) || 26 },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Signal Smoothing</label>
                        <input
                          type="number"
                          data-testid="indicator-param-signal-period"
                          value={draft.params?.signalPeriod ?? 9}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, signalPeriod: parseInt(e.target.value, 10) || 9 },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                    </>
                  ) : draft.typeId === 'supertrend' ? (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>ATR Period</label>
                        <input
                          type="number"
                          data-testid="indicator-param-period"
                          value={draft.params?.period ?? 10}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, period: parseInt(e.target.value, 10) || 10 },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>ATR Multiplier</label>
                        <input
                          type="number"
                          step="0.1"
                          data-testid="indicator-param-multiplier"
                          value={draft.params?.multiplier ?? 3}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, multiplier: parseFloat(e.target.value) || 3 },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                    </>
                  ) : draft.typeId === 'stoch' ? (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>%K Length</label>
                        <input
                          type="number"
                          data-testid="indicator-param-k-period"
                          value={draft.params?.kPeriod ?? 14}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, kPeriod: parseInt(e.target.value, 10) || 14 },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>%D Smoothing</label>
                        <input
                          type="number"
                          data-testid="indicator-param-d-period"
                          value={draft.params?.dPeriod ?? 3}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, dPeriod: parseInt(e.target.value, 10) || 3 },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>%K Smoothing</label>
                        <input
                          type="number"
                          data-testid="indicator-param-smooth-k"
                          value={draft.params?.smoothK ?? 3}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, smoothK: parseInt(e.target.value, 10) || 3 },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                    </>
                  ) : draft.typeId === 'ichimoku' ? (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Tenkan-sen Period</label>
                        <input
                          type="number"
                          data-testid="indicator-param-tenkan"
                          value={draft.params?.tenkanPeriod ?? 9}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, tenkanPeriod: parseInt(e.target.value, 10) || 9 },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Kijun-sen Period</label>
                        <input
                          type="number"
                          data-testid="indicator-param-kijun"
                          value={draft.params?.kijunPeriod ?? 26}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, kijunPeriod: parseInt(e.target.value, 10) || 26 },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Senkou Span B Period</label>
                        <input
                          type="number"
                          data-testid="indicator-param-senkou-b"
                          value={draft.params?.senkouBPeriod ?? 52}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, senkouBPeriod: parseInt(e.target.value, 10) || 52 },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Cloud Displacement</label>
                        <input
                          type="number"
                          min={1}
                          max={200}
                          data-testid="indicator-param-displacement"
                          value={draft.params?.displacement ?? draft.params?.kijunPeriod ?? 26}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: {
                                ...draft.params,
                                displacement: Math.max(1, parseInt(e.target.value, 10) || 26),
                              },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                    </>
                  ) : draft.typeId === 'cvd' ? null : draft.typeId === 'bar_delta' ? (
                    <div
                      style={{
                        fontSize: 12,
                        color: themeColors.subText,
                        lineHeight: 1.5,
                        padding: '6px 0',
                      }}
                    >
                      ATAS-style Per-Bar Delta anchored at 0 with intra-bar Max/Min Delta exhaustion wicks. Customize positive &amp; negative bar colors in the Appearance tab.
                    </div>
                  ) : draft.typeId === 'pace_of_tape' ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <label style={{ color: themeColors.text, fontWeight: 600 }}>Lookback Window</label>
                      <input
                        type="number"
                        min={5}
                        max={100}
                        data-testid="indicator-param-lookback"
                        value={draft.params?.lookback ?? 20}
                        onChange={(e) => {
                          const parsed = parseInt(e.target.value, 10);
                          setDraft({
                            ...draft,
                            params: {
                              ...draft.params,
                              lookback: Number.isFinite(parsed) && parsed >= 5 ? Math.min(100, parsed) : 20,
                            },
                          });
                        }}
                        style={{
                          width: 120,
                          padding: '6px 10px',
                          background: themeColors.inputBg,
                          border: `1px solid ${themeColors.inputBorder}`,
                          borderRadius: 4,
                          color: themeColors.inputText,
                        }}
                      />
                    </div>
                  ) : draft.typeId === 'pivot' ? (
                    <>
                      <div style={{ padding: '4px 0', color: themeColors.subText, fontSize: 13 }}>
                        Floor Pivot Points (P, R1, S1, R2, S2) derived from previous trading session High, Low, and Close.
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Session Reset Timezone</label>
                        <select
                          data-testid="indicator-param-pivot-timezone"
                          value={draft.resetTimezone ?? 'UTC'}
                          onChange={(e) => setDraft({ ...draft, resetTimezone: e.target.value })}
                          style={{
                            width: 220,
                            padding: '6px 10px',
                            borderRadius: 4,
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            color: themeColors.inputText,
                            fontSize: 13,
                          }}
                        >
                          {TIMEZONES.map((tz) => (
                            <option key={tz.id} value={tz.id}>
                              {tz.id === 'Asia/Kolkata' ? 'NSE / IST (09:15 IST)' : tz.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </>
                  ) : draft.typeId === 'obv' ||
                    draft.typeId === 'volume' ||
                    draft.typeId === 'bar_statistics' ? (
                    <div style={{ padding: '8px 0', color: themeColors.subText, fontSize: 13 }}>
                      {draft.typeId === 'obv'
                        ? 'On-Balance Volume is calculated continuously from candle close prices and trade volumes.'
                        : draft.typeId === 'volume'
                          ? 'Volume Histogram plots traded candle volume along the lower margin of the main chart.'
                          : 'Bar Statistics Matrix displays per-bar Delta, Delta %, Cumulative Delta, and Volume Pace beneath the chart.'}
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Length / Period</label>
                        <input
                          type="number"
                          min={1}
                          max={500}
                          data-testid="indicator-param-period"
                          value={
                            draft.params?.period ??
                            (draft.typeId === 'rsi' || draft.typeId === 'atr' || draft.typeId === 'adx' ? 14 : 20)
                          }
                          onChange={(e) => {
                            const parsed = parseInt(e.target.value, 10);
                            const fallbackPeriod =
                              draft.typeId === 'rsi' || draft.typeId === 'atr' || draft.typeId === 'adx' ? 14 : 20;
                            setDraft({
                              ...draft,
                              params: {
                                ...draft.params,
                                period: Number.isFinite(parsed) && parsed >= 1 ? Math.min(500, parsed) : fallbackPeriod,
                              },
                            });
                          }}
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                      {(draft.typeId === 'sma' ||
                        draft.typeId === 'ema' ||
                        draft.typeId === 'wma' ||
                        draft.typeId === 'hma' ||
                        draft.typeId === 'bb' ||
                        draft.typeId === 'rsi') && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>Source</label>
                          <select
                            data-testid="indicator-param-source"
                            value={draft.source ?? 'close'}
                            onChange={(e) =>
                              setDraft({ ...draft, source: e.target.value as IndicatorConfig['source'] })
                            }
                            style={{
                              width: 180,
                              padding: '6px 10px',
                              borderRadius: 4,
                              background: themeColors.inputBg,
                              border: `1px solid ${themeColors.inputBorder}`,
                              color: themeColors.inputText,
                              fontSize: 13,
                            }}
                          >
                            {VWAP_SOURCES.map((src) => (
                              <option key={src.id} value={src.id}>
                                {src.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      {draft.typeId === 'bb' && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>StdDev</label>
                          <input
                            type="number"
                            step="0.5"
                            data-testid="indicator-param-stddev"
                            value={draft.params?.stdDev ?? 2}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                params: { ...draft.params, stdDev: parseFloat(e.target.value) || 2 },
                              })
                            }
                            style={{
                              width: 120,
                              padding: '6px 10px',
                              background: themeColors.inputBg,
                              border: `1px solid ${themeColors.inputBorder}`,
                              borderRadius: 4,
                              color: themeColors.inputText,
                            }}
                          />
                        </div>
                      )}
                    </>
                  )}
                  {draft.typeId === 'cvd' && (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Chart Style</label>
                        <CvdChartStyleToggle
                          value={draft.plotType}
                          onChange={(plotType) => setDraft({ ...draft, plotType })}
                          testIdPrefix="indicator-param-cvd-style"
                          inputBg={themeColors.inputBg}
                          inputBorder={themeColors.inputBorder}
                          textColor={themeColors.text}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Reset on Session</label>
                        <input
                          type="checkbox"
                          data-testid="indicator-param-cvd-reset"
                          checked={(draft.params?.resetSession ?? 1) === 1}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, resetSession: e.target.checked ? 1 : 0 },
                            })
                          }
                          style={{ cursor: 'pointer' }}
                        />
                      </div>
                      {(draft.params?.resetSession ?? 1) === 1 && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>Session Reset Timezone</label>
                          <select
                            data-testid="indicator-param-cvd-timezone"
                            value={draft.resetTimezone ?? 'UTC'}
                            onChange={(e) => setDraft({ ...draft, resetTimezone: e.target.value })}
                            style={{
                              width: 220,
                              padding: '6px 10px',
                              borderRadius: 4,
                              background: themeColors.inputBg,
                              border: `1px solid ${themeColors.inputBorder}`,
                              color: themeColors.inputText,
                              fontSize: 13,
                            }}
                          >
                            {TIMEZONES.map((tz) => (
                              <option key={tz.id} value={tz.id}>
                                {tz.id === 'Asia/Kolkata' ? 'NSE / IST (09:15 IST)' : tz.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div>
                          <label style={{ color: themeColors.text, fontWeight: 600, display: 'block' }}>
                            Show Divergence Signals on Chart
                          </label>
                          <span style={{ fontSize: 11, color: themeColors.subText }}>
                            Renders Bull & Bear arrows on candles (Default: Off)
                          </span>
                        </div>
                        <input
                          type="checkbox"
                          data-testid="indicator-param-cvd-divergence"
                          checked={(draft.params?.detectDivergence ?? 0) === 1}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, detectDivergence: e.target.checked ? 1 : 0 },
                            })
                          }
                          style={{ cursor: 'pointer' }}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Include Hidden Divergences</label>
                        <input
                          type="checkbox"
                          data-testid="indicator-param-cvd-hidden-divergence"
                          checked={(draft.params?.detectHidden ?? 1) === 1}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, detectHidden: e.target.checked ? 1 : 0 },
                            })
                          }
                          style={{ cursor: 'pointer' }}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Pivot Lookback Window</label>
                        <input
                          type="number"
                          min={2}
                          max={15}
                          data-testid="indicator-param-cvd-lookback"
                          value={draft.params?.lookback ?? 5}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: {
                                ...draft.params,
                                lookback: Math.max(2, Math.min(15, parseInt(e.target.value, 10) || 5)),
                              },
                            })
                          }
                          style={{
                            width: 120,
                            padding: '6px 10px',
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            borderRadius: 4,
                            color: themeColors.inputText,
                          }}
                        />
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {/* TAB 2: APPEARANCE */}
          {activeTab === 'appearance' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {draft.typeId === 'cvd' && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '6px 0',
                    borderBottom: `1px solid ${themeColors.border}`,
                  }}
                >
                  <span style={{ fontWeight: 600, color: themeColors.text }}>Chart Style</span>
                  <CvdChartStyleToggle
                    value={draft.plotType}
                    onChange={(plotType) => setDraft({ ...draft, plotType })}
                    testIdPrefix="indicator-appearance-cvd-style"
                    inputBg={themeColors.inputBg}
                    inputBorder={themeColors.inputBorder}
                    textColor={themeColors.text}
                  />
                </div>
              )}

              {(draft.typeId === 'cvd' && draft.plotType === 'candles') || draft.typeId === 'bar_delta' ? (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    padding: '6px 0 10px',
                    borderBottom: `1px solid ${themeColors.border}`,
                  }}
                >
                  {(
                    [
                      {
                        key: 'up',
                        label: 'Bullish Candle (Up)',
                        value: draft.upColor || '#089981',
                        testId: 'indicator-cvd-up-color-picker',
                        onApply: (col: string) => setDraft({ ...draft, upColor: col }),
                      },
                      {
                        key: 'down',
                        label: 'Bearish Candle (Down)',
                        value: draft.downColor || '#F23645',
                        testId: 'indicator-cvd-down-color-picker',
                        onApply: (col: string) => setDraft({ ...draft, downColor: col }),
                      },
                    ] as const
                  ).map((row) => (
                    <div
                      key={row.key}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
                    >
                      <span style={{ fontWeight: 600, color: themeColors.text }}>{row.label}</span>
                      <TradingViewColorPicker color={row.value} testId={row.testId} onApply={row.onApply} />
                    </div>
                  ))}
                </div>
              ) : (
              /* Main Line Appearance (Color, Width, Style) */
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 0',
                  borderBottom: `1px solid ${themeColors.border}`,
                }}
              >
                <span style={{ fontWeight: 600, color: themeColors.text }}>{isVwap ? 'VWAP' : 'Plot Line'}</span>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {/* Width dropdown */}
                  <div style={{ position: 'relative' }}>
                    <button
                      type="button"
                      data-testid="indicator-width-trigger"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowLineWidthDropdown((v) => !v);
                        setShowLineStyleDropdown(false);
                      }}
                      style={{
                        padding: '4px 8px',
                        borderRadius: 4,
                        background: themeColors.inputBg,
                        border: `1px solid ${themeColors.inputBorder}`,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        color: themeColors.text,
                      }}
                    >
                      <span
                        style={{
                          display: 'inline-block',
                          width: 22,
                          height: draft.lineWidth || 2,
                          backgroundColor: draft.color || '#2962FF',
                        }}
                      />
                      <ChevronDown size={11} color={themeColors.subText} />
                    </button>

                    {showLineWidthDropdown && (
                      <div
                        data-testid="indicator-width-dropdown"
                        style={{
                          position: 'absolute',
                          top: '100%',
                          right: 0,
                          marginTop: 4,
                          zIndex: 100,
                          background: themeColors.dropdownBg,
                          border: `1px solid ${themeColors.border}`,
                          borderRadius: 4,
                          padding: '4px 0',
                          boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
                          minWidth: 70,
                        }}
                      >
                        {LINE_WIDTHS.map((w) => (
                          <div
                            key={w}
                            data-testid={`indicator-width-opt-${w}`}
                            onClick={() => {
                              setDraft({ ...draft, lineWidth: w });
                              setShowLineWidthDropdown(false);
                            }}
                            style={{
                              padding: '6px 12px',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <span
                              style={{
                                display: 'inline-block',
                                width: 34,
                                height: w,
                                backgroundColor: draft.color || '#2962FF',
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Style dropdown */}
                  <div style={{ position: 'relative' }}>
                    <button
                      type="button"
                      data-testid="indicator-style-trigger"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowLineStyleDropdown((v) => !v);
                        setShowLineWidthDropdown(false);
                      }}
                      style={{
                        padding: '4px 8px',
                        borderRadius: 4,
                        background: themeColors.inputBg,
                        border: `1px solid ${themeColors.inputBorder}`,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        fontSize: 12,
                        color: themeColors.text,
                      }}
                    >
                      <span>{LINE_STYLES.find((s) => s.id === draft.lineStyle)?.label ?? 'Solid'}</span>
                      <ChevronDown size={11} color={themeColors.subText} />
                    </button>

                    {showLineStyleDropdown && (
                      <div
                        data-testid="indicator-style-dropdown"
                        style={{
                          position: 'absolute',
                          top: '100%',
                          right: 0,
                          marginTop: 4,
                          zIndex: 100,
                          background: themeColors.dropdownBg,
                          border: `1px solid ${themeColors.border}`,
                          borderRadius: 4,
                          padding: '4px 0',
                          boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
                          minWidth: 80,
                        }}
                      >
                        {LINE_STYLES.map((st) => (
                          <div
                            key={st.id}
                            data-testid={`indicator-style-opt-${st.id}`}
                            onClick={() => {
                              setDraft({ ...draft, lineStyle: st.id });
                              setShowLineStyleDropdown(false);
                            }}
                            style={{
                              padding: '6px 12px',
                              cursor: 'pointer',
                              fontSize: 12,
                              color: draft.lineStyle === st.id ? '#2962FF' : themeColors.text,
                              fontWeight: 600,
                            }}
                          >
                            {st.label}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Color Swatch Picker */}
                  <TradingViewColorPicker
                    color={draft.color || '#2962FF'}
                    testId="indicator-color-picker"
                    onApply={(col) => setDraft({ ...draft, color: col })}
                  />
                </div>
              </div>
              )}

              {/* Toggles: Last Value & Name */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>Last Value (Price Scale Label)</span>
                <input
                  type="checkbox"
                  data-testid="indicator-toggle-last-value"
                  checked={draft.showLastValue ?? true}
                  onChange={(e) => setDraft({ ...draft, showLastValue: e.target.checked })}
                  style={{ width: 16, height: 16, accentColor: '#2962FF', cursor: 'pointer' }}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>Name in Status Line</span>
                <input
                  type="checkbox"
                  data-testid="indicator-toggle-name"
                  checked={draft.showName ?? true}
                  onChange={(e) => setDraft({ ...draft, showName: e.target.checked })}
                  style={{ width: 16, height: 16, accentColor: '#2962FF', cursor: 'pointer' }}
                />
              </div>

              {/* VWAP Outer Bands Appearance */}
              {isVwap && (
                <>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: themeColors.subText,
                      letterSpacing: '0.5px',
                      textTransform: 'uppercase',
                      marginTop: 6,
                    }}
                  >
                    OUTER BANDS
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input
                        type="checkbox"
                        data-testid="vwap-toggle-band1"
                        checked={draft.bands?.band1Enabled ?? true}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            bands: { ...draft.bands!, band1Enabled: e.target.checked },
                          })
                        }
                        style={{ width: 16, height: 16, accentColor: '#2962FF', cursor: 'pointer' }}
                      />
                      <span>Band #1 (±{draft.bands?.band1Mult ?? 1}σ)</span>
                    </div>
                    <TradingViewColorPicker
                      color={draft.bands?.band1Color || '#2962FF'}
                      testId="vwap-band1-color"
                      onApply={(col) =>
                        setDraft({
                          ...draft,
                          bands: { ...draft.bands!, band1Color: col },
                        })
                      }
                    />
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input
                        type="checkbox"
                        data-testid="vwap-toggle-band2"
                        checked={draft.bands?.band2Enabled ?? true}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            bands: { ...draft.bands!, band2Enabled: e.target.checked },
                          })
                        }
                        style={{ width: 16, height: 16, accentColor: '#2962FF', cursor: 'pointer' }}
                      />
                      <span>Band #2 (±{draft.bands?.band2Mult ?? 2}σ)</span>
                    </div>
                    <TradingViewColorPicker
                      color={draft.bands?.band2Color || '#2962FF'}
                      testId="vwap-band2-color"
                      onApply={(col) =>
                        setDraft({
                          ...draft,
                          bands: { ...draft.bands!, band2Color: col },
                        })
                      }
                    />
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input
                        type="checkbox"
                        data-testid="vwap-toggle-band3"
                        checked={draft.bands?.band3Enabled ?? false}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            bands: { ...draft.bands!, band3Enabled: e.target.checked },
                          })
                        }
                        style={{ width: 16, height: 16, accentColor: '#2962FF', cursor: 'pointer' }}
                      />
                      <span>Band #3 (±{draft.bands?.band3Mult ?? 3}σ)</span>
                    </div>
                    <TradingViewColorPicker
                      color={draft.bands?.band3Color || '#2962FF'}
                      testId="vwap-band3-color"
                      onApply={(col) =>
                        setDraft({
                          ...draft,
                          bands: { ...draft.bands!, band3Color: col },
                        })
                      }
                    />
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input
                        type="checkbox"
                        data-testid="vwap-toggle-fill"
                        checked={draft.bands?.fillEnabled ?? false}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            bands: { ...draft.bands!, fillEnabled: e.target.checked },
                          })
                        }
                        style={{ width: 16, height: 16, accentColor: '#2962FF', cursor: 'pointer' }}
                      />
                      <span>Bands Background Fill</span>
                    </div>
                    <TradingViewColorPicker
                      color={draft.bands?.fillColor || '#2962FF'}
                      testId="vwap-fill-color"
                      onApply={(col) =>
                        setDraft({
                          ...draft,
                          bands: { ...draft.bands!, fillColor: col },
                        })
                      }
                    />
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 3: VIEW (Timeframe Visibility matching Image 2) */}
          {activeTab === 'view' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>Seconds</span>
                <input
                  type="checkbox"
                  data-testid="indicator-view-seconds"
                  checked={draft.visibility?.seconds ?? true}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      visibility: { ...draft.visibility!, seconds: e.target.checked },
                    })
                  }
                  style={{ width: 16, height: 16, accentColor: '#2962FF', cursor: 'pointer' }}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    data-testid="indicator-view-minutes"
                    checked={draft.visibility?.minutes?.enabled ?? true}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        visibility: {
                          ...draft.visibility!,
                          minutes: { ...draft.visibility!.minutes, enabled: e.target.checked },
                        },
                      })
                    }
                    style={{ width: 16, height: 16, accentColor: '#2962FF', cursor: 'pointer' }}
                  />
                  <span>Minutes</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: themeColors.subText }}>
                  <span>1</span>
                  <input
                    type="range"
                    min="1"
                    max="59"
                    value={draft.visibility?.minutes?.max ?? 59}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        visibility: {
                          ...draft.visibility!,
                          minutes: { ...draft.visibility!.minutes, max: parseInt(e.target.value, 10) },
                        },
                      })
                    }
                    style={{ width: 100, accentColor: '#2962FF' }}
                  />
                  <span>59</span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    data-testid="indicator-view-hours"
                    checked={draft.visibility?.hours?.enabled ?? true}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        visibility: {
                          ...draft.visibility!,
                          hours: { ...draft.visibility!.hours, enabled: e.target.checked },
                        },
                      })
                    }
                    style={{ width: 16, height: 16, accentColor: '#2962FF', cursor: 'pointer' }}
                  />
                  <span>Hours</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: themeColors.subText }}>
                  <span>1</span>
                  <input
                    type="range"
                    min="1"
                    max="24"
                    value={draft.visibility?.hours?.max ?? 24}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        visibility: {
                          ...draft.visibility!,
                          hours: { ...draft.visibility!.hours, max: parseInt(e.target.value, 10) },
                        },
                      })
                    }
                    style={{ width: 100, accentColor: '#2962FF' }}
                  />
                  <span>24</span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    data-testid="indicator-view-days"
                    checked={draft.visibility?.days?.enabled ?? true}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        visibility: {
                          ...draft.visibility!,
                          days: { ...draft.visibility!.days, enabled: e.target.checked },
                        },
                      })
                    }
                    style={{ width: 16, height: 16, accentColor: '#2962FF', cursor: 'pointer' }}
                  />
                  <span>Days</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: themeColors.subText }}>
                  <span>1</span>
                  <input
                    type="range"
                    min="1"
                    max="366"
                    value={draft.visibility?.days?.max ?? 366}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        visibility: {
                          ...draft.visibility!,
                          days: { ...draft.visibility!.days, max: parseInt(e.target.value, 10) },
                        },
                      })
                    }
                    style={{ width: 100, accentColor: '#2962FF' }}
                  />
                  <span>366</span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    data-testid="indicator-view-weeks"
                    checked={draft.visibility?.weeks?.enabled ?? true}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        visibility: {
                          ...draft.visibility!,
                          weeks: { ...draft.visibility!.weeks, enabled: e.target.checked },
                        },
                      })
                    }
                    style={{ width: 16, height: 16, accentColor: '#2962FF', cursor: 'pointer' }}
                  />
                  <span>Weeks</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: themeColors.subText }}>
                  <span>1</span>
                  <input
                    type="range"
                    min="1"
                    max="52"
                    value={draft.visibility?.weeks?.max ?? 52}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        visibility: {
                          ...draft.visibility!,
                          weeks: { ...draft.visibility!.weeks, max: parseInt(e.target.value, 10) },
                        },
                      })
                    }
                    style={{ width: 100, accentColor: '#2962FF' }}
                  />
                  <span>52</span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    data-testid="indicator-view-months"
                    checked={draft.visibility?.months?.enabled ?? true}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        visibility: {
                          ...draft.visibility!,
                          months: { ...draft.visibility!.months, enabled: e.target.checked },
                        },
                      })
                    }
                    style={{ width: 16, height: 16, accentColor: '#2962FF', cursor: 'pointer' }}
                  />
                  <span>Months</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: themeColors.subText }}>
                  <span>1</span>
                  <input
                    type="range"
                    min="1"
                    max="12"
                    value={draft.visibility?.months?.max ?? 12}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        visibility: {
                          ...draft.visibility!,
                          months: { ...draft.visibility!.months, max: parseInt(e.target.value, 10) },
                        },
                      })
                    }
                    style={{ width: 100, accentColor: '#2962FF' }}
                  />
                  <span>12</span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer (Template, Reset Defaults, Cancel, Ok) */}
        <div
          data-testid="indicator-settings-footer"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 18px',
            borderTop: `1px solid ${themeColors.border}`,
            background: themeColors.footerBg,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, position: 'relative' }}>
            <div style={{ position: 'relative' }}>
              <button
                type="button"
                data-testid="indicator-template-btn"
                onClick={() => setShowTemplateDropdown((v) => !v)}
                style={{
                  background: 'none',
                  border: 'none',
                  color: themeColors.subText,
                  fontSize: 12,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <span>Template</span>
                <ChevronDown size={12} />
              </button>

              {showTemplateDropdown && (
                <div
                  data-testid="indicator-template-menu"
                  style={{
                    position: 'absolute',
                    bottom: '100%',
                    left: 0,
                    marginBottom: 6,
                    background: themeColors.cardBg,
                    border: `1px solid ${themeColors.border}`,
                    borderRadius: 4,
                    boxShadow: '0 4px 16px rgba(0,0,0,0.3)',
                    padding: 4,
                    minWidth: 150,
                    zIndex: 110,
                  }}
                >
                  <button
                    type="button"
                    data-testid="indicator-template-reset-defaults-opt"
                    onClick={() => {
                      handleResetDefaults();
                      setShowTemplateDropdown(false);
                    }}
                    style={{
                      background: 'none',
                      border: 'none',
                      width: '100%',
                      textAlign: 'left',
                      padding: '6px 10px',
                      fontSize: 12,
                      color: themeColors.text,
                      cursor: 'pointer',
                      borderRadius: 3,
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = isDark ? '#2A2E39' : '#F0F3FA')}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                  >
                    Reset Defaults
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              data-testid="indicator-reset-defaults-btn"
              onClick={handleResetDefaults}
              style={{
                background: 'none',
                border: 'none',
                color: themeColors.subText,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Reset Defaults
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              data-testid="indicator-settings-cancel-btn"
              onClick={closeIndicatorSettingsModal}
              style={{
                background: themeColors.btnBg,
                border: `1px solid ${themeColors.btnBorder}`,
                borderRadius: 4,
                padding: '6px 14px',
                fontSize: 13,
                fontWeight: 600,
                color: themeColors.btnText,
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="indicator-settings-apply-btn"
              onClick={handleApply}
              style={{
                background: themeColors.btnOkBg,
                border: 'none',
                borderRadius: 4,
                padding: '6px 16px',
                fontSize: 13,
                fontWeight: 600,
                color: themeColors.btnOkText,
                cursor: 'pointer',
              }}
            >
              Ok
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
