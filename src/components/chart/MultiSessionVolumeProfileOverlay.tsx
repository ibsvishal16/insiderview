import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import {
  computeNakedPocLevels,
  computeVolumeProfile,
  DEFAULT_VP_HVN_Z,
  DEFAULT_VP_LVN_Z,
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
import {
  alignForexMultiHourBucketOpenMs,
  getForexNyTradingDayStartMs,
  isForexNyInstrument,
} from '../../utils/timeframe';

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

export function getTimeframeDurationMinutes(tf: string = '1D'): number {
  const trimmed = tf.trim();
  if (trimmed.endsWith('M')) {
    return (parseInt(trimmed, 10) || 1) * 43200;
  }
  const clean = trimmed.toLowerCase();
  if (clean.endsWith('mo')) {
    return (parseInt(clean, 10) || 1) * 43200;
  }
  if (clean.endsWith('s')) {
    const sec = parseInt(clean, 10) || 1;
    return sec / 60;
  }
  if (clean.endsWith('m')) {
    return parseInt(clean, 10) || 1;
  }
  if (clean.endsWith('h')) {
    return (parseInt(clean, 10) || 1) * 60;
  }
  if (clean.endsWith('d')) {
    return (parseInt(clean, 10) || 1) * 1440;
  }
  if (clean.endsWith('w')) {
    return (parseInt(clean, 10) || 1) * 10080;
  }
  return 1440;
}

export function getPeriodDurationMinutes(period: '1D' | '1W' | '1M' | '4h' | '1h' = '1W'): number {
  switch (period) {
    case '1h':
      return 60;
    case '4h':
      return 240;
    case '1D':
      return 1440;
    case '1W':
      return 10080;
    case '1M':
      return 43200;
    default:
      return 10080;
  }
}

export function getSessionKey(
  timestampMs: number,
  options?: { isForexNy?: boolean; isIndianMarket?: boolean },
): string {
  if (options?.isForexNy) {
    return `NY:${getForexNyTradingDayStartMs(timestampMs)}`;
  }
  if (options?.isIndianMarket) {
    // IST (+5:30) trading day boundary for NSE/BSE/MCX
    return `IST:${Math.floor((timestampMs + 5.5 * 3_600_000) / 86_400_000)}`;
  }
  // Fast integer UTC day index (zero Date object allocation per bar across 43,200 bars)
  return `D:${Math.floor(timestampMs / 86_400_000)}`;
}

function getPeriodicKey(
  timestampMs: number,
  period: '1D' | '1W' | '1M' | '4h' | '1h' = '1W',
  isForexNy = false,
  isIndianMarket = false,
): string {
  if (period === '1h') {
    return `H1:${Math.floor(timestampMs / 3_600_000)}`;
  }
  if (period === '4h') {
    const bucketOpen = isForexNy
      ? alignForexMultiHourBucketOpenMs(timestampMs, 14_400_000)
      : Math.floor(timestampMs / 14_400_000) * 14_400_000;
    return `H4:${bucketOpen}`;
  }
  if (period === '1D') {
    return getSessionKey(timestampMs, { isForexNy, isIndianMarket });
  }
  if (period === '1W') {
    // Unix epoch 1970-01-01 was a Thursday (+3 days from Monday)
    const utcDayIdx = Math.floor(timestampMs / 86_400_000);
    const isoWeekIdx = Math.floor((utcDayIdx + 3) / 7);
    return `W:${isoWeekIdx}`;
  }
  const d = new Date(timestampMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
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
    timeframe = '1D',
    svgTick,
    onBoundsCalculated,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const cachedGroupProfilesRef = useRef<Map<string, VolumeProfileResult>>(new Map());
  const lastNakedPocKeyRef = useRef<string>('');
  const cachedNakedPocsRef = useRef<ReturnType<typeof computeNakedPocLevels>>([]);

  const isEnabled = settings.enabled;

  const groupedSessions = useMemo<CandleSessionGroup[]>(() => {
    if (!isEnabled || !candles || candles.length === 0) return [];
    const selectedPeriod = settings.period ?? '1W';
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
    const groupsMap = new Map<string, CanonicalCandle[]>();
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const key =
        mode === 'session'
          ? getSessionKey(c.openTimeMs, { isForexNy, isIndianMarket })
          : getPeriodicKey(c.openTimeMs, selectedPeriod, isForexNy, isIndianMarket);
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
    return out;
  }, [isEnabled, candles, mode, settings.period, instrument]);

  const drawOverlay = useCallback(() => {
    const canvas = canvasRef.current;
    const controller = controllerRef.current;
    if (!canvas || !controller || !isEnabled || plotBounds.width <= 0 || plotBounds.height <= 0) {
      onBoundsCalculated?.([]);
      return;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const w = plotBounds.width;
    const h = plotBounds.height;
    const targetW = Math.max(1, Math.round(w * dpr));
    const targetH = Math.max(1, Math.round(h * dpr));

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (!candles || candles.length === 0) {
      onBoundsCalculated?.([]);
      return;
    }

    // 0. Timeframe hierarchy gate:
    // Session Volume Profile = Daily sessions, only visible on lower timeframe (< 1D)
    // Periodic Volume Profile = Period sessions, only visible on lower timeframe (< selected period)
    const currentTfMin = getTimeframeDurationMinutes(timeframe);
    if (mode === 'session') {
      if (currentTfMin >= 1440) {
        onBoundsCalculated?.([]);
        return;
      }
    } else {
      const selectedPeriod = settings.period ?? '1W';
      const periodMin = getPeriodDurationMinutes(selectedPeriod);
      if (currentTfMin >= periodMin) {
        onBoundsCalculated?.([]);
        return;
      }
    }

    const groups = groupedSessions;

    const computedBoxes: Array<{ startX: number; endX: number; top: number; bottom: number }> = [];

    // 2. Iterate each group and render volume profile within its coordinate bounds
    for (const group of groups) {
      if (group.candles.length === 0) continue;
      const firstC = group.candles[0];
      const lastC = group.candles[group.candles.length - 1];

      const t0 = Math.floor(firstC.openTimeMs / 1000);
      const t1 = Math.floor(lastC.openTimeMs / 1000);

      const x0 = controller.timeToCoordinate(t0);
      const x1 = controller.timeToCoordinate(t1);

      if (x0 === null || x1 === null) continue;

      const barSpacing = controller.getBarSpacing();
      const halfBar = Math.max(2, barSpacing * 0.5);
      const startX = Math.min(x0, x1) - halfBar;
      const endX = Math.max(x0, x1) + halfBar;
      const boxW = Math.max(8, endX - startX);

      // Skip groups completely outside visible canvas
      if (endX < -150 || startX > w + 150) continue;

      const candleCount = group.candles.length;
      const lastGroupCandle = candleCount > 0 ? group.candles[candleCount - 1] : null;
      const smoothingStrength = settings.smoothingStrength ?? 3;
      const institutionalMode = settings.institutionalMode !== false;
      const hvnZThreshold = settings.hvnZThreshold ?? DEFAULT_VP_HVN_Z;
      const lvnZThreshold = settings.lvnZThreshold ?? DEFAULT_VP_LVN_Z;
      const fpSize = footprintCandlesMapRef?.current?.size ?? 0;
      const groupKey = `${group.id}:${candleCount}:${lastGroupCandle?.close}:${fpSize}:${settings.rowsLayout ?? 'number_of_rows'}:${settings.rowSize}:${settings.volumeMode ?? 'up_down'}:${settings.valueAreaPercent}:${smoothingStrength}:${hvnZThreshold}:${lvnZThreshold}:${instrument?.symbol ?? ''}:${instrument?.pipSize ?? ''}`;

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
          if (cachedGroupProfilesRef.current.size > 500) {
            cachedGroupProfilesRef.current.clear();
          }
          cachedGroupProfilesRef.current.set(groupKey, res);
        }
      }

      if (!res || res.rows.length === 0 || res.maxRowVolume <= 0) continue;

      const widthPct = Math.max(10, Math.min(100, settings.widthPercent ?? 30));
      const maxBarW = Math.max(8, boxW * (widthPct / 100));

      const yHigh = controller.priceToCoordinate(res.highPrice);
      const yLow = controller.priceToCoordinate(res.lowPrice);
      const boxTop = yHigh !== null && yLow !== null ? Math.min(yHigh, yLow) : 0;
      const boxH = yHigh !== null && yLow !== null ? Math.max(10, Math.abs(yLow - yHigh)) : h;

      computedBoxes.push({
        startX,
        endX,
        top: boxTop,
        bottom: boxTop + boxH,
      });

      // Draw session histogram box background
      if (settings.showHistogramBox) {
        ctx.fillStyle = settings.histogramBoxColor || 'rgba(41, 98, 255, 0.05)';
        if (typeof ctx.fillRect === 'function') {
          ctx.fillRect(startX, boxTop, boxW, boxH);
        }
        if (settings.showBoxBorder) {
          ctx.strokeStyle = settings.boxBorderColor || '#2962FF';
          ctx.lineWidth = 1;
          if (typeof ctx.strokeRect === 'function') {
            ctx.strokeRect(startX, boxTop, boxW, boxH);
          } else if (typeof ctx.stroke === 'function') {
            ctx.stroke();
          }
        }
      }

      // Draw Histogram Rows
      if (settings.showVolumeProfile ?? true) {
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

          const useSmoothed = institutionalMode && smoothingStrength > 0 && res.maxSmoothedVolume > 0;
          const effVol = useSmoothed ? row.smoothedVolume : row.totalVolume;
          const barDenom = useSmoothed ? res.maxSmoothedVolume : res.maxRowVolume;

          ctx.globalAlpha = alpha;
          if (typeof ctx.fillRect === 'function') {
            if (volMode === 'delta') {
              const rowDelta = row.buyVolume - row.sellVolume;
              const deltaW = Math.max(1, (Math.abs(rowDelta) / maxAbsRowDelta) * maxBarW);
              const barX = isRight ? startX + boxW - deltaW : startX;
              ctx.fillStyle = rowDelta >= 0 ? upCol : downCol;
              ctx.fillRect(barX, barTop, deltaW, barH);
            } else if (volMode === 'total') {
              const barW = Math.max(1, (effVol / barDenom) * maxBarW);
              const barX = isRight ? startX + boxW - barW : startX;
              ctx.fillStyle = upCol;
              ctx.fillRect(barX, barTop, barW, barH);
            } else {
              const barW = Math.max(1, (effVol / barDenom) * maxBarW);
              const buyFrac = row.totalVolume > 0 ? row.buyVolume / row.totalVolume : 0.5;
              const buyW = barW * buyFrac;
              const sellW = barW - buyW;
              if (isRight) {
                const barX = startX + boxW - barW;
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
          }
        }
        ctx.globalAlpha = 1.0;
      }

      // Draw HVN / LVN Institutional Levels for this session
      if (settings.showHvnLvn !== false) {
        ctx.save();
        for (const node of res.hvnNodes) {
          if (Math.abs(node.price - res.pocPrice) <= res.priceStep * 1.25) continue;
          const yn = controller.priceToCoordinate(node.price);
          if (yn === null || !Number.isFinite(yn) || yn < 4 || yn > h - 4) continue;
          ctx.strokeStyle = 'rgba(16, 185, 129, 0.72)';
          ctx.lineWidth = 1;
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(startX, yn);
          ctx.lineTo(startX + boxW, yn);
          ctx.stroke();
        }
        for (const node of res.lvnNodes) {
          const yn = controller.priceToCoordinate(node.price);
          if (yn === null || !Number.isFinite(yn) || yn < 4 || yn > h - 4) continue;
          ctx.strokeStyle = 'rgba(244, 114, 182, 0.62)';
          ctx.lineWidth = 0.9;
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([2, 4]);
          ctx.beginPath();
          const lvnX0 = settings.placement === 'right' ? startX + boxW - maxBarW : startX;
          const lvnX1 = settings.placement === 'right' ? startX + boxW : startX + maxBarW;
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
          ctx.save();
          ctx.strokeStyle = settings.pocColor || '#FACC15';
          ctx.lineWidth = 1.5;
          if (settings.pocLineStyle === 'dashed') ctx.setLineDash([4, 4]);
          else if (settings.pocLineStyle === 'dotted') ctx.setLineDash([2, 2]);
          else ctx.setLineDash([]);

          ctx.beginPath();
          ctx.moveTo(startX, yPoc);
          ctx.lineTo(startX + boxW, yPoc);
          ctx.stroke();
          ctx.restore();
        }
      }

      // Draw VAH line
      if (settings.showVah) {
        const yVah = controller.priceToCoordinate(res.vahPrice);
        if (yVah !== null && yVah >= 0 && yVah <= h) {
          ctx.save();
          ctx.strokeStyle = settings.vahColor || '#38BDF8';
          ctx.lineWidth = 1.25;
          if (typeof ctx.setLineDash === 'function') {
            ctx.setLineDash(
              settings.vahLineStyle === 'solid' ? [] : settings.vahLineStyle === 'dotted' ? [2, 2] : [4, 4],
            );
          }
          ctx.beginPath();
          ctx.moveTo(startX, yVah);
          ctx.lineTo(settings.extendRight ? w : startX + boxW, yVah);
          ctx.stroke();
          ctx.restore();
        }
      }

      // Draw VAL line
      if (settings.showVal) {
        const yVal = controller.priceToCoordinate(res.valPrice);
        if (yVal !== null && yVal >= 0 && yVal <= h) {
          ctx.save();
          ctx.strokeStyle = settings.valColor || '#38BDF8';
          ctx.lineWidth = 1.25;
          if (typeof ctx.setLineDash === 'function') {
            ctx.setLineDash(
              settings.valLineStyle === 'solid' ? [] : settings.valLineStyle === 'dotted' ? [2, 2] : [4, 4],
            );
          }
          ctx.beginPath();
          ctx.moveTo(startX, yVal);
          ctx.lineTo(settings.extendRight ? w : startX + boxW, yVal);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // Draw Naked POC (nPOC) Untested Rays from prior completed sessions (cached per candle/settings key)
    if (settings.showNakedPoc !== false && groupedSessions.length >= 2) {
      const smoothingStrength = settings.smoothingStrength ?? 3;
      const hvnZThreshold = settings.hvnZThreshold ?? DEFAULT_VP_HVN_Z;
      const lvnZThreshold = settings.lvnZThreshold ?? DEFAULT_VP_LVN_Z;
      const fpSize = footprintCandlesMapRef?.current?.size ?? 0;
      const lastCAll = candles[candles.length - 1];
      const npocKey = `${mode}:${groupedSessions.length}:${candles.length}:${lastCAll?.openTimeMs}:${lastCAll?.close}:${fpSize}:${settings.rowsLayout ?? 'number_of_rows'}:${settings.rowSize}:${settings.valueAreaPercent}:${smoothingStrength}:${instrument?.symbol ?? ''}`;
      let nakedPocs = cachedNakedPocsRef.current;

      if (npocKey !== lastNakedPocKeyRef.current) {
        const priorSessions: Array<{ id: string; pocPrice: number; pocVolume: number; endTimeMs: number }> = [];
        const startGroupIdx = Math.max(0, groupedSessions.length - 15);
        for (let gi = startGroupIdx; gi < groupedSessions.length - 1; gi++) {
          const g = groupedSessions[gi];
          if (!g.candles.length) continue;
          const lastC = g.candles[g.candles.length - 1];
          const gk = `${g.id}:${g.candles.length}:${lastC.close}:${fpSize}:${settings.rowsLayout ?? 'number_of_rows'}:${settings.rowSize}:${settings.volumeMode ?? 'up_down'}:${settings.valueAreaPercent}:${smoothingStrength}:${hvnZThreshold}:${lvnZThreshold}:${instrument?.symbol ?? ''}:${instrument?.pipSize ?? ''}`;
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
              cachedGroupProfilesRef.current.set(gk, cached);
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
        lastNakedPocKeyRef.current = npocKey;
      }

      if (nakedPocs.length > 0) {
        const prec = instrument?.pricePrecision ?? 2;
        ctx.save();
        const placedNpocYs: number[] = [];
        for (const npoc of nakedPocs) {
          if (npoc.mitigated) continue;
          const yNpoc = controller.priceToCoordinate(npoc.price);
          if (yNpoc === null || !Number.isFinite(yNpoc) || yNpoc < 4 || yNpoc > h - 4) continue;
          const xStartRaw = controller.timeToCoordinate(Math.floor(npoc.startTimeMs / 1000));
          const xStart = xStartRaw !== null && Number.isFinite(xStartRaw) ? Math.max(0, xStartRaw) : 0;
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
            placedNpocYs.every((py) => Math.abs(py - yNpoc) >= 12)
          ) {
            placedNpocYs.push(yNpoc);
            ctx.globalAlpha = 0.92;
            ctx.fillStyle = settings.pocColor || '#FACC15';
            ctx.font = '600 9.5px "Inter", -apple-system, system-ui, sans-serif';
            ctx.textAlign = 'right';
            ctx.fillText(`nPOC ${npoc.price.toFixed(prec)}`, w - 6, yNpoc - 3);
          }
        }
        ctx.restore();
      }
    }

    onBoundsCalculated?.(computedBoxes);
  }, [
    candles,
    controllerRef,
    footprintCandlesMapRef,
    groupedSessions,
    instrument,
    isEnabled,
    mode,
    onBoundsCalculated,
    plotBounds.height,
    plotBounds.width,
    settings,
    timeframe,
  ]);

  const drawOverlayRef = useRef(drawOverlay);
  drawOverlayRef.current = drawOverlay;

  useImperativeHandle(
    ref,
    () => ({
      requestDraw: () => {
        drawOverlayRef.current();
      },
    }),
    [],
  );

  useEffect(() => {
    drawOverlay();
  }, [drawOverlay, svgTick]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller || !isEnabled) return;
    let rafId = 0;
    let lastViewportSig = '';
    const schedule = () => {
      if (rafId !== 0) return;
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          drawOverlayRef.current();
        });
      } else {
        drawOverlayRef.current();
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
  }, [controllerRef, isEnabled]);

  if (!isEnabled || settings.hidden) return null;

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
        openFRVPSettingsModal('svp');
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
