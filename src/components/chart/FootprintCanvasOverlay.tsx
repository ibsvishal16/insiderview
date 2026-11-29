import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { GripHorizontal, Info, Settings, X, ZoomIn } from 'lucide-react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { hexToRgba } from '../../chart-engine/chart-settings';
import { useAppStore } from '../../store/useAppStore';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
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
    ctx.fillStyle = hexToRgba(accent, 0.16);
    ctx.fillRect(colLeft + 0.5, rowTop + 0.5, colWidth - 1, Math.max(2, rowH - 1));
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.4;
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
    const metricsCacheRef = useRef<
      Map<number, { updatedAtMs: number; key: string; metrics: FootprintCandleMetrics }>
    >(new Map());
    const rafIdRef = useRef<number>(0);
    const popoverRef = useRef<HTMLDivElement | null>(null);
    const controlsBtnRef = useRef<HTMLButtonElement | null>(null);
    const [controlsOpen, setControlsOpen] = useState(false);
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

      // Collect visible footprint candles strictly inside active horizontal viewport bounds
      const visibleEntries: Array<{ fp: FootprintCandle; centerX: number }> = [];
      let samplePrice: number | null =
        validCandles.length > 0 ? validCandles[validCandles.length - 1].close : null;
      let sampleTickSize = instrument?.pipSize && instrument.pipSize > 0 ? instrument.pipSize : 0.01;

      const replayCutoffMs =
        isReplayActive && typeof replayMaxTimestampMs === 'number' && Number.isFinite(replayMaxTimestampMs)
          ? replayMaxTimestampMs
          : null;

      for (const fp of fpMap.values()) {
        if (replayCutoffMs !== null && fp.candleOpenMs > replayCutoffMs) continue;
        const timeSec = Math.floor(fp.candleOpenMs / 1000);
        const cx = ctrl.timeToCoordinate(timeSec);
        if (cx === null || cx + colWidth * 0.5 < 0 || cx - colWidth * 0.5 > w) {
          continue;
        }
        visibleEntries.push({ fp, centerX: cx });
        if (fp.tickSize > 0) sampleTickSize = fp.tickSize;
        if (samplePrice === null && fp.levels.length > 0) {
          samplePrice = fp.levels[0].priceLevel;
        }
      }

      // Record which candle timestamps are rendered by footprint entries
      const renderedFpSecs = new Set<number>();
      for (const entry of visibleEntries) {
        renderedFpSecs.add(Math.floor(entry.fp.candleOpenMs / 1000));
      }

      // ALWAYS draw clean candlesticks for any visible candle that does not have footprint cluster data
      for (const c of validCandles) {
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

      // Pre-compute running Cumulative Delta (CVD) and Delta Change (Δ Ch) across all loaded candles up to replay cutoff
      const sortedAllFp = Array.from(fpMap.values())
        .filter((fp) => replayCutoffMs === null || fp.candleOpenMs <= replayCutoffMs)
        .sort((a, b) => a.candleOpenMs - b.candleOpenMs);
      const barStatsMap = new Map<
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

      // Pre-evaluate Stacked Imbalance mitigation, Naked POCs (nPOCs), and Unfinished Business across loaded bars
      const allStackedZones: StackedImbalanceZone[] = [];
      const allPocs: Array<{ candleOpenMs: number; price: number; volume: number }> = [];
      const allUnfinished: UnfinishedBusinessLevel[] = [];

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
        metricsCacheRef.current.set(fp.candleOpenMs, {
          updatedAtMs: fp.updatedAtMs,
          key,
          metrics: computed,
        });
        return computed;
      };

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

      const futureBars = validCandles.map((c) => ({
        openTimeMs: c.openTimeMs,
        high: c.high,
        low: c.low,
      }));

      const {
        zones: evaluatedZones,
        nakedPocs: evaluatedNakedPocs,
        unfinishedLevels: evaluatedUnfinished,
      } = evaluateMitigationAndNakedPocs({
        zones: allStackedZones,
        pocs: allPocs,
        unfinishedLevels: allUnfinished,
        futureBars,
        tickStep: effectiveTickStep,
      });

      const spineColor = isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(203, 213, 225, 0.22)';
      const textMain = isLight ? '#0F172A' : '#F8FAFC';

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

        if (isRightSideProfile) {
          // Candle on the LEFT edge; Total Volume or Signed Delta profile blocks on the RIGHT side
          const isCompactZoom = colWidth < 24;
          const spineW = ohlcCandle
            ? isCompactZoom
              ? Math.max(3, Math.min(24, colWidth * 0.72))
              : Math.max(2.5, Math.min(4.5, colWidth * 0.085))
            : 0;
          const spineLeft = isCompactZoom ? centerX - spineW * 0.5 : colLeft;
          const cellLeft = isCompactZoom ? colLeft : ohlcCandle ? colLeft + spineW + 1 : colLeft;
          const cellW = Math.max(3, colRight - cellLeft);
          const isDeltaMode = styleMode === 'delta';
          const peakMetric = metrics.levels.reduce(
            (m, lv) => Math.max(m, isDeltaMode ? Math.abs(lv.delta) : lv.totalVolume),
            1e-9,
          );

          if (ohlcCandle) {
            drawCandleOhlcSpine(ctx, mapPriceToY, ohlcCandle, spineLeft, spineW, dpr, candlePalette);
          }

          let pocBox: { x: number; y: number; w: number; h: number } | null = null;
          for (const lv of metrics.levels) {
            const yBottom = mapPriceToY(lv.priceLevel);
            const yTop = mapPriceToY(lv.priceLevel + effectiveTickStep);
            if (yBottom === null || yTop === null) continue;

            const rowTop = Math.min(yBottom, yTop);
            const rowBottom = Math.max(yBottom, yTop);
            if (rowBottom < 0 || rowTop > h) continue;

            const rawH = Math.max(2, rowBottom - rowTop);
            const drawTop = snapEdge(rowTop + 0.5, dpr);
            const drawH = Math.max(1.5, snapEdge(rawH - 0.8, dpr));
            const metricVal = isDeltaMode ? Math.abs(lv.delta) : lv.totalVolume;
            const intensity = Math.max(0, Math.min(1, metricVal / peakMetric));

            if (settings.showBidAskCells) {
              const alpha = Math.min(
                0.98,
                (0.34 + intensity * 0.64) * settings.cellOpacity,
              );
              const isPureUnclassified =
                lv.bidVolume <= 0 && lv.askVolume <= 0 && lv.unclassifiedVolume > 0;
              const isNetBuy = isDeltaMode ? lv.delta > 0 : lv.askVolume >= lv.bidVolume;
              const isNeutralZero = isDeltaMode && Math.abs(lv.delta) < 1e-9;

              if (showCellColor) {
                ctx.fillStyle =
                  isPureUnclassified || isNeutralZero
                    ? `rgba(100, 116, 139, ${alpha.toFixed(3)})`
                    : isNetBuy
                      ? hexToRgba(buyCellColor, alpha)
                      : hexToRgba(sellCellColor, alpha);
                ctx.fillRect(cellLeft, drawTop, cellW, drawH);
              }

              ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.07)';
              ctx.lineWidth = 0.6;
              strokeBox(ctx, cellLeft, drawTop, cellW, drawH);

              if (settings.highlightImbalance && (lv.isBidImbalance || lv.isAskImbalance)) {
                ctx.fillStyle = lv.isAskImbalance ? askImbColor : bidImbColor;
                ctx.fillRect(cellLeft + cellW - 2.5, drawTop, 2.5, drawH);
              }
            }

            if (settings.highlightPoc && lv.isPoc) {
              pocBox = { x: cellLeft + 0.5, y: drawTop, w: cellW - 1, h: drawH };
            }

            if (showNumericLabels && rawH >= settings.fontSize + 2) {
              const centerY = drawTop + drawH * 0.5;
              const isHeavy =
                lv.isPoc ||
                intensity >= 0.65 ||
                (settings.highlightImbalance && (lv.isBidImbalance || lv.isAskImbalance));
              ctx.font = `${isHeavy ? '700 ' : '600 '}${settings.fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
              ctx.fillStyle = textMain;
              ctx.textAlign = 'center';
              const cellText = isDeltaMode
                ? `${lv.delta > 1e-9 ? '+' : lv.delta < -1e-9 ? '-' : ''}${formatFootprintCellVolume(Math.abs(lv.delta))}`
                : formatFootprintCellVolume(lv.totalVolume);
              ctx.fillText(cellText, cellLeft + cellW * 0.5, centerY, cellW - 4);
            }
          }

          if (pocBox) {
            ctx.fillStyle = hexToRgba(pocColor, 0.12);
            ctx.fillRect(pocBox.x, pocBox.y, pocBox.w, pocBox.h);
            ctx.strokeStyle = pocColor;
            ctx.lineWidth = 1.6;
            strokeBox(ctx, pocBox.x, pocBox.y, pocBox.w, pocBox.h);
          }
        } else {
          // Bid × Ask style / Intrabar: OHLC candle in the MIDDLE, Bid on LEFT side, Ask on RIGHT side
          const isCompactZoom = colWidth < 24;
          const spineW = ohlcCandle
            ? innerCandle
              ? Math.max(4, Math.min(16, colWidth * 0.22))
              : isCompactZoom
                ? Math.max(3, Math.min(24, colWidth * 0.72))
                : Math.max(3, Math.min(5.5, colWidth * 0.095))
            : 1;
          const spineLeft = centerX - spineW * 0.5;
          const leftBound = spineLeft - 1;
          const rightStart = spineLeft + spineW + 1;
          const sideW = Math.max(2, (colWidth - spineW - 2) * 0.5);

          if (ohlcCandle && (!innerCandle || isCompactZoom)) {
            drawCandleOhlcSpine(ctx, mapPriceToY, ohlcCandle, spineLeft, spineW, dpr, candlePalette);
          } else if (showNumericLabels && !ohlcCandle) {
            ctx.strokeStyle = spineColor;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(Math.round(centerX) + 0.5, 0);
            ctx.lineTo(Math.round(centerX) + 0.5, showFooterDelta ? h - 24 : h);
            ctx.stroke();
          }

          for (const lv of metrics.levels) {
            const yBottom = mapPriceToY(lv.priceLevel);
            const yTop = mapPriceToY(lv.priceLevel + effectiveTickStep);
            if (yBottom === null || yTop === null) continue;

            const rowTop = Math.min(yBottom, yTop);
            const rowBottom = Math.max(yBottom, yTop);
            if (rowBottom < 0 || rowTop > h) continue;

            const rawH = Math.max(2, rowBottom - rowTop);
            const drawTop = snapEdge(rowTop + 0.5, dpr);
            const drawH = Math.max(1.5, snapEdge(rawH - 1, dpr));

            if (settings.showBidAskCells) {
              // Left side of middle candle: Bid volume (selling aggressors)
              if (lv.bidVolume > 0) {
                const bidAlpha = Math.min(
                  0.96,
                  (0.34 + lv.bidIntensity * 0.62) * settings.cellOpacity,
                );
                const barW = Math.max(2, sideW * (0.28 + lv.bidIntensity * 0.72));
                if (showCellColor) {
                  ctx.fillStyle = hexToRgba(sellCellColor, bidAlpha);
                  ctx.fillRect(leftBound - barW, drawTop, barW, drawH);
                }

                ctx.strokeStyle = isLight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(0, 0, 0, 0.18)';
                ctx.lineWidth = 0.5;
                strokeBox(ctx, leftBound - barW, drawTop, barW, drawH);

                if (settings.highlightImbalance && lv.isBidImbalance) {
                  ctx.strokeStyle = bidImbColor;
                  ctx.lineWidth = 1.4;
                  strokeBox(ctx, colLeft + 0.5, drawTop, Math.max(2, leftBound - colLeft - 0.5), drawH);
                }
              }

              // Right side of middle candle: Ask volume (buying aggressors)
              if (lv.askVolume > 0) {
                const askAlpha = Math.min(
                  0.96,
                  (0.34 + lv.askIntensity * 0.62) * settings.cellOpacity,
                );
                const barW = Math.max(2, sideW * (0.28 + lv.askIntensity * 0.72));
                if (showCellColor) {
                  ctx.fillStyle = hexToRgba(buyCellColor, askAlpha);
                  ctx.fillRect(rightStart, drawTop, barW, drawH);
                }

                ctx.strokeStyle = isLight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(0, 0, 0, 0.18)';
                ctx.lineWidth = 0.5;
                strokeBox(ctx, rightStart, drawTop, barW, drawH);

                if (settings.highlightImbalance && lv.isAskImbalance) {
                  ctx.strokeStyle = askImbColor;
                  ctx.lineWidth = 1.4;
                  strokeBox(ctx, rightStart, drawTop, Math.max(2, colRight - rightStart - 0.5), drawH);
                }
              }

              // Explicitly render unclassified volume neutrally (never labeled Bid or Ask)
              if (lv.unclassifiedVolume > 0) {
                const unclW = Math.max(2, colWidth * 0.35 * lv.unclassifiedShare);
                ctx.fillStyle = `rgba(148, 163, 184, ${(0.55 * settings.cellOpacity).toFixed(3)})`;
                ctx.fillRect(centerX - unclW * 0.5, drawTop + drawH - 2, unclW, 2);
              }
            }

            // POC highlight across both Bid + middle candle + Ask row
            if (settings.highlightPoc && lv.isPoc) {
              ctx.fillStyle = hexToRgba(pocColor, 0.18);
              ctx.fillRect(colLeft, drawTop, colWidth, drawH);
              ctx.strokeStyle = pocColor;
              ctx.lineWidth = 1.6;
              strokeBox(ctx, colLeft + 0.5, drawTop, colWidth - 1, drawH);
            }

            // Numeric Bid × Ask text labels flanking the middle candle
            if (showNumericLabels && rawH >= settings.fontSize + 2) {
              const centerY = drawTop + drawH * 0.5;
              if (lv.bidVolume > 0) {
                const isBold = lv.isPoc || (settings.highlightImbalance && lv.isBidImbalance);
                ctx.font = `${isBold ? '700 ' : '600 '}${settings.fontSize}px ui-monospace, 'JetBrains Mono', Consolas, monospace`;
                ctx.fillStyle =
                  settings.highlightImbalance && lv.isBidImbalance
                    ? bidImbColor
                    : lv.isPoc
                      ? '#FFFFFF'
                      : textMain;
                ctx.textAlign = 'right';
                ctx.fillText(formatFootprintVolume(lv.bidVolume), leftBound - 3, centerY, sideW - 4);
              }
              if (lv.askVolume > 0) {
                const isBold = lv.isPoc || (settings.highlightImbalance && lv.isAskImbalance);
                ctx.font = `${isBold ? '700 ' : '600 '}${settings.fontSize}px ui-monospace, 'JetBrains Mono', Consolas, monospace`;
                ctx.fillStyle =
                  settings.highlightImbalance && lv.isAskImbalance
                    ? askImbColor
                    : lv.isPoc
                      ? '#FFFFFF'
                      : textMain;
                ctx.textAlign = 'left';
                ctx.fillText(formatFootprintVolume(lv.askVolume), rightStart + 3, centerY, sideW - 4);
              }
            }
          }

          // Stacked Imbalance Institutional Zones (highlighting consecutive buying or selling runs)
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

              // 1. Candle footprint cell highlight bounding box
              ctx.fillStyle = hexToRgba(zColor, zoneOpacity);
              ctx.fillRect(colLeft, zTop, colWidth, zHeight);

              ctx.strokeStyle = zColor;
              ctx.lineWidth = 1.8;
              strokeBox(ctx, colLeft + 0.5, zTop, colWidth - 1, zHeight);
            }
          }
          if (ohlcCandle && innerCandle && !isCompactZoom) {
            drawCandleOhlcSpine(ctx, mapPriceToY, ohlcCandle, spineLeft, spineW, dpr, candlePalette);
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

        // Draw Bar Header Metrics above the top of the candle wick (Cum Δ, Δ Ch, Δ, Max/Min Δ, B%/S%, COT Δ%, Trades, V)
        const showBarHeader = settings.showBarHeaderStats !== false;
        if (showBarHeader && colWidth >= 26) {
          const stats = barStatsMap.get(fpCandle.candleOpenMs);
          const candleDelta = stats ? stats.delta : metrics.candleDelta;
          const totalVol = stats ? stats.totalVolume : metrics.totalVolume;
          const cumDelta = stats ? stats.cumDelta : candleDelta;
          const deltaChange = stats ? stats.deltaChange : candleDelta;

          const lines: Array<{ text: string; color: string }> = [];

          // Line 1: Cum Δ
          if (settings.showBarCvd !== false) {
            const valStr = formatFootprintVolume(cumDelta);
            lines.push({
              text: `Cum Δ: ${cumDelta > 0 ? '+' : ''}${valStr}`,
              color: cumDelta >= 0 ? buyCellColor : sellCellColor,
            });
          }

          // Line 2: Δ Ch
          if (settings.showBarDeltaChange !== false) {
            const valStr = formatFootprintVolume(deltaChange);
            lines.push({
              text: `Δ Ch: ${deltaChange > 0 ? '+' : ''}${valStr}`,
              color: deltaChange >= 0 ? buyCellColor : sellCellColor,
            });
          }

          // Line 3: Δ
          if (settings.showBarDelta !== false) {
            const valStr = formatFootprintVolume(candleDelta);
            lines.push({
              text: `Δ: ${candleDelta > 0 ? '+' : ''}${valStr}`,
              color: candleDelta >= 0 ? buyCellColor : sellCellColor,
            });
          }

          // Line 4: Max / Min Δ
          if (settings.showBarMaxMinDelta !== false) {
            const maxStr = `+${formatFootprintVolume(metrics.maxDelta)}`;
            const minStr = formatFootprintVolume(metrics.minDelta);
            lines.push({
              text: `MΔ: ${maxStr}/${minStr}`,
              color: isLight ? '#475569' : '#CBD5E1',
            });
          }

          // Line 5: Buy% / Sell%
          if (settings.showBarBuySellPct !== false) {
            lines.push({
              text: `B/S: ${metrics.buyPct}%/${metrics.sellPct}%`,
              color: metrics.buyPct >= metrics.sellPct ? buyCellColor : sellCellColor,
            });
          }

          // Line 6: COT Delta/Vol %
          if (settings.showBarDeltaPct !== false) {
            lines.push({
              text: `Δ%: ${metrics.deltaPct > 0 ? '+' : ''}${metrics.deltaPct}%`,
              color: metrics.deltaPct >= 0 ? buyCellColor : sellCellColor,
            });
          }

          // Line 7: Trade Count
          if (settings.showBarTradeCount === true && metrics.tradeCount > 0) {
            lines.push({
              text: `T: ${metrics.tradeCount}`,
              color: isLight ? '#64748B' : '#94A3B8',
            });
          }

          // Line 8: V
          if (settings.showBarTotalVolume !== false) {
            const valStr = formatFootprintVolume(totalVol);
            lines.push({
              text: `V: ${valStr}`,
              color: isLight ? '#0284C7' : '#38BDF8',
            });
          }

          if (lines.length > 0) {
            const statFontSize = settings.barStatsFontSize ?? 10;
            const lineHeight = statFontSize + 3.5;
            const stackHeight = lines.length * lineHeight;

            const highPrice = ohlcCandle
              ? ohlcCandle.high
              : fpCandle.levels.length > 0
                ? Math.max(...fpCandle.levels.map((l) => l.priceLevel)) + effectiveTickStep
                : null;
            const yWickTop = highPrice !== null ? mapPriceToY(highPrice) : null;

            if (yWickTop !== null) {
              let startY = yWickTop - stackHeight - 4;
              if (startY < 8) {
                startY = 8;
              }

              ctx.save();
              ctx.font = `600 ${statFontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'top';

              lines.forEach((line, idx) => {
                ctx.fillStyle = line.color;
                ctx.fillText(
                  line.text,
                  centerX,
                  startY + idx * lineHeight,
                  Math.max(colWidth * 2, 70),
                );
              });
              ctx.restore();
            }
          }

          // Stacked Imbalance Institutional Zones (highlighting consecutive buying or selling runs)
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

              // 1. Candle footprint cell highlight bounding box
              ctx.fillStyle = hexToRgba(zColor, zoneOpacity);
              ctx.fillRect(colLeft, zTop, colWidth, zHeight);

              ctx.strokeStyle = zColor;
              ctx.lineWidth = 1.8;
              strokeBox(ctx, colLeft + 0.5, zTop, colWidth - 1, zHeight);
            }
          }
        }

        // Per-candle Delta & Total Volume footer strip inside plot bottom margin
        if (showFooterDelta && h >= 64) {
          const footerTop = h - 22;
          const posDelta = metrics.candleDelta >= 0;
          const badgeBg = isLight
            ? 'rgba(241, 245, 249, 0.92)'
            : 'rgba(19, 23, 34, 0.88)';
          const badgeBorder = metrics.hasGapOrIncomplete
            ? 'rgba(245, 158, 11, 0.7)'
            : posDelta
              ? 'rgba(8, 153, 129, 0.55)'
              : 'rgba(242, 54, 69, 0.55)';
          ctx.fillStyle = badgeBg;
          ctx.fillRect(colLeft + 1, footerTop, colWidth - 2, 19);
          ctx.strokeStyle = badgeBorder;
          ctx.lineWidth = 1;
          strokeBox(ctx, colLeft + 1, footerTop, colWidth - 2, 19);

          ctx.font = `700 ${Math.max(8, settings.fontSize - 1)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.textAlign = 'center';
          ctx.fillStyle = posDelta ? '#10B981' : '#F23645';
          const deltaTxt = `${posDelta ? '+' : ''}${formatFootprintVolume(metrics.candleDelta)}`;
          ctx.fillText(deltaTxt, centerX, footerTop + 6, colWidth - 6);

          ctx.font = `${Math.max(8, settings.fontSize - 2)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.fillStyle = isLight ? '#475569' : '#94A3B8';
          ctx.fillText(
            `V ${formatFootprintVolume(metrics.totalVolume)}`,
            centerX,
            footerTop + 14.5,
            colWidth - 6,
          );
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

          // For active unmitigated nPOCs, draw an institutional tag pill at the right boundary
          if (!npoc.isMitigated && renderRight - renderLeft >= 20) {
            const tagText = `nPOC ${npoc.price.toFixed(priceDecimals)}`;
            ctx.font = 'bold 9px ui-monospace, "JetBrains Mono", Consolas, monospace';
            const textWidth = ctx.measureText(tagText).width;
            const pillW = textWidth + 8;
            const pillH = 14;
            const pillX = Math.min(w - pillW - 2, renderRight - pillW);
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

          const ubPriceCenter = ub.extreme === 'HIGH' ? ub.price + effectiveTickStep * 0.5 : ub.price + effectiveTickStep * 0.5;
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
      } finally {
        ctx.restore();
      }
    }, [active, appTheme, chartSettings, controllerRef, innerCandle, instrument?.pipSize, isReplayActive, plotBounds.height, plotBounds.width, replayMaxTimestampMs, settings]);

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
          metricsCacheRef.current.clear();
          scheduleDraw();
        },
        applyLiveUpdate: (event: FootprintLiveUpdateEvent) => {
          const changed = mergeLiveFootprintUpdate(candleMapRef.current, event, {
            maxCandles: 500,
          });
          if (changed) {
            metricsCacheRef.current.delete(event.candleOpenMs);
            scheduleDraw();
          }
          return changed;
        },
        clear: () => {
          candleMapRef.current.clear();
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
    const atrMultVal = settings.atrMultiplier ?? 1;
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

    const footprintLeftOffset = showBuySellButtons
      ? isPaperBuySellWidgetOpen
        ? 290
        : 85
      : 10;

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

        {/* Compact Footprint Telemetry + Visual Controls Bar */}
        <div
          className="footprint-hud-toolbar"
          data-testid="footprint-toolbar"
          style={{
            position: 'absolute',
            top: 8,
            left: (plotBounds.left || 0) + footprintLeftOffset,
            zIndex: 11,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '5px 10px',
            borderRadius: 7,
            background: appTheme === 'light' ? 'rgba(255, 255, 255, 0.95)' : 'rgba(12, 16, 24, 0.88)',
            backdropFilter: 'blur(12px)',
            border: appTheme === 'light' ? '1px solid #D1D4DC' : '1px solid rgba(255, 255, 255, 0.1)',
            fontSize: 11,
            fontFamily: 'var(--font-ui)',
            boxShadow: '0 4px 18px rgba(0, 0, 0, 0.45)',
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
              {settings.highlightPoc && latestMetrics.pocPriceLevel !== null && (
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

          {barSpacingNow < ((settings.styleMode ?? 'volume') === 'bid-ask' ? 48 : 28) && availabilityState.hasData && (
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

        {/* Visual Controls Popover */}
        {controlsOpen && (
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
                ? Math.min(popoverPos.y, typeof window !== 'undefined' ? Math.max(10, window.innerHeight - 560) : popoverPos.y)
                : 40,
              left: popoverPos
                ? Math.min(popoverPos.x, typeof window !== 'undefined' ? Math.max(10, window.innerWidth - 410) : popoverPos.x)
                : (plotBounds.left || 0) + 16,
              zIndex: 14,
              width: 'min(390px, calc(100vw - 32px))',
              maxHeight: 'min(560px, calc(100vh - 80px))',
              overflowY: 'auto',
              overscrollBehavior: 'contain',
              padding: '16px 18px',
              borderRadius: 8,
              background: appTheme === 'light' ? '#FFFFFF' : '#1E222D',
              border: appTheme === 'light' ? '1px solid #CBD5E1' : '1px solid #2A2E39',
              color: appTheme === 'light' ? '#0F172A' : '#E2E8F0',
              boxShadow: '0 12px 36px rgba(0, 0, 0, 0.42)',
              fontSize: 13,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            {/* Header: Draggable Grip Handle, Title, Reset, Close */}
            <div
              data-testid="footprint-controls-header"
              onMouseDown={handleHeaderMouseDown}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: isDragging ? 'grabbing' : 'grab',
                userSelect: 'none',
                paddingBottom: 8,
                borderBottom: appTheme === 'light' ? '1px solid #E2E8F0' : '1px solid #334155',
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <GripHorizontal size={17} color="#94A3B8" />
                <strong style={{ fontSize: 14.5 }}>Footprint Visual Controls</strong>
              </div>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  data-testid="footprint-controls-reset-btn"
                  onClick={onResetSettings}
                  style={{
                    background: 'transparent',
                    border: '1px solid #343C4E',
                    color: '#94A3B8',
                    borderRadius: 4,
                    fontSize: 11,
                    padding: '3px 8px',
                    cursor: 'pointer',
                  }}
                >
                  Reset
                </button>
                <button
                  type="button"
                  data-testid="footprint-controls-close-popover-btn"
                  onClick={() => setControlsOpen(false)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#94A3B8',
                    cursor: 'pointer',
                    padding: 2,
                    display: 'inline-flex',
                  }}
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {/* Style Mode: Volume / Bid-Ask / Delta */}
            <div style={{ display: 'flex', gap: 6 }}>
              {(
                [
                  { id: 'volume', label: 'Total Vol', testId: 'footprint-style-volume-btn' },
                  { id: 'bid-ask', label: 'Bid × Ask', testId: 'footprint-style-bidask-btn' },
                  { id: 'delta', label: 'Delta', testId: 'footprint-style-delta-btn' },
                ] as const
              ).map((opt) => {
                const isActive = (settings.styleMode ?? 'volume') === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={opt.testId}
                    onClick={() => onUpdateSettings({ styleMode: opt.id })}
                    style={{
                      flex: 1,
                      padding: '6px 8px',
                      borderRadius: 4,
                      border: isActive ? '1px solid #2962FF' : '1px solid #343C4E',
                      background: isActive ? 'rgba(41, 98, 255, 0.22)' : 'transparent',
                      color: 'inherit',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Cell Fill & Coloring */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 6,
                background: appTheme === 'light' ? '#F8FAFC' : 'rgba(255, 255, 255, 0.03)',
                border: appTheme === 'light' ? '1px solid #E2E8F0' : '1px solid rgba(255, 255, 255, 0.06)',
              }}
            >
              <div style={{ fontSize: 11.5, fontWeight: 600, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Cell Colors & Display
              </div>

              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                <span>Show Volume Cells</span>
                <input
                  type="checkbox"
                  data-testid="footprint-toggle-bid-ask"
                  checked={settings.showBidAskCells}
                  onChange={(e) => onUpdateSettings({ showBidAskCells: e.target.checked })}
                />
              </label>

              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                <span>Color Cells (Fill Background)</span>
                <input
                  type="checkbox"
                  data-testid="footprint-toggle-cell-color"
                  checked={settings.showCellColor !== false}
                  onChange={(e) => onUpdateSettings({ showCellColor: e.target.checked })}
                />
              </label>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span>Cell Fill Colors</span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, cursor: 'pointer' }}>
                    <span style={{ color: '#089981' }}>Buy</span>
                    <input
                      type="color"
                      data-testid="footprint-buy-color-input"
                      aria-label="Buy Cell Color"
                      title="Buy Cell Color"
                      value={settings.buyCellColor ?? '#089981'}
                      onChange={(e) => onUpdateSettings({ buyCellColor: e.target.value })}
                      style={{
                        width: 22,
                        height: 20,
                        padding: 0,
                        border: '1px solid #343C4E',
                        borderRadius: 3,
                        background: 'transparent',
                        cursor: 'pointer',
                      }}
                    />
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, cursor: 'pointer' }}>
                    <span style={{ color: '#F23645' }}>Sell</span>
                    <input
                      type="color"
                      data-testid="footprint-sell-color-input"
                      aria-label="Sell Cell Color"
                      title="Sell Cell Color"
                      value={settings.sellCellColor ?? '#F23645'}
                      onChange={(e) => onUpdateSettings({ sellCellColor: e.target.value })}
                      style={{
                        width: 22,
                        height: 20,
                        padding: 0,
                        border: '1px solid #343C4E',
                        borderRadius: 3,
                        background: 'transparent',
                        cursor: 'pointer',
                      }}
                    />
                  </label>
                </div>
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span>Cell Opacity</span>
                  <span>{Math.round(settings.cellOpacity * 100)}%</span>
                </span>
                <input
                  type="range"
                  data-testid="footprint-slider-opacity"
                  min={0.2}
                  max={1.0}
                  step={0.05}
                  value={settings.cellOpacity}
                  onChange={(e) => onUpdateSettings({ cellOpacity: Number(e.target.value) })}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span>Cell Font Size</span>
                  <span>{settings.fontSize}px</span>
                </span>
                <input
                  type="range"
                  data-testid="footprint-slider-font-size"
                  min={8}
                  max={14}
                  step={1}
                  value={settings.fontSize}
                  onChange={(e) => onUpdateSettings({ fontSize: Number(e.target.value) })}
                />
              </label>
            </div>

            {/* Bar Header Metrics (Above Candle) */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 6,
                background: appTheme === 'light' ? '#F8FAFC' : 'rgba(255, 255, 255, 0.03)',
                border: appTheme === 'light' ? '1px solid #E2E8F0' : '1px solid rgba(255, 255, 255, 0.06)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Metrics Above Candle
                </div>
                <input
                  type="checkbox"
                  data-testid="footprint-toggle-bar-header-stats"
                  checked={settings.showBarHeaderStats !== false}
                  onChange={(e) => onUpdateSettings({ showBarHeaderStats: e.target.checked })}
                />
              </div>

              {settings.showBarHeaderStats !== false && (
                <>
                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ color: '#089981', fontWeight: 600 }}>Cum Δ</span>
                      <span style={{ fontSize: 12, color: '#94A3B8' }}>(Cumulative Delta)</span>
                    </span>
                    <input
                      type="checkbox"
                      data-testid="footprint-toggle-bar-cvd"
                      checked={settings.showBarCvd !== false}
                      onChange={(e) => onUpdateSettings({ showBarCvd: e.target.checked })}
                    />
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ color: '#089981', fontWeight: 600 }}>Δ Ch</span>
                      <span style={{ fontSize: 12, color: '#94A3B8' }}>(Delta Change per bar)</span>
                    </span>
                    <input
                      type="checkbox"
                      data-testid="footprint-toggle-bar-delta-change"
                      checked={settings.showBarDeltaChange !== false}
                      onChange={(e) => onUpdateSettings({ showBarDeltaChange: e.target.checked })}
                    />
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ color: '#089981', fontWeight: 600 }}>Δ</span>
                      <span style={{ fontSize: 12, color: '#94A3B8' }}>(Bar Delta)</span>
                    </span>
                    <input
                      type="checkbox"
                      data-testid="footprint-toggle-bar-delta"
                      checked={settings.showBarDelta !== false}
                      onChange={(e) => onUpdateSettings({ showBarDelta: e.target.checked })}
                    />
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ color: '#38BDF8', fontWeight: 600 }}>V</span>
                      <span style={{ fontSize: 12, color: '#94A3B8' }}>(Total Volume)</span>
                    </span>
                    <input
                      type="checkbox"
                      data-testid="footprint-toggle-bar-total-volume"
                      checked={settings.showBarTotalVolume !== false}
                      onChange={(e) => onUpdateSettings({ showBarTotalVolume: e.target.checked })}
                    />
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ color: '#CBD5E1', fontWeight: 600 }}>MΔ</span>
                      <span style={{ fontSize: 12, color: '#94A3B8' }}>(Max / Min Delta)</span>
                    </span>
                    <input
                      type="checkbox"
                      data-testid="footprint-toggle-bar-maxmin-delta"
                      checked={settings.showBarMaxMinDelta !== false}
                      onChange={(e) => onUpdateSettings({ showBarMaxMinDelta: e.target.checked })}
                    />
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ color: '#089981', fontWeight: 600 }}>B/S%</span>
                      <span style={{ fontSize: 12, color: '#94A3B8' }}>(Buy% / Sell%)</span>
                    </span>
                    <input
                      type="checkbox"
                      data-testid="footprint-toggle-bar-buysell-pct"
                      checked={settings.showBarBuySellPct !== false}
                      onChange={(e) => onUpdateSettings({ showBarBuySellPct: e.target.checked })}
                    />
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ color: '#089981', fontWeight: 600 }}>Δ%</span>
                      <span style={{ fontSize: 12, color: '#94A3B8' }}>(Delta / Vol COT)</span>
                    </span>
                    <input
                      type="checkbox"
                      data-testid="footprint-toggle-bar-delta-pct"
                      checked={settings.showBarDeltaPct !== false}
                      onChange={(e) => onUpdateSettings({ showBarDeltaPct: e.target.checked })}
                    />
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ color: '#94A3B8', fontWeight: 600 }}>T</span>
                      <span style={{ fontSize: 12, color: '#94A3B8' }}>(Trade Count)</span>
                    </span>
                    <input
                      type="checkbox"
                      data-testid="footprint-toggle-bar-trade-count"
                      checked={settings.showBarTradeCount === true}
                      onChange={(e) => onUpdateSettings({ showBarTradeCount: e.target.checked })}
                    />
                  </label>

                  <label style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 2 }}>
                    <span style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                      <span>Metrics Font Size</span>
                      <span>{settings.barStatsFontSize ?? 10}px</span>
                    </span>
                    <input
                      type="range"
                      data-testid="footprint-slider-bar-stats-font-size"
                      min={8}
                      max={16}
                      step={1}
                      value={settings.barStatsFontSize ?? 10}
                      onChange={(e) => onUpdateSettings({ barStatsFontSize: Number(e.target.value) })}
                    />
                  </label>
                </>
              )}
            </div>

            {/* Imbalance & POC */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 6,
                background: appTheme === 'light' ? '#F8FAFC' : 'rgba(255, 255, 255, 0.03)',
                border: appTheme === 'light' ? '1px solid #E2E8F0' : '1px solid rgba(255, 255, 255, 0.06)',
              }}
            >
              <div style={{ fontSize: 11.5, fontWeight: 600, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Imbalance & POC Highlight
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ flex: 1 }}>Imbalance Highlight</span>
                <input
                  type="color"
                  data-testid="footprint-bid-imb-color-input"
                  title="Bid (Sell) Imbalance Color"
                  aria-label="Bid Imbalance Color"
                  value={settings.bidImbalanceColor ?? '#FF6B78'}
                  onChange={(e) => onUpdateSettings({ bidImbalanceColor: e.target.value })}
                  style={{
                    width: 22,
                    height: 20,
                    padding: 0,
                    border: '1px solid #343C4E',
                    borderRadius: 3,
                    background: 'transparent',
                    cursor: 'pointer',
                  }}
                />
                <input
                  type="color"
                  data-testid="footprint-ask-imb-color-input"
                  title="Ask (Buy) Imbalance Color"
                  aria-label="Ask Imbalance Color"
                  value={settings.askImbalanceColor ?? '#2DD4BF'}
                  onChange={(e) => onUpdateSettings({ askImbalanceColor: e.target.value })}
                  style={{
                    width: 22,
                    height: 20,
                    padding: 0,
                    border: '1px solid #343C4E',
                    borderRadius: 3,
                    background: 'transparent',
                    cursor: 'pointer',
                  }}
                />
                <input
                  type="checkbox"
                  data-testid="footprint-toggle-imbalance"
                  checked={settings.highlightImbalance}
                  onChange={(e) => onUpdateSettings({ highlightImbalance: e.target.checked })}
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>Imbalance Ratio</span>
                <select
                  data-testid="footprint-select-imbalance-ratio"
                  value={settings.imbalanceRatio}
                  onChange={(e) => onUpdateSettings({ imbalanceRatio: Number(e.target.value) })}
                  style={{
                    background: appTheme === 'light' ? '#F8FAFC' : '#131722',
                    color: 'inherit',
                    border: '1px solid #343C4E',
                    borderRadius: 4,
                    padding: '3px 8px',
                    fontSize: 12,
                  }}
                >
                  {IMBALANCE_RATIO_OPTIONS.map((r) => (
                    <option key={r} value={r}>
                      {r.toFixed(1)}x ({Math.round(r * 100)}%)
                    </option>
                  ))}
                </select>
              </label>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ flex: 1 }}>Highlight POC</span>
                <input
                  type="color"
                  data-testid="footprint-poc-color-input"
                  title="POC Highlight Color"
                  aria-label="POC Highlight Color"
                  value={settings.pocColor ?? '#FACC15'}
                  onChange={(e) => onUpdateSettings({ pocColor: e.target.value })}
                  style={{
                    width: 22,
                    height: 20,
                    padding: 0,
                    border: '1px solid #343C4E',
                    borderRadius: 3,
                    background: 'transparent',
                    cursor: 'pointer',
                  }}
                />
                <input
                  type="checkbox"
                  data-testid="footprint-toggle-poc"
                  checked={settings.highlightPoc}
                  onChange={(e) => onUpdateSettings({ highlightPoc: e.target.checked })}
                />
              </div>
            </div>

            {/* Stacked Imbalances (ATAS-Grade Institutional Zones) */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '8px 10px',
                borderRadius: 6,
                background: appTheme === 'light' ? 'rgba(0, 0, 0, 0.03)' : 'rgba(255, 255, 255, 0.03)',
                border: appTheme === 'light' ? '1px solid #E2E8F0' : '1px solid #343C4E',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontWeight: 600, fontSize: 12 }}>Stacked Imbalances</span>
                <input
                  type="checkbox"
                  data-testid="footprint-toggle-stacked-imbalance"
                  checked={settings.highlightStackedImbalance ?? true}
                  onChange={(e) => onUpdateSettings({ highlightStackedImbalance: e.target.checked })}
                />
              </div>

              {(settings.highlightStackedImbalance ?? true) && (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontSize: 11, color: appTheme === 'light' ? '#64748B' : '#94A3B8' }}>Min Consecutive</span>
                    <div style={{ display: 'inline-flex', gap: 4 }}>
                      {[2, 3, 4, 5].map((count) => {
                        const isCurrent = (settings.stackedImbalanceMinLevels ?? 3) === count;
                        return (
                          <button
                            key={count}
                            type="button"
                            data-testid={`footprint-stacked-levels-${count}`}
                            onClick={() => onUpdateSettings({ stackedImbalanceMinLevels: count })}
                            style={{
                              padding: '2px 7px',
                              borderRadius: 4,
                              border: isCurrent ? '1px solid #2962FF' : '1px solid #343C4E',
                              background: isCurrent ? 'rgba(41, 98, 255, 0.25)' : 'transparent',
                              color: 'inherit',
                              fontSize: 11,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            {count}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: 11 }}>
                    <span style={{ color: appTheme === 'light' ? '#64748B' : '#94A3B8' }}>Extend S/R Zones</span>
                    <input
                      type="checkbox"
                      data-testid="footprint-toggle-extend-stacked"
                      checked={settings.extendStackedZones ?? true}
                      onChange={(e) => onUpdateSettings({ extendStackedZones: e.target.checked })}
                    />
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: 11 }}>
                    <span style={{ color: appTheme === 'light' ? '#64748B' : '#94A3B8' }}>Unmitigated Only</span>
                    <input
                      type="checkbox"
                      data-testid="footprint-toggle-unmitigated-only"
                      checked={settings.unmitigatedZonesOnly ?? false}
                      onChange={(e) => onUpdateSettings({ unmitigatedZonesOnly: e.target.checked })}
                    />
                  </label>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 11 }}>
                    <span style={{ color: appTheme === 'light' ? '#64748B' : '#94A3B8' }}>Colors (Buy / Sell)</span>
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      <input
                        type="color"
                        data-testid="footprint-stacked-buy-color"
                        title="Stacked Buy Color"
                        value={settings.stackedBuyColor ?? '#089981'}
                        onChange={(e) => onUpdateSettings({ stackedBuyColor: e.target.value })}
                        style={{ width: 20, height: 18, padding: 0, border: '1px solid #343C4E', borderRadius: 3, background: 'transparent', cursor: 'pointer' }}
                      />
                      <input
                        type="color"
                        data-testid="footprint-stacked-sell-color"
                        title="Stacked Sell Color"
                        value={settings.stackedSellColor ?? '#F23645'}
                        onChange={(e) => onUpdateSettings({ stackedSellColor: e.target.value })}
                        style={{ width: 20, height: 18, padding: 0, border: '1px solid #343C4E', borderRadius: 3, background: 'transparent', cursor: 'pointer' }}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Naked POC (nPOC / Virgin POC) */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '8px 10px',
                borderRadius: 6,
                background: appTheme === 'light' ? 'rgba(0, 0, 0, 0.03)' : 'rgba(255, 255, 255, 0.03)',
                border: appTheme === 'light' ? '1px solid #E2E8F0' : '1px solid #343C4E',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontWeight: 600, fontSize: 12 }}>Naked POC (nPOC)</span>
                <input
                  type="checkbox"
                  data-testid="footprint-toggle-naked-poc"
                  checked={settings.showNakedPoc ?? true}
                  onChange={(e) => onUpdateSettings({ showNakedPoc: e.target.checked })}
                />
              </div>

              {(settings.showNakedPoc ?? true) && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 11 }}>
                  <span style={{ color: appTheme === 'light' ? '#64748B' : '#94A3B8' }}>Line Color</span>
                  <input
                    type="color"
                    data-testid="footprint-naked-poc-color"
                    title="Naked POC Line Color"
                    value={settings.nakedPocColor ?? '#F59E0B'}
                    onChange={(e) => onUpdateSettings({ nakedPocColor: e.target.value })}
                    style={{ width: 20, height: 18, padding: 0, border: '1px solid #343C4E', borderRadius: 3, background: 'transparent', cursor: 'pointer' }}
                  />
                </div>
              )}
            </div>

            {/* Auction Signals: Unfinished Business, Absorption, Exhaustion, LVN */}
            <div
              data-testid="footprint-auction-signals-card"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
                padding: '8px 10px',
                borderRadius: 6,
                background: appTheme === 'light' ? 'rgba(0, 0, 0, 0.03)' : 'rgba(255, 255, 255, 0.03)',
                border: appTheme === 'light' ? '1px solid #E2E8F0' : '1px solid #343C4E',
              }}
            >
              <div style={{ fontSize: 11.5, fontWeight: 600, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Auction Signals (Pro)
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ flex: 1 }}>Unfinished Business (UB)</span>
                <input
                  type="color"
                  data-testid="footprint-unfinished-color"
                  title="Unfinished Business Line Color"
                  value={settings.unfinishedBusinessColor ?? '#A855F7'}
                  onChange={(e) => onUpdateSettings({ unfinishedBusinessColor: e.target.value })}
                  style={{ width: 20, height: 18, padding: 0, border: '1px solid #343C4E', borderRadius: 3, background: 'transparent', cursor: 'pointer' }}
                />
                <input
                  type="checkbox"
                  data-testid="footprint-toggle-unfinished-business"
                  checked={settings.showUnfinishedBusiness ?? true}
                  onChange={(e) => onUpdateSettings({ showUnfinishedBusiness: e.target.checked })}
                />
              </div>

              {(settings.showUnfinishedBusiness ?? true) && (
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: 11 }}>
                  <span style={{ color: appTheme === 'light' ? '#64748B' : '#94A3B8' }}>Unmitigated UB Only</span>
                  <input
                    type="checkbox"
                    data-testid="footprint-toggle-ub-unmitigated"
                    checked={settings.unmitigatedUnfinishedOnly ?? true}
                    onChange={(e) => onUpdateSettings({ unmitigatedUnfinishedOnly: e.target.checked })}
                  />
                </label>
              )}

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ flex: 1 }}>Absorption (ABS)</span>
                <input
                  type="color"
                  data-testid="footprint-absorption-color"
                  title="Absorption Signal Color"
                  value={settings.absorptionColor ?? '#F97316'}
                  onChange={(e) => onUpdateSettings({ absorptionColor: e.target.value })}
                  style={{ width: 20, height: 18, padding: 0, border: '1px solid #343C4E', borderRadius: 3, background: 'transparent', cursor: 'pointer' }}
                />
                <input
                  type="checkbox"
                  data-testid="footprint-toggle-absorption"
                  checked={settings.showAbsorptionZones ?? true}
                  onChange={(e) => onUpdateSettings({ showAbsorptionZones: e.target.checked })}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ flex: 1 }}>Exhaustion Prints (EXH)</span>
                <input
                  type="color"
                  data-testid="footprint-exhaustion-color"
                  title="Exhaustion Print Color"
                  value={settings.exhaustionColor ?? '#06B6D4'}
                  onChange={(e) => onUpdateSettings({ exhaustionColor: e.target.value })}
                  style={{ width: 20, height: 18, padding: 0, border: '1px solid #343C4E', borderRadius: 3, background: 'transparent', cursor: 'pointer' }}
                />
                <input
                  type="checkbox"
                  data-testid="footprint-toggle-exhaustion"
                  checked={settings.showExhaustionPrints ?? true}
                  onChange={(e) => onUpdateSettings({ showExhaustionPrints: e.target.checked })}
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                <span>Single-Print / LVN Nodes</span>
                <input
                  type="checkbox"
                  data-testid="footprint-toggle-single-print"
                  checked={settings.showSinglePrintNodes ?? true}
                  onChange={(e) => onUpdateSettings({ showSinglePrintNodes: e.target.checked })}
                />
              </label>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
              <span>Candle Delta Footer Strip</span>
              <input
                type="checkbox"
                data-testid="footprint-toggle-delta"
                checked={settings.showDelta}
                onChange={(e) => onUpdateSettings({ showDelta: e.target.checked })}
              />
            </label>

            {/* Block Size & Grouping */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>Block Size</span>
                <span style={{ fontSize: 10, color: '#94A3B8', fontFamily: 'var(--font-ui)' }}>
                  Step: {resolvedStepForUi}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 5 }}>
                {(
                  [
                    { id: 'auto', label: 'Auto', testId: 'footprint-blocksize-auto-btn' },
                    { id: 'manual', label: 'Manual', testId: 'footprint-blocksize-manual-btn' },
                    { id: 'atr', label: 'ATR (1×14)', testId: 'footprint-blocksize-atr-btn' },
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
                        flex: 1,
                        padding: '5px 6px',
                        borderRadius: 4,
                        border: isActive ? '1px solid #2962FF' : '1px solid #343C4E',
                        background: isActive ? 'rgba(41, 98, 255, 0.22)' : 'transparent',
                        color: 'inherit',
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {opt.id === 'atr' && (atrMultVal !== 1 || atrPeriodVal !== 14)
                        ? `ATR (${atrMultVal}×${atrPeriodVal})`
                        : opt.label}
                    </button>
                  );
                })}
              </div>

              {blockSizeMode === 'auto' && (
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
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
                      background: appTheme === 'light' ? '#F8FAFC' : '#131722',
                      color: 'inherit',
                      border: '1px solid #343C4E',
                      borderRadius: 4,
                      padding: '3px 8px',
                      fontSize: 12,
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
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>Manual Size</span>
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
                      width: 100,
                      background: appTheme === 'light' ? '#F8FAFC' : '#131722',
                      color: 'inherit',
                      border: '1px solid #343C4E',
                      borderRadius: 4,
                      padding: '3px 8px',
                      fontSize: 12,
                      fontFamily: 'var(--font-ui)',
                      textAlign: 'right',
                    }}
                  />
                </label>
              )}

              {blockSizeMode === 'atr' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 12 }}>ATR Formula</span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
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
                        onBlur={() => {
                          setAtrMultDraft(String(settings.atrMultiplier ?? 1));
                        }}
                        style={{
                          width: 60,
                          background: appTheme === 'light' ? '#F8FAFC' : '#131722',
                          color: 'inherit',
                          border: '1px solid #343C4E',
                          borderRadius: 4,
                          padding: '4px 7px',
                          fontSize: 12,
                          fontFamily: 'var(--font-ui)',
                          textAlign: 'right',
                        }}
                      />
                      <span>×</span>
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
                        onBlur={() => {
                          setAtrPeriodDraft(String(settings.atrPeriod ?? 14));
                        }}
                        style={{
                          width: 60,
                          background: appTheme === 'light' ? '#F8FAFC' : '#131722',
                          color: 'inherit',
                          border: '1px solid #343C4E',
                          borderRadius: 4,
                          padding: '4px 7px',
                          fontSize: 12,
                          fontFamily: 'var(--font-ui)',
                          textAlign: 'right',
                        }}
                      />
                    </div>
                  </div>
                  {!hasEnoughAtrBars && hudCandles.length > 0 && (
                    <span style={{ fontSize: 10.5, color: '#F59E0B' }}>
                      Need ≥ {atrPeriodVal} bars for ATR (falling back to Auto)
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

      </>
    );
  },
);
