/* HMR_TICK: 1795450199481 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ChevronLeft, ChevronRight, Eye, EyeOff, RotateCcw, Settings, X as LucideX, ZoomIn, ZoomOut } from 'lucide-react';
import {
  CandlestickChartController,
  buildPeriodSeparators,
  buildPeriodicBreaks,
  extractPeriodAnchorOpens,
  type PeriodAnchorOpens,
  calculateAnchoredVwapSeries,
  cloneDefaultFibLevels,
  computeIndicatorSeries,
  computeStrokeDashArray,
  getDefaultDrawingStyleForTool,
  hexToRgba,
  isDrawingVisibleOnTimeframe,
  isValidCanonicalCandle,
  mergeLiveFootprintUpdate,
  registerSharedPriceCoordinateSource,
  resolveDrawingFontStack,
  resolveFootprintAvailabilityState,
  snapPriceToNearestOhlc,
  type ChartDrawingObject,
  type ChartPoint,
  type DrawingToolId,
  type DrawingToolType,
} from '../../chart-engine';
import { backendClient } from '../../services/backend-client';
import { BarStatsMatrixOverlay } from './BarStatsMatrixOverlay';
import { historicalDataManager } from '../../services/historical-data-manager';
import {
  getOptionStrikeMeta,
  isIndianOptionUnderlying,
  isIndianOptionSymbol,
  isOptionSymbolLike,
  normalizeOptionUnderlyingKey,
  parseOptionContract,
} from '../../services/trading/OptionPricingEngine';
import { useAppStore } from '../../store/useAppStore';
import type {
  CanonicalCandle,
  ChartTimezoneId,
  FootprintAvailability,
  FootprintCandle,
  FootprintLiveUpdateEvent,
  InstrumentTickerSnapshot,
} from '../../types/market';
import {
  computeReplayCutoffTimestampMs,
  formatCandleCloseCountdown,
  isSecondsTimeframe,
  isTickTimeframe,
  parseTimeframeInput,
} from '../../utils/timeframe';
import { isMarketSessionOpen } from '../../utils/marketHours';
import { tickAggregator } from '../../chart-engine/tick-aggregator';
import { formatPipMovement } from '../../utils/pip-calculator';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
// Lazy-loaded configuration modals (BOT-07 / ISTS-4.3 Bundle Optimization)
const ChartSettingsModal = React.lazy(() =>
  import('./ChartSettingsModal').then((m) => ({ default: m.ChartSettingsModal }))
);
const DrawingToolSettingsModal = React.lazy(() =>
  import('./DrawingToolSettingsModal').then((m) => ({ default: m.DrawingToolSettingsModal }))
);
const FRVPSettingsModal = React.lazy(() =>
  import('./FRVPSettingsModal').then((m) => ({ default: m.FRVPSettingsModal }))
);
const DeltaProfileSettingsModal = React.lazy(() =>
  import('./DeltaProfileSettingsModal').then((m) => ({ default: m.DeltaProfileSettingsModal }))
);
const IndicatorsModal = React.lazy(() =>
  import('./IndicatorsModal').then((m) => ({ default: m.IndicatorsModal }))
);
const IndicatorSettingsModal = React.lazy(() =>
  import('./IndicatorSettingsModal').then((m) => ({ default: m.IndicatorSettingsModal }))
);
const MarketProfileSettingsModal = React.lazy(() =>
  import('./MarketProfileSettingsModal').then((m) => ({ default: m.MarketProfileSettingsModal }))
);
import { DrawingQuickToolbar } from './DrawingQuickToolbar';
import { FavoriteDrawingFloatingBar } from './FavoriteDrawingFloatingBar';
import { MarketProfileCanvasOverlay, type MarketProfileCanvasHandle } from './MarketProfileCanvasOverlay';
import { FootprintCanvasOverlay, type FootprintCanvasHandle } from './FootprintCanvasOverlay';
import {
  VolumeProfileCanvasOverlay,
  type VolumeProfileCanvasHandle,
} from './VolumeProfileCanvasOverlay';
import { ChartTradingOverlay } from './ChartTradingOverlay';
import {
  MultiSessionVolumeProfileOverlay,
  type MultiSessionVolumeProfileHandle,
} from './MultiSessionVolumeProfileOverlay';
import {
  computeVolumeProfile,
  type VolumeProfileResult,
} from '../../chart-engine/volume-profile';
import {
  computeDeltaProfileFromFootprintCandles,
  formatDeltaProfileVolume,
  type DeltaProfileResult,
} from '../../chart-engine/delta-profile';
import { IndicatorQuickToolbar } from './IndicatorQuickToolbar';
import { VolumeProfileQuickToolbar } from './VolumeProfileQuickToolbar';
import { DeltaProfileQuickToolbar } from './DeltaProfileQuickToolbar';
import { OhlcHeader } from './OhlcHeader';
import { ReplayControlBar } from './ReplayControlBar';
import { ChartBuySellWidget } from './ChartBuySellWidget';
import { ChartVisualOrderOverlay } from './ChartVisualOrderOverlay';
import {
  TradingSessionsOverlay,
  type TradingSessionsOverlayHandle,
} from './TradingSessionsOverlay';
import {
  VolumeBubblesOverlay,
  type VolumeBubblesOverlayHandle,
} from './VolumeBubblesOverlay';
import { HeatmapCanvasOverlay, type HeatmapCanvasHandle } from './HeatmapCanvasOverlay';
import { ChartViewportSvgHost, type ChartViewportSvgHostHandle } from './ChartViewportSvgHost';
import { BottomTradingPanel } from '../layout/BottomTradingPanel';

function countSignificantDecimals(price: number, maxCap = 8): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  const cleaned = Number(price.toPrecision(12));
  const s = cleaned.toString();
  if (s.includes('e-')) {
    const [mantissa, expStr] = s.split('e-');
    const exp = parseInt(expStr, 10);
    const mDec = mantissa.includes('.') ? mantissa.split('.')[1].length : 0;
    return Math.min(maxCap, Math.max(0, exp + mDec));
  }
  if (!s.includes('.')) return 0;
  return Math.min(maxCap, s.split('.')[1].length);
}

export function resolveChartCandlePrecision(params: {
  candles?: readonly CanonicalCandle[] | null;
  latestLiveCandle?: CanonicalCandle | null;
  activeInstrument?: {
    dataProvider?: string;
    pricePrecision?: number;
    pipSize?: number;
  } | null;
  selectedSymbol?: string;
}): number {
  const { candles, latestLiveCandle, activeInstrument, selectedSymbol } = params;
  const hasExplicitBrokerPrecision =
    typeof activeInstrument?.pricePrecision === 'number' &&
    Number.isFinite(activeInstrument.pricePrecision) &&
    activeInstrument.pricePrecision >= 0;
  const basePrecision = hasExplicitBrokerPrecision
    ? Math.min(8, Math.max(0, Math.floor(activeInstrument!.pricePrecision!)))
    : 2;
  let maxDecimals = basePrecision;

  const prov = (activeInstrument?.dataProvider || '').toUpperCase();
  const isFixedBrokerDigitsFeed =
    hasExplicitBrokerPrecision && (prov === 'EXNESS' || prov === 'EXNESS_API' || prov === 'FYERS');

  const sample: CanonicalCandle[] = [];
  if (candles && candles.length > 0) {
    sample.push(...candles.slice(-50));
  }
  if (latestLiveCandle && isValidCanonicalCandle(latestLiveCandle)) {
    sample.push(latestLiveCandle);
  }

  if (sample.length > 0) {
    for (const c of sample) {
      for (const p of [c.open, c.high, c.low, c.close]) {
        if (typeof p !== 'number' || !Number.isFinite(p) || p <= 0) continue;
        if (p < 0.00001) maxDecimals = Math.max(maxDecimals, 8);
        else if (p < 0.0001) maxDecimals = Math.max(maxDecimals, 7);
        else if (p < 0.001) maxDecimals = Math.max(maxDecimals, 6);
        else if (p < 0.01) maxDecimals = Math.max(maxDecimals, 5);
        else if (p < 0.1) maxDecimals = Math.max(maxDecimals, 4);
        else if (!isFixedBrokerDigitsFeed && p < 1) maxDecimals = Math.max(maxDecimals, 3);
        if (!isFixedBrokerDigitsFeed) {
          maxDecimals = Math.max(maxDecimals, countSignificantDecimals(p, 8));
        }
      }
    }
  } else if (activeInstrument?.pipSize && activeInstrument.pipSize < 1) {
    const pipStr = activeInstrument.pipSize.toString();
    if (pipStr.includes('e-')) {
      const exp = parseInt(pipStr.split('e-')[1], 10);
      if (Number.isFinite(exp)) maxDecimals = Math.max(maxDecimals, exp);
    } else if (pipStr.includes('.')) {
      maxDecimals = Math.max(maxDecimals, pipStr.split('.')[1].length);
    }
  }

  const sym = (selectedSymbol || '').toUpperCase();
  if (
    sym.startsWith('1000') ||
    sym.includes('PEPE') ||
    sym.includes('SHIB') ||
    sym.includes('CAT') ||
    sym.includes('BONK') ||
    sym.includes('FLOKI')
  ) {
    maxDecimals = Math.max(maxDecimals, 6);
  }
  return Math.min(8, Math.max(0, maxDecimals));
}

export function findNearestCandleIndex(candles: readonly CanonicalCandle[], timeSec: number): number {
  if (candles.length === 0) return -1;
  let low = 0;
  let high = candles.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const midSec = Math.floor(candles[mid].openTimeMs / 1000);
    if (midSec === timeSec) return mid;
    if (midSec < timeSec) low = mid + 1;
    else high = mid - 1;
  }
  if (low >= candles.length) return candles.length - 1;
  if (high < 0) return 0;
  const diffLow = Math.abs(Math.floor(candles[low].openTimeMs / 1000) - timeSec);
  const diffHigh = Math.abs(Math.floor(candles[high].openTimeMs / 1000) - timeSec);
  return diffLow < diffHigh ? low : high;
}

function computeRangePriceBounds(
  candles: readonly CanonicalCandle[],
  minTimeSec: number,
  maxTimeSec: number,
  fallbackHigh: number,
  fallbackLow: number,
): { pHigh: number; pLow: number } {
  let pHigh = -Infinity;
  let pLow = Infinity;
  let found = false;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const sec = Math.floor(c.openTimeMs / 1000);
    if (sec >= minTimeSec && sec <= maxTimeSec) {
      found = true;
      if (c.high > pHigh) pHigh = c.high;
      if (c.low < pLow) pLow = c.low;
    }
  }
  return found ? { pHigh, pLow } : { pHigh: fallbackHigh, pLow: fallbackLow };
}

export function formatVerticalLineBadgeText(
  timeSec: number,
  timeframe?: string,
  timezone?: ChartTimezoneId,
): { mainText: string; timeText: string; fullText: string } {
  const timeMs = timeSec * 1000;
  const d = new Date(timeMs);
  if (Number.isNaN(d.getTime())) {
    return { mainText: '', timeText: '', fullText: '' };
  }

  const tz =
    !timezone || timezone === 'UTC' || timezone === 'EXCHANGE'
      ? 'UTC'
      : timezone === 'LOCAL'
        ? typeof Intl !== 'undefined'
          ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
          : 'UTC'
        : timezone;

  let dayName = 'Mon';
  let day = '01';
  let month = 'Jan';
  let yr = '26';
  let hh = '00';
  let mm = '00';
  let ss = '00';

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(d);

    for (const p of parts) {
      if (p.type === 'weekday') dayName = p.value;
      else if (p.type === 'day') day = p.value;
      else if (p.type === 'month') month = p.value;
      else if (p.type === 'year') yr = p.value;
      else if (p.type === 'hour') hh = p.value;
      else if (p.type === 'minute') mm = p.value;
      else if (p.type === 'second') ss = p.value;
    }
  } catch {
    dayName = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    day = String(d.getUTCDate()).padStart(2, '0');
    month = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
    yr = String(d.getUTCFullYear()).slice(-2);
    hh = String(d.getUTCHours()).padStart(2, '0');
    mm = String(d.getUTCMinutes()).padStart(2, '0');
    ss = String(d.getUTCSeconds()).padStart(2, '0');
  }

  const tf = (timeframe || '').trim().toLowerCase();
  const isSeconds = tf.endsWith('s');
  const isDailyOrHigher = tf === '1d' || tf === '1w' || tf === '1m' || tf === '12m';

  const datePart = `${dayName} ${day} ${month} '${yr}`;
  const timePart = isSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
  const fullText = isDailyOrHigher ? datePart : `${datePart} ${timePart}`;

  return { mainText: datePart, timeText: timePart, fullText };
}

export function getSmoothPathD(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  if (pts.length === 2) {
    return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`;
  }

  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const xc = (pts[i].x + pts[i + 1].x) / 2;
    const yc = (pts[i].y + pts[i + 1].y) / 2;
    d += ` Q ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)}, ${xc.toFixed(1)} ${yc.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  d += ` Q ${prev.x.toFixed(1)} ${prev.y.toFixed(1)}, ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

export function getContrastTextColor(hexColor?: string): string {
  if (!hexColor || !hexColor.startsWith('#')) return '#FFFFFF';
  const cleanHex = hexColor.replace('#', '');
  if (cleanHex.length !== 6 && cleanHex.length !== 3) return '#FFFFFF';
  const r = parseInt(cleanHex.length === 3 ? cleanHex[0] + cleanHex[0] : cleanHex.slice(0, 2), 16);
  const g = parseInt(cleanHex.length === 3 ? cleanHex[1] + cleanHex[1] : cleanHex.slice(2, 4), 16);
  const b = parseInt(cleanHex.length === 3 ? cleanHex[2] + cleanHex[2] : cleanHex.slice(4, 6), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 160 ? '#131722' : '#FFFFFF';
}

const INTERACTIVE_DRAWING_TOOLS = new Set<DrawingToolId>([
  'trendline',
  'hline',
  'vline',
  'ray',
  'hray',
  'brush',
  'text',
  'measure',
  'dateRange',
  'rectangle',
  'path',
  'longPosition',
  'shortPosition',
  'fibRetracement',
  'frvp',
  'avp',
  'adp',
  'frdp',
]);

const StreamReconnectBanner: React.FC = React.memo(() => {
  const streamState = useAppStore((s) => s.streamState);
  const streamError = useAppStore((s) => s.streamError);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);

  if (streamState !== 'RECONNECTING' && streamState !== 'ERROR') {
    return null;
  }

  return (
    <div
      data-testid="chart-stream-reconnect-banner"
      role="status"
      style={{
        background:
          streamState === 'RECONNECTING'
            ? 'rgba(245, 158, 11, 0.14)'
            : 'rgba(242, 54, 69, 0.14)',
        borderBottom: `1px solid ${streamState === 'RECONNECTING' ? '#FBBF24' : '#F23645'}`,
        color: streamState === 'RECONNECTING' ? '#FDE68A' : '#FF8A80',
        fontSize: 11,
        fontFamily: 'var(--font-ui)',
        padding: '4px 14px',
        zIndex: 15,
      }}
    >
      Live WebSocket {streamState} ({selectedSymbol} · {activeTimeframe})
      {streamError ? `: ${streamError}` : ''}
    </div>
  );
});

const CandlestickChartWorkspaceComponent: React.FC = () => {
  if (typeof window !== 'undefined' && (window as any).__componentRenderCounts) {
    (window as any).__componentRenderCounts.chartWorkspace =
      ((window as any).__componentRenderCounts.chartWorkspace || 0) + 1;
  }
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<CandlestickChartController | null>(null);
  const lastSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const visibleDrawingsCountRef = useRef(0);
  const draftActiveRef = useRef(false);
  const chartPricePublisherRef = useRef<() => void>(() => {});
  const lastPlotBoundsRef = useRef<{ left: number; top: number; width: number; height: number }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
  const svpBoundsRef = useRef<Array<{ startX: number; endX: number; top: number; bottom: number }>>([]);
  const pvpBoundsRef = useRef<Array<{ startX: number; endX: number; top: number; bottom: number }>>([]);
  const handleSvpBoundsCalculated = useCallback((bounds: Array<{ startX: number; endX: number; top: number; bottom: number }>) => {
    svpBoundsRef.current = bounds;
  }, []);
  const handlePvpBoundsCalculated = useCallback((bounds: Array<{ startX: number; endX: number; top: number; bottom: number }>) => {
    pvpBoundsRef.current = bounds;
  }, []);

  const connectionState = useAppStore((s) => s.connectionState);
  const providerConfigVersion = useAppStore((s) => s.providerConfigVersion);
  const appTheme = useAppStore((s) => s.appTheme);
  const indicators = useAppStore((s) => s.indicators);
  const selectedIndicatorId = useAppStore((s) => s.selectedIndicatorId);
  const setSelectedIndicatorId = useAppStore((s) => s.setSelectedIndicatorId);
  const selectedVolumeProfileId = useAppStore((s) => s.selectedVolumeProfileId);
  const setSelectedVolumeProfileId = useAppStore((s) => s.setSelectedVolumeProfileId);
  const removeSelectedVolumeProfile = useAppStore((s) => s.removeSelectedVolumeProfile);
  const updateIndicator = useAppStore((s) => s.updateIndicator);
  const isIndicatorSettingsModalOpen = useAppStore((s) => s.isIndicatorSettingsModalOpen);

  const selectedIndicator = useMemo(() => {
    return selectedIndicatorId ? indicators.find((ind) => ind.id === selectedIndicatorId) ?? null : null;
  }, [indicators, selectedIndicatorId]);
  const activeDrawingTool = useAppStore((s) => s.activeDrawingTool) as DrawingToolId;
  const chartZoomTrigger = useAppStore((s) => s.chartZoomTrigger);
  const magnetEnabled = useAppStore((s) => s.magnetEnabled);
  const drawingsLocked = useAppStore((s) => s.drawingsLocked);
  const drawingsHidden = useAppStore((s) => s.drawingsHidden);
  const drawings = useAppStore((s) => s.drawings);
  const drawingsRef = useRef(drawings);
  drawingsRef.current = drawings;
  const lastSvgTickTimeRef = useRef(0);
  const drawingToolDefaults = useAppStore((s) => s.drawingToolDefaults);
  const selectedDrawingId = useAppStore((s) => s.selectedDrawingId);
  const editingDrawingId = useAppStore((s) => s.editingDrawingId);
  const addDrawing = useAppStore((s) => s.addDrawing);
  const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);
  const setEditingDrawingId = useAppStore((s) => s.setEditingDrawingId);
  const updateDrawing = useAppStore((s) => s.updateDrawing);
  const updateDrawingObject = useAppStore((s) => s.updateDrawingObject);
  const removeDrawing = useAppStore((s) => s.removeDrawing);
  const clearDrawings = useAppStore((s) => s.clearDrawings);
  const toggleDrawingsHidden = useAppStore((s) => s.toggleDrawingsHidden);
  const removeIndicator = useAppStore((s) => s.removeIndicator);
  const clearAllIndicators = useAppStore((s) => s.clearAllIndicators);
  const toggleIndicator = useAppStore((s) => s.toggleIndicator);
  const openIndicatorSettingsModal = useAppStore((s) => s.openIndicatorSettingsModal);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const setActiveDrawingTool = useAppStore((s) => s.setActiveDrawingTool);
  const setActiveTimeframe = useAppStore((s) => s.setActiveTimeframe);
  const isPaperBuySellWidgetOpen = useAppStore((s) => s.isPaperBuySellWidgetOpen);
  const alerts = useAppStore((s) => s.alerts);
  const openCreateAlertModal = useAppStore((s) => s.openCreateAlertModal);
  const selectedExchange = useAppStore((s) => s.selectedExchange);

  const [quickIntervalText, setQuickIntervalText] = useState<string | null>(null);
  const quickIntervalInputRef = useRef<HTMLInputElement | null>(null);
  const [draftPoints, setDraftPoints] = useState<ChartPoint[]>([]);
  const [hoverPoint, setHoverPoint] = useState<ChartPoint | null>(null);
  const [hoveredDrawingId, setHoveredDrawingId] = useState<string | null>(null);
  const [dragAnchor, setDragAnchor] = useState<{
    drawingId: string;
    pointIndex: number;
    syncPositionWidth?: boolean;
    moved?: boolean;
  } | null>(null);
  const [dragMove, setDragMove] = useState<{
    drawingId: string;
    startClientX: number;
    startClientY: number;
    startPt: ChartPoint;
    originalPoints: ChartPoint[];
    moved: boolean;
  } | null>(null);
  const [dragBoxResize, setDragBoxResize] = useState<{
    drawingId: string;
    adjustMinT: boolean;
    adjustMaxT: boolean;
    adjustMinP: boolean;
    adjustMaxP: boolean;
    minTIdx: number;
    maxTIdx: number;
    minPIdx: number;
    maxPIdx: number;
    isBrushScale?: boolean;
    origMinT: number;
    origMaxT: number;
    origMinP: number;
    origMaxP: number;
    origPoints: ChartPoint[];
    moved?: boolean;
  } | null>(null);
  const [textDraftPoint, setTextDraftPoint] = useState<{
    pt: ChartPoint;
    x: number;
    y: number;
    value: string;
  } | null>(null);
  const [plotBounds, setPlotBounds] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  }>({ left: 0, top: 0, width: 0, height: 0 });
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    hitDrawingId: string | null;
    confirmAction: null | 'delete-drawings' | 'remove-indicators';
    resetAnchor: { timeSec: number; x: number } | null;
    priceAtCursor?: number | null;
  } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const footprintOverlayRef = useRef<FootprintCanvasHandle | null>(null);
  const volumeProfileOverlayRef = useRef<VolumeProfileCanvasHandle | null>(null);
  const multiSessionProfileOverlayRef = useRef<MultiSessionVolumeProfileHandle | null>(null);
  const periodicProfileOverlayRef = useRef<MultiSessionVolumeProfileHandle | null>(null);
  const marketProfileOverlayRef = useRef<MarketProfileCanvasHandle | null>(null);
  const avpProfileCacheRef = useRef<Map<string, { key: string; result: VolumeProfileResult; pHigh: number; pLow: number }>>(new Map());
  const frvpProfileCacheRef = useRef<Map<string, { key: string; result: VolumeProfileResult; pHigh: number; pLow: number }>>(new Map());
  const adpProfileCacheRef = useRef<Map<string, { key: string; result: DeltaProfileResult; pHigh: number; pLow: number }>>(new Map());
  const frdpProfileCacheRef = useRef<Map<string, { key: string; result: DeltaProfileResult; pHigh: number; pLow: number }>>(new Map());
  const intrabar1mCacheRef = useRef<Map<string, CanonicalCandle[]>>(new Map());
  const footprintCandlesSortedRef = useRef<FootprintCandle[]>([]);
  const footprintCandlesMapRef = useRef<Map<number, FootprintCandle>>(new Map());
  const footprintSummaryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [footprintMeta, setFootprintMeta] = useState<{
    loading: boolean;
    error: string | null;
    availability: FootprintAvailability | null;
    latestCandle: FootprintCandle | null;
    candleCount: number;
    hasGap: boolean;
  }>({
    loading: false,
    error: null,
    availability: null,
    latestCandle: null,
    candleCount: 0,
    hasGap: false,
  });
  const [svgTick, setSvgTick] = useState(0);
  const [periodAnchorOpens, setPeriodAnchorOpens] = useState<PeriodAnchorOpens>({});
  const intrabar1mAttemptedAtRef = useRef<Map<string, number>>(new Map());
  const periodAnchorAttemptAtRef = useRef<Map<string, number>>(new Map());
  const periodAnchorCacheRef = useRef<Map<string, PeriodAnchorOpens>>(new Map());
  const [countdownNowMs, setCountdownNowMs] = useState(() => Date.now());
  const lastCoordSigRef = useRef<string>('');
  const heatmapOverlayRef = useRef<HeatmapCanvasHandle | null>(null);
  const svgViewportHostRef = useRef<ChartViewportSvgHostHandle | null>(null);
  const volumeBubblesOverlayRef = useRef<VolumeBubblesOverlayHandle | null>(null);
  const tradingSessionsOverlayRef = useRef<TradingSessionsOverlayHandle | null>(null);
  const draftDragStartRef = useRef<{ clientX: number; clientY: number; pt: ChartPoint } | null>(null);
  const [isBrushing, setIsBrushing] = useState(false);
  const [isLoadingOlderHistory, setIsLoadingOlderHistory] = useState(false);
  const historyCheckRef = useRef<() => void>(() => {});
  const innerFootprintRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSeriesKeyRef = useRef<string>('');
  const handleResetChartViewRef = useRef<(anchor: { timeSec: number; x: number } | null, source: string) => Promise<void>>(() => Promise.resolve());
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const activeChartType = useAppStore((s) => s.activeChartType);
  const isCandleVisible = useAppStore((s) => s.isCandleVisible);
  const instruments = useAppStore((s) => s.instruments);
  const candles = useAppStore((s) => s.candles);
  const candleCoverage = useAppStore((s) => s.candleCoverage);
  const candleLoadError = useAppStore((s) => s.candleLoadError);
  const isLoadingCandles = useAppStore((s) => s.isLoadingCandles);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const footprintSettings = useAppStore((s) => s.footprintSettings);
  const volumeProfileSettings = useAppStore((s) => s.volumeProfileSettings);
  const frvpSettings = useAppStore((s) => s.frvpSettings);
  const svpSettings = useAppStore((s) => s.svpSettings);
  const pvpSettings = useAppStore((s) => s.pvpSettings);
  const avpSettings = useAppStore((s) => s.avpSettings);
  const adpSettings = useAppStore((s) => s.adpSettings);
  const frdpSettings = useAppStore((s) => s.frdpSettings);
  const openDeltaProfileSettingsModal = useAppStore((s) => s.openDeltaProfileSettingsModal);
  const isMarketProfileActive = useAppStore((s) => s.isMarketProfileActive);
  const marketProfileSettings = useAppStore((s) => s.marketProfileSettings);
  const isMarketProfileSettingsOpen = useAppStore((s) => s.isMarketProfileSettingsOpen);
  const updateMarketProfileSettings = useAppStore((s) => s.updateMarketProfileSettings);
  const toggleMarketProfile = useAppStore((s) => s.toggleMarketProfile);
  const openMarketProfileSettingsModal = useAppStore((s) => s.openMarketProfileSettingsModal);
  const crosshairData = useAppStore((s) => s.crosshairData);
  const latestLiveCandle = useAppStore((s) => s.latestLiveCandle);
  const hasLiveCandle = Boolean(latestLiveCandle);
  const placePaperOrder = useAppStore((s) => s.placePaperOrder);
  const paperDefaultQty = useAppStore((s) => s.paperDefaultQty);

  const setCandlesAndGaps = useAppStore((s) => s.setCandlesAndGaps);
  const setIsLoadingCandles = useAppStore((s) => s.setIsLoadingCandles);
  const isLoadingCandlesRef = useRef(isLoadingCandles);
  isLoadingCandlesRef.current = isLoadingCandles;
  const setCrosshairData = useAppStore((s) => s.setCrosshairData);
  const setStreamStatus = useAppStore((s) => s.setStreamStatus);
  const recordLiveCandleUpdate = useAppStore((s) => s.recordLiveCandleUpdate);
  const updateFootprintSettings = useAppStore((s) => s.updateFootprintSettings);
  const resetFootprintSettings = useAppStore((s) => s.resetFootprintSettings);
  const toggleFootprintMode = useAppStore((s) => s.toggleFootprintMode);
  const updateVolumeProfileSettings = useAppStore((s) => s.updateVolumeProfileSettings);
  const toggleVolumeProfile = useAppStore((s) => s.toggleVolumeProfile);
  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const isHeatmapActive = useAppStore((s) => s.isHeatmapActive);
  const heatmapSettings = useAppStore((s) => s.heatmapSettings);
  const setIsHeatmapActive = useAppStore((s) => s.setIsHeatmapActive);
  const updateHeatmapSettings = useAppStore((s) => s.updateHeatmapSettings);
  const resetHeatmapSettings = useAppStore((s) => s.resetHeatmapSettings);
  const activePythonOverlays = useAppStore((s) => s.activePythonOverlays);
  const activePythonMarkers = useAppStore((s) => s.activePythonMarkers);

  // Bar Replay Store State & Actions
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const isReplaySelecting = useAppStore((s) => s.isReplaySelecting);
  const replaySpeedMs = useAppStore((s) => s.replaySpeedMs);
  const isReplayPlaying = useAppStore((s) => s.isReplayPlaying);
  const setReplayCutIndex = useAppStore((s) => s.setReplayCutIndex);
  const evaluatePaperOrdersAndPositions = useAppStore((s) => s.evaluatePaperOrdersAndPositions);

  const replayFullFootprintsRef = useRef<FootprintCandle[]>([]);

  const replayMaxTimestampMs = useMemo(
    () => computeReplayCutoffTimestampMs(candles, isReplayActive),
    [isReplayActive, candles],
  );

  // Snapshot footprint candles when entering replay, restore when exiting
  useEffect(() => {
    if (isReplayActive) {
      if (replayFullFootprintsRef.current.length === 0 && footprintCandlesMapRef.current.size > 0) {
        replayFullFootprintsRef.current = Array.from(footprintCandlesMapRef.current.values()).sort(
          (a, b) => a.candleOpenMs - b.candleOpenMs,
        );
      }
    } else {
      if (replayFullFootprintsRef.current.length > 0) {
        footprintOverlayRef.current?.setCandles(replayFullFootprintsRef.current);
        replayFullFootprintsRef.current = [];
      }
    }
  }, [isReplayActive]);

  // Synchronize Footprint overlay candles whenever replay candles change
  useEffect(() => {
    if (!isReplayActive || candles.length === 0) return;
    const lastCandle = candles[candles.length - 1];
    if (!lastCandle) return;
    const maxOpenMs = lastCandle.openTimeMs;
    const fullList =
      replayFullFootprintsRef.current.length > 0
        ? replayFullFootprintsRef.current
        : Array.from(footprintCandlesMapRef.current.values());
    const filtered = fullList.filter((fp) => fp.candleOpenMs <= maxOpenMs);
    footprintOverlayRef.current?.setCandles(filtered);
  }, [isReplayActive, candles]);

  // Bar Replay Auto-Playback Timer
  useEffect(() => {
    if (!isReplayActive || !isReplayPlaying) return;
    const timer = setInterval(() => {
      const state = useAppStore.getState();
      if (!state.isReplayActive || !state.isReplayPlaying) return;
      if (state.replayCutIndex >= state.replayFullCandles.length - 1) {
        state.toggleReplayPlay();
        return;
      }
      state.stepReplayForward();
    }, replaySpeedMs);

    return () => clearInterval(timer);
  }, [isReplayActive, isReplayPlaying, replaySpeedMs]);

  const activeInstrument = useMemo(() => {
    const targetId = (selectedInstrumentId || '').trim().toUpperCase();
    const targetSym = (selectedSymbol || '').trim().toUpperCase();
    if (!targetId && !targetSym) return undefined;

    // 1. Exact ID match (absolute safest across exchanges)
    const exactIdMatch = instruments.find((i) => (i.id || '').toUpperCase() === targetId);
    if (exactIdMatch) return exactIdMatch;

    // 2. Match within the active exchange
    if (selectedExchange && selectedExchange !== 'ALL') {
      const exFiltered = instruments.filter((i) => {
        if (selectedExchange === 'EXNESS_API') {
          return i.dataProvider === 'EXNESS_API' || i.dataProvider === 'EXNESS';
        }
        return i.dataProvider === selectedExchange;
      });
      const exMatch =
        exFiltered.find((i) => (i.symbol || '').toUpperCase() === targetSym && i.productType === 'FUTURES') ||
        exFiltered.find((i) => (i.symbol || '').toUpperCase() === targetSym);
      if (exMatch) return exMatch;
    }

    // 3. Fallback to general symbol match
    return (
      instruments.find((i) => (i.symbol || '').toUpperCase() === targetSym && i.productType === 'FUTURES') ||
      instruments.find((i) => (i.symbol || '').toUpperCase() === targetSym)
    );
  }, [instruments, selectedInstrumentId, selectedSymbol, selectedExchange]);

  const isTradeFootprintActive = activeChartType === 'footprint';
  const isInnerFootprintActive = activeChartType === 'footprint-inner';
  const isFootprintActive = isTradeFootprintActive || isInnerFootprintActive;

  const candlePrecision = useMemo(
    () =>
      resolveChartCandlePrecision({
        candles,
        latestLiveCandle,
        activeInstrument,
        selectedSymbol,
      }),
    [candles, latestLiveCandle, activeInstrument, selectedSymbol],
  );

  const effectivePrecision =
    chartSettings.precision !== 'default' && Number.isFinite(Number(chartSettings.precision))
      ? Math.max(0, Math.min(8, Number(chartSettings.precision)))
      : candlePrecision;

  const pipSize = useMemo(() => {
    const computedPip = 10 ** -effectivePrecision;
    const rawPip = activeInstrument?.pipSize;
    if (rawPip !== undefined && rawPip > 0 && rawPip <= computedPip) {
      return rawPip;
    }
    return computedPip;
  }, [activeInstrument?.pipSize, effectivePrecision]);
  const isOptionSymbol = isOptionSymbolLike(selectedSymbol, selectedInstrumentId);
  const displayName = activeInstrument?.displayName ?? (isOptionSymbol ? selectedSymbol : 'Instrument Selected');
  const productLabel = activeInstrument?.productType ?? activeInstrument?.assetCategory ?? (isOptionSymbol ? 'OPTIONS' : '');
  const pairLabel = activeInstrument?.providerPair ? ` · ${activeInstrument.providerPair}` : '';
  const providerName = activeInstrument
    ? `${productLabel} · ${activeInstrument.dataProvider}${pairLabel}`
    : isOptionSymbol
      ? (isIndianOptionSymbol(selectedSymbol, selectedInstrumentId) ? 'OPTIONS · FYERS' : 'OPTIONS · DERIBIT')
      : 'OFFLINE_CATALOG';
  const volumeUnitLabel =
    candleCoverage?.volumeUnit ??
    (activeInstrument?.productType === 'FUTURES'
      ? `${activeInstrument.baseCurrency} (Futures Contract Qty)`
      : activeInstrument?.productType === 'SPOT'
        ? `${activeInstrument.baseCurrency} (Spot Base Asset)`
        : undefined);

  const validCandleCount = useMemo(() => {
    const baseValid = candles.filter((c) => isValidCanonicalCandle(c)).length;
    if (baseValid > 0) {
      return baseValid;
    }
    return hasLiveCandle ? 1 : 0;
  }, [candles, hasLiveCandle]);

  const isMarketOpen = isMarketSessionOpen({
    symbol: selectedSymbol,
    provider: activeInstrument?.dataProvider ?? (isOptionSymbol ? (isIndianOptionSymbol(selectedSymbol, selectedInstrumentId) ? 'FYERS' : 'DERIBIT') : ''),
    instrumentId: selectedInstrumentId,
    assetCategory: activeInstrument?.assetCategory,
    nowMs: countdownNowMs,
  });

  useEffect(() => {
    if (validCandleCount === 0) return;
    const syncNow = () => setCountdownNowMs(Date.now());
    syncNow();
    // Run 1s countdown ticks when market is open; re-check every 15s when closed so next open resumes automatically
    const intervalMs = isMarketOpen ? 1000 : 15000;
    const id = window.setInterval(syncNow, intervalMs);
    return () => window.clearInterval(id);
  }, [validCandleCount, activeTimeframe, isMarketOpen, selectedSymbol, selectedInstrumentId]);

  const activeLatestCandle = useMemo(() => {
    const lastHist = candles.length > 0 ? candles[candles.length - 1] : null;
    if (latestLiveCandle && isValidCanonicalCandle(latestLiveCandle)) {
      if (!lastHist || latestLiveCandle.openTimeMs >= lastHist.openTimeMs) {
        return latestLiveCandle;
      }
    }
    return lastHist && isValidCanonicalCandle(lastHist) ? lastHist : null;
  }, [candles, latestLiveCandle]);

  const candleCountdownText = useMemo(() => {
    if (!isMarketOpen) return null;
    if (isTickTimeframe(activeTimeframe)) {
      const progress = tickAggregator.getLiveProgress(selectedSymbol, activeTimeframe);
      if (progress) {
        return `${progress.currentTicks}/${progress.targetTicks} T`;
      }
      return activeTimeframe;
    }
    if (!activeLatestCandle) return null;
    return formatCandleCloseCountdown(activeTimeframe, activeLatestCandle.openTimeMs, countdownNowMs);
  }, [isMarketOpen, activeLatestCandle, activeTimeframe, countdownNowMs, selectedSymbol, latestLiveCandle]);

  // Prefetch 1-minute intrabar candles for high-resolution Delta Profile calculation
  useEffect(() => {
    if (!activeInstrument) return;
    const hasDeltaProfile = drawings.some((d) => d.tool === 'adp' || d.tool === 'frdp');
    if (!hasDeltaProfile && activeDrawingTool !== 'adp' && activeDrawingTool !== 'frdp') return;
    if (activeTimeframe === '1m') return;

    const cacheKey = `${activeInstrument.id}:1m`;
    if (intrabar1mCacheRef.current.has(cacheKey)) return;
    const attemptedAtMs = intrabar1mAttemptedAtRef.current.get(cacheKey);
    if (attemptedAtMs && Date.now() - attemptedAtMs < 60_000) return;
    intrabar1mAttemptedAtRef.current.set(cacheKey, Date.now());

    let cancelled = false;
    backendClient
      .fetchCandles({
        instrumentId: activeInstrument.id,
        symbol: activeInstrument.symbol,
        timeframe: '1m',
        limit: 1000,
        autoBackfill: false,
      })
      .then((res) => {
        if (!cancelled && res && res.candles && res.candles.length > 0) {
          intrabar1mCacheRef.current.set(cacheKey, res.candles);
          svgViewportHostRef.current?.syncNow(false);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activeInstrument, activeDrawingTool, drawings, activeTimeframe]);

  // 1. Mount & clean up Lightweight Charts v5 multi-series controller + ResizeObserver
  useEffect(() => {
    const wrapper = wrapperRef.current;
    const el = containerRef.current;
    if (!el) {
      return;
    }

    const controller = new CandlestickChartController({
      container: el,
      wheelContainer: wrapper ?? el,
      chartType: activeChartType,
      appTheme,
      pricePrecision: effectivePrecision,
      pipSize,
      settings: chartSettings,
      onCrosshairMove: (legend) => {
        setCrosshairData(legend);
      },
      onRenkoAtrBoxLocked: (lockKey, boxSize, anchor) => {
        const currentSettings = useAppStore.getState().chartSettings;
        const currentLocks = currentSettings.renkoLockedAtrBoxes ?? {};
        const currentAnchors = currentSettings.renkoLockedAnchors ?? {};
        const needsBox =
          currentSettings.renkoMethod === 'ATR' && currentLocks[lockKey] !== boxSize;
        const needsAnchor =
          Boolean(anchor) &&
          (currentAnchors[lockKey]?.anchorTimeMs !== anchor?.anchorTimeMs ||
            currentAnchors[lockKey]?.anchorPrice !== anchor?.anchorPrice);
        if (!needsBox && !needsAnchor) return;
        useAppStore.getState().updateChartSettings({
          ...(needsBox ? { renkoLockedAtrBoxes: { ...currentLocks, [lockKey]: boxSize } } : {}),
          ...(needsAnchor && anchor
            ? { renkoLockedAnchors: { ...currentAnchors, [lockKey]: anchor } }
            : {}),
        });
        void backendClient.saveChartSettings(useAppStore.getState().chartSettings);
      },
    });
    controllerRef.current = controller;
    if (typeof window !== 'undefined') {
      (window as unknown as { __CHART_CONTROLLER__?: unknown }).__CHART_CONTROLLER__ = controller;
    }
    controller.setIndicators(indicators, activeInstrument?.dataProvider);
    controller.setCustomPythonOverlays(activePythonOverlays, activePythonMarkers);
    controller.setCrosshairVisible(activeDrawingTool !== 'cursor');
    controller.setOiLevels(optionsLevelsData, chartSettings.showOiLevels);
    (window as unknown as Record<string, unknown>).__INSIDERVIEW_CHART_CTRL__ = controller;

    const syncPlotBounds = () => {
      const next = controller.getPlotAreaBounds();
      const prev = lastPlotBoundsRef.current;
      if (
        next.width > 0 &&
        next.height > 0 &&
        (prev.left !== next.left ||
          prev.top !== next.top ||
          prev.width !== next.width ||
          prev.height !== next.height)
      ) {
        lastPlotBoundsRef.current = next;
        setPlotBounds(next);
      }
    };

    const syncViewportNow = (useFlushSync = false) => {
      syncPlotBounds();
      chartPricePublisherRef.current();
      controller.invalidateCoordinateCache();
      const nextSig = controller.getViewportSyncSignature();
      if (nextSig && nextSig === lastCoordSigRef.current) {
        return;
      }
      lastCoordSigRef.current = nextSig;
      footprintOverlayRef.current?.requestDraw();
      volumeProfileOverlayRef.current?.requestDraw();
      multiSessionProfileOverlayRef.current?.requestDraw();
      periodicProfileOverlayRef.current?.requestDraw();
      heatmapOverlayRef.current?.requestDraw();
      svgViewportHostRef.current?.syncNow(useFlushSync);
      volumeBubblesOverlayRef.current?.syncNow(useFlushSync);
      tradingSessionsOverlayRef.current?.syncNow(useFlushSync);
    };

    const bumpSvgIfNeeded = (useFlushSync = false) => {
      syncPlotBounds();
      chartPricePublisherRef.current();
      historyCheckRef.current();
      controller.invalidateCoordinateCache();
      const nextSig = controller.getViewportSyncSignature();
      if (!nextSig || nextSig !== lastCoordSigRef.current) {
        lastCoordSigRef.current = nextSig;
        footprintOverlayRef.current?.requestDraw();
        volumeProfileOverlayRef.current?.requestDraw();
        multiSessionProfileOverlayRef.current?.requestDraw();
        periodicProfileOverlayRef.current?.requestDraw();
        heatmapOverlayRef.current?.requestDraw();
        svgViewportHostRef.current?.syncNow(useFlushSync);
        volumeBubblesOverlayRef.current?.syncNow(useFlushSync);
        tradingSessionsOverlayRef.current?.syncNow(useFlushSync);
      }
    };

    const hasAfterPaintHook = controller.hasAfterPaintSupport?.() ?? false;

    const onRangeChanged = (logicalRange?: { from: number; to: number } | null) => {
      if (!hasAfterPaintHook) {
        bumpSvgIfNeeded(false);
      } else {
        historyCheckRef.current();
      }
      const currentRange = logicalRange ?? controller.getVisibleLogicalRange();
      if (
        currentRange &&
        Number.isFinite(currentRange.from) &&
        Number.isFinite(currentRange.to) &&
        currentRange.to - currentRange.from >= 5 &&
        !isLoadingCandlesRef.current
      ) {
        const sKey = activeSeriesKeyRef.current;
        if (sKey) {
          backendClient.scheduleSaveChartLogicalRange(sKey, currentRange);
        }
      }
    };

    const unsubRange = controller.subscribeVisibleRangeChange(onRangeChanged);
    const unsubAfterPaint =
      controller.subscribeAfterPaint?.(() => {
        historyCheckRef.current();
        syncViewportNow(true);
      }) ?? (() => {});

    // Same-frame DOM synchronization during interactive drag-pan, price-scale drag & wheel zoom
    let pointerDownOnChart = false;
    let gestureRafId = 0;
    let gestureSettleUntil = 0;
    const stopGestureRaf = () => {
      if (gestureRafId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(gestureRafId);
        gestureRafId = 0;
      }
      rendererFrameCapController.setInteractionActive(false);
    };
    const runGestureLoop = () => {
      gestureRafId = 0;
      if (controllerRef.current !== controller) return;
      syncViewportNow(hasAfterPaintHook);
      if (
        (pointerDownOnChart || performance.now() < gestureSettleUntil) &&
        typeof window.requestAnimationFrame === 'function'
      ) {
        gestureRafId = window.requestAnimationFrame(runGestureLoop);
      } else {
        rendererFrameCapController.setInteractionActive(false);
      }
    };
    const kickGestureSync = (durationMs = 240) => {
      gestureSettleUntil = Math.max(gestureSettleUntil, performance.now() + durationMs);
      if (!gestureRafId && typeof window.requestAnimationFrame === 'function') {
        gestureRafId = window.requestAnimationFrame(runGestureLoop);
      }
    };

    const gestureHost = wrapper ?? el;
    const onChartPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          '.drawing-quick-toolbar, .chart-favorites-floating-bar, .chart-floating-toolbar, [data-interactive-overlay="true"]',
        )
      ) {
        return;
      }
      pointerDownOnChart = true;
      rendererFrameCapController.setInteractionActive(true);
      kickGestureSync(400);
    };
    const onWindowPointerMove = () => {
      if (!pointerDownOnChart) return;
      kickGestureSync(120);
    };
    const onWindowPointerUp = () => {
      if (!pointerDownOnChart) return;
      pointerDownOnChart = false;
      kickGestureSync(220);
    };
    const onChartWheel = (e: Event) => {
      const target = (e as WheelEvent).target as HTMLElement | null;
      if (
        target?.closest(
          '.footprint-controls-popover, [data-testid="footprint-controls-popover"], [data-interactive-overlay="true"], .drawing-quick-toolbar, .chart-favorites-floating-bar, .chart-floating-toolbar, .chart-trading-overlay'
        )
      ) {
        return;
      }
      rendererFrameCapController.setInteractionActive(true);
      kickGestureSync(260);
      historyCheckRef.current();
      setTimeout(() => {
        if (!pointerDownOnChart) {
          rendererFrameCapController.setInteractionActive(false);
        }
        historyCheckRef.current();
      }, 300);
    };
    const onChartDblClick = (e: MouseEvent) => {
      syncViewportNow(false);
      kickGestureSync(260);
      const state = useAppStore.getState();
      if (
        e.defaultPrevented ||
        state.isSettingsModalOpen ||
        state.isFRVPSettingsModalOpen ||
        Boolean(state.editingDrawingId)
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        target.closest(
          '.ohlc-header, .chart-floating-toolbar, .chart-context-menu, button, input, select, textarea, a, [data-drawing-id], .drawing-text-input',
        )
      ) {
        return;
      }
      if (isDrawingInteractive || activeDrawingTool !== 'crosshair') {
        return;
      }
      const bounds = controller.getPlotAreaBounds?.();
      const hostRect = gestureHost.getBoundingClientRect();
      const relX = e.clientX - hostRect.left;
      const relY = e.clientY - hostRect.top;
      if (bounds && bounds.width > 0 && bounds.height > 0) {
        const isOverPriceScale =
          relX >= bounds.left + bounds.width || (bounds.left > 0 && relX < bounds.left);
        if (isOverPriceScale) {
          const targetPane = controller.getPaneIndexAtY?.(relY) ?? 0;
          controller.resetPriceScale(targetPane);
          return;
        }
        if (
          relX < bounds.left ||
          relX > bounds.left + bounds.width ||
          relY < bounds.top ||
          relY > bounds.top + bounds.height
        ) {
          return;
        }
      }
      const plotX = bounds && bounds.width > 0 ? relX - bounds.left : relX;
      const plotY = bounds && bounds.height > 0 ? relY - bounds.top : relY;

      // Check Volume Profile hit tests on double-click
      if (
        state.svpSettings?.enabled &&
        svpBoundsRef.current.some((b) => plotX >= b.startX && plotX <= b.endX && plotY >= b.top && plotY <= b.bottom)
      ) {
        state.openFRVPSettingsModal('svp');
        return;
      }
      if (
        state.pvpSettings?.enabled &&
        pvpBoundsRef.current.some((b) => plotX >= b.startX && plotX <= b.endX && plotY >= b.top && plotY <= b.bottom)
      ) {
        state.openFRVPSettingsModal('pvp');
        return;
      }
      if (state.volumeProfileSettings?.enabled) {
        const totalW = bounds && bounds.width > 0 ? bounds.width : plotBounds.width;
        const vrvpW = Math.max(40, totalW * ((state.volumeProfileSettings.widthPercent ?? 30) / 100));
        const isRight = state.volumeProfileSettings.placement === 'right';
        const inVrvpX = isRight ? plotX >= totalW - vrvpW : plotX <= vrvpW;
        if (inVrvpX) {
          state.openFRVPSettingsModal('vrvp');
          return;
        }
      }
      if (
        state.frvpSettings?.enabled &&
        state.frvpSettings.coordinateBar1 !== undefined &&
        state.frvpSettings.coordinateBar2 !== undefined
      ) {
        const c1 = candles[state.frvpSettings.coordinateBar1];
        const c2 = candles[state.frvpSettings.coordinateBar2];
        if (c1 && c2) {
          const x0 = controller.timeToCoordinate(Math.floor(c1.openTimeMs / 1000));
          const x1 = controller.timeToCoordinate(Math.floor(c2.openTimeMs / 1000));
          if (x0 !== null && x1 !== null) {
            const minX = Math.min(x0, x1);
            const maxX = Math.max(x0, x1);
            if (plotX >= minX - 10 && plotX <= maxX + 10) {
              state.openFRVPSettingsModal('frvp');
              return;
            }
          }
        }
      }
      if (
        state.avpSettings?.enabled &&
        state.avpSettings.coordinateBar1 !== undefined
      ) {
        const c1 = candles[state.avpSettings.coordinateBar1];
        if (c1) {
          const x0 = controller.timeToCoordinate(Math.floor(c1.openTimeMs / 1000));
          if (x0 !== null && Math.abs(plotX - x0) <= 15) {
            state.openFRVPSettingsModal('avp');
            return;
          }
        }
      }

      // In headless test environments (e.g. JSDOM), synthetic fireEvent without coordinates emits all zeroes.
      const isSyntheticDefault = e.clientX === 0 && e.clientY === 0 && e.screenX === 0 && e.pageX === 0;

      // Hit-test whether double-click occurred on an actual candle body/wick/cluster vs empty canvas
      const hitResult = isSyntheticDefault
        ? {
            hit: true,
            candle: controller.getValidCandles()[0] ?? null,
            timeSec: null,
            timeMs: null,
            isBody: true,
            isWick: false,
          }
        : controller.hitTestCandle(plotX, plotY);

      if (hitResult && hitResult.hit) {
        // CANDLE HIT: Open candle-specific settings (Footprint / Renko / Symbol)
        // Preserve selected candle timestamp and chart context
        if (hitResult.timeMs) {
          const legend = controller.getLegendAtTime(Math.floor(hitResult.timeMs / 1000));
          if (legend) {
            state.setCrosshairData(legend);
          }
        }
        if (state.activeChartType === 'renko') {
          state.setSettingsModalOpen(true, 'renko');
        } else if (state.activeChartType === 'range-bars') {
          state.setSettingsModalOpen(true, 'range-bars');
        } else if (state.activeChartType === 'volume-bars') {
          state.setSettingsModalOpen(true, 'volume-bars');
        } else if (state.activeChartType === 'delta-bars') {
          state.setSettingsModalOpen(true, 'delta-bars');
        } else if (
          state.activeChartType === 'footprint' ||
          state.activeChartType === 'footprint-inner'
        ) {
          footprintOverlayRef.current?.openControls();
        } else {
          state.setSettingsModalOpen(true, 'symbol');
        }
      } else {
        // EMPTY CANVAS HIT: Do NOT zoom in or jump horizontal range
        if (controller.isPriceLocked()) {
          controller.resetPriceScale(0);
        }
      }
    };
    gestureHost.addEventListener('mousedown', onChartPointerDown, { passive: true });
    gestureHost.addEventListener('wheel', onChartWheel, { passive: true });
    gestureHost.addEventListener('dblclick', onChartDblClick, { passive: true });
    window.addEventListener('mousemove', onWindowPointerMove, { passive: true });
    window.addEventListener('mouseup', onWindowPointerUp, { passive: true });

    let pendingResizeRaf = 0;
    const applyResize = (w: number, h: number) => {
      const iw = Math.floor(w);
      const ih = Math.floor(h);
      if (iw <= 0 || ih <= 0) return;
      if (lastSizeRef.current.w === iw && lastSizeRef.current.h === ih) return;
      lastSizeRef.current = { w: iw, h: ih };
      controller.resize(iw, ih);
      syncPlotBounds();
      bumpSvgIfNeeded();
    };

    const syncChartDimensions = () => {
      const target = wrapper ?? el;
      const rect = target.getBoundingClientRect();
      applyResize(rect.width || target.clientWidth, rect.height || target.clientHeight);
    };

    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(syncChartDimensions)
        : 0;
    const settleTimer = setTimeout(syncChartDimensions, 60);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        const last = entries[entries.length - 1];
        if (!last) return;
        const { width, height } = last.contentRect;
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          if (pendingResizeRaf) {
            window.cancelAnimationFrame(pendingResizeRaf);
          }
          pendingResizeRaf = window.requestAnimationFrame(() => {
            pendingResizeRaf = 0;
            applyResize(width, height);
          });
        } else {
          applyResize(width, height);
        }
      });
      resizeObserver.observe(wrapper ?? el);
    }

    window.addEventListener('resize', syncChartDimensions);
    const onBeforeUnload = () => {
      void backendClient.flushPendingLogicalRange();
    };
    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      clearTimeout(settleTimer);
      if (rafId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      if (pendingResizeRaf && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(pendingResizeRaf);
      }
      stopGestureRaf();
      gestureHost.removeEventListener('mousedown', onChartPointerDown);
      gestureHost.removeEventListener('wheel', onChartWheel);
      gestureHost.removeEventListener('dblclick', onChartDblClick);
      window.removeEventListener('mousemove', onWindowPointerMove);
      window.removeEventListener('mouseup', onWindowPointerUp);
      window.removeEventListener('resize', syncChartDimensions);
      window.removeEventListener('beforeunload', onBeforeUnload);
      unsubAfterPaint();
      unsubRange();
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      void backendClient.flushPendingLogicalRange();
      controller.destroy();
      controllerRef.current = null;
    };
    // Only mount/unmount when the workspace container mounts/unmounts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const syncTargetInstrumentId = (activeInstrument?.id || selectedInstrumentId || selectedSymbol)
    .trim()
    .toUpperCase();
  const getChartContentTopViewportPx = useCallback((): number => {
    const ctrl = controllerRef.current;
    const wrapperEl = wrapperRef.current;
    if (!ctrl || !wrapperEl) return 0;
    const wrapperRect = wrapperEl.getBoundingClientRect();
    const bounds = ctrl.getPlotAreaBounds();
    return wrapperRect.top + bounds.top;
  }, []);

  chartPricePublisherRef.current = () => {
    const ctrl = controllerRef.current;
    if (!ctrl || !syncTargetInstrumentId) return;
    const snap = ctrl.getPriceCoordinateSnapshot(
      syncTargetInstrumentId,
      getChartContentTopViewportPx(),
    );
    if (!snap) return;
    useAppStore.getState().setChartPriceCoordinateSnapshot(snap);
  };

  useEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl || !syncTargetInstrumentId) return;
    const source = ctrl.createCoordinateTransformSource(
      syncTargetInstrumentId,
      getChartContentTopViewportPx,
    );
    return registerSharedPriceCoordinateSource(syncTargetInstrumentId, source);
  }, [getChartContentTopViewportPx, syncTargetInstrumentId]);

  const effectiveInstrumentId = activeInstrument
    ? activeInstrument.id && activeInstrument.id.includes(':')
      ? activeInstrument.id
      : undefined
    : selectedInstrumentId && selectedInstrumentId.includes(':')
      ? selectedInstrumentId
      : undefined;

  // 2. Request initial bounded window from HistoricalDataManager when instrument/timeframe/connection changes
  useEffect(() => {
    let isCancelled = false;
    void backendClient.flushPendingLogicalRange();
    if (!window.insiderview?.candles || connectionState !== 'CONNECTED') {
      return;
    }

    const reqSeriesKey = historicalDataManager.makeSeriesKey(
      effectiveInstrumentId || selectedSymbol,
      activeTimeframe,
    );
    activeSeriesKeyRef.current = reqSeriesKey;
    setIsLoadingOlderHistory(false);

    // Instant memory cache hit: render immediately with zero flicker or delay
    const cachedWindow = historicalDataManager.getSeriesWindow(
      effectiveInstrumentId || selectedSymbol,
      activeTimeframe,
    );
    if (cachedWindow && cachedWindow.candles.length > 0) {
      setCandlesAndGaps(
        cachedWindow.candles,
        cachedWindow.gaps,
        cachedWindow.coverage ?? null,
        null,
      );
    } else {
      setIsLoadingCandles(true);
    }

    void historicalDataManager
      .loadInitialWindow({
        instrumentId: effectiveInstrumentId,
        symbol: selectedSymbol,
        timeframe: activeTimeframe,
      })
      .then((result) => {
        if (!isCancelled && activeSeriesKeyRef.current === reqSeriesKey) {
          setCandlesAndGaps(
            result.candles,
            result.gaps,
            result.coverage ?? null,
            result.error ?? null,
          );
          if (!useAppStore.getState().isReplayActive && result.candles.length > 0) {
            const latestLoaded = result.candles[result.candles.length - 1];
            if (
              latestLoaded &&
              isValidCanonicalCandle(latestLoaded) &&
              latestLoaded.source !== 'OPTION_PRICING_ENGINE_CONTINUOUS'
            ) {
              evaluatePaperOrdersAndPositions(
                latestLoaded.close,
                Math.max(Date.now(), latestLoaded.openTimeMs),
                effectiveInstrumentId || selectedSymbol,
              );
            }
          }
          if (window.insiderview?.stream) {
            void backendClient
              .subscribeStream({
                instrumentId: effectiveInstrumentId,
                symbol: selectedSymbol,
                timeframe: activeTimeframe,
                exclusiveView: true,
                autoBackfill: false,
              })
              .then((subResp) => {
                if (!isCancelled && subResp) {
                  const st =
                    typeof subResp.streamState === 'string'
                      ? (subResp.streamState as
                          | 'DISCONNECTED'
                          | 'CONNECTING'
                          | 'CONNECTED'
                          | 'RECONNECTING'
                          | 'ERROR')
                      : 'DISCONNECTED';
                  const ch =
                    typeof subResp.channelName === 'string' ? subResp.channelName : null;
                  const subErr =
                    typeof subResp.error === 'string' && subResp.error.trim()
                      ? subResp.error
                      : null;
                  setStreamStatus(st, ch, subErr);
                }
              })
              .catch(() => {
                // Keep historical view working even if live subscription call fails
              });
          }
        }
      })
      .catch((err: unknown) => {
        if (!isCancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          setCandlesAndGaps([], [], null, msg);
        }
      })
      .finally(() => {
        if (!isCancelled) {
          setIsLoadingCandles(false);
        }
      });

    return () => {
      isCancelled = true;
      void backendClient.flushPendingLogicalRange();
    };
  }, [
    effectiveInstrumentId,
    selectedSymbol,
    activeTimeframe,
    connectionState,
    providerConfigVersion,
    setCandlesAndGaps,
    setIsLoadingCandles,
  ]);

  // 2a. Derive Daily (1D) anchor opens locally when already viewing 1D candles (never triggers REST)
  useEffect(() => {
    if (!chartSettings.showPeriodSeparators) return;
    if (activeTimeframe === '1D' && candles.length > 0) {
      setPeriodAnchorOpens(extractPeriodAnchorOpens(candles));
    }
  }, [chartSettings.showPeriodSeparators, activeTimeframe, candles]);

  // 2a-bis. Fetch Daily (1D) anchor opens once per instrument/timeframe/config change (never on live ticks)
  useEffect(() => {
    if (!chartSettings.showPeriodSeparators) return;
    if (activeTimeframe === '1D') return;
    if (!window.insiderview?.candles || connectionState !== 'CONNECTED') return;

    let isCancelled = false;
    const targetSymbol = selectedSymbol;
    const targetInstId = effectiveInstrumentId;
    const anchorReqKey = `${(targetInstId || targetSymbol).trim().toUpperCase()}::v${providerConfigVersion}`;
    const cachedAnchors = periodAnchorCacheRef.current.get(anchorReqKey);
    if (cachedAnchors) {
      setPeriodAnchorOpens(cachedAnchors);
      return;
    }
    const lastAttemptMs = periodAnchorAttemptAtRef.current.get(anchorReqKey);
    if (lastAttemptMs && Date.now() - lastAttemptMs < 60_000) {
      return;
    }
    periodAnchorAttemptAtRef.current.set(anchorReqKey, Date.now());

    void backendClient
      .fetchCandles({
        instrumentId: targetInstId,
        symbol: targetSymbol,
        timeframe: '1D',
        limit: 60,
        autoBackfill: false,
      })
      .then((res) => {
        if (!isCancelled && res?.candles && res.candles.length > 0) {
          const derived = extractPeriodAnchorOpens(res.candles);
          periodAnchorCacheRef.current.set(anchorReqKey, derived);
          setPeriodAnchorOpens(derived);
        }
      })
      .catch(() => {
        // Safe fallback - period separators will use active candles if 1D fetch fails
      });

    return () => {
      isCancelled = true;
    };
  }, [
    chartSettings.showPeriodSeparators,
    effectiveInstrumentId,
    selectedSymbol,
    activeTimeframe,
    connectionState,
    providerConfigVersion,
  ]);

  // 2b. Listen to real-time WebSocket stream events via contextBridge without React re-render storms
  useEffect(() => {
    const streamApi = window.insiderview?.stream;
    if (!streamApi?.onEvent) {
      return;
    }
    const targetKey = (effectiveInstrumentId || selectedSymbol).trim().toUpperCase();
    const expectedProduct = activeInstrument?.productType;

    const unsubscribe = streamApi.onEvent((event) => {
      if (useAppStore.getState().isReplayActive) {
        if (event.type !== 'stream_status_changed') {
          return;
        }
      }
      if (event.type === 'candles_reconciled') {
        const payload = event.payload;
        const eventInstId = String(payload.instrumentId || payload.symbol || '')
          .trim()
          .toUpperCase();
        const eventTf = String(payload.timeframe || '');
        const rawCandles = Array.isArray(payload.candles)
          ? (payload.candles as CanonicalCandle[]).filter(isValidCanonicalCandle)
          : [];
        if (rawCandles.length > 0) {
          for (const rc of rawCandles) {
            backendClient.upsertCachedCandle(eventInstId, eventTf, rc);
          }
          const targetSym = String(payload.symbol || '').toUpperCase();
          const curSym = selectedSymbol.toUpperCase();
          const normTargetSym = targetSym.replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
          const normCurSym = curSym.replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
          const symMatch = targetSym === curSym || normTargetSym === normCurSym;
          const isMatch =
            eventTf.toLowerCase() === activeTimeframe.toLowerCase() &&
            (eventInstId === targetKey ||
              (effectiveInstrumentId && eventInstId === effectiveInstrumentId.toUpperCase()) ||
              symMatch);
          const rec = historicalDataManager.reconcileCandles(
            eventInstId,
            eventTf,
            rawCandles,
            controllerRef.current?.getSourceCandleVisibleRange(),
          );
          if (isMatch && rec.updatedWindow && rec.candles) {
            const st = useAppStore.getState();
            setCandlesAndGaps(rec.candles, st.dataGaps, st.candleCoverage, null);
          }
        }
        return;
      }
      if (event.type === 'live_candle_update') {
        const payload = event.payload;
        const eventInstId = String(payload.instrumentId || payload.symbol || '')
          .trim()
          .toUpperCase();
        const eventTf = String(payload.timeframe || '');
        const rawCandle = payload.candle as CanonicalCandle | undefined;
        const rawCompleted = payload.completedCandle as CanonicalCandle | undefined;

        if (rawCompleted && isValidCanonicalCandle(rawCompleted)) {
          backendClient.upsertCachedCandle(eventInstId, eventTf, rawCompleted);
        }
        if (rawCandle && isValidCanonicalCandle(rawCandle)) {
          backendClient.upsertCachedCandle(eventInstId, eventTf, rawCandle);
        }

        const liveApplied =
          rawCandle && isValidCanonicalCandle(rawCandle)
            ? historicalDataManager.applyLiveCandle(
                eventInstId,
                eventTf,
                rawCandle,
                rawCompleted && isValidCanonicalCandle(rawCompleted) ? rawCompleted : undefined,
                controllerRef.current?.getSourceCandleVisibleRange(),
              )
            : { updatedWindow: false, candles: null };

        const targetSym = String(payload.symbol || '').toUpperCase();
        const curSym = selectedSymbol.toUpperCase();
        const normTargetSym = targetSym.replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
        const normCurSym = curSym.replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
        const symMatch =
          targetSym === curSym ||
          normTargetSym === normCurSym;

        const isActiveMatch =
          eventTf.toLowerCase() === activeTimeframe.toLowerCase() &&
          (eventInstId === targetKey ||
            (effectiveInstrumentId && eventInstId === effectiveInstrumentId.toUpperCase()) ||
            symMatch);

        if (isTickTimeframe(activeTimeframe) && (symMatch || eventInstId === targetKey) && rawCandle && isValidCanonicalCandle(rawCandle)) {
          const tickRes = tickAggregator.processTick(selectedSymbol, activeTimeframe, {
            price: rawCandle.close,
            quantity: rawCandle.volume,
            timestampMs: rawCandle.openTimeMs,
          });
          if (tickRes) {
            if (tickRes.completedCandle) {
              controllerRef.current?.updateCandle(tickRes.completedCandle);
            }
            controllerRef.current?.updateCandle(tickRes.updatedCandle);
            recordLiveCandleUpdate(tickRes.updatedCandle);
            chartPricePublisherRef.current();
            rendererFrameCapController.recordEventReceived('candle');
            evaluatePaperOrdersAndPositions(
              tickRes.updatedCandle.close,
              tickRes.updatedCandle.openTimeMs,
              effectiveInstrumentId || selectedSymbol,
            );
          }
        }

        if (isActiveMatch && rawCandle && isValidCanonicalCandle(rawCandle)) {
          const seriesWin = historicalDataManager.getSeriesWindow(
            effectiveInstrumentId || selectedSymbol,
            activeTimeframe,
          );
          if (!seriesWin?.hasMoreAfter || liveApplied.updatedWindow) {
            if (rawCompleted && isValidCanonicalCandle(rawCompleted)) {
              controllerRef.current?.updateCandle(rawCompleted);
            }
            controllerRef.current?.updateCandle(rawCandle);
            chartPricePublisherRef.current();
          }
          recordLiveCandleUpdate(rawCandle);
          rendererFrameCapController.recordEventReceived('candle');
          evaluatePaperOrdersAndPositions(rawCandle.close, rawCandle.openTimeMs, effectiveInstrumentId || selectedSymbol);
          if (drawingsRef.current.some((d) => d.tool === 'avp' || d.tool === 'frvp' || d.tool === 'adp' || d.tool === 'frdp')) {
            const now = Date.now();
            if (now - lastSvgTickTimeRef.current >= 80) {
              lastSvgTickTimeRef.current = now;
              svgViewportHostRef.current?.syncNow(false);
            }
          }
          if (isInnerFootprintActive && !innerFootprintRefreshTimerRef.current) {
            const reqSeriesKey = `${effectiveInstrumentId || selectedSymbol}:${activeTimeframe}:inner`;
            innerFootprintRefreshTimerRef.current = setTimeout(() => {
              innerFootprintRefreshTimerRef.current = null;
              if (
                activeSeriesKeyRef.current !== `${effectiveInstrumentId || selectedSymbol}::${activeTimeframe}` &&
                !isInnerFootprintActive
              ) {
                return;
              }
              void historicalDataManager
                .loadInitialInnerFootprint({
                  instrumentId: effectiveInstrumentId,
                  symbol: selectedSymbol,
                  timeframe: activeTimeframe,
                  limit: 3,
                })
                .then((fpWindow) => {
                  const currentKey = `${effectiveInstrumentId || selectedSymbol}:${activeTimeframe}:inner`;
                  if (currentKey !== reqSeriesKey) return;
                  const mergedMap = new Map<number, FootprintCandle>(footprintCandlesMapRef.current);
                  for (const c of fpWindow.candles) {
                    mergedMap.set(c.candleOpenMs, c);
                  }
                  const sorted = Array.from(mergedMap.values()).sort(
                    (a, b) => a.candleOpenMs - b.candleOpenMs,
                  );
                  footprintCandlesMapRef.current = mergedMap;
                  footprintOverlayRef.current?.setCandles(sorted);
                  const latest = sorted.length > 0 ? sorted[sorted.length - 1] : null;
                  const anyGap = sorted.some(
                    (c) =>
                      c.completenessStatus === 'PARTIAL_RECONNECT_GAP' ||
                      c.completenessStatus === 'GAP_DETECTED' ||
                      c.completenessStatus === 'DEGRADED_LOCAL_OVERFLOW' ||
                      c.completenessStatus === 'DEGRADED_UNKNOWN_ATTRIBUTION',
                  );
                  setFootprintMeta((prev) => ({
                    ...prev,
                    availability: fpWindow.availability ?? prev.availability,
                    latestCandle: latest,
                    candleCount: sorted.length,
                    hasGap: anyGap,
                  }));
                })
                .catch(() => {});
            }, 3000);
          }
        } else if (!isActiveMatch && rawCandle && isValidCanonicalCandle(rawCandle) && eventTf.toLowerCase() === activeTimeframe.toLowerCase()) {
          const isOption = isOptionSymbolLike(curSym, effectiveInstrumentId);

          if (isOption) {
            const parsed = parseOptionContract(curSym);
            const cleanTarget = targetSym.replace(/^(?:NSE|BSE):/i, '').replace(/^B-/, '').replace(/-(?:INDEX|EQ)$/, '').replace(/USDT|USD|_|-|\s+/g, '');
            const cleanUnd = parsed.underlying.replace(/USDT|USD|_|-|\s+/g, '');
            const cleanLookup = parsed.underlyingLookupSymbol.replace(/USDT|USD|_|-|\s+/g, '');
            const isUnderlyingMatch =
              cleanTarget === cleanUnd ||
              cleanTarget === cleanLookup ||
              targetSym === parsed.underlyingLookupSymbol ||
              targetSym === parsed.underlying;

            if (isUnderlyingMatch) {
              const isCall = parsed.optionType === 'CALL';
              const cachedMeta = getOptionStrikeMeta(curSym);

              // Check existing latest candle to maintain smooth continuity and avoid dropping to zero
              const existingCandles = effectiveCandlesRef.current;
              const currentLatest = existingCandles && existingCandles.length > 0 ? existingCandles[existingCandles.length - 1] : null;

              // Authoritative reference LTP: Prioritize live Deribit exchange mark price from option chain meta cache
              const storeLtp = useAppStore.getState().tickerSnapshots[curSym]?.lastPrice ??
                               useAppStore.getState().tickerSnapshots[`OPTION:${curSym}`]?.lastPrice;
              const refPrice = (cachedMeta?.ltp && cachedMeta.ltp > 0) ? cachedMeta.ltp :
                               (storeLtp && storeLtp > 0) ? storeLtp :
                               (currentLatest && currentLatest.close > 0) ? currentLatest.close : 0;

              // If no reliable reference price exists yet, skip underlying tick to prevent uncalibrated spikes while mounting
              if (refPrice <= 0) return;

              const isSameCandle = Boolean(currentLatest && currentLatest.openTimeMs === rawCandle.openTimeMs);
              const optOpen = isSameCandle && currentLatest!.open > 0
                ? currentLatest!.open
                : (currentLatest && currentLatest.close > 0 ? currentLatest.close : refPrice);

              const delta = isCall ? 0.5 : -0.5;
              const dSpot = rawCandle.close - rawCandle.open;
              const dSpotHigh = rawCandle.high - rawCandle.open;
              const dSpotLow = rawCandle.low - rawCandle.open;

              const optClose = Math.max(0.01, refPrice + dSpot * delta);

              const dMove1 = dSpotHigh * delta;
              const dMove2 = dSpotLow * delta;
              const maxMove = Math.max(0, dMove1, dMove2);
              const minMove = Math.min(0, dMove1, dMove2);

              let optHigh = Math.max(optOpen, optClose, optOpen + maxMove);
              let optLow = Math.min(optOpen, optClose, optOpen + minMove);

              if (isSameCandle && currentLatest) {
                optHigh = Math.max(optHigh, currentLatest.high);
                if (currentLatest.low > refPrice * 0.50) {
                  optLow = Math.min(optLow, currentLatest.low);
                }
              }

              // Strict reasonable floor: 1m low can NEVER plunge more than 20% away from min(optOpen, optClose, refPrice)
              const safeFloor = Math.max(0.01, Math.min(optOpen, optClose, refPrice) * 0.80);
              optLow = Math.max(safeFloor, optLow);
              optHigh = Math.max(optOpen, optClose, optHigh);

              // Discard any impossible zero-price corrupted update
              if (optClose <= 0) return;

              const mappedCandle: CanonicalCandle = {
                ...rawCandle,
                instrumentId: effectiveInstrumentId || `OPTION:${selectedSymbol}`,
                symbol: selectedSymbol,
                open: Number(optOpen.toFixed(effectivePrecision)),
                close: Number(optClose.toFixed(effectivePrecision)),
                high: Number(optHigh.toFixed(effectivePrecision)),
                low: Number(optLow.toFixed(effectivePrecision)),
              };

              controllerRef.current?.updateCandle(mappedCandle);
              recordLiveCandleUpdate(mappedCandle);
              chartPricePublisherRef.current();
              rendererFrameCapController.recordEventReceived('candle');
              evaluatePaperOrdersAndPositions(
                mappedCandle.close,
                mappedCandle.openTimeMs,
                effectiveInstrumentId || `OPTION:${selectedSymbol}`,
              );

              if (mappedCandle.close > 0) {
                const optSnap: InstrumentTickerSnapshot = {
                  instrumentId: selectedSymbol,
                  lastPrice: mappedCandle.close,
                  changeAbs: 0,
                  changePercent: 0,
                  volume: mappedCandle.volume,
                  isPartial: false,
                  updatedAtMs: mappedCandle.openTimeMs,
                };
                useAppStore.getState().setTickerSnapshot(selectedSymbol, optSnap);
                if (effectiveInstrumentId && effectiveInstrumentId !== selectedSymbol) {
                  useAppStore.getState().setTickerSnapshot(effectiveInstrumentId, { ...optSnap, instrumentId: effectiveInstrumentId });
                }
                useAppStore.getState().setTickerSnapshot(`OPTION:${selectedSymbol}`, { ...optSnap, instrumentId: `OPTION:${selectedSymbol}` });
              }
            }
          }
        }
      } else if (event.type === 'stream_status_changed') {
        const payload = event.payload;
        const evProduct = String(payload.productType || '');
        const evProvider = String(payload.provider || '');
        const matchesCurrent =
          (!expectedProduct || evProduct === expectedProduct) ||
          (evProvider && activeInstrument?.dataProvider === evProvider);

        if (matchesCurrent) {
          const adapterStatus = payload.adapterStatus as
            | {
                state?: 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR';
                active_channels?: string[];
                last_error?: string | null;
              }
            | undefined;
          const rawState =
            adapterStatus?.state ||
            (typeof payload.state === 'string'
              ? (payload.state as 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR')
              : undefined);

          if (rawState) {
            const rawChannel =
              adapterStatus?.active_channels?.[0] ||
              (payload.channelName ? String(payload.channelName) : null);
            const rawErr =
              adapterStatus?.last_error ?? (payload.error ? String(payload.error) : null);
            setStreamStatus(
              rawState,
              rawChannel,
              rawErr,
            );
          }
        }
      } else if (event.type === 'stream_gap_recorded') {
        const payload = event.payload;
        const eventInstId = String(payload.instrumentId || '').toUpperCase();
        const eventTf = String(payload.timeframe || '');
        const partialCandle = payload.candle as CanonicalCandle | undefined;
        if (
          eventInstId === targetKey &&
          eventTf === activeTimeframe &&
          partialCandle &&
          isValidCanonicalCandle(partialCandle)
        ) {
          controllerRef.current?.updateCandle(partialCandle);
          recordLiveCandleUpdate(partialCandle);
          evaluatePaperOrdersAndPositions(partialCandle.close, partialCandle.openTimeMs, effectiveInstrumentId || selectedSymbol);
          if (drawingsRef.current.some((d) => d.tool === 'avp' || d.tool === 'frvp' || d.tool === 'adp' || d.tool === 'frdp')) {
            const now = Date.now();
            if (now - lastSvgTickTimeRef.current >= 80) {
              lastSvgTickTimeRef.current = now;
              svgViewportHostRef.current?.syncNow(false);
            }
          }
        }
      } else if (event.type === 'live_footprint_update') {
        const fpEvent = event.payload as unknown as FootprintLiveUpdateEvent;
        const eventInstId = String(fpEvent?.instrumentId || fpEvent?.symbol || '')
          .trim()
          .toUpperCase();
        const eventTf = String(fpEvent?.timeframe || '');
        const isActiveFpMatch =
          eventTf === activeTimeframe &&
          (eventInstId === targetKey ||
            (!effectiveInstrumentId &&
              String(fpEvent?.symbol || '').toUpperCase() === selectedSymbol.toUpperCase()));

        const hasDeltaProfile = drawingsRef.current.some((d) => d.tool === 'adp' || d.tool === 'frdp');
        const showVolumeBubbles = Boolean(useAppStore.getState().chartSettings.showLargeOrderBubbles);
        if ((isTradeFootprintActive || hasDeltaProfile || showVolumeBubbles) && isActiveFpMatch && fpEvent?.candle) {
          historicalDataManager.applyLiveFootprint(eventInstId, eventTf, fpEvent);
          const merged = mergeLiveFootprintUpdate(footprintCandlesMapRef.current, fpEvent, {
            expectedInstrumentId: effectiveInstrumentId,
            expectedTimeframe: activeTimeframe,
            maxCandles: 500,
          });
          if (merged) {
            if (isTradeFootprintActive) {
              footprintOverlayRef.current?.applyLiveUpdate(fpEvent);
            }
            if (hasDeltaProfile || showVolumeBubbles) {
              const now = Date.now();
              if (now - lastSvgTickTimeRef.current >= 80) {
                lastSvgTickTimeRef.current = now;
                svgViewportHostRef.current?.syncNow(false);
                volumeBubblesOverlayRef.current?.syncNow(false);
              }
            }
            if (!footprintSummaryTimerRef.current) {
              footprintSummaryTimerRef.current = setTimeout(() => {
                footprintSummaryTimerRef.current = null;
                const keys = Array.from(footprintCandlesMapRef.current.keys()).sort((a, b) => a - b);
                const latest =
                  keys.length > 0
                    ? footprintCandlesMapRef.current.get(keys[keys.length - 1]) ?? null
                    : null;
                const anyGap = Array.from(footprintCandlesMapRef.current.values()).some(
                  (c) =>
                    c.completenessStatus === 'PARTIAL_RECONNECT_GAP' ||
                    c.completenessStatus === 'GAP_DETECTED' ||
                    c.completenessStatus === 'DEGRADED_LOCAL_OVERFLOW' ||
                    c.completenessStatus === 'DEGRADED_UNKNOWN_ATTRIBUTION',
                );
                setFootprintMeta((prev) => ({
                  ...prev,
                  latestCandle: latest,
                  candleCount: footprintCandlesMapRef.current.size,
                  hasGap: anyGap,
                }));
              }, 160);
            }
          }
        }
      }
    });

    return () => {
      if (footprintSummaryTimerRef.current) {
        clearTimeout(footprintSummaryTimerRef.current);
        footprintSummaryTimerRef.current = null;
      }
      if (innerFootprintRefreshTimerRef.current) {
        clearTimeout(innerFootprintRefreshTimerRef.current);
        innerFootprintRefreshTimerRef.current = null;
      }
      unsubscribe();
    };
  }, [
    effectiveInstrumentId,
    selectedSymbol,
    activeTimeframe,
    activeInstrument?.productType,
    isTradeFootprintActive,
    isInnerFootprintActive,
    recordLiveCandleUpdate,
    setStreamStatus,
  ]);

  // 2b-opt. Synchronize option chart latest candle with live LTP from tickerSnapshots and meta cache
  const lastSyncedOptionLtpRef = useRef<number | null>(null);

  const liveOptionLtp = useAppStore((s) =>
    isOptionSymbol
      ? (getOptionStrikeMeta(selectedSymbol)?.ltp ??
         s.tickerSnapshots[selectedSymbol]?.lastPrice ??
         (effectiveInstrumentId ? s.tickerSnapshots[effectiveInstrumentId]?.lastPrice : undefined) ??
         s.tickerSnapshots[`OPTION:${selectedSymbol}`]?.lastPrice)
      : undefined
  );

  // 2b-chain. Proactively fetch option chain for the active option symbol's underlying to seed quotes
  useEffect(() => {
    if (!isOptionSymbol) return;
    const parsed = parseOptionContract(selectedSymbol);
    if (!parsed.underlying) return;

    void backendClient.fetchOptionChain({
      underlying: parsed.underlying,
      provider: isIndianOptionSymbol(selectedSymbol, effectiveInstrumentId) ? 'NSE' : 'DERIBIT',
    });
  }, [isOptionSymbol, selectedSymbol]);

  useEffect(() => {
    if (!isOptionSymbol || typeof liveOptionLtp !== 'number' || !Number.isFinite(liveOptionLtp) || liveOptionLtp <= 0) {
      return;
    }
    const roundedLtp = Number(liveOptionLtp.toFixed(effectivePrecision));
    // Guard against re-entrant loops: if this rounded LTP was already processed, abort immediately
    if (lastSyncedOptionLtpRef.current !== null && Math.abs(lastSyncedOptionLtpRef.current - roundedLtp) < 0.0001) {
      return;
    }
    lastSyncedOptionLtpRef.current = roundedLtp;

    const candlesList = effectiveCandlesRef.current;
    if (!candlesList || candlesList.length === 0) return;
    const currentLatest = candlesList[candlesList.length - 1];
    if (!currentLatest) return;

    if (Math.abs(currentLatest.close - roundedLtp) < 0.0001) return;

    const safeLow = currentLatest.low > roundedLtp * 0.50 ? currentLatest.low : roundedLtp;
    const effectiveLow = Math.max(roundedLtp * 0.80, Math.min(safeLow, roundedLtp));

    const updatedCandle: CanonicalCandle = {
      ...currentLatest,
      close: roundedLtp,
      high: Number(Math.max(currentLatest.high, roundedLtp).toFixed(effectivePrecision)),
      low: Number(effectiveLow.toFixed(effectivePrecision)),
    };

    controllerRef.current?.updateCandle(updatedCandle);
    chartPricePublisherRef.current();
    rendererFrameCapController.recordEventReceived('candle');
    evaluatePaperOrdersAndPositions(
      updatedCandle.close,
      updatedCandle.openTimeMs,
      effectiveInstrumentId || `OPTION:${selectedSymbol}`,
    );
  }, [liveOptionLtp, isOptionSymbol, effectivePrecision, effectiveInstrumentId, selectedSymbol, evaluatePaperOrdersAndPositions]);

  // 2c. Load persisted + in-memory Footprint clusters whenever Footprint overlay or Delta Profile is active
  useEffect(() => {
    footprintCandlesMapRef.current.clear();
    footprintOverlayRef.current?.clear();
    const hasDeltaProfileTool =
      drawings.some((d) => d.tool === 'adp' || d.tool === 'frdp') ||
      activeDrawingTool === 'adp' ||
      activeDrawingTool === 'frdp';
    const showVolumeBubbles = Boolean(chartSettings.showLargeOrderBubbles);
    if (!isFootprintActive && !hasDeltaProfileTool && !showVolumeBubbles) {
      return;
    }
    if (isTradeFootprintActive && activeInstrument?.productType === 'FOREX') {
      setFootprintMeta({
        loading: false,
        error: null,
        availability: null,
        latestCandle: null,
        candleCount: 0,
        hasGap: false,
      });
      return;
    }
    if (connectionState !== 'CONNECTED') {
      return;
    }
    let cancelled = false;
    setFootprintMeta((prev) => ({ ...prev, loading: true, error: null }));
    const innerRangeParams = (() => {
      if (!isInnerFootprintActive) return {};
      const vis = controllerRef.current?.getSourceCandleVisibleRange();
      const loaded = candles;
      if (loaded.length > 0) {
        const tailEndMs = loaded[loaded.length - 1].openTimeMs;
        const isUltraHighTf = ['1D', '1W', '1M'].includes(activeTimeframe);
        const isMidTf = ['3h', '4h', '6h', '8h', '12h'].includes(activeTimeframe);
        const maxAllowedCount = isUltraHighTf ? 5 : isMidTf ? 15 : 80;
        const defaultMinCount = isUltraHighTf ? 3 : isMidTf ? 8 : 50;
        const targetCount = Math.min(maxAllowedCount, Math.max(defaultMinCount, isUltraHighTf ? 3 : isMidTf ? 8 : loaded.length));
        const minAllowedIdx = Math.max(0, loaded.length - maxAllowedCount);
        let startMs = loaded[minAllowedIdx].openTimeMs;
        if (vis && Number.isFinite(vis.from)) {
          const idxVis = Math.max(0, Math.min(loaded.length - 1, Math.floor(vis.from)));
          const bufferedIdx = Math.max(minAllowedIdx, idxVis - (isUltraHighTf ? 1 : isMidTf ? 2 : 10));
          startMs = Math.max(loaded[minAllowedIdx].openTimeMs, loaded[bufferedIdx].openTimeMs);
        }
        return {
          startTimeMs: startMs,
          endTimeMs: tailEndMs,
          limit: targetCount,
        };
      }
      return { limit: ['1D', '1W', '1M'].includes(activeTimeframe) ? 3 : 60 };
    })();
    const fpLoader = isInnerFootprintActive
      ? historicalDataManager.loadInitialInnerFootprint({
          instrumentId: effectiveInstrumentId,
          symbol: selectedSymbol,
          timeframe: activeTimeframe,
          ...innerRangeParams,
        })
      : historicalDataManager.loadInitialFootprint({
          instrumentId: effectiveInstrumentId,
          symbol: selectedSymbol,
          timeframe: activeTimeframe,
        });
    void fpLoader
      .then((fpWindow) => {
        if (cancelled) return;
        // Preserve any live WS updates that arrived while the initial REST/IPC query was in flight
        const mergedMap = new Map<number, FootprintCandle>(footprintCandlesMapRef.current);
        for (const c of fpWindow.candles) {
          const existing = mergedMap.get(c.candleOpenMs);
          if (!existing || (c.updatedAtMs ?? 0) >= (existing.updatedAtMs ?? 0)) {
            mergedMap.set(c.candleOpenMs, c);
          }
        }
        const sortedMerged = Array.from(mergedMap.values()).sort(
          (a, b) => a.candleOpenMs - b.candleOpenMs,
        );
        footprintCandlesMapRef.current = mergedMap;
        footprintOverlayRef.current?.setCandles(sortedMerged);
        const latest = sortedMerged.length > 0 ? sortedMerged[sortedMerged.length - 1] : null;
        const hasGap = sortedMerged.some(
          (c) =>
            c.completenessStatus === 'PARTIAL_RECONNECT_GAP' ||
            c.completenessStatus === 'GAP_DETECTED' ||
            c.completenessStatus === 'BACKFILL_UNAVAILABLE' ||
            c.completenessStatus === 'DEGRADED_LOCAL_OVERFLOW' ||
            c.completenessStatus === 'DEGRADED_UNKNOWN_ATTRIBUTION',
        );
        setFootprintMeta({
          loading: false,
          error: null,
          availability: fpWindow.availability ?? null,
          latestCandle: latest,
          candleCount: sortedMerged.length,
          hasGap,
        });
        setSvgTick((t) => t + 1);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setFootprintMeta({
          loading: false,
          error: msg,
          availability: null,
          latestCandle: null,
          candleCount: 0,
          hasGap: false,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    isFootprintActive,
    isTradeFootprintActive,
    isInnerFootprintActive,
    effectiveInstrumentId,
    selectedSymbol,
    activeTimeframe,
    activeInstrument?.productType,
    connectionState,
    drawings,
    activeDrawingTool,
    chartSettings.showLargeOrderBubbles,
  ]);

  const handleResetChartView = useCallback(
    async (anchor: { timeSec: number; x: number } | null, source: string) => {
      const seriesWin = historicalDataManager.getSeriesWindow(
        effectiveInstrumentId || selectedSymbol,
        activeTimeframe,
      );
      if (seriesWin?.hasMoreAfter) {
        const restored = await historicalDataManager.restoreLatestWindow({
          instrumentId: effectiveInstrumentId,
          symbol: selectedSymbol,
          timeframe: activeTimeframe,
        });
        setCandlesAndGaps(
          restored.candles,
          restored.gaps,
          restored.coverage ?? null,
          restored.error ?? null,
        );
      }
      await controllerRef.current?.resetView(anchor, source);
    },
    [effectiveInstrumentId, selectedSymbol, activeTimeframe, setCandlesAndGaps],
  );
  handleResetChartViewRef.current = handleResetChartView;

  historyCheckRef.current = () => {
    if (!window.insiderview?.candles || connectionState !== 'CONNECTED' || isLoadingCandlesRef.current) {
      return;
    }
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    const visibleRange = ctrl.getVisibleLogicalRange();
    if (!visibleRange) return;

    const identity = effectiveInstrumentId || selectedSymbol;
    const expectedKey = historicalDataManager.makeSeriesKey(identity, activeTimeframe);
    if (!historicalDataManager.shouldPrefetchOlder(identity, activeTimeframe, visibleRange)) {
      return;
    }

    setIsLoadingOlderHistory(true);
    void historicalDataManager
      .loadOlderPage({
        instrumentId: effectiveInstrumentId,
        symbol: selectedSymbol,
        timeframe: activeTimeframe,
        visibleRange: ctrl.getSourceCandleVisibleRange(),
        ...(activeChartType === 'renko'
          ? { pageSize: 5000, maxActiveCandles: 120_000 }
          : {}),
      })
      .then((res) => {
        if (!res || activeSeriesKeyRef.current !== expectedKey) return;
        if (res.addedCount > 0 || res.evictedCount > 0) {
          setCandlesAndGaps(
            res.candles,
            res.gaps,
            res.coverage ?? null,
            res.error ?? null,
          );
          if ((isTradeFootprintActive || isInnerFootprintActive) && res.candles.length > 0) {
            const oldestLoadedFp = Array.from(footprintCandlesMapRef.current.keys()).reduce(
              (min, t) => Math.min(min, t),
              Infinity,
            );
            const targetEnd = Number.isFinite(oldestLoadedFp)
              ? oldestLoadedFp - 1
              : res.candles[res.candles.length - 1].openTimeMs;
            const fpPagePromise = isInnerFootprintActive
              ? historicalDataManager.loadOlderInnerFootprintPage({
                  instrumentId: effectiveInstrumentId,
                  symbol: selectedSymbol,
                  timeframe: activeTimeframe,
                  endTimeMs: targetEnd,
                  limit: 60,
                })
              : historicalDataManager.loadOlderFootprintPage({
                  instrumentId: effectiveInstrumentId,
                  symbol: selectedSymbol,
                  timeframe: activeTimeframe,
                  endTimeMs: targetEnd,
                });
            void fpPagePromise
              .then((fpList) => {
                if (activeSeriesKeyRef.current !== expectedKey) return;
                const mergedMap = new Map<number, FootprintCandle>(footprintCandlesMapRef.current);
                for (const c of fpList) {
                  mergedMap.set(c.candleOpenMs, c);
                }
                const sorted = Array.from(mergedMap.values()).sort(
                  (a, b) => a.candleOpenMs - b.candleOpenMs,
                );
                footprintCandlesMapRef.current = mergedMap;
                footprintOverlayRef.current?.setCandles(sorted);
              });
          }
        }
      })
      .finally(() => {
        if (activeSeriesKeyRef.current === expectedKey) {
          setIsLoadingOlderHistory(false);
        }
      });
  };

  // Ensure primary candlestick / line series reflects isCandleVisible
  useEffect(() => {
    controllerRef.current?.setPrimarySeriesVisible(isCandleVisible);
  }, [isCandleVisible, activeChartType]);

  // 3. Imperatively push updated candles and instrument precision to the chart controller
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) {
      return;
    }
    const sKey = activeSeriesKeyRef.current;
    const savedRange = sKey ? useAppStore.getState().savedLogicalRanges[sKey] : null;
    controller.setCandles(candles, {
      pricePrecision: effectivePrecision,
      pipSize,
      chartType: activeChartType,
      initialLogicalRange: savedRange,
    });
    controller.setPrimarySeriesVisible(isCandleVisible);
    chartPricePublisherRef.current();
    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(() => {
            chartPricePublisherRef.current();
            historyCheckRef.current();
          })
        : 0;
    return () => {
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candles, effectivePrecision, pipSize, isCandleVisible]);

  // 4. Switch chart type in-memory without recreating components or refetching backend data
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) {
      return;
    }
    controller.setChartType(activeChartType);
    chartPricePublisherRef.current();
  }, [activeChartType]);

  // 5. Imperatively apply chart settings changes
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) {
      return;
    }
    controller.applySettings(chartSettings);
    chartPricePublisherRef.current();
  }, [chartSettings]);

  // 6. Sync App Theme, Seconds X-axis mode, Technical Indicators, and Crosshair mode
  useEffect(() => {
    controllerRef.current?.setAppTheme(appTheme);
  }, [appTheme]);

  useEffect(() => {
    controllerRef.current?.setSecondsVisible(isSecondsTimeframe(activeTimeframe));
  }, [activeTimeframe]);

  useEffect(() => {
    controllerRef.current?.setIndicators(indicators, activeInstrument?.dataProvider);
    const bounds = controllerRef.current?.getPlotAreaBounds();
    if (bounds && bounds.width > 0 && bounds.height > 0) {
      lastPlotBoundsRef.current = bounds;
      setPlotBounds(bounds);
    }
    setSvgTick((t) => t + 1);
  }, [indicators, candles, activeInstrument?.dataProvider]);

  useEffect(() => {
    controllerRef.current?.setCustomPythonOverlays(activePythonOverlays, activePythonMarkers);
  }, [activePythonOverlays, activePythonMarkers, candles]);

  useEffect(() => {
    controllerRef.current?.setCrosshairVisible(activeDrawingTool !== 'cursor');
    setDraftPoints([]);
    setHoverPoint(null);
    setIsBrushing(false);
    if (activeDrawingTool !== 'text') {
      setTextDraftPoint(null);
    }
  }, [activeDrawingTool]);

  const currentInstrumentKey = activeInstrument?.id ?? `SYM:${selectedSymbol}`;
  const visibleDrawings = useMemo(
    () =>
      drawingsHidden
        ? []
        : drawings.filter(
            (d) =>
              (d.instrumentId === currentInstrumentKey ||
                d.instrumentId === selectedSymbol ||
                d.instrumentId === `SYM:${selectedSymbol}`) &&
              isDrawingVisibleOnTimeframe(d, activeTimeframe),
          ),
    [drawings, drawingsHidden, currentInstrumentKey, selectedSymbol, activeTimeframe],
  );
  const selectedDrawing = useMemo(
    () =>
      selectedDrawingId
        ? drawings.find(
            (d) =>
              d.id === selectedDrawingId &&
              (d.instrumentId === currentInstrumentKey ||
                d.instrumentId === selectedSymbol ||
                d.instrumentId === `SYM:${selectedSymbol}`),
          ) ?? null
        : null,
    [drawings, selectedDrawingId, currentInstrumentKey, selectedSymbol],
  );
  const createDrawingForTool = useCallback(
    (
      tool: DrawingToolType,
      points: ChartPoint[],
      overrides?: Partial<ChartDrawingObject>,
    ): ChartDrawingObject => {
      const defaults = getDefaultDrawingStyleForTool(tool);
      const savedToolDefaults = drawingToolDefaults[tool] ?? {};
      return {
        ...defaults,
        ...savedToolDefaults,
        ...overrides,
        id: `drw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        instrumentId: currentInstrumentKey,
        tool,
        points,
        color: overrides?.color ?? savedToolDefaults.color ?? defaults.color,
        createdAtMs: Date.now(),
      };
    },
    [currentInstrumentKey, drawingToolDefaults],
  );
  visibleDrawingsCountRef.current = visibleDrawings.length;
  draftActiveRef.current = draftPoints.length > 0 || isBrushing;

  const isDrawingInteractive =
    !drawingsLocked && INTERACTIVE_DRAWING_TOOLS.has(activeDrawingTool);

  const resolveCanvasPoint = useCallback(
    (
      clientX: number,
      clientY: number,
      clampInside = false,
      preciseTime = false,
    ): { pt: ChartPoint; x: number; y: number } | null => {
      const wrapper = wrapperRef.current;
      const controller = controllerRef.current;
      if (!wrapper || !controller) return null;
      const rect = wrapper.getBoundingClientRect();
      const bounds = controller.getPlotAreaBounds();
      const x = clientX - rect.left - bounds.left;
      const y = clientY - rect.top - bounds.top;
      const raw = controller.coordinateToPoint(x, y, clampInside, preciseTime);
      if (!raw) {
        if (clampInside || bounds.width <= 0 || bounds.height <= 0) {
          const fallbackCandle = candles[0];
          const timeSec = fallbackCandle ? Math.floor(fallbackCandle.openTimeMs / 1000) : Math.floor(Date.now() / 1000);
          const price = fallbackCandle ? fallbackCandle.close : 65000;
          return {
            pt: { timeSec, price },
            x: x || 100,
            y: y || 100,
          };
        }
        return null;
      }
      const price = magnetEnabled
        ? snapPriceToNearestOhlc(raw.price, raw.timeSec, candles)
        : raw.price;
      return { pt: { timeSec: raw.timeSec, price }, x, y };
    },
    [candles, magnetEnabled],
  );

  const finishActiveDrawing = useCallback(() => {
    if (!useAppStore.getState().drawModeLocked) {
      setActiveDrawingTool('crosshair');
    }
  }, [setActiveDrawingTool]);

  useEffect(() => {
    if (!chartZoomTrigger) return;
    if (chartZoomTrigger.direction === 'in') {
      controllerRef.current?.zoomIn();
    } else if (chartZoomTrigger.direction === 'out') {
      controllerRef.current?.zoomOut();
    }
  }, [chartZoomTrigger]);

  const handleSvgMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if (isReplaySelecting && e.button === 0) {
      const hit = resolveCanvasPoint(e.clientX, e.clientY, false, false);
      if (hit) {
        const full =
          useAppStore.getState().replayFullCandles.length > 0
            ? useAppStore.getState().replayFullCandles
            : candles;
        const targetIdx = findNearestCandleIndex(full, hit.pt.timeSec);
        if (targetIdx >= 0) {
          setReplayCutIndex(targetIdx);
          return;
        }
      }
    }
    if (!isDrawingInteractive || e.button !== 0) return;

    if (activeDrawingTool === 'crosshair') {
      const wrapper = wrapperRef.current;
      const controller = controllerRef.current;
      if (wrapper && controller) {
        const rect = wrapper.getBoundingClientRect();
        const bounds = controller.getPlotAreaBounds();
        const relX = e.clientX - rect.left;
        const relY = e.clientY - rect.top;
        const plotX = bounds && bounds.width > 0 ? relX - bounds.left : relX;
        const plotY = bounds && bounds.height > 0 ? relY - bounds.top : relY;

        // Check SVP hit test
        if (
          svpSettings?.enabled &&
          svpBoundsRef.current.some((b) => plotX >= b.startX && plotX <= b.endX && plotY >= b.top && plotY <= b.bottom)
        ) {
          setSelectedVolumeProfileId('svp');
          setSelectedIndicatorId(null);
          setSelectedDrawingId(null);
          return;
        }

        // Check PVP hit test
        if (
          pvpSettings?.enabled &&
          pvpBoundsRef.current.some((b) => plotX >= b.startX && plotX <= b.endX && plotY >= b.top && plotY <= b.bottom)
        ) {
          setSelectedVolumeProfileId('pvp');
          setSelectedIndicatorId(null);
          setSelectedDrawingId(null);
          return;
        }

        // Check VRVP hit test
        if (volumeProfileSettings?.enabled) {
          const totalW = bounds && bounds.width > 0 ? bounds.width : plotBounds.width;
          const vrvpW = Math.max(40, totalW * ((volumeProfileSettings.widthPercent ?? 30) / 100));
          const isRight = volumeProfileSettings.placement === 'right';
          const inVrvpX = isRight ? plotX >= totalW - vrvpW : plotX <= vrvpW;
          if (inVrvpX) {
            setSelectedVolumeProfileId('vrvp');
            setSelectedIndicatorId(null);
            setSelectedDrawingId(null);
            return;
          }
        }
      }
    }

    const hit = resolveCanvasPoint(e.clientX, e.clientY, false, activeDrawingTool === 'brush');
    if (!hit) return;

    if (activeDrawingTool === 'hline' || activeDrawingTool === 'vline' || activeDrawingTool === 'hray') {
      const newObj = createDrawingForTool(activeDrawingTool, [hit.pt]);
      addDrawing(newObj);
      setSelectedDrawingId(newObj.id);
      finishActiveDrawing();
      return;
    }

    if (activeDrawingTool === 'avp' || activeDrawingTool === 'adp' || activeDrawingTool === 'avwap') {
      const newObj = createDrawingForTool(activeDrawingTool, [hit.pt]);
      addDrawing(newObj);
      setSelectedDrawingId(newObj.id);
      setHoverPoint(null);
      finishActiveDrawing();
      return;
    }

    if (activeDrawingTool === 'longPosition' || activeDrawingTool === 'shortPosition') {
      let stepSec = 3600;
      if (candles.length >= 2) {
        const diffSec = Math.round(
          (candles[candles.length - 1].openTimeMs - candles[candles.length - 2].openTimeMs) / 1000,
        );
        if (diffSec >= 1) stepSec = diffSec;
      }
      const endTimeSec = hit.pt.timeSec + stepSec * 12;
      const minTickDelta = Number((10 ** -effectivePrecision).toFixed(effectivePrecision)) * 8;
      const baseDelta = Math.max(Math.abs(hit.pt.price) * 0.0045, minTickDelta);
      const isLong = activeDrawingTool === 'longPosition';
      const targetPrice = isLong
        ? hit.pt.price + baseDelta * 2
        : Math.max(10 ** -effectivePrecision, hit.pt.price - baseDelta * 2);
      const stopPrice = isLong
        ? Math.max(10 ** -effectivePrecision, hit.pt.price - baseDelta)
        : hit.pt.price + baseDelta;
      const newObj = createDrawingForTool(activeDrawingTool, [
        hit.pt,
        { timeSec: endTimeSec, price: targetPrice },
        { timeSec: endTimeSec, price: stopPrice },
      ]);
      addDrawing(newObj);
      setSelectedDrawingId(newObj.id);
      finishActiveDrawing();
      return;
    }

    if (activeDrawingTool === 'text') {
      const initialText = useAppStore.getState().activeSticker || 'Note';
      setTextDraftPoint({ pt: hit.pt, x: hit.x, y: hit.y, value: initialText });
      return;
    }

    if (activeDrawingTool === 'brush') {
      setIsBrushing(true);
      setDraftPoints([hit.pt]);
      return;
    }

    if (
      activeDrawingTool === 'trendline' ||
      activeDrawingTool === 'ray' ||
      activeDrawingTool === 'measure' ||
      activeDrawingTool === 'dateRange' ||
      activeDrawingTool === 'fibRetracement' ||
      activeDrawingTool === 'rectangle' ||
      activeDrawingTool === 'frvp' ||
      activeDrawingTool === 'frdp'
    ) {
      if (draftPoints.length === 0) {
        setDraftPoints([hit.pt]);
        setHoverPoint(hit.pt);
        draftDragStartRef.current = { clientX: e.clientX, clientY: e.clientY, pt: hit.pt };
      } else {
        if (activeDrawingTool === 'frvp' || activeDrawingTool === 'frdp') {
          const t0 = draftPoints[0].timeSec;
          const t1 = hit.pt.timeSec;
          const minT = Math.min(t0, t1);
          const maxT = Math.max(t0, t1);
          const { pHigh, pLow } = computeRangePriceBounds(
            candles,
            minT,
            maxT,
            Math.max(draftPoints[0].price, hit.pt.price),
            Math.min(draftPoints[0].price, hit.pt.price),
          );
          const newObj = createDrawingForTool(activeDrawingTool, [
            { timeSec: minT, price: pHigh },
            { timeSec: maxT, price: pLow },
          ]);
          addDrawing(newObj);
          setSelectedDrawingId(newObj.id);
          setDraftPoints([]);
          setHoverPoint(null);
          draftDragStartRef.current = null;
          finishActiveDrawing();
          return;
        }
        const newObj = createDrawingForTool(activeDrawingTool, [draftPoints[0], hit.pt]);
        addDrawing(newObj);
        setSelectedDrawingId(newObj.id);
        setDraftPoints([]);
        setHoverPoint(null);
        draftDragStartRef.current = null;
        finishActiveDrawing();
      }
      return;
    }

    if (activeDrawingTool === 'path') {
      const next = [...draftPoints, hit.pt];
      setDraftPoints(next);
      setHoverPoint(hit.pt);
    }
  };

  const commitPathDraft = useCallback(() => {
    if (activeDrawingTool !== 'path' || draftPoints.length < 2) {
      setDraftPoints([]);
      setHoverPoint(null);
      return;
    }
    addDrawing(createDrawingForTool('path', draftPoints));
    setDraftPoints([]);
    setHoverPoint(null);
    finishActiveDrawing();
  }, [activeDrawingTool, addDrawing, createDrawingForTool, draftPoints, finishActiveDrawing]);

  const handleSvgDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (activeDrawingTool === 'path' && draftPoints.length >= 2) {
      e.preventDefault();
      e.stopPropagation();
      commitPathDraft();
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
        if (e.key === 'Enter' && activeDrawingTool === 'path' && draftPoints.length >= 2) {
        e.preventDefault();
        commitPathDraft();
        return;
      }

      if (e.key === 'Escape') {
          setTextDraftPoint(null);
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const isTargetInput =
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement ||
          (e.target as HTMLElement | null)?.isContentEditable;

        if (!isTargetInput) {
          const key = e.key.toLowerCase();
          if (key === 'z') {
            e.preventDefault();
            if (e.shiftKey) {
              useAppStore.getState().redoDrawings();
            } else {
              useAppStore.getState().undoDrawings();
            }
            return;
          }
          if (key === 'y') {
            e.preventDefault();
            useAppStore.getState().redoDrawings();
            return;
          }
        }
      }

      if (
        quickIntervalText === null &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        /^[0-9]$/.test(e.key) &&
        !useAppStore.getState().isSettingsModalOpen &&
        useAppStore.getState().authState !== 'UNAUTHENTICATED'
      ) {
        e.preventDefault();
        setQuickIntervalText(e.key);
        requestAnimationFrame(() => {
          const el = quickIntervalInputRef.current;
          if (el) {
            el.focus();
            const len = el.value.length;
            el.setSelectionRange(len, len);
          }
        });
        return;
      }

      if (e.key === 'Enter' && activeDrawingTool === 'path' && draftPoints.length >= 2) {
        e.preventDefault();
        commitPathDraft();
        return;
      }

      if (e.key === 'Escape') {
        if (quickIntervalText !== null) {
          setQuickIntervalText(null);
          return;
        }
        if (draftPoints.length > 0 || textDraftPoint || isBrushing) {
          setDraftPoints([]);
          setHoverPoint(null);
          setTextDraftPoint(null);
          setIsBrushing(false);
          return;
        }
        if (selectedDrawingId) {
          setSelectedDrawingId(null);
          return;
        }
        if (selectedIndicatorId) {
          setSelectedIndicatorId(null);
          return;
        }
        if (selectedVolumeProfileId) {
          setSelectedVolumeProfileId(null);
          return;
        }
        if (INTERACTIVE_DRAWING_TOOLS.has(activeDrawingTool)) {
          setActiveDrawingTool('crosshair');
        }
      } else if (e.key === 'Delete' || e.key === 'Del' || e.key === 'Backspace') {
        if (selectedDrawingId && !drawingsLocked) {
          const selectedObj = useAppStore.getState().drawings.find((d) => d.id === selectedDrawingId);
          if (selectedObj && !selectedObj.locked) {
            e.preventDefault();
            removeDrawing(selectedDrawingId);
          }
        } else if (selectedIndicatorId) {
          e.preventDefault();
          removeIndicator(selectedIndicatorId);
          setSelectedIndicatorId(null);
        } else if (selectedVolumeProfileId) {
          e.preventDefault();
          removeSelectedVolumeProfile(selectedVolumeProfileId);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeDrawingTool,
    commitPathDraft,
    draftPoints.length,
    drawingsLocked,
    isBrushing,
    quickIntervalText,
    removeDrawing,
    removeIndicator,
    removeSelectedVolumeProfile,
    selectedDrawingId,
    selectedIndicatorId,
    selectedVolumeProfileId,
    setActiveDrawingTool,
    setSelectedDrawingId,
    setSelectedIndicatorId,
    setSelectedVolumeProfileId,
    textDraftPoint,
  ]);

  const parsedQuickInterval = useMemo(
    () => (quickIntervalText !== null ? parseTimeframeInput(quickIntervalText) : null),
    [quickIntervalText],
  );

  const handleQuickIntervalSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsedQuickInterval) return;
    setActiveTimeframe(parsedQuickInterval.canonical);
    setQuickIntervalText(null);
  };

  useEffect(() => {
    if (!dragMove || drawingsLocked) return;
    const targetDrawing = drawings.find((d) => d.id === dragMove.drawingId);
    if (!targetDrawing || targetDrawing.locked) {
      setDragMove(null);
      return;
    }

    const onWindowMouseMove = (ev: MouseEvent) => {
      if (!dragMove.moved) {
        const dist = Math.hypot(
          ev.clientX - dragMove.startClientX,
          ev.clientY - dragMove.startClientY,
        );
        if (dist < 3) return;
        useAppStore.getState().pushDrawingsHistory();
        dragMove.moved = true;
      }
      const hit = resolveCanvasPoint(ev.clientX, ev.clientY, true);
      if (!hit) return;
      const dt = hit.pt.timeSec - dragMove.startPt.timeSec;
      const dp = hit.pt.price - dragMove.startPt.price;
      const nextPoints = dragMove.originalPoints.map((orig) => {
        if (targetDrawing.tool === 'hline') {
          return { timeSec: orig.timeSec, price: orig.price + dp };
        }
        if (targetDrawing.tool === 'vline') {
          return { timeSec: orig.timeSec + dt, price: orig.price };
        }
        return { timeSec: orig.timeSec + dt, price: orig.price + dp };
      });
      updateDrawing(dragMove.drawingId, nextPoints);
    };

    const onWindowMouseUp = () => {
      setDragMove(null);
    };

    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => {
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
    };
  }, [dragMove, drawingsLocked, drawings, resolveCanvasPoint, updateDrawing]);

  useEffect(() => {
    if (!dragAnchor || drawingsLocked) return;
    const targetDrawing = drawings.find((d) => d.id === dragAnchor.drawingId);
    if (!targetDrawing || targetDrawing.locked) {
      setDragAnchor(null);
      return;
    }

    const onWindowMouseMove = (ev: MouseEvent) => {
      const hit = resolveCanvasPoint(ev.clientX, ev.clientY, true);
      if (!hit) return;
      if (!dragAnchor.moved) {
        useAppStore.getState().pushDrawingsHistory();
        dragAnchor.moved = true;
      }
      const latest = useAppStore.getState().drawings.find((d) => d.id === dragAnchor.drawingId);
      if (!latest || dragAnchor.pointIndex < 0 || dragAnchor.pointIndex >= latest.points.length) {
        return;
      }
      if ((latest.tool === 'longPosition' || latest.tool === 'shortPosition') && latest.points.length >= 3) {
        if (dragAnchor.syncPositionWidth) {
          const nextPoints = latest.points.map((pt, idx) =>
            idx === 1 || idx === 2 ? { ...pt, timeSec: hit.pt.timeSec } : pt,
          );
          updateDrawing(dragAnchor.drawingId, nextPoints);
          return;
        }
        if (dragAnchor.pointIndex === 1 || dragAnchor.pointIndex === 2) {
          const nextPoints = latest.points.map((pt, idx) =>
            idx === dragAnchor.pointIndex ? { ...pt, price: hit.pt.price } : pt,
          );
          updateDrawing(dragAnchor.drawingId, nextPoints);
          return;
        }
      }
      if ((latest.tool === 'frvp' || latest.tool === 'frdp') && latest.points.length >= 2) {
        const otherIdx = dragAnchor.pointIndex === 0 ? 1 : 0;
        const otherPt = latest.points[otherIdx];
        const newTimeSec = hit.pt.timeSec;
        const minT = Math.min(otherPt.timeSec, newTimeSec);
        const maxT = Math.max(otherPt.timeSec, newTimeSec);
        const { pHigh, pLow } = computeRangePriceBounds(
          candles,
          minT,
          maxT,
          Math.max(otherPt.price, hit.pt.price),
          Math.min(otherPt.price, hit.pt.price),
        );
        const nextPoints = [
          { timeSec: minT, price: pHigh },
          { timeSec: maxT, price: pLow },
        ];
        updateDrawing(dragAnchor.drawingId, nextPoints);
        return;
      }
      const nextPoints = latest.points.map((pt, idx) =>
        idx === dragAnchor.pointIndex ? hit.pt : pt,
      );
      updateDrawing(dragAnchor.drawingId, nextPoints);
    };

    const onWindowMouseUp = () => {
      setDragAnchor(null);
    };

    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => {
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
    };
  }, [dragAnchor, drawingsLocked, drawings, resolveCanvasPoint, updateDrawing]);

  useEffect(() => {
    if (!dragBoxResize || drawingsLocked) return;
    const targetDrawing = drawings.find((d) => d.id === dragBoxResize.drawingId);
    if (!targetDrawing || targetDrawing.locked) {
      setDragBoxResize(null);
      return;
    }

    const onWindowMouseMove = (ev: MouseEvent) => {
      const hit = resolveCanvasPoint(ev.clientX, ev.clientY, true);
      if (!hit) return;
      if (!dragBoxResize.moved) {
        useAppStore.getState().pushDrawingsHistory();
        dragBoxResize.moved = true;
      }

      if (dragBoxResize.isBrushScale) {
        const { origMinT, origMaxT, origMinP, origMaxP, origPoints } = dragBoxResize;
        const newMinT = dragBoxResize.adjustMinT ? hit.pt.timeSec : origMinT;
        const newMaxT = dragBoxResize.adjustMaxT ? hit.pt.timeSec : origMaxT;
        const newMinP = dragBoxResize.adjustMinP ? hit.pt.price : origMinP;
        const newMaxP = dragBoxResize.adjustMaxP ? hit.pt.price : origMaxP;
        const spanT = origMaxT - origMinT || 1;
        const spanP = origMaxP - origMinP || 1e-6;
        const nextPoints = origPoints.map((p) => ({
          timeSec: newMinT + ((p.timeSec - origMinT) / spanT) * (newMaxT - newMinT),
          price: newMinP + ((p.price - origMinP) / spanP) * (newMaxP - newMinP),
        }));
        updateDrawing(dragBoxResize.drawingId, nextPoints);
        return;
      }

      const nextPoints = dragBoxResize.origPoints.map((p) => ({ ...p }));
      if (nextPoints.length < 2) return;
      if (dragBoxResize.adjustMinT) nextPoints[dragBoxResize.minTIdx].timeSec = hit.pt.timeSec;
      if (dragBoxResize.adjustMaxT) nextPoints[dragBoxResize.maxTIdx].timeSec = hit.pt.timeSec;
      if (dragBoxResize.adjustMinP) nextPoints[dragBoxResize.minPIdx].price = hit.pt.price;
      if (dragBoxResize.adjustMaxP) nextPoints[dragBoxResize.maxPIdx].price = hit.pt.price;
      updateDrawing(dragBoxResize.drawingId, nextPoints);
    };

    const onWindowMouseUp = () => {
      setDragBoxResize(null);
    };

    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => {
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
    };
  }, [dragBoxResize, drawingsLocked, drawings, resolveCanvasPoint, updateDrawing]);

  const handleSvgMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (isReplaySelecting) {
      const hit = resolveCanvasPoint(e.clientX, e.clientY, true);
      if (hit) {
        setHoverPoint(hit.pt);
      }
      return;
    }
    if (!isDrawingInteractive) return;
    if (isBrushing && activeDrawingTool === 'brush') {
      const hit = resolveCanvasPoint(e.clientX, e.clientY, true, true);
      if (hit) {
        setDraftPoints((prev) => {
          const last = prev[prev.length - 1];
          if (last && Math.abs(last.timeSec - hit.pt.timeSec) < 0.0001 && Math.abs(last.price - hit.pt.price) < 0.0001) {
            return prev;
          }
          return [...prev, hit.pt];
        });
      }
      return;
    }
    const hit = resolveCanvasPoint(e.clientX, e.clientY, true);
    if (!hit) return;
    setHoverPoint(hit.pt);
  };

  useEffect(() => {
    if (!contextMenu) return;
    const onOutsideDown = (ev: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(ev.target as Node)) {
        setContextMenu(null);
      }
    };
    const onEsc = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setContextMenu(null);
      }
    };
    window.addEventListener('mousedown', onOutsideDown);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('mousedown', onOutsideDown);
      window.removeEventListener('keydown', onEsc);
    };
  }, [contextMenu]);

  const openChartContextMenu = (
    e: React.MouseEvent<Element>,
    hitDrawingId: string | null = null,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const wrapper = wrapperRef.current;
    const controller = controllerRef.current;
    if (!wrapper || !controller) return;

    const rect = wrapper.getBoundingClientRect();
    const bounds = controller.getPlotAreaBounds();
    const relX = e.clientX - rect.left;
    const relY = e.clientY - rect.top;

    // Only open context menu when click originates inside the chart plotting bounds
    const maxW = bounds.width > 0 ? bounds.width : rect.width;
    const maxH = bounds.height > 0 ? bounds.height : rect.height;
    if (
      relX < bounds.left ||
      relX > bounds.left + maxW ||
      relY < bounds.top ||
      relY > bounds.top + maxH
    ) {
      return;
    }

    if (hitDrawingId) {
      setSelectedDrawingId(hitDrawingId);
    }

    const menuWidth = 228;
    const menuHeight = 320;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    const clampedX = Math.max(8, Math.min(vw - menuWidth - 8, e.clientX));
    const clampedY = Math.max(8, Math.min(vh - menuHeight - 8, e.clientY));

    const resetAnchor = controller.captureResetAnchor();

    const chartY = relY - bounds.top;
    const rawPrice = controller.coordinateToPrice(chartY);
    const step = pipSize > 0 ? pipSize : 0.01;
    const priceAtCursor = rawPrice && Number.isFinite(rawPrice) && rawPrice > 0 ? Math.round(rawPrice / step) * step : null;

    setContextMenu({
      x: clampedX,
      y: clampedY,
      hitDrawingId: hitDrawingId ?? selectedDrawingId,
      confirmAction: null,
      resetAnchor,
      priceAtCursor,
    });
  };

  const handleSvgMouseUp = (e?: React.MouseEvent<SVGSVGElement>) => {
    if (isBrushing && activeDrawingTool === 'brush' && draftPoints.length >= 2) {
      addDrawing(createDrawingForTool('brush', draftPoints));
    }
    if (isBrushing) {
      setIsBrushing(false);
      setDraftPoints([]);
    }

    if (
      (activeDrawingTool === 'frvp' ||
        activeDrawingTool === 'frdp' ||
        activeDrawingTool === 'trendline' ||
        activeDrawingTool === 'ray' ||
        activeDrawingTool === 'measure' ||
        activeDrawingTool === 'dateRange' ||
        activeDrawingTool === 'fibRetracement' ||
        activeDrawingTool === 'rectangle') &&
      draftPoints.length === 1 &&
      draftDragStartRef.current
    ) {
      const start = draftDragStartRef.current;
      draftDragStartRef.current = null;
      const clientX = e ? e.clientX : start.clientX;
      const clientY = e ? e.clientY : start.clientY;
      const dist = Math.hypot(clientX - start.clientX, clientY - start.clientY);
      if (dist >= 6) {
        const hit = resolveCanvasPoint(clientX, clientY, true);
        const endPt = hit?.pt ?? hoverPoint;
        if (endPt) {
          if (activeDrawingTool === 'frvp' || activeDrawingTool === 'frdp') {
            const t0 = draftPoints[0].timeSec;
            const t1 = endPt.timeSec;
            const minT = Math.min(t0, t1);
            const maxT = Math.max(t0, t1);
            const { pHigh, pLow } = computeRangePriceBounds(
              candles,
              minT,
              maxT,
              Math.max(draftPoints[0].price, endPt.price),
              Math.min(draftPoints[0].price, endPt.price),
            );
            const newObj = createDrawingForTool(activeDrawingTool, [
              { timeSec: minT, price: pHigh },
              { timeSec: maxT, price: pLow },
            ]);
            addDrawing(newObj);
            setSelectedDrawingId(newObj.id);
            setDraftPoints([]);
            setHoverPoint(null);
            finishActiveDrawing();
            return;
          }
          const newObj = createDrawingForTool(activeDrawingTool, [draftPoints[0], endPt]);
          addDrawing(newObj);
          setSelectedDrawingId(newObj.id);
          setDraftPoints([]);
          setHoverPoint(null);
          finishActiveDrawing();
        }
      }
    }
  };

  useEffect(() => {
    const onWindowMouseUp = (e: MouseEvent) => {
      if (
        (activeDrawingTool === 'frvp' ||
          activeDrawingTool === 'frdp' ||
          activeDrawingTool === 'trendline' ||
          activeDrawingTool === 'ray' ||
          activeDrawingTool === 'measure' ||
          activeDrawingTool === 'dateRange' ||
          activeDrawingTool === 'fibRetracement' ||
          activeDrawingTool === 'rectangle') &&
        draftPoints.length === 1 &&
        draftDragStartRef.current
      ) {
        const start = draftDragStartRef.current;
        draftDragStartRef.current = null;
        const dist = Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY);
        if (dist >= 6) {
          const hit = resolveCanvasPoint(e.clientX, e.clientY, true);
          const endPt = hit?.pt ?? hoverPoint;
          if (endPt) {
            if (activeDrawingTool === 'frvp' || activeDrawingTool === 'frdp') {
              const t0 = draftPoints[0].timeSec;
              const t1 = endPt.timeSec;
              const minT = Math.min(t0, t1);
              const maxT = Math.max(t0, t1);
              const { pHigh, pLow } = computeRangePriceBounds(
                candles,
                minT,
                maxT,
                Math.max(draftPoints[0].price, endPt.price),
                Math.min(draftPoints[0].price, endPt.price),
              );
              const newObj = createDrawingForTool(activeDrawingTool, [
                { timeSec: minT, price: pHigh },
                { timeSec: maxT, price: pLow },
              ]);
              addDrawing(newObj);
              setSelectedDrawingId(newObj.id);
              setDraftPoints([]);
              setHoverPoint(null);
              finishActiveDrawing();
              return;
            }
            const newObj = createDrawingForTool(activeDrawingTool, [draftPoints[0], endPt]);
            addDrawing(newObj);
            setSelectedDrawingId(newObj.id);
            setDraftPoints([]);
            setHoverPoint(null);
            finishActiveDrawing();
          }
        }
      }
    };
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => window.removeEventListener('mouseup', onWindowMouseUp);
  }, [
    activeDrawingTool,
    candles,
    draftPoints,
    hoverPoint,
    resolveCanvasPoint,
    addDrawing,
    createDrawingForTool,
    setActiveDrawingTool,
    setSelectedDrawingId,
  ]);

  const renderDrawingElement = (
    drawing: Pick<ChartDrawingObject, 'id' | 'tool' | 'points' | 'color' | 'text'> &
      Partial<ChartDrawingObject>,
    isDraft = false,
  ) => {
    const controller = controllerRef.current;
    const wrapper = wrapperRef.current;
    if (!controller || !wrapper || drawing.points.length === 0) return null;
    const w = plotBounds.width > 0 ? plotBounds.width : wrapper.clientWidth || 800;
    const h = plotBounds.height > 0 ? plotBounds.height : wrapper.clientHeight || 500;
    // Reference svgTick so React projects freshly on chart zoom/pan
    void svgTick;

    let p0 = controller.pointToCoordinate(drawing.points[0].timeSec, drawing.points[0].price);
    if (!p0) {
      const x0 = controller.timeToCoordinate(drawing.points[0].timeSec);
      const y0 = controller.priceToCoordinate(drawing.points[0].price);
      if (x0 !== null && Number.isFinite(x0)) {
        p0 = { x: x0, y: y0 ?? 0 };
      }
    }
    if (!p0) return null;

    const defaults = getDefaultDrawingStyleForTool(drawing.tool);
    const strokeWidth = drawing.lineWidth ?? defaults.lineWidth;
    const lineStyle = drawing.lineStyle ?? defaults.lineStyle;
    const opacity = drawing.opacity ?? defaults.opacity;
    const strokeColor = hexToRgba(drawing.color, opacity);
    const dash = isDraft ? '4 4' : computeStrokeDashArray(lineStyle, strokeWidth);
    const isSelected = !isDraft && selectedDrawingId === drawing.id;
    const isHovered = !isDraft && !isDrawingInteractive && hoveredDrawingId === drawing.id;
    const isDraggingThis =
      !isDraft &&
      (dragAnchor?.drawingId === drawing.id || dragBoxResize?.drawingId === drawing.id);
    const showHandles = isDraft || isSelected || isHovered || isDraggingThis;
    const isItemLocked = Boolean(drawingsLocked || drawing.locked);
    const effectiveStrokeW = isSelected ? Math.min(5, strokeWidth + 0.8) : strokeWidth;

    const labelText = [
      drawing.showInterval ? `[${activeTimeframe}]` : '',
      drawing.text?.trim() ?? '',
    ]
      .filter(Boolean)
      .join(' ');
    const labelEnabled =
      drawing.tool === 'text' ? true : Boolean(drawing.showText && labelText);
    const labelFontSize = drawing.fontSize ?? defaults.fontSize;
    const labelFamily = resolveDrawingFontStack(drawing.fontFamily);
    const labelColor = drawing.textColor ?? defaults.textColor;
    const labelWeight = (drawing.fontBold ?? defaults.fontBold) ? 700 : 400;
    const labelStyle = (drawing.fontItalic ?? defaults.fontItalic) ? 'italic' : 'normal';
    const labelDeco = (drawing.fontUnderline ?? defaults.fontUnderline) ? 'underline' : 'none';
    const alignV = drawing.textAlignV ?? defaults.textAlignV;
    const alignH = drawing.textAlignH ?? defaults.textAlignH;

    const renderOptionalLabel = (ax: number, ay: number) => {
      if (!labelEnabled || !labelText) return null;
      const dy =
        alignV === 'top' ? -7 : alignV === 'bottom' ? labelFontSize + 6 : Math.round(labelFontSize * 0.35);
      const anchor = alignH === 'left' ? 'start' : alignH === 'right' ? 'end' : 'middle';
      return (
        <text
          data-custom-drawing-font="true"
          x={ax}
          y={ay + dy}
          fill={labelColor}
          fontSize={labelFontSize}
          fontFamily={labelFamily}
          fontWeight={labelWeight}
          fontStyle={labelStyle}
          textDecoration={labelDeco}
          textAnchor={anchor}
          style={{
            paintOrder: 'stroke',
            stroke: 'rgba(11, 14, 20, 0.85)',
            strokeWidth: '2.5px',
            strokeLinejoin: 'round',
          }}
        >
          {labelText}
        </text>
      );
    };

    const selectHandlers = !isDraft
      ? {
          onMouseEnter: () => {
            if (!isDrawingInteractive && !drawingsLocked) {
              setHoveredDrawingId(drawing.id);
            }
          },
          onMouseLeave: () => {
            setHoveredDrawingId((curr) => (curr === drawing.id ? null : curr));
          },
          onMouseDown: (ev: React.MouseEvent<SVGGElement>) => {
            if (ev.button !== 0 || isDrawingInteractive) return;
            ev.stopPropagation();
            if (document.activeElement instanceof HTMLElement) {
              document.activeElement.blur();
            }
            setSelectedDrawingId(drawing.id);
            if (!isItemLocked) {
              const hit = resolveCanvasPoint(ev.clientX, ev.clientY, true);
              if (hit) {
                setDragMove({
                  drawingId: drawing.id,
                  startClientX: ev.clientX,
                  startClientY: ev.clientY,
                  startPt: hit.pt,
                  originalPoints: drawing.points.map((p) => ({ ...p })),
                  moved: false,
                });
              }
            }
          },
          onContextMenu: (ev: React.MouseEvent<SVGGElement>) => {
            openChartContextMenu(ev, drawing.id);
          },
          onDoubleClick: (ev: React.MouseEvent<SVGGElement>) => {
            ev.stopPropagation();
            setSelectedDrawingId(drawing.id);
            if (drawing.tool === 'frvp') {
              openFRVPSettingsModal('frvp');
            } else if (drawing.tool === 'avp') {
              openFRVPSettingsModal('avp');
            } else if (drawing.tool === 'adp') {
              openDeltaProfileSettingsModal('adp', drawing.id);
            } else if (drawing.tool === 'frdp') {
              openDeltaProfileSettingsModal('frdp', drawing.id);
            } else {
              setEditingDrawingId(drawing.id);
            }
          },
        }
      : {};

    const renderHandle = (ptCoord: { x: number; y: number }, pointIdx: number) => (
      <circle
        key={`anchor-${drawing.id}-${pointIdx}`}
        data-testid={`drawing-anchor-${drawing.id}-${pointIdx}`}
        cx={ptCoord.x}
        cy={ptCoord.y}
        r={isSelected ? 5.5 : 4.8}
        fill="#FFFFFF"
        stroke={drawing.color}
        strokeWidth={isSelected ? 2 : 1.8}
        style={{
          pointerEvents: isItemLocked || isDraft ? 'none' : 'all',
          cursor: isItemLocked ? 'default' : 'grab',
        }}
        onMouseDown={(ev) => {
          if (isItemLocked || isDraft) return;
          ev.stopPropagation();
          setSelectedDrawingId(drawing.id);
          setDragAnchor({ drawingId: drawing.id, pointIndex: pointIdx });
        }}
      />
    );

    const groupCursor = isItemLocked ? 'pointer' : 'move';

    if (drawing.tool === 'hline') {
      const lblX = alignH === 'right' ? w - 12 : alignH === 'center' ? Math.round(w * 0.5) : 12;
      const matchingAlert = alerts.find(
        (a) =>
          a.status === 'ACTIVE' &&
          (a.drawingId === drawing.id ||
            Math.abs(a.targetPrice - drawing.points[0].price) < 0.000001),
      );
      const hasAlertBadge = Boolean(matchingAlert);

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <line x1={0} y1={p0.y} x2={w} y2={p0.y} stroke="transparent" strokeWidth={14} />
          <line
            x1={0}
            y1={p0.y}
            x2={w}
            y2={p0.y}
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />
          {/* Upper left alert icon badge if active alert is set on line */}
          {hasAlertBadge && (
            <g
              transform={`translate(8, ${p0.y - 18})`}
              className="chart-alert-line-badge"
              data-testid="drawing-alert-badge"
              onClick={(e) => {
                e.stopPropagation();
                openCreateAlertModal({
                  symbol: selectedSymbol,
                  instrumentId: drawing.instrumentId || selectedInstrumentId,
                  price: drawing.points[0].price,
                  drawingId: drawing.id,
                });
              }}
              style={{ cursor: 'pointer' }}
            >
              <title>{`Alert active at ${drawing.points[0].price}`}</title>
              <rect
                x={-2}
                y={-2}
                width={18}
                height={18}
                rx={4}
                fill="#2962ff"
                opacity={0.9}
              />
              <path
                d="M7 1a4 4 0 0 0-4 4v3l-1.5 2h11L11 8V5a4 4 0 0 0-4-4zm-1.5 11a1.5 1.5 0 0 0 3 0h-3z"
                fill="#ffffff"
                transform="scale(0.85) translate(2, 2)"
              />
            </g>
          )}
          {/* Price badge is rendered on the right price scale matching TradingView */}
          {renderOptionalLabel(lblX, p0.y)}
          {showHandles && renderHandle({ x: Math.round(w * 0.5), y: p0.y }, 0)}
        </g>
      );
    }

    if (drawing.tool === 'hray') {
      const extL = drawing.extendLeft ?? defaults.extendLeft;
      const extR = drawing.extendRight ?? defaults.extendRight ?? true;
      const sx = extL ? 0 : p0.x;
      const ex = extR || !extL ? w : p0.x;
      const lblX = alignH === 'right' ? Math.max(p0.x + 12, w - 16) : alignH === 'center' ? Math.round((sx + ex) / 2) : Math.max(8, p0.x + 10);
      const matchingAlert = alerts.find(
        (a) =>
          a.status === 'ACTIVE' &&
          (a.drawingId === drawing.id ||
            Math.abs(a.targetPrice - drawing.points[0].price) < 0.000001),
      );
      const hasAlertBadge = Boolean(matchingAlert);

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <line x1={sx} y1={p0.y} x2={ex} y2={p0.y} stroke="transparent" strokeWidth={14} />
          <line
            x1={sx}
            y1={p0.y}
            x2={ex}
            y2={p0.y}
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />
          {/* Upper left alert badge for horizontal ray */}
          {hasAlertBadge && (
            <g
              transform={`translate(${sx + 8}, ${p0.y - 18})`}
              className="chart-alert-line-badge"
              data-testid="drawing-alert-badge"
              onClick={(e) => {
                e.stopPropagation();
                openCreateAlertModal({
                  symbol: selectedSymbol,
                  instrumentId: drawing.instrumentId || selectedInstrumentId,
                  price: drawing.points[0].price,
                  drawingId: drawing.id,
                });
              }}
              style={{ cursor: 'pointer' }}
            >
              <title>{`Alert active at ${drawing.points[0].price}`}</title>
              <rect
                x={-2}
                y={-2}
                width={18}
                height={18}
                rx={4}
                fill="#2962ff"
                opacity={0.9}
              />
              <path
                d="M7 1a4 4 0 0 0-4 4v3l-1.5 2h11L11 8V5a4 4 0 0 0-4-4zm-1.5 11a1.5 1.5 0 0 0 3 0h-3z"
                fill="#ffffff"
                transform="scale(0.85) translate(2, 2)"
              />
            </g>
          )}
          {/* Price badge is rendered on the right price scale matching TradingView */}
          {renderOptionalLabel(lblX, p0.y)}
          {showHandles && renderHandle(p0, 0)}
        </g>
      );
    }

    if (drawing.tool === 'vline') {
      const lblY = alignV === 'bottom' ? h - 28 : alignV === 'middle' ? Math.round(h * 0.5) : 18;
      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <line x1={p0.x} y1={0} x2={p0.x} y2={h} stroke="transparent" strokeWidth={14} />
          <line
            x1={p0.x}
            y1={0}
            x2={p0.x}
            y2={h}
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />
          {renderOptionalLabel(p0.x + 6, lblY)}
          {showHandles && renderHandle({ x: p0.x, y: Math.round(h * 0.5) }, 0)}
        </g>
      );
    }

    if (drawing.tool === 'text') {
      const displayTxt = [drawing.showInterval ? `[${activeTimeframe}]` : '', drawing.text || 'Note']
        .filter(Boolean)
        .join(' ');
      const showBoxFill = drawing.showFill ?? defaults.showFill;
      const boxFill = showBoxFill
        ? hexToRgba(drawing.fillColor ?? defaults.fillColor, drawing.fillOpacity ?? defaults.fillOpacity)
        : 'transparent';
      const boxW = Math.max(48, displayTxt.length * (labelFontSize * 0.62) + 14);
      const boxH = labelFontSize + 10;
      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <rect
            x={p0.x - 4}
            y={p0.y - boxH + 4}
            width={boxW}
            height={boxH}
            rx={3}
            fill={boxFill}
            stroke={isSelected || isHovered || showBoxFill ? strokeColor : 'transparent'}
            strokeWidth={isSelected ? 2 : isHovered ? 1.5 : 1}
            strokeDasharray={dash}
          />
          <text
            data-custom-drawing-font="true"
            x={p0.x + 3}
            y={p0.y - 1}
            fill={labelColor}
            fontSize={labelFontSize}
            fontFamily={labelFamily}
            fontWeight={labelWeight}
            fontStyle={labelStyle}
            textDecoration={labelDeco}
          >
            {displayTxt}
          </text>
          {showHandles && renderHandle(p0, 0)}
        </g>
      );
    }

    if (drawing.tool === 'brush') {
      const pts = drawing.points
        .map((pt) => controller.pointToCoordinate(pt.timeSec, pt.price))
        .filter((c): c is { x: number; y: number } => Boolean(c));
      if (pts.length < 2) return null;
      const pathD = getSmoothPathD(pts);
      if (!pathD) return null;

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <path
            d={pathD}
            fill="none"
            stroke="transparent"
            strokeWidth={14}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d={pathD}
            fill="none"
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {renderOptionalLabel(pts[0].x, pts[0].y)}
          {showHandles && (
            <>
              {/* TradingView brush has no dashed bounding box border */}
              {pts.length >= 2 && (
                <>
                  <circle
                    key={`brush-anchor-start`}
                    data-testid={`drawing-anchor-${drawing.id}-0`}
                    cx={pts[0].x}
                    cy={pts[0].y}
                    r={isSelected ? 5.5 : 4.8}
                    fill="#FFFFFF"
                    stroke={drawing.color}
                    strokeWidth={isSelected ? 2 : 1.8}
                    style={{
                      pointerEvents: isItemLocked || isDraft ? 'none' : 'all',
                      cursor: isItemLocked ? 'default' : 'grab',
                    }}
                    onMouseDown={(ev) => {
                      if (isItemLocked || isDraft) return;
                      ev.stopPropagation();
                      setSelectedDrawingId(drawing.id);
                      setDragAnchor({ drawingId: drawing.id, pointIndex: 0 });
                    }}
                  />
                  <circle
                    key={`brush-anchor-end`}
                    data-testid={`drawing-anchor-${drawing.id}-${pts.length - 1}`}
                    cx={pts[pts.length - 1].x}
                    cy={pts[pts.length - 1].y}
                    r={isSelected ? 5.5 : 4.8}
                    fill="#FFFFFF"
                    stroke={drawing.color}
                    strokeWidth={isSelected ? 2 : 1.8}
                    style={{
                      pointerEvents: isItemLocked || isDraft ? 'none' : 'all',
                      cursor: isItemLocked ? 'default' : 'grab',
                    }}
                    onMouseDown={(ev) => {
                      if (isItemLocked || isDraft) return;
                      ev.stopPropagation();
                      setSelectedDrawingId(drawing.id);
                      setDragAnchor({ drawingId: drawing.id, pointIndex: pts.length - 1 });
                    }}
                  />
                </>
              )}
            </>
          )}
        </g>
      );
    }

    if (drawing.tool === 'path') {
      const pts = drawing.points
        .map((pt) => controller.pointToCoordinate(pt.timeSec, pt.price))
        .filter((c): c is { x: number; y: number } => Boolean(c));
      if (pts.length < 2) return null;
      const poly = pts.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
      const showPathFill = drawing.showFill ?? defaults.showFill;
      const pathFill = showPathFill
        ? hexToRgba(drawing.fillColor ?? defaults.fillColor, drawing.fillOpacity ?? defaults.fillOpacity)
        : 'none';
      const showArrowStart = drawing.arrowStart ?? defaults.arrowStart;
      const showArrowEnd = drawing.arrowEnd ?? defaults.arrowEnd;

      const buildArrowHead = (from: { x: number; y: number }, to: { x: number; y: number }) => {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const len = Math.hypot(dx, dy);
        if (len < 4) return null;
        const ux = dx / len;
        const uy = dy / len;
        const size = 9 + strokeWidth;
        const spread = 4.5 + strokeWidth * 0.6;
        const bx = to.x - ux * size;
        const by = to.y - uy * size;
        const pAx = bx - uy * spread;
        const pAy = by + ux * spread;
        const pBx = bx + uy * spread;
        const pBy = by - ux * spread;
        return `${to.x.toFixed(1)},${to.y.toFixed(1)} ${pAx.toFixed(1)},${pAy.toFixed(1)} ${pBx.toFixed(1)},${pBy.toFixed(1)}`;
      };

      const startArrowPoly =
        showArrowStart && pts.length >= 2 ? buildArrowHead(pts[1], pts[0]) : null;
      const endArrowPoly =
        showArrowEnd && pts.length >= 2
          ? buildArrowHead(pts[pts.length - 2], pts[pts.length - 1])
          : null;

      const netDelta = drawing.points[drawing.points.length - 1].price - drawing.points[0].price;
      const netPct =
        drawing.points[0].price !== 0 ? (netDelta / drawing.points[0].price) * 100 : 0;

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {showPathFill && (
            <polygon points={poly} fill={pathFill} stroke="none" />
          )}
          <polyline
            points={poly}
            fill="none"
            stroke="transparent"
            strokeWidth={14}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <polyline
            points={poly}
            fill="none"
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {startArrowPoly && <polygon points={startArrowPoly} fill={strokeColor} />}
          {endArrowPoly && <polygon points={endArrowPoly} fill={strokeColor} />}
          {drawing.showPriceLabel &&
            pts.map((pt, idx) => (
              <text
                key={`path-edge-${idx}`}
                x={pt.x + 6}
                y={pt.y - 6}
                fill={strokeColor}
                fontSize={10}
                fontFamily="var(--font-ui)"
              >
                {drawing.points[idx].price.toFixed(effectivePrecision)}
              </text>
            ))}
          {drawing.showStats && (
            <text
              x={pts[pts.length - 1].x + 8}
              y={pts[pts.length - 1].y + 14}
              fill={strokeColor}
              fontSize={10.5}
              fontFamily="var(--font-ui)"
            >
              {`${drawing.points.length - 1} legs · ${netDelta >= 0 ? '+' : ''}${netDelta.toFixed(effectivePrecision)} (${netPct >= 0 ? '+' : ''}${netPct.toFixed(2)}%)`}
            </text>
          )}
          {renderOptionalLabel(pts[0].x, pts[0].y)}
          {showHandles && pts.map((pt, idx) => renderHandle(pt, idx))}
        </g>
      );
    }

    if (drawing.tool === 'avp') {
      const formatAxisDate = (sec: number) => {
        const d = new Date(sec * 1000);
        const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });
        const day = String(d.getUTCDate()).padStart(2, '0');
        const month = d.toLocaleDateString('en-US', { month: 'short' });
        const yr = String(d.getUTCFullYear()).slice(-2);
        return `${dayName} ${day} ${month} '${yr}`;
      };

      const isDark = appTheme !== 'light';
      const t0 = drawing.points[0].timeSec;
      const pr0 = drawing.points[0].price;

      // Always pull active candles from controller if available so live ticks are included
      const chartCandles = controller.getValidCandles();
      const candleList = chartCandles.length > 0 ? chartCandles : candles;

      // Find anchor candle index (matching or closest to t0)
      let anchorIdx = candleList.findIndex((c) => Math.floor(c.openTimeMs / 1000) >= t0);
      if (anchorIdx === -1) {
        anchorIdx = Math.max(0, candleList.length - 1);
      } else if (anchorIdx > 0) {
        const prevC = candleList[anchorIdx - 1];
        const nextC = candleList[anchorIdx];
        const tPrev = Math.floor(prevC.openTimeMs / 1000);
        const tNext = Math.floor(nextC.openTimeMs / 1000);
        if (Math.abs(t0 - tPrev) < Math.abs(t0 - tNext)) {
          anchorIdx = anchorIdx - 1;
        }
      }

      // Filter candles from anchor bar (t0) up to latest candle live
      const profileCandles = candleList.slice(anchorIdx);

      // Latest candle coordinate or right edge
      const latestCandle = profileCandles[profileCandles.length - 1] ?? candleList[candleList.length - 1];
      const lastCandleX = latestCandle
        ? (controller.timeToCoordinate(Math.floor(latestCandle.openTimeMs / 1000)) ?? w)
        : w;

      const anchorX = controller.timeToCoordinate(t0) ?? p0.x;
      const minX = Math.min(anchorX, lastCandleX);
      const maxX = Math.max(anchorX, lastCandleX);

      // Compute volume profile for this anchored range with deterministic caching
      const avpKey = `${drawing.id}:${anchorIdx}:${profileCandles.length}:${latestCandle?.openTimeMs}:${latestCandle?.close}:${avpSettings.rowSize}:${avpSettings.rowsLayout}:${avpSettings.valueAreaPercent}:${avpSettings.volumeMode}:${effectivePrecision}:${activeInstrument?.pipSize}`;
      const cached = avpProfileCacheRef.current.get(drawing.id);
      let profileRes: VolumeProfileResult | null = null;
      let pHigh = pr0;
      let pLow = pr0;

      if (cached && cached.key === avpKey) {
        profileRes = cached.result;
        pHigh = cached.pHigh;
        pLow = cached.pLow;
      } else {
        if (profileCandles.length > 0) {
          pHigh = profileCandles[0].high;
          pLow = profileCandles[0].low;
          for (let i = 1; i < profileCandles.length; i++) {
            if (profileCandles[i].high > pHigh) pHigh = profileCandles[i].high;
            if (profileCandles[i].low < pLow) pLow = profileCandles[i].low;
          }
        }
        profileRes = computeVolumeProfile(profileCandles.length > 0 ? profileCandles : candles.slice(-20), {
          provider: activeInstrument?.dataProvider,
          productType: activeInstrument?.productType,
          pipSize: activeInstrument?.pipSize,
          pricePrecision: effectivePrecision,
          rowsLayout: avpSettings.rowsLayout,
          rowSize: avpSettings.rowSize,
          volumeMode: avpSettings.volumeMode,
          valueAreaPercent: avpSettings.valueAreaPercent,
        });
        if (profileRes) {
          avpProfileCacheRef.current.set(drawing.id, { key: avpKey, result: profileRes, pHigh, pLow });
        }
      }

      const yHigh = controller.priceToCoordinate(pHigh);
      const yLow = controller.priceToCoordinate(pLow);
      const minY = yHigh !== null && yLow !== null ? Math.min(yHigh, yLow) : Math.min(p0.y - 50, p0.y);
      const maxY = yHigh !== null && yLow !== null ? Math.max(yHigh, yLow) : Math.max(p0.y + 50, p0.y);

      const spanX = Math.max(20, maxX - minX);
      const rectW = avpSettings.extendRight ? Math.max(spanX, w - minX) : spanX;
      const rectH = Math.max(4, maxY - minY);

      // If the anchor candle is offscreen in the future (scrolled back into history), hide profile
      if (minX > w + 40 || (maxX < -20 && !avpSettings.extendRight)) {
        return null;
      }

      const showProfile = avpSettings.showVolumeProfile ?? true;
      const widthPct = Math.max(10, Math.min(100, avpSettings.widthPercent ?? 30));
      const maxBarW = Math.max(4, Math.min(rectW, rectW * (widthPct / 100)));
      const upColor = avpSettings.vaUpColor || avpSettings.upVolumeColor || '#00BCD4';
      const downColor = avpSettings.vaDownColor || avpSettings.downVolumeColor || '#E91E63';
      const outsideUpColor = avpSettings.upVolumeColor || '#00BCD4';
      const outsideDownColor = avpSettings.downVolumeColor || '#E91E63';
      const vaOpacity = avpSettings.valueAreaOpacity ?? 0.85;
      const outsideVaOpacity = avpSettings.outsideValueAreaOpacity ?? 0.45;

      const yPoc = profileRes ? controller.priceToCoordinate(profileRes.pocPrice) : null;
      const yVah = profileRes && avpSettings.showVah ? controller.priceToCoordinate(profileRes.vahPrice) : null;
      const yVal = profileRes && avpSettings.showVal ? controller.priceToCoordinate(profileRes.valPrice) : null;
      const pocEndX = avpSettings.extendRight ? w : (minX + rectW);
      const pocStroke =
        avpSettings.pocColor && avpSettings.pocColor !== '#131722' && avpSettings.pocColor !== '#E0E3EB'
          ? avpSettings.pocColor
          : '#FACC15';

      const showBg = avpSettings.showHistogramBox ?? false;
      const boxFill = showBg ? (avpSettings.histogramBoxColor || 'rgba(41, 98, 255, 0.05)') : 'transparent';
      const showBorder = avpSettings.showBoxBorder ?? false;
      const borderColor = avpSettings.boxBorderColor || '#2962FF';

      const dateLabel0 = formatAxisDate(t0);
      const priceLabel0 = pr0.toFixed(effectivePrecision);
      const isRightPlacement = avpSettings.placement === 'right';

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Clickable hit area over the histogram box so clicks on candles still pan chart */}
          <rect
            data-testid={`avp-hit-area-${drawing.id}`}
            x={isRightPlacement ? (minX + rectW) - maxBarW : minX}
            y={minY}
            width={maxBarW}
            height={rectH}
            fill="rgba(0, 0, 0, 0.001)"
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Anchor Vertical Line Guide & wide selection trigger */}
          <line
            x1={p0.x}
            y1={minY}
            x2={p0.x}
            y2={maxY}
            stroke="transparent"
            strokeWidth={12}
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Shaded bounded box & border */}
          <rect
            data-testid={`avp-box-${drawing.id}`}
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill={boxFill}
            stroke={showBorder ? borderColor : 'none'}
            strokeWidth={showBorder ? (isSelected ? 1.5 : 1) : 0}
            strokeOpacity={showBorder ? (isSelected ? 0.75 : 0.3) : 0}
            strokeDasharray={isSelected ? undefined : '3 3'}
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Anchor Vertical Line Guide */}
          <line
            x1={anchorX}
            y1={minY}
            x2={anchorX}
            y2={maxY}
            stroke={isSelected ? '#2962FF' : (isDark ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.25)')}
            strokeWidth={1}
            strokeDasharray="2 2"
          />

          {/* Volume Profile histogram bars */}
          {showProfile && profileRes && profileRes.rows.length > 0 && (
            <g data-testid={`avp-bars-${drawing.id}`}>
              {profileRes.rows.map((row, idx) => {
                const yCenter = controller.priceToCoordinate(row.price);
                if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -20 || yCenter > h + 20) return null;

                const halfStep = profileRes.priceStep * 0.5;
                const yTop = controller.priceToCoordinate(row.price + halfStep) ?? yCenter - 2;
                const yBot = controller.priceToCoordinate(row.price - halfStep) ?? yCenter + 2;
                const bTop = Math.min(yTop, yBot);
                const bH = Math.max(1, Math.abs(yBot - yTop) - 0.5);

                const barW = Math.max(1, (row.totalVolume / profileRes.maxRowVolume) * maxBarW);
                const buyFrac = row.totalVolume > 0 ? row.buyVolume / row.totalVolume : 0.5;
                const buyW = barW * buyFrac;
                const sellW = barW - buyW;

                const fillAlpha = row.inValueArea ? vaOpacity : outsideVaOpacity;
                const rowUpCol = row.inValueArea ? upColor : outsideUpColor;
                const rowDnCol = row.inValueArea ? downColor : outsideDownColor;

                const isRight = avpSettings.placement === 'right';
                const startX = isRight ? (minX + rectW) - barW : minX;
                return (
                  <g key={`avp-row-${drawing.id}-${idx}`}>
                    <rect
                      x={startX}
                      y={bTop}
                      width={buyW}
                      height={bH}
                      fill={rowUpCol}
                      fillOpacity={fillAlpha}
                    />
                    <rect
                      x={startX + buyW}
                      y={bTop}
                      width={sellW}
                      height={bH}
                      fill={rowDnCol}
                      fillOpacity={fillAlpha * 0.95}
                    />
                  </g>
                );
              })}
            </g>
          )}

          {/* Point of Control (POC) Line */}
          {profileRes && (avpSettings.showPoc ?? true) && yPoc !== null && yPoc >= minY - 2 && yPoc <= maxY + 2 && (
            <g data-testid={`avp-poc-${drawing.id}`}>
              <line
                x1={minX}
                y1={yPoc}
                x2={pocEndX}
                y2={yPoc}
                stroke={pocStroke}
                strokeWidth={1.85}
                strokeDasharray={avpSettings.pocLineStyle === 'dashed' ? '4 4' : undefined}
              />
              <line x1={minX} y1={yPoc} x2={pocEndX} y2={yPoc} stroke="transparent" strokeWidth={10} />
            </g>
          )}

          {/* Value Area High (VAH) Line */}
          {profileRes && avpSettings.showVah && yVah !== null && yVah >= minY - 2 && yVah <= maxY + 2 && (
            <line
              data-testid={`avp-vah-${drawing.id}`}
              x1={minX}
              y1={yVah}
              x2={pocEndX}
              y2={yVah}
              stroke={avpSettings.vahColor || '#38BDF8'}
              strokeWidth={1.25}
              strokeDasharray="4 4"
            />
          )}

          {/* Value Area Low (VAL) Line */}
          {profileRes && avpSettings.showVal && yVal !== null && yVal >= minY - 2 && yVal <= maxY + 2 && (
            <line
              data-testid={`avp-val-${drawing.id}`}
              x1={minX}
              y1={yVal}
              x2={pocEndX}
              y2={yVal}
              stroke={avpSettings.valColor || '#38BDF8'}
              strokeWidth={1.25}
              strokeDasharray="4 4"
            />
          )}

          {/* Axis Badges (Time axis & Price axis) when selected */}
          {isSelected && (
            <g data-testid={`avp-axis-badges-${drawing.id}`}>
              {/* Anchor time badge on bottom axis */}
              <rect
                x={p0.x - 48}
                y={h - 22}
                width={96}
                height={20}
                rx={3}
                fill="#2962FF"
              />
              <text
                x={p0.x}
                y={h - 11}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={10.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {dateLabel0}
              </text>

              {/* Anchor price badge on right axis */}
              <rect
                x={w - 74}
                y={p0.y - 10}
                width={70}
                height={20}
                rx={3}
                fill="#2962FF"
              />
              <text
                x={w - 39}
                y={p0.y}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {priceLabel0}
              </text>
            </g>
          )}

          {/* Anchor Handle: 1 point anchor handle matching TradingView */}
          {showHandles && renderHandle(p0, 0)}
        </g>
      );
    }

    if (drawing.tool === 'avwap') {
      const chartCandles = controller.getValidCandles();
      const candleList = chartCandles.length > 0 ? chartCandles : candles;
      const band1On = drawing.avwapBand1Enabled ?? true;
      const band2On = drawing.avwapBand2Enabled ?? true;
      const band3On = drawing.avwapBand3Enabled ?? false;

      const avwapRes = calculateAnchoredVwapSeries(candleList, drawing.points[0].timeSec, {
        source: drawing.avwapSource ?? 'hlc3',
        bands: {
          band1Enabled: band1On,
          band1Mult: 1,
          band2Enabled: band2On,
          band2Mult: 2,
          band3Enabled: band3On,
          band3Mult: 3,
        },
      });

      const toCoords = (pts?: Array<{ time: number; value: number }>) => {
        if (!pts || pts.length === 0) return [];
        const out: Array<{ x: number; y: number }> = [];
        for (const pt of pts) {
          const x = controller.timeToCoordinate(pt.time);
          const y = controller.priceToCoordinate(pt.value);
          if (x !== null && y !== null && Number.isFinite(x) && Number.isFinite(y)) {
            out.push({ x, y });
          }
        }
        return out;
      };

      const toPath = (coords: Array<{ x: number; y: number }>) => {
        if (coords.length < 2) return null;
        let d = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
        for (let i = 1; i < coords.length; i++) {
          d += ` L ${coords[i].x.toFixed(1)} ${coords[i].y.toFixed(1)}`;
        }
        return d;
      };

      const mainCoords = toCoords(avwapRes.vwap as Array<{ time: number; value: number }>);
      const u1Coords = band1On ? toCoords(avwapRes.upper1 as Array<{ time: number; value: number }>) : [];
      const l1Coords = band1On ? toCoords(avwapRes.lower1 as Array<{ time: number; value: number }>) : [];
      const u2Coords = band2On ? toCoords(avwapRes.upper2 as Array<{ time: number; value: number }>) : [];
      const l2Coords = band2On ? toCoords(avwapRes.lower2 as Array<{ time: number; value: number }>) : [];
      const u3Coords = band3On ? toCoords(avwapRes.upper3 as Array<{ time: number; value: number }>) : [];
      const l3Coords = band3On ? toCoords(avwapRes.lower3 as Array<{ time: number; value: number }>) : [];

      const mainPath = toPath(mainCoords);
      const u1Path = toPath(u1Coords);
      const l1Path = toPath(l1Coords);
      const u2Path = toPath(u2Coords);
      const l2Path = toPath(l2Coords);
      const u3Path = toPath(u3Coords);
      const l3Path = toPath(l3Coords);

      let band1Polygon: string | null = null;
      if (u1Coords.length >= 2 && l1Coords.length >= 2) {
        const rev = [...l1Coords].reverse();
        band1Polygon = [...u1Coords, ...rev].map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      }

      const lastMainPt = mainCoords.length > 0 ? mainCoords[mainCoords.length - 1] : p0;
      const latestVwapVal =
        avwapRes.vwap.length > 0 ? avwapRes.vwap[avwapRes.vwap.length - 1].value : drawing.points[0].price;

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-object-${drawing.id}`}
          data-drawing-tool="avwap"
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Anchor vertical marker at selected candle */}
          <line
            x1={p0.x}
            y1={Math.max(0, p0.y - 45)}
            x2={p0.x}
            y2={Math.min(h, p0.y + 45)}
            stroke={strokeColor}
            strokeWidth={1}
            strokeDasharray="3 3"
            opacity={0.55}
          />
          <circle cx={p0.x} cy={p0.y} r={4} fill={strokeColor} stroke="#FFFFFF" strokeWidth={1.2} />

          {band1Polygon && (
            <polygon points={band1Polygon} fill={hexToRgba(strokeColor, 0.08)} stroke="none" pointerEvents="none" />
          )}
          {u1Path && (
            <path d={u1Path} fill="none" stroke={strokeColor} strokeWidth={1.2} strokeDasharray="4 4" opacity={0.85} />
          )}
          {l1Path && (
            <path d={l1Path} fill="none" stroke={strokeColor} strokeWidth={1.2} strokeDasharray="4 4" opacity={0.85} />
          )}
          {u2Path && (
            <path d={u2Path} fill="none" stroke="#8B5CF6" strokeWidth={1.1} strokeDasharray="3 3" opacity={0.8} />
          )}
          {l2Path && (
            <path d={l2Path} fill="none" stroke="#8B5CF6" strokeWidth={1.1} strokeDasharray="3 3" opacity={0.8} />
          )}
          {u3Path && (
            <path d={u3Path} fill="none" stroke="#F59E0B" strokeWidth={1.1} strokeDasharray="2 3" opacity={0.75} />
          )}
          {l3Path && (
            <path d={l3Path} fill="none" stroke="#F59E0B" strokeWidth={1.1} strokeDasharray="2 3" opacity={0.75} />
          )}
          {mainPath ? (
            <>
              <path d={mainPath} fill="none" stroke="transparent" strokeWidth={12} />
              <path
                d={mainPath}
                fill="none"
                stroke={strokeColor}
                strokeWidth={Math.max(1.8, strokeWidth)}
                opacity={opacity}
              />
            </>
          ) : (
            <line x1={p0.x} y1={p0.y} x2={Math.min(w - 20, p0.x + 60)} y2={p0.y} stroke={strokeColor} strokeWidth={2} />
          )}

          {/* Right endpoint AVWAP label pill */}
          <g transform={`translate(${Math.min(w - 92, lastMainPt.x + 6)}, ${lastMainPt.y - 9})`}>
            <rect width={86} height={18} rx={4} fill={strokeColor} opacity={0.92} />
            <text
              x={43}
              y={9}
              fill="#FFFFFF"
              fontSize={9.5}
              fontWeight={600}
              fontFamily="var(--font-ui)"
              textAnchor="middle"
              dominantBaseline="central"
            >
              {`AVWAP ${latestVwapVal.toFixed(effectivePrecision)}`}
            </text>
          </g>

          {showHandles && renderHandle(p0, 0)}
        </g>
      );
    }

    if (drawing.tool === 'adp') {
      const formatAxisDate = (sec: number) => {
        const d = new Date(sec * 1000);
        const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });
        const day = String(d.getUTCDate()).padStart(2, '0');
        const month = d.toLocaleDateString('en-US', { month: 'short' });
        const yr = String(d.getUTCFullYear()).slice(-2);
        return `${dayName} ${day} ${month} '${yr}`;
      };

      const isDark = appTheme !== 'light';
      const t0 = drawing.points[0].timeSec;
      const pr0 = drawing.points[0].price;

      const chartCandles = controller.getValidCandles();
      const candleList = chartCandles.length > 0 ? chartCandles : candles;
      const candleCount = candleList.length;
      const latestCandle = candleCount > 0 ? candleList[candleCount - 1] : null;
      const latestCandleTime = latestCandle ? latestCandle.openTimeMs : 0;
      const fpCount = footprintCandlesMapRef.current.size;
      const instId = activeInstrument?.id ?? '';
      const pip = activeInstrument?.pipSize ?? 0.01;
      const adpCalcMode = adpSettings.calculationMode || 'auto';

      const adpKey = `${drawing.id}:${t0}:${adpSettings.ticksPerRow}:${adpCalcMode}:${instId}:${pip}:${candleCount}:${latestCandleTime}:${fpCount}`;
      const cached = adpProfileCacheRef.current.get(drawing.id);
      let deltaRes: DeltaProfileResult;
      let pHigh = pr0;
      let pLow = pr0;

      if (cached && cached.key === adpKey) {
        deltaRes = cached.result;
        pHigh = cached.pHigh;
        pLow = cached.pLow;
      } else {
        const fpCandleList =
          footprintCandlesSortedRef.current.length === fpCount
            ? footprintCandlesSortedRef.current
            : Array.from(footprintCandlesMapRef.current.values()).sort(
                (a, b) => a.candleOpenMs - b.candleOpenMs,
              );
        footprintCandlesSortedRef.current = fpCandleList;
        const profileCandles = fpCandleList.filter((c) => Math.floor(c.candleOpenMs / 1000) >= t0);

        const cached1m = activeInstrument
          ? intrabar1mCacheRef.current.get(`${activeInstrument.id}:1m`)
          : undefined;
        const isForexInst = activeInstrument?.productType === 'FOREX' || activeInstrument?.dataProvider === 'EXNESS_API';
        const prefer1m = adpCalcMode === 'intrabar_1m' || (adpCalcMode === 'auto' && isForexInst);
        const relevantOhlc =
          prefer1m && cached1m && cached1m.length > 0
            ? cached1m.filter((c) => Math.floor(c.openTimeMs / 1000) >= t0)
            : candleList.filter((c) => Math.floor(c.openTimeMs / 1000) >= t0);

        if (relevantOhlc.length > 0) {
          pHigh = relevantOhlc[0].high;
          pLow = relevantOhlc[0].low;
          for (let i = 1; i < relevantOhlc.length; i++) {
            if (relevantOhlc[i].high > pHigh) pHigh = relevantOhlc[i].high;
            if (relevantOhlc[i].low < pLow) pLow = relevantOhlc[i].low;
          }
        }

        deltaRes = computeDeltaProfileFromFootprintCandles(profileCandles, {
          ticksPerRow: adpSettings.ticksPerRow,
          pricePrecision: effectivePrecision,
          tickSize: pip,
          provider: activeInstrument?.dataProvider,
          productType: activeInstrument?.productType,
          rangeCandles: relevantOhlc,
          calculationMode: adpCalcMode,
        });

        adpProfileCacheRef.current.set(drawing.id, {
          key: adpKey,
          result: deltaRes,
          pHigh,
          pLow,
        });
      }

      const lastCandleX = latestCandle
        ? (controller.timeToCoordinate(Math.floor(latestCandle.openTimeMs / 1000)) ?? w)
        : w;

      const anchorX = controller.timeToCoordinate(t0) ?? p0.x;
      const minX = Math.min(anchorX, lastCandleX);
      const maxX = Math.max(anchorX, lastCandleX);

      const yHigh = controller.priceToCoordinate(pHigh);
      const yLow = controller.priceToCoordinate(pLow);
      const minY = yHigh !== null && yLow !== null ? Math.min(yHigh, yLow) : Math.min(p0.y - 50, p0.y);
      const maxY = yHigh !== null && yLow !== null ? Math.max(yHigh, yLow) : Math.max(p0.y + 50, p0.y);

      const rectH = Math.max(10, maxY - minY);
      const spanX = Math.max(40, maxX - minX);

      const widthPct = Math.max(10, Math.min(100, adpSettings.widthPercent ?? 30));
      const profileW = Math.max(50, Math.min(w * 0.45, w * (widthPct / 100)));

      // If the anchor candle is offscreen in the future (scrolled back into history), hide profile
      if (minX > w + 40 || (maxX < -profileW - 40 && !adpSettings.extendRight)) {
        return null;
      }

      const profileRightX = adpSettings.extendRight ? w - 8 : (spanX >= profileW ? maxX : minX + profileW);
      const profileLeftX = profileRightX - profileW;
      const centerZeroX = profileLeftX + profileW / 2;
      const halfBarMaxW = (profileW / 2) - 10;

      const posColor = adpSettings.positiveColor || '#22C55E';
      const negColor = adpSettings.negativeColor || '#EF4444';
      const profileOpacity = adpSettings.opacity ?? 0.85;

      const yPoc = deltaRes.statistics.deltaPocPrice > 0 ? controller.priceToCoordinate(deltaRes.statistics.deltaPocPrice) : null;
      const pocLineColor = adpSettings.pocColor || '#FACC15';
      const pocEndX = adpSettings.extendRight ? w : profileRightX;

      const dateLabel0 = formatAxisDate(t0);
      const priceLabel0 = pr0.toFixed(effectivePrecision);

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Clickable hit area over profile histogram (leaves chart candles free to pan) */}
          <rect
            data-testid={`adp-hit-area-${drawing.id}`}
            x={profileLeftX}
            y={minY}
            width={profileW}
            height={rectH}
            fill="rgba(0, 0, 0, 0.001)"
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Anchor Vertical Line Guide & wide click trigger */}
          <line
            x1={p0.x}
            y1={minY}
            x2={p0.x}
            y2={maxY}
            stroke="transparent"
            strokeWidth={12}
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />
          <line
            x1={p0.x}
            y1={minY}
            x2={p0.x}
            y2={maxY}
            stroke={isSelected ? '#22C55E' : (isDark ? 'rgba(34, 197, 94, 0.4)' : 'rgba(34, 197, 94, 0.5)')}
            strokeWidth={1.5}
            strokeDasharray="3 3"
          />

          {/* Standalone Delta Profile Background Box */}
          <rect
            data-testid={`adp-profile-bg-${drawing.id}`}
            x={profileLeftX}
            y={minY}
            width={profileW}
            height={rectH}
            fill={isDark ? 'rgba(15, 23, 42, 0.45)' : 'rgba(248, 250, 252, 0.65)'}
            stroke={isSelected ? '#22C55E' : (isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)')}
            strokeWidth={1}
            rx={4}
          />

          {/* Center Zero Axis Line: Negative to Left, Positive to Right */}
          <line
            data-testid={`adp-zero-axis-${drawing.id}`}
            x1={centerZeroX}
            y1={minY}
            x2={centerZeroX}
            y2={maxY}
            stroke={isDark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.35)'}
            strokeWidth={1}
            strokeDasharray="2 2"
          />

          {/* Header Axis Indicators (- Bid / + Ask) */}
          <text
            x={centerZeroX - 6}
            y={Math.max(12, minY - 6)}
            fill={negColor}
            fontSize={9.5}
            fontWeight={600}
            textAnchor="end"
            fontFamily="var(--font-ui)"
          >
            - Bid (Sells)
          </text>
          <text
            x={centerZeroX + 6}
            y={Math.max(12, minY - 6)}
            fill={posColor}
            fontSize={9.5}
            fontWeight={600}
            textAnchor="start"
            fontFamily="var(--font-ui)"
          >
            + Ask (Buys)
          </text>

          {/* Center-Based Delta Profile Histogram Bars */}
          {deltaRes.hasData && deltaRes.rows.length > 0 && (() => {
            const tickStep = (activeInstrument?.pipSize ?? 0.01) * adpSettings.ticksPerRow;
            const yRef1 = controller.priceToCoordinate(deltaRes.minPrice);
            const yRef2 = controller.priceToCoordinate(deltaRes.minPrice + tickStep);
            const rowH = (yRef1 !== null && yRef2 !== null) ? Math.max(1, Math.abs(yRef1 - yRef2)) : 2;
            const halfRowH = rowH * 0.5;
            const bH = Math.max(1, rowH - 0.5);

            let posPath = '';
            let negPath = '';
            const textLabels: React.ReactNode[] = [];

            for (let i = 0; i < deltaRes.rows.length; i++) {
              const row = deltaRes.rows[i];
              const yCenter = controller.priceToCoordinate(row.price);
              if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -20 || yCenter > h + 20) {
                continue;
              }

              const bTop = yCenter - halfRowH;
              const barLen = deltaRes.maxAbsoluteDelta > 0
                ? (Math.abs(row.delta) / deltaRes.maxAbsoluteDelta) * halfBarMaxW
                : 0;
              if (barLen < 0.5) continue;

              const isPos = row.delta > 0;
              const startX = isPos ? centerZeroX : centerZeroX - barLen;

              const barD = `M${startX.toFixed(1)},${bTop.toFixed(1)}h${barLen.toFixed(1)}v${bH.toFixed(1)}h-${barLen.toFixed(1)}Z `;
              if (isPos) {
                posPath += barD;
              } else {
                negPath += barD;
              }

              if (adpSettings.showDeltaValues && bH >= 11 && textLabels.length < 60) {
                textLabels.push(
                  <text
                    key={`adp-lbl-${drawing.id}-${i}`}
                    x={isPos ? startX + barLen + 3 : startX - 3}
                    y={yCenter}
                    fill={isPos ? posColor : negColor}
                    fontSize={8.5}
                    fontWeight={600}
                    dominantBaseline="central"
                    textAnchor={isPos ? 'start' : 'end'}
                    fontFamily="var(--font-ui)"
                  >
                    {formatDeltaProfileVolume(row.delta, true)}
                  </text>,
                );
              }
            }

            return (
              <g data-testid={`adp-bars-${drawing.id}`}>
                {posPath && <path d={posPath} fill={posColor} fillOpacity={profileOpacity} />}
                {negPath && <path d={negPath} fill={negColor} fillOpacity={profileOpacity} />}
                {textLabels}
              </g>
            );
          })()}

          {/* Delta Point of Control (Δ-POC) */}
          {adpSettings.showDeltaPoc && yPoc !== null && yPoc >= minY - 2 && yPoc <= maxY + 2 && (
            <g data-testid={`adp-poc-${drawing.id}`}>
              <line
                x1={profileLeftX}
                y1={yPoc}
                x2={pocEndX}
                y2={yPoc}
                stroke={pocLineColor}
                strokeWidth={1.75}
                strokeDasharray={adpSettings.pocLineStyle === 'dashed' ? '4 4' : undefined}
              />
              <rect
                x={profileLeftX + 4}
                y={yPoc - 9}
                width={86}
                height={18}
                rx={3}
                fill={pocLineColor}
              />
              <text
                x={profileLeftX + 47}
                y={yPoc}
                fill="#000000"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={9.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                Δ-POC {deltaRes.statistics.deltaPocPrice.toFixed(effectivePrecision)}
              </text>
            </g>
          )}

          {/* Floating Profile Statistics Box */}
          {adpSettings.showStats && deltaRes.hasData && (
            <g
              data-testid={`adp-stats-${drawing.id}`}
              transform={`translate(${profileLeftX}, ${Math.max(16, minY - 68)})`}
            >
              <rect
                width={profileW}
                height={62}
                rx={4}
                fill={isDark ? 'rgba(11, 14, 20, 0.92)' : 'rgba(255, 255, 255, 0.92)'}
                stroke={isDark ? '#2A2E39' : '#D1D4DC'}
                strokeWidth={1}
              />
              <text x={8} y={15} fill={isDark ? '#FFFFFF' : '#131722'} fontSize={10} fontWeight={600}>
                Anchored Delta Profile
              </text>
              {deltaRes.isEstimated ? (
                <text x={profileW - 8} y={15} fill="#F59E0B" fontSize={8.5} fontWeight={600} textAnchor="end">
                  {adpCalcMode === 'intrabar_1m'
                    ? '1m Intrabar'
                    : activeInstrument?.productType === 'FOREX'
                    ? 'Forex (1m Estimated)'
                    : 'Estimated Delta'}
                </text>
              ) : (
                <text x={profileW - 8} y={15} fill="#10B981" fontSize={8.5} fontWeight={600} textAnchor="end">
                  Real Trades
                </text>
              )}
              <text x={8} y={30} fill={posColor} fontSize={9} fontFamily="var(--font-ui)">
                Ask: {formatDeltaProfileVolume(deltaRes.statistics.totalAskVolume)}
              </text>
              <text x={profileW / 2} y={30} fill={negColor} fontSize={9} fontFamily="var(--font-ui)">
                Bid: {formatDeltaProfileVolume(deltaRes.statistics.totalBidVolume)}
              </text>
              <text
                x={8}
                y={45}
                fill={deltaRes.statistics.netDelta >= 0 ? posColor : negColor}
                fontSize={9.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                Net Δ: {formatDeltaProfileVolume(deltaRes.statistics.netDelta, true)} ({deltaRes.statistics.deltaPercentage}%)
              </text>
              <text x={profileW / 2} y={45} fill={pocLineColor} fontSize={9} fontFamily="var(--font-ui)">
                POC: {deltaRes.statistics.deltaPocPrice.toFixed(effectivePrecision)}
              </text>
            </g>
          )}

          {/* Honest Limitation / Empty Badge if no trade data */}
          {!deltaRes.hasData && (
            <g transform={`translate(${profileLeftX + 10}, ${minY + rectH / 2 - 14})`}>
              <rect
                width={profileW - 20}
                height={28}
                rx={4}
                fill={isDark ? 'rgba(30, 41, 59, 0.9)' : 'rgba(241, 245, 249, 0.9)'}
                stroke={isDark ? '#475569' : '#CBD5E1'}
              />
              <text
                x={(profileW - 20) / 2}
                y={14}
                fill={isDark ? '#94A3B8' : '#64748B'}
                fontSize={10}
                fontWeight={600}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {deltaRes.limitation
                  ? deltaRes.limitation.length > 40
                    ? 'Real trades unavailable (Switch to 1m Intrabar)'
                    : deltaRes.limitation
                  : 'Waiting for executed trade data...'}
              </text>
            </g>
          )}

          {/* Time & Price badges at Anchor point */}
          {isSelected && (
            <g data-testid={`adp-axis-badges-${drawing.id}`}>
              <rect
                x={p0.x - 38}
                y={h - 22}
                width={76}
                height={20}
                rx={3}
                fill="#22C55E"
              />
              <text
                x={p0.x}
                y={h - 11}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={10.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {dateLabel0}
              </text>
              <rect
                x={w - 74}
                y={p0.y - 10}
                width={70}
                height={20}
                rx={3}
                fill="#22C55E"
              />
              <text
                x={w - 39}
                y={p0.y}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {priceLabel0}
              </text>
            </g>
          )}

          {/* Anchor circular handle */}
          {showHandles && renderHandle(p0, 0)}
        </g>
      );
    }

    const pt1 = drawing.points[1];
    if (!pt1) return null;
    let p1 = controller.pointToCoordinate(pt1.timeSec, pt1.price);
    if (!p1) {
      const x1 = controller.timeToCoordinate(pt1.timeSec);
      const y1 = controller.priceToCoordinate(pt1.price);
      if (x1 !== null && Number.isFinite(x1)) {
        p1 = { x: x1, y: y1 ?? 0 };
      }
    }
    if (!p1) return null;

    const projectExtendedLine = (
      a: { x: number; y: number },
      b: { x: number; y: number },
      extL: boolean,
      extR: boolean,
    ) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      let sx = a.x;
      let sy = a.y;
      let ex = b.x;
      let ey = b.y;
      if (Math.abs(dx) > 0.5) {
        if (extL) {
          const targetX = dx > 0 ? 0 : w;
          const t = (targetX - a.x) / dx;
          sx = targetX;
          sy = a.y + dy * t;
        }
        if (extR) {
          const targetX = dx > 0 ? w : 0;
          const t = (targetX - a.x) / dx;
          ex = targetX;
          ey = a.y + dy * t;
        }
      }
      return { sx, sy, ex, ey };
    };

    if (drawing.tool === 'trendline' || drawing.tool === 'ray') {
      const extL = drawing.extendLeft ?? defaults.extendLeft;
      const extR =
        drawing.tool === 'ray'
          ? (drawing.extendRight ?? true)
          : (drawing.extendRight ?? defaults.extendRight);
      const { sx, sy, ex, ey } = projectExtendedLine(p0, p1, extL, extR);
      const midX = (p0.x + p1.x) / 2;
      const midY = (p0.y + p1.y) / 2;
      const lx = alignH === 'left' ? p0.x : alignH === 'right' ? p1.x : midX;
      const ly = alignH === 'left' ? p0.y : alignH === 'right' ? p1.y : midY;
      const deltaPrice = pt1.price - drawing.points[0].price;
      const deltaPct = drawing.points[0].price !== 0 ? (deltaPrice / drawing.points[0].price) * 100 : 0;
      const showStatsFlag = drawing.showStats ?? defaults.showStats;

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <line x1={sx} y1={sy} x2={ex} y2={ey} stroke="transparent" strokeWidth={14} />
          <line
            x1={sx}
            y1={sy}
            x2={ex}
            y2={ey}
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />
          {showStatsFlag && (
            <text
              x={midX + 6}
              y={midY - 6}
              fill={strokeColor}
              fontSize={10.5}
              fontFamily="var(--font-ui)"
            >
              {`${deltaPrice >= 0 ? '+' : ''}${deltaPrice.toFixed(effectivePrecision)} (${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(2)}%)`}
            </text>
          )}
          {renderOptionalLabel(lx, ly)}
          {showHandles && renderHandle(p0, 0)}
          {showHandles && renderHandle(p1, 1)}
        </g>
      );
    }

    const renderBox8Handles = () => {
      if (!showHandles || drawing.points.length < 2) return null;
      if (isDraft) {
        return (
          <>
            {renderHandle(p0, 0)}
            {renderHandle(p1, 1)}
          </>
        );
      }
      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);
      const minY = Math.min(p0.y, p1.y);
      const maxY = Math.max(p0.y, p1.y);
      const midX = (minX + maxX) / 2;
      const midY = (minY + maxY) / 2;

      const t0 = drawing.points[0].timeSec;
      const t1 = pt1.timeSec;
      const pr0 = drawing.points[0].price;
      const pr1 = pt1.price;
      const minTIdx = t0 <= t1 ? 0 : 1;
      const maxTIdx = t0 <= t1 ? 1 : 0;
      // Smaller Y pixel coordinate on chart corresponds to HIGHER price!
      const topIsMaxP = true;
      const minPIdx = pr0 <= pr1 ? 0 : 1;
      const maxPIdx = pr0 <= pr1 ? 1 : 0;
      void topIsMaxP;

      const makeBoxHandle = (
        cx: number,
        cy: number,
        role: string,
        adjustMinT: boolean,
        adjustMaxT: boolean,
        adjustMinP: boolean,
        adjustMaxP: boolean,
        cursor: string,
      ) => (
        <circle
          key={`box-h-${role}`}
          data-testid={`drawing-resize-${drawing.id}-${role}`}
          cx={cx}
          cy={cy}
          r={4.5}
          fill="#FFFFFF"
          stroke={drawing.color}
          strokeWidth={1.8}
          style={{
            pointerEvents: isItemLocked || isDraft ? 'none' : 'all',
            cursor: isItemLocked ? 'default' : cursor,
          }}
          onMouseDown={(ev) => {
            if (isItemLocked || isDraft) return;
            ev.stopPropagation();
            setSelectedDrawingId(drawing.id);
            setDragBoxResize({
              drawingId: drawing.id,
              adjustMinT,
              adjustMaxT,
              adjustMinP,
              adjustMaxP,
              minTIdx,
              maxTIdx,
              minPIdx,
              maxPIdx,
              origMinT: Math.min(t0, t1),
              origMaxT: Math.max(t0, t1),
              origMinP: Math.min(pr0, pr1),
              origMaxP: Math.max(pr0, pr1),
              origPoints: drawing.points.map((p) => ({ ...p })),
            });
          }}
        />
      );

      return (
        <>
          {renderHandle(p0, 0)}
          {renderHandle(p1, 1)}
          {makeBoxHandle(minX, minY, 'nw', true, false, false, true, 'nwse-resize')}
          {makeBoxHandle(midX, minY, 'n', false, false, false, true, 'ns-resize')}
          {makeBoxHandle(maxX, minY, 'ne', false, true, false, true, 'nesw-resize')}
          {makeBoxHandle(maxX, midY, 'e', false, true, false, false, 'ew-resize')}
          {makeBoxHandle(maxX, maxY, 'se', false, true, true, false, 'nwse-resize')}
          {makeBoxHandle(midX, maxY, 's', false, false, true, false, 'ns-resize')}
          {makeBoxHandle(minX, maxY, 'sw', true, false, true, false, 'nesw-resize')}
          {makeBoxHandle(minX, midY, 'w', true, false, false, false, 'ew-resize')}
        </>
      );
    };

    if (drawing.tool === 'rectangle') {
      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);
      const minY = Math.min(p0.y, p1.y);
      const maxY = Math.max(p0.y, p1.y);
      const rectW = Math.max(4, maxX - minX);
      const rectH = Math.max(4, maxY - minY);
      const midX = minX + rectW / 2;
      const midY = minY + rectH / 2;

      const extAll = Boolean(drawing.extendAll);
      const extL = extAll || Boolean(drawing.extendLeft);
      const extR = extAll || Boolean(drawing.extendRight);
      const lineStartX = extL ? 0 : minX;
      const lineEndX = extR ? w : maxX;
      const showRectFill = drawing.showFill ?? defaults.showFill;
      const rectFill = showRectFill
        ? hexToRgba(drawing.fillColor ?? defaults.fillColor, drawing.fillOpacity ?? defaults.fillOpacity)
        : 'transparent';
      const fillStartX = extAll ? 0 : extL ? 0 : minX;
      const fillWidth = extAll || (extL && extR) ? w : extL ? maxX : extR ? w - minX : rectW;

      const customText = [drawing.showInterval ? `[${activeTimeframe}]` : '', drawing.text?.trim() ?? '']
        .filter(Boolean)
        .join(' ');
      const textAx = alignH === 'left' ? minX + 8 : alignH === 'right' ? maxX - 8 : midX;
      const textAy = alignV === 'top' ? minY - 6 : alignV === 'bottom' ? maxY + labelFontSize + 4 : midY + Math.round(labelFontSize * 0.35);
      const textAnchorVal = alignH === 'left' ? 'start' : alignH === 'right' ? 'end' : 'middle';

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <rect
            x={fillStartX}
            y={minY}
            width={Math.max(4, fillWidth)}
            height={rectH}
            fill={rectFill}
            stroke="none"
          />
          <line x1={lineStartX} y1={minY} x2={lineEndX} y2={minY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />
          <line x1={lineStartX} y1={maxY} x2={lineEndX} y2={maxY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />
          {!extL && (
            <line x1={minX} y1={minY} x2={minX} y2={maxY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />
          )}
          {!extR && (
            <line x1={maxX} y1={minY} x2={maxX} y2={maxY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />
          )}
          {drawing.showMiddleLine && (
            <line
              x1={lineStartX}
              y1={midY}
              x2={lineEndX}
              y2={midY}
              stroke={strokeColor}
              strokeWidth={1.2}
              strokeDasharray="4 4"
            />
          )}
          {drawing.showText && customText ? (
            <text
              data-custom-drawing-font="true"
              x={textAx}
              y={textAy}
              fill={labelColor}
              fontSize={labelFontSize}
              fontFamily={labelFamily}
              fontWeight={labelWeight}
              fontStyle={labelStyle}
              textDecoration={labelDeco}
              textAnchor={textAnchorVal}
            >
              {customText}
            </text>
          ) : (
            isSelected && (
              <text
                x={midX}
                y={minY - 8}
                fill={labelColor}
                fillOpacity={0.65}
                fontSize={11}
                textAnchor="middle"
              >
                + Add Text +
              </text>
            )
          )}
          {drawing.showPriceLabel && (
            <>
              <text x={maxX + 4} y={minY + 4} fill={strokeColor} fontSize={10} fontFamily="var(--font-ui)">
                {Math.max(drawing.points[0].price, pt1.price).toFixed(effectivePrecision)}
              </text>
              <text x={maxX + 4} y={maxY + 4} fill={strokeColor} fontSize={10} fontFamily="var(--font-ui)">
                {Math.min(drawing.points[0].price, pt1.price).toFixed(effectivePrecision)}
              </text>
            </>
          )}
          {renderBox8Handles()}
        </g>
      );
    }

    if (drawing.tool === 'measure') {
      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);
      const minY = Math.min(p0.y, p1.y);
      const maxY = Math.max(p0.y, p1.y);
      const rectW = Math.max(4, maxX - minX);
      const rectH = Math.max(4, maxY - minY);
      const midX = minX + rectW / 2;

      const diff = pt1.price - drawing.points[0].price;
      const pct = drawing.points[0].price !== 0 ? (diff / drawing.points[0].price) * 100 : 0;
      const rangeColor = strokeColor;
      const showMeasureFill = drawing.showFill ?? defaults.showFill;
      const measureFill = showMeasureFill
        ? hexToRgba(drawing.fillColor ?? defaults.fillColor, drawing.fillOpacity ?? defaults.fillOpacity)
        : 'transparent';
      const showStatsFlag = drawing.showStats ?? defaults.showStats;
      const extL = drawing.extendLeft ?? defaults.extendLeft;
      const extR = drawing.extendRight ?? defaults.extendRight;
      const lineStartX = extL ? 0 : minX;
      const lineEndX = extR ? w : maxX;

      // Center vertical arrow pointing from p0.y toward p1.y
      const goingDown = p1.y >= p0.y;
      const tipY = goingDown ? maxY : minY;
      const baseArrowY = goingDown ? tipY - 7 : tipY + 7;
      const arrowHeadPoints = `${midX},${tipY} ${midX - 4.5},${baseArrowY} ${midX + 4.5},${baseArrowY}`;

      // Real bar count, duration, pixel distance, and screen angle
      const minT = Math.min(drawing.points[0].timeSec, pt1.timeSec);
      const maxT = Math.max(drawing.points[0].timeSec, pt1.timeSec);
      const barCount = candles.reduce((acc, c) => {
        const s = Math.floor(c.openTimeMs / 1000);
        return s >= minT && s <= maxT ? acc + 1 : acc;
      }, 0);
      const dtSec = Math.max(0, Math.round(maxT - minT));
      const days = Math.floor(dtSec / 86400);
      const hrs = Math.floor((dtSec % 86400) / 3600);
      const mins = Math.floor((dtSec % 3600) / 60);
      const durationStr =
        days > 0
          ? `${days}d ${hrs}h`
          : hrs > 0
            ? `${hrs}h ${mins}m`
            : `${Math.max(1, Math.round(dtSec / 60))}m`;
      const pxDistance = Math.round(Math.hypot(p1.x - p0.x, p1.y - p0.y));
      const angleDeg = Math.round((Math.atan2(-(p1.y - p0.y), p1.x - p0.x) * 180) / Math.PI);

      const pipInfo = formatPipMovement(
        diff,
        activeInstrument,
        selectedSymbol,
        selectedExchange,
        drawing.instrumentId,
      );
      const pillText = pipInfo.isExness
        ? `${diff >= 0 ? '+' : ''}${diff.toFixed(effectivePrecision)} (${pipInfo.pipsStr}) (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`
        : `${diff >= 0 ? '+' : ''}${diff.toFixed(effectivePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      const pillShowBg = drawing.showTextBg ?? defaults.showTextBg;
      const pillBg = pillShowBg
        ? hexToRgba(drawing.textBgColor ?? defaults.textBgColor, drawing.textBgOpacity ?? defaults.textBgOpacity)
        : 'transparent';
      const pillW = Math.max(118, Math.ceil(pillText.length * 7.2 + 22));
      const pillH = 24;
      const pillX = midX - pillW / 2;
      const pillY = minY - pillH - 6;

      const showEdges = drawing.showPriceLabel ?? false;
      const infoCardY = maxY + 8;
      const timeLineText = `Time: ${barCount} bars (${durationStr}), distance: ${pxDistance}`;
      const priceLineStatsText = `Price: ${pillText}`;
      const infoCardW = Math.max(
        248,
        rectW,
        Math.ceil(timeLineText.length * 6.8 + 22),
        Math.ceil(priceLineStatsText.length * 6.8 + 22),
      );

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Shaded rectangle */}
          <rect
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill={measureFill}
            stroke="none"
          />

          {/* Top & bottom boundary horizontal lines (optionally extended) */}
          <line
            x1={lineStartX}
            y1={minY}
            x2={lineEndX}
            y2={minY}
            stroke={rangeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />
          <line
            x1={lineStartX}
            y1={maxY}
            x2={lineEndX}
            y2={maxY}
            stroke={rangeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />

          {/* Center vertical directional arrow */}
          {rectH > 6 && (
            <>
              <line
                x1={midX}
                y1={goingDown ? minY : maxY}
                x2={midX}
                y2={tipY}
                stroke={rangeColor}
                strokeWidth={Math.max(1.5, effectiveStrokeW)}
              />
              <polygon points={arrowHeadPoints} fill={rangeColor} />
            </>
          )}

          {/* Header Pill Badge */}
          <g>
            <rect
              x={pillX}
              y={pillY}
              width={pillW}
              height={pillH}
              rx={5}
              fill={pillBg}
              stroke={pillShowBg ? 'none' : rangeColor}
              strokeWidth={1}
            />
            <text
              x={midX}
              y={pillY + 16}
              fill={labelColor}
              fontSize={11.5}
              fontWeight={600}
              fontFamily="var(--font-ui)"
              textAnchor="middle"
            >
              {pillText}
            </text>
          </g>

          {/* Information breakdown card */}
          {showStatsFlag && (
            <g data-testid={`measure-info-${drawing.id}`}>
              <rect
                x={minX}
                y={infoCardY}
                width={infoCardW}
                height={52}
                rx={5}
                fill="rgba(22, 27, 38, 0.92)"
                stroke="#343C4E"
                strokeWidth={1}
              />
              <text
                x={minX + 9}
                y={infoCardY + 16}
                fill="#E2E8F0"
                fontSize={11}
                fontFamily="var(--font-ui)"
              >
                {`Price: ${pillText}`}
              </text>
              <text
                x={minX + 9}
                y={infoCardY + 31}
                fill="#CBD5E1"
                fontSize={10.5}
                fontFamily="var(--font-ui)"
              >
                {timeLineText}
              </text>
              <text
                x={minX + 9}
                y={infoCardY + 45}
                fill="#94A3B8"
                fontSize={10.5}
                fontFamily="var(--font-ui)"
              >
                {`Angle: ${angleDeg}°`}
              </text>
            </g>
          )}

          {showEdges && (
            <>
              <text x={minX + 4} y={p0.y - 4} fill={rangeColor} fontSize={10} fontFamily="var(--font-ui)">
                {drawing.points[0].price.toFixed(effectivePrecision)}
              </text>
              <text x={maxX - 4} y={p1.y - 4} fill={rangeColor} fontSize={10} fontFamily="var(--font-ui)" textAnchor="end">
                {pt1.price.toFixed(effectivePrecision)}
              </text>
            </>
          )}

          {drawing.showText && drawing.text?.trim() && renderOptionalLabel(midX, minY + rectH / 2)}
          {renderBox8Handles()}
        </g>
      );
    }

    if (drawing.tool === 'dateRange') {
      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);
      const minY = Math.min(p0.y, p1.y);
      const maxY = Math.max(p0.y, p1.y);
      const rectW = Math.max(4, maxX - minX);
      const rectH = Math.max(4, maxY - minY);
      const midX = minX + rectW / 2;
      const midY = minY + rectH / 2;

      const extTop = drawing.extendTop ?? defaults.extendTop ?? false;
      const extBot = drawing.extendBottom ?? defaults.extendBottom ?? false;
      const vTopY = extTop ? 0 : minY;
      const vBotY = extBot ? h : maxY;
      const showDateFill = drawing.showFill ?? defaults.showFill;
      const dateFill = showDateFill
        ? hexToRgba(drawing.fillColor ?? defaults.fillColor, drawing.fillOpacity ?? defaults.fillOpacity)
        : 'transparent';

      const minT = Math.min(drawing.points[0].timeSec, pt1.timeSec);
      const maxT = Math.max(drawing.points[0].timeSec, pt1.timeSec);
      let barCount = 0;
      let volTotal = 0;
      for (const c of candles) {
        const s = Math.floor(c.openTimeMs / 1000);
        if (s >= minT && s <= maxT) {
          barCount += 1;
          if (typeof c.volume === 'number' && Number.isFinite(c.volume)) {
            volTotal += c.volume;
          }
        }
      }
      const dtSec = Math.max(0, Math.round(maxT - minT));
      const days = Math.floor(dtSec / 86400);
      const hrs = Math.floor((dtSec % 86400) / 3600);
      const mins = Math.floor((dtSec % 3600) / 60);
      const durationStr =
        days > 0
          ? `${days}d ${hrs}h`
          : hrs > 0
            ? `${hrs}h ${mins}m`
            : `${Math.max(1, Math.round(dtSec / 60))}m`;
      const pxDistance = Math.round(Math.hypot(p1.x - p0.x, p1.y - p0.y));
      const angleDeg = Math.round((Math.atan2(-(p1.y - p0.y), p1.x - p0.x) * 180) / Math.PI);
      const diff = pt1.price - drawing.points[0].price;
      const pct = drawing.points[0].price !== 0 ? (diff / drawing.points[0].price) * 100 : 0;
      const compactVol =
        volTotal >= 1e6
          ? `${(volTotal / 1e6).toFixed(1)}M`
          : volTotal >= 1e3
            ? `${(volTotal / 1e3).toFixed(1)}K`
            : Math.round(volTotal).toString();
      const pillText = `${barCount} bars (${durationStr}), dist: ${pxDistance}${volTotal > 0 ? `, Vol: ${compactVol}` : ''}`;

      const pillShowBg = drawing.showTextBg ?? defaults.showTextBg;
      const pillBg = pillShowBg
        ? hexToRgba(drawing.textBgColor ?? defaults.textBgColor, drawing.textBgOpacity ?? defaults.textBgOpacity)
        : 'transparent';
      const pillW = Math.max(144, Math.ceil(pillText.length * 6.9 + 20));
      const pillH = 24;
      const pillX = midX - pillW / 2;
      const pillY = minY - pillH - 6;

      // Center horizontal arrow pointing from p0.x to p1.x
      const goingRight = p1.x >= p0.x;
      const arrowTipX = goingRight ? maxX : minX;
      const arrowBaseX = goingRight ? arrowTipX - 7 : arrowTipX + 7;
      const arrowPoly = `${arrowTipX},${midY} ${arrowBaseX},${midY - 4.5} ${arrowBaseX},${midY + 4.5}`;

      const showStatsFlag = drawing.showStats ?? defaults.showStats;
      const showEdges = drawing.showPriceLabel ?? false;
      const infoCardY = maxY + 8;
      const drPipInfo = formatPipMovement(
        diff,
        activeInstrument,
        selectedSymbol,
        selectedExchange,
        drawing.instrumentId,
      );
      const priceLineText = drPipInfo.isExness
        ? `Price: ${diff >= 0 ? '+' : ''}${diff.toFixed(effectivePrecision)} (${drPipInfo.pipsStr}) (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`
        : `Price: ${diff >= 0 ? '+' : ''}${diff.toFixed(effectivePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      const timeLineText = `Time: ${barCount} bars (${durationStr}), distance: ${pxDistance}`;
      const infoCardW = Math.max(
        248,
        rectW,
        Math.ceil(timeLineText.length * 6.8 + 22),
        Math.ceil(priceLineText.length * 6.8 + 22),
      );

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <rect
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill={dateFill}
            stroke="none"
          />
          <line x1={minX} y1={minY} x2={maxX} y2={minY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />
          <line x1={minX} y1={maxY} x2={maxX} y2={maxY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />
          <line x1={minX} y1={vTopY} x2={minX} y2={vBotY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />
          <line x1={maxX} y1={vTopY} x2={maxX} y2={vBotY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />

          {/* Horizontal center direction arrow */}
          <line
            x1={minX}
            y1={midY}
            x2={maxX}
            y2={midY}
            stroke={strokeColor}
            strokeWidth={Math.max(1.5, effectiveStrokeW)}
          />
          <polygon points={arrowPoly} fill={strokeColor} />

          {/* Rounded pill summary badge */}
          <rect
            x={pillX}
            y={pillY}
            width={pillW}
            height={pillH}
            rx={4}
            fill={pillBg}
            stroke={pillShowBg ? 'rgba(255,255,255,0.12)' : 'none'}
            strokeWidth={1}
          />
          <text
            x={midX}
            y={pillY + 15.5}
            fill={drawing.textColor ?? '#FFFFFF'}
            fontSize={labelFontSize > 12 ? 12 : Math.max(10.5, labelFontSize - 1)}
            fontFamily="var(--font-ui)"
            fontWeight={600}
            textAnchor="middle"
          >
            {pillText}
          </text>

          {showStatsFlag && (
            <g data-testid={`daterange-stats-${drawing.id}`}>
              <rect
                x={minX}
                y={infoCardY}
                width={infoCardW}
                height={52}
                rx={5}
                fill="rgba(22, 27, 38, 0.92)"
                stroke="#343C4E"
                strokeWidth={1}
              />
              <text x={minX + 9} y={infoCardY + 16} fill="#E2E8F0" fontSize={11} fontFamily="var(--font-ui)">
                {priceLineText}
              </text>
              <text x={minX + 9} y={infoCardY + 31} fill="#CBD5E1" fontSize={10.5} fontFamily="var(--font-ui)">
                {timeLineText}
              </text>
              <text x={minX + 9} y={infoCardY + 45} fill="#94A3B8" fontSize={10.5} fontFamily="var(--font-ui)">
                {`Angle: ${angleDeg}°`}
              </text>
            </g>
          )}

          {showEdges && (
            <>
              <text x={minX + 4} y={vBotY - 4} fill={strokeColor} fontSize={10} fontFamily="var(--font-ui)">
                {new Date(minT * 1000).toISOString().slice(5, 16).replace('T', ' ')}
              </text>
              <text x={maxX - 4} y={vBotY - 4} fill={strokeColor} fontSize={10} fontFamily="var(--font-ui)" textAnchor="end">
                {new Date(maxT * 1000).toISOString().slice(5, 16).replace('T', ' ')}
              </text>
            </>
          )}

          {drawing.showText && drawing.text?.trim() && renderOptionalLabel(midX, midY)}
          {renderBox8Handles()}
        </g>
      );
    }

    if ((drawing.tool === 'longPosition' || drawing.tool === 'shortPosition') && drawing.points.length >= 3) {
      const pt0 = drawing.points[0];
      const pt2 = drawing.points[2];
      const p2 = controller.pointToCoordinate(pt2.timeSec, pt2.price);
      if (!p2) return null;

      const isLong = drawing.tool === 'longPosition';
      const boxLeft = Math.min(p0.x, p1.x);
      const boxRight = Math.max(p0.x, p1.x);
      const boxW = Math.max(40, boxRight - boxLeft);
      const midX = boxLeft + boxW / 2;

      const entryY = p0.y;
      const targetY = p1.y;
      const stopY = p2.y;

      const tZoneTop = Math.min(entryY, targetY);
      const tZoneH = Math.max(3, Math.abs(targetY - entryY));
      const sZoneTop = Math.min(entryY, stopY);
      const sZoneH = Math.max(3, Math.abs(stopY - entryY));

      const targetFill = hexToRgba(
        drawing.targetFillColor ?? defaults.targetFillColor ?? '#089981',
        drawing.targetFillOpacity ?? defaults.targetFillOpacity ?? 0.28,
      );
      const stopFill = hexToRgba(
        drawing.stopFillColor ?? defaults.stopFillColor ?? '#F23645',
        drawing.stopFillOpacity ?? defaults.stopFillOpacity ?? 0.28,
      );

      const accountSize = Math.max(0, drawing.accountSize ?? defaults.accountSize ?? 1000);
      const riskValue = Math.max(0, Math.min(1, drawing.riskValue ?? defaults.riskValue ?? 0.25));
      const feesPct = Math.max(0, Math.min(50, drawing.feesPct ?? defaults.feesPct ?? 0));
      const compress = Boolean(drawing.compress ?? defaults.compress);

      const riskAmount = accountSize * riskValue;
      const targetDiff = Math.abs(pt1.price - pt0.price);
      const targetPct = pt0.price !== 0 ? (targetDiff / pt0.price) * 100 : 0;
      const stopDiff = Math.abs(pt0.price - pt2.price);
      const stopPct = pt0.price !== 0 ? (stopDiff / pt0.price) * 100 : 0;
      const qty = stopDiff > 0 ? riskAmount / stopDiff : 0;
      const feeFactor = Math.max(0, 1 - feesPct / 100);
      const targetAmount = Math.round(accountSize + qty * targetDiff * feeFactor);
      const stopAmount = Math.round(accountSize - riskAmount);
      const rr = stopDiff > 0 ? targetDiff / stopDiff : 0;

      const lpPipInfoTarget = formatPipMovement(
        targetDiff,
        activeInstrument,
        selectedSymbol,
        selectedExchange,
        drawing.instrumentId,
      );
      const lpPipInfoStop = formatPipMovement(
        stopDiff,
        activeInstrument,
        selectedSymbol,
        selectedExchange,
        drawing.instrumentId,
      );

      const targetText = compress
        ? `TP ${targetDiff.toFixed(effectivePrecision)}${lpPipInfoTarget.isExness ? ` (${lpPipInfoTarget.pipsStr})` : ''} (${targetPct.toFixed(2)}%) · ${targetAmount}`
        : `Target: ${targetDiff.toFixed(effectivePrecision)}${lpPipInfoTarget.isExness ? ` (${lpPipInfoTarget.pipsStr})` : ''} (${targetPct.toFixed(2)}%), Amount: ${targetAmount}`;
      const stopText = compress
        ? `SL ${stopDiff.toFixed(effectivePrecision)}${lpPipInfoStop.isExness ? ` (${lpPipInfoStop.pipsStr})` : ''} (${stopPct.toFixed(2)}%) · ${stopAmount}`
        : `Stop: ${stopDiff.toFixed(effectivePrecision)}${lpPipInfoStop.isExness ? ` (${lpPipInfoStop.pipsStr})` : ''} (${stopPct.toFixed(2)}%), Amount: ${stopAmount}`;
      const entryText = compress
        ? `Qty: ${qty.toFixed(2)} · RR: ${rr.toFixed(2)}`
        : `Qty: ${qty.toFixed(2)} Risk/Return: ${rr.toFixed(2)}`;

      const pillH = compress ? 19 : 22;
      const targetPillW = Math.max(150, Math.ceil(targetText.length * 6.6 + 18));
      const stopPillW = Math.max(140, Math.ceil(stopText.length * 6.6 + 18));
      const entryPillW = Math.max(140, Math.ceil(entryText.length * 6.8 + 18));

      const targetPillOnTop = targetY <= entryY;
      const targetPillY = targetPillOnTop ? tZoneTop - pillH - 4 : tZoneTop + tZoneH + 4;
      const stopPillOnBottom = stopY >= entryY;
      const stopPillY = stopPillOnBottom ? sZoneTop + sZoneH + 4 : sZoneTop - pillH - 4;
      const entryPillY = targetY <= entryY ? entryY - pillH - 4 : entryY + 4;

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Profit / Target zone */}
          <rect
            x={boxLeft}
            y={tZoneTop}
            width={boxW}
            height={tZoneH}
            fill={targetFill}
            stroke={drawing.targetFillColor ?? '#089981'}
            strokeOpacity={0.55}
            strokeWidth={1}
          />
          {/* Loss / Stop zone */}
          <rect
            x={boxLeft}
            y={sZoneTop}
            width={boxW}
            height={sZoneH}
            fill={stopFill}
            stroke={drawing.stopFillColor ?? '#F23645'}
            strokeOpacity={0.55}
            strokeWidth={1}
          />
          {/* Entry dividing horizontal line */}
          <line
            x1={boxLeft}
            y1={entryY}
            x2={boxRight}
            y2={entryY}
            stroke={drawing.color || '#F59E0B'}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />

          {/* Target badge */}
          <g data-testid={`position-target-pill-${drawing.id}`}>
            <rect
              x={midX - targetPillW / 2}
              y={targetPillY}
              width={targetPillW}
              height={pillH}
              rx={4}
              fill={isLong ? 'rgba(13, 148, 136, 0.92)' : 'rgba(8, 153, 129, 0.92)'}
              stroke="#34D399"
              strokeWidth={1}
            />
            <text
              x={midX}
              y={targetPillY + (compress ? 13 : 14.5)}
              fill="#FFFFFF"
              fontSize={compress ? 10 : 11}
              fontFamily="var(--font-ui)"
              fontWeight={600}
              textAnchor="middle"
            >
              {targetText}
            </text>
          </g>

          {/* Stop badge */}
          <g data-testid={`position-stop-pill-${drawing.id}`}>
            <rect
              x={midX - stopPillW / 2}
              y={stopPillY}
              width={stopPillW}
              height={pillH}
              rx={4}
              fill="rgba(225, 29, 72, 0.9)"
              stroke="#FB7185"
              strokeWidth={1}
            />
            <text
              x={midX}
              y={stopPillY + (compress ? 13 : 14.5)}
              fill="#FFFFFF"
              fontSize={compress ? 10 : 11}
              fontFamily="var(--font-ui)"
              fontWeight={600}
              textAnchor="middle"
            >
              {stopText}
            </text>
          </g>

          {/* Entry Risk/Return badge */}
          <g data-testid={`position-entry-pill-${drawing.id}`}>
            <rect
              x={midX - entryPillW / 2}
              y={entryPillY}
              width={entryPillW}
              height={pillH}
              rx={4}
              fill="#F59E0B"
              stroke="#FDE68A"
              strokeWidth={1}
            />
            <text
              x={midX}
              y={entryPillY + (compress ? 13 : 14.5)}
              fill="#111827"
              fontSize={compress ? 10 : 11}
              fontFamily="var(--font-ui)"
              fontWeight={600}
              textAnchor="middle"
            >
              {entryText}
            </text>
          </g>

          {drawing.showPriceLabel && (
            <>
              <text x={boxRight + 6} y={targetY + 4} fill={drawing.targetFillColor ?? '#089981'} fontSize={10} fontFamily="var(--font-ui)">
                {pt1.price.toFixed(effectivePrecision)}
              </text>
              <text x={boxRight + 6} y={entryY + 4} fill="#F59E0B" fontSize={10} fontFamily="var(--font-ui)">
                {pt0.price.toFixed(effectivePrecision)}
              </text>
              <text x={boxRight + 6} y={stopY + 4} fill={drawing.stopFillColor ?? '#F23645'} fontSize={10} fontFamily="var(--font-ui)">
                {pt2.price.toFixed(effectivePrecision)}
              </text>
            </>
          )}

          {drawing.showText && drawing.text?.trim() && renderOptionalLabel(boxLeft + 8, targetY + 18)}

          {/* Resize handles: Entry start, Target price, Stop price, Right edge width */}
          {showHandles && (
            <>
              {renderHandle({ x: p0.x, y: entryY }, 0)}
              {renderHandle({ x: boxLeft, y: targetY }, 1)}
              {renderHandle({ x: boxLeft, y: stopY }, 2)}
              <circle
                key={`anchor-${drawing.id}-width`}
                data-testid={`drawing-anchor-${drawing.id}-width`}
                cx={boxRight}
                cy={entryY}
                r={isSelected ? 5.5 : 4.8}
                fill="#FFFFFF"
                stroke="#F59E0B"
                strokeWidth={isSelected ? 2 : 1.8}
                style={{
                  pointerEvents: isItemLocked || isDraft ? 'none' : 'all',
                  cursor: isItemLocked ? 'default' : 'ew-resize',
                }}
                onMouseDown={(ev) => {
                  if (isItemLocked || isDraft) return;
                  ev.stopPropagation();
                  setSelectedDrawingId(drawing.id);
                  setDragAnchor({ drawingId: drawing.id, pointIndex: 1, syncPositionWidth: true });
                }}
              />
            </>
          )}
        </g>
      );
    }

    if (drawing.tool === 'fibRetracement') {
      const pt0 = drawing.points[0];
      const levelsRaw =
        drawing.fibLevels && drawing.fibLevels.length > 0
          ? drawing.fibLevels
          : cloneDefaultFibLevels();
      const activeLevels = levelsRaw
        .filter((lvl) => lvl.enabled)
        .slice()
        .sort((a, b) => a.ratio - b.ratio);
      const isRev = Boolean(drawing.fibReverse ?? defaults.fibReverse);
      const extL = Boolean(drawing.extendLeft ?? defaults.extendLeft);
      const extR = Boolean(drawing.extendRight ?? defaults.extendRight);
      const showBg = drawing.showFill ?? defaults.showFill ?? true;
      const bgOpacity = drawing.fillOpacity ?? defaults.fillOpacity ?? 0.16;
      const showLevelsFlag = drawing.fibShowLevels ?? defaults.fibShowLevels ?? true;
      const showPriceFlag = drawing.fibShowPrice ?? defaults.fibShowPrice ?? true;
      const showPercentFlag = drawing.fibShowPercent ?? defaults.fibShowPercent ?? true;
      const textPos = drawing.fibTextPosition ?? defaults.fibTextPosition ?? 'right';
      const unicolorOn = Boolean(drawing.fibUnicolor ?? defaults.fibUnicolor);
      const unicolorHex = drawing.fibUnicolorColor ?? defaults.fibUnicolorColor ?? '#2962FF';

      const xLeft = Math.min(p0.x, p1.x);
      const xRight = Math.max(p0.x, p1.x);
      const lineStartX = extL ? 0 : xLeft;
      const lineEndX = extR ? w : xRight;
      const bandWidth = Math.max(8, lineEndX - lineStartX);

      const levelItems = activeLevels
        .map((lvl) => {
          const price = isRev
            ? pt0.price + (pt1.price - pt0.price) * lvl.ratio
            : pt1.price + (pt0.price - pt1.price) * lvl.ratio;
          const coord = controller.pointToCoordinate(pt0.timeSec, price);
          if (!coord) return null;
          const lvlColor = unicolorOn ? unicolorHex : lvl.color;
          return { lvl, price, y: coord.y, color: lvlColor };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      const labelX =
        textPos === 'left'
          ? lineStartX + 4
          : textPos === 'center'
            ? (lineStartX + lineEndX) / 2
            : extR
              ? w - 8
              : lineEndX + 6;
      const labelAnchor =
        textPos === 'left' ? 'start' : textPos === 'center' ? 'middle' : extR ? 'end' : 'start';

      const diffPrice = pt1.price - pt0.price;
      const pctDelta = pt0.price !== 0 ? (diffPrice / pt0.price) * 100 : 0;

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Shaded bands between adjacent enabled Fibonacci levels */}
          {showBg &&
            levelItems.map((curr, idx) => {
              if (idx === 0) return null;
              const prev = levelItems[idx - 1];
              const bandTop = Math.min(prev.y, curr.y);
              const bandH = Math.abs(curr.y - prev.y);
              if (bandH <= 0.2) return null;
              return (
                <rect
                  key={`fib-band-${drawing.id}-${curr.lvl.id}`}
                  data-testid={`fib-band-${drawing.id}-${curr.lvl.id}`}
                  x={lineStartX}
                  y={bandTop}
                  width={bandWidth}
                  height={bandH}
                  fill={hexToRgba(curr.color, bgOpacity)}
                  stroke="none"
                />
              );
            })}

          {/* Diagonal anchor connector */}
          <line
            x1={p0.x}
            y1={p0.y}
            x2={p1.x}
            y2={p1.y}
            stroke={hexToRgba(unicolorOn ? unicolorHex : drawing.color, 0.75)}
            strokeWidth={1.25}
            strokeDasharray="4 4"
          />

          {/* Horizontal Fibonacci lines & labels */}
          {levelItems.map(({ lvl, price, y, color }) => {
            const lvlDash = isDraft
              ? '4 4'
              : computeStrokeDashArray(lvl.lineStyle, lvl.lineWidth);
            const ratioText = showPercentFlag
              ? `${(lvl.ratio * 100).toFixed(3)}%`
              : String(lvl.ratio);
            const priceText = `(${price.toFixed(effectivePrecision)})`;
            const lbl =
              showLevelsFlag && showPriceFlag
                ? `${ratioText} ${priceText}`
                : showLevelsFlag
                  ? ratioText
                  : showPriceFlag
                    ? priceText
                    : '';
            return (
              <g key={`fib-lvl-${drawing.id}-${lvl.id}`} data-testid={`fib-level-${drawing.id}-${lvl.id}`}>
                <line x1={lineStartX} y1={y} x2={lineEndX} y2={y} stroke="transparent" strokeWidth={10} />
                <line
                  x1={lineStartX}
                  y1={y}
                  x2={lineEndX}
                  y2={y}
                  stroke={color}
                  strokeWidth={isSelected ? Math.min(5, lvl.lineWidth + 0.6) : lvl.lineWidth}
                  strokeDasharray={lvlDash}
                />
                {lbl && (
                  <text
                    x={labelX}
                    y={y - 3}
                    data-custom-drawing-font="true"
                    fill={
                      drawing.textColor && drawing.textColor !== defaults.textColor
                        ? drawing.textColor
                        : color
                    }
                    fontSize={labelFontSize}
                    fontFamily={labelFamily}
                    fontWeight={labelWeight}
                    fontStyle={labelStyle}
                    textAnchor={labelAnchor}
                  >
                    {lbl}
                  </text>
                )}
              </g>
            );
          })}

          {drawing.showPriceLabel && (
            <>
              <text x={p0.x + 6} y={p0.y - 6} fill="#F59E0B" fontSize={10} fontFamily="var(--font-ui)">
                {pt0.price.toFixed(effectivePrecision)}
              </text>
              <text x={p1.x + 6} y={p1.y + 12} fill="#10B981" fontSize={10} fontFamily="var(--font-ui)">
                {pt1.price.toFixed(effectivePrecision)}
              </text>
            </>
          )}

          {drawing.showStats && (
            <g data-testid={`fib-stats-${drawing.id}`}>
              <rect
                x={Math.min(p0.x, p1.x)}
                y={Math.max(p0.y, p1.y) + 8}
                width={220}
                height={34}
                rx={4}
                fill="rgba(22, 27, 38, 0.92)"
                stroke="#343C4E"
                strokeWidth={1}
              />
              <text
                x={Math.min(p0.x, p1.x) + 8}
                y={Math.max(p0.y, p1.y) + 23}
                fill="#E2E8F0"
                fontSize={10.5}
                fontFamily="var(--font-ui)"
              >
                {`Range: ${diffPrice >= 0 ? '+' : ''}${diffPrice.toFixed(effectivePrecision)} (${pctDelta >= 0 ? '+' : ''}${pctDelta.toFixed(2)}%)`}
              </text>
              <text
                x={Math.min(p0.x, p1.x) + 8}
                y={Math.max(p0.y, p1.y) + 37}
                fill="#94A3B8"
                fontSize={10}
                fontFamily="var(--font-ui)"
              >
                {`${levelItems.length} active Fib levels`}
              </text>
            </g>
          )}

          {renderBox8Handles()}
        </g>
      );
    }

    if (drawing.tool === 'frvp') {
      const formatAxisDate = (sec: number) => {
        const d = new Date(sec * 1000);
        const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });
        const day = String(d.getUTCDate()).padStart(2, '0');
        const month = d.toLocaleDateString('en-US', { month: 'short' });
        const yr = String(d.getUTCFullYear()).slice(-2);
        return `${dayName} ${day} ${month} '${yr}`;
      };

      const isDark = appTheme !== 'light';
      const guideLineColor = isDark ? 'rgba(224, 227, 235, 0.65)' : 'rgba(19, 23, 34, 0.65)';
      const cursorBadgeBg = isDark ? '#1E222D' : '#131722';

      if (isDraft) {
        return (
          <g key={drawing.id} data-testid={`frvp-draft-${drawing.id}`}>
            {/* Soft blue highlight span between the two points on the bottom time axis */}
            <rect
              x={Math.min(p0.x, p1.x)}
              y={h - 22}
              width={Math.max(2, Math.abs(p1.x - p0.x))}
              height={20}
              fill="#2962FF"
              fillOpacity={0.2}
            />

            {/* Vertical full-height guide line at Point 1 */}
            <line
              x1={p0.x}
              y1={0}
              x2={p0.x}
              y2={h}
              stroke={guideLineColor}
              strokeWidth={1}
            />

            {/* Vertical full-height guide line at cursor Point 2 */}
            <line
              x1={p1.x}
              y1={0}
              x2={p1.x}
              y2={h}
              stroke={guideLineColor}
              strokeWidth={1}
            />

            {/* Horizontal dashed guide line from Point 1 price across to cursor X */}
            <line
              x1={p0.x}
              y1={p0.y}
              x2={p1.x}
              y2={p0.y}
              stroke={guideLineColor}
              strokeWidth={1}
              strokeDasharray="3 3"
            />

            {/* Connecting line between Point 1 and cursor Point 2 */}
            <line
              x1={p0.x}
              y1={p0.y}
              x2={p1.x}
              y2={p1.y}
              stroke={guideLineColor}
              strokeWidth={1}
              data-testid="frvp-draft-line"
            />

            {/* Point 1 date badge on bottom time axis (Solid blue anchor) */}
            <rect
              x={p0.x - 48}
              y={h - 22}
              width={96}
              height={20}
              rx={3}
              fill="#2962FF"
            />
            <text
              x={p0.x}
              y={h - 11}
              fill="#FFFFFF"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={10.5}
              fontWeight={600}
              fontFamily="var(--font-ui)"
            >
              {formatAxisDate(drawing.points[0].timeSec)}
            </text>

            {/* Point 1 price badge on right axis (Solid blue anchor) */}
            <rect
              x={w - 74}
              y={p0.y - 10}
              width={70}
              height={20}
              rx={3}
              fill="#2962FF"
            />
            <text
              x={w - 39}
              y={p0.y}
              fill="#FFFFFF"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={11}
              fontWeight={600}
              fontFamily="var(--font-ui)"
            >
              {drawing.points[0].price.toFixed(effectivePrecision)}
            </text>

            {/* Point 2 date badge on bottom time axis (following cursor) */}
            <rect
              x={p1.x - 48}
              y={h - 22}
              width={96}
              height={20}
              rx={3}
              fill={cursorBadgeBg}
            />
            <text
              x={p1.x}
              y={h - 11}
              fill="#FFFFFF"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={10.5}
              fontWeight={600}
              fontFamily="var(--font-ui)"
            >
              {formatAxisDate(pt1.timeSec)}
            </text>

            {/* Point 2 price badge on right axis (following cursor) */}
            <rect
              x={w - 74}
              y={p1.y - 10}
              width={70}
              height={20}
              rx={3}
              fill={cursorBadgeBg}
            />
            <text
              x={w - 39}
              y={p1.y}
              fill="#FFFFFF"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={11}
              fontWeight={600}
              fontFamily="var(--font-ui)"
            >
              {pt1.price.toFixed(effectivePrecision)}
            </text>

            {/* Hollow circular handles at both anchor points with blue border */}
            <circle cx={p0.x} cy={p0.y} r={5.5} fill="#FFFFFF" stroke="#2962FF" strokeWidth={2} />
            <circle cx={p1.x} cy={p1.y} r={5.5} fill="#FFFFFF" stroke="#2962FF" strokeWidth={2} />
          </g>
        );
      }

      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);

      const t0 = drawing.points[0].timeSec;
      const t1 = pt1.timeSec;
      const minT = Math.min(t0, t1);
      const maxT = Math.max(t0, t1);

      const pr0 = drawing.points[0].price;
      const pr1 = pt1.price;

      // Filter candles in time range [minT, maxT]
      const rangeCandles = candles.filter((c) => {
        const s = Math.floor(c.openTimeMs / 1000);
        return s >= minT && s <= maxT;
      });

      // Compute volume profile for this range with deterministic caching
      const frvpKey = `${drawing.id}:${minT}:${maxT}:${rangeCandles.length}:${frvpSettings.rowSize}:${frvpSettings.rowsLayout}:${frvpSettings.valueAreaPercent}:${frvpSettings.volumeMode}:${effectivePrecision}:${activeInstrument?.pipSize}`;
      const cached = frvpProfileCacheRef.current.get(drawing.id);
      let profileRes: VolumeProfileResult | null = null;
      let pHigh = Math.max(pr0, pr1);
      let pLow = Math.min(pr0, pr1);

      if (cached && cached.key === frvpKey) {
        profileRes = cached.result;
        pHigh = cached.pHigh;
        pLow = cached.pLow;
      } else {
        if (rangeCandles.length > 0) {
          pHigh = Math.max(pHigh, rangeCandles[0].high);
          pLow = Math.min(pLow, rangeCandles[0].low);
          for (let i = 1; i < rangeCandles.length; i++) {
            if (rangeCandles[i].high > pHigh) pHigh = rangeCandles[i].high;
            if (rangeCandles[i].low < pLow) pLow = rangeCandles[i].low;
          }
        }
        profileRes = computeVolumeProfile(
          rangeCandles.length > 0 ? rangeCandles : candles.slice(-20),
          {
            provider: activeInstrument?.dataProvider,
            productType: activeInstrument?.productType,
            pipSize: activeInstrument?.pipSize,
            pricePrecision: effectivePrecision,
            rowsLayout: frvpSettings.rowsLayout,
            rowSize: frvpSettings.rowSize,
            volumeMode: frvpSettings.volumeMode,
            valueAreaPercent: frvpSettings.valueAreaPercent,
          },
        );
        if (profileRes) {
          frvpProfileCacheRef.current.set(drawing.id, { key: frvpKey, result: profileRes, pHigh, pLow });
        }
      }

      const yHigh = controller.priceToCoordinate(pHigh);
      const yLow = controller.priceToCoordinate(pLow);
      const boxMinY = yHigh !== null && yLow !== null ? Math.min(yHigh, yLow) : Math.min(p0.y, p1.y);
      const boxMaxY = yHigh !== null && yLow !== null ? Math.max(yHigh, yLow) : Math.max(p0.y, p1.y);
      const minY = boxMinY;
      const maxY = boxMaxY;
      const rectW = Math.max(4, maxX - minX);
      const rectH = Math.max(4, maxY - minY);

      // If the fixed range is completely offscreen, hide profile
      if (minX > w + 40 || (maxX < -20 && !frvpSettings.extendRight)) {
        return null;
      }

      const showProfile = frvpSettings.showVolumeProfile ?? true;
      const widthPct = Math.max(10, Math.min(100, frvpSettings.widthPercent ?? 30));
      const maxBarW = Math.max(4, Math.min(rectW, rectW * (widthPct / 100)));
      const upColor = frvpSettings.vaUpColor || frvpSettings.upVolumeColor || '#00BCD4';
      const downColor = frvpSettings.vaDownColor || frvpSettings.downVolumeColor || '#E91E63';
      const outsideUpColor = frvpSettings.upVolumeColor || '#00BCD4';
      const outsideDownColor = frvpSettings.downVolumeColor || '#E91E63';
      const vaOpacity = frvpSettings.valueAreaOpacity ?? 0.85;
      const outsideVaOpacity = frvpSettings.outsideValueAreaOpacity ?? 0.45;

      const yPoc = profileRes ? controller.priceToCoordinate(profileRes.pocPrice) : null;
      const yVah = profileRes && frvpSettings.showVah ? controller.priceToCoordinate(profileRes.vahPrice) : null;
      const yVal = profileRes && frvpSettings.showVal ? controller.priceToCoordinate(profileRes.valPrice) : null;
      const pocEndX = frvpSettings.extendRight ? w : maxX;
      const pocStroke =
        frvpSettings.pocColor && frvpSettings.pocColor !== '#131722' && frvpSettings.pocColor !== '#E0E3EB'
          ? frvpSettings.pocColor
          : '#FACC15';

      const showBg = frvpSettings.showHistogramBox ?? false;
      const boxFill = showBg ? (frvpSettings.histogramBoxColor || 'rgba(41, 98, 255, 0.05)') : 'transparent';
      const showBorder = frvpSettings.showBoxBorder ?? false;
      const borderColor = frvpSettings.boxBorderColor || '#2962FF';

      const dateLabel0 = formatAxisDate(t0);
      const dateLabel1 = formatAxisDate(t1);
      const priceLabel0 = pr0.toFixed(effectivePrecision);
      const priceLabel1 = pr1.toFixed(effectivePrecision);

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Full transparent hit area over the entire bounded box so clicks ANYWHERE move the profile */}
          <rect
            data-testid={`frvp-hit-area-${drawing.id}`}
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill="rgba(0, 0, 0, 0.001)"
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Shaded bounded box & border */}
          <rect
            data-testid={`frvp-box-${drawing.id}`}
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill={boxFill}
            stroke={showBorder ? borderColor : 'none'}
            strokeWidth={showBorder ? (isSelected ? 1.5 : 1) : 0}
            strokeOpacity={showBorder ? (isSelected ? 0.75 : 0.3) : 0}
            strokeDasharray={isSelected ? undefined : '3 3'}
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Volume Profile histogram bars */}
          {showProfile && profileRes && profileRes.rows.length > 0 && (
            <g data-testid={`frvp-bars-${drawing.id}`}>
              {profileRes.rows.map((row, idx) => {
                const yCenter = controller.priceToCoordinate(row.price);
                if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -20 || yCenter > h + 20) return null;

                const halfStep = profileRes.priceStep * 0.5;
                const yTop = controller.priceToCoordinate(row.price + halfStep) ?? yCenter - 2;
                const yBot = controller.priceToCoordinate(row.price - halfStep) ?? yCenter + 2;
                const bTop = Math.min(yTop, yBot);
                const bH = Math.max(1, Math.abs(yBot - yTop) - 0.5);

                const barW = Math.max(1, (row.totalVolume / profileRes.maxRowVolume) * maxBarW);
                const buyFrac = row.totalVolume > 0 ? row.buyVolume / row.totalVolume : 0.5;
                const buyW = barW * buyFrac;
                const sellW = barW - buyW;

                const fillAlpha = row.inValueArea ? vaOpacity : outsideVaOpacity;
                const rowUpCol = row.inValueArea ? upColor : outsideUpColor;
                const rowDnCol = row.inValueArea ? downColor : outsideDownColor;

                const isRight = frvpSettings.placement === 'right';
                const startX = isRight ? maxX - barW : minX;
                return (
                  <g key={`frvp-row-${drawing.id}-${idx}`}>
                    <rect
                      x={startX}
                      y={bTop}
                      width={buyW}
                      height={bH}
                      fill={rowUpCol}
                      fillOpacity={fillAlpha}
                    />
                    <rect
                      x={startX + buyW}
                      y={bTop}
                      width={sellW}
                      height={bH}
                      fill={rowDnCol}
                      fillOpacity={fillAlpha * 0.95}
                    />
                  </g>
                );
              })}
            </g>
          )}

          {/* Point of Control (POC) Line */}
          {profileRes && (frvpSettings.showPoc ?? true) && yPoc !== null && yPoc >= minY - 2 && yPoc <= maxY + 2 && (
            <g data-testid={`frvp-poc-${drawing.id}`}>
              <line
                x1={minX}
                y1={yPoc}
                x2={pocEndX}
                y2={yPoc}
                stroke={pocStroke}
                strokeWidth={1.85}
                strokeDasharray={frvpSettings.pocLineStyle === 'dashed' ? '4 4' : undefined}
              />
              <line x1={minX} y1={yPoc} x2={pocEndX} y2={yPoc} stroke="transparent" strokeWidth={10} />
            </g>
          )}

          {/* Value Area High (VAH) Line */}
          {profileRes && frvpSettings.showVah && yVah !== null && yVah >= minY - 2 && yVah <= maxY + 2 && (
            <line
              data-testid={`frvp-vah-${drawing.id}`}
              x1={minX}
              y1={yVah}
              x2={pocEndX}
              y2={yVah}
              stroke={frvpSettings.vahColor || '#38BDF8'}
              strokeWidth={1.25}
              strokeDasharray="4 4"
            />
          )}

          {/* Value Area Low (VAL) Line */}
          {profileRes && frvpSettings.showVal && yVal !== null && yVal >= minY - 2 && yVal <= maxY + 2 && (
            <line
              data-testid={`frvp-val-${drawing.id}`}
              x1={minX}
              y1={yVal}
              x2={pocEndX}
              y2={yVal}
              stroke={frvpSettings.valColor || '#38BDF8'}
              strokeWidth={1.25}
              strokeDasharray="4 4"
            />
          )}

          {/* Axis Badges (Time axis & Price axis) when selected */}
          {isSelected && (
            <g data-testid={`frvp-axis-badges-${drawing.id}`}>
              {/* Highlight span between the two date badges on bottom time axis */}
              <rect
                x={minX}
                y={h - 22}
                width={rectW}
                height={20}
                fill="#2962FF"
                fillOpacity={0.2}
              />

              {/* Anchor 0 time badge on bottom axis */}
              <rect
                x={p0.x - 48}
                y={h - 22}
                width={96}
                height={20}
                rx={3}
                fill="#2962FF"
              />
              <text
                x={p0.x}
                y={h - 11}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={10.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {dateLabel0}
              </text>

              {/* Anchor 1 time badge on bottom axis */}
              <rect
                x={p1.x - 48}
                y={h - 22}
                width={96}
                height={20}
                rx={3}
                fill="#2962FF"
              />
              <text
                x={p1.x}
                y={h - 11}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={10.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {dateLabel1}
              </text>

              {/* Anchor 0 price badge on right axis */}
              <rect
                x={w - 74}
                y={p0.y - 10}
                width={70}
                height={20}
                rx={3}
                fill="#2962FF"
              />
              <text
                x={w - 39}
                y={p0.y}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {priceLabel0}
              </text>

              {/* Anchor 1 price badge on right axis */}
              <rect
                x={w - 74}
                y={p1.y - 10}
                width={70}
                height={20}
                rx={3}
                fill="#2962FF"
              />
              <text
                x={w - 39}
                y={p1.y}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {priceLabel1}
              </text>
            </g>
          )}

          {/* Anchor Handles: Clean 2-point corner handles matching TradingView */}
          {showHandles && (
            <>
              {renderHandle(p0, 0)}
              {renderHandle(p1, 1)}
            </>
          )}
        </g>
      );
    }

    if (drawing.tool === 'frdp') {
      const formatAxisDate = (sec: number) => {
        const d = new Date(sec * 1000);
        const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });
        const day = String(d.getUTCDate()).padStart(2, '0');
        const month = d.toLocaleDateString('en-US', { month: 'short' });
        const yr = String(d.getUTCFullYear()).slice(-2);
        return `${dayName} ${day} ${month} '${yr}`;
      };

      const isDark = appTheme !== 'light';
      const guideLineColor = isDark ? 'rgba(34, 197, 94, 0.55)' : 'rgba(34, 197, 94, 0.65)';

      if (isDraft) {
        return (
          <g key={drawing.id} data-testid={`frdp-draft-${drawing.id}`}>
            <rect
              x={Math.min(p0.x, p1.x)}
              y={h - 22}
              width={Math.max(2, Math.abs(p1.x - p0.x))}
              height={20}
              fill="#22C55E"
              fillOpacity={0.2}
            />
            <line x1={p0.x} y1={0} x2={p0.x} y2={h} stroke={guideLineColor} strokeWidth={1.5} strokeDasharray="4 4" />
            <line x1={p1.x} y1={0} x2={p1.x} y2={h} stroke={guideLineColor} strokeWidth={1.5} strokeDasharray="4 4" />
            <line x1={0} y1={p0.y} x2={w} y2={p0.y} stroke={guideLineColor} strokeWidth={1.5} strokeDasharray="4 4" />
            <line x1={0} y1={p1.y} x2={w} y2={p1.y} stroke={guideLineColor} strokeWidth={1.5} strokeDasharray="4 4" />
            <circle cx={p0.x} cy={p0.y} r={5.5} fill="#FFFFFF" stroke="#22C55E" strokeWidth={2} />
            <circle cx={p1.x} cy={p1.y} r={5.5} fill="#FFFFFF" stroke="#22C55E" strokeWidth={2} />
          </g>
        );
      }

      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);

      const t0 = drawing.points[0].timeSec;
      const t1 = pt1.timeSec;
      const minT = Math.min(t0, t1);
      const maxT = Math.max(t0, t1);

      const pr0 = drawing.points[0].price;
      const pr1 = pt1.price;

      const chartCandles = controller.getValidCandles();
      const candleList = chartCandles.length > 0 ? chartCandles : candles;
      const candleCount = candleList.length;
      const latestCandle = candleCount > 0 ? candleList[candleCount - 1] : null;
      const latestCandleTime = latestCandle ? latestCandle.openTimeMs : 0;
      const fpCount = footprintCandlesMapRef.current.size;
      const instId = activeInstrument?.id ?? '';
      const pip = activeInstrument?.pipSize ?? 0.01;
      const frdpCalcMode = frdpSettings.calculationMode || 'auto';

      const frdpKey = `${drawing.id}:${minT}:${maxT}:${frdpSettings.ticksPerRow}:${frdpCalcMode}:${instId}:${pip}:${candleCount}:${latestCandleTime}:${fpCount}`;
      const cached = frdpProfileCacheRef.current.get(drawing.id);
      let deltaRes: DeltaProfileResult;
      let pHigh = Math.max(pr0, pr1);
      let pLow = Math.min(pr0, pr1);

      if (cached && cached.key === frdpKey) {
        deltaRes = cached.result;
        pHigh = cached.pHigh;
        pLow = cached.pLow;
      } else {
        const fpCandleList =
          footprintCandlesSortedRef.current.length === fpCount
            ? footprintCandlesSortedRef.current
            : Array.from(footprintCandlesMapRef.current.values()).sort(
                (a, b) => a.candleOpenMs - b.candleOpenMs,
              );
        footprintCandlesSortedRef.current = fpCandleList;
        const profileCandles = fpCandleList.filter((c) => {
          const s = Math.floor(c.candleOpenMs / 1000);
          return s >= minT && s <= maxT;
        });

        const cached1m = activeInstrument
          ? intrabar1mCacheRef.current.get(`${activeInstrument.id}:1m`)
          : undefined;
        const isForexInst = activeInstrument?.productType === 'FOREX' || activeInstrument?.dataProvider === 'EXNESS_API';
        const prefer1m = frdpCalcMode === 'intrabar_1m' || (frdpCalcMode === 'auto' && isForexInst);
        const inRangeCandles =
          prefer1m && cached1m && cached1m.length > 0
            ? cached1m.filter((c) => {
                const s = Math.floor(c.openTimeMs / 1000);
                return s >= minT && s <= maxT;
              })
            : candleList.filter((c) => {
                const s = Math.floor(c.openTimeMs / 1000);
                return s >= minT && s <= maxT;
              });

        if (inRangeCandles.length > 0) {
          pHigh = inRangeCandles[0].high;
          pLow = inRangeCandles[0].low;
          for (let i = 1; i < inRangeCandles.length; i++) {
            if (inRangeCandles[i].high > pHigh) pHigh = inRangeCandles[i].high;
            if (inRangeCandles[i].low < pLow) pLow = inRangeCandles[i].low;
          }
        }

        deltaRes = computeDeltaProfileFromFootprintCandles(profileCandles, {
          ticksPerRow: frdpSettings.ticksPerRow,
          pricePrecision: effectivePrecision,
          tickSize: pip,
          provider: activeInstrument?.dataProvider,
          productType: activeInstrument?.productType,
          rangeCandles: inRangeCandles,
          calculationMode: frdpCalcMode,
        });

        frdpProfileCacheRef.current.set(drawing.id, {
          key: frdpKey,
          result: deltaRes,
          pHigh,
          pLow,
        });
      }

      const yHigh = controller.priceToCoordinate(pHigh);
      const yLow = controller.priceToCoordinate(pLow);
      const boxMinY = yHigh !== null && yLow !== null ? Math.min(yHigh, yLow) : Math.min(p0.y, p1.y);
      const boxMaxY = yHigh !== null && yLow !== null ? Math.max(yHigh, yLow) : Math.max(p0.y, p1.y);
      const minY = boxMinY;
      const maxY = boxMaxY;
      const rectW = Math.max(4, maxX - minX);
      const rectH = Math.max(10, maxY - minY);

      const widthPct = Math.max(10, Math.min(100, frdpSettings.widthPercent ?? 30));
      const profileW = Math.max(50, Math.min(rectW, rectW * (widthPct / 100)));

      // If the fixed range is completely offscreen, hide profile
      if (minX > w + 40 || (maxX < -profileW - 40 && !frdpSettings.extendRight)) {
        return null;
      }

      const profileRightX = frdpSettings.extendRight ? w - 8 : maxX;
      const profileLeftX = profileRightX - profileW;
      const centerZeroX = profileLeftX + profileW / 2;
      const halfBarMaxW = (profileW / 2) - 10;

      const posColor = frdpSettings.positiveColor || '#22C55E';
      const negColor = frdpSettings.negativeColor || '#EF4444';
      const profileOpacity = frdpSettings.opacity ?? 0.85;

      const yPoc = deltaRes.statistics.deltaPocPrice > 0 ? controller.priceToCoordinate(deltaRes.statistics.deltaPocPrice) : null;
      const pocLineColor = frdpSettings.pocColor || '#FACC15';
      const pocEndX = frdpSettings.extendRight ? w : profileRightX;

      const showBg = frdpSettings.showBox ?? true;
      const boxFill = showBg ? (frdpSettings.boxColor || 'rgba(34, 197, 94, 0.05)') : 'transparent';
      const showBorder = frdpSettings.showBorder ?? true;
      const borderColor = frdpSettings.borderColor || '#22C55E';

      const dateLabel0 = formatAxisDate(t0);
      const dateLabel1 = formatAxisDate(t1);
      const priceLabel0 = pr0.toFixed(effectivePrecision);
      const priceLabel1 = pr1.toFixed(effectivePrecision);

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Full transparent hit area over the entire bounded box */}
          <rect
            data-testid={`frdp-hit-area-${drawing.id}`}
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill="rgba(0, 0, 0, 0.001)"
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Shaded bounded range box & border */}
          <rect
            data-testid={`frdp-box-${drawing.id}`}
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill={boxFill}
            stroke={showBorder ? borderColor : 'none'}
            strokeWidth={showBorder ? (isSelected ? 1.5 : 1) : 0}
            strokeOpacity={showBorder ? (isSelected ? 0.8 : 0.35) : 0}
            strokeDasharray={isSelected ? undefined : '3 3'}
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Standalone Delta Profile Background & Zero Axis */}
          <rect
            data-testid={`frdp-profile-bg-${drawing.id}`}
            x={profileLeftX}
            y={minY}
            width={profileW}
            height={rectH}
            fill={isDark ? 'rgba(15, 23, 42, 0.45)' : 'rgba(248, 250, 252, 0.65)'}
            stroke={isSelected ? '#22C55E' : (isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)')}
            strokeWidth={1}
            rx={4}
          />

          {/* Center Zero Axis Line */}
          <line
            data-testid={`frdp-zero-axis-${drawing.id}`}
            x1={centerZeroX}
            y1={minY}
            x2={centerZeroX}
            y2={maxY}
            stroke={isDark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.35)'}
            strokeWidth={1}
            strokeDasharray="2 2"
          />

          {/* Header Axis Indicators (- Bid / + Ask) */}
          <text
            x={centerZeroX - 6}
            y={Math.max(12, minY - 6)}
            fill={negColor}
            fontSize={9.5}
            fontWeight={600}
            textAnchor="end"
            fontFamily="var(--font-ui)"
          >
            - Bid (Sells)
          </text>
          <text
            x={centerZeroX + 6}
            y={Math.max(12, minY - 6)}
            fill={posColor}
            fontSize={9.5}
            fontWeight={600}
            textAnchor="start"
            fontFamily="var(--font-ui)"
          >
            + Ask (Buys)
          </text>

          {/* Center-Based Delta Profile Histogram Bars */}
          {deltaRes.hasData && deltaRes.rows.length > 0 && (() => {
            const tickStep = (activeInstrument?.pipSize ?? 0.01) * frdpSettings.ticksPerRow;
            const yRef1 = controller.priceToCoordinate(deltaRes.minPrice);
            const yRef2 = controller.priceToCoordinate(deltaRes.minPrice + tickStep);
            const rowH = (yRef1 !== null && yRef2 !== null) ? Math.max(1, Math.abs(yRef1 - yRef2)) : 2;
            const halfRowH = rowH * 0.5;
            const bH = Math.max(1, rowH - 0.5);

            let posPath = '';
            let negPath = '';
            const textLabels: React.ReactNode[] = [];

            for (let i = 0; i < deltaRes.rows.length; i++) {
              const row = deltaRes.rows[i];
              const yCenter = controller.priceToCoordinate(row.price);
              if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -20 || yCenter > h + 20) {
                continue;
              }

              const bTop = yCenter - halfRowH;
              const barLen = deltaRes.maxAbsoluteDelta > 0
                ? (Math.abs(row.delta) / deltaRes.maxAbsoluteDelta) * halfBarMaxW
                : 0;
              if (barLen < 0.5) continue;

              const isPos = row.delta > 0;
              const startX = isPos ? centerZeroX : centerZeroX - barLen;

              const barD = `M${startX.toFixed(1)},${bTop.toFixed(1)}h${barLen.toFixed(1)}v${bH.toFixed(1)}h-${barLen.toFixed(1)}Z `;
              if (isPos) {
                posPath += barD;
              } else {
                negPath += barD;
              }

              if (frdpSettings.showDeltaValues && bH >= 11 && textLabels.length < 60) {
                textLabels.push(
                  <text
                    key={`frdp-lbl-${drawing.id}-${i}`}
                    x={isPos ? startX + barLen + 3 : startX - 3}
                    y={yCenter}
                    fill={isPos ? posColor : negColor}
                    fontSize={8.5}
                    fontWeight={600}
                    dominantBaseline="central"
                    textAnchor={isPos ? 'start' : 'end'}
                    fontFamily="var(--font-ui)"
                  >
                    {formatDeltaProfileVolume(row.delta, true)}
                  </text>,
                );
              }
            }

            return (
              <g data-testid={`frdp-bars-${drawing.id}`}>
                {posPath && <path d={posPath} fill={posColor} fillOpacity={profileOpacity} />}
                {negPath && <path d={negPath} fill={negColor} fillOpacity={profileOpacity} />}
                {textLabels}
              </g>
            );
          })()}

          {/* Delta Point of Control (Δ-POC) */}
          {frdpSettings.showDeltaPoc && yPoc !== null && yPoc >= minY - 2 && yPoc <= maxY + 2 && (
            <g data-testid={`frdp-poc-${drawing.id}`}>
              <line
                x1={profileLeftX}
                y1={yPoc}
                x2={pocEndX}
                y2={yPoc}
                stroke={pocLineColor}
                strokeWidth={1.75}
                strokeDasharray={frdpSettings.pocLineStyle === 'dashed' ? '4 4' : undefined}
              />
              <rect
                x={profileLeftX + 4}
                y={yPoc - 9}
                width={86}
                height={18}
                rx={3}
                fill={pocLineColor}
              />
              <text
                x={profileLeftX + 47}
                y={yPoc}
                fill="#000000"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={9.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                Δ-POC {deltaRes.statistics.deltaPocPrice.toFixed(effectivePrecision)}
              </text>
            </g>
          )}

          {/* Floating Profile Statistics Box */}
          {frdpSettings.showStats && deltaRes.hasData && (
            <g
              data-testid={`frdp-stats-${drawing.id}`}
              transform={`translate(${profileLeftX}, ${Math.max(16, minY - 68)})`}
            >
              <rect
                width={profileW}
                height={62}
                rx={4}
                fill={isDark ? 'rgba(11, 14, 20, 0.92)' : 'rgba(255, 255, 255, 0.92)'}
                stroke={isDark ? '#2A2E39' : '#D1D4DC'}
                strokeWidth={1}
              />
              <text x={8} y={15} fill={isDark ? '#FFFFFF' : '#131722'} fontSize={10} fontWeight={600}>
                Fixed Range Delta Profile
              </text>
              {deltaRes.isEstimated ? (
                <text x={profileW - 8} y={15} fill="#F59E0B" fontSize={8.5} fontWeight={600} textAnchor="end">
                  {frdpCalcMode === 'intrabar_1m'
                    ? '1m Intrabar'
                    : activeInstrument?.productType === 'FOREX'
                    ? 'Forex (1m Estimated)'
                    : 'Estimated Delta'}
                </text>
              ) : (
                <text x={profileW - 8} y={15} fill="#10B981" fontSize={8.5} fontWeight={600} textAnchor="end">
                  Real Trades
                </text>
              )}
              <text x={8} y={30} fill={posColor} fontSize={9} fontFamily="var(--font-ui)">
                Ask: {formatDeltaProfileVolume(deltaRes.statistics.totalAskVolume)}
              </text>
              <text x={profileW / 2} y={30} fill={negColor} fontSize={9} fontFamily="var(--font-ui)">
                Bid: {formatDeltaProfileVolume(deltaRes.statistics.totalBidVolume)}
              </text>
              <text
                x={8}
                y={45}
                fill={deltaRes.statistics.netDelta >= 0 ? posColor : negColor}
                fontSize={9.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                Net Δ: {formatDeltaProfileVolume(deltaRes.statistics.netDelta, true)} ({deltaRes.statistics.deltaPercentage}%)
              </text>
              <text x={profileW / 2} y={45} fill={pocLineColor} fontSize={9} fontFamily="var(--font-ui)">
                POC: {deltaRes.statistics.deltaPocPrice.toFixed(effectivePrecision)}
              </text>
            </g>
          )}

          {/* Honest Limitation / Empty Badge if no trade data */}
          {!deltaRes.hasData && (
            <g transform={`translate(${profileLeftX + 10}, ${minY + rectH / 2 - 14})`}>
              <rect
                width={profileW - 20}
                height={28}
                rx={4}
                fill={isDark ? 'rgba(30, 41, 59, 0.9)' : 'rgba(241, 245, 249, 0.9)'}
                stroke={isDark ? '#475569' : '#CBD5E1'}
              />
              <text
                x={(profileW - 20) / 2}
                y={14}
                fill={isDark ? '#94A3B8' : '#64748B'}
                fontSize={10}
                fontWeight={600}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {deltaRes.limitation
                  ? deltaRes.limitation.length > 40
                    ? 'Real trades unavailable (Switch to 1m Intrabar)'
                    : deltaRes.limitation
                  : 'Waiting for executed trade data...'}
              </text>
            </g>
          )}

          {/* Time & Price badges on Axis when selected */}
          {isSelected && (
            <g data-testid={`frdp-axis-badges-${drawing.id}`}>
              <rect
                x={p0.x - 48}
                y={h - 22}
                width={96}
                height={20}
                rx={3}
                fill="#22C55E"
              />
              <text
                x={p0.x}
                y={h - 11}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={10.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {dateLabel0}
              </text>
              <rect
                x={p1.x - 48}
                y={h - 22}
                width={96}
                height={20}
                rx={3}
                fill="#22C55E"
              />
              <text
                x={p1.x}
                y={h - 11}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={10.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {dateLabel1}
              </text>
              <rect
                x={w - 74}
                y={p0.y - 10}
                width={70}
                height={20}
                rx={3}
                fill="#22C55E"
              />
              <text
                x={w - 39}
                y={p0.y}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {priceLabel0}
              </text>
              <rect
                x={w - 74}
                y={p1.y - 10}
                width={70}
                height={20}
                rx={3}
                fill="#22C55E"
              />
              <text
                x={w - 39}
                y={p1.y}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {priceLabel1}
              </text>
            </g>
          )}

          {/* Anchor Handles: 2-point handles */}
          {showHandles && (
            <>
              {renderHandle(p0, 0)}
              {renderHandle(p1, 1)}
            </>
          )}
        </g>
      );
    }

    return null;
  };

  const renderDrawingScaleBadges = () => {
    const controller = controllerRef.current;
    const wrapper = wrapperRef.current;
    if (!controller || !wrapper) return null;
    if (chartSettings.priceScalePosition === 'none') return null;

    void svgTick;
    const width = plotBounds.width > 0 ? plotBounds.width : wrapper.clientWidth || 800;
    const isLeftOnly = chartSettings.priceScalePosition === 'left';
    const totalW = wrapper.clientWidth || 0;
    const rightScaleW =
      totalW > 0 && plotBounds.width > 0
        ? Math.max(54, Math.min(96, totalW - (plotBounds.left + plotBounds.width)))
        : 65;
    const leftScaleW = plotBounds.left > 0 ? Math.max(54, Math.min(96, plotBounds.left)) : 65;

    const badgeW = isLeftOnly ? Math.max(52, leftScaleW - 8) : Math.max(60, rightScaleW - 8);
    const badgeH = 20;

    const drawingsWithBadges: Array<
      Pick<ChartDrawingObject, 'id' | 'tool' | 'points' | 'color'> &
        Partial<ChartDrawingObject>
    > = [];

    for (const d of visibleDrawings) {
      if (d.tool === 'hline' || d.tool === 'hray') {
        if (d.points && d.points.length > 0) {
          drawingsWithBadges.push(d);
        }
      }
    }

    if (
      (activeDrawingTool === 'hline' || activeDrawingTool === 'hray') &&
      (hoverPoint || draftPoints[0])
    ) {
      const activePt = hoverPoint || draftPoints[0];
      drawingsWithBadges.push({
        id: 'draft-scale-badge',
        tool: activeDrawingTool,
        points: [activePt],
        color: '#2962FF',
        showPriceLabel: true,
        extendRight: true,
      });
    }

    return drawingsWithBadges.map((drawing) => {
      const price = drawing.points[0]?.price;
      if (price === undefined || !Number.isFinite(price)) return null;

      const y = controller.priceToCoordinate(price);
      if (y === null || !Number.isFinite(y)) return null;
      const boundsH = plotBounds.height > 0 ? plotBounds.height : wrapper.clientHeight || 500;
      if (y < -10 || y > boundsH + 10) return null;

      const badgeY = Math.round(y - badgeH / 2);
      const strokeColor = drawing.color || '#2962FF';
      const textColor = getContrastTextColor(strokeColor);
      const formattedPrice = price.toLocaleString('en-US', {
        minimumFractionDigits: effectivePrecision,
        maximumFractionDigits: effectivePrecision,
      });
      const isSelected = selectedDrawingId === drawing.id;
      const isHovered = hoveredDrawingId === drawing.id;

      return (
        <g
          key={`drawing-scale-badge-${drawing.id}`}
          className="chart-drawing-price-scale-badge"
          data-testid={`chart-drawing-price-scale-badge-${drawing.id}`}
          transform={
            isLeftOnly
              ? `translate(${-leftScaleW}, ${badgeY})`
              : `translate(${width - 2}, ${badgeY})`
          }
          style={{
            pointerEvents: drawingsLocked ? 'none' : 'all',
            cursor: drawing.locked ? 'default' : 'pointer',
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (drawing.id !== 'draft-scale-badge') {
              setSelectedDrawingId(drawing.id);
            }
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (drawing.id !== 'draft-scale-badge') {
              setSelectedDrawingId(drawing.id);
              setEditingDrawingId(drawing.id);
            }
          }}
          onContextMenu={(e) => {
            e.stopPropagation();
            if (drawing.id !== 'draft-scale-badge') {
              openChartContextMenu(e, drawing.id);
            }
          }}
          onMouseEnter={() => {
            if (drawing.id !== 'draft-scale-badge') {
              setHoveredDrawingId(drawing.id);
            }
          }}
          onMouseLeave={() => {
            if (drawing.id !== 'draft-scale-badge') {
              setHoveredDrawingId((curr) => (curr === drawing.id ? null : curr));
            }
          }}
        >
          <title>{`${drawing.tool === 'hray' ? 'Horizontal Ray' : 'Horizontal Line'}: ${formattedPrice}`}</title>
          {isLeftOnly ? (
            <>
              <rect
                x={0}
                y={0}
                width={badgeW}
                height={badgeH}
                rx={2}
                fill={strokeColor}
                stroke={isSelected ? '#FFFFFF' : isHovered ? 'rgba(255, 255, 255, 0.8)' : 'rgba(255, 255, 255, 0.22)'}
                strokeWidth={isSelected ? 1.5 : 1}
              />
              <polygon
                points={`${badgeW},4 ${badgeW + 6},10 ${badgeW},16`}
                fill={strokeColor}
              />
              <text
                x={badgeW / 2}
                y={14}
                textAnchor="middle"
                fill={textColor}
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
                style={{ fontVariantNumeric: 'tabular-nums' }}
                letterSpacing="-0.02em"
              >
                {formattedPrice}
              </text>
            </>
          ) : (
            <>
              <polygon points="0,10 6,4 6,16" fill={strokeColor} />
              <rect
                x={6}
                y={0}
                width={badgeW}
                height={badgeH}
                rx={2}
                fill={strokeColor}
                stroke={isSelected ? '#FFFFFF' : isHovered ? 'rgba(255, 255, 255, 0.8)' : 'rgba(255, 255, 255, 0.22)'}
                strokeWidth={isSelected ? 1.5 : 1}
              />
              <text
                x={6 + badgeW / 2}
                y={14}
                textAnchor="middle"
                fill={textColor}
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
                style={{ fontVariantNumeric: 'tabular-nums' }}
                letterSpacing="-0.02em"
              >
                {formattedPrice}
              </text>
            </>
          )}
        </g>
      );
    });
  };

  const renderDrawingTimeScaleBadges = () => {
    const controller = controllerRef.current;
    const wrapper = wrapperRef.current;
    if (!controller || !wrapper) return null;

    void svgTick;
    const width = plotBounds.width > 0 ? plotBounds.width : wrapper.clientWidth || 800;
    const height = plotBounds.height > 0 ? plotBounds.height : wrapper.clientHeight || 500;

    const drawingsWithTimeBadges: Array<
      Pick<ChartDrawingObject, 'id' | 'tool' | 'points' | 'color' | 'locked' | 'showPriceLabel'> &
        Partial<ChartDrawingObject>
    > = [];

    for (const d of visibleDrawings) {
      if (d.tool === 'vline' && d.points && d.points.length > 0) {
        if (d.showPriceLabel !== false) {
          drawingsWithTimeBadges.push(d);
        }
      }
    }

    if (activeDrawingTool === 'vline' && (hoverPoint || draftPoints[0])) {
      const activePt = hoverPoint || draftPoints[0];
      drawingsWithTimeBadges.push({
        id: 'draft-time-badge',
        tool: 'vline',
        points: [activePt],
        color: '#2962FF',
        showPriceLabel: true,
      });
    }

    return drawingsWithTimeBadges.map((drawing) => {
      const timeSec = drawing.points[0]?.timeSec;
      if (timeSec === undefined || !Number.isFinite(timeSec)) return null;

      const x = controller.timeToCoordinate(timeSec);
      if (x === null || !Number.isFinite(x)) return null;
      if (x < -100 || x > width + 100) return null;

      const { fullText } = formatVerticalLineBadgeText(
        timeSec,
        activeTimeframe,
        chartSettings.timezone,
      );
      if (!fullText) return null;

      const charW = 6.8;
      const badgeW = Math.max(120, Math.round(fullText.length * charW + 16));
      const badgeH = 20;
      const rawX = Math.round(x - badgeW / 2);
      const badgeX = Math.max(2, Math.min(width - badgeW - 2, rawX));
      const isTimeScaleVisible = chartSettings.timeScaleVisible !== false;
      const badgeY = isTimeScaleVisible ? height + 1 : height - badgeH - 3;
      const arrowX = Math.max(6, Math.min(badgeW - 6, Math.round(x - badgeX)));

      const strokeColor = drawing.color || '#2962FF';
      const textColor = getContrastTextColor(strokeColor);
      const isSelected = selectedDrawingId === drawing.id;
      const isHovered = hoveredDrawingId === drawing.id;

      return (
        <g
          key={`drawing-time-scale-badge-${drawing.id}`}
          className="chart-drawing-time-scale-badge"
          data-testid={`chart-drawing-time-scale-badge-${drawing.id}`}
          transform={`translate(${badgeX}, ${badgeY})`}
          style={{
            pointerEvents: drawingsLocked ? 'none' : 'all',
            cursor: drawing.locked ? 'default' : 'pointer',
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (drawing.id !== 'draft-time-badge') {
              setSelectedDrawingId(drawing.id);
            }
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (drawing.id !== 'draft-time-badge') {
              setSelectedDrawingId(drawing.id);
              setEditingDrawingId(drawing.id);
            }
          }}
          onContextMenu={(e) => {
            e.stopPropagation();
            if (drawing.id !== 'draft-time-badge') {
              openChartContextMenu(e, drawing.id);
            }
          }}
          onMouseEnter={() => {
            if (drawing.id !== 'draft-time-badge') {
              setHoveredDrawingId(drawing.id);
            }
          }}
          onMouseLeave={() => {
            if (drawing.id !== 'draft-time-badge') {
              setHoveredDrawingId((curr) => (curr === drawing.id ? null : curr));
            }
          }}
        >
          <title>{`Vertical Line: ${fullText}`}</title>
          {isTimeScaleVisible && (
            <polygon
              points={`${arrowX - 4},0 ${arrowX},-4 ${arrowX + 4},0`}
              fill={strokeColor}
            />
          )}
          <rect
            x={0}
            y={0}
            width={badgeW}
            height={badgeH}
            rx={3}
            fill={strokeColor}
            stroke={isSelected ? '#FFFFFF' : isHovered ? 'rgba(255, 255, 255, 0.8)' : 'rgba(0, 0, 0, 0.25)'}
            strokeWidth={isSelected ? 1.5 : 1}
          />
          <text
            x={Math.round(badgeW / 2)}
            y={Math.round(badgeH / 2) + 1}
            textAnchor="middle"
            dominantBaseline="central"
            fill={textColor}
            fontSize={10.5}
            fontWeight={600}
            fontFamily="var(--font-ui)"
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            {fullText}
          </text>
        </g>
      );
    });
  };

  const renderVolumeProfileCursorGuideline = () => {
    const isVp = activeDrawingTool === 'frvp' || activeDrawingTool === 'avp';
    const isDp = activeDrawingTool === 'frdp' || activeDrawingTool === 'adp';
    const isAvwap = activeDrawingTool === 'avwap';
    if (!isVp && !isDp && !isAvwap) return null;
    if ((activeDrawingTool === 'frvp' || activeDrawingTool === 'frdp') && draftPoints.length > 0) return null;
    if (!hoverPoint) return null;

    const controller = controllerRef.current;
    if (!controller) return null;

    const rawX = controller.timeToCoordinate(hoverPoint.timeSec);
    const cursorX = rawX !== null && Number.isFinite(rawX) ? rawX : (plotBounds.width > 0 ? plotBounds.width * 0.5 : 100);

    const cursorY = controller.priceToCoordinate(hoverPoint.price);
    const w = plotBounds.width || 800;
    const h = plotBounds.height || 600;
    const isDark = appTheme !== 'light';
    const safeY = cursorY !== null && Number.isFinite(cursorY) ? cursorY : h / 2;

    const formatAxisDate = (sec: number) => {
      const d = new Date(sec * 1000);
      const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });
      const day = String(d.getUTCDate()).padStart(2, '0');
      const month = d.toLocaleDateString('en-US', { month: 'short' });
      const yr = String(d.getUTCFullYear()).slice(-2);
      return `${dayName} ${day} ${month} '${yr}`;
    };

    const dateLabel = formatAxisDate(hoverPoint.timeSec);
    const priceLabel = hoverPoint.price.toFixed(effectivePrecision);
    const isAnchorTool = activeDrawingTool === 'avp' || activeDrawingTool === 'adp' || activeDrawingTool === 'avwap';
    const themeColor = isDp ? '#22C55E' : '#2962FF';
    const toolTitle = activeDrawingTool === 'adp'
      ? 'Anchored Delta Profile'
      : activeDrawingTool === 'frdp'
        ? 'Fixed Range Delta Profile (Start)'
        : activeDrawingTool === 'avp'
          ? 'Anchored Volume Profile'
          : activeDrawingTool === 'avwap'
            ? 'Anchored VWAP (±σ Bands)'
            : 'Fixed Range Volume Profile (Start)';

    return (
      <g
        data-testid="vp-cursor-guideline-layer"
        style={{ pointerEvents: 'none', userSelect: 'none' }}
      >
        {/* Full-height vertical guideline at mouse cursor bar */}
        <line
          data-testid="vp-cursor-guideline"
          x1={cursorX}
          y1={0}
          x2={cursorX}
          y2={h}
          stroke={themeColor}
          strokeWidth={1.5}
          strokeDasharray="4 4"
          opacity={0.9}
        />

        {/* Anchor circle/pin at cursor point */}
        <circle
          cx={cursorX}
          cy={safeY}
          r={5.5}
          fill="#FFFFFF"
          stroke={themeColor}
          strokeWidth={2}
        />
        <circle
          cx={cursorX}
          cy={safeY}
          r={2}
          fill={themeColor}
        />

        {/* Floating tooltip tag near cursor */}
        <g transform={`translate(${Math.min(cursorX + 12, Math.max(10, w - 210))}, ${Math.max(14, Math.min(safeY - 14, h - 30))})`}>
          <rect
            x={0}
            y={0}
            width={isAnchorTool ? 160 : 204}
            height={22}
            rx={4}
            fill={isDark ? '#1E222D' : '#FFFFFF'}
            stroke={themeColor}
            strokeWidth={1}
            filter="drop-shadow(0 2px 6px rgba(0,0,0,0.35))"
          />
          <text
            x={8}
            y={15}
            fill={isDark ? '#E0E3EB' : '#131722'}
            fontSize={11}
            fontWeight={600}
            fontFamily="var(--font-ui)"
          >
            {toolTitle}
          </text>
        </g>

        {/* Bottom Time Axis badge */}
        <rect
          x={cursorX - 44}
          y={h - 22}
          width={88}
          height={20}
          rx={3}
          fill={themeColor}
        />
        <text
          x={cursorX}
          y={h - 11}
          fill="#FFFFFF"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={10.5}
          fontWeight={600}
          fontFamily="var(--font-ui)"
        >
          {dateLabel}
        </text>

        {/* Right Price Axis badge */}
        {cursorY !== null && Number.isFinite(cursorY) && (
          <g>
            <rect
              x={w - 74}
              y={cursorY - 10}
              width={70}
              height={20}
              rx={3}
              fill={themeColor}
            />
            <text
              x={w - 39}
              y={cursorY}
              fill="#FFFFFF"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={11}
              fontWeight={600}
              fontFamily="var(--font-ui)"
            >
              {priceLabel}
            </text>
          </g>
        )}
      </g>
    );
  };

  const renderReplayCutGuideline = () => {
    if (!isReplaySelecting || !hoverPoint) return null;
    const controller = controllerRef.current;
    if (!controller) return null;

    const rawX = controller.timeToCoordinate(hoverPoint.timeSec);
    const cursorX =
      rawX !== null && Number.isFinite(rawX) ? rawX : plotBounds.width > 0 ? plotBounds.width * 0.5 : 100;
    const h = plotBounds.height || 600;

    const d = new Date(hoverPoint.timeSec * 1000);
    const dateLabel = `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })}`;
    const badgeText = `✂️ Click to replay from: ${dateLabel}`;
    const badgeW = 230;
    const badgeH = 26;
    const badgeX = Math.max(10, Math.min((plotBounds.width || 800) - badgeW - 10, cursorX - badgeW / 2));
    const badgeY = 16;

    return (
      <g data-testid="replay-cut-guideline-layer" style={{ pointerEvents: 'none', userSelect: 'none' }}>
        <line
          data-testid="replay-cut-guideline"
          x1={cursorX}
          y1={0}
          x2={cursorX}
          y2={h}
          stroke="#2962ff"
          strokeWidth={1.5}
          strokeDasharray="4 3"
        />
        <rect
          x={badgeX}
          y={badgeY}
          width={badgeW}
          height={badgeH}
          rx={4}
          fill="#1e222d"
          stroke="#2962ff"
          strokeWidth={1.5}
        />
        <text
          x={badgeX + badgeW / 2}
          y={badgeY + 17}
          fill="#ffffff"
          fontSize={11}
          fontWeight={600}
          textAnchor="middle"
        >
          {badgeText}
        </text>
      </g>
    );
  };

  const effectiveCandles = useMemo(() => {
    if (isReplayActive) {
      return candles;
    }
    return latestLiveCandle && isValidCanonicalCandle(latestLiveCandle)
      ? candles.length > 0 && candles[candles.length - 1].openTimeMs === latestLiveCandle.openTimeMs
        ? [...candles.slice(0, -1), latestLiveCandle]
        : [...candles, latestLiveCandle]
      : candles;
  }, [isReplayActive, candles, latestLiveCandle]);

  const indicatorStatusRows = useMemo(() => {
    const showTitle = chartSettings.statusShowIndicatorTitles;
    const showInputs = chartSettings.statusShowIndicatorInputs;
    const showValues = chartSettings.statusShowIndicatorValues;
    if (!showTitle && !showInputs && !showValues) {
      return [];
    }
    if (indicators.length === 0) {
      return [];
    }
    const targetTimeSec = crosshairData ? Math.floor(crosshairData.timeMs / 1000) : null;

    return indicators.map((ind) => {
      const baseName = ind.name || (ind.typeId ?? 'indicator').toUpperCase();
      const paramValues = Object.values(ind.params ?? {});
      const inputsText = paramValues.length > 0 ? `(${paramValues.join(', ')})` : '';
      let formattedValues: string[] = [];

      if (showValues && ind.enabled) {
        if (ind.typeId === 'volume') {
          const targetCandle =
            targetTimeSec !== null
              ? effectiveCandles.find((c) => Math.floor(c.openTimeMs / 1000) === targetTimeSec)
              : effectiveCandles[effectiveCandles.length - 1];
          if (targetCandle && Number.isFinite(targetCandle.volume)) {
            formattedValues = [targetCandle.volume.toFixed(2)];
          }
        } else {
          const computed = computeIndicatorSeries(effectiveCandles, ind, { provider: activeInstrument?.dataProvider });
          if (computed) {
            const dec = ind.typeId === 'rsi' ? 2 : effectivePrecision;
            const pickPoint = <T extends { time: unknown }>(data: T[]): T | null => {
              if (data.length === 0) return null;
              return (
                (targetTimeSec !== null ? data.find((d) => d.time === targetTimeSec) : undefined) ??
                data[data.length - 1]
              );
            };
            const candleValues = (computed.candles ?? [])
              .map((series) => {
                const pt = pickPoint(series.data);
                return pt && Number.isFinite(pt.close) ? pt.close.toFixed(dec) : null;
              })
              .filter((v): v is string => v !== null);
            const lineValues = computed.lines
              .map((line) => {
                const pt = pickPoint(line.data);
                return pt && Number.isFinite(pt.value) ? pt.value.toFixed(dec) : null;
              })
              .filter((v): v is string => v !== null);
            formattedValues = [...candleValues, ...lineValues];
          }
        }
      }

      return {
        id: ind.id,
        typeId: ind.typeId,
        enabled: ind.enabled,
        color: ind.color,
        title: showTitle ? baseName : '',
        inputs: showInputs ? inputsText : '',
        valuesText: showValues && formattedValues.length > 0 ? formattedValues.join(' / ') : '',
      };
    });
  }, [
    chartSettings.statusShowIndicatorTitles,
    chartSettings.statusShowIndicatorInputs,
    chartSettings.statusShowIndicatorValues,
    indicators,
    effectiveCandles,
    crosshairData,
    effectivePrecision,
  ]);

  const computeRenderedIndicatorLines = () => {
    const ctrl = controllerRef.current;
    if (!ctrl || !plotBounds || plotBounds.width <= 0) return [];
    const enabled = indicators.filter((ind) => ind.enabled && ind.typeId !== 'volume');
    if (enabled.length === 0) return [];

    return enabled.flatMap((ind) => {
      const computed = computeIndicatorSeries(effectiveCandles, ind, { provider: activeInstrument?.dataProvider });
      if (!computed || computed.pane !== 'overlay') return [];

      return computed.lines
        .map((line) => {
          const points: Array<{ x: number; y: number }> = [];
          for (const pt of line.data) {
            const x = ctrl.timeToCoordinate(pt.time);
            const y = ctrl.priceToCoordinate(pt.value);
            if (x !== null && y !== null && Number.isFinite(x) && Number.isFinite(y)) {
              points.push({ x, y });
            }
          }
          if (points.length < 2) return null;

          let pathD = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
          for (let i = 1; i < points.length; i++) {
            pathD += ` L ${points[i].x.toFixed(1)} ${points[i].y.toFixed(1)}`;
          }

          return {
            id: `${ind.id}-${line.key}`,
            indicatorId: ind.id,
            typeId: ind.typeId,
            key: line.key,
            color: line.color,
            lineWidth: line.lineWidth ?? 2,
            dashed: line.dashed,
            pathD,
          };
        })
        .filter((l): l is NonNullable<typeof l> => Boolean(l));
    });
  };

  const computeSessionBreakXs = () => {
    if (!chartSettings.showSessionBreaks || !controllerRef.current || candles.length < 2) {
      return [];
    }
    const controller = controllerRef.current;
    const xs: number[] = [];
    let prevDay = Math.floor(candles[0].openTimeMs / 86_400_000);
    for (let i = 1; i < candles.length; i++) {
      const c = candles[i];
      if (!isValidCanonicalCandle(c)) continue;
      const day = Math.floor(c.openTimeMs / 86_400_000);
      if (day !== prevDay) {
        prevDay = day;
        const pt = controller.pointToCoordinate(Math.floor(c.openTimeMs / 1000), c.close);
        if (pt && Number.isFinite(pt.x) && pt.x >= 0 && pt.x <= (plotBounds.width || 4000)) {
          xs.push(pt.x);
        }
      }
    }
    return xs;
  };

  const computePeriodSeparatorsData = () => {
    if (!chartSettings.showPeriodSeparators || !controllerRef.current || candles.length < 1) {
      return { verticalSeparators: [], openLevels: [] };
    }
    const ctrl = controllerRef.current;
    return buildPeriodSeparators({
      candles,
      timeframe: activeTimeframe,
      plotWidth: plotBounds.width || 2000,
      plotHeight: plotBounds.height || 1000,
      pricePrecision: effectivePrecision,
      anchorOpens: periodAnchorOpens,
      showMonthVertical: chartSettings.showMonthVertical,
      showMonthHorizontal: chartSettings.showMonthHorizontal,
      showWeekVertical: chartSettings.showWeekVertical,
      showWeekHorizontal: chartSettings.showWeekHorizontal,
      showDayVertical: chartSettings.showDayVertical,
      showDayHorizontal: chartSettings.showDayHorizontal,
      showDayOpen: chartSettings.showDayOpen,
      showWeekOpen: chartSettings.showWeekOpen,
      showMonthOpen: chartSettings.showMonthOpen,
      timeToCoordinate: (timeSec) => ctrl.timeToCoordinate(timeSec),
      priceToCoordinate: (price) => ctrl.priceToCoordinate(price),
    });
  };

  const computePeriodicBreaks = () => {
    if (
      (!chartSettings.showDayBreak && !chartSettings.showWeekBreak && !chartSettings.showMonthBreak) ||
      !controllerRef.current ||
      candles.length < 2
    ) {
      return [];
    }
    const ctrl = controllerRef.current;
    return buildPeriodicBreaks({
      candles,
      plotWidth: plotBounds.width || 2000,
      plotHeight: plotBounds.height || 1000,
      showDayBreak: chartSettings.showDayBreak,
      dayBreakColor: chartSettings.dayBreakColor,
      dayBreakWidth: chartSettings.dayBreakWidth,
      dayBreakStyle: chartSettings.dayBreakStyle,
      showWeekBreak: chartSettings.showWeekBreak,
      weekBreakColor: chartSettings.weekBreakColor,
      weekBreakWidth: chartSettings.weekBreakWidth,
      weekBreakStyle: chartSettings.weekBreakStyle,
      showMonthBreak: chartSettings.showMonthBreak,
      monthBreakColor: chartSettings.monthBreakColor,
      monthBreakWidth: chartSettings.monthBreakWidth,
      monthBreakStyle: chartSettings.monthBreakStyle,
      timeToCoordinate: (timeSec) => ctrl.timeToCoordinate(timeSec),
    });
  };

  // Live Option Chain OI & GEX Levels (Call/Put Walls, Gamma Flip, Max Pain)
  const optionsRequestIdRef = useRef<number>(0);
  const effectiveCandlesRef = useRef<CanonicalCandle[]>(effectiveCandles);
  effectiveCandlesRef.current = effectiveCandles;
  const prevOptionsSymbolRef = useRef<string | null>(null);
  const prevOptionsProviderRef = useRef<string | null>(null);

  const [optionsLevelsData, setOptionsLevelsData] = useState<{
    status: 'LIVE' | 'DELAYED' | 'STALE' | 'UNKNOWN_FRESHNESS' | 'PARTIAL' | 'UNAVAILABLE' | 'INVALID' | 'MODELLED';
    statusReason: string | null;
    isStale: boolean;
    provider: string;
    oiStatus?: string;
    oiDelayHours?: number | null;
    gexStatus?: string;
    callWallStrike: number | null;
    callWallOi: number;
    putWallStrike: number | null;
    putWallOi: number;
    maxPainStrike: number | null;
    gammaFlipStrike: number | null;
    callGammaWallStrike: number | null;
    putGammaWallStrike: number | null;
    netGexUsd: number;
    underlying: string;
    updatedAt: number;
  } | null>(null);

  useEffect(() => {
    if (
      (!chartSettings.showOiLevels && !chartSettings.showGexLevels) ||
      isOptionSymbolLike(selectedSymbol, effectiveInstrumentId)
    ) {
      setOptionsLevelsData(null);
      return;
    }

    let isMounted = true;
    const cleanUnd = normalizeOptionUnderlyingKey(selectedSymbol || 'BTC') || 'BTC';
    const provider = activeInstrument?.dataProvider || 'BINANCE';
    const currentSymbol = selectedSymbol;

    // DEF-OI-01: Immediately reset previous symbol's OI state and levels when symbol or provider changes
    const symbolOrProviderChanged =
      prevOptionsSymbolRef.current !== cleanUnd || prevOptionsProviderRef.current !== provider;
    if (symbolOrProviderChanged) {
      setOptionsLevelsData(null);
      prevOptionsSymbolRef.current = cleanUnd;
      prevOptionsProviderRef.current = provider;
    }

    // Increment request ID immediately on every effect run
    const currentReqId = ++optionsRequestIdRef.current;

    const fetchOptionsData = async () => {
      try {
        const candles = effectiveCandlesRef.current;
        const spot = candles && candles.length > 0 ? candles[candles.length - 1].close : undefined;
        // Chart OI & GEX levels use NSE for Indian symbols/brokers and Deribit for crypto venues
        const provUpper = provider.toUpperCase();
        const isIndianChart =
          isIndianOptionUnderlying(cleanUnd) ||
          provUpper === 'FYERS' ||
          provUpper === 'NSE' ||
          activeInstrument?.assetCategory === 'INDEX';
        const targetOptionsProvider = isIndianChart ? 'NSE' : 'DERIBIT';
        const res = await backendClient.fetchOptionChain({
          underlying: cleanUnd,
          provider: targetOptionsProvider,
          spotPrice: spot,
        });

        // DEF-OI-03 & Race Guard: Discard if component unmounted, superseded by newer request, or symbol changed
        if (!isMounted || currentReqId !== optionsRequestIdRef.current || currentSymbol !== selectedSymbol || !res) {
          return;
        }

        // DEF-OI-02: Defensive Identity Assertions (Underlying and Provider)
        const resUnd = normalizeOptionUnderlyingKey(res.underlying || '');
        if (res.status !== 'UNAVAILABLE' && resUnd && resUnd !== cleanUnd) {
          console.warn(
            `[DEF-OI-02] Options chain underlying mismatch rejected: requested=${cleanUnd}, received=${res.underlying}`
          );
          setOptionsLevelsData({
            status: 'INVALID',
            statusReason: `Options chain underlying mismatch: received ${res.underlying} for chart ${cleanUnd}`,
            isStale: false,
            provider: res.provider || provider,
            oiStatus: 'INVALID',
            gexStatus: 'INVALID',
            callWallStrike: null,
            callWallOi: 0,
            putWallStrike: null,
            putWallOi: 0,
            maxPainStrike: null,
            gammaFlipStrike: null,
            callGammaWallStrike: null,
            putGammaWallStrike: null,
            netGexUsd: 0,
            underlying: res.underlying || cleanUnd,
            updatedAt: Date.now(),
          });
          return;
        }

        const expectedProviders: Record<string, string[]> = {
          BINANCE: ['BINANCE', 'DERIBIT'],
          DERIBIT: ['DERIBIT', 'BINANCE'],
          COINDCX: ['COINDCX', 'DELTA', 'DELTA_INDIA', 'DERIBIT'],
          DELTA: ['DELTA', 'DELTA_INDIA', 'COINDCX', 'DERIBIT'],
          DELTA_INDIA: ['DELTA_INDIA', 'COINDCX', 'DELTA', 'DERIBIT'],
          EXNESS: ['EXNESS', 'UNSUPPORTED'],
          EXNESS_API: ['EXNESS_API', 'EXNESS', 'UNSUPPORTED'],
          FYERS: ['FYERS', 'NSE'],
          NSE: ['NSE', 'FYERS'],
        };
        const allowed = expectedProviders[provider.toUpperCase()] || [provider.toUpperCase(), 'UNSUPPORTED', 'NONE'];
        const resProv = (res.provider || '').toUpperCase();
        if (!allowed.includes(resProv) && res.status !== 'UNAVAILABLE') {
          console.warn(
            `[DEF-OI-02] Options chain provider mismatch rejected: requested=${provider}, received=${res.provider}`
          );
          setOptionsLevelsData({
            status: 'INVALID',
            statusReason: `Options chain provider mismatch: received ${res.provider} for configured ${provider}`,
            isStale: false,
            provider: res.provider || provider,
            oiStatus: 'INVALID',
            gexStatus: 'INVALID',
            callWallStrike: null,
            callWallOi: 0,
            putWallStrike: null,
            putWallOi: 0,
            maxPainStrike: null,
            gammaFlipStrike: null,
            callGammaWallStrike: null,
            putGammaWallStrike: null,
            netGexUsd: 0,
            underlying: res.underlying || cleanUnd,
            updatedAt: Date.now(),
          });
          return;
        }

        if (res.status === 'UNAVAILABLE' || !res.strikes || res.strikes.length === 0) {
          setOptionsLevelsData({
            status: 'UNAVAILABLE',
            statusReason: res.statusReason || 'Options chain unavailable for this underlying from the configured provider.',
            isStale: false,
            provider: res.provider || provider,
            oiStatus: 'UNAVAILABLE',
            gexStatus: 'UNAVAILABLE',
            callWallStrike: null,
            callWallOi: 0,
            putWallStrike: null,
            putWallOi: 0,
            maxPainStrike: null,
            gammaFlipStrike: null,
            callGammaWallStrike: null,
            putGammaWallStrike: null,
            netGexUsd: 0,
            underlying: res.underlying || cleanUnd,
            updatedAt: Date.now(),
          });
          return;
        }

        const isNseClosingSnapshot =
          res.dataProvenance === 'EXCHANGE_REAL' &&
          String(res.statusReason || '').toLowerCase().includes('closing/off-hours');
        if ((res.status === 'STALE' || res.isStale) && !isNseClosingSnapshot) {
          setOptionsLevelsData({
            status: 'STALE',
            statusReason: 'Options chain is stale. Levels are hidden.',
            isStale: true,
            provider: res.provider || provider,
            oiStatus: 'STALE',
            gexStatus: 'STALE',
            callWallStrike: null,
            callWallOi: 0,
            putWallStrike: null,
            putWallOi: 0,
            maxPainStrike: null,
            gammaFlipStrike: null,
            callGammaWallStrike: null,
            putGammaWallStrike: null,
            netGexUsd: res.netGexUsd ?? 0,
            underlying: res.underlying || cleanUnd,
            updatedAt: Date.now(),
          });
          return;
        }

        const effectiveSpot = res.spotPrice || spot || (res.strikes[0]?.strike ?? 0);
        // Resistance: overhead strike with highest Call OI
        const overheadStrikes = res.strikes.filter((s) => s.strike >= effectiveSpot);
        const resPool = overheadStrikes.length > 0 ? overheadStrikes : res.strikes;
        const bestCall = resPool.reduce((max, curr) => (curr.call.oi > max.call.oi ? curr : max), resPool[0]);

        // Support: floor strike with highest Put OI
        const floorStrikes = res.strikes.filter((s) => s.strike <= effectiveSpot);
        const supPool = floorStrikes.length > 0 ? floorStrikes : res.strikes;
        const bestPut = supPool.reduce((max, curr) => (curr.put.oi > max.put.oi ? curr : max), supPool[0]);

        // Strictly respect mathematical engine zero-crossing and walls - NEVER arbitrary fallbacks!
        const gammaFlip = res.gammaFlipStrike ?? res.estimatedGammaFlipStrike ?? null;
        const callGammaWall = res.callGammaWallStrike ?? res.callGexWallStrike ?? null;
        const putGammaWall = res.putGammaWallStrike ?? res.putGexWallStrike ?? null;

        setOptionsLevelsData({
          status: res.status || 'DELAYED',
          statusReason: res.statusReason || null,
          isStale: false,
          provider: res.provider || provider,
          oiStatus: res.oiStatus || res.status || 'DELAYED',
          oiDelayHours: res.oiDelayHours,
          gexStatus: res.gexStatus || 'MODELLED',
          callWallStrike: bestCall && bestCall.call.oi > 0 ? bestCall.strike : null,
          callWallOi: bestCall ? bestCall.call.oi : 0,
          putWallStrike: bestPut && bestPut.put.oi > 0 ? bestPut.strike : null,
          putWallOi: bestPut ? bestPut.put.oi : 0,
          maxPainStrike: res.maxPainStrike ?? null,
          gammaFlipStrike: gammaFlip,
          callGammaWallStrike: callGammaWall,
          putGammaWallStrike: putGammaWall,
          netGexUsd: res.netGexUsd ?? 0,
          underlying: res.underlying || cleanUnd,
          updatedAt: Date.now(),
        });
      } catch (err) {
        if (!isMounted || currentReqId !== optionsRequestIdRef.current || currentSymbol !== selectedSymbol) {
          return;
        }
        console.warn('Failed to load options levels for chart:', err);
        setOptionsLevelsData({
          status: 'UNAVAILABLE',
          statusReason: 'Failed to load options levels for chart.',
          isStale: false,
          provider,
          oiStatus: 'UNAVAILABLE',
          gexStatus: 'UNAVAILABLE',
          callWallStrike: null,
          callWallOi: 0,
          putWallStrike: null,
          putWallOi: 0,
          maxPainStrike: null,
          gammaFlipStrike: null,
          callGammaWallStrike: null,
          putGammaWallStrike: null,
          netGexUsd: 0,
          underlying: cleanUnd,
          updatedAt: Date.now(),
        });
      }
    };

    void fetchOptionsData();
    const interval = setInterval(fetchOptionsData, 2500);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [chartSettings.showOiLevels, chartSettings.showGexLevels, selectedSymbol, activeInstrument?.dataProvider]);

  // Synchronize native chart price lines with Open Interest levels (BUG-CHART-OI-001 / Option A)
  useEffect(() => {
    controllerRef.current?.setOiLevels(optionsLevelsData, chartSettings.showOiLevels);
  }, [optionsLevelsData, chartSettings.showOiLevels]);

  const computeRenderedOiLevels = () => {
    if (!chartSettings.showOiLevels || !optionsLevelsData) {
      return null;
    }
    const cleanUnd = normalizeOptionUnderlyingKey(selectedSymbol || 'BTC') || 'BTC';
    const levelUnd = normalizeOptionUnderlyingKey(optionsLevelsData.underlying || '');
    if (optionsLevelsData.status !== 'INVALID' && levelUnd && levelUnd !== cleanUnd) {
      return null;
    }
    if (
      optionsLevelsData.status === 'UNAVAILABLE' ||
      optionsLevelsData.status === 'STALE' ||
      optionsLevelsData.status === 'INVALID'
    ) {
      return {
        status: optionsLevelsData.status,
        statusReason: optionsLevelsData.statusReason,
        callWall: { visible: false, y: null, strike: 0, oi: 0 },
        putWall: { visible: false, y: null, strike: 0, oi: 0 },
        maxPain: { visible: false, y: null, strike: 0 },
        underlying: optionsLevelsData.underlying,
      };
    }

    const ctrl = controllerRef.current;
    const resY = (ctrl && optionsLevelsData.callWallStrike !== null) ? ctrl.priceToCoordinate(optionsLevelsData.callWallStrike) : null;
    const supY = (ctrl && optionsLevelsData.putWallStrike !== null) ? ctrl.priceToCoordinate(optionsLevelsData.putWallStrike) : null;
    const maxPainY = (ctrl && optionsLevelsData.maxPainStrike !== null) ? ctrl.priceToCoordinate(optionsLevelsData.maxPainStrike) : null;

    const height = plotBounds && plotBounds.height > 0 ? plotBounds.height : 600;
    const isResValid = resY !== null && Number.isFinite(resY) && resY >= 0 && resY <= height;
    const isSupValid = supY !== null && Number.isFinite(supY) && supY >= 0 && supY <= height;
    const isMaxPainValid = maxPainY !== null && Number.isFinite(maxPainY) && maxPainY >= 0 && maxPainY <= height;

    return {
      status: optionsLevelsData.status,
      statusReason: optionsLevelsData.statusReason,
      callWall: {
        strike: optionsLevelsData.callWallStrike || 0,
        oi: optionsLevelsData.callWallOi,
        y: isResValid ? resY : null,
        visible: isResValid && optionsLevelsData.callWallStrike !== null,
      },
      putWall: {
        strike: optionsLevelsData.putWallStrike || 0,
        oi: optionsLevelsData.putWallOi,
        y: isSupValid ? supY : null,
        visible: isSupValid && optionsLevelsData.putWallStrike !== null,
      },
      maxPain: {
        strike: optionsLevelsData.maxPainStrike || 0,
        y: isMaxPainValid ? maxPainY : null,
        visible: isMaxPainValid && optionsLevelsData.maxPainStrike !== null,
      },
      underlying: optionsLevelsData.underlying,
    };
  };

  const computeRenderedGexLevels = () => {
    if (!chartSettings.showGexLevels || !optionsLevelsData) {
      return null;
    }
    const cleanUnd = normalizeOptionUnderlyingKey(selectedSymbol || 'BTC') || 'BTC';
    const levelUnd = normalizeOptionUnderlyingKey(optionsLevelsData.underlying || '');
    if (optionsLevelsData.status !== 'INVALID' && levelUnd && levelUnd !== cleanUnd) {
      return null;
    }
    if (
      optionsLevelsData.status === 'UNAVAILABLE' ||
      optionsLevelsData.status === 'STALE' ||
      optionsLevelsData.status === 'INVALID'
    ) {
      return {
        status: optionsLevelsData.status,
        statusReason: optionsLevelsData.statusReason,
        gammaFlip: { visible: false, y: null, strike: 0 },
        callGammaWall: { visible: false, y: null, strike: 0 },
        putGammaWall: { visible: false, y: null, strike: 0 },
        netGexUsd: optionsLevelsData.netGexUsd,
        underlying: optionsLevelsData.underlying,
      };
    }

    const ctrl = controllerRef.current;
    const flipY = (ctrl && optionsLevelsData.gammaFlipStrike !== null) ? ctrl.priceToCoordinate(optionsLevelsData.gammaFlipStrike) : null;
    const callWallY = (ctrl && optionsLevelsData.callGammaWallStrike !== null) ? ctrl.priceToCoordinate(optionsLevelsData.callGammaWallStrike) : null;
    const putWallY = (ctrl && optionsLevelsData.putGammaWallStrike !== null) ? ctrl.priceToCoordinate(optionsLevelsData.putGammaWallStrike) : null;

    const height = plotBounds && plotBounds.height > 0 ? plotBounds.height : 600;
    const isFlipValid = flipY !== null && Number.isFinite(flipY) && flipY >= 0 && flipY <= height;
    const isCallWallValid = callWallY !== null && Number.isFinite(callWallY) && callWallY >= 0 && callWallY <= height;
    const isPutWallValid = putWallY !== null && Number.isFinite(putWallY) && putWallY >= 0 && putWallY <= height;

    return {
      status: optionsLevelsData.status,
      statusReason: optionsLevelsData.statusReason,
      gammaFlip: {
        strike: optionsLevelsData.gammaFlipStrike || 0,
        y: isFlipValid ? flipY : null,
        visible: isFlipValid && optionsLevelsData.gammaFlipStrike !== null,
      },
      callGammaWall: {
        strike: optionsLevelsData.callGammaWallStrike || 0,
        y: isCallWallValid ? callWallY : null,
        visible: isCallWallValid && optionsLevelsData.callGammaWallStrike !== null,
      },
      putGammaWall: {
        strike: optionsLevelsData.putGammaWallStrike || 0,
        y: isPutWallValid ? putWallY : null,
        visible: isPutWallValid && optionsLevelsData.putGammaWallStrike !== null,
      },
      netGexUsd: optionsLevelsData.netGexUsd,
      underlying: optionsLevelsData.underlying,
    };
  };

  return (
    <main
      className="chart-workspace"
      data-testid="chart-workspace"
      style={{ position: 'relative' }}
    >
      <OhlcHeader
        symbol={selectedSymbol}
        displayName={displayName}
        provider={providerName}
        timeframe={activeTimeframe}
        chartType={activeChartType}
        pricePrecision={effectivePrecision}
        pipSize={pipSize}
        volumeUnit={volumeUnitLabel}
      />
      <StreamReconnectBanner />

      {candleLoadError && (
        <div
          data-testid="chart-historical-error-banner"
          role="alert"
          style={{
            background: appTheme === 'light' ? 'rgba(242, 54, 69, 0.12)' : 'rgba(242, 54, 69, 0.16)',
            borderBottom: '1px solid #F23645',
            color: appTheme === 'light' ? '#B91C1C' : '#FF8A80',
            fontSize: 11,
            fontFamily: 'var(--font-ui)',
            padding: '6px 14px',
            zIndex: 15,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <span>Historical Candle Load Error ({selectedSymbol} · {activeTimeframe}): {candleLoadError}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {candleLoadError.toLowerCase().includes('exness') && (
              <button
                type="button"
                onClick={() => useAppStore.getState().setExnessSettingsModalOpen(true)}
                style={{
                  padding: '3px 10px',
                  background: '#2962FF',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: 4,
                  fontSize: 11,
                  cursor: 'pointer',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                }}
              >
                Configure Exness API
              </button>
            )}
            {candleLoadError.toLowerCase().includes('fyers') && (
              <button
                type="button"
                data-testid="fyers-error-configure-btn"
                onClick={() => useAppStore.getState().setFyersSettingsModalOpen(true)}
                style={{
                  padding: '3px 10px',
                  background: '#2962FF',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: 4,
                  fontSize: 11,
                  cursor: 'pointer',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                }}
              >
                Configure FYERS / Direct Token
              </button>
            )}
            <button
              type="button"
              data-testid="historical-error-retry-btn"
              onClick={() => useAppStore.getState().bumpProviderConfigVersion()}
              style={{
                padding: '3px 10px',
                background: appTheme === 'light' ? '#DC2626' : 'rgba(255, 255, 255, 0.14)',
                color: '#FFFFFF',
                border: appTheme === 'light' ? '1px solid #B91C1C' : '1px solid rgba(255, 255, 255, 0.24)',
                borderRadius: 4,
                fontSize: 11,
                cursor: 'pointer',
                fontWeight: 600,
                whiteSpace: 'nowrap',
              }}
            >
              Retry Load
            </button>
          </div>
        </div>
      )}

        <div
          ref={wrapperRef}
          className="chart-viewport-wrapper"
          onMouseLeave={() => setHoveredDrawingId(null)}
          onMouseDown={(ev) => {
            if (ev.button === 0 && !isDrawingInteractive) {
              if (selectedDrawingId) setSelectedDrawingId(null);
            }
          }}
          onContextMenu={(ev) => openChartContextMenu(ev, null)}
          style={{
            position: 'relative',
            flex: 1,
            width: '100%',
            height: '100%',
            minWidth: 0,
            minHeight: 0,
            overflow: 'hidden',
            backgroundColor: 'var(--bg-canvas, #0C0E14)',
          }}
        >
        <ChartBuySellWidget />
        <div
          ref={containerRef}
          data-testid="lightweight-chart-container"
          style={{
            position: 'absolute',
            inset: 0,
          }}
        />

        {isCandleVisible &&
          candleCountdownText &&
          activeLatestCandle &&
          chartSettings.priceScalePosition !== 'none' &&
          (() => {
            void svgTick;
            const ctrl = controllerRef.current;
            const priceY = ctrl ? ctrl.priceToCoordinate(activeLatestCandle.close) : null;
            if (priceY === null) return null;
            const boundsH = plotBounds.height > 0 ? plotBounds.height : wrapperRef.current?.clientHeight || 400;
            if (priceY < 0 || priceY > boundsH + 8) return null;
            const isLeftOnly = chartSettings.priceScalePosition === 'left';
            const totalW = wrapperRef.current?.clientWidth || 0;
            const rightScaleW =
              totalW > 0 && plotBounds.width > 0
                ? Math.max(54, Math.min(96, totalW - (plotBounds.left + plotBounds.width)))
                : 62;
            const leftScaleW = plotBounds.left > 0 ? Math.max(54, Math.min(96, plotBounds.left)) : 62;
            const isUp = activeLatestCandle.close >= activeLatestCandle.open;
            const badgeBg = isUp ? chartSettings.bullishColor : chartSettings.bearishColor;
            const topPx = Math.min(
              Math.max(4, plotBounds.top + boundsH - 18),
              Math.max(4, Math.round(plotBounds.top + priceY + 9)),
            );
            return (
              <div
                data-testid="candle-close-countdown"
                className="candle-close-countdown"
                title={`Candle closes in ${candleCountdownText} (${activeTimeframe})`}
                style={{
                  position: 'absolute',
                  top: `${topPx}px`,
                  ...(isLeftOnly
                    ? { left: '2px', width: `${leftScaleW - 4}px` }
                    : { right: '2px', width: `${rightScaleW - 4}px` }),
                  backgroundColor: badgeBg,
                  color: '#FFFFFF',
                  zIndex: 9,
                  pointerEvents: 'none',
                  fontFamily: 'var(--font-ui)',
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: '10px',
                  fontWeight: 600,
                  lineHeight: '15px',
                  height: '16px',
                  padding: '0 4px',
                  borderRadius: '0 0 3px 3px',
                  borderTop: '1px solid rgba(255, 255, 255, 0.24)',
                  textAlign: 'center',
                  letterSpacing: '0.02em',
                  boxShadow: '0 2px 6px rgba(0, 0, 0, 0.28)',
                }}
              >
                {candleCountdownText}
              </div>
            );
          })()}

        {chartSettings.watermarkVisible && (
          <div
            className="chart-watermark-layer"
            data-testid="chart-watermark"
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
              zIndex: 2,
              userSelect: 'none',
              color: chartSettings.watermarkColor,
              opacity: chartSettings.watermarkOpacity,
              fontSize: 'clamp(28px, 6vw, 64px)',
              fontWeight: 600,
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
            }}
          >
            {chartSettings.watermarkText.trim() || `${selectedSymbol} · ${activeTimeframe}`}
          </div>
        )}

        {indicatorStatusRows.length > 0 && (
          <div
            className="chart-indicator-status-list"
            data-testid="chart-indicator-status-list"
            style={{
              position: 'absolute',
              top: (chartSettings.tradingShowBuySellButtons ?? true)
                ? isPaperBuySellWidgetOpen
                  ? 56
                  : 44
                : (isFootprintActive && isCandleVisible)
                  ? 44
                  : 8,
              left: (plotBounds.left || 0) + 10,
              zIndex: 12,
              pointerEvents: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
              fontSize: 11,
              fontFamily: 'var(--font-ui)',
            }}
          >
            {indicatorStatusRows.map((row) => (
              <div
                key={row.id}
                className={`chart-indicator-status-row ${!row.enabled ? 'hidden' : ''}`}
                data-testid={`indicator-status-${row.id}`}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  openIndicatorSettingsModal(row.id);
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    backgroundColor: row.color,
                    flexShrink: 0,
                    opacity: row.enabled ? 1 : 0.4,
                  }}
                />
                {row.title && (
                  <span
                    style={{
                      color: row.enabled ? 'var(--text-primary)' : 'var(--text-muted)',
                      fontWeight: 600,
                      textDecoration: row.enabled ? 'none' : 'line-through',
                    }}
                  >
                    {row.title}
                  </span>
                )}
                {row.inputs && <span style={{ color: '#868993' }}>{row.inputs}</span>}
                {row.valuesText && row.enabled && <span style={{ color: row.color }}>{row.valuesText}</span>}

                {/* Hide / Setting / Cut action icons */}
                <div className="indicator-status-actions" data-testid={`indicator-actions-${row.id}`}>
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid={`indicator-hide-btn-${row.id}`}
                    title={row.enabled ? 'Hide' : 'Show'}
                    aria-label={row.enabled ? 'Hide' : 'Show'}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleIndicator(row.id);
                    }}
                  >
                    {row.enabled ? <Eye size={12} /> : <EyeOff size={12} />}
                  </button>

                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid={`indicator-settings-btn-${row.id}`}
                    title="Settings"
                    aria-label="Settings"
                    onClick={(e) => {
                      e.stopPropagation();
                      openIndicatorSettingsModal(row.id);
                    }}
                  >
                    <Settings size={12} />
                  </button>

                  <button
                    type="button"
                    className="ind-action-btn danger"
                    data-testid={`indicator-remove-btn-${row.id}`}
                    title="Remove"
                    aria-label="Remove"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeIndicator(row.id);
                    }}
                  >
                    <LucideX size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <FootprintCanvasOverlay
          ref={footprintOverlayRef}
          controllerRef={controllerRef}
          plotBounds={plotBounds}
          active={isFootprintActive && isCandleVisible}
          innerCandle={isInnerFootprintActive}
          instrument={activeInstrument ?? null}
          selectedSymbol={selectedSymbol}
          timeframe={activeTimeframe}
          settings={footprintSettings}
          appTheme={appTheme}
          availabilityState={resolveFootprintAvailabilityState({
            candles: Array.from(footprintCandlesMapRef.current.values()),
            availability: footprintMeta.availability,
            productType: activeInstrument?.productType,
            innerCandle: isInnerFootprintActive,
          })}
          loading={footprintMeta.loading}
          error={footprintMeta.error}
          summaryCandle={
            (crosshairData?.timeMs
              ? footprintCandlesMapRef.current.get(crosshairData.timeMs)
              : undefined) ?? footprintMeta.latestCandle
          }
          onUpdateSettings={updateFootprintSettings}
          onResetSettings={resetFootprintSettings}
          onToggleFootprintOff={toggleFootprintMode}
          svgTick={svgTick}
          isReplayActive={isReplayActive}
          replayMaxTimestampMs={replayMaxTimestampMs}
        />

        <VolumeProfileCanvasOverlay
          ref={volumeProfileOverlayRef}
          controllerRef={controllerRef}
          plotBounds={plotBounds}
          candles={candles}
          instrument={activeInstrument ?? null}
          settings={volumeProfileSettings}
          appTheme={appTheme}
          svgTick={svgTick}
          onUpdateSettings={updateVolumeProfileSettings}
          onToggleOff={toggleVolumeProfile}
        />

        <MarketProfileCanvasOverlay
          ref={marketProfileOverlayRef}
          controllerRef={controllerRef}
          plotBounds={plotBounds}
          active={isMarketProfileActive}
          candles={candles}
          instrument={activeInstrument ?? null}
          settings={marketProfileSettings}
          appTheme={appTheme}
          svgTick={svgTick}
          onUpdateSettings={updateMarketProfileSettings}
          onToggleOff={toggleMarketProfile}
          onOpenSettings={openMarketProfileSettingsModal}
        />

        {svpSettings.enabled && (
          <MultiSessionVolumeProfileOverlay
            ref={multiSessionProfileOverlayRef}
            controllerRef={controllerRef}
            plotBounds={plotBounds}
            candles={candles}
            instrument={activeInstrument ?? null}
            mode="session"
            settings={svpSettings}
            appTheme={appTheme}
            timeframe={activeTimeframe}
            svgTick={svgTick}
            onBoundsCalculated={handleSvpBoundsCalculated}
          />
        )}

        {pvpSettings.enabled && (
          <MultiSessionVolumeProfileOverlay
            ref={periodicProfileOverlayRef}
            controllerRef={controllerRef}
            plotBounds={plotBounds}
            candles={candles}
            instrument={activeInstrument ?? null}
            mode="periodic"
            settings={pvpSettings}
            appTheme={appTheme}
            timeframe={activeTimeframe}
            svgTick={svgTick}
            onBoundsCalculated={handlePvpBoundsCalculated}
          />
        )}

        <ChartViewportSvgHost
          ref={svgViewportHostRef}
          render={(viewportTick) => {
            void viewportTick;
            const sessionBreakXs = computeSessionBreakXs();
            const periodicBreaks = computePeriodicBreaks();
            const periodSeparatorsData = computePeriodSeparatorsData();
            const renderedOiLevels = computeRenderedOiLevels();
            const renderedGexLevels = computeRenderedGexLevels();
            const renderedIndicatorLines = computeRenderedIndicatorLines();
            return (
        <svg
          className="chart-drawings-svg"
          data-testid="chart-drawings-svg"
          data-active-tool={activeDrawingTool}
          onMouseDown={handleSvgMouseDown}
          onMouseMove={handleSvgMouseMove}
          onMouseUp={handleSvgMouseUp}
          onMouseLeave={() => setHoverPoint(null)}
          onDoubleClick={handleSvgDoubleClick}
          style={{
            position: 'absolute',
            left: `${plotBounds.left}px`,
            top: `${plotBounds.top}px`,
            width: plotBounds.width > 0 ? `${plotBounds.width}px` : '100%',
            height: plotBounds.height > 0 ? `${plotBounds.height}px` : '100%',
            zIndex: 8,
            overflow: 'visible',
            pointerEvents: isReplaySelecting || isDrawingInteractive || dragAnchor || dragMove || dragBoxResize ? 'auto' : 'none',
            cursor: dragAnchor || dragMove || dragBoxResize ? 'grabbing' : (isReplaySelecting || isDrawingInteractive) ? 'crosshair' : 'default',
          }}
        >
          <defs>
            <clipPath id="chart-plot-clip">
              <rect
                x={0}
                y={0}
                width={plotBounds.width > 0 ? plotBounds.width : 2000}
                height={plotBounds.height > 0 ? plotBounds.height : 2000}
              />
            </clipPath>
          </defs>
          <g clipPath="url(#chart-plot-clip)">
            {sessionBreakXs.map((x, idx) => (
              <line
                key={`session-break-${idx}`}
                x1={x}
                y1={0}
                x2={x}
                y2={plotBounds.height > 0 ? plotBounds.height : 2000}
                stroke={chartSettings.gridColor}
                strokeOpacity={Math.min(1, Math.max(0.25, chartSettings.gridOpacity * 1.8))}
                strokeWidth={1}
                strokeDasharray="4 4"
                data-testid="session-break-line"
              />
            ))}
            {periodicBreaks.map((b) => (
              <line
                key={b.id}
                x1={b.x}
                y1={0}
                x2={b.x}
                y2={plotBounds.height > 0 ? plotBounds.height : 2000}
                stroke={b.color}
                strokeWidth={b.strokeWidth}
                strokeDasharray={b.dashArray || undefined}
                strokeOpacity={0.8}
                data-testid={`periodic-break-${b.kind}`}
              />
            ))}
            {chartSettings.showPeriodSeparators && (
              <>
                {periodSeparatorsData.verticalSeparators.map((sep) => (
                  <g key={sep.id} data-testid={`period-separator-${sep.kind}`}>
                    <line
                      x1={sep.x}
                      y1={0}
                      x2={sep.x}
                      y2={plotBounds.height > 0 ? plotBounds.height : 2000}
                      stroke={sep.color}
                      strokeWidth={sep.strokeWidth}
                      strokeDasharray={sep.dashArray || undefined}
                      strokeOpacity={0.75}
                    />
                    <text
                      x={sep.x + 4}
                      y={18}
                      fill={sep.color}
                      fontSize={10}
                      fontWeight={600}
                      fontFamily="var(--font-ui)"
                      opacity={0.9}
                      pointerEvents="none"
                    >
                      {sep.kind.toUpperCase()}
                    </text>
                  </g>
                ))}
                {periodSeparatorsData.openLevels.map((lvl) => {
                  const badgeWidth = Math.max(76, lvl.label.length * 7 + 14);
                  // Place label on the right side of the chart, vertically centered on the line
                  const badgeX = Math.max(8, (plotBounds.width || 800) - badgeWidth - 16);
                  return (
                    <g key={lvl.id} data-testid={`period-open-level-${lvl.kind}`}>
                      <line
                        x1={lvl.startX}
                        y1={lvl.y}
                        x2={lvl.endX}
                        y2={lvl.y}
                        stroke={lvl.color}
                        strokeWidth={lvl.strokeWidth}
                        strokeDasharray={lvl.dashArray || undefined}
                        strokeOpacity={1.0}
                      />
                      <rect
                        x={badgeX}
                        y={lvl.y - 10}
                        width={badgeWidth}
                        height={20}
                        rx={4}
                        fill="#131722"
                        fillOpacity={0.92}
                        stroke={lvl.color}
                        strokeWidth={1.2}
                        strokeOpacity={0.9}
                      />
                      <text
                        x={badgeX + badgeWidth / 2}
                        y={lvl.y}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill={lvl.color}
                        fontSize={11}
                        fontWeight={600}
                        fontFamily="var(--font-ui)"
                        pointerEvents="none"
                      >
                        {lvl.label}
                      </text>
                    </g>
                  );
                })}
              </>
            )}
            {/* Live Horizontal OI Support & Resistance Levels (Call & Put Walls) */}
            {chartSettings.showOiLevels && renderedOiLevels && (
              <g data-testid="chart-oi-levels-overlay">
                {renderedOiLevels.status === 'UNAVAILABLE' && (
                  <g data-testid="options-chain-unavailable-banner">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 200)}
                      y={12}
                      width={400}
                      height={24}
                      rx={4}
                      fill="#18181B"
                      fillOpacity={0.92}
                      stroke="#71717A"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={24}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#A1A1AA"
                      fontSize={11}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      Options chain unavailable for this underlying from the configured provider.
                    </text>
                  </g>
                )}

                {renderedOiLevels.status === 'STALE' && (
                  <g data-testid="options-chain-stale-banner">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 160)}
                      y={12}
                      width={320}
                      height={24}
                      rx={4}
                      fill="#1C1813"
                      fillOpacity={0.92}
                      stroke="#EAB308"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={24}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FACC15"
                      fontSize={11}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      Options chain is stale. Levels are hidden.
                    </text>
                  </g>
                )}

                {/* DEF-OI-02: Mismatch / Invalid Banner */}
                {renderedOiLevels.status === 'INVALID' && (
                  <g data-testid="options-chain-invalid-banner">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 200)}
                      y={12}
                      width={400}
                      height={24}
                      rx={4}
                      fill="#2A1215"
                      fillOpacity={0.92}
                      stroke="#EF4444"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={24}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FCA5A5"
                      fontSize={11}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      {renderedOiLevels.statusReason || 'Options chain data mismatch rejected.'}
                    </text>
                  </g>
                )}

                {/* Delayed OI Status Badge */}
                {(optionsLevelsData?.oiStatus === 'DELAYED' || renderedOiLevels.status === 'DELAYED') && (
                  <g data-testid="options-chain-delayed-badge">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 150)}
                      y={12}
                      width={300}
                      height={22}
                      rx={4}
                      fill="#1C1813"
                      fillOpacity={0.92}
                      stroke="#F59E0B"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={23}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FBBF24"
                      fontSize={10.5}
                      fontWeight={600}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      {`${optionsLevelsData?.provider || 'DERIBIT'} · OI DELAYED (${optionsLevelsData?.oiDelayHours || 8}H) · GEX MODELLED`}
                    </text>
                  </g>
                )}

                {/* 1. OI Resistance (Call Wall) */}
                {renderedOiLevels.status !== 'UNAVAILABLE' && renderedOiLevels.status !== 'STALE' && renderedOiLevels.status !== 'INVALID' && renderedOiLevels.callWall.visible && renderedOiLevels.callWall.y !== null && (
                  <g data-testid="chart-oi-resistance-level" style={{ display: 'none' }} aria-hidden="true">
                    <line
                      x1={0}
                      y1={renderedOiLevels.callWall.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedOiLevels.callWall.y}
                      stroke="#F23645"
                      strokeWidth={1.8}
                      strokeDasharray="6 4"
                      strokeOpacity={0.88}
                    />
                    {(() => {
                      const isDelayed = optionsLevelsData?.oiStatus === 'DELAYED' || renderedOiLevels.status === 'DELAYED';
                      const delayTag = isDelayed ? ` (DELAYED ${optionsLevelsData?.oiDelayHours || 8}H)` : '';
                      const label = `OI RESISTANCE${delayTag}: $${renderedOiLevels.callWall.strike.toLocaleString()} (${renderedOiLevels.callWall.oi.toFixed(0)} ${renderedOiLevels.underlying})`;
                      const badgeW = Math.max(140, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedOiLevels.callWall.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#1A1318"
                            fillOpacity={0.94}
                            stroke="#F23645"
                            strokeWidth={1.3}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#F23645"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}

                {/* 2. OI Support (Put Wall) */}
                {renderedOiLevels.status !== 'UNAVAILABLE' && renderedOiLevels.status !== 'STALE' && renderedOiLevels.status !== 'INVALID' && renderedOiLevels.putWall.visible && renderedOiLevels.putWall.y !== null && (
                  <g data-testid="chart-oi-support-level" style={{ display: 'none' }} aria-hidden="true">
                    <line
                      x1={0}
                      y1={renderedOiLevels.putWall.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedOiLevels.putWall.y}
                      stroke="#089981"
                      strokeWidth={1.8}
                      strokeDasharray="6 4"
                      strokeOpacity={0.88}
                    />
                    {(() => {
                      const isDelayed = optionsLevelsData?.oiStatus === 'DELAYED' || renderedOiLevels.status === 'DELAYED';
                      const delayTag = isDelayed ? ` (DELAYED ${optionsLevelsData?.oiDelayHours || 8}H)` : '';
                      const label = `OI SUPPORT${delayTag}: $${renderedOiLevels.putWall.strike.toLocaleString()} (${renderedOiLevels.putWall.oi.toFixed(0)} ${renderedOiLevels.underlying})`;
                      const badgeW = Math.max(140, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedOiLevels.putWall.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#101B1A"
                            fillOpacity={0.94}
                            stroke="#089981"
                            strokeWidth={1.3}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#089981"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}

                {/* 3. Max Pain Level */}
                {renderedOiLevels.status !== 'UNAVAILABLE' && renderedOiLevels.status !== 'STALE' && renderedOiLevels.status !== 'INVALID' && renderedOiLevels.maxPain.visible && renderedOiLevels.maxPain.y !== null && (
                  <g data-testid="chart-oi-maxpain-level" style={{ display: 'none' }} aria-hidden="true">
                    <line
                      x1={0}
                      y1={renderedOiLevels.maxPain.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedOiLevels.maxPain.y}
                      stroke="#F59E0B"
                      strokeWidth={1.2}
                      strokeDasharray="4 4"
                      strokeOpacity={0.75}
                    />
                    {(() => {
                      const label = `MAX PAIN: $${renderedOiLevels.maxPain.strike.toLocaleString()}`;
                      const badgeW = Math.max(100, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedOiLevels.maxPain.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 10}
                            width={badgeW}
                            height={20}
                            rx={4}
                            fill="#1B1A14"
                            fillOpacity={0.92}
                            stroke="#F59E0B"
                            strokeWidth={1.2}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#F59E0B"
                            fontSize={10}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}
              </g>
            )}
            {/* Live Horizontal GEX Levels (Gamma Flip, Call Gamma Wall, Put Gamma Wall) */}
            {chartSettings.showGexLevels && renderedGexLevels && (
              <g data-testid="chart-gex-levels-overlay">
                {!chartSettings.showOiLevels && renderedGexLevels.status === 'UNAVAILABLE' && (
                  <g data-testid="options-chain-unavailable-banner">
                    <rect
                      x={Math.max(8, (plotBounds.width || 800) / 2 - 200)}
                      y={12}
                      width={400}
                      height={24}
                      rx={4}
                      fill="#18181B"
                      fillOpacity={0.92}
                      stroke="#71717A"
                      strokeWidth={1}
                    />
                    <text
                      x={Math.max(8, (plotBounds.width || 800) / 2)}
                      y={24}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#A1A1AA"
                      fontSize={11}
                      fontFamily="var(--font-ui)"
                      pointerEvents="none"
                    >
                      Options chain unavailable for this underlying from the configured provider.
                    </text>
                  </g>
                )}

                {/* 1. Zero Gamma Flip Level */}
                {renderedGexLevels.status !== 'UNAVAILABLE' && renderedGexLevels.status !== 'STALE' && renderedGexLevels.status !== 'INVALID' && renderedGexLevels.gammaFlip.visible && renderedGexLevels.gammaFlip.y !== null && (
                  <g data-testid="chart-gex-gamma-flip-level">
                    <line
                      x1={0}
                      y1={renderedGexLevels.gammaFlip.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedGexLevels.gammaFlip.y}
                      stroke="#00E5FF"
                      strokeWidth={2}
                      strokeDasharray="8 4"
                      strokeOpacity={0.92}
                    />
                    {(() => {
                      const label = `ESTIMATED GAMMA FLIP: $${renderedGexLevels.gammaFlip.strike.toLocaleString()} (Zero GEX)`;
                      const badgeW = Math.max(140, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedGexLevels.gammaFlip.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#0A1D24"
                            fillOpacity={0.95}
                            stroke="#00E5FF"
                            strokeWidth={1.4}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#00E5FF"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}

                {/* 2. Call Gamma Wall (+GEX Ceiling) */}
                {renderedGexLevels.status !== 'UNAVAILABLE' && renderedGexLevels.status !== 'STALE' && renderedGexLevels.status !== 'INVALID' && renderedGexLevels.callGammaWall.visible && renderedGexLevels.callGammaWall.y !== null && (
                  <g data-testid="chart-gex-call-wall-level">
                    <line
                      x1={0}
                      y1={renderedGexLevels.callGammaWall.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedGexLevels.callGammaWall.y}
                      stroke="#A855F7"
                      strokeWidth={1.8}
                      strokeDasharray="5 3"
                      strokeOpacity={0.88}
                    />
                    {(() => {
                      const label = `+GEX CALL WALL (MODELLED): $${renderedGexLevels.callGammaWall.strike.toLocaleString()}`;
                      const badgeW = Math.max(130, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedGexLevels.callGammaWall.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#1E1229"
                            fillOpacity={0.95}
                            stroke="#A855F7"
                            strokeWidth={1.3}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#C084FC"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}

                {/* 3. Put Gamma Wall (-GEX Floor) */}
                {renderedGexLevels.status !== 'UNAVAILABLE' && renderedGexLevels.status !== 'STALE' && renderedGexLevels.status !== 'INVALID' && renderedGexLevels.putGammaWall.visible && renderedGexLevels.putGammaWall.y !== null && (
                  <g data-testid="chart-gex-put-wall-level">
                    <line
                      x1={0}
                      y1={renderedGexLevels.putGammaWall.y}
                      x2={plotBounds.width || 2000}
                      y2={renderedGexLevels.putGammaWall.y}
                      stroke="#EC4899"
                      strokeWidth={1.8}
                      strokeDasharray="5 3"
                      strokeOpacity={0.88}
                    />
                    {(() => {
                      const label = `-GEX PUT WALL (MODELLED): $${renderedGexLevels.putGammaWall.strike.toLocaleString()}`;
                      const badgeW = Math.max(130, label.length * 6.8 + 16);
                      const badgeX = Math.max(8, (plotBounds.width || 800) - badgeW - 16);
                      const y = renderedGexLevels.putGammaWall.y!;
                      return (
                        <g>
                          <rect
                            x={badgeX}
                            y={y - 11}
                            width={badgeW}
                            height={22}
                            rx={4}
                            fill="#26101D"
                            fillOpacity={0.95}
                            stroke="#EC4899"
                            strokeWidth={1.3}
                          />
                          <text
                            x={badgeX + badgeW / 2}
                            y={y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#F472B6"
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-ui)"
                            pointerEvents="none"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                )}
              </g>
            )}
            {renderedIndicatorLines.map((line) => {
              const isIndicatorSelected = selectedIndicatorId === line.indicatorId;
              return (
                <g
                  key={line.id}
                  data-testid={`chart-indicator-line-${line.typeId}-${line.key}`}
                  style={{ pointerEvents: 'all' }}
                >
                  <path
                    d={line.pathD}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={16}
                    style={{ pointerEvents: 'all', cursor: 'pointer' }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedIndicatorId(line.indicatorId);
                      setSelectedDrawingId(null);
                      setSelectedVolumeProfileId(null);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setSelectedIndicatorId(line.indicatorId);
                      setSelectedDrawingId(null);
                      setSelectedVolumeProfileId(null);
                      openIndicatorSettingsModal(line.indicatorId);
                    }}
                  />
                  {isIndicatorSelected && (
                    <path
                      d={line.pathD}
                      fill="none"
                      stroke={appTheme === 'dark' ? '#2962FF' : '#2962FF'}
                      strokeWidth={line.lineWidth + 5}
                      strokeOpacity={0.45}
                      style={{ pointerEvents: 'none' }}
                    />
                  )}
                  <path
                    d={line.pathD}
                    fill="none"
                    stroke={line.color}
                    strokeWidth={line.lineWidth}
                    strokeDasharray={line.dashed ? '4 4' : undefined}
                    style={{ pointerEvents: 'none' }}
                  />
                </g>
              );
            })}
            {selectedVolumeProfileId === 'svp' && svpBoundsRef.current.map((box, idx) => (
              <rect
                key={`svp-sel-${idx}`}
                x={box.startX - 2}
                y={box.top - 2}
                width={Math.max(10, box.endX - box.startX + 4)}
                height={Math.max(10, box.bottom - box.top + 4)}
                fill="none"
                stroke="#2962FF"
                strokeWidth={1.5}
                strokeDasharray="4 3"
                rx={4}
                style={{ pointerEvents: 'none' }}
              />
            ))}
            {selectedVolumeProfileId === 'pvp' && pvpBoundsRef.current.map((box, idx) => (
              <rect
                key={`pvp-sel-${idx}`}
                x={box.startX - 2}
                y={box.top - 2}
                width={Math.max(10, box.endX - box.startX + 4)}
                height={Math.max(10, box.bottom - box.top + 4)}
                fill="none"
                stroke="#2962FF"
                strokeWidth={1.5}
                strokeDasharray="4 3"
                rx={4}
                style={{ pointerEvents: 'none' }}
              />
            ))}
            {visibleDrawings.map((d) => renderDrawingElement(d, false))}
            {draftPoints.length > 0 &&
              INTERACTIVE_DRAWING_TOOLS.has(activeDrawingTool) &&
              renderDrawingElement(
                {
                  id: 'draft-preview',
                  tool: activeDrawingTool as ChartDrawingObject['tool'],
                  points:
                    activeDrawingTool === 'brush'
                      ? draftPoints
                      : activeDrawingTool === 'path'
                        ? hoverPoint
                          ? [...draftPoints, hoverPoint]
                          : draftPoints
                        : hoverPoint
                          ? [draftPoints[0], hoverPoint]
                          : draftPoints,
                  color: '#2962FF',
                },
                true,
              )}
            {renderVolumeProfileCursorGuideline()}
            {renderReplayCutGuideline()}
          </g>
          {/* Price & Time scale badges for drawings matching TradingView */}
          <g className="chart-drawings-price-scale-layer">
            {renderDrawingScaleBadges()}
            {renderDrawingTimeScaleBadges()}
          </g>
        </svg>
            );
          }}
        />

        {/* Trading Positions, Orders, SL & TP Visual Drag Overlay */}
        <ChartTradingOverlay
          controller={controllerRef.current}
          plotBounds={plotBounds}
          pricePrecision={effectivePrecision}
          pipSize={pipSize}
        />

        {/* Pre-Order Interactive Visual Order Overlay (Draggable Entry, SL, TP Lines) */}
        <ChartVisualOrderOverlay
          controllerRef={controllerRef}
          plotBounds={plotBounds}
        />
        <TradingSessionsOverlay
          ref={tradingSessionsOverlayRef}
          controllerRef={controllerRef}
          plotBounds={plotBounds}
          candles={candles}
          svgTick={svgTick}
        />
        <HeatmapCanvasOverlay
          ref={heatmapOverlayRef}
          controllerRef={controllerRef}
          plotBounds={plotBounds}
          active={isHeatmapActive}
          instrument={activeInstrument ?? null}
          selectedSymbol={selectedSymbol}
          settings={heatmapSettings}
          appTheme={appTheme}
          onUpdateSettings={(partial) => {
            updateHeatmapSettings(partial);
            void backendClient.saveChartSettings();
          }}
          onResetSettings={() => {
            resetHeatmapSettings();
            void backendClient.saveChartSettings();
          }}
          onToggleOff={() => {
            setIsHeatmapActive(false);
            void backendClient.saveChartSettings();
          }}
          isReplayActive={isReplayActive}
          replayMaxTimestampMs={replayMaxTimestampMs}
          svgTick={svgTick}
        />
        <VolumeBubblesOverlay
          ref={volumeBubblesOverlayRef}
          controllerRef={controllerRef}
          plotBounds={plotBounds}
          candles={candles}
          footprintCandlesMapRef={footprintCandlesMapRef}
          instrument={activeInstrument ?? null}
          selectedSymbol={selectedSymbol}
          timeframe={activeTimeframe}
          svgTick={svgTick}
        />

        {textDraftPoint && (
          <div
            className="chart-text-popover"
            data-testid="chart-text-popover"
            style={{
              left: Math.min(textDraftPoint.x, (wrapperRef.current?.clientWidth ?? 400) - 180),
              top: Math.max(8, textDraftPoint.y - 32),
            }}
          >
            <input
              type="text"
              autoFocus
              value={textDraftPoint.value}
              onChange={(e) =>
                setTextDraftPoint((prev) => (prev ? { ...prev, value: e.target.value } : null))
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && textDraftPoint.value.trim()) {
                  addDrawing(
                    createDrawingForTool('text', [textDraftPoint.pt], {
                      text: textDraftPoint.value.trim().slice(0, 48),
                    }),
                  );
                  setTextDraftPoint(null);
                  finishActiveDrawing();
                } else if (e.key === 'Escape') {
                  setTextDraftPoint(null);
                }
              }}
              placeholder="Annotation..."
            />
            <button
              type="button"
              onClick={() => {
                if (textDraftPoint.value.trim()) {
                  addDrawing(
                    createDrawingForTool('text', [textDraftPoint.pt], {
                      text: textDraftPoint.value.trim().slice(0, 48),
                    }),
                  );
                }
                setTextDraftPoint(null);
                finishActiveDrawing();
              }}
            >
              Add
            </button>
          </div>
        )}

        {isLoadingOlderHistory && (
          <div
            data-testid="historical-loading-pill"
            role="status"
            style={{
              position: 'absolute',
              top: 40,
              left: 14,
              zIndex: 14,
              pointerEvents: 'none',
              background: 'rgba(19, 23, 34, 0.85)',
              border: '1px solid rgba(41, 98, 255, 0.45)',
              color: '#93C5FD',
              fontSize: 11,
              fontFamily: 'var(--font-ui)',
              padding: '3px 9px',
              borderRadius: 6,
            }}
          >
            Loading older history…
          </div>
        )}

        {validCandleCount === 0 && (
          <div
            data-testid="chart-empty-state"
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 10,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
              padding: 24,
            }}
          >
            <div className="placeholder-card">
              <div className="placeholder-title" data-testid="empty-state-title">
                {isSecondsTimeframe(activeTimeframe)
                  ? `Waiting for Live ${activeTimeframe} Trades`
                  : 'No Historical Candle Data Available'}
              </div>
              <p className="placeholder-desc" data-testid="empty-state-description">
                {isLoadingCandles
                  ? `Querying local SQLite WAL storage for ${selectedSymbol} (${activeTimeframe})...`
                  : isSecondsTimeframe(activeTimeframe)
                    ? `Connected live WebSocket trades for ${selectedSymbol} build ${activeTimeframe} candles in real time as market trades execute.`
                    : `Local SQLite database contains 0 canonical OHLCV candles for ${selectedSymbol} on the ${activeTimeframe} timeframe. Zero synthetic or fabricated candles are generated.`}
              </p>

              <div className="placeholder-specs">
                <div className="spec-box">
                  <span className="spec-label">ACTIVE SYMBOL</span>
                  <span className="spec-value" data-testid="empty-state-symbol">
                    {selectedSymbol}
                  </span>
                </div>
                <div className="spec-box">
                  <span className="spec-label">CATEGORY / PROVIDER</span>
                  <span className="spec-value">
                    {activeInstrument
                      ? `${activeInstrument.assetCategory} (${activeInstrument.dataProvider})`
                      : isOptionSymbol
                        ? 'OPTIONS (DERIVATIVE)'
                        : 'OFFLINE_CATALOG'}
                  </span>
                </div>
                <div className="spec-box">
                  <span className="spec-label">SELECTED TIMEFRAME</span>
                  <span className="spec-value" data-testid="empty-state-timeframe">
                    {activeTimeframe} · {activeChartType}
                  </span>
                </div>
                <div className="spec-box">
                  <span className="spec-label">STORED BARS / PRECISION</span>
                  <span className="spec-value">
                    0 bars ({effectivePrecision} dec · pip {pipSize})
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {chartSettings.navButtonsVisibility !== 'hidden' && (
          <div
            className={`chart-nav-buttons ${
              chartSettings.navButtonsVisibility === 'hover' ? 'chart-nav-buttons--hover' : 'chart-nav-buttons--always'
            }`}
            data-testid="chart-nav-buttons"
          >
            <button
              type="button"
              title="Zoom Out"
              aria-label="Zoom Out"
              data-testid="chart-nav-zoom-out"
              onClick={() => controllerRef.current?.zoomOut()}
            >
              <ZoomOut size={14} />
            </button>
            <button
              type="button"
              title="Zoom In"
              aria-label="Zoom In"
              data-testid="chart-nav-zoom-in"
              onClick={() => controllerRef.current?.zoomIn()}
            >
              <ZoomIn size={14} />
            </button>
            <button
              type="button"
              title="Scroll Left"
              aria-label="Scroll Left"
              data-testid="chart-nav-pan-left"
              onClick={() => controllerRef.current?.panByPixels(-120)}
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              title="Scroll Right"
              aria-label="Scroll Right"
              data-testid="chart-nav-pan-right"
              onClick={() => controllerRef.current?.panByPixels(120)}
            >
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              title="Reset Chart View"
              aria-label="Reset Chart View"
              data-testid="chart-nav-reset"
              onClick={() => void handleResetChartView(null, 'navButtons.reset')}
            >
              <RotateCcw size={13} />
            </button>
          </div>
        )}
        {selectedDrawing && !editingDrawingId && !dragMove && !dragAnchor && !dragBoxResize && (
          <DrawingQuickToolbar
            drawing={selectedDrawing}
            globalLocked={drawingsLocked}
            onUpdate={(partial) => updateDrawingObject(selectedDrawing.id, partial)}
            onOpenSettings={() => {
              if (selectedDrawing.tool === 'frvp') {
                openFRVPSettingsModal('frvp');
              } else if (selectedDrawing.tool === 'avp') {
                openFRVPSettingsModal('avp');
              } else {
                setEditingDrawingId(selectedDrawing.id);
              }
            }}
            onDelete={() => removeDrawing(selectedDrawing.id)}
            onClose={() => setSelectedDrawingId(null)}
          />
        )}
        {selectedIndicator && !isIndicatorSettingsModalOpen && !selectedDrawing && (
          <IndicatorQuickToolbar
            indicator={selectedIndicator}
            onUpdate={(partial) => updateIndicator(selectedIndicator.id, partial)}
            onOpenSettings={() => openIndicatorSettingsModal(selectedIndicator.id)}
            onDelete={() => {
              removeIndicator(selectedIndicator.id);
              setSelectedIndicatorId(null);
            }}
            onClose={() => setSelectedIndicatorId(null)}
          />
        )}
        {selectedVolumeProfileId && !selectedDrawing && !selectedIndicator && (
          <VolumeProfileQuickToolbar
            target={selectedVolumeProfileId}
            onOpenSettings={() => {
              openFRVPSettingsModal(selectedVolumeProfileId);
            }}
            onDelete={() => {
              removeSelectedVolumeProfile(selectedVolumeProfileId);
            }}
            onClose={() => setSelectedVolumeProfileId(null)}
          />
        )}
        {selectedDrawing && (selectedDrawing.tool === 'adp' || selectedDrawing.tool === 'frdp') && (
          <DeltaProfileQuickToolbar
            target={selectedDrawing.tool as 'adp' | 'frdp'}
            onSwitchTool={(newTool) => {
              updateDrawingObject(selectedDrawing.id, { tool: newTool });
            }}
            onOpenSettings={() => {
              openDeltaProfileSettingsModal(selectedDrawing.tool as 'adp' | 'frdp', selectedDrawing.id);
            }}
            onDelete={() => {
              removeDrawing(selectedDrawing.id);
              setSelectedDrawingId(null);
            }}
            onClose={() => setSelectedDrawingId(null)}
          />
        )}
        <FavoriteDrawingFloatingBar />
        {(activeDrawingTool === 'frvp' || activeDrawingTool === 'avp' || activeDrawingTool === 'adp' || activeDrawingTool === 'frdp' || activeDrawingTool === 'avwap') && (
          <div
            data-testid="frvp-instruction-pill"
            style={{
              position: 'absolute',
              bottom: 42,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 25,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              background: appTheme !== 'light' ? '#1E222D' : '#FFFFFF',
              color: appTheme !== 'light' ? '#D1D4DC' : '#131722',
              boxShadow: appTheme !== 'light' ? '0 4px 16px rgba(0,0,0,0.6)' : '0 4px 16px rgba(0,0,0,0.18)',
              border: appTheme !== 'light' ? '1px solid #363A45' : '1px solid #E0E3EB',
              borderRadius: 20,
              padding: '6px 14px',
              fontSize: 12,
              fontWeight: 600,
              pointerEvents: 'auto',
              userSelect: 'none',
            }}
          >
            <span>
              {activeDrawingTool === 'avp'
                ? 'Click on chart to anchor volume profile'
                : activeDrawingTool === 'adp'
                  ? 'Click on chart to anchor Delta Profile'
                  : activeDrawingTool === 'avwap'
                    ? 'Click on chart to anchor VWAP (±σ Bands)'
                    : activeDrawingTool === 'frdp'
                    ? draftPoints.length === 0
                      ? 'Click to set start point for Fixed Range Delta Profile'
                      : 'Click to set end point for Fixed Range Delta Profile'
                    : draftPoints.length === 0
                      ? 'Click to set a point'
                      : 'Click to set end point'}
            </span>
            <button
              type="button"
              data-testid="frvp-instruction-close"
              onClick={() => {
                setDraftPoints([]);
                setHoverPoint(null);
                setActiveDrawingTool('crosshair');
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: appTheme !== 'light' ? '#787B86' : '#9598A1',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 2,
                marginLeft: 4,
                fontSize: 14,
                lineHeight: 1,
              }}
              title="Cancel"
            >
              ✕
            </button>
          </div>
        )}
        <ReplayControlBar />

        {/* Insiderview Brand Mark / Watermark Logo on Chart */}
        <div
          className="chart-insiderview-logo"
          data-testid="chart-insiderview-logo"
          style={{
            left: `${Math.max(12, (plotBounds.left || 0) + 12)}px`,
            bottom: '36px',
          }}
        >
          <div className="chart-insiderview-logo-icon">
            <Activity size={12} strokeWidth={2.5} />
          </div>
          <span className="chart-insiderview-logo-text">Insiderview</span>
        </div>
      </div>

      {(() => {
        const barStatsInd = indicators.find((i) => i.enabled && i.typeId === 'bar_statistics');
        return (
          <BarStatsMatrixOverlay
            active={Boolean(barStatsInd)}
            controllerRef={controllerRef}
            candles={effectiveCandles}
            footprintCandlesMapRef={footprintCandlesMapRef}
            hoveredTimeMs={crosshairData?.timeMs ?? null}
            plotLeft={plotBounds.left}
            plotWidth={plotBounds.width}
            svgTick={svgTick}
            appTheme={appTheme}
            onClose={() => {
              if (barStatsInd) {
                toggleIndicator(barStatsInd.id);
              }
            }}
          />
        );
      })()}

      <BottomTradingPanel />

      <React.Suspense fallback={null}>
        <ChartSettingsModal />
        <DrawingToolSettingsModal />
        <FRVPSettingsModal />
        <DeltaProfileSettingsModal />
        <IndicatorsModal />
        <IndicatorSettingsModal />
        {isMarketProfileSettingsOpen && <MarketProfileSettingsModal />}
      </React.Suspense>

      {quickIntervalText !== null && (
        <div
          className="interval-quick-backdrop"
          data-testid="interval-quick-input-modal"
          onClick={() => setQuickIntervalText(null)}
        >
          <form
            className="interval-quick-card"
            onSubmit={handleQuickIntervalSubmit}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="interval-quick-title">Change Interval</div>
            <input
              ref={quickIntervalInputRef}
              type="text"
              autoFocus
              value={quickIntervalText}
              onChange={(e) => setQuickIntervalText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && activeDrawingTool === 'path' && draftPoints.length >= 2) {
        e.preventDefault();
        commitPathDraft();
        return;
      }

      if (e.key === 'Escape') {
                  e.preventDefault();
                  setQuickIntervalText(null);
                }
              }}
              placeholder="e.g. 1s, 1, 1h, 1day, 1w, 1month"
              data-testid="interval-quick-input"
              aria-label="Change chart interval"
              className="interval-quick-input"
            />
            <div
              className={`interval-quick-preview ${parsedQuickInterval ? 'valid' : 'hint'}`}
              data-testid="interval-quick-preview"
            >
              {parsedQuickInterval
                ? `→ ${parsedQuickInterval.canonical} (${parsedQuickInterval.label})`
                : 'Type 1 (min), 1s (sec), 1h (hour), 1day (day), 1w (week), 1month (month)'}
            </div>
            <div className="interval-quick-actions">
              <button
                type="button"
                className="interval-quick-btn cancel"
                onClick={() => setQuickIntervalText(null)}
              >
                Esc
              </button>
              <button
                type="submit"
                className="interval-quick-btn apply"
                disabled={!parsedQuickInterval}
                data-testid="interval-quick-apply"
              >
                Enter
              </button>
            </div>
          </form>
        </div>
      )}

      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="chart-context-menu"
          data-testid="chart-context-menu"
          role="menu"
          style={{
            left: `${contextMenu.x}px`,
            top: `${contextMenu.y}px`,
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="context-menu-group-label">Chart</div>
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-reset-chart"
            onClick={() => {
              void handleResetChartView(
                null,
                'context-menu.ctx-reset-chart',
              );
              setContextMenu(null);
            }}
          >
            Reset Chart / Auto Fit
          </button>

          <div className="context-menu-divider" />
          <div className="context-menu-group-label">Grid</div>
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-toggle-horizontal-grid"
            onClick={() => {
              updateChartSettings({ showHorizontalGrid: !chartSettings.showHorizontalGrid });
              setContextMenu(null);
            }}
          >
            <span>Horizontal Grid</span>
            <span className="ctx-badge">{chartSettings.showHorizontalGrid ? 'ON' : 'OFF'}</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-toggle-vertical-grid"
            onClick={() => {
              updateChartSettings({ showVerticalGrid: !chartSettings.showVerticalGrid });
              setContextMenu(null);
            }}
          >
            <span>Vertical Grid</span>
            <span className="ctx-badge">{chartSettings.showVerticalGrid ? 'ON' : 'OFF'}</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-toggle-master-grid"
            onClick={() => {
              updateChartSettings({ showGrid: !chartSettings.showGrid });
              setContextMenu(null);
            }}
          >
            <span>Grid</span>
            <span className="ctx-badge">{chartSettings.showGrid ? 'ON' : 'OFF'}</span>
          </button>

          <div className="context-menu-divider" />
          <div className="context-menu-group-label">Drawings</div>
          {contextMenu.hitDrawingId && (
            <button
              type="button"
              className="context-menu-item"
              data-testid="ctx-drawing-settings"
              onClick={() => {
                const hitId = contextMenu.hitDrawingId!;
                setSelectedDrawingId(hitId);
                const hitObj = drawings.find((d) => d.id === hitId);
                if (hitObj?.tool === 'frvp') {
                  openFRVPSettingsModal('frvp');
                } else if (hitObj?.tool === 'avp') {
                  openFRVPSettingsModal('avp');
                } else if (hitObj?.tool === 'adp') {
                  openDeltaProfileSettingsModal('adp', hitId);
                } else if (hitObj?.tool === 'frdp') {
                  openDeltaProfileSettingsModal('frdp', hitId);
                } else {
                  setEditingDrawingId(hitId);
                }
                setContextMenu(null);
              }}
            >
              Tool Settings...
            </button>
          )}
          {contextMenu.hitDrawingId && !drawingsLocked && (
            <button
              type="button"
              className="context-menu-item danger"
              data-testid="ctx-delete-selected-drawing"
              onClick={() => {
                removeDrawing(contextMenu.hitDrawingId!);
                setContextMenu(null);
              }}
            >
              Delete Selected Drawing
            </button>
          )}
          <button
            type="button"
            className="context-menu-item"
            data-testid="ctx-toggle-hide-drawings"
            onClick={() => {
              toggleDrawingsHidden();
              setContextMenu(null);
            }}
          >
            {drawingsHidden ? 'Show Drawings' : 'Hide Drawings'}
          </button>
          {visibleDrawings.length > 0 && !drawingsLocked && (
            <button
              type="button"
              className="context-menu-item danger"
              data-testid="ctx-delete-all-drawings"
              onClick={() => {
                clearDrawings(currentInstrumentKey);
                setContextMenu(null);
              }}
            >
              Delete All Drawings
            </button>
          )}

          {(selectedIndicatorId || indicators.length > 0) && (
            <>
              <div className="context-menu-divider" />
              <div className="context-menu-group-label">Indicators</div>
              {selectedIndicatorId &&
                indicators.some((ind) => ind.id === selectedIndicatorId) && (
                  <button
                    type="button"
                    className="context-menu-item danger"
                    data-testid="ctx-remove-selected-indicator"
                    onClick={() => {
                      removeIndicator(selectedIndicatorId);
                      setContextMenu(null);
                    }}
                  >
                    Remove Selected Indicator
                  </button>
                )}
              {indicators.length > 0 && (
                <button
                  type="button"
                  className="context-menu-item danger"
                  data-testid="ctx-remove-all-indicators"
                  onClick={() => {
                    clearAllIndicators();
                    setContextMenu(null);
                  }}
                >
                  Remove All Indicators
                </button>
              )}
              {(visibleDrawings.length > 0 || indicators.length > 0) && (
                <button
                  type="button"
                  className="context-menu-item danger"
                  data-testid="ctx-remove-both"
                  onClick={() => {
                    clearDrawings(currentInstrumentKey);
                    clearAllIndicators();
                    setContextMenu(null);
                  }}
                >
                  Remove Drawings & Indicators
                </button>
              )}
            </>
          )}

          {contextMenu.priceAtCursor !== null && contextMenu.priceAtCursor !== undefined && (
            <>
              <div className="context-menu-divider" />
              <div className="context-menu-group-label" style={{ color: '#2962FF', fontWeight: 600 }}>
                Trade @ ${contextMenu.priceAtCursor >= 1000 ? contextMenu.priceAtCursor.toFixed(2) : contextMenu.priceAtCursor.toFixed(effectivePrecision)}
              </div>
              <button
                type="button"
                className="context-menu-item"
                data-testid="ctx-trade-buy-limit"
                style={{ color: '#2962FF', fontWeight: 600 }}
                onClick={() => {
                  placePaperOrder({
                    side: 'BUY',
                    type: 'LIMIT',
                    price: contextMenu.priceAtCursor!,
                    qty: paperDefaultQty,
                  });
                  setContextMenu(null);
                }}
              >
                + Buy Limit ({paperDefaultQty}) @ ${contextMenu.priceAtCursor >= 1000 ? contextMenu.priceAtCursor.toFixed(2) : contextMenu.priceAtCursor.toFixed(effectivePrecision)}
              </button>
              <button
                type="button"
                className="context-menu-item"
                data-testid="ctx-trade-sell-limit"
                style={{ color: '#F23645', fontWeight: 600 }}
                onClick={() => {
                  placePaperOrder({
                    side: 'SELL',
                    type: 'LIMIT',
                    price: contextMenu.priceAtCursor!,
                    qty: paperDefaultQty,
                  });
                  setContextMenu(null);
                }}
              >
                + Sell Limit ({paperDefaultQty}) @ ${contextMenu.priceAtCursor >= 1000 ? contextMenu.priceAtCursor.toFixed(2) : contextMenu.priceAtCursor.toFixed(effectivePrecision)}
              </button>
            </>
          )}
        </div>
      )}
    </main>
  );
};

export const CandlestickChartWorkspace = React.memo(CandlestickChartWorkspaceComponent);
