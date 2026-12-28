/**
 * High-DPI Crisp Canvas2D Renderers for Insiderview Native Chart Engine.
 *
 * Features:
 * - Slim TradingView candlestick body width (`barSpacingReducingCoeff = 0.34`, min 3px parity)
 * - Razor-sharp 1px hairline wicks (`Math.max(1, Math.round(dpr))`) with odd/even body parity centering
 * - OHLC Bars, Line, Area (gradient fill), Baseline (dual top/bottom fill), Histogram
 * - Price lines + non-overlapping right/left axis pills + last-value tags + Series Markers
 * - Separate Top-Layer renderer for 120 FPS crosshair + axis labels without redrawing candles
 */

import type { ChartPane } from './pane';
import type { PriceScaleModel } from './price-scale';
import type { SeriesModel } from './series';
import type { TimeScaleModel } from './time-scale';
import type { WebGL2RectBatchRenderer } from './webgl2-rect-renderer';
import {
  ColorType,
  CrosshairMode,
  LineStyle,
  type ChartOptions,
  type ChartRenderContext,
  type ChartRenderHook,
  type SeriesType,
} from './types';

export interface CrosshairRenderState {
  visible: boolean;
  x: number; // CSS px relative to plotLeft
  y: number; // CSS px relative to pane top
  paneIndex: number;
  timeSec: number | null;
  price: number | null;
}

export interface RenderMainLayerResult {
  lodColumnsRendered: number;
}

export interface CandlePixelLodColumn {
  pxCol: number;
  centerCssX: number;
  firstOpen: number;
  lastClose: number;
  maxHigh: number;
  minLow: number;
  isUp: boolean;
  barCount: number;
  firstIdx: number;
  lastIdx: number;
  colorOverride?: string;
  wickColorOverride?: string;
  borderColorOverride?: string;
}

/**
 * Snap a CSS coordinate so a crisp 1px physical stroke lands centered on a physical pixel:
 * `(Math.floor(cssCoord * dpr) + 0.5) / dpr`
 */
export function snapCssPixel(cssCoord: number, dpr = 1): number {
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return (Math.floor(cssCoord * safeDpr) + 0.5) / safeDpr;
}

/**
 * Snap a CSS coordinate to physical device pixel center/edge matching `lineWidthPx` parity.
 * Odd device-pixel stroke widths (1px, 3px) align to `pixel + 0.5`; even widths (2px, 4px)
 * align to integer `pixel` boundaries so both outer edges stay razor-sharp at 125%/150%/200% DPI.
 */
export function snapDeviceStrokeCenterPx(
  cssCoord: number,
  dpr: number,
  lineWidthPx = 1,
): number {
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const px = Math.floor(cssCoord * safeDpr);
  return Math.max(1, Math.round(lineWidthPx)) % 2 === 1 ? px + 0.5 : px;
}

/**
 * Monotonic O(N) pixel-column LOD aggregator for zoomed-out candle density (`barSpacing < 1.5px`).
 * Collapses bars mapping to the same integer screen X column into exact `(firstOpen, maxHigh, minLow, lastClose)`
 * buckets so 5,000+ visible candles render in `<= plotWidth` columns with exact min/max/polarity preservation.
 */
export function aggregateCandlesByPixelColumn(params: {
  sStart: number;
  sEnd: number;
  times: Float64Array;
  opens: Float64Array;
  highs: Float64Array;
  lows: Float64Array;
  closes: Float64Array;
  plotLeft: number;
  plotWidth: number;
  barSpacing: number;
  directMapped: boolean;
  rightEdgeLogical: number;
  timeScale: TimeScaleModel;
  styles?: Map<number, { color?: string; borderColor?: string; wickColor?: string }>;
  excludeIndex?: number;
}): CandlePixelLodColumn[] {
  const {
    sStart,
    sEnd,
    times,
    opens,
    highs,
    lows,
    closes,
    plotLeft,
    plotWidth,
    barSpacing,
    directMapped,
    rightEdgeLogical,
    timeScale,
    styles,
    excludeIndex = -1,
  } = params;

  const columns: CandlePixelLodColumn[] = [];
  const maxCol = Math.ceil(plotWidth) + 1;
  const originOffset = plotLeft + plotWidth - 1 - (rightEdgeLogical + 0.5) * barSpacing;

  for (let i = sStart; i <= sEnd; i += 1) {
    if (i === excludeIndex) continue;
    let cxCss: number | null;
    if (directMapped) {
      cxCss = originOffset + i * barSpacing;
    } else {
      const logical = timeScale.indexOfTime(times[i]);
      if (logical < 0) continue;
      const relX = timeScale.logicalToCoordinate(logical);
      cxCss = relX !== null ? plotLeft + relX : null;
    }
    if (cxCss === null) continue;

    const pxCol = Math.floor(cxCss - plotLeft);
    if (pxCol < -1 || pxCol > maxCol) continue;

    const o = opens[i];
    const h = highs[i];
    const l = lows[i];
    const c = closes[i];
    const override = styles?.get(i);
    const lastCol = columns.length > 0 ? columns[columns.length - 1] : undefined;

    if (lastCol && lastCol.pxCol === pxCol) {
      if (h > lastCol.maxHigh) lastCol.maxHigh = h;
      if (l < lastCol.minLow) lastCol.minLow = l;
      lastCol.lastClose = c;
      lastCol.isUp = lastCol.lastClose >= lastCol.firstOpen;
      lastCol.barCount += 1;
      lastCol.lastIdx = i;
      if (override?.color) lastCol.colorOverride = override.color;
      if (override?.wickColor) lastCol.wickColorOverride = override.wickColor;
      if (override?.borderColor) lastCol.borderColorOverride = override.borderColor;
    } else {
      columns.push({
        pxCol,
        centerCssX: plotLeft + pxCol + 0.5,
        firstOpen: o,
        lastClose: c,
        maxHigh: h,
        minLow: l,
        isUp: c >= o,
        barCount: 1,
        firstIdx: i,
        lastIdx: i,
        colorOverride: override?.color,
        wickColorOverride: override?.wickColor,
        borderColorOverride: override?.borderColor,
      });
    }
  }

  return columns;
}

export function setCanvasDash(ctx: CanvasRenderingContext2D, style: LineStyle | undefined, dpr: number): void {
  const s = Math.max(1, dpr);
  switch (style) {
    case LineStyle.Dotted:
      ctx.setLineDash([1 * s, 2 * s]);
      break;
    case LineStyle.Dashed:
      ctx.setLineDash([4 * s, 4 * s]);
      break;
    case LineStyle.LargeDashed:
      ctx.setLineDash([7 * s, 5 * s]);
      break;
    case LineStyle.SparseDotted:
      ctx.setLineDash([1.5 * s, 6 * s]);
      break;
    case LineStyle.Solid:
    default:
      ctx.setLineDash([]);
      break;
  }
}

/**
 * Sleek TradingView-calibrated candlestick body width in physical device pixels.
 * Targets an airy ~63–68% body / ~32–37% inter-bar breathing gap across normal trading zoom
 * levels so adjacent candles never feel crowded or brick-like, with guaranteed >=1px gap.
 */
export function computeOptimalCandleBodyWidthPx(barSpacing: number, dpr: number): number {
  const unitPx = Math.max(1, Math.floor(dpr));
  if (barSpacing < 1.5) {
    return unitPx;
  }
  const scaledBarSpacing = Math.floor(barSpacing * dpr);
  const maxPx = Math.max(unitPx, scaledBarSpacing - unitPx);
  if (barSpacing < 3) {
    return Math.max(unitPx, Math.min(Math.floor(barSpacing * 0.62 * dpr), maxPx));
  }
  const coeff =
    0.74 -
    (0.10 * Math.atan(Math.max(4, barSpacing) - 4)) / (Math.PI * 0.5);
  const rawPx = Math.round(barSpacing * coeff * dpr);
  return Math.max(unitPx, Math.min(rawPx, maxPx));
}

/**
 * Compute odd/even parity-matched TradingView body width & razor-sharp 1px hairline wick width in physical pixels.
 */
export function computeCandleGeometryPx(
  barSpacing: number,
  dpr: number,
): { bodyWidthPx: number; wickWidthPx: number } {
  const wickWidthPx = Math.max(1, Math.round(dpr));
  let bodyWidthPx = computeOptimalCandleBodyWidthPx(barSpacing, dpr);
  if (bodyWidthPx >= 2 && bodyWidthPx % 2 !== wickWidthPx % 2) {
    bodyWidthPx -= 1;
  }
  return {
    bodyWidthPx: Math.max(1, bodyWidthPx),
    wickWidthPx: Math.min(wickWidthPx, Math.max(1, bodyWidthPx)),
  };
}

function isLightColorHex(hexOrRgba?: string | null): boolean {
  if (!hexOrRgba) return false;
  const clean = hexOrRgba.trim();
  const hexMatch = /^#([0-9a-f]{6})$/i.exec(clean);
  if (hexMatch) {
    const num = parseInt(hexMatch[1], 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return 0.299 * r + 0.587 * g + 0.114 * b > 165;
  }
  const shortHex = /^#([0-9a-f]{3})$/i.exec(clean);
  if (shortHex) {
    const r = parseInt(shortHex[1][0] + shortHex[1][0], 16);
    const g = parseInt(shortHex[1][1] + shortHex[1][1], 16);
    const b = parseInt(shortHex[1][2] + shortHex[1][2], 16);
    return 0.299 * r + 0.587 * g + 0.114 * b > 165;
  }
  return false;
}

function getContrastTextColor(hexOrRgba: string): string {
  return isLightColorHex(hexOrRgba) ? '#131722' : '#FFFFFF';
}

const DEFAULT_AXIS_TEXT_HEX_SET = new Set([
  '#868993',
  '#787B86',
  '#8B95A7',
  '#8F96A6',
  '#989CA6',
  '#94A3B8',
  '#64748B',
  '#475569',
  '#5D606B',
  '#434651',
  '#131722',
  '#B2B5BE',
]);

/**
 * Computes the TradingView-style major round-number step (e.g. every 1,000 points when ticks
 * are 200 or 500 apart, every 100 when ticks are 20/50 apart, every 0.01 on FX) so round
 * psychological levels stand out in bold high-contrast while sub-prices stay softer.
 */
export function resolveMajorPriceAxisStep(
  ticks: ReadonlyArray<{ price: number }>,
): number {
  if (ticks.length < 2) return 0;
  const step = Math.abs(ticks[1].price - ticks[0].price);
  if (!Number.isFinite(step) || step <= 0) return 0;

  const exp = Math.floor(Math.log10(step));
  const pow10 = Math.pow(10, exp);
  const mantissa = Math.round((step / pow10) * 10) / 10;

  if (mantissa <= 1.05) {
    // e.g. step=100 -> prefer 1,000 when visible ticks hit a 1,000 multiple, else 500
    const cand10 = 10 * pow10;
    const hits10 = ticks.some(
      (tk) => Math.abs(tk.price / cand10 - Math.round(tk.price / cand10)) < 1e-5,
    );
    return hits10 ? cand10 : 5 * pow10;
  }
  if (mantissa <= 5.05) {
    // Covers 2, 2.5, and 5 steps (e.g. 200/250/500 -> major every 1,000 like TradingView!)
    return 10 * pow10;
  }
  return 10 * pow10;
}

/**
 * Resolves TradingView-style major (bold high-contrast) vs minor (softer sub-price) axis colors.
 */
export function resolvePriceAxisTickStyle(
  baseTextColor: string,
  isLightCanvas: boolean,
): { majorColor: string; minorColor: string; minorAlpha: number } {
  const norm = baseTextColor.trim().toUpperCase();
  if (DEFAULT_AXIS_TEXT_HEX_SET.has(norm)) {
    if (isLightCanvas) {
      return {
        majorColor: '#0F172A',
        minorColor: '#6B7280',
        minorAlpha: 1,
      };
    }
    return {
      majorColor: '#E6ECF5',
      minorColor: '#7C8596',
      minorAlpha: 1,
    };
  }
  // Respect user-customized scale text color while keeping clear major vs sub-price contrast
  return {
    majorColor: baseTextColor,
    minorColor: baseTextColor,
    minorAlpha: 0.62,
  };
}

function drawAxisPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  yCenter: number,
  width: number,
  height: number,
  bgColor: string,
  text: string,
  textColor: string,
  font: string,
  dpr: number,
  alignRight = false,
  edgePad = 9,
  roundSide: 'left' | 'right' | 'both' | 'none' = 'none',
  subText?: string | null,
  subFont?: string,
  subTextColor?: string,
): void {
  const hasSub = Boolean(subText && subText.trim());
  const singleH = Math.round(height * dpr);
  const subRowH = hasSub ? Math.round(Math.max(13, height - 4) * dpr) : 0;
  const h = singleH + subRowH;
  const w = Math.round(width * dpr);
  const px = Math.round(x * dpr);
  // Keep top price row dead-centered on `yCenter` (price coordinate), with unified countdown flowing seamlessly below
  const py = Math.round(yCenter * dpr - singleH / 2);

  ctx.save();
  ctx.fillStyle = bgColor;
  const rad = roundSide === 'none' ? 0 : Math.min(Math.round(3 * dpr), Math.floor(h / 2));
  if (rad > 0 && typeof ctx.quadraticCurveTo === 'function') {
    const rTL = roundSide === 'left' || roundSide === 'both' ? rad : 0;
    const rBL = roundSide === 'left' || roundSide === 'both' ? rad : 0;
    const rTR = roundSide === 'right' || roundSide === 'both' ? rad : 0;
    const rBR = roundSide === 'right' || roundSide === 'both' ? rad : 0;
    ctx.beginPath();
    ctx.moveTo(px + rTL, py);
    ctx.lineTo(px + w - rTR, py);
    if (rTR > 0) ctx.quadraticCurveTo(px + w, py, px + w, py + rTR);
    ctx.lineTo(px + w, py + h - rBR);
    if (rBR > 0) ctx.quadraticCurveTo(px + w, py + h, px + w - rBR, py + h);
    ctx.lineTo(px + rBL, py + h);
    if (rBL > 0) ctx.quadraticCurveTo(px, py + h, px, py + h - rBL);
    ctx.lineTo(px, py + rTL);
    if (rTL > 0) ctx.quadraticCurveTo(px, py, px + rTL, py);
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.fillRect(px, py, w, h);
  }
  ctx.fillStyle = textColor;
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.textAlign = alignRight ? 'right' : 'left';
  const padPx = Math.round(edgePad * dpr);
  const textX = alignRight ? px + w - padPx : px + padPx;
  ctx.fillText(text, textX, py + singleH / 2 + 0.5 * dpr);

  if (hasSub && subText) {
    ctx.fillStyle =
      subTextColor ?? (textColor.toUpperCase() === '#FFFFFF' ? 'rgba(255, 255, 255, 0.86)' : textColor);
    ctx.font = subFont ?? font;
    ctx.fillText(subText, textX, py + singleH + subRowH / 2 - 0.5 * dpr);
  }
  ctx.restore();
}

export function renderMainLayer(params: {
  ctx: CanvasRenderingContext2D;
  totalWidth: number;
  totalHeight: number;
  dpr: number;
  plotLeft: number;
  plotWidth: number;
  rightAxisWidth: number;
  leftAxisWidth: number;
  timeAxisHeight: number;
  panes: readonly ChartPane[];
  timeScale: TimeScaleModel;
  chartOptions: ChartOptions;
  renderHooks: readonly ChartRenderHook[];
  gpuRenderer?: WebGL2RectBatchRenderer | null;
  layerMode?: 'full' | 'base' | 'dynamic';
}): RenderMainLayerResult {
  const {
    ctx,
    totalWidth,
    totalHeight,
    dpr,
    plotLeft,
    plotWidth,
    rightAxisWidth,
    leftAxisWidth,
    timeAxisHeight,
    panes,
    timeScale,
    chartOptions,
    renderHooks,
    gpuRenderer,
    layerMode = 'full',
  } = params;

  const isBasePass = layerMode === 'base';
  const isDynamicPass = layerMode === 'dynamic';
  const includeStatic = !isDynamicPass;
  const includeDynamic = !isBasePass;
  const seriesTailMode: 'full' | 'excludeTail' | 'onlyTail' = isBasePass
    ? 'excludeTail'
    : isDynamicPass
      ? 'onlyTail'
      : 'full';

  const devW = ctx.canvas?.width || Math.round(totalWidth * dpr);
  const devH = ctx.canvas?.height || Math.round(totalHeight * dpr);
  const layout = chartOptions.layout ?? {};
  const fontSize = Math.max(8, Math.min(20, layout.fontSize ?? 12));
  const fontFamily =
    layout.fontFamily ??
    "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, Ubuntu, sans-serif";
  const axisFont = `400 ${Math.round(fontSize * dpr)}px ${fontFamily}`;
  const boldTimeAxisFont = `600 ${Math.round(fontSize * dpr)}px ${fontFamily}`;
  const textColor = layout.textColor ?? '#868993';
  const hairlinePx = Math.max(1, Math.round(dpr));
  let lodColumnsRendered = 0;

  // 1. Background fill (static base pass only — dynamic pass starts from blitted baseCanvas)
  if (includeStatic) {
    ctx.save();
    const bg = layout.background;
    if (bg?.color === 'transparent') {
      ctx.clearRect(0, 0, devW, devH);
    } else if (bg?.type === ColorType.VerticalGradient && bg.topColor && bg.bottomColor) {
      const grad = ctx.createLinearGradient(0, 0, 0, devH);
      grad.addColorStop(0, bg.topColor);
      grad.addColorStop(1, bg.bottomColor);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, devW, devH);
    } else {
      ctx.fillStyle = bg?.color ?? '#0C0E14';
      ctx.fillRect(0, 0, devW, devH);
    }
    ctx.restore();
  }

  const visibleRange = timeScale.getVisibleLogicalRange();
  const barSpacing = timeScale.options().barSpacing ?? 5.5;
  const timeTicks = includeStatic
    ? timeScale.computeTickMarks(chartOptions.localization?.locale ?? 'en-US')
    : [];

  // 2. Render each pane
  for (let pIdx = 0; pIdx < panes.length; pIdx += 1) {
    const pane = panes[pIdx];
    const paneTop = pane.getTop();
    const paneH = pane.getHeight();
    const rightScale = pane.getOrCreatePriceScale('right');
    const leftScale = pane.getOrCreatePriceScale('left');
    const primaryScale = rightScale.options().visible ? rightScale : leftScale;
    const priceTicks = includeStatic ? primaryScale.computeTickMarks(fontSize) : [];

    // 2a. Plot area clip & grid
    ctx.save();
    ctx.beginPath();
    ctx.rect(
      Math.round(plotLeft * dpr),
      Math.round(paneTop * dpr),
      Math.round(plotWidth * dpr),
      Math.round(paneH * dpr),
    );
    ctx.clip();

    if (includeStatic) {
      // Vertical grid lines (crisp HiDPI snapped)
      const vGrid = chartOptions.grid?.vertLines;
      if (vGrid?.visible !== false && timeTicks.length > 0) {
        ctx.save();
        ctx.strokeStyle = vGrid?.color ?? 'rgba(26, 32, 44, 0.45)';
        ctx.lineWidth = hairlinePx;
        setCanvasDash(ctx, vGrid?.style, dpr);
        ctx.beginPath();
        for (const t of timeTicks) {
          const gx = snapDeviceStrokeCenterPx(plotLeft + t.x, dpr, hairlinePx);
          ctx.moveTo(gx, Math.round(paneTop * dpr));
          ctx.lineTo(gx, Math.round((paneTop + paneH) * dpr));
        }
        ctx.stroke();
        ctx.restore();
      }

      // Horizontal grid lines (crisp HiDPI snapped)
      const hGrid = chartOptions.grid?.horzLines;
      if (hGrid?.visible !== false && priceTicks.length > 0) {
        ctx.save();
        ctx.strokeStyle = hGrid?.color ?? 'rgba(26, 32, 44, 0.45)';
        ctx.lineWidth = hairlinePx;
        setCanvasDash(ctx, hGrid?.style, dpr);
        ctx.beginPath();
        for (const pt of priceTicks) {
          const gy = snapDeviceStrokeCenterPx(paneTop + pt.y, dpr, hairlinePx);
          ctx.moveTo(Math.round(plotLeft * dpr), gy);
          ctx.lineTo(Math.round((plotLeft + plotWidth) * dpr), gy);
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    const renderCtx: ChartRenderContext = {
      ctx,
      dpr,
      paneIndex: pIdx,
      plotLeft,
      plotTop: paneTop,
      plotWidth,
      plotHeight: paneH,
      barSpacing,
      visibleLogicalRange: visibleRange,
    };

    // Native ATAS beforeCandles render hooks (static base / full pass only)
    if (includeStatic) {
      for (const hook of renderHooks) {
        if ((hook.paneIndex ?? 0) === pIdx && hook.beforeCandles) {
          ctx.save();
          try {
            hook.beforeCandles(renderCtx);
          } catch {
            // Isolate plugin hook errors
          }
          ctx.restore();
        }
      }
    }

    // 2b. Render all visible series in pane (Histograms behind Candles/Bars, Lines/Areas on top)
    // When WebGL2 GPU renderer is available on static/full pass, batch all Histogram + Candlestick + Bar rects
    // into a single instanced GPU draw call and composite via GPU texture-to-texture drawImage.
    const allSeries = pane.getSeriesModels();
    const orderedSeries = [
      ...allSeries.filter((s) => s.kind === 'Histogram'),
      ...allSeries.filter((s) => s.kind === 'Candlestick' || s.kind === 'Bar'),
      ...allSeries.filter((s) => s.kind !== 'Histogram' && s.kind !== 'Candlestick' && s.kind !== 'Bar'),
    ];

    const hasGpuRectSeries =
      !isDynamicPass &&
      Boolean(gpuRenderer?.isAvailable()) &&
      orderedSeries.some(
        (s) =>
          s.options().visible !== false &&
          s.store.length > 0 &&
          (s.kind === 'Histogram' || s.kind === 'Candlestick' || s.kind === 'Bar'),
      );

    let gpuFrameActive = false;
    if (hasGpuRectSeries && gpuRenderer) {
      gpuFrameActive = gpuRenderer.beginFrame(devW, devH);
      if (gpuFrameActive) {
        gpuRenderer.setScissor(
          Math.round(plotLeft * dpr),
          Math.round(paneTop * dpr),
          Math.round(plotWidth * dpr),
          Math.round(paneH * dpr),
        );
      }
    }

    let gpuComposited = false;
    const flushGpuLayerIfActive = () => {
      if (!gpuFrameActive || gpuComposited || !gpuRenderer) return;
      gpuComposited = true;
      const drawnRects = gpuRenderer.endFrame();
      if (drawnRects > 0) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(gpuRenderer.canvas, 0, 0);
      }
    };

    for (const series of orderedSeries) {
      if (series.options().visible === false || series.store.length === 0) continue;
      const isRectKind = series.kind === 'Histogram' || series.kind === 'Candlestick' || series.kind === 'Bar';
      if (!isRectKind) {
        // Composite GPU candles/histograms BEFORE drawing Line/Area/Baseline indicators on top
        flushGpuLayerIfActive();
      }
      lodColumnsRendered += renderSeries({
        ctx,
        series,
        timeScale,
        priceScale: series.getPriceScaleModel(),
        plotLeft,
        plotWidth,
        paneTop,
        paneH,
        barSpacing,
        dpr,
        fontSize,
        fontFamily,
        gpuRenderer: isRectKind && gpuFrameActive ? gpuRenderer : null,
        tailMode: seriesTailMode,
      });
    }
    flushGpuLayerIfActive();

    // 2c. Render horizontal Price Lines inside plot area
    const axisLabelsRight: Array<{
      y: number;
      text: string;
      subText?: string | null;
      subTextColor?: string;
      title?: string;
      bg: string;
      fg: string;
      priority: number;
    }> = [];
    const axisLabelsLeft: Array<{
      y: number;
      text: string;
      subText?: string | null;
      subTextColor?: string;
      title?: string;
      bg: string;
      fg: string;
      priority: number;
    }> = [];

    for (const series of orderedSeries) {
      if (series.options().visible === false) continue;
      const scale = series.getPriceScaleModel();
      const sOpts = series.options();

      // Custom price lines (Prev close, OI levels, Paper orders -> static base layer)
      if (includeStatic) {
        for (const pl of series.priceLines()) {
          const pOpts = pl.options();
          const yRel = scale.priceToCoordinate(pOpts.price);
          if (yRel === null) continue;
          const yAbs = paneTop + yRel;
          const lineColor = pOpts.color ?? '#2962FF';

          const willDrawRightAxisPill =
            pOpts.axisLabelVisible !== false &&
            yRel >= 0 &&
            yRel <= paneH &&
            rightScale.options().visible &&
            scale.id === 'right';
          const willDrawLeftAxisPill =
            pOpts.axisLabelVisible !== false &&
            yRel >= 0 &&
            yRel <= paneH &&
            leftScale.options().visible &&
            (scale.id === 'left' || (scale.id === 'right' && !rightScale.options().visible));
          const hasAttachedAxisTitleTag =
            Boolean(pOpts.title && pOpts.title.trim()) &&
            (willDrawRightAxisPill || willDrawLeftAxisPill);

          if (pOpts.lineVisible !== false && yRel >= -2 && yRel <= paneH + 2) {
            ctx.save();
            ctx.strokeStyle = lineColor;
            const plStrokePx = Math.max(1, Math.round((pOpts.lineWidth ?? 1) * dpr));
            ctx.lineWidth = plStrokePx;
            setCanvasDash(ctx, pOpts.lineStyle ?? LineStyle.Solid, dpr);
            const py = snapDeviceStrokeCenterPx(yAbs, dpr, plStrokePx);
            ctx.beginPath();
            ctx.moveTo(Math.round(plotLeft * dpr), py);
            ctx.lineTo(Math.round((plotLeft + plotWidth) * dpr), py);
            ctx.stroke();

            // Paint inline text above the line ONLY when no attached axis title tag will be drawn;
            // otherwise renderPriceAxisColumn already paints a crisp collision-avoiding pill tag
            // (drawing both caused double overlapping text on OI Resistance / OI Support / Max Pain).
            if (pOpts.title && !hasAttachedAxisTitleTag) {
              ctx.setLineDash([]);
              ctx.font = `${Math.round(Math.max(10, fontSize - 1) * dpr)}px ${fontFamily}`;
              ctx.fillStyle = lineColor;
              ctx.textAlign = 'right';
              ctx.textBaseline = 'bottom';
              ctx.fillText(
                pOpts.title,
                Math.round((plotLeft + plotWidth - 6) * dpr),
                py - Math.round(2 * dpr),
              );
            }
            ctx.restore();
          }

          if (willDrawRightAxisPill || willDrawLeftAxisPill) {
            const bgCol = pOpts.axisLabelColor ?? lineColor;
            const fgCol = pOpts.axisLabelTextColor ?? getContrastTextColor(bgCol);
            const pill = {
              y: yAbs,
              text: scale.formatPrice(pOpts.price),
              title: pOpts.title ? pOpts.title.trim() : undefined,
              bg: bgCol,
              fg: fgCol,
              priority: 2,
            };
            if (willDrawRightAxisPill) axisLabelsRight.push(pill);
            if (willDrawLeftAxisPill) axisLabelsLeft.push(pill);
          }
        }
      }

      // Series built-in live last-value price line + axis pill (dynamic overlay layer)
      if (includeDynamic && series.store.length > 0 && (sOpts.priceLineVisible || sOpts.lastValueVisible)) {
        const lastIdx = series.store.length - 1;
        const lastVal = series.store.closes[lastIdx];
        const yRel = scale.priceToCoordinate(lastVal);
        if (yRel !== null && yRel >= -2 && yRel <= paneH + 2) {
          const yAbs = paneTop + yRel;
          const isUp = series.store.isOhlc() ? lastVal >= series.store.opens[lastIdx] : true;
          const tagColor =
            sOpts.priceLineColor ??
            (series.store.isOhlc()
              ? isUp
                ? sOpts.upColor ?? '#089981'
                : sOpts.downColor ?? '#F23645'
              : sOpts.color ?? '#2962FF');

          if (sOpts.priceLineVisible) {
            ctx.save();
            ctx.strokeStyle = tagColor;
            ctx.globalAlpha = 0.78;
            const liveStrokePx = Math.max(1, Math.round((sOpts.priceLineWidth ?? 1) * dpr));
            ctx.lineWidth = liveStrokePx;
            setCanvasDash(ctx, sOpts.priceLineStyle ?? LineStyle.Dashed, dpr);
            const py = snapDeviceStrokeCenterPx(yAbs, dpr, liveStrokePx);
            ctx.beginPath();
            ctx.moveTo(Math.round(plotLeft * dpr), py);
            ctx.lineTo(Math.round((plotLeft + plotWidth) * dpr), py);
            ctx.stroke();
            ctx.restore();
          }

          if (sOpts.lastValueVisible) {
            const subText =
              typeof sOpts.lastValueSubText === 'string' && sOpts.lastValueSubText.trim()
                ? sOpts.lastValueSubText.trim()
                : null;
            const pill = {
              y: yAbs,
              text: scale.formatPrice(lastVal),
              subText,
              subTextColor: sOpts.lastValueSubTextColor,
              bg: tagColor,
              fg: getContrastTextColor(tagColor),
              priority: 1,
            };
            if (rightScale.options().visible && scale.id === 'right') axisLabelsRight.push(pill);
            if (leftScale.options().visible && (scale.id === 'left' || (scale.id === 'right' && !rightScale.options().visible))) {
              axisLabelsLeft.push(pill);
            }
          }
        }
      }
    }

    // Native ATAS afterCandles render hooks (static base / full pass only)
    if (includeStatic) {
      for (const hook of renderHooks) {
        if ((hook.paneIndex ?? 0) === pIdx && hook.afterCandles) {
          ctx.save();
          try {
            hook.afterCandles(renderCtx);
          } catch {
            // Isolate plugin hook errors
          }
          ctx.restore();
        }
      }
    }

    ctx.restore(); // End plot area clip

    const canvasBgHex =
      layout.background?.type === ColorType.VerticalGradient
        ? (layout.background.topColor ?? layout.background.bottomColor ?? layout.background.color ?? '#0C0E14')
        : (layout.background?.color ?? '#0C0E14');
    const isLightCanvas = isLightColorHex(canvasBgHex);

    // 2d. Right Price Scale Axis (ticks + border on static pass; live pills on dynamic pass)
    if (rightAxisWidth > 0 && (includeStatic || axisLabelsRight.length > 0)) {
      const rx = plotLeft + plotWidth;
      renderPriceAxisColumn({
        ctx,
        x: rx,
        top: paneTop,
        width: rightAxisWidth,
        height: paneH,
        scale: rightScale,
        ticks: includeStatic ? rightScale.computeTickMarks(fontSize) : [],
        pills: axisLabelsRight,
        textColor: rightScale.options().textColor ?? textColor,
        isLightCanvas,
        font: axisFont,
        fontSize,
        dpr,
        side: 'right',
        drawFrameAndTicks: includeStatic,
      });
    }

    // 2e. Left Price Scale Axis
    if (leftAxisWidth > 0 && (includeStatic || axisLabelsLeft.length > 0)) {
      renderPriceAxisColumn({
        ctx,
        x: 0,
        top: paneTop,
        width: leftAxisWidth,
        height: paneH,
        scale: leftScale,
        ticks: includeStatic ? leftScale.computeTickMarks(fontSize) : [],
        pills: axisLabelsLeft,
        textColor: leftScale.options().textColor ?? textColor,
        isLightCanvas,
        font: axisFont,
        fontSize,
        dpr,
        side: 'left',
        drawFrameAndTicks: includeStatic,
      });
    }

    // 2f. Pane separator line between panes
    if (includeStatic && pIdx > 0) {
      ctx.save();
      ctx.strokeStyle = layout.panes?.separatorColor ?? '#2B2B43';
      ctx.lineWidth = hairlinePx;
      const sy = snapDeviceStrokeCenterPx(paneTop, dpr, hairlinePx);
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(devW, sy);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 3. Bottom Time Scale Axis
  if (includeStatic && timeAxisHeight > 0) {
    const ty = totalHeight - timeAxisHeight;
    const tsOpts = timeScale.options();
    ctx.save();
    if (tsOpts.borderVisible !== false) {
      ctx.strokeStyle = tsOpts.borderColor ?? '#1C2230';
      ctx.lineWidth = hairlinePx;
      const by = snapDeviceStrokeCenterPx(ty, dpr, hairlinePx);
      ctx.beginPath();
      ctx.moveTo(0, by);
      ctx.lineTo(devW, by);
      ctx.stroke();
    }

    ctx.font = axisFont;
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const labelY = Math.round((ty + timeAxisHeight * 0.52) * dpr);
    for (const t of timeTicks) {
      const lx = Math.round((plotLeft + t.x) * dpr);
      const isMajorTimeTick = Boolean(t.isMajor) || /^[A-Z][a-z]{2}\b|^\d{4}$/.test(t.label);
      ctx.font = isMajorTimeTick ? boldTimeAxisFont : axisFont;
      ctx.fillText(t.label, lx, labelY);
    }
    ctx.restore();
  }

  return { lodColumnsRendered };
}

function renderPriceAxisColumn(params: {
  ctx: CanvasRenderingContext2D;
  x: number;
  top: number;
  width: number;
  height: number;
  scale: PriceScaleModel;
  ticks: { price: number; y: number; label: string }[];
  pills: Array<{
    y: number;
    text: string;
    subText?: string | null;
    subTextColor?: string;
    title?: string;
    bg: string;
    fg: string;
    priority: number;
  }>;
  textColor: string;
  isLightCanvas: boolean;
  font: string;
  fontSize: number;
  dpr: number;
  side: 'left' | 'right';
  drawFrameAndTicks?: boolean;
}): void {
  const {
    ctx,
    x,
    top,
    width,
    height,
    scale,
    ticks,
    pills,
    textColor,
    isLightCanvas,
    font,
    fontSize,
    dpr,
    side,
    drawFrameAndTicks = true,
  } = params;
  const sOpts = scale.options();
  const isEdgeAligned = sOpts.labelAlign === 'edge';
  const edgePad = isEdgeAligned ? 3 : 9;

  ctx.save();
  ctx.beginPath();
  ctx.rect(Math.round(x * dpr), Math.round(top * dpr), Math.round(width * dpr), Math.round(height * dpr));
  ctx.clip();

  if (drawFrameAndTicks) {
    if (sOpts.borderVisible !== false) {
      const hairlinePx = Math.max(1, Math.round(dpr));
      ctx.strokeStyle = sOpts.borderColor ?? '#1C2230';
      ctx.lineWidth = hairlinePx;
      const bx = side === 'right'
        ? snapDeviceStrokeCenterPx(x, dpr, hairlinePx)
        : snapDeviceStrokeCenterPx(x + width, dpr, hairlinePx);
      ctx.beginPath();
      ctx.moveTo(bx, Math.round(top * dpr));
      ctx.lineTo(bx, Math.round((top + height) * dpr));
      ctx.stroke();
    }

    ctx.font = font;
    ctx.fillStyle = textColor;
    ctx.textBaseline = 'middle';
    const alignRightTicks = isEdgeAligned ? side === 'right' : side === 'left';
    ctx.textAlign = alignRightTicks ? 'right' : 'left';
    const textX = alignRightTicks
      ? Math.round((x + width - edgePad) * dpr)
      : Math.round((x + edgePad) * dpr);

    // TradingView-style bold high-contrast major round levels (e.g., 49000 / 50000 / 51000)
    // paired with softer regular sub-prices (e.g., 49500 / 49800 / 50200).
    const majorStep = resolveMajorPriceAxisStep(ticks);
    const { majorColor, minorColor, minorAlpha } = resolvePriceAxisTickStyle(
      textColor,
      isLightCanvas,
    );
    const boldAxisFont = /^\d+\s+/.test(font) ? font.replace(/^\d+\s+/, '600 ') : `600 ${font}`;

    for (const t of ticks) {
      const ty = Math.round((top + t.y) * dpr);
      const isMajor =
        majorStep > 0 && Math.abs(t.price / majorStep - Math.round(t.price / majorStep)) < 1e-5;
      ctx.font = isMajor ? boldAxisFont : font;
      ctx.fillStyle = isMajor ? majorColor : minorColor;
      ctx.globalAlpha = isMajor ? 1 : minorAlpha;
      ctx.fillText(t.label, textX, ty);
    }
    ctx.globalAlpha = 1;
    ctx.font = font;
    ctx.fillStyle = textColor;
  }

  // Render axis price pills with compact institutional height, TradingView unified countdown card & collision avoidance
  const pillH = Math.max(17, fontSize + 5);
  const subRowCssH = Math.max(13, pillH - 4);
  const pillFont = /^\d+\s+/.test(font) ? font.replace(/^\d+\s+/, '600 ') : `600 ${font}`;
  const subFont = (() => {
    const subPx = Math.round(Math.max(9.5, fontSize - 1) * dpr);
    const familyIdx = font.indexOf('px ');
    const fam = familyIdx >= 0 ? font.slice(familyIdx + 3) : 'sans-serif';
    return `500 ${subPx}px ${fam}`;
  })();
  const placedPills: Array<{
    topY: number;
    botY: number;
    y: number;
    pill: {
      y: number;
      text: string;
      subText?: string | null;
      subTextColor?: string;
      title?: string;
      bg: string;
      fg: string;
      priority: number;
    };
  }> = [];
  const sortedPills = [...pills].sort((a, b) => a.priority - b.priority);
  const pillAlignRight = isEdgeAligned ? side === 'right' : side === 'left';
  const pillX = isEdgeAligned ? (side === 'right' ? x + 1 : x) : x + 1;
  const pillW = isEdgeAligned ? Math.max(10, width - 1) : width - 2;
  const pillRoundSide: 'left' | 'right' = side === 'right' ? 'left' : 'right';
  for (const pill of sortedPills) {
    const hasSub = Boolean(pill.subText && pill.subText.trim());
    const extraBot = hasSub ? subRowCssH : 0;
    let targetY = Math.max(
      top + pillH * 0.5,
      Math.min(top + height - pillH * 0.5 - extraBot, pill.y),
    );
    for (const placed of placedPills) {
      const curTop = targetY - pillH * 0.5;
      const curBot = targetY + pillH * 0.5 + extraBot;
      if (curTop < placed.botY && curBot > placed.topY) {
        targetY =
          targetY >= placed.y
            ? placed.botY + pillH * 0.5
            : placed.topY - pillH * 0.5 - extraBot;
      }
    }
    if (targetY < top + pillH * 0.4 || targetY > top + height - pillH * 0.4) continue;
    placedPills.push({
      topY: targetY - pillH * 0.5,
      botY: targetY + pillH * 0.5 + extraBot,
      y: targetY,
      pill,
    });
    drawAxisPill(
      ctx,
      pillX,
      targetY,
      pillW,
      pillH,
      pill.bg,
      pill.text,
      pill.fg,
      pillFont,
      dpr,
      pillAlignRight,
      edgePad,
      pillRoundSide,
      pill.subText,
      subFont,
      pill.subTextColor,
    );
  }

  ctx.restore();

  // Draw optional attached title tags (e.g. "High", "Low") cleanly just outside the axis border so prices never clip
  if (placedPills.some((p) => Boolean(p.pill.title))) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, Math.round(top * dpr), ctx.canvas.width, Math.round(height * dpr));
    ctx.clip();
    ctx.font = pillFont;
    for (const { y: targetY, pill } of placedPills) {
      if (!pill.title) continue;
      const measuredW = ctx.measureText(pill.title).width / dpr;
      const tagW = Math.ceil(measuredW + 14);
      const tagX = side === 'right' ? x - tagW : x + width;
      drawAxisPill(ctx, tagX, targetY, tagW, pillH, pill.bg, pill.title, pill.fg, pillFont, dpr, side === 'right');
    }
    ctx.restore();
  }
}

function renderSeries(params: {
  ctx: CanvasRenderingContext2D;
  series: SeriesModel<SeriesType>;
  timeScale: TimeScaleModel;
  priceScale: PriceScaleModel;
  plotLeft: number;
  plotWidth: number;
  paneTop: number;
  paneH: number;
  barSpacing: number;
  dpr: number;
  fontSize: number;
  fontFamily: string;
  gpuRenderer?: WebGL2RectBatchRenderer | null;
  tailMode?: 'full' | 'excludeTail' | 'onlyTail';
}): number {
  const {
    ctx,
    series,
    timeScale,
    priceScale,
    plotLeft,
    plotWidth,
    paneTop,
    paneH,
    barSpacing,
    dpr,
    fontSize,
    fontFamily,
    gpuRenderer,
    tailMode = 'full',
  } = params;
  const store = series.store;
  const n = store.length;
  if (n === 0) return 0;

  const lr = timeScale.getVisibleLogicalRange();
  if (!lr) return 0;

  const startLogical = Math.max(0, Math.floor(lr.from) - 2);
  const endLogical = Math.min(timeScale.barCount() - 1, Math.ceil(lr.to) + 2);
  if (startLogical > endLogical) return 0;

  const startTimeSec = timeScale.getTimeAt(startLogical);
  const endTimeSec = timeScale.getTimeAt(endLogical);
  if (startTimeSec === null || endTimeSec === null) return 0;

  const opts = series.options();
  const isExtrapolated = opts.excludeFromTimeScale === true;
  const sStart = Math.max(0, store.lowerBound(startTimeSec) - 1);
  const sEnd =
    isExtrapolated && endLogical >= timeScale.barCount() - 1
      ? n - 1
      : Math.min(n - 1, store.upperBoundInclusive(endTimeSec) + 1);
  if (sStart > sEnd) return 0;

  const times = store.times;
  const closes = store.closes;

  // Fast check: when series shares identical timestamp array length with master axis, index === logical!
  const masterTimes = timeScale.getMasterTimes();
  const directMapped =
    !isExtrapolated &&
    masterTimes.length === n &&
    masterTimes[sStart] === times[sStart] &&
    masterTimes[sEnd] === times[sEnd];

  const lastAxisIdx = Math.max(0, masterTimes.length - 1);
  const rightEdgeLogical = lastAxisIdx + timeScale.scrollPosition();
  const directOriginX = plotLeft + plotWidth - 1 - (rightEdgeLogical + 0.5) * barSpacing;

  const getBarX = (idx: number): number | null => {
    if (directMapped) {
      return directOriginX + idx * barSpacing;
    }
    const logical = timeScale.indexOfTime(times[idx]);
    if (logical >= 0) {
      const x = timeScale.logicalToCoordinate(logical);
      return x !== null ? plotLeft + x : null;
    }
    if (isExtrapolated) {
      const x = timeScale.timeToCoordinateExtrapolated(times[idx] as import('./types').Time);
      return x !== null ? plotLeft + x : null;
    }
    return null;
  };

  let loopStart = sStart;
  let loopEnd = sEnd;
  if (tailMode === 'excludeTail') {
    loopEnd = Math.min(sEnd, n - 2);
  } else if (tailMode === 'onlyTail') {
    const isLineFamily = series.kind === 'Line' || series.kind === 'Area' || series.kind === 'Baseline';
    loopStart = isLineFamily ? Math.max(sStart, n - 2) : Math.max(sStart, n - 1);
    loopEnd = Math.min(sEnd, n - 1);
    if (!isLineFamily && (n - 1 < sStart || n - 1 > sEnd)) {
      return 0;
    }
  }

  let lodColumnsUsed = 0;

  if (loopStart <= loopEnd) {
    if (series.kind === 'Candlestick') {
      const opens = store.opens;
      const highs = store.highs;
      const lows = store.lows;
      const { bodyWidthPx, wickWidthPx } = computeCandleGeometryPx(barSpacing, dpr);
      const halfWickPx = Math.floor(wickWidthPx / 2);
      const wickVisible = opts.wickVisible !== false;
      const borderVisible = opts.borderVisible !== false && bodyWidthPx >= Math.max(3, Math.round(3 * dpr));
      const borderWidthPx = Math.max(1, Math.floor(dpr));

      const defUp = opts.upColor ?? '#089981';
      const defDown = opts.downColor ?? '#F23645';
      const defWickUp = opts.wickUpColor ?? opts.wickColor ?? defUp;
      const defWickDown = opts.wickDownColor ?? opts.wickColor ?? defDown;
      const defBorderUp = opts.borderUpColor ?? opts.borderColor ?? defUp;
      const defBorderDown = opts.borderDownColor ?? opts.borderColor ?? defDown;

      const useLod =
        barSpacing < 1.5 &&
        tailMode !== 'onlyTail' &&
        loopEnd - loopStart + 1 >= 8;

      if (useLod) {
        const columns = aggregateCandlesByPixelColumn({
          sStart: loopStart,
          sEnd: loopEnd,
          times,
          opens,
          highs,
          lows,
          closes,
          plotLeft,
          plotWidth,
          barSpacing,
          directMapped,
          rightEdgeLogical,
          timeScale,
          styles: store.styles,
          excludeIndex: tailMode === 'excludeTail' ? n - 1 : -1,
        });
        lodColumnsUsed = columns.length;
        const unitPx = Math.max(1, Math.round(dpr));

        for (let cIdx = 0; cIdx < columns.length; cIdx += 1) {
          const col = columns[cIdx];
          const oY = priceScale.priceToCoordinate(col.firstOpen);
          const hY = priceScale.priceToCoordinate(col.maxHigh);
          const lY = priceScale.priceToCoordinate(col.minLow);
          const cY = priceScale.priceToCoordinate(col.lastClose);
          if (oY === null || hY === null || lY === null || cY === null) continue;

          const bodyCol = col.colorOverride ?? (col.isUp ? defUp : defDown);
          const wickCol = col.wickColorOverride ?? (col.isUp ? defWickUp : defWickDown);
          const cxPx = Math.floor((plotLeft + col.pxCol + 0.5) * dpr);
          const highPx = Math.round((paneTop + hY) * dpr);
          const lowPx = Math.round((paneTop + lY) * dpr);
          const openPx = Math.round((paneTop + oY) * dpr);
          const closePx = Math.round((paneTop + cY) * dpr);

          const topPx = Math.min(openPx, closePx);
          const botPx = Math.max(openPx, closePx);
          const bodyHeightPx = Math.max(unitPx, botPx - topPx);

          if (wickVisible && wickCol !== 'rgba(0, 0, 0, 0)') {
            const wx = cxPx - halfWickPx;
            if (gpuRenderer) {
              if (highPx < topPx) {
                gpuRenderer.pushRectCss(wx, highPx, wickWidthPx, topPx - highPx, wickCol);
              }
              if (lowPx > topPx + bodyHeightPx) {
                gpuRenderer.pushRectCss(wx, topPx + bodyHeightPx, wickWidthPx, lowPx - (topPx + bodyHeightPx), wickCol);
              }
            } else {
              ctx.fillStyle = wickCol;
              if (highPx < topPx) {
                ctx.fillRect(wx, highPx, wickWidthPx, topPx - highPx);
              }
              if (lowPx > topPx + bodyHeightPx) {
                ctx.fillRect(wx, topPx + bodyHeightPx, wickWidthPx, lowPx - (topPx + bodyHeightPx));
              }
            }
          }

          if (bodyCol !== 'rgba(0, 0, 0, 0)') {
            const bx = cxPx - Math.floor(unitPx / 2);
            if (gpuRenderer) {
              gpuRenderer.pushRectCss(bx, topPx, unitPx, bodyHeightPx, bodyCol);
            } else {
              ctx.fillStyle = bodyCol;
              ctx.fillRect(bx, topPx, unitPx, bodyHeightPx);
            }
          }
        }
      } else {
        for (let i = loopStart; i <= loopEnd; i += 1) {
          const cxCss = getBarX(i);
          if (cxCss === null || cxCss < plotLeft - barSpacing || cxCss > plotLeft + plotWidth + barSpacing) continue;

          const oY = priceScale.priceToCoordinate(opens[i]);
          const hY = priceScale.priceToCoordinate(highs[i]);
          const lY = priceScale.priceToCoordinate(lows[i]);
          const cY = priceScale.priceToCoordinate(closes[i]);
          if (oY === null || hY === null || lY === null || cY === null) continue;

          const isUp = closes[i] >= opens[i];
          const override = store.styles.get(i);
          const bodyCol = override?.color ?? (isUp ? defUp : defDown);
          const wickCol = override?.wickColor ?? (isUp ? defWickUp : defWickDown);
          const borderCol = override?.borderColor ?? (isUp ? defBorderUp : defBorderDown);

          const cxPx = Math.round(cxCss * dpr);
          const highPx = Math.round((paneTop + hY) * dpr);
          const lowPx = Math.round((paneTop + lY) * dpr);
          const openPx = Math.round((paneTop + oY) * dpr);
          const closePx = Math.round((paneTop + cY) * dpr);

          const topPx = Math.min(openPx, closePx);
          const botPx = Math.max(openPx, closePx);
          const bodyHeightPx = Math.max(Math.max(1, Math.round(dpr)), botPx - topPx);

          // 1. Centered hairline wicks (strictly above and below body so transparent/hollow bodies stay clean)
          if (wickVisible && wickCol !== 'rgba(0, 0, 0, 0)') {
            const wx = cxPx - halfWickPx;
            if (gpuRenderer) {
              if (highPx < topPx) {
                gpuRenderer.pushRectCss(wx, highPx, wickWidthPx, topPx - highPx, wickCol);
              }
              if (lowPx > topPx + bodyHeightPx) {
                gpuRenderer.pushRectCss(wx, topPx + bodyHeightPx, wickWidthPx, lowPx - (topPx + bodyHeightPx), wickCol);
              }
            } else {
              ctx.fillStyle = wickCol;
              if (highPx < topPx) {
                ctx.fillRect(wx, highPx, wickWidthPx, topPx - highPx);
              }
              if (lowPx > topPx + bodyHeightPx) {
                ctx.fillRect(wx, topPx + bodyHeightPx, wickWidthPx, lowPx - (topPx + bodyHeightPx));
              }
            }
          }

          // 2. Candle body (supports native WebGL2/Canvas2D Equivolume proportional width scaling)
          let effBodyWidthPx =
            override?.widthScale && Number.isFinite(override.widthScale) && override.widthScale > 0
              ? Math.max(
                  Math.max(1, Math.round(dpr)),
                  Math.min(Math.floor(barSpacing * dpr * 0.94), Math.round(bodyWidthPx * override.widthScale)),
                )
              : bodyWidthPx;
          // Preserve odd/even parity with wickWidthPx so Volume Candle wicks stay dead-center on device pixels
          if (effBodyWidthPx >= 2 && effBodyWidthPx % 2 !== wickWidthPx % 2) {
            effBodyWidthPx = Math.max(1, effBodyWidthPx - 1);
          }
          const effHalfBodyPx = Math.floor(effBodyWidthPx / 2);
          const bx = cxPx - effHalfBodyPx;
          if (bodyCol !== 'rgba(0, 0, 0, 0)') {
            if (gpuRenderer) {
              gpuRenderer.pushRectCss(bx, topPx, effBodyWidthPx, bodyHeightPx, bodyCol);
            } else {
              ctx.fillStyle = bodyCol;
              ctx.fillRect(bx, topPx, effBodyWidthPx, bodyHeightPx);
            }
          }

          // 3. Inner border (essential for Hollow Candles and crisp edges; non-overlapping strips prevent corner alpha double-blend)
          if (borderVisible && borderCol !== 'rgba(0, 0, 0, 0)' && borderCol !== bodyCol) {
            const innerH = bodyHeightPx - borderWidthPx * 2;
            const drawBottom = bodyHeightPx > borderWidthPx;
            if (gpuRenderer) {
              gpuRenderer.pushRectCss(bx, topPx, effBodyWidthPx, Math.min(borderWidthPx, bodyHeightPx), borderCol);
              if (drawBottom) {
                gpuRenderer.pushRectCss(bx, topPx + bodyHeightPx - borderWidthPx, effBodyWidthPx, borderWidthPx, borderCol);
              }
              if (innerH > 0) {
                gpuRenderer.pushRectCss(bx, topPx + borderWidthPx, borderWidthPx, innerH, borderCol);
                gpuRenderer.pushRectCss(bx + effBodyWidthPx - borderWidthPx, topPx + borderWidthPx, borderWidthPx, innerH, borderCol);
              }
            } else {
              ctx.fillStyle = borderCol;
              ctx.fillRect(bx, topPx, effBodyWidthPx, Math.min(borderWidthPx, bodyHeightPx));
              if (drawBottom) {
                ctx.fillRect(bx, topPx + bodyHeightPx - borderWidthPx, effBodyWidthPx, borderWidthPx);
              }
              if (innerH > 0) {
                ctx.fillRect(bx, topPx + borderWidthPx, borderWidthPx, innerH);
                ctx.fillRect(bx + effBodyWidthPx - borderWidthPx, topPx + borderWidthPx, borderWidthPx, innerH);
              }
            }
          }
        }
      }
    } else if (series.kind === 'Bar') {
      const opens = store.opens;
      const highs = store.highs;
      const lows = store.lows;
      const defUp = opts.upColor ?? '#089981';
      const defDown = opts.downColor ?? '#F23645';
      const tickW = Math.max(2, Math.floor(barSpacing * 0.36 * dpr));
      const stemW = opts.thinBars ? Math.max(1, Math.round(dpr)) : Math.max(1, Math.round(1.5 * dpr));
      const showOpen = opts.openVisible !== false;
      const useLod =
        barSpacing < 1.5 &&
        tailMode !== 'onlyTail' &&
        loopEnd - loopStart + 1 >= 8;

      if (useLod) {
        const columns = aggregateCandlesByPixelColumn({
          sStart: loopStart,
          sEnd: loopEnd,
          times,
          opens,
          highs,
          lows,
          closes,
          plotLeft,
          plotWidth,
          barSpacing,
          directMapped,
          rightEdgeLogical,
          timeScale,
          styles: store.styles,
          excludeIndex: tailMode === 'excludeTail' ? n - 1 : -1,
        });
        lodColumnsUsed = columns.length;
        const unitStem = Math.max(1, Math.round(dpr));
        for (let cIdx = 0; cIdx < columns.length; cIdx += 1) {
          const col = columns[cIdx];
          const hY = priceScale.priceToCoordinate(col.maxHigh);
          const lY = priceScale.priceToCoordinate(col.minLow);
          if (hY === null || lY === null) continue;
          const barCol = col.colorOverride ?? (col.isUp ? defUp : defDown);
          const cxPx = Math.floor((plotLeft + col.pxCol + 0.5) * dpr);
          const highPx = Math.round((paneTop + hY) * dpr);
          const lowPx = Math.round((paneTop + lY) * dpr);
          const hPx = Math.max(unitStem, lowPx - highPx + unitStem);
          if (gpuRenderer) {
            gpuRenderer.pushRectCss(cxPx - Math.floor(unitStem / 2), highPx, unitStem, hPx, barCol);
          } else {
            ctx.fillStyle = barCol;
            ctx.fillRect(cxPx - Math.floor(unitStem / 2), highPx, unitStem, hPx);
          }
        }
      } else {
        for (let i = loopStart; i <= loopEnd; i += 1) {
          const cxCss = getBarX(i);
          if (cxCss === null) continue;
          const oY = priceScale.priceToCoordinate(opens[i]);
          const hY = priceScale.priceToCoordinate(highs[i]);
          const lY = priceScale.priceToCoordinate(lows[i]);
          const cY = priceScale.priceToCoordinate(closes[i]);
          if (oY === null || hY === null || lY === null || cY === null) continue;

          const isUp = closes[i] >= opens[i];
          const override = store.styles.get(i);
          const barCol = override?.color ?? (isUp ? defUp : defDown);

          const cxPx = Math.round(cxCss * dpr);
          const highPx = Math.round((paneTop + hY) * dpr);
          const lowPx = Math.round((paneTop + lY) * dpr);
          const openPx = Math.round((paneTop + oY) * dpr);
          const closePx = Math.round((paneTop + cY) * dpr);

          if (gpuRenderer) {
            gpuRenderer.pushRectCss(cxPx - Math.floor(stemW / 2), highPx, stemW, Math.max(1, lowPx - highPx + stemW), barCol);
            if (showOpen) {
              gpuRenderer.pushRectCss(cxPx - tickW, openPx, tickW, stemW, barCol);
            }
            gpuRenderer.pushRectCss(cxPx, closePx, tickW, stemW, barCol);
          } else {
            ctx.fillStyle = barCol;
            ctx.fillRect(cxPx - Math.floor(stemW / 2), highPx, stemW, Math.max(1, lowPx - highPx + stemW));
            if (showOpen) {
              ctx.fillRect(cxPx - tickW, openPx, tickW, stemW);
            }
            ctx.fillRect(cxPx, closePx, tickW, stemW);
          }
        }
      }
    } else if (series.kind === 'Histogram') {
      const baseVal = typeof opts.base === 'number' && Number.isFinite(opts.base) ? opts.base : 0;
      const baseYRel = priceScale.priceToCoordinate(baseVal) ?? paneH;
      const basePx = Math.round((paneTop + Math.max(0, Math.min(paneH, baseYRel))) * dpr);
      const { bodyWidthPx } = computeCandleGeometryPx(barSpacing, dpr);
      const halfW = Math.floor(bodyWidthPx / 2);
      const defColor = opts.color ?? 'rgba(41, 98, 255, 0.45)';
      const useLod =
        barSpacing < 1.5 &&
        tailMode !== 'onlyTail' &&
        loopEnd - loopStart + 1 >= 8;

      if (useLod) {
        const histCols: Array<{ pxCol: number; peakVal: number; peakDist: number; col: string }> = [];
        const maxCol = Math.ceil(plotWidth) + 1;
        for (let i = loopStart; i <= loopEnd; i += 1) {
          const cxCss = getBarX(i);
          if (cxCss === null) continue;
          const pxCol = Math.floor(cxCss - plotLeft);
          if (pxCol < -1 || pxCol > maxCol) continue;
          const v = closes[i];
          const dist = Math.abs(v - baseVal);
          const col = store.styles.get(i)?.color ?? defColor;
          const last = histCols.length > 0 ? histCols[histCols.length - 1] : undefined;
          if (last && last.pxCol === pxCol) {
            if (dist >= last.peakDist) {
              last.peakVal = v;
              last.peakDist = dist;
              last.col = col;
            }
          } else {
            histCols.push({ pxCol, peakVal: v, peakDist: dist, col });
          }
        }
        lodColumnsUsed = Math.max(lodColumnsUsed, histCols.length);
        const unitW = Math.max(1, Math.round(dpr));
        for (let k = 0; k < histCols.length; k += 1) {
          const hc = histCols[k];
          const vYRel = priceScale.priceToCoordinate(hc.peakVal);
          if (vYRel === null) continue;
          const valPx = Math.round((paneTop + vYRel) * dpr);
          const topPx = Math.min(basePx, valPx);
          const hPx = Math.max(1, Math.abs(basePx - valPx));
          const xPx = Math.floor((plotLeft + hc.pxCol + 0.5) * dpr) - Math.floor(unitW / 2);
          if (gpuRenderer) {
            gpuRenderer.pushRectCss(xPx, topPx, unitW, hPx, hc.col);
          } else {
            ctx.fillStyle = hc.col;
            ctx.fillRect(xPx, topPx, unitW, hPx);
          }
        }
      } else {
        for (let i = loopStart; i <= loopEnd; i += 1) {
          const cxCss = getBarX(i);
          if (cxCss === null) continue;
          const vYRel = priceScale.priceToCoordinate(closes[i]);
          if (vYRel === null) continue;
          const valPx = Math.round((paneTop + vYRel) * dpr);
          const topPx = Math.min(basePx, valPx);
          const hPx = Math.max(1, Math.abs(basePx - valPx));
          const histCol = store.styles.get(i)?.color ?? defColor;
          if (gpuRenderer) {
            gpuRenderer.pushRectCss(Math.round(cxCss * dpr) - halfW, topPx, bodyWidthPx, hPx, histCol);
          } else {
            ctx.fillStyle = histCol;
            ctx.fillRect(Math.round(cxCss * dpr) - halfW, topPx, bodyWidthPx, hPx);
          }
        }
      }
    } else if (series.kind === 'Line' || series.kind === 'Area' || series.kind === 'Baseline') {
      const points: Array<{ x: number; y: number; v: number }> = [];
      const useLineLod =
        barSpacing < 1.5 &&
        tailMode !== 'onlyTail' &&
        loopEnd - loopStart + 1 > Math.ceil(plotWidth) + 8;

      if (useLineLod) {
        let curCol = Number.NaN;
        let firstIdx = -1;
        let minIdx = -1;
        let maxIdx = -1;
        let lastIdxInCol = -1;
        let minVal = Infinity;
        let maxVal = -Infinity;
        const maxCol = Math.ceil(plotWidth) + 1;

        const flushCol = () => {
          if (firstIdx < 0) return;
          const picked = new Set<number>();
          const ordered: number[] = [];
          const candidates =
            minIdx <= maxIdx
              ? [firstIdx, minIdx, maxIdx, lastIdxInCol]
              : [firstIdx, maxIdx, minIdx, lastIdxInCol];
          for (const id of candidates) {
            if (id >= 0 && !picked.has(id)) {
              picked.add(id);
              ordered.push(id);
            }
          }
          for (const id of ordered) {
            const cxCss = getBarX(id);
            if (cxCss === null) continue;
            const vY = priceScale.priceToCoordinate(closes[id]);
            if (vY === null) continue;
            points.push({ x: cxCss * dpr, y: (paneTop + vY) * dpr, v: closes[id] });
          }
        };

        for (let i = loopStart; i <= loopEnd; i += 1) {
          const cxCss = getBarX(i);
          if (cxCss === null) continue;
          const pxCol = Math.floor(cxCss - plotLeft);
          if (pxCol < -1 || pxCol > maxCol) continue;
          const val = closes[i];
          if (!Number.isFinite(val)) continue;
          if (pxCol !== curCol) {
            flushCol();
            curCol = pxCol;
            firstIdx = i;
            minIdx = i;
            maxIdx = i;
            lastIdxInCol = i;
            minVal = val;
            maxVal = val;
          } else {
            lastIdxInCol = i;
            if (val < minVal) {
              minVal = val;
              minIdx = i;
            }
            if (val > maxVal) {
              maxVal = val;
              maxIdx = i;
            }
          }
        }
        flushCol();
      } else {
        for (let i = loopStart; i <= loopEnd; i += 1) {
          const cxCss = getBarX(i);
          if (cxCss === null) continue;
          const vY = priceScale.priceToCoordinate(closes[i]);
          if (vY === null) continue;
          points.push({ x: cxCss * dpr, y: (paneTop + vY) * dpr, v: closes[i] });
        }
      }

      if (points.length > 0) {
        const lineWidthPx = Math.max(1, (opts.lineWidth ?? 2) * dpr);

        if (series.kind === 'Area' && points.length >= 2) {
          const grad = ctx.createLinearGradient(0, paneTop * dpr, 0, (paneTop + paneH) * dpr);
          grad.addColorStop(0, opts.topColor ?? 'rgba(41, 98, 255, 0.30)');
          grad.addColorStop(1, opts.bottomColor ?? 'rgba(41, 98, 255, 0.02)');
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(points[0].x, points[0].y);
          for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y);
          const bottomY = (paneTop + paneH) * dpr;
          ctx.lineTo(points[points.length - 1].x, bottomY);
          ctx.lineTo(points[0].x, bottomY);
          ctx.closePath();
          ctx.fillStyle = grad;
          ctx.fill();
          ctx.restore();
        }

        if (series.kind === 'Baseline') {
          const basePrice = opts.baseValue?.price ?? points[0].v;
          const baseYRel = priceScale.priceToCoordinate(basePrice) ?? paneH * 0.5;
          const baseYPx = (paneTop + baseYRel) * dpr;

          // Top clipped fill & line
          ctx.save();
          ctx.beginPath();
          ctx.rect(plotLeft * dpr, paneTop * dpr, plotWidth * dpr, Math.max(0, baseYPx - paneTop * dpr));
          ctx.clip();
          if (points.length >= 2) {
            const topGrad = ctx.createLinearGradient(0, paneTop * dpr, 0, baseYPx);
            topGrad.addColorStop(0, opts.topFillColor1 ?? 'rgba(8, 153, 129, 0.28)');
            topGrad.addColorStop(1, opts.topFillColor2 ?? 'rgba(8, 153, 129, 0.04)');
            ctx.beginPath();
            ctx.moveTo(points[0].x, points[0].y);
            for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y);
            ctx.lineTo(points[points.length - 1].x, baseYPx);
            ctx.lineTo(points[0].x, baseYPx);
            ctx.closePath();
            ctx.fillStyle = topGrad;
            ctx.fill();
          }
          ctx.strokeStyle = opts.topLineColor ?? '#089981';
          ctx.lineWidth = lineWidthPx;
          setCanvasDash(ctx, opts.lineStyle, dpr);
          ctx.beginPath();
          ctx.moveTo(points[0].x, points[0].y);
          if (opts.lineType === 1) {
            for (let i = 1; i < points.length; i += 1) {
              ctx.lineTo(points[i].x, points[i - 1].y);
              ctx.lineTo(points[i].x, points[i].y);
            }
          } else {
            for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y);
          }
          ctx.stroke();
          ctx.restore();

          // Bottom clipped fill & line
          ctx.save();
          ctx.beginPath();
          ctx.rect(plotLeft * dpr, baseYPx, plotWidth * dpr, Math.max(0, (paneTop + paneH) * dpr - baseYPx));
          ctx.clip();
          if (points.length >= 2) {
            const botGrad = ctx.createLinearGradient(0, baseYPx, 0, (paneTop + paneH) * dpr);
            botGrad.addColorStop(0, opts.bottomFillColor1 ?? 'rgba(242, 54, 69, 0.04)');
            botGrad.addColorStop(1, opts.bottomFillColor2 ?? 'rgba(242, 54, 69, 0.28)');
            ctx.beginPath();
            ctx.moveTo(points[0].x, points[0].y);
            for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y);
            ctx.lineTo(points[points.length - 1].x, baseYPx);
            ctx.lineTo(points[0].x, baseYPx);
            ctx.closePath();
            ctx.fillStyle = botGrad;
            ctx.fill();
          }
          ctx.strokeStyle = opts.bottomLineColor ?? '#F23645';
          ctx.lineWidth = lineWidthPx;
          setCanvasDash(ctx, opts.lineStyle, dpr);
          ctx.beginPath();
          ctx.moveTo(points[0].x, points[0].y);
          if (opts.lineType === 1) {
            for (let i = 1; i < points.length; i += 1) {
              ctx.lineTo(points[i].x, points[i - 1].y);
              ctx.lineTo(points[i].x, points[i].y);
            }
          } else {
            for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y);
          }
          ctx.stroke();
          ctx.restore();
        } else {
          const lineCol = opts.lineColor ?? opts.color ?? '#2962FF';
          if (opts.lineVisible !== false) {
            ctx.save();
            ctx.strokeStyle = lineCol;
            ctx.lineWidth = lineWidthPx;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            setCanvasDash(ctx, opts.lineStyle, dpr);
            ctx.beginPath();
            ctx.moveTo(points[0].x, points[0].y);
            if (opts.lineType === 1) {
              for (let i = 1; i < points.length; i += 1) {
                ctx.lineTo(points[i].x, points[i - 1].y);
                ctx.lineTo(points[i].x, points[i].y);
              }
            } else {
              for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y);
            }
            ctx.stroke();
            ctx.restore();
          }
          if (opts.pointMarkersVisible) {
            const dotR = Math.max(1.2, (opts.pointMarkersRadius ?? Math.max(1.8, (opts.lineWidth ?? 2) * 0.95)) * dpr);
            ctx.save();
            ctx.fillStyle = lineCol;
            ctx.beginPath();
            for (let i = 0; i < points.length; i += 1) {
              const px = points[i].x;
              const py = points[i].y;
              ctx.moveTo(px + dotR, py);
              ctx.arc(px, py, dotR, 0, Math.PI * 2);
            }
            ctx.fill();
            ctx.restore();
          }
        }
      }
    }
  }

  // Render Series Markers (divergences, strategy signals)
  const markers = series.getInternalMarkers();
  if (markers.length > 0) {
    ctx.save();
    ctx.font = `600 ${Math.round(Math.max(10, fontSize - 1) * dpr)}px ${fontFamily}`;
    ctx.textAlign = 'center';
    for (const m of markers) {
      const tSec = typeof m.time === 'number' ? m.time : Date.parse(String(m.time)) / 1000;
      const idx = store.indexOfTime(tSec);
      if (idx < sStart || idx > sEnd) continue;
      if (tailMode === 'excludeTail' && idx >= n - 1) continue;
      if (tailMode === 'onlyTail' && idx !== n - 1) continue;
      const cxCss = getBarX(idx);
      if (cxCss === null) continue;
      const anchorPrice = store.isOhlc()
        ? m.position === 'aboveBar'
          ? store.highs[idx]
          : m.position === 'belowBar'
            ? store.lows[idx]
            : (store.highs[idx] + store.lows[idx]) * 0.5
        : store.closes[idx];
      const yRel = priceScale.priceToCoordinate(anchorPrice);
      if (yRel === null) continue;

      const sz = Math.max(4, (m.size ?? 1) * 5) * dpr;
      const px = Math.round(cxCss * dpr);
      const offsetY = m.position === 'aboveBar' ? -sz * 1.8 : m.position === 'belowBar' ? sz * 1.8 : 0;
      const py = Math.round((paneTop + yRel) * dpr + offsetY);

      ctx.fillStyle = m.color || '#2962FF';
      if (m.shape === 'arrowUp') {
        ctx.beginPath();
        ctx.moveTo(px, py - sz);
        ctx.lineTo(px + sz, py + sz * 0.6);
        ctx.lineTo(px - sz, py + sz * 0.6);
        ctx.closePath();
        ctx.fill();
      } else if (m.shape === 'arrowDown') {
        ctx.beginPath();
        ctx.moveTo(px, py + sz);
        ctx.lineTo(px + sz, py - sz * 0.6);
        ctx.lineTo(px - sz, py - sz * 0.6);
        ctx.closePath();
        ctx.fill();
      } else if (m.shape === 'square') {
        ctx.fillRect(px - sz * 0.6, py - sz * 0.6, sz * 1.2, sz * 1.2);
      } else {
        ctx.beginPath();
        ctx.arc(px, py, sz * 0.6, 0, Math.PI * 2);
        ctx.fill();
      }

      if (m.text) {
        ctx.textBaseline = m.position === 'aboveBar' ? 'bottom' : 'top';
        ctx.fillText(
          m.text,
          px,
          m.position === 'aboveBar' ? py - sz * 1.2 : py + sz * 1.2,
        );
      }
    }
    ctx.restore();
  }

  return lodColumnsUsed;
}

/**
 * Lightweight 120 FPS Top-Layer Renderer: paints ONLY crosshair lines, axis badges, and top hooks.
 * Never redraws historical candles on mouse move!
 */
export function renderTopLayer(params: {
  ctx: CanvasRenderingContext2D;
  totalWidth: number;
  totalHeight: number;
  dpr: number;
  plotLeft: number;
  plotWidth: number;
  rightAxisWidth: number;
  leftAxisWidth: number;
  timeAxisHeight: number;
  panes: readonly ChartPane[];
  timeScale: TimeScaleModel;
  chartOptions: ChartOptions;
  crosshair: CrosshairRenderState;
  renderHooks: readonly ChartRenderHook[];
}): void {
  const {
    ctx,
    totalWidth,
    totalHeight,
    dpr,
    plotLeft,
    plotWidth,
    rightAxisWidth,
    leftAxisWidth,
    timeAxisHeight,
    panes,
    timeScale,
    chartOptions,
    crosshair,
    renderHooks,
  } = params;

  const devW = ctx.canvas?.width || Math.round(totalWidth * dpr);
  const devH = ctx.canvas?.height || Math.round(totalHeight * dpr);
  ctx.clearRect(0, 0, devW, devH);

  // Native ATAS topLayer render hooks
  if (renderHooks.length > 0) {
    const visibleRange = timeScale.getVisibleLogicalRange();
    const barSpacing = timeScale.options().barSpacing ?? 5.5;
    for (const hook of renderHooks) {
      if (!hook.topLayer) continue;
      const paneIdx = hook.paneIndex ?? 0;
      const pane = panes[paneIdx];
      if (!pane) continue;
      ctx.save();
      try {
        hook.topLayer({
          ctx,
          dpr,
          paneIndex: paneIdx,
          plotLeft,
          plotTop: pane.getTop(),
          plotWidth,
          plotHeight: pane.getHeight(),
          barSpacing,
          visibleLogicalRange: visibleRange,
        });
      } catch {
        // Isolate plugin errors
      }
      ctx.restore();
    }
  }

  const chOpts = chartOptions.crosshair ?? {};
  if (!crosshair.visible || chOpts.mode === CrosshairMode.Hidden) {
    return;
  }

  const layout = chartOptions.layout ?? {};
  const fontSize = Math.max(8, Math.min(20, layout.fontSize ?? 12));
  const fontFamily =
    layout.fontFamily ??
    "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, Ubuntu, sans-serif";
  const axisFont = `600 ${Math.round(fontSize * dpr)}px ${fontFamily}`;

  const totalPanesH = totalHeight - timeAxisHeight;
  const cxAbs = plotLeft + crosshair.x;

  // Vertical crosshair line across all panes
  if (chOpts.vertLine?.visible !== false && crosshair.x >= 0 && crosshair.x <= plotWidth) {
    ctx.save();
    ctx.strokeStyle = chOpts.vertLine?.color ?? 'rgba(134, 137, 147, 0.55)';
    const vertStrokePx = Math.max(1, Math.round((chOpts.vertLine?.width ?? 1) * dpr));
    ctx.lineWidth = vertStrokePx;
    setCanvasDash(ctx, chOpts.vertLine?.style ?? LineStyle.Dashed, dpr);
    const vx = snapDeviceStrokeCenterPx(cxAbs, dpr, vertStrokePx);
    ctx.beginPath();
    ctx.moveTo(vx, 0);
    ctx.lineTo(vx, Math.round(totalPanesH * dpr));
    ctx.stroke();
    ctx.restore();

    // Time axis crosshair badge (with crisp rounded pill + edge mask so adjacent tick glyphs never bleed)
    if (chOpts.vertLine?.labelVisible !== false && timeAxisHeight > 0 && crosshair.timeSec !== null) {
      const formattedTime = chartOptions.localization?.timeFormatter
        ? chartOptions.localization.timeFormatter(crosshair.timeSec)
        : new Date(crosshair.timeSec * 1000).toISOString().slice(0, 16).replace('T', ' ');
      ctx.save();
      ctx.beginPath();
      ctx.rect(
        Math.round(plotLeft * dpr),
        Math.round(totalPanesH * dpr),
        Math.round(plotWidth * dpr),
        Math.round(timeAxisHeight * dpr),
      );
      ctx.clip();
      ctx.font = axisFont;
      const textW = ctx.measureText(formattedTime).width / dpr;
      const badgeW = Math.max(72, textW + 20);
      const badgeX = Math.max(plotLeft, Math.min(plotLeft + plotWidth - badgeW, cxAbs - badgeW * 0.5));
      const bg = chOpts.vertLine?.labelBackgroundColor ?? '#2962FF';
      const canvasBg =
        layout.background?.type === ColorType.VerticalGradient
          ? (layout.background.bottomColor ?? layout.background.color ?? '#131722')
          : (layout.background?.color ?? '#131722');
      const ty = totalPanesH + timeAxisHeight * 0.5;
      const h = Math.round((timeAxisHeight - 2) * dpr);
      const w = Math.round(badgeW * dpr);
      const px = Math.round(badgeX * dpr);
      const py = Math.round(ty * dpr - h / 2);
      const maskPad = Math.round(6 * dpr);

      // Mask 6px left/right inside the time-axis strip so underlying tick characters never appear half-sliced
      const maskLeft = Math.max(Math.round(plotLeft * dpr), px - maskPad);
      const maskRight = Math.min(Math.round((plotLeft + plotWidth) * dpr), px + w + maskPad);
      ctx.fillStyle = canvasBg;
      ctx.fillRect(
        maskLeft,
        Math.round((totalPanesH + 1) * dpr),
        Math.max(0, maskRight - maskLeft),
        Math.max(0, Math.round((timeAxisHeight - 1) * dpr)),
      );

      ctx.fillStyle = bg;
      const r = Math.min(Math.round(3 * dpr), Math.floor(h / 2));
      ctx.beginPath();
      ctx.moveTo(px + r, py);
      ctx.lineTo(px + w - r, py);
      ctx.quadraticCurveTo(px + w, py, px + w, py + r);
      ctx.lineTo(px + w, py + h - r);
      ctx.quadraticCurveTo(px + w, py + h, px + w - r, py + h);
      ctx.lineTo(px + r, py + h);
      ctx.quadraticCurveTo(px, py + h, px, py + h - r);
      ctx.lineTo(px, py + r);
      ctx.quadraticCurveTo(px, py, px + r, py);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = getContrastTextColor(bg);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(formattedTime, px + w / 2, py + h / 2 + 0.5 * dpr);
      ctx.restore();
    }
  }

  // Horizontal crosshair line inside active pane
  const activePane = panes[crosshair.paneIndex];
  if (
    activePane &&
    chOpts.horzLine?.visible !== false &&
    crosshair.y >= 0 &&
    crosshair.y <= activePane.getHeight()
  ) {
    const cyAbs = activePane.getTop() + crosshair.y;
    ctx.save();
    ctx.strokeStyle = chOpts.horzLine?.color ?? 'rgba(134, 137, 147, 0.55)';
    const horzStrokePx = Math.max(1, Math.round((chOpts.horzLine?.width ?? 1) * dpr));
    ctx.lineWidth = horzStrokePx;
    setCanvasDash(ctx, chOpts.horzLine?.style ?? LineStyle.Dashed, dpr);
    const hy = snapDeviceStrokeCenterPx(cyAbs, dpr, horzStrokePx);
    ctx.beginPath();
    ctx.moveTo(Math.round(plotLeft * dpr), hy);
    ctx.lineTo(Math.round((plotLeft + plotWidth) * dpr), hy);
    ctx.stroke();
    ctx.restore();

    if (chOpts.horzLine?.labelVisible !== false && crosshair.price !== null) {
      const bg = chOpts.horzLine?.labelBackgroundColor ?? '#2962FF';
      const fg = getContrastTextColor(bg);
      const pillH = Math.max(17, fontSize + 5);
      if (rightAxisWidth > 0) {
        const rScale = activePane.getOrCreatePriceScale('right');
        const pVal = rScale.coordinateToPrice(crosshair.y);
        if (pVal !== null) {
          const isEdge = rScale.options().labelAlign === 'edge';
          drawAxisPill(
            ctx,
            plotLeft + plotWidth + 1,
            cyAbs,
            isEdge ? Math.max(10, rightAxisWidth - 1) : rightAxisWidth - 2,
            pillH,
            bg,
            rScale.formatPrice(pVal),
            fg,
            axisFont,
            dpr,
            isEdge,
            isEdge ? 3 : 9,
            'left',
          );
        }
      }
      if (leftAxisWidth > 0) {
        const lScale = activePane.getOrCreatePriceScale('left');
        const pVal = lScale.coordinateToPrice(crosshair.y);
        if (pVal !== null) {
          const isEdge = lScale.options().labelAlign === 'edge';
          drawAxisPill(
            ctx,
            isEdge ? 0 : 1,
            cyAbs,
            isEdge ? Math.max(10, leftAxisWidth - 1) : leftAxisWidth - 2,
            pillH,
            bg,
            lScale.formatPrice(pVal),
            fg,
            axisFont,
            dpr,
            !isEdge,
            isEdge ? 3 : 9,
            'right',
          );
        }
      }
    }
  }
}
