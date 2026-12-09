import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { BarChart3, GripHorizontal, Info, RotateCcw, Settings, X, ZoomIn } from 'lucide-react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { hexToRgba } from '../../chart-engine/chart-settings';
import { useAppStore } from '../../store/useAppStore';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
import { isSameTimeframe } from '../../utils/timeframe';
import {
  computeCandleOrderFlowMetrics,
  decimalsOfStep,
  evaluateMitigationAndNakedPocs,
  formatFootprintCellVolume,
  formatFootprintVolume,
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
  FootprintTickGroupingMode,
  Instrument,
  StackedImbalanceZone,
  Timeframe,
  UnfinishedBusinessLevel,
} from '../../types/market';

export interface FootprintCanvasHandle {
  setCandles: (candles: FootprintCandle[]) => void;
  applyLiveUpdate: (event: FootprintLiveUpdateEvent) => boolean;
  clear: () => void;
  requestDraw: () => void;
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

const IMBALANCE_RATIO_OPTIONS = [2.0, 2.5, 3.0, 4.0, 5.0] as const;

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

/**
 * Draw Absorption (`ABS`), Exhaustion (`EXH`), Single-Print (`LVN`), and Unfinished Business cell markers
 * uniformly across Total Volume, Delta, and Bid × Ask footprint modes.
 */
function drawCandleAuctionOverlays(params: {
  ctx: CanvasRenderingContext2D;
  mapPriceToY: (price: number) => number | null;
  metrics: FootprintCandleMetrics;
  effectiveTickStep: number;
  colLeft: number;
  colWidth: number;
  plotHeight: number;
  isLight: boolean;
  settings: FootprintDisplaySettings;
}): void {
  const { ctx, mapPriceToY, metrics, effectiveTickStep, colLeft, colWidth, plotHeight, isLight, settings } = params;
  const colRight = colLeft + colWidth;
  const showAbs = settings.showAbsorptionZones !== false;
  const showExh = settings.showExhaustionPrints !== false;
  const showLvn = settings.showSinglePrintNodes !== false;
  const showUb = settings.showUnfinishedBusiness !== false;
  const absColor = settings.absorptionColor ?? '#F97316';
  const exhColor = settings.exhaustionColor ?? '#06B6D4';
  const ubColor = settings.unfinishedBusinessColor ?? '#A855F7';

  for (const sig of metrics.auctionSignals) {
    if (sig.kind === 'ABSORPTION' && !showAbs) continue;
    if (sig.kind === 'EXHAUSTION' && !showExh) continue;
    if (sig.kind === 'SINGLE_PRINT' && !showLvn) continue;

    const yBottom = mapPriceToY(sig.priceLevel);
    const yTop = mapPriceToY(sig.priceLevel + effectiveTickStep);
    if (yBottom === null || yTop === null) continue;
    const rowTop = Math.min(yBottom, yTop);
    const rowBottom = Math.max(yBottom, yTop);
    if (rowBottom < 0 || rowTop > plotHeight) continue;

    const rowH = Math.max(3, rowBottom - rowTop);
    const midY = rowTop + rowH * 0.5;

    if (sig.kind === 'SINGLE_PRINT') {
      ctx.save();
      ctx.strokeStyle = isLight ? 'rgba(71, 85, 105, 0.55)' : 'rgba(148, 163, 184, 0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      strokeBox(ctx, colLeft + 1, rowTop + 0.5, colWidth - 2, Math.max(2, rowH - 1));
      ctx.setLineDash([]);
      if (colWidth >= 32 && rowH >= 8) {
        ctx.font = '700 8px ui-monospace, "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = isLight ? '#475569' : '#94A3B8';
        ctx.textAlign = 'left';
        ctx.fillText('LVN', colLeft + 3, midY);
      }
      ctx.restore();
      continue;
    }

    const accent = sig.kind === 'ABSORPTION' ? absColor : exhColor;
    ctx.save();
    ctx.fillStyle = hexToRgba(accent, 0.24);
    ctx.fillRect(colLeft + 0.5, rowTop + 0.5, colWidth - 1, Math.max(2, rowH - 1));
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.8;
    strokeBox(ctx, colLeft + 0.5, rowTop + 0.5, colWidth - 1, Math.max(2, rowH - 1));

    if (colWidth >= 24 && typeof ctx.fillText === 'function') {
      const tag = sig.label;
      const pillW = 24;
      const pillH = 11;
      const pillX = Math.max(colLeft + 1, colRight - pillW - 1);
      const pillY = midY - pillH * 0.5;
      ctx.fillStyle = isLight ? 'rgba(255,255,255,0.92)' : 'rgba(15,23,42,0.92)';
      ctx.fillRect(pillX, pillY, pillW, pillH);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1;
      strokeBox(ctx, pillX, pillY, pillW, pillH);
      ctx.font = '700 7.5px ui-monospace, "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = accent;
      ctx.textAlign = 'center';
      ctx.fillText(tag, pillX + pillW * 0.5, midY);
    }
    ctx.restore();
  }

  if (showUb && metrics.unfinishedLevels.length > 0) {
    for (const ub of metrics.unfinishedLevels) {
      const yBottom = mapPriceToY(ub.price);
      const yTop = mapPriceToY(ub.price + effectiveTickStep);
      if (yBottom === null || yTop === null) continue;
      const rowTop = Math.min(yBottom, yTop);
      const rowBottom = Math.max(yBottom, yTop);
      if (rowBottom < 0 || rowTop > plotHeight) continue;
      const rowH = Math.max(3, rowBottom - rowTop);

      ctx.save();
      ctx.strokeStyle = ubColor;
      ctx.lineWidth = 1.6;
      // Crisp left/right bracket marking unfinished extreme
      ctx.beginPath();
      ctx.moveTo(colLeft + 5, rowTop + 0.5);
      ctx.lineTo(colLeft + 1, rowTop + 0.5);
      ctx.lineTo(colLeft + 1, rowTop + rowH - 0.5);
      ctx.lineTo(colLeft + 5, rowTop + rowH - 0.5);
      ctx.moveTo(colRight - 5, rowTop + 0.5);
      ctx.lineTo(colRight - 1, rowTop + 0.5);
      ctx.lineTo(colRight - 1, rowTop + rowH - 0.5);
      ctx.lineTo(colRight - 5, rowTop + rowH - 0.5);
      ctx.stroke();
      ctx.restore();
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
      replayCutoffMs: number | null;
      sortedAllFp: FootprintCandle[];
      map: Map<number, { cumDelta: number; deltaChange: number; delta: number; totalVolume: number }>;
    } | null>(null);
    const mitigationCacheRef = useRef<{
      cacheKey: string;
      zones: StackedImbalanceZone[];
      nakedPocs: import('../../types/market').NakedPocLine[];
      unfinishedLevels: UnfinishedBusinessLevel[];
    } | null>(null);
    const metricsCacheRef = useRef<
      Map<number, { updatedAtMs: number; key: string; metrics: FootprintCandleMetrics }>
    >(new Map());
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
    const [atrMultDraft, setAtrMultDraft] = useState(String(settings.atrMultiplier ?? 1));
    const [atrPeriodDraft, setAtrPeriodDraft] = useState(String(settings.atrPeriod ?? 14));
    const isPaperBuySellWidgetOpen = useAppStore((s) => s.isPaperBuySellWidgetOpen);
    const chartSettings = useAppStore((s) => s.chartSettings);
    const showBuySellButtons = chartSettings.tradingShowBuySellButtons ?? true;

    useEffect(() => {
      setAtrMultDraft(String(settings.atrMultiplier ?? 1));
    }, [settings.atrMultiplier]);

    useEffect(() => {
      setAtrPeriodDraft(String(settings.atrPeriod ?? 14));
    }, [settings.atrPeriod]);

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
      lastOpenMs: number;
      ohlcByOpenMs: Map<number, CanonicalCandle>;
      ohlcBySec: Map<number, CanonicalCandle>;
    } | null>(null);

    const drawCanvas = useCallback(() => {
      rafIdRef.current = 0;
      const canvas = canvasRef.current;
      const ctrl = controllerRef.current;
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

      ctx.save();
      if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
        ctx.beginPath();
        ctx.rect(0, 0, Math.max(0, w - 1), Math.max(0, h - 1));
        ctx.clip();
      }
      try {

      const barSpacing = ctrl.getBarSpacing();
      const colWidth = Math.max(4, Math.min(180, barSpacing * 0.92));
      const validCandles: readonly CanonicalCandle[] = ctrl.getValidCandles();
      const lastOpenMs =
        validCandles.length > 0 ? validCandles[validCandles.length - 1].openTimeMs : -1;
      const cachedOhlc = ohlcCacheRef.current;
      let ohlcByOpenMs: Map<number, CanonicalCandle>;
      let ohlcBySec: Map<number, CanonicalCandle>;
      if (
        cachedOhlc &&
        cachedOhlc.candlesRef === validCandles &&
        cachedOhlc.length === validCandles.length &&
        cachedOhlc.lastOpenMs === lastOpenMs
      ) {
        ohlcByOpenMs = cachedOhlc.ohlcByOpenMs;
        ohlcBySec = cachedOhlc.ohlcBySec;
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
          lastOpenMs,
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

      const candlePalette: CandleVisualPalette = {
        bullColor: chartSettings.bullishColor || '#089981',
        bearColor: chartSettings.bearishColor || '#F23645',
        bullWickColor: chartSettings.bullishWickColor || chartSettings.bullishColor || '#089981',
        bearWickColor: chartSettings.bearishWickColor || chartSettings.bearishColor || '#F23645',
        bullBorderColor: chartSettings.bullishBorderColor || chartSettings.bullishColor || '#089981',
        bearBorderColor: chartSettings.bearishBorderColor || chartSettings.bearishColor || '#F23645',
        showBody: chartSettings.candleBodyVisible ?? true,
        showBorder: chartSettings.candleBorderVisible ?? true,
        showWick: chartSettings.candleWickVisible ?? true,
      };

      const fpMap = candleMapRef.current;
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
      // Fast O(visibleBars) slice when LightweightCharts visible logical range is available.
      const visibleEntries: Array<{ fp: FootprintCandle; centerX: number }> = [];
      let samplePrice: number | null =
        validCandles.length > 0 ? validCandles[validCandles.length - 1].close : null;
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

      // ALWAYS draw clean candlesticks for any visible candle that does not have footprint cluster data
      for (let idx = visStartIdx; idx <= visEndIdx; idx++) {
        const c = validCandles[idx];
        const timeSec = Math.floor(c.openTimeMs / 1000);
        if (renderedFpSecs.has(timeSec)) continue;
        const cx = ctrl.timeToCoordinate(timeSec);
        if (cx === null || cx + colWidth * 0.5 < 0 || cx - colWidth * 0.5 > w) {
          continue;
        }
        const candleW = Math.max(3, Math.min(24, colWidth * 0.72));
        const candleLeft = cx - candleW * 0.5;
        drawCandleOhlcSpine(ctx, mapPriceToY, c, candleLeft, candleW, dpr, candlePalette);
      }

      if (visibleEntries.length === 0) {
        return;
      }
      visibleEntries.sort((a, b) => a.fp.candleOpenMs - b.fp.candleOpenMs);
      if (samplePrice === null && visibleEntries[0].fp.levels.length > 0) {
        samplePrice = visibleEntries[0].fp.levels[0].priceLevel;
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
        cachedStats.mapSize === fpMap.size
      ) {
        sortedAllFp = cachedStats.sortedAllFp;
        barStatsMap = cachedStats.map;
      } else {
        sortedAllFp = Array.from(fpMap.values())
          .filter((fp) => replayCutoffMs === null || fp.candleOpenMs <= replayCutoffMs)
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
      const styleMode = settings.styleMode ?? 'volume';
      const isRightSideProfile =
        !innerCandle && (styleMode === 'volume' || styleMode === 'delta');
      const pocColor = settings.pocColor ?? '#FACC15';
      const bidImbColor = settings.bidImbalanceColor ?? '#FF6B78';
      const askImbColor = settings.askImbalanceColor ?? '#2DD4BF';
      const showCellColor = settings.showCellColor !== false;
      const buyCellColor = settings.buyCellColor ?? '#089981';
      const sellCellColor = settings.sellCellColor ?? '#F23645';
      const showNumericLabels =
        settings.showBidAskCells && colWidth >= (isRightSideProfile ? 24 : 46);
      const showFooterDelta = settings.showDelta && colWidth >= 26;
      const metricsKeyBase = `${effectiveTickStep}:${settings.imbalanceRatio}:${settings.imbalanceMinVolume}:${settings.highlightStackedImbalance}:${settings.stackedImbalanceMinLevels}`;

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

      const lastValidBar = validCandles.length > 0 ? validCandles[validCandles.length - 1] : null;
      const mitigationCacheKey = `${candlesRevisionRef.current}|${fpMap.size}|${validCandles.length}|${lastValidBar ? `${lastValidBar.openTimeMs}:${lastValidBar.high}:${lastValidBar.low}` : '0'}|${replayCutoffMs ?? 'n'}|${metricsKeyBase}`;

      let evaluatedZones: StackedImbalanceZone[];
      let evaluatedNakedPocs: import('../../types/market').NakedPocLine[];
      let evaluatedUnfinished: UnfinishedBusinessLevel[];

      if (mitigationCacheRef.current && mitigationCacheRef.current.cacheKey === mitigationCacheKey) {
        evaluatedZones = mitigationCacheRef.current.zones;
        evaluatedNakedPocs = mitigationCacheRef.current.nakedPocs;
        evaluatedUnfinished = mitigationCacheRef.current.unfinishedLevels;
      } else {
        // Pre-evaluate Stacked Imbalance mitigation, Naked POCs (nPOCs), and Unfinished Business across loaded bars
        const allStackedZones: StackedImbalanceZone[] = [];
        const allPocs: Array<{ candleOpenMs: number; price: number; volume: number }> = [];
        const allUnfinished: UnfinishedBusinessLevel[] = [];

        for (const fp of sortedAllFp) {
          const barOhlc =
            ohlcByOpenMs.get(fp.candleOpenMs) ?? ohlcBySec.get(Math.floor(fp.candleOpenMs / 1000));
          const m = getBarMetrics(fp, barOhlc ? barOhlc.close < barOhlc.open : undefined);

          if (m.stackedImbalanceZones && m.stackedImbalanceZones.length > 0) {
            allStackedZones.push(...m.stackedImbalanceZones);
          }
          if (m.unfinishedLevels && m.unfinishedLevels.length > 0) {
            allUnfinished.push(...m.unfinishedLevels);
          }
          if (m.pocPriceLevel !== null) {
            const pocLvl = m.levels.find((l) => l.priceLevel === m.pocPriceLevel);
            allPocs.push({
              candleOpenMs: fp.candleOpenMs,
              price: m.pocPriceLevel,
              volume: pocLvl?.totalVolume ?? 0,
            });
          }
        }

        const evaluated = evaluateMitigationAndNakedPocs({
          zones: allStackedZones,
          pocs: allPocs,
          unfinishedLevels: allUnfinished,
          futureBars: validCandles,
          tickStep: effectiveTickStep,
        });
        evaluatedZones = evaluated.zones;
        evaluatedNakedPocs = evaluated.nakedPocs;
        evaluatedUnfinished = evaluated.unfinishedLevels;
        mitigationCacheRef.current = {
          cacheKey: mitigationCacheKey,
          zones: evaluatedZones,
          nakedPocs: evaluatedNakedPocs,
          unfinishedLevels: evaluatedUnfinished,
        };
      }

      const spineColor = isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(203, 213, 225, 0.22)';

      ctx.textBaseline = 'middle';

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

        // Mark candles with reconnect gaps or recent-only backfill honestly
        if (metrics.hasGapOrIncomplete && fpCandle.levels.length > 0) {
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

        // Draw Allrounder-Engine translucent rounded Cluster Box + Blue VA Left Rail
        if (showNumericLabels && boxTopY !== null && boxBotY !== null && boxBotY > boxTopY) {
          const boxX = Math.round(colLeft + 1);
          const boxW = Math.max(10, Math.round(colWidth - 2));
          const boxH = Math.max(12, boxBotY - boxTopY);
          if (settings.showClusterBorder !== false) {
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

          if (settings.showValueArea !== false && vaTopPrice !== null && vaBottomPrice !== null) {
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
          // Allrounder-Engine ATAS Style (Total Volume & Delta Single-Side Clusters):
          // Rounded cluster card, crisp OHLC spine on left, full-width heatmap cells
          // with subtle inner proportional histogram bars, 3px imbalance edge bars,
          // amber POC outline, and centered Inter typography.
          // =========================================================================
          const isCompactZoom = colWidth < 24;
          const spineW = ohlcCandle
            ? isCompactZoom
              ? Math.max(3, Math.min(20, colWidth * 0.65))
              : Math.max(4, Math.min(5, colWidth * 0.085))
            : 0;
          const spineLeft = isCompactZoom ? centerX - spineW * 0.5 : colLeft + 5;
          const cellStartX = isCompactZoom ? colLeft + 1 : ohlcCandle ? spineLeft + spineW + 4 : colLeft + 4;
          const cellW = Math.max(4, colRight - cellStartX - 3);
          const isDeltaMode = styleMode === 'delta';
          const peakMetric = metrics.levels.reduce(
            (m, lv) => Math.max(m, isDeltaMode ? Math.abs(lv.delta) : lv.totalVolume),
            1e-9,
          );

          for (const lv of metrics.levels) {
            const yBottom = mapPriceToY(lv.priceLevel);
            const yTop = mapPriceToY(lv.priceLevel + effectiveTickStep);
            if (yBottom === null || yTop === null) continue;

            const rowTop = Math.min(yBottom, yTop);
            const rowBottom = Math.max(yBottom, yTop);
            if (rowBottom < 0 || rowTop > h) continue;

            const rawH = Math.max(2, rowBottom - rowTop);
            const rowGap = rawH >= 9 ? 1.8 : 0.8;
            const drawTop = snapEdge(rowTop + rowGap * 0.5, dpr);
            const drawH = Math.max(1.5, snapEdge(rawH - rowGap, dpr));
            const metricVal = isDeltaMode ? Math.abs(lv.delta) : lv.totalVolume;
            const intensity = Math.max(0, Math.min(1, metricVal / peakMetric));
            const isPocRow = settings.highlightPoc && lv.isPoc;
            const bidImb = settings.highlightImbalance && lv.isBidImbalance;
            const askImb = settings.highlightImbalance && lv.isAskImbalance;
            const drawW = showNumericLabels ? cellW : Math.max(2, Math.round(intensity * cellW));

            if (settings.showBidAskCells && showCellColor) {
              if (isDeltaMode) {
                const pos = lv.delta >= 0;
                const dFill = hexToRgba(
                  pos ? buyCellColor : sellCellColor,
                  (isLight ? 0.14 + 0.24 * intensity : 0.22 + 0.42 * intensity) * settings.cellOpacity,
                );
                fillRoundRect(ctx, cellStartX, drawTop, drawW, drawH, cellRad, dFill);
                if (showNumericLabels && Math.abs(lv.delta) > 0) {
                  const innerW = Math.max(2, Math.round(intensity * cellW));
                  fillRoundRect(
                    ctx,
                    cellStartX,
                    drawTop,
                    innerW,
                    drawH,
                    cellRad,
                    hexToRgba(pos ? buyCellColor : sellCellColor, 0.22 * settings.cellOpacity),
                  );
                }
              } else {
                const vFill = isPocRow
                  ? hexToRgba(pocOutlineColor, (isLight ? 0.22 : 0.40) * settings.cellOpacity)
                  : isLight
                    ? `rgba(59, 130, 246, ${((0.10 + 0.22 * intensity) * settings.cellOpacity).toFixed(2)})`
                    : `rgba(59, 130, 246, ${((0.18 + 0.42 * intensity) * settings.cellOpacity).toFixed(2)})`;
                fillRoundRect(ctx, cellStartX, drawTop, drawW, drawH, cellRad, vFill);
                if (showNumericLabels && lv.totalVolume > 0) {
                  const innerW = Math.max(2, Math.round(intensity * cellW));
                  fillRoundRect(
                    ctx,
                    cellStartX,
                    drawTop,
                    innerW,
                    drawH,
                    cellRad,
                    isLight
                      ? `rgba(37, 99, 235, ${(0.16 * settings.cellOpacity).toFixed(3)})`
                      : `rgba(96, 165, 250, ${(0.22 * settings.cellOpacity).toFixed(3)})`,
                  );
                }
              }

              // Crisp 3px Imbalance edge accent bars (Allrounder ATAS style)
              if (bidImb && drawH >= 4) {
                ctx.fillStyle = bidImbColor;
                ctx.fillRect(cellStartX, drawTop, 3, drawH);
              }
              if (askImb && drawH >= 4) {
                ctx.fillStyle = askImbColor;
                ctx.fillRect(cellStartX + drawW - 3, drawTop, 3, drawH);
              }

              if (isPocRow) {
                strokeRoundRect(ctx, cellStartX + 0.5, drawTop + 0.5, Math.max(2, drawW - 1), Math.max(2, drawH - 1), cellRad, pocOutlineColor, 1.2);
              } else if (askImb || bidImb) {
                strokeRoundRect(ctx, cellStartX + 0.5, drawTop + 0.5, Math.max(2, drawW - 1), Math.max(2, drawH - 1), cellRad, askImb ? askImbColor : bidImbColor, 1.1);
              }
            } else if (settings.highlightImbalance && (bidImb || askImb)) {
              // Text / Minimal cell mode in Volume/Delta: still draw vivid imbalance pill + independent 3px bid/ask accent bars
              const imbColor = askImb ? askImbColor : bidImbColor;
              fillRoundRect(
                ctx,
                cellStartX,
                drawTop,
                drawW,
                drawH,
                cellRad,
                hexToRgba(imbColor, (isLight ? 0.22 : 0.34) * settings.cellOpacity),
              );
              if (drawH >= 4) {
                if (bidImb) {
                  ctx.fillStyle = hexToRgba(bidImbColor, settings.cellOpacity);
                  ctx.fillRect(cellStartX, drawTop, 3, drawH);
                }
                if (askImb) {
                  ctx.fillStyle = hexToRgba(askImbColor, settings.cellOpacity);
                  ctx.fillRect(cellStartX + drawW - 3, drawTop, 3, drawH);
                }
              }
            }

            if (showNumericLabels && rawH >= Math.max(7, settings.fontSize * 0.72)) {
              const centerY = drawTop + drawH * 0.5;
              const isBold = isPocRow || bidImb || askImb;
              const cellFontPx = Math.max(6.5, Math.min(settings.fontSize, rawH - 1.5));
              ctx.globalAlpha = Math.max(0.2, Math.min(1, settings.cellOpacity));
              ctx.font = `${bidImb || askImb ? 700 : isBold ? 600 : 400} ${cellFontPx}px ${FP_FONT_FAMILY}`;
              ctx.textAlign = 'center';
              const cellText = isDeltaMode
                ? `${lv.delta >= 0 ? '+' : '-'}${formatFootprintCellVolume(Math.abs(lv.delta))}`
                : formatFootprintCellVolume(lv.totalVolume);
              ctx.fillStyle = askImb
                ? isLight
                  ? '#0f766e'
                  : askImbColor
                : bidImb
                  ? isLight
                    ? '#be123c'
                    : bidImbColor
                  : isLight
                    ? isDeltaMode
                      ? lv.delta >= 0
                        ? '#064e3b'
                        : '#881337'
                      : '#0f172a'
                    : isBold
                      ? '#ffffff'
                      : '#f1f5f9';
              ctx.fillText(cellText, Math.round(cellStartX + cellW * 0.5), centerY, cellW - 4);
              ctx.globalAlpha = 1;
            }
          }

          if (ohlcCandle) {
            drawCandleOhlcSpine(ctx, mapPriceToY, ohlcCandle, spineLeft, spineW, dpr, candlePalette);
          }
        } else {
          // =========================================================================
          // Allrounder-Engine ATAS Style (Bid × Ask & Inner Footprint):
          // Rounded cluster card, thin center OHLC spine, full-width crimson/emerald
          // heatmap cells with inner proportional histogram, 3px outer imbalance edge
          // accents, full-row amber POC border, and centered Inter typography.
          // =========================================================================
          const isCompactZoom = colWidth < 24;
          const spineW = ohlcCandle
            ? isCompactZoom
              ? Math.max(3, Math.min(20, colWidth * 0.65))
              : Math.max(4, Math.min(5, colWidth * 0.08))
            : 1;
          const cellGap = showNumericLabels ? 4 : 2;
          const spineLeft = centerX - spineW * 0.5;
          const bidTrackRight = Math.round(centerX - cellGap);
          const askTrackLeft = Math.round(centerX + cellGap);
          const sideW = Math.max(4, Math.round((colWidth - 6) * 0.5 - cellGap));
          const bidTrackX = Math.round(bidTrackRight - sideW);

          let maxSideVol = 1e-9;
          for (const lv of metrics.levels) {
            if (lv.bidVolume > maxSideVol) maxSideVol = lv.bidVolume;
            if (lv.askVolume > maxSideVol) maxSideVol = lv.askVolume;
          }

          for (const lv of metrics.levels) {
            const yBottom = mapPriceToY(lv.priceLevel);
            const yTop = mapPriceToY(lv.priceLevel + effectiveTickStep);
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
            const bidIntensity = Math.max(0, Math.min(1, lv.bidVolume / maxSideVol));
            const askIntensity = Math.max(0, Math.min(1, lv.askVolume / maxSideVol));

            if (settings.showBidAskCells && showCellColor) {
              const bidFill = bidImb
                ? hexToRgba(
                    bidImbColor,
                    (isLight ? 0.19 + 0.15 * bidIntensity : 0.34 + 0.24 * bidIntensity) * settings.cellOpacity,
                  )
                : lv.bidVolume > 0
                  ? isLight
                    ? `rgba(244, 63, 94, ${((0.09 + 0.16 * bidIntensity) * settings.cellOpacity).toFixed(2)})`
                    : `rgba(190, 18, 60, ${((0.18 + 0.26 * bidIntensity) * settings.cellOpacity).toFixed(2)})`
                  : isLight
                    ? 'rgba(244,63,94,0.04)'
                    : 'rgba(190,18,60,0.08)';
              const askFill = askImb
                ? hexToRgba(
                    askImbColor,
                    (isLight ? 0.19 + 0.15 * askIntensity : 0.34 + 0.24 * askIntensity) * settings.cellOpacity,
                  )
                : lv.askVolume > 0
                  ? isLight
                    ? `rgba(16, 185, 129, ${((0.09 + 0.16 * askIntensity) * settings.cellOpacity).toFixed(2)})`
                    : `rgba(5, 150, 105, ${((0.18 + 0.26 * askIntensity) * settings.cellOpacity).toFixed(2)})`
                  : isLight
                    ? 'rgba(16,185,129,0.04)'
                    : 'rgba(5,150,105,0.08)';

              const bidBarW = showNumericLabels ? sideW : Math.max(2, Math.round(bidIntensity * sideW));
              const askBarW = showNumericLabels ? sideW : Math.max(2, Math.round(askIntensity * sideW));
              const bidCellX = Math.round(bidTrackRight - bidBarW);

              // Bid cell + inner proportional histogram bar
              fillRoundRect(ctx, bidCellX, drawTop, bidBarW, drawH, cellRad, bidFill);
              if (showNumericLabels && lv.bidVolume > 0) {
                const innerBidW = Math.max(2, Math.round(bidIntensity * sideW));
                fillRoundRect(
                  ctx,
                  Math.round(bidTrackRight - innerBidW),
                  drawTop,
                  innerBidW,
                  drawH,
                  cellRad,
                  hexToRgba(sellCellColor, (isLight ? 0.16 : 0.24) * settings.cellOpacity),
                );
              }
              if (bidImb && !isPocRow) {
                strokeRoundRect(ctx, bidCellX, drawTop, bidBarW, drawH, cellRad, hexToRgba(bidImbColor, 0.85), 0.9);
              }
              if (bidImb && drawH >= 4) {
                ctx.fillStyle = bidImbColor;
                ctx.fillRect(bidTrackX - 1, drawTop, 3, drawH);
              }

              // Ask cell + inner proportional histogram bar
              fillRoundRect(ctx, askTrackLeft, drawTop, askBarW, drawH, cellRad, askFill);
              if (showNumericLabels && lv.askVolume > 0) {
                const innerAskW = Math.max(2, Math.round(askIntensity * sideW));
                fillRoundRect(
                  ctx,
                  askTrackLeft,
                  drawTop,
                  innerAskW,
                  drawH,
                  cellRad,
                  hexToRgba(buyCellColor, (isLight ? 0.16 : 0.24) * settings.cellOpacity),
                );
              }
              if (askImb && !isPocRow) {
                strokeRoundRect(ctx, askTrackLeft, drawTop, askBarW, drawH, cellRad, hexToRgba(askImbColor, 0.85), 0.9);
              }
              if (askImb && drawH >= 4) {
                ctx.fillStyle = askImbColor;
                ctx.fillRect(askTrackLeft + sideW - 2, drawTop, 3, drawH);
              }

              // Full-row amber/gold POC outline (keeps heatmap tint & numbers crisp)
              if (isPocRow) {
                strokeRoundRect(
                  ctx,
                  bidTrackX + 0.5,
                  drawTop + 0.5,
                  Math.round(sideW * 2 + cellGap * 2) - 1,
                  Math.max(2, drawH - 1),
                  cellRad,
                  pocOutlineColor,
                  1.2,
                );
              }

              // Unclassified volume indicator
              if (lv.unclassifiedVolume > 0) {
                const unclW = Math.max(2, colWidth * 0.35 * lv.unclassifiedShare);
                ctx.fillStyle = `rgba(148, 163, 184, ${(0.55 * settings.cellOpacity).toFixed(3)})`;
                ctx.fillRect(centerX - unclW * 0.5, drawTop + drawH - 2, unclW, 2);
              }
            } else if (settings.highlightImbalance && (bidImb || askImb)) {
              // Text / Minimal cell mode: still draw crisp institutional imbalance pill + 3px accent bar
              if (bidImb) {
                fillRoundRect(
                  ctx,
                  bidTrackX,
                  drawTop,
                  sideW,
                  drawH,
                  cellRad,
                  hexToRgba(bidImbColor, (isLight ? 0.22 : 0.34) * settings.cellOpacity),
                );
                if (drawH >= 4) {
                  ctx.fillStyle = hexToRgba(bidImbColor, settings.cellOpacity);
                  ctx.fillRect(bidTrackX - 1, drawTop, 3, drawH);
                }
              }
              if (askImb) {
                fillRoundRect(
                  ctx,
                  askTrackLeft,
                  drawTop,
                  sideW,
                  drawH,
                  cellRad,
                  hexToRgba(askImbColor, (isLight ? 0.22 : 0.34) * settings.cellOpacity),
                );
                if (drawH >= 4) {
                  ctx.fillStyle = hexToRgba(askImbColor, settings.cellOpacity);
                  ctx.fillRect(askTrackLeft + sideW - 2, drawTop, 3, drawH);
                }
              }
            }

            // Centered Allrounder-style Bid & Ask numeric labels
            if (showNumericLabels && rawH >= Math.max(7, settings.fontSize * 0.72)) {
              const centerY = drawTop + drawH * 0.5;
              const cellFontPx = Math.max(6.5, Math.min(settings.fontSize, rawH - 1.5));
              ctx.globalAlpha = Math.max(0.2, Math.min(1, settings.cellOpacity));
              ctx.textAlign = 'center';
              if (lv.bidVolume > 0) {
                ctx.font = `${bidImb ? 700 : isPocRow ? 600 : 400} ${cellFontPx}px ${FP_FONT_FAMILY}`;
                ctx.fillStyle = bidImb
                  ? isLight
                    ? '#be123c'
                    : bidImbColor
                  : isLight
                    ? '#9f1239'
                    : '#fecdd3';
                ctx.fillText(
                  formatFootprintVolume(lv.bidVolume),
                  Math.round(bidTrackX + sideW * 0.5),
                  centerY,
                  sideW - 3,
                );
              }
              if (lv.askVolume > 0) {
                ctx.font = `${askImb ? 700 : isPocRow ? 600 : 400} ${cellFontPx}px ${FP_FONT_FAMILY}`;
                ctx.fillStyle = askImb
                  ? isLight
                    ? '#047857'
                    : askImbColor
                  : isLight
                    ? '#065f46'
                    : '#a7f3d0';
                ctx.fillText(
                  formatFootprintVolume(lv.askVolume),
                  Math.round(askTrackLeft + sideW * 0.5),
                  centerY,
                  sideW - 3,
                );
              }
              ctx.globalAlpha = 1;
            }
          }

          // Crisp thin center OHLC candlestick spine drawn cleanly above cells
          if (ohlcCandle && (!innerCandle || isCompactZoom)) {
            drawCandleOhlcSpine(ctx, mapPriceToY, ohlcCandle, spineLeft, spineW, dpr, candlePalette);
          } else if (ohlcCandle && innerCandle && !isCompactZoom) {
            drawCandleOhlcSpine(ctx, mapPriceToY, ohlcCandle, spineLeft, spineW, dpr, candlePalette);
          } else if (showNumericLabels && !ohlcCandle) {
            ctx.strokeStyle = spineColor;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(Math.round(centerX) + 0.5, 0);
            ctx.lineTo(Math.round(centerX) + 0.5, showFooterDelta ? h - 24 : h);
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

        // Allrounder-Engine Unfinished Auction hollow gold circle markers on candle extremes
        if (
          (settings.showUnfinishedBusiness ?? true) &&
          metrics.unfinishedLevels.length > 0 &&
          typeof ctx.arc === 'function' &&
          typeof ctx.fill === 'function'
        ) {
          const uaColor = settings.unfinishedBusinessColor ?? (isLight ? '#d97706' : '#fbbf24');
          for (const ub of metrics.unfinishedLevels) {
            const markerY = ub.extreme === 'HIGH' ? (yBarHigh !== null ? yBarHigh - 2 : null) : (yBarLow !== null ? yBarLow + 2 : null);
            if (markerY === null) continue;
            ctx.save();
            ctx.beginPath();
            ctx.arc(centerX, markerY, 2.4, 0, Math.PI * 2);
            ctx.fillStyle = isLight ? '#ffffff' : '#131722';
            ctx.fill();
            ctx.lineWidth = 1.3;
            ctx.strokeStyle = uaColor;
            ctx.stroke();
            ctx.restore();
          }
        }

        // Draw Absorption (ABS), Exhaustion (EXH), LVN Single Prints, and Unfinished Business brackets
        drawCandleAuctionOverlays({
          ctx,
          mapPriceToY,
          metrics,
          effectiveTickStep,
          colLeft,
          colWidth,
          plotHeight: h,
          isLight,
          settings,
        });

        // Allrounder-Engine Clean 2-Column Header above each Cluster Card (`Delta` | `Cum Δ`)
        // Plus optional Pro metrics stack when user explicitly enables Trade Count / expanded Pro view
        const showBarHeader = settings.showBarHeaderStats !== false;
        const stats = barStatsMap.get(fpCandle.candleOpenMs);
        const candleDelta = stats ? stats.delta : metrics.candleDelta;
        const totalVol = stats ? stats.totalVolume : metrics.totalVolume;
        const cumDelta = stats ? stats.cumDelta : candleDelta;
        const deltaChange = stats ? stats.deltaChange : candleDelta;

        const headerAnchorTopY =
          boxTopY !== null
            ? boxTopY
            : yBarHigh !== null
              ? Math.round(yBarHigh - 3)
              : null;

        const metricValPx = Math.max(8, Math.min(16, settings.barStatsFontSize ?? 10));
        const metricLblPx = Math.max(7, Math.round((metricValPx - 1.5) * 10) / 10);
        const headerLblOffset = Math.round(metricValPx + 5);
        const showDeltaCol = settings.showBarDelta !== false || settings.showDelta;
        const showCumCol = settings.showBarCvd !== false && colWidth >= 56;
        const cumYOffset =
          showDeltaCol && showCumCol && isRightSideProfile
            ? -(headerLblOffset + Math.round(metricLblPx) + 6)
            : 0;
        const requiredHeaderTop = headerLblOffset + Math.ceil(metricLblPx) + Math.abs(cumYOffset) + 4;

        if (
          (showBarHeader || showFooterDelta) &&
          colWidth >= 40 &&
          headerAnchorTopY !== null &&
          headerAnchorTopY >= requiredHeaderTop
        ) {
          const bothCols = showDeltaCol && showCumCol && !isRightSideProfile;
          const deltaX = bothCols ? Math.round(centerX - colWidth * 0.25) : Math.round(centerX);
          const cumX = bothCols ? Math.round(centerX + colWidth * 0.25) : Math.round(centerX);
          const mutedLbl = isLight ? '#64748b' : '#94a3b8';
          const bullTxt = isLight ? '#059669' : '#10b981';
          const bearTxt = isLight ? '#dc2626' : '#f43f5e';
          const headerBaseY = headerAnchorTopY + 1;

          ctx.save();
          ctx.textAlign = 'center';
          ctx.textBaseline = 'alphabetic';
          if (showDeltaCol) {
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
          if (showCumCol) {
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

          // Optional Pro telemetry lines above Delta/Cum Δ when Trade Count Pro stack is enabled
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

        // Allrounder-Engine Clean Inline Bar Footer directly underneath each Cluster Card
        // (`Total Sell` | `Total Buy` in Bid×Ask/Delta, or `Total Vol` in Volume mode)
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
          settings.showBarTotalVolume !== false &&
          showFooterDelta &&
          colWidth >= 42 &&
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

          if (styleMode === 'volume' && !innerCandle) {
            ctx.font = `400 ${footerLblPx}px ${FP_FONT_FAMILY}`;
            ctx.fillStyle = mutedLbl;
            ctx.fillText('Total Vol', centerX, footerLblY);
            ctx.font = `500 ${footerValPx}px ${FP_FONT_FAMILY}`;
            ctx.fillStyle = isLight ? '#0f172a' : '#e2e8f0';
            ctx.fillText(formatFootprintVolume(totalVol), centerX, footerValY, Math.max(20, colWidth - 4));
          } else {
            const sellX = Math.round(centerX - colWidth * 0.25);
            const buyX = Math.round(centerX + colWidth * 0.25);
            ctx.font = `400 ${footerLblPx}px ${FP_FONT_FAMILY}`;
            ctx.fillStyle = mutedLbl;
            ctx.fillText('Total Sell', sellX, footerLblY, Math.max(20, colWidth * 0.48));
            ctx.font = `500 ${footerValPx}px ${FP_FONT_FAMILY}`;
            ctx.fillStyle = bearTxt;
            ctx.fillText(formatFootprintVolume(metrics.totalBidVolume), sellX, footerValY, Math.max(20, colWidth * 0.48));

            ctx.font = `400 ${footerLblPx}px ${FP_FONT_FAMILY}`;
            ctx.fillStyle = mutedLbl;
            ctx.fillText('Total Buy', buyX, footerLblY, Math.max(20, colWidth * 0.48));
            ctx.font = `500 ${footerValPx}px ${FP_FONT_FAMILY}`;
            ctx.fillStyle = bullTxt;
            ctx.fillText(formatFootprintVolume(metrics.totalAskVolume), buyX, footerValY, Math.max(20, colWidth * 0.48));
          }
          ctx.restore();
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

      // Render Naked POC (nPOC / Virgin POC) horizontal dotted price magnet lines
      if (settings.showNakedPoc ?? true) {
        const pocColor = settings.nakedPocColor ?? '#F59E0B';
        const priceDecimals = decimalsOfStep(effectiveTickStep);

        for (const npoc of evaluatedNakedPocs) {
          if (settings.unmitigatedZonesOnly && npoc.isMitigated) continue;

          const timeSec = Math.floor(npoc.candleOpenMs / 1000);
          const startX = ctrl.timeToCoordinate(timeSec);
          if (startX !== null && startX > w) continue;

          const pocOriginX = startX !== null ? startX + colWidth * 0.5 : 0;

          let extendRight = w;
          if (npoc.isMitigated && npoc.mitigatedAtMs) {
            const mitSec = Math.floor(npoc.mitigatedAtMs / 1000);
            const mitX = ctrl.timeToCoordinate(mitSec);
            if (mitX !== null) {
              extendRight = Math.max(pocOriginX + colWidth * 0.5, mitX);
            }
          }

          if (extendRight < 0 || pocOriginX > w) continue;

          const pocY = mapPriceToY(npoc.price);
          if (pocY === null || pocY < 0 || pocY > h) continue;

          const renderLeft = Math.max(0, pocOriginX);
          const renderRight = Math.min(w, extendRight);
          if (renderRight <= renderLeft) continue;

          ctx.strokeStyle = npoc.isMitigated ? hexToRgba(pocColor, 0.4) : pocColor;
          ctx.lineWidth = npoc.isMitigated ? 1 : 1.5;
          ctx.setLineDash(npoc.isMitigated ? [2, 3] : [4, 3]);
          ctx.beginPath();
          ctx.moveTo(renderLeft, pocY);
          ctx.lineTo(renderRight, pocY);
          ctx.stroke();
          ctx.setLineDash([]);

          // For active unmitigated nPOCs, draw an institutional tag pill at the right boundary (de-overlapped)
          if (!npoc.isMitigated && renderRight - renderLeft >= 20) {
            const tagText = `nPOC ${npoc.price.toFixed(priceDecimals)}`;
            ctx.font = 'bold 9px ui-monospace, "JetBrains Mono", Consolas, monospace';
            const textWidth = ctx.measureText(tagText).width;
            const pillW = textWidth + 8;
            const pillH = 14;
            const pillX = Math.min(w - pillW - 2, renderRight - pillW);
            const occupied = (ctx as unknown as { _fpRightTagYs?: number[] })._fpRightTagYs ?? [];
            (ctx as unknown as { _fpRightTagYs?: number[] })._fpRightTagYs = occupied;
            const collides = occupied.some((oy) => Math.abs(oy - pocY) < pillH + 2);
            if (!collides) {
              occupied.push(pocY);
              const pillY = pocY - pillH * 0.5;
              ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(15, 23, 42, 0.92)';
              ctx.fillRect(pillX, pillY, pillW, pillH);
              ctx.strokeStyle = pocColor;
              ctx.lineWidth = 1;
              strokeBox(ctx, pillX, pillY, pillW, pillH);

              ctx.fillStyle = pocColor;
              ctx.textAlign = 'center';
              ctx.fillText(tagText, pillX + pillW * 0.5, pocY);
            }
          }
        }
      }

      // Render Unfinished Business / Unfinished Auction horizontal magnet lines until mitigated
      if ((settings.showUnfinishedBusiness ?? true) && (settings.extendUnfinishedLines ?? true)) {
        const ubColor = settings.unfinishedBusinessColor ?? '#A855F7';
        const priceDecimals = decimalsOfStep(effectiveTickStep);
        const onlyUnmitigated = settings.unmitigatedUnfinishedOnly ?? true;

        for (const ub of evaluatedUnfinished) {
          if (onlyUnmitigated && ub.isMitigated) continue;

          const timeSec = Math.floor(ub.candleOpenMs / 1000);
          const startX = ctrl.timeToCoordinate(timeSec);
          if (startX !== null && startX > w) continue;

          const ubOriginX = startX !== null ? startX + colWidth * 0.5 : 0;

          let extendRight = w;
          if (ub.isMitigated && ub.mitigatedAtMs) {
            const mitSec = Math.floor(ub.mitigatedAtMs / 1000);
            const mitX = ctrl.timeToCoordinate(mitSec);
            if (mitX !== null) {
              extendRight = Math.max(ubOriginX + colWidth * 0.5, mitX);
            }
          }

          if (extendRight < 0 || ubOriginX > w) continue;

          const ubPriceCenter = ub.price + effectiveTickStep * 0.5;
          const ubY = mapPriceToY(ubPriceCenter);
          if (ubY === null || ubY < 0 || ubY > h) continue;

          const renderLeft = Math.max(0, ubOriginX);
          const renderRight = Math.min(w, extendRight);
          if (renderRight <= renderLeft) continue;

          ctx.strokeStyle = ub.isMitigated ? hexToRgba(ubColor, 0.35) : ubColor;
          ctx.lineWidth = ub.isMitigated ? 1 : 1.4;
          ctx.setLineDash(ub.isMitigated ? [2, 3] : [6, 3]);
          ctx.beginPath();
          ctx.moveTo(renderLeft, ubY);
          ctx.lineTo(renderRight, ubY);
          ctx.stroke();
          ctx.setLineDash([]);

          if (!ub.isMitigated && renderRight - renderLeft >= 24 && typeof ctx.fillText === 'function') {
            const tagText = `UB ${ub.extreme} ${ub.price.toFixed(priceDecimals)}`;
            ctx.font = 'bold 8.5px ui-monospace, "JetBrains Mono", Consolas, monospace';
            const textWidth = ctx.measureText(tagText).width;
            const pillW = textWidth + 8;
            const pillH = 13;
            const pillX = Math.min(w - pillW - 2, renderRight - pillW);
            const occupied = (ctx as unknown as { _fpRightTagYs?: number[] })._fpRightTagYs ?? [];
            (ctx as unknown as { _fpRightTagYs?: number[] })._fpRightTagYs = occupied;
            const collides = occupied.some((oy) => Math.abs(oy - ubY) < pillH + 2);
            if (!collides) {
              occupied.push(ubY);
              const pillY = ubY - pillH * 0.5;
              ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(15, 23, 42, 0.92)';
              ctx.fillRect(pillX, pillY, pillW, pillH);
              ctx.strokeStyle = ubColor;
              ctx.lineWidth = 1;
              strokeBox(ctx, pillX, pillY, pillW, pillH);

              ctx.fillStyle = ubColor;
              ctx.textAlign = 'center';
              ctx.fillText(tagText, pillX + pillW * 0.5, ubY);
            }
          }
        }
      }
      } finally {
        (ctx as unknown as { _fpRightTagYs?: number[] })._fpRightTagYs = undefined;
        ctx.restore();
      }
    }, [active, appTheme, chartSettings, controllerRef, innerCandle, instrument?.pipSize, isReplayActive, plotBounds.height, plotBounds.width, replayMaxTimestampMs, settings, timeframe]);

    const scheduleDraw = useCallback(() => {
      if (!active) return;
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
    }, [active, drawCanvas, instrument?.id]);

    useEffect(() => {
      scheduleDraw();
      return () => {
        if (rafIdRef.current !== 0 && typeof window !== 'undefined') {
          window.cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = 0;
        }
      };
    }, [scheduleDraw]);

    // Re-draw immediately whenever user pans, zooms, or drags the chart canvas
    useEffect(() => {
      const controller = controllerRef.current;
      if (!controller || !active || typeof controller.subscribeVisibleRangeChange !== 'function') return;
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
        requestDraw: () => {
          drawCanvas();
        },
      }),
      [drawCanvas, scheduleDraw],
    );

    useEffect(() => {
      if (active) {
        drawCanvas();
      }
    }, [active, drawCanvas, svgTick]);

    if (!active) return null;

    const ctrlForHud = controllerRef.current;
    const hudCandles = ctrlForHud ? ctrlForHud.getValidCandles() : [];
    const baseTickHud = instrument?.pipSize && instrument.pipSize > 0 ? instrument.pipSize : summaryCandle?.tickSize ?? 0.01;
    const blockSizeMode = settings.blockSizeMode ?? 'auto';
    const atrPeriodVal = settings.atrPeriod ?? 14;
    const hasEnoughAtrBars = hudCandles.length >= atrPeriodVal;
    const resolvedStepForUi = resolveEffectiveTickStep({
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
    });
    const hudTickStep = summaryCandle
      ? blockSizeMode === 'auto' && settings.tickMultiplier === 'auto'
        ? summaryCandle.tickSize
        : resolvedStepForUi
      : baseTickHud;

    const latestMetrics = summaryCandle
      ? computeCandleOrderFlowMetrics(summaryCandle, {
          tickStep: hudTickStep,
          imbalanceRatio: settings.imbalanceRatio,
          imbalanceMinVolume: settings.imbalanceMinVolume,
          highlightStackedImbalance: settings.highlightStackedImbalance,
          stackedImbalanceMinLevels: settings.stackedImbalanceMinLevels,
        })
      : null;

    const manualStepDisplay =
      settings.manualBlockSize && settings.manualBlockSize > 0
        ? settings.manualBlockSize
        : resolvedStepForUi;

    const barSpacingNow = controllerRef.current?.getBarSpacing() ?? 8;
    const detailStatusLabel = innerCandle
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
                : summaryCandle?.provenance === 'EXNESS_1S_INTRABAR_LIVE'
                  ? 'EXNESS · 1S LIVE'
                  : summaryCandle?.provenance === 'EXNESS_REAL_INTRABAR'
                    ? 'EXNESS · REAL INTRABAR'
                    : summaryCandle?.provenance === 'EXNESS_1S_INTRABAR'
                      ? 'EXNESS · 1S INTRABAR (30D)'
                      : 'FOOTPRINT LIVE';

    const hasNoticeWarning = Boolean(
      error ||
        availabilityState.kind === 'UNSUPPORTED_INSTRUMENT' ||
        availabilityState.kind === 'UNAVAILABLE_EMPTY' ||
        availabilityState.kind === 'PARTIAL_GAP',
    );

    const badgeColor =
      summaryCandle?.completenessStatus === 'DEGRADED_LOCAL_OVERFLOW' ||
      summaryCandle?.completenessStatus === 'DEGRADED_UNKNOWN_ATTRIBUTION'
        ? '#EF4444'
        : availabilityState.kind === 'UNSUPPORTED_INSTRUMENT' || availabilityState.kind === 'UNAVAILABLE_EMPTY'
          ? '#F59E0B'
          : availabilityState.kind === 'PARTIAL_GAP'
            ? '#F59E0B'
            : '#10B981';

    const stackBelowBuySell = Boolean(showBuySellButtons && isPaperBuySellWidgetOpen);
    const footprintTopOffset = stackBelowBuySell ? 54 : 8;
    const footprintLeftOffset = stackBelowBuySell ? 12 : showBuySellButtons ? 85 : 10;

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
            {innerCandle ? 'Footprint (Intrabar)' : detailStatusLabel}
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

          {barSpacingNow < (innerCandle || (settings.styleMode ?? 'volume') === 'bid-ask' ? 50 : 28) && availabilityState.hasData && (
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
              top: 42,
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
          const activeMode = settings.styleMode ?? 'volume';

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
                    ? 80
                    : 40,
                left: popoverPos
                  ? Math.max(12, Math.min(popoverPos.x, typeof window !== 'undefined' ? Math.max(12, window.innerWidth - 455) : popoverPos.x))
                  : Math.max(16, Math.round((plotBounds.width > 500 ? plotBounds.width / 2 - 220 : 16) + (plotBounds.left || 0))),
                zIndex: 35,
                width: 'min(444px, calc(100vw - 24px))',
                maxHeight: 'min(620px, calc(100vh - 84px))',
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
                      { id: 'general', label: 'General & Block Size' },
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
                {/* TAB 1: GENERAL & BLOCK SIZE */}
                <div
                  style={{
                    display: popoverTab === 'general' ? 'flex' : 'none',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  {/* Layout & Mode Card */}
                  <div style={cardStyle}>
                    <div style={sectionTitleStyle}>Layout &amp; Mode</div>
                    <div style={rowStyle}>
                      <span style={{ fontWeight: 600, fontSize: 12.5 }}>Footprint</span>
                      <div style={{ display: 'inline-flex', gap: 4, padding: 3, borderRadius: 6, background: inputBg, border: inputBorder }}>
                        {(
                          [
                            { id: 'bid-ask', label: 'Bid / Ask', testId: 'footprint-style-bidask-btn' },
                            { id: 'volume', label: 'Total Vol', testId: 'footprint-style-volume-btn' },
                            { id: 'delta', label: 'Delta', testId: 'footprint-style-delta-btn' },
                          ] as const
                        ).map((opt) => {
                          const isActive = innerCandle ? opt.id === 'bid-ask' : activeMode === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              data-testid={opt.testId}
                              onClick={() => onUpdateSettings({ styleMode: opt.id })}
                              style={{
                                padding: '4px 9px',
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
                    </div>
                  </div>

                  {/* Block Size Card */}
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
                        gridTemplateColumns: 'repeat(3, 1fr)',
                        gap: 4,
                        padding: 3,
                        borderRadius: 7,
                        background: inputBg,
                        border: cardBorder,
                      }}
                    >
                      {(
                        [
                          { id: 'auto', label: 'Auto (Levels)', testId: 'footprint-blocksize-auto-btn' },
                          { id: 'atr', label: 'ATR', testId: 'footprint-blocksize-atr-btn' },
                          { id: 'manual', label: 'Manual', testId: 'footprint-blocksize-manual-btn' },
                        ] as const
                      ).map((opt) => {
                        const isActive = blockSizeMode === opt.id;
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
                              padding: '6px 6px',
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

                    {blockSizeMode === 'auto' && (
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
                    )}

                    {blockSizeMode === 'manual' && (
                      <label style={rowStyle}>
                        <span>Manual Block Size</span>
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

                    {blockSizeMode === 'atr' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <label style={rowStyle}>
                          <span>ATR Length</span>
                          <input
                            type="text"
                            inputMode="numeric"
                            data-testid="footprint-atr-period-input"
                            aria-label="ATR Period"
                            value={atrPeriodDraft}
                            onChange={(e) => {
                              const txt = e.target.value;
                              if (!/^\d*$/.test(txt)) return;
                              setAtrPeriodDraft(txt);
                              const v = Number(txt);
                              if (txt !== '' && Number.isFinite(v) && v >= 2) {
                                onUpdateSettings({ blockSizeMode: 'atr', atrPeriod: Math.round(v) });
                              }
                            }}
                            onBlur={() => setAtrPeriodDraft(String(settings.atrPeriod ?? 14))}
                            style={{
                              width: 90,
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
                        <label style={rowStyle}>
                          <span>ATR Multiplier</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            data-testid="footprint-atr-multiplier-input"
                            aria-label="ATR Multiplier"
                            value={atrMultDraft}
                            onChange={(e) => {
                              const txt = e.target.value;
                              if (!/^\d*\.?\d*$/.test(txt)) return;
                              setAtrMultDraft(txt);
                              const v = Number(txt);
                              if (txt !== '' && Number.isFinite(v) && v > 0) {
                                onUpdateSettings({ blockSizeMode: 'atr', atrMultiplier: v });
                              }
                            }}
                            onBlur={() => setAtrMultDraft(String(settings.atrMultiplier ?? 1))}
                            style={{
                              width: 90,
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
                        {!hasEnoughAtrBars && hudCandles.length > 0 && (
                          <span style={{ fontSize: 10.5, color: '#F59E0B' }}>
                            Need ≥ {atrPeriodVal} bars for ATR (falling back to Auto)
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Metrics & Displays Card */}
                  <div style={cardStyle}>
                    <div style={sectionTitleStyle}>Metrics &amp; Displays</div>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Delta</span>
                      {renderToggle(settings.showDelta, (v) => onUpdateSettings({ showDelta: v }), 'footprint-toggle-delta')}
                    </label>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Cumulative Delta (Cum Δ)</span>
                      {renderToggle(settings.showBarCvd !== false, (v) => onUpdateSettings({ showBarCvd: v }), 'footprint-toggle-bar-cvd')}
                    </label>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Total Volume (Buy / Sell)</span>
                      {renderToggle(settings.showBarTotalVolume !== false, (v) => onUpdateSettings({ showBarTotalVolume: v }), 'footprint-toggle-bar-total-volume')}
                    </label>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Show Volume Cells</span>
                      {renderToggle(settings.showBidAskCells, (v) => onUpdateSettings({ showBidAskCells: v }), 'footprint-toggle-bid-ask')}
                    </label>

                    <div style={rowStyle}>
                      <span style={{ flex: 1 }}>Inner Cell Colors (Buy / Sell)</span>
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
                      <span>Value Area (VA)</span>
                      {renderToggle(settings.showValueArea !== false, (v) => onUpdateSettings({ showValueArea: v }), 'footprint-toggle-value-area')}
                    </label>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Cluster Box Border</span>
                      {renderToggle(settings.showClusterBorder !== false, (v) => onUpdateSettings({ showClusterBorder: v }), 'footprint-toggle-cluster-border')}
                    </label>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Bar Header Metrics</span>
                      {renderToggle(settings.showBarHeaderStats !== false, (v) => onUpdateSettings({ showBarHeaderStats: v }), 'footprint-toggle-bar-header-stats')}
                    </label>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 7, paddingLeft: 10, borderLeft: cardBorder }}>
                      <label style={{ ...rowStyle, fontSize: 11.5, color: mutedText, cursor: 'pointer' }}>
                        <span>Bar Delta (Δ)</span>
                        {renderToggle(settings.showBarDelta !== false, (v) => onUpdateSettings({ showBarDelta: v }), 'footprint-toggle-bar-delta')}
                      </label>
                      <label style={{ ...rowStyle, fontSize: 11.5, color: mutedText, cursor: 'pointer' }}>
                        <span>Delta Change (Δ Ch)</span>
                        {renderToggle(settings.showBarDeltaChange !== false, (v) => onUpdateSettings({ showBarDeltaChange: v }), 'footprint-toggle-bar-delta-change')}
                      </label>
                      <label style={{ ...rowStyle, fontSize: 11.5, color: mutedText, cursor: 'pointer' }}>
                        <span>Max / Min Delta (MΔ)</span>
                        {renderToggle(settings.showBarMaxMinDelta !== false, (v) => onUpdateSettings({ showBarMaxMinDelta: v }), 'footprint-toggle-bar-maxmin-delta')}
                      </label>
                      <label style={{ ...rowStyle, fontSize: 11.5, color: mutedText, cursor: 'pointer' }}>
                        <span>Buy% / Sell% (B/S)</span>
                        {renderToggle(settings.showBarBuySellPct !== false, (v) => onUpdateSettings({ showBarBuySellPct: v }), 'footprint-toggle-bar-buysell-pct')}
                      </label>
                      <label style={{ ...rowStyle, fontSize: 11.5, color: mutedText, cursor: 'pointer' }}>
                        <span>Delta / Vol % (COT)</span>
                        {renderToggle(settings.showBarDeltaPct !== false, (v) => onUpdateSettings({ showBarDeltaPct: v }), 'footprint-toggle-bar-delta-pct')}
                      </label>
                      <label style={{ ...rowStyle, fontSize: 11.5, color: mutedText, cursor: 'pointer' }}>
                        <span>Expanded Pro Header (Trade Count)</span>
                        {renderToggle(settings.showBarTradeCount === true, (v) => onUpdateSettings({ showBarTradeCount: v }), 'footprint-toggle-bar-trade-count')}
                      </label>
                    </div>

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
                          <span>Cell Font</span>
                          <strong style={{ color: bodyText }}>{settings.fontSize}px</strong>
                        </span>
                        <input
                          type="range"
                          data-testid="footprint-slider-font-size"
                          min={8}
                          max={14}
                          step={1}
                          value={settings.fontSize}
                          onChange={(e) => onUpdateSettings({ fontSize: Number(e.target.value) })}
                          style={{ accentColor: '#2962FF', cursor: 'pointer' }}
                        />
                      </label>
                    </div>

                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: mutedText }}>
                        <span>Metrics Font Size</span>
                        <strong style={{ color: bodyText }}>{settings.barStatsFontSize ?? 10}px</strong>
                      </span>
                      <input
                        type="range"
                        data-testid="footprint-slider-bar-stats-font-size"
                        min={8}
                        max={16}
                        step={1}
                        value={settings.barStatsFontSize ?? 10}
                        onChange={(e) => onUpdateSettings({ barStatsFontSize: Number(e.target.value) })}
                        style={{ accentColor: '#2962FF', cursor: 'pointer' }}
                      />
                    </label>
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
                      <span style={sectionTitleStyle}>Imbalance Engine</span>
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
                      <span style={{ color: mutedText }}>Imbalance Edge Colors</span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: mutedText, cursor: 'pointer' }}>
                          <span>Bid</span>
                          <input
                            type="color"
                            data-testid="footprint-bid-imb-color-input"
                            title="Bid (Sell) Imbalance Color"
                            aria-label="Bid Imbalance Color"
                            value={settings.bidImbalanceColor ?? '#FF6B78'}
                            onChange={(e) => onUpdateSettings({ bidImbalanceColor: e.target.value })}
                            style={colorSwatchStyle}
                          />
                        </label>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: mutedText, cursor: 'pointer' }}>
                          <span>Ask</span>
                          <input
                            type="color"
                            data-testid="footprint-ask-imb-color-input"
                            title="Ask (Buy) Imbalance Color"
                            aria-label="Ask Imbalance Color"
                            value={settings.askImbalanceColor ?? '#2DD4BF'}
                            onChange={(e) => onUpdateSettings({ askImbalanceColor: e.target.value })}
                            style={colorSwatchStyle}
                          />
                        </label>
                      </div>
                    </div>
                  </div>

                  {/* Zones, Value Area & Auctions Card */}
                  <div data-testid="footprint-auction-signals-card" style={cardStyle}>
                    <div style={sectionTitleStyle}>Zones, Value Area &amp; Auctions</div>

                    <div style={rowStyle}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <span>Stacked Imbalance Zones</span>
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
                        <span style={{ fontSize: 11, color: mutedText }}>Color</span>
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

                    <div style={rowStyle}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <span>Naked POC (nPOC) Rays</span>
                        <input
                          type="color"
                          data-testid="footprint-naked-poc-color"
                          title="Naked POC Line Color"
                          value={settings.nakedPocColor ?? '#F59E0B'}
                          onChange={(e) => onUpdateSettings({ nakedPocColor: e.target.value })}
                          style={colorSwatchStyle}
                        />
                      </div>
                      {renderToggle(settings.showNakedPoc ?? true, (v) => onUpdateSettings({ showNakedPoc: v }), 'footprint-toggle-naked-poc')}
                    </div>

                    <div style={rowStyle}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <span>Unfinished Auctions (High / Low)</span>
                        <input
                          type="color"
                          data-testid="footprint-unfinished-color"
                          title="Unfinished Business Line Color"
                          value={settings.unfinishedBusinessColor ?? '#A855F7'}
                          onChange={(e) => onUpdateSettings({ unfinishedBusinessColor: e.target.value })}
                          style={colorSwatchStyle}
                        />
                      </div>
                      {renderToggle(settings.showUnfinishedBusiness ?? true, (v) => onUpdateSettings({ showUnfinishedBusiness: v }), 'footprint-toggle-unfinished-business')}
                    </div>

                    {(settings.showUnfinishedBusiness ?? true) && (
                      <label style={{ ...rowStyle, fontSize: 11.5, color: mutedText, paddingLeft: 10, borderLeft: cardBorder, cursor: 'pointer' }}>
                        <span>Unmitigated UB Only</span>
                        {renderToggle(settings.unmitigatedUnfinishedOnly ?? true, (v) => onUpdateSettings({ unmitigatedUnfinishedOnly: v }), 'footprint-toggle-ub-unmitigated')}
                      </label>
                    )}

                    <div style={rowStyle}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <span>Absorption (ABS)</span>
                        <input
                          type="color"
                          data-testid="footprint-absorption-color"
                          title="Absorption Signal Color"
                          value={settings.absorptionColor ?? '#F97316'}
                          onChange={(e) => onUpdateSettings({ absorptionColor: e.target.value })}
                          style={colorSwatchStyle}
                        />
                      </div>
                      {renderToggle(settings.showAbsorptionZones ?? true, (v) => onUpdateSettings({ showAbsorptionZones: v }), 'footprint-toggle-absorption')}
                    </div>

                    <div style={rowStyle}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <span>Exhaustion Prints (EXH)</span>
                        <input
                          type="color"
                          data-testid="footprint-exhaustion-color"
                          title="Exhaustion Print Color"
                          value={settings.exhaustionColor ?? '#06B6D4'}
                          onChange={(e) => onUpdateSettings({ exhaustionColor: e.target.value })}
                          style={colorSwatchStyle}
                        />
                      </div>
                      {renderToggle(settings.showExhaustionPrints ?? true, (v) => onUpdateSettings({ showExhaustionPrints: v }), 'footprint-toggle-exhaustion')}
                    </div>

                    <label style={{ ...rowStyle, cursor: 'pointer' }}>
                      <span>Single-Print / LVN Nodes</span>
                      {renderToggle(settings.showSinglePrintNodes ?? true, (v) => onUpdateSettings({ showSinglePrintNodes: v }), 'footprint-toggle-single-print')}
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

      </>
    );
  },
);
