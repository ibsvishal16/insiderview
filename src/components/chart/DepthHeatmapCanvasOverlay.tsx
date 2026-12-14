import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { Layers } from 'lucide-react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import type { OrderBookHistorySnapshot } from '../../types/market';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';

export interface DepthHeatmapCanvasHandle {
  requestDraw: () => void;
}

export interface LiquiditySpoofPullEvent {
  timestampMs: number;
  price: number;
  side: 'BID' | 'ASK';
  vanishedQty: number;
  wallRatio: number;
}

/**
 * Pure Bookmap / ATAS DOM Levels Spoof & Liquidity Pull Detector.
 * Detects large resting walls (>= wallMultiplier * mean snapshot depth) that vanish by >= 75%
 * between consecutive snapshots (within maxGapMs) WITHOUT price trading through that price level.
 */
export function detectLiquiditySpoofPulls(
  snapshots: readonly OrderBookHistorySnapshot[],
  wallMultiplier = 2.5,
  maxEvents = 40,
  maxGapMs = 15_000,
): LiquiditySpoofPullEvent[] {
  if (snapshots.length < 2) return [];
  const mult = Math.max(1.5, wallMultiplier);
  const events: LiquiditySpoofPullEvent[] = [];

  for (let i = 0; i < snapshots.length - 1; i += 1) {
    const prev = snapshots[i];
    const next = snapshots[i + 1];
    const gapMs = next.timestampMs - prev.timestampMs;
    if (!Number.isFinite(gapMs) || gapMs <= 0 || gapMs > maxGapMs) continue;

    const tick = prev.tickSize > 0 && Number.isFinite(prev.tickSize) ? prev.tickSize : 0.01;
    const invTick = 1 / tick;
    const keyOf = (price: number) => Math.round(price * invTick);

    let sumQty = 0;
    let countQty = 0;
    for (let k = 0; k < prev.bids.length; k += 1) {
      if (prev.bids[k].quantity > 0) {
        sumQty += prev.bids[k].quantity;
        countQty += 1;
      }
    }
    for (let k = 0; k < prev.asks.length; k += 1) {
      if (prev.asks[k].quantity > 0) {
        sumQty += prev.asks[k].quantity;
        countQty += 1;
      }
    }
    if (countQty === 0) continue;
    const meanQty = sumQty / countQty;
    const wallThreshold = meanQty * mult;

    const nextBidMap = new Map<number, number>();
    let nextBestBid = -Infinity;
    for (let k = 0; k < next.bids.length; k += 1) {
      const lv = next.bids[k];
      nextBidMap.set(keyOf(lv.price), lv.quantity);
      if (lv.price > nextBestBid) nextBestBid = lv.price;
    }

    const nextAskMap = new Map<number, number>();
    let nextBestAsk = Infinity;
    for (let k = 0; k < next.asks.length; k += 1) {
      const lv = next.asks[k];
      nextAskMap.set(keyOf(lv.price), lv.quantity);
      if (lv.price < nextBestAsk) nextBestAsk = lv.price;
    }

    // Check resting BID walls that disappeared while price stayed ABOVE them
    for (let k = 0; k < prev.bids.length; k += 1) {
      const lv = prev.bids[k];
      if (lv.quantity < wallThreshold) continue;
      const nextQty = nextBidMap.get(keyOf(lv.price)) ?? 0;
      const tradedThrough = Number.isFinite(nextBestBid) && lv.price >= nextBestBid - tick * 0.5;
      if (!tradedThrough && nextQty < lv.quantity * 0.25) {
        events.push({
          timestampMs: next.timestampMs,
          price: lv.price,
          side: 'BID',
          vanishedQty: lv.quantity - nextQty,
          wallRatio: Math.round((lv.quantity / meanQty) * 10) / 10,
        });
      }
    }

    // Check resting ASK walls that disappeared while price stayed BELOW them
    for (let k = 0; k < prev.asks.length; k += 1) {
      const lv = prev.asks[k];
      if (lv.quantity < wallThreshold) continue;
      const nextQty = nextAskMap.get(keyOf(lv.price)) ?? 0;
      const tradedThrough = Number.isFinite(nextBestAsk) && lv.price <= nextBestAsk + tick * 0.5;
      if (!tradedThrough && nextQty < lv.quantity * 0.25) {
        events.push({
          timestampMs: next.timestampMs,
          price: lv.price,
          side: 'ASK',
          vanishedQty: lv.quantity - nextQty,
          wallRatio: Math.round((lv.quantity / meanQty) * 10) / 10,
        });
      }
    }
  }

  return events.length > maxEvents ? events.slice(events.length - maxEvents) : events;
}

interface DepthHeatmapCanvasOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  snapshots: readonly OrderBookHistorySnapshot[];
  active: boolean;
  showSpoofPulls?: boolean;
  isReplayActive?: boolean;
  replayMaxTimestampMs?: number | null;
  onToggle: () => void;
  svgTick?: number;
}

export const DepthHeatmapCanvasOverlay = forwardRef<
  DepthHeatmapCanvasHandle,
  DepthHeatmapCanvasOverlayProps
>(function DepthHeatmapCanvasOverlay(
  {
    controllerRef,
    plotBounds,
    snapshots,
    active,
    showSpoofPulls = true,
    isReplayActive = false,
    replayMaxTimestampMs = null,
    onToggle,
    svgTick = 0,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);

  const scopedSnapshots = useMemo(() => {
    if (!active || snapshots.length === 0) return [];
    if (isReplayActive && typeof replayMaxTimestampMs === 'number' && Number.isFinite(replayMaxTimestampMs)) {
      return snapshots.filter((s) => s.timestampMs <= replayMaxTimestampMs);
    }
    return snapshots;
  }, [active, snapshots, isReplayActive, replayMaxTimestampMs]);

  const spoofEvents = useMemo(
    () => (active && showSpoofPulls ? detectLiquiditySpoofPulls(scopedSnapshots, 2.5, 40) : []),
    [active, showSpoofPulls, scopedSnapshots],
  );

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const controller = controllerRef.current;
    if (!canvas || !controller || !active || plotBounds.width <= 0 || plotBounds.height <= 0) return;
    if (typeof controller.getIsDisposed === 'function' && controller.getIsDisposed()) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const width = plotBounds.width;
    const height = plotBounds.height;
    const pixelWidth = Math.floor(width * dpr);
    const pixelHeight = Math.floor(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (scopedSnapshots.length < 2) return;

    let maxQty = 0;
    let totalQty = 0;
    let totalCount = 0;
    for (let sIdx = 0; sIdx < scopedSnapshots.length; sIdx += 1) {
      const snapshot = scopedSnapshots[sIdx];
      for (let k = 0; k < snapshot.bids.length; k += 1) {
        const q = snapshot.bids[k].quantity;
        if (q > maxQty) maxQty = q;
        if (q > 0) {
          totalQty += q;
          totalCount += 1;
        }
      }
      for (let k = 0; k < snapshot.asks.length; k += 1) {
        const q = snapshot.asks[k].quantity;
        if (q > maxQty) maxQty = q;
        if (q > 0) {
          totalQty += q;
          totalCount += 1;
        }
      }
    }
    if (maxQty <= 0) return;
    const wallQtyThreshold = totalCount > 0 ? (totalQty / totalCount) * 2.5 : maxQty * 0.7;
    const invLogMax = 1 / Math.log1p(maxQty);

    ctx.save();
    if (typeof ctx.clip === 'function') {
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      ctx.clip();
    }
    for (let i = 0; i < scopedSnapshots.length - 1; i += 1) {
      const current = scopedSnapshots[i];
      const next = scopedSnapshots[i + 1];
      const x0 = controller.timeToCoordinate(Math.floor(current.timestampMs / 1000));
      const x1 = controller.timeToCoordinate(Math.floor(next.timestampMs / 1000));
      if (x0 === null || x1 === null) continue;
      // Viewport horizontal culling: skip off-screen snapshots before iterating inner price levels
      if (Math.max(x0, x1) < -20 || Math.min(x0, x1) > width + 20) continue;

      const cellWidth = Math.max(1, Math.min(18, Math.abs(x1 - x0) + 1));
      const x = Math.min(width, Math.max(0, x0));
      const halfTick = (current.tickSize > 0 ? current.tickSize : 0.01) * 0.5;

      const drawSide = (levels: typeof current.bids, side: 'bid' | 'ask') => {
        for (let k = 0; k < levels.length; k += 1) {
          const level = levels[k];
          const y = controller.priceToCoordinate(level.price);
          if (y === null || y < -10 || y > height + 10) continue;
          const yUp = controller.priceToCoordinate(level.price + halfTick);
          const yDown = controller.priceToCoordinate(level.price - halfTick);
          const half = Math.max(1, yUp !== null && yDown !== null ? Math.abs(yDown - yUp) * 0.5 : 1);
          const intensity = Math.min(1, Math.log1p(level.quantity) * invLogMax);
          const isWall = level.quantity >= wallQtyThreshold;
          if (isWall) {
            ctx.fillStyle = side === 'bid'
              ? `rgba(20, 224, 198, ${0.24 + intensity * 0.28})`
              : `rgba(255, 99, 132, ${0.24 + intensity * 0.28})`;
          } else {
            ctx.fillStyle = side === 'bid'
              ? `rgba(38, 166, 154, ${0.035 + intensity * 0.22})`
              : `rgba(239, 83, 80, ${0.035 + intensity * 0.22})`;
          }
          ctx.fillRect(x, y - half, cellWidth, half * 2);
        }
      };
      drawSide(current.bids, 'bid');
      drawSide(current.asks, 'ask');
    }

    // Draw Liquidity Spoof / Pull detection markers
    if (showSpoofPulls && spoofEvents.length > 0) {
      ctx.font = '700 8.5px ui-monospace, "JetBrains Mono", Consolas, monospace';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < spoofEvents.length; i += 1) {
        const ev = spoofEvents[i];
        const x = controller.timeToCoordinate(Math.floor(ev.timestampMs / 1000));
        const y = controller.priceToCoordinate(ev.price);
        if (x === null || y === null || x < -10 || x > width + 10 || y < 8 || y > height - 8) continue;
        const color = ev.side === 'BID' ? '#38BDF8' : '#FB923C';
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.arc(x, y, 5.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(11, 15, 24, 0.85)';
        ctx.fillRect(x + 7, y - 6, 30, 12);
        ctx.fillStyle = color;
        ctx.fillText('PULL', x + 9, y + 0.5);
        ctx.restore();
      }
    }

    ctx.restore();
  }, [active, controllerRef, plotBounds.width, plotBounds.height, scopedSnapshots, showSpoofPulls, spoofEvents]);

  const requestDraw = useCallback(() => {
    if (!active || rafRef.current !== null) return;
    const scheduledId = rendererFrameCapController.scheduleChartOverlay('primary', 'depth-heatmap', () => {
      rafRef.current = null;
      draw();
    });
    if (scheduledId !== 0) {
      rafRef.current = scheduledId;
    }
  }, [active, draw]);

  useImperativeHandle(ref, () => ({ requestDraw }), [requestDraw]);

  useEffect(() => {
    draw();
  }, [draw, svgTick]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  return (
    <>
      {active && (
        <canvas
          ref={canvasRef}
          aria-label="Historical order book depth heatmap"
          data-testid="depth-history-heatmap"
          style={{
            position: 'absolute',
            left: plotBounds.left,
            top: plotBounds.top,
            width: plotBounds.width,
            height: plotBounds.height,
            pointerEvents: 'none',
            zIndex: 2,
          }}
        />
      )}
      <button
        type="button"
        data-testid="depth-history-toggle"
        title={active ? 'Hide historical order-book depth heatmap' : 'Show historical order-book depth heatmap (DOM Levels + Spoof Pulls)'}
        aria-label={active ? 'Hide historical order-book depth' : 'Show historical order-book depth'}
        aria-pressed={active}
        onClick={onToggle}
        style={{
          position: 'absolute',
          left: Math.max(4, plotBounds.left + 8),
          top: Math.max(4, plotBounds.top + 8),
          zIndex: 14,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          border: `1px solid ${active ? 'rgba(38,166,154,.65)' : 'rgba(148,163,184,.25)'}`,
          borderRadius: 5,
          background: 'rgba(15, 23, 42, .82)',
          color: active ? '#7ee0d4' : '#cbd5e1',
          padding: '5px 7px',
          font: '600 10px var(--font-ui, sans-serif)',
          cursor: 'pointer',
        }}
      >
        <Layers size={12} /> Depth{active && spoofEvents.length > 0 ? ` · ${spoofEvents.length} Pull` : ''}
      </button>
    </>
  );
});
