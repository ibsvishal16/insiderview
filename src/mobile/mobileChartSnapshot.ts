/**
 * HiDPI Chart-with-Levels PNG Snapshot Compositor for Insiderview Mobile & Web.
 *
 * Captures the complete visual analysis cleanly even when Android `FLAG_SECURE`
 * screenshot prevention is enabled:
 *  - Header bar: Symbol, Timeframe, Exchange, Live Price & Δ%, Latest OHLC, Indicator summary, Timestamp
 *  - Base chart canvases (candlesticks, wicks, indicators, grid, axes) + Volume Profile canvas
 *  - All user drawings & levels (live SVG overlay rasterization with full Canvas 2D fallback for
 *    horizontal lines, rays, trendlines, Fib retracements, zones/rectangles, long/short RR, vlines, text)
 *  - All trading levels (Open Positions Entry/SL/TP with projected P&L badges, Pending Orders,
 *    Draft Order Plan, and Active Price Alerts) projected through `controller.priceToCoordinate`
 *  - Privacy-safe by design: never renders wallet balances, equity, email, or API credentials.
 */

import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import type { ChartDrawingObject } from '../chart-engine/drawing-tools';
import { isSameInstrumentId } from '../services/cloudSyncClient';
import { formatPaperCurrency } from '../services/trading/DualPaperAccounts';
import {
  evaluateMobilePositionLive,
  type MobilePaperPositionLike,
} from '../services/trading/MobilePaperBrokerEngine';
import type { CanonicalCandle, Timeframe } from '../types/market';
import type { MobileSymbolEntry, WatchlistQuoteItem } from './mobileMarketFeed';
import type { MobileDraftOrderPlan, MobilePendingOrder } from './MobileOrderLinesOverlay';

export interface MobileChartSnapshotAlert {
  id: string;
  instrumentId: string;
  price?: number;
  status: string;
  label?: string;
  note?: string;
}

export interface MobileChartSnapshotPalette {
  bg: string;
  surface: string;
  border: string;
  text: string;
  textStrong: string;
  muted: string;
  green: string;
  red: string;
  accent: string;
  isLight: boolean;
}

export interface MobileChartSnapshotPosition extends MobilePaperPositionLike {
  slPrice?: number | null;
  tpPrice?: number | null;
}

export interface MobileChartSnapshotOptions {
  chartMainEl: HTMLElement | null;
  chartHostEl: HTMLElement | null;
  controller: CandlestickChartController | null;
  activeSymbol: MobileSymbolEntry;
  timeframe: Timeframe;
  latestBar: CanonicalCandle | null;
  livePrice: number | null;
  barDeltaPct: number | null;
  indicatorLabels?: readonly string[];
  drawings?: readonly ChartDrawingObject[];
  openPositions?: readonly MobileChartSnapshotPosition[];
  pendingOrders?: readonly MobilePendingOrder[];
  draftPlan?: MobileDraftOrderPlan | null;
  alerts?: readonly MobileChartSnapshotAlert[];
  quotes?: Record<string, WatchlistQuoteItem>;
  palette: MobileChartSnapshotPalette;
  nowMs?: number;
}

export interface MobileChartSnapshotResult {
  dataUrl: string;
  width: number;
  height: number;
  fileName: string;
  title: string;
  caption: string;
  levelsRenderedCount: number;
  drawingsRenderedCount: number;
}

const HEADER_HEIGHT_PX = 54;
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatSnapshotTimestamp(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getDate())} ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()} · ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function buildChartShareFileName(symbol: string, timeframe: string, nowMs = Date.now()): string {
  const safeSym = String(symbol || 'CHART')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 32);
  const safeTf = String(timeframe || '15m').replace(/[^A-Za-z0-9]/g, '');
  const d = new Date(nowMs);
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}`;
  return `Insiderview_${safeSym}_${safeTf}_${stamp}.png`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function setLineStyleDash(ctx: CanvasRenderingContext2D, lineStyle?: string): void {
  if (typeof ctx.setLineDash !== 'function') return;
  if (lineStyle === 'dashed') {
    ctx.setLineDash([6, 4]);
  } else if (lineStyle === 'dotted') {
    ctx.setLineDash([2, 3]);
  } else {
    ctx.setLineDash([]);
  }
}

async function tryRasterizeSvgElement(
  svgEl: SVGSVGElement,
  width: number,
  height: number,
  timeoutMs = 350,
): Promise<HTMLImageElement | null> {
  if (typeof window === 'undefined' || typeof XMLSerializer === 'undefined' || typeof Image === 'undefined') {
    return null;
  }
  try {
    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(Math.max(1, Math.round(width))));
    clone.setAttribute('height', String(Math.max(1, Math.round(height))));
    if (!clone.getAttribute('viewBox')) {
      clone.setAttribute('viewBox', `0 0 ${Math.max(1, Math.round(width))} ${Math.max(1, Math.round(height))}`);
    }
    const serialized = new XMLSerializer().serializeToString(clone);
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`;
    return await new Promise<HTMLImageElement | null>((resolve) => {
      let settled = false;
      const done = (img: HTMLImageElement | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(img);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      const img = new Image();
      img.onload = () => done(img);
      img.onerror = () => done(null);
      img.src = dataUrl;
    });
  } catch {
    return null;
  }
}

function drawHorizontalLevelBadge(
  ctx: CanvasRenderingContext2D,
  opts: {
    y: number;
    plotLeft: number;
    plotRight: number;
    totalWidth: number;
    color: string;
    label: string;
    priceText: string;
    dashed?: boolean;
    lineWidth?: number;
    isLight: boolean;
  },
): void {
  const { y, plotLeft, plotRight, totalWidth, color, label, priceText, dashed = true, lineWidth = 1.25 } = opts;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  if (typeof ctx.setLineDash === 'function') {
    ctx.setLineDash(dashed ? [5, 4] : []);
  }
  ctx.beginPath();
  ctx.moveTo(plotLeft, y);
  ctx.lineTo(plotRight, y);
  ctx.stroke();
  if (typeof ctx.setLineDash === 'function') {
    ctx.setLineDash([]);
  }

  // Left/inner badge pill (label + optional projected P&L)
  ctx.font = '700 10px "Inter", "Segoe UI", system-ui, sans-serif';
  const labelW = Math.ceil(ctx.measureText(label).width) + 12;
  const pillH = 18;
  const pillX = Math.max(plotLeft + 6, Math.min(plotRight - labelW - 6, plotLeft + 8));
  const pillY = y - pillH / 2;

  ctx.fillStyle = color;
  drawRoundedRect(ctx, pillX, pillY, labelW, pillH, 4);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(label, pillX + 6, y + 0.5);

  // Right price-scale badge pill
  const priceTagW = Math.max(54, Math.ceil(ctx.measureText(priceText).width) + 10);
  const priceTagX = Math.min(totalWidth - priceTagW - 2, plotRight + 2);
  ctx.fillStyle = color;
  drawRoundedRect(ctx, priceTagX, pillY, priceTagW, pillH, 3);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.fillText(priceText, priceTagX + priceTagW / 2, y + 0.5);
  ctx.restore();
}

function renderDrawingsFallbackOnCanvas(
  ctx: CanvasRenderingContext2D,
  drawings: readonly ChartDrawingObject[],
  controller: CandlestickChartController | null,
  originY: number,
  plotLeft: number,
  plotRight: number,
  plotTop: number,
  plotBottom: number,
  totalWidth: number,
  pricePrecision: number,
  isLight: boolean,
): number {
  if (!controller || drawings.length === 0) return 0;
  let rendered = 0;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, originY, totalWidth, plotBottom - originY);
  ctx.clip();

  for (const d of drawings) {
    if (d.visible === false || !d.points || d.points.length === 0) continue;
    const color = d.color || '#38BDF8';
    const lw = d.lineWidth || 2;
    const pts = d.points.map((pt) => {
      const x = controller.timeToCoordinate(pt.timeSec);
      const y = controller.priceToCoordinate(pt.price);
      return {
        x: typeof x === 'number' && Number.isFinite(x) ? x : null,
        y: typeof y === 'number' && Number.isFinite(y) ? originY + y : null,
        price: pt.price,
      };
    });

    if (d.tool === 'hline' || d.tool === 'hray') {
      const p0 = pts[0];
      if (p0.y === null || p0.y < plotTop - 20 || p0.y > plotBottom + 20) continue;
      const startX = d.tool === 'hray' && p0.x !== null ? Math.max(plotLeft, p0.x) : plotLeft;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      setLineStyleDash(ctx, d.lineStyle);
      ctx.beginPath();
      ctx.moveTo(startX, p0.y);
      ctx.lineTo(plotRight, p0.y);
      ctx.stroke();
      ctx.restore();

      const priceStr = p0.price.toFixed(pricePrecision);
      const customText = d.text?.trim();
      if (customText || d.showPriceLabel !== false) {
        drawHorizontalLevelBadge(ctx, {
          y: p0.y,
          plotLeft: startX,
          plotRight,
          totalWidth,
          color,
          label: customText || priceStr,
          priceText: priceStr,
          dashed: d.lineStyle === 'dashed' || d.lineStyle === 'dotted',
          lineWidth: lw,
          isLight,
        });
      }
      rendered += 1;
      continue;
    }

    if (d.tool === 'vline') {
      const p0 = pts[0];
      if (p0.x === null || p0.x < plotLeft || p0.x > plotRight) continue;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      setLineStyleDash(ctx, d.lineStyle);
      ctx.beginPath();
      ctx.moveTo(p0.x, plotTop);
      ctx.lineTo(p0.x, plotBottom);
      ctx.stroke();
      ctx.restore();
      rendered += 1;
      continue;
    }

    if (d.tool === 'text') {
      const p0 = pts[0];
      if (p0.x === null || p0.y === null) continue;
      const txt = d.text?.trim() || 'Level';
      ctx.save();
      ctx.font = `700 ${Math.max(10, Math.min(20, d.fontSize || 12))}px "Inter", "Segoe UI", sans-serif`;
      ctx.fillStyle = d.textColor || color;
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, p0.x, p0.y);
      ctx.restore();
      rendered += 1;
      continue;
    }

    if (pts.length >= 2 && pts[0].x !== null && pts[0].y !== null && pts[1].x !== null && pts[1].y !== null) {
      const p0 = pts[0];
      const p1 = pts[1];

      if (d.tool === 'rectangle' || d.tool === 'measure' || d.tool === 'dateRange') {
        const rx = Math.min(p0.x!, p1.x!);
        const ry = Math.min(p0.y!, p1.y!);
        const rw = Math.abs(p1.x! - p0.x!);
        const rh = Math.abs(p1.y! - p0.y!);
        ctx.save();
        ctx.fillStyle = d.fillColor || color;
        ctx.globalAlpha = typeof d.fillOpacity === 'number' ? Math.max(0.05, Math.min(0.6, d.fillOpacity)) : 0.16;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        setLineStyleDash(ctx, d.lineStyle);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.restore();
        rendered += 1;
        continue;
      }

      if (d.tool === 'fibRetracement') {
        const fibRatios = (d.fibLevels?.filter((f) => f.enabled) ?? [
          { ratio: 0, color: '#94A3B8' },
          { ratio: 0.236, color: '#F43F5E' },
          { ratio: 0.382, color: '#F59E0B' },
          { ratio: 0.5, color: '#10B981' },
          { ratio: 0.618, color: '#38BDF8' },
          { ratio: 0.786, color: '#A855F7' },
          { ratio: 1, color: '#94A3B8' },
        ]);
        const leftX = Math.min(p0.x!, p1.x!);
        const rightX = d.extendRight ? plotRight : Math.max(p0.x!, p1.x!);
        const priceSpan = p1.price - p0.price;
        for (const lvl of fibRatios) {
          const lvlPrice = p1.price - priceSpan * lvl.ratio;
          const rawY = controller.priceToCoordinate(lvlPrice);
          if (typeof rawY !== 'number' || !Number.isFinite(rawY)) continue;
          const ly = originY + rawY;
          const lvlColor = d.fibUnicolor && d.fibUnicolorColor ? d.fibUnicolorColor : lvl.color || color;
          ctx.save();
          ctx.strokeStyle = lvlColor;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(leftX, ly);
          ctx.lineTo(rightX, ly);
          ctx.stroke();
          ctx.font = '700 9.5px "Inter", "Segoe UI", sans-serif';
          ctx.fillStyle = lvlColor;
          ctx.textBaseline = 'bottom';
          ctx.fillText(`${lvl.ratio} (${lvlPrice.toFixed(pricePrecision)})`, leftX + 4, ly - 2);
          ctx.restore();
        }
        rendered += 1;
        continue;
      }

      // Trendline, ray, brush, path, longPosition, shortPosition
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      setLineStyleDash(ctx, d.lineStyle);
      ctx.beginPath();
      ctx.moveTo(p0.x!, p0.y!);
      for (let i = 1; i < pts.length; i += 1) {
        const pi = pts[i];
        if (pi.x !== null && pi.y !== null) {
          ctx.lineTo(pi.x, pi.y);
        }
      }
      ctx.stroke();
      ctx.restore();
      rendered += 1;
    }
  }

  ctx.restore();
  return rendered;
}

/**
 * Composites the live chart canvases, Volume Profile overlay, Drawing overlay (SVG + Canvas 2D
 * fallback), Open/Pending/Draft trading levels (with projected SL/TP P&L), and Price Alerts into
 * a crisp HiDPI PNG suitable for native Android sharing (even under FLAG_SECURE) or Web sharing.
 */
export async function captureMobileChartWithLevelsSnapshot(
  opts: MobileChartSnapshotOptions,
): Promise<MobileChartSnapshotResult> {
  const {
    chartMainEl,
    chartHostEl,
    controller,
    activeSymbol,
    timeframe,
    latestBar,
    livePrice,
    barDeltaPct,
    indicatorLabels = [],
    drawings = [],
    openPositions = [],
    pendingOrders = [],
    draftPlan = null,
    alerts = [],
    quotes = {},
    palette,
    nowMs = Date.now(),
  } = opts;

  const hostRect = chartHostEl?.getBoundingClientRect();
  const mainRect = chartMainEl?.getBoundingClientRect();
  const chartW = Math.max(360, Math.round(hostRect?.width || mainRect?.width || 420));
  const chartH = Math.max(260, Math.round(hostRect?.height || mainRect?.height || 520));
  const totalW = chartW;
  const totalH = HEADER_HEIGHT_PX + chartH;

  const dpr =
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? Math.min(Math.max(window.devicePixelRatio, 2), 3)
      : 2;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(totalW * dpr);
  canvas.height = Math.round(totalH * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable for chart snapshot.');
  }

  ctx.scale(dpr, dpr);

  // 1. Background fill
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, totalW, totalH);

  // 2. Top Analysis Header Strip (Symbol · TF · Live Price · OHLC · Indicator list · Insiderview brand)
  ctx.fillStyle = palette.surface;
  ctx.fillRect(0, 0, totalW, HEADER_HEIGHT_PX);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, HEADER_HEIGHT_PX - 0.5);
  ctx.lineTo(totalW, HEADER_HEIGHT_PX - 0.5);
  ctx.stroke();

  const precision = activeSymbol.pricePrecision;
  const displayPx = livePrice ?? latestBar?.close ?? null;
  const isUp = barDeltaPct !== null ? barDeltaPct >= 0 : latestBar ? latestBar.close >= latestBar.open : true;
  const pxColor = isUp ? palette.green : palette.red;

  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  // Row 1 Left: Symbol + Timeframe pill + Live Price + Δ%
  let cursorX = 12;
  ctx.font = '800 14px "Inter", "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = palette.textStrong;
  ctx.fillText(activeSymbol.symbol, cursorX, 18);
  cursorX += Math.ceil(ctx.measureText(activeSymbol.symbol).width) + 7;

  // Timeframe pill
  ctx.font = '700 10.5px "Inter", "Segoe UI", system-ui, sans-serif';
  const tfText = String(timeframe);
  const tfW = Math.ceil(ctx.measureText(tfText).width) + 12;
  ctx.fillStyle = palette.accent;
  drawRoundedRect(ctx, cursorX, 9.5, tfW, 17, 5);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(tfText, cursorX + 6, 18);
  cursorX += tfW + 8;

  if (displayPx !== null && Number.isFinite(displayPx)) {
    const pxStr = displayPx.toFixed(precision);
    ctx.font = '800 13px "Inter", "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = pxColor;
    ctx.fillText(pxStr, cursorX, 18);
    cursorX += Math.ceil(ctx.measureText(pxStr).width) + 6;
    if (barDeltaPct !== null && Number.isFinite(barDeltaPct)) {
      const deltaStr = `${barDeltaPct >= 0 ? '+' : ''}${barDeltaPct.toFixed(2)}%`;
      ctx.font = '700 10.5px "Inter", "Segoe UI", system-ui, sans-serif';
      ctx.fillText(deltaStr, cursorX, 18);
    }
  }

  // Row 1 Right: INSIDERVIEW Brand + Timestamp
  ctx.textAlign = 'right';
  ctx.font = '800 11px "Inter", "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = palette.accent;
  ctx.fillText('INSIDERVIEW', totalW - 12, 16);

  ctx.font = '600 9.5px "Inter", "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = palette.muted;
  ctx.fillText(formatSnapshotTimestamp(nowMs), totalW - 12, 37);

  // Row 2 Left: OHLC + Active Indicator Summary
  ctx.textAlign = 'left';
  ctx.font = '600 10px "Inter", "Segoe UI", system-ui, sans-serif';
  const ohlcParts: string[] = [];
  if (latestBar) {
    ohlcParts.push(
      `O ${latestBar.open.toFixed(precision)}  H ${latestBar.high.toFixed(precision)}  L ${latestBar.low.toFixed(precision)}  C ${latestBar.close.toFixed(precision)}`,
    );
  }
  if (indicatorLabels.length > 0) {
    ohlcParts.push(indicatorLabels.slice(0, 3).join(' · '));
  }
  const subLine = ohlcParts.join('   |   ') || activeSymbol.category;
  ctx.fillStyle = palette.muted;
  ctx.fillText(subLine, 12, 38, Math.max(120, totalW - 165));
  ctx.restore();

  // 3. Composite all visible <canvas> elements from the chart stage (tv-engine + Volume Profile)
  const scanRoot = chartMainEl ?? chartHostEl;
  const baseLeft = hostRect?.left ?? mainRect?.left ?? 0;
  const baseTop = hostRect?.top ?? mainRect?.top ?? 0;

  if (scanRoot) {
    const canvases = Array.from(scanRoot.querySelectorAll('canvas'));
    for (const srcCanvas of canvases) {
      if (srcCanvas.width === 0 || srcCanvas.height === 0) continue;
      const r = srcCanvas.getBoundingClientRect();
      const drawX = r.width > 0 ? r.left - baseLeft : 0;
      const drawY = HEADER_HEIGHT_PX + (r.height > 0 ? r.top - baseTop : 0);
      const drawW = r.width > 0 ? r.width : chartW;
      const drawH = r.height > 0 ? r.height : chartH;
      try {
        ctx.drawImage(srcCanvas, drawX, drawY, drawW, drawH);
      } catch {
        // Ignore cross-origin or empty canvas quirks
      }
    }
  }

  const bounds = controller?.getPlotAreaBounds();
  const plotLeft = bounds && bounds.width > 40 ? bounds.left : 0;
  const plotRight = bounds && bounds.width > 40 ? bounds.left + bounds.width : Math.max(120, totalW - 64);
  const plotTop = HEADER_HEIGHT_PX + (bounds && bounds.height > 40 ? bounds.top : 0);
  const plotBottom = HEADER_HEIGHT_PX + (bounds && bounds.height > 40 ? bounds.top + bounds.height : chartH - 26);

  // 4. Composite User Drawings / Levels (try exact live SVG overlay first, fallback to Canvas 2D)
  const symbolDrawings = drawings.filter(
    (d) => d.visible !== false && isSameInstrumentId(d.instrumentId, activeSymbol.id),
  );
  let drawingsRenderedCount = 0;
  let svgRasterized = false;

  if (scanRoot && symbolDrawings.length > 0) {
    const drawingSvg = scanRoot.querySelector('svg[data-testid="mobile-drawing-overlay"], svg') as SVGSVGElement | null;
    if (drawingSvg) {
      const sr = drawingSvg.getBoundingClientRect();
      const sw = sr.width > 0 ? sr.width : chartW;
      const sh = sr.height > 0 ? sr.height : chartH;
      const img = await tryRasterizeSvgElement(drawingSvg, sw, sh);
      if (img) {
        try {
          ctx.drawImage(
            img,
            sr.width > 0 ? sr.left - baseLeft : 0,
            HEADER_HEIGHT_PX + (sr.height > 0 ? sr.top - baseTop : 0),
            sw,
            sh,
          );
          svgRasterized = true;
          drawingsRenderedCount = symbolDrawings.length;
        } catch {
          svgRasterized = false;
        }
      }
    }
  }

  if (!svgRasterized && symbolDrawings.length > 0) {
    drawingsRenderedCount = renderDrawingsFallbackOnCanvas(
      ctx,
      symbolDrawings,
      controller,
      HEADER_HEIGHT_PX,
      plotLeft,
      plotRight,
      plotTop,
      plotBottom,
      totalW,
      precision,
      palette.isLight,
    );
  }

  // 5. Composite All Trading Levels (Open Positions Entry/SL/TP with Projected P&L, Pending Orders, Draft Plan, Price Alerts)
  let levelsRenderedCount = drawingsRenderedCount;

  const projectY = (price: number | null | undefined): number | null => {
    if (!controller || typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return null;
    const raw = controller.priceToCoordinate(price);
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
    const y = HEADER_HEIGHT_PX + raw;
    if (y < plotTop - 16 || y > plotBottom + 16) return null;
    return y;
  };

  // 5a. Open Positions (Entry + SL + TP with projected P&L!)
  for (const pos of openPositions) {
    if (!isSameInstrumentId(pos.instrumentId, activeSymbol.id)) continue;
    const isLong = pos.side === 'LONG';
    const entryY = projectY(pos.entryPrice);
    if (entryY !== null) {
      const liveEval = evaluateMobilePositionLive(pos, {
        activeSymbolId: activeSymbol.id,
        activeLivePrice: displayPx,
        quotes,
        nowMs,
      });
      const pnlStr = formatPaperCurrency(liveEval.netPnl, liveEval.accountCurrency, true);
      drawHorizontalLevelBadge(ctx, {
        y: entryY,
        plotLeft,
        plotRight,
        totalWidth: totalW,
        color: isLong ? '#10B981' : '#EF4444',
        label: `${isLong ? 'BUY' : 'SELL'} ${pos.qty} · ${pnlStr}`,
        priceText: pos.entryPrice.toFixed(precision),
        dashed: false,
        lineWidth: 1.5,
        isLight: palette.isLight,
      });
      levelsRenderedCount += 1;
    }

    if (typeof pos.slPrice === 'number' && pos.slPrice > 0) {
      const slY = projectY(pos.slPrice);
      if (slY !== null) {
        const slEval = evaluateMobilePositionLive(pos, {
          activeSymbolId: activeSymbol.id,
          activeLivePrice: displayPx,
          quotes,
          nowMs,
          exitPriceOverride: pos.slPrice,
        });
        const slPnl = formatPaperCurrency(slEval.netPnl, slEval.accountCurrency, true);
        drawHorizontalLevelBadge(ctx, {
          y: slY,
          plotLeft,
          plotRight,
          totalWidth: totalW,
          color: slEval.netPnl > 0 ? '#10B981' : '#EF4444',
          label: `SL · ${slPnl}`,
          priceText: pos.slPrice.toFixed(precision),
          dashed: true,
          lineWidth: 1.35,
          isLight: palette.isLight,
        });
        levelsRenderedCount += 1;
      }
    }

    if (typeof pos.tpPrice === 'number' && pos.tpPrice > 0) {
      const tpY = projectY(pos.tpPrice);
      if (tpY !== null) {
        const tpEval = evaluateMobilePositionLive(pos, {
          activeSymbolId: activeSymbol.id,
          activeLivePrice: displayPx,
          quotes,
          nowMs,
          exitPriceOverride: pos.tpPrice,
        });
        const tpPnl = formatPaperCurrency(tpEval.netPnl, tpEval.accountCurrency, true);
        drawHorizontalLevelBadge(ctx, {
          y: tpY,
          plotLeft,
          plotRight,
          totalWidth: totalW,
          color: tpEval.netPnl < 0 ? '#EF4444' : '#10B981',
          label: `TP · ${tpPnl}`,
          priceText: pos.tpPrice.toFixed(precision),
          dashed: true,
          lineWidth: 1.35,
          isLight: palette.isLight,
        });
        levelsRenderedCount += 1;
      }
    }
  }

  // 5b. Pending Orders (Entry + SL + TP)
  for (const ord of pendingOrders) {
    if (!isSameInstrumentId(ord.instrumentId, activeSymbol.id)) continue;
    const ordY = projectY(ord.limitPrice);
    if (ordY !== null) {
      drawHorizontalLevelBadge(ctx, {
        y: ordY,
        plotLeft,
        plotRight,
        totalWidth: totalW,
        color: ord.side === 'LONG' ? '#0EA5E9' : '#F97316',
        label: `${ord.orderType.replace('_', ' ')} ${ord.qty}`,
        priceText: ord.limitPrice.toFixed(precision),
        dashed: true,
        lineWidth: 1.35,
        isLight: palette.isLight,
      });
      levelsRenderedCount += 1;
    }
    if (typeof ord.slPrice === 'number' && ord.slPrice > 0) {
      const slY = projectY(ord.slPrice);
      if (slY !== null) {
        drawHorizontalLevelBadge(ctx, {
          y: slY,
          plotLeft,
          plotRight,
          totalWidth: totalW,
          color: '#EF4444',
          label: 'ORDER SL',
          priceText: ord.slPrice.toFixed(precision),
          dashed: true,
          isLight: palette.isLight,
        });
        levelsRenderedCount += 1;
      }
    }
    if (typeof ord.tpPrice === 'number' && ord.tpPrice > 0) {
      const tpY = projectY(ord.tpPrice);
      if (tpY !== null) {
        drawHorizontalLevelBadge(ctx, {
          y: tpY,
          plotLeft,
          plotRight,
          totalWidth: totalW,
          color: '#10B981',
          label: 'ORDER TP',
          priceText: ord.tpPrice.toFixed(precision),
          dashed: true,
          isLight: palette.isLight,
        });
        levelsRenderedCount += 1;
      }
    }
  }

  // 5c. Draft Order Plan
  if (draftPlan && isSameInstrumentId(draftPlan.instrumentId, activeSymbol.id)) {
    const draftY = projectY(draftPlan.entryPrice);
    if (draftY !== null) {
      drawHorizontalLevelBadge(ctx, {
        y: draftY,
        plotLeft,
        plotRight,
        totalWidth: totalW,
        color: draftPlan.side === 'LONG' ? '#2563EB' : '#EA580C',
        label: `PLAN ${draftPlan.side} ${draftPlan.orderMode}`,
        priceText: draftPlan.entryPrice.toFixed(precision),
        dashed: true,
        isLight: palette.isLight,
      });
      levelsRenderedCount += 1;
    }
    const draftSlY = projectY(draftPlan.slPrice);
    if (draftSlY !== null && draftPlan.slPrice !== null) {
      drawHorizontalLevelBadge(ctx, {
        y: draftSlY,
        plotLeft,
        plotRight,
        totalWidth: totalW,
        color: '#EF4444',
        label: 'PLAN SL',
        priceText: draftPlan.slPrice.toFixed(precision),
        dashed: true,
        isLight: palette.isLight,
      });
      levelsRenderedCount += 1;
    }
    const draftTpY = projectY(draftPlan.tpPrice);
    if (draftTpY !== null && draftPlan.tpPrice !== null) {
      drawHorizontalLevelBadge(ctx, {
        y: draftTpY,
        plotLeft,
        plotRight,
        totalWidth: totalW,
        color: '#10B981',
        label: 'PLAN TP',
        priceText: draftPlan.tpPrice.toFixed(precision),
        dashed: true,
        isLight: palette.isLight,
      });
      levelsRenderedCount += 1;
    }
  }

  // 5d. Active Price Alerts matching active symbol
  for (const al of alerts) {
    if (al.status !== 'ACTIVE' || !isSameInstrumentId(al.instrumentId, activeSymbol.id)) continue;
    const alY = projectY(al.price);
    if (alY !== null && typeof al.price === 'number') {
      drawHorizontalLevelBadge(ctx, {
        y: alY,
        plotLeft,
        plotRight,
        totalWidth: totalW,
        color: '#F59E0B',
        label: al.note?.trim() ? `ALERT · ${al.note.trim().slice(0, 22)}` : 'PRICE ALERT',
        priceText: al.price.toFixed(precision),
        dashed: true,
        lineWidth: 1.2,
        isLight: palette.isLight,
      });
      levelsRenderedCount += 1;
    }
  }

  // 6. Subtle Bottom-Left Insiderview Watermark Pill
  ctx.save();
  const wmText = 'Insiderview · Chart Snapshot';
  ctx.font = '700 10px "Inter", "Segoe UI", system-ui, sans-serif';
  const wmW = Math.ceil(ctx.measureText(wmText).width) + 14;
  const wmX = plotLeft + 10;
  const wmY = plotBottom - 26;
  ctx.fillStyle = palette.isLight ? 'rgba(255, 255, 255, 0.78)' : 'rgba(11, 15, 25, 0.72)';
  drawRoundedRect(ctx, wmX, wmY, wmW, 18, 5);
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 0.8;
  ctx.stroke();
  ctx.fillStyle = palette.muted;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(wmText, wmX + 7, wmY + 9.5);
  ctx.restore();

  const dataUrl = canvas.toDataURL('image/png');
  const fileName = buildChartShareFileName(activeSymbol.symbol, String(timeframe), nowMs);
  const pxCaption = displayPx !== null ? ` @ ${displayPx.toFixed(precision)}` : '';
  const title = `${activeSymbol.symbol} (${timeframe}) Chart`;
  const caption = `${activeSymbol.symbol} (${timeframe})${pxCaption} · Shared from Insiderview`;

  return {
    dataUrl,
    width: totalW,
    height: totalH,
    fileName,
    title,
    caption,
    levelsRenderedCount,
    drawingsRenderedCount,
  };
}
