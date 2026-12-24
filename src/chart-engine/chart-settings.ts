/**
 * Chart Settings Validation, Sanitization, Migration, and Color Utilities.
 */

import { VALID_CHART_TIMEZONES } from '../utils/timezones';
import {
  parseCustomHtfTimeframes,
  serializeCustomHtfTimeframes,
} from './htf-candles';
import type {
  ChartButtonsVisibility,
  ChartLineStyleId,
  ChartPrecisionSetting,
  ChartSettings,
  ChartTimezoneId,
  PriceScaleModeId,
  PriceScalePosition,
  RenkoLockedAnchor,
} from '../types/market';

export const DEFAULT_CHART_SETTINGS: Readonly<ChartSettings> = Object.freeze({
  // Core / Legacy fields
  backgroundColor: '#090C12',
  bullishColor: '#089981',
  bearishColor: '#F23645',
  showGrid: true,
  showHorizontalGrid: true,
  showVerticalGrid: true,
  gridOpacity: 0.45,
  showCrosshair: true,
  autoScale: true,
  logScale: false,
  rightPriceScaleVisible: true,
  showVolume: false,
  volumeOpacity: 0.5,
  renkoMethod: 'ATR',
  renkoVariant: 'classic',
  renkoSource: 'CLOSE',
  renkoWicks: true,
  renkoBoxSize: 100,
  renkoAtrPeriod: 14,
  renkoAtrMultiplier: 1.0,
  renkoAtrTimeframe: 'chart',
  unirenkoTrendStep: 1.0,
  unirenkoReversalStep: 2.0,
  unirenkoOpenOffsetPct: 50,
  renkoBullishColor: '#089981',
  renkoBearishColor: '#F23645',
  renkoLockedAtrBoxes: {},
  renkoLockedAnchors: {},
  tickExactNonTimeBars: false,
  nonTimeBarProgressVisible: true,
  sessionFilterMode: 'ETH',
  volumeCandlesProportionalWidth: true,
  rangeBarMode: 'auto',
  rangeBarVariant: 'grid',
  rangeBarSize: 0,
  rangeBarMinVolume: 0,
  rangeBarReversalMultiplier: 2.0,
  rangeBarWickless: true,
  volumeBarSize: 0,
  deltaBarSize: 0,
  tickBarSize: 0,
  reversalBarMinMove: 0,
  reversalBarReversalSize: 0,
  pnfBoxMethod: 'ATR',
  pnfBoxSize: 0,
  pnfReversalBoxes: 3,
  pnfSource: 'HL',
  kagiReversalMode: 'ATR',
  kagiReversalAmount: 0,
  orderflowBarFootprintOverlay: false,
  lineColor: '#2962FF',
  lineWidth: 2,
  areaLineColor: '#2962FF',
  areaTopColor: '#2962FF',
  areaBottomColor: '#2962FF',
  baselineBasePrice: 0,
  baselineTopLineColor: '#089981',
  baselineBottomLineColor: '#F23645',
  barThinBars: false,
  barOpenVisible: true,
  lineBreakCount: 3,

  // Section 1: Symbol
  colorBarsBasedOnPreviousClose: false,
  candleBodyVisible: true,
  candleBorderVisible: true,
  candleWickVisible: true,
  bullishColorOpacity: 1.0,
  bearishColorOpacity: 1.0,
  bullishBorderColor: '#089981',
  bearishBorderColor: '#F23645',
  bullishWickColor: '#089981',
  bearishWickColor: '#F23645',
  adjustDataForDividends: false,
  precision: 'default',
  timezone: 'UTC',

  // Section 2: Status line
  statusShowSymbol: true,
  statusShowExchange: true,
  statusShowDescription: true,
  statusShowMarketType: true,
  statusShowTimeframe: true,
  statusShowOhlc: true,
  statusShowPriceChange: true,
  statusShowPercentChange: true,
  statusShowCurrentPrice: true,
  statusShowLiveStatus: true,
  statusShowVolume: true,
  statusShowVolumeUnit: true,
  statusShowIndicatorValues: true,
  statusShowIndicatorTitles: true,
  statusShowIndicatorInputs: true,
  statusShowBidAsk: false,

  // Section 3: Scales and lines
  priceScalePosition: 'right',
  lockPriceScale: false,
  invertPriceScale: false,
  priceScaleMode: 'regular',
  scaleMarginTop: 0.12,
  scaleMarginBottom: 0.10,
  timeScaleVisible: true,
  showDateLabels: true,
  showTimeLabels: true,
  showSecondsOnAxis: false,
  showSessionBreaks: false,
  showPeriodSeparators: false,
  showOiLevels: false,
  showGexLevels: false,
  showMonthVertical: true,
  showMonthHorizontal: true,
  showWeekVertical: true,
  showWeekHorizontal: true,
  showDayVertical: true,
  showDayHorizontal: true,
  showYearVertical: false,
  showYearHorizontal: false,
  showDayOpen: true,
  showWeekOpen: true,
  showMonthOpen: true,
  showPrevDayHighLow: false,
  showPrevWeekHighLow: false,
  showPrevMonthHighLow: false,
  showPrevYearHighLow: false,
  daySeparatorColor: '#F23645',
  daySeparatorWidth: 1.5,
  daySeparatorStyle: 'solid',
  weekSeparatorColor: '#089981',
  weekSeparatorWidth: 1.5,
  weekSeparatorStyle: 'solid',
  monthSeparatorColor: '#2962FF',
  monthSeparatorWidth: 1.5,
  monthSeparatorStyle: 'solid',
  yearSeparatorColor: '#F59E0B',
  showDayBreak: false,
  dayBreakColor: '#F23645',
  dayBreakWidth: 1,
  dayBreakStyle: 'dashed',
  showWeekBreak: false,
  weekBreakColor: '#089981',
  weekBreakWidth: 1,
  weekBreakStyle: 'dashed',
  showMonthBreak: false,
  monthBreakColor: '#2962FF',
  monthBreakWidth: 1,
  monthBreakStyle: 'dashed',
  showYearBreak: false,
  periodSeparatorAutoMode: false,
  periodSeparatorOpacity: 0.85,
  periodSeparatorAlignment: 'auto',
  showHtfCandles: false,
  htfCandlesHidden: false,
  htfCandlesMode: 'single',
  htfCandlesCustomTimeframes: '4h',
  htfCandlesCount: 2,
  htfCandlesShowTimer: true,
  htfCandlesShowLevelsOnHover: true,
  htfCandlesShowOpenLine: false,
  htfCandlesOpacity: 0.9,
  htfCandlesRightOffset: 18,
  showTradingSessions: false,
  showTokyoSession: true,
  showLondonSession: true,
  showNewYorkSession: true,
  showSessionHighLow: true,
  showHighLowPriceLabels: false,
  showSessionBorders: true,
  tokyoSessionColor: '#00E5FF',
  londonSessionColor: '#2962FF',
  newYorkSessionColor: '#F59E0B',
  sessionTimezoneOffsetHours: 0,
  tokyoStartHourUtc: 0,
  tokyoEndHourUtc: 9,
  londonStartHourUtc: 7,
  londonEndHourUtc: 16,
  newYorkStartHourUtc: 12,
  newYorkEndHourUtc: 21,
  gridColor: '#2A2E39',
  gridLineStyle: 'solid',
  showCurrentPriceLine: true,
  showPreviousCloseLine: false,
  crosshairLabelsVisible: true,
  crosshairColor: '#758696',
  crosshairLineStyle: 'dashed',

  // Section 4: Canvas
  backgroundType: 'solid',
  backgroundGradientTopColor: '#0D111A',
  backgroundGradientBottomColor: '#070A0F',
  watermarkVisible: false,
  watermarkText: '',
  watermarkColor: '#868993',
  watermarkOpacity: 0.14,
  scaleTextColor: '#868993',
  scaleTextSize: 11,
  scaleLineColor: '#2A2E39',
  scaleLineVisible: false,
  navButtonsVisibility: 'hidden',

  // Section 5: Trading (Connected to Paper Trading & Execution)
  tradingShowBuySellButtons: true,
  tradingShowOpenPositions: true,
  tradingShowPendingOrders: true,
  tradingShowExecutedTrades: false,
  tradingShowOrderLines: true,
  tradingShowPositionLines: true,
  tradingShowStopLossLines: true,
  tradingShowTakeProfitLines: true,
  tradingShowAvgEntryPrice: true,
  tradingShowPositionQty: true,
  tradingShowUnrealizedPnl: true,
  tradingShowOrderLabels: true,
  tradingShowExecutionMarkers: false,

  // Section 6: Alerts
  alertsShowMarkers: false,
  alertsShowLabels: true,
  alertsShowPriceLines: true,
  alertsShowTriggerMarkers: false,
  alertsShowActive: true,
  alertsShowExpired: false,
  alertsMarkerColor: '#F59E0B',
  alertsLineStyle: 'dashed',
  alertsNotificationsVisible: true,

  // Section 7: Events
  eventsShowEconomic: false,
  economicNewsHidden: false,
  economicNewsImpactFilter: 'high',
  economicNewsCurrencyScope: 'auto',
  economicNewsShowVerticalLines: false,
  economicNewsShowCountdown: true,
  economicNewsShowPast: true,
  eventsShowEarnings: false,
  eventsShowDividends: false,
  eventsShowSplits: false,
  eventsShowOther: false,
  eventsMarkersVisible: true,
  eventsLabelsVisible: false,
  eventsColor: '#2962FF',

  // COT (Commitments of Traders) Chart Indicator Sub-Pane
  showCotSubPane: false,
  cotSubPaneHidden: false,
  cotReportMode: 'legacy',
  cotDisplayMetric: 'net',
  cotLookbackWeeks: 52,
  cotSubPaneHeight: 156,
});

const HEX_COLOR_REGEX = /^#([0-9A-Fa-f]{6})$/;
const VALID_LINE_STYLES = new Set<ChartLineStyleId>(['solid', 'dotted', 'dashed']);
const VALID_SCALE_POSITIONS = new Set<PriceScalePosition>(['right', 'left', 'both', 'none']);
const VALID_SCALE_MODES = new Set<PriceScaleModeId>([
  'regular',
  'percentage',
  'logarithmic',
  'indexed100',
]);
const VALID_NAV_VISIBILITY = new Set<ChartButtonsVisibility>(['always', 'hover', 'hidden']);
const VALID_PRECISIONS = new Set<ChartPrecisionSetting>([
  'default',
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '8',
]);
const VALID_TIMEZONES = VALID_CHART_TIMEZONES;

const BOOLEAN_KEYS: ReadonlyArray<keyof ChartSettings> = [
  'showGrid',
  'showHorizontalGrid',
  'showVerticalGrid',
  'showCrosshair',
  'autoScale',
  'logScale',
  'rightPriceScaleVisible',
  'showVolume',
  'colorBarsBasedOnPreviousClose',
  'candleBodyVisible',
  'candleBorderVisible',
  'candleWickVisible',
  'adjustDataForDividends',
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
  'lockPriceScale',
  'invertPriceScale',
  'timeScaleVisible',
  'showDateLabels',
  'showTimeLabels',
  'showSecondsOnAxis',
  'showSessionBreaks',
  'showPeriodSeparators',
  'showOiLevels',
  'showGexLevels',
  'showMonthVertical',
  'showMonthHorizontal',
  'showWeekVertical',
  'showWeekHorizontal',
  'showDayVertical',
  'showDayHorizontal',
  'showYearVertical',
  'showYearHorizontal',
  'showDayOpen',
  'showWeekOpen',
  'showMonthOpen',
  'showPrevDayHighLow',
  'showPrevWeekHighLow',
  'showPrevMonthHighLow',
  'showPrevYearHighLow',
  'showDayBreak',
  'showWeekBreak',
  'showMonthBreak',
  'showYearBreak',
  'periodSeparatorAutoMode',
  'showHtfCandles',
  'htfCandlesHidden',
  'htfCandlesShowTimer',
  'htfCandlesShowLevelsOnHover',
  'htfCandlesShowOpenLine',
  'showTradingSessions',
  'showTokyoSession',
  'showLondonSession',
  'showNewYorkSession',
  'showSessionHighLow',
  'showHighLowPriceLabels',
  'renkoWicks',
  'showSessionBorders',
  'showCurrentPriceLine',
  'showPreviousCloseLine',
  'crosshairLabelsVisible',
  'watermarkVisible',
  'scaleLineVisible',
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
  'alertsShowMarkers',
  'alertsShowLabels',
  'alertsShowPriceLines',
  'alertsShowTriggerMarkers',
  'alertsShowActive',
  'alertsShowExpired',
  'alertsNotificationsVisible',
  'eventsShowEconomic',
  'economicNewsHidden',
  'economicNewsShowVerticalLines',
  'economicNewsShowCountdown',
  'economicNewsShowPast',
  'eventsShowEarnings',
  'eventsShowDividends',
  'eventsShowSplits',
  'eventsShowOther',
  'eventsMarkersVisible',
  'eventsLabelsVisible',
  'showCotSubPane',
  'cotSubPaneHidden',
];

const HEX_COLOR_KEYS: ReadonlyArray<keyof ChartSettings> = [
  'backgroundColor',
  'bullishColor',
  'bearishColor',
  'bullishBorderColor',
  'bearishBorderColor',
  'bullishWickColor',
  'bearishWickColor',
  'renkoBullishColor',
  'renkoBearishColor',
  'gridColor',
  'crosshairColor',
  'backgroundGradientTopColor',
  'backgroundGradientBottomColor',
  'watermarkColor',
  'scaleTextColor',
  'scaleLineColor',
  'alertsMarkerColor',
  'eventsColor',
  'daySeparatorColor',
  'weekSeparatorColor',
  'monthSeparatorColor',
  'yearSeparatorColor',
  'dayBreakColor',
  'weekBreakColor',
  'monthBreakColor',
  'tokyoSessionColor',
  'londonSessionColor',
  'newYorkSessionColor',
  'lineColor',
  'areaLineColor',
  'areaTopColor',
  'areaBottomColor',
  'baselineTopLineColor',
  'baselineBottomLineColor',
];

export function isValidHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_REGEX.test(value.trim());
}

export function hexToRgba(hex: string, opacity: number): string {
  const safeHex = isValidHexColor(hex) ? hex.trim() : '#2962FF';
  const clampedOpacity = Math.max(0, Math.min(1, Number.isFinite(opacity) ? opacity : 0.5));
  const r = parseInt(safeHex.slice(1, 3), 16);
  const g = parseInt(safeHex.slice(3, 5), 16);
  const b = parseInt(safeHex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${clampedOpacity.toFixed(2)})`;
}

function clampOpacity(val: unknown, fallback: number, min = 0.05): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(1.0, Number(val.toFixed(2))));
}

function areRecordValuesEqual<T>(
  a: Readonly<Record<string, T>> | null | undefined,
  b: Readonly<Record<string, T>> | null | undefined,
  eq: (va: T, vb: T) => boolean,
): boolean {
  if (a === b) return true;
  if (!a || !b) {
    return (!a || Object.keys(a).length === 0) && (!b || Object.keys(b).length === 0);
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || !eq(a[k], b[k])) return false;
  }
  return true;
}

/**
 * Compares persisted Renko ATR box-size maps by key/value equality.
 */
export function areRenkoBoxMapsEqual(
  a?: Readonly<Record<string, number>> | null,
  b?: Readonly<Record<string, number>> | null,
): boolean {
  return areRecordValuesEqual(a, b, (va, vb) => va === vb);
}

/**
 * Compares persisted Renko anchor maps by key and anchor coordinates.
 */
export function areRenkoAnchorMapsEqual(
  a?: Readonly<Record<string, RenkoLockedAnchor>> | null,
  b?: Readonly<Record<string, RenkoLockedAnchor>> | null,
): boolean {
  return areRecordValuesEqual(
    a,
    b,
    (va, vb) => Boolean(va && vb && va.anchorTimeMs === vb.anchorTimeMs && va.anchorPrice === vb.anchorPrice),
  );
}

/**
 * Compares two ChartSettings objects structurally across scalar fields and Renko lock maps.
 */
export function areChartSettingsEqual(a: ChartSettings, b: ChartSettings): boolean {
  if (a === b) return true;
  const keysA = Object.keys(a) as Array<keyof ChartSettings>;
  const keysB = Object.keys(b) as Array<keyof ChartSettings>;
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (key === 'renkoLockedAtrBoxes') {
      if (!areRenkoBoxMapsEqual(a.renkoLockedAtrBoxes, b.renkoLockedAtrBoxes)) return false;
      continue;
    }
    if (key === 'renkoLockedAnchors') {
      if (!areRenkoAnchorMapsEqual(a.renkoLockedAnchors, b.renkoLockedAnchors)) return false;
      continue;
    }
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

/**
 * Validates, migrates, and clamps user-provided or database-loaded settings against safe bounds.
 */
export function sanitizeChartSettings(
  partial: Partial<Record<keyof ChartSettings, unknown>> | null | undefined,
  current: ChartSettings = DEFAULT_CHART_SETTINGS,
): ChartSettings {
  const base: ChartSettings = { ...DEFAULT_CHART_SETTINGS, ...current };
  if (!partial || typeof partial !== 'object') {
    return base;
  }

  const next: ChartSettings = { ...base };
  const mutable = next as unknown as Record<string, unknown>;

  for (const key of BOOLEAN_KEYS) {
    const val = partial[key];
    if (typeof val === 'boolean') {
      mutable[key] = val;
    }
  }

  for (const key of HEX_COLOR_KEYS) {
    const val = partial[key];
    if (isValidHexColor(val)) {
      mutable[key] = val.trim().toUpperCase();
    }
  }

  // Legacy migration: if partial updates bullishColor/bearishColor without explicit border/wick colors
  // and border/wick still match the prior candle color, follow along smoothly.
  if (
    isValidHexColor(partial.bullishColor) &&
    !isValidHexColor(partial.bullishBorderColor) &&
    base.bullishBorderColor === base.bullishColor
  ) {
    next.bullishBorderColor = next.bullishColor;
  }
  if (
    isValidHexColor(partial.bullishColor) &&
    !isValidHexColor(partial.bullishWickColor) &&
    base.bullishWickColor === base.bullishColor
  ) {
    next.bullishWickColor = next.bullishColor;
  }
  if (
    isValidHexColor(partial.bearishColor) &&
    !isValidHexColor(partial.bearishBorderColor) &&
    base.bearishBorderColor === base.bearishColor
  ) {
    next.bearishBorderColor = next.bearishColor;
  }
  if (
    isValidHexColor(partial.bearishColor) &&
    !isValidHexColor(partial.bearishWickColor) &&
    base.bearishWickColor === base.bearishColor
  ) {
    next.bearishWickColor = next.bearishColor;
  }

  // Auto-upgrade untouched legacy v0.2.0-beta.2 default candle colors (#2EBD85 / #F6465D)
  // to standard green (#089981) & red (#F23645) when hydrating saved settings.
  if (
    isValidHexColor(partial.bullishColor) &&
    isValidHexColor(partial.bearishColor) &&
    partial.bullishColor.trim().toUpperCase() === '#2EBD85' &&
    partial.bearishColor.trim().toUpperCase() === '#F6465D' &&
    base.bullishColor === '#089981' &&
    base.bearishColor === '#F23645'
  ) {
    next.bullishColor = '#089981';
    next.bearishColor = '#F23645';
    if (next.bullishBorderColor === '#2EBD85') next.bullishBorderColor = '#089981';
    if (next.bearishBorderColor === '#F6465D') next.bearishBorderColor = '#F23645';
    if (next.bullishWickColor === '#2EBD85') next.bullishWickColor = '#089981';
    if (next.bearishWickColor === '#F6465D') next.bearishWickColor = '#F23645';
    if (next.renkoBullishColor === '#2EBD85') next.renkoBullishColor = '#089981';
    if (next.renkoBearishColor === '#F6465D') next.renkoBearishColor = '#F23645';
    if (next.baselineTopLineColor === '#2EBD85') next.baselineTopLineColor = '#089981';
    if (next.baselineBottomLineColor === '#F6465D') next.baselineBottomLineColor = '#F23645';
  }

  next.gridOpacity = clampOpacity(partial.gridOpacity, base.gridOpacity, 0.05);
  next.volumeOpacity = clampOpacity(partial.volumeOpacity, base.volumeOpacity, 0.05);
  next.bullishColorOpacity = clampOpacity(partial.bullishColorOpacity, base.bullishColorOpacity, 0.1);
  next.bearishColorOpacity = clampOpacity(partial.bearishColorOpacity, base.bearishColorOpacity, 0.1);
  next.watermarkOpacity = clampOpacity(partial.watermarkOpacity, base.watermarkOpacity, 0.04);
  next.periodSeparatorOpacity = clampOpacity(
    partial.periodSeparatorOpacity,
    base.periodSeparatorOpacity,
    0.15,
  );
  if (
    partial.periodSeparatorAlignment === 'auto' ||
    partial.periodSeparatorAlignment === 'utc' ||
    partial.periodSeparatorAlignment === 'ny' ||
    partial.periodSeparatorAlignment === 'ist'
  ) {
    next.periodSeparatorAlignment = partial.periodSeparatorAlignment;
  }
  if (
    partial.htfCandlesMode === 'single' ||
    partial.htfCandlesMode === 'custom' ||
    partial.htfCandlesMode === 'auto'
  ) {
    next.htfCandlesMode = partial.htfCandlesMode;
  }
  if (typeof partial.htfCandlesCustomTimeframes === 'string') {
    next.htfCandlesCustomTimeframes = serializeCustomHtfTimeframes(
      parseCustomHtfTimeframes(partial.htfCandlesCustomTimeframes),
    );
  }
  if (typeof partial.htfCandlesCount === 'number' && Number.isFinite(partial.htfCandlesCount)) {
    next.htfCandlesCount = Math.max(1, Math.min(3, Math.round(partial.htfCandlesCount)));
  }
  next.htfCandlesOpacity = clampOpacity(partial.htfCandlesOpacity, base.htfCandlesOpacity, 0.3);
  if (
    typeof partial.htfCandlesRightOffset === 'number' &&
    Number.isFinite(partial.htfCandlesRightOffset)
  ) {
    next.htfCandlesRightOffset = Math.max(
      8,
      Math.min(120, Math.round(partial.htfCandlesRightOffset)),
    );
  }
  if (
    partial.economicNewsImpactFilter === 'high' ||
    partial.economicNewsImpactFilter === 'high_medium' ||
    partial.economicNewsImpactFilter === 'all'
  ) {
    next.economicNewsImpactFilter = partial.economicNewsImpactFilter;
  }
  if (
    partial.economicNewsCurrencyScope === 'auto' ||
    partial.economicNewsCurrencyScope === 'all_major'
  ) {
    next.economicNewsCurrencyScope = partial.economicNewsCurrencyScope;
  }
  if (partial.cotReportMode === 'legacy' || partial.cotReportMode === 'institutional') {
    next.cotReportMode = partial.cotReportMode;
  }
  if (partial.cotDisplayMetric === 'net' || partial.cotDisplayMetric === 'cot_index') {
    next.cotDisplayMetric = partial.cotDisplayMetric;
  }
  if (
    partial.cotLookbackWeeks === 26 ||
    partial.cotLookbackWeeks === 52 ||
    partial.cotLookbackWeeks === 156
  ) {
    next.cotLookbackWeeks = partial.cotLookbackWeeks;
  }
  if (typeof partial.cotSubPaneHeight === 'number' && Number.isFinite(partial.cotSubPaneHeight)) {
    next.cotSubPaneHeight = Math.max(108, Math.min(280, Math.round(partial.cotSubPaneHeight)));
  }

  if (typeof partial.scaleMarginTop === 'number' && Number.isFinite(partial.scaleMarginTop)) {
    next.scaleMarginTop = Math.max(0.01, Math.min(0.35, Number(partial.scaleMarginTop.toFixed(2))));
  }
  if (typeof partial.scaleMarginBottom === 'number' && Number.isFinite(partial.scaleMarginBottom)) {
    next.scaleMarginBottom = Math.max(0.01, Math.min(0.35, Number(partial.scaleMarginBottom.toFixed(2))));
  }
  // Auto-upgrade untouched legacy default margins to exact TradingView vertical height proportions (0.12 / 0.10)
  if (
    ((partial.scaleMarginTop === 0.06 && partial.scaleMarginBottom === 0.04) ||
      (partial.scaleMarginTop === 0.1 && partial.scaleMarginBottom === 0.08) ||
      (partial.scaleMarginTop === 0.16 && partial.scaleMarginBottom === 0.18) ||
      (partial.scaleMarginTop === 0.2 && partial.scaleMarginBottom === 0.2)) &&
    base.scaleMarginTop === 0.12 &&
    base.scaleMarginBottom === 0.10
  ) {
    next.scaleMarginTop = 0.12;
    next.scaleMarginBottom = 0.10;
  }
  if (typeof partial.scaleTextSize === 'number' && Number.isFinite(partial.scaleTextSize)) {
    next.scaleTextSize = Math.max(9, Math.min(18, Math.round(partial.scaleTextSize)));
  }
  if (typeof partial.lineWidth === 'number' && Number.isFinite(partial.lineWidth)) {
    next.lineWidth = Math.max(1, Math.min(4, Math.round(partial.lineWidth)));
  }
  if (typeof partial.baselineBasePrice === 'number' && Number.isFinite(partial.baselineBasePrice)) {
    next.baselineBasePrice = Math.max(0, partial.baselineBasePrice);
  }
  if (typeof partial.barThinBars === 'boolean') {
    next.barThinBars = partial.barThinBars;
  }
  if (typeof partial.barOpenVisible === 'boolean') {
    next.barOpenVisible = partial.barOpenVisible;
  }
  if (
    partial.renkoVariant === 'classic' ||
    partial.renkoVariant === 'mean' ||
    partial.renkoVariant === 'unirenko'
  ) {
    next.renkoVariant = partial.renkoVariant;
  }
  if (typeof partial.unirenkoTrendStep === 'number' && Number.isFinite(partial.unirenkoTrendStep)) {
    next.unirenkoTrendStep = Math.max(0.25, Math.min(10, Number(partial.unirenkoTrendStep.toFixed(2))));
  }
  if (typeof partial.unirenkoReversalStep === 'number' && Number.isFinite(partial.unirenkoReversalStep)) {
    next.unirenkoReversalStep = Math.max(0.5, Math.min(20, Number(partial.unirenkoReversalStep.toFixed(2))));
  }
  if (typeof partial.unirenkoOpenOffsetPct === 'number' && Number.isFinite(partial.unirenkoOpenOffsetPct)) {
    next.unirenkoOpenOffsetPct = Math.max(0, Math.min(100, Math.round(partial.unirenkoOpenOffsetPct)));
  }
  if (typeof partial.tickExactNonTimeBars === 'boolean') {
    next.tickExactNonTimeBars = partial.tickExactNonTimeBars;
  }
  if (typeof partial.nonTimeBarProgressVisible === 'boolean') {
    next.nonTimeBarProgressVisible = partial.nonTimeBarProgressVisible;
  }
  if (partial.sessionFilterMode === 'ETH' || partial.sessionFilterMode === 'RTH') {
    next.sessionFilterMode = partial.sessionFilterMode;
  }
  if (typeof partial.volumeCandlesProportionalWidth === 'boolean') {
    next.volumeCandlesProportionalWidth = partial.volumeCandlesProportionalWidth;
  }
  if (typeof partial.lineBreakCount === 'number' && Number.isFinite(partial.lineBreakCount)) {
    next.lineBreakCount = Math.max(1, Math.min(20, Math.round(partial.lineBreakCount)));
  }

  if (typeof partial.sessionTimezoneOffsetHours === 'number' && Number.isFinite(partial.sessionTimezoneOffsetHours)) {
    next.sessionTimezoneOffsetHours = Math.max(-12, Math.min(14, Number(partial.sessionTimezoneOffsetHours.toFixed(2))));
  }
  const sessionHourKeys = [
    'tokyoStartHourUtc',
    'tokyoEndHourUtc',
    'londonStartHourUtc',
    'londonEndHourUtc',
    'newYorkStartHourUtc',
    'newYorkEndHourUtc',
  ] as const;
  for (const hk of sessionHourKeys) {
    const val = partial[hk];
    if (typeof val === 'number' && Number.isFinite(val)) {
      next[hk] = ((Math.round(val) % 24) + 24) % 24;
    }
  }

  if (VALID_LINE_STYLES.has(partial.gridLineStyle as ChartLineStyleId)) {
    next.gridLineStyle = partial.gridLineStyle as ChartLineStyleId;
  }
  if (VALID_LINE_STYLES.has(partial.crosshairLineStyle as ChartLineStyleId)) {
    next.crosshairLineStyle = partial.crosshairLineStyle as ChartLineStyleId;
  }
  if (VALID_LINE_STYLES.has(partial.alertsLineStyle as ChartLineStyleId)) {
    next.alertsLineStyle = partial.alertsLineStyle as ChartLineStyleId;
  }
  if (VALID_LINE_STYLES.has(partial.daySeparatorStyle as ChartLineStyleId)) {
    next.daySeparatorStyle = partial.daySeparatorStyle as ChartLineStyleId;
  }
  if (VALID_LINE_STYLES.has(partial.weekSeparatorStyle as ChartLineStyleId)) {
    next.weekSeparatorStyle = partial.weekSeparatorStyle as ChartLineStyleId;
  }
  if (VALID_LINE_STYLES.has(partial.monthSeparatorStyle as ChartLineStyleId)) {
    next.monthSeparatorStyle = partial.monthSeparatorStyle as ChartLineStyleId;
  }
  if (VALID_LINE_STYLES.has(partial.dayBreakStyle as ChartLineStyleId)) {
    next.dayBreakStyle = partial.dayBreakStyle as ChartLineStyleId;
  }
  if (VALID_LINE_STYLES.has(partial.weekBreakStyle as ChartLineStyleId)) {
    next.weekBreakStyle = partial.weekBreakStyle as ChartLineStyleId;
  }
  if (VALID_LINE_STYLES.has(partial.monthBreakStyle as ChartLineStyleId)) {
    next.monthBreakStyle = partial.monthBreakStyle as ChartLineStyleId;
  }

  if (typeof partial.daySeparatorWidth === 'number' && Number.isFinite(partial.daySeparatorWidth)) {
    next.daySeparatorWidth = Math.max(1, Math.min(10, Math.round(partial.daySeparatorWidth)));
  }
  if (typeof partial.weekSeparatorWidth === 'number' && Number.isFinite(partial.weekSeparatorWidth)) {
    next.weekSeparatorWidth = Math.max(1, Math.min(10, Math.round(partial.weekSeparatorWidth)));
  }
  if (typeof partial.monthSeparatorWidth === 'number' && Number.isFinite(partial.monthSeparatorWidth)) {
    next.monthSeparatorWidth = Math.max(1, Math.min(10, Math.round(partial.monthSeparatorWidth)));
  }
  if (typeof partial.dayBreakWidth === 'number' && Number.isFinite(partial.dayBreakWidth)) {
    next.dayBreakWidth = Math.max(1, Math.min(10, Math.round(partial.dayBreakWidth)));
  }
  if (typeof partial.weekBreakWidth === 'number' && Number.isFinite(partial.weekBreakWidth)) {
    next.weekBreakWidth = Math.max(1, Math.min(10, Math.round(partial.weekBreakWidth)));
  }
  if (typeof partial.monthBreakWidth === 'number' && Number.isFinite(partial.monthBreakWidth)) {
    next.monthBreakWidth = Math.max(1, Math.min(10, Math.round(partial.monthBreakWidth)));
  }

  if (partial.backgroundType === 'solid' || partial.backgroundType === 'gradient') {
    next.backgroundType = partial.backgroundType;
  }
  if (typeof partial.watermarkText === 'string') {
    next.watermarkText = partial.watermarkText.slice(0, 64);
  }
  if (VALID_NAV_VISIBILITY.has(partial.navButtonsVisibility as ChartButtonsVisibility)) {
    next.navButtonsVisibility = partial.navButtonsVisibility as ChartButtonsVisibility;
  }
  if (VALID_PRECISIONS.has(partial.precision as ChartPrecisionSetting)) {
    next.precision = partial.precision as ChartPrecisionSetting;
  }
  if (VALID_TIMEZONES.has(partial.timezone as ChartTimezoneId)) {
    next.timezone = partial.timezone as ChartTimezoneId;
  }

  // Bidirectional sync for logScale <-> priceScaleMode
  if (VALID_SCALE_MODES.has(partial.priceScaleMode as PriceScaleModeId)) {
    next.priceScaleMode = partial.priceScaleMode as PriceScaleModeId;
    next.logScale = next.priceScaleMode === 'logarithmic';
  } else if (typeof partial.logScale === 'boolean') {
    next.logScale = partial.logScale;
    next.priceScaleMode = partial.logScale
      ? 'logarithmic'
      : base.priceScaleMode === 'logarithmic'
        ? 'regular'
        : base.priceScaleMode;
  }

  // Bidirectional sync for rightPriceScaleVisible <-> priceScalePosition
  if (VALID_SCALE_POSITIONS.has(partial.priceScalePosition as PriceScalePosition)) {
    next.priceScalePosition = partial.priceScalePosition as PriceScalePosition;
    next.rightPriceScaleVisible =
      next.priceScalePosition === 'right' || next.priceScalePosition === 'both';
  } else if (typeof partial.rightPriceScaleVisible === 'boolean') {
    next.rightPriceScaleVisible = partial.rightPriceScaleVisible;
    if (partial.rightPriceScaleVisible && base.priceScalePosition === 'none') {
      next.priceScalePosition = 'right';
    } else if (!partial.rightPriceScaleVisible && base.priceScalePosition === 'right') {
      next.priceScalePosition = 'none';
    }
  }

  // Renko validation
  if (partial.renkoMethod === 'FIXED' || partial.renkoMethod === 'ATR') {
    next.renkoMethod = partial.renkoMethod;
  }
  if (partial.rangeBarMode === 'auto' || partial.rangeBarMode === 'fixed') {
    next.rangeBarMode = partial.rangeBarMode;
  }
  if (
    partial.rangeBarVariant === 'grid' ||
    partial.rangeBarVariant === 'range-us' ||
    partial.rangeBarVariant === 'range-x' ||
    partial.rangeBarVariant === 'range-z' ||
    partial.rangeBarVariant === 'range-xv'
  ) {
    next.rangeBarVariant = partial.rangeBarVariant;
  }
  if (typeof partial.rangeBarSize === 'number' && Number.isFinite(partial.rangeBarSize) && partial.rangeBarSize >= 0) {
    next.rangeBarSize = partial.rangeBarSize;
  }
  if (
    typeof partial.rangeBarMinVolume === 'number' &&
    Number.isFinite(partial.rangeBarMinVolume) &&
    partial.rangeBarMinVolume >= 0
  ) {
    next.rangeBarMinVolume = partial.rangeBarMinVolume;
  }
  if (
    typeof partial.rangeBarReversalMultiplier === 'number' &&
    Number.isFinite(partial.rangeBarReversalMultiplier) &&
    partial.rangeBarReversalMultiplier >= 1.2 &&
    partial.rangeBarReversalMultiplier <= 5
  ) {
    next.rangeBarReversalMultiplier = partial.rangeBarReversalMultiplier;
  }
  if (typeof partial.rangeBarWickless === 'boolean') {
    next.rangeBarWickless = partial.rangeBarWickless;
  }
  if (typeof partial.volumeBarSize === 'number' && Number.isFinite(partial.volumeBarSize) && partial.volumeBarSize >= 0) {
    next.volumeBarSize = partial.volumeBarSize;
  }
  if (typeof partial.deltaBarSize === 'number' && Number.isFinite(partial.deltaBarSize) && partial.deltaBarSize >= 0) {
    next.deltaBarSize = partial.deltaBarSize;
  }
  if (typeof partial.tickBarSize === 'number' && Number.isFinite(partial.tickBarSize) && partial.tickBarSize >= 0) {
    next.tickBarSize = Math.round(partial.tickBarSize);
  }
  if (
    typeof partial.reversalBarMinMove === 'number' &&
    Number.isFinite(partial.reversalBarMinMove) &&
    partial.reversalBarMinMove >= 0
  ) {
    next.reversalBarMinMove = partial.reversalBarMinMove;
  }
  if (
    typeof partial.reversalBarReversalSize === 'number' &&
    Number.isFinite(partial.reversalBarReversalSize) &&
    partial.reversalBarReversalSize >= 0
  ) {
    next.reversalBarReversalSize = partial.reversalBarReversalSize;
  }
  if (partial.pnfBoxMethod === 'ATR' || partial.pnfBoxMethod === 'FIXED') {
    next.pnfBoxMethod = partial.pnfBoxMethod;
  }
  if (typeof partial.pnfBoxSize === 'number' && Number.isFinite(partial.pnfBoxSize) && partial.pnfBoxSize >= 0) {
    next.pnfBoxSize = partial.pnfBoxSize;
  }
  if (
    typeof partial.pnfReversalBoxes === 'number' &&
    Number.isFinite(partial.pnfReversalBoxes) &&
    partial.pnfReversalBoxes >= 1
  ) {
    next.pnfReversalBoxes = Math.max(1, Math.min(10, Math.round(partial.pnfReversalBoxes)));
  }
  if (partial.pnfSource === 'HL' || partial.pnfSource === 'CLOSE') {
    next.pnfSource = partial.pnfSource;
  }
  if (
    partial.kagiReversalMode === 'ATR' ||
    partial.kagiReversalMode === 'FIXED' ||
    partial.kagiReversalMode === 'PERCENT'
  ) {
    next.kagiReversalMode = partial.kagiReversalMode;
  }
  if (
    typeof partial.kagiReversalAmount === 'number' &&
    Number.isFinite(partial.kagiReversalAmount) &&
    partial.kagiReversalAmount >= 0
  ) {
    next.kagiReversalAmount = partial.kagiReversalAmount;
  }
  if (typeof partial.orderflowBarFootprintOverlay === 'boolean') {
    next.orderflowBarFootprintOverlay = partial.orderflowBarFootprintOverlay;
  }
  if (partial.renkoSource === 'CLOSE' || partial.renkoSource === 'OHLC') {
    next.renkoSource = partial.renkoSource;
  }
  if (
    typeof partial.renkoBoxSize === 'number' &&
    Number.isFinite(partial.renkoBoxSize) &&
    partial.renkoBoxSize > 0
  ) {
    next.renkoBoxSize = partial.renkoBoxSize;
  }
  if (
    typeof partial.renkoAtrPeriod === 'number' &&
    Number.isFinite(partial.renkoAtrPeriod) &&
    partial.renkoAtrPeriod >= 1
  ) {
    next.renkoAtrPeriod = Math.min(200, Math.floor(partial.renkoAtrPeriod));
  }
  if (
    typeof partial.renkoAtrMultiplier === 'number' &&
    Number.isFinite(partial.renkoAtrMultiplier) &&
    partial.renkoAtrMultiplier > 0
  ) {
    next.renkoAtrMultiplier = Math.min(50, Number(partial.renkoAtrMultiplier));
  }
  if (
    partial.renkoAtrTimeframe === 'chart' ||
    partial.renkoAtrTimeframe === '1h' ||
    partial.renkoAtrTimeframe === '4h' ||
    partial.renkoAtrTimeframe === '1D'
  ) {
    next.renkoAtrTimeframe = partial.renkoAtrTimeframe;
  }
  if (partial.renkoLockedAtrBoxes && typeof partial.renkoLockedAtrBoxes === 'object') {
    const cleanLocks: Record<string, number> = {};
    for (const [k, v] of Object.entries(partial.renkoLockedAtrBoxes as Record<string, unknown>)) {
      if (typeof k === 'string' && k.length > 0 && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        cleanLocks[k] = v;
      }
    }
    next.renkoLockedAtrBoxes = areRenkoBoxMapsEqual(base.renkoLockedAtrBoxes, cleanLocks)
      ? base.renkoLockedAtrBoxes
      : cleanLocks;
  }
  if (partial.renkoLockedAnchors && typeof partial.renkoLockedAnchors === 'object') {
    const cleanAnchors: Record<string, RenkoLockedAnchor> = {};
    for (const [k, v] of Object.entries(partial.renkoLockedAnchors as Record<string, unknown>)) {
      const candidate = v as Partial<RenkoLockedAnchor> | null;
      if (
        typeof k === 'string' &&
        k.length > 0 &&
        candidate &&
        typeof candidate === 'object' &&
        typeof candidate.anchorTimeMs === 'number' &&
        Number.isFinite(candidate.anchorTimeMs) &&
        typeof candidate.anchorPrice === 'number' &&
        Number.isFinite(candidate.anchorPrice) &&
        candidate.anchorPrice >= 0
      ) {
        cleanAnchors[k] = {
          anchorTimeMs: candidate.anchorTimeMs,
          anchorPrice: candidate.anchorPrice,
        };
      }
    }
    next.renkoLockedAnchors = areRenkoAnchorMapsEqual(base.renkoLockedAnchors, cleanAnchors)
      ? base.renkoLockedAnchors
      : cleanAnchors;
  }

  return next;
}
