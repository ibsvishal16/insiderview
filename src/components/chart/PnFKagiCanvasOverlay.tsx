import React, { useEffect, useRef } from 'react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import type { ChartSettings, ChartType } from '../../types/market';

export interface PnFKagiCanvasOverlayProps {
  activeChartType: ChartType;
  controllerRef: React.RefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  chartSettings: ChartSettings;
  isCandleVisible: boolean;
  isFootprintOverlayActive: boolean;
  svgTick: number;
}

/**
 * Institutional DPR-aware vector Canvas2D overlay for:
 * - Point & Figure (`point-and-figure`): crisp stacked X (bullish) and O (bearish) price boxes.
 * - Kagi (`kagi`): continuous stepped vertical legs + horizontal shoulder/waist connectors
 *   with thick Yang (bullish) / thin Yin (bearish) strokes and exact mid-bar flip transitions.
 *
 * Automatically yields to `FootprintCanvasOverlay` whenever the 1-click `+ Footprint` toggle is enabled.
 */
export const PnFKagiCanvasOverlay: React.FC<PnFKagiCanvasOverlayProps> = React.memo(
  function PnFKagiCanvasOverlay({
    activeChartType,
    controllerRef,
    plotBounds,
    chartSettings,
    isCandleVisible,
    isFootprintOverlayActive,
    svgTick,
  }) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const shouldRender =
      isCandleVisible &&
      !isFootprintOverlayActive &&
      (activeChartType === 'point-and-figure' || activeChartType === 'kagi');

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas || !shouldRender) {
        if (canvas) {
          const ctx = canvas.getContext('2d');
          if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
        return;
      }

      const controller = controllerRef.current;
      if (!controller) return;

      let rafId = 0;

      const draw = () => {
        rafId = 0;
        const c = canvasRef.current;
        const ctrl = controllerRef.current;
        if (!c || !ctrl) return;

        const host = c.parentElement;
        const cssW = Math.max(1, Math.floor(host?.clientWidth || plotBounds.width || 0));
        const cssH = Math.max(1, Math.floor(host?.clientHeight || plotBounds.height || 0));
        const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
        const targetW = Math.max(1, Math.round(cssW * dpr));
        const targetH = Math.max(1, Math.round(cssH * dpr));

        if (c.width !== targetW || c.height !== targetH) {
          c.width = targetW;
          c.height = targetH;
        }

        const ctx = c.getContext('2d');
        if (!ctx) return;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, cssW, cssH);

        const bars = ctrl.getDerivedOrderflowBars();
        if (!bars || bars.length === 0) return;

        const pLeft = plotBounds.width > 0 ? plotBounds.left : 0;
        const pTop = plotBounds.height > 0 ? plotBounds.top : 0;
        const pWidth = plotBounds.width > 0 ? plotBounds.width : cssW;
        const pHeight = plotBounds.height > 0 ? plotBounds.height : cssH;

        ctx.save();
        ctx.beginPath();
        ctx.rect(pLeft, pTop, pWidth, pHeight);
        ctx.clip();

        const bullColor = chartSettings.bullishColor || '#089981';
        const bearColor = chartSettings.bearishColor || '#F23645';

        // Fast O(1) bar spacing & visible logical range culling (avoids scanning 10,000 off-screen bars!)
        const rawSpacing = typeof ctrl.getBarSpacing === 'function' ? ctrl.getBarSpacing() : 12;
        const barSpacing = Number.isFinite(rawSpacing) ? Math.max(3, Math.min(64, rawSpacing)) : 12;
        const visRange = typeof ctrl.getVisibleLogicalRange === 'function' ? ctrl.getVisibleLogicalRange() : null;
        const startIdx = visRange && Number.isFinite(visRange.from)
          ? Math.max(0, Math.floor(visRange.from) - 2)
          : 0;
        const endIdx = visRange && Number.isFinite(visRange.to)
          ? Math.min(bars.length - 1, Math.ceil(visRange.to) + 2)
          : bars.length - 1;

        if (activeChartType === 'point-and-figure') {
          const margin = Math.max(40, barSpacing * 2);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';

          for (let i = startIdx; i <= endIdx; i += 1) {
            const bar = bars[i];
            const rawX = ctrl.logicalToCoordinate(i);
            if (rawX === null || !Number.isFinite(rawX)) continue;
            const x = pLeft + rawX;
            if (x < pLeft - margin || x > pLeft + pWidth + margin) continue;

            const rawYHigh = ctrl.priceToCoordinate(bar.high);
            const rawYLow = ctrl.priceToCoordinate(bar.low);
            if (rawYHigh === null || rawYLow === null) continue;

            const yHigh = pTop + rawYHigh;
            const yLow = pTop + rawYLow;
            const colPixelSpan = Math.abs(yLow - yHigh);
            const boxSize =
              bar.pnfBoxSize && bar.pnfBoxSize > 0
                ? bar.pnfBoxSize
                : Math.max(1e-8, bar.high - bar.low);
            const rawBoxCount = Math.max(1, Math.round((bar.high - bar.low) / boxSize));
            const isX = bar.pnfColumnType ? bar.pnfColumnType === 'X' : bar.isBullish;
            const strokeColor = isX ? bullColor : bearColor;

            const boxPx = colPixelSpan > 0 ? colPixelSpan / rawBoxCount : barSpacing;
            const maxHalfW = Math.max(1.8, Math.min(barSpacing * 0.39, 14));

            if (rawBoxCount > 110 || boxPx < 3.6) {
              // Ultra-zoomed-out clean column ribbon fallback (zero aliasing)
              ctx.strokeStyle = strokeColor;
              ctx.lineWidth = Math.max(1.6, Math.min(4, barSpacing * 0.45));
              ctx.beginPath();
              ctx.moveTo(x, yHigh);
              ctx.lineTo(x, yLow);
              ctx.stroke();
              continue;
            }

            const halfH = Math.max(1.5, boxPx * 0.41);
            const halfW = Math.max(1.5, Math.min(maxHalfW, boxPx * 0.44));
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = Math.max(1.15, Math.min(2.2, Math.min(halfW, halfH) * 0.34));

            const topY = Math.min(yHigh, yLow);
            const bottomY = Math.max(yHigh, yLow);
            const stepY = rawBoxCount > 0 ? (bottomY - topY) / rawBoxCount : boxPx;

            ctx.beginPath();
            for (let b = 0; b < rawBoxCount; b += 1) {
              const cy = topY + (b + 0.5) * stepY;
              if (cy < pTop - stepY || cy > pTop + pHeight + stepY) continue;
              if (isX) {
                ctx.moveTo(x - halfW, cy - halfH);
                ctx.lineTo(x + halfW, cy + halfH);
                ctx.moveTo(x + halfW, cy - halfH);
                ctx.lineTo(x - halfW, cy + halfH);
              } else {
                const rx = halfW;
                const ry = halfH;
                ctx.moveTo(x + rx, cy);
                ctx.ellipse(x, cy, rx, ry, 0, 0, Math.PI * 2);
              }
            }
            ctx.stroke();
          }
        } else if (activeChartType === 'kagi') {
          const margin = Math.max(60, barSpacing * 3);
          const yangWidth = Math.max(2.4, Math.min(3.4, (chartSettings.lineWidth ?? 2) + 1.1));
          const yinWidth = Math.max(1.1, Math.min(1.8, (chartSettings.lineWidth ?? 2) * 0.7));
          ctx.lineCap = 'square';
          ctx.lineJoin = 'miter';

          let prevX: number | null = null;
          let prevYang: boolean | null = null;

          for (let i = startIdx; i <= endIdx; i += 1) {
            const bar = bars[i];
            const rawX = ctrl.logicalToCoordinate(i);
            if (rawX === null || !Number.isFinite(rawX)) {
              prevX = null;
              prevYang = null;
              continue;
            }
            const x = pLeft + rawX;
            const inView =
              (x >= pLeft - margin && x <= pLeft + pWidth + margin) ||
              (prevX !== null && prevX >= pLeft - margin && prevX <= pLeft + pWidth + margin);

            const endYang = bar.kagiIsYang !== undefined ? bar.kagiIsYang : bar.isBullish;
            if (!inView) {
              prevX = x;
              prevYang = endYang;
              continue;
            }

            const rawYOpen = ctrl.priceToCoordinate(bar.open);
            const rawYClose = ctrl.priceToCoordinate(bar.close);
            if (rawYOpen === null || rawYClose === null) {
              prevX = null;
              prevYang = null;
              continue;
            }

            const yOpen = pTop + rawYOpen;
            const yClose = pTop + rawYClose;
            const hasFlip =
              typeof bar.kagiFlipPrice === 'number' &&
              Number.isFinite(bar.kagiFlipPrice) &&
              ((bar.close > bar.open && bar.kagiFlipPrice > bar.open && bar.kagiFlipPrice < bar.close) ||
                (bar.close < bar.open && bar.kagiFlipPrice < bar.open && bar.kagiFlipPrice > bar.close));
            const startYang = hasFlip ? !endYang : prevYang ?? endYang;

            if (inView) {
              // 1. Horizontal shoulder/waist connector from prior column to current column
              if (prevX !== null && Math.abs(x - prevX) > 0.2) {
                ctx.strokeStyle = startYang ? bullColor : bearColor;
                ctx.lineWidth = startYang ? yangWidth : yinWidth;
                ctx.beginPath();
                ctx.moveTo(prevX, yOpen);
                ctx.lineTo(x, yOpen);
                ctx.stroke();
              }

              // 2. Vertical Kagi leg (with exact Yang <-> Yin flip at shoulder/waist breakout level)
              if (hasFlip && bar.kagiFlipPrice !== null && bar.kagiFlipPrice !== undefined) {
                const rawYFlip = ctrl.priceToCoordinate(bar.kagiFlipPrice);
                if (rawYFlip !== null) {
                  const yFlip = pTop + rawYFlip;
                  // Pre-breakout segment
                  ctx.strokeStyle = startYang ? bullColor : bearColor;
                  ctx.lineWidth = startYang ? yangWidth : yinWidth;
                  ctx.beginPath();
                  ctx.moveTo(x, yOpen);
                  ctx.lineTo(x, yFlip);
                  ctx.stroke();

                  // Post-breakout segment
                  ctx.strokeStyle = endYang ? bullColor : bearColor;
                  ctx.lineWidth = endYang ? yangWidth : yinWidth;
                  ctx.beginPath();
                  ctx.moveTo(x, yFlip);
                  ctx.lineTo(x, yClose);
                  ctx.stroke();
                } else {
                  ctx.strokeStyle = endYang ? bullColor : bearColor;
                  ctx.lineWidth = endYang ? yangWidth : yinWidth;
                  ctx.beginPath();
                  ctx.moveTo(x, yOpen);
                  ctx.lineTo(x, yClose);
                  ctx.stroke();
                }
              } else {
                ctx.strokeStyle = endYang ? bullColor : bearColor;
                ctx.lineWidth = endYang ? yangWidth : yinWidth;
                ctx.beginPath();
                ctx.moveTo(x, yOpen);
                ctx.lineTo(x, yClose);
                ctx.stroke();
              }
            }

            prevX = x;
            prevYang = endYang;
          }
        }

        ctx.restore();
      };

      const scheduleDraw = () => {
        if (!rafId && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          rafId = window.requestAnimationFrame(draw);
        } else if (!rafId) {
          draw();
        }
      };

      draw();
      const unsubRange = controller.subscribeVisibleRangeChange(scheduleDraw);
      const unsubPaint = controller.subscribeAfterPaint(scheduleDraw);

      return () => {
        unsubRange();
        unsubPaint();
        if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(rafId);
        }
      };
    }, [
      shouldRender,
      activeChartType,
      controllerRef,
      plotBounds.left,
      plotBounds.top,
      plotBounds.width,
      plotBounds.height,
      chartSettings.bullishColor,
      chartSettings.bearishColor,
      chartSettings.lineWidth,
      chartSettings.pnfBoxMethod,
      chartSettings.pnfBoxSize,
      chartSettings.pnfReversalBoxes,
      chartSettings.pnfSource,
      chartSettings.kagiReversalMode,
      chartSettings.kagiReversalAmount,
      svgTick,
    ]);

    if (!shouldRender) return null;

    return (
      <canvas
        ref={canvasRef}
        data-testid={`vector-bar-overlay-${activeChartType}`}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          zIndex: 4,
        }}
      />
    );
  },
);
