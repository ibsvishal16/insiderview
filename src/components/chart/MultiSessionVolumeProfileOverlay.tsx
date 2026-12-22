import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import type { PeriodMarketMode } from '../../chart-engine/period-separators';
import {
  computeDevelopingPocPath,
  computeNakedPocLevels,
  computeVolumeProfile,
  DEFAULT_VP_HVN_Z,
  DEFAULT_VP_LVN_Z,
  formatVolumeProfileVolume,
  type DevelopingPocPoint,
  type NakedPocLevel,
  type VolumeProfileResult,
} from '../../chart-engine/volume-profile';
import type {
  AppThemeId,
  CanonicalCandle,
  FootprintCandle,
  Instrument,
  VolumeProfileSettings,
} from '../../types/market';
import { useAppStore } from '../../store/useAppStore';
import { isForexNyInstrument } from '../../utils/timeframe';
import {
  formatPeriodicHeaderTag,
  formatPeriodicPeriodLabel,
  getPeriodDurationMinutes,
  getPeriodicKey,
  getSessionKey,
  getTimeframeDurationMinutes,
  isVolumeProfileVisibleOnTimeframe,
  resolvePeriodicMarketMode,
} from '../../utils/periodicVolumeProfile';

export {
  formatPeriodicHeaderTag,
  formatPeriodicPeriodLabel,
  getPeriodDurationMinutes,
  getPeriodicKey,
  getSessionKey,
  getTimeframeDurationMinutes,
  isVolumeProfileVisibleOnTimeframe,
};

export interface MultiSessionVolumeProfileHandle {
  requestDraw: () => void;
}

export interface MultiSessionVolumeProfileOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
  footprintCandlesMapRef?: React.MutableRefObject<Map<number, FootprintCandle>>;
  instrument: Instrument | null;
  mode: 'session' | 'periodic';
  settings: VolumeProfileSettings;
  appTheme: AppThemeId;
  timeframe?: string;
  svgTick?: number;
  onBoundsCalculated?: (bounds: Array<{ startX: number; endX: number; top: number; bottom: number }>) => void;
}

interface CandleSessionGroup {
  id: string;
  candles: CanonicalCandle[];
}

const CANVAS_UI_FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif";
const MAX_PROFILE_CACHE_ENTRIES = 400;
const MAX_DEV_POC_CACHE_ENTRIES = 250;

function lruCacheSet<K, V>(cache: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= maxSize) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

function buildGroupCacheKey(
  group: CandleSessionGroup,
  fpSize: number,
  settings: VolumeProfileSettings,
  instrument: Instrument | null,
): string {
  const n = group.candles.length;
  const first = group.candles[0];
  const last = group.candles[n - 1];
  const smoothingStrength = settings.smoothingStrength ?? 3;
  const hvnZ = settings.hvnZThreshold ?? DEFAULT_VP_HVN_Z;
  const lvnZ = settings.lvnZThreshold ?? DEFAULT_VP_LVN_Z;
  return `${group.id}:${n}:${first?.openTimeMs ?? 0}:${last?.openTimeMs ?? 0}:${last?.high ?? 0}:${last?.low ?? 0}:${last?.close ?? 0}:${last?.volume ?? 0}:${last?.buyVolume ?? 0}:${fpSize}:${settings.rowsLayout ?? 'number_of_rows'}:${settings.rowSize}:${settings.volumeMode ?? 'up_down'}:${settings.valueAreaPercent}:${smoothingStrength}:${hvnZ}:${lvnZ}:${instrument?.symbol ?? ''}:${instrument?.pipSize ?? ''}`;
}

export const MultiSessionVolumeProfileOverlay = forwardRef<
  MultiSessionVolumeProfileHandle,
  MultiSessionVolumeProfileOverlayProps
>(function MultiSessionVolumeProfileOverlay(
  {
    controllerRef,
    plotBounds,
    candles,
    footprintCandlesMapRef,
    instrument,
    mode,
    settings,
    appTheme,
    timeframe = '1D',
    svgTick,
    onBoundsCalculated,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const cachedGroupProfilesRef = useRef<Map<string, VolumeProfileResult>>(new Map());
  const cachedDevPocRef = useRef<Map<string, DevelopingPocPoint[]>>(new Map());
  const lastPriorNpocBaseKeyRef = useRef<string>('');
  const cachedNakedPocsRef = useRef<NakedPocLevel[]>([]);
  const lastDrawSigRef = useRef<string>('');
  const lastBoundsRef = useRef<Array<{ startX: number; endX: number; top: number; bottom: number }>>([]);

  const isEnabled = settings.enabled;
  const isHidden = Boolean(settings.hidden);
  const isLight = appTheme === 'light';

  const marketFlags = useMemo(() => {
    const isForexNy = isForexNyInstrument(
      instrument
        ? {
            symbol: instrument.symbol,
            provider: instrument.dataProvider,
            instrumentId: instrument.id,
            assetCategory: instrument.assetCategory,
          }
        : null,
    );
    const provUpper = String(instrument?.dataProvider || '').toUpperCase();
    const idUpper = String(instrument?.id || '').toUpperCase();
    const isIndianMarket =
      provUpper === 'FYERS' ||
      provUpper === 'NSE' ||
      provUpper === 'BSE' ||
      provUpper === 'MCX' ||
      idUpper.startsWith('FYERS:') ||
      idUpper.startsWith('NSE:') ||
      idUpper.startsWith('MCX:');
    return { isForexNy, isIndianMarket };
  }, [instrument]);

  const effectiveMarketMode = useMemo<PeriodMarketMode>(
    () =>
      resolvePeriodicMarketMode(
        mode === 'periodic' ? settings.periodBoundary ?? 'auto' : 'auto',
        marketFlags.isForexNy,
        marketFlags.isIndianMarket,
      ),
    [mode, settings.periodBoundary, marketFlags.isForexNy, marketFlags.isIndianMarket],
  );

  const groupedSessions = useMemo<CandleSessionGroup[]>(() => {
    if (!isEnabled || isHidden || !candles || candles.length === 0) return [];
    const selectedPeriod = settings.period ?? '1W';
    const multiplier = Math.max(1, Math.min(12, Math.round(settings.periodMultiplier ?? 1)));
    const boundary = settings.periodBoundary ?? 'auto';
    const { isForexNy, isIndianMarket } = marketFlags;
    const groupsMap = new Map<string, CanonicalCandle[]>();
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const key =
        mode === 'session'
          ? getSessionKey(c.openTimeMs, { isForexNy, isIndianMarket })
          : getPeriodicKey(c.openTimeMs, selectedPeriod, isForexNy, isIndianMarket, multiplier, boundary);
      let arr = groupsMap.get(key);
      if (!arr) {
        arr = [];
        groupsMap.set(key, arr);
      }
      arr.push(c);
    }
    const out: CandleSessionGroup[] = [];
    for (const [id, grpCandles] of groupsMap.entries()) {
      out.push({ id, candles: grpCandles });
    }
    if (mode === 'periodic') {
      const maxP = Math.max(0, Math.round(settings.maxPeriods ?? 20));
      if (maxP > 0 && out.length > maxP) {
        return out.slice(out.length - maxP);
      }
    }
    return out;
  }, [
    isEnabled,
    isHidden,
    candles,
    mode,
    settings.period,
    settings.periodMultiplier,
    settings.periodBoundary,
    settings.maxPeriods,
    marketFlags,
  ]);

  const drawOverlay = useCallback(
    (force = false) => {
      const canvas = canvasRef.current;
      const controller = controllerRef.current;
      const isDisposed =
        typeof controller?.getIsDisposed === 'function' && controller.getIsDisposed();
      if (
        !canvas ||
        !controller ||
        isDisposed ||
        !isEnabled ||
        isHidden ||
        plotBounds.width <= 0 ||
        plotBounds.height <= 0
      ) {
        if (lastBoundsRef.current.length > 0) {
          lastBoundsRef.current = [];
          onBoundsCalculated?.([]);
        }
        return;
      }

      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      const w = plotBounds.width;
      const h = plotBounds.height;
      const targetW = Math.max(1, Math.round(w * dpr));
      const targetH = Math.max(1, Math.round(h * dpr));

      const fpSize = footprintCandlesMapRef?.current?.size ?? 0;
      const lastCAll = candles.length > 0 ? candles[candles.length - 1] : null;
      const viewportSig =
        typeof controller.getViewportSyncSignature === 'function'
          ? controller.getViewportSyncSignature()
          : '';
      const drawSig = `${viewportSig}|${targetW}x${targetH}|${dpr}|${appTheme}|${timeframe}|${candles.length}|${lastCAll?.openTimeMs ?? 0}|${lastCAll?.high ?? 0}|${lastCAll?.low ?? 0}|${lastCAll?.close ?? 0}|${lastCAll?.volume ?? 0}|${fpSize}|${groupedSessions.length}|${groupedSessions[0]?.id ?? ''}|${groupedSessions[groupedSessions.length - 1]?.id ?? ''}|${JSON.stringify(settings)}`;

      if (!force && viewportSig && drawSig === lastDrawSigRef.current && canvas.width === targetW && canvas.height === targetH) {
        return;
      }
      lastDrawSigRef.current = drawSig;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (!candles || candles.length === 0) {
        lastBoundsRef.current = [];
        onBoundsCalculated?.([]);
        return;
      }

      // 0a. Visibility Tab gate
      if (!isVolumeProfileVisibleOnTimeframe(timeframe, settings.visibility)) {
        lastBoundsRef.current = [];
        onBoundsCalculated?.([]);
        return;
      }

      // 0b. Timeframe hierarchy gate:
      // Session Volume Profile = Daily sessions, only visible on lower timeframe (< 1D)
      // Periodic Volume Profile = Period sessions, only visible on lower timeframe (< selected period)
      const currentTfMin = getTimeframeDurationMinutes(timeframe);
      const selectedPeriod = settings.period ?? '1W';
      if (mode === 'session') {
        if (currentTfMin >= 1440) {
          lastBoundsRef.current = [];
          onBoundsCalculated?.([]);
          return;
        }
      } else {
        const periodMin = getPeriodDurationMinutes(selectedPeriod, settings.periodMultiplier ?? 1);
        if (currentTfMin >= periodMin) {
          lastBoundsRef.current = [];
          onBoundsCalculated?.([]);
          return;
        }
      }

      const groups = groupedSessions;
      const computedBoxes: Array<{ startX: number; endX: number; top: number; bottom: number }> = [];
      const prec = instrument?.pricePrecision ?? 2;
      const barSpacing = Math.max(2, controller.getBarSpacing());
      const halfBar = Math.max(2, barSpacing * 0.5);
      const smoothingStrength = settings.smoothingStrength ?? 3;
      const institutionalMode = settings.institutionalMode !== false;
      const hvnZThreshold = settings.hvnZThreshold ?? DEFAULT_VP_HVN_Z;
      const lvnZThreshold = settings.lvnZThreshold ?? DEFAULT_VP_LVN_Z;
      const widthPct = Math.max(5, Math.min(100, settings.widthPercent ?? 30));

      let lastHeaderRightX = -Infinity;
      let lastVisibleGroupMeta: {
        res: VolumeProfileResult;
        startX: number;
        endX: number;
        boxW: number;
      } | null = null;

      // Helper to render crisp high-contrast micro-pill label (legible on BOTH Light & Dark charts)
      const drawPricePill = (
        text: string,
        rightX: number,
        y: number,
        accentColor: string,
      ) => {
        if (typeof ctx.fillText !== 'function') return;
        ctx.save();
        ctx.font = `600 9.5px ${CANVAS_UI_FONT_FAMILY}`;
        const tw =
          typeof ctx.measureText === 'function' ? ctx.measureText(text).width : text.length * 5.6;
        const padX = 5;
        const pillW = Math.ceil(tw) + padX * 2;
        const pillH = 14;
        const clampedRight = Math.min(w - 4, Math.max(pillW + 4, rightX));
        const pillX = clampedRight - pillW;
        const pillY = Math.max(2, Math.min(h - pillH - 2, y - pillH - 1));

        if (typeof ctx.fillRect === 'function') {
          ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(17, 21, 31, 0.88)';
          ctx.fillRect(pillX, pillY, pillW, pillH);
          // Crisp 2px accent indicator bar on left edge of pill
          ctx.fillStyle = accentColor;
          ctx.fillRect(pillX, pillY, 2.5, pillH);
        }
        if (typeof ctx.strokeRect === 'function') {
          ctx.strokeStyle = isLight ? 'rgba(19, 23, 34, 0.16)' : 'rgba(255, 255, 255, 0.12)';
          ctx.lineWidth = 0.75;
          ctx.strokeRect(pillX, pillY, pillW, pillH);
        }
        ctx.fillStyle = isLight ? '#131722' : accentColor;
        ctx.textAlign = 'left';
        ctx.fillText(text, pillX + padX + 1.5, pillY + 10.5);
        ctx.restore();
      };

      // 2. Iterate each group and render volume profile within its coordinate bounds
      for (const group of groups) {
        if (group.candles.length === 0) continue;
        const firstC = group.candles[0];
        const lastC = group.candles[group.candles.length - 1];

        const t0 = Math.floor(firstC.openTimeMs / 1000);
        const t1 = Math.floor(lastC.openTimeMs / 1000);

        const rawX0 = controller.timeToCoordinate(t0);
        const rawX1 = controller.timeToCoordinate(t1);

        if (rawX0 === null && rawX1 === null) continue;
        const x0 = rawX0 !== null && Number.isFinite(rawX0) ? rawX0 : -barSpacing;
        const x1 = rawX1 !== null && Number.isFinite(rawX1) ? rawX1 : w + barSpacing;

        const startX = Math.min(x0, x1) - halfBar;
        const endX = Math.max(x0, x1) + halfBar;
        const boxW = Math.max(8, endX - startX);

        // Skip groups completely outside visible canvas
        if (endX < -150 || startX > w + 150) continue;

        const groupKey = buildGroupCacheKey(group, fpSize, settings, instrument);

        let res = cachedGroupProfilesRef.current.get(groupKey) ?? null;
        if (!res) {
          res = computeVolumeProfile(group.candles, {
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
          if (res) {
            lruCacheSet(cachedGroupProfilesRef.current, groupKey, res, MAX_PROFILE_CACHE_ENTRIES);
          }
        }

        if (!res || res.rows.length === 0 || res.maxRowVolume <= 0) continue;

        // Cap bar width cleanly when deeply zoomed into a multi-week/monthly period
        const maxBarW = Math.max(
          Math.min(boxW, 8),
          Math.min(boxW * (widthPct / 100), w * 0.65),
        );

        const yHigh = controller.priceToCoordinate(res.highPrice);
        const yLow = controller.priceToCoordinate(res.lowPrice);
        const boxTop = yHigh !== null && yLow !== null ? Math.min(yHigh, yLow) : 0;
        const boxH = yHigh !== null && yLow !== null ? Math.max(10, Math.abs(yLow - yHigh)) : h;

        // Clamped visible horizontal bounds so Canvas 2D never strokes 50,000px off-screen geometry
        const visLineStartX = Math.max(0, startX);
        const visLineEndX = Math.min(w, endX);

        computedBoxes.push({
          startX: visLineStartX,
          endX: Math.max(visLineStartX + 4, visLineEndX),
          top: Math.max(0, boxTop),
          bottom: Math.min(h, boxTop + boxH),
        });

        if (startX < w && endX > 0) {
          lastVisibleGroupMeta = { res, startX, endX, boxW };
        }

        // Draw Periodic Vertical Separator & Non-Overlapping Period Header Pill
        if (
          mode === 'periodic' &&
          settings.showPeriodSeparators !== false &&
          startX >= -2 &&
          startX <= w + 2
        ) {
          ctx.save();
          ctx.strokeStyle = isLight ? 'rgba(19, 23, 34, 0.14)' : 'rgba(148, 163, 184, 0.22)';
          ctx.lineWidth = 1;
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(Math.round(startX) + 0.5, 0);
          ctx.lineTo(Math.round(startX) + 0.5, h);
          ctx.stroke();

          if (
            settings.showLabels !== false &&
            boxW >= 26 &&
            typeof ctx.fillText === 'function' &&
            startX >= -4 &&
            startX <= w - 28
          ) {
            ctx.font = `600 10px ${CANVAS_UI_FONT_FAMILY}`;
            const fullTag = formatPeriodicHeaderTag(
              firstC.openTimeMs,
              selectedPeriod,
              effectiveMarketMode,
              false,
            );
            const fullW =
              typeof ctx.measureText === 'function'
                ? ctx.measureText(fullTag).width
                : fullTag.length * 6;
            const useCompact = fullW + 14 > boxW;
            const headerTag = useCompact
              ? formatPeriodicHeaderTag(firstC.openTimeMs, selectedPeriod, effectiveMarketMode, true)
              : fullTag;
            const textW =
              typeof ctx.measureText === 'function'
                ? ctx.measureText(headerTag).width
                : headerTag.length * 6;
            const pillW = Math.ceil(textW) + 10;
            const pillX = Math.max(2, startX + 4);

            if (pillX >= lastHeaderRightX + 4 && pillX + pillW <= Math.min(w - 4, endX + 2)) {
              lastHeaderRightX = pillX + pillW;
              if (typeof ctx.fillRect === 'function') {
                ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.9)' : 'rgba(17, 21, 31, 0.84)';
                ctx.fillRect(pillX, 4, pillW, 15);
              }
              ctx.fillStyle = isLight ? '#555A65' : '#9598A1';
              ctx.textAlign = 'left';
              ctx.fillText(headerTag, pillX + 5, 14.5);
            }
          }
          ctx.restore();
        }

        // Draw session histogram box background (clamped horizontally to viewport)
        if (settings.showHistogramBox && visLineEndX > visLineStartX) {
          const drawBoxW = visLineEndX - visLineStartX;
          ctx.fillStyle = settings.histogramBoxColor || 'rgba(41, 98, 255, 0.05)';
          if (typeof ctx.fillRect === 'function') {
            ctx.fillRect(visLineStartX, boxTop, drawBoxW, boxH);
          }
          if (settings.showBoxBorder) {
            ctx.strokeStyle = settings.boxBorderColor || '#2962FF';
            ctx.lineWidth = 1;
            if (typeof ctx.strokeRect === 'function') {
              ctx.strokeRect(visLineStartX, boxTop, drawBoxW, boxH);
            } else if (typeof ctx.stroke === 'function') {
              ctx.stroke();
            }
          }
        }

        // Draw Histogram Rows
        if (settings.showVolumeProfile ?? true) {
          const isRight = settings.placement === 'right';
          // Skip row loop entirely if histogram band itself is off-screen horizontally
          const histLeft = isRight ? endX - maxBarW : startX;
          const histRight = isRight ? endX : startX + maxBarW;

          if (histRight >= -4 && histLeft <= w + 4) {
            const halfStep = res.priceStep * 0.5;
            const volMode = settings.volumeMode ?? 'up_down';
            let maxAbsRowDelta = 1e-9;
            if (volMode === 'delta') {
              for (const r of res.rows) {
                const ad = Math.abs(r.buyVolume - r.sellVolume);
                if (ad > maxAbsRowDelta) maxAbsRowDelta = ad;
              }
            }

            const useSmoothed =
              institutionalMode && smoothingStrength > 0 && res.maxSmoothedVolume > 0;
            const barDenom = useSmoothed ? res.maxSmoothedVolume : res.maxRowVolume;

            for (const row of res.rows) {
              const yCenter = controller.priceToCoordinate(row.price);
              if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -10 || yCenter > h + 10) {
                continue;
              }

              const yTop = controller.priceToCoordinate(row.price + halfStep) ?? yCenter - 2;
              const yBot = controller.priceToCoordinate(row.price - halfStep) ?? yCenter + 2;
              const barTop = Math.min(yTop, yBot);
              const barH = Math.max(1, Math.abs(yBot - yTop) - 0.5);

              let alpha = row.inValueArea
                ? (settings.valueAreaOpacity ?? 0.65)
                : (settings.outsideValueAreaOpacity ?? 0.22);
              if (institutionalMode) {
                if (row.nodeType === 'hvn' || row.isPoc) {
                  alpha = Math.min(0.95, alpha * 1.25);
                } else if (row.nodeType === 'lvn') {
                  alpha = Math.min(alpha, 0.16);
                } else if (!row.inValueArea && row.zScore < 0.35) {
                  alpha = Math.min(alpha, 0.12);
                }
              }

              const upCol = row.inValueArea
                ? (settings.vaUpColor || settings.upVolumeColor || '#00BCD4')
                : (settings.upVolumeColor || '#00BCD4');
              const downCol = row.inValueArea
                ? (settings.vaDownColor || settings.downVolumeColor || '#E91E63')
                : (settings.downVolumeColor || '#E91E63');

              const effVol = useSmoothed ? row.smoothedVolume : row.totalVolume;
              let drawnBarW = 0;

              ctx.globalAlpha = alpha;
              if (typeof ctx.fillRect === 'function') {
                if (volMode === 'delta') {
                  const rowDelta = row.buyVolume - row.sellVolume;
                  drawnBarW = Math.max(1, (Math.abs(rowDelta) / maxAbsRowDelta) * maxBarW);
                  const barX = isRight ? endX - drawnBarW : startX;
                  ctx.fillStyle = rowDelta >= 0 ? upCol : downCol;
                  ctx.fillRect(barX, barTop, drawnBarW, barH);
                } else if (volMode === 'total') {
                  drawnBarW = Math.max(1, (effVol / barDenom) * maxBarW);
                  const barX = isRight ? endX - drawnBarW : startX;
                  ctx.fillStyle = upCol;
                  ctx.fillRect(barX, barTop, drawnBarW, barH);
                } else {
                  drawnBarW = Math.max(1, (effVol / barDenom) * maxBarW);
                  const buyFrac = row.totalVolume > 0 ? row.buyVolume / row.totalVolume : 0.5;
                  const buyW = drawnBarW * buyFrac;
                  const sellW = drawnBarW - buyW;
                  if (isRight) {
                    const barX = endX - drawnBarW;
                    ctx.fillStyle = upCol;
                    ctx.fillRect(barX, barTop, buyW, barH);
                    ctx.fillStyle = downCol;
                    ctx.fillRect(barX + buyW, barTop, sellW, barH);
                  } else {
                    ctx.fillStyle = upCol;
                    ctx.fillRect(startX, barTop, buyW, barH);
                    ctx.fillStyle = downCol;
                    ctx.fillRect(startX + buyW, barTop, sellW, barH);
                  }
                }

                if (
                  settings.showValues &&
                  barH >= 9 &&
                  drawnBarW >= 24 &&
                  typeof ctx.fillText === 'function'
                ) {
                  const rowDelta = row.buyVolume - row.sellVolume;
                  const valText =
                    volMode === 'delta'
                      ? `${rowDelta >= 0 ? '+' : '-'}${formatVolumeProfileVolume(Math.abs(rowDelta))}`
                      : formatVolumeProfileVolume(row.totalVolume);
                  ctx.save();
                  ctx.globalAlpha = 0.9;
                  ctx.fillStyle = settings.valuesColor || (isLight ? '#131722' : '#D1D4DC');
                  ctx.font = `600 9px ${CANVAS_UI_FONT_FAMILY}`;
                  ctx.textAlign = isRight ? 'right' : 'left';
                  const labelX = isRight ? endX - 3 : startX + 3;
                  ctx.fillText(valText, labelX, barTop + barH * 0.5 + 3);
                  ctx.restore();
                }
              }
            }
            ctx.globalAlpha = 1.0;
          }
        }

        // Draw Developing POC (dPOC) & Developing Value Area (dVAH / dVAL) Step Lines
        if ((settings.showDevelopingPoc || settings.showDevelopingVa) && group.candles.length >= 2) {
          const devKey = `${groupKey}:dev`;
          let devPath = cachedDevPocRef.current.get(devKey);
          if (!devPath) {
            devPath = computeDevelopingPocPath(group.candles, {
              provider: instrument?.dataProvider,
              productType: instrument?.productType,
              pipSize: instrument?.pipSize,
              rowsLayout: settings.rowsLayout,
              rowSize: settings.rowSize,
              rowsCount: settings.rowSize,
              valueAreaPercent: settings.valueAreaPercent,
            });
            lruCacheSet(cachedDevPocRef.current, devKey, devPath, MAX_DEV_POC_CACHE_ENTRIES);
          }

          const drawStepSeries = (
            getPrice: (pt: DevelopingPocPoint) => number,
            color: string,
            lineStyle: VolumeProfileSettings['developingPocLineStyle'],
            lineWidth: number,
          ) => {
            if (!devPath || devPath.length < 2) return;
            ctx.save();
            ctx.strokeStyle = color;
            ctx.lineWidth = lineWidth;
            if (typeof ctx.setLineDash === 'function') {
              ctx.setLineDash(lineStyle === 'dashed' ? [4, 3] : lineStyle === 'dotted' ? [2, 2] : []);
            }
            ctx.beginPath();
            let started = false;
            let prevY = 0;
            for (let i = 0; i < devPath.length; i++) {
              const pt = devPath[i];
              const px = controller.timeToCoordinate(pt.timeSec);
              const py = controller.priceToCoordinate(getPrice(pt));
              if (px === null || py === null || !Number.isFinite(px) || !Number.isFinite(py)) continue;
              if (!started) {
                ctx.moveTo(px, py);
                started = true;
              } else {
                ctx.lineTo(px, prevY);
                ctx.lineTo(px, py);
              }
              prevY = py;
            }
            if (started) {
              ctx.lineTo(visLineEndX, prevY);
              ctx.stroke();
            }
            ctx.restore();
          };

          if (settings.showDevelopingVa) {
            const vaCol = settings.developingVaColor || '#00BCD4';
            drawStepSeries((p) => p.vahPrice, vaCol, settings.developingVaLineStyle, 1.1);
            drawStepSeries((p) => p.valPrice, vaCol, settings.developingVaLineStyle, 1.1);
          }
          if (settings.showDevelopingPoc) {
            drawStepSeries(
              (p) => p.pocPrice,
              settings.developingPocColor || '#FACC15',
              settings.developingPocLineStyle,
              1.35,
            );
          }
        }

        // Draw HVN / LVN Institutional Levels for this session (clamped to viewport)
        if (settings.showHvnLvn !== false && visLineEndX > visLineStartX) {
          ctx.save();
          for (const node of res.hvnNodes) {
            if (Math.abs(node.price - res.pocPrice) <= res.priceStep * 1.25) continue;
            const yn = controller.priceToCoordinate(node.price);
            if (yn === null || !Number.isFinite(yn) || yn < 4 || yn > h - 4) continue;
            ctx.strokeStyle = isLight ? 'rgba(8, 153, 129, 0.72)' : 'rgba(16, 185, 129, 0.72)';
            ctx.lineWidth = 1;
            if (typeof ctx.setLineDash === 'function') ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(visLineStartX, yn);
            ctx.lineTo(visLineEndX, yn);
            ctx.stroke();
          }
          for (const node of res.lvnNodes) {
            const yn = controller.priceToCoordinate(node.price);
            if (yn === null || !Number.isFinite(yn) || yn < 4 || yn > h - 4) continue;
            ctx.strokeStyle = isLight ? 'rgba(219, 39, 119, 0.58)' : 'rgba(244, 114, 182, 0.62)';
            ctx.lineWidth = 0.9;
            if (typeof ctx.setLineDash === 'function') ctx.setLineDash([2, 4]);
            const rawLvnX0 = settings.placement === 'right' ? endX - maxBarW : startX;
            const rawLvnX1 = settings.placement === 'right' ? endX : startX + maxBarW;
            const lvnX0 = Math.max(0, rawLvnX0);
            const lvnX1 = Math.min(w, rawLvnX1);
            if (lvnX1 <= lvnX0) continue;
            ctx.beginPath();
            ctx.moveTo(lvnX0, yn);
            ctx.lineTo(lvnX1, yn);
            ctx.stroke();
          }
          ctx.restore();
        }

        // Draw POC line for this session
        if (settings.showPoc ?? true) {
          const yPoc = controller.priceToCoordinate(res.pocPrice);
          if (yPoc !== null && yPoc >= 0 && yPoc <= h) {
            const pocEndX =
              settings.extendPocRight || settings.extendRight ? w : visLineEndX;
            if (pocEndX > visLineStartX) {
              ctx.save();
              ctx.strokeStyle = settings.pocColor || '#FACC15';
              ctx.lineWidth = 1.5;
              if (typeof ctx.setLineDash === 'function') {
                if (settings.pocLineStyle === 'dashed') ctx.setLineDash([4, 4]);
                else if (settings.pocLineStyle === 'dotted') ctx.setLineDash([2, 2]);
                else ctx.setLineDash([]);
              }

              ctx.beginPath();
              ctx.moveTo(visLineStartX, yPoc);
              ctx.lineTo(pocEndX, yPoc);
              ctx.stroke();
              ctx.restore();
            }
          }
        }

        // Draw VAH line
        if (settings.showVah) {
          const yVah = controller.priceToCoordinate(res.vahPrice);
          if (yVah !== null && yVah >= 0 && yVah <= h) {
            const vahEndX = settings.extendRight ? w : visLineEndX;
            if (vahEndX > visLineStartX) {
              ctx.save();
              ctx.strokeStyle = settings.vahColor || '#38BDF8';
              ctx.lineWidth = 1.25;
              if (typeof ctx.setLineDash === 'function') {
                ctx.setLineDash(
                  settings.vahLineStyle === 'solid'
                    ? []
                    : settings.vahLineStyle === 'dotted'
                      ? [2, 2]
                      : [4, 4],
                );
              }
              ctx.beginPath();
              ctx.moveTo(visLineStartX, yVah);
              ctx.lineTo(vahEndX, yVah);
              ctx.stroke();
              ctx.restore();
            }
          }
        }

        // Draw VAL line
        if (settings.showVal) {
          const yVal = controller.priceToCoordinate(res.valPrice);
          if (yVal !== null && yVal >= 0 && yVal <= h) {
            const valEndX = settings.extendRight ? w : visLineEndX;
            if (valEndX > visLineStartX) {
              ctx.save();
              ctx.strokeStyle = settings.valColor || '#38BDF8';
              ctx.lineWidth = 1.25;
              if (typeof ctx.setLineDash === 'function') {
                ctx.setLineDash(
                  settings.valLineStyle === 'solid'
                    ? []
                    : settings.valLineStyle === 'dotted'
                      ? [2, 2]
                      : [4, 4],
                );
              }
              ctx.beginPath();
              ctx.moveTo(visLineStartX, yVal);
              ctx.lineTo(valEndX, yVal);
              ctx.stroke();
              ctx.restore();
            }
          }
        }
      }

      // Draw crisp POC / VAH / VAL level micro-pills on the rightmost visible periodic profile
      const placedRightLabelYs: number[] = [];
      if (
        mode === 'periodic' &&
        settings.showLabels !== false &&
        lastVisibleGroupMeta &&
        lastVisibleGroupMeta.boxW >= 28 &&
        typeof ctx.fillText === 'function'
      ) {
        const { res: lRes, endX: lEndX } = lastVisibleGroupMeta;
        const labelRightX = Math.min(w - 6, lEndX - 4);
        const tryDrawLevelPill = (tag: string, price: number, color: string) => {
          const y = controller.priceToCoordinate(price);
          if (y === null || !Number.isFinite(y) || y < 20 || y > h - 8) return;
          if (placedRightLabelYs.some((py) => Math.abs(py - y) < 16)) return;
          placedRightLabelYs.push(y);
          drawPricePill(`${tag} ${price.toFixed(prec)}`, labelRightX, y, color);
        };
        if (settings.showPoc ?? true) {
          tryDrawLevelPill('POC', lRes.pocPrice, settings.pocColor || '#FACC15');
        }
        if (settings.showVah) {
          tryDrawLevelPill('VAH', lRes.vahPrice, settings.vahColor || '#A855F7');
        }
        if (settings.showVal) {
          tryDrawLevelPill('VAL', lRes.valPrice, settings.valColor || '#A855F7');
        }
      }

      // 2-Stage O(K) Naked POC (nPOC) Untested Rays from prior completed periods
      if (settings.showNakedPoc !== false && groupedSessions.length >= 2) {
        const completedCount = groupedSessions.length - 1;
        const lookbackCap =
          mode === 'periodic'
            ? Math.min(40, Math.max(15, settings.maxPeriods || 30))
            : 15;
        const startGroupIdx = Math.max(0, completedCount - lookbackCap);
        const firstPrior = groupedSessions[startGroupIdx];
        const lastPrior = groupedSessions[completedCount - 1];
        const lastPriorCandle = lastPrior?.candles[lastPrior.candles.length - 1];

        // Stage A key: ONLY changes when completed prior periods or settings/candleCount change (NOT on live tick price moves!)
        const priorBaseKey = `${mode}:${selectedPeriod}:${settings.periodMultiplier ?? 1}:${settings.periodBoundary ?? 'auto'}:${settings.maxPeriods ?? 20}:${completedCount}:${firstPrior?.id ?? ''}:${lastPrior?.id ?? ''}:${lastPrior?.candles.length ?? 0}:${lastPriorCandle?.close ?? 0}:${candles.length}:${candles[0]?.openTimeMs ?? 0}:${fpSize}:${settings.rowsLayout ?? 'number_of_rows'}:${settings.rowSize}:${settings.volumeMode ?? 'up_down'}:${settings.valueAreaPercent}:${smoothingStrength}:${hvnZThreshold}:${lvnZThreshold}:${instrument?.symbol ?? ''}`;

        let nakedPocs = cachedNakedPocsRef.current;

        if (priorBaseKey !== lastPriorNpocBaseKeyRef.current) {
          const priorSessions: Array<{
            id: string;
            pocPrice: number;
            pocVolume: number;
            endTimeMs: number;
          }> = [];
          for (let gi = startGroupIdx; gi < completedCount; gi++) {
            const g = groupedSessions[gi];
            if (!g.candles.length) continue;
            const lastC = g.candles[g.candles.length - 1];
            const gk = buildGroupCacheKey(g, fpSize, settings, instrument);
            let cached = cachedGroupProfilesRef.current.get(gk) ?? null;
            if (!cached) {
              cached = computeVolumeProfile(g.candles, {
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
              if (cached) {
                lruCacheSet(cachedGroupProfilesRef.current, gk, cached, MAX_PROFILE_CACHE_ENTRIES);
              }
            }
            if (cached && Number.isFinite(cached.pocPrice)) {
              priorSessions.push({
                id: g.id,
                pocPrice: cached.pocPrice,
                pocVolume: cached.pocVolume,
                endTimeMs: lastC.openTimeMs,
              });
            }
          }
          nakedPocs = computeNakedPocLevels(priorSessions, candles);
          cachedNakedPocsRef.current = nakedPocs;
          lastPriorNpocBaseKeyRef.current = priorBaseKey;
        } else if (lastCAll && nakedPocs.length > 0) {
          // Stage B: O(K) live-candle mitigation test (zero full-history scan on live ticks!)
          const liveLow = lastCAll.low;
          const liveHigh = lastCAll.high;
          const liveMs = lastCAll.openTimeMs;
          for (let i = 0; i < nakedPocs.length; i++) {
            const np = nakedPocs[i];
            if (!np.mitigated && liveMs > np.startTimeMs && liveLow <= np.price && liveHigh >= np.price) {
              np.mitigated = true;
              np.mitigatedTimeMs = liveMs;
            }
          }
        }

        if (nakedPocs.length > 0) {
          // Resolve visible time window so off-screen FUTURE nPOCs never leak backwards into historical views
          const visRange =
            typeof controller.getSourceCandleVisibleRange === 'function'
              ? controller.getSourceCandleVisibleRange()
              : null;
          const lastVisIdx =
            visRange && Number.isFinite(visRange.to)
              ? Math.max(0, Math.min(candles.length - 1, Math.ceil(visRange.to)))
              : candles.length - 1;
          const lastVisibleMs = candles[lastVisIdx]?.openTimeMs ?? Infinity;

          ctx.save();
          for (const npoc of nakedPocs) {
            if (npoc.mitigated) continue;
            if (npoc.startTimeMs > lastVisibleMs) continue;
            const yNpoc = controller.priceToCoordinate(npoc.price);
            if (yNpoc === null || !Number.isFinite(yNpoc) || yNpoc < 4 || yNpoc > h - 4) continue;
            const xStartRaw = controller.timeToCoordinate(Math.floor(npoc.startTimeMs / 1000));
            const xStart =
              xStartRaw !== null && Number.isFinite(xStartRaw) ? Math.max(0, xStartRaw) : 0;
            if (xStart >= w) continue;

            ctx.strokeStyle = settings.pocColor || '#FACC15';
            ctx.globalAlpha = 0.72;
            ctx.lineWidth = 1.2;
            if (typeof ctx.setLineDash === 'function') ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.moveTo(xStart, yNpoc);
            ctx.lineTo(w, yNpoc);
            ctx.stroke();

            if (
              settings.showLabels &&
              typeof ctx.fillText === 'function' &&
              placedRightLabelYs.every((py) => Math.abs(py - yNpoc) >= 16)
            ) {
              placedRightLabelYs.push(yNpoc);
              ctx.globalAlpha = 1;
              drawPricePill(`nPOC ${npoc.price.toFixed(prec)}`, w - 6, yNpoc, settings.pocColor || '#FACC15');
            }
          }
          ctx.restore();
        }
      }

      lastBoundsRef.current = computedBoxes;
      onBoundsCalculated?.(computedBoxes);
    },
    [
      appTheme,
      candles,
      controllerRef,
      effectiveMarketMode,
      footprintCandlesMapRef,
      groupedSessions,
      instrument,
      isEnabled,
      isHidden,
      isLight,
      mode,
      onBoundsCalculated,
      plotBounds.height,
      plotBounds.width,
      settings,
      timeframe,
    ],
  );

  const drawOverlayRef = useRef(drawOverlay);
  drawOverlayRef.current = drawOverlay;

  useImperativeHandle(
    ref,
    () => ({
      requestDraw: () => {
        drawOverlayRef.current(false);
      },
    }),
    [],
  );

  useEffect(() => {
    drawOverlay(true);
  }, [drawOverlay, svgTick]);

  // Clear stale bounding boxes when profile is disabled, hidden, or unmounted
  useEffect(() => {
    if (!isEnabled || isHidden) {
      lastDrawSigRef.current = '';
      if (lastBoundsRef.current.length > 0) {
        lastBoundsRef.current = [];
        onBoundsCalculated?.([]);
      }
    }
  }, [isEnabled, isHidden, onBoundsCalculated]);

  // Release GPU canvas backing store and caches cleanly on unmount
  useEffect(() => {
    return () => {
      const c = canvasRef.current;
      if (c) {
        c.width = 0;
        c.height = 0;
      }
      cachedGroupProfilesRef.current.clear();
      cachedDevPocRef.current.clear();
      cachedNakedPocsRef.current = [];
      lastPriorNpocBaseKeyRef.current = '';
      lastDrawSigRef.current = '';
      if (lastBoundsRef.current.length > 0) {
        lastBoundsRef.current = [];
        onBoundsCalculated?.([]);
      }
    };
  }, [onBoundsCalculated]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller || !isEnabled || isHidden) return;
    let rafId = 0;
    let lastViewportSig = '';
    const schedule = () => {
      if (rafId !== 0) return;
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          drawOverlayRef.current(false);
        });
      } else {
        drawOverlayRef.current(false);
      }
    };
    const unsubRange = controller.subscribeVisibleRangeChange(() => {
      lastViewportSig = controller.getViewportSyncSignature?.() ?? '';
      schedule();
    });
    const unsubPaint =
      typeof controller.subscribeAfterPaint === 'function'
        ? controller.subscribeAfterPaint(() => {
            const sig = controller.getViewportSyncSignature?.() ?? '';
            if (sig && sig !== lastViewportSig) {
              lastViewportSig = sig;
              schedule();
            }
          })
        : () => {};
    return () => {
      unsubRange();
      unsubPaint();
      if (rafId !== 0 && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [controllerRef, isEnabled, isHidden]);

  if (!isEnabled || isHidden) return null;

  return (
    <div
      data-testid={mode === 'session' ? 'session-volume-profile-overlay' : 'periodic-volume-profile-overlay'}
      style={{
        position: 'absolute',
        left: plotBounds.left,
        top: plotBounds.top,
        width: plotBounds.width,
        height: plotBounds.height,
        pointerEvents: 'none',
        zIndex: 5,
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        openFRVPSettingsModal(mode === 'periodic' ? 'pvp' : 'svp');
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
          pointerEvents: 'none',
        }}
      />
    </div>
  );
});
