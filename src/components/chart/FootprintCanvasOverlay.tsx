import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { BarChart3, GripHorizontal, Info, RotateCcw, Settings, X, ZoomIn } from 'lucide-react';
import {
  resolveEffectiveThemeCandleColors,
  type CandlestickChartController,
} from '../../chart-engine/CandlestickChartController';
import { WebGL2RectBatchRenderer } from '../../tv-engine';
import {
  FootprintLabelSpriteAtlas,
  hexToRgbaCached as hexToRgba,
} from '../../chart-engine/footprint-sprite-atlas';
import { useAppStore } from '../../store/useAppStore';
import { resolveFootprintProvenanceBadge } from '../../utils/liveDataSource';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
import { isSameTimeframe } from '../../utils/timeframe';
import {
  computeCandleOrderFlowMetrics,
  decimalsOfStep,
  evaluateMitigationAndNakedPocs,
  FOOTPRINT_PRO_TEMPLATES,
  formatFootprintCellVolume,
  formatFootprintVolume,
  isExecutedTradeFootprint,
  mergeLiveFootprintUpdate,
  resolveEffectiveTickStep,
  type FootprintAvailabilityUiState,
  type FootprintCandleMetrics,
} from '../../chart-engine/footprint';
import type {
  AppThemeId,
  CanonicalCandle,
  FootprintCandle,
  FootprintDisplaySettings,
  FootprintLiveUpdateEvent,
  FootprintScalingMode,
  FootprintStyleMode,
  FootprintTickGroupingMode,
  Instrument,
  StackedImbalanceZone,
  Timeframe,
} from '../../types/market';

interface HoveredFootprintCellInfo {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  candleOpenMs: number;
  priceLevel: number;
  bidVolume: number;
  askVolume: number;
  totalVolume: number;
  delta: number;
  tradeCount: number;
  isPoc: boolean;
  inValueArea?: boolean;
  isBidImb: boolean;
  isAskImb: boolean;
  isWhale: boolean;
  isEstimated?: boolean;
  imbalanceRatioLabel: string;
}

export interface FootprintCanvasHandle {
  setCandles: (candles: FootprintCandle[]) => void;
  applyLiveUpdate: (event: FootprintLiveUpdateEvent) => boolean;
  clear: () => void;
  requestDraw: (fromAfterPaint?: boolean) => void;
  openControls: () => void;
}

interface FootprintCanvasOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  active: boolean;
  innerCandle?: boolean;
  instrument: Instrument | null;
  selectedSymbol: string;
  timeframe: Timeframe;
  settings: FootprintDisplaySettings;
  appTheme: AppThemeId;
  availabilityState: FootprintAvailabilityUiState;
  loading: boolean;
  error: string | null;
  summaryCandle: FootprintCandle | null;
  onUpdateSettings: (partial: Partial<FootprintDisplaySettings>) => void;
  onResetSettings: () => void;
  onToggleFootprintOff: () => void;
  svgTick?: number;
  isReplayActive?: boolean;
  replayMaxTimestampMs?: number | null;
}

const TICK_MULTIPLIER_OPTIONS: ReadonlyArray<{ value: FootprintTickGroupingMode; label: string }> = [
  { value: 'auto', label: 'Auto (Zoom)' },
  { value: 1, label: '1x (Exact Tick)' },
  { value: 2, label: '2x' },
  { value: 5, label: '5x' },
  { value: 10, label: '10x' },
  { value: 25, label: '25x' },
  { value: 50, label: '50x' },
  { value: 100, label: '100x' },
  { value: 250, label: '250x' },
  { value: 500, label: '500x' },
  { value: 1000, label: '1000x' },
];

const IMBALANCE_RATIO_OPTIONS = [1.5, 2.0, 2.5, 3.0, 4.0, 5.0] as const;

const FP_FONT_FAMILY =
  "'Inter', 'Segoe UI', -apple-system, BlinkMacSystemFont, 'Roboto', system-ui, sans-serif";

function strokeBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (typeof ctx.strokeRect === 'function') {
    ctx.strokeRect(x, y, w, h);
    return;
  }
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.stroke();
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  if (rad === 0) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function fillRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fillStyle: string,
): void {
  if (w <= 0 || h <= 0) return;
  ctx.fillStyle = fillStyle;
  if (
    r <= 0.5 ||
    w < 4 ||
    h < 4 ||
    typeof ctx.arcTo !== 'function' ||
    typeof ctx.fill !== 'function'
  ) {
    ctx.fillRect(x, y, w, h);
    return;
  }
  ctx.beginPath();
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fill();
}

function strokeRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  strokeStyle: string,
  lineWidth = 1,
): void {
  if (w <= 0 || h <= 0) return;
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  if (
    r <= 0.5 ||
    w < 4 ||
    h < 4 ||
    typeof ctx.arcTo !== 'function'
  ) {
    strokeBox(ctx, x, y, w, h);
    return;
  }
  ctx.beginPath();
  roundRectPath(ctx, x, y, w, h, r);
  ctx.stroke();
}

interface CandleVisualPalette {
  bullColor: string;
  bearColor: string;
  bullWickColor: string;
  bearWickColor: string;
  bullBorderColor: string;
  bearBorderColor: string;
  showBody: boolean;
  showBorder: boolean;
  showWick: boolean;
}

const DEFAULT_CANDLE_PALETTE: CandleVisualPalette = {
  bullColor: '#089981',
  bearColor: '#F23645',
  bullWickColor: '#089981',
  bearWickColor: '#F23645',
  bullBorderColor: '#089981',
  bearBorderColor: '#F23645',
  showBody: true,
  showBorder: true,
  showWick: true,
};

function snapEdge(val: number, dpr: number): number {
  return Math.round(val * dpr) / dpr;
}

/**
 * Draw a crisp vertical imbalance indicator bar along the outer left/right edge of a footprint block.
 * Outer-left edge (`side === 'left'`) denotes Bid/Sell imbalance; outer-right edge
 * (`side === 'right'`) denotes Ask/Buy imbalance so block edges stand out while values remain crisp.
 */
function drawImbalanceCornerMarker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  side: 'left' | 'right',
  color: string,
  dpr = 1,
): void {
  if (w < 3 || h < 2) return;
  const rx = snapEdge(x, dpr);
  const ry = snapEdge(y, dpr);
  const rw = Math.max(2, snapEdge(x + w, dpr) - rx);
  const rh = Math.max(2, snapEdge(y + h, dpr) - ry);
  const barW = Math.max(2.5, Math.min(3.5, Math.floor(rw * 0.16) || 2.5));

  ctx.fillStyle = color;
  if (side === 'left') {
    ctx.fillRect(rx, ry, barW, rh);
  } else {
    ctx.fillRect(rx + rw - barW, ry, barW, rh);
  }
}

/**
 * Draw the sleek translucent OHLC body shade extending to the right of the left candle spine
 * (matches institutional Footprint candlestick aesthetic: crisp thin left OHLC spine + soft
 * translucent open-to-close body fill).
 */
function drawFootprintBodyShade(
  ctx: CanvasRenderingContext2D,
  priceToY: (price: number) => number | null,
  candle: CanonicalCandle,
  shadeLeft: number,
  shadeW: number,
  dpr = 1,
  isLight = false,
  palette: CandleVisualPalette = DEFAULT_CANDLE_PALETTE,
  alphaOverride?: number,
): void {
  if (shadeW <= 1) return;
  const yOpen = priceToY(candle.open);
  const yClose = priceToY(candle.close);
  if (yOpen === null || yClose === null) return;
  const isUp = candle.close >= candle.open;
  const bodyColor = isUp ? palette.bullColor : palette.bearColor;
  const xL = snapEdge(shadeLeft, dpr);
  const xR = snapEdge(shadeLeft + shadeW, dpr);
  const wPx = Math.max(1, xR - xL);
  const yTop = snapEdge(Math.min(yOpen, yClose), dpr);
  const yBot = snapEdge(Math.max(yOpen, yClose), dpr);
  const hPx = Math.max(Math.max(1.5, 1.5 / dpr), yBot - yTop);
  ctx.fillStyle = hexToRgba(bodyColor, alphaOverride ?? (isLight ? 0.14 : 0.18));
  ctx.fillRect(xL, yTop, wPx, hPx);
}

/**
 * Draw a pixel-aligned OHLC vertical candle body + high-low wick at `spineLeft` (`spineW` px wide).
 * Matches LightweightCharts' crisp candlestick contrast without dark outline dimming.
 */
function drawCandleOhlcSpine(
  ctx: CanvasRenderingContext2D,
  priceToY: (price: number) => number | null,
  candle: CanonicalCandle,
  spineLeft: number,
  spineW: number,
  dpr = 1,
  palette: CandleVisualPalette = DEFAULT_CANDLE_PALETTE,
): void {
  const yOpen = priceToY(candle.open);
  const yClose = priceToY(candle.close);
  const yHigh = priceToY(candle.high);
  const yLow = priceToY(candle.low);
  const isUp = candle.close >= candle.open;
  const bodyColor = isUp ? palette.bullColor : palette.bearColor;
  const wickColor = isUp ? palette.bullWickColor : palette.bearWickColor;
  const borderColor = isUp ? palette.bullBorderColor : palette.bearBorderColor;

  const xLeft = snapEdge(spineLeft, dpr);
  const xRight = snapEdge(spineLeft + spineW, dpr);
  const bodyW = Math.max(1, xRight - xLeft);
  const wickPx = Math.max(1, Math.round((spineW >= 8 ? 1.5 : 1) * dpr));
  const wickLineW = wickPx / dpr;
  const rawCx = xLeft + bodyW * 0.5;
  const cx =
    wickPx % 2 === 1
      ? (Math.floor(rawCx * dpr) + 0.5) / dpr
      : Math.round(rawCx * dpr) / dpr;

  if (palette.showWick && yHigh !== null && yLow !== null) {
    ctx.strokeStyle = wickColor;
    ctx.lineWidth = wickLineW;
    ctx.beginPath();
    ctx.moveTo(cx, snapEdge(Math.min(yHigh, yLow), dpr));
    ctx.lineTo(cx, snapEdge(Math.max(yHigh, yLow), dpr));
    ctx.stroke();
  }
  if (yOpen !== null && yClose !== null) {
    const rawTop = Math.min(yOpen, yClose);
    const rawBottom = Math.max(yOpen, yClose);
    const yTop = snapEdge(rawTop, dpr);
    const yBottom = snapEdge(rawBottom, dpr);
    const bodyH = Math.max(Math.max(1.5, 1.5 / dpr), yBottom - yTop);
    if (palette.showBody) {
      ctx.fillStyle = bodyColor;
      ctx.fillRect(xLeft, yTop, bodyW, bodyH);
    }
    if (
      palette.showBorder &&
      (!palette.showBody || borderColor.toUpperCase() !== bodyColor.toUpperCase()) &&
      bodyW >= 3 &&
      bodyH >= 2
    ) {
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 1 / dpr;
      const halfStroke = 0.5 / dpr;
      strokeBox(
        ctx,
        xLeft + halfStroke,
        yTop + halfStroke,
        Math.max(1 / dpr, bodyW - 1 / dpr),
        Math.max(1 / dpr, bodyH - 1 / dpr),
      );
    }
  }
}

export const FootprintCanvasOverlay = forwardRef<FootprintCanvasHandle, FootprintCanvasOverlayProps>(
  function FootprintCanvasOverlay(
    {
      controllerRef,
      plotBounds,
      active,
      innerCandle = false,
      instrument,
      selectedSymbol,
      timeframe,
      settings,
      appTheme,
      availabilityState,
      loading,
      error,
      summaryCandle,
      onUpdateSettings,
      onResetSettings,
      onToggleFootprintOff,
      svgTick,
      isReplayActive,
      replayMaxTimestampMs,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const candleMapRef = useRef<Map<number, FootprintCandle>>(new Map());
    const candlesRevisionRef = useRef<number>(0);
    const barStatsCacheRef = useRef<{
      rev: number;
      mapSize: number;
      dataMode: FootprintDisplaySettings['dataMode'];
      replayCutoffMs: number | null;
      sortedAllFp: FootprintCandle[];
      map: Map<number, { cumDelta: number; deltaChange: number; delta: number; totalVolume: number }>;
    } | null>(null);
    const mitigationCacheRef = useRef<{
      cacheKey: string;
      zones: StackedImbalanceZone[];
    } | null>(null);
    const metricsCacheRef = useRef<
      Map<number, { updatedAtMs: number; key: string; metrics: FootprintCandleMetrics }>
    >(new Map());
    const labelAtlasRef = useRef<FootprintLabelSpriteAtlas | null>(null);
    if (!labelAtlasRef.current) {
      labelAtlasRef.current = new FootprintLabelSpriteAtlas(2048);
    }
    const gpuRendererRef = useRef<WebGL2RectBatchRenderer | null>(null);
    useEffect(() => {
      if (typeof document !== 'undefined') {
        const gpu = new WebGL2RectBatchRenderer();
        if (gpu.isAvailable()) {
          gpuRendererRef.current = gpu;
        } else {
          gpu.dispose();
        }
      }
      return () => {
        labelAtlasRef.current?.clear();
        if (gpuRendererRef.current) {
          gpuRendererRef.current.dispose();
          gpuRendererRef.current = null;
        }
      };
    }, []);
    const rafIdRef = useRef<number>(0);
    const popoverRef = useRef<HTMLDivElement | null>(null);
    const controlsBtnRef = useRef<HTMLButtonElement | null>(null);
    const [controlsOpen, setControlsOpen] = useState(false);
    const [popoverTab, setPopoverTab] = useState<'general' | 'orderflow'>('general');
    const infoPopoverRef = useRef<HTMLDivElement | null>(null);
    const infoBtnRef = useRef<HTMLButtonElement | null>(null);
    const [infoOpen, setInfoOpen] = useState(false);
    const [popoverPos, setPopoverPos] = useState<{ x: number; y: number } | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    const dragStartRef = useRef<{ mouseX: number; mouseY: number; startX: number; startY: number } | null>(null);
    const hoveredCellsCacheRef = useRef<HoveredFootprintCellInfo[]>([]);
    const lastEffectiveTickStepRef = useRef<number>(0.01);
    const [hoveredCell, setHoveredCell] = useState<{ cell: HoveredFootprintCellInfo; x: number; y: number } | null>(null);
    const isPaperBuySellWidgetOpen = useAppStore((s) => s.isPaperBuySellWidgetOpen);
    const chartSettings = useAppStore((s) => s.chartSettings);
    const showBuySellButtons = chartSettings.tradingShowBuySellButtons ?? true;

    // Movable settings box: handle mouse drag on popover header
    const handleHeaderMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement;
      if (target.closest('button') || target.closest('input') || target.closest('select')) return;

      e.preventDefault();
      const currentLeft = popoverPos?.x ?? ((plotBounds.left || 0) + 16);
      const currentTop = popoverPos?.y ?? 40;

      dragStartRef.current = {
        mouseX: e.clientX,
        mouseY: e.clientY,
        startX: currentLeft,
        startY: currentTop,
      };
      setIsDragging(true);

      const handleMouseMove = (moveEvent: MouseEvent) => {
        if (!dragStartRef.current) return;
        const dx = moveEvent.clientX - dragStartRef.current.mouseX;
        const dy = moveEvent.clientY - dragStartRef.current.mouseY;
        const maxW = typeof window !== 'undefined' ? window.innerWidth : 1200;
        const maxH = typeof window !== 'undefined' ? window.innerHeight : 800;
        const popoverHeight = popoverRef.current ? popoverRef.current.offsetHeight : 520;
        const popoverWidth = popoverRef.current ? popoverRef.current.offsetWidth : 390;
        const maxY = Math.max(10, maxH - popoverHeight - 16);
        const maxX = Math.max(10, maxW - popoverWidth - 16);
        const newX = Math.max(10, Math.min(maxX, dragStartRef.current.startX + dx));
        const newY = Math.max(10, Math.min(maxY, dragStartRef.current.startY + dy));
        setPopoverPos({ x: newX, y: newY });
      };

      const handleMouseUp = () => {
        dragStartRef.current = null;
        setIsDragging(false);
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    };

    // Close Visual Controls / Info popover cleanly when clicking anywhere outside (including on the chart canvas)
    useEffect(() => {
      if (!controlsOpen && !infoOpen) return;
      const handleOutsidePointerDown = (ev: MouseEvent) => {
        if (dragStartRef.current) return;
        const target = ev.target as Node | null;
        if (!target) return;
        if (controlsOpen) {
          const inControls = popoverRef.current?.contains(target) || controlsBtnRef.current?.contains(target);
          if (!inControls) setControlsOpen(false);
        }
        if (infoOpen) {
          const inInfo = infoPopoverRef.current?.contains(target) || infoBtnRef.current?.contains(target);
          if (!inInfo) setInfoOpen(false);
        }
      };
      const handleEsc = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          setControlsOpen(false);
          setInfoOpen(false);
        }
      };
      window.addEventListener('mousedown', handleOutsidePointerDown, true);
      window.addEventListener('keydown', handleEsc);
      return () => {
        window.removeEventListener('mousedown', handleOutsidePointerDown, true);
        window.removeEventListener('keydown', handleEsc);
      };
    }, [controlsOpen, infoOpen]);

    const ohlcCacheRef = useRef<{
      candlesRef: readonly CanonicalCandle[];
      length: number;
      firstOpenMs: number;
      lastOpenMs: number;
      lastCandleRef: CanonicalCandle | null;
      prevCandleRef: CanonicalCandle | null;
      ohlcByOpenMs: Map<number, CanonicalCandle>;
      ohlcBySec: Map<number, CanonicalCandle>;
    } | null>(null);

    const renderToContext = useCallback((
      ctx: CanvasRenderingContext2D,
      w: number,
      h: number,
      dpr: number,
    ) => {
      const ctrl = controllerRef.current;
      if (!active || w <= 0 || h <= 0 || !ctrl || ctrl.getIsDisposed()) {
        return;
      }

      ctx.save();
      if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
        ctx.beginPath();
        ctx.rect(0, 0, Math.max(0, w - 1), Math.max(0, h - 1));
        ctx.clip();
      }
      try {

      const barSpacing = ctrl.getBarSpacing();
      const colWidth = Math.max(4, Math.min(180, barSpacing * 0.92));
      const validCandles: readonly CanonicalCandle[] =
        typeof ctrl.getActiveSeriesCandles === 'function'
          ? ctrl.getActiveSeriesCandles()
          : ctrl.getValidCandles();
      const firstOpenMs = validCandles.length > 0 ? validCandles[0].openTimeMs : -1;
      const lastCandle = validCandles.length > 0 ? validCandles[validCandles.length - 1] : null;
      const prevCandle = validCandles.length > 1 ? validCandles[validCandles.length - 2] : null;
      const lastOpenMs = lastCandle ? lastCandle.openTimeMs : -1;
      const cachedOhlc = ohlcCacheRef.current;
      let ohlcByOpenMs: Map<number, CanonicalCandle>;
      let ohlcBySec: Map<number, CanonicalCandle>;
      if (
        cachedOhlc &&
        cachedOhlc.candlesRef === validCandles &&
        cachedOhlc.length === validCandles.length &&
        cachedOhlc.firstOpenMs === firstOpenMs &&
        cachedOhlc.lastOpenMs === lastOpenMs
      ) {
        ohlcByOpenMs = cachedOhlc.ohlcByOpenMs;
        ohlcBySec = cachedOhlc.ohlcBySec;
        // Patch in-place live forming candle updates in O(1) so live spine/wick/body/polarity never freeze!
        if (lastCandle && cachedOhlc.lastCandleRef !== lastCandle) {
          ohlcByOpenMs.set(lastCandle.openTimeMs, lastCandle);
          ohlcBySec.set(Math.floor(lastCandle.openTimeMs / 1000), lastCandle);
          cachedOhlc.lastCandleRef = lastCandle;
        }
        if (prevCandle && cachedOhlc.prevCandleRef !== prevCandle) {
          ohlcByOpenMs.set(prevCandle.openTimeMs, prevCandle);
          ohlcBySec.set(Math.floor(prevCandle.openTimeMs / 1000), prevCandle);
          cachedOhlc.prevCandleRef = prevCandle;
        }
      } else {
        ohlcByOpenMs = new Map<number, CanonicalCandle>();
        ohlcBySec = new Map<number, CanonicalCandle>();
        for (const c of validCandles) {
          ohlcByOpenMs.set(c.openTimeMs, c);
          ohlcBySec.set(Math.floor(c.openTimeMs / 1000), c);
        }
        ohlcCacheRef.current = {
          candlesRef: validCandles,
          length: validCandles.length,
          firstOpenMs,
          lastOpenMs,
          lastCandleRef: lastCandle,
          prevCandleRef: prevCandle,
          ohlcByOpenMs,
          ohlcBySec,
        };
      }

      const sharedMapper = ctrl.getPriceCoordinateMapper(
        instrument?.id || selectedSymbol || 'UNKNOWN',
        0,
      );
      const mapPriceToY = sharedMapper
        ? sharedMapper.priceToChartY
        : (p: number) => ctrl.priceToCoordinate(p);

      const themeCandles = resolveEffectiveThemeCandleColors(chartSettings, appTheme);
      const candlePalette: CandleVisualPalette = {
        bullColor: themeCandles.bullishColor,
        bearColor: themeCandles.bearishColor,
        bullWickColor: themeCandles.bullishWickColor,
        bearWickColor: themeCandles.bearishWickColor,
        bullBorderColor: themeCandles.bullishBorderColor,
        bearBorderColor: themeCandles.bearishBorderColor,
        showBody: chartSettings.candleBodyVisible ?? true,
        showBorder: chartSettings.candleBorderVisible ?? true,
        showWick: chartSettings.candleWickVisible ?? true,
      };

      // Reset hover cache on every paint so early returns never leave ghost tooltips on screen
      hoveredCellsCacheRef.current = [];

      const fpMap = candleMapRef.current;
      const executedTradesOnly = settings.dataMode === 'executed-trades-only';
      if (fpMap.size === 0) {
        // Fallback: When footprint data is empty or not yet loaded (e.g. 1D timeframe),
        // draw clean candlesticks for all visible candles so chart is never blank.
        for (const c of validCandles) {
          const timeSec = Math.floor(c.openTimeMs / 1000);
          const cx = ctrl.timeToCoordinate(timeSec);
          if (cx === null || cx + colWidth * 0.5 < 0 || cx - colWidth * 0.5 > w) {
            continue;
          }
          const candleW = Math.max(3, Math.min(24, colWidth * 0.72));
          const candleLeft = cx - candleW * 0.5;
          drawCandleOhlcSpine(ctx, mapPriceToY, c, candleLeft, candleW, dpr, candlePalette);
        }
        return;
      }

      // Collect visible footprint candles strictly inside active horizontal viewport bounds.
      // Anchor samplePrice to the visible viewport first so Logarithmic historical panning never
      // picks a 5x wrong auto tick-step from the far-off latest price.
      const visibleEntries: Array<{ fp: FootprintCandle; centerX: number }> = [];
      let samplePrice: number | null = null;
      let sampleTickSize = instrument?.pipSize && instrument.pipSize > 0 ? instrument.pipSize : 0.01;
      const visibleTickSizes: number[] = [];

      const replayCutoffMs =
        isReplayActive && typeof replayMaxTimestampMs === 'number' && Number.isFinite(replayMaxTimestampMs)
          ? replayMaxTimestampMs
          : null;
      const activeTfTrimmed = timeframe ? timeframe.trim() : '';

      const visLogicalRange =
        typeof ctrl.getVisibleLogicalRange === 'function' ? ctrl.getVisibleLogicalRange() : null;
      const useVisibleSlice =
        visLogicalRange !== null &&
        Number.isFinite(visLogicalRange.from) &&
        Number.isFinite(visLogicalRange.to) &&
        validCandles.length > 0;
      const visStartIdx = useVisibleSlice
        ? Math.max(0, Math.floor(visLogicalRange!.from) - 2)
        : 0;
      const visEndIdx = useVisibleSlice
        ? Math.min(validCandles.length - 1, Math.ceil(visLogicalRange!.to) + 2)
        : validCandles.length - 1;

      // Fast-path when zoomed out (barSpacing < 16px): skip all footprint map iteration/sorting
      // and render clean, crisp OHLC candlesticks directly until the user zooms in.
      if (barSpacing < 16) {
        for (let idx = visStartIdx; idx <= visEndIdx; idx++) {
          const c = validCandles[idx];
          if (replayCutoffMs !== null && c.openTimeMs > replayCutoffMs) continue;
          const timeSec = Math.floor(c.openTimeMs / 1000);
          const cx = ctrl.timeToCoordinate(timeSec);
          if (cx === null || cx + barSpacing < 0 || cx - barSpacing > w) {
            continue;
          }
          const candleW = Math.max(2, Math.min(10, Math.round(barSpacing * 0.65)));
          const candleLeft = cx - candleW * 0.5;
          drawCandleOhlcSpine(ctx, mapPriceToY, c, candleLeft, candleW, dpr, candlePalette);
        }
        return;
      }

      if (useVisibleSlice && ohlcByOpenMs.size > 0) {
        const seenFpOpenMs = new Set<number>();
        for (let idx = visStartIdx; idx <= visEndIdx; idx++) {
          const c = validCandles[idx];
          if (replayCutoffMs !== null && c.openTimeMs > replayCutoffMs) continue;
          const fp = fpMap.get(c.openTimeMs);
          if (!fp || seenFpOpenMs.has(fp.candleOpenMs)) continue;
          if (executedTradesOnly && !isExecutedTradeFootprint(fp)) continue;
          if (activeTfTrimmed && fp.timeframe && !isSameTimeframe(fp.timeframe, activeTfTrimmed)) continue;
          const timeSec = Math.floor(fp.candleOpenMs / 1000);
          const cx = ctrl.timeToCoordinate(timeSec);
          if (cx === null || cx + colWidth * 0.5 < 0 || cx - colWidth * 0.5 > w) continue;
          seenFpOpenMs.add(fp.candleOpenMs);
          visibleEntries.push({ fp, centerX: cx });
          if (fp.tickSize > 0) visibleTickSizes.push(fp.tickSize);
          if (samplePrice === null && fp.levels.length > 0) {
            samplePrice = fp.levels[0].priceLevel;
          }
        }
      } else {
        for (const fp of fpMap.values()) {
          if (executedTradesOnly && !isExecutedTradeFootprint(fp)) continue;
          if (replayCutoffMs !== null && fp.candleOpenMs > replayCutoffMs) continue;
          // Never paint stale sub-timeframe candles (e.g. 1m buckets) onto a higher-timeframe chart (e.g. 1h)
          if (activeTfTrimmed && fp.timeframe && !isSameTimeframe(fp.timeframe, activeTfTrimmed)) {
            continue;
          }
          const timeSec = Math.floor(fp.candleOpenMs / 1000);
          // When parent OHLC candles are loaded and this timestamp doesn't align with any parent candle,
          // avoid plotting misaligned orphan columns between bars (prevents intrabar collision/stacking).
          if (ohlcBySec.size > 0 && !ohlcByOpenMs.has(fp.candleOpenMs) && !ohlcBySec.has(timeSec)) {
            continue;
          }
          const cx = ctrl.timeToCoordinate(timeSec);
          if (cx === null || cx + colWidth * 0.5 < 0 || cx - colWidth * 0.5 > w) {
            continue;
          }
          visibleEntries.push({ fp, centerX: cx });
          if (fp.tickSize > 0) visibleTickSizes.push(fp.tickSize);
          if (samplePrice === null && fp.levels.length > 0) {
            samplePrice = fp.levels[0].priceLevel;
          }
        }
      }
      if (visibleTickSizes.length > 0) {
        visibleTickSizes.sort((a, b) => a - b);
        sampleTickSize = visibleTickSizes[Math.floor(visibleTickSizes.length * 0.5)];
      }

      // Sort left-to-right and enforce strict non-overlapping horizontal separation so adjacent
      // footprint columns and bottom Delta/Total cards can never collide on screen.
      visibleEntries.sort((a, b) => a.centerX - b.centerX || a.fp.candleOpenMs - b.fp.candleOpenMs);
      const minSeparationPx = Math.max(4, colWidth * 0.65);
      const dedupedVisible: Array<{ fp: FootprintCandle; centerX: number }> = [];
      for (const entry of visibleEntries) {
        const prev = dedupedVisible.length > 0 ? dedupedVisible[dedupedVisible.length - 1] : null;
        if (prev && Math.abs(entry.centerX - prev.centerX) < minSeparationPx) {
          const prevExact =
            ohlcByOpenMs.has(prev.fp.candleOpenMs) || ohlcBySec.has(Math.floor(prev.fp.candleOpenMs / 1000));
          const currExact =
            ohlcByOpenMs.has(entry.fp.candleOpenMs) || ohlcBySec.has(Math.floor(entry.fp.candleOpenMs / 1000));
          if (
            (currExact && !prevExact) ||
            (currExact === prevExact && (entry.fp.updatedAtMs ?? 0) > (prev.fp.updatedAtMs ?? 0))
          ) {
            dedupedVisible[dedupedVisible.length - 1] = entry;
          }
          continue;
        }
        dedupedVisible.push(entry);
      }
      visibleEntries.length = 0;
      visibleEntries.push(...dedupedVisible);

      // Record which candle timestamps are rendered by footprint entries
      const renderedFpSecs = new Set<number>();
      for (const entry of visibleEntries) {
        renderedFpSecs.add(Math.floor(entry.fp.candleOpenMs / 1000));
      }

      const isLightEarly = appTheme === 'light';
      const fallbackAlign = innerCandle
        ? 'center'
        : settings.clusterAlignment ?? 'right';
      // ALWAYS draw sleek OHLC spine + translucent body candlesticks for visible candles without footprint clusters
      for (let idx = visStartIdx; idx <= visEndIdx; idx++) {
        const c = validCandles[idx];
        if (replayCutoffMs !== null && c.openTimeMs > replayCutoffMs) continue;
        const timeSec = Math.floor(c.openTimeMs / 1000);
        if (renderedFpSecs.has(timeSec)) continue;
        const cx = ctrl.timeToCoordinate(timeSec);
        if (cx === null || cx + colWidth * 0.5 < 0 || cx - colWidth * 0.5 > w) {
          continue;
        }
        const isWideSlot = colWidth >= 14;
        if (isWideSlot) {
          const slotW = Math.min(colWidth * 0.76, Math.max(12, colWidth - 4));
          const slotLeft = cx - slotW * 0.5;
          const spineW = Math.max(2.5, Math.min(3.5, slotW * 0.08));
          const shadeW = Math.max(2, slotW - spineW);
          if (fallbackAlign === 'left') {
            drawFootprintBodyShade(ctx, mapPriceToY, c, slotLeft, shadeW, dpr, isLightEarly, candlePalette);
            drawCandleOhlcSpine(ctx, mapPriceToY, c, slotLeft + slotW - spineW, spineW, dpr, candlePalette);
          } else if (fallbackAlign === 'center') {
            drawFootprintBodyShade(ctx, mapPriceToY, c, slotLeft, slotW, dpr, isLightEarly, candlePalette);
            drawCandleOhlcSpine(ctx, mapPriceToY, c, cx - spineW * 0.5, spineW, dpr, candlePalette);
          } else {
            drawFootprintBodyShade(ctx, mapPriceToY, c, slotLeft + spineW, shadeW, dpr, isLightEarly, candlePalette);
            drawCandleOhlcSpine(ctx, mapPriceToY, c, slotLeft, spineW, dpr, candlePalette);
          }
        } else {
          const candleW = Math.max(2, Math.min(10, colWidth * 0.65));
          const candleLeft = cx - candleW * 0.5;
          drawCandleOhlcSpine(ctx, mapPriceToY, c, candleLeft, candleW, dpr, candlePalette);
        }
      }

      if (visibleEntries.length === 0) {
        return;
      }
      visibleEntries.sort((a, b) => a.fp.candleOpenMs - b.fp.candleOpenMs);
      if (samplePrice === null && visibleEntries[0].fp.levels.length > 0) {
        samplePrice = visibleEntries[0].fp.levels[0].priceLevel;
      }
      if (samplePrice === null && validCandles.length > 0) {
        samplePrice = validCandles[validCandles.length - 1].close;
      }

      // Pre-compute running Cumulative Delta (CVD) and Delta Change (Δ Ch) across all loaded candles (cached by revision & cutoff)
      let sortedAllFp: FootprintCandle[];
      let barStatsMap: Map<
        number,
        { cumDelta: number; deltaChange: number; delta: number; totalVolume: number }
      >;
      const cachedStats = barStatsCacheRef.current;
      if (
        cachedStats &&
        cachedStats.rev === candlesRevisionRef.current &&
        cachedStats.replayCutoffMs === replayCutoffMs &&
        cachedStats.mapSize === fpMap.size &&
        cachedStats.dataMode === settings.dataMode
      ) {
        sortedAllFp = cachedStats.sortedAllFp;
        barStatsMap = cachedStats.map;
      } else {
        sortedAllFp = Array.from(fpMap.values())
          .filter(
            (fp) =>
              (!activeTfTrimmed || !fp.timeframe || isSameTimeframe(fp.timeframe, activeTfTrimmed)) &&
              (!executedTradesOnly || isExecutedTradeFootprint(fp)) &&
              (replayCutoffMs === null || fp.candleOpenMs <= replayCutoffMs),
          )
          .sort((a, b) => a.candleOpenMs - b.candleOpenMs);
        barStatsMap = new Map<
          number,
          { cumDelta: number; deltaChange: number; delta: number; totalVolume: number }
        >();
        let runningCvd = 0;
        let prevDelta: number | null = null;
        for (const fp of sortedAllFp) {
          const delta =
            Number.isFinite(fp.candleDelta) && fp.candleDelta !== 0
              ? fp.candleDelta
              : fp.levels.reduce((sum, l) => sum + (l.askVolume - l.bidVolume), 0);
          const totalVol =
            Number.isFinite(fp.totalVolume) && fp.totalVolume !== 0
              ? fp.totalVolume
              : fp.levels.reduce((sum, l) => sum + l.totalVolume, 0);
          runningCvd += delta;
          const deltaChange = prevDelta !== null ? delta - prevDelta : delta;
          prevDelta = delta;
          barStatsMap.set(fp.candleOpenMs, {
            cumDelta: runningCvd,
            deltaChange,
            delta,
            totalVolume: totalVol,
          });
        }
        barStatsCacheRef.current = {
          rev: candlesRevisionRef.current,
          mapSize: fpMap.size,
          dataMode: settings.dataMode,
          replayCutoffMs,
          sortedAllFp,
          map: barStatsMap,
        };
      }

      const effectiveTickStep = resolveEffectiveTickStep({
        baseTickSize: sampleTickSize,
        tickMultiplier: settings.tickMultiplier,
        blockSizeMode: settings.blockSizeMode,
        manualBlockSize: settings.manualBlockSize,
        atrMultiplier: settings.atrMultiplier,
        atrPeriod: settings.atrPeriod,
        candles: validCandles,
        priceToCoordinate: mapPriceToY,
        referencePrice: samplePrice,
        minRowHeightPx: settings.fontSize + 4,
      });

      const isLight = appTheme === 'light';
      const styleMode: FootprintStyleMode = settings.styleMode ?? 'bid-ask';
      const isDeltaPctMode = !innerCandle && styleMode === 'delta-pct';
      const isRightSideProfile =
        !innerCandle &&
        (styleMode === 'volume' || styleMode === 'delta' || styleMode === 'trades' || isDeltaPctMode);
      const isBidAskProfileMode = !innerCandle && styleMode === 'bid-ask-profile';
      const isVolumeDeltaSplitMode = !innerCandle && styleMode === 'volume-delta';
      const isProfileBidAskSplitMode = !innerCandle && styleMode === 'profile-bid-ask';
      const isBidAskDeltaSplitMode = !innerCandle && styleMode === 'bid-ask-delta';
      const isTradesMode = !innerCandle && styleMode === 'trades';
      const autoLodEnabled = settings.autoLodEnabled !== false;
      const clusterAlignment = innerCandle
        ? 'center'
        : settings.clusterAlignment ?? 'right';
      const pocColor = settings.pocColor ?? '#FACC15';
      const bidImbColor = settings.bidImbalanceColor ?? '#FF6B78';
      const askImbColor = settings.askImbalanceColor ?? '#22C55E';
      const showCellColor = settings.showCellColor !== false;
      const showHistogramBars =
        settings.showVolumeHistogram === true || isBidAskProfileMode || isProfileBidAskSplitMode;
      const isHorizImbMode = settings.imbalanceMode === 'horizontal';
      const buyCellColor = settings.buyCellColor ?? '#089981';
      const sellCellColor = settings.sellCellColor ?? '#F23645';
      const scalingMode: FootprintScalingMode = settings.scalingMode ?? 'per-bar';
      const minNoiseVolFilter = Math.max(0, settings.minClusterVolumeFilter ?? 0);
      const whaleThreshold = Math.max(0, settings.whaleClusterThreshold ?? 0);
      const whaleColor = settings.whaleClusterColor ?? '#F59E0B';
      // Smart Auto-LOD: gracefully hide text below readable column width so zoomed-out charts never clip
      const minReadableLabelWidth = isRightSideProfile
        ? autoLodEnabled ? 28 : 22
        : isProfileBidAskSplitMode || isBidAskDeltaSplitMode
          ? autoLodEnabled ? 54 : 44
          : autoLodEnabled ? 48 : 42;
      const showNumericLabels =
        settings.showBidAskCells && colWidth >= minReadableLabelWidth;
      const isMacroLodZoom = autoLodEnabled && !innerCandle && colWidth < 24;
      const showFooterDelta = settings.showDelta && colWidth >= 26;
      const metricsKeyBase = `${effectiveTickStep}:${settings.imbalanceRatio}:${settings.imbalanceMinVolume}:${settings.imbalanceMinDiff ?? 0}:${settings.imbalanceMode ?? 'diagonal'}:${settings.imbalanceIgnoreZeroEdge === true ? 1 : 0}:${settings.highlightStackedImbalance}:${settings.stackedImbalanceMinLevels}`;

      const getBarMetrics = (fp: FootprintCandle, ohlcIsBearish?: boolean): FootprintCandleMetrics => {
        const key = `${metricsKeyBase}:${ohlcIsBearish === undefined ? 'u' : ohlcIsBearish ? '1' : '0'}`;
        const cached = metricsCacheRef.current.get(fp.candleOpenMs);
        if (cached && cached.updatedAtMs === fp.updatedAtMs && cached.key === key) {
          return cached.metrics;
        }
        const computed = computeCandleOrderFlowMetrics(fp, {
          tickStep: effectiveTickStep,
          imbalanceRatio: settings.imbalanceRatio,
          imbalanceMinVolume: settings.imbalanceMinVolume,
          imbalanceMinDiff: settings.imbalanceMinDiff,
          imbalanceMode: settings.imbalanceMode,
          imbalanceIgnoreZeroEdge: settings.imbalanceIgnoreZeroEdge,
          highlightStackedImbalance: settings.highlightStackedImbalance,
          stackedImbalanceMinLevels: settings.stackedImbalanceMinLevels,
          ohlcIsBearish,
        });
        if (metricsCacheRef.current.size >= 6000) {
          metricsCacheRef.current.clear();
        }
        metricsCacheRef.current.set(fp.candleOpenMs, {
          updatedAtMs: fp.updatedAtMs,
          key,
          metrics: computed,
        });
        return computed;
      };

      const needsMitigationEval = Boolean(
        settings.highlightStackedImbalance !== false && settings.extendStackedZones,
      );
      const lastValidBar = validCandles.length > 0 ? validCandles[validCandles.length - 1] : null;
      const mitigationCacheKey = `${candlesRevisionRef.current}|${fpMap.size}|${validCandles.length}|${lastValidBar ? `${lastValidBar.openTimeMs}:${lastValidBar.high}:${lastValidBar.low}` : '0'}|${replayCutoffMs ?? 'n'}|${metricsKeyBase}`;

      let evaluatedZones: StackedImbalanceZone[];

      if (!needsMitigationEval) {
        evaluatedZones = [];
      } else if (mitigationCacheRef.current && mitigationCacheRef.current.cacheKey === mitigationCacheKey) {
        evaluatedZones = mitigationCacheRef.current.zones;
      } else {
        // Pre-evaluate Stacked Imbalance S/R zone mitigation across loaded bars
        const allStackedZones: StackedImbalanceZone[] = [];

        for (const fp of sortedAllFp) {
          const barOhlc =
            ohlcByOpenMs.get(fp.candleOpenMs) ?? ohlcBySec.get(Math.floor(fp.candleOpenMs / 1000));
          const m = getBarMetrics(fp, barOhlc ? barOhlc.close < barOhlc.open : undefined);

          if (m.stackedImbalanceZones && m.stackedImbalanceZones.length > 0) {
            allStackedZones.push(...m.stackedImbalanceZones);
          }
        }

        const evaluated = evaluateMitigationAndNakedPocs({
          zones: allStackedZones,
          pocs: [],
          unfinishedLevels: [],
          futureBars: validCandles,
          tickStep: effectiveTickStep,
        });
        evaluatedZones = evaluated.zones;
        mitigationCacheRef.current = {
          cacheKey: mitigationCacheKey,
          zones: evaluatedZones,
        };
      }

      const spineColor = isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(203, 213, 225, 0.22)';
      const statsPlacement = settings.barStatsPlacement === 'candle' ? 'candle' : 'table';
      const summaryColumns: Array<{
        centerX: number;
        colLeft: number;
        colWidth: number;
        bidVol: number;
        askVol: number;
        totalVol: number;
        delta: number;
        cumDelta: number;
        deltaChange: number;
        maxDelta: number;
        minDelta: number;
        deltaFinish: number;
        isDeltaTrapped: boolean;
        buyPct: number;
        sellPct: number;
        deltaPct: number;
        tradeCount: number;
      }> = [];

      ctx.textBaseline = 'middle';

      // Single-draw-call WebGL2 GPU rect batching for all Footprint heat cells, histograms & imbalance bars
      const fpGpu = gpuRendererRef.current;
      const gpuPixelW = Math.max(1, Math.round(w * dpr));
      const gpuPixelH = Math.max(1, Math.round(h * dpr));
      const useGpuCells = Boolean(fpGpu && fpGpu.isAvailable() && fpGpu.beginFrame(gpuPixelW, gpuPixelH));
      const deferredPocOutlines: Array<{
        x: number;
        y: number;
        w: number;
        h: number;
        rad: number;
        color: string;
        lw: number;
      }> = [];
      const deferredSpines: Array<{
        candle: CanonicalCandle;
        left: number;
        width: number;
      }> = [];
      const deferredLabels: Array<{
        text: string;
        cx: number;
        cy: number;
        maxW: number;
        font: string;
        color: string;
        alpha: number;
      }> = [];

      const fillCellBatch = (x: number, y: number, rw: number, rh: number, rad: number, color: string) => {
        if (rw <= 0 || rh <= 0) return;
        if (useGpuCells && fpGpu) {
          if (fpGpu.pushRectCss(x * dpr, y * dpr, rw * dpr, rh * dpr, color)) {
            return;
          }
        }
        fillRoundRect(ctx, x, y, rw, rh, rad, color);
      };

      const drawImbEdgeBatch = (
        x: number,
        y: number,
        rw: number,
        rh: number,
        side: 'left' | 'right',
        color: string,
      ) => {
        if (rw < 3 || rh < 2) return;
        if (useGpuCells && fpGpu) {
          const rx = snapEdge(x, dpr);
          const ry = snapEdge(y, dpr);
          const barW = Math.max(2, Math.min(3.5, Math.round(rw * 0.14)));
          const ex = side === 'left' ? rx : rx + rw - barW;
          if (fpGpu.pushRectCss(ex * dpr, ry * dpr, barW * dpr, rh * dpr, color)) {
            return;
          }
        }
        drawImbalanceCornerMarker(ctx, x, y, rw, rh, side, color, dpr);
      };

      const queuePocOutline = (x: number, y: number, rw: number, rh: number, rad: number, color: string, lw: number) => {
        if (useGpuCells) {
          deferredPocOutlines.push({ x, y, w: rw, h: rh, rad, color, lw });
        } else {
          strokeRoundRect(ctx, x, y, rw, rh, rad, color, lw);
        }
      };

      const queueCellLabel = (
        text: string,
        cx: number,
        cy: number,
        maxW: number,
        font: string,
        color: string,
        alpha: number,
      ) => {
        if (useGpuCells) {
          deferredLabels.push({ text, cx, cy, maxW, font, color, alpha });
        } else {
          ctx.globalAlpha = alpha;
          labelAtlasRef.current!.drawCenteredLabel(ctx, text, cx, cy, maxW, font, color, dpr);
          ctx.globalAlpha = 1;
        }
      };

      // Single fast O(visible levels) pre-pass for Proportional Viewport Scaling
      let globalPeakVol = 1e-9;
      let globalPeakAbsDelta = 1e-9;
      let globalPeakSideVol = 1e-9;
      let globalPeakTrades = 1;
      if (scalingMode === 'visible-viewport') {
        for (const { fp: fpCandle } of visibleEntries) {
          const rawOhlc =
            ohlcByOpenMs.get(fpCandle.candleOpenMs) ??
            ohlcBySec.get(Math.floor(fpCandle.candleOpenMs / 1000));
          const m = getBarMetrics(fpCandle, rawOhlc ? rawOhlc.close < rawOhlc.open : undefined);
          for (const lv of m.levels) {
            if (lv.totalVolume > globalPeakVol) globalPeakVol = lv.totalVolume;
            const ad = Math.abs(lv.delta);
            if (ad > globalPeakAbsDelta) globalPeakAbsDelta = ad;
            if (lv.bidVolume > globalPeakSideVol) globalPeakSideVol = lv.bidVolume;
            if (lv.askVolume > globalPeakSideVol) globalPeakSideVol = lv.askVolume;
            if (lv.tradeCount > globalPeakTrades) globalPeakTrades = lv.tradeCount;
          }
        }
      }

      lastEffectiveTickStepRef.current = effectiveTickStep;
      const hoverCellHits: HoveredFootprintCellInfo[] = [];
      const captureHoverCells = settings.showClusterHoverInspector !== false && !innerCandle;

      for (const { fp: fpCandle, centerX } of visibleEntries) {
        const colLeft = centerX - colWidth * 0.5;
        const colRight = centerX + colWidth * 0.5;
        const rawOhlc =
          ohlcByOpenMs.get(fpCandle.candleOpenMs) ??
          ohlcBySec.get(Math.floor(fpCandle.candleOpenMs / 1000));
        const metrics = getBarMetrics(fpCandle, rawOhlc ? rawOhlc.close < rawOhlc.open : undefined);
        const ohlcCandle: CanonicalCandle | null =
          rawOhlc ??
          (metrics.levels.length > 0
            ? (() => {
                let lvHigh = -Infinity;
                let lvLow = Infinity;
                for (let li = 0; li < metrics.levels.length; li++) {
                  const p = metrics.levels[li].priceLevel;
                  if (p > lvHigh) lvHigh = p;
                  if (p < lvLow) lvLow = p;
                }
                return {
                  symbol: fpCandle.symbol,
                  timeframe: fpCandle.timeframe,
                  openTimeMs: fpCandle.candleOpenMs,
                  open: metrics.levels[0].priceLevel,
                  high: lvHigh,
                  low: lvLow,
                  close: metrics.levels[metrics.levels.length - 1].priceLevel,
                  volume: fpCandle.totalVolume,
                  isComplete: fpCandle.isComplete,
                  source: 'rest',
                  ingestedAt: new Date(fpCandle.updatedAtMs).toISOString(),
                } as CanonicalCandle;
              })()
            : null);

        // Mark candles ONLY when actual data degradation or reconnect gap exists (never on normal forming live candles)
        const hasActualGapOrDegraded = Boolean(
          fpCandle.hasMissingData ||
            fpCandle.completenessStatus === 'PARTIAL_RECONNECT_GAP' ||
            fpCandle.completenessStatus === 'RECENT_TRADES_ONLY' ||
            fpCandle.completenessStatus === 'GAP_DETECTED' ||
            fpCandle.completenessStatus === 'BACKFILL_UNAVAILABLE' ||
            fpCandle.completenessStatus === 'DEGRADED_LOCAL_OVERFLOW' ||
            fpCandle.completenessStatus === 'DEGRADED_UNKNOWN_ATTRIBUTION',
        );
        if (hasActualGapOrDegraded && fpCandle.levels.length > 0) {
          const lowPrice = metrics.levels[0].priceLevel;
          const highPrice = metrics.levels[metrics.levels.length - 1].priceLevel + effectiveTickStep;
          const yLow = mapPriceToY(lowPrice);
          const yHigh = mapPriceToY(highPrice);
          if (yLow !== null && yHigh !== null) {
            ctx.save();
            ctx.strokeStyle = 'rgba(245, 158, 11, 0.72)';
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            const topY = Math.min(yLow, yHigh);
            ctx.beginPath();
            ctx.moveTo(colLeft + 1, topY);
            ctx.lineTo(colRight - 1, topY);
            ctx.stroke();
            ctx.restore();
          }
        }

        // Estimated (OHLC-derived) footprint provenance is surfaced cleanly in the cell hover inspector
        // instead of stamping repetitive "EST" boxes over every candle wick.

        // Compute 70% Value Area bounds (VAH / VAL) around POC for Allrounder blue left VA rail
        let vaTopPrice: number | null = null;
        let vaBottomPrice: number | null = null;
        if (
          settings.showValueArea !== false &&
          metrics.levels.length >= 2 &&
          metrics.pocPriceLevel !== null &&
          metrics.totalVolume > 0
        ) {
          const pocIdx = metrics.levels.findIndex((l) => l.isPoc);
          if (pocIdx >= 0) {
            let loIdx = pocIdx;
            let hiIdx = pocIdx;
            let vaSum = metrics.levels[pocIdx].totalVolume;
            const vaTarget = metrics.totalVolume * 0.7;
            while (vaSum < vaTarget && (loIdx > 0 || hiIdx < metrics.levels.length - 1)) {
              const upVol = hiIdx + 1 < metrics.levels.length ? metrics.levels[hiIdx + 1].totalVolume : -1;
              const dnVol = loIdx - 1 >= 0 ? metrics.levels[loIdx - 1].totalVolume : -1;
              if (upVol >= dnVol && hiIdx + 1 < metrics.levels.length) {
                hiIdx += 1;
                vaSum += Math.max(0, upVol);
              } else if (loIdx - 1 >= 0) {
                loIdx -= 1;
                vaSum += Math.max(0, dnVol);
              } else {
                break;
              }
            }
            vaBottomPrice = metrics.levels[loIdx].priceLevel;
            vaTopPrice = metrics.levels[hiIdx].priceLevel + effectiveTickStep;
          }
        }

        // Compute Allrounder-Engine rounded Cluster Card frame bounds
        const barHighPrice = ohlcCandle
          ? ohlcCandle.high
          : metrics.levels.length > 0
            ? metrics.levels[metrics.levels.length - 1].priceLevel + effectiveTickStep
            : null;
        const barLowPrice = ohlcCandle
          ? ohlcCandle.low
          : metrics.levels.length > 0
            ? metrics.levels[0].priceLevel
            : null;
        const yBarHigh = barHighPrice !== null ? mapPriceToY(barHighPrice) : null;
        const yBarLow = barLowPrice !== null ? mapPriceToY(barLowPrice) : null;
        const yLevelsTop =
          metrics.levels.length > 0
            ? mapPriceToY(metrics.levels[metrics.levels.length - 1].priceLevel + effectiveTickStep)
            : null;
        const yLevelsBot =
          metrics.levels.length > 0 ? mapPriceToY(metrics.levels[0].priceLevel) : null;
        const boxTopY =
          yBarHigh !== null || yLevelsTop !== null
            ? Math.round(
                Math.min(
                  yBarHigh ?? Number.POSITIVE_INFINITY,
                  yLevelsTop ?? Number.POSITIVE_INFINITY,
                ) - 3,
              )
            : null;
        const boxBotY =
          yBarLow !== null || yLevelsBot !== null
            ? Math.round(
                Math.max(
                  yBarLow ?? Number.NEGATIVE_INFINITY,
                  yLevelsBot ?? Number.NEGATIVE_INFINITY,
                ) + 3,
              )
            : null;

        const vaRailColor = isLight ? '#2563eb' : '#60a5fa';
        const pocOutlineColor = isLight ? '#d97706' : pocColor;
        const cellRad = showNumericLabels ? 2 : 0;

        // Draw optional Cluster Box + VA Left Rail only when explicitly enabled (borderless sleek mode by default)
        if (showNumericLabels && boxTopY !== null && boxBotY !== null && boxBotY > boxTopY) {
          const boxX = Math.round(colLeft + 1);
          const boxW = Math.max(10, Math.round(colWidth - 2));
          const boxH = Math.max(12, boxBotY - boxTopY);
          if (settings.showClusterBorder === true) {
            fillRoundRect(
              ctx,
              boxX + 0.5,
              boxTopY + 0.5,
              boxW - 1,
              boxH - 1,
              3,
              isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(13, 18, 30, 0.78)',
            );
            strokeRoundRect(
              ctx,
              boxX + 0.5,
              boxTopY + 0.5,
              boxW - 1,
              boxH - 1,
              3,
              isLight ? 'rgba(203, 213, 225, 0.95)' : 'rgba(51, 65, 85, 0.65)',
              1,
            );
          }

          if (settings.showValueArea === true && vaTopPrice !== null && vaBottomPrice !== null) {
            const yVaTop = mapPriceToY(vaTopPrice);
            const yVaBot = mapPriceToY(vaBottomPrice);
            if (yVaTop !== null && yVaBot !== null) {
              const vt = Math.min(yVaTop, yVaBot);
              const vb = Math.max(yVaTop, yVaBot);
              ctx.save();
              ctx.globalAlpha = 0.85;
              ctx.strokeStyle = vaRailColor;
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.moveTo(boxX + 2, vt);
              ctx.lineTo(boxX + 2, vb);
              ctx.stroke();
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.moveTo(boxX + 2, vt);
              ctx.lineTo(boxX + 6, vt);
              ctx.moveTo(boxX + 2, vb);
              ctx.lineTo(boxX + 6, vb);
              ctx.stroke();
              ctx.restore();
            }
          }
        }

        if (isRightSideProfile) {
          // =========================================================================
          // Total Volume & Delta Single-Side Clusters (Left / Middle / Right of Spine):
          // Rounded cluster cells with Buy(Green)/Sell(Red) heatmap gradient, inner
          // proportional histogram bars, corner imbalance markers, amber POC outline,
          // and centered Inter typography.
          // =========================================================================
          const isCompactZoom = colWidth < 24;
          const spineW = ohlcCandle
            ? isCompactZoom
              ? Math.max(2.5, Math.min(12, colWidth * 0.35))
              : Math.max(2.5, Math.min(3.5, colWidth * 0.06))
            : 0;
          const padX = isCompactZoom ? 2 : 4;
          const gapX = isCompactZoom ? 1 : 3;
          let spineLeft: number;
          let cellStartX: number;
          let cellW: number;
          let shadeLeft: number;
          let shadeW: number;
          if (clusterAlignment === 'left') {
            spineLeft = colRight - padX - spineW;
            cellStartX = colLeft + 2;
            const cellEnd = ohlcCandle ? spineLeft - gapX : colRight - 2;
            cellW = Math.max(4, cellEnd - cellStartX);
            shadeLeft = colLeft + 2;
            shadeW = Math.max(2, spineLeft - shadeLeft);
          } else if (clusterAlignment === 'center') {
            spineLeft = centerX - spineW * 0.5;
            cellStartX = colLeft + 2;
            cellW = Math.max(4, colWidth - 4);
            shadeLeft = colLeft + 2;
            shadeW = Math.max(2, colWidth - 4);
          } else {
            spineLeft = colLeft + padX;
            cellStartX = ohlcCandle ? spineLeft + spineW + gapX : colLeft + 3;
            cellW = Math.max(4, colRight - cellStartX - 2);
            shadeLeft = spineLeft + spineW;
            shadeW = Math.max(2, colRight - shadeLeft - 2);
          }
          // Translucent OHLC body shade behind cluster; draw spine first when centered so labels remain legible
          if (ohlcCandle) {
            drawFootprintBodyShade(
              ctx,
              mapPriceToY,
              ohlcCandle,
              shadeLeft,
              shadeW,
              dpr,
              isLight,
              candlePalette,
            );
            if (clusterAlignment === 'center') {
              drawCandleOhlcSpine(ctx, mapPriceToY, ohlcCandle, spineLeft, spineW, dpr, candlePalette);
            }
          }
          const isDeltaMode = styleMode === 'delta';
          const localPeakMetric = metrics.levels.reduce(
            (m, lv) =>
              Math.max(
                m,
                isDeltaPctMode
                  ? 1
                  : isDeltaMode
                    ? Math.abs(lv.delta)
                    : isTradesMode
                      ? lv.tradeCount
                      : lv.totalVolume,
              ),
            1e-9,
          );
          const peakMetric =
            isDeltaPctMode
              ? 1
              : scalingMode === 'visible-viewport'
                ? isDeltaMode
                  ? globalPeakAbsDelta
                  : isTradesMode
                    ? globalPeakTrades
                    : globalPeakVol
                : localPeakMetric;

          let prevSingleTopPrice = NaN;
          let prevSingleYTop: number | null = null;
          for (let li = 0; li < metrics.levels.length; li += 1) {
            const lv = metrics.levels[li];
            const yBottom =
              prevSingleYTop !== null && Math.abs(lv.priceLevel - prevSingleTopPrice) <= effectiveTickStep * 1e-4
                ? prevSingleYTop
                : mapPriceToY(lv.priceLevel);
            const nextTopPrice = lv.priceLevel + effectiveTickStep;
            const yTop = mapPriceToY(nextTopPrice);
            prevSingleTopPrice = nextTopPrice;
            prevSingleYTop = yTop;
            if (yBottom === null || yTop === null) continue;

            const rowTop = Math.min(yBottom, yTop);
            const rowBottom = Math.max(yBottom, yTop);
            if (rowBottom < 0 || rowTop > h) continue;

            const rawH = Math.max(2, rowBottom - rowTop);
            const rowGap = rawH >= 9 ? 1.8 : 0.8;
            const drawTop = snapEdge(rowTop + rowGap * 0.5, dpr);
            const drawH = Math.max(1.5, snapEdge(rawH - rowGap, dpr));
            const metricVal = isDeltaPctMode
              ? lv.totalVolume > 0
                ? Math.abs(lv.delta) / lv.totalVolume
                : 0
              : isDeltaMode
                ? Math.abs(lv.delta)
                : isTradesMode
                  ? lv.tradeCount
                  : lv.totalVolume;
            const intensity = Math.max(0, Math.min(1, metricVal / peakMetric));
            const isPocRow = settings.highlightPoc && lv.isPoc;
            const inVa =
              vaBottomPrice !== null &&
              vaTopPrice !== null &&
              lv.priceLevel >= vaBottomPrice - effectiveTickStep * 0.1 &&
              lv.priceLevel <= vaTopPrice - effectiveTickStep * 0.5;
            const bidImb = settings.highlightImbalance && lv.isBidImbalance;
            const askImb = settings.highlightImbalance && lv.isAskImbalance;
            const isNoiseDimmed = minNoiseVolFilter > 0 && lv.totalVolume < minNoiseVolFilter;
            const isWhaleCell = whaleThreshold > 0 && lv.totalVolume >= whaleThreshold;
            const isBuyDominant = isDeltaMode || isDeltaPctMode ? lv.delta >= 0 : lv.askVolume >= lv.bidVolume;
            const sideColor = isTradesMode
              ? '#6366F1'
              : isBuyDominant
                ? buyCellColor
                : sellCellColor;
            const drawW = isMacroLodZoom
              ? isPocRow ? Math.max(3, cellW) : Math.max(2, Math.round(intensity * cellW))
              : showNumericLabels
                ? cellW
                : Math.max(2, Math.round(intensity * cellW));
            const dimFactor = isNoiseDimmed ? 0.28 : 1;

            if (captureHoverCells) {
              const oppForAsk = isHorizImbMode
                ? lv.bidVolume
                : li > 0
                  ? metrics.levels[li - 1].bidVolume
                  : 0;
              const oppForBid = isHorizImbMode
                ? lv.askVolume
                : li + 1 < metrics.levels.length
                  ? metrics.levels[li + 1].askVolume
                  : 0;
              const imbRatio =
                askImb && oppForAsk > 0
                  ? `${(lv.askVolume / oppForAsk).toFixed(1)}x Buy`
                  : bidImb && oppForBid > 0
                    ? `${(lv.bidVolume / oppForBid).toFixed(1)}x Sell`
                    : askImb
                      ? 'Buy Imb'
                      : bidImb
                        ? 'Sell Imb'
                        : '';
              hoverCellHits.push({
                x0: cellStartX,
                x1: cellStartX + cellW,
                y0: rowTop,
                y1: rowBottom,
                candleOpenMs: fpCandle.candleOpenMs,
                priceLevel: lv.priceLevel,
                bidVolume: lv.bidVolume,
                askVolume: lv.askVolume,
                totalVolume: lv.totalVolume,
                delta: lv.delta,
                tradeCount: lv.tradeCount,
                isPoc: isPocRow,
                inValueArea: inVa,
                isBidImb: bidImb,
                isAskImb: askImb,
                isWhale: isWhaleCell,
                isEstimated: Boolean(fpCandle.isEstimated),
                imbalanceRatioLabel: imbRatio,
              });
            }

            if (settings.showBidAskCells && showCellColor) {
              const baseAlpha = (isLight ? 0.14 + 0.24 * intensity : 0.20 + 0.38 * intensity) * settings.cellOpacity * dimFactor;
              const cFill = isWhaleCell
                ? hexToRgba(whaleColor, Math.min(0.65, 0.28 + 0.3 * intensity) * settings.cellOpacity)
                : hexToRgba(sideColor, baseAlpha);
              fillCellBatch(cellStartX, drawTop, drawW, drawH, cellRad, cFill);
              if (showHistogramBars && showNumericLabels && metricVal > 0 && !isNoiseDimmed) {
                const innerW = Math.max(2, Math.round(intensity * cellW));
                const innerX =
                  clusterAlignment === 'left' ? cellStartX + drawW - innerW : cellStartX;
                fillCellBatch(
                  innerX,
                  drawTop,
                  innerW,
                  drawH,
                  cellRad,
                  hexToRgba(sideColor, 0.20 * settings.cellOpacity),
                );
              }

              if (isPocRow) {
                queuePocOutline(cellStartX + 0.5, drawTop + 0.5, Math.max(2, drawW - 1), Math.max(2, drawH - 1), cellRad, pocOutlineColor, 1.3);
              }
              if (isWhaleCell) {
                queuePocOutline(cellStartX + 0.5, drawTop + 0.5, Math.max(2, drawW - 1), Math.max(2, drawH - 1), cellRad, whaleColor, 1.5);
              }
              if (bidImb) {
                drawImbEdgeBatch(cellStartX, drawTop, drawW, drawH, 'left', bidImbColor);
              }
              if (askImb) {
                drawImbEdgeBatch(cellStartX, drawTop, drawW, drawH, 'right', askImbColor);
              }
            } else {
              if (settings.showBidAskCells && showHistogramBars && showNumericLabels && metricVal > 0 && !isNoiseDimmed) {
                const innerW = Math.max(2, Math.round(intensity * cellW));
                const innerX =
                  clusterAlignment === 'left' ? cellStartX + drawW - innerW : cellStartX;
                fillCellBatch(
                  innerX,
                  drawTop,
                  innerW,
                  drawH,
                  cellRad,
                  hexToRgba(sideColor, (isLight ? 0.16 : 0.24) * settings.cellOpacity),
                );
              }
              if (isPocRow) {
                queuePocOutline(cellStartX + 0.5, drawTop + 0.5, Math.max(2, drawW - 1), Math.max(2, drawH - 1), cellRad, pocOutlineColor, 1.2);
              }
              if (isWhaleCell) {
                queuePocOutline(cellStartX + 0.5, drawTop + 0.5, Math.max(2, drawW - 1), Math.max(2, drawH - 1), cellRad, whaleColor, 1.5);
              }
              if (bidImb) {
                drawImbEdgeBatch(cellStartX, drawTop, drawW, drawH, 'left', bidImbColor);
              }
              if (askImb) {
                drawImbEdgeBatch(cellStartX, drawTop, drawW, drawH, 'right', askImbColor);
              }
            }

            if (showNumericLabels && rawH >= Math.max(7, settings.fontSize * 0.72)) {
              const centerY = drawTop + drawH * 0.5;
              const isBold = isPocRow || bidImb || askImb || isWhaleCell;
              const cellFontPx = Math.round(Math.max(6.5, Math.min(settings.fontSize, rawH - 1.5)) * 2) / 2;
              const labelFont = `${bidImb || askImb ? 700 : isBold ? 600 : 400} ${cellFontPx}px ${FP_FONT_FAMILY}`;
              const labelColor = isWhaleCell
                ? isLight
                  ? '#b45309'
                  : '#fde68a'
                : isTradesMode
                  ? isLight
                    ? '#3730a3'
                    : '#c7d2fe'
                  : askImb
                    ? isLight
                      ? '#047857'
                      : askImbColor
                    : bidImb
                      ? isLight
                        ? '#be123c'
                        : bidImbColor
                      : isLight
                        ? isBuyDominant
                          ? '#065f46'
                          : '#881337'
                        : isBuyDominant
                          ? '#a7f3d0'
                          : '#fecdd3';
              const pctRounded = lv.totalVolume > 0 ? Math.round((lv.delta / lv.totalVolume) * 100) : 0;
              const cellText = isDeltaPctMode
                ? `${pctRounded >= 0 ? '+' : ''}${pctRounded}%`
                : isDeltaMode
                  ? `${lv.delta >= 0 ? '+' : '-'}${formatFootprintCellVolume(Math.abs(lv.delta))}`
                  : isTradesMode
                    ? `${Math.max(0, Math.round(lv.tradeCount))}`
                    : formatFootprintCellVolume(lv.totalVolume);
              queueCellLabel(
                cellText,
                Math.round(cellStartX + cellW * 0.5),
                centerY,
                cellW - 4,
                labelFont,
                labelColor,
                Math.max(0.2, Math.min(1, settings.cellOpacity)) * dimFactor,
              );
            }
          }

          if (ohlcCandle && clusterAlignment !== 'center') {
            if (useGpuCells) {
              deferredSpines.push({ candle: ohlcCandle, left: spineLeft, width: spineW });
            } else {
              drawCandleOhlcSpine(ctx, mapPriceToY, ohlcCandle, spineLeft, spineW, dpr, candlePalette);
            }
          }
        } else {
          // =========================================================================
          // Dual-Side Bid × Ask Footprint (Left / Middle / Right of OHLC Spine):
          // Rounded cluster cards, Buy(Green)/Sell(Red) heatmap cells with inner
          // proportional histogram, corner imbalance markers inside block edges,
          // full-row amber POC border, and centered Inter typography.
          // =========================================================================
          const isCompactZoom = colWidth < 24;
          const spineW = ohlcCandle
            ? isCompactZoom
              ? Math.max(2.5, Math.min(12, colWidth * 0.35))
              : Math.max(2.5, Math.min(3.5, colWidth * 0.06))
            : 1;
          const cellGap = showNumericLabels ? 4 : 2;
          const hasLeftVaRail =
            showNumericLabels &&
            settings.showValueArea === true &&
            vaTopPrice !== null &&
            vaBottomPrice !== null;
          const padX = isCompactZoom ? 2 : hasLeftVaRail && clusterAlignment === 'right' ? 8 : 4;
          let spineLeft: number;
          let bidTrackX: number;
          let bidTrackRight: number;
          let askTrackLeft: number;
          let leftTrackW: number;
          let rightTrackW: number;
          let shadeLeft: number;
          let shadeW: number;
          const leftSplitRatio = isProfileBidAskSplitMode
            ? 0.34
            : isBidAskDeltaSplitMode
              ? 0.62
              : 0.5;
          if (clusterAlignment === 'right') {
            spineLeft = colLeft + padX;
            const clusterLeft = Math.round(ohlcCandle ? spineLeft + spineW + (isCompactZoom ? 2 : 3) : colLeft + 3);
            const clusterRight = Math.round(colRight - 2);
            const innerGap = showNumericLabels ? 4 : 2;
            const availW = Math.max(10, clusterRight - clusterLeft - innerGap);
            leftTrackW = Math.max(4, Math.floor(availW * leftSplitRatio));
            rightTrackW = Math.max(4, availW - leftTrackW);
            bidTrackX = clusterLeft;
            bidTrackRight = bidTrackX + leftTrackW;
            askTrackLeft = bidTrackRight + innerGap;
            shadeLeft = spineLeft + spineW;
            shadeW = Math.max(2, clusterRight - shadeLeft);
          } else if (clusterAlignment === 'left') {
            spineLeft = colRight - padX - spineW;
            const clusterLeft = Math.round(colLeft + (hasLeftVaRail ? 8 : 2));
            const clusterRight = Math.round(ohlcCandle ? spineLeft - (isCompactZoom ? 2 : 3) : colRight - 3);
            const innerGap = showNumericLabels ? 4 : 2;
            const availW = Math.max(10, clusterRight - clusterLeft - innerGap);
            leftTrackW = Math.max(4, Math.floor(availW * leftSplitRatio));
            rightTrackW = Math.max(4, availW - leftTrackW);
            bidTrackX = clusterLeft;
            bidTrackRight = bidTrackX + leftTrackW;
            askTrackLeft = bidTrackRight + innerGap;
            shadeLeft = clusterLeft;
            shadeW = Math.max(2, spineLeft - shadeLeft);
          } else {
            spineLeft = centerX - spineW * 0.5;
            bidTrackRight = Math.round(centerX - cellGap);
            askTrackLeft = Math.round(centerX + cellGap);
            leftTrackW = Math.max(4, Math.round((colWidth - 6) * 0.5 - cellGap));
            rightTrackW = leftTrackW;
            bidTrackX = Math.round(bidTrackRight - leftTrackW);
            shadeLeft = bidTrackX;
            shadeW = Math.max(2, leftTrackW + rightTrackW + cellGap * 2);
          }
          const fullRowW = Math.max(8, askTrackLeft + rightTrackW - bidTrackX);
          if (ohlcCandle && !isCompactZoom) {
            drawFootprintBodyShade(
              ctx,
              mapPriceToY,
              ohlcCandle,
              shadeLeft,
              shadeW,
              dpr,
              isLight,
              candlePalette,
              showNumericLabels ? (isLight ? 0.06 : 0.08) : (isLight ? 0.14 : 0.18),
            );
          }

          let localMaxSideVol = 1e-9;
          let localMaxTotVol = 1e-9;
          let localMaxAbsDelta = 1e-9;
          for (const lv of metrics.levels) {
            if (lv.bidVolume > localMaxSideVol) localMaxSideVol = lv.bidVolume;
            if (lv.askVolume > localMaxSideVol) localMaxSideVol = lv.askVolume;
            if (lv.totalVolume > localMaxTotVol) localMaxTotVol = lv.totalVolume;
            const ad = Math.abs(lv.delta);
            if (ad > localMaxAbsDelta) localMaxAbsDelta = ad;
          }
          const maxSideVol =
            scalingMode === 'visible-viewport' ? globalPeakSideVol : localMaxSideVol;
          const maxVolSplit =
            scalingMode === 'visible-viewport' ? globalPeakVol : localMaxTotVol;
          const maxDeltaSplit =
            scalingMode === 'visible-viewport' ? globalPeakAbsDelta : localMaxAbsDelta;

          let prevSingleTopPrice = NaN;
          let prevSingleYTop: number | null = null;
          for (let li = 0; li < metrics.levels.length; li += 1) {
            const lv = metrics.levels[li];
            const yBottom =
              prevSingleYTop !== null && Math.abs(lv.priceLevel - prevSingleTopPrice) <= effectiveTickStep * 1e-4
                ? prevSingleYTop
                : mapPriceToY(lv.priceLevel);
            const nextTopPrice = lv.priceLevel + effectiveTickStep;
            const yTop = mapPriceToY(nextTopPrice);
            prevSingleTopPrice = nextTopPrice;
            prevSingleYTop = yTop;
            if (yBottom === null || yTop === null) continue;

            const rowTop = Math.min(yBottom, yTop);
            const rowBottom = Math.max(yBottom, yTop);
            if (rowBottom < 0 || rowTop > h) continue;

            const rawH = Math.max(2, rowBottom - rowTop);
            const rowGap = rawH >= 9 ? 1.8 : 0.8;
            const drawTop = snapEdge(rowTop + rowGap * 0.5, dpr);
            const drawH = Math.max(1.5, snapEdge(rawH - rowGap, dpr));
            const isPocRow = settings.highlightPoc && lv.isPoc;
            const bidImb = settings.highlightImbalance && lv.isBidImbalance;
            const askImb = settings.highlightImbalance && lv.isAskImbalance;
            const isNoiseDimmed = minNoiseVolFilter > 0 && lv.totalVolume < minNoiseVolFilter;
            const isWhaleCell = whaleThreshold > 0 && lv.totalVolume >= whaleThreshold;
            const dimFactor = isNoiseDimmed ? 0.28 : 1;

            const inVa =
              vaBottomPrice !== null &&
              vaTopPrice !== null &&
              lv.priceLevel >= vaBottomPrice - effectiveTickStep * 0.1 &&
              lv.priceLevel <= vaTopPrice - effectiveTickStep * 0.5;

            const bidIntensity =
              isVolumeDeltaSplitMode || isProfileBidAskSplitMode
                ? Math.max(0, Math.min(1, lv.totalVolume / maxVolSplit))
                : isBidAskDeltaSplitMode
                  ? Math.max(0, Math.min(1, Math.max(lv.bidVolume, lv.askVolume) / maxSideVol))
                  : Math.max(0, Math.min(1, lv.bidVolume / maxSideVol));
            const askIntensity =
              isVolumeDeltaSplitMode || isBidAskDeltaSplitMode
                ? Math.max(0, Math.min(1, Math.abs(lv.delta) / maxDeltaSplit))
                : isProfileBidAskSplitMode
                  ? Math.max(0, Math.min(1, Math.max(lv.bidVolume, lv.askVolume) / maxSideVol))
                  : Math.max(0, Math.min(1, lv.askVolume / maxSideVol));

            if (captureHoverCells) {
              const oppForAsk = isHorizImbMode
                ? lv.bidVolume
                : li > 0
                  ? metrics.levels[li - 1].bidVolume
                  : 0;
              const oppForBid = isHorizImbMode
                ? lv.askVolume
                : li + 1 < metrics.levels.length
                  ? metrics.levels[li + 1].askVolume
                  : 0;
              const imbRatio =
                askImb && oppForAsk > 0
                  ? `${(lv.askVolume / oppForAsk).toFixed(1)}x Buy`
                  : bidImb && oppForBid > 0
                    ? `${(lv.bidVolume / oppForBid).toFixed(1)}x Sell`
                    : askImb
                      ? 'Buy Imb'
                      : bidImb
                        ? 'Sell Imb'
                        : '';
              hoverCellHits.push({
                x0: bidTrackX,
                x1: bidTrackX + fullRowW,
                y0: rowTop,
                y1: rowBottom,
                candleOpenMs: fpCandle.candleOpenMs,
                priceLevel: lv.priceLevel,
                bidVolume: lv.bidVolume,
                askVolume: lv.askVolume,
                totalVolume: lv.totalVolume,
                delta: lv.delta,
                tradeCount: lv.tradeCount,
                isPoc: isPocRow,
                inValueArea: inVa,
                isBidImb: bidImb,
                isAskImb: askImb,
                isWhale: isWhaleCell,
                isEstimated: Boolean(fpCandle.isEstimated),
                imbalanceRatioLabel: imbRatio,
              });
            }

            const leftColor = isProfileBidAskSplitMode
              ? lv.delta >= 0
                ? buyCellColor
                : sellCellColor
              : isBidAskDeltaSplitMode
                ? lv.askVolume >= lv.bidVolume
                  ? buyCellColor
                  : sellCellColor
                : isVolumeDeltaSplitMode
                  ? '#64748B'
                  : sellCellColor;
            const rightColor =
              isVolumeDeltaSplitMode || isBidAskDeltaSplitMode
                ? lv.delta >= 0
                  ? buyCellColor
                  : sellCellColor
                : isProfileBidAskSplitMode
                  ? lv.askVolume >= lv.bidVolume
                    ? buyCellColor
                    : sellCellColor
                  : buyCellColor;

            const leftHasData =
              isVolumeDeltaSplitMode || isProfileBidAskSplitMode || isBidAskDeltaSplitMode
                ? lv.totalVolume > 0
                : lv.bidVolume > 0;
            const rightHasData =
              isVolumeDeltaSplitMode || isBidAskDeltaSplitMode
                ? Math.abs(lv.delta) > 0
                : isProfileBidAskSplitMode
                  ? lv.totalVolume > 0
                  : lv.askVolume > 0;

            // Route Bid/Ask imbalance edge markers to the exact side displaying Bid×Ask numbers
            const bidImbTrackX = isProfileBidAskSplitMode ? askTrackLeft : bidTrackX;
            const bidImbTrackW = isProfileBidAskSplitMode ? rightTrackW : leftTrackW;
            const askImbTrackX = isBidAskDeltaSplitMode ? bidTrackX : askTrackLeft;
            const askImbTrackW = isBidAskDeltaSplitMode ? leftTrackW : rightTrackW;

            if (settings.showBidAskCells && showCellColor) {
              const bidFill = isWhaleCell
                ? hexToRgba(whaleColor, Math.min(0.55, 0.22 + 0.24 * bidIntensity) * settings.cellOpacity)
                : leftHasData
                  ? hexToRgba(
                      leftColor,
                      (isLight ? 0.08 + 0.16 * bidIntensity : 0.12 + 0.24 * bidIntensity) * settings.cellOpacity * dimFactor,
                    )
                  : hexToRgba(leftColor, isLight ? 0.03 : 0.05);
              const askFill = isWhaleCell
                ? hexToRgba(whaleColor, Math.min(0.55, 0.22 + 0.24 * askIntensity) * settings.cellOpacity)
                : rightHasData
                  ? hexToRgba(
                      rightColor,
                      (isLight ? 0.08 + 0.16 * askIntensity : 0.12 + 0.24 * askIntensity) * settings.cellOpacity * dimFactor,
                    )
                  : hexToRgba(rightColor, isLight ? 0.03 : 0.05);

              const clampLeftW = (rawW: number) => Math.max(1, Math.min(leftTrackW, Math.round(rawW)));
              const clampRightW = (rawW: number) => Math.max(1, Math.min(rightTrackW, Math.round(rawW)));
              const bidBarW = isMacroLodZoom
                ? clampLeftW(Math.max(2, bidIntensity * leftTrackW))
                : showNumericLabels && !isBidAskProfileMode && !isProfileBidAskSplitMode
                  ? leftTrackW
                  : bidImb && !isProfileBidAskSplitMode
                    ? clampLeftW(Math.max(6, Math.max(0.55, bidIntensity) * leftTrackW))
                    : clampLeftW(Math.max(2, bidIntensity * leftTrackW));
              const askBarW = isMacroLodZoom
                ? clampRightW(Math.max(2, askIntensity * rightTrackW))
                : showNumericLabels && !isBidAskProfileMode
                  ? rightTrackW
                  : askImb
                    ? clampRightW(Math.max(6, Math.max(0.55, askIntensity) * rightTrackW))
                    : clampRightW(Math.max(2, askIntensity * rightTrackW));
              // In Profile|B×A mode, grow Volume Profile bars left-to-right from the spine; in Bid×Ask modes grow inward from center
              const bidCellX = isProfileBidAskSplitMode
                ? bidTrackX
                : Math.round(bidTrackRight - bidBarW);

              // Left cell (Bid, Volume Profile, or Bid×Ask) + optional proportional histogram bar
              if ((isBidAskProfileMode || isProfileBidAskSplitMode) && !isMacroLodZoom) {
                const profLeftColor = isWhaleCell ? whaleColor : leftColor;
                fillCellBatch(bidTrackX, drawTop, leftTrackW, drawH, cellRad, hexToRgba(profLeftColor, (isLight ? 0.04 : 0.06) * dimFactor));
                if (leftHasData) {
                  fillCellBatch(
                    bidCellX,
                    drawTop,
                    bidBarW,
                    drawH,
                    cellRad,
                    hexToRgba(profLeftColor, (isLight ? 0.26 + 0.3 * bidIntensity : 0.34 + 0.36 * bidIntensity) * settings.cellOpacity * dimFactor),
                  );
                }
              } else {
                fillCellBatch(bidCellX, drawTop, bidBarW, drawH, cellRad, bidFill);
                if (!isMacroLodZoom && showHistogramBars && showNumericLabels && leftHasData && !isNoiseDimmed) {
                  const innerBidW = clampLeftW(Math.max(2, bidIntensity * leftTrackW));
                  fillCellBatch(
                    Math.round(bidTrackRight - innerBidW),
                    drawTop,
                    innerBidW,
                    drawH,
                    cellRad,
                    hexToRgba(leftColor, (isLight ? 0.14 : 0.20) * settings.cellOpacity),
                  );
                }
              }
              if (bidImb && !isMacroLodZoom) {
                drawImbEdgeBatch(bidImbTrackX, drawTop, bidImbTrackW, drawH, 'left', bidImbColor);
              }

              // Right cell (Ask, Signed Delta, or Bid×Ask) + optional proportional histogram bar
              if (isBidAskProfileMode && showNumericLabels && !isMacroLodZoom) {
                const profRightColor = isWhaleCell ? whaleColor : rightColor;
                fillCellBatch(askTrackLeft, drawTop, rightTrackW, drawH, cellRad, hexToRgba(profRightColor, (isLight ? 0.04 : 0.06) * dimFactor));
                if (rightHasData) {
                  fillCellBatch(
                    askTrackLeft,
                    drawTop,
                    askBarW,
                    drawH,
                    cellRad,
                    hexToRgba(profRightColor, (isLight ? 0.26 + 0.3 * askIntensity : 0.34 + 0.36 * askIntensity) * settings.cellOpacity * dimFactor),
                  );
                }
              } else {
                fillCellBatch(askTrackLeft, drawTop, askBarW, drawH, cellRad, askFill);
                if (!isMacroLodZoom && showHistogramBars && showNumericLabels && rightHasData && !isNoiseDimmed) {
                  const innerAskW = clampRightW(Math.max(2, askIntensity * rightTrackW));
                  fillCellBatch(
                    askTrackLeft,
                    drawTop,
                    innerAskW,
                    drawH,
                    cellRad,
                    hexToRgba(rightColor, (isLight ? 0.14 : 0.20) * settings.cellOpacity),
                  );
                }
              }
              if (askImb && !isMacroLodZoom) {
                drawImbEdgeBatch(askImbTrackX, drawTop, askImbTrackW, drawH, 'right', askImbColor);
              }

              // Full-row amber/gold POC outline
              if (isPocRow) {
                queuePocOutline(
                  bidTrackX + 0.5,
                  drawTop + 0.5,
                  fullRowW - 1,
                  Math.max(2, drawH - 1),
                  cellRad,
                  pocOutlineColor,
                  1.3,
                );
              }
              if (isWhaleCell && !isMacroLodZoom) {
                queuePocOutline(
                  bidTrackX + 0.5,
                  drawTop + 0.5,
                  fullRowW - 1,
                  Math.max(2, drawH - 1),
                  cellRad,
                  whaleColor,
                  1.5,
                );
              }

              // Unclassified volume indicator
              if (lv.unclassifiedVolume > 0 && !isMacroLodZoom) {
                const unclW = Math.max(2, colWidth * 0.35 * lv.unclassifiedShare);
                const unclCenter = (bidTrackX + askTrackLeft + rightTrackW) * 0.5;
                fillCellBatch(
                  unclCenter - unclW * 0.5,
                  drawTop + drawH - 2,
                  unclW,
                  2,
                  0,
                  `rgba(148, 163, 184, ${(0.55 * settings.cellOpacity).toFixed(3)})`,
                );
              }
            } else {
              if (!isMacroLodZoom && settings.showBidAskCells && showHistogramBars && showNumericLabels && !isNoiseDimmed) {
                if (leftHasData) {
                  const innerBidW = Math.max(2, Math.min(leftTrackW, Math.round(bidIntensity * leftTrackW)));
                  const profX = isProfileBidAskSplitMode ? bidTrackX : Math.round(bidTrackRight - innerBidW);
                  fillCellBatch(
                    profX,
                    drawTop,
                    innerBidW,
                    drawH,
                    cellRad,
                    hexToRgba(
                      leftColor,
                      (isProfileBidAskSplitMode
                        ? isLight ? 0.28 + 0.26 * bidIntensity : 0.34 + 0.32 * bidIntensity
                        : isLight ? 0.16 : 0.24) * settings.cellOpacity,
                    ),
                  );
                }
                if (rightHasData && !isProfileBidAskSplitMode) {
                  const innerAskW = Math.max(1, Math.min(rightTrackW, Math.round(askIntensity * rightTrackW)));
                  fillCellBatch(
                    askTrackLeft,
                    drawTop,
                    innerAskW,
                    drawH,
                    cellRad,
                    hexToRgba(rightColor, (isLight ? 0.16 : 0.24) * settings.cellOpacity),
                  );
                }
              }
              if (settings.highlightImbalance && !isMacroLodZoom) {
                if (bidImb) {
                  drawImbEdgeBatch(bidImbTrackX, drawTop, bidImbTrackW, drawH, 'left', bidImbColor);
                }
                if (askImb) {
                  drawImbEdgeBatch(askImbTrackX, drawTop, askImbTrackW, drawH, 'right', askImbColor);
                }
              }
              if (isPocRow) {
                queuePocOutline(
                  bidTrackX + 0.5,
                  drawTop + 0.5,
                  fullRowW - 1,
                  Math.max(2, drawH - 1),
                  cellRad,
                  pocOutlineColor,
                  1.2,
                );
              }
              if (isWhaleCell) {
                queuePocOutline(
                  bidTrackX + 0.5,
                  drawTop + 0.5,
                  fullRowW - 1,
                  Math.max(2, drawH - 1),
                  cellRad,
                  whaleColor,
                  1.5,
                );
              }
            }

            // Dual numeric labels: Bid×Ask / Bid×Ask Profile OR Volume + Signed Delta Split
            if (showNumericLabels && rawH >= Math.max(7, settings.fontSize * 0.72)) {
              const centerY = drawTop + drawH * 0.5;
              const cellFontPx = Math.round(Math.max(6.5, Math.min(settings.fontSize, rawH - 1.5)) * 2) / 2;
              const labelAlpha = Math.max(0.2, Math.min(1, settings.cellOpacity)) * dimFactor;
              if (isProfileBidAskSplitMode) {
                // Volume Profile bar on Left + Bid×Ask text cleanly padded inside Right track (never overlaps POC border or imbalance stripe)
                const pairText = `${formatFootprintCellVolume(lv.bidVolume)}×${formatFootprintCellVolume(lv.askVolume)}`;
                const pairFont = `${askImb || bidImb || isPocRow ? 700 : 500} ${Math.max(7.5, cellFontPx - 0.5)}px ${FP_FONT_FAMILY}`;
                const pairColor = askImb
                  ? isLight ? '#047857' : askImbColor
                  : bidImb
                    ? isLight ? '#be123c' : bidImbColor
                    : isLight ? '#0f172a' : '#e2e8f0';
                queueCellLabel(
                  pairText,
                  Math.round(askTrackLeft + rightTrackW * 0.5),
                  centerY,
                  Math.max(8, rightTrackW - 10),
                  pairFont,
                  pairColor,
                  labelAlpha,
                );
              } else if (isBidAskDeltaSplitMode) {
                // Institutional Split: Bid×Ask on Left + Signed Net Delta on Right
                const pairText = `${formatFootprintCellVolume(lv.bidVolume)}×${formatFootprintCellVolume(lv.askVolume)}`;
                const pairFont = `${askImb || bidImb || isPocRow ? 700 : 500} ${Math.max(7.5, cellFontPx - 0.5)}px ${FP_FONT_FAMILY}`;
                const pairColor = askImb
                  ? isLight ? '#047857' : askImbColor
                  : bidImb
                    ? isLight ? '#be123c' : bidImbColor
                    : isLight ? '#1e293b' : '#cbd5e1';
                queueCellLabel(
                  pairText,
                  Math.round(bidTrackX + leftTrackW * 0.5),
                  centerY,
                  Math.max(8, leftTrackW - 10),
                  pairFont,
                  pairColor,
                  labelAlpha,
                );
                const dFont = `${isPocRow ? 700 : 500} ${cellFontPx}px ${FP_FONT_FAMILY}`;
                const dColor =
                  lv.delta >= 0
                    ? isLight ? '#047857' : '#6ee7b7'
                    : isLight ? '#be123c' : '#fca5a5';
                queueCellLabel(
                  `${lv.delta >= 0 ? '+' : '-'}${formatFootprintCellVolume(Math.abs(lv.delta))}`,
                  Math.round(askTrackLeft + rightTrackW * 0.5),
                  centerY,
                  Math.max(8, rightTrackW - 6),
                  dFont,
                  dColor,
                  labelAlpha,
                );
              } else if (isVolumeDeltaSplitMode) {
                if (lv.totalVolume > 0) {
                  const vFont = `${isPocRow || isWhaleCell ? 700 : 400} ${cellFontPx}px ${FP_FONT_FAMILY}`;
                  queueCellLabel(
                    formatFootprintVolume(lv.totalVolume),
                    Math.round(bidTrackX + leftTrackW * 0.5),
                    centerY,
                    Math.max(8, leftTrackW - 8),
                    vFont,
                    isWhaleCell
                      ? isLight
                        ? '#b45309'
                        : '#fde68a'
                      : isLight
                        ? '#1e293b'
                        : '#cbd5e1',
                    labelAlpha,
                  );
                }
                const dFont = `${isPocRow ? 700 : 500} ${cellFontPx}px ${FP_FONT_FAMILY}`;
                const dColor =
                  lv.delta >= 0
                    ? isLight
                      ? '#047857'
                      : '#6ee7b7'
                    : isLight
                      ? '#be123c'
                      : '#fca5a5';
                queueCellLabel(
                  `${lv.delta >= 0 ? '+' : '-'}${formatFootprintCellVolume(Math.abs(lv.delta))}`,
                  Math.round(askTrackLeft + rightTrackW * 0.5),
                  centerY,
                  Math.max(8, rightTrackW - 8),
                  dFont,
                  dColor,
                  labelAlpha,
                );
              } else {
                if (lv.bidVolume > 0) {
                  const bidFont = `${bidImb ? 700 : isPocRow || isWhaleCell ? 600 : 400} ${cellFontPx}px ${FP_FONT_FAMILY}`;
                  const bidColor = bidImb
                    ? isLight
                      ? '#be123c'
                      : bidImbColor
                    : isLight
                      ? '#9f1239'
                      : '#fca5a5';
                  queueCellLabel(
                    formatFootprintVolume(lv.bidVolume),
                    Math.round(bidTrackX + leftTrackW * 0.5),
                    centerY,
                    Math.max(8, leftTrackW - 8),
                    bidFont,
                    bidColor,
                    labelAlpha,
                  );
                }
                if (lv.askVolume > 0) {
                  const askFont = `${askImb ? 700 : isPocRow || isWhaleCell ? 600 : 400} ${cellFontPx}px ${FP_FONT_FAMILY}`;
                  const askColor = askImb
                    ? isLight
                      ? '#047857'
                      : askImbColor
                    : isLight
                      ? '#065f46'
                      : '#6ee7b7';
                  queueCellLabel(
                    formatFootprintVolume(lv.askVolume),
                    Math.round(askTrackLeft + rightTrackW * 0.5),
                    centerY,
                    Math.max(8, rightTrackW - 8),
                    askFont,
                    askColor,
                    labelAlpha,
                  );
                }
              }
            }
          }

          // Crisp thin center OHLC candlestick spine drawn cleanly above cells
          if (ohlcCandle && (!innerCandle || isCompactZoom)) {
            if (useGpuCells) {
              deferredSpines.push({ candle: ohlcCandle, left: spineLeft, width: spineW });
            } else {
              drawCandleOhlcSpine(ctx, mapPriceToY, ohlcCandle, spineLeft, spineW, dpr, candlePalette);
            }
          } else if (ohlcCandle && innerCandle && !isCompactZoom) {
            if (useGpuCells) {
              deferredSpines.push({ candle: ohlcCandle, left: spineLeft, width: spineW });
            } else {
              drawCandleOhlcSpine(ctx, mapPriceToY, ohlcCandle, spineLeft, spineW, dpr, candlePalette);
            }
          } else if (showNumericLabels && !ohlcCandle) {
            const spineLineX = Math.round(spineLeft + spineW * 0.5) + 0.5;
            ctx.strokeStyle = spineColor;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(spineLineX, 0);
            ctx.lineTo(
              spineLineX,
              showFooterDelta || settings.showBarTotalVolume !== false ? h - 24 : h,
            );
            ctx.stroke();
          }

          // Stacked Imbalance Institutional Zones on bar
          if (
            (settings.highlightStackedImbalance ?? true) &&
            metrics.stackedImbalanceZones &&
            metrics.stackedImbalanceZones.length > 0
          ) {
            const stackedBuyColor = settings.stackedBuyColor ?? '#089981';
            const stackedSellColor = settings.stackedSellColor ?? '#F23645';
            const zoneOpacity = settings.stackedZoneOpacity ?? 0.25;

            for (const zone of metrics.stackedImbalanceZones) {
              const yBottom = mapPriceToY(zone.priceBottom);
              const yTop = mapPriceToY(zone.priceTop + effectiveTickStep);
              if (yBottom === null || yTop === null) continue;

              const zTop = Math.min(yBottom, yTop);
              const zBottom = Math.max(yBottom, yTop);
              const zHeight = Math.max(3, zBottom - zTop);
              const isBuy = zone.side === 'BUY';
              const zColor = isBuy ? stackedBuyColor : stackedSellColor;

              ctx.fillStyle = hexToRgba(zColor, zoneOpacity * 0.65);
              ctx.fillRect(colLeft + 1, zTop, Math.max(2, colWidth - 2), zHeight);

              ctx.strokeStyle = hexToRgba(zColor, 0.8);
              ctx.lineWidth = 1.2;
              strokeBox(ctx, colLeft + 1.5, zTop, Math.max(2, colWidth - 3), zHeight);
            }
          }
        }

        // Collect bar metrics cleanly for Summary Table or Above/Below Bar labels
        const showBarHeader = settings.showBarHeaderStats !== false;
        const stats = barStatsMap.get(fpCandle.candleOpenMs);
        const candleDelta = stats ? stats.delta : metrics.candleDelta;
        const totalVol = stats ? stats.totalVolume : metrics.totalVolume;
        const cumDelta = stats ? stats.cumDelta : candleDelta;
        const deltaChange = stats ? stats.deltaChange : candleDelta;

        summaryColumns.push({
          centerX,
          colLeft,
          colWidth,
          bidVol: metrics.totalBidVolume,
          askVol: metrics.totalAskVolume,
          totalVol,
          delta: candleDelta,
          cumDelta,
          deltaChange,
          maxDelta: metrics.maxDelta,
          minDelta: metrics.minDelta,
          deltaFinish: metrics.deltaFinish,
          isDeltaTrapped: metrics.isDeltaTrapped,
          buyPct: metrics.buyPct,
          sellPct: metrics.sellPct,
          deltaPct: metrics.deltaPct,
          tradeCount: metrics.tradeCount,
        });

        const showDeltaCol = settings.showDelta && settings.showBarDelta !== false;
        const showCumCol = settings.showBarCvd !== false;
        const showFooterVolCol = settings.showBarTotalVolume !== false;

        if (statsPlacement === 'candle') {
          const headerAnchorTopY =
            boxTopY !== null
              ? boxTopY
              : yBarHigh !== null
                ? Math.round(yBarHigh - 3)
                : null;

          const metricValPx = Math.max(8, Math.min(16, settings.barStatsFontSize ?? 10));
          const metricLblPx = Math.max(7, Math.round((metricValPx - 1.5) * 10) / 10);
          const headerLblOffset = Math.round(metricValPx + 5);
          const cumColVisible = showCumCol && colWidth >= 38;
          const deltaColVisible = showDeltaCol && (showBarHeader || settings.showDelta);
          const cumYOffset =
            deltaColVisible && cumColVisible && isRightSideProfile
              ? -(headerLblOffset + Math.round(metricLblPx) + 6)
              : 0;
          const requiredHeaderTop = headerLblOffset + Math.ceil(metricLblPx) + Math.abs(cumYOffset) + 4;

          if (
            (deltaColVisible || cumColVisible || (showBarHeader && settings.showBarTradeCount === true)) &&
            colWidth >= 36 &&
            headerAnchorTopY !== null
          ) {
            const clampedTopY = Math.max(requiredHeaderTop, headerAnchorTopY);
            const bothCols = deltaColVisible && cumColVisible && !isRightSideProfile;
            const deltaX = bothCols ? Math.round(centerX - colWidth * 0.25) : Math.round(centerX);
            const cumX = bothCols ? Math.round(centerX + colWidth * 0.25) : Math.round(centerX);
            const mutedLbl = isLight ? '#64748b' : '#94a3b8';
            const bullTxt = isLight ? '#059669' : '#10b981';
            const bearTxt = isLight ? '#dc2626' : '#f43f5e';
            const headerBaseY = clampedTopY + 1;

            ctx.save();
            ctx.textAlign = 'center';
            ctx.textBaseline = 'alphabetic';
            if (deltaColVisible) {
              ctx.font = `400 ${metricLblPx}px ${FP_FONT_FAMILY}`;
              ctx.fillStyle = mutedLbl;
              ctx.fillText('Delta', deltaX, headerBaseY - headerLblOffset);
              ctx.font = `500 ${metricValPx}px ${FP_FONT_FAMILY}`;
              ctx.fillStyle = candleDelta >= 0 ? bullTxt : bearTxt;
              ctx.fillText(
                `${candleDelta >= 0 ? '+' : ''}${formatFootprintVolume(candleDelta)}`,
                deltaX,
                headerBaseY - 4,
                Math.max(20, bothCols ? colWidth * 0.48 : colWidth - 4),
              );
            }
            if (cumColVisible) {
              ctx.font = `400 ${metricLblPx}px ${FP_FONT_FAMILY}`;
              ctx.fillStyle = mutedLbl;
              ctx.fillText('Cum Δ', cumX, headerBaseY - headerLblOffset + cumYOffset);
              ctx.font = `500 ${metricValPx}px ${FP_FONT_FAMILY}`;
              ctx.fillStyle = cumDelta >= 0 ? bullTxt : bearTxt;
              ctx.fillText(
                `${cumDelta >= 0 ? '+' : ''}${formatFootprintVolume(cumDelta)}`,
                cumX,
                headerBaseY - 4 + cumYOffset,
                Math.max(20, bothCols ? colWidth * 0.48 : colWidth - 4),
              );
            }

            if (showBarHeader && settings.showBarTradeCount === true && colWidth >= 60) {
              const extraLines: Array<{ text: string; color: string }> = [];
              if (settings.showBarDeltaChange !== false) {
                extraLines.push({
                  text: `Δ Ch: ${deltaChange > 0 ? '+' : ''}${formatFootprintVolume(deltaChange)}`,
                  color: deltaChange >= 0 ? bullTxt : bearTxt,
                });
              }
              if (settings.showBarMaxMinDelta !== false) {
                extraLines.push({
                  text: `MΔ: +${formatFootprintVolume(metrics.maxDelta)}/${formatFootprintVolume(metrics.minDelta)}`,
                  color: isLight ? '#475569' : '#CBD5E1',
                });
              }
              if (settings.showBarBuySellPct !== false) {
                extraLines.push({
                  text: `B/S: ${metrics.buyPct}%/${metrics.sellPct}%`,
                  color: metrics.buyPct >= metrics.sellPct ? bullTxt : bearTxt,
                });
              }
              if (settings.showBarDeltaPct !== false) {
                extraLines.push({
                  text: `Δ%: ${metrics.deltaPct > 0 ? '+' : ''}${metrics.deltaPct}%`,
                  color: metrics.deltaPct >= 0 ? bullTxt : bearTxt,
                });
              }
              if (settings.showBarDeltaFinish !== false) {
                extraLines.push({
                  text: `ΔF: ${metrics.deltaFinish >= 0 ? '+' : ''}${formatFootprintVolume(metrics.deltaFinish)}`,
                  color: metrics.isDeltaTrapped
                    ? isLight ? '#b45309' : '#fbbf24'
                    : metrics.deltaFinish >= 0 ? bullTxt : bearTxt,
                });
              }
              if (metrics.tradeCount > 0) {
                extraLines.push({
                  text: `T: ${metrics.tradeCount}`,
                  color: mutedLbl,
                });
              }
              const statFontSize = Math.max(8, Math.min(16, settings.barStatsFontSize ?? 10));
              const lineH = statFontSize + 3;
              const extraTopY = Math.max(28, headerBaseY - (headerLblOffset + metricLblPx + Math.abs(cumYOffset) + 4) - extraLines.length * lineH);
              ctx.font = `500 ${statFontSize}px ${FP_FONT_FAMILY}`;
              ctx.textBaseline = 'top';
              extraLines.forEach((ln, idx) => {
                ctx.fillStyle = ln.color;
                ctx.fillText(ln.text, centerX, extraTopY + idx * lineH, Math.max(18, colWidth - 4));
              });
            }
            ctx.restore();
          }

          const footerAnchorBotY =
            boxBotY !== null
              ? boxBotY
              : yBarLow !== null
                ? Math.round(yBarLow + 3)
                : null;

          const footerValPx = Math.max(8, Math.min(16, settings.barStatsFontSize ?? 10));
          const footerLblPx = Math.max(7, Math.round((footerValPx - 1.5) * 10) / 10);
          const requiredFooterH = Math.round(footerLblPx + 3) + Math.round(footerValPx + 2) + 4;

          if (
            showFooterVolCol &&
            colWidth >= 32 &&
            footerAnchorBotY !== null &&
            footerAnchorBotY + requiredFooterH < h
          ) {
            const mutedLbl = isLight ? '#64748b' : '#94a3b8';
            const bullTxt = isLight ? '#059669' : '#10b981';
            const bearTxt = isLight ? '#dc2626' : '#f43f5e';
            ctx.save();
            ctx.textAlign = 'center';
            ctx.textBaseline = 'alphabetic';

            const footerLblY = footerAnchorBotY + Math.round(footerLblPx + 3);
            const footerValY = footerLblY + Math.round(footerValPx + 2);

            if (styleMode === 'trades' && !innerCandle) {
              ctx.font = `400 ${footerLblPx}px ${FP_FONT_FAMILY}`;
              ctx.fillStyle = mutedLbl;
              ctx.fillText('Trades', centerX, footerLblY, Math.max(20, colWidth - 4));
              ctx.font = `500 ${footerValPx}px ${FP_FONT_FAMILY}`;
              ctx.fillStyle = isLight ? '#3730a3' : '#c7d2fe';
              ctx.fillText(`${Math.max(0, Math.round(metrics.tradeCount))}`, centerX, footerValY, Math.max(20, colWidth - 4));
            } else if ((styleMode === 'volume' || styleMode === 'delta' || styleMode === 'delta-pct' || styleMode === 'volume-delta') && !innerCandle) {
              ctx.font = `400 ${footerLblPx}px ${FP_FONT_FAMILY}`;
              ctx.fillStyle = mutedLbl;
              ctx.fillText(colWidth >= 42 ? 'Total Vol' : 'Vol', centerX, footerLblY, Math.max(20, colWidth - 4));
              ctx.font = `500 ${footerValPx}px ${FP_FONT_FAMILY}`;
              ctx.fillStyle = isLight ? '#0f172a' : '#e2e8f0';
              ctx.fillText(formatFootprintVolume(totalVol), centerX, footerValY, Math.max(20, colWidth - 4));
            } else if (colWidth >= 36) {
              const sellX = Math.round(centerX - colWidth * 0.25);
              const buyX = Math.round(centerX + colWidth * 0.25);
              const compactLabels = colWidth < 52;
              ctx.font = `400 ${footerLblPx}px ${FP_FONT_FAMILY}`;
              ctx.fillStyle = mutedLbl;
              ctx.fillText(compactLabels ? 'Sell' : 'Total Sell', sellX, footerLblY, Math.max(16, colWidth * 0.48));
              ctx.font = `500 ${footerValPx}px ${FP_FONT_FAMILY}`;
              ctx.fillStyle = bearTxt;
              ctx.fillText(formatFootprintVolume(metrics.totalBidVolume), sellX, footerValY, Math.max(16, colWidth * 0.48));

              ctx.font = `400 ${footerLblPx}px ${FP_FONT_FAMILY}`;
              ctx.fillStyle = mutedLbl;
              ctx.fillText(compactLabels ? 'Buy' : 'Total Buy', buyX, footerLblY, Math.max(16, colWidth * 0.48));
              ctx.font = `500 ${footerValPx}px ${FP_FONT_FAMILY}`;
              ctx.fillStyle = bullTxt;
              ctx.fillText(formatFootprintVolume(metrics.totalAskVolume), buyX, footerValY, Math.max(16, colWidth * 0.48));
            }
            ctx.restore();
          }
        }
      }

      // Composite single-draw-call WebGL2 GPU Footprint cell layer + replay crisp POC outlines, spines & text labels on top
      if (useGpuCells && fpGpu) {
        const drawnRects = fpGpu.endFrame();
        if (drawnRects > 0) {
          ctx.save();
          // Preserve active plotLeft/plotTop canvas translation when blitting plot-sized GPU canvas
          const curTransform = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
          const blitX = curTransform ? Math.round(curTransform.e) : 0;
          const blitY = curTransform ? Math.round(curTransform.f) : 0;
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(fpGpu.canvas, blitX, blitY);
          ctx.restore();
        }
        for (let i = 0; i < deferredPocOutlines.length; i += 1) {
          const p = deferredPocOutlines[i];
          strokeRoundRect(ctx, p.x, p.y, p.w, p.h, p.rad, p.color, p.lw);
        }
        for (let i = 0; i < deferredSpines.length; i += 1) {
          const sp = deferredSpines[i];
          drawCandleOhlcSpine(ctx, mapPriceToY, sp.candle, sp.left, sp.width, dpr, candlePalette);
        }
        if (deferredLabels.length > 0) {
          const atlas = labelAtlasRef.current!;
          for (let i = 0; i < deferredLabels.length; i += 1) {
            const lb = deferredLabels[i];
            ctx.globalAlpha = lb.alpha;
            atlas.drawCenteredLabel(ctx, lb.text, lb.cx, lb.cy, lb.maxW, lb.font, lb.color, dpr);
          }
          ctx.globalAlpha = 1;
        }
      }

      // Render ATAS-Grade Unmitigated & Mitigated Stacked Imbalance S/R Bands across forward bars
      if (settings.extendStackedZones ?? true) {
        const stackedBuyColor = settings.stackedBuyColor ?? '#089981';
        const stackedSellColor = settings.stackedSellColor ?? '#F23645';
        const zoneOpacity = settings.stackedZoneOpacity ?? 0.25;

        for (const zone of evaluatedZones) {
          if (settings.unmitigatedZonesOnly && zone.isMitigated) continue;

          const timeSec = Math.floor(zone.candleOpenMs / 1000);
          const startX = ctrl.timeToCoordinate(timeSec);
          if (startX !== null && startX > w) continue;

          const zoneOriginX = startX !== null ? startX + colWidth * 0.5 : 0;

          let extendRight = w;
          if (zone.isMitigated && zone.mitigatedAtMs) {
            const mitSec = Math.floor(zone.mitigatedAtMs / 1000);
            const mitX = ctrl.timeToCoordinate(mitSec);
            if (mitX !== null) {
              extendRight = Math.max(zoneOriginX + colWidth * 0.5, mitX - colWidth * 0.5);
            }
          }

          if (extendRight < 0 || zoneOriginX > w) continue;

          const yBottom = mapPriceToY(zone.priceBottom);
          const yTop = mapPriceToY(zone.priceTop + effectiveTickStep);
          if (yBottom === null || yTop === null) continue;

          const zTop = Math.min(yBottom, yTop);
          const zBottom = Math.max(yBottom, yTop);
          const zHeight = Math.max(3, zBottom - zTop);
          const isBuy = zone.side === 'BUY';
          const zColor = isBuy ? stackedBuyColor : stackedSellColor;

          const renderLeft = Math.max(0, zoneOriginX);
          const renderRight = Math.min(w, extendRight);
          if (renderRight <= renderLeft) continue;

          // Fill zone band
          ctx.fillStyle = hexToRgba(zColor, zone.isMitigated ? zoneOpacity * 0.22 : zoneOpacity * 0.45);
          ctx.fillRect(renderLeft, zTop, renderRight - renderLeft, zHeight);

          // Zone boundary dashed lines
          ctx.strokeStyle = hexToRgba(zColor, zone.isMitigated ? 0.45 : 0.85);
          ctx.lineWidth = zone.isMitigated ? 1 : 1.4;
          ctx.setLineDash(zone.isMitigated ? [3, 3] : [5, 4]);
          ctx.beginPath();
          ctx.moveTo(renderLeft, zTop);
          ctx.lineTo(renderRight, zTop);
          ctx.moveTo(renderLeft, zBottom);
          ctx.lineTo(renderRight, zBottom);
          ctx.stroke();
          ctx.setLineDash([]);

          // Badge tag showing status
          if (zHeight >= 11 && renderRight - renderLeft >= 30) {
            ctx.font = 'bold 9px ui-monospace, "JetBrains Mono", Consolas, monospace';
            ctx.fillStyle = zColor;
            ctx.textAlign = 'right';
            const labelText = zone.isMitigated
              ? `${zone.side} ×${zone.levelsCount} (Mitigated)`
              : `${zone.side} ×${zone.levelsCount} (Unmitigated)`;
            ctx.fillText(labelText, renderRight - 4, zTop + zHeight * 0.5);
          }
        }
      }

      let renderedTableTopY = h;
      // =========================================================================
      // MotiveWave Bottom Summary Table (`barStatsPlacement === 'table'`, default)
      // Renders aligned per-bar Total Vol / Sell|Buy, Delta, Cum Δ & Pro stats
      // cleanly above the time axis so tall candles or narrow tops never clip stats.
      // =========================================================================
      if (statsPlacement === 'table' && summaryColumns.length > 0 && colWidth >= 28) {
        type SummaryRowDef = {
          key: string;
          label: string;
          getCell: (col: (typeof summaryColumns)[number]) => {
            text?: string;
            leftText?: string;
            rightText?: string;
            color: string;
            leftColor?: string;
            rightColor?: string;
            bgTint?: string;
          };
        };

        const mutedLbl = isLight ? '#475569' : '#94a3b8';
        const valText = isLight ? '#0f172a' : '#e2e8f0';
        const bullTxt = isLight ? '#059669' : '#10b981';
        const bearTxt = isLight ? '#dc2626' : '#f43f5e';
        const bullTint = isLight ? 'rgba(16, 185, 129, 0.10)' : 'rgba(16, 185, 129, 0.13)';
        const bearTint = isLight ? 'rgba(244, 63, 94, 0.10)' : 'rgba(244, 63, 94, 0.13)';

        const summaryRows: SummaryRowDef[] = [];
        if (styleMode === 'trades' && !innerCandle) {
          summaryRows.push({
            key: 'trades-primary',
            label: 'Trades',
            getCell: (col) => ({
              text: `${Math.max(0, Math.round(col.tradeCount))}`,
              color: isLight ? '#3730a3' : '#c7d2fe',
            }),
          });
        }
        if (settings.showBarTotalVolume !== false) {
          const isVolSingle = (styleMode === 'volume' || styleMode === 'delta' || styleMode === 'delta-pct' || styleMode === 'volume-delta' || styleMode === 'trades') && !innerCandle;
          summaryRows.push({
            key: 'vol',
            label: isVolSingle ? 'Total Vol' : colWidth >= 42 ? 'Sell | Buy' : 'Vol',
            getCell: (col) => {
              if (!isVolSingle && col.colWidth >= 42) {
                return {
                  leftText: formatFootprintVolume(col.bidVol),
                  rightText: formatFootprintVolume(col.askVol),
                  leftColor: bearTxt,
                  rightColor: bullTxt,
                  color: valText,
                };
              }
              return {
                text: formatFootprintVolume(col.totalVol),
                color: valText,
              };
            },
          });
        }
        if (settings.showDelta && settings.showBarDelta !== false) {
          summaryRows.push({
            key: 'delta',
            label: 'Delta',
            getCell: (col) => ({
              text: `${col.delta >= 0 ? '+' : ''}${formatFootprintVolume(col.delta)}`,
              color: col.delta >= 0 ? bullTxt : bearTxt,
              bgTint: col.delta >= 0 ? bullTint : bearTint,
            }),
          });
        }
        if (settings.showBarCvd !== false) {
          summaryRows.push({
            key: 'cvd',
            label: 'Cum Δ',
            getCell: (col) => ({
              text: `${col.cumDelta >= 0 ? '+' : ''}${formatFootprintVolume(col.cumDelta)}`,
              color: col.cumDelta >= 0 ? bullTxt : bearTxt,
              bgTint: col.cumDelta >= 0 ? bullTint : bearTint,
            }),
          });
        }
        if (settings.showBarDeltaFinish === true) {
          const trapTint = isLight ? 'rgba(245, 158, 11, 0.16)' : 'rgba(245, 158, 11, 0.18)';
          summaryRows.push({
            key: 'dfin',
            label: 'Δ Fin',
            getCell: (col) => ({
              text: `${col.deltaFinish >= 0 ? '+' : ''}${formatFootprintVolume(col.deltaFinish)}`,
              color: col.isDeltaTrapped
                ? isLight ? '#b45309' : '#fbbf24'
                : col.deltaFinish >= 0 ? bullTxt : bearTxt,
              bgTint: col.isDeltaTrapped ? trapTint : undefined,
            }),
          });
        }
        if (settings.showBarMaxMinDelta === true) {
          summaryRows.push({
            key: 'mmd',
            label: 'Max/Min Δ',
            getCell: (col) => ({
              text: `MΔ: +${formatFootprintVolume(col.maxDelta)}/${formatFootprintVolume(col.minDelta)}`,
              color: isLight ? '#475569' : '#cbd5e1',
            }),
          });
        }
        if (settings.showBarHeaderStats !== false && settings.showBarTradeCount === true) {
          if (settings.showBarDeltaChange === true) {
            summaryRows.push({
              key: 'dchg',
              label: 'Δ Ch',
              getCell: (col) => ({
                text: `Δ Ch: ${col.deltaChange >= 0 ? '+' : ''}${formatFootprintVolume(col.deltaChange)}`,
                color: col.deltaChange >= 0 ? bullTxt : bearTxt,
              }),
            });
          }
          if (settings.showBarBuySellPct === true) {
            summaryRows.push({
              key: 'bs',
              label: 'B/S %',
              getCell: (col) => ({
                text: `B/S: ${col.buyPct}%/${col.sellPct}%`,
                color: col.buyPct >= col.sellPct ? bullTxt : bearTxt,
              }),
            });
          }
          if (settings.showBarDeltaPct === true) {
            summaryRows.push({
              key: 'dpct',
              label: 'Δ %',
              getCell: (col) => ({
                text: `Δ%: ${col.deltaPct >= 0 ? '+' : ''}${col.deltaPct}%`,
                color: col.deltaPct >= 0 ? bullTxt : bearTxt,
              }),
            });
          }
          summaryRows.push({
            key: 'trades',
            label: 'Trades',
            getCell: (col) => ({
              text: `T: ${col.tradeCount > 0 ? col.tradeCount : 0}`,
              color: mutedLbl,
            }),
          });
        }

        const fontPx = Math.max(8, Math.min(16, settings.barStatsFontSize ?? 10));
        const rowH = Math.max(16, fontPx + 6);
        const tableH = summaryRows.length * rowH;

        if (summaryRows.length > 0 && h > tableH + 40) {
          const tableTopY = snapEdge(h - tableH, dpr);
          renderedTableTopY = tableTopY;
          const stickyW = 58;
          const borderCol = isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(148, 163, 184, 0.20)';
          const rowDivCol = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.11)';

          ctx.save();
          // Docked backdrop strip across entire bottom of plot
          ctx.fillStyle = isLight ? 'rgba(248, 250, 252, 0.94)' : 'rgba(11, 15, 24, 0.92)';
          ctx.fillRect(0, tableTopY, w, tableH);

          // Clip data region cleanly to [stickyW, w] so partial edge columns never bleed into sticky labels
          ctx.save();
          if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
            ctx.beginPath();
            ctx.rect(stickyW, tableTopY, Math.max(0, w - stickyW), tableH);
            ctx.clip();
          }

          // Render bar cells row by row anchored to col.centerX / col.colWidth
          ctx.textBaseline = 'middle';
          for (let rIdx = 0; rIdx < summaryRows.length; rIdx += 1) {
            const rowDef = summaryRows[rIdx];
            const rowTop = tableTopY + rIdx * rowH;
            const rowMidY = rowTop + rowH * 0.5;

            for (const col of summaryColumns) {
              const colRight = col.colLeft + col.colWidth;
              if (colRight < stickyW || col.colLeft > w) continue;
              const cellX = Math.max(stickyW, col.colLeft);
              const cellRight = Math.min(w, colRight);
              const cellW = cellRight - cellX;
              if (cellW < 4) continue;

              const cell = rowDef.getCell(col);
              if (cell.bgTint) {
                ctx.fillStyle = cell.bgTint;
                ctx.fillRect(cellX + 1, rowTop + 1, Math.max(1, cellW - 2), rowH - 2);
              }

              // Subtle vertical cell divider
              ctx.strokeStyle = rowDivCol;
              ctx.lineWidth = 1 / dpr;
              ctx.beginPath();
              ctx.moveTo(snapEdge(colRight, dpr), rowTop);
              ctx.lineTo(snapEdge(colRight, dpr), rowTop + rowH);
              ctx.stroke();

              ctx.font = `600 ${fontPx}px ${FP_FONT_FAMILY}`;
              if (cell.leftText !== undefined && cell.rightText !== undefined) {
                const halfW = col.colWidth * 0.5;
                ctx.textAlign = 'center';
                ctx.fillStyle = cell.leftColor ?? bearTxt;
                ctx.fillText(cell.leftText, col.colLeft + halfW * 0.5, rowMidY, Math.max(10, halfW - 3));
                ctx.fillStyle = cell.rightColor ?? bullTxt;
                ctx.fillText(cell.rightText, col.colLeft + halfW + halfW * 0.5, rowMidY, Math.max(10, halfW - 3));
              } else if (cell.text !== undefined) {
                ctx.textAlign = 'center';
                ctx.fillStyle = cell.color;
                ctx.fillText(cell.text, col.centerX, rowMidY, Math.max(12, col.colWidth - 4));
              }
            }
          }
          ctx.restore();

          // Horizontal row separators across full width
          for (let rIdx = 0; rIdx < summaryRows.length; rIdx += 1) {
            const rowTop = tableTopY + rIdx * rowH;
            ctx.strokeStyle = rIdx === 0 ? borderCol : rowDivCol;
            ctx.lineWidth = 1 / dpr;
            ctx.beginPath();
            ctx.moveTo(0, snapEdge(rowTop, dpr));
            ctx.lineTo(w, snapEdge(rowTop, dpr));
            ctx.stroke();
          }

          // Pinned left sticky header labels (`Sell | Buy`, `Total Vol`, `Delta`, `Cum Δ`, ...)
          ctx.fillStyle = isLight ? 'rgba(241, 245, 249, 0.97)' : 'rgba(15, 21, 34, 0.96)';
          ctx.fillRect(0, tableTopY + 1 / dpr, stickyW, Math.max(1, tableH - 1 / dpr));
          ctx.strokeStyle = borderCol;
          ctx.lineWidth = 1 / dpr;
          ctx.beginPath();
          ctx.moveTo(snapEdge(stickyW, dpr), tableTopY);
          ctx.lineTo(snapEdge(stickyW, dpr), tableTopY + tableH);
          ctx.stroke();

          ctx.font = `600 ${Math.max(8, fontPx - 0.5)}px ${FP_FONT_FAMILY}`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          for (let rIdx = 0; rIdx < summaryRows.length; rIdx += 1) {
            const rowTop = tableTopY + rIdx * rowH;
            ctx.fillStyle = mutedLbl;
            ctx.fillText(summaryRows[rIdx].label, 6, rowTop + rowH * 0.5, stickyW - 10);
          }

          ctx.restore();
        }
      }
      // Filter & clip hover cells against the exact rendered summary table top Y
      hoveredCellsCacheRef.current =
        renderedTableTopY < h
          ? hoverCellHits
              .filter((c) => c.y0 < renderedTableTopY)
              .map((c) => (c.y1 > renderedTableTopY ? { ...c, y1: renderedTableTopY } : c))
          : hoverCellHits;
      } finally {
        (ctx as unknown as { _fpRightTagYs?: number[] })._fpRightTagYs = undefined;
        ctx.restore();
      }
    }, [active, appTheme, chartSettings, controllerRef, innerCandle, instrument?.id, instrument?.pipSize, isReplayActive, replayMaxTimestampMs, selectedSymbol, settings, timeframe]);

    // Zero-lag Live Cell Hover Inspector listener (hit-tests cached rendered cell rects via rAF without canvas redraws)
    useEffect(() => {
      if (!active || innerCandle || settings.showClusterHoverInspector === false) {
        setHoveredCell(null);
        return;
      }
      const chartEl = controllerRef.current?.getChartContainerElement?.() ?? null;
      if (!chartEl) return;
      let hoverRaf = 0;
      let lastClientX = 0;
      let lastClientY = 0;

      const evaluateHover = () => {
        hoverRaf = 0;
        const rect = chartEl.getBoundingClientRect();
        const plotX = lastClientX - rect.left - (plotBounds.left || 0);
        const plotY = lastClientY - rect.top - (plotBounds.top || 0);
        const cells = hoveredCellsCacheRef.current;
        if (plotX < 0 || plotY < 0 || plotX > (plotBounds.width || rect.width) || plotY > (plotBounds.height || rect.height)) {
          setHoveredCell((prev) => (prev ? null : prev));
          return;
        }
        let hit: HoveredFootprintCellInfo | null = null;
        for (let i = cells.length - 1; i >= 0; i -= 1) {
          const c = cells[i];
          if (plotX >= c.x0 && plotX <= c.x1 && plotY >= c.y0 && plotY <= c.y1) {
            hit = c;
            break;
          }
        }
        if (!hit) {
          setHoveredCell((prev) => (prev ? null : prev));
          return;
        }
        setHoveredCell((prev) => {
          if (
            prev &&
            prev.cell.candleOpenMs === hit!.candleOpenMs &&
            prev.cell.priceLevel === hit!.priceLevel &&
            Math.abs(prev.x - plotX) < 3 &&
            Math.abs(prev.y - plotY) < 3
          ) {
            return prev;
          }
          return { cell: hit!, x: plotX, y: plotY };
        });
      };

      const onMove = (e: MouseEvent) => {
        lastClientX = e.clientX;
        lastClientY = e.clientY;
        if (!hoverRaf) {
          hoverRaf = window.requestAnimationFrame(evaluateHover);
        }
      };
      const onLeave = () => {
        if (hoverRaf) {
          window.cancelAnimationFrame(hoverRaf);
          hoverRaf = 0;
        }
        setHoveredCell(null);
      };

      chartEl.addEventListener('mousemove', onMove, { passive: true });
      chartEl.addEventListener('mouseleave', onLeave, { passive: true });
      return () => {
        chartEl.removeEventListener('mousemove', onMove);
        chartEl.removeEventListener('mouseleave', onLeave);
        if (hoverRaf) window.cancelAnimationFrame(hoverRaf);
      };
    }, [active, innerCandle, settings.showClusterHoverInspector, controllerRef, plotBounds.left, plotBounds.top, plotBounds.width, plotBounds.height]);

    const renderToContextRef = useRef(renderToContext);
    renderToContextRef.current = renderToContext;
    const singlePassActiveRef = useRef<boolean>(false);

    const clearLocalCanvas = useCallback(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      try {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
      } catch {
        // ignore
      }
    }, []);

    // Single-pass native tv-engine render hook: draws footprint in the exact same 2x frame as candles (0 frame lag)
    useEffect(() => {
      const ctrl = controllerRef.current;
      if (!active || !ctrl || ctrl.getIsDisposed() || typeof ctrl.registerRenderHook !== 'function') {
        singlePassActiveRef.current = false;
        return;
      }
      singlePassActiveRef.current = true;
      clearLocalCanvas();
      const unsub = ctrl.registerRenderHook({
        id: innerCandle ? 'footprint-inner' : 'footprint-primary',
        paneIndex: 0,
        afterCandles: (rc) => {
          rc.ctx.translate(rc.plotLeft * rc.dpr, rc.plotTop * rc.dpr);
          rc.ctx.scale(rc.dpr, rc.dpr);
          renderToContextRef.current(rc.ctx, rc.plotWidth, rc.plotHeight, rc.dpr);
        },
      });
      return () => {
        singlePassActiveRef.current = false;
        unsub();
      };
    }, [active, clearLocalCanvas, controllerRef, innerCandle]);

    const drawCanvas = useCallback((fromAfterPaint = false) => {
      rafIdRef.current = 0;
      const ctrl = controllerRef.current;
      const hasSinglePass = Boolean(
        active &&
          ctrl &&
          !ctrl.getIsDisposed() &&
          typeof ctrl.registerRenderHook === 'function',
      );
      if (hasSinglePass) {
        if (fromAfterPaint && singlePassActiveRef.current) {
          return;
        }
        clearLocalCanvas();
        if (typeof ctrl?.requestRepaint === 'function') {
          ctrl.requestRepaint(true, false);
        }
        return;
      }

      const canvas = canvasRef.current;
      if (!canvas) return;
      let ctx: CanvasRenderingContext2D | null = null;
      try {
        ctx = canvas.getContext('2d');
      } catch {
        ctx = null;
      }
      if (!ctx) return;

      const w = Math.max(0, Math.floor(plotBounds.width));
      const h = Math.max(0, Math.floor(plotBounds.height));
      if (!active || w <= 0 || h <= 0 || !ctrl || ctrl.getIsDisposed()) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }

      const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
      const targetW = Math.round(w * dpr);
      const targetH = Math.round(h * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      // Always wipe full physical backing buffer in identity space so fractional DPR never leaves edge residue
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderToContext(ctx, w, h, dpr);
    }, [active, clearLocalCanvas, controllerRef, plotBounds.height, plotBounds.width, renderToContext]);

    const scheduleDraw = useCallback((fromAfterPaint = false) => {
      if (!active) return;
      if (fromAfterPaint && singlePassActiveRef.current) {
        return;
      }
      const ctrl = controllerRef.current;
      if (
        singlePassActiveRef.current &&
        ctrl &&
        !ctrl.getIsDisposed() &&
        typeof ctrl.requestRepaint === 'function'
      ) {
        ctrl.requestRepaint(true, false);
        return;
      }
      const chartId = instrument?.id || 'default';
      const handle = rendererFrameCapController.scheduleChartOverlay(chartId, 'footprint', () => {
        rafIdRef.current = 0;
        drawCanvas();
      });
      rafIdRef.current = handle;
      if (handle === 0 && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafIdRef.current = window.requestAnimationFrame(() => {
          rafIdRef.current = 0;
          drawCanvas();
        });
      }
    }, [active, controllerRef, drawCanvas, instrument?.id]);

    useEffect(() => {
      scheduleDraw();
      return () => {
        if (rafIdRef.current !== 0 && typeof window !== 'undefined') {
          window.cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = 0;
        }
      };
    }, [scheduleDraw]);

    // Fallback pan/zoom listener only when controller does not support single-pass tv-engine hooks
    useEffect(() => {
      const controller = controllerRef.current;
      if (
        !controller ||
        !active ||
        typeof controller.registerRenderHook === 'function' ||
        typeof controller.subscribeVisibleRangeChange !== 'function'
      ) {
        return;
      }
      const unsub = controller.subscribeVisibleRangeChange(() => {
        scheduleDraw();
      });
      return () => {
        if (typeof unsub === 'function') unsub();
      };
    }, [active, controllerRef, scheduleDraw]);

    useImperativeHandle(
      ref,
      () => ({
        setCandles: (candles: FootprintCandle[]) => {
          const next = new Map<number, FootprintCandle>();
          for (const c of candles) {
            next.set(c.candleOpenMs, c);
          }
          candleMapRef.current = next;
          candlesRevisionRef.current += 1;
          barStatsCacheRef.current = null;
          mitigationCacheRef.current = null;
          metricsCacheRef.current.clear();
          scheduleDraw();
        },
        applyLiveUpdate: (event: FootprintLiveUpdateEvent) => {
          const changed = mergeLiveFootprintUpdate(candleMapRef.current, event, {
            maxCandles: 50_000,
          });
          if (changed) {
            candlesRevisionRef.current += 1;
            barStatsCacheRef.current = null;
            mitigationCacheRef.current = null;
            metricsCacheRef.current.delete(event.candleOpenMs);
            scheduleDraw();
          }
          return changed;
        },
        clear: () => {
          candleMapRef.current.clear();
          candlesRevisionRef.current += 1;
          barStatsCacheRef.current = null;
          mitigationCacheRef.current = null;
          metricsCacheRef.current.clear();
          scheduleDraw();
        },
        openControls: () => {
          setControlsOpen(true);
        },
        requestDraw: (fromAfterPaint = false) => {
          drawCanvas(fromAfterPaint);
        },
      }),
      [drawCanvas, scheduleDraw],
    );

    useEffect(() => {
      if (active) {
        drawCanvas();
      }
    }, [active, drawCanvas, svgTick]);

    const hudOverlayOpen = controlsOpen || infoOpen;
    const baseTickHud = instrument?.pipSize && instrument.pipSize > 0 ? instrument.pipSize : summaryCandle?.tickSize ?? 0.01;
    const blockSizeMode = settings.blockSizeMode ?? 'auto';
    const ctrlForHud = hudOverlayOpen ? controllerRef.current : null;
    const hudCandles = ctrlForHud
      ? typeof ctrlForHud.getActiveSeriesCandles === 'function'
        ? ctrlForHud.getActiveSeriesCandles()
        : ctrlForHud.getValidCandles()
      : [];
    const resolvedStepForUi = hudOverlayOpen
      ? resolveEffectiveTickStep({
          baseTickSize: summaryCandle && summaryCandle.tickSize > 0 ? summaryCandle.tickSize : baseTickHud,
          tickMultiplier: settings.tickMultiplier,
          blockSizeMode: settings.blockSizeMode,
          manualBlockSize: settings.manualBlockSize,
          atrMultiplier: settings.atrMultiplier,
          atrPeriod: settings.atrPeriod,
          candles: hudCandles,
          priceToCoordinate: ctrlForHud ? (p) => ctrlForHud.priceToCoordinate(p) : null,
          referencePrice:
            hudCandles.length > 0
              ? hudCandles[hudCandles.length - 1].close
              : summaryCandle?.levels[0]?.priceLevel ?? null,
          minRowHeightPx: settings.fontSize + 4,
        })
      : baseTickHud;
    const hudTickStep = summaryCandle
      ? blockSizeMode === 'auto' && settings.tickMultiplier === 'auto'
        ? summaryCandle.tickSize
        : resolvedStepForUi
      : baseTickHud;

    const latestMetrics = useMemo(
      () =>
        active && summaryCandle
          ? computeCandleOrderFlowMetrics(summaryCandle, {
              tickStep: hudTickStep,
              imbalanceRatio: settings.imbalanceRatio,
              imbalanceMinVolume: settings.imbalanceMinVolume,
              imbalanceMinDiff: settings.imbalanceMinDiff,
              imbalanceMode: settings.imbalanceMode,
              imbalanceIgnoreZeroEdge: settings.imbalanceIgnoreZeroEdge,
              highlightStackedImbalance: settings.highlightStackedImbalance,
              stackedImbalanceMinLevels: settings.stackedImbalanceMinLevels,
            })
          : null,
      [
        active,
        summaryCandle,
        hudTickStep,
        settings.imbalanceRatio,
        settings.imbalanceMinVolume,
        settings.imbalanceMinDiff,
        settings.imbalanceMode,
        settings.imbalanceIgnoreZeroEdge,
        settings.highlightStackedImbalance,
        settings.stackedImbalanceMinLevels,
      ],
    );

    if (!active) return null;

    const manualStepDisplay =
      settings.manualBlockSize && settings.manualBlockSize > 0
        ? settings.manualBlockSize
        : resolvedStepForUi;

    const barSpacingNow = controllerRef.current?.getBarSpacing() ?? 8;
    const detailStatusLabel = settings.dataMode === 'executed-trades-only'
      ? summaryCandle
        ? 'EXECUTED TRADES ONLY'
        : 'NO EXECUTED TRADE PRINTS'
      : innerCandle
      ? availabilityState.kind === 'UNAVAILABLE_EMPTY'
        ? loading
          ? 'LOADING 1m...'
          : 'ESTIMATED · NO 1m'
        : summaryCandle?.completenessStatus === 'BACKFILL_UNAVAILABLE'
          ? 'ESTIMATED · BACKFILL_UNAVAILABLE'
          : summaryCandle?.completenessStatus === 'GAP_DETECTED'
            ? 'ESTIMATED · GAP_DETECTED'
            : summaryCandle?.completenessStatus === 'PARTIALLY_LOADED'
              ? 'ESTIMATED · PARTIAL'
              : summaryCandle && !summaryCandle.isComplete
                ? 'ESTIMATED · PARTIAL'
                : 'ESTIMATED · 1m OHLCV'
      : summaryCandle?.isEstimated
        ? 'ESTIMATED · CANDLE DATA'
        : summaryCandle?.aggressorClassification === 'SWISS_ECN_QUOTE_RULE'
          ? 'QUOTE TICKS · QUOTE RULE'
        : availabilityState.kind === 'UNSUPPORTED_INSTRUMENT'
        ? 'FOREX · UNAVAILABLE'
        : availabilityState.kind === 'UNAVAILABLE_EMPTY'
          ? loading
            ? 'LOADING...'
            : 'LIVE WAIT (NO HIST)'
          : availabilityState.kind === 'PARTIAL_GAP'
            ? 'PARTIAL · GAP'
            : summaryCandle?.completenessStatus === 'DEGRADED_LOCAL_OVERFLOW'
              ? 'DEGRADED · OVERFLOW'
              : summaryCandle?.completenessStatus === 'DEGRADED_UNKNOWN_ATTRIBUTION'
                ? 'DEGRADED · UNKNOWN'
                : summaryCandle?.provenance === 'SWISS_ECN_TICKS' ||
                    summaryCandle?.provenance === 'HYBRID_SWISS_ECN_INTRABAR' ||
                    summaryCandle?.provenance === 'EXNESS_1S_INTRABAR_LIVE' ||
                    summaryCandle?.provenance === 'EXNESS_REAL_INTRABAR' ||
                    summaryCandle?.provenance === 'EXNESS_1S_INTRABAR'
                  ? resolveFootprintProvenanceBadge({
                      provenance: summaryCandle?.provenance,
                      symbol: selectedSymbol,
                    })
                  : 'FOOTPRINT LIVE';

    const hasNoticeWarning = Boolean(
      error ||
        (settings.dataMode === 'executed-trades-only' && !summaryCandle) ||
        availabilityState.kind === 'UNSUPPORTED_INSTRUMENT' ||
        availabilityState.kind === 'UNAVAILABLE_EMPTY' ||
        availabilityState.kind === 'PARTIAL_GAP',
    );

    const badgeColor =
      summaryCandle?.completenessStatus === 'DEGRADED_LOCAL_OVERFLOW' ||
      summaryCandle?.completenessStatus === 'DEGRADED_UNKNOWN_ATTRIBUTION'
        ? '#EF4444'
        : (settings.dataMode === 'executed-trades-only' && !summaryCandle) ||
            availabilityState.kind === 'UNSUPPORTED_INSTRUMENT' || availabilityState.kind === 'UNAVAILABLE_EMPTY'
          ? '#F59E0B'
          : availabilityState.kind === 'PARTIAL_GAP'
            ? '#F59E0B'
            : '#10B981';

    const stackBelowBuySell = Boolean(showBuySellButtons && isPaperBuySellWidgetOpen);
    const footprintTopOffset = stackBelowBuySell ? 80 : 36;
    const footprintLeftOffset = stackBelowBuySell ? 10 : showBuySellButtons ? 85 : 10;

    return (
      <>
        <canvas
          ref={canvasRef}
          data-testid="footprint-canvas-overlay"
          style={{
            position: 'absolute',
            left: `${Math.floor(plotBounds.left)}px`,
            top: `${Math.floor(plotBounds.top)}px`,
            width: plotBounds.width > 0 ? `${Math.floor(plotBounds.width)}px` : '100%',
            height: plotBounds.height > 0 ? `${Math.floor(plotBounds.height)}px` : '100%',
            zIndex: 4,
            pointerEvents: 'none',
          }}
        />

        {/* Compact Footprint Telemetry + Visual Controls Bar (Hidden from chart canvas per user request; double-click candle for Footprint settings) */}
        <div
          className="footprint-hud-toolbar"
          data-testid="footprint-toolbar"
          data-interactive-overlay="true"
          style={{
            position: 'absolute',
            top: footprintTopOffset,
            left: (plotBounds.left || 0) + footprintLeftOffset,
            zIndex: 12,
            display: 'none',
            alignItems: 'center',
            gap: 8,
            padding: '5px 10px',
            borderRadius: 8,
            background: 'var(--bg-glass)',
            backdropFilter: 'blur(12px)',
            WebkitBackdropFilter: 'blur(12px)',
            border: '1px solid var(--border-subtle)',
            fontSize: 11,
            fontFamily: 'var(--font-ui)',
            boxShadow: 'var(--shadow-hud)',
          }}
        >
          <span
            data-testid="footprint-availability-badge"
            title={innerCandle ? `Footprint (Intrabar) — ${detailStatusLabel}` : availabilityState.message}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              color: innerCandle ? (appTheme === 'light' ? '#0F172A' : '#E2E8F0') : badgeColor,
              fontWeight: 600,
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                backgroundColor: badgeColor,
              }}
            />
            {innerCandle ? `Footprint (Intrabar) · ${detailStatusLabel}` : detailStatusLabel}
          </span>

          {latestMetrics && !innerCandle && (
            <span
              data-testid="footprint-metrics-readout"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                color: appTheme === 'light' ? '#334155' : '#CBD5E1',
                borderLeft: appTheme === 'light' ? '1px solid #D1D4DC' : '1px solid rgba(255, 255, 255, 0.1)',
                paddingLeft: 8,
              }}
            >
              <span>
                B <strong style={{ color: '#F23645' }}>{formatFootprintVolume(latestMetrics.totalBidVolume)}</strong>
              </span>
              <span>
                A <strong style={{ color: '#089981' }}>{formatFootprintVolume(latestMetrics.totalAskVolume)}</strong>
              </span>
              {settings.showDelta && (
                <span data-testid="footprint-delta-value">
                  Δ{' '}
                  <strong style={{ color: latestMetrics.candleDelta >= 0 ? '#10B981' : '#F23645' }}>
                    {latestMetrics.candleDelta >= 0 ? '+' : ''}
                    {formatFootprintVolume(latestMetrics.candleDelta)}
                  </strong>
                </span>
              )}
              <span data-testid="footprint-total-volume-value">
                V <strong>{formatFootprintVolume(latestMetrics.totalVolume)}</strong>
              </span>
              {settings.highlightPoc &&
                typeof latestMetrics.pocPriceLevel === 'number' &&
                Number.isFinite(latestMetrics.pocPriceLevel) && (
                <span data-testid="footprint-poc-value" style={{ color: settings.pocColor ?? '#FACC15' }}>
                  POC{' '}
                  {latestMetrics.pocPriceLevel.toFixed(
                    Math.max(
                      instrument?.pricePrecision ?? 2,
                      latestMetrics.pocPriceLevel < 1
                        ? latestMetrics.pocPriceLevel < 0.0001
                          ? 7
                          : latestMetrics.pocPriceLevel < 0.01
                            ? 6
                            : 4
                        : 2,
                    ),
                  )}
                </span>
              )}
              {settings.showUnclassifiedBadge && latestMetrics.hasUnclassified && (
                <span
                  data-testid="footprint-unclassified-badge"
                  title="Exchange maker flag missing on some trades; never labeled as Bid or Ask"
                  style={{ color: '#94A3B8' }}
                >
                  Uncl {formatFootprintVolume(latestMetrics.totalUnclassifiedVolume)}
                </span>
              )}
            </span>
          )}

          {barSpacingNow <
            (innerCandle ||
            (settings.styleMode ?? 'bid-ask') === 'bid-ask' ||
            settings.styleMode === 'bid-ask-profile' ||
            settings.styleMode === 'volume-delta'
              ? 50
              : 28) && availabilityState.hasData && (
            <button
              type="button"
              data-testid="footprint-zoom-cells-btn"
              title="Zoom in bar width to display crisp Footprint numbers"
              onClick={() => {
                controllerRef.current?.zoomToBarSpacing(56);
                scheduleDraw();
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '2px 6px',
                borderRadius: 4,
                border: '1px solid #2962FF',
                background: 'rgba(41, 98, 255, 0.16)',
                color: '#60A5FA',
                cursor: 'pointer',
                fontSize: 10,
                fontWeight: 600,
              }}
            >
              <ZoomIn size={11} />
              Cells
            </button>
          )}

          <button
            ref={infoBtnRef}
            type="button"
            data-testid="footprint-info-btn"
            aria-label="Footprint Info"
            title="Footprint Status & Details"
            onClick={() => {
              setControlsOpen(false);
              setInfoOpen((v) => !v);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 24,
              height: 22,
              padding: 0,
              borderRadius: 4,
              border: hasNoticeWarning ? '1px solid rgba(245, 158, 11, 0.55)' : '1px solid #343C4E',
              background: infoOpen ? '#2962FF' : 'transparent',
              color: infoOpen
                ? '#FFFFFF'
                : hasNoticeWarning
                  ? '#F59E0B'
                  : appTheme === 'light'
                    ? '#1E293B'
                    : '#E2E8F0',
              cursor: 'pointer',
            }}
          >
            <Info size={13} />
          </button>

          <button
            ref={controlsBtnRef}
            type="button"
            data-testid="footprint-controls-btn"
            aria-label="Footprint Visual Controls"
            title="Footprint Visual Controls"
            onClick={() => {
              setInfoOpen(false);
              setControlsOpen((v) => !v);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 24,
              height: 22,
              padding: 0,
              borderRadius: 4,
              border: '1px solid #343C4E',
              background: controlsOpen ? '#2962FF' : 'transparent',
              color: controlsOpen ? '#FFFFFF' : appTheme === 'light' ? '#1E293B' : '#E2E8F0',
              cursor: 'pointer',
            }}
          >
            <Settings size={13} />
          </button>

          <button
            type="button"
            data-testid="footprint-close-btn"
            title="Exit Footprint View"
            onClick={onToggleFootprintOff}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 18,
              height: 18,
              borderRadius: 4,
              border: 'none',
              background: 'transparent',
              color: '#94A3B8',
              cursor: 'pointer',
            }}
          >
            <X size={12} />
          </button>
        </div>

        {/* Footprint Status & Details Info Popover */}
        {infoOpen && (
          <div
            ref={infoPopoverRef}
            data-testid="footprint-info-popover"
            data-interactive-overlay="true"
            style={{
              position: 'absolute',
              top: 68,
              left: (plotBounds.left || 0) + footprintLeftOffset,
              zIndex: 14,
              width: 'min(340px, calc(100vw - 32px))',
              padding: '12px 14px',
              borderRadius: 8,
              background: appTheme === 'light' ? '#FFFFFF' : '#1E222D',
              border: appTheme === 'light' ? '1px solid #CBD5E1' : '1px solid #2A2E39',
              color: appTheme === 'light' ? '#0F172A' : '#E2E8F0',
              boxShadow: '0 12px 32px rgba(0, 0, 0, 0.45)',
              fontSize: 12,
              lineHeight: 1.45,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingBottom: 6,
                borderBottom: appTheme === 'light' ? '1px solid #E2E8F0' : '1px solid #334155',
              }}
            >
              <strong style={{ fontSize: 13 }}>
                {innerCandle ? 'Footprint (Intrabar) Info' : 'Footprint Info'}
              </strong>
              <span
                data-testid="footprint-info-status-tag"
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '2px 6px',
                  borderRadius: 4,
                  color: badgeColor,
                  background: `${badgeColor}1F`,
                  border: `1px solid ${badgeColor}55`,
                }}
              >
                {detailStatusLabel}
              </span>
            </div>

            <div style={{ fontSize: 11.5, opacity: 0.9 }}>
              <div>
                <strong>Instrument:</strong> {selectedSymbol} ({timeframe})
              </div>
              {innerCandle && (
                <div style={{ marginTop: 3, opacity: 0.85 }}>
                  Builds candle price-level Bid/Ask clusters using lower-timeframe 1m OHLCV data.
                </div>
              )}
              {(error || availabilityState.message) && (
                <div
                  data-testid="footprint-info-detail-message"
                  style={{
                    marginTop: 6,
                    padding: '6px 8px',
                    borderRadius: 5,
                    background: hasNoticeWarning
                      ? 'rgba(245, 158, 11, 0.12)'
                      : appTheme === 'light'
                        ? '#F8FAFC'
                        : 'rgba(255,255,255,0.04)',
                    border: hasNoticeWarning
                      ? '1px solid rgba(245, 158, 11, 0.4)'
                      : '1px solid rgba(148, 163, 184, 0.2)',
                    color: hasNoticeWarning ? (appTheme === 'light' ? '#92400E' : '#FCD34D') : 'inherit',
                  }}
                >
                  {error || availabilityState.message}
                </div>
              )}
            </div>

            {latestMetrics && (
              <div
                data-testid="footprint-info-metrics"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                  gap: '4px 10px',
                  paddingTop: 6,
                  borderTop: appTheme === 'light' ? '1px solid #E2E8F0' : '1px solid #334155',
                  fontSize: 11,
                }}
              >
                <span>
                  Bid: <strong style={{ color: '#F23645' }}>{formatFootprintVolume(latestMetrics.totalBidVolume)}</strong>
                </span>
                <span>
                  Ask: <strong style={{ color: '#089981' }}>{formatFootprintVolume(latestMetrics.totalAskVolume)}</strong>
                </span>
                <span>
                  Delta:{' '}
                  <strong style={{ color: latestMetrics.candleDelta >= 0 ? '#10B981' : '#F23645' }}>
                    {latestMetrics.candleDelta >= 0 ? '+' : ''}
                    {formatFootprintVolume(latestMetrics.candleDelta)}
                  </strong>
                </span>
                <span>
                  Volume: <strong>{formatFootprintVolume(latestMetrics.totalVolume)}</strong>
                </span>
                {latestMetrics.pocPriceLevel !== null && (
                  <span>
                    POC: <strong style={{ color: settings.pocColor ?? '#FACC15' }}>{latestMetrics.pocPriceLevel}</strong>
                  </span>
                )}
                {summaryCandle?.expectedInnerCount ? (
                  <span>
                    1m Coverage:{' '}
                    <strong>
                      {summaryCandle.observedInnerCount ?? 0}/{summaryCandle.expectedInnerCount}
                    </strong>
                  </span>
                ) : (
                  <span>
                    Tick Step: <strong>{hudTickStep}</strong>
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Allrounder-Engine Style Footprint Settings Modal */}
        {controlsOpen && (() => {
          const isLightTheme = appTheme === 'light';
          const modalBg = isLightTheme ? 'rgba(255, 255, 255, 0.97)' : 'rgba(24, 28, 39, 0.97)';
          const headerBg = isLightTheme ? '#F8FAFC' : '#171B26';
          const cardBg = isLightTheme ? '#F8FAFC' : '#131722';
          const cardBorder = isLightTheme ? '1px solid #E2E8F0' : '1px solid #2A2E39';
          const mutedText = isLightTheme ? '#64748B' : '#787B86';
          const bodyText = isLightTheme ? '#0F172A' : '#E2E8F0';
          const inputBg = isLightTheme ? '#FFFFFF' : '#1E222D';
          const inputBorder = isLightTheme ? '1px solid #CBD5E1' : '1px solid #363A45';
          const activeMode = settings.styleMode ?? 'bid-ask';

          const renderToggle = (
            checked: boolean,
            onToggle: (next: boolean) => void,
            testId: string,
            accent = '#2962FF',
          ) => (
            <span
              style={{
                position: 'relative',
                display: 'inline-flex',
                alignItems: 'center',
                width: 36,
                height: 20,
                borderRadius: 999,
                background: checked ? accent : isLightTheme ? '#CBD5E1' : '#131722',
                border: checked ? `1px solid ${accent}` : isLightTheme ? '1px solid #94A3B8' : '1px solid #363A45',
                transition: 'background-color 140ms ease, border-color 140ms ease',
                flexShrink: 0,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                data-testid={testId}
                checked={checked}
                onChange={(e) => onToggle(e.target.checked)}
                style={{
                  position: 'absolute',
                  inset: 0,
                  margin: 0,
                  opacity: 0,
                  cursor: 'pointer',
                  zIndex: 2,
                }}
              />
              <span
                style={{
                  width: 14,
                  height: 14,
                  borderRadius: '50%',
                  background: '#FFFFFF',
                  boxShadow: '0 1px 3px rgba(0, 0, 0, 0.35)',
                  transform: checked ? 'translateX(18px)' : 'translateX(2px)',
                  transition: 'transform 140ms ease',
                  pointerEvents: 'none',
                }}
              />
            </span>
          );

          const colorSwatchStyle: React.CSSProperties = {
            width: 20,
            height: 18,
            padding: 0,
            border: inputBorder,
            borderRadius: 4,
            background: 'transparent',
            cursor: 'pointer',
          };

          const sectionTitleStyle: React.CSSProperties = {
            fontSize: 10,
            fontWeight: 700,
            color: mutedText,
            textTransform: 'uppercase',
            letterSpacing: '0.07em',
          };

          const cardStyle: React.CSSProperties = {
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            padding: '12px 13px',
            borderRadius: 8,
            background: cardBg,
            border: cardBorder,
          };

          const rowStyle: React.CSSProperties = {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            fontSize: 12,
            color: bodyText,
          };

          return (
            <div
              ref={popoverRef}
              className="footprint-controls-popover"
              data-testid="footprint-controls-popover"
              data-interactive-overlay="true"
              onWheel={(e) => {
                e.stopPropagation();
              }}
              style={{
                position: 'absolute',
                top: popoverPos
                  ? Math.max(12, Math.min(popoverPos.y, typeof window !== 'undefined' ? Math.max(12, window.innerHeight - 600) : popoverPos.y))
                  : stackBelowBuySell
                    ? 104
                    : 68,
                left: popoverPos
                  ? Math.max(12, Math.min(popoverPos.x, typeof window !== 'undefined' ? Math.max(12, window.innerWidth - 395) : popoverPos.x))
                  : Math.max(16, Math.round((plotBounds.width > 440 ? plotBounds.width / 2 - 190 : 16) + (plotBounds.left || 0))),
                zIndex: 35,
                width: 'min(380px, calc(100vw - 24px))',
                maxHeight: 'min(560px, calc(100vh - 84px))',
                borderRadius: 12,
                background: modalBg,
                backdropFilter: 'blur(14px)',
                WebkitBackdropFilter: 'blur(14px)',
                border: isLightTheme ? '1px solid #CBD5E1' : '1px solid #363A45',
                color: bodyText,
                boxShadow: isLightTheme
                  ? '0 20px 48px rgba(15, 23, 42, 0.18)'
                  : '0 24px 60px rgba(0, 0, 0, 0.65)',
                fontSize: 12,
                fontFamily: 'var(--font-ui)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              }}
            >
              {/* Draggable Allrounder Header */}
              <div
                data-testid="footprint-controls-header"
                onMouseDown={handleHeaderMouseDown}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  cursor: isDragging ? 'grabbing' : 'grab',
                  userSelect: 'none',
                  padding: '12px 15px',
                  background: headerBg,
                  borderBottom: cardBorder,
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <GripHorizontal size={14} color={mutedText} />
                  <span
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 6,
                      background: 'rgba(41, 98, 255, 0.15)',
                      border: '1px solid rgba(41, 98, 255, 0.4)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <BarChart3 size={13} color="#5B8CFF" />
                  </span>
                  <strong style={{ fontSize: 13.5, fontWeight: 600, color: isLightTheme ? '#0F172A' : '#FFFFFF' }}>
                    Footprint Settings
                  </strong>
                </div>
                <button
                  type="button"
                  data-testid="footprint-controls-close-popover-btn"
                  onClick={() => setControlsOpen(false)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    borderRadius: 6,
                    color: mutedText,
                    cursor: 'pointer',
                    width: 26,
                    height: 26,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <X size={15} />
                </button>
              </div>

              {/* 2-Tab Allrounder Segmented Switcher */}
              <div style={{ padding: '12px 14px 4px', flexShrink: 0 }}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 4,
                    padding: 4,
                    borderRadius: 8,
                    background: cardBg,
                    border: cardBorder,
                  }}
                >
                  {(
                    [
                      { id: 'general', label: 'Display & Step' },
                      { id: 'orderflow', label: 'Orderflow & Zones' },
                    ] as const
                  ).map((t) => {
                    const isTab = popoverTab === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        data-testid={`footprint-tab-${t.id}`}
                        onClick={() => setPopoverTab(t.id)}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 6,
                          border: 'none',
                          background: isTab ? '#2962FF' : 'transparent',
                          color: isTab ? '#FFFFFF' : mutedText,
                          fontSize: 11.5,
                          fontWeight: 600,
                          cursor: 'pointer',
                          transition: 'background-color 140ms ease, color 140ms ease',
                        }}
                      >
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Scrollable Tab Body (Both tab panels remain mounted for direct test access) */}
              <div
                style={{
                  overflowY: 'auto',
                  overscrollBehavior: 'contain',
                  padding: '10px 14px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  flex: 1,
                }}
              >
                {/* TAB 1: DISPLAY & STEP (Super-Clean Institutional Core) */}
                <div
                  style={{
                    display: popoverTab === 'general' ? 'flex' : 'none',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  {/* Display, Preset & Footprint Mode Card (Compact Dropdowns) */}
                  <div style={cardStyle} data-testid="footprint-pro-templates-card">
                    <div style={sectionTitleStyle}>Display &amp; Mode</div>

                    <label style={rowStyle}>
                      <span>Quick Preset</span>
                      <select
                        data-testid="footprint-preset-select"
                        disabled={Boolean(innerCandle)}
                        title={innerCandle ? 'Presets apply to full Footprint mode' : 'Apply a Quick Footprint Preset'}
                        value={(() => {
                          const matched = FOOTPRINT_PRO_TEMPLATES.find((tpl) =>
                            Object.entries(tpl.patch).every(([k, v]) => {
                              const cur = (settings as unknown as Record<string, unknown>)[k];
                              return cur === v;
                            }),
                          );
                          return matched ? matched.id : 'custom';
                        })()}
                        onChange={(e) => {
                          const tpl = FOOTPRINT_PRO_TEMPLATES.find((t) => t.id === e.target.value);
                          if (tpl) onUpdateSettings(tpl.patch);
                        }}
                        style={{
                          width: 158,
                          background: inputBg,
                          color: bodyText,
                          border: inputBorder,
                          borderRadius: 6,
                          padding: '5px 8px',
                          fontSize: 11.5,
                          fontWeight: 500,
                          outline: 'none',
                          cursor: innerCandle ? 'not-allowed' : 'pointer',
                          opacity: innerCandle ? 0.5 : 1,
                        }}
                      >
                        <option value="custom">Custom</option>
                        {FOOTPRINT_PRO_TEMPLATES.map((tpl) => (
                          <option key={tpl.id} value={tpl.id}>
                            {tpl.name}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label style={rowStyle}>
                      <span>Footprint Mode</span>
                      <select
                        data-testid="footprint-style-mode-select"
                        disabled={Boolean(innerCandle)}
                        title={innerCandle ? 'Inner-candle overlay uses centered Bid × Ask' : 'Select Footprint Display Mode'}
                        value={innerCandle ? 'bid-ask' : activeMode}
                        onChange={(e) => onUpdateSettings({ styleMode: e.target.value as FootprintStyleMode })}
                        style={{
                          width: 158,
                          background: inputBg,
                          color: bodyText,
                          border: inputBorder,
                          borderRadius: 6,
                          padding: '5px 8px',
                          fontSize: 11.5,
                          fontWeight: 500,
                          outline: 'none',
                          cursor: innerCandle ? 'not-allowed' : 'pointer',
                          opacity: innerCandle ? 0.5 : 1,
                        }}
                      >
                        <option value="bid-ask">Bid × Ask</option>
                        <option value="profile-bid-ask">Profile | B×A</option>
                        <option value="volume-delta">Volume | Δ</option>
                        <option value="delta">Delta</option>
                      </select>
                    </label>

                    <div style={rowStyle}>
                      <span style={{ fontWeight: 600, fontSize: 12 }}>Heatmap Scaling</span>
                      <div style={{ display: 'inline-flex', gap: 4, padding: 3, borderRadius: 6, background: inputBg, border: inputBorder }}>
                        {(
                          [
                            { id: 'per-bar', label: 'Per Bar', testId: 'footprint-scale-perbar-btn' },
                            { id: 'visible-viewport', label: 'Visible Chart', testId: 'footprint-scale-viewport-btn' },
                          ] as const
                        ).map((opt) => {
                          const isActive = (settings.scalingMode ?? 'per-bar') === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              data-testid={opt.testId}
                              onClick={() => onUpdateSettings({ scalingMode: opt.id })}
                              style={{
                                padding: '3px 8px',
                                borderRadius: 5,
                                border: 'none',
                                background: isActive ? '#2962FF' : 'transparent',
                                color: isActive ? '#FFFFFF' : mutedText,
                                fontSize: 11,
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Block Size Card (Auto + Manual) */}
                  <div style={cardStyle}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={sectionTitleStyle}>Block Size ({selectedSymbol})</span>
                      <span style={{ fontSize: 11, fontWeight: 600, color: '#5B8CFF', fontVariantNumeric: 'tabular-nums' }}>
                        Step: {resolvedStepForUi}
                      </span>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(2, 1fr)',
                        gap: 4,
                        padding: 3,
                        borderRadius: 7,
                        background: inputBg,
                        border: cardBorder,
                      }}
                    >
                      {(
                        [
                          { id: 'auto', label: 'Auto', testId: 'footprint-blocksize-auto-btn' },
                          { id: 'manual', label: 'Manual', testId: 'footprint-blocksize-manual-btn' },
                        ] as const
                      ).map((opt) => {
                        const isActive = blockSizeMode === opt.id || (opt.id === 'auto' && blockSizeMode === 'atr');
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-testid={opt.testId}
                            onClick={() => {
                              if (opt.id === 'manual' && (!settings.manualBlockSize || settings.manualBlockSize <= 0)) {
                                onUpdateSettings({ blockSizeMode: 'manual', manualBlockSize: resolvedStepForUi });
                              } else {
                                onUpdateSettings({ blockSizeMode: opt.id });
                              }
                            }}
                            style={{
                              padding: '5px 6px',
                              borderRadius: 5,
                              border: 'none',
                              background: isActive ? '#2962FF' : 'transparent',
                              color: isActive ? '#FFFFFF' : mutedText,
                              fontSize: 11.5,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    {blockSizeMode !== 'manual' ? (
                      <label style={rowStyle}>
                        <span>Tick Grouping</span>
                        <select
                          data-testid="footprint-select-tick-step"
                          value={String(settings.tickMultiplier)}
                          onChange={(e) => {
                            const v = e.target.value;
                            onUpdateSettings({
                              blockSizeMode: 'auto',
                              tickMultiplier: v === 'auto' ? 'auto' : (Number(v) as FootprintTickGroupingMode),
                            });
                          }}
                          style={{
                            width: 148,
                            background: inputBg,
                            color: bodyText,
                            border: inputBorder,
                            borderRadius: 6,
                            padding: '5px 8px',
                            fontSize: 11.5,
                            fontWeight: 500,
                            outline: 'none',
                          }}
                        >
                          {TICK_MULTIPLIER_OPTIONS.map((opt) => (
                            <option key={String(opt.value)} value={String(opt.value)}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <label style={rowStyle}>
                        <span>Manual Step</span>
                        <input
                          type="number"
                          data-testid="footprint-manual-block-size-input"
                          min={baseTickHud}
                          step={baseTickHud}
                          value={manualStepDisplay}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (Number.isFinite(val) && val > 0) {
                              onUpdateSettings({ blockSizeMode: 'manual', manualBlockSize: val });
                            }
                          }}
                          style={{
                            width: 110,
                            background: inputBg,
                            color: bodyText,
                            border: inputBorder,
                            borderRadius: 6,
                            padding: '5px 8px',
                            fontSize: 12,
                            fontVariantNumeric: 'tabular-nums',
                            textAlign: 'right',
                            outline: 'none',
                          }}
                        />
                      </label>
                    )}
                  </div>

                  {/* Summary Table & Appearance Card */}
                  <div style={cardStyle}>
                    <div style={sectionTitleStyle}>Summary Table &amp; Appearance</div>

                    <div style={rowStyle}>
                      <span style={{ flex: 1 }}>Cell Colors (Buy / Sell)</span>
                      <input
                        type="color"
                        data-testid="footprint-buy-color-input"
                        aria-label="Buy Cell Color"
                        title="Buy Cell Color"
                        value={settings.buyCellColor ?? '#089981'}
                        onChange={(e) => onUpdateSettings({ buyCellColor: e.target.value })}
                        style={colorSwatchStyle}
                      />
                      <input
                        type="color"
                        data-testid="footprint-sell-color-input"
                        aria-label="Sell Cell Color"
                        title="Sell Cell Color"
                        value={settings.sellCellColor ?? '#F23645'}
                        onChange={(e) => onUpdateSettings({ sellCellColor: e.target.value })}
                        style={colorSwatchStyle}
                      />
                      {renderToggle(settings.showCellColor !== false, (v) => onUpdateSettings({ showCellColor: v }), 'footprint-toggle-cell-color')}
                    </div>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Total Volume (Sell | Buy)</span>
                      {renderToggle(settings.showBarTotalVolume !== false, (v) => onUpdateSettings({ showBarTotalVolume: v }), 'footprint-toggle-bar-total-volume')}
                    </label>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Bar Delta (Δ)</span>
                      {renderToggle(settings.showDelta && settings.showBarDelta !== false, (v) => onUpdateSettings({ showDelta: v, showBarDelta: v }), 'footprint-toggle-delta')}
                    </label>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Cumulative Delta (Cum Δ)</span>
                      {renderToggle(settings.showBarCvd !== false, (v) => onUpdateSettings({ showBarCvd: v }), 'footprint-toggle-bar-cvd')}
                    </label>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Max / Min Delta</span>
                      {renderToggle(settings.showBarMaxMinDelta === true, (v) => onUpdateSettings({ showBarMaxMinDelta: v }), 'footprint-toggle-bar-maxmin-delta')}
                    </label>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Hover Inspector</span>
                      {renderToggle(
                        settings.showClusterHoverInspector !== false,
                        (v) => onUpdateSettings({ showClusterHoverInspector: v }),
                        'footprint-toggle-hover-inspector',
                      )}
                    </label>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, paddingTop: 4 }}>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: mutedText }}>
                          <span>Opacity</span>
                          <strong style={{ color: bodyText }}>{Math.round(settings.cellOpacity * 100)}%</strong>
                        </span>
                        <input
                          type="range"
                          data-testid="footprint-slider-opacity"
                          min={0.2}
                          max={1.0}
                          step={0.05}
                          value={settings.cellOpacity}
                          onChange={(e) => onUpdateSettings({ cellOpacity: Number(e.target.value) })}
                          style={{ accentColor: '#2962FF', cursor: 'pointer' }}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: mutedText }}>
                          <span>Font Size</span>
                          <strong style={{ color: bodyText }}>{settings.fontSize}px</strong>
                        </span>
                        <input
                          type="range"
                          data-testid="footprint-slider-font-size"
                          min={8}
                          max={14}
                          step={1}
                          value={settings.fontSize}
                          onChange={(e) => onUpdateSettings({ fontSize: Number(e.target.value), barStatsFontSize: Number(e.target.value) })}
                          style={{ accentColor: '#2962FF', cursor: 'pointer' }}
                        />
                      </label>
                    </div>
                  </div>
                </div>

                {/* TAB 2: ORDERFLOW & ZONES */}
                <div
                  style={{
                    display: popoverTab === 'orderflow' ? 'flex' : 'none',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  {/* Imbalance Engine Card */}
                  <div style={cardStyle}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={sectionTitleStyle}>Imbalance Engine (Diagonal)</span>
                      {renderToggle(settings.highlightImbalance, (v) => onUpdateSettings({ highlightImbalance: v }), 'footprint-toggle-imbalance')}
                    </div>

                    <label style={rowStyle}>
                      <span>Imbalance Ratio</span>
                      <select
                        data-testid="footprint-select-imbalance-ratio"
                        value={settings.imbalanceRatio}
                        onChange={(e) => onUpdateSettings({ imbalanceRatio: Number(e.target.value) })}
                        style={{
                          width: 118,
                          background: inputBg,
                          color: bodyText,
                          border: inputBorder,
                          borderRadius: 6,
                          padding: '5px 8px',
                          fontSize: 12,
                          fontWeight: 600,
                          outline: 'none',
                        }}
                      >
                        {IMBALANCE_RATIO_OPTIONS.map((r) => (
                          <option key={r} value={r}>
                            {r.toFixed(2)}x
                          </option>
                        ))}
                      </select>
                    </label>

                    <div style={rowStyle}>
                      <span style={{ color: mutedText }}>Min Volume Diff</span>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        data-testid="footprint-imbalance-mindiff-input"
                        value={settings.imbalanceMinDiff ?? 0}
                        onChange={(e) =>
                          onUpdateSettings({
                            imbalanceMinDiff: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                        style={{
                          width: 82,
                          padding: '4px 7px',
                          borderRadius: 5,
                          border: inputBorder,
                          background: inputBg,
                          color: bodyText,
                          fontSize: 11.5,
                          textAlign: 'right',
                        }}
                      />
                    </div>

                    <div style={rowStyle}>
                      <span style={{ color: mutedText }}>Colors (Sell / Buy)</span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: mutedText, cursor: 'pointer' }}>
                          <span>Sell</span>
                          <input
                            type="color"
                            data-testid="footprint-bid-imb-color-input"
                            title="Sell (Bid) Imbalance Color"
                            aria-label="Bid Imbalance Color"
                            value={settings.bidImbalanceColor ?? '#FF6B78'}
                            onChange={(e) => onUpdateSettings({ bidImbalanceColor: e.target.value })}
                            style={colorSwatchStyle}
                          />
                        </label>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: mutedText, cursor: 'pointer' }}>
                          <span>Buy</span>
                          <input
                            type="color"
                            data-testid="footprint-ask-imb-color-input"
                            title="Buy (Ask) Imbalance Color"
                            aria-label="Ask Imbalance Color"
                            value={settings.askImbalanceColor ?? '#22C55E'}
                            onChange={(e) => onUpdateSettings({ askImbalanceColor: e.target.value })}
                            style={colorSwatchStyle}
                          />
                        </label>
                      </div>
                    </div>
                  </div>

                  {/* Stacked Zones & Key Levels Card */}
                  <div data-testid="footprint-auction-signals-card" style={cardStyle}>
                    <div style={sectionTitleStyle}>Stacked Zones &amp; Key Levels</div>

                    <div style={rowStyle}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <span>Stacked Imbalances</span>
                        <div style={{ display: 'inline-flex', gap: 3 }}>
                          {[2, 3, 4, 5].map((count) => {
                            const isCurrent = (settings.stackedImbalanceMinLevels ?? 3) === count;
                            return (
                              <button
                                key={count}
                                type="button"
                                data-testid={`footprint-stacked-levels-${count}`}
                                onClick={() => onUpdateSettings({ stackedImbalanceMinLevels: count })}
                                style={{
                                  minWidth: 22,
                                  padding: '2px 5px',
                                  borderRadius: 4,
                                  border: isCurrent ? '1px solid #2962FF' : inputBorder,
                                  background: isCurrent ? '#2962FF' : inputBg,
                                  color: isCurrent ? '#FFFFFF' : mutedText,
                                  fontSize: 10.5,
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                {count}+
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      {renderToggle(
                        settings.highlightStackedImbalance ?? true,
                        (v) => onUpdateSettings({ highlightStackedImbalance: v }),
                        'footprint-toggle-stacked-imbalance',
                      )}
                    </div>

                    {(settings.highlightStackedImbalance ?? true) && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 7, paddingLeft: 10, borderLeft: cardBorder }}>
                        <label style={{ ...rowStyle, fontSize: 11.5, color: mutedText, cursor: 'pointer' }}>
                          <span>Extend S/R Zones</span>
                          {renderToggle(settings.extendStackedZones ?? true, (v) => onUpdateSettings({ extendStackedZones: v }), 'footprint-toggle-extend-stacked')}
                        </label>
                        <label style={{ ...rowStyle, fontSize: 11.5, color: mutedText, cursor: 'pointer' }}>
                          <span>Unmitigated Zones Only</span>
                          {renderToggle(settings.unmitigatedZonesOnly ?? false, (v) => onUpdateSettings({ unmitigatedZonesOnly: v }), 'footprint-toggle-unmitigated-only')}
                        </label>
                        <div style={{ ...rowStyle, fontSize: 11.5, color: mutedText }}>
                          <span>Zone Colors (Buy / Sell)</span>
                          <div style={{ display: 'inline-flex', gap: 6 }}>
                            <input
                              type="color"
                              data-testid="footprint-stacked-buy-color"
                              title="Stacked Buy Color"
                              value={settings.stackedBuyColor ?? '#089981'}
                              onChange={(e) => onUpdateSettings({ stackedBuyColor: e.target.value })}
                              style={colorSwatchStyle}
                            />
                            <input
                              type="color"
                              data-testid="footprint-stacked-sell-color"
                              title="Stacked Sell Color"
                              value={settings.stackedSellColor ?? '#F23645'}
                              onChange={(e) => onUpdateSettings({ stackedSellColor: e.target.value })}
                              style={colorSwatchStyle}
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    <div style={rowStyle}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <span>Highlight POC</span>
                        <input
                          type="color"
                          data-testid="footprint-poc-color-input"
                          title="POC Highlight Color"
                          aria-label="POC Highlight Color"
                          value={settings.pocColor ?? '#FACC15'}
                          onChange={(e) => onUpdateSettings({ pocColor: e.target.value })}
                          style={colorSwatchStyle}
                        />
                      </div>
                      {renderToggle(settings.highlightPoc, (v) => onUpdateSettings({ highlightPoc: v }), 'footprint-toggle-poc')}
                    </div>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Value Area (70% VA)</span>
                      {renderToggle(settings.showValueArea === true, (v) => onUpdateSettings({ showValueArea: v }), 'footprint-toggle-value-area')}
                    </label>
                  </div>
                </div>
              </div>

              {/* Sticky Allrounder Footer: Reset (Left) + Done (Right) */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 15px',
                  background: headerBg,
                  borderTop: cardBorder,
                  flexShrink: 0,
                }}
              >
                <button
                  type="button"
                  data-testid="footprint-controls-reset-btn"
                  onClick={onResetSettings}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    background: 'transparent',
                    border: 'none',
                    color: mutedText,
                    fontSize: 12,
                    fontWeight: 500,
                    cursor: 'pointer',
                    padding: '4px 6px',
                  }}
                >
                  <RotateCcw size={12} />
                  <span>Reset</span>
                </button>
                <button
                  type="button"
                  data-testid="footprint-controls-done-btn"
                  onClick={() => setControlsOpen(false)}
                  style={{
                    background: '#2962FF',
                    border: 'none',
                    color: '#FFFFFF',
                    borderRadius: 6,
                    fontSize: 12,
                    fontWeight: 600,
                    padding: '6px 18px',
                    cursor: 'pointer',
                  }}
                >
                  Done
                </button>
              </div>
            </div>
          );
        })()}

        {/* Zero-lag Live Footprint Cluster Hover Inspector */}
        {active && !innerCandle && settings.showClusterHoverInspector !== false && hoveredCell && (() => {
          const c = hoveredCell.cell;
          const isLight = appTheme === 'light';
          const deltaPct = c.totalVolume > 0 ? (c.delta / c.totalVolume) * 100 : 0;
          const prec = Math.max(instrument?.pricePrecision ?? 2, decimalsOfStep(lastEffectiveTickStepRef.current));
          const tipW = 192;
          const tipH = 92;
          const pLeft = plotBounds.left || 0;
          const pTop = plotBounds.top || 0;
          const pW = plotBounds.width || 600;
          const pH = plotBounds.height || 400;
          const leftPx =
            hoveredCell.x + 18 + tipW <= pW
              ? pLeft + hoveredCell.x + 16
              : Math.max(pLeft + 6, pLeft + hoveredCell.x - tipW - 14);
          const topPx = Math.max(
            pTop + 8,
            Math.min(pTop + pH - tipH - 8, pTop + hoveredCell.y - tipH * 0.5),
          );
          return (
            <div
              data-testid="footprint-cell-hover-inspector"
              style={{
                position: 'absolute',
                left: Math.round(leftPx),
                top: Math.round(topPx),
                width: tipW,
                pointerEvents: 'none',
                zIndex: 24,
                padding: '7px 9px',
                borderRadius: 7,
                background: isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(13, 18, 30, 0.92)',
                border: isLight ? '1px solid rgba(15, 23, 42, 0.14)' : '1px solid rgba(148, 163, 184, 0.24)',
                boxShadow: '0 8px 22px rgba(0, 0, 0, 0.35)',
                backdropFilter: 'blur(8px)',
                fontFamily: 'var(--font-ui)',
                fontVariantNumeric: 'tabular-nums',
                fontSize: 10.5,
                color: isLight ? '#0F172A' : '#E2E8F0',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <strong style={{ fontSize: 11 }}>{c.priceLevel.toFixed(prec)}</strong>
                <div style={{ display: 'inline-flex', gap: 3 }}>
                  {c.isPoc && (
                    <span style={{ padding: '0 4px', borderRadius: 3, fontSize: 9, fontWeight: 700, background: 'rgba(250, 204, 21, 0.2)', color: '#FACC15' }}>
                      POC
                    </span>
                  )}
                  {c.inValueArea && !c.isPoc && (
                    <span style={{ padding: '0 4px', borderRadius: 3, fontSize: 9, fontWeight: 700, background: 'rgba(56, 189, 248, 0.18)', color: '#38BDF8' }}>
                      VA
                    </span>
                  )}
                  {c.isWhale && (
                    <span style={{ padding: '0 4px', borderRadius: 3, fontSize: 9, fontWeight: 700, background: 'rgba(245, 158, 11, 0.22)', color: '#F59E0B' }}>
                      WHALE
                    </span>
                  )}
                  {c.isEstimated && (
                    <span
                      title="OHLC-estimated footprint (full exchange tick tape unavailable for this bar)"
                      style={{ padding: '0 4px', borderRadius: 3, fontSize: 9, fontWeight: 700, background: 'rgba(245, 158, 11, 0.16)', color: '#FBBF24' }}
                    >
                      EST
                    </span>
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#F23645' }}>Bid: <strong>{formatFootprintVolume(c.bidVolume)}</strong></span>
                <span style={{ color: '#089981' }}>Ask: <strong>{formatFootprintVolume(c.askVolume)}</strong></span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10 }}>
                <span>Vol: <strong>{formatFootprintVolume(c.totalVolume)}</strong></span>
                <span style={{ color: c.delta >= 0 ? '#089981' : '#F23645' }}>
                  Δ: <strong>{c.delta >= 0 ? '+' : ''}{formatFootprintVolume(c.delta)}</strong> ({deltaPct >= 0 ? '+' : ''}{deltaPct.toFixed(0)}%)
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, opacity: 0.78 }}>
                <span>Trades: {Math.max(0, Math.round(c.tradeCount))}</span>
                {c.imbalanceRatioLabel && (
                  <span style={{ color: c.isAskImb ? '#22C55E' : '#FF6B78', fontWeight: 700 }}>
                    {c.imbalanceRatioLabel}
                  </span>
                )}
              </div>
            </div>
          );
        })()}

      </>
    );
  },
);
