import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Eye, EyeOff, Settings } from 'lucide-react';
import { SolidTrashIcon } from '../icons/SolidTrashIcon';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import type {
  AppThemeId,
  CanonicalCandle,
  FootprintCandle,
  Instrument,
  OrderflowMarkersSettings,
} from '../../types/market';
import {
  computeChartDeltaDivergenceMarkers,
  type ChartDeltaDivergenceMarker,
} from '../../utils/orderflowChartMarkers';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
import { useAppStore } from '../../store/useAppStore';

export interface OrderflowMarkersCanvasHandle {
  requestDraw: () => void;
}

export interface OrderflowMarkersCanvasOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
  footprintCandlesMapRef?: React.MutableRefObject<Map<number, FootprintCandle>>;
  footprintVersion?: number;
  instrument: Instrument | null;
  settings: OrderflowMarkersSettings;
  appTheme: AppThemeId;
  svgTick?: number;
  isReplayActive?: boolean;
  replayMaxTimestampMs?: number | null;
  onUpdateSettings?: (patch: Partial<OrderflowMarkersSettings>) => void;
  onOpenSettings?: () => void;
  hudPortalContainer?: HTMLDivElement | null;
}

/** Canvas 2D rounded rect with arcTo fallback for jsdom / older environments */
function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export const OrderflowMarkersCanvasOverlay = forwardRef<
  OrderflowMarkersCanvasHandle,
  OrderflowMarkersCanvasOverlayProps
>(function OrderflowMarkersCanvasOverlay(
  {
    controllerRef,
    plotBounds,
    candles,
    footprintCandlesMapRef,
    footprintVersion = 0,
    instrument,
    settings,
    appTheme,
    svgTick,
    isReplayActive = false,
    replayMaxTimestampMs = null,
    onUpdateSettings,
    onOpenSettings,
    hudPortalContainer,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const selectedIndicatorId = useAppStore((s) => s.selectedIndicatorId);
  const setSelectedIndicatorId = useAppStore((s) => s.setSelectedIndicatorId);
  const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);
  const setSelectedVolumeProfileId = useAppStore((s) => s.setSelectedVolumeProfileId);
  const isOrderflowSelected = selectedIndicatorId === '__overlay:orderflow_markers';

  // Computation caches so pan/zoom & live ticks stay fast with zero O(20k) recompute
  const divCacheRef = useRef<{ key: string; markers: ChartDeltaDivergenceMarker[] }>({ key: '', markers: [] });

  const anyActive = settings.divergenceMarkersEnabled;

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const controller = controllerRef.current;
    if (!canvas || !controller || controller.getIsDisposed()) return;

    const w = Math.floor(plotBounds.width);
    const h = Math.floor(plotBounds.height);
    if (w <= 0 || h <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.floor(w * dpr);
    const targetH = Math.floor(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!anyActive || candles.length === 0) return;

    const isLight = appTheme === 'light';
    const firstCandle = candles[0];
    const lastCandle = candles[candles.length - 1];
    const visRange = controller.getSourceCandleVisibleRange?.() ?? null;
    const visFrom = visRange ? Math.max(0, Math.floor(visRange.from) - 2) : 0;
    const visTo = visRange ? Math.min(candles.length - 1, Math.ceil(visRange.to) + 2) : candles.length - 1;
    const replayKey = isReplayActive ? String(replayMaxTimestampMs ?? 'r') : 'live';
    const baseDataKey = `${instrument?.id ?? ''}:${candles.length}:${firstCandle.openTimeMs}:${lastCandle.openTimeMs}:${lastCandle.close}:${lastCandle.volume}:${replayKey}`;
    const minVisSec = Math.floor(candles[visFrom].openTimeMs / 1000);
    const maxVisSec = Math.floor(candles[visTo].openTimeMs / 1000);

    // Clip all drawing cleanly to the chart plot area
    ctx.save();
    if (typeof ctx.clip === 'function') {
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.clip();
    }

    // Per-candle badge stacking maps so Speed, ABS, DIV, and SWP badges NEVER collide on the same bar
    const topSlotBySec = new Map<number, number>();
    const botSlotBySec = new Map<number, number>();
    const takeTopSlot = (sec: number): number => {
      const slot = topSlotBySec.get(sec) ?? 0;
      topSlotBySec.set(sec, slot + 1);
      return slot;
    };
    const takeBotSlot = (sec: number): number => {
      const slot = botSlotBySec.get(sec) ?? 0;
      botSlotBySec.set(sec, slot + 1);
      return slot;
    };

    const fpMap = footprintCandlesMapRef?.current ?? null;
    const fpSize = fpMap?.size ?? 0;
    const lastFp = fpMap && lastCandle ? fpMap.get(lastCandle.openTimeMs) : undefined;
    const fpVersionKey = `${fpSize}:${footprintVersion}:${lastFp?.updatedAtMs ?? 0}`;

    // =========================================================================
    // On-Chart Delta Divergence Markers (DIV ↑ / DIV ↓)
    // =========================================================================
    if (settings.divergenceMarkersEnabled && !settings.divergenceMarkersHidden && candles.length >= 5) {
      const lb = Math.max(2, Math.min(15, Math.round(settings.divergenceLookback ?? 5)));
      const padFromRaw = Math.max(0, visFrom - lb - 4);
      const padTo = Math.min(candles.length - 1, visTo + 3);
      const padFrom = padTo - padFromRaw + 1 > 800 ? Math.max(padFromRaw, padTo - 799) : padFromRaw;
      const divKey = `${baseDataKey}:div:${padFrom}:${padTo}:${lb}:${fpVersionKey}`;
      let divMarkers = divCacheRef.current.markers;
      if (divCacheRef.current.key !== divKey) {
        const slice = candles.slice(padFrom, padTo + 1);
        divMarkers = computeChartDeltaDivergenceMarkers({
          candles: slice,
          footprintMap: fpMap,
          settings,
          maxMarkers: 60,
        });
        divCacheRef.current = { key: divKey, markers: divMarkers };
      }

      if (divMarkers.length > 0) {
        ctx.save();
        ctx.font = '700 8.5px ui-monospace, "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let i = 0; i < divMarkers.length; i += 1) {
          const m = divMarkers[i];
          if (m.timeSec < minVisSec || m.timeSec > maxVisSec) continue;
          const x = controller.timeToCoordinate(m.timeSec);
          const y = controller.priceToCoordinate(m.price);
          if (x === null || y === null || x < -20 || x > w + 20 || y < -20 || y > h + 20) continue;

          const isBull = m.direction === 'BULLISH';
          const color = isBull ? '#10B981' : '#F43F5E';
          const slot = isBull ? takeBotSlot(m.timeSec) : takeTopSlot(m.timeSec);
          const pillY = isBull
            ? Math.min(h - 10, y + 14 + slot * 16)
            : Math.max(10, y - 14 - slot * 16);
          const label = isBull ? 'DIV ↑' : 'DIV ↓';
          const tw = ctx.measureText(label).width;
          const bw = tw + 8;

          ctx.fillStyle = isLight ? 'rgba(255,255,255,0.92)' : 'rgba(11,15,24,0.9)';
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          drawRoundedRect(ctx, x - bw * 0.5, pillY - 7, bw, 14, 3);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.fillText(label, x, pillY + 0.5);
        }
        ctx.restore();
      }
    }

    ctx.restore(); // End plot rect clip
  }, [
    anyActive,
    appTheme,
    candles,
    controllerRef,
    footprintCandlesMapRef,
    footprintVersion,
    instrument,
    isReplayActive,
    plotBounds.height,
    plotBounds.width,
    replayMaxTimestampMs,
    settings,
  ]);

  const requestDraw = useCallback(() => {
    if (rafRef.current !== null) return;
    const chartId = instrument?.id || 'default';
    const scheduledId = rendererFrameCapController.scheduleChartOverlay(chartId, 'orderflow-markers', () => {
      rafRef.current = null;
      draw();
    });
    if (scheduledId !== 0) {
      rafRef.current = scheduledId;
    }
  }, [draw, instrument?.id]);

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

  if (!anyActive) return null;

  const hudChip = hudPortalContainer
    ? createPortal(
        <div
          data-testid="orderflow-markers-hud"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: 4,
            pointerEvents: 'none',
          }}
        >
          {settings.divergenceMarkersEnabled && (
            <div
              className={`chart-indicator-status-row${settings.divergenceMarkersHidden ? ' hidden' : ''}${isOrderflowSelected ? ' selected' : ''}`}
              data-testid="indicator-status-sweep-divergence"
              aria-selected={isOrderflowSelected}
              title="Click to select (press Delete to remove), Double-click for settings"
              style={{ pointerEvents: 'auto' }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedIndicatorId('__overlay:orderflow_markers');
                setSelectedDrawingId(null);
                setSelectedVolumeProfileId(null);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onOpenSettings?.();
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  backgroundColor: '#F472B6',
                  flexShrink: 0,
                  opacity: settings.divergenceMarkersHidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: settings.divergenceMarkersHidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                }}
              >
                Delta Divergence (DIV)
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="divergence-hide-btn"
                  title={settings.divergenceMarkersHidden ? 'Show Delta Divergence' : 'Hide Delta Divergence'}
                  aria-label={settings.divergenceMarkersHidden ? 'Show Delta Divergence' : 'Hide Delta Divergence'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSettings?.({ divergenceMarkersHidden: !settings.divergenceMarkersHidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {settings.divergenceMarkersHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                {onOpenSettings && (
                  <button
                    type="button"
                    className="ind-action-btn"
                    title="Delta Divergence Settings"
                    aria-label="Delta Divergence Settings"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenSettings();
                    }}
                  >
                    <Settings size={12} />
                  </button>
                )}
                <button
                  type="button"
                  className="ind-action-btn danger"
                  data-testid="sweep-divergence-remove-btn"
                  title="Remove Delta Divergence"
                  aria-label="Remove Delta Divergence"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSettings?.({
                      sweepMarkersEnabled: false,
                      divergenceMarkersEnabled: false,
                      divergenceMarkersHidden: false,
                    });
                  }}
                >
                  <SolidTrashIcon size={12} />
                </button>
              </div>
            </div>
          )}
        </div>,
        hudPortalContainer,
      )
    : null;

  return (
    <>
      <canvas
        ref={canvasRef}
        data-testid="orderflow-markers-canvas"
        style={{
          position: 'absolute',
          left: plotBounds.left,
          top: plotBounds.top,
          width: plotBounds.width,
          height: plotBounds.height,
          pointerEvents: 'none',
          zIndex: 14,
        }}
      />
      {hudChip}
    </>
  );
});
