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
import {
  computeAtasOrderflowTrio,
  type AtasOrderflowTrioResult,
} from '../../chart-engine/atas-orderflow-trio';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
import { useAppStore } from '../../store/useAppStore';

function hexToRgba(hex: string, alpha: number): string {
  const clean = String(hex || '').replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.slice(0, 6);
  if (full.length !== 6) return `rgba(59, 130, 246, ${alpha})`;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(59, 130, 246, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface OrderflowMarkersCanvasHandle {
  requestDraw: () => void;
  hitTestPoint: (plotX: number, plotY: number) => boolean;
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
  const isHvnSelected = selectedIndicatorId === '__overlay:hvn_profile';
  const isImbalanceSelected = selectedIndicatorId === '__overlay:imbalance_levels';
  const isHeavyAbsSelected = selectedIndicatorId === '__overlay:heavy_absorption';

  // Computation caches so pan/zoom & live ticks stay fast with zero O(20k) recompute
  const divCacheRef = useRef<{ key: string; markers: ChartDeltaDivergenceMarker[] }>({ key: '', markers: [] });
  const atasTrioCacheRef = useRef<{ key: string; result: AtasOrderflowTrioResult }>({
    key: '',
    result: { hvnZones: [], imbalanceLevels: [], absorptionCircles: [] },
  });
  const hitBoxesRef = useRef<
    Array<
      | { kind: 'rect'; x1: number; y1: number; x2: number; y2: number }
      | { kind: 'circle'; cx: number; cy: number; r: number }
    >
  >([]);

  const anyAtasTrioActive = Boolean(
    settings.hvnProfileEnabled || settings.imbalanceLevelsEnabled || settings.heavyAbsorptionEnabled,
  );
  const anyAtasTrioVisible = Boolean(
    (settings.hvnProfileEnabled && !settings.hvnProfileHidden) ||
      (settings.imbalanceLevelsEnabled && !settings.imbalanceLevelsHidden) ||
      (settings.heavyAbsorptionEnabled && !settings.heavyAbsorptionHidden),
  );
  const anyVisible = Boolean(
    (settings.divergenceMarkersEnabled && !settings.divergenceMarkersHidden) || anyAtasTrioVisible,
  );
  const anyActive = Boolean(settings.divergenceMarkersEnabled || anyAtasTrioActive);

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

    const nextHitBoxes: Array<
      | { kind: 'rect'; x1: number; y1: number; x2: number; y2: number }
      | { kind: 'circle'; cx: number; cy: number; r: number }
    > = [];

    if (!anyVisible || candles.length === 0) {
      hitBoxesRef.current = [];
      return;
    }

    const isLight = appTheme === 'light';
    const maxIdx = candles.length - 1;
    const firstCandle = candles[0];
    const lastCandle = candles[maxIdx];
    const visRange = controller.getSourceCandleVisibleRange?.() ?? null;
    if (visRange && (Math.floor(visRange.from) > maxIdx + 2 || Math.ceil(visRange.to) < -2)) {
      hitBoxesRef.current = [];
      return;
    }
    const visFrom = visRange
      ? Math.max(0, Math.min(maxIdx, Math.floor(visRange.from) - 2))
      : 0;
    const visTo = visRange
      ? Math.max(0, Math.min(maxIdx, Math.ceil(visRange.to) + 2))
      : maxIdx;
    if (visFrom > visTo) {
      hitBoxesRef.current = [];
      return;
    }

    const replayFpCutoffMs = isReplayActive
      ? lastCandle.isComplete === false
        ? lastCandle.openTimeMs - 1
        : (replayMaxTimestampMs ?? lastCandle.openTimeMs)
      : null;
    const replayKey = isReplayActive ? `${replayMaxTimestampMs ?? 'r'}:${replayFpCutoffMs}` : 'live';
    const baseDataKey = `${instrument?.id ?? ''}:${candles.length}:${firstCandle.openTimeMs}:${lastCandle.openTimeMs}:${lastCandle.high}:${lastCandle.low}:${lastCandle.close}:${lastCandle.volume}:${lastCandle.isComplete ? 1 : 0}:${replayKey}`;
    const minVisSec = Math.floor(candles[visFrom].openTimeMs / 1000);
    const maxVisSec = Math.floor(candles[visTo].openTimeMs / 1000);

    // Clip all drawing cleanly to the chart plot area
    ctx.save();
    if (typeof ctx.clip === 'function') {
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.clip();
    }

    // Per-candle badge stacking maps so Absorption circles & DIV badges NEVER collide on the same bar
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

    const rawFpMap = footprintCandlesMapRef?.current ?? null;
    const fpSize = rawFpMap?.size ?? 0;
    const lastFp = rawFpMap && lastCandle ? rawFpMap.get(lastCandle.openTimeMs) : undefined;
    const fpVersionKey = `${fpSize}:${footprintVersion}:${lastFp?.updatedAtMs ?? 0}:${replayFpCutoffMs ?? 'live'}`;
    let cachedFilteredFpMap: ReadonlyMap<number, FootprintCandle> | null | undefined;
    const getReplaySafeFpMap = (): ReadonlyMap<number, FootprintCandle> | null => {
      if (cachedFilteredFpMap !== undefined) return cachedFilteredFpMap;
      if (!rawFpMap || replayFpCutoffMs === null) {
        cachedFilteredFpMap = rawFpMap;
        return cachedFilteredFpMap;
      }
      const filtered = new Map<number, FootprintCandle>();
      rawFpMap.forEach((fp, k) => {
        if (fp && fp.candleOpenMs <= replayFpCutoffMs) filtered.set(k, fp);
      });
      cachedFilteredFpMap = filtered;
      return cachedFilteredFpMap;
    };

    // =========================================================================
    // ATAS Orderflow Trio: 1. HVN Profile · 2. Imbalance Levels · 3. Heavy Absorption
    // =========================================================================
    if (anyAtasTrioVisible && candles.length >= 5) {
      // Quantize sliding window to 200-bar chunks so panning hits cache ~99% of frames without flickering
      const isNearRightEdge = visTo >= candles.length - 60;
      const winEnd = isNearRightEdge
        ? candles.length
        : Math.min(candles.length, Math.ceil((visTo + 40) / 200) * 200);
      const winStart = isNearRightEdge
        ? Math.max(0, candles.length - 600)
        : Math.max(0, Math.floor(Math.min(visFrom - 250, winEnd - 600) / 200) * 200);
      const atasKey = `${baseDataKey}:atas:${winStart}:${winEnd}:${fpVersionKey}:${settings.hvnProfileEnabled}:${settings.hvnProfileHidden}:${settings.hvnMinRatio}:${settings.hvnExtendUntilMitigated}:${settings.hvnMaxZones}:${settings.imbalanceLevelsEnabled}:${settings.imbalanceLevelsHidden}:${settings.imbalanceMinRatio}:${settings.imbalanceMinStack}:${settings.imbalanceExtendUntilMitigated}:${settings.imbalanceMaxLevels}:${settings.heavyAbsorptionEnabled}:${settings.heavyAbsorptionHidden}:${settings.heavyAbsorptionMinRatio}`;
      let trio = atasTrioCacheRef.current.result;
      if (atasTrioCacheRef.current.key !== atasKey) {
        const windowCandles = winStart > 0 || winEnd < candles.length ? candles.slice(winStart, winEnd) : candles;
        trio = computeAtasOrderflowTrio({
          candles: windowCandles,
          footprintMap: getReplaySafeFpMap(),
          maxFootprintOpenMs: replayFpCutoffMs,
          settings: {
            ...settings,
            hvnProfileEnabled: settings.hvnProfileEnabled && !settings.hvnProfileHidden,
            imbalanceLevelsEnabled: settings.imbalanceLevelsEnabled && !settings.imbalanceLevelsHidden,
            heavyAbsorptionEnabled: settings.heavyAbsorptionEnabled && !settings.heavyAbsorptionHidden,
          },
        });
        atasTrioCacheRef.current = { key: atasKey, result: trio };
      }

      const visSpanSec = Math.max(1, maxVisSec - minVisSec);
      const visStartCoord = controller.timeToCoordinate(minVisSec);
      const visEndCoord = controller.timeToCoordinate(maxVisSec);
      const resolveTimeX = (sec: number): number | null => {
        const direct = controller.timeToCoordinate(sec);
        if (direct !== null && Number.isFinite(direct)) return direct;
        if (sec <= minVisSec) return 0;
        if (sec >= maxVisSec) return w;
        if (visStartCoord !== null && visEndCoord !== null) {
          const frac = (sec - minVisSec) / visSpanSec;
          return visStartCoord + frac * (visEndCoord - visStartCoord);
        }
        return null;
      };

      // 1. HVN Profile — Horizontal High Volume Node Zone Bars with Clipped Opposing-Side Vol | % Split
      if (settings.hvnProfileEnabled && !settings.hvnProfileHidden && trio.hvnZones.length > 0) {
        ctx.save();
        ctx.font = '700 9.5px ui-monospace, "JetBrains Mono", Consolas, monospace';
        ctx.textBaseline = 'middle';
        const buyFillAct = hexToRgba(settings.hvnBuyColor, isLight ? 0.24 : 0.34);
        const buyFillMit = hexToRgba(settings.hvnBuyColor, isLight ? 0.13 : 0.18);
        const sellFillAct = hexToRgba(settings.hvnSellColor, isLight ? 0.24 : 0.34);
        const sellFillMit = hexToRgba(settings.hvnSellColor, isLight ? 0.13 : 0.18);
        const buySplitAct = hexToRgba(settings.hvnSellColor, isLight ? 0.22 : 0.30);
        const buySplitMit = hexToRgba(settings.hvnSellColor, 0.14);
        const sellSplitAct = hexToRgba(settings.hvnBuyColor, isLight ? 0.22 : 0.30);
        const sellSplitMit = hexToRgba(settings.hvnBuyColor, 0.14);
        const buyStrokeAct = hexToRgba(settings.hvnBuyColor, 0.72);
        const buyStrokeMit = hexToRgba(settings.hvnBuyColor, 0.35);
        const sellStrokeAct = hexToRgba(settings.hvnSellColor, 0.72);
        const sellStrokeMit = hexToRgba(settings.hvnSellColor, 0.35);
        const labelColor = isLight ? '#0F172A' : '#F8FAFC';

        for (let i = 0; i < trio.hvnZones.length; i += 1) {
          const z = trio.hvnZones[i];
          if (z.endTimeSec !== null && z.endTimeSec < minVisSec) continue;
          if (z.startTimeSec > maxVisSec) continue;

          const rawStartX = resolveTimeX(z.startTimeSec);
          const rawEndX = z.endTimeSec !== null ? resolveTimeX(z.endTimeSec) : w;
          if (rawStartX === null || rawEndX === null) continue;
          // Cull fully off-screen zones BEFORE clamping (prevents phantom left-edge stubs!)
          if (rawEndX <= 0 || rawStartX >= w) continue;

          const x1 = Math.max(0, rawStartX);
          const x2 = Math.min(w, z.mitigated ? Math.max(x1 + 2, rawEndX) : Math.max(x1 + 14, rawEndX));
          if (x2 <= x1) continue;

          const yTopRaw = controller.priceToCoordinate(z.priceHigh);
          const yBotRaw = controller.priceToCoordinate(z.priceLow);
          const yMidRaw = controller.priceToCoordinate(z.centerPrice);
          if (yMidRaw === null) continue;

          const rawH =
            yTopRaw !== null && yBotRaw !== null ? Math.abs(yBotRaw - yTopRaw) : 14;
          const barH = Math.max(12, Math.min(22, rawH));
          const yTop = yMidRaw - barH * 0.5;
          if (yTop + barH < -10 || yTop > h + 10) continue;

          const barW = x2 - x1;
          nextHitBoxes.push({ kind: 'rect', x1, y1: yTop - 3, x2, y2: yTop + barH + 3 });
          const isBuy = z.dominantSide === 'BUY';
          const domFrac = Math.max(0.5, Math.min(1, z.dominantPct / 100));
          const splitStartX = x1 + barW * domFrac;

          // Clip inside rounded rect so opposing split segment never double-blends or bleeds past rounded corners
          ctx.save();
          ctx.beginPath();
          drawRoundedRect(ctx, x1, yTop, barW, barH, 2.5);
          if (typeof ctx.clip === 'function') {
            ctx.clip();
            const showSplit = barW > 42 && z.dominantPct < 99;
            ctx.fillStyle = isBuy ? (z.mitigated ? buyFillMit : buyFillAct) : (z.mitigated ? sellFillMit : sellFillAct);
            ctx.fillRect(x1, yTop, showSplit ? Math.max(1, splitStartX - x1) : barW, barH);
            if (showSplit) {
              ctx.fillStyle = isBuy ? (z.mitigated ? buySplitMit : buySplitAct) : (z.mitigated ? sellSplitMit : sellSplitAct);
              ctx.fillRect(splitStartX, yTop, Math.max(1, x2 - splitStartX), barH);
            }
          } else {
            ctx.fillStyle = isBuy ? (z.mitigated ? buyFillMit : buyFillAct) : (z.mitigated ? sellFillMit : sellFillAct);
            ctx.fill();
          }
          ctx.restore();

          ctx.strokeStyle = isBuy ? (z.mitigated ? buyStrokeMit : buyStrokeAct) : (z.mitigated ? sellStrokeMit : sellStrokeAct);
          ctx.lineWidth = z.mitigated ? 0.8 : 1.1;
          ctx.beginPath();
          drawRoundedRect(ctx, x1, yTop, barW, barH, 2.5);
          ctx.stroke();

          // Volume | Dominant % inline label right-aligned inside zone
          const labelW = ctx.measureText(z.label).width;
          if (barW >= labelW + 10) {
            ctx.textAlign = 'right';
            ctx.fillStyle = labelColor;
            ctx.fillText(z.label, x2 - 6, yMidRaw + 0.5);
          }
        }
        ctx.restore();
      }

      // 2. Imbalance Levels — Unmitigated Stacked Imbalance Rays (e.g. 5x | 29, 8x | 27)
      if (settings.imbalanceLevelsEnabled && !settings.imbalanceLevelsHidden && trio.imbalanceLevels.length > 0) {
        ctx.save();
        ctx.font = '700 8.5px ui-monospace, "JetBrains Mono", Consolas, monospace';
        ctx.textBaseline = 'middle';
        const imbBuyRibAct = hexToRgba(settings.imbalanceBuyColor, 0.24);
        const imbBuyRibMit = hexToRgba(settings.imbalanceBuyColor, 0.11);
        const imbSellRibAct = hexToRgba(settings.imbalanceSellColor, 0.24);
        const imbSellRibMit = hexToRgba(settings.imbalanceSellColor, 0.11);
        const imbBuyLineAct = hexToRgba(settings.imbalanceBuyColor, 0.92);
        const imbBuyLineMit = hexToRgba(settings.imbalanceBuyColor, 0.50);
        const imbSellLineAct = hexToRgba(settings.imbalanceSellColor, 0.92);
        const imbSellLineMit = hexToRgba(settings.imbalanceSellColor, 0.50);
        const imbBuyPillStrokeAct = hexToRgba(settings.imbalanceBuyColor, 0.80);
        const imbBuyPillStrokeMit = hexToRgba(settings.imbalanceBuyColor, 0.42);
        const imbSellPillStrokeAct = hexToRgba(settings.imbalanceSellColor, 0.80);
        const imbSellPillStrokeMit = hexToRgba(settings.imbalanceSellColor, 0.42);
        const pillBg = isLight ? 'rgba(255,255,255,0.95)' : 'rgba(10,14,22,0.88)';
        const lightBuyText = '#047857';
        const lightSellText = '#B91C1C';
        const placedTags: Array<{ x: number; w: number; y: number }> = [];

        for (let i = 0; i < trio.imbalanceLevels.length; i += 1) {
          const lv = trio.imbalanceLevels[i];
          if (lv.endTimeSec !== null && lv.endTimeSec < minVisSec) continue;
          if (lv.startTimeSec > maxVisSec) continue;

          const rawStartX = resolveTimeX(lv.startTimeSec);
          const rawEndX = lv.endTimeSec !== null ? resolveTimeX(lv.endTimeSec) : w;
          if (rawStartX === null || rawEndX === null) continue;
          if (rawEndX <= 0 || rawStartX >= w) continue;

          const x1 = Math.max(0, rawStartX);
          const x2 = Math.min(w, lv.mitigated ? Math.max(x1 + 2, rawEndX) : Math.max(x1 + 12, rawEndX));
          if (x2 <= x1) continue;

          const y = controller.priceToCoordinate(lv.price);
          if (y === null || y < -14 || y > h + 14) continue;

          const isBuy = lv.side === 'BUY';
          const ribbonH = lv.mitigated ? 3 : 5;
          nextHitBoxes.push({ kind: 'rect', x1, y1: y - 7, x2, y2: y + 7 });

          // Subtle translucent ribbon + crisp glowing ray core
          ctx.fillStyle = isBuy ? (lv.mitigated ? imbBuyRibMit : imbBuyRibAct) : (lv.mitigated ? imbSellRibMit : imbSellRibAct);
          ctx.fillRect(x1, y - ribbonH * 0.5, x2 - x1, ribbonH);

          ctx.strokeStyle = isBuy ? (lv.mitigated ? imbBuyLineMit : imbBuyLineAct) : (lv.mitigated ? imbSellLineMit : imbSellLineAct);
          ctx.lineWidth = lv.mitigated ? 1 : 1.5;
          ctx.beginPath();
          ctx.moveTo(x1, y);
          ctx.lineTo(x2, y);
          ctx.stroke();

          // Compact ATAS stack tag (e.g. "5x | 29") anchored cleanly without overlapping nearby pills
          const tagText = lv.label;
          const tw = ctx.measureText(tagText).width;
          const bw = tw + 8;
          if (x1 > w - bw - 4 && x2 - x1 < bw) continue;
          const tagX = Math.max(2, Math.min(w - bw - 4, x1 + Math.min(18, Math.max(0, (x2 - x1 - bw) * 0.25))));
          let tagY = isBuy ? Math.min(h - 9, y + 9) : Math.max(9, y - 9);
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const overlaps = placedTags.some(
              (pt) => Math.abs(pt.y - tagY) < 13 && tagX < pt.x + pt.w + 3 && tagX + bw + 3 > pt.x,
            );
            if (!overlaps) break;
            tagY = isBuy ? Math.min(h - 9, tagY + 14) : Math.max(9, tagY - 14);
          }
          placedTags.push({ x: tagX, w: bw, y: tagY });

          ctx.fillStyle = pillBg;
          ctx.strokeStyle = isBuy
            ? (lv.mitigated ? imbBuyPillStrokeMit : imbBuyPillStrokeAct)
            : (lv.mitigated ? imbSellPillStrokeMit : imbSellPillStrokeAct);
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          drawRoundedRect(ctx, tagX, tagY - 6.5, bw, 13, 3);
          ctx.fill();
          ctx.stroke();

          ctx.textAlign = 'center';
          ctx.fillStyle = isLight
            ? (isBuy ? lightBuyText : lightSellText)
            : (isBuy ? settings.imbalanceBuyColor : settings.imbalanceSellColor);
          ctx.fillText(tagText, tagX + bw * 0.5, tagY + 0.5);
        }
        ctx.restore();
      }

      // 3. Heavy Absorption — Glowing Wick-Anchored Absorption Circles (Red @ Lows / Green @ Highs)
      if (settings.heavyAbsorptionEnabled && !settings.heavyAbsorptionHidden && trio.absorptionCircles.length > 0) {
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const buyHaloConf = hexToRgba(settings.heavyAbsorptionBuyColor, 0.22);
        const buyHaloBase = hexToRgba(settings.heavyAbsorptionBuyColor, 0.14);
        const sellHaloConf = hexToRgba(settings.heavyAbsorptionSellColor, 0.22);
        const sellHaloBase = hexToRgba(settings.heavyAbsorptionSellColor, 0.14);
        const buyRing = hexToRgba(settings.heavyAbsorptionBuyColor, 0.55);
        const sellRing = hexToRgba(settings.heavyAbsorptionSellColor, 0.55);
        const buyFill = hexToRgba(settings.heavyAbsorptionBuyColor, isLight ? 0.82 : 0.48);
        const sellFill = hexToRgba(settings.heavyAbsorptionSellColor, isLight ? 0.82 : 0.48);
        const buyStroke = hexToRgba(settings.heavyAbsorptionBuyColor, 0.96);
        const sellStroke = hexToRgba(settings.heavyAbsorptionSellColor, 0.96);

        for (let i = 0; i < trio.absorptionCircles.length; i += 1) {
          const ab = trio.absorptionCircles[i];
          if (ab.timeSec < minVisSec || ab.timeSec > maxVisSec) continue;
          const x = controller.timeToCoordinate(ab.timeSec);
          const y = controller.priceToCoordinate(ab.price);
          if (x === null || y === null || x < -28 || x > w + 28 || y < -28 || y > h + 28) continue;

          const isBuyAbs = ab.side === 'BUY_ABSORPTION';
          // Reserve vertical badge slot so DIV ↑/↓ badges never paint over Heavy Absorption circles!
          if (isBuyAbs) takeBotSlot(ab.timeSec);
          else takeTopSlot(ab.timeSec);

          const baseRadius = Math.round(10.5 + ab.intensity * 7.5);
          ctx.font = `800 ${baseRadius >= 15 ? 9.5 : 8.5}px ui-monospace, "JetBrains Mono", Consolas, monospace`;
          const textW = ctx.measureText(ab.label).width;
          const radius = Math.min(24, Math.max(baseRadius, Math.ceil(textW * 0.5 + 4)));
          nextHitBoxes.push({ kind: 'circle', cx: x, cy: y, r: radius + 5 });

          // Outer glow halo (stronger double ring when confluent with an active HVN or Imbalance zone!)
          ctx.fillStyle = isBuyAbs ? (ab.onZoneConfluence ? buyHaloConf : buyHaloBase) : (ab.onZoneConfluence ? sellHaloConf : sellHaloBase);
          ctx.beginPath();
          ctx.arc(x, y, radius + (ab.onZoneConfluence ? 6.5 : 4), 0, Math.PI * 2);
          ctx.fill();

          if (ab.onZoneConfluence) {
            ctx.strokeStyle = isBuyAbs ? buyRing : sellRing;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(x, y, radius + 4.5, 0, Math.PI * 2);
            ctx.stroke();
          }

          // Main absorption circle + crisp luminous outline
          ctx.fillStyle = isBuyAbs ? buyFill : sellFill;
          ctx.strokeStyle = isBuyAbs ? buyStroke : sellStroke;
          ctx.lineWidth = ab.onZoneConfluence ? 1.8 : 1.4;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          // Bold absorbed contract/volume count centered inside circle
          ctx.fillStyle = '#FFFFFF';
          ctx.fillText(ab.label, x, y + 0.5);
        }
        ctx.restore();
      }
    }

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
          footprintMap: getReplaySafeFpMap(),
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
          nextHitBoxes.push({
            kind: 'rect',
            x1: x - bw * 0.5 - 3,
            y1: pillY - 9,
            x2: x + bw * 0.5 + 3,
            y2: pillY + 9,
          });
        }
        ctx.restore();
      }
    }

    hitBoxesRef.current = nextHitBoxes;
    ctx.restore(); // End plot rect clip
  }, [
    anyAtasTrioVisible,
    anyVisible,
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

  const drawRef = useRef(draw);
  drawRef.current = draw;

  const requestDraw = useCallback(() => {
    if (rafRef.current !== null) return;
    const chartId = instrument?.id || 'default';
    const scheduledId = rendererFrameCapController.scheduleChartOverlay(chartId, 'orderflow-markers', () => {
      rafRef.current = null;
      drawRef.current();
    });
    if (scheduledId !== 0) {
      rafRef.current = scheduledId;
    }
  }, [instrument?.id]);

  const hitTestPoint = useCallback(
    (plotX: number, plotY: number): boolean => {
      if (!anyVisible) return false;
      const boxes = hitBoxesRef.current;
      for (let i = boxes.length - 1; i >= 0; i -= 1) {
        const b = boxes[i];
        if (b.kind === 'circle') {
          const dx = plotX - b.cx;
          const dy = plotY - b.cy;
          if (dx * dx + dy * dy <= b.r * b.r) return true;
        } else if (plotX >= b.x1 && plotX <= b.x2 && plotY >= b.y1 && plotY <= b.y2) {
          return true;
        }
      }
      return false;
    },
    [anyVisible],
  );

  useImperativeHandle(ref, () => ({ requestDraw, hitTestPoint }), [requestDraw, hitTestPoint]);

  useEffect(() => {
    requestDraw();
  }, [requestDraw, svgTick]);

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
          {settings.hvnProfileEnabled && (
            <div
              className={`chart-indicator-status-row${settings.hvnProfileHidden ? ' hidden' : ''}${isHvnSelected ? ' selected' : ''}`}
              data-testid="indicator-status-hvn-profile"
              aria-selected={isHvnSelected}
              title="Click to select (press Delete to remove), Double-click for settings"
              style={{ pointerEvents: 'auto' }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedIndicatorId('__overlay:hvn_profile');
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
                  backgroundColor: settings.hvnBuyColor || '#3B82F6',
                  flexShrink: 0,
                  opacity: settings.hvnProfileHidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: settings.hvnProfileHidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                }}
              >
                HVN Profile
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="hvn-profile-hide-btn"
                  title={settings.hvnProfileHidden ? 'Show HVN Profile' : 'Hide HVN Profile'}
                  aria-label={settings.hvnProfileHidden ? 'Show HVN Profile' : 'Hide HVN Profile'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSettings?.({ hvnProfileHidden: !settings.hvnProfileHidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {settings.hvnProfileHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                {onOpenSettings && (
                  <button
                    type="button"
                    className="ind-action-btn"
                    title="HVN Profile Settings"
                    aria-label="HVN Profile Settings"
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
                  data-testid="hvn-profile-remove-btn"
                  title="Remove HVN Profile"
                  aria-label="Remove HVN Profile"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isHvnSelected) setSelectedIndicatorId(null);
                    onUpdateSettings?.({ hvnProfileEnabled: false, hvnProfileHidden: false });
                  }}
                >
                  <SolidTrashIcon size={12} />
                </button>
              </div>
            </div>
          )}

          {settings.imbalanceLevelsEnabled && (
            <div
              className={`chart-indicator-status-row${settings.imbalanceLevelsHidden ? ' hidden' : ''}${isImbalanceSelected ? ' selected' : ''}`}
              data-testid="indicator-status-imbalance-levels"
              aria-selected={isImbalanceSelected}
              title="Click to select (press Delete to remove), Double-click for settings"
              style={{ pointerEvents: 'auto' }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedIndicatorId('__overlay:imbalance_levels');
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
                  backgroundColor: settings.imbalanceSellColor || '#EF4444',
                  flexShrink: 0,
                  opacity: settings.imbalanceLevelsHidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: settings.imbalanceLevelsHidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                }}
              >
                Imbalance Levels
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="imbalance-levels-hide-btn"
                  title={settings.imbalanceLevelsHidden ? 'Show Imbalance Levels' : 'Hide Imbalance Levels'}
                  aria-label={settings.imbalanceLevelsHidden ? 'Show Imbalance Levels' : 'Hide Imbalance Levels'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSettings?.({ imbalanceLevelsHidden: !settings.imbalanceLevelsHidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {settings.imbalanceLevelsHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                {onOpenSettings && (
                  <button
                    type="button"
                    className="ind-action-btn"
                    title="Imbalance Levels Settings"
                    aria-label="Imbalance Levels Settings"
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
                  data-testid="imbalance-levels-remove-btn"
                  title="Remove Imbalance Levels"
                  aria-label="Remove Imbalance Levels"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isImbalanceSelected) setSelectedIndicatorId(null);
                    onUpdateSettings?.({ imbalanceLevelsEnabled: false, imbalanceLevelsHidden: false });
                  }}
                >
                  <SolidTrashIcon size={12} />
                </button>
              </div>
            </div>
          )}

          {settings.heavyAbsorptionEnabled && (
            <div
              className={`chart-indicator-status-row${settings.heavyAbsorptionHidden ? ' hidden' : ''}${isHeavyAbsSelected ? ' selected' : ''}`}
              data-testid="indicator-status-heavy-absorption"
              aria-selected={isHeavyAbsSelected}
              title="Click to select (press Delete to remove), Double-click for settings"
              style={{ pointerEvents: 'auto' }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedIndicatorId('__overlay:heavy_absorption');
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
                  backgroundColor: settings.heavyAbsorptionSellColor || '#10B981',
                  flexShrink: 0,
                  opacity: settings.heavyAbsorptionHidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: settings.heavyAbsorptionHidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                }}
              >
                Heavy Absorption
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="heavy-absorption-hide-btn"
                  title={settings.heavyAbsorptionHidden ? 'Show Heavy Absorption' : 'Hide Heavy Absorption'}
                  aria-label={settings.heavyAbsorptionHidden ? 'Show Heavy Absorption' : 'Hide Heavy Absorption'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSettings?.({ heavyAbsorptionHidden: !settings.heavyAbsorptionHidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {settings.heavyAbsorptionHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                {onOpenSettings && (
                  <button
                    type="button"
                    className="ind-action-btn"
                    title="Heavy Absorption Settings"
                    aria-label="Heavy Absorption Settings"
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
                  data-testid="heavy-absorption-remove-btn"
                  title="Remove Heavy Absorption"
                  aria-label="Remove Heavy Absorption"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isHeavyAbsSelected) setSelectedIndicatorId(null);
                    onUpdateSettings?.({ heavyAbsorptionEnabled: false, heavyAbsorptionHidden: false });
                  }}
                >
                  <SolidTrashIcon size={12} />
                </button>
              </div>
            </div>
          )}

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
                    if (isOrderflowSelected) setSelectedIndicatorId(null);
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
