/**
 * Chart Drawing Tool Types, Per-Tool Customization Defaults, Visibility & Geometry Helpers.
 */

import type { CanonicalCandle, Timeframe } from '../types/market';
import { parseTimeframeInput } from '../utils/timeframe';

export type DrawingToolId =
  | 'cursor'
  | 'crosshair'
  | 'trendline'
  | 'hline'
  | 'vline'
  | 'ray'
  | 'brush'
  | 'text'
  | 'measure'
  | 'rectangle'
  | 'path'
  | 'hray'
  | 'dateRange'
  | 'longPosition'
  | 'shortPosition'
  | 'fibRetracement'
  | 'frvp'
  | 'avp'
  | 'avwap'
  | 'adp'
  | 'frdp'
  | 'frvdt';

export type DrawingToolType = Exclude<DrawingToolId, 'cursor' | 'crosshair'>;
export type DrawingLineStyle = 'solid' | 'dashed' | 'dotted';
export type DrawingFontFamily =
  | 'Segoe UI'
  | 'Bahnschrift'
  | 'Trebuchet MS'
  | 'Cascadia Mono'
  | 'Georgia'
  | 'Inter'
  | 'monospace'
  | 'serif';

export const DRAWING_FONT_OPTIONS: ReadonlyArray<{
  value: DrawingFontFamily;
  label: string;
  cssStack: string;
}> = [
  {
    value: 'Segoe UI',
    label: 'Segoe UI (Clean Pro)',
    cssStack: '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
  },
  {
    value: 'Bahnschrift',
    label: 'Bahnschrift (Modern Bold)',
    cssStack: '"Bahnschrift", "Segoe UI", sans-serif',
  },
  {
    value: 'Trebuchet MS',
    label: 'Trebuchet MS (Chart Classic)',
    cssStack: '"Trebuchet MS", "Segoe UI", sans-serif',
  },
  {
    value: 'Cascadia Mono',
    label: 'Cascadia Mono (Tabular)',
    cssStack: '"Cascadia Mono", "Consolas", monospace',
  },
  {
    value: 'Georgia',
    label: 'Georgia (Editorial Serif)',
    cssStack: '"Georgia", serif',
  },
  {
    value: 'Inter',
    label: 'Inter (Default Sans)',
    cssStack: '"Inter", "Segoe UI", system-ui, sans-serif',
  },
];

export function resolveDrawingFontStack(fontFamily?: DrawingFontFamily): string {
  if (!fontFamily) {
    return '"Segoe UI Variable Text", "Segoe UI", "Inter", system-ui, sans-serif';
  }
  if (fontFamily === 'monospace') {
    return '"Cascadia Mono", "Consolas", monospace';
  }
  if (fontFamily === 'serif') {
    return '"Georgia", serif';
  }
  const match = DRAWING_FONT_OPTIONS.find((opt) => opt.value === fontFamily);
  return match ? match.cssStack : '"Segoe UI Variable Text", "Segoe UI", "Inter", system-ui, sans-serif';
}
export type DrawingTextAlignV = 'top' | 'middle' | 'bottom';
export type DrawingTextAlignH = 'left' | 'center' | 'right';

export interface DrawingVisibilityBand {
  enabled: boolean;
  min: number;
  max: number;
}

export interface DrawingTimeframeVisibility {
  seconds: DrawingVisibilityBand;
  minutes: DrawingVisibilityBand;
  hours: DrawingVisibilityBand;
  days: DrawingVisibilityBand;
  weeks: DrawingVisibilityBand;
  months: DrawingVisibilityBand;
}

export interface ChartPoint {
  timeSec: number;
  price: number;
}

export interface FibLevelConfig {
  id: string;
  ratio: number;
  color: string;
  lineWidth: 1 | 2 | 3 | 4;
  lineStyle: DrawingLineStyle;
  enabled: boolean;
}

export const DEFAULT_FIB_LEVELS: ReadonlyArray<FibLevelConfig> = [
  { id: 'fib-0', ratio: 0, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-0.236', ratio: 0.236, color: '#F43F5E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-0.382', ratio: 0.382, color: '#F59E0B', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-0.5', ratio: 0.5, color: '#22C55E', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-0.618', ratio: 0.618, color: '#10B981', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-0.786', ratio: 0.786, color: '#06B6D4', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-1', ratio: 1, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-1.272', ratio: 1.272, color: '#84CC16', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-1.414', ratio: 1.414, color: '#F43F5E', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-1.618', ratio: 1.618, color: '#2962FF', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-2', ratio: 2, color: '#14B8A6', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-2.272', ratio: 2.272, color: '#22C55E', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-2.414', ratio: 2.414, color: '#10B981', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-2.618', ratio: 2.618, color: '#EF4444', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-3', ratio: 3, color: '#38BDF8', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-3.272', ratio: 3.272, color: '#94A3B8', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-3.414', ratio: 3.414, color: '#A855F7', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-3.618', ratio: 3.618, color: '#A855F7', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-4', ratio: 4, color: '#FB7185', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-4.236', ratio: 4.236, color: '#EC4899', lineWidth: 1, lineStyle: 'solid', enabled: true },
  { id: 'fib-4.272', ratio: 4.272, color: '#EC4899', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-4.414', ratio: 4.414, color: '#A855F7', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-4.618', ratio: 4.618, color: '#84CC16', lineWidth: 1, lineStyle: 'solid', enabled: false },
  { id: 'fib-4.764', ratio: 4.764, color: '#14B8A6', lineWidth: 1, lineStyle: 'solid', enabled: false },
];

export function cloneDefaultFibLevels(): FibLevelConfig[] {
  return DEFAULT_FIB_LEVELS.map((lvl) => ({ ...lvl }));
}

export interface DrawingStyleSettings {
  color: string;
  opacity?: number;
  lineWidth?: 1 | 2 | 3 | 4;
  lineStyle?: DrawingLineStyle;
  fillColor?: string;
  fillOpacity?: number;
  showFill?: boolean;
  textBgColor?: string;
  textBgOpacity?: number;
  showTextBg?: boolean;
  extendLeft?: boolean;
  extendRight?: boolean;
  extendAll?: boolean;
  extendTop?: boolean;
  extendBottom?: boolean;
  showMiddleLine?: boolean;
  arrowStart?: boolean;
  arrowEnd?: boolean;
  showPriceLabel?: boolean;
  showStats?: boolean;
  alwaysShowStats?: boolean;
  accountSize?: number;
  riskValue?: number;
  feesPct?: number;
  compress?: boolean;
  targetFillColor?: string;
  targetFillOpacity?: number;
  stopFillColor?: string;
  stopFillOpacity?: number;
  infoOpacity?: number;
  fibLevels?: FibLevelConfig[];
  fibShowLevels?: boolean;
  fibShowPrice?: boolean;
  fibShowPercent?: boolean;
  fibTextPosition?: DrawingTextAlignH;
  fibReverse?: boolean;
  fibUnicolor?: boolean;
  fibUnicolorColor?: string;
  avwapSource?: 'hlc3' | 'close' | 'hl2' | 'ohlc4';
  avwapBand1Enabled?: boolean;
  avwapBand2Enabled?: boolean;
  avwapBand3Enabled?: boolean;
  text?: string;
  showText?: boolean;
  showInterval?: boolean;
  textColor?: string;
  fontSize?: number;
  fontFamily?: DrawingFontFamily;
  fontBold?: boolean;
  fontItalic?: boolean;
  fontUnderline?: boolean;
  textAlignV?: DrawingTextAlignV;
  textAlignH?: DrawingTextAlignH;
  locked?: boolean;
  visible?: boolean;
  visibility?: DrawingTimeframeVisibility;
}

export interface ChartDrawingObject extends DrawingStyleSettings {
  id: string;
  instrumentId: string;
  tool: DrawingToolType;
  points: ChartPoint[];
  createdAtMs: number;
  updatedAtMs?: number;
}

export interface DrawingToolTemplate {
  id: string;
  tool: DrawingToolType;
  name: string;
  settings: Partial<DrawingStyleSettings>;
  updatedAtMs: number;
}

export const DRAWING_VISIBILITY_LIMITS: ReadonlyArray<{
  key: keyof DrawingTimeframeVisibility;
  label: string;
  min: number;
  max: number;
}> = [
  { key: 'seconds', label: 'Seconds', min: 1, max: 59 },
  { key: 'minutes', label: 'Minutes', min: 1, max: 59 },
  { key: 'hours', label: 'Hours', min: 1, max: 24 },
  { key: 'days', label: 'Days', min: 1, max: 366 },
  { key: 'weeks', label: 'Weeks', min: 1, max: 52 },
  { key: 'months', label: 'Months', min: 1, max: 12 },
] as const;

export function createDefaultDrawingVisibility(): DrawingTimeframeVisibility {
  return {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  };
}

export function sanitizeDrawingVisibility(raw: unknown): DrawingTimeframeVisibility {
  const defaults = createDefaultDrawingVisibility();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  for (const band of DRAWING_VISIBILITY_LIMITS) {
    const entry = obj[band.key];
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      const enabled = typeof rec.enabled === 'boolean' ? rec.enabled : true;
      const rawMin = typeof rec.min === 'number' && Number.isFinite(rec.min) ? Math.round(rec.min) : band.min;
      const rawMax = typeof rec.max === 'number' && Number.isFinite(rec.max) ? Math.round(rec.max) : band.max;
      const clampedMin = Math.max(band.min, Math.min(band.max, rawMin));
      const clampedMax = Math.max(clampedMin, Math.min(band.max, rawMax));
      defaults[band.key] = { enabled, min: clampedMin, max: clampedMax };
    }
  }
  return defaults;
}

export function getDefaultDrawingStyleForTool(tool: DrawingToolType): Required<
  Pick<
    DrawingStyleSettings,
    | 'color'
    | 'opacity'
    | 'lineWidth'
    | 'lineStyle'
    | 'fillColor'
    | 'fillOpacity'
    | 'showFill'
    | 'textBgColor'
    | 'textBgOpacity'
    | 'showTextBg'
    | 'extendLeft'
    | 'extendRight'
    | 'extendAll'
    | 'extendTop'
    | 'extendBottom'
    | 'showMiddleLine'
    | 'arrowStart'
    | 'arrowEnd'
    | 'showPriceLabel'
    | 'showStats'
    | 'alwaysShowStats'
    | 'accountSize'
    | 'riskValue'
    | 'feesPct'
    | 'compress'
    | 'targetFillColor'
    | 'targetFillOpacity'
    | 'stopFillColor'
    | 'stopFillOpacity'
    | 'infoOpacity'
    | 'fibLevels'
    | 'fibShowLevels'
    | 'fibShowPrice'
    | 'fibShowPercent'
    | 'fibTextPosition'
    | 'fibReverse'
    | 'fibUnicolor'
    | 'fibUnicolorColor'
    | 'avwapSource'
    | 'avwapBand1Enabled'
    | 'avwapBand2Enabled'
    | 'avwapBand3Enabled'
    | 'showText'
    | 'showInterval'
    | 'textColor'
    | 'fontSize'
    | 'fontFamily'
    | 'fontBold'
    | 'fontItalic'
    | 'fontUnderline'
    | 'textAlignV'
    | 'textAlignH'
    | 'locked'
    | 'visible'
  >
> {
  const base = {
    color:
      tool === 'brush'
        ? '#F59E0B'
        : tool === 'rectangle'
          ? '#9C27B0'
          : tool === 'frvdt'
            ? '#22D3EE'
            : tool === 'longPosition' || tool === 'shortPosition'
              ? '#787B86'
              : '#2962FF',
    opacity: 1,
    lineWidth: (tool === 'longPosition' || tool === 'shortPosition' ? 1 : 2) as 1 | 2 | 3 | 4,
    lineStyle: 'solid' as DrawingLineStyle,
    fillColor: tool === 'rectangle' ? '#9C27B0' : '#2962FF',
    fillOpacity: tool === 'measure' || tool === 'dateRange' ? 0.16 : tool === 'rectangle' ? 0.2 : tool === 'fibRetracement' ? 0.16 : tool === 'path' ? 0.14 : 0.22,
    showFill:
      tool === 'measure' ||
      tool === 'dateRange' ||
      tool === 'text' ||
      tool === 'rectangle' ||
      tool === 'fibRetracement' ||
      tool === 'longPosition' ||
      tool === 'shortPosition',
    textBgColor: '#2962FF',
    textBgOpacity: 1,
    showTextBg: tool === 'measure' || tool === 'dateRange',
    extendLeft: false,
    extendRight: tool === 'ray' || tool === 'hray',
    extendAll: false,
    extendTop: false,
    extendBottom: false,
    showMiddleLine: false,
    arrowStart: false,
    arrowEnd: tool === 'path',
    showPriceLabel:
      tool === 'hline' ||
      tool === 'hray' ||
      tool === 'vline' ||
      tool === 'longPosition' ||
      tool === 'shortPosition',
    showStats:
      tool === 'measure' ||
      tool === 'dateRange' ||
      tool === 'longPosition' ||
      tool === 'shortPosition',
    alwaysShowStats: false,
    accountSize: 1000,
    riskValue: 0.25,
    feesPct: 0,
    compress: false,
    targetFillColor: '#089981',
    targetFillOpacity: 0.2,
    stopFillColor: '#F23645',
    stopFillOpacity: 0.2,
    infoOpacity: 0.92,
    fibLevels: cloneDefaultFibLevels(),
    fibShowLevels: true,
    fibShowPrice: true,
    fibShowPercent: true,
    fibTextPosition: 'right' as DrawingTextAlignH,
    fibReverse: false,
    fibUnicolor: false,
    fibUnicolorColor: '#2962FF',
    avwapSource: 'hlc3' as const,
    avwapBand1Enabled: true,
    avwapBand2Enabled: true,
    avwapBand3Enabled: false,
    showText: tool === 'text' || tool === 'rectangle',
    showInterval: false,
    textColor: tool === 'text' ? '#E2E8F0' : tool === 'rectangle' ? '#CE93D8' : '#FFFFFF',
    fontSize: tool === 'text' || tool === 'rectangle' ? 12 : 11,
    fontFamily: 'Segoe UI' as DrawingFontFamily,
    fontBold: tool === 'text' || tool === 'measure',
    fontItalic: false,
    fontUnderline: false,
    textAlignV: 'top' as DrawingTextAlignV,
    textAlignH: (tool === 'rectangle' ? 'center' : 'left') as DrawingTextAlignH,
    locked: false,
    visible: true,
  };
  return base;
}

export function isDrawingVisibleOnTimeframe(
  drawing: Pick<ChartDrawingObject, 'visible' | 'visibility'>,
  timeframe: Timeframe,
): boolean {
  if (drawing.visible === false) {
    return false;
  }
  if (!drawing.visibility) {
    return true;
  }
  const parsed = parseTimeframeInput(timeframe);
  if (!parsed || parsed.unit === 'T') {
    return true;
  }
  const unitMap: Record<'s' | 'm' | 'h' | 'D' | 'W' | 'M', keyof DrawingTimeframeVisibility> = {
    s: 'seconds',
    m: 'minutes',
    h: 'hours',
    D: 'days',
    W: 'weeks',
    M: 'months',
  };
  const band = drawing.visibility[unitMap[parsed.unit]];
  return band.enabled && parsed.count >= band.min && parsed.count <= band.max;
}

export function computeStrokeDashArray(
  lineStyle: DrawingLineStyle | undefined,
  lineWidth = 2,
): string | undefined {
  if (lineStyle === 'dashed') {
    const d = Math.max(5, lineWidth * 3);
    const g = Math.max(3, lineWidth * 2);
    return `${d} ${g}`;
  }
  if (lineStyle === 'dotted') {
    const dot = Math.max(1.5, lineWidth);
    const gap = Math.max(3, lineWidth * 2);
    return `${dot} ${gap}`;
  }
  return undefined;
}

export const DRAWING_TOOLS_META: ReadonlyArray<{
  id: DrawingToolId;
  label: string;
  group: 'pointer' | 'lines' | 'annotate';
  pointsRequired: 0 | 1 | 2;
  description: string;
}> = [
  { id: 'cursor', label: 'Cursor', group: 'pointer', pointsRequired: 0, description: 'Pan & pointer navigation (crosshair hidden)' },
  { id: 'crosshair', label: 'Crosshair', group: 'pointer', pointsRequired: 0, description: 'Crosshair inspection mode' },
  { id: 'trendline', label: 'Trend Line', group: 'lines', pointsRequired: 2, description: 'Click two points to draw anchored trend line' },
  { id: 'hline', label: 'Horizontal Line', group: 'lines', pointsRequired: 1, description: 'Click price level to place horizontal line' },
  { id: 'vline', label: 'Vertical Line', group: 'lines', pointsRequired: 1, description: 'Click bar time to place vertical marker' },
  { id: 'ray', label: 'Ray', group: 'lines', pointsRequired: 2, description: 'Click anchor & direction for infinite ray' },
  { id: 'brush', label: 'Brush', group: 'annotate', pointsRequired: 2, description: 'Freehand stroke anchored in time/price coordinates' },
  { id: 'text', label: 'Text Note', group: 'annotate', pointsRequired: 1, description: 'Click chart to place text annotation' },
  { id: 'measure', label: 'Price Range', group: 'annotate', pointsRequired: 2, description: 'Measure price range, percentage, bars, duration, and angle' },
  { id: 'rectangle', label: 'Rectangle', group: 'annotate', pointsRequired: 2, description: 'Draw resizable zone rectangle with optional label & middle line' },
  { id: 'path', label: 'Path', group: 'annotate', pointsRequired: 2, description: 'Click multi-point path swings (double-click or Enter to finish)' },
  { id: 'hray', label: 'Horizontal Ray', group: 'lines', pointsRequired: 1, description: 'Click anchor point for horizontal ray extending rightward' },
  { id: 'dateRange', label: 'Date Range', group: 'annotate', pointsRequired: 2, description: 'Measure bar count, time duration, distance, volume, and angle' },
  { id: 'longPosition', label: 'Long Position', group: 'annotate', pointsRequired: 1, description: 'Plan long trade entry, target, stop-loss, quantity, and risk/reward' },
  { id: 'shortPosition', label: 'Short Position', group: 'annotate', pointsRequired: 1, description: 'Plan short trade entry, target, stop-loss, quantity, and risk/reward' },
  { id: 'fibRetracement', label: 'Fibonacci Retracement', group: 'annotate', pointsRequired: 2, description: 'Measure key Fibonacci retracement and extension levels with customizable ratios' },
  { id: 'frvp', label: 'Fixed Range Volume Profile', group: 'annotate', pointsRequired: 2, description: 'Analyze traded order flow volume profile over fixed bar range' },
  { id: 'avp', label: 'Anchored Volume Profile', group: 'annotate', pointsRequired: 1, description: 'Analyze traded volume profile anchored from a specific bar to the latest bar' },
  { id: 'avwap', label: 'Anchored VWAP', group: 'annotate', pointsRequired: 1, description: 'Volume-weighted average price anchored to a bar with optional ±σ bands' },
  { id: 'adp', label: 'Anchored Delta Profile', group: 'annotate', pointsRequired: 1, description: 'Analyze net delta order flow profile anchored from a specific bar to the latest bar' },
  { id: 'frdp', label: 'Fixed Range Delta Profile', group: 'annotate', pointsRequired: 2, description: 'Analyze net delta order flow profile over a fixed bar range' },
  { id: 'frvdt', label: 'Fixed Range V·D·T Profile', group: 'annotate', pointsRequired: 2, description: 'Drag across any bar range to plot synchronized Volume · Delta · Time profile with Triple-Confluence zones' },
] as const;

export function getDrawingToolLabel(tool: DrawingToolId | string): string {
  const meta = DRAWING_TOOLS_META.find((m) => m.id === tool);
  if (meta) return meta.label;
  return String(tool || 'Drawing')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase());
}

export function getDrawingSummaryText(drawing: ChartDrawingObject): string {
  const customText = typeof drawing.text === 'string' ? drawing.text.trim() : '';
  if (customText) {
    return customText.length > 34 ? `${customText.slice(0, 33)}…` : customText;
  }
  const firstPrice = drawing.points?.[0]?.price;
  if (typeof firstPrice === 'number' && Number.isFinite(firstPrice)) {
    const abs = Math.abs(firstPrice);
    const decimals = abs >= 1000 ? 2 : abs >= 10 ? 2 : abs >= 1 ? 4 : 5;
    if (drawing.points.length >= 2 && Number.isFinite(drawing.points[1]?.price)) {
      const p2 = drawing.points[1].price;
      if (Math.abs(p2 - firstPrice) > 1e-9) {
        return `${firstPrice.toFixed(decimals)} → ${p2.toFixed(decimals)}`;
      }
    }
    return `@ ${firstPrice.toFixed(decimals)}`;
  }
  return '';
}

export function formatDrawingInstrumentBadge(instrumentId: string): string {
  const raw = String(instrumentId || '').trim();
  if (!raw) return 'Chart';
  if (raw.startsWith('NSE_OPT:') || raw.startsWith('COINDCX_OPT:')) {
    const parts = raw.split(':');
    if (parts.length >= 5) {
      return `${parts[1]} ${parts[3]} ${parts[4]}`;
    }
  }
  const lastSegment = raw.includes(':') ? raw.slice(raw.lastIndexOf(':') + 1) : raw;
  return lastSegment.replace(/-INDEX$|-EQ$/i, '');
}

export type MagnetMode = 'off' | 'weak' | 'strong';

export interface OhlcSnapResult {
  price: number;
  timeSec: number;
  snapped: boolean;
}

/**
 * Snaps a raw cursor `(price, timeSec)` to the nearest candle's exact `Open`, `High`, `Low`, or `Close`
 * price and exact candle `openTimeMs` timestamp without jitter.
 * - `'strong'`: always snaps to the closest OHLC value of the nearest candle.
 * - `'weak'` (or numeric `toleranceRatio`, default `0.015`): snaps only when within tolerance.
 */
export function snapPointToNearestOhlc(
  rawPrice: number,
  timeSec: number,
  candles: readonly CanonicalCandle[],
  modeOrTolerance: MagnetMode | number = 'weak',
): OhlcSnapResult {
  if (
    modeOrTolerance === 'off' ||
    !Number.isFinite(rawPrice) ||
    !Number.isFinite(timeSec) ||
    candles.length === 0
  ) {
    return { price: rawPrice, timeSec, snapped: false };
  }
  const targetMs = timeSec * 1000;
  // O(log N) binary search on ascending openTimeMs candles
  let lo = 0;
  let hi = candles.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].openTimeMs < targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  let nearestBar = candles[lo];
  if (lo > 0) {
    const prevBar = candles[lo - 1];
    if (Math.abs(prevBar.openTimeMs - targetMs) < Math.abs(nearestBar.openTimeMs - targetMs)) {
      nearestBar = prevBar;
    }
  }
  if (!nearestBar) return { price: rawPrice, timeSec, snapped: false };

  const candidates = [nearestBar.open, nearestBar.high, nearestBar.low, nearestBar.close];
  const isStrong = modeOrTolerance === 'strong';
  const toleranceRatio = typeof modeOrTolerance === 'number' ? modeOrTolerance : 0.015;
  let snappedPrice = rawPrice;
  let minDiff = isStrong ? Infinity : Math.abs(rawPrice) * toleranceRatio;
  let didSnap = false;
  for (const cand of candidates) {
    if (!Number.isFinite(cand)) continue;
    const d = Math.abs(cand - rawPrice);
    if (d < minDiff) {
      minDiff = d;
      snappedPrice = cand;
      didSnap = true;
    }
  }
  if (!didSnap) {
    return { price: rawPrice, timeSec, snapped: false };
  }
  const snappedTimeSec = Math.floor(nearestBar.openTimeMs / 1000);
  return { price: snappedPrice, timeSec: snappedTimeSec, snapped: true };
}

export function isDrawingVisibleAtReplayCutoff(
  drawing: Pick<ChartDrawingObject, 'tool' | 'points'>,
  replayCutoffMs: number | null,
): boolean {
  if (replayCutoffMs === null || !Number.isFinite(replayCutoffMs)) {
    return true;
  }
  const pts = drawing.points;
  if (!Array.isArray(pts) || pts.length === 0) {
    return true;
  }
  let earliestMs = Number.POSITIVE_INFINITY;
  for (let i = 0; i < pts.length; i += 1) {
    const tSec = pts[i]?.timeSec;
    if (typeof tSec === 'number' && Number.isFinite(tSec) && tSec > 0) {
      const tMs = tSec > 1e11 ? tSec : tSec * 1000;
      if (tMs < earliestMs) earliestMs = tMs;
    }
  }
  if (!Number.isFinite(earliestMs)) {
    return true;
  }
  return earliestMs <= replayCutoffMs;
}

export function snapPriceToNearestOhlc(
  rawPrice: number,
  timeSec: number,
  candles: readonly CanonicalCandle[],
  toleranceRatio = 0.015,
): number {
  return snapPointToNearestOhlc(rawPrice, timeSec, candles, toleranceRatio).price;
}

/**
 * Extracts portable drawing style properties for saving / applying named drawing templates
 * across Desktop, Web, and Mobile without copying chart coordinates or object IDs.
 */
export function extractDrawingStylePayload(d: ChartDrawingObject): Partial<DrawingStyleSettings> {
  return {
    color: d.color,
    opacity: d.opacity,
    lineWidth: d.lineWidth,
    lineStyle: d.lineStyle,
    fillColor: d.fillColor,
    fillOpacity: d.fillOpacity,
    showFill: d.showFill,
    textBgColor: d.textBgColor,
    textBgOpacity: d.textBgOpacity,
    showTextBg: d.showTextBg,
    extendLeft: d.extendLeft,
    extendRight: d.extendRight,
    extendAll: d.extendAll,
    extendTop: d.extendTop,
    extendBottom: d.extendBottom,
    showMiddleLine: d.showMiddleLine,
    arrowStart: d.arrowStart,
    arrowEnd: d.arrowEnd,
    showPriceLabel: d.showPriceLabel,
    showStats: d.showStats,
    alwaysShowStats: d.alwaysShowStats,
    accountSize: d.accountSize,
    riskValue: d.riskValue,
    feesPct: d.feesPct,
    compress: d.compress,
    targetFillColor: d.targetFillColor,
    targetFillOpacity: d.targetFillOpacity,
    stopFillColor: d.stopFillColor,
    stopFillOpacity: d.stopFillOpacity,
    infoOpacity: d.infoOpacity,
    avwapSource: d.avwapSource,
    avwapBand1Enabled: d.avwapBand1Enabled,
    avwapBand2Enabled: d.avwapBand2Enabled,
    avwapBand3Enabled: d.avwapBand3Enabled,
    fibLevels: d.fibLevels ? d.fibLevels.map((lvl) => ({ ...lvl })) : undefined,
    fibShowLevels: d.fibShowLevels,
    fibShowPrice: d.fibShowPrice,
    fibShowPercent: d.fibShowPercent,
    fibTextPosition: d.fibTextPosition,
    fibReverse: d.fibReverse,
    fibUnicolor: d.fibUnicolor,
    fibUnicolorColor: d.fibUnicolorColor,
    text: d.text,
    showText: d.showText,
    showInterval: d.showInterval,
    textColor: d.textColor,
    fontSize: d.fontSize,
    fontFamily: d.fontFamily,
    fontBold: d.fontBold,
    fontItalic: d.fontItalic,
    fontUnderline: d.fontUnderline,
    textAlignV: d.textAlignV,
    textAlignH: d.textAlignH,
    visibility: d.visibility ? sanitizeDrawingVisibility(d.visibility) : undefined,
  };
}
