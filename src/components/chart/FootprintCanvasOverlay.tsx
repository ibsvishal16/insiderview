import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { GripHorizontal, Settings, X, ZoomIn } from 'lucide-react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { hexToRgba } from '../../chart-engine/chart-settings';
import {
  computeCandleOrderFlowMetrics,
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
  Timeframe,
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

/**
 * Draw a solid OHLC vertical candle body spine + high-low wick at `spineLeft` (`spineW` px wide).
 * Used at the left edge for Total Volume / Delta footprints and in the exact center for Bid × Ask.
 */
function drawCandleOhlcSpine(
  ctx: CanvasRenderingContext2D,
  priceToY: (price: number) => number | null,
  candle: CanonicalCandle,
  spineLeft: number,
  spineW: number,
): void {
  const yOpen = priceToY(candle.open);
  const yClose = priceToY(candle.close);
  const yHigh = priceToY(candle.high);
  const yLow = priceToY(candle.low);
  const isUp = candle.close >= candle.open;
  const color = isUp ? '#089981' : '#F23645';
  const cx = spineLeft + spineW * 0.5;
  if (yHigh !== null && yLow !== null) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(cx, yHigh);
    ctx.lineTo(cx, yLow);
    ctx.stroke();
  }
  if (yOpen !== null && yClose !== null) {
    const bodyTop = Math.min(yOpen, yClose);
    const bodyH = Math.max(2, Math.abs(yClose - yOpen));
    ctx.fillStyle = color;
    ctx.fillRect(spineLeft, bodyTop, spineW, bodyH);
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
    const [popoverPos, setPopoverPos] = useState<{ x: number; y: number } | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    const dragStartRef = useRef<{ mouseX: number; mouseY: number; startX: number; startY: number } | null>(null);
    const [atrMultDraft, setAtrMultDraft] = useState(String(settings.atrMultiplier ?? 1));
    const [atrPeriodDraft, setAtrPeriodDraft] = useState(String(settings.atrPeriod ?? 14));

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

    // Close Visual Controls box cleanly when clicking anywhere outside (including on the chart canvas)
    useEffect(() => {
      if (!controlsOpen) return;
      const handleOutsidePointerDown = (ev: MouseEvent) => {
        if (dragStartRef.current) return;
        const target = ev.target as Node | null;
        if (!target) return;
        if (popoverRef.current?.contains(target)) return;
        if (controlsBtnRef.current?.contains(target)) return;
        setControlsOpen(false);
      };
      window.addEventListener('mousedown', handleOutsidePointerDown, true);
      return () => {
        window.removeEventListener('mousedown', handleOutsidePointerDown, true);
      };
    }, [controlsOpen]);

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

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const fpMap = candleMapRef.current;
      if (fpMap.size === 0) return;

      const barSpacing = ctrl.getBarSpacing();
      const colWidth = Math.max(4, Math.min(180, barSpacing * 0.92));
      const validCandles: readonly CanonicalCandle[] = ctrl.getValidCandles();
      const ohlcByOpenMs = new Map<number, CanonicalCandle>();
      const ohlcBySec = new Map<number, CanonicalCandle>();
      for (const c of validCandles) {
        ohlcByOpenMs.set(c.openTimeMs, c);
        ohlcBySec.set(Math.floor(c.openTimeMs / 1000), c);
      }

      // Collect visible footprint candles strictly inside active horizontal viewport bounds
      const visibleEntries: Array<{ fp: FootprintCandle; centerX: number }> = [];
      let samplePrice: number | null =
        validCandles.length > 0 ? validCandles[validCandles.length - 1].close : null;
      let sampleTickSize = instrument?.pipSize && instrument.pipSize > 0 ? instrument.pipSize : 0.01;

      for (const fp of fpMap.values()) {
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

      if (visibleEntries.length === 0) return;
      visibleEntries.sort((a, b) => a.fp.candleOpenMs - b.fp.candleOpenMs);
      if (samplePrice === null && visibleEntries[0].fp.levels.length > 0) {
        samplePrice = visibleEntries[0].fp.levels[0].priceLevel;
      }

      // Pre-compute running Cumulative Delta (CVD) and Delta Change (Δ Ch) across all loaded candles
      const sortedAllFp = Array.from(fpMap.values()).sort(
        (a, b) => a.candleOpenMs - b.candleOpenMs,
      );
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

      const sharedMapper = ctrl.getPriceCoordinateMapper(
        instrument?.id || selectedSymbol || 'UNKNOWN',
        0,
      );
      const mapPriceToY = sharedMapper
        ? sharedMapper.priceToChartY
        : (p: number) => ctrl.priceToCoordinate(p);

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
      const pocColor = settings.pocColor ?? '#F59E0B';
      const bidImbColor = settings.bidImbalanceColor ?? '#FF6B78';
      const askImbColor = settings.askImbalanceColor ?? '#2DD4BF';
      const showCellColor = settings.showCellColor !== false;
      const buyCellColor = settings.buyCellColor ?? '#089981';
      const sellCellColor = settings.sellCellColor ?? '#F23645';
      const showNumericLabels =
        settings.showBidAskCells && colWidth >= (isRightSideProfile ? 24 : 46);
      const showFooterDelta = settings.showDelta && colWidth >= 26;
      const metricsKeySuffix = `${effectiveTickStep}:${settings.imbalanceRatio}:${settings.imbalanceMinVolume}`;

      const spineColor = isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(203, 213, 225, 0.22)';
      const textMain = isLight ? '#0F172A' : '#F8FAFC';

      ctx.textBaseline = 'middle';

      for (const { fp: fpCandle, centerX } of visibleEntries) {

        const cached = metricsCacheRef.current.get(fpCandle.candleOpenMs);
        let metrics: FootprintCandleMetrics;
        if (
          cached &&
          cached.updatedAtMs === fpCandle.updatedAtMs &&
          cached.key === metricsKeySuffix
        ) {
          metrics = cached.metrics;
        } else {
          metrics = computeCandleOrderFlowMetrics(fpCandle, {
            tickStep: effectiveTickStep,
            imbalanceRatio: settings.imbalanceRatio,
            imbalanceMinVolume: settings.imbalanceMinVolume,
          });
          metricsCacheRef.current.set(fpCandle.candleOpenMs, {
            updatedAtMs: fpCandle.updatedAtMs,
            key: metricsKeySuffix,
            metrics,
          });
        }

        const colLeft = centerX - colWidth * 0.5;
        const colRight = centerX + colWidth * 0.5;
        const ohlcCandle =
          ohlcByOpenMs.get(fpCandle.candleOpenMs) ??
          ohlcBySec.get(Math.floor(fpCandle.candleOpenMs / 1000));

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
          const spineW = ohlcCandle ? Math.max(2.5, Math.min(4.5, colWidth * 0.085)) : 0;
          const cellLeft = ohlcCandle ? colLeft + spineW + 1 : colLeft;
          const cellW = Math.max(3, colRight - cellLeft);
          const isDeltaMode = styleMode === 'delta';
          const peakMetric = metrics.levels.reduce(
            (m, lv) => Math.max(m, isDeltaMode ? Math.abs(lv.delta) : lv.totalVolume),
            1e-9,
          );

          if (ohlcCandle) {
            drawCandleOhlcSpine(ctx, mapPriceToY, ohlcCandle, colLeft, spineW);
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
            const drawTop = rowTop + 0.5;
            const drawH = Math.max(1.5, rawH - 0.8);
            const metricVal = isDeltaMode ? Math.abs(lv.delta) : lv.totalVolume;
            const intensity = Math.max(0, Math.min(1, metricVal / peakMetric));

            if (settings.showBidAskCells) {
              const alpha = Math.min(
                0.96,
                (0.24 + intensity * 0.68) * settings.cellOpacity,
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
          // Bid × Ask style: OHLC candle in the MIDDLE, Bid on LEFT side, Ask on RIGHT side
          const spineW = ohlcCandle ? Math.max(3, Math.min(5.5, colWidth * 0.095)) : 1;
          const spineLeft = centerX - spineW * 0.5;
          const leftBound = spineLeft - 1;
          const rightStart = spineLeft + spineW + 1;
          const sideW = Math.max(2, (colWidth - spineW - 2) * 0.5);

          if (ohlcCandle) {
            drawCandleOhlcSpine(ctx, mapPriceToY, ohlcCandle, spineLeft, spineW);
          } else if (showNumericLabels) {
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
            const drawTop = rowTop + 0.5;
            const drawH = Math.max(1.5, rawH - 1);

            if (settings.showBidAskCells) {
              // Left side of middle candle: Bid volume (selling aggressors)
              if (lv.bidVolume > 0) {
                const bidAlpha = Math.min(
                  0.92,
                  (0.22 + lv.bidIntensity * 0.62) * settings.cellOpacity,
                );
                const barW = Math.max(2, sideW * (0.28 + lv.bidIntensity * 0.72));
                if (showCellColor) {
                  ctx.fillStyle = hexToRgba(sellCellColor, bidAlpha);
                  ctx.fillRect(leftBound - barW, drawTop, barW, drawH);
                }

                ctx.strokeStyle = isLight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(0, 0, 0, 0.35)';
                ctx.lineWidth = 0.5;
                ctx.strokeRect(leftBound - barW, drawTop, barW, drawH);

                if (settings.highlightImbalance && lv.isBidImbalance) {
                  ctx.strokeStyle = bidImbColor;
                  ctx.lineWidth = 1.4;
                  strokeBox(ctx, colLeft + 0.5, drawTop, Math.max(2, leftBound - colLeft - 0.5), drawH);
                }
              }

              // Right side of middle candle: Ask volume (buying aggressors)
              if (lv.askVolume > 0) {
                const askAlpha = Math.min(
                  0.92,
                  (0.22 + lv.askIntensity * 0.62) * settings.cellOpacity,
                );
                const barW = Math.max(2, sideW * (0.28 + lv.askIntensity * 0.72));
                if (showCellColor) {
                  ctx.fillStyle = hexToRgba(buyCellColor, askAlpha);
                  ctx.fillRect(rightStart, drawTop, barW, drawH);
                }

                ctx.strokeStyle = isLight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(0, 0, 0, 0.35)';
                ctx.lineWidth = 0.5;
                ctx.strokeRect(rightStart, drawTop, barW, drawH);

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
        }

        // Draw Bar Header Metrics above the top of the candle wick (Cum Δ, Δ Ch, Δ, V)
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

          // Line 4: V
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

      // Draw OHLC spine (and inner-candle outline) for visible candles that lack footprint clusters
      const renderedSecSet = new Set<number>();
      for (const { fp } of visibleEntries) {
        renderedSecSet.add(Math.floor(fp.candleOpenMs / 1000));
      }
      for (const c of validCandles) {
        const timeSec = Math.floor(c.openTimeMs / 1000);
        if (renderedSecSet.has(timeSec)) continue;
        const cx = ctrl.timeToCoordinate(timeSec);
        if (cx === null || cx + colWidth * 0.5 < 0 || cx - colWidth * 0.5 > w) {
          continue;
        }
        const spineW = isRightSideProfile
          ? Math.max(2.5, Math.min(4.5, colWidth * 0.085))
          : Math.max(3, Math.min(5.5, colWidth * 0.095));
        const spineLeft = isRightSideProfile
          ? cx - colWidth * 0.5
          : cx - spineW * 0.5;
        drawCandleOhlcSpine(ctx, mapPriceToY, c, spineLeft, spineW);
      }
    }, [active, appTheme, controllerRef, innerCandle, instrument?.pipSize, plotBounds.height, plotBounds.width, settings]);

    const scheduleDraw = useCallback(() => {
      if (rafIdRef.current !== 0) return;
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafIdRef.current = window.requestAnimationFrame(() => {
          drawCanvas();
        });
      } else {
        drawCanvas();
      }
    }, [drawCanvas]);

    useEffect(() => {
      scheduleDraw();
      return () => {
        if (rafIdRef.current !== 0 && typeof window !== 'undefined') {
          window.cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = 0;
        }
      };
    }, [scheduleDraw]);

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
        requestDraw: scheduleDraw,
      }),
      [scheduleDraw],
    );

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
        })
      : null;

    const manualStepDisplay =
      settings.manualBlockSize && settings.manualBlockSize > 0
        ? settings.manualBlockSize
        : resolvedStepForUi;

    const barSpacingNow = controllerRef.current?.getBarSpacing() ?? 8;
    const badgeColor =
      availabilityState.kind === 'UNSUPPORTED_INSTRUMENT' || availabilityState.kind === 'UNAVAILABLE_EMPTY'
        ? '#F59E0B'
        : availabilityState.kind === 'PARTIAL_GAP'
          ? '#F59E0B'
          : '#10B981';

    return (
      <>
        <canvas
          ref={canvasRef}
          data-testid="footprint-canvas-overlay"
          style={{
            position: 'absolute',
            left: `${plotBounds.left}px`,
            top: `${plotBounds.top}px`,
            width: plotBounds.width > 0 ? `${plotBounds.width}px` : '100%',
            height: plotBounds.height > 0 ? `${plotBounds.height}px` : '100%',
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
            left: (plotBounds.left || 0) + 10,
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
            fontFamily: 'var(--font-mono)',
            boxShadow: '0 4px 18px rgba(0, 0, 0, 0.45)',
          }}
        >
          <span
            data-testid="footprint-availability-badge"
            title={availabilityState.message}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              color: badgeColor,
              fontWeight: 700,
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
            {innerCandle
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
                    : 'FOOTPRINT LIVE'}
          </span>

          {latestMetrics && (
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
                <span data-testid="footprint-poc-value" style={{ color: settings.pocColor ?? '#F59E0B' }}>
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
            ref={controlsBtnRef}
            type="button"
            data-testid="footprint-controls-btn"
            aria-label="Footprint Visual Controls"
            title="Footprint Visual Controls"
            onClick={() => setControlsOpen((v) => !v)}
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

        {/* Visual Controls Popover */}
        {controlsOpen && (
          <div
            ref={popoverRef}
            data-testid="footprint-controls-popover"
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
                      fontWeight: isActive ? 600 : 500,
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
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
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
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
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
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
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
                  value={settings.pocColor ?? '#F59E0B'}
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
                <span style={{ fontSize: 10, color: '#94A3B8', fontFamily: 'var(--font-mono)' }}>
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
                        fontWeight: isActive ? 600 : 500,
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
                      fontFamily: 'var(--font-mono)',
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
                          fontFamily: 'var(--font-mono)',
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
                          fontFamily: 'var(--font-mono)',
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

        {/* Honest Empty / Unavailable / Limitation Notice Banner (non-blocking) */}
        {(availabilityState.kind === 'UNSUPPORTED_INSTRUMENT' ||
          availabilityState.kind === 'UNAVAILABLE_EMPTY' ||
          error) && (
          <div
            data-testid="footprint-empty-banner"
            style={{
              position: 'absolute',
              bottom: 66,
              left: (plotBounds.left || 0) + 12,
              zIndex: 9,
              maxWidth: 460,
              padding: '7px 10px',
              borderRadius: 6,
              background: appTheme === 'light' ? 'rgba(255, 251, 235, 0.95)' : 'rgba(30, 34, 45, 0.92)',
              border: '1px solid rgba(245, 158, 11, 0.55)',
              color: appTheme === 'light' ? '#92400E' : '#FCD34D',
              fontSize: 11,
              lineHeight: 1.4,
              pointerEvents: 'none',
            }}
          >
            <strong>
              {selectedSymbol} ({timeframe}) Footprint:
            </strong>{' '}
            {error || availabilityState.message}
          </div>
        )}
      </>
    );
  },
);
