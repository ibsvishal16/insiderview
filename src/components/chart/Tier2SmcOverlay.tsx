import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from 'react';
import { createPortal } from 'react-dom';
import { Eye, EyeOff, Settings } from 'lucide-react';
import { SolidTrashIcon } from '../icons/SolidTrashIcon';
import {
  computeAutoSupportResistance,
  computeBosChoch,
  computeFairValueGaps,
  computeOrderBlocksAndEqhl,
  getFiftyTwoWeekLineDash,
  hexToRgba,
  isFiftyTwoWeekVisibleOnTimeframe,
  type AutoSrComputedResult,
  type BosChochComputedResult,
  type CandlestickChartController,
  type FvgComputedResult,
  type ObEqhlComputedResult,
} from '../../chart-engine';
import type {
  AppThemeId,
  AutoSrSettings,
  BosChochSettings,
  CanonicalCandle,
  FiftyTwoWeekLineExtend,
  FvgSettings,
  ObEqhlSettings,
  Tier2SmcTarget,
  Timeframe,
} from '../../types/market';
import { useControllerViewportSync } from './workspace/useControllerViewportSync';

export interface Tier2SmcComputedBundle {
  bosChoch: BosChochComputedResult | null;
  fvg: FvgComputedResult | null;
  obEqhl: ObEqhlComputedResult | null;
  autoSr: AutoSrComputedResult | null;
}

export interface Tier2SmcOverlayHandle {
  requestDraw: () => void;
  hitTestPoint: (plotX: number, plotY: number, includeBoxes?: boolean) => Tier2SmcTarget | null;
  getComputedBundle: () => Tier2SmcComputedBundle;
}

export interface Tier2SmcOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: readonly CanonicalCandle[];
  selectedSymbol: string;
  activeTimeframe: Timeframe;
  effectivePrecision: number;
  isReplayActive?: boolean;
  livePrice?: number | null;
  bosChochSettings: BosChochSettings;
  fvgSettings: FvgSettings;
  obEqhlSettings: ObEqhlSettings;
  autoSrSettings: AutoSrSettings;
  appTheme: AppThemeId;
  svgTick?: number;
  onUpdateBosChoch?: (partial: Partial<BosChochSettings>) => void;
  onToggleBosChochOff?: () => void;
  onUpdateFvg?: (partial: Partial<FvgSettings>) => void;
  onToggleFvgOff?: () => void;
  onUpdateObEqhl?: (partial: Partial<ObEqhlSettings>) => void;
  onToggleObEqhlOff?: () => void;
  onUpdateAutoSr?: (partial: Partial<AutoSrSettings>) => void;
  onToggleAutoSrOff?: () => void;
  onOpenSettings?: (target: Tier2SmcTarget) => void;
  onComputedBundle?: (bundle: Tier2SmcComputedBundle) => void;
  hudPortalContainer?: HTMLDivElement | null;
}

interface HitRegion {
  target: Tier2SmcTarget;
  y: number;
  x1: number;
  x2: number;
  pillX: number;
  pillY: number;
  pillW: number;
  pillH: number;
  boxRect?: { x: number; y: number; w: number; h: number };
}

const LINE_HIT_TOLERANCE_PX = 8;

function formatPriceCommas(price: number, precision: number): string {
  if (!Number.isFinite(price)) return '—';
  const p = Math.max(0, Math.min(8, Math.round(precision)));
  try {
    return price.toLocaleString('en-US', { minimumFractionDigits: p, maximumFractionDigits: p });
  } catch {
    return price.toFixed(p);
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  if (typeof ctx.quadraticCurveTo === 'function') {
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  } else {
    ctx.rect(x, y, w, h);
  }
}

function resolveSpanX1(
  extendMode: FiftyTwoWeekLineExtend,
  anchorTimeSec: number,
  timeToX: (sec: number) => number | null,
  width: number,
): number {
  if (extendMode === 'right_half') return Math.round(width * 0.55);
  if (extendMode === 'from_level' && anchorTimeSec > 0) {
    const ax = timeToX(anchorTimeSec);
    if (ax !== null) {
      if (ax >= 0 && ax <= width - 16) return Math.round(ax);
      if (ax > width - 16) return Math.max(0, width - 80);
    }
  }
  return 0;
}

export const Tier2SmcOverlay = forwardRef<Tier2SmcOverlayHandle, Tier2SmcOverlayProps>(
  function Tier2SmcOverlay(
    {
      controllerRef,
      plotBounds,
      candles,
      selectedSymbol,
      activeTimeframe,
      effectivePrecision,
      isReplayActive = false,
      livePrice = null,
      bosChochSettings,
      fvgSettings,
      obEqhlSettings,
      autoSrSettings,
      appTheme,
      svgTick = 0,
      onUpdateBosChoch,
      onToggleBosChochOff,
      onUpdateFvg,
      onToggleFvgOff,
      onUpdateObEqhl,
      onToggleObEqhlOff,
      onUpdateAutoSr,
      onToggleAutoSrOff,
      onOpenSettings,
      onComputedBundle,
      hudPortalContainer,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const hitRegionsRef = useRef<HitRegion[]>([]);

    const anyEnabled = Boolean(
      bosChochSettings.enabled ||
        fvgSettings.enabled ||
        obEqhlSettings.enabled ||
        autoSrSettings.enabled,
    );

    const isBosTfVisible = useMemo(
      () => isFiftyTwoWeekVisibleOnTimeframe(bosChochSettings.visibility, activeTimeframe),
      [bosChochSettings.visibility, activeTimeframe],
    );
    const isFvgTfVisible = useMemo(
      () => isFiftyTwoWeekVisibleOnTimeframe(fvgSettings.visibility, activeTimeframe),
      [fvgSettings.visibility, activeTimeframe],
    );
    const isObTfVisible = useMemo(
      () => isFiftyTwoWeekVisibleOnTimeframe(obEqhlSettings.visibility, activeTimeframe),
      [obEqhlSettings.visibility, activeTimeframe],
    );
    const isSrTfVisible = useMemo(
      () => isFiftyTwoWeekVisibleOnTimeframe(autoSrSettings.visibility, activeTimeframe),
      [autoSrSettings.visibility, activeTimeframe],
    );

    const isBosRender = Boolean(bosChochSettings.enabled && !bosChochSettings.hidden && isBosTfVisible);
    const isFvgRender = Boolean(fvgSettings.enabled && !fvgSettings.hidden && isFvgTfVisible);
    const isObRender = Boolean(obEqhlSettings.enabled && !obEqhlSettings.hidden && isObTfVisible);
    const isSrRender = Boolean(autoSrSettings.enabled && !autoSrSettings.hidden && isSrTfVisible);
    const anyRenderActive = isBosRender || isFvgRender || isObRender || isSrRender;

    const ownerKey = `${selectedSymbol.trim().toUpperCase()}::${activeTimeframe}`;
    const viewportSyncTick = useControllerViewportSync(controllerRef, anyRenderActive, ownerKey);

    const computedBosChoch = useMemo(
      () => (bosChochSettings.enabled ? computeBosChoch(candles, bosChochSettings) : null),
      [bosChochSettings, candles],
    );

    const computedFvg = useMemo(
      () => (fvgSettings.enabled ? computeFairValueGaps(candles, fvgSettings) : null),
      [fvgSettings, candles],
    );

    const computedObEqhl = useMemo(
      () => (obEqhlSettings.enabled ? computeOrderBlocksAndEqhl(candles, obEqhlSettings) : null),
      [obEqhlSettings, candles],
    );

    const computedAutoSr = useMemo(
      () =>
        autoSrSettings.enabled
          ? computeAutoSupportResistance(candles, autoSrSettings, livePrice, isReplayActive)
          : null,
      [autoSrSettings, candles, livePrice, isReplayActive],
    );

    const bundle = useMemo<Tier2SmcComputedBundle>(
      () => ({
        bosChoch: computedBosChoch,
        fvg: computedFvg,
        obEqhl: computedObEqhl,
        autoSr: computedAutoSr,
      }),
      [computedBosChoch, computedFvg, computedObEqhl, computedAutoSr],
    );

    const bundleRef = useRef<Tier2SmcComputedBundle>(bundle);
    bundleRef.current = bundle;

    // Dedupe parent callback so unchanged SMC levels never re-render CandlestickChartWorkspace on live ticks
    const lastSigRef = useRef('');
    useEffect(() => {
      if (!onComputedBundle) return;
      const sig = JSON.stringify([
        bundle.bosChoch?.bosCount ?? null,
        bundle.bosChoch?.chochCount ?? null,
        bundle.bosChoch?.lastHighPivotPrice ?? null,
        bundle.bosChoch?.lastLowPivotPrice ?? null,
        bundle.fvg?.activeCount ?? null,
        bundle.obEqhl?.activeObCount ?? null,
        bundle.obEqhl?.activeEqhlCount ?? null,
        bundle.autoSr?.nearestResistance ?? null,
        bundle.autoSr?.nearestSupport ?? null,
      ]);
      if (sig === lastSigRef.current) return;
      lastSigRef.current = sig;
      onComputedBundle(bundle);
    }, [bundle, onComputedBundle]);

    const drawOverlay = useCallback(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const width = Math.max(0, Math.floor(plotBounds.width));
      const height = Math.max(0, Math.floor(plotBounds.height));
      const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
      const targetW = Math.max(1, Math.round(width * dpr));
      const targetH = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      hitRegionsRef.current = [];

      const controller = controllerRef.current;
      const cur = bundleRef.current;
      if (!anyRenderActive || !controller || width <= 4 || height <= 4) {
        ctx.restore();
        return;
      }

      const isLight = appTheme === 'light';
      const pillBg = isLight
        ? 'rgba(255, 255, 255, 0.94)'
        : appTheme === 'nebula'
          ? 'rgba(11, 16, 36, 0.92)'
          : 'rgba(17, 21, 30, 0.92)';
      const pillText = isLight ? '#0F172A' : '#E2E8F0';
      const placedLeftPillYs: number[] = [];
      const placedRightPillYs: number[] = [];
      const placedInlineBadges: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

      const placeInlineBadgeY = (x1: number, desiredY: number, w: number, h: number, preferUp: boolean): number => {
        const x2 = x1 + w;
        let y = Math.max(2, Math.min(height - h - 2, Math.round(desiredY)));
        const overlaps = (candY: number) =>
          placedInlineBadges.some(
            (b) => x1 < b.x2 + 2 && x2 + 2 > b.x1 && candY < b.y2 + 2 && candY + h + 2 > b.y1,
          );
        if (overlaps(y)) {
          const step = h + 2;
          for (let s = 1; s <= 6; s += 1) {
            const first = preferUp ? y - s * step : y + s * step;
            if (first >= 2 && first <= height - h - 2 && !overlaps(first)) {
              y = first;
              break;
            }
            const second = preferUp ? y + s * step : y - s * step;
            if (second >= 2 && second <= height - h - 2 && !overlaps(second)) {
              y = second;
              break;
            }
          }
        }
        placedInlineBadges.push({ x1, y1: y, x2, y2: y + h });
        return y;
      };

      const priceToY = (p: number): number | null => {
        const y = controller.priceToCoordinate(p);
        return typeof y === 'number' && Number.isFinite(y) ? y : null;
      };
      const timeToX = (sec: number): number | null => {
        if (!Number.isFinite(sec) || sec <= 0) return null;
        const x = controller.timeToCoordinate(sec);
        return typeof x === 'number' && Number.isFinite(x) ? x : null;
      };

      const placeSidePill = (
        desiredY: number,
        side: 'left' | 'right',
        pillH: number,
      ): number => {
        const used = side === 'left' ? placedLeftPillYs : placedRightPillYs;
        const minStep = pillH + 2;
        let cy = desiredY;
        const collides = (cand: number) => used.some((u) => Math.abs(cand - u) < minStep);
        if (collides(cy)) {
          for (let step = 1; step <= 10; step += 1) {
            const dn = cy + step * minStep;
            if (dn <= height - pillH / 2 - 2 && !collides(dn)) {
              cy = dn;
              break;
            }
            const up = cy - step * minStep;
            if (up >= pillH / 2 + 2 && !collides(up)) {
              cy = up;
              break;
            }
          }
        }
        cy = Math.max(pillH / 2 + 2, Math.min(height - pillH / 2 - 2, cy));
        used.push(cy);
        return cy;
      };

      // -----------------------------------------------------------------------
      // 1. Auto Support & Resistance (drawn first as structural backdrop)
      // -----------------------------------------------------------------------
      if (isSrRender && cur.autoSr) {
        for (const zone of cur.autoSr.zones) {
          const lineCfg =
            zone.role === 'flip'
              ? autoSrSettings.flipLine
              : zone.role === 'resistance'
                ? autoSrSettings.resistanceLine
                : autoSrSettings.supportLine;
          if (!lineCfg.enabled) continue;

          const yCenter = priceToY(zone.price);
          if (yCenter === null || yCenter < -24 || yCenter > height + 24) continue;
          const x1 = resolveSpanX1(autoSrSettings.extendMode, zone.firstTimeSec, timeToX, width);

          // Shaded S/R zone band
          if (autoSrSettings.showZones && autoSrSettings.zoneOpacity > 0) {
            const yTop = priceToY(zone.top);
            const yBot = priceToY(zone.bottom);
            if (yTop !== null && yBot !== null) {
              const tY = Math.max(0, Math.min(yTop, yBot));
              const bY = Math.min(height, Math.max(yTop, yBot));
              const hBox = Math.max(4, bY - tY);
              ctx.fillStyle = hexToRgba(lineCfg.color, autoSrSettings.zoneOpacity);
              ctx.fillRect(x1, tY, Math.max(1, width - x1), hBox);
              hitRegionsRef.current.push({
                target: 'auto_sr',
                y: yCenter,
                x1,
                x2: width,
                pillX: 0,
                pillY: 0,
                pillW: 0,
                pillH: 0,
                boxRect: { x: x1, y: tY, w: Math.max(1, width - x1), h: hBox },
              });
            }
          }

          // Center line
          const lw = Math.max(1, Math.min(4, Math.round(lineCfg.lineWidth)));
          const snappedY = Math.round(yCenter) + (lw % 2 === 1 ? 0.5 : 0);
          ctx.save();
          ctx.globalAlpha = Math.max(0.15, Math.min(1, lineCfg.opacity));
          ctx.strokeStyle = lineCfg.color;
          ctx.lineWidth = lw;
          ctx.setLineDash(getFiftyTwoWeekLineDash(lineCfg.lineStyle, lw));
          ctx.beginPath();
          ctx.moveTo(x1, snappedY);
          ctx.lineTo(width, snappedY);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();

          // Label Pill
          let pillX = 0;
          let pillY = 0;
          let pillW = 0;
          let pillH = 0;
          if (autoSrSettings.showLabels) {
            const baseLbl = lineCfg.labelText.trim() || (zone.role === 'flip' ? 'S/R Flip' : zone.role === 'resistance' ? 'R' : 'S');
            const parts = [baseLbl];
            if (autoSrSettings.showTouchCount && zone.touches > 1) parts.push(`· ${zone.touches}×`);
            if (autoSrSettings.showPriceInLabel) parts.push(formatPriceCommas(zone.price, effectivePrecision));
            const labelText = parts.join(' ');

            ctx.save();
            ctx.font = "600 10.5px -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif";
            const tw = Math.ceil(ctx.measureText(labelText).width);
            pillW = tw + 14;
            pillH = 18;
            let desiredY = yCenter - pillH / 2 - 3;
            if (desiredY < 10) desiredY = yCenter + pillH / 2 + 3;
            const cy = placeSidePill(desiredY, autoSrSettings.labelPosition, pillH);
            pillY = Math.round(cy - pillH / 2);
            pillX =
              autoSrSettings.labelPosition === 'left'
                ? Math.max(8, x1 + 8)
                : Math.max(8, width - pillW - 10);

            drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
            ctx.fillStyle = pillBg;
            ctx.fill();
            ctx.strokeStyle = hexToRgba(lineCfg.color, 0.7);
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.fillStyle = lineCfg.color;
            ctx.fillRect(pillX + 1, pillY + 3, 2.5, pillH - 6);
            ctx.fillStyle = pillText;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(labelText, pillX + 8, pillY + pillH / 2 + 0.5);
            ctx.restore();
          }

          hitRegionsRef.current.push({
            target: 'auto_sr',
            y: yCenter,
            x1,
            x2: width,
            pillX,
            pillY,
            pillW,
            pillH,
          });
        }
      }

      // -----------------------------------------------------------------------
      // 2. Fair Value Gaps (FVG — Imbalance Boxes + 50% CE Midline)
      // -----------------------------------------------------------------------
      if (isFvgRender && cur.fvg) {
        for (const z of cur.fvg.zones) {
          const cfg = z.direction === 'bullish' ? fvgSettings.bullishZone : fvgSettings.bearishZone;
          if (!cfg.enabled) continue;
          const yTop = priceToY(z.top);
          const yBot = priceToY(z.bottom);
          if (yTop === null || yBot === null) continue;
          const tY = Math.min(yTop, yBot);
          const bY = Math.max(yTop, yBot);
          if (bY < -10 || tY > height + 10) continue;

          const startX = timeToX(z.startTimeSec);
          const endX = z.endTimeSec !== null ? timeToX(z.endTimeSec) : width;
          if (startX === null && endX === null) continue;
          const rawX1 = startX ?? 0;
          const rawX2 = endX ?? width;
          if (rawX2 <= 0 || rawX1 >= width) continue;
          const x1 = Math.max(0, Math.round(rawX1));
          const x2 = Math.min(width, Math.max(x1 + 4, Math.round(rawX2)));

          const drawTop = Math.max(0, tY);
          const drawBot = Math.min(height, bY);
          const boxH = Math.max(2, drawBot - drawTop);
          const alphaScale = z.mitigated ? 0.38 : 1;

          // Shaded gap box + subtle border
          ctx.save();
          ctx.fillStyle = hexToRgba(cfg.color, fvgSettings.fillOpacity * alphaScale);
          ctx.fillRect(x1, drawTop, x2 - x1, boxH);
          ctx.strokeStyle = hexToRgba(cfg.color, Math.min(1, cfg.opacity) * 0.55 * alphaScale);
          ctx.lineWidth = Math.max(1, Math.min(3, Math.round(cfg.lineWidth)));
          ctx.setLineDash(getFiftyTwoWeekLineDash(cfg.lineStyle, cfg.lineWidth));
          ctx.strokeRect(x1 + 0.5, drawTop + 0.5, Math.max(1, x2 - x1 - 1), Math.max(1, boxH - 1));
          ctx.setLineDash([]);

          // 50% Consequent Encroachment (CE) dashed midline
          const yMid = priceToY(z.mid);
          if (fvgSettings.showMidline && yMid !== null && yMid >= 0 && yMid <= height) {
            const snapMid = Math.round(yMid) + 0.5;
            ctx.strokeStyle = hexToRgba(cfg.color, 0.72 * alphaScale);
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(x1, snapMid);
            ctx.lineTo(x2, snapMid);
            ctx.stroke();
            ctx.setLineDash([]);
          }

          // Clean FVG badge on right/inside edge
          let pillX = 0;
          let pillY = 0;
          let pillW = 0;
          let pillH = 0;
          if (fvgSettings.showLabels && boxH >= 10 && x2 - x1 >= 34) {
            const label = (cfg.labelText.trim() || (z.direction === 'bullish' ? 'Bull FVG' : 'Bear FVG')) + (z.mitigated ? ' ✓' : '');
            ctx.font = "600 9.5px -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif";
            const tw = Math.ceil(ctx.measureText(label).width);
            pillW = tw + 10;
            pillH = 15;
            pillX = Math.max(x1 + 4, Math.min(x2 - pillW - 4, width - pillW - 10));
            pillY = Math.round(drawTop + (boxH - pillH) / 2);
            drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
            ctx.fillStyle = pillBg;
            ctx.fill();
            ctx.strokeStyle = hexToRgba(cfg.color, 0.65 * alphaScale);
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.fillStyle = cfg.color;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, pillX + 5, pillY + pillH / 2 + 0.5);
          }
          ctx.restore();

          hitRegionsRef.current.push({
            target: 'fvg',
            y: (drawTop + drawBot) / 2,
            x1,
            x2,
            pillX: 0,
            pillY: 0,
            pillW: 0,
            pillH: 0,
            boxRect: { x: x1, y: drawTop, w: x2 - x1, h: boxH },
          });
          if (pillW > 0) {
            hitRegionsRef.current.push({
              target: 'fvg',
              y: pillY + pillH / 2,
              x1: pillX,
              x2: pillX + pillW,
              pillX,
              pillY,
              pillW,
              pillH,
            });
          }
        }
      }

      // -----------------------------------------------------------------------
      // 3. Order Blocks & Equal Highs / Lows (OB + EQH/EQL + Sweeps)
      // -----------------------------------------------------------------------
      if (isObRender && cur.obEqhl) {
        // 3A. Order Blocks
        for (const ob of cur.obEqhl.orderBlocks) {
          const cfg = ob.direction === 'bullish' ? obEqhlSettings.bullObLine : obEqhlSettings.bearObLine;
          if (!cfg.enabled) continue;
          const yTop = priceToY(ob.top);
          const yBot = priceToY(ob.bottom);
          if (yTop === null || yBot === null) continue;
          const tY = Math.min(yTop, yBot);
          const bY = Math.max(yTop, yBot);
          if (bY < -10 || tY > height + 10) continue;

          const startX = timeToX(ob.startTimeSec);
          const endX = ob.endTimeSec !== null ? timeToX(ob.endTimeSec) : width;
          if (startX === null && endX === null) continue;
          const rawX1 = startX ?? 0;
          const rawX2 = endX ?? width;
          if (rawX2 <= 0 || rawX1 >= width) continue;
          const x1 = Math.max(0, Math.round(rawX1));
          const x2 = Math.min(width, Math.max(x1 + 4, Math.round(rawX2)));

          const drawTop = Math.max(0, tY);
          const drawBot = Math.min(height, bY);
          const boxH = Math.max(3, drawBot - drawTop);
          const alphaScale = ob.mitigated ? 0.36 : 1;

          ctx.save();
          ctx.fillStyle = hexToRgba(cfg.color, obEqhlSettings.obFillOpacity * alphaScale);
          ctx.fillRect(x1, drawTop, x2 - x1, boxH);
          ctx.strokeStyle = hexToRgba(cfg.color, Math.min(1, cfg.opacity) * 0.85 * alphaScale);
          ctx.lineWidth = Math.max(1, Math.min(3, Math.round(cfg.lineWidth)));
          ctx.setLineDash(getFiftyTwoWeekLineDash(cfg.lineStyle, cfg.lineWidth));
          ctx.strokeRect(x1 + 0.5, drawTop + 0.5, Math.max(1, x2 - x1 - 1), Math.max(1, boxH - 1));
          ctx.setLineDash([]);

          // Left institutional accent bar on OB
          ctx.fillStyle = hexToRgba(cfg.color, 0.9 * alphaScale);
          ctx.fillRect(x1, drawTop, 3, boxH);

          // 50% Mean Threshold line
          const yMid = priceToY(ob.mid);
          if (obEqhlSettings.showObMidline && yMid !== null && yMid >= 0 && yMid <= height) {
            const snapMid = Math.round(yMid) + 0.5;
            ctx.strokeStyle = hexToRgba(cfg.color, 0.65 * alphaScale);
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(x1 + 3, snapMid);
            ctx.lineTo(x2, snapMid);
            ctx.stroke();
            ctx.setLineDash([]);
          }

          let pillX = 0;
          let pillY = 0;
          let pillW = 0;
          let pillH = 0;
          if (obEqhlSettings.showLabels && x2 - x1 >= 36) {
            const baseText = cfg.labelText.trim() || (ob.direction === 'bullish' ? 'Bull OB' : 'Bear OB');
            const label = ob.mitigated ? `${baseText} ✓` : baseText;
            ctx.font = "600 9.5px -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif";
            const tw = Math.ceil(ctx.measureText(label).width);
            pillW = tw + 10;
            pillH = 15;
            pillX = Math.max(x1 + 6, Math.min(x2 - pillW - 4, width - pillW - 10));
            pillY = Math.round(drawTop + 3);
            drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
            ctx.fillStyle = pillBg;
            ctx.fill();
            ctx.strokeStyle = hexToRgba(cfg.color, 0.72 * alphaScale);
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.fillStyle = cfg.color;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, pillX + 5, pillY + pillH / 2 + 0.5);
          }
          ctx.restore();

          hitRegionsRef.current.push({
            target: 'ob_eqhl',
            y: (drawTop + drawBot) / 2,
            x1,
            x2,
            pillX: 0,
            pillY: 0,
            pillW: 0,
            pillH: 0,
            boxRect: { x: x1, y: drawTop, w: x2 - x1, h: boxH },
          });
          if (pillW > 0) {
            hitRegionsRef.current.push({
              target: 'ob_eqhl',
              y: pillY + pillH / 2,
              x1: pillX,
              x2: pillX + pillW,
              pillX,
              pillY,
              pillW,
              pillH,
            });
          }
        }

        // 3B. Equal Highs (EQH) & Equal Lows (EQL) Liquidity Rails
        for (const pool of cur.obEqhl.eqhlPools) {
          const cfg = pool.kind === 'EQH' ? obEqhlSettings.eqhLine : obEqhlSettings.eqlLine;
          if (!cfg.enabled) continue;
          const y = priceToY(pool.price);
          if (y === null || y < -16 || y > height + 16) continue;
          const xStart = timeToX(pool.firstTimeSec);
          const xEnd = pool.swept && pool.sweepTimeSec !== null ? timeToX(pool.sweepTimeSec) : width;
          if (xStart === null && xEnd === null) continue;
          const rawX1 = xStart ?? 0;
          const rawX2 = xEnd ?? width;
          if (rawX2 <= 0 || rawX1 >= width) continue;
          const x1 = Math.max(0, Math.round(rawX1));
          const x2 = Math.min(width, Math.max(x1 + 6, Math.round(rawX2)));

          const lw = Math.max(1, Math.min(4, Math.round(cfg.lineWidth)));
          const snapY = Math.round(y) + (lw % 2 === 1 ? 0.5 : 0);
          ctx.save();
          ctx.globalAlpha = Math.max(0.15, Math.min(1, cfg.opacity)) * (pool.swept ? 0.55 : 1);
          ctx.strokeStyle = cfg.color;
          ctx.lineWidth = lw;
          ctx.setLineDash(getFiftyTwoWeekLineDash(cfg.lineStyle, lw));
          ctx.beginPath();
          ctx.moveTo(x1, snapY);
          ctx.lineTo(x2, snapY);
          ctx.stroke();
          ctx.setLineDash([]);

          let pillX = 0;
          let pillY = 0;
          let pillW = 0;
          let pillH = 0;
          if (obEqhlSettings.showLabels) {
            const baseLbl = cfg.labelText.trim() || pool.kind;
            const label = pool.swept ? `⚡ ${baseLbl} SWEPT` : `$$ ${baseLbl}`;
            ctx.font = "600 9.5px -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif";
            const tw = Math.ceil(ctx.measureText(label).width);
            pillW = tw + 10;
            pillH = 15;
            const midX = Math.round((x1 + x2) / 2);
            pillX = Math.max(6, Math.min(width - pillW - 6, midX - Math.round(pillW / 2)));
            pillY = placeInlineBadgeY(
              pillX,
              pool.kind === 'EQH' ? y - pillH - 3 : y + 3,
              pillW,
              pillH,
              pool.kind === 'EQH',
            );

            drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
            ctx.fillStyle = pillBg;
            ctx.fill();
            ctx.strokeStyle = hexToRgba(cfg.color, 0.75);
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.fillStyle = cfg.color;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, pillX + 5, pillY + pillH / 2 + 0.5);
          }
          ctx.restore();

          hitRegionsRef.current.push({
            target: 'ob_eqhl',
            y,
            x1,
            x2,
            pillX,
            pillY,
            pillW,
            pillH,
          });
        }
      }

      // -----------------------------------------------------------------------
      // 4. Market Structure (BOS & CHoCH + HH/HL/LH/LL Swing Labels)
      // -----------------------------------------------------------------------
      if (isBosRender && cur.bosChoch) {
        // 4A. Swing Structure Tags (HH / HL / LH / LL)
        if (bosChochSettings.showSwingLabels) {
          ctx.save();
          ctx.font = "600 9.5px -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif";
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          for (const sw of cur.bosChoch.swingTags) {
            const x = timeToX(sw.timeSec);
            const y = priceToY(sw.price);
            if (x === null || y === null || x < 4 || x > width - 4 || y < 8 || y > height - 8) continue;
            const isBullTag = sw.tag === 'HH' || sw.tag === 'HL';
            const col = isBullTag ? bosChochSettings.bullishLine.color : bosChochSettings.bearishLine.color;
            const ty = sw.kind === 'high' ? Math.max(9, y - 11) : Math.min(height - 9, y + 11);
            ctx.fillStyle = hexToRgba(col, 0.85);
            ctx.fillText(sw.tag, Math.round(x), Math.round(ty));
          }
          ctx.restore();
        }

        // 4B. BOS & CHoCH Horizontal Break Lines & Badges
        for (const ev of cur.bosChoch.events) {
          const cfg =
            ev.kind === 'CHoCH'
              ? bosChochSettings.chochLine
              : ev.direction === 'bullish'
                ? bosChochSettings.bullishLine
                : bosChochSettings.bearishLine;
          if (!cfg.enabled) continue;

          const y = priceToY(ev.price);
          if (y === null || y < -12 || y > height + 12) continue;
          const xStart = timeToX(ev.pivotTimeSec);
          const xEnd = timeToX(ev.breakTimeSec);
          if (xStart === null && xEnd === null) continue;
          const rawX1 = xStart ?? 0;
          const rawX2 = xEnd ?? width;
          if (rawX2 <= 0 || rawX1 >= width) continue;
          const x1 = Math.max(0, Math.round(rawX1));
          const x2 = Math.min(width, Math.max(x1 + 6, Math.round(rawX2)));

          const lw = Math.max(1, Math.min(4, Math.round(cfg.lineWidth)));
          const snapY = Math.round(y) + (lw % 2 === 1 ? 0.5 : 0);

          ctx.save();
          ctx.globalAlpha = Math.max(0.15, Math.min(1, cfg.opacity));
          ctx.strokeStyle = cfg.color;
          ctx.lineWidth = lw;
          ctx.setLineDash(getFiftyTwoWeekLineDash(cfg.lineStyle, lw));
          ctx.beginPath();
          ctx.moveTo(x1, snapY);
          ctx.lineTo(x2, snapY);
          ctx.stroke();
          ctx.setLineDash([]);

          // Centered BOS / CHoCH badge
          const label = cfg.labelText.trim() || ev.kind;
          ctx.font = "600 9.5px -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif";
          const tw = Math.ceil(ctx.measureText(label).width);
          const pillW = tw + 10;
          const pillH = 15;
          const midX = Math.round((x1 + x2) / 2);
          const pillX = Math.max(4, Math.min(width - pillW - 4, midX - Math.round(pillW / 2)));
          const pillY = placeInlineBadgeY(
            pillX,
            ev.direction === 'bullish' ? y - pillH - 2 : y + 2,
            pillW,
            pillH,
            ev.direction === 'bullish',
          );

          drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
          ctx.fillStyle = pillBg;
          ctx.fill();
          ctx.strokeStyle = hexToRgba(cfg.color, 0.8);
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = cfg.color;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, pillX + 5, pillY + pillH / 2 + 0.5);
          ctx.restore();

          hitRegionsRef.current.push({
            target: 'bos_choch',
            y,
            x1,
            x2,
            pillX,
            pillY,
            pillW,
            pillH,
          });
        }
      }

      ctx.restore();
    }, [
      plotBounds.width,
      plotBounds.height,
      controllerRef,
      anyRenderActive,
      appTheme,
      isBosRender,
      isFvgRender,
      isObRender,
      isSrRender,
      bosChochSettings,
      fvgSettings,
      obEqhlSettings,
      autoSrSettings,
      effectivePrecision,
    ]);

    useEffect(() => {
      drawOverlay();
    }, [drawOverlay, bundle, svgTick, viewportSyncTick]);

    useImperativeHandle(
      ref,
      () => ({
        requestDraw: drawOverlay,
        hitTestPoint: (plotX: number, plotY: number, includeBoxes = true): Tier2SmcTarget | null => {
          if (!anyRenderActive) return null;
          // Pass 1: Pills, badges & horizontal lines (highest priority)
          for (let i = hitRegionsRef.current.length - 1; i >= 0; i -= 1) {
            const r = hitRegionsRef.current[i];
            if (r.boxRect) continue;
            if (
              r.pillW > 0 &&
              plotX >= r.pillX - 4 &&
              plotX <= r.pillX + r.pillW + 4 &&
              plotY >= r.pillY - 4 &&
              plotY <= r.pillY + r.pillH + 4
            ) {
              return r.target;
            }
            if (
              plotX >= r.x1 - 4 &&
              plotX <= r.x2 + 4 &&
              Math.abs(plotY - r.y) <= LINE_HIT_TOLERANCE_PX
            ) {
              return r.target;
            }
          }
          // Pass 2: Shaded zone boxes (FVG / Order Blocks / Auto S/R zones)
          if (includeBoxes) {
            for (let i = hitRegionsRef.current.length - 1; i >= 0; i -= 1) {
              const r = hitRegionsRef.current[i];
              if (
                r.boxRect &&
                plotX >= r.boxRect.x &&
                plotX <= r.boxRect.x + r.boxRect.w &&
                plotY >= r.boxRect.y &&
                plotY <= r.boxRect.y + r.boxRect.h
              ) {
                return r.target;
              }
            }
          }
          return null;
        },
        getComputedBundle: () => bundleRef.current,
      }),
      [drawOverlay, anyRenderActive],
    );

    if (!anyEnabled) return null;

    const legendNodes = (
      <>
        {bosChochSettings.enabled && (
          <div
            className={`chart-indicator-status-row${bosChochSettings.hidden ? ' hidden' : ''}`}
            data-testid="bos-choch-legend-row"
            title="Double-click for Market Structure (BOS & CHoCH) Settings"
            style={{ pointerEvents: 'auto' }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('button')) return;
              e.stopPropagation();
              onOpenSettings?.('bos_choch');
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: `linear-gradient(135deg, ${bosChochSettings.bullishLine.color} 50%, ${bosChochSettings.chochLine.color} 50%)`,
                flexShrink: 0,
                opacity: bosChochSettings.hidden || !isBosTfVisible ? 0.4 : 1,
              }}
            />
            <span style={{ color: bosChochSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: 600 }}>
              Market Structure (BOS &amp; CHoCH)
            </span>
            {!bosChochSettings.hidden && !isBosTfVisible && (
              <span data-testid="bos-choch-tf-hidden-badge" style={{ fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                (Hidden on {activeTimeframe})
              </span>
            )}
            {!bosChochSettings.hidden && isBosTfVisible && bundle.bosChoch && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                <span
                  style={{
                    color:
                      bundle.bosChoch.trend === 'bullish'
                        ? bosChochSettings.bullishLine.color
                        : bundle.bosChoch.trend === 'bearish'
                          ? bosChochSettings.bearishLine.color
                          : 'var(--text-muted)',
                    fontWeight: 600,
                  }}
                >
                  {bundle.bosChoch.bosCount} BOS · {bundle.bosChoch.chochCount} CHoCH
                </span>
              </span>
            )}
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="bos-choch-legend-toggle-hide"
                title={bosChochSettings.hidden ? 'Show BOS & CHoCH' : 'Hide BOS & CHoCH'}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateBosChoch?.({ hidden: !bosChochSettings.hidden });
                }}
              >
                {bosChochSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="bos-choch-legend-settings-btn"
                title="BOS & CHoCH Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings?.('bos_choch');
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="bos-choch-legend-remove-btn"
                title="Remove BOS & CHoCH"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleBosChochOff?.();
                }}
              >
                <SolidTrashIcon size={12} />
              </button>
            </div>
          </div>
        )}

        {fvgSettings.enabled && (
          <div
            className={`chart-indicator-status-row${fvgSettings.hidden ? ' hidden' : ''}`}
            data-testid="fvg-legend-row"
            title="Double-click for Fair Value Gaps (FVG) Settings"
            style={{ pointerEvents: 'auto' }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('button')) return;
              e.stopPropagation();
              onOpenSettings?.('fvg');
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: `linear-gradient(135deg, ${fvgSettings.bullishZone.color} 50%, ${fvgSettings.bearishZone.color} 50%)`,
                flexShrink: 0,
                opacity: fvgSettings.hidden || !isFvgTfVisible ? 0.4 : 1,
              }}
            />
            <span style={{ color: fvgSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: 600 }}>
              Fair Value Gaps (FVG)
            </span>
            {!fvgSettings.hidden && !isFvgTfVisible && (
              <span data-testid="fvg-tf-hidden-badge" style={{ fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                (Hidden on {activeTimeframe})
              </span>
            )}
            {!fvgSettings.hidden && isFvgTfVisible && bundle.fvg && (
              <span style={{ fontSize: 11, color: fvgSettings.bullishZone.color, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                {bundle.fvg.activeCount} Active
              </span>
            )}
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="fvg-legend-toggle-hide"
                title={fvgSettings.hidden ? 'Show FVG' : 'Hide FVG'}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateFvg?.({ hidden: !fvgSettings.hidden });
                }}
              >
                {fvgSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="fvg-legend-settings-btn"
                title="FVG Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings?.('fvg');
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="fvg-legend-remove-btn"
                title="Remove FVG"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFvgOff?.();
                }}
              >
                <SolidTrashIcon size={12} />
              </button>
            </div>
          </div>
        )}

        {obEqhlSettings.enabled && (
          <div
            className={`chart-indicator-status-row${obEqhlSettings.hidden ? ' hidden' : ''}`}
            data-testid="ob-eqhl-legend-row"
            title="Double-click for Order Blocks & EQH/EQL Settings"
            style={{ pointerEvents: 'auto' }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('button')) return;
              e.stopPropagation();
              onOpenSettings?.('ob_eqhl');
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: `linear-gradient(135deg, ${obEqhlSettings.bullObLine.color} 50%, ${obEqhlSettings.eqhLine.color} 50%)`,
                flexShrink: 0,
                opacity: obEqhlSettings.hidden || !isObTfVisible ? 0.4 : 1,
              }}
            />
            <span style={{ color: obEqhlSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: 600 }}>
              Order Blocks &amp; EQH/EQL
            </span>
            {!obEqhlSettings.hidden && !isObTfVisible && (
              <span data-testid="ob-eqhl-tf-hidden-badge" style={{ fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                (Hidden on {activeTimeframe})
              </span>
            )}
            {!obEqhlSettings.hidden && isObTfVisible && bundle.obEqhl && (
              <span style={{ fontSize: 11, color: obEqhlSettings.bullObLine.color, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                {bundle.obEqhl.activeObCount} OB · {bundle.obEqhl.activeEqhlCount} EQH/L
              </span>
            )}
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="ob-eqhl-legend-toggle-hide"
                title={obEqhlSettings.hidden ? 'Show Order Blocks & EQH/EQL' : 'Hide Order Blocks & EQH/EQL'}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateObEqhl?.({ hidden: !obEqhlSettings.hidden });
                }}
              >
                {obEqhlSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="ob-eqhl-legend-settings-btn"
                title="Order Blocks & EQH/EQL Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings?.('ob_eqhl');
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="ob-eqhl-legend-remove-btn"
                title="Remove Order Blocks & EQH/EQL"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleObEqhlOff?.();
                }}
              >
                <SolidTrashIcon size={12} />
              </button>
            </div>
          </div>
        )}

        {autoSrSettings.enabled && (
          <div
            className={`chart-indicator-status-row${autoSrSettings.hidden ? ' hidden' : ''}`}
            data-testid="auto-sr-legend-row"
            title="Double-click for Auto Support & Resistance Settings"
            style={{ pointerEvents: 'auto' }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('button')) return;
              e.stopPropagation();
              onOpenSettings?.('auto_sr');
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: `linear-gradient(135deg, ${autoSrSettings.supportLine.color} 50%, ${autoSrSettings.resistanceLine.color} 50%)`,
                flexShrink: 0,
                opacity: autoSrSettings.hidden || !isSrTfVisible ? 0.4 : 1,
              }}
            />
            <span style={{ color: autoSrSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: 600 }}>
              Auto Support &amp; Resistance
            </span>
            {!autoSrSettings.hidden && !isSrTfVisible && (
              <span data-testid="auto-sr-tf-hidden-badge" style={{ fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                (Hidden on {activeTimeframe})
              </span>
            )}
            {!autoSrSettings.hidden && isSrTfVisible && bundle.autoSr && (
              <span style={{ fontSize: 11, color: autoSrSettings.supportLine.color, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                {bundle.autoSr.zones.length} Zones
              </span>
            )}
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="auto-sr-legend-toggle-hide"
                title={autoSrSettings.hidden ? 'Show Auto S/R' : 'Hide Auto S/R'}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateAutoSr?.({ hidden: !autoSrSettings.hidden });
                }}
              >
                {autoSrSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="auto-sr-legend-settings-btn"
                title="Auto S/R Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings?.('auto_sr');
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="auto-sr-legend-remove-btn"
                title="Remove Auto S/R"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleAutoSrOff?.();
                }}
              >
                <SolidTrashIcon size={12} />
              </button>
            </div>
          </div>
        )}
      </>
    );

    return (
      <>
        <canvas
          ref={canvasRef}
          data-testid="tier2-smc-canvas-overlay"
          style={{
            position: 'absolute',
            left: `${plotBounds.left}px`,
            top: `${plotBounds.top}px`,
            width: `${Math.max(0, plotBounds.width)}px`,
            height: `${Math.max(0, plotBounds.height)}px`,
            pointerEvents: 'none',
            zIndex: 8,
          }}
        />
        {hudPortalContainer ? createPortal(legendNodes, hudPortalContainer) : null}
      </>
    );
  },
);
