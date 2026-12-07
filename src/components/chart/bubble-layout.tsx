import React from 'react';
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

interface SvgBubbleLayerProps {
  testId: string;
  scopeId: string;
  enabled: boolean;
  plotBounds: { left?: number; top?: number; width: number; height: number };
  bubbles: readonly PositionedBubble[];
  getItemTestId: (bubble: PositionedBubble) => string;
  opacity?: number;
  buyGradientStops?: [string, string, string];
  sellGradientStops?: [string, string, string];
}

export const SvgBubbleLayer: React.FC<SvgBubbleLayerProps> = React.memo(({
  testId,
  scopeId,
  enabled,
  plotBounds,
  bubbles,
  getItemTestId,
  opacity = 1,
  buyGradientStops = ['#22c55e', '#15803d', '#14532d'],
  sellGradientStops = ['#ef4444', '#b91c1c', '#7f1d1d'],
}) => {
  const greenGradId = `ball-3d-green-${scopeId}`;
  const redGradId = `ball-3d-red-${scopeId}`;
  const layerOpacity =
    typeof opacity === 'number' && Number.isFinite(opacity)
      ? Math.max(0.1, Math.min(1, opacity))
      : 1;

  return (
    <svg
      data-testid={testId}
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
          <stop offset="0%" stopColor={buyGradientStops[0]} />
          <stop offset="70%" stopColor={buyGradientStops[1]} />
          <stop offset="100%" stopColor={buyGradientStops[2]} />
        </radialGradient>
        <radialGradient id={redGradId} cx="35%" cy="35%" r="75%">
          <stop offset="0%" stopColor={sellGradientStops[0]} />
          <stop offset="70%" stopColor={sellGradientStops[1]} />
          <stop offset="100%" stopColor={sellGradientStops[2]} />
        </radialGradient>
      </defs>

      {enabled &&
        bubbles.map((b) => {
          const isBuy = b.side === 'BUY';
          const baseFontSize = b.radius >= 14 ? 9.5 : b.radius >= 12 ? 9 : 8.5;
          const fontSize = b.label.length >= 5 ? Math.max(7.2, baseFontSize - 1.2) : baseFontSize;

          return (
            <g
              key={b.key}
              data-testid={getItemTestId(b)}
              style={{ pointerEvents: 'auto', cursor: 'default' }}
            >
              <circle
                cx={b.x}
                cy={b.y}
                r={b.radius}
                fill={`url(#${isBuy ? greenGradId : redGradId})`}
                stroke={isBuy ? '#86efac' : '#fca5a5'}
                strokeOpacity={0.62}
                strokeWidth={1}
              >
                <title>{b.tooltip}</title>
              </circle>
              <text
                x={b.x}
                y={b.y}
                textAnchor="middle"
                dominantBaseline="central"
                fill="#FFFFFF"
                fontSize={fontSize}
                fontWeight={600}
                fontFamily="var(--font-ui)"
                style={{ pointerEvents: 'none' }}
              >
                {b.label}
              </text>
            </g>
          );
        })}
    </svg>
  );
});
