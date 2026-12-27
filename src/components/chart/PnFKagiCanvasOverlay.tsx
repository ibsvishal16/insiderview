import React, { useCallback, useEffect, useRef } from 'react';
import {
  resolveEffectiveThemeCandleColors,
  type CandlestickChartController,
} from '../../chart-engine/CandlestickChartController';
import { useAppStore } from '../../store/useAppStore';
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
 * - Point & Figure (`point-and-figure`): crisp stacked X (bullish) and O (bearish) price boxes,
 *   accurately mapped per-box through `priceToCoordinate` for Linear, Logarithmic & Inverted scales.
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
    const appTheme = useAppStore((s) => s.appTheme);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const shouldRender =
      isCandleVisible &&
      !isFootprintOverlayActive &&
      activeChartType === 'point-and-figure';

    const draw = useCallback(() => {
      const c = canvasRef.current;
      const ctrl = controllerRef.current;
      if (!c) return;
      if (!shouldRender || !ctrl) {
        const ctx = c.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, c.width, c.height);
        return;
      }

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

      const themeCols = resolveEffectiveThemeCandleColors(chartSettings, appTheme);
      const bullColor = themeCols.bullishColor || '#089981';
      const bearColor = themeCols.bearishColor || '#F23645';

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
          if (
            rawYHigh === null ||
            rawYLow === null ||
            !Number.isFinite(rawYHigh) ||
            !Number.isFinite(rawYLow)
          ) {
            continue;
          }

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

          const avgBoxPx = colPixelSpan > 0 ? colPixelSpan / rawBoxCount : barSpacing;
          const maxHalfW = Math.max(1.8, Math.min(barSpacing * 0.39, 14));

          if (rawBoxCount > 110 || avgBoxPx < 3.6) {
            // Ultra-zoomed-out clean column ribbon fallback (zero aliasing)
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = Math.max(1.6, Math.min(4, barSpacing * 0.45));
            ctx.beginPath();
            ctx.moveTo(x, yHigh);
            ctx.lineTo(x, yLow);
            ctx.stroke();
            continue;
          }

          const topY = Math.min(yHigh, yLow);
          const bottomY = Math.max(yHigh, yLow);
          const fallbackStepY = rawBoxCount > 0 ? (bottomY - topY) / rawBoxCount : avgBoxPx;
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = Math.max(1.15, Math.min(2.2, Math.min(maxHalfW, avgBoxPx * 0.41) * 0.34));

          ctx.beginPath();
          for (let b = 0; b < rawBoxCount; b += 1) {
            // Per-box price projection guarantees exact vertical placement on Logarithmic & Inverted scales!
            const boxLowPrice = bar.low + b * boxSize;
            const boxHighPrice = Math.min(bar.high, boxLowPrice + boxSize);
            const rawBot = ctrl.priceToCoordinate(boxLowPrice);
            const rawTop = ctrl.priceToCoordinate(boxHighPrice);
            let cy: number;
            let cellH: number;
            if (rawBot !== null && rawTop !== null && Number.isFinite(rawBot) && Number.isFinite(rawTop)) {
              cy = pTop + (rawBot + rawTop) * 0.5;
              cellH = Math.max(3, Math.abs(rawBot - rawTop));
            } else {
              cy = topY + (b + 0.5) * fallbackStepY;
              cellH = fallbackStepY;
            }
            if (cy < pTop - cellH || cy > pTop + pHeight + cellH) continue;
            const halfH = Math.max(1.5, cellH * 0.41);
            const halfW = Math.max(1.5, Math.min(maxHalfW, cellH * 0.44));
            if (isX) {
              ctx.moveTo(x - halfW, cy - halfH);
              ctx.lineTo(x + halfW, cy + halfH);
              ctx.moveTo(x + halfW, cy - halfH);
              ctx.lineTo(x - halfW, cy + halfH);
            } else {
              ctx.moveTo(x + halfW, cy);
              ctx.ellipse(x, cy, halfW, halfH, 0, 0, Math.PI * 2);
            }
          }
          ctx.stroke();
        }
      }

      ctx.restore();
    }, [
      shouldRender,
      activeChartType,
      controllerRef,
      plotBounds.left,
      plotBounds.top,
      plotBounds.width,
      plotBounds.height,
      chartSettings,
      appTheme,
    ]);

    const drawRef = useRef(draw);
    drawRef.current = draw;

    // Subscribe ONCE per mount/visibility — never churn listeners on every svgTick!
    useEffect(() => {
      if (!shouldRender) {
        drawRef.current();
        return;
      }
      const controller = controllerRef.current;
      if (!controller) return;

      let rafId = 0;
      const scheduleDraw = () => {
        if (!rafId && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          rafId = window.requestAnimationFrame(() => {
            rafId = 0;
            drawRef.current();
          });
        } else if (!rafId) {
          drawRef.current();
        }
      };

      drawRef.current();
      const unsubRange = controller.subscribeVisibleRangeChange(scheduleDraw);
      const unsubPaint = controller.subscribeAfterPaint(scheduleDraw);

      return () => {
        unsubRange();
        unsubPaint();
        if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(rafId);
        }
      };
    }, [shouldRender, controllerRef]);

    useEffect(() => {
      if (!shouldRender) return;
      drawRef.current();
    }, [shouldRender, draw, svgTick]);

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
