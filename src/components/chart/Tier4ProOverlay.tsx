import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from 'react';
import { createPortal } from 'react-dom';
import { Eye, EyeOff, Settings } from 'lucide-react';
import { SolidTrashIcon } from '../icons/SolidTrashIcon';
import {
  computeAutoFib,
  computeCandlePatterns,
  computeLinRegChannel,
  computeZigZag,
  getFiftyTwoWeekLineDash,
  hexToRgba,
  isFiftyTwoWeekVisibleOnTimeframe,
  type AutoFibComputedResult,
  type CandlePatternsComputedResult,
  type CandlestickChartController,
  type LinRegChannelComputedResult,
  type ZigZagComputedResult,
} from '../../chart-engine';
import type {
  AppThemeId,
  AutoFibSettings,
  CandlePatternsSettings,
  CanonicalCandle,
  LinRegChannelSettings,
  Tier4OverlayTarget,
  Timeframe,
  ZigZagSettings,
} from '../../types/market';
import { useControllerViewportSync } from './workspace/useControllerViewportSync';

export interface Tier4OverlayComputedBundle {
  autoFib: AutoFibComputedResult | null;
  candlePatterns: CandlePatternsComputedResult | null;
  linRegChannel: LinRegChannelComputedResult | null;
  zigZag: ZigZagComputedResult | null;
}

export interface Tier4ProOverlayHandle {
  requestDraw: () => void;
  hitTestPoint: (plotX: number, plotY: number, includeBoxes?: boolean) => Tier4OverlayTarget | null;
  getComputedBundle: () => Tier4OverlayComputedBundle;
}

export interface Tier4ProOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: readonly CanonicalCandle[];
  selectedSymbol: string;
  activeTimeframe: Timeframe;
  effectivePrecision: number;
  autoFibSettings: AutoFibSettings;
  candlePatternsSettings: CandlePatternsSettings;
  linRegChannelSettings: LinRegChannelSettings;
  zigZagSettings: ZigZagSettings;
  appTheme: AppThemeId;
  svgTick?: number;
  onUpdateAutoFib?: (partial: Partial<AutoFibSettings>) => void;
  onToggleAutoFibOff?: () => void;
  onUpdateCandlePatterns?: (partial: Partial<CandlePatternsSettings>) => void;
  onToggleCandlePatternsOff?: () => void;
  onUpdateLinRegChannel?: (partial: Partial<LinRegChannelSettings>) => void;
  onToggleLinRegChannelOff?: () => void;
  onUpdateZigZag?: (partial: Partial<ZigZagSettings>) => void;
  onToggleZigZagOff?: () => void;
  onOpenSettings?: (target: Tier4OverlayTarget) => void;
  onComputedBundle?: (bundle: Tier4OverlayComputedBundle) => void;
  hudPortalContainer?: HTMLDivElement | null;
}

interface HitRegion {
  target: Tier4OverlayTarget;
  // Pass 1: pills / badges OR horizontal/diagonal line segments
  pillRect?: { x: number; y: number; w: number; h: number };
  segment?: { x1: number; y1: number; x2: number; y2: number };
  // Pass 2: shaded background regions (Golden Pocket box or Regression Channel quad)
  boxRect?: { x: number; y: number; w: number; h: number };
  quad?: Array<{ x: number; y: number }>;
}

const LINE_HIT_TOLERANCE_PX = 8;

function formatPriceCommas(price: number, precision: number): string {
  if (!Number.isFinite(price)) return '—';
  const safePrec = Math.max(0, Math.min(8, Math.round(precision)));
  return price.toLocaleString('en-US', {
    minimumFractionDigits: safePrec,
    maximumFractionDigits: safePrec,
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function pointInPolygon(px: number, py: number, poly: ReadonlyArray<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export const Tier4ProOverlay = React.memo(
  forwardRef<Tier4ProOverlayHandle, Tier4ProOverlayProps>(function Tier4ProOverlay(
    {
      controllerRef,
      plotBounds,
      candles,
      selectedSymbol,
      activeTimeframe,
      effectivePrecision,
      autoFibSettings,
      candlePatternsSettings,
      linRegChannelSettings,
      zigZagSettings,
      appTheme,
      svgTick = 0,
      onUpdateAutoFib,
      onToggleAutoFibOff,
      onUpdateCandlePatterns,
      onToggleCandlePatternsOff,
      onUpdateLinRegChannel,
      onToggleLinRegChannelOff,
      onUpdateZigZag,
      onToggleZigZagOff,
      onOpenSettings,
      onComputedBundle,
      hudPortalContainer,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const hitRegionsRef = useRef<HitRegion[]>([]);
    const bundleRef = useRef<Tier4OverlayComputedBundle>({
      autoFib: null,
      candlePatterns: null,
      linRegChannel: null,
      zigZag: null,
    });

    const isFibTfVisible = useMemo(
      () => isFiftyTwoWeekVisibleOnTimeframe(autoFibSettings.visibility, activeTimeframe),
      [autoFibSettings.visibility, activeTimeframe],
    );
    const isPatternsTfVisible = useMemo(
      () => isFiftyTwoWeekVisibleOnTimeframe(candlePatternsSettings.visibility, activeTimeframe),
      [candlePatternsSettings.visibility, activeTimeframe],
    );
    const isLinRegTfVisible = useMemo(
      () => isFiftyTwoWeekVisibleOnTimeframe(linRegChannelSettings.visibility, activeTimeframe),
      [linRegChannelSettings.visibility, activeTimeframe],
    );
    const isZigZagTfVisible = useMemo(
      () => isFiftyTwoWeekVisibleOnTimeframe(zigZagSettings.visibility, activeTimeframe),
      [zigZagSettings.visibility, activeTimeframe],
    );

    const anyEnabled =
      autoFibSettings.enabled ||
      candlePatternsSettings.enabled ||
      linRegChannelSettings.enabled ||
      zigZagSettings.enabled;

    const isFibRender = autoFibSettings.enabled && !autoFibSettings.hidden && isFibTfVisible;
    const isPatternsRender =
      candlePatternsSettings.enabled && !candlePatternsSettings.hidden && isPatternsTfVisible;
    const isLinRegRender =
      linRegChannelSettings.enabled && !linRegChannelSettings.hidden && isLinRegTfVisible;
    const isZigZagRender = zigZagSettings.enabled && !zigZagSettings.hidden && isZigZagTfVisible;

    const anyRenderActive = isFibRender || isPatternsRender || isLinRegRender || isZigZagRender;

    const viewportSyncTick = useControllerViewportSync(controllerRef, anyRenderActive);

    const autoFibResult = useMemo(
      () => (isFibRender ? computeAutoFib(candles, autoFibSettings) : null),
      [candles, autoFibSettings, isFibRender],
    );

    const candlePatternsResult = useMemo(
      () => (isPatternsRender ? computeCandlePatterns(candles, candlePatternsSettings) : null),
      [candles, candlePatternsSettings, isPatternsRender],
    );

    const linRegResult = useMemo(
      () => (isLinRegRender ? computeLinRegChannel(candles, linRegChannelSettings) : null),
      [candles, linRegChannelSettings, isLinRegRender],
    );

    const zigZagResult = useMemo(
      () => (isZigZagRender ? computeZigZag(candles, zigZagSettings) : null),
      [candles, zigZagSettings, isZigZagRender],
    );

    const bundle = useMemo<Tier4OverlayComputedBundle>(
      () => ({
        autoFib: autoFibResult,
        candlePatterns: candlePatternsResult,
        linRegChannel: linRegResult,
        zigZag: zigZagResult,
      }),
      [autoFibResult, candlePatternsResult, linRegResult, zigZagResult],
    );

    bundleRef.current = bundle;

    const lastBundleSigRef = useRef<string>('');
    useEffect(() => {
      if (!onComputedBundle) return;
      const sig = [
        selectedSymbol,
        activeTimeframe,
        bundle.autoFib ? `${bundle.autoFib.direction}:${bundle.autoFib.anchorHighPrice}:${bundle.autoFib.anchorLowPrice}` : '-',
        bundle.candlePatterns ? `${bundle.candlePatterns.patterns.length}:${bundle.candlePatterns.bullishCount}:${bundle.candlePatterns.bearishCount}` : '-',
        bundle.linRegChannel ? `${bundle.linRegChannel.rSquared.toFixed(3)}:${bundle.linRegChannel.midEnd.toFixed(4)}` : '-',
        bundle.zigZag ? `${bundle.zigZag.legs.length}:${bundle.zigZag.lastLegPct.toFixed(2)}` : '-',
      ].join('|');
      if (sig === lastBundleSigRef.current) return;
      lastBundleSigRef.current = sig;
      onComputedBundle(bundle);
    }, [bundle, onComputedBundle, selectedSymbol, activeTimeframe]);

    const drawOverlay = useCallback(() => {
      const canvas = canvasRef.current;
      const ctrl = controllerRef.current;
      const width = Math.max(0, Math.floor(plotBounds.width));
      const height = Math.max(0, Math.floor(plotBounds.height));
      hitRegionsRef.current = [];
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      const targetW = Math.max(1, Math.round(width * dpr));
      const targetH = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      if (!ctrl || !anyRenderActive || width <= 4 || height <= 4) {
        ctx.restore();
        return;
      }

      const isLight = appTheme === 'light';
      const pillBg = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(13, 18, 30, 0.92)';
      const priceToY = (price: number): number | null => {
        const y = ctrl.priceToCoordinate(price);
        return y !== null && Number.isFinite(y) ? y : null;
      };
      const timeToX = (sec: number): number | null => {
        const x = ctrl.timeToCoordinate(sec as Parameters<CandlestickChartController['timeToCoordinate']>[0]);
        return x !== null && Number.isFinite(x) ? x : null;
      };

      // Offscreen-safe bar-index -> screen-X resolver:
      // Finds two visible anchor candles in O(1) probes so zoomed-in charts NEVER drop
      // Linear Regression Channels, ZigZag legs, or Auto Fib rays whose start bar is offscreen!
      let anchorFirstIdx = -1;
      let anchorFirstX = 0;
      let anchorLastIdx = -1;
      let anchorLastX = 0;
      const nBars = candles.length;
      if (nBars >= 2) {
        const probeCount = Math.min(nBars, 48);
        const step = Math.max(1, Math.floor((nBars - 1) / Math.max(1, probeCount - 1)));
        const tryProbe = (idx: number) => {
          if (idx < 0 || idx >= nBars) return;
          const x = timeToX(Math.floor(candles[idx].openTimeMs / 1000));
          if (x === null) return;
          if (anchorFirstIdx === -1 || idx < anchorFirstIdx) {
            anchorFirstIdx = idx;
            anchorFirstX = x;
          }
          if (anchorLastIdx === -1 || idx > anchorLastIdx) {
            anchorLastIdx = idx;
            anchorLastX = x;
          }
        };
        for (let idx = 0; idx < nBars; idx += step) tryProbe(idx);
        tryProbe(nBars - 1);
        if (anchorFirstIdx !== -1 && anchorFirstIdx === anchorLastIdx) {
          tryProbe(anchorFirstIdx - 1);
          tryProbe(anchorFirstIdx + 1);
        }
      }
      const pxPerBar =
        anchorFirstIdx !== -1 && anchorLastIdx > anchorFirstIdx
          ? (anchorLastX - anchorFirstX) / (anchorLastIdx - anchorFirstIdx)
          : 0;

      const resolveBarX = (barIdx: number, sec: number): number | null => {
        const direct = timeToX(sec);
        if (direct !== null) return direct;
        if (pxPerBar > 0 && anchorFirstIdx !== -1) {
          return anchorFirstX + (barIdx - anchorFirstIdx) * pxPerBar;
        }
        return null;
      };

      const placedBadges: Array<{ x: number; y: number; w: number; h: number }> = [];
      const placeBadgeY = (x: number, preferredY: number, w: number, h: number, preferUp: boolean): number => {
        let y = Math.max(4, Math.min(height - h - 4, preferredY));
        for (let iter = 0; iter < 10; iter += 1) {
          let hit = false;
          for (const b of placedBadges) {
            const xOverlap = x < b.x + b.w + 3 && x + w + 3 > b.x;
            const yOverlap = y < b.y + b.h + 2 && y + h + 2 > b.y;
            if (xOverlap && yOverlap) {
              y = preferUp ? b.y - h - 3 : b.y + b.h + 3;
              hit = true;
              break;
            }
          }
          if (!hit) break;
        }
        y = Math.max(4, Math.min(height - h - 4, y));
        placedBadges.push({ x, y, w, h });
        return y;
      };

      // ======================================================================
      // LAYER 1: LINEAR REGRESSION CHANNEL (Diagonal Shaded Fill + Parallel Rails)
      // ======================================================================
      const lr = bundleRef.current.linRegChannel;
      if (isLinRegRender && lr) {
        const xStartRaw = resolveBarX(lr.startIndex, lr.startTimeSec);
        const xEndRaw = resolveBarX(lr.endIndex, lr.endTimeSec);
        if (xStartRaw !== null && xEndRaw !== null && Math.abs(xEndRaw - xStartRaw) > 2) {
          const yMidS = priceToY(lr.midStart);
          const yMidE = priceToY(lr.midEnd);
          const yUpS = priceToY(lr.upperStart);
          const yUpE = priceToY(lr.upperEnd);
          const yLoS = priceToY(lr.lowerStart);
          const yLoE = priceToY(lr.lowerEnd);

          if (
            yMidS !== null &&
            yMidE !== null &&
            yUpS !== null &&
            yUpE !== null &&
            yLoS !== null &&
            yLoE !== null
          ) {
            // Optional right-edge linear extrapolation in screen space
            let drawEndX = xEndRaw;
            let drawMidE = yMidE;
            let drawUpE = yUpE;
            let drawLoE = yLoE;
            const spanX = xEndRaw - xStartRaw;
            if (linRegChannelSettings.extendRight && spanX > 4 && xEndRaw < width - 2) {
              const extraRatio = (width - xEndRaw) / spanX;
              drawEndX = width;
              drawMidE = yMidE + (yMidE - yMidS) * extraRatio;
              drawUpE = yUpE + (yUpE - yUpS) * extraRatio;
              drawLoE = yLoE + (yLoE - yLoS) * extraRatio;
            }

            if (!(drawEndX <= 0 || xStartRaw >= width)) {
              const quad = [
                { x: xStartRaw, y: yUpS },
                { x: drawEndX, y: drawUpE },
                { x: drawEndX, y: drawLoE },
                { x: xStartRaw, y: yLoS },
              ];

              if (linRegChannelSettings.showFill && linRegChannelSettings.fillOpacity > 0) {
                ctx.save();
                ctx.beginPath();
                ctx.moveTo(quad[0].x, quad[0].y);
                ctx.lineTo(quad[1].x, quad[1].y);
                ctx.lineTo(quad[2].x, quad[2].y);
                ctx.lineTo(quad[3].x, quad[3].y);
                ctx.closePath();
                ctx.fillStyle = hexToRgba(linRegChannelSettings.midLine.color, linRegChannelSettings.fillOpacity);
                ctx.fill();
                ctx.restore();

                hitRegionsRef.current.push({ target: 'linreg_channel', quad });
              }

              // Inner ±1σ bands (subtle dotted rails)
              if (linRegChannelSettings.showInnerBands) {
                const yIuS = priceToY(lr.innerUpperStart);
                const yIuE = priceToY(lr.innerUpperEnd);
                const yIlS = priceToY(lr.innerLowerStart);
                const yIlE = priceToY(lr.innerLowerEnd);
                if (yIuS !== null && yIuE !== null && yIlS !== null && yIlE !== null) {
                  const extraRatio =
                    linRegChannelSettings.extendRight && spanX > 4 && xEndRaw < width - 2
                      ? (width - xEndRaw) / spanX
                      : 0;
                  const drawIuE = yIuE + (yIuE - yIuS) * extraRatio;
                  const drawIlE = yIlE + (yIlE - yIlS) * extraRatio;
                  ctx.save();
                  ctx.setLineDash([2, 3]);
                  ctx.lineWidth = 1;
                  ctx.strokeStyle = hexToRgba(linRegChannelSettings.midLine.color, 0.45);
                  ctx.beginPath();
                  ctx.moveTo(xStartRaw, yIuS);
                  ctx.lineTo(drawEndX, drawIuE);
                  ctx.moveTo(xStartRaw, yIlS);
                  ctx.lineTo(drawEndX, drawIlE);
                  ctx.stroke();
                  ctx.restore();
                }
              }

              // Main Upper, Mid, Lower lines
              const regLines: Array<{
                cfg: LinRegChannelSettings['midLine'];
                yS: number;
                yE: number;
              }> = [
                { cfg: linRegChannelSettings.upperLine, yS: yUpS, yE: drawUpE },
                { cfg: linRegChannelSettings.midLine, yS: yMidS, yE: drawMidE },
                { cfg: linRegChannelSettings.lowerLine, yS: yLoS, yE: drawLoE },
              ];
              for (const rl of regLines) {
                if (!rl.cfg.enabled) continue;
                ctx.save();
                ctx.strokeStyle = hexToRgba(rl.cfg.color, rl.cfg.opacity);
                ctx.lineWidth = rl.cfg.lineWidth;
                ctx.setLineDash(getFiftyTwoWeekLineDash(rl.cfg.lineStyle, rl.cfg.lineWidth));
                ctx.beginPath();
                ctx.moveTo(xStartRaw, rl.yS);
                ctx.lineTo(drawEndX, rl.yE);
                ctx.stroke();
                ctx.restore();
                hitRegionsRef.current.push({
                  target: 'linreg_channel',
                  segment: { x1: xStartRaw, y1: rl.yS, x2: drawEndX, y2: rl.yE },
                });
              }

              // R² Correlation pill near end of regression midline
              if (linRegChannelSettings.showRSquared) {
                const r2Text = `R² ${lr.rSquared.toFixed(2)}`;
                ctx.save();
                ctx.font = '600 10.5px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
                const tw = Math.ceil(ctx.measureText(r2Text).width);
                const pillW = tw + 12;
                const pillH = 17;
                const pillX = Math.max(6, Math.min(width - pillW - 8, xEndRaw - pillW - 6));
                const pillY = placeBadgeY(pillX, yMidE - pillH - 4, pillW, pillH, true);
                drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
                ctx.fillStyle = pillBg;
                ctx.fill();
                ctx.strokeStyle = hexToRgba(linRegChannelSettings.midLine.color, 0.8);
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.fillStyle = linRegChannelSettings.midLine.color;
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                ctx.fillText(r2Text, pillX + 6, pillY + pillH / 2 + 0.5);
                ctx.restore();
                hitRegionsRef.current.push({
                  target: 'linreg_channel',
                  pillRect: { x: pillX, y: pillY, w: pillW, h: pillH },
                });
              }
            }
          }
        }
      }

      // ======================================================================
      // LAYER 2: AUTO FIBONACCI RETRACEMENT & GOLDEN POCKET
      // ======================================================================
      const fib = bundleRef.current.autoFib;
      if (isFibRender && fib) {
        const resolvedX1 = resolveBarX(fib.startIndex, fib.startTimeSec);
        const resolvedX2 = resolveBarX(fib.endIndex, fib.endTimeSec);
        const rawX1 = resolvedX1 ?? 0;
        const rawX2 = autoFibSettings.extendRight ? width : (resolvedX2 ?? width);
        if (rawX1 < width && rawX2 > 0) {
          const x1 = Math.max(0, Math.min(width, rawX1));
          const x2 = Math.max(x1 + 10, Math.min(width, rawX2));

          // Shaded Golden Pocket (0.618 – 0.65)
          if (autoFibSettings.showGoldenPocket && autoFibSettings.goldenPocketOpacity > 0) {
            const yTop = priceToY(fib.goldenPocketTop);
            const yBot = priceToY(fib.goldenPocketBottom);
            if (yTop !== null && yBot !== null) {
              const boxY = Math.min(yTop, yBot);
              const boxH = Math.max(2, Math.abs(yBot - yTop));
              if (boxY + boxH >= 0 && boxY <= height) {
                ctx.save();
                ctx.fillStyle = hexToRgba(
                  autoFibSettings.goldenLine.color,
                  autoFibSettings.goldenPocketOpacity,
                );
                ctx.fillRect(x1, boxY, x2 - x1, boxH);
                ctx.restore();
                hitRegionsRef.current.push({
                  target: 'auto_fib',
                  boxRect: { x: x1, y: boxY, w: x2 - x1, h: boxH },
                });
              }
            }
          }

          // Optional diagonal impulse anchor leg (auto anchor mode only)
          if (autoFibSettings.showDiagonalLeg && !fib.isCustomCoords) {
            const xHi = resolveBarX(fib.anchorHighIndex, fib.anchorHighTimeSec);
            const yHi = priceToY(fib.anchorHighPrice);
            const xLo = resolveBarX(fib.anchorLowIndex, fib.anchorLowTimeSec);
            const yLo = priceToY(fib.anchorLowPrice);
            if (xHi !== null && yHi !== null && xLo !== null && yLo !== null) {
              ctx.save();
              ctx.strokeStyle = hexToRgba(autoFibSettings.anchorLine.color, 0.55);
              ctx.lineWidth = 1;
              ctx.setLineDash([4, 4]);
              ctx.beginPath();
              ctx.moveTo(xLo, yLo);
              ctx.lineTo(xHi, yHi);
              ctx.stroke();
              ctx.restore();
              hitRegionsRef.current.push({
                target: 'auto_fib',
                segment: { x1: xLo, y1: yLo, x2: xHi, y2: yHi },
              });
            }
          }

          // Horizontal Fib rays + ratio/price labels
          for (const lvl of fib.levels) {
            const cfg =
              lvl.kind === 'anchor'
                ? autoFibSettings.anchorLine
                : lvl.kind === 'golden'
                  ? autoFibSettings.goldenLine
                  : lvl.kind === 'extension'
                    ? autoFibSettings.extensionLine
                    : autoFibSettings.retracementLine;
            if (!cfg.enabled) continue;
            const yRaw = priceToY(lvl.price);
            if (yRaw === null || yRaw < -12 || yRaw > height + 12) continue;
            const y = Math.round(yRaw) + 0.5;

            ctx.save();
            ctx.strokeStyle = hexToRgba(cfg.color, cfg.opacity);
            ctx.lineWidth = cfg.lineWidth;
            ctx.setLineDash(getFiftyTwoWeekLineDash(cfg.lineStyle, cfg.lineWidth));
            ctx.beginPath();
            ctx.moveTo(x1, y);
            ctx.lineTo(x2, y);
            ctx.stroke();
            ctx.restore();

            hitRegionsRef.current.push({
              target: 'auto_fib',
              segment: { x1, y1: y, x2, y2: y },
            });

            if (autoFibSettings.showLabels) {
              const labelText = autoFibSettings.showPrices
                ? `${lvl.label} (${formatPriceCommas(lvl.price, effectivePrecision)})`
                : lvl.label;
              ctx.save();
              ctx.font = `${lvl.kind === 'golden' ? '700' : '600'} 10.5px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
              const tw = Math.ceil(ctx.measureText(labelText).width);
              const pillW = tw + 10;
              const pillH = 16;
              const pillX =
                autoFibSettings.labelPosition === 'left'
                  ? Math.max(6, Math.min(width - pillW - 6, x1 + 4))
                  : Math.max(6, Math.min(width - pillW - 6, x2 - pillW - 6));
              const pillY = placeBadgeY(pillX, y - pillH / 2, pillW, pillH, true);
              drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
              ctx.fillStyle = pillBg;
              ctx.fill();
              ctx.strokeStyle = hexToRgba(cfg.color, 0.72);
              ctx.lineWidth = 1;
              ctx.stroke();
              ctx.fillStyle = cfg.color;
              ctx.textAlign = 'left';
              ctx.textBaseline = 'middle';
              ctx.fillText(labelText, pillX + 5, pillY + pillH / 2 + 0.5);
              ctx.restore();
              hitRegionsRef.current.push({
                target: 'auto_fib',
                pillRect: { x: pillX, y: pillY, w: pillW, h: pillH },
              });
            }
          }
        }
      }

      // ======================================================================
      // LAYER 3: ZIGZAG SWING LEGS + % CHANGE & PIVOT PRICE TAGS
      // ======================================================================
      const zz = bundleRef.current.zigZag;
      if (isZigZagRender && zz && zz.legs.length > 0) {
        for (const leg of zz.legs) {
          const cfg = leg.direction === 'bullish' ? zigZagSettings.bullishLeg : zigZagSettings.bearishLeg;
          if (!cfg.enabled) continue;
          const x1 = resolveBarX(leg.from.barIndex, leg.from.timeSec);
          const y1 = priceToY(leg.from.price);
          const x2 = resolveBarX(leg.to.barIndex, leg.to.timeSec);
          const y2 = priceToY(leg.to.price);
          if (x1 === null || y1 === null || x2 === null || y2 === null) continue;
          if (Math.max(x1, x2) < -20 || Math.min(x1, x2) > width + 20) continue;

          ctx.save();
          ctx.strokeStyle = hexToRgba(cfg.color, leg.confirmed ? cfg.opacity : cfg.opacity * 0.65);
          ctx.lineWidth = cfg.lineWidth;
          ctx.setLineDash(leg.confirmed ? getFiftyTwoWeekLineDash(cfg.lineStyle, cfg.lineWidth) : [5, 4]);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();

          // Small pivot anchor dot at leg endpoint
          ctx.setLineDash([]);
          ctx.fillStyle = cfg.color;
          ctx.beginPath();
          ctx.arc(x2, y2, 3, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();

          hitRegionsRef.current.push({
            target: 'zigzag',
            segment: { x1, y1, x2, y2 },
          });

          // Pivot label at `leg.to` (% change, price, and/or point delta)
          if (
            (zigZagSettings.showPercentLabels ||
              zigZagSettings.showPriceLabels ||
              zigZagSettings.showPointsDelta) &&
            x2 >= 2 &&
            x2 <= width - 2 &&
            y2 >= 2 &&
            y2 <= height - 2
          ) {
            const parts: string[] = [];
            if (zigZagSettings.showPercentLabels) {
              const sign = leg.deltaPct >= 0 ? '+' : '';
              parts.push(`${sign}${leg.deltaPct.toFixed(2)}%`);
            }
            if (zigZagSettings.showPointsDelta) {
              const sign = leg.deltaPrice >= 0 ? '+' : '';
              parts.push(`(${sign}${formatPriceCommas(leg.deltaPrice, effectivePrecision)})`);
            }
            if (zigZagSettings.showPriceLabels) {
              parts.push(formatPriceCommas(leg.to.price, effectivePrecision));
            }
            const label = parts.join(' · ');
            ctx.save();
            ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
            const tw = Math.ceil(ctx.measureText(label).width);
            const pillW = tw + 10;
            const pillH = 15;
            const pillX = Math.max(4, Math.min(width - pillW - 4, Math.round(x2 - pillW / 2)));
            const isHigh = leg.to.kind === 'high';
            const pillY = placeBadgeY(pillX, isHigh ? y2 - pillH - 6 : y2 + 6, pillW, pillH, isHigh);
            drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
            ctx.fillStyle = pillBg;
            ctx.fill();
            ctx.strokeStyle = hexToRgba(cfg.color, 0.8);
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.fillStyle = cfg.color;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, pillX + 5, pillY + pillH / 2 + 0.5);
            ctx.restore();
            hitRegionsRef.current.push({
              target: 'zigzag',
              pillRect: { x: pillX, y: pillY, w: pillW, h: pillH },
            });
          }
        }
      }

      // ======================================================================
      // LAYER 4: CANDLESTICK PATTERN RECOGNITION BADGES
      // ======================================================================
      const cp = bundleRef.current.candlePatterns;
      if (isPatternsRender && cp && cp.patterns.length > 0) {
        for (const pat of cp.patterns) {
          const x = timeToX(pat.timeSec);
          const yAnchor = priceToY(pat.anchorPrice);
          if (x === null || yAnchor === null || x < -10 || x > width + 10 || yAnchor < -10 || yAnchor > height + 10) {
            continue;
          }
          const styleCfg =
            pat.direction === 'bullish'
              ? candlePatternsSettings.bullishStyle
              : pat.direction === 'bearish'
                ? candlePatternsSettings.bearishStyle
                : candlePatternsSettings.neutralStyle;
          if (!styleCfg.enabled) continue;

          ctx.save();
          ctx.font = '700 9.5px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
          const tw = Math.ceil(ctx.measureText(pat.shortTag).width);
          const pillW = tw + 10;
          const pillH = 15;
          const pillX = Math.max(4, Math.min(width - pillW - 4, Math.round(x - pillW / 2)));
          const preferUp = pat.direction !== 'bullish';
          const pillY = placeBadgeY(
            pillX,
            preferUp ? yAnchor - pillH - 7 : yAnchor + 7,
            pillW,
            pillH,
            preferUp,
          );

          // Tiny connector tick from badge edge to candle wick (safe even when clamped near top/bottom)
          const tickEndY =
            pillY + pillH < yAnchor
              ? pillY + pillH
              : pillY > yAnchor
                ? pillY
                : yAnchor;
          if (Math.abs(tickEndY - yAnchor) > 1) {
            ctx.strokeStyle = hexToRgba(styleCfg.color, 0.55);
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x, yAnchor);
            ctx.lineTo(x, tickEndY);
            ctx.stroke();
          }

          drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
          ctx.fillStyle = pillBg;
          ctx.fill();
          ctx.strokeStyle = hexToRgba(styleCfg.color, styleCfg.opacity);
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = styleCfg.color;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(pat.shortTag, pillX + 5, pillY + pillH / 2 + 0.5);
          ctx.restore();

          hitRegionsRef.current.push({
            target: 'candle_patterns',
            pillRect: { x: pillX, y: pillY, w: pillW, h: pillH },
          });
        }
      }

      ctx.restore();
    }, [
      plotBounds.width,
      plotBounds.height,
      candles,
      controllerRef,
      anyRenderActive,
      appTheme,
      isFibRender,
      isPatternsRender,
      isLinRegRender,
      isZigZagRender,
      autoFibSettings,
      candlePatternsSettings,
      linRegChannelSettings,
      zigZagSettings,
      effectivePrecision,
    ]);

    useEffect(() => {
      drawOverlay();
    }, [drawOverlay, bundle, svgTick, viewportSyncTick]);

    useImperativeHandle(
      ref,
      () => ({
        requestDraw: drawOverlay,
        hitTestPoint: (plotX: number, plotY: number, includeBoxes = true): Tier4OverlayTarget | null => {
          if (!anyRenderActive) return null;
          // Pass 1 (highest priority): Pills/badges and line segments (reverse draw order)
          for (let i = hitRegionsRef.current.length - 1; i >= 0; i -= 1) {
            const r = hitRegionsRef.current[i];
            if (r.pillRect) {
              if (
                plotX >= r.pillRect.x - 4 &&
                plotX <= r.pillRect.x + r.pillRect.w + 4 &&
                plotY >= r.pillRect.y - 4 &&
                plotY <= r.pillRect.y + r.pillRect.h + 4
              ) {
                return r.target;
              }
            }
            if (r.segment) {
              const d = distToSegment(
                plotX,
                plotY,
                r.segment.x1,
                r.segment.y1,
                r.segment.x2,
                r.segment.y2,
              );
              if (d <= LINE_HIT_TOLERANCE_PX) return r.target;
            }
          }
          // Pass 2 (fallback): Shaded boxes / quads (Golden Pocket / Linear Regression fill)
          if (includeBoxes) {
            for (let i = hitRegionsRef.current.length - 1; i >= 0; i -= 1) {
              const r = hitRegionsRef.current[i];
              if (
                r.boxRect &&
                plotX >= r.boxRect.x &&
                plotX <= r.boxRect.x + r.boxRect.w &&
                plotY >= r.boxRect.y &&
                plotY <= r.boxRect.y + r.boxRect.h
              ) {
                return r.target;
              }
              if (r.quad && pointInPolygon(plotX, plotY, r.quad)) {
                return r.target;
              }
            }
          }
          return null;
        },
        getComputedBundle: () => bundleRef.current,
      }),
      [drawOverlay, anyRenderActive],
    );

    if (!anyEnabled) return null;

    const legendNodes = (
      <>
        {autoFibSettings.enabled && (
          <div
            className={`chart-indicator-status-row${autoFibSettings.hidden ? ' hidden' : ''}`}
            data-testid="auto-fib-legend-row"
            title="Double-click for Auto Fibonacci Retracement Settings"
            style={{ pointerEvents: 'auto' }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('button')) return;
              e.stopPropagation();
              onOpenSettings?.('auto_fib');
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: `linear-gradient(135deg, ${autoFibSettings.goldenLine.color} 50%, ${autoFibSettings.retracementLine.color} 50%)`,
                flexShrink: 0,
                opacity: autoFibSettings.hidden || !isFibTfVisible ? 0.4 : 1,
              }}
            />
            <span style={{ color: autoFibSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: 600 }}>
              Auto Fibonacci ({autoFibSettings.lookbackBars})
            </span>
            {!autoFibSettings.hidden && !isFibTfVisible && (
              <span data-testid="auto-fib-tf-hidden-badge" style={{ fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                (Hidden on {activeTimeframe})
              </span>
            )}
            {!autoFibSettings.hidden && isFibTfVisible && bundle.autoFib && (
              <span style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', color: autoFibSettings.goldenLine.color, fontWeight: 600 }}>
                {bundle.autoFib.direction === 'bullish' ? '↑' : '↓'} 0.618: {formatPriceCommas(
                  bundle.autoFib.levels.find((l) => l.ratio === 0.618)?.price ?? bundle.autoFib.anchorHighPrice,
                  effectivePrecision,
                )}
              </span>
            )}
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="auto-fib-legend-toggle-hide"
                title={autoFibSettings.hidden ? 'Show Auto Fib' : 'Hide Auto Fib'}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateAutoFib?.({ hidden: !autoFibSettings.hidden });
                }}
              >
                {autoFibSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="auto-fib-legend-settings-btn"
                title="Auto Fib Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings?.('auto_fib');
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="auto-fib-legend-remove-btn"
                title="Remove Auto Fib"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleAutoFibOff?.();
                }}
              >
                <SolidTrashIcon size={12} />
              </button>
            </div>
          </div>
        )}

        {candlePatternsSettings.enabled && (
          <div
            className={`chart-indicator-status-row${candlePatternsSettings.hidden ? ' hidden' : ''}`}
            data-testid="candle-patterns-legend-row"
            title="Double-click for Candlestick Patterns Settings"
            style={{ pointerEvents: 'auto' }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('button')) return;
              e.stopPropagation();
              onOpenSettings?.('candle_patterns');
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: `linear-gradient(135deg, ${candlePatternsSettings.bullishStyle.color} 50%, ${candlePatternsSettings.bearishStyle.color} 50%)`,
                flexShrink: 0,
                opacity: candlePatternsSettings.hidden || !isPatternsTfVisible ? 0.4 : 1,
              }}
            />
            <span style={{ color: candlePatternsSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: 600 }}>
              Candlestick Patterns
            </span>
            {!candlePatternsSettings.hidden && !isPatternsTfVisible && (
              <span data-testid="candle-patterns-tf-hidden-badge" style={{ fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                (Hidden on {activeTimeframe})
              </span>
            )}
            {!candlePatternsSettings.hidden && isPatternsTfVisible && bundle.candlePatterns && (
              <span style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', color: 'var(--text-muted)', fontWeight: 600 }}>
                {bundle.candlePatterns.bullishCount} Bull · {bundle.candlePatterns.bearishCount} Bear
              </span>
            )}
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="candle-patterns-legend-toggle-hide"
                title={candlePatternsSettings.hidden ? 'Show Candlestick Patterns' : 'Hide Candlestick Patterns'}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateCandlePatterns?.({ hidden: !candlePatternsSettings.hidden });
                }}
              >
                {candlePatternsSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="candle-patterns-legend-settings-btn"
                title="Candlestick Patterns Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings?.('candle_patterns');
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="candle-patterns-legend-remove-btn"
                title="Remove Candlestick Patterns"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCandlePatternsOff?.();
                }}
              >
                <SolidTrashIcon size={12} />
              </button>
            </div>
          </div>
        )}

        {linRegChannelSettings.enabled && (
          <div
            className={`chart-indicator-status-row${linRegChannelSettings.hidden ? ' hidden' : ''}`}
            data-testid="linreg-channel-legend-row"
            title="Double-click for Linear Regression Channel Settings"
            style={{ pointerEvents: 'auto' }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('button')) return;
              e.stopPropagation();
              onOpenSettings?.('linreg_channel');
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: linRegChannelSettings.midLine.color,
                flexShrink: 0,
                opacity: linRegChannelSettings.hidden || !isLinRegTfVisible ? 0.4 : 1,
              }}
            />
            <span style={{ color: linRegChannelSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: 600 }}>
              Linear Regression ({linRegChannelSettings.length}, ±{linRegChannelSettings.upperMult}σ)
            </span>
            {!linRegChannelSettings.hidden && !isLinRegTfVisible && (
              <span data-testid="linreg-channel-tf-hidden-badge" style={{ fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                (Hidden on {activeTimeframe})
              </span>
            )}
            {!linRegChannelSettings.hidden && isLinRegTfVisible && bundle.linRegChannel && (
              <span style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', color: linRegChannelSettings.midLine.color, fontWeight: 600 }}>
                R² {bundle.linRegChannel.rSquared.toFixed(2)}
              </span>
            )}
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="linreg-channel-legend-toggle-hide"
                title={linRegChannelSettings.hidden ? 'Show Linear Regression' : 'Hide Linear Regression'}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateLinRegChannel?.({ hidden: !linRegChannelSettings.hidden });
                }}
              >
                {linRegChannelSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="linreg-channel-legend-settings-btn"
                title="Linear Regression Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings?.('linreg_channel');
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="linreg-channel-legend-remove-btn"
                title="Remove Linear Regression"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleLinRegChannelOff?.();
                }}
              >
                <SolidTrashIcon size={12} />
              </button>
            </div>
          </div>
        )}

        {zigZagSettings.enabled && (
          <div
            className={`chart-indicator-status-row${zigZagSettings.hidden ? ' hidden' : ''}`}
            data-testid="zigzag-legend-row"
            title="Double-click for ZigZag Settings"
            style={{ pointerEvents: 'auto' }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('button')) return;
              e.stopPropagation();
              onOpenSettings?.('zigzag');
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: `linear-gradient(135deg, ${zigZagSettings.bullishLeg.color} 50%, ${zigZagSettings.bearishLeg.color} 50%)`,
                flexShrink: 0,
                opacity: zigZagSettings.hidden || !isZigZagTfVisible ? 0.4 : 1,
              }}
            />
            <span style={{ color: zigZagSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: 600 }}>
              ZigZag ({zigZagSettings.mode === 'atr' ? `${zigZagSettings.atrMult}×ATR` : `${zigZagSettings.deviationPct}%`})
            </span>
            {!zigZagSettings.hidden && !isZigZagTfVisible && (
              <span data-testid="zigzag-tf-hidden-badge" style={{ fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                (Hidden on {activeTimeframe})
              </span>
            )}
            {!zigZagSettings.hidden && isZigZagTfVisible && bundle.zigZag && bundle.zigZag.legs.length > 0 && (
              <span
                style={{
                  fontSize: 11,
                  fontVariantNumeric: 'tabular-nums',
                  color:
                    bundle.zigZag.lastDirection === 'bullish'
                      ? zigZagSettings.bullishLeg.color
                      : zigZagSettings.bearishLeg.color,
                  fontWeight: 600,
                }}
              >
                {bundle.zigZag.legs.length} Legs · {bundle.zigZag.lastLegPct >= 0 ? '+' : ''}
                {bundle.zigZag.lastLegPct.toFixed(2)}%
              </span>
            )}
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="zigzag-legend-toggle-hide"
                title={zigZagSettings.hidden ? 'Show ZigZag' : 'Hide ZigZag'}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateZigZag?.({ hidden: !zigZagSettings.hidden });
                }}
              >
                {zigZagSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="zigzag-legend-settings-btn"
                title="ZigZag Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings?.('zigzag');
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="zigzag-legend-remove-btn"
                title="Remove ZigZag"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleZigZagOff?.();
                }}
              >
                <SolidTrashIcon size={12} />
              </button>
            </div>
          </div>
        )}
      </>
    );

    return (
      <>
        <canvas
          ref={canvasRef}
          data-testid="tier4-pro-overlay-canvas"
          style={{
            position: 'absolute',
            left: plotBounds.left,
            top: plotBounds.top,
            width: Math.max(0, plotBounds.width),
            height: Math.max(0, plotBounds.height),
            pointerEvents: 'none',
            zIndex: 6,
          }}
        />
        {hudPortalContainer ? createPortal(legendNodes, hudPortalContainer) : null}
      </>
    );
  }),
);
