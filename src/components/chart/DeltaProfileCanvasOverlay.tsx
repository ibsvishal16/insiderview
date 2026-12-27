import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Eye, EyeOff, Maximize2, Minus, Settings } from 'lucide-react';
import { SolidTrashIcon } from '../icons/SolidTrashIcon';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { getSessionDayKey } from '../../chart-engine/cvd';
import {
  computeDeltaProfileFromFootprintCandles,
  formatDeltaProfileVolume,
  type DeltaProfileResult,
} from '../../chart-engine/delta-profile';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type {
  AppThemeId,
  CanonicalCandle,
  DeltaProfileSettings,
  FootprintCandle,
  Instrument,
} from '../../types/market';
import { getPeriodDurationMinutes, getTimeframeDurationMinutes } from '../../utils/periodicVolumeProfile';
import {
  alignForexMultiHourBucketOpenMs,
  computeReplayCutoffTimestampMs,
  isForexNyInstrument,
  type CandleCountdownMarketContext,
} from '../../utils/timeframe';

export interface DeltaProfileCanvasHandle {
  requestDraw: (fromAfterPaint?: boolean) => void;
}

export interface DeltaProfileCanvasOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
  footprintCandlesMapRef: React.MutableRefObject<Map<number, FootprintCandle>>;
  instrument: Instrument | null;
  settings: DeltaProfileSettings;
  appTheme: AppThemeId;
  timeframe?: string;
  svgTick?: number;
  onUpdateSettings?: (partial: Partial<DeltaProfileSettings>) => void;
  onToggleOff?: () => void;
  hudPortalContainer?: HTMLDivElement | null;
}

interface DeltaCandleGroup {
  id: string;
  candles: CanonicalCandle[];
}

function getPeriodicBucketKey(
  timestampMs: number,
  period: '1h' | '4h' | '1D' | '1W',
  sessionTimezone?: string,
  provider?: string,
  marketContext?: CandleCountdownMarketContext | null,
): string {
  if (period === '1h') return `H1:${Math.floor(timestampMs / 3_600_000)}`;
  if (period === '4h') {
    const bucketOpen = isForexNyInstrument(marketContext ?? (provider ? { provider } : null))
      ? alignForexMultiHourBucketOpenMs(timestampMs, 14_400_000)
      : Math.floor(timestampMs / 14_400_000) * 14_400_000;
    return `H4:${bucketOpen}`;
  }
  if (period === '1D') return `D:${getSessionDayKey(timestampMs, sessionTimezone, provider)}`;
  const utcDayIdx = Math.floor(timestampMs / 86_400_000);
  return `W:${Math.floor((utcDayIdx + 3) / 7)}`;
}

export const DeltaProfileCanvasOverlay = forwardRef<
  DeltaProfileCanvasHandle,
  DeltaProfileCanvasOverlayProps
>(function DeltaProfileCanvasOverlay(
  {
    controllerRef,
    plotBounds,
    candles,
    footprintCandlesMapRef,
    instrument,
    settings,
    appTheme,
    timeframe = '15m',
    svgTick,
    onUpdateSettings,
    onToggleOff,
    hudPortalContainer,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const selectedIndicatorId = useAppStore((s) => s.selectedIndicatorId);
  const setSelectedIndicatorId = useAppStore((s) => s.setSelectedIndicatorId);
  const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);
  const setSelectedVolumeProfileId = useAppStore((s) => s.setSelectedVolumeProfileId);
  const isVdpSelected = selectedIndicatorId === '__overlay:vdp';
  const [hudResult, setHudResult] = useState<DeltaProfileResult | null>(null);
  const [isHudMinimized, setIsHudMinimized] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('insiderview.deltaProfileHudMinimized') === '1';
    } catch {
      return false;
    }
  });
  const toggleHudMinimized = useCallback(() => {
    setIsHudMinimized((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('insiderview.deltaProfileHudMinimized', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);
  const [frameTick, setFrameTick] = useState(0);
  const [fetchedFpMap, setFetchedFpMap] = useState<Map<number, FootprintCandle>>(() => new Map());
  const loadedFpKeyRef = useRef<string>('');

  const openDeltaProfileSettingsModal = useAppStore((s) => s.openDeltaProfileSettingsModal);
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const replayCutoffMs = useMemo(
    () => computeReplayCutoffTimestampMs(candles, isReplayActive, timeframe),
    [candles, isReplayActive, timeframe],
  );
  const isEnabled = Boolean(settings.enabled);
  const isDark = appTheme !== 'light';

  const lastVisibleKeyRef = useRef<string>('');
  const cachedVisibleProfileRef = useRef<DeltaProfileResult | null>(null);
  const cachedGroupProfilesRef = useRef<Map<string, DeltaProfileResult>>(new Map());
  const lastHudResultRef = useRef<DeltaProfileResult | null>(null);
  const fetchedFpOwnerKeyRef = useRef<string>('');
  const singlePassActiveRef = useRef<boolean>(false);
  const inRenderHookRef = useRef<boolean>(false);

  const scheduleHudUpdate = useCallback((next: DeltaProfileResult | null) => {
    if (lastHudResultRef.current === next) return;
    lastHudResultRef.current = next;
    if (inRenderHookRef.current) {
      queueMicrotask(() => {
        setHudResult(next);
      });
    } else {
      setHudResult(next);
    }
  }, []);

  // Automatically hydrate real Footprint trade clusters in the background when enabled on supported exchanges.
  // Clears stale cross-symbol clusters immediately on instrument/timeframe/replay change, and avoids
  // per-step replay IPC storms by fetching once per (instrument, timeframe) and slicing locally.
  useEffect(() => {
    const ownerKey = `${instrument?.id ?? ''}::${timeframe}`;
    if (fetchedFpOwnerKeyRef.current !== ownerKey) {
      fetchedFpOwnerKeyRef.current = ownerKey;
      setFetchedFpMap(new Map());
      lastVisibleKeyRef.current = '';
      cachedVisibleProfileRef.current = null;
      cachedGroupProfilesRef.current.clear();
      loadedFpKeyRef.current = '';
    }
    if (!isEnabled || !instrument) return;
    const prov = (instrument.dataProvider || '').toUpperCase();
    const supportsOrderflow =
      prov.includes('BINANCE') || prov.includes('COINDCX') || prov === 'FYERS';
    if (!supportsOrderflow || typeof backendClient.fetchFootprintClusters !== 'function') {
      return;
    }

    const fetchKey = `${ownerKey}::${isReplayActive ? 'replay' : 'live'}`;
    if (loadedFpKeyRef.current === fetchKey) return;
    loadedFpKeyRef.current = fetchKey;

    let cancelled = false;
    void backendClient
      .fetchFootprintClusters({
        instrumentId: instrument.id,
        symbol: instrument.symbol,
        timeframe: timeframe as any,
        limit: 400,
        ...(isReplayActive && replayCutoffMs !== null ? { endTimeMs: replayCutoffMs } : {}),
      })
      ?.then((resp) => {
        if (cancelled || fetchedFpOwnerKeyRef.current !== ownerKey) return;
        const map = new Map<number, FootprintCandle>();
        if (Array.isArray(resp?.candles)) {
          for (const fc of resp.candles) {
            map.set(fc.candleOpenMs, fc);
          }
        }
        setFetchedFpMap(map);
        lastVisibleKeyRef.current = '';
        cachedGroupProfilesRef.current.clear();
      })
      ?.catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [isEnabled, instrument, timeframe, isReplayActive]);

  const scopeMode = settings.scopeMode ?? 'visible';
  const periodicInterval = settings.periodicInterval ?? '4h';
  const sessionTimezone = settings.sessionTimezone ?? 'UTC';

  const groupedCandles = useMemo<DeltaCandleGroup[]>(() => {
    if (!isEnabled || scopeMode === 'visible' || candles.length === 0) return [];
    const groupsMap = new Map<string, CanonicalCandle[]>();
    const prov = instrument?.dataProvider;
    const marketCtx: CandleCountdownMarketContext | null = instrument
      ? {
          symbol: instrument.symbol,
          provider: instrument.dataProvider,
          instrumentId: instrument.id,
          assetCategory: instrument.assetCategory,
        }
      : null;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const key =
        scopeMode === 'session'
          ? `S:${getSessionDayKey(c.openTimeMs, sessionTimezone, prov)}`
          : getPeriodicBucketKey(c.openTimeMs, periodicInterval, sessionTimezone, prov, marketCtx);
      let arr = groupsMap.get(key);
      if (!arr) {
        arr = [];
        groupsMap.set(key, arr);
      }
      arr.push(c);
    }
    const out: DeltaCandleGroup[] = [];
    for (const [id, grp] of groupsMap.entries()) {
      out.push({ id, candles: grp });
    }
    return out;
  }, [
    isEnabled,
    scopeMode,
    candles,
    sessionTimezone,
    periodicInterval,
    instrument?.dataProvider,
    instrument?.symbol,
    instrument?.id,
    instrument?.assetCategory,
  ]);

  const collectFootprintSlice = useCallback(
    (sliceCandles: readonly CanonicalCandle[]): FootprintCandle[] => {
      if (sliceCandles.length === 0) return [];
      const liveMap = footprintCandlesMapRef.current;
      const expectedOwner = `${instrument?.id ?? ''}::${timeframe}`;
      const canUseFetched = fetchedFpMap.size > 0 && fetchedFpOwnerKeyRef.current === expectedOwner;
      if (liveMap.size === 0 && !canUseFetched) return [];
      const out: FootprintCandle[] = [];
      for (let i = 0; i < sliceCandles.length; i++) {
        const sc = sliceCandles[i];
        // Never leak a completed future bar's footprint onto an actively forming Replay bar
        if (sc.isComplete === false && isReplayActive) continue;
        const ms = sc.openTimeMs;
        if (replayCutoffMs !== null && ms > replayCutoffMs) continue;
        const fc = liveMap.get(ms) ?? (canUseFetched ? fetchedFpMap.get(ms) : undefined);
        if (fc && fc.levels && fc.levels.length > 0) {
          out.push(fc);
        }
      }
      return out;
    },
    [footprintCandlesMapRef, fetchedFpMap, instrument?.id, isReplayActive, replayCutoffMs, timeframe],
  );

  const renderSingleProfile = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      controller: CandlestickChartController,
      res: DeltaProfileResult,
      boxStartX: number,
      boxWidth: number,
      canvasHeight: number,
      anchorRight: boolean,
      extendRightEdgeX: number,
    ) => {
      if (!res.hasData || res.rows.length === 0) return;

      const precision = instrument?.pricePrecision ?? res.pricePrecision ?? 2;
      const step = res.priceStep ?? res.tickSize * res.ticksPerRow;
      const halfStep = step * 0.5;
      const widthPct = Math.max(10, Math.min(100, settings.widthPercent ?? 26));
      const maxBarW = Math.max(24, boxWidth * (widthPct / 100));
      const displayMode = settings.displayMode ?? 'net_delta';
      const posColor = settings.positiveColor || '#22C55E';
      const negColor = settings.negativeColor || '#EF4444';
      const baseAlpha = Math.max(0.15, Math.min(1, settings.opacity ?? 0.82));
      const vaColor = settings.vaColor || '#38BDF8';

      // 1. Shaded Absolute Delta Value Area (Δ-VAL .. Δ-VAH)
      if ((settings.showValueArea ?? true) && res.statistics.deltaVahPrice !== undefined && res.statistics.deltaValPrice !== undefined) {
        const yVah = controller.priceToCoordinate(res.statistics.deltaVahPrice + halfStep);
        const yVal = controller.priceToCoordinate(res.statistics.deltaValPrice - halfStep);
        if (yVah !== null && yVal !== null && Number.isFinite(yVah) && Number.isFinite(yVal)) {
          const topY = Math.min(yVah, yVal);
          const bandH = Math.max(2, Math.abs(yVal - yVah));
          const bandX = anchorRight ? boxStartX + boxWidth - maxBarW : boxStartX;
          ctx.save();
          ctx.fillStyle = vaColor;
          ctx.globalAlpha = 0.07;
          ctx.fillRect(bandX, topY, maxBarW, bandH);
          ctx.restore();
        }
      }

      // 2. Stacked Diagonal Imbalance Zones (>= 3 contiguous diagonal imbalances)
      if ((settings.showImbalances ?? true) && res.statistics.stackedImbalanceZones?.length) {
        for (const zone of res.statistics.stackedImbalanceZones) {
          const yHi = controller.priceToCoordinate(zone.highPrice + halfStep);
          const yLo = controller.priceToCoordinate(zone.lowPrice - halfStep);
          if (yHi === null || yLo === null) continue;
          const zTop = Math.min(yHi, yLo);
          const zH = Math.max(3, Math.abs(yLo - yHi));
          const zEndX = settings.extendRight ? extendRightEdgeX : boxStartX + boxWidth;
          ctx.save();
          ctx.fillStyle = zone.side === 'ASK' ? posColor : negColor;
          ctx.globalAlpha = 0.13;
          ctx.fillRect(boxStartX, zTop, Math.max(12, zEndX - boxStartX), zH);
          ctx.restore();
        }
      }

      // 3. Row Histograms (Net Delta | Bid/Ask Butterfly | Delta % | Cumulative)
      const maxAbsD = Math.max(res.maxAbsoluteDelta, 1e-9);
      let maxSideVol = 1e-9;
      for (let i = 0; i < res.rows.length; i++) {
        const r = res.rows[i];
        if (r.askVolume > maxSideVol) maxSideVol = r.askVolume;
        if (r.bidVolume > maxSideVol) maxSideVol = r.bidVolume;
      }
      let maxAbsCum = 1e-9;
      if (displayMode === 'cumulative') {
        for (const r of res.rows) {
          const ac = Math.abs(r.cumulativeDelta ?? 0);
          if (ac > maxAbsCum) maxAbsCum = ac;
        }
      }

      const cumCurvePoints: Array<{ x: number; y: number }> = [];

      for (const row of res.rows) {
        const yCenter = controller.priceToCoordinate(row.price);
        if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -24 || yCenter > canvasHeight + 24) {
          continue;
        }
        const yTop = controller.priceToCoordinate(row.price + halfStep) ?? yCenter - 3;
        const yBot = controller.priceToCoordinate(row.price - halfStep) ?? yCenter + 3;
        const barTop = Math.min(yTop, yBot);
        const barH = Math.max(1.5, Math.abs(yBot - yTop) - 0.6);

        const inVa = row.inDeltaValueArea !== false;
        const rowAlpha = inVa ? baseAlpha : baseAlpha * 0.48;
        const isPos = row.delta >= 0;

        let barStartX = boxStartX;
        let barW = 0;

        if (displayMode === 'bid_ask_butterfly') {
          const axisX = anchorRight
            ? boxStartX + boxWidth - maxBarW * 0.5
            : boxStartX + maxBarW * 0.5;
          const halfWing = maxBarW * 0.48;
          const bidW = Math.max(1, (row.bidVolume / maxSideVol) * halfWing);
          const askW = Math.max(1, (row.askVolume / maxSideVol) * halfWing);

          ctx.globalAlpha = rowAlpha;
          ctx.fillStyle = negColor;
          ctx.fillRect(axisX - bidW, barTop, bidW, barH);
          ctx.fillStyle = posColor;
          ctx.fillRect(axisX, barTop, askW, barH);

          barStartX = axisX - bidW;
          barW = bidW + askW;
        } else if (displayMode === 'delta_pct') {
          const pctNorm = Math.min(1, Math.abs(row.deltaPercent) / 100);
          barW = Math.max(1.5, pctNorm * maxBarW);
          barStartX = anchorRight ? boxStartX + boxWidth - barW : boxStartX;
          ctx.globalAlpha = Math.min(1, 0.3 + pctNorm * 0.7) * (inVa ? 1 : 0.65);
          ctx.fillStyle = isPos ? posColor : negColor;
          ctx.fillRect(barStartX, barTop, barW, barH);
        } else {
          // 'net_delta' or 'cumulative' base histogram
          const dNorm = Math.min(1, Math.abs(row.delta) / maxAbsD);
          barW = Math.max(1.5, dNorm * maxBarW);
          barStartX = anchorRight ? boxStartX + boxWidth - barW : boxStartX;
          ctx.globalAlpha = rowAlpha;
          ctx.fillStyle = isPos ? posColor : negColor;
          ctx.fillRect(barStartX, barTop, barW, barH);

          if (displayMode === 'cumulative') {
            const cVal = row.cumulativeDelta ?? 0;
            const cNorm = (cVal / maxAbsCum) * 0.5 + 0.5; // [0..1]
            const curveLeft = anchorRight ? boxStartX + boxWidth - maxBarW : boxStartX;
            cumCurvePoints.push({
              x: curveLeft + cNorm * maxBarW,
              y: yCenter,
            });
          }
        }

        // Institutional Z-Score Climax / Anomaly Neon Highlight Border
        if (row.isInstitutionalAnomaly && barH >= 2.5) {
          ctx.save();
          ctx.globalAlpha = 0.95;
          ctx.strokeStyle = isPos ? '#4ADE80' : '#FB7185';
          ctx.lineWidth = row.isPoc ? 1.8 : 1.25;
          ctx.strokeRect(barStartX, barTop, Math.max(2, barW), barH);
          ctx.restore();
        }

        // Diagonal Bid/Ask Imbalance Marker
        if ((settings.showImbalances ?? true) && (row.hasAskImbalance || row.hasBidImbalance) && barH >= 4) {
          ctx.save();
          ctx.globalAlpha = 1;
          ctx.fillStyle = row.hasAskImbalance ? '#86EFAC' : '#FDA4AF';
          const markerX = anchorRight ? Math.max(boxStartX + 3, barStartX - 5) : barStartX + barW + 5;
          ctx.beginPath();
          ctx.arc(markerX, yCenter, Math.min(3, Math.max(1.8, barH * 0.24)), 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        // Passive Limit Absorption Badge ('ABS')
        if ((settings.showAbsorption ?? true) && row.absorptionType && barH >= 9) {
          ctx.save();
          ctx.globalAlpha = 0.95;
          ctx.font = 'bold 8.5px "Inter", system-ui, sans-serif';
          ctx.fillStyle = row.absorptionType === 'SUPPORT' ? '#38BDF8' : '#F59E0B';
          ctx.textAlign = anchorRight ? 'right' : 'left';
          const absX = anchorRight ? barStartX - 8 : barStartX + barW + 8;
          ctx.fillText('ABS', absX, yCenter + 3);
          ctx.restore();
        }

        // Row Net Delta Value Text
        if (settings.showDeltaValues && barH >= 10 && Math.abs(row.delta) > 0) {
          ctx.save();
          ctx.globalAlpha = 0.95;
          ctx.font = `${row.isPoc ? 'bold ' : ''}9.5px "Inter", system-ui, sans-serif`;
          ctx.fillStyle = isDark ? '#F8FAFC' : '#0F172A';
          ctx.textAlign = anchorRight ? 'right' : 'left';
          const textX = anchorRight ? boxStartX + boxWidth - 4 : boxStartX + 4;
          const label =
            displayMode === 'delta_pct'
              ? `${row.deltaPercent >= 0 ? '+' : ''}${row.deltaPercent.toFixed(0)}%`
              : formatDeltaProfileVolume(row.delta, true);
          ctx.fillText(label, textX, yCenter + 3.2);
          ctx.restore();
        }
      }
      ctx.globalAlpha = 1;

      // Overlay Cumulative Price-Level Delta Curve when displayMode === 'cumulative'
      if (displayMode === 'cumulative' && cumCurvePoints.length >= 2) {
        ctx.save();
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.moveTo(cumCurvePoints[0].x, cumCurvePoints[0].y);
        for (let i = 1; i < cumCurvePoints.length; i++) {
          ctx.lineTo(cumCurvePoints[i].x, cumCurvePoints[i].y);
        }
        ctx.stroke();
        ctx.restore();
      }

      const lineStartX = anchorRight && !settings.extendRight ? boxStartX + boxWidth - maxBarW : boxStartX;
      const lineEndX = settings.extendRight ? extendRightEdgeX : boxStartX + boxWidth;

      // 4. Δ-VAH & Δ-VAL Boundary Lines
      if ((settings.showValueArea ?? true) && res.statistics.deltaVahPrice !== undefined && res.statistics.deltaValPrice !== undefined) {
        const yVah = controller.priceToCoordinate(res.statistics.deltaVahPrice);
        const yVal = controller.priceToCoordinate(res.statistics.deltaValPrice);
        ctx.save();
        ctx.strokeStyle = vaColor;
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 3]);

        if (yVah !== null && yVah >= 0 && yVah <= canvasHeight) {
          ctx.beginPath();
          ctx.moveTo(lineStartX, yVah);
          ctx.lineTo(lineEndX, yVah);
          ctx.stroke();
        }
        if (yVal !== null && yVal >= 0 && yVal <= canvasHeight) {
          ctx.beginPath();
          ctx.moveTo(lineStartX, yVal);
          ctx.lineTo(lineEndX, yVal);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 5. Δ-POC Line (4-Tier Tie-Broken Maximum |Delta| Level)
      if (settings.showDeltaPoc) {
        const yPoc = controller.priceToCoordinate(res.statistics.deltaPocPrice);
        if (yPoc !== null && yPoc >= 0 && yPoc <= canvasHeight) {
          ctx.save();
          ctx.strokeStyle = settings.pocColor || '#FACC15';
          ctx.lineWidth = 1.75;
          ctx.setLineDash(settings.pocLineStyle === 'dashed' ? [5, 3] : []);
          ctx.beginPath();
          ctx.moveTo(lineStartX, yPoc);
          ctx.lineTo(lineEndX, yPoc);
          ctx.stroke();

          ctx.fillStyle = settings.pocColor || '#FACC15';
          ctx.font = 'bold 9.5px "Inter", system-ui, sans-serif';
          ctx.textAlign = anchorRight ? 'right' : 'left';
          const lblX = anchorRight ? lineEndX - 5 : lineStartX + 5;
          ctx.fillText(
            `Δ-POC ${res.statistics.deltaPocPrice.toFixed(precision)} (${formatDeltaProfileVolume(res.statistics.deltaPocDelta, true)})`,
            lblX,
            Math.max(10, yPoc - 4),
          );
          ctx.restore();
        }
      }

      // 6. Buying & Selling Volume-Weighted Delta Centroids (P̄_+ and P̄_-)
      if (settings.showCentroids ?? true) {
        const drawCentroid = (price: number | null | undefined, color: string, tag: string) => {
          if (price === null || price === undefined || !Number.isFinite(price)) return;
          const yC = controller.priceToCoordinate(price);
          if (yC === null || yC < 4 || yC > canvasHeight - 4) return;
          const cX = anchorRight ? boxStartX + boxWidth - maxBarW - 6 : boxStartX + maxBarW + 6;
          ctx.save();
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.moveTo(cX, yC - 4);
          ctx.lineTo(cX + 4, yC);
          ctx.lineTo(cX, yC + 4);
          ctx.lineTo(cX - 4, yC);
          ctx.closePath();
          ctx.fill();
          ctx.font = 'bold 8.5px "Inter", system-ui, sans-serif';
          ctx.textAlign = anchorRight ? 'right' : 'left';
          ctx.fillText(tag, anchorRight ? cX - 6 : cX + 6, yC + 3);
          ctx.restore();
        };
        drawCentroid(res.statistics.buyingCentroidPrice, posColor, 'μ+');
        drawCentroid(res.statistics.sellingCentroidPrice, negColor, 'μ-');
      }
    },
    [instrument?.pricePrecision, isDark, settings],
  );

  const renderOverlayToContext = useCallback((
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
      if (lastHudResultRef.current !== null) {
        lastHudResultRef.current = null;
        setHudResult(null);
      }
      return;
    }

    const tickSize = instrument?.pipSize && instrument.pipSize > 0 ? instrument.pipSize : 0.01;
    const pricePrecision = instrument?.pricePrecision ?? 2;
    const anchorRight = (settings.placement ?? 'right') === 'right';
    const baseOpts = {
      ticksPerRow: settings.ticksPerRow ?? 5,
      rowLayout: settings.rowLayout ?? 'auto_rows',
      rowsCount: settings.rowsCount ?? 48,
      valueAreaPercent: settings.valueAreaPercent ?? 70,
      imbalanceRatio: settings.imbalanceRatio ?? 3.0,
      zScoreThreshold: settings.zScoreThreshold ?? 2.0,
      pricePrecision,
      tickSize,
      provider: instrument?.dataProvider,
      productType: instrument?.productType,
      calculationMode: settings.calculationMode ?? 'auto',
    };

    if (scopeMode === 'visible') {
      const vis = controller.getSourceCandleVisibleRange();
      const visFrom = vis && Number.isFinite(vis.from) ? Math.floor(vis.from) : -1;
      const visTo = vis && Number.isFinite(vis.to) ? Math.ceil(vis.to) : -1;
      const lastC = candles[candles.length - 1];
      const fpTotalCount = footprintCandlesMapRef.current.size + fetchedFpMap.size;
      const visKey = [
        visFrom,
        visTo,
        candles.length,
        lastC.openTimeMs,
        lastC.close,
        lastC.volume,
        fpTotalCount,
        baseOpts.rowLayout,
        baseOpts.rowsCount,
        baseOpts.ticksPerRow,
        baseOpts.valueAreaPercent,
        baseOpts.imbalanceRatio,
        baseOpts.zScoreThreshold,
        baseOpts.calculationMode,
        instrument?.id ?? '',
      ].join(':');

      let res = cachedVisibleProfileRef.current;
      if (visKey !== lastVisibleKeyRef.current || !res) {
        let sampleCandles = candles;
        if (vis && Number.isFinite(vis.from) && Number.isFinite(vis.to)) {
          const fromIdx = Math.max(0, Math.floor(vis.from) - 1);
          const toIdx = Math.min(candles.length - 1, Math.ceil(vis.to) + 1);
          if (toIdx >= fromIdx) {
            sampleCandles = candles.slice(fromIdx, toIdx + 1);
          }
        }
        const fpSlice = collectFootprintSlice(sampleCandles);
        res = computeDeltaProfileFromFootprintCandles(fpSlice, {
          ...baseOpts,
          rangeCandles: sampleCandles,
        });
        cachedVisibleProfileRef.current = res;
        lastVisibleKeyRef.current = visKey;
        scheduleHudUpdate(res);
      }

      if (!settings.hidden && res && res.hasData) {
        renderSingleProfile(ctx, controller, res, 0, w, h, anchorRight, w);
      }
      return;
    }

    // Session or Periodic Multi-Profile Mode
    const currentTfMin = getTimeframeDurationMinutes(timeframe);
    const reqMin = scopeMode === 'session' ? 1440 : getPeriodDurationMinutes(periodicInterval);
    if (currentTfMin >= reqMin) {
      scheduleHudUpdate(null);
      return;
    }

    let latestVisibleRes: DeltaProfileResult | null = null;
    const barSpacing = controller.getBarSpacing();
    const halfBar = Math.max(2, barSpacing * 0.5);
    const fpTotalCount = footprintCandlesMapRef.current.size + fetchedFpMap.size;

    for (const grp of groupedCandles) {
      if (grp.candles.length === 0) continue;
      const t0 = Math.floor(grp.candles[0].openTimeMs / 1000);
      const t1 = Math.floor(grp.candles[grp.candles.length - 1].openTimeMs / 1000);
      const x0 = controller.timeToCoordinate(t0);
      const x1 = controller.timeToCoordinate(t1);
      if (x0 === null || x1 === null) continue;

      const startX = Math.min(x0, x1) - halfBar;
      const endX = Math.max(x0, x1) + halfBar;
      const boxW = Math.max(12, endX - startX);
      if (endX < -120 || startX > w + 120) continue;

      const lastG = grp.candles[grp.candles.length - 1];
      const grpKey = `${instrument?.id ?? ''}:${timeframe}:${grp.id}:${grp.candles.length}:${lastG.close}:${lastG.volume}:${fpTotalCount}:${baseOpts.rowLayout}:${baseOpts.rowsCount}:${baseOpts.ticksPerRow}:${baseOpts.valueAreaPercent}:${baseOpts.imbalanceRatio}:${baseOpts.zScoreThreshold}:${baseOpts.calculationMode}`;
      let res = cachedGroupProfilesRef.current.get(grpKey) ?? null;
      if (!res) {
        const fpSlice = collectFootprintSlice(grp.candles);
        res = computeDeltaProfileFromFootprintCandles(fpSlice, {
          ...baseOpts,
          rangeCandles: grp.candles,
        });
        if (cachedGroupProfilesRef.current.size > 400) {
          cachedGroupProfilesRef.current.clear();
        }
        cachedGroupProfilesRef.current.set(grpKey, res);
      }

      if (res && res.hasData) {
        latestVisibleRes = res;
        if (!settings.hidden) {
          if (settings.showBox) {
            ctx.save();
            ctx.fillStyle = settings.boxColor || 'rgba(34, 197, 94, 0.04)';
            ctx.fillRect(startX, 0, boxW, h);
            if (settings.showBorder) {
              ctx.strokeStyle = settings.borderColor || 'rgba(34, 197, 94, 0.25)';
              ctx.lineWidth = 1;
              ctx.strokeRect(startX, 0, boxW, h);
            }
            ctx.restore();
          }
          renderSingleProfile(ctx, controller, res, startX, boxW, h, false, w);
        }
      }
    }
    scheduleHudUpdate(latestVisibleRes);
  }, [
    candles,
    collectFootprintSlice,
    controllerRef,
    fetchedFpMap.size,
    footprintCandlesMapRef,
    groupedCandles,
    instrument,
    isEnabled,
    periodicInterval,
    renderSingleProfile,
    scheduleHudUpdate,
    scopeMode,
    settings,
    timeframe,
  ]);

  const renderOverlayToContextRef = useRef(renderOverlayToContext);
  renderOverlayToContextRef.current = renderOverlayToContext;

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

  // Single-pass native tv-engine beforeCandles hook: Delta Profile renders behind candles in the exact same 2x frame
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
      id: 'delta-profile-vdp',
      paneIndex: 0,
      beforeCandles: (rc) => {
        rc.ctx.translate(rc.plotLeft * rc.dpr, rc.plotTop * rc.dpr);
        rc.ctx.scale(rc.dpr, rc.dpr);
        inRenderHookRef.current = true;
        try {
          renderOverlayToContextRef.current(rc.ctx, rc.plotWidth, rc.plotHeight);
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

  const drawOverlay = useCallback((fromAfterPaint = false) => {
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

    renderOverlayToContext(ctx, w, h);
  }, [
    clearLocalCanvas,
    controllerRef,
    isEnabled,
    plotBounds.height,
    plotBounds.width,
    renderOverlayToContext,
  ]);

  useImperativeHandle(
    ref,
    () => ({
      requestDraw: (fromAfterPaint = false) => {
        drawOverlay(fromAfterPaint);
      },
    }),
    [drawOverlay],
  );

  useEffect(() => {
    drawOverlay();
  }, [drawOverlay, svgTick, frameTick]);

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
    let rafId = 0;
    const unsub = controller.subscribeVisibleRangeChange(() => {
      if (rafId !== 0) return;
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          setFrameTick((t) => (t + 1) % 1_000_000);
        });
      } else {
        setFrameTick((t) => (t + 1) % 1_000_000);
      }
    });
    return () => {
      unsub();
      if (rafId !== 0 && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [controllerRef, isEnabled]);

  if (!isEnabled) return null;

  const stats = hudResult?.statistics;
  const precision = instrument?.pricePrecision ?? hudResult?.pricePrecision ?? 2;
  const isHidden = Boolean(settings.hidden);
  const regime = stats?.trappedTradersRegime ?? 'BALANCED';
  const regimeColor =
    regime === 'TRAPPED_BUYERS' || regime === 'BEARISH_INITIATION'
      ? '#EF4444'
      : regime === 'TRAPPED_SELLERS' || regime === 'BULLISH_INITIATION'
        ? '#22C55E'
        : '#94A3B8';

  const handleToggleHidden = (e: React.MouseEvent) => {
    e.stopPropagation();
    const nextHidden = !isHidden;
    if (onUpdateSettings) {
      onUpdateSettings({ hidden: nextHidden });
    } else {
      useAppStore.getState().updateVDPSettings({ hidden: nextHidden });
    }
  };

  const hudNode =
    settings.showStats && stats && hudResult?.hasData ? (
      <div
        data-testid="delta-profile-quant-hud"
        data-hud-pill="vdp"
        aria-selected={isVdpSelected}
        title="Click to select (press Delete to remove), Double-click for settings"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          setSelectedIndicatorId('__overlay:vdp');
          setSelectedDrawingId(null);
          setSelectedVolumeProfileId(null);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          openDeltaProfileSettingsModal('vdp');
        }}
        style={{
          position: hudPortalContainer ? 'static' : 'absolute',
          ...(hudPortalContainer ? {} : { top: 48, left: 10 }),
          pointerEvents: 'auto',
          background: isVdpSelected
            ? 'rgba(41, 98, 255, 0.16)'
            : isDark
              ? 'rgba(15, 23, 42, 0.88)'
              : 'rgba(255, 255, 255, 0.92)',
          border: `1px solid ${isVdpSelected ? '#2962FF' : isDark ? 'rgba(148, 163, 184, 0.22)' : '#CBD5E1'}`,
          borderRadius: 6,
          padding: isHudMinimized || isHidden ? '4px 8px' : '6px 9px',
          minWidth: isHudMinimized || isHidden ? 'auto' : 196,
          color: isDark ? '#E2E8F0' : '#0F172A',
          fontSize: 10.5,
          fontFamily: 'var(--font-ui)',
          fontVariantNumeric: 'tabular-nums',
          boxShadow: '0 6px 18px rgba(0, 0, 0, 0.28)',
          backdropFilter: 'blur(6px)',
          cursor: 'pointer',
          opacity: isHidden ? 0.55 : 1,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            borderBottom:
              isHudMinimized || isHidden
                ? 'none'
                : `1px solid ${isDark ? 'rgba(148,163,184,0.15)' : '#E2E8F0'}`,
            paddingBottom: isHudMinimized || isHidden ? 0 : 4,
            marginBottom: isHudMinimized || isHidden ? 0 : 4,
          }}
        >
          <button
            type="button"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setSelectedIndicatorId('__overlay:vdp');
              setSelectedDrawingId(null);
              setSelectedVolumeProfileId(null);
              if (isHudMinimized && !isHidden) toggleHudMinimized();
            }}
            title={isHudMinimized && !isHidden ? 'Click to expand Delta Profile stats' : 'Double-click for Settings'}
            style={{
              background: 'transparent',
              border: 'none',
              padding: 0,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              cursor: isHudMinimized && !isHidden ? 'pointer' : 'inherit',
              fontFamily: 'inherit',
            }}
          >
            <span
              style={{
                fontWeight: 700,
                fontSize: 10,
                letterSpacing: 0.3,
                color: '#22C55E',
              }}
            >
              {isHudMinimized || isHidden ? 'Δ PROFILE' : `Δ PROFILE (${scopeMode.toUpperCase()})`}
            </span>
            {isHudMinimized && !isHidden && (
              <span
                style={{
                  fontWeight: 700,
                  fontSize: 10,
                  color: stats.netDelta >= 0 ? '#22C55E' : '#EF4444',
                }}
              >
                {formatDeltaProfileVolume(stats.netDelta, true)}
              </span>
            )}
          </button>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            <button
              type="button"
              data-testid="delta-profile-hud-hide-btn"
              title={isHidden ? 'Show Delta Profile' : 'Hide Delta Profile'}
              aria-label={isHidden ? 'Show Delta Profile' : 'Hide Delta Profile'}
              onClick={handleToggleHidden}
              onDoubleClick={(e) => e.stopPropagation()}
              style={{
                background: 'transparent',
                border: 'none',
                color: isDark ? '#94A3B8' : '#475569',
                cursor: 'pointer',
                padding: 2,
                display: 'inline-flex',
              }}
            >
              {isHidden ? <EyeOff size={12} /> : <Eye size={12} />}
            </button>
            {!isHidden && (
              <button
                type="button"
                data-testid="delta-profile-hud-minimize-btn"
                title={isHudMinimized ? 'Expand Delta Profile Box' : 'Minimize Delta Profile Box'}
                aria-label={isHudMinimized ? 'Expand Delta Profile Box' : 'Minimize Delta Profile Box'}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleHudMinimized();
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: isDark ? '#94A3B8' : '#475569',
                  cursor: 'pointer',
                  padding: 2,
                  display: 'inline-flex',
                }}
              >
                {isHudMinimized ? <Maximize2 size={11} /> : <Minus size={12} />}
              </button>
            )}
            <button
              type="button"
              data-testid="delta-profile-hud-settings-btn"
              title="Delta Profile Settings"
              onClick={(e) => {
                e.stopPropagation();
                openDeltaProfileSettingsModal('vdp');
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              style={{
                background: 'transparent',
                border: 'none',
                color: isDark ? '#94A3B8' : '#475569',
                cursor: 'pointer',
                padding: 2,
                display: 'inline-flex',
              }}
            >
              <Settings size={12} />
            </button>
            {onToggleOff && (
              <button
                type="button"
                data-testid="delta-profile-hud-close-btn"
                title="Remove Delta Profile"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleOff();
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: isDark ? '#94A3B8' : '#475569',
                  cursor: 'pointer',
                  padding: 2,
                  display: 'inline-flex',
                }}
              >
                <SolidTrashIcon size={12} />
              </button>
            )}
          </div>
        </div>

        {!isHudMinimized && !isHidden && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', rowGap: 2.5, columnGap: 10 }}>
            <span style={{ opacity: 0.72 }}>Net Δ / OFI:</span>
            <span style={{ fontWeight: 700, color: stats.netDelta >= 0 ? '#22C55E' : '#EF4444' }}>
              {formatDeltaProfileVolume(stats.netDelta, true)} ({stats.deltaPercentage >= 0 ? '+' : ''}
              {stats.deltaPercentage.toFixed(1)}%)
            </span>

            <span style={{ opacity: 0.72 }}>Δ-POC:</span>
            <span style={{ fontWeight: 600, color: settings.pocColor || '#FACC15' }}>
              {stats.deltaPocPrice.toFixed(precision)} ({formatDeltaProfileVolume(stats.deltaPocDelta, true)})
            </span>

            {stats.deltaValPrice !== undefined && stats.deltaVahPrice !== undefined && (
              <>
                <span style={{ opacity: 0.72 }}>Δ-VA ({settings.valueAreaPercent ?? 70}%):</span>
                <span style={{ fontWeight: 600, color: settings.vaColor || '#38BDF8' }}>
                  {stats.deltaValPrice.toFixed(precision)} – {stats.deltaVahPrice.toFixed(precision)}
                </span>
              </>
            )}

            <span style={{ opacity: 0.72 }}>Max |Z| / Climax:</span>
            <span style={{ fontWeight: 600 }}>
              {(stats.maxAbsZScore ?? 0).toFixed(2)}σ · {stats.anomalyLevelCount ?? 0} lvl
            </span>

            <span style={{ opacity: 0.72 }}>Diag Imb / Stacks:</span>
            <span style={{ fontWeight: 600 }}>
              ↑{stats.askImbalanceCount ?? 0} ↓{stats.bidImbalanceCount ?? 0} ·{' '}
              {stats.stackedImbalanceZones?.length ?? 0} zone
            </span>

            <span style={{ opacity: 0.72 }}>Entropy H / Skew:</span>
            <span style={{ fontWeight: 600 }}>
              {(stats.shannonEntropy ?? 0).toFixed(2)} · {(stats.deltaSkewness ?? 0).toFixed(2)}
            </span>

            <span style={{ opacity: 0.72 }}>Auction Regime:</span>
            <span style={{ fontWeight: 700, color: regimeColor }}>
              {regime.replace('_', ' ')}
            </span>
          </div>
        )}
      </div>
    ) : null;

  return (
    <div
      data-testid="delta-profile-canvas-overlay"
      style={{
        position: 'absolute',
        left: plotBounds.left,
        top: plotBounds.top,
        width: plotBounds.width,
        height: plotBounds.height,
        pointerEvents: 'none',
        zIndex: 6,
      }}
    >
      <canvas
        ref={canvasRef}
        data-testid="delta-profile-canvas"
        style={{
          width: '100%',
          height: '100%',
          display: isHidden ? 'none' : 'block',
          pointerEvents: 'none',
        }}
      />

      {hudNode && (hudPortalContainer ? createPortal(hudNode, hudPortalContainer) : hudNode)}
    </div>
  );
});
