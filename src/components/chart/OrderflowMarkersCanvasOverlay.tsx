import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Eye, EyeOff, Settings, X } from 'lucide-react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import {
  computeDevelopingPocPath,
  computeSessionDevelopingLevels,
  type DevelopingPocPoint,
} from '../../chart-engine/volume-profile';
import type {
  AppThemeId,
  CanonicalCandle,
  FootprintCandle,
  Instrument,
  OrderflowMarkerShape,
  OrderflowMarkersSettings,
} from '../../types/market';
import {
  computeChartAbsorptionMarkers,
  computeChartClusterSearchMarkers,
  computeChartDeltaDivergenceMarkers,
  formatCompactOrderflowQty,
  type ChartAbsorptionMarker,
  type ChartClusterSearchMarker,
  type ChartDeltaDivergenceMarker,
} from '../../utils/orderflowChartMarkers';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';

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

const SHAPE_CYCLE: OrderflowMarkerShape[] = ['circle', 'square', 'diamond', 'box'];

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  return `rgba(56, 189, 248, ${alpha})`;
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

function drawStepSeries(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<{ x: number; y: number; sessionIndex?: number }>,
  strokeStyle: string,
  lineWidth: number,
  dash: number[],
  alpha: number,
) {
  if (pts.length < 2) return;
  ctx.save();
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.globalAlpha = alpha;
  ctx.setLineDash(dash);
  ctx.beginPath();
  let started = false;
  let prevY = 0;
  let prevSess: number | undefined;

  for (let i = 0; i < pts.length; i += 1) {
    const p = pts[i];
    if (started && prevSess !== undefined && p.sessionIndex !== prevSess) {
      ctx.stroke();
      ctx.beginPath();
      started = false;
    }
    if (!started) {
      ctx.moveTo(p.x, p.y);
      started = true;
    } else {
      ctx.lineTo(p.x, prevY);
      ctx.lineTo(p.x, p.y);
    }
    prevY = p.y;
    prevSess = p.sessionIndex;
  }
  if (started) ctx.stroke();
  ctx.restore();
}

/** Binary search lower bound for timeSec in sorted DevelopingPocPoint[] */
function lowerBoundTimeSec(pts: readonly DevelopingPocPoint[], targetSec: number): number {
  let lo = 0;
  let hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].timeSec < targetSec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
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

  // Computation caches so pan/zoom & live ticks stay fast with zero O(20k) recompute
  const devCacheRef = useRef<{ key: string; points: DevelopingPocPoint[] }>({ key: '', points: [] });
  const priorDailyDevCacheRef = useRef<{
    key: string;
    points: DevelopingPocPoint[];
    lastCompletedDay: number;
    nextSessionIndex: number;
  }>({ key: '', points: [], lastCompletedDay: -1, nextSessionIndex: 0 });
  const clusterCacheRef = useRef<{ key: string; markers: ChartClusterSearchMarker[] }>({ key: '', markers: [] });
  const absCacheRef = useRef<{ key: string; markers: ChartAbsorptionMarker[] }>({ key: '', markers: [] });
  const divCacheRef = useRef<{ key: string; markers: ChartDeltaDivergenceMarker[] }>({ key: '', markers: [] });

  const anyActive =
    settings.clusterSearchEnabled ||
    settings.dynamicLevelsEnabled ||
    settings.absorptionMarkersEnabled ||
    settings.divergenceMarkersEnabled;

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

    // =========================================================================
    // LAYER 1: ATAS Dynamic Levels (Session Developing POC / VAH / VAL)
    // =========================================================================
    if (settings.dynamicLevelsEnabled && !settings.dynamicLevelsHidden && candles.length >= 2) {
      const resetMode = settings.dynamicLevelsResetMode ?? 'daily';
      const vaPct = settings.dynamicLevelsValueAreaPct ?? 70;
      const devKey =
        resetMode === 'visible'
          ? `${baseDataKey}:visible:${visFrom}:${visTo}:${vaPct}`
          : `${baseDataKey}:daily:${vaPct}`;

      let devPts = devCacheRef.current.points;
      if (devCacheRef.current.key !== devKey) {
        if (resetMode === 'visible') {
          const visSlice = candles.slice(visFrom, Math.min(candles.length, visTo + 1));
          devPts = computeSessionDevelopingLevels(visSlice, {
            rowsLayout: 'number_of_rows',
            rowSize: 48,
            pipSize: instrument?.pipSize,
            provider: instrument?.dataProvider,
            productType: instrument?.productType,
            valueAreaPercent: vaPct,
            resetMode: 'visible',
          });
        } else {
          // Daily mode: cache all completed prior UTC days so live ticks ONLY recompute today's bars!
          const lastDayKey = Math.floor(lastCandle.openTimeMs / 86_400_000);
          const priorKey = `${instrument?.id ?? ''}:${firstCandle.openTimeMs}:${lastDayKey}:${vaPct}:${replayKey}`;
          let priorPts = priorDailyDevCacheRef.current.points;
          let nextSessIdx = priorDailyDevCacheRef.current.nextSessionIndex;

          // Find first index of the active (last) UTC day
          let activeDayStart = candles.length - 1;
          while (
            activeDayStart > 0 &&
            Math.floor(candles[activeDayStart - 1].openTimeMs / 86_400_000) === lastDayKey
          ) {
            activeDayStart -= 1;
          }

          if (priorDailyDevCacheRef.current.key !== priorKey) {
            const priorCandles = activeDayStart > 1 ? candles.slice(0, activeDayStart) : [];
            priorPts =
              priorCandles.length >= 2
                ? computeSessionDevelopingLevels(priorCandles, {
                    rowsLayout: 'number_of_rows',
                    rowSize: 48,
                    pipSize: instrument?.pipSize,
                    provider: instrument?.dataProvider,
                    productType: instrument?.productType,
                    valueAreaPercent: vaPct,
                    resetMode: 'daily',
                  })
                : [];
            nextSessIdx =
              priorPts.length > 0 ? (priorPts[priorPts.length - 1].sessionIndex ?? 0) + 1 : 0;
            priorDailyDevCacheRef.current = {
              key: priorKey,
              points: priorPts,
              lastCompletedDay: lastDayKey - 1,
              nextSessionIndex: nextSessIdx,
            };
          }

          const activeDayCandles = candles.slice(activeDayStart);
          const todayPts =
            activeDayCandles.length >= 2
              ? computeDevelopingPocPath(activeDayCandles, {
                  rowsLayout: 'number_of_rows',
                  rowSize: 48,
                  pipSize: instrument?.pipSize,
                  provider: instrument?.dataProvider,
                  productType: instrument?.productType,
                  valueAreaPercent: vaPct,
                }).map((pt) => ({ ...pt, sessionIndex: nextSessIdx }))
              : [];

          devPts = priorPts.length > 0 ? priorPts.concat(todayPts) : todayPts;
        }
        devCacheRef.current = { key: devKey, points: devPts };
      }

      if (devPts.length >= 2) {
        // Binary-search cull to visible time window (±1 point for step continuity)
        const minVisSec = Math.floor(candles[visFrom].openTimeMs / 1000);
        const maxVisSec = Math.floor(candles[visTo].openTimeMs / 1000);
        const startIdx = Math.max(0, lowerBoundTimeSec(devPts, minVisSec) - 1);
        const endIdx = Math.min(devPts.length - 1, lowerBoundTimeSec(devPts, maxVisSec) + 1);

        const pocScreen: Array<{ x: number; y: number; sessionIndex?: number }> = [];
        const vaPairs: Array<{ x: number; yVah: number; yVal: number; sessionIndex?: number }> = [];

        for (let i = startIdx; i <= endIdx; i += 1) {
          const pt = devPts[i];
          const x = controller.timeToCoordinate(pt.timeSec);
          if (x === null || !Number.isFinite(x)) continue;
          const yPoc = controller.priceToCoordinate(pt.pocPrice);
          const yVah = controller.priceToCoordinate(pt.vahPrice);
          const yVal = controller.priceToCoordinate(pt.valPrice);
          if (yPoc !== null && Number.isFinite(yPoc)) {
            pocScreen.push({ x, y: yPoc, sessionIndex: pt.sessionIndex });
          }
          if (yVah !== null && Number.isFinite(yVah) && yVal !== null && Number.isFinite(yVal)) {
            vaPairs.push({ x, yVah, yVal, sessionIndex: pt.sessionIndex });
          }
        }

        // Translucent Developing VA Channel Fill per session using strictly paired { x, yVah, yVal }
        if (settings.dynamicLevelsShowVa && settings.dynamicLevelsShowFill && vaPairs.length >= 2) {
          ctx.save();
          ctx.fillStyle = hexToRgba(settings.dynamicLevelsVahColor || '#38BDF8', isLight ? 0.08 : 0.06);
          let segStart = 0;
          for (let i = 1; i <= vaPairs.length; i += 1) {
            const boundary =
              i === vaPairs.length || vaPairs[i].sessionIndex !== vaPairs[segStart].sessionIndex;
            if (boundary) {
              if (i - segStart >= 2) {
                ctx.beginPath();
                ctx.moveTo(vaPairs[segStart].x, vaPairs[segStart].yVah);
                for (let k = segStart + 1; k < i; k += 1) {
                  ctx.lineTo(vaPairs[k].x, vaPairs[k - 1].yVah);
                  ctx.lineTo(vaPairs[k].x, vaPairs[k].yVah);
                }
                for (let k = i - 1; k >= segStart; k -= 1) {
                  ctx.lineTo(vaPairs[k].x, vaPairs[k].yVal);
                  if (k > segStart) {
                    ctx.lineTo(vaPairs[k].x, vaPairs[k - 1].yVal);
                  }
                }
                ctx.closePath();
                ctx.fill();
              }
              segStart = i;
            }
          }
          ctx.restore();
        }

        if (settings.dynamicLevelsShowVa && vaPairs.length >= 2) {
          drawStepSeries(
            ctx,
            vaPairs.map((p) => ({ x: p.x, y: p.yVah, sessionIndex: p.sessionIndex })),
            settings.dynamicLevelsVahColor || '#38BDF8',
            1.25,
            [4, 3],
            0.85,
          );
          drawStepSeries(
            ctx,
            vaPairs.map((p) => ({ x: p.x, y: p.yVal, sessionIndex: p.sessionIndex })),
            settings.dynamicLevelsValColor || '#F97316',
            1.25,
            [4, 3],
            0.85,
          );
        }
        if (settings.dynamicLevelsShowPoc && pocScreen.length >= 2) {
          drawStepSeries(ctx, pocScreen, settings.dynamicLevelsPocColor || '#FACC15', 1.75, [], 0.92);
        }

        // Right-edge compact dynamic level pills on the latest visible point
        const drawPill = (label: string, x: number | undefined, y: number | undefined, color: string) => {
          if (x === undefined || y === undefined || y < 10 || y > h - 10) return;
          const clampedX = Math.min(w - 38, Math.max(4, x + 6));
          ctx.save();
          ctx.font = '700 9px ui-monospace, "JetBrains Mono", Consolas, monospace';
          const tw = ctx.measureText(label).width;
          ctx.fillStyle = isLight ? 'rgba(255,255,255,0.9)' : 'rgba(11,15,24,0.88)';
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.beginPath();
          drawRoundedRect(ctx, clampedX, y - 7, tw + 8, 14, 3);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.textBaseline = 'middle';
          ctx.fillText(label, clampedX + 4, y + 0.5);
          ctx.restore();
        };

        if (settings.dynamicLevelsShowPoc && pocScreen.length > 0) {
          const lastP = pocScreen[pocScreen.length - 1];
          drawPill('dPOC', lastP.x, lastP.y, settings.dynamicLevelsPocColor || '#FACC15');
        }
        if (settings.dynamicLevelsShowVa && vaPairs.length > 0) {
          const lastVa = vaPairs[vaPairs.length - 1];
          drawPill('dVAH', lastVa.x, lastVa.yVah, settings.dynamicLevelsVahColor || '#38BDF8');
          drawPill('dVAL', lastVa.x, lastVa.yVal, settings.dynamicLevelsValColor || '#F97316');
        }
      }
    }

    const fpMap = footprintCandlesMapRef?.current ?? null;
    const fpSize = fpMap?.size ?? 0;
    const lastFp = fpMap && lastCandle ? fpMap.get(lastCandle.openTimeMs) : undefined;
    const fpVersionKey = `${fpSize}:${footprintVersion}:${lastFp?.updatedAtMs ?? 0}`;

    // Bounded candle slice around visible range (±80 bars, max 800 bars) so live ticks never scan 20k candles
    const sliceFrom = Math.max(0, visFrom - 80);
    const sliceTo = Math.min(candles.length - 1, visTo + 80);
    const boundedFrom = sliceTo - sliceFrom + 1 > 800 ? Math.max(sliceFrom, sliceTo - 799) : sliceFrom;
    const boundedCandles =
      settings.clusterSearchEnabled || settings.absorptionMarkersEnabled
        ? candles.slice(boundedFrom, sliceTo + 1)
        : [];
    const boundedKey = `${boundedFrom}:${sliceTo}`;

    // =========================================================================
    // LAYER 2: Standalone ATAS Cluster Search Markers
    // =========================================================================
    if (settings.clusterSearchEnabled && !settings.clusterSearchHidden && boundedCandles.length > 0) {
      const csKey = `${baseDataKey}:${boundedKey}:${fpVersionKey}:${settings.clusterSearchMetric}:${settings.clusterSearchLocation}:${settings.clusterSearchBarDirection}:${settings.clusterSearchMin}:${settings.clusterSearchMax}`;
      let csMarkers = clusterCacheRef.current.markers;
      if (clusterCacheRef.current.key !== csKey) {
        csMarkers = computeChartClusterSearchMarkers({
          candles: boundedCandles,
          footprintMap: fpMap,
          tickSize: instrument?.pipSize ?? 0.01,
          settings,
          maxMarkers: 220,
        });
        clusterCacheRef.current = { key: csKey, markers: csMarkers };
      }

      if (csMarkers.length > 0) {
        const shape = settings.clusterSearchShape ?? 'circle';
        const showLabels = settings.clusterSearchShowLabels !== false;
        ctx.save();
        ctx.font = '700 9px ui-monospace, "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (let i = 0; i < csMarkers.length; i += 1) {
          const m = csMarkers[i];
          const x = controller.timeToCoordinate(m.timeSec);
          const y = controller.priceToCoordinate(m.price);
          if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
          if (x < -24 || x > w + 24 || y < -24 || y > h + 24) continue;

          const baseColor =
            m.side === 'BUY'
              ? settings.clusterSearchBuyColor || '#10B981'
              : m.side === 'SELL'
                ? settings.clusterSearchSellColor || '#F43F5E'
                : settings.clusterSearchColor || '#38BDF8';
          const radius = 5 + m.intensity * 10;

          ctx.fillStyle = hexToRgba(baseColor, 0.24 + m.intensity * 0.16);
          ctx.strokeStyle = baseColor;
          ctx.lineWidth = 1.6;

          ctx.beginPath();
          if (shape === 'square') {
            ctx.rect(x - radius, y - radius, radius * 2, radius * 2);
          } else if (shape === 'box') {
            drawRoundedRect(
              ctx,
              x - radius * 1.35,
              y - Math.max(5, radius * 0.65),
              radius * 2.7,
              Math.max(10, radius * 1.3),
              3,
            );
          } else if (shape === 'diamond') {
            ctx.moveTo(x, y - radius * 1.15);
            ctx.lineTo(x + radius * 1.15, y);
            ctx.lineTo(x, y + radius * 1.15);
            ctx.lineTo(x - radius * 1.15, y);
            ctx.closePath();
          } else {
            ctx.arc(x, y, radius, 0, Math.PI * 2);
          }
          ctx.fill();
          ctx.stroke();

          if (showLabels && radius >= 8.5) {
            ctx.fillStyle = isLight ? '#0F172A' : '#F8FAFC';
            ctx.fillText(formatCompactOrderflowQty(m.value), x, y + 0.5);
          }
        }
        ctx.restore();
      }
    }

    // =========================================================================
    // LAYER 3: Passive Limit Absorption Markers (Chart-wide)
    // =========================================================================
    if (settings.absorptionMarkersEnabled && !settings.absorptionMarkersHidden && boundedCandles.length >= 3) {
      const absKey = `${baseDataKey}:${boundedKey}:${fpVersionKey}:${settings.absorptionMinRatio}`;
      let absMarkers = absCacheRef.current.markers;
      if (absCacheRef.current.key !== absKey) {
        absMarkers = computeChartAbsorptionMarkers({
          candles: boundedCandles,
          footprintMap: fpMap,
          settings,
          maxMarkers: 120,
        });
        absCacheRef.current = { key: absKey, markers: absMarkers };
      }

      if (absMarkers.length > 0) {
        ctx.save();
        ctx.font = '700 8.5px ui-monospace, "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (let i = 0; i < absMarkers.length; i += 1) {
          const a = absMarkers[i];
          const x = controller.timeToCoordinate(a.timeSec);
          const y = controller.priceToCoordinate(a.price);
          if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
          if (x < -24 || x > w + 24 || y < -20 || y > h + 20) continue;

          const color =
            a.kind === 'SUPPORT'
              ? settings.absorptionSupportColor || '#22D3EE'
              : settings.absorptionResistanceColor || '#F59E0B';
          const slot = a.kind === 'SUPPORT' ? takeBotSlot(a.timeSec) : takeTopSlot(a.timeSec);
          const yOff = a.kind === 'SUPPORT' ? 12 + slot * 15 : -(12 + slot * 15);

          ctx.strokeStyle = color;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x - 7, y);
          ctx.lineTo(x + 7, y);
          ctx.stroke();

          ctx.fillStyle = isLight ? 'rgba(255,255,255,0.92)' : 'rgba(11,15,24,0.9)';
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          drawRoundedRect(ctx, x - 14, y + yOff - 6.5, 28, 13, 3);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = color;
          ctx.fillText('ABS', x, y + yOff + 0.5);
        }
        ctx.restore();
      }
    }

    // =========================================================================
    // LAYER 5: ATAS On-Chart Delta Divergence Markers (DIV ↑ / DIV ↓)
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

  const isDarkTheme = appTheme !== 'light';
  const modePillStyle = (accentColor: string, bgTint: string): React.CSSProperties => ({
    background: bgTint,
    border: `1px solid ${accentColor}`,
    color: accentColor,
    borderRadius: 4,
    padding: '1px 5px',
    fontSize: 10,
    fontWeight: 600,
    lineHeight: '14px',
    cursor: 'pointer',
    marginLeft: 2,
  });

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
          {settings.dynamicLevelsEnabled && (
            <div
              className={`chart-indicator-status-row${settings.dynamicLevelsHidden ? ' hidden' : ''}`}
              data-testid="indicator-status-dynamic-levels"
              style={{ pointerEvents: 'auto' }}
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
                  backgroundColor: settings.dynamicLevelsPocColor || '#FACC15',
                  flexShrink: 0,
                  opacity: settings.dynamicLevelsHidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: settings.dynamicLevelsHidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                  textDecoration: settings.dynamicLevelsHidden ? 'line-through' : 'none',
                }}
              >
                Dynamic Levels (dPOC / VA)
              </span>
              {!settings.dynamicLevelsHidden && (
                <button
                  type="button"
                  data-testid="dynamic-levels-mode-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSettings?.({
                      dynamicLevelsResetMode:
                        settings.dynamicLevelsResetMode === 'daily' ? 'visible' : 'daily',
                    });
                  }}
                  style={modePillStyle(
                    isDarkTheme ? '#FACC15' : '#B45309',
                    isDarkTheme ? 'rgba(250, 204, 21, 0.14)' : 'rgba(245, 158, 11, 0.14)',
                  )}
                  title="Toggle Dynamic Levels reset mode (Daily Session vs Visible Range)"
                >
                  {settings.dynamicLevelsResetMode === 'daily' ? '1D' : 'Vis'}
                </button>
              )}
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="dynamic-levels-hide-btn"
                  title={settings.dynamicLevelsHidden ? 'Show Dynamic Levels' : 'Hide Dynamic Levels'}
                  aria-label={settings.dynamicLevelsHidden ? 'Show Dynamic Levels' : 'Hide Dynamic Levels'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSettings?.({ dynamicLevelsHidden: !settings.dynamicLevelsHidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {settings.dynamicLevelsHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                {onOpenSettings && (
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="orderflow-markers-hud-settings-btn"
                    title="Dynamic Levels & Orderflow Settings"
                    aria-label="Dynamic Levels Settings"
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
                  data-testid="dynamic-levels-remove-btn"
                  title="Remove Dynamic Levels"
                  aria-label="Remove Dynamic Levels"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSettings?.({ dynamicLevelsEnabled: false, dynamicLevelsHidden: false });
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}

          {settings.clusterSearchEnabled && (
            <div
              className={`chart-indicator-status-row${settings.clusterSearchHidden ? ' hidden' : ''}`}
              data-testid="indicator-status-cluster-search"
              style={{ pointerEvents: 'auto' }}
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
                  backgroundColor: settings.clusterSearchColor || '#38BDF8',
                  flexShrink: 0,
                  opacity: settings.clusterSearchHidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: settings.clusterSearchHidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                  textDecoration: settings.clusterSearchHidden ? 'line-through' : 'none',
                }}
              >
                ATAS Cluster Search
              </span>
              {!settings.clusterSearchHidden && (
                <button
                  type="button"
                  data-testid="cluster-search-shape-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    const idx = SHAPE_CYCLE.indexOf(settings.clusterSearchShape ?? 'circle');
                    const nextShape = SHAPE_CYCLE[(idx + 1) % SHAPE_CYCLE.length];
                    onUpdateSettings?.({ clusterSearchShape: nextShape });
                  }}
                  style={{
                    ...modePillStyle(
                      isDarkTheme ? '#38BDF8' : '#0284C7',
                      isDarkTheme ? 'rgba(56, 189, 248, 0.14)' : 'rgba(2, 132, 199, 0.12)',
                    ),
                    textTransform: 'uppercase',
                  }}
                  title="Cycle Cluster Search marker shape"
                >
                  {settings.clusterSearchShape}
                </button>
              )}
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="cluster-search-hide-btn"
                  title={settings.clusterSearchHidden ? 'Show ATAS Cluster Search' : 'Hide ATAS Cluster Search'}
                  aria-label={settings.clusterSearchHidden ? 'Show ATAS Cluster Search' : 'Hide ATAS Cluster Search'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSettings?.({ clusterSearchHidden: !settings.clusterSearchHidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {settings.clusterSearchHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                {onOpenSettings && (
                  <button
                    type="button"
                    className="ind-action-btn"
                    title="Cluster Search Settings"
                    aria-label="Cluster Search Settings"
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
                  data-testid="cluster-search-remove-btn"
                  title="Remove ATAS Cluster Search"
                  aria-label="Remove ATAS Cluster Search"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSettings?.({ clusterSearchEnabled: false, clusterSearchHidden: false });
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}

          {settings.absorptionMarkersEnabled && (
            <div
              className={`chart-indicator-status-row${settings.absorptionMarkersHidden ? ' hidden' : ''}`}
              data-testid="indicator-status-absorption-iceberg"
              style={{ pointerEvents: 'auto' }}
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
                  backgroundColor: settings.icebergBuyColor || '#34D399',
                  flexShrink: 0,
                  opacity: settings.absorptionMarkersHidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: settings.absorptionMarkersHidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                  textDecoration: settings.absorptionMarkersHidden ? 'line-through' : 'none',
                }}
              >
                Passive Absorption (ABS)
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="absorption-hide-btn"
                  title={settings.absorptionMarkersHidden ? 'Show Passive Absorption' : 'Hide Passive Absorption'}
                  aria-label={settings.absorptionMarkersHidden ? 'Show Passive Absorption' : 'Hide Passive Absorption'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSettings?.({ absorptionMarkersHidden: !settings.absorptionMarkersHidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {settings.absorptionMarkersHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                {onOpenSettings && (
                  <button
                    type="button"
                    className="ind-action-btn"
                    title="Passive Absorption Settings"
                    aria-label="Passive Absorption Settings"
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
                  data-testid="absorption-iceberg-remove-btn"
                  title="Remove Passive Absorption Markers"
                  aria-label="Remove Passive Absorption Markers"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSettings?.({
                      absorptionMarkersEnabled: false,
                      absorptionMarkersHidden: false,
                      icebergMarkersEnabled: false,
                    });
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}

          {settings.divergenceMarkersEnabled && (
            <div
              className={`chart-indicator-status-row${settings.divergenceMarkersHidden ? ' hidden' : ''}`}
              data-testid="indicator-status-sweep-divergence"
              style={{ pointerEvents: 'auto' }}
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
                  textDecoration: settings.divergenceMarkersHidden ? 'line-through' : 'none',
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
                  <X size={12} />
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
