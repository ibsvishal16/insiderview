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

  const resolvedBuyStops = useMemo<[string, string, string]>(() => {
    if (buyGradientStops) return buyGradientStops;
    if (buyColor && /^#[0-9a-fA-F]{6}$/.test(buyColor)) {
      return [buyColor, darkenHex(buyColor, 0.68), darkenHex(buyColor, 0.42)];
    }
    return ['#22c55e', '#15803d', '#14532d'];
  }, [buyColor, buyGradientStops]);

  const resolvedSellStops = useMemo<[string, string, string]>(() => {
    if (sellGradientStops) return sellGradientStops;
    if (sellColor && /^#[0-9a-fA-F]{6}$/.test(sellColor)) {
      return [sellColor, darkenHex(sellColor, 0.68), darkenHex(sellColor, 0.42)];
    }
    return ['#ef4444', '#b91c1c', '#7f1d1d'];
  }, [sellColor, sellGradientStops]);

  const buyStroke = useMemo(() => lightenHex(resolvedBuyStops[0], 0.48), [resolvedBuyStops]);
  const sellStroke = useMemo(() => lightenHex(resolvedSellStops[0], 0.48), [resolvedSellStops]);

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
          <stop offset="0%" stopColor={resolvedBuyStops[0]} stopOpacity={0.9} />
          <stop offset="70%" stopColor={resolvedBuyStops[1]} stopOpacity={0.8} />
          <stop offset="100%" stopColor={resolvedBuyStops[2]} stopOpacity={0.88} />
        </radialGradient>
        <radialGradient id={redGradId} cx="35%" cy="35%" r="75%">
          <stop offset="0%" stopColor={resolvedSellStops[0]} stopOpacity={0.9} />
          <stop offset="70%" stopColor={resolvedSellStops[1]} stopOpacity={0.8} />
          <stop offset="100%" stopColor={resolvedSellStops[2]} stopOpacity={0.88} />
        </radialGradient>
      </defs>

      {enabled &&
        bubbles.map((b) => {
          const isBuy = b.side === 'BUY';
          const fillUrl = `url(#${isBuy ? greenGradId : redGradId})`;
          const showWhaleHalo = whaleHighlight && b.isWhale;
          const strokeCol = showWhaleHalo ? '#FBBF24' : isBuy ? buyStroke : sellStroke;
          const strokeWidth = showWhaleHalo ? 1.8 : 1;
          const strokeOpacity = showWhaleHalo ? 0.92 : 0.62;
          const baseFontSize = b.radius >= 16 ? 10 : b.radius >= 14 ? 9.5 : b.radius >= 12 ? 9 : 8.5;
          let displayLabel = '';
          if (b.label && b.radius >= 9) {
            // Fallback from "qty · $notional" to qty-only on tight radii so text stays legible inside the glyph
            displayLabel = b.radius < 13 && b.label.includes('·') ? b.label.split('·')[0].trim() : b.label;
            if (b.radius < 11 && displayLabel.length >= 6) {
              displayLabel = `${displayLabel.slice(0, 4)}…`;
            }
          }
          const fontSize = displayLabel.length >= 6 ? Math.max(7, baseFontSize - 1.6) : displayLabel.length >= 5 ? Math.max(7.2, baseFontSize - 1.1) : baseFontSize;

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
                  >
                    <title>{b.tooltip}</title>
                  </rect>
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
                  >
                    <title>{b.tooltip}</title>
                  </polygon>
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
                  >
                    <title>{b.tooltip}</title>
                  </polygon>
                </>
              );
            }

            // Default: ATAS 3D Sphere / Circle (render main sphere before outer ring so <title> belongs to primary <circle>)
            return (
              <>
                <circle
                  cx={b.x}
                  cy={b.y}
                  r={b.radius}
                  fill={fillUrl}
                  stroke={strokeCol}
                  strokeOpacity={strokeOpacity}
                  strokeWidth={strokeWidth}
                >
                  <title>{b.tooltip}</title>
                </circle>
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
