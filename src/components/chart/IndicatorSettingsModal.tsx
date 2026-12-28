import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Maximize2, X } from 'lucide-react';
import { formatIndicatorDisplayName } from '../../chart-engine/indicators';
import { useAppStore } from '../../store/useAppStore';
import type { IndicatorConfig, IndicatorTypeId } from '../../types/market';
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
  if (typeId === 'ema_ribbon') {
    return {
      color: '#22D3EE',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      source: 'close',
      showLastValue: true,
      showName: true,
      params: { ema1: 9, ema2: 20, ema3: 50, ema4: 200 },
      lineStyles: {
        ema1: { enabled: true, color: '#22D3EE', lineWidth: 2, lineStyle: 'solid' },
        ema2: { enabled: true, color: '#F59E0B', lineWidth: 2, lineStyle: 'solid' },
        ema3: { enabled: true, color: '#A855F7', lineWidth: 2, lineStyle: 'solid' },
        ema4: { enabled: true, color: '#EF4444', lineWidth: 2, lineStyle: 'solid' },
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
  if (typeId === 'ichimoku') {
    return {
      color: '#2962FF',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { conversionPeriods: 9, basePeriods: 26, laggingSpan2Periods: 52, displacement: 26 },
      lineStyles: {
        tenkan: { enabled: true, color: '#2962FF', lineWidth: 2, lineStyle: 'solid' },
        kijun: { enabled: true, color: '#EF4444', lineWidth: 2, lineStyle: 'solid' },
        spanA: { enabled: true, color: '#10B981', lineWidth: 1, lineStyle: 'dashed' },
        spanB: { enabled: true, color: '#F43F5E', lineWidth: 1, lineStyle: 'dashed' },
        chikou: { enabled: true, color: '#A855F7', lineWidth: 1, lineStyle: 'dotted' },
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
  if (typeId === 'psar') {
    return {
      color: '#22D3EE',
      lineWidth: 2,
      lineStyle: 'dotted',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { start: 0.02, increment: 0.02, maximum: 0.2 },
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
  if (typeId === 'adx') {
    return {
      color: '#F59E0B',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { diLength: 14, adxSmoothing: 14, trendLevel: 25 },
      lineStyles: {
        adx: { enabled: true, color: '#F59E0B', lineWidth: 2, lineStyle: 'solid' },
        plusDi: { enabled: true, color: '#10B981', lineWidth: 1, lineStyle: 'solid' },
        minusDi: { enabled: true, color: '#EF4444', lineWidth: 1, lineStyle: 'solid' },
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
  if (typeId === 'stoch') {
    return {
      color: '#2962FF',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { kPeriod: 14, smoothK: 3, dPeriod: 3, overbought: 80, oversold: 20 },
      lineStyles: {
        k: { enabled: true, color: '#2962FF', lineWidth: 2, lineStyle: 'solid' },
        d: { enabled: true, color: '#F59E0B', lineWidth: 1, lineStyle: 'solid' },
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
  if (typeId === 'stoch_rsi') {
    return {
      color: '#06B6D4',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      source: 'close',
      showLastValue: true,
      showName: true,
      params: { rsiPeriod: 14, stochPeriod: 14, smoothK: 3, smoothD: 3, overbought: 80, oversold: 20 },
      lineStyles: {
        k: { enabled: true, color: '#06B6D4', lineWidth: 2, lineStyle: 'solid' },
        d: { enabled: true, color: '#F97316', lineWidth: 1, lineStyle: 'solid' },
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
  if (typeId === 'keltner') {
    return {
      color: '#0EA5E9',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      source: 'close',
      showLastValue: true,
      showName: true,
      params: { period: 20, atrPeriod: 10, multiplier: 2, useEma: 1 },
      lineStyles: {
        upper: { enabled: true, color: '#38BDF8', lineWidth: 1, lineStyle: 'solid' },
        basis: { enabled: true, color: '#0EA5E9', lineWidth: 2, lineStyle: 'solid' },
        lower: { enabled: true, color: '#38BDF8', lineWidth: 1, lineStyle: 'solid' },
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
  if (typeId === 'donchian') {
    return {
      color: '#3B82F6',
      lineWidth: 1,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { period: 20 },
      lineStyles: {
        upper: { enabled: true, color: '#10B981', lineWidth: 1, lineStyle: 'solid' },
        basis: { enabled: true, color: '#3B82F6', lineWidth: 1, lineStyle: 'dashed' },
        lower: { enabled: true, color: '#EF4444', lineWidth: 1, lineStyle: 'solid' },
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
  if (typeId === 'chandelier') {
    return {
      color: '#22D3EE',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { period: 22, multiplier: 3, useClose: 1 },
      lineStyles: {
        main: { enabled: true, color: '#22D3EE', lineWidth: 2, lineStyle: 'solid' },
        longStop: { enabled: true, color: '#10B981', lineWidth: 1, lineStyle: 'dashed' },
        shortStop: { enabled: true, color: '#EF4444', lineWidth: 1, lineStyle: 'dashed' },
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
  if (typeId === 'ttm_squeeze') {
    return {
      color: '#26A69A',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { bbLength: 20, bbMult: 2, kcLength: 20, kcMult: 1.5 },
      lineStyles: {
        sqzOn: { enabled: true, color: '#EF4444', lineWidth: 2, lineStyle: 'dotted' },
        sqzOff: { enabled: true, color: '#10B981', lineWidth: 2, lineStyle: 'dotted' },
        sqzNo: { enabled: true, color: '#64748B', lineWidth: 2, lineStyle: 'dotted' },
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
  if (typeId === 'mfi') {
    return {
      color: '#10B981',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { period: 14, overbought: 80, oversold: 20 },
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
  if (typeId === 'obv') {
    return {
      color: '#3B82F6',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { smaPeriod: 20 },
      lineStyles: {
        obv: { enabled: true, color: '#3B82F6', lineWidth: 2, lineStyle: 'solid' },
        signal: { enabled: true, color: '#F59E0B', lineWidth: 1, lineStyle: 'solid' },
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
  if (typeId === 'cci') {
    return {
      color: '#F59E0B',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      source: 'hlc3',
      showLastValue: true,
      showName: true,
      params: { period: 20, upperBand: 100, lowerBand: -100 },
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
  if (typeId === 'williams_r') {
    return {
      color: '#A855F7',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { period: 14, overbought: -20, oversold: -80 },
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
  if (typeId === 'hma' || typeId === 'wma' || typeId === 'dema') {
    return {
      color: typeId === 'hma' ? '#14B8A6' : typeId === 'wma' ? '#EC4899' : '#A855F7',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      source: 'close',
      showLastValue: true,
      showName: true,
      params: { period: typeId === 'hma' ? 9 : 20 },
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
  if (typeId === 'rvol') {
    return {
      color: '#F59E0B',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { lookback: 20, threshold: 2, useTimeOfDay: 1 },
      lineStyles: {
        surge: { enabled: true, color: '#F59E0B', lineWidth: 2, lineStyle: 'solid' },
        above: { enabled: true, color: '#089981', lineWidth: 2, lineStyle: 'solid' },
        aboveBear: { enabled: true, color: '#F23645', lineWidth: 2, lineStyle: 'solid' },
        below: { enabled: true, color: '#787B86', lineWidth: 2, lineStyle: 'solid' },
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
  if (typeId === 'cmf') {
    return {
      color: '#10B981',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { period: 20, upperBand: 0.1, lowerBand: -0.1 },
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
  if (typeId === 'ad_line') {
    return {
      color: '#06B6D4',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { smaPeriod: 20 },
      lineStyles: {
        ad: { enabled: true, color: '#06B6D4', lineWidth: 2, lineStyle: 'solid' },
        signal: { enabled: true, color: '#F59E0B', lineWidth: 1, lineStyle: 'solid' },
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
  if (typeId === 'ao') {
    return {
      color: '#089981',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      showLastValue: true,
      showName: true,
      params: { fastPeriod: 5, slowPeriod: 34 },
      lineStyles: {
        up: { enabled: true, color: '#089981', lineWidth: 2, lineStyle: 'solid' },
        down: { enabled: true, color: '#F23645', lineWidth: 2, lineStyle: 'solid' },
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
  if (typeId === 'roc') {
    return {
      color: '#3B82F6',
      lineWidth: 2,
      lineStyle: 'solid',
      plotType: 'line',
      source: 'close',
      showLastValue: true,
      showName: true,
      params: { period: 9 },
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
  if (typeId === 'bbw' || typeId === 'bb_pct_b') {
    return {
      color: typeId === 'bbw' ? '#8B5CF6' : '#EC4899',
      lineWidth: 2,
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
  return {
    color: '#2962FF',
    lineWidth: 2,
    lineStyle: 'solid',
    plotType: 'line',
    source:
      typeId === 'sma' ||
      typeId === 'ema' ||
      typeId === 'rsi'
        ? 'close'
        : undefined,
    showLastValue: true,
    showName: true,
    params:
      typeId === 'volume'
        ? {}
        : typeId === 'rsi' || typeId === 'atr'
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
        source:
          indicator.source ??
          (isVwapIndicator || indicator.typeId === 'cci' ? 'hlc3' : 'close'),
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

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (
          showSourceDropdown ||
          showPeriodDropdown ||
          showTimezoneDropdown ||
          showLineWidthDropdown ||
          showLineStyleDropdown ||
          showTemplateDropdown
        ) {
          setShowSourceDropdown(false);
          setShowPeriodDropdown(false);
          setShowTimezoneDropdown(false);
          setShowLineWidthDropdown(false);
          setShowLineStyleDropdown(false);
          setShowTemplateDropdown(false);
          return;
        }
        closeIndicatorSettingsModal();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    isOpen,
    closeIndicatorSettingsModal,
    showSourceDropdown,
    showPeriodDropdown,
    showTimezoneDropdown,
    showLineWidthDropdown,
    showLineStyleDropdown,
    showTemplateDropdown,
  ]);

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
    const resolvedType = (draft.typeId || 'vwap') as IndicatorTypeId;
    const defaults = getDefaultIndicatorConfig(resolvedType);
    const updated: IndicatorConfig = {
      ...draft,
      ...defaults,
      mtfTimeframe: 'chart',
      id: draft.id,
      name: formatIndicatorDisplayName(resolvedType, defaults.params),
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
                  ) : draft.typeId === 'cvd' ? null : draft.typeId === 'pace_of_tape' ? (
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
                  ) : draft.typeId === 'volume' ? (
                    <div style={{ padding: '8px 0', color: themeColors.subText, fontSize: 13 }}>
                      Volume Histogram plots traded candle volume along the lower margin of the main chart.
                    </div>
                  ) : draft.typeId === 'ema_ribbon' ? (
                    <>
                      {(
                        [
                          { key: 'ema1', label: 'EMA 1 Length', def: 9 },
                          { key: 'ema2', label: 'EMA 2 Length', def: 20 },
                          { key: 'ema3', label: 'EMA 3 Length', def: 50 },
                          { key: 'ema4', label: 'EMA 4 Length', def: 200 },
                        ] as const
                      ).map((row) => (
                        <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>{row.label}</label>
                          <input
                            type="number"
                            min={0}
                            max={500}
                            data-testid={`indicator-param-${row.key}`}
                            value={draft.params?.[row.key] ?? row.def}
                            onChange={(e) => {
                              const parsed = parseInt(e.target.value, 10);
                              setDraft({
                                ...draft,
                                params: {
                                  ...draft.params,
                                  [row.key]: Number.isFinite(parsed) && parsed >= 0 ? Math.min(500, parsed) : row.def,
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
                      ))}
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
                    </>
                  ) : draft.typeId === 'ichimoku' ? (
                    <>
                      {(
                        [
                          { key: 'conversionPeriods', label: 'Conversion Line (Tenkan)', def: 9 },
                          { key: 'basePeriods', label: 'Base Line (Kijun)', def: 26 },
                          { key: 'laggingSpan2Periods', label: 'Leading Span B Length', def: 52 },
                          { key: 'displacement', label: 'Displacement', def: 26 },
                        ] as const
                      ).map((row) => (
                        <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>{row.label}</label>
                          <input
                            type="number"
                            min={1}
                            max={300}
                            data-testid={`indicator-param-${row.key}`}
                            value={draft.params?.[row.key] ?? row.def}
                            onChange={(e) => {
                              const parsed = parseInt(e.target.value, 10);
                              setDraft({
                                ...draft,
                                params: {
                                  ...draft.params,
                                  [row.key]: Number.isFinite(parsed) && parsed >= 1 ? Math.min(300, parsed) : row.def,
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
                      ))}
                    </>
                  ) : draft.typeId === 'psar' ? (
                    <>
                      {(
                        [
                          { key: 'start', label: 'Start AF', def: 0.02, step: '0.01' },
                          { key: 'increment', label: 'Increment', def: 0.02, step: '0.01' },
                          { key: 'maximum', label: 'Max Value', def: 0.2, step: '0.05' },
                        ] as const
                      ).map((row) => (
                        <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>{row.label}</label>
                          <input
                            type="number"
                            step={row.step}
                            min={0.001}
                            max={1}
                            data-testid={`indicator-param-${row.key}`}
                            value={draft.params?.[row.key] ?? row.def}
                            onChange={(e) => {
                              const parsed = parseFloat(e.target.value);
                              setDraft({
                                ...draft,
                                params: {
                                  ...draft.params,
                                  [row.key]: Number.isFinite(parsed) && parsed > 0 ? parsed : row.def,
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
                      ))}
                    </>
                  ) : draft.typeId === 'adx' ? (
                    <>
                      {(
                        [
                          { key: 'diLength', label: 'DI Length', def: 14 },
                          { key: 'adxSmoothing', label: 'ADX Smoothing', def: 14 },
                          { key: 'trendLevel', label: 'Trend Threshold Line', def: 25 },
                        ] as const
                      ).map((row) => (
                        <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>{row.label}</label>
                          <input
                            type="number"
                            min={2}
                            max={100}
                            data-testid={`indicator-param-${row.key}`}
                            value={draft.params?.[row.key] ?? row.def}
                            onChange={(e) => {
                              const parsed = parseInt(e.target.value, 10);
                              setDraft({
                                ...draft,
                                params: {
                                  ...draft.params,
                                  [row.key]: Number.isFinite(parsed) && parsed >= 2 ? Math.min(100, parsed) : row.def,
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
                      ))}
                    </>
                  ) : draft.typeId === 'stoch' ? (
                    <>
                      {(
                        [
                          { key: 'kPeriod', label: '%K Length', def: 14 },
                          { key: 'smoothK', label: '%K Smoothing', def: 3 },
                          { key: 'dPeriod', label: '%D Smoothing', def: 3 },
                          { key: 'overbought', label: 'Overbought Level', def: 80 },
                          { key: 'oversold', label: 'Oversold Level', def: 20 },
                        ] as const
                      ).map((row) => (
                        <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>{row.label}</label>
                          <input
                            type="number"
                            min={1}
                            max={200}
                            data-testid={`indicator-param-${row.key}`}
                            value={draft.params?.[row.key] ?? row.def}
                            onChange={(e) => {
                              const parsed = parseInt(e.target.value, 10);
                              setDraft({
                                ...draft,
                                params: {
                                  ...draft.params,
                                  [row.key]: Number.isFinite(parsed) && parsed >= 1 ? Math.min(200, parsed) : row.def,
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
                      ))}
                    </>
                  ) : draft.typeId === 'stoch_rsi' ? (
                    <>
                      {(
                        [
                          { key: 'rsiPeriod', label: 'RSI Length', def: 14 },
                          { key: 'stochPeriod', label: 'Stochastic Length', def: 14 },
                          { key: 'smoothK', label: 'K Smoothing', def: 3 },
                          { key: 'smoothD', label: 'D Smoothing', def: 3 },
                          { key: 'overbought', label: 'Overbought Level', def: 80 },
                          { key: 'oversold', label: 'Oversold Level', def: 20 },
                        ] as const
                      ).map((row) => (
                        <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>{row.label}</label>
                          <input
                            type="number"
                            min={1}
                            max={200}
                            data-testid={`indicator-param-${row.key}`}
                            value={draft.params?.[row.key] ?? row.def}
                            onChange={(e) => {
                              const parsed = parseInt(e.target.value, 10);
                              setDraft({
                                ...draft,
                                params: {
                                  ...draft.params,
                                  [row.key]: Number.isFinite(parsed) && parsed >= 1 ? Math.min(200, parsed) : row.def,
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
                      ))}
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
                    </>
                  ) : draft.typeId === 'keltner' ? (
                    <>
                      {(
                        [
                          { key: 'period', label: 'Basis Length', def: 20, min: 1, max: 500, step: '1', isFloat: false },
                          { key: 'atrPeriod', label: 'ATR Length', def: 10, min: 1, max: 200, step: '1', isFloat: false },
                          { key: 'multiplier', label: 'ATR Multiplier', def: 2, min: 0.1, max: 20, step: '0.1', isFloat: true },
                        ] as const
                      ).map((row) => (
                        <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>{row.label}</label>
                          <input
                            type="number"
                            min={row.min}
                            max={row.max}
                            step={row.step}
                            data-testid={`indicator-param-${row.key}`}
                            value={draft.params?.[row.key] ?? row.def}
                            onChange={(e) => {
                              const parsed = row.isFloat ? parseFloat(e.target.value) : parseInt(e.target.value, 10);
                              setDraft({
                                ...draft,
                                params: {
                                  ...draft.params,
                                  [row.key]: Number.isFinite(parsed) && parsed >= row.min ? Math.min(row.max, parsed) : row.def,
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
                      ))}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Basis MA Type</label>
                        <select
                          data-testid="indicator-param-useEma"
                          value={(draft.params?.useEma ?? 1) === 0 ? '0' : '1'}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, useEma: e.target.value === '0' ? 0 : 1 },
                            })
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
                          <option value="1">EMA (Exponential)</option>
                          <option value="0">SMA (Simple)</option>
                        </select>
                      </div>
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
                    </>
                  ) : draft.typeId === 'chandelier' ? (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>ATR Period</label>
                        <input
                          type="number"
                          min={1}
                          max={200}
                          data-testid="indicator-param-period"
                          value={draft.params?.period ?? 22}
                          onChange={(e) => {
                            const parsed = parseInt(e.target.value, 10);
                            setDraft({
                              ...draft,
                              params: {
                                ...draft.params,
                                period: Number.isFinite(parsed) && parsed >= 1 ? Math.min(200, parsed) : 22,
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
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>ATR Multiplier</label>
                        <input
                          type="number"
                          step="0.1"
                          min={0.1}
                          max={20}
                          data-testid="indicator-param-multiplier"
                          value={draft.params?.multiplier ?? 3}
                          onChange={(e) => {
                            const parsed = parseFloat(e.target.value);
                            setDraft({
                              ...draft,
                              params: {
                                ...draft.params,
                                multiplier: Number.isFinite(parsed) && parsed >= 0.1 ? Math.min(20, parsed) : 3,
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
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Extremum Source</label>
                        <select
                          data-testid="indicator-param-useClose"
                          value={(draft.params?.useClose ?? 1) === 0 ? '0' : '1'}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, useClose: e.target.value === '0' ? 0 : 1 },
                            })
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
                          <option value="1">Close Price (TV Default)</option>
                          <option value="0">High / Low Wicks</option>
                        </select>
                      </div>
                    </>
                  ) : draft.typeId === 'ttm_squeeze' ? (
                    <>
                      {(
                        [
                          { key: 'bbLength', label: 'Bollinger Length', def: 20, min: 2, max: 200, step: '1', isFloat: false },
                          { key: 'bbMult', label: 'Bollinger MultFactor', def: 2, min: 0.1, max: 10, step: '0.1', isFloat: true },
                          { key: 'kcLength', label: 'Keltner Length', def: 20, min: 2, max: 200, step: '1', isFloat: false },
                          { key: 'kcMult', label: 'Keltner MultFactor', def: 1.5, min: 0.1, max: 10, step: '0.1', isFloat: true },
                        ] as const
                      ).map((row) => (
                        <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>{row.label}</label>
                          <input
                            type="number"
                            min={row.min}
                            max={row.max}
                            step={row.step}
                            data-testid={`indicator-param-${row.key}`}
                            value={draft.params?.[row.key] ?? row.def}
                            onChange={(e) => {
                              const parsed = row.isFloat ? parseFloat(e.target.value) : parseInt(e.target.value, 10);
                              setDraft({
                                ...draft,
                                params: {
                                  ...draft.params,
                                  [row.key]: Number.isFinite(parsed) && parsed >= row.min ? Math.min(row.max, parsed) : row.def,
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
                      ))}
                    </>
                  ) : draft.typeId === 'mfi' ? (
                    <>
                      {(
                        [
                          { key: 'period', label: 'MFI Length', def: 14, min: 2, max: 200 },
                          { key: 'overbought', label: 'Overbought Level', def: 80, min: 50, max: 99 },
                          { key: 'oversold', label: 'Oversold Level', def: 20, min: 1, max: 50 },
                        ] as const
                      ).map((row) => (
                        <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>{row.label}</label>
                          <input
                            type="number"
                            min={row.min}
                            max={row.max}
                            data-testid={`indicator-param-${row.key}`}
                            value={draft.params?.[row.key] ?? row.def}
                            onChange={(e) => {
                              const parsed = parseInt(e.target.value, 10);
                              setDraft({
                                ...draft,
                                params: {
                                  ...draft.params,
                                  [row.key]: Number.isFinite(parsed) ? Math.max(row.min, Math.min(row.max, parsed)) : row.def,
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
                      ))}
                    </>
                  ) : draft.typeId === 'obv' ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <label style={{ color: themeColors.text, fontWeight: 600 }}>Signal SMA Length (0 = Off)</label>
                      <input
                        type="number"
                        min={0}
                        max={200}
                        data-testid="indicator-param-smaPeriod"
                        value={draft.params?.smaPeriod ?? 20}
                        onChange={(e) => {
                          const parsed = parseInt(e.target.value, 10);
                          setDraft({
                            ...draft,
                            params: {
                              ...draft.params,
                              smaPeriod: Number.isFinite(parsed) && parsed >= 0 ? Math.min(200, parsed) : 20,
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
                  ) : draft.typeId === 'cci' ? (
                    <>
                      {(
                        [
                          { key: 'period', label: 'CCI Length', def: 20, min: 2, max: 500 },
                          { key: 'upperBand', label: 'Upper Band', def: 100, min: 10, max: 500 },
                          { key: 'lowerBand', label: 'Lower Band', def: -100, min: -500, max: -10 },
                        ] as const
                      ).map((row) => (
                        <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>{row.label}</label>
                          <input
                            type="number"
                            min={row.min}
                            max={row.max}
                            data-testid={`indicator-param-${row.key}`}
                            value={draft.params?.[row.key] ?? row.def}
                            onChange={(e) => {
                              const parsed = parseInt(e.target.value, 10);
                              setDraft({
                                ...draft,
                                params: {
                                  ...draft.params,
                                  [row.key]: Number.isFinite(parsed) ? Math.max(row.min, Math.min(row.max, parsed)) : row.def,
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
                      ))}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Source</label>
                        <select
                          data-testid="indicator-param-source"
                          value={draft.source ?? 'hlc3'}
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
                    </>
                  ) : draft.typeId === 'williams_r' ? (
                    <>
                      {(
                        [
                          { key: 'period', label: '%R Length', def: 14, min: 2, max: 500 },
                          { key: 'overbought', label: 'Overbought Level', def: -20, min: -50, max: -1 },
                          { key: 'oversold', label: 'Oversold Level', def: -80, min: -99, max: -50 },
                        ] as const
                      ).map((row) => (
                        <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ color: themeColors.text, fontWeight: 600 }}>{row.label}</label>
                          <input
                            type="number"
                            min={row.min}
                            max={row.max}
                            data-testid={`indicator-param-${row.key}`}
                            value={draft.params?.[row.key] ?? row.def}
                            onChange={(e) => {
                              const parsed = parseInt(e.target.value, 10);
                              setDraft({
                                ...draft,
                                params: {
                                  ...draft.params,
                                  [row.key]: Number.isFinite(parsed) ? Math.max(row.min, Math.min(row.max, parsed)) : row.def,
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
                      ))}
                    </>
                  ) : draft.typeId === 'rvol' ? (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Lookback Sessions / Bars</label>
                        <input
                          type="number"
                          min={2}
                          max={200}
                          data-testid="indicator-param-lookback"
                          value={draft.params?.lookback ?? 20}
                          onChange={(e) => {
                            const parsed = parseInt(e.target.value, 10);
                            setDraft({
                              ...draft,
                              params: {
                                ...draft.params,
                                lookback: Number.isFinite(parsed) ? Math.max(2, Math.min(200, parsed)) : 20,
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
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Surge Threshold (×)</label>
                        <input
                          type="number"
                          step="0.1"
                          min={1.1}
                          max={10}
                          data-testid="indicator-param-threshold"
                          value={draft.params?.threshold ?? 2}
                          onChange={(e) => {
                            const parsed = parseFloat(e.target.value);
                            setDraft({
                              ...draft,
                              params: {
                                ...draft.params,
                                threshold: Number.isFinite(parsed) ? Math.max(1.1, Math.min(10, parsed)) : 2,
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
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Baseline Mode</label>
                        <select
                          data-testid="indicator-param-useTimeOfDay"
                          value={(draft.params?.useTimeOfDay ?? 1) === 0 ? '0' : '1'}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, useTimeOfDay: e.target.value === '0' ? 0 : 1 },
                            })
                          }
                          style={{
                            width: 190,
                            padding: '6px 10px',
                            borderRadius: 4,
                            background: themeColors.inputBg,
                            border: `1px solid ${themeColors.inputBorder}`,
                            color: themeColors.inputText,
                            fontSize: 13,
                          }}
                        >
                          <option value="1">Same Time-of-Day Average</option>
                          <option value="0">Rolling Window SMA</option>
                        </select>
                      </div>
                    </>
                  ) : draft.typeId === 'cmf' ? (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>CMF Length</label>
                        <input
                          type="number"
                          min={2}
                          max={500}
                          data-testid="indicator-param-period"
                          value={draft.params?.period ?? 20}
                          onChange={(e) => {
                            const parsed = parseInt(e.target.value, 10);
                            setDraft({
                              ...draft,
                              params: {
                                ...draft.params,
                                period: Number.isFinite(parsed) ? Math.max(2, Math.min(500, parsed)) : 20,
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
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Bullish Threshold</label>
                        <input
                          type="number"
                          step="0.05"
                          min={0.01}
                          max={0.95}
                          data-testid="indicator-param-upperBand"
                          value={draft.params?.upperBand ?? 0.1}
                          onChange={(e) => {
                            const parsed = parseFloat(e.target.value);
                            setDraft({
                              ...draft,
                              params: {
                                ...draft.params,
                                upperBand: Number.isFinite(parsed) ? Math.max(0.01, Math.min(0.95, parsed)) : 0.1,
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
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Bearish Threshold</label>
                        <input
                          type="number"
                          step="0.05"
                          min={-0.95}
                          max={-0.01}
                          data-testid="indicator-param-lowerBand"
                          value={draft.params?.lowerBand ?? -0.1}
                          onChange={(e) => {
                            const parsed = parseFloat(e.target.value);
                            setDraft({
                              ...draft,
                              params: {
                                ...draft.params,
                                lowerBand: Number.isFinite(parsed) ? Math.max(-0.95, Math.min(-0.01, parsed)) : -0.1,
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
                    </>
                  ) : draft.typeId === 'ad_line' ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <label style={{ color: themeColors.text, fontWeight: 600 }}>Signal SMA Length (0 = Off)</label>
                      <input
                        type="number"
                        min={0}
                        max={200}
                        data-testid="indicator-param-smaPeriod"
                        value={draft.params?.smaPeriod ?? 20}
                        onChange={(e) => {
                          const parsed = parseInt(e.target.value, 10);
                          setDraft({
                            ...draft,
                            params: {
                              ...draft.params,
                              smaPeriod: Number.isFinite(parsed) && parsed >= 0 ? Math.min(200, parsed) : 20,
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
                  ) : draft.typeId === 'ao' ? (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Fast SMA Length</label>
                        <input
                          type="number"
                          min={1}
                          max={200}
                          data-testid="indicator-param-fastPeriod"
                          value={draft.params?.fastPeriod ?? 5}
                          onChange={(e) => {
                            const parsed = parseInt(e.target.value, 10);
                            setDraft({
                              ...draft,
                              params: {
                                ...draft.params,
                                fastPeriod: Number.isFinite(parsed) ? Math.max(1, Math.min(200, parsed)) : 5,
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
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={{ color: themeColors.text, fontWeight: 600 }}>Slow SMA Length</label>
                        <input
                          type="number"
                          min={2}
                          max={500}
                          data-testid="indicator-param-slowPeriod"
                          value={draft.params?.slowPeriod ?? 34}
                          onChange={(e) => {
                            const parsed = parseInt(e.target.value, 10);
                            setDraft({
                              ...draft,
                              params: {
                                ...draft.params,
                                slowPeriod: Number.isFinite(parsed) ? Math.max(2, Math.min(500, parsed)) : 34,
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
                    </>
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
                            (draft.typeId === 'rsi' || draft.typeId === 'atr'
                              ? 14
                              : draft.typeId === 'hma' || draft.typeId === 'roc'
                                ? 9
                                : 20)
                          }
                          onChange={(e) => {
                            const parsed = parseInt(e.target.value, 10);
                            const fallbackPeriod =
                              draft.typeId === 'rsi' || draft.typeId === 'atr'
                                ? 14
                                : draft.typeId === 'hma' || draft.typeId === 'roc'
                                  ? 9
                                  : 20;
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
                        draft.typeId === 'hma' ||
                        draft.typeId === 'wma' ||
                        draft.typeId === 'dema' ||
                        draft.typeId === 'bb' ||
                        draft.typeId === 'bbw' ||
                        draft.typeId === 'bb_pct_b' ||
                        draft.typeId === 'roc' ||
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
                      {(draft.typeId === 'bb' || draft.typeId === 'bbw' || draft.typeId === 'bb_pct_b') && (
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

              {draft.typeId === 'cvd' && draft.plotType === 'candles' ? (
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
              ) : draft.typeId === 'ema_ribbon' ||
                draft.typeId === 'ichimoku' ||
                draft.typeId === 'adx' ||
                draft.typeId === 'stoch' ||
                draft.typeId === 'stoch_rsi' ||
                draft.typeId === 'keltner' ||
                draft.typeId === 'donchian' ||
                draft.typeId === 'chandelier' ||
                draft.typeId === 'obv' ||
                draft.typeId === 'ad_line' ||
                draft.typeId === 'rvol' ||
                draft.typeId === 'ao' ||
                draft.typeId === 'ttm_squeeze' ? null : (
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

              {/* Multi-Line Customization Rows (EMA Ribbon / Ichimoku / ADX / Stoch / Stoch RSI) */}
              {(() => {
                const subLines: Array<{
                  key: string;
                  label: string;
                  defColor: string;
                  defWidth: 1 | 2 | 3 | 4;
                  defStyle: 'solid' | 'dashed' | 'dotted';
                }> =
                  draft.typeId === 'ema_ribbon'
                    ? [
                        { key: 'ema1', label: `EMA ${draft.params?.ema1 ?? 9}`, defColor: '#22D3EE', defWidth: 2, defStyle: 'solid' },
                        { key: 'ema2', label: `EMA ${draft.params?.ema2 ?? 20}`, defColor: '#F59E0B', defWidth: 2, defStyle: 'solid' },
                        { key: 'ema3', label: `EMA ${draft.params?.ema3 ?? 50}`, defColor: '#A855F7', defWidth: 2, defStyle: 'solid' },
                        { key: 'ema4', label: `EMA ${draft.params?.ema4 ?? 200}`, defColor: '#EF4444', defWidth: 2, defStyle: 'solid' },
                      ]
                    : draft.typeId === 'ichimoku'
                      ? [
                          { key: 'tenkan', label: 'Conversion (Tenkan)', defColor: '#2962FF', defWidth: 2, defStyle: 'solid' },
                          { key: 'kijun', label: 'Base (Kijun)', defColor: '#EF4444', defWidth: 2, defStyle: 'solid' },
                          { key: 'spanA', label: 'Leading Span A', defColor: '#10B981', defWidth: 1, defStyle: 'dashed' },
                          { key: 'spanB', label: 'Leading Span B', defColor: '#F43F5E', defWidth: 1, defStyle: 'dashed' },
                          { key: 'chikou', label: 'Lagging (Chikou)', defColor: '#A855F7', defWidth: 1, defStyle: 'dotted' },
                        ]
                      : draft.typeId === 'adx'
                        ? [
                            { key: 'adx', label: 'ADX Line', defColor: '#F59E0B', defWidth: 2, defStyle: 'solid' },
                            { key: 'plusDi', label: '+DI Line', defColor: '#10B981', defWidth: 1, defStyle: 'solid' },
                            { key: 'minusDi', label: '-DI Line', defColor: '#EF4444', defWidth: 1, defStyle: 'solid' },
                          ]
                        : draft.typeId === 'stoch'
                          ? [
                              { key: 'k', label: '%K Line', defColor: '#2962FF', defWidth: 2, defStyle: 'solid' },
                              { key: 'd', label: '%D Signal', defColor: '#F59E0B', defWidth: 1, defStyle: 'solid' },
                            ]
                          : draft.typeId === 'stoch_rsi'
                            ? [
                                { key: 'k', label: '%K Line', defColor: '#06B6D4', defWidth: 2, defStyle: 'solid' },
                                { key: 'd', label: '%D Signal', defColor: '#F97316', defWidth: 1, defStyle: 'solid' },
                              ]
                            : draft.typeId === 'keltner'
                              ? [
                                  { key: 'upper', label: 'Upper Band', defColor: '#38BDF8', defWidth: 1, defStyle: 'solid' },
                                  { key: 'basis', label: 'Basis Line', defColor: '#0EA5E9', defWidth: 2, defStyle: 'solid' },
                                  { key: 'lower', label: 'Lower Band', defColor: '#38BDF8', defWidth: 1, defStyle: 'solid' },
                                ]
                              : draft.typeId === 'donchian'
                                ? [
                                    { key: 'upper', label: 'Upper Channel', defColor: '#10B981', defWidth: 1, defStyle: 'solid' },
                                    { key: 'basis', label: 'Midline', defColor: '#3B82F6', defWidth: 1, defStyle: 'dashed' },
                                    { key: 'lower', label: 'Lower Channel', defColor: '#EF4444', defWidth: 1, defStyle: 'solid' },
                                  ]
                                : draft.typeId === 'chandelier'
                                  ? [
                                      { key: 'main', label: 'Active Trailing Stop', defColor: '#22D3EE', defWidth: 2, defStyle: 'solid' },
                                      { key: 'longStop', label: 'Long Exit Rail', defColor: '#10B981', defWidth: 1, defStyle: 'dashed' },
                                      { key: 'shortStop', label: 'Short Exit Rail', defColor: '#EF4444', defWidth: 1, defStyle: 'dashed' },
                                    ]
                                  : draft.typeId === 'obv'
                                    ? [
                                        { key: 'obv', label: 'OBV Line', defColor: '#3B82F6', defWidth: 2, defStyle: 'solid' },
                                        { key: 'signal', label: 'Signal SMA', defColor: '#F59E0B', defWidth: 1, defStyle: 'solid' },
                                      ]
                                    : draft.typeId === 'ad_line'
                                      ? [
                                          { key: 'ad', label: 'A/D Line', defColor: '#06B6D4', defWidth: 2, defStyle: 'solid' },
                                          { key: 'signal', label: 'Signal SMA', defColor: '#F59E0B', defWidth: 1, defStyle: 'solid' },
                                        ]
                                      : draft.typeId === 'rvol'
                                        ? [
                                            { key: 'surge', label: 'Surge Bar (≥ Threshold)', defColor: '#F59E0B', defWidth: 2, defStyle: 'solid' },
                                            { key: 'above', label: 'Above Avg (Bullish)', defColor: '#089981', defWidth: 2, defStyle: 'solid' },
                                            { key: 'aboveBear', label: 'Above Avg (Bearish)', defColor: '#F23645', defWidth: 2, defStyle: 'solid' },
                                            { key: 'below', label: 'Low Volume (< 1.0x)', defColor: '#787B86', defWidth: 2, defStyle: 'solid' },
                                          ]
                                        : draft.typeId === 'ao'
                                          ? [
                                              { key: 'up', label: 'Rising Momentum Bar', defColor: '#089981', defWidth: 2, defStyle: 'solid' },
                                              { key: 'down', label: 'Falling Momentum Bar', defColor: '#F23645', defWidth: 2, defStyle: 'solid' },
                                            ]
                                          : draft.typeId === 'ttm_squeeze'
                                      ? [
                                          { key: 'sqzOn', label: 'Squeeze ON Dots', defColor: '#EF4444', defWidth: 2, defStyle: 'dotted' },
                                          { key: 'sqzOff', label: 'Squeeze OFF Dots', defColor: '#10B981', defWidth: 2, defStyle: 'dotted' },
                                          { key: 'sqzNo', label: 'Neutral Dots', defColor: '#64748B', defWidth: 2, defStyle: 'dotted' },
                                        ]
                                      : [];
                if (subLines.length === 0) return null;
                const isColorOnlySubLines =
                  draft.typeId === 'ttm_squeeze' || draft.typeId === 'rvol' || draft.typeId === 'ao';
                const hideEnableCheckbox = draft.typeId === 'rvol' || draft.typeId === 'ao';
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingBottom: 6, borderBottom: `1px solid ${themeColors.border}` }}>
                    {subLines.map((sl) => {
                      const cur = draft.lineStyles?.[sl.key];
                      const enabled = hideEnableCheckbox ? true : cur?.enabled !== false;
                      const col = cur?.color || sl.defColor;
                      const lw = cur?.lineWidth ?? sl.defWidth;
                      const ls = cur?.lineStyle ?? sl.defStyle;
                      const patchSubLine = (patch: Partial<{ enabled: boolean; color: string; lineWidth: 1 | 2 | 3 | 4; lineStyle: 'solid' | 'dashed' | 'dotted' }>) => {
                        const isPrimarySlot =
                          sl.key === 'ema1' ||
                          sl.key === 'tenkan' ||
                          sl.key === 'adx' ||
                          sl.key === 'k' ||
                          sl.key === 'basis' ||
                          sl.key === 'main' ||
                          sl.key === 'obv' ||
                          sl.key === 'ad' ||
                          sl.key === 'surge' ||
                          sl.key === 'up';
                        setDraft({
                          ...draft,
                          ...(isPrimarySlot && patch.color ? { color: patch.color } : {}),
                          lineStyles: {
                            ...(draft.lineStyles ?? {}),
                            [sl.key]: { enabled, color: col, lineWidth: lw, lineStyle: ls, ...patch },
                          },
                        });
                      };
                      return (
                        <div
                          key={sl.key}
                          data-testid={`indicator-subline-${sl.key}`}
                          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                        >
                          <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: hideEnableCheckbox ? 'default' : 'pointer', color: themeColors.text }}>
                            {!hideEnableCheckbox && (
                              <input
                                type="checkbox"
                                data-testid={`indicator-subline-enable-${sl.key}`}
                                checked={enabled}
                                onChange={(e) => patchSubLine({ enabled: e.target.checked })}
                                style={{ width: 14, height: 14, accentColor: '#2962FF', cursor: 'pointer' }}
                              />
                            )}
                            <span style={{ fontSize: 12.5 }}>{sl.label}</span>
                          </label>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            {!isColorOnlySubLines && (
                              <>
                                <select
                                  aria-label={`${sl.label} width`}
                                  data-testid={`indicator-subline-width-${sl.key}`}
                                  disabled={!enabled}
                                  value={lw}
                                  onChange={(e) => patchSubLine({ lineWidth: Number(e.target.value) as 1 | 2 | 3 | 4 })}
                                  style={{
                                    padding: '3px 6px',
                                    borderRadius: 4,
                                    background: themeColors.inputBg,
                                    border: `1px solid ${themeColors.inputBorder}`,
                                    color: themeColors.inputText,
                                    fontSize: 12,
                                  }}
                                >
                                  {LINE_WIDTHS.map((w) => (
                                    <option key={w} value={w}>{w}px</option>
                                  ))}
                                </select>
                                <select
                                  aria-label={`${sl.label} style`}
                                  data-testid={`indicator-subline-style-${sl.key}`}
                                  disabled={!enabled}
                                  value={ls}
                                  onChange={(e) => patchSubLine({ lineStyle: e.target.value as 'solid' | 'dashed' | 'dotted' })}
                                  style={{
                                    padding: '3px 6px',
                                    borderRadius: 4,
                                    background: themeColors.inputBg,
                                    border: `1px solid ${themeColors.inputBorder}`,
                                    color: themeColors.inputText,
                                    fontSize: 12,
                                  }}
                                >
                                  {LINE_STYLES.map((st) => (
                                    <option key={st.id} value={st.id}>{st.label}</option>
                                  ))}
                                </select>
                              </>
                            )}
                            <TradingViewColorPicker
                              color={col}
                              disabled={!enabled}
                              testId={`indicator-subline-color-${sl.key}`}
                              onApply={(nextCol) => patchSubLine({ color: nextCol })}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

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
