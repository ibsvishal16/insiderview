import React, { useMemo } from 'react';
import {
  declutterAndPositionBubbles,
  findContainingCandle,
  findContainingCandleMs,
  formatBubblePrice,
  formatCompactBubbleValue,
  isForexInstrument,
  resolveBubbleScreenXY,
  type BubbleCandidate,
  type PositionedBubble,
} from '../../chart-engine/volume-bubbles';
import type { BigTradeShape } from '../../types/market';

export {
  declutterAndPositionBubbles,
  findContainingCandle,
  findContainingCandleMs,
  formatBubblePrice,
  formatCompactBubbleValue,
  isForexInstrument,
  resolveBubbleScreenXY,
  type BubbleCandidate,
  type PositionedBubble,
};

function darkenHex(hex: string, factor: number): string {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function lightenHex(hex: string, mixWhite: number): string {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) + (255 - parseInt(clean.slice(0, 2), 16)) * mixWhite));
  const g = Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) + (255 - parseInt(clean.slice(2, 4), 16)) * mixWhite));
  const b = Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) + (255 - parseInt(clean.slice(4, 6), 16)) * mixWhite));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
}

export function resolveBubblePalette(
  buyColor?: string,
  sellColor?: string,
  buyGradientStops?: [string, string, string],
  sellGradientStops?: [string, string, string],
): {
  buyStops: [string, string, string];
  sellStops: [string, string, string];
  buyStroke: string;
  sellStroke: string;
  buyRing: string;
  sellRing: string;
} {
  const buyStops: [string, string, string] = buyGradientStops
    ? buyGradientStops
    : buyColor && /^#[0-9a-fA-F]{6}$/.test(buyColor)
      ? [buyColor, darkenHex(buyColor, 0.68), darkenHex(buyColor, 0.42)]
      : ['#22c55e', '#15803d', '#14532d'];

  const sellStops: [string, string, string] = sellGradientStops
    ? sellGradientStops
    : sellColor && /^#[0-9a-fA-F]{6}$/.test(sellColor)
      ? [sellColor, darkenHex(sellColor, 0.68), darkenHex(sellColor, 0.42)]
      : ['#ef4444', '#b91c1c', '#7f1d1d'];

  return {
    buyStops,
    sellStops,
    buyStroke: lightenHex(buyStops[0], 0.48),
    sellStroke: lightenHex(sellStops[0], 0.48),
    buyRing: lightenHex(buyStops[0], 0.22),
    sellRing: lightenHex(sellStops[0], 0.22),
  };
}

export function resolveBubbleDisplayLabel(bubble: PositionedBubble): { text: string; fontSize: number } {
  const baseFontSize =
    bubble.radius >= 16 ? 10 : bubble.radius >= 14 ? 9.5 : bubble.radius >= 12 ? 9 : 8.5;
  let displayLabel = '';
  if (bubble.label && bubble.radius >= 9) {
    displayLabel =
      bubble.radius < 13 && bubble.label.includes('·')
        ? bubble.label.split('·')[0].trim()
        : bubble.label;
    if (bubble.radius < 11 && displayLabel.length >= 6) {
      displayLabel = `${displayLabel.slice(0, 4)}…`;
    }
  }
  const fontSize =
    displayLabel.length >= 6
      ? Math.max(7, baseFontSize - 1.6)
      : displayLabel.length >= 5
        ? Math.max(7.2, baseFontSize - 1.1)
        : baseFontSize;
  return { text: displayLabel, fontSize };
}

export function shouldShowSplitDeltaRing(bubble: PositionedBubble): boolean {
  return Number.isFinite(bubble.buyRatio) && bubble.buyRatio > 0.12 && bubble.buyRatio < 0.88;
}

export interface CanvasBubbleRenderStyle {
  shape: BigTradeShape;
  whaleHighlight: boolean;
  buyColor?: string;
  sellColor?: string;
  opacity?: number;
}

// WeakMap lets tests and hover handlers inspect the exact painted bubble geometry on a canvas
// with zero DOM nodes and automatic garbage collection on unmount.
const RENDERED_CANVAS_BUBBLES = new WeakMap<HTMLCanvasElement, readonly PositionedBubble[]>();

export function getCanvasRenderedBubbles(el: Element | null | undefined): readonly PositionedBubble[] {
  if (!el || !(el instanceof HTMLCanvasElement)) return [];
  return RENDERED_CANVAS_BUBBLES.get(el) ?? [];
}

/**
 * Reverse-order hit test so the topmost rendered bubble wins hover priority.
 */
export function hitTestCanvasBubble(
  bubbles: readonly PositionedBubble[],
  localX: number,
  localY: number,
): PositionedBubble | null {
  if (!Number.isFinite(localX) || !Number.isFinite(localY)) return null;
  for (let i = bubbles.length - 1; i >= 0; i -= 1) {
    const b = bubbles[i];
    const hitR = b.radius + 3;
    const dx = localX - b.x;
    const dy = localY - b.y;
    if (dx * dx + dy * dy <= hitR * hitR) {
      return b;
    }
  }
  return null;
}

function traceRoundedSquarePath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  sideLen: number,
  rx: number,
): void {
  const x = cx - sideLen * 0.5;
  const y = cy - sideLen * 0.5;
  const r = Math.min(rx, sideLen * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + sideLen - r, y);
  ctx.quadraticCurveTo(x + sideLen, y, x + sideLen, y + r);
  ctx.lineTo(x + sideLen, y + sideLen - r);
  ctx.quadraticCurveTo(x + sideLen, y + sideLen, x + sideLen - r, y + sideLen);
  ctx.lineTo(x + r, y + sideLen);
  ctx.quadraticCurveTo(x, y + sideLen, x, y + sideLen - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function traceDiamondPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, d: number): void {
  ctx.beginPath();
  ctx.moveTo(cx, cy - d);
  ctx.lineTo(cx + d, cy);
  ctx.lineTo(cx, cy + d);
  ctx.lineTo(cx - d, cy);
  ctx.closePath();
}

function traceTrianglePath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  isBuy: boolean,
): void {
  ctx.beginPath();
  if (isBuy) {
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r * 0.95, cy + r * 0.78);
    ctx.lineTo(cx - r * 0.95, cy + r * 0.78);
  } else {
    ctx.moveTo(cx - r * 0.95, cy - r * 0.78);
    ctx.lineTo(cx + r * 0.95, cy - r * 0.78);
    ctx.lineTo(cx, cy + r);
  }
  ctx.closePath();
}

const BUBBLE_FONT_STACK =
  "'Inter', 'Segoe UI', -apple-system, BlinkMacSystemFont, 'Roboto', system-ui, sans-serif";

/**
 * Imperative 60-120 FPS HiDPI 2D Canvas renderer for Volume Bubbles.
 * Renders 3D radial glyphs, Split Buy/Sell Delta Rings, Exact-vs-Estimated border clarity,
 * Institutional Multi-Level Sweep inner accents, Whale golden halos, and crisp stroked labels.
 */
export function drawBubblesToCanvas(
  canvas: HTMLCanvasElement | null,
  plotBounds: { width: number; height: number },
  bubbles: readonly PositionedBubble[],
  enabled: boolean,
  style: CanvasBubbleRenderStyle,
): void {
  if (!canvas) return;
  const effectiveBubbles = enabled ? bubbles : [];
  RENDERED_CANVAS_BUBBLES.set(canvas, effectiveBubbles);
  canvas.dataset.bubbleCount = String(effectiveBubbles.length);
  canvas.dataset.bigtradeShape = style.shape;

  const cssW = Math.max(1, Math.round(plotBounds.width || canvas.clientWidth || 1));
  const cssH = Math.max(1, Math.round(plotBounds.height || canvas.clientHeight || 1));
  const dpr =
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? Math.min(3, Math.max(1, window.devicePixelRatio))
      : 1;
  const backingW = Math.max(1, Math.round(cssW * dpr));
  const backingH = Math.max(1, Math.round(cssH * dpr));

  if (canvas.width !== backingW) canvas.width = backingW;
  if (canvas.height !== backingH) canvas.height = backingH;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, backingW, backingH);
  if (!enabled || effectiveBubbles.length === 0) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const palette = resolveBubblePalette(style.buyColor, style.sellColor);
  const { shape, whaleHighlight } = style;
  const hasRadialGrad = typeof ctx.createRadialGradient === 'function';
  const hasSetLineDash = typeof ctx.setLineDash === 'function';
  const hasStrokeText = typeof ctx.strokeText === 'function';

  for (let i = 0; i < effectiveBubbles.length; i += 1) {
    const b = effectiveBubbles[i];
    if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.radius) || b.radius <= 0) {
      continue;
    }

    const isBuy = b.side === 'BUY';
    const stops = isBuy ? palette.buyStops : palette.sellStops;
    const showWhaleHalo = whaleHighlight && b.isWhale;
    const showSplitRing = shouldShowSplitDeltaRing(b);
    const isEstimated = Boolean(b.isEstimated);
    const isMultiLevelSweep = Boolean(b.isSweep && b.priceLevelsSwept >= 2);

    // Subtle transparency distinction: exact institutional prints stay vibrant; OHLC bar spikes sit slightly softer
    const fillAlphaScale = isEstimated ? 0.82 : 1;

    let fillStyle: string | CanvasGradient = hexToRgba(stops[1], 0.84 * fillAlphaScale);
    if (hasRadialGrad) {
      const gradR = shape === 'circle' ? b.radius * 1.15 : b.radius * 1.35;
      const gx = b.x - b.radius * 0.28;
      const gy = b.y - b.radius * 0.28;
      const grad = ctx.createRadialGradient(gx, gy, Math.max(1, b.radius * 0.1), b.x, b.y, gradR);
      grad.addColorStop(0, hexToRgba(stops[0], 0.92 * fillAlphaScale));
      grad.addColorStop(0.7, hexToRgba(stops[1], 0.82 * fillAlphaScale));
      grad.addColorStop(1, hexToRgba(stops[2], 0.9 * fillAlphaScale));
      fillStyle = grad;
    }

    const strokeCol = showWhaleHalo && !showSplitRing ? '#FBBF24' : isBuy ? palette.buyStroke : palette.sellStroke;
    const strokeWidth = showWhaleHalo ? 1.8 : 1.15;
    const strokeAlpha = showWhaleHalo ? 0.92 : isEstimated ? 0.58 : 0.72;

    // 1. Primary glyph fill & base border
    ctx.save();
    if (shape === 'square') {
      const sideLen = b.radius * 1.85;
      const rx = Math.max(2.5, b.radius * 0.28);
      traceRoundedSquarePath(ctx, b.x, b.y, sideLen, rx);
    } else if (shape === 'diamond') {
      traceDiamondPath(ctx, b.x, b.y, b.radius * 1.24);
    } else if (shape === 'triangle') {
      traceTrianglePath(ctx, b.x, b.y, b.radius * 1.28, isBuy);
    } else {
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
    }
    ctx.fillStyle = fillStyle;
    ctx.fill();

    if (!showSplitRing) {
      if (hasSetLineDash) {
        ctx.setLineDash(isEstimated ? [3.2, 2.4] : []);
      }
      ctx.strokeStyle = hexToRgba(strokeCol, strokeAlpha);
      ctx.lineWidth = strokeWidth;
      ctx.stroke();
      if (hasSetLineDash && isEstimated) {
        ctx.setLineDash([]);
      }
    }
    ctx.restore();

    // 2. Split Buy/Sell Delta Ring (highlights two-sided battles & absorption vs clean sweeps)
    if (showSplitRing) {
      const ringR = shape === 'circle' ? b.radius : b.radius * 1.14;
      const startAngle = -Math.PI * 0.5;
      const splitAngle = startAngle + b.buyRatio * Math.PI * 2;
      const endAngle = startAngle + Math.PI * 2;
      const ringWidth = showWhaleHalo ? 2.5 : 2.1;

      ctx.save();
      ctx.lineWidth = ringWidth;
      ctx.lineCap = 'butt';
      if (hasSetLineDash) {
        ctx.setLineDash(isEstimated ? [3.5, 2.2] : []);
      }

      // Buy arc (green)
      ctx.beginPath();
      ctx.arc(b.x, b.y, ringR, startAngle, splitAngle);
      ctx.strokeStyle = hexToRgba(palette.buyRing, isEstimated ? 0.85 : 0.96);
      ctx.stroke();

      // Sell arc (red)
      ctx.beginPath();
      ctx.arc(b.x, b.y, ringR, splitAngle, endAngle);
      ctx.strokeStyle = hexToRgba(palette.sellRing, isEstimated ? 0.85 : 0.96);
      ctx.stroke();

      if (hasSetLineDash && isEstimated) {
        ctx.setLineDash([]);
      }
      ctx.restore();
    }

    // 3. Institutional Multi-Level Sweep inner highlight ring
    if (isMultiLevelSweep && shape === 'circle' && b.radius >= 8) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(b.x, b.y, Math.max(3, b.radius - 2.3), 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.restore();
    }

    // 4. Whale Golden Halo (outer ring so split Buy/Sell ring remains fully legible inside)
    if (showWhaleHalo) {
      ctx.save();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.58)';
      ctx.lineWidth = 1.65;
      if (shape === 'square') {
        const sideLen = b.radius * 1.85 + 6;
        const rx = Math.max(2.5, b.radius * 0.28) + 2;
        traceRoundedSquarePath(ctx, b.x, b.y, sideLen, rx);
        ctx.stroke();
      } else if (shape === 'diamond') {
        traceDiamondPath(ctx, b.x, b.y, b.radius * 1.24 + 3.2);
        ctx.stroke();
      } else if (shape === 'triangle') {
        traceTrianglePath(ctx, b.x, b.y, b.radius * 1.28 + 3.2, isBuy);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.radius + 3.3, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 5. Crisp Stroked Center Label
    const { text: displayLabel, fontSize } = resolveBubbleDisplayLabel(b);
    if (displayLabel) {
      const textY =
        shape === 'triangle' ? (isBuy ? b.y + b.radius * 0.16 : b.y - b.radius * 0.16) : b.y;
      ctx.save();
      ctx.font = `600 ${fontSize}px ${BUBBLE_FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = 'rgba(10, 14, 22, 0.88)';
      if (hasStrokeText) {
        ctx.strokeText(displayLabel, b.x, textY);
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(displayLabel, b.x, textY);
      ctx.restore();
    }
  }
}

interface SvgBubbleLayerProps {
  testId: string;
  scopeId: string;
  enabled: boolean;
  plotBounds: { left?: number; top?: number; width: number; height: number };
  bubbles: readonly PositionedBubble[];
  getItemTestId: (bubble: PositionedBubble) => string;
  opacity?: number;
  shape?: BigTradeShape;
  whaleHighlight?: boolean;
  buyColor?: string;
  sellColor?: string;
  buyGradientStops?: [string, string, string];
  sellGradientStops?: [string, string, string];
  onHoverBubble?: (bubble: PositionedBubble | null) => void;
}

export const SvgBubbleLayer: React.FC<SvgBubbleLayerProps> = React.memo(({
  testId,
  scopeId,
  enabled,
  plotBounds,
  bubbles,
  getItemTestId,
  opacity = 1,
  shape = 'circle',
  whaleHighlight = true,
  buyColor,
  sellColor,
  buyGradientStops,
  sellGradientStops,
  onHoverBubble,
}) => {
  const greenGradId = `ball-3d-green-${scopeId}`;
  const redGradId = `ball-3d-red-${scopeId}`;
  const layerOpacity =
    typeof opacity === 'number' && Number.isFinite(opacity)
      ? Math.max(0.1, Math.min(1, opacity))
      : 1;

  const palette = useMemo(
    () => resolveBubblePalette(buyColor, sellColor, buyGradientStops, sellGradientStops),
    [buyColor, sellColor, buyGradientStops, sellGradientStops],
  );

  const gStyle = { pointerEvents: 'auto' as const, cursor: 'pointer' as const };
  const labelStyle = { pointerEvents: 'none' as const, paintOrder: 'stroke' as const, strokeLinejoin: 'round' as const };
  const handleSvgMouseMove = onHoverBubble
    ? (e: React.MouseEvent<SVGSVGElement>) => {
        const targetEl = e.target instanceof Element ? e.target.closest('[data-bubble-key]') : null;
        const key = targetEl?.getAttribute('data-bubble-key');
        if (!key) {
          onHoverBubble(null);
          return;
        }
        const matched = bubbles.find((item) => item.key === key) ?? null;
        onHoverBubble(matched);
      }
    : undefined;
  const handleSvgMouseLeave = onHoverBubble ? () => onHoverBubble(null) : undefined;

  return (
    <svg
      data-testid={testId}
      shapeRendering="geometricPrecision"
      textRendering="geometricPrecision"
      onMouseMove={handleSvgMouseMove}
      onMouseLeave={handleSvgMouseLeave}
      style={{
        position: 'absolute',
        top: plotBounds.top ?? 0,
        left: plotBounds.left ?? 0,
        width: plotBounds.width || '100%',
        height: plotBounds.height || '100%',
        pointerEvents: 'none',
        zIndex: 15,
        overflow: 'hidden',
        opacity: layerOpacity,
        contain: 'strict',
      }}
    >
      <defs>
        <radialGradient id={greenGradId} cx="35%" cy="35%" r="75%">
          <stop offset="0%" stopColor={palette.buyStops[0]} stopOpacity={0.9} />
          <stop offset="70%" stopColor={palette.buyStops[1]} stopOpacity={0.8} />
          <stop offset="100%" stopColor={palette.buyStops[2]} stopOpacity={0.88} />
        </radialGradient>
        <radialGradient id={redGradId} cx="35%" cy="35%" r="75%">
          <stop offset="0%" stopColor={palette.sellStops[0]} stopOpacity={0.9} />
          <stop offset="70%" stopColor={palette.sellStops[1]} stopOpacity={0.8} />
          <stop offset="100%" stopColor={palette.sellStops[2]} stopOpacity={0.88} />
        </radialGradient>
      </defs>

      {enabled &&
        bubbles.map((b) => {
          const isBuy = b.side === 'BUY';
          const fillUrl = `url(#${isBuy ? greenGradId : redGradId})`;
          const showWhaleHalo = whaleHighlight && b.isWhale;
          const showSplitRing = shouldShowSplitDeltaRing(b);
          const strokeCol = showWhaleHalo && !showSplitRing ? '#FBBF24' : isBuy ? palette.buyStroke : palette.sellStroke;
          const strokeWidth = showWhaleHalo ? 1.8 : 1;
          const strokeOpacity = showWhaleHalo ? 0.92 : 0.62;
          const dashArray = b.isEstimated ? '3.2 2.4' : undefined;
          const { text: displayLabel, fontSize } = resolveBubbleDisplayLabel(b);

          const renderSplitRingOverlay = () => {
            if (!showSplitRing) return null;
            const ringR = shape === 'circle' ? b.radius : b.radius * 1.14;
            const circumference = 2 * Math.PI * ringR;
            const buyLen = circumference * b.buyRatio;
            const sellLen = Math.max(0, circumference - buyLen);
            return (
              <>
                <circle
                  cx={b.x}
                  cy={b.y}
                  r={ringR}
                  fill="none"
                  stroke={palette.sellRing}
                  strokeWidth={showWhaleHalo ? 2.4 : 2}
                  strokeDasharray={`${sellLen} ${buyLen}`}
                  strokeDashoffset={-buyLen}
                  transform={`rotate(-90 ${b.x} ${b.y})`}
                />
                <circle
                  cx={b.x}
                  cy={b.y}
                  r={ringR}
                  fill="none"
                  stroke={palette.buyRing}
                  strokeWidth={showWhaleHalo ? 2.4 : 2}
                  strokeDasharray={`${buyLen} ${sellLen}`}
                  transform={`rotate(-90 ${b.x} ${b.y})`}
                />
              </>
            );
          };

          const renderGlyph = () => {
            if (shape === 'square') {
              const sideLen = b.radius * 1.85;
              const rx = Math.max(2.5, b.radius * 0.28);
              return (
                <>
                  {showWhaleHalo && (
                    <rect
                      x={b.x - sideLen * 0.5 - 3}
                      y={b.y - sideLen * 0.5 - 3}
                      width={sideLen + 6}
                      height={sideLen + 6}
                      rx={rx + 2}
                      fill="none"
                      stroke="#FBBF24"
                      strokeOpacity={0.45}
                      strokeWidth={1.6}
                    />
                  )}
                  <rect
                    x={b.x - sideLen * 0.5}
                    y={b.y - sideLen * 0.5}
                    width={sideLen}
                    height={sideLen}
                    rx={rx}
                    fill={fillUrl}
                    stroke={strokeCol}
                    strokeOpacity={strokeOpacity}
                    strokeWidth={strokeWidth}
                    strokeDasharray={dashArray}
                  >
                    <title>{b.tooltip}</title>
                  </rect>
                  {renderSplitRingOverlay()}
                </>
              );
            }

            if (shape === 'diamond') {
              const d = b.radius * 1.24;
              const pts = `${b.x},${b.y - d} ${b.x + d},${b.y} ${b.x},${b.y + d} ${b.x - d},${b.y}`;
              const hd = d + 3.2;
              const hPts = `${b.x},${b.y - hd} ${b.x + hd},${b.y} ${b.x},${b.y + hd} ${b.x - hd},${b.y}`;
              return (
                <>
                  {showWhaleHalo && (
                    <polygon
                      points={hPts}
                      fill="none"
                      stroke="#FBBF24"
                      strokeOpacity={0.45}
                      strokeWidth={1.6}
                    />
                  )}
                  <polygon
                    points={pts}
                    fill={fillUrl}
                    stroke={strokeCol}
                    strokeOpacity={strokeOpacity}
                    strokeWidth={strokeWidth}
                    strokeDasharray={dashArray}
                  >
                    <title>{b.tooltip}</title>
                  </polygon>
                  {renderSplitRingOverlay()}
                </>
              );
            }

            if (shape === 'triangle') {
              const r = b.radius * 1.28;
              const pts = isBuy
                ? `${b.x},${b.y - r} ${b.x + r * 0.95},${b.y + r * 0.78} ${b.x - r * 0.95},${b.y + r * 0.78}`
                : `${b.x - r * 0.95},${b.y - r * 0.78} ${b.x + r * 0.95},${b.y - r * 0.78} ${b.x},${b.y + r}`;
              const hr = r + 3.2;
              const hPts = isBuy
                ? `${b.x},${b.y - hr} ${b.x + hr * 0.95},${b.y + hr * 0.78} ${b.x - hr * 0.95},${b.y + hr * 0.78}`
                : `${b.x - hr * 0.95},${b.y - hr * 0.78} ${b.x + hr * 0.95},${b.y - hr * 0.78} ${b.x},${b.y + hr}`;
              return (
                <>
                  {showWhaleHalo && (
                    <polygon
                      points={hPts}
                      fill="none"
                      stroke="#FBBF24"
                      strokeOpacity={0.45}
                      strokeWidth={1.6}
                    />
                  )}
                  <polygon
                    points={pts}
                    fill={fillUrl}
                    stroke={strokeCol}
                    strokeOpacity={strokeOpacity}
                    strokeWidth={strokeWidth}
                    strokeDasharray={dashArray}
                  >
                    <title>{b.tooltip}</title>
                  </polygon>
                  {renderSplitRingOverlay()}
                </>
              );
            }

            // Default: 3D Sphere / Circle (render main sphere before outer ring so <title> belongs to primary <circle>)
            return (
              <>
                <circle
                  cx={b.x}
                  cy={b.y}
                  r={b.radius}
                  fill={fillUrl}
                  stroke={showSplitRing ? 'none' : strokeCol}
                  strokeOpacity={strokeOpacity}
                  strokeWidth={strokeWidth}
                  strokeDasharray={dashArray}
                >
                  <title>{b.tooltip}</title>
                </circle>
                {renderSplitRingOverlay()}
                {showWhaleHalo && (
                  <circle
                    cx={b.x}
                    cy={b.y}
                    r={b.radius + 3.2}
                    fill="none"
                    stroke="#FBBF24"
                    strokeOpacity={0.45}
                    strokeWidth={1.6}
                  />
                )}
              </>
            );
          };

          const textY = shape === 'triangle' ? (isBuy ? b.y + b.radius * 0.16 : b.y - b.radius * 0.16) : b.y;

          return (
            <g
              key={b.key}
              data-testid={getItemTestId(b)}
              data-bubble-key={b.key}
              data-bigtrade-shape={shape}
              data-bigtrade-whale={showWhaleHalo ? 'true' : 'false'}
              data-bigtrade-estimated={b.isEstimated ? 'true' : 'false'}
              style={gStyle}
            >
              {renderGlyph()}
              {displayLabel && (
                <text
                  x={b.x}
                  y={textY}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="#FFFFFF"
                  stroke="rgba(10, 14, 22, 0.85)"
                  strokeWidth={2.2}
                  fontSize={fontSize}
                  fontWeight={600}
                  fontFamily="var(--font-ui)"
                  style={labelStyle}
                >
                  {displayLabel}
                </text>
              )}
            </g>
          );
        })}
    </svg>
  );
});
