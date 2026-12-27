import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import {
  computeDevelopingPocPath,
  computeNakedPocLevels,
  computeVolumeProfile,
  DEFAULT_VP_HVN_Z,
  DEFAULT_VP_LVN_Z,
  formatVolumeProfileVolume,
  type DevelopingPocPoint,
  type VolumeProfileResult,
} from '../../chart-engine/volume-profile';
import type {
  AppThemeId,
  CanonicalCandle,
  FootprintCandle,
  Instrument,
  VolumeProfileSettings,
} from '../../types/market';
import { Eye, EyeOff, Settings } from 'lucide-react';
import { SolidTrashIcon } from '../icons/SolidTrashIcon';
import { useAppStore } from '../../store/useAppStore';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';

export interface VolumeProfileCanvasHandle {
  requestDraw: (fromAfterPaint?: boolean) => void;
  hitTestPoint: (plotX: number, plotY: number) => boolean;
}

export interface VolumeProfileCanvasOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
  footprintCandlesMapRef?: React.MutableRefObject<Map<number, FootprintCandle>>;
  instrument: Instrument | null;
  settings: VolumeProfileSettings;
  appTheme: AppThemeId;
  svgTick?: number;
  onUpdateSettings?: (partial: Partial<VolumeProfileSettings>) => void;
  onToggleOff?: () => void;
  hudPortalContainer?: HTMLDivElement | null;
}

export const VolumeProfileCanvasOverlay = forwardRef<
  VolumeProfileCanvasHandle,
  VolumeProfileCanvasOverlayProps
>(function VolumeProfileCanvasOverlay(
  {
    controllerRef,
    plotBounds,
    candles,
    footprintCandlesMapRef,
    instrument,
    settings,
    appTheme,
    svgTick,
    onUpdateSettings,
    onToggleOff,
    hudPortalContainer,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [profileResult, setProfileResult] = useState<VolumeProfileResult | null>(null);
  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const selectedVolumeProfileId = useAppStore((s) => s.selectedVolumeProfileId);
  const setSelectedVolumeProfileId = useAppStore((s) => s.setSelectedVolumeProfileId);
  const setSelectedIndicatorId = useAppStore((s) => s.setSelectedIndicatorId);
  const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);

  const isEnabled = settings.enabled;

  const lastProfileKeyRef = useRef<string>('');
  const cachedProfileRef = useRef<VolumeProfileResult | null>(null);
  const lastSampleCandlesRef = useRef<CanonicalCandle[]>([]);
  const lastDevPocKeyRef = useRef<string>('');
  const cachedDevPocRef = useRef<DevelopingPocPoint[]>([]);
  const lastNakedPocKeyRef = useRef<string>('');
  const cachedNakedPocsRef = useRef<ReturnType<typeof computeNakedPocLevels>>([]);

  const renderProfileToContext = useCallback((
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
  ) => {
    const controller = controllerRef.current;
    const isDisposed = typeof controller?.getIsDisposed === 'function' && controller.getIsDisposed();
    if (!controller || isDisposed || !isEnabled || w <= 0 || h <= 0) {
      return;
    }

    if (!candles || candles.length === 0) {
      setProfileResult(null);
      cachedProfileRef.current = null;
      lastProfileKeyRef.current = '';
      return;
    }

    // Determine visible subset of candles
    const vis = controller.getSourceCandleVisibleRange();
    const visFrom = vis && Number.isFinite(vis.from) ? Math.floor(vis.from) : -1;
    const visTo = vis && Number.isFinite(vis.to) ? Math.ceil(vis.to) : -1;
    const candleCount = candles.length;
    const lastCandleTime = candleCount > 0 ? candles[candleCount - 1].openTimeMs : 0;
    const lastCandleClose = candleCount > 0 ? candles[candleCount - 1].close : 0;
    const lastCandleVolume = candleCount > 0 ? candles[candleCount - 1].volume : 0;
    const smoothingStrength = settings.smoothingStrength ?? 3;
    const institutionalMode = settings.institutionalMode !== false;
    const showHvnLvn = settings.showHvnLvn !== false;
    const hvnZThreshold = settings.hvnZThreshold ?? DEFAULT_VP_HVN_Z;
    const lvnZThreshold = settings.lvnZThreshold ?? DEFAULT_VP_LVN_Z;
    const fpSize = footprintCandlesMapRef?.current?.size ?? 0;
    const lastFpUpdated =
      lastCandleTime > 0 ? (footprintCandlesMapRef?.current?.get(lastCandleTime)?.updatedAtMs ?? 0) : 0;
    const profileKey = `${visFrom}:${visTo}:${candleCount}:${lastCandleTime}:${lastCandleClose}:${lastCandleVolume}:${fpSize}:${lastFpUpdated}:${settings.rowsLayout ?? 'number_of_rows'}:${settings.rowSize}:${settings.volumeMode ?? 'up_down'}:${settings.valueAreaPercent}:${smoothingStrength}:${hvnZThreshold}:${lvnZThreshold}:${instrument?.id ?? instrument?.symbol ?? ''}:${instrument?.pipSize ?? ''}`;

    let res: VolumeProfileResult | null = cachedProfileRef.current;

    if (profileKey !== lastProfileKeyRef.current || !res) {
      let sampleCandles = candles;
      if (vis && Number.isFinite(vis.from) && Number.isFinite(vis.to)) {
        const fromIdx = Math.max(0, Math.floor(vis.from) - 2);
        const toIdx = Math.min(candles.length - 1, Math.ceil(vis.to) + 2);
        if (toIdx >= fromIdx) {
          sampleCandles = candles.slice(fromIdx, toIdx + 1);
        }
      }
      lastSampleCandlesRef.current = sampleCandles;

      res = computeVolumeProfile(sampleCandles, {
        provider: instrument?.dataProvider,
        productType: instrument?.productType,
        pipSize: instrument?.pipSize,
        pricePrecision: instrument?.pricePrecision,
        rowsLayout: settings.rowsLayout,
        rowSize: settings.rowSize,
        rowsCount: settings.rowSize,
        volumeMode: settings.volumeMode,
        valueAreaPercent: settings.valueAreaPercent,
        smoothingStrength,
        hvnZThreshold,
        lvnZThreshold,
        footprintCandlesMap: footprintCandlesMapRef?.current,
      });

      cachedProfileRef.current = res;
      lastProfileKeyRef.current = profileKey;
      const nextProfile = res;
      if (inRenderHookRef.current) {
        queueMicrotask(() => {
          setProfileResult(nextProfile);
        });
      } else {
        setProfileResult(nextProfile);
      }
    }

    if (settings.hidden) {
      return;
    }
    const sampleCandles = lastSampleCandlesRef.current.length > 0 ? lastSampleCandlesRef.current : candles;

    if (!res || res.rows.length === 0 || res.maxRowVolume <= 0) {
      return;
    }

    const maxBarW = Math.max(40, w * (settings.widthPercent / 100));
    const isRight = settings.placement === 'right';
    const halfStep = res.priceStep * 0.5;
    const volMode = settings.volumeMode ?? 'up_down';
    let maxAbsRowDelta = 1e-9;
    if (volMode === 'delta') {
      for (const r of res.rows) {
        const ad = Math.abs(r.buyVolume - r.sellVolume);
        if (ad > maxAbsRowDelta) maxAbsRowDelta = ad;
      }
    }

    const useSmoothedBars = institutionalMode && smoothingStrength > 0 && res.maxSmoothedVolume > 0;
    const barDenom = useSmoothedBars ? res.maxSmoothedVolume : res.maxRowVolume;

    // 1. Draw Histogram Rows (respecting showVolumeProfile toggle)
    if (settings.showVolumeProfile !== false) {
      for (const row of res.rows) {
      const yCenter = controller.priceToCoordinate(row.price);
      if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -20 || yCenter > h + 20) {
        continue;
      }
      const yTop = controller.priceToCoordinate(row.price + halfStep) ?? yCenter - 2;
      const yBot = controller.priceToCoordinate(row.price - halfStep) ?? yCenter + 2;

      const barTop = Math.min(yTop, yBot);
      const barH = Math.max(1, Math.abs(yBot - yTop) - 0.5);

      let alpha = row.inValueArea ? settings.valueAreaOpacity : settings.outsideValueAreaOpacity;
      if (institutionalMode) {
        if (row.nodeType === 'hvn' || row.isPoc) {
          alpha = Math.min(0.95, alpha * 1.25);
        } else if (row.nodeType === 'lvn') {
          alpha = Math.min(alpha, 0.16);
        } else if (!row.inValueArea && row.zScore < 0.35) {
          // Filter out low-significance retail noise outside Value Area
          alpha = Math.min(alpha, 0.12);
        }
      }

      const upColor = row.inValueArea ? settings.vaUpColor || settings.upVolumeColor : settings.upVolumeColor;
      const downColor = row.inValueArea ? settings.vaDownColor || settings.downVolumeColor : settings.downVolumeColor;
      const effectiveVol = useSmoothedBars ? row.smoothedVolume : row.totalVolume;

      if (volMode === 'delta') {
        const rowDelta = row.buyVolume - row.sellVolume;
        const deltaW = Math.max(1, (Math.abs(rowDelta) / maxAbsRowDelta) * maxBarW);
        const startX = isRight ? w - deltaW : 0;
        ctx.fillStyle = rowDelta >= 0 ? upColor : downColor;
        ctx.globalAlpha = alpha;
        ctx.fillRect(startX, barTop, deltaW, barH);
      } else if (volMode === 'total') {
        const barW = Math.max(1, (effectiveVol / barDenom) * maxBarW);
        const startX = isRight ? w - barW : 0;
        ctx.fillStyle = upColor;
        ctx.globalAlpha = alpha;
        ctx.fillRect(startX, barTop, barW, barH);
      } else {
        const barW = Math.max(1, (effectiveVol / barDenom) * maxBarW);
        const buyFraction = row.totalVolume > 0 ? row.buyVolume / row.totalVolume : 0.5;
        const buyW = barW * buyFraction;
        const sellW = barW - buyW;
        if (isRight) {
          const startX = w - barW;
          ctx.fillStyle = upColor;
          ctx.globalAlpha = alpha;
          ctx.fillRect(startX, barTop, buyW, barH);

          ctx.fillStyle = downColor;
          ctx.globalAlpha = alpha * 0.95;
          ctx.fillRect(startX + buyW, barTop, sellW, barH);
        } else {
          ctx.fillStyle = upColor;
          ctx.globalAlpha = alpha;
          ctx.fillRect(0, barTop, buyW, barH);

          ctx.fillStyle = downColor;
          ctx.globalAlpha = alpha * 0.95;
          ctx.fillRect(buyW, barTop, sellW, barH);
        }
      }
      }
    }
    ctx.globalAlpha = 1.0;

    // Vertical label collision helper (12px min spacing per edge)
    const placedLeftYs: number[] = [];
    const placedRightYs: number[] = [];
    const canPlaceLabel = (y: number, side: 'left' | 'right'): boolean => {
      const list = side === 'right' ? placedRightYs : placedLeftYs;
      for (let i = 0; i < list.length; i++) {
        if (Math.abs(list[i] - y) < 12) return false;
      }
      list.push(y);
      return true;
    };
    const labelSide: 'left' | 'right' = isRight ? 'right' : 'left';

    // 1b. Draw Institutional HVN (Acceptance) & LVN (Rejection) Zones
    if (showHvnLvn) {
      const prec = instrument?.pricePrecision ?? 2;
      ctx.save();
      // HVN peaks (skip if overlapping POC within 1.25 rows)
      for (const node of res.hvnNodes) {
        if (Math.abs(node.price - res.pocPrice) <= res.priceStep * 1.25) continue;
        const yNode = controller.priceToCoordinate(node.price);
        if (yNode === null || !Number.isFinite(yNode) || yNode < 6 || yNode > h - 6) continue;
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.72)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        if (isRight) {
          ctx.moveTo(w - maxBarW - 10, yNode);
          ctx.lineTo(w, yNode);
        } else {
          ctx.moveTo(0, yNode);
          ctx.lineTo(maxBarW + 10, yNode);
        }
        ctx.stroke();

        if (settings.showLabels) {
          ctx.fillStyle = '#10B981';
          ctx.font = '600 9.5px "Inter", -apple-system, system-ui, sans-serif';
          ctx.textAlign = isRight ? 'right' : 'left';
          ctx.fillText(`HVN ${node.price.toFixed(prec)}`, isRight ? w - 6 : 6, yNode - 3);
        }
      }

      // LVN valleys (low-liquidity rejection / breakout air pockets)
      for (const node of res.lvnNodes) {
        const yNode = controller.priceToCoordinate(node.price);
        if (yNode === null || !Number.isFinite(yNode) || yNode < 6 || yNode > h - 6) continue;
        ctx.strokeStyle = 'rgba(244, 114, 182, 0.65)';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 4]);
        ctx.beginPath();
        if (isRight) {
          ctx.moveTo(w - maxBarW, yNode);
          ctx.lineTo(w, yNode);
        } else {
          ctx.moveTo(0, yNode);
          ctx.lineTo(maxBarW, yNode);
        }
        ctx.stroke();

        if (settings.showLabels) {
          ctx.fillStyle = '#F472B6';
          ctx.font = '600 9.5px "Inter", -apple-system, system-ui, sans-serif';
          ctx.textAlign = isRight ? 'right' : 'left';
          ctx.fillText(`LVN ${node.price.toFixed(prec)}`, isRight ? w - 6 : 6, yNode - 3);
        }
      }
      ctx.restore();
    }

    // 1c. Draw Developing POC (dPOC) & Developing Value Area (dVAH / dVAL) Migration Step-Lines
    if ((settings.showDevelopingPoc || settings.showDevelopingVa) && sampleCandles.length >= 2) {
      let dPocPath = cachedDevPocRef.current;
      const devCacheKey = `${profileKey}:va${settings.valueAreaPercent ?? 70}`;
      if (lastDevPocKeyRef.current !== devCacheKey) {
        dPocPath = computeDevelopingPocPath(sampleCandles, {
          rowsLayout: settings.rowsLayout,
          rowSize: settings.rowSize,
          pipSize: instrument?.pipSize,
          provider: instrument?.dataProvider,
          productType: instrument?.productType,
          valueAreaPercent: settings.valueAreaPercent ?? 70,
        });
        cachedDevPocRef.current = dPocPath;
        lastDevPocKeyRef.current = devCacheKey;
      }
      if (dPocPath.length >= 2) {
        // Project timestamps to X coordinates once per draw (avoids 3x timeToCoordinate calls)
        const projectedX = new Array<number | null>(dPocPath.length);
        for (let i = 0; i < dPocPath.length; i += 1) {
          const x = controller.timeToCoordinate(dPocPath[i].timeSec);
          projectedX[i] = x !== null && Number.isFinite(x) ? x : null;
        }

        const strokeStepLine = (
          getPrice: (pt: DevelopingPocPoint) => number,
          color: string,
          lineStyle: 'solid' | 'dashed' | 'dotted' | undefined,
          lineWidth: number,
          alpha: number,
        ) => {
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = lineWidth;
          ctx.globalAlpha = alpha;
          if (lineStyle === 'dashed') ctx.setLineDash([4, 4]);
          else if (lineStyle === 'dotted') ctx.setLineDash([2, 2]);
          else ctx.setLineDash([]);

          ctx.beginPath();
          let started = false;
          let prevY = 0;
          for (let i = 0; i < dPocPath.length; i += 1) {
            const x = projectedX[i];
            if (x === null) continue;
            const y = controller.priceToCoordinate(getPrice(dPocPath[i]));
            if (y === null || !Number.isFinite(y)) continue;
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, prevY);
              ctx.lineTo(x, y);
            }
            prevY = y;
          }
          if (started) ctx.stroke();
          ctx.restore();
        };

        if (settings.showDevelopingVa) {
          const vaColor = settings.developingVaColor || '#00BCD4';
          strokeStepLine((pt) => pt.vahPrice, vaColor, settings.developingVaLineStyle ?? 'dashed', 1.25, 0.8);
          strokeStepLine((pt) => pt.valPrice, vaColor, settings.developingVaLineStyle ?? 'dashed', 1.25, 0.8);
        }
        if (settings.showDevelopingPoc) {
          strokeStepLine(
            (pt) => pt.pocPrice,
            settings.developingPocColor || '#FACC15',
            settings.developingPocLineStyle ?? 'solid',
            1.6,
            0.9,
          );
        }
      }
    }

    // 1d. Draw Naked POC (nPOC) Untested Rays from prior completed daily sessions (2-Stage Cache:
    // Stage A recomputes prior completed sessions ONLY when day boundaries/settings change, eliminating 14x per-tick recomputes)
    if (settings.showNakedPoc !== false && candles.length >= 4) {
      const latestDayIdx = Math.floor(lastCandleTime / 86_400_000);
      const npocStageAKey = `${candles[0]?.openTimeMs ?? 0}:${latestDayIdx}:${settings.rowSize}:${smoothingStrength}:${instrument?.id ?? instrument?.symbol ?? ''}`;
      if (npocStageAKey !== lastNakedPocKeyRef.current) {
        const dayMap = new Map<number, CanonicalCandle[]>();
        for (let i = 0; i < candles.length; i++) {
          const c = candles[i];
          const dayIdx = Math.floor(c.openTimeMs / 86_400_000);
          let arr = dayMap.get(dayIdx);
          if (!arr) {
            arr = [];
            dayMap.set(dayIdx, arr);
          }
          arr.push(c);
        }
        const dayKeys = Array.from(dayMap.keys()).sort((a, b) => a - b);
        const priorSessions: Array<{ id: string; pocPrice: number; pocVolume: number; endTimeMs: number }> = [];
        const startDayPos = Math.max(0, dayKeys.length - 15);
        for (let d = startDayPos; d < dayKeys.length - 1; d++) {
          const sessCandles = dayMap.get(dayKeys[d]);
          if (!sessCandles || sessCandles.length < 2) continue;
          const sessRes = computeVolumeProfile(sessCandles, {
            provider: instrument?.dataProvider,
            productType: instrument?.productType,
            pipSize: instrument?.pipSize,
            pricePrecision: instrument?.pricePrecision,
            rowsCount: Math.min(48, Math.max(20, settings.rowSize ?? 40)),
            smoothingStrength,
          });
          if (sessRes && Number.isFinite(sessRes.pocPrice)) {
            priorSessions.push({
              id: `D:${dayKeys[d]}`,
              pocPrice: sessRes.pocPrice,
              pocVolume: sessRes.pocVolume,
              endTimeMs: sessCandles[sessCandles.length - 1].openTimeMs,
            });
          }
        }
        cachedNakedPocsRef.current = computeNakedPocLevels(priorSessions, candles);
        lastNakedPocKeyRef.current = npocStageAKey;
      }

      const nakedPocs = cachedNakedPocsRef.current;
      const lastBarLive = candles[candles.length - 1];
      const lastVisibleMs = sampleCandles.length > 0 ? sampleCandles[sampleCandles.length - 1].openTimeMs : lastCandleTime;
      if (nakedPocs.length > 0) {
        const prec = instrument?.pricePrecision ?? 2;
        const npocStroke =
          appTheme === 'light' && (!settings.pocColor || settings.pocColor.toUpperCase() === '#FACC15')
            ? '#B45309'
            : (settings.pocColor || '#FACC15');
        ctx.save();
        for (const npoc of nakedPocs) {
          if (npoc.mitigated) continue;
          if (npoc.startTimeMs > lastVisibleMs) continue;
          if (lastBarLive && lastBarLive.low <= npoc.price && lastBarLive.high >= npoc.price) {
            continue;
          }
          const yNpoc = controller.priceToCoordinate(npoc.price);
          if (yNpoc === null || !Number.isFinite(yNpoc) || yNpoc < 6 || yNpoc > h - 6) continue;
          const xStartRaw = controller.timeToCoordinate(Math.floor(npoc.startTimeMs / 1000));
          const xStart = xStartRaw !== null && Number.isFinite(xStartRaw) ? Math.max(0, xStartRaw) : 0;
          if (xStart >= w) continue;

          ctx.strokeStyle = npocStroke;
          ctx.globalAlpha = 0.78;
          ctx.lineWidth = 1.25;
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(xStart, yNpoc);
          ctx.lineTo(w, yNpoc);
          ctx.stroke();

          if (settings.showLabels && typeof ctx.fillText === 'function') {
            ctx.globalAlpha = 0.95;
            ctx.fillStyle = npocStroke;
            ctx.font = '600 9.5px "Inter", -apple-system, system-ui, sans-serif';
            ctx.textAlign = 'right';
            ctx.fillText(`nPOC ${npoc.price.toFixed(prec)}`, w - 6, yNpoc - 3);
          }
        }
        ctx.restore();
      }
    }

    const applyDash = (style?: 'solid' | 'dashed' | 'dotted') => {
      if (typeof ctx.setLineDash !== 'function') return;
      if (style === 'dashed') ctx.setLineDash([4, 4]);
      else if (style === 'dotted') ctx.setLineDash([2, 2]);
      else ctx.setLineDash([]);
    };
    const lineStartX = isRight ? (settings.extendRight ? 0 : w - maxBarW) : 0;
    const lineEndX = isRight ? w : (settings.extendRight ? w : maxBarW);
    const prec = instrument?.pricePrecision ?? 2;

    // 2. Draw Value Area Boundaries (independent VAH & VAL toggles, colors, and line styles)
    const showVah = settings.showVah ?? Boolean(settings.showVahValLines);
    const showVal = settings.showVal ?? Boolean(settings.showVahValLines);
    if (showVah || showVal) {
      ctx.save();
      ctx.lineWidth = 1.25;

      // VAH Line
      if (showVah) {
        const yVah = controller.priceToCoordinate(res.vahPrice);
        if (yVah !== null && yVah >= 0 && yVah <= h) {
          const vahCol = settings.vahColor || settings.vahValColor || '#38BDF8';
          ctx.strokeStyle = vahCol;
          applyDash(settings.vahLineStyle ?? 'dashed');
          ctx.beginPath();
          ctx.moveTo(lineStartX, yVah);
          ctx.lineTo(lineEndX, yVah);
          ctx.stroke();

          if (settings.showLabels && canPlaceLabel(yVah, labelSide)) {
            ctx.fillStyle = vahCol;
            ctx.font = '10px "Inter", -apple-system, system-ui, sans-serif';
            ctx.textAlign = isRight ? 'right' : 'left';
            const labelX = isRight ? w - 6 : 6;
            ctx.fillText(`VAH ${res.vahPrice.toFixed(prec)}`, labelX, yVah - 3);
          }
        }
      }

      // VAL Line
      if (showVal) {
        const yVal = controller.priceToCoordinate(res.valPrice);
        if (yVal !== null && yVal >= 0 && yVal <= h) {
          const valCol = settings.valColor || settings.vahValColor || '#38BDF8';
          ctx.strokeStyle = valCol;
          applyDash(settings.valLineStyle ?? 'dashed');
          ctx.beginPath();
          ctx.moveTo(lineStartX, yVal);
          ctx.lineTo(lineEndX, yVal);
          ctx.stroke();

          if (settings.showLabels && canPlaceLabel(yVal, labelSide)) {
            ctx.fillStyle = valCol;
            ctx.font = '10px "Inter", -apple-system, system-ui, sans-serif';
            ctx.textAlign = isRight ? 'right' : 'left';
            const labelX = isRight ? w - 6 : 6;
            ctx.fillText(`VAL ${res.valPrice.toFixed(prec)}`, labelX, yVal + 11);
          }
        }
      }
      ctx.restore();
    }

    // 3. Draw POC (Point of Control) Line
    const showPoc = settings.showPoc ?? settings.showPocLine ?? true;
    if (showPoc) {
      const yPoc = controller.priceToCoordinate(res.pocPrice);
      if (yPoc !== null && yPoc >= 0 && yPoc <= h) {
        ctx.save();
        ctx.strokeStyle = settings.pocColor || '#FACC15';
        ctx.lineWidth = 1.75;
        applyDash(settings.pocLineStyle ?? 'solid');
        ctx.beginPath();
        if (settings.extendRight) {
          ctx.moveTo(0, yPoc);
          ctx.lineTo(w, yPoc);
        } else if (isRight) {
          ctx.moveTo(w - maxBarW - 15, yPoc);
          ctx.lineTo(w, yPoc);
        } else {
          ctx.moveTo(0, yPoc);
          ctx.lineTo(maxBarW + 15, yPoc);
        }
        ctx.stroke();

        // Highlight badge
        if (settings.showLabels && canPlaceLabel(yPoc, labelSide)) {
          ctx.fillStyle = settings.pocColor || '#FACC15';
          ctx.font = 'bold 10px "Inter", -apple-system, system-ui, sans-serif';
          ctx.textAlign = isRight ? 'right' : 'left';
          const labelX = isRight ? w - 6 : 6;
          ctx.fillText(`POC ${res.pocPrice.toFixed(prec)}`, labelX, yPoc - 4);
        }
        ctx.restore();
      }
    }
  }, [
    controllerRef,
    footprintCandlesMapRef,
    isEnabled,
    candles,
    instrument,
    settings,
  ]);

  const renderProfileToContextRef = useRef(renderProfileToContext);
  renderProfileToContextRef.current = renderProfileToContext;
  const singlePassActiveRef = useRef<boolean>(false);
  const inRenderHookRef = useRef<boolean>(false);

  const clearLocalCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    } catch {
      // ignore
    }
  }, []);

  // Single-pass native tv-engine beforeCandles hook: Volume Profile renders behind candles in the exact same 2x frame
  useEffect(() => {
    const controller = controllerRef.current;
    const isDisposed = typeof controller?.getIsDisposed === 'function' && controller.getIsDisposed();
    if (
      !isEnabled ||
      !controller ||
      isDisposed ||
      typeof controller.registerRenderHook !== 'function'
    ) {
      singlePassActiveRef.current = false;
      return;
    }
    singlePassActiveRef.current = true;
    clearLocalCanvas();
    const unsub = controller.registerRenderHook({
      id: 'volume-profile-vrvp',
      paneIndex: 0,
      beforeCandles: (rc) => {
        rc.ctx.translate(rc.plotLeft * rc.dpr, rc.plotTop * rc.dpr);
        rc.ctx.scale(rc.dpr, rc.dpr);
        inRenderHookRef.current = true;
        try {
          renderProfileToContextRef.current(rc.ctx, rc.plotWidth, rc.plotHeight);
        } finally {
          inRenderHookRef.current = false;
        }
      },
    });
    return () => {
      singlePassActiveRef.current = false;
      unsub();
    };
  }, [clearLocalCanvas, controllerRef, isEnabled]);

  const drawProfile = useCallback((fromAfterPaint = false) => {
    const controller = controllerRef.current;
    const isDisposed = typeof controller?.getIsDisposed === 'function' && controller.getIsDisposed();
    const hasSinglePass = Boolean(
      isEnabled &&
        controller &&
        !isDisposed &&
        typeof controller.registerRenderHook === 'function',
    );
    if (hasSinglePass) {
      if (fromAfterPaint && singlePassActiveRef.current) {
        return;
      }
      clearLocalCanvas();
      if (typeof controller?.requestRepaint === 'function') {
        controller.requestRepaint(true, false);
      }
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas || !controller || !isEnabled || plotBounds.width <= 0 || plotBounds.height <= 0) {
      return;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const w = plotBounds.width;
    const h = plotBounds.height;

    const targetW = Math.floor(w * dpr);
    const targetH = Math.floor(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    renderProfileToContext(ctx, w, h);
  }, [
    clearLocalCanvas,
    controllerRef,
    isEnabled,
    plotBounds.width,
    plotBounds.height,
    renderProfileToContext,
  ]);

  const rafIdRef = useRef<number>(0);

  const scheduleDraw = useCallback(() => {
    const controller = controllerRef.current;
    const isDisposed = typeof controller?.getIsDisposed === 'function' && controller.getIsDisposed();
    if (
      singlePassActiveRef.current &&
      controller &&
      !isDisposed &&
      typeof controller.requestRepaint === 'function'
    ) {
      controller.requestRepaint(true, false);
      return;
    }
    const chartId = instrument?.id || 'default';
    rafIdRef.current = rendererFrameCapController.scheduleChartOverlay(chartId, 'volume-profile', () => {
      rafIdRef.current = 0;
      drawProfile();
    });
  }, [controllerRef, drawProfile, instrument?.id]);

  const hitTestPoint = useCallback(
    (plotX: number, plotY: number): boolean => {
      if (!isEnabled || settings.hidden || !cachedProfileRef.current) return false;
      const w = plotBounds.width;
      const h = plotBounds.height;
      if (w <= 0 || h <= 0 || plotY < 0 || plotY > h) return false;
      const bandW = Math.max(40, (w * (settings.widthPercent || 30)) / 100);
      return settings.placement === 'right' ? plotX >= w - bandW && plotX <= w : plotX >= 0 && plotX <= bandW;
    },
    [isEnabled, plotBounds.height, plotBounds.width, settings.hidden, settings.placement, settings.widthPercent],
  );

  useImperativeHandle(
    ref,
    () => ({
      requestDraw: (fromAfterPaint = false) => {
        drawProfile(fromAfterPaint);
      },
      hitTestPoint,
    }),
    [drawProfile, hitTestPoint],
  );

  useEffect(() => {
    drawProfile();
  }, [drawProfile, svgTick]);

  // Fallback pan/zoom listener only when controller does not support single-pass tv-engine hooks
  useEffect(() => {
    const controller = controllerRef.current;
    if (
      !controller ||
      !isEnabled ||
      typeof controller.registerRenderHook === 'function' ||
      typeof controller.subscribeVisibleRangeChange !== 'function'
    ) {
      return;
    }
    const unsub = controller.subscribeVisibleRangeChange(() => {
      scheduleDraw();
    });
    return () => {
      unsub();
      if (rafIdRef.current !== 0 && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
    };
  }, [controllerRef, isEnabled, scheduleDraw]);

  if (!isEnabled) {
    return null;
  }

  const isRight = settings.placement === 'right';
  const isHidden = Boolean(settings.hidden);
  const isDark = appTheme !== 'light';
  const badgeBg = isDark ? 'rgba(19, 23, 34, 0.92)' : 'rgba(255, 255, 255, 0.92)';
  const badgeBorder = isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.12)';
  const badgeText = isDark ? '#D1D4DC' : '#131722';

  const handleToggleHidden = (e: React.MouseEvent) => {
    e.stopPropagation();
    const nextHidden = !isHidden;
    if (onUpdateSettings) {
      onUpdateSettings({ hidden: nextHidden });
    } else {
      useAppStore.getState().updateVolumeProfileSettings({ hidden: nextHidden });
    }
  };

  const hudPill = profileResult ? (
    <div
      className={`volume-profile-hud-pill${isHidden ? ' hidden' : ''}${selectedVolumeProfileId === 'vrvp' ? ' selected' : ''}`}
      data-testid="volume-profile-hud"
      aria-selected={selectedVolumeProfileId === 'vrvp'}
      title="Click to select (press Delete to remove), Double-click for settings"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        setSelectedVolumeProfileId('vrvp');
        setSelectedIndicatorId(null);
        setSelectedDrawingId(null);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        openFRVPSettingsModal('vrvp');
      }}
      style={{
        position: hudPortalContainer ? 'static' : 'absolute',
        ...(hudPortalContainer ? {} : { top: 48, left: 12 }),
        background: selectedVolumeProfileId === 'vrvp' ? 'rgba(41, 98, 255, 0.16)' : badgeBg,
        border: `1px solid ${selectedVolumeProfileId === 'vrvp' ? '#2962FF' : badgeBorder}`,
        borderRadius: 4,
        padding: '3px 8px',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        fontSize: 11,
        fontWeight: 600,
        color: badgeText,
        boxShadow: selectedVolumeProfileId === 'vrvp'
          ? '0 0 0 1px rgba(41, 98, 255, 0.35), 0 2px 8px rgba(41, 98, 255, 0.2)'
          : '0 2px 6px rgba(0, 0, 0, 0.15)',
        pointerEvents: 'auto',
        backdropFilter: 'blur(4px)',
        userSelect: 'none',
        cursor: 'pointer',
        opacity: isHidden ? 0.55 : 1,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
        <span
          style={{
            display: 'inline-block',
            width: 7,
            height: 7,
            borderRadius: '50%',
            background: profileResult.volumeType === 'REAL_VOLUME' ? '#089981' : '#2962FF',
            opacity: isHidden ? 0.45 : 1,
          }}
        />
        <span style={{ fontWeight: 600 }}>
          {profileResult.usedFootprintData
            ? 'Footprint Real Vol'
            : profileResult.volumeType === 'INTRA_CANDLE_VOLUME'
              ? 'Forex Intra-Vol'
              : profileResult.sourceLabel.startsWith('CoinDCX')
                ? 'CoinDCX Real Vol'
                : profileResult.sourceLabel.startsWith('FYERS')
                  ? 'FYERS Real Vol'
                  : 'Binance Real Vol'}
        </span>
      </div>

      {!isHidden && (
        <>
          <span style={{ opacity: 0.35 }}>|</span>

          <span>
            POC: <b style={{ color: settings.pocColor }}>{Number.isFinite(profileResult.pocPrice) ? profileResult.pocPrice.toFixed(instrument?.pricePrecision ?? 2) : '--'}</b>
          </span>

          <span style={{ opacity: 0.35 }}>|</span>

          <span>
            Total: <b>{formatVolumeProfileVolume(profileResult.totalVolume)}</b>
          </span>

          <span style={{ opacity: 0.35 }}>|</span>

          <span
            data-testid="vp-shape-badge"
            title={profileResult.profileShapeLabel}
            style={{
              padding: '1px 5px',
              borderRadius: 3,
              fontSize: 10,
              fontWeight: 700,
              background:
                profileResult.profileShape === 'P'
                  ? 'rgba(16, 185, 129, 0.18)'
                  : profileResult.profileShape === 'b'
                    ? 'rgba(239, 68, 68, 0.18)'
                    : profileResult.profileShape === 'B'
                      ? 'rgba(168, 85, 247, 0.18)'
                      : 'rgba(56, 189, 248, 0.16)',
              color:
                profileResult.profileShape === 'P'
                  ? '#10B981'
                  : profileResult.profileShape === 'b'
                    ? '#EF4444'
                    : profileResult.profileShape === 'B'
                      ? '#C084FC'
                      : '#38BDF8',
            }}
          >
            {profileResult.profileShape}-Shape
          </span>
        </>
      )}

      <span style={{ opacity: 0.35 }}>|</span>

      {/* Hide / Show button */}
      <button
        type="button"
        title={isHidden ? 'Show Volume Profile' : 'Hide Volume Profile'}
        aria-label={isHidden ? 'Show Volume Profile' : 'Hide Volume Profile'}
        data-testid="vp-hide-btn"
        style={{
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          color: 'inherit',
          padding: 2,
          display: 'flex',
          alignItems: 'center',
          opacity: 0.8,
        }}
        onClick={handleToggleHidden}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {isHidden ? <EyeOff size={12} /> : <Eye size={12} />}
      </button>

      {/* Settings button */}
      <button
        type="button"
        title="Open Volume Profile Settings (Double-click)"
        data-testid="vp-open-settings-btn"
        style={{
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          color: 'inherit',
          padding: 2,
          display: 'flex',
          alignItems: 'center',
          opacity: 0.75,
        }}
        onClick={(e) => {
          e.stopPropagation();
          openFRVPSettingsModal('vrvp');
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <Settings size={12} />
      </button>

      {/* Quick close button */}
      <button
        type="button"
        title="Turn off Volume Profile"
        data-testid="vp-close-btn"
        style={{
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          color: 'inherit',
          padding: 2,
          display: 'flex',
          alignItems: 'center',
          opacity: 0.75,
        }}
        onClick={(e) => {
          e.stopPropagation();
          setSelectedVolumeProfileId(null);
          onToggleOff?.();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <SolidTrashIcon size={12} />
      </button>
    </div>
  ) : null;

  return (
    <div
      className="volume-profile-overlay-container"
      data-testid="volume-profile-overlay"
      onDoubleClick={(e) => {
        if (isHidden) return;
        e.stopPropagation();
        openFRVPSettingsModal('vrvp');
      }}
      style={{
        position: 'absolute',
        left: plotBounds.left,
        top: plotBounds.top,
        width: plotBounds.width,
        height: plotBounds.height,
        pointerEvents: 'none',
        overflow: 'hidden',
        zIndex: 5,
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: '100%',
          display: isHidden ? 'none' : 'block',
        }}
      />

      {/* Non-blocking visual highlight over VRVP zone (pointerEvents: none keeps chart pan/wheel/touch 100% responsive!) */}
      {!isHidden && profileResult && (
        <div
          data-testid="volume-profile-hit-zone"
          onClick={(e) => {
            e.stopPropagation();
            setSelectedVolumeProfileId('vrvp');
            setSelectedIndicatorId(null);
            setSelectedDrawingId(null);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            openFRVPSettingsModal('vrvp');
          }}
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            [isRight ? 'right' : 'left']: 0,
            width: `${Math.max(40, (plotBounds.width * (settings.widthPercent || 30)) / 100)}px`,
            pointerEvents: 'none',
            border: selectedVolumeProfileId === 'vrvp' ? '1px dashed #2962FF' : 'none',
          }}
        />
      )}

      {/* Institutional Profile Info Header Pill (portaled into unified left indicator stack when available) */}
      {hudPill && (hudPortalContainer ? createPortal(hudPill, hudPortalContainer) : hudPill)}
    </div>
  );
});
