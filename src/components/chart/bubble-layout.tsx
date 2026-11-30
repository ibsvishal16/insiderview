import React from 'react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import type { CanonicalCandle, Instrument } from '../../types/market';

export interface BubbleCandidate {
  key: string;
  side: 'BUY' | 'SELL';
  qty: number;
  price: number;
  timestampMs: number;
  tooltip: string;
  label?: string;
  isLivePrint?: boolean;
}

export interface PositionedBubble {
  key: string;
  side: 'BUY' | 'SELL';
  qty: number;
  price: number;
  timestampMs: number;
  x: number;
  y: number;
  radius: number;
  label: string;
  tooltip: string;
  isLivePrint: boolean;
}

export function formatCompactBubbleValue(qty: number): string {
  const abs = Math.abs(qty);
  if (abs >= 1_000_000) return `${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(abs / 1_000).toFixed(1)}K`;
  if (abs >= 10) return String(Math.round(abs));
  if (abs >= 1) return Number.isInteger(abs) ? String(abs) : abs.toFixed(1);
  if (abs >= 0.05) return abs.toFixed(1);
  return abs.toFixed(2);
}

export function formatBubblePrice(val: number, maxFractionDigits: number = 4): string {
  if (!Number.isFinite(val)) return '0';
  return val.toLocaleString('en-US', { maximumFractionDigits: maxFractionDigits });
}

/**
 * Strictly identify genuine Forex / OTC currency instruments.
 * Returns false for Crypto, Futures, Spot, US Equities, Indices, and Options
 * even when served through Exness multi-asset catalogs.
 */
export function isForexInstrument(
  instrument: Instrument | null | undefined,
  instrumentId?: string | null,
): boolean {
  const category = String(instrument?.assetCategory || '').trim().toUpperCase();
  const product = String(instrument?.productType || '').trim().toUpperCase();
  if (category === 'FOREX' || product === 'FOREX') {
    return true;
  }
  if (
    category === 'CRYPTO' ||
    category === 'STOCK' ||
    category === 'INDEX' ||
    category === 'OPTIONS' ||
    product === 'SPOT' ||
    product === 'FUTURES' ||
    product === 'STOCK' ||
    product === 'INDEX' ||
    product === 'OPTIONS'
  ) {
    return false;
  }
  const instKey = String(instrumentId || instrument?.id || '').trim().toUpperCase();
  return instKey.startsWith('EXNESS:FOREX:');
}

/**
 * Find the active chart candle containing `timeMs` (largest openTimeMs <= timeMs),
 * projecting fine 1m / quote timestamps onto higher-timeframe bars on the X axis.
 */
export function findContainingCandle(
  candles: readonly CanonicalCandle[],
  timeMs: number,
): CanonicalCandle | null {
  if (candles.length === 0) return null;
  let low = 0;
  let high = candles.length - 1;
  if (timeMs <= candles[0].openTimeMs) return candles[0];
  if (timeMs >= candles[high].openTimeMs) return candles[high];
  while (low <= high) {
    const mid = (low + high) >> 1;
    const midMs = candles[mid].openTimeMs;
    if (midMs === timeMs) return candles[mid];
    if (midMs < timeMs) low = mid + 1;
    else high = mid - 1;
  }
  return high >= 0 ? candles[high] : candles[0];
}

export function findContainingCandleMs(
  candles: readonly CanonicalCandle[],
  timeMs: number,
): number | null {
  return findContainingCandle(candles, timeMs)?.openTimeMs ?? null;
}

function inferCandleIntervalMs(candles: readonly CanonicalCandle[]): number {
  if (candles.length < 2) return 3_600_000;
  const start = Math.max(1, candles.length - 20);
  const diffs: number[] = [];
  for (let i = start; i < candles.length; i += 1) {
    const d = candles[i].openTimeMs - candles[i - 1].openTimeMs;
    if (Number.isFinite(d) && d > 0) diffs.push(d);
  }
  if (diffs.length === 0) return 60_000;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

export function resolveBubbleScreenXY(
  controller: CandlestickChartController | null,
  candles: readonly CanonicalCandle[],
  plotBounds: { width: number; height: number },
  tsMs: number,
  price: number,
): { x: number; y: number } {
  const width = plotBounds.width > 0 ? plotBounds.width : 800;
  const height = plotBounds.height > 0 ? plotBounds.height : 400;
  let x: number | null = null;
  let y: number | null = null;
  if (controller) {
    // Anchor sub-timeframe (1m / live trade) timestamps to their containing chart candle
    // so fractional controller interpolation/extrapolation cannot push balls outside candles.
    const intervalMs = inferCandleIntervalMs(candles);
    const firstOpenMs = candles.length > 0 ? candles[0].openTimeMs : Number.POSITIVE_INFINITY;
    const lastOpenMs = candles.length > 0 ? candles[candles.length - 1].openTimeMs : Number.NEGATIVE_INFINITY;
    const containingCandle =
      candles.length > 0 && tsMs >= firstOpenMs && tsMs <= lastOpenMs + intervalMs * 2
        ? findContainingCandle(candles, tsMs)
        : null;

    if (containingCandle) {
      x = controller.timeToCoordinate(Math.floor(containingCandle.openTimeMs / 1000));
    }
    if (x === null || !Number.isFinite(x)) {
      const directSec = Math.floor(tsMs / 1000);
      x = controller.timeToCoordinate(directSec);
      if ((x === null || !Number.isFinite(x)) && candles.length > 0) {
        const fallbackMs = findContainingCandleMs(candles, tsMs);
        if (fallbackMs !== null) {
          x = controller.timeToCoordinate(Math.floor(fallbackMs / 1000));
        }
      }
    }

    const boundedPrice =
      containingCandle &&
      Number.isFinite(containingCandle.low) &&
      Number.isFinite(containingCandle.high) &&
      containingCandle.high >= containingCandle.low
        ? Math.max(containingCandle.low, Math.min(containingCandle.high, price))
        : price;
    y = controller.priceToCoordinate(boundedPrice);
  }
  if (x === null || !Number.isFinite(x)) {
    x = Math.min(width - 24, Math.max(24, width * 0.65));
  }
  if (y === null || !Number.isFinite(y)) {
    y = Math.min(height - 24, Math.max(24, height * 0.5));
  }
  return { x, y };
}

/**
 * Position all qualifying bubble candidates consistently regardless of chart zoom level,
 * avoiding screen-space collision culling so zoom-in and zoom-out always render the same set.
 */
export function declutterAndPositionBubbles(
  candidates: readonly BubbleCandidate[],
  options: {
    candles: readonly CanonicalCandle[];
    controller: CandlestickChartController | null;
    plotBounds: { width: number; height: number };
    minQty: number;
  },
): PositionedBubble[] {
  if (candidates.length === 0) return [];

  const { candles, controller, plotBounds } = options;
  const maxQty = Math.max(1e-9, ...candidates.map((i) => i.qty));
  const minObservedQty = Math.min(...candidates.map((i) => i.qty));
  const qtySpan = Math.max(1e-9, maxQty - minObservedQty);

  const isMultiCandleView = candles.length >= 2;
  const ordered = isMultiCandleView
    ? [...candidates].sort((a, b) => b.qty - a.qty)
    : candidates;

  const occupiedCenters: Array<{ x: number; y: number; r: number }> = [];
  const accepted: PositionedBubble[] = [];

  for (const item of ordered) {
    const basePos = resolveBubbleScreenXY(
      controller,
      candles,
      plotBounds,
      item.timestampMs,
      item.price,
    );
    const norm = candidates.length === 1 ? 0.5 : (item.qty - minObservedQty) / qtySpan;
    const radius = Math.round(9.5 + norm * 3);

    let drawX = basePos.x;
    let drawY = basePos.y;

    if (!isMultiCandleView) {
      let nudgeIdx = 0;
      for (const prev of occupiedCenters) {
        const dist = Math.hypot(drawX - prev.x, drawY - prev.y);
        const minDist = radius + prev.r - 1;
        if (dist < minDist) {
          nudgeIdx += 1;
          const angle = nudgeIdx * 2.1;
          drawX = basePos.x + Math.cos(angle) * Math.min(12, minDist * 0.55);
          drawY = basePos.y + Math.sin(angle) * Math.min(10, minDist * 0.45);
        }
      }
      occupiedCenters.push({ x: drawX, y: drawY, r: radius });
    }

    accepted.push({
      key: item.key,
      side: item.side,
      qty: item.qty,
      price: item.price,
      timestampMs: item.timestampMs,
      x: drawX,
      y: drawY,
      radius,
      label: item.label ?? formatCompactBubbleValue(item.qty),
      tooltip: item.tooltip,
      isLivePrint: Boolean(item.isLivePrint),
    });
  }

  return accepted;
}

interface SvgBubbleLayerProps {
  testId: string;
  scopeId: string;
  enabled: boolean;
  plotBounds: { width: number; height: number };
  bubbles: readonly PositionedBubble[];
  getItemTestId: (bubble: PositionedBubble) => string;
  buyGradientStops?: [string, string, string];
  sellGradientStops?: [string, string, string];
}

export const SvgBubbleLayer: React.FC<SvgBubbleLayerProps> = ({
  testId,
  scopeId,
  enabled,
  plotBounds,
  bubbles,
  getItemTestId,
  buyGradientStops = ['#22c55e', '#15803d', '#14532d'],
  sellGradientStops = ['#ef4444', '#b91c1c', '#7f1d1d'],
}) => {
  const greenGradId = `ball-3d-green-${scopeId}`;
  const redGradId = `ball-3d-red-${scopeId}`;
  const shadowFilterId = `ball-3d-shadow-${scopeId}`;

  return (
    <svg
      data-testid={testId}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: plotBounds.width || '100%',
        height: plotBounds.height || '100%',
        pointerEvents: 'none',
        zIndex: 15,
        overflow: 'hidden',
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
        <filter id={shadowFilterId} x="-25%" y="-25%" width="150%" height="150%">
          <feDropShadow dx="0" dy="1.5" stdDeviation="1.6" floodColor="#000000" floodOpacity="0.45" />
        </filter>
      </defs>

      {enabled &&
        bubbles.map((b) => {
          const isBuy = b.side === 'BUY';
          const fontSize = b.radius >= 13 ? 9.5 : b.radius >= 11 ? 9 : 8.5;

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
                filter={`url(#${shadowFilterId})`}
                stroke="#ffffff"
                strokeOpacity={0.35}
                strokeWidth={0.9}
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
                style={{ pointerEvents: 'none', textShadow: '0 1px 1.5px rgba(0,0,0,0.65)' }}
              >
                {b.label}
              </text>
            </g>
          );
        })}
    </svg>
  );
};
