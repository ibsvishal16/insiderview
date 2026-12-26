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
import type { ChartDrawingObject, ChartPoint } from '../../chart-engine';
import { formatSessionDayKeyForMode, resolveSessionDayMode } from '../../chart-engine/cvd';
import {
  computePeriodicVdtTripleProfiles,
  computeVdtTripleProfile,
  formatVdtCompactVolume,
  formatVdtDuration,
  groupCandlesByVdtPeriod,
  lowerBoundCandlesByTime,
  upperBoundCandlesByTime,
  type VdtProfileRow,
  type VdtReplayGuard,
  type VdtTripleProfileResult,
} from '../../chart-engine/vdt-triple-profile';
import { useAppStore } from '../../store/useAppStore';
import type {
  AppThemeId,
  CanonicalCandle,
  FootprintCandle,
  Instrument,
  VdtTripleProfileSettings,
} from '../../types/market';
import { getTimeframeDurationMinutes } from '../../utils/periodicVolumeProfile';
import { computeReplayCutoffTimestampMs, isForexNyInstrument } from '../../utils/timeframe';

export interface VdtTripleProfileCanvasHandle {
  requestDraw: () => void;
  hitTestPoint: (plotX: number, plotY: number) => boolean;
}

export interface VdtTripleProfileCanvasOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
  footprintCandlesMapRef: React.MutableRefObject<Map<number, FootprintCandle>>;
  footprintVersion?: number;
  instrument: Instrument | null;
  settings: VdtTripleProfileSettings;
  appTheme: AppThemeId;
  timeframe?: string;
  svgTick?: number;
  onUpdateSettings?: (partial: Partial<VdtTripleProfileSettings>) => void;
  onToggleOff?: () => void;
  onOpenSettings?: () => void;
  hudPortalContainer?: HTMLDivElement | null;
  /** Placed Fixed Range V·D·T ('frvdt') drawings on the active instrument */
  fixedRangeDrawings?: ChartDrawingObject[];
  /** Live 2-point preview while dragging/drawing a Fixed Range V·D·T ('frvdt') */
  draftFixedRangePoints?: ChartPoint[] | null;
  selectedDrawingId?: string | null;
}

interface HudDisplaySnapshot {
  contextLabel: string;
  contextSide: 'BUYERS' | 'SELLERS' | 'NEUTRAL';
  biasLabel: 'LONG' | 'SHORT' | '—';
  setupLabel: string;
}

interface HoveredRowTooltip {
  row: VdtProfileRow;
  stackLeft: number;
  stackRight: number;
  y: number;
  label?: string;
}

interface HoverableVdtStack {
  stackLeft: number;
  stackRight: number;
  topY: number;
  bottomY: number;
  result: VdtTripleProfileResult;
  label?: string;
}

// Static pre-allocated color palettes to avoid per-row string template allocations at 60 FPS
const BAR_PALETTE = {
  light: {
    volBright: '#0284C7',
    volNormal: 'rgba(14, 116, 144, 0.34)',
    volDim: 'rgba(14, 116, 144, 0.15)',
    deltaPosBright: '#059669',
    deltaPosNormal: 'rgba(16, 185, 129, 0.36)',
    deltaPosDim: 'rgba(16, 185, 129, 0.16)',
    deltaNegBright: '#E11D48',
    deltaNegNormal: 'rgba(225, 29, 72, 0.36)',
    deltaNegDim: 'rgba(225, 29, 72, 0.16)',
    timeBright: '#7C3AED',
    timeNormal: 'rgba(109, 40, 217, 0.34)',
    timeDim: 'rgba(109, 40, 217, 0.15)',
    divider: 'rgba(15, 23, 42, 0.12)',
    headerBg: 'rgba(248, 250, 252, 0.86)',
    hdrVol: '#0369A1',
    hdrDelta: '#047857',
    hdrTime: '#6D28D9',
  },
  dark: {
    volBright: '#22D3EE',
    volNormal: 'rgba(34, 211, 238, 0.28)',
    volDim: 'rgba(34, 211, 238, 0.13)',
    deltaPosBright: '#34D399',
    deltaPosNormal: 'rgba(16, 185, 129, 0.32)',
    deltaPosDim: 'rgba(16, 185, 129, 0.14)',
    deltaNegBright: '#FB7185',
    deltaNegNormal: 'rgba(225, 29, 72, 0.38)',
    deltaNegDim: 'rgba(225, 29, 72, 0.17)',
    timeBright: '#A78BFA',
    timeNormal: 'rgba(139, 92, 246, 0.32)',
    timeDim: 'rgba(139, 92, 246, 0.14)',
    divider: 'rgba(148, 163, 184, 0.14)',
    headerBg: 'rgba(8, 12, 24, 0.72)',
    hdrVol: '#67E8F9',
    hdrDelta: '#6EE7B7',
    hdrTime: '#C4B5FD',
  },
} as const;

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawThreeColumnVdtStack(params: {
  ctx: CanvasRenderingContext2D;
  result: VdtTripleProfileResult;
  stackLeft: number;
  totalStackW: number;
  headerY: number;
  clipTopY: number;
  clipBottomY: number;
  isLight: boolean;
  dimLvnRows: boolean;
  priceToY: (price: number) => number | null;
  showColumnHeaders: boolean;
  compactHeaders?: boolean;
  alphaScale?: number;
}): { stackLeft: number; stackRight: number } {
  const {
    ctx,
    result,
    stackLeft,
    totalStackW,
    headerY,
    clipTopY,
    clipBottomY,
    isLight,
    dimLvnRows,
    priceToY,
    showColumnHeaders,
    compactHeaders = false,
    alphaScale = 1,
  } = params;

  const pal = isLight ? BAR_PALETTE.light : BAR_PALETTE.dark;
  const colGap = totalStackW >= 136 ? 8 : totalStackW >= 78 ? 4 : 2;
  const usableW = Math.max(24, totalStackW - colGap * 2);
  const volColW = Math.max(10, Math.floor(usableW * 0.44));
  const deltaColW = Math.max(7, Math.floor(usableW * 0.28));
  const timeColW = Math.max(7, usableW - volColW - deltaColW);

  const volX = stackLeft;
  const deltaX = volX + volColW + colGap;
  const timeX = deltaX + deltaColW + colGap;
  const dividerTopY = showColumnHeaders ? Math.max(clipTopY, headerY + 11) : clipTopY;

  ctx.save();
  if (alphaScale < 1) {
    ctx.globalAlpha = alphaScale;
  }

  // Column divider hairlines
  ctx.strokeStyle = pal.divider;
  ctx.lineWidth = 1;
  const dividerOffset = colGap >= 6 ? 3 : 1;
  for (const dx of [volX - dividerOffset, deltaX - dividerOffset, timeX - dividerOffset]) {
    ctx.beginPath();
    ctx.moveTo(Math.round(dx) + 0.5, dividerTopY);
    ctx.lineTo(Math.round(dx) + 0.5, clipBottomY);
    ctx.stroke();
  }

  // Column headers with subtle translucent backing strip
  if (showColumnHeaders) {
    const useCompact = compactHeaders || totalStackW < 152 || deltaColW < 38;
    drawRoundedRect(ctx, stackLeft - 3, headerY - 5, totalStackW + 6, 14, 3);
    ctx.fillStyle = pal.headerBg;
    ctx.fill();

    ctx.font = useCompact
      ? '700 8.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
      : '700 9.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.hdrVol;
    ctx.fillText(useCompact ? 'VOL' : 'VOLUME', volX, headerY + 2);
    ctx.fillStyle = pal.hdrDelta;
    ctx.fillText(useCompact ? 'Δ' : 'DELTA', deltaX, headerY + 2);
    ctx.fillStyle = pal.hdrTime;
    ctx.fillText(useCompact ? 'T' : 'TIME', timeX, headerY + 2);
  }

  // Clip histogram bars strictly inside [dividerTopY, clipBottomY] so bars never bleed over headers
  if (clipBottomY > dividerTopY) {
    ctx.save();
    if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
      ctx.beginPath();
      ctx.rect(stackLeft - 4, dividerTopY, totalStackW + 8, clipBottomY - dividerTopY);
      ctx.clip();
    }

    for (let i = 0; i < result.rows.length; i += 1) {
      const row = result.rows[i];
      const yTop = priceToY(row.priceHigh);
      const yBot = priceToY(row.priceLow);
      if (yTop === null || yBot === null) continue;

      const rowY = Math.min(yTop, yBot);
      const rawH = Math.abs(yBot - yTop);
      if (rowY + rawH < dividerTopY || rowY > clipBottomY) continue;

      const gap = rawH >= 6 ? 1.5 : rawH >= 3 ? 0.8 : 0;
      const barY = rowY + gap * 0.5;
      const barH = Math.max(1.5, rawH - gap);

      const isBright = row.isTripleConfluence || row.isVolumePoc;
      const isDim = dimLvnRows && row.isLvn;

      // Col 1: VOLUME
      const volW = Math.max(row.volume > 0 ? 1.5 : 0, row.volNorm * volColW);
      if (volW > 0) {
        ctx.fillStyle = isBright ? pal.volBright : isDim ? pal.volDim : pal.volNormal;
        ctx.fillRect(volX, barY, volW, barH);
      }

      // Col 2: DELTA
      const deltaW = Math.max(row.absDelta > 0 ? 1.2 : 0, row.deltaNorm * deltaColW);
      if (deltaW > 0) {
        if (row.delta >= 0) {
          ctx.fillStyle = isBright
            ? pal.deltaPosBright
            : isDim
              ? pal.deltaPosDim
              : pal.deltaPosNormal;
        } else {
          ctx.fillStyle = isBright
            ? pal.deltaNegBright
            : isDim
              ? pal.deltaNegDim
              : pal.deltaNegNormal;
        }
        ctx.fillRect(deltaX, barY, deltaW, barH);
      }

      // Col 3: TIME / TPO
      const timeW = Math.max(row.timeMs > 0 ? 1.2 : 0, row.timeNorm * timeColW);
      if (timeW > 0) {
        ctx.fillStyle =
          isBright || row.isTimePoc ? pal.timeBright : isDim ? pal.timeDim : pal.timeNormal;
        ctx.fillRect(timeX, barY, timeW, barH);
      }
    }

    ctx.restore();
  }

  ctx.restore();
  return { stackLeft, stackRight: stackLeft + totalStackW };
}

function normalizeEpochSec(t: number): number {
  return Math.abs(t) > 1e11 ? Math.floor(t / 1000) : Math.floor(t);
}

export const VdtTripleProfileCanvasOverlay = forwardRef<
  VdtTripleProfileCanvasHandle,
  VdtTripleProfileCanvasOverlayProps
>(function VdtTripleProfileCanvasOverlay(
  {
    controllerRef,
    plotBounds,
    candles,
    footprintCandlesMapRef,
    footprintVersion = 0,
    instrument,
    settings,
    appTheme,
    timeframe = '15m',
    svgTick,
    onUpdateSettings,
    onToggleOff,
    onOpenSettings,
    hudPortalContainer,
    fixedRangeDrawings,
    draftFixedRangePoints,
    selectedDrawingId,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hoverTargetsRef = useRef<HoverableVdtStack[]>([]);
  const hitRegionsRef = useRef<Array<{ left: number; right: number; top: number; bottom: number }>>(
    [],
  );
  const rafIdRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);
  const lastHudKeyRef = useRef<string>('');
  const lastNoticeRef = useRef<string | null>(null);

  // 60-FPS Pan/Zoom Compute Caches (0ms compute on cache hits)
  const singleScopeCacheRef = useRef<{ key: string; result: VdtTripleProfileResult | null } | null>(
    null,
  );
  const periodicBucketCacheRef = useRef<Map<string, VdtTripleProfileResult | null>>(new Map());
  const frvdtCacheRef = useRef<Map<string, VdtTripleProfileResult | null>>(new Map());

  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const storeSelectedSymbol = useAppStore((s) => s.selectedSymbol);

  const [hudDisplay, setHudDisplay] = useState<HudDisplaySnapshot | null>(null);
  const [periodicTfNotice, setPeriodicTfNotice] = useState<string | null>(null);
  const [hoveredTooltip, setHoveredTooltip] = useState<HoveredRowTooltip | null>(null);
  const [isHudMinimized, setIsHudMinimized] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('insiderview.vdtProfileHudMinimized') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const syncHudDisplay = useCallback((result: VdtTripleProfileResult | null) => {
    if (!mountedRef.current) return;
    if (!result) {
      if (lastHudKeyRef.current !== '') {
        lastHudKeyRef.current = '';
        setHudDisplay(null);
      }
      return;
    }
    const h = result.hud;
    const key = `${h.contextLabel}|${h.contextSide}|${h.biasLabel}|${h.setupLabel}`;
    if (key === lastHudKeyRef.current) return;
    lastHudKeyRef.current = key;
    setHudDisplay({
      contextLabel: h.contextLabel,
      contextSide: h.contextSide,
      biasLabel: h.biasLabel,
      setupLabel: h.setupLabel,
    });
  }, []);

  const syncPeriodicNotice = useCallback((msg: string | null) => {
    if (!mountedRef.current) return;
    if (lastNoticeRef.current === msg) return;
    lastNoticeRef.current = msg;
    setPeriodicTfNotice(msg);
  }, []);

  const toggleHudMinimized = useCallback(() => {
    setIsHudMinimized((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('insiderview.vdtProfileHudMinimized', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const isLight = appTheme === 'light';
  const symbolLabel = instrument?.symbol || storeSelectedSymbol || 'BTCUSDT';
  const pricePrecision =
    typeof instrument?.pricePrecision === 'number' && Number.isFinite(instrument.pricePrecision)
      ? instrument.pricePrecision
      : 2;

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
      provUpper === 'DHAN' ||
      provUpper === 'UPSTOX' ||
      provUpper === 'NSE' ||
      provUpper === 'BSE' ||
      provUpper === 'MCX' ||
      idUpper.startsWith('FYERS:') ||
      idUpper.startsWith('NSE:') ||
      idUpper.startsWith('MCX:');
    return { isForexNy, isIndianMarket };
  }, [instrument]);

  // Fast-path O(1) / O(log N) replay candle slicing (zero 10k-array copies on 28Hz ticks)
  const replayCandles = useMemo(() => {
    if (!candles || candles.length === 0) return [];
    if (!isReplayActive) return candles;
    const cutoffMs = computeReplayCutoffTimestampMs(candles, isReplayActive, timeframe);
    if (cutoffMs === null) return candles;
    if (candles[candles.length - 1].openTimeMs <= cutoffMs) return candles;
    const endIdx = upperBoundCandlesByTime(candles, cutoffMs);
    return endIdx > 0 ? candles.slice(0, endIdx) : [];
  }, [candles, isReplayActive, timeframe]);

  // Pre-group periodic buckets once per candle/period change (never re-bucketed on pan/zoom)
  const periodicRawBuckets = useMemo(() => {
    if (!settings.enabled || settings.hidden || settings.scope !== 'periodic') return null;
    return groupCandlesByVdtPeriod(
      replayCandles,
      settings.periodicPeriod ?? '1D',
      marketFlags.isForexNy,
      marketFlags.isIndianMarket,
    );
  }, [
    marketFlags.isForexNy,
    marketFlags.isIndianMarket,
    replayCandles,
    settings.enabled,
    settings.hidden,
    settings.periodicPeriod,
    settings.scope,
  ]);

  const hasFixedRanges = Boolean(
    (fixedRangeDrawings && fixedRangeDrawings.length > 0) ||
      (draftFixedRangePoints && draftFixedRangePoints.length >= 2),
  );
  const shouldRenderAnything = Boolean(settings.enabled || hasFixedRanges);
  const hasVisibleContent = Boolean((settings.enabled && !settings.hidden) || hasFixedRanges);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const controller = controllerRef.current;
    if (!canvas || !controller || controller.getIsDisposed?.()) return;
    if (plotBounds.width <= 0 || plotBounds.height <= 0) return;

    const width = Math.max(1, Math.floor(plotBounds.width));
    const height = Math.max(1, Math.floor(plotBounds.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const nextHoverTargets: HoverableVdtStack[] = [];
    const nextHitRegions: Array<{ left: number; right: number; top: number; bottom: number }> = [];

    if (replayCandles.length === 0) {
      hoverTargetsRef.current = [];
      hitRegionsRef.current = [];
      syncPeriodicNotice(null);
      syncHudDisplay(null);
      ctx.restore();
      return;
    }

    // controller.priceToCoordinate & controller.timeToCoordinate already return plot-pane-local coordinates
    const priceToY = (price: number): number | null => {
      const raw = controller.priceToCoordinate(price);
      return raw !== null && Number.isFinite(raw) ? raw : null;
    };

    const timeToX = (tsMs: number): number | null => {
      const raw = controller.timeToCoordinate(Math.floor(tsMs / 1000));
      return raw !== null && Number.isFinite(raw) ? raw : null;
    };

    const tfMins = getTimeframeDurationMinutes(timeframe);
    const fpMap = footprintCandlesMapRef.current;
    const firstBar = replayCandles[0];
    const lastBar = replayCandles[replayCandles.length - 1];
    const replayGuard: VdtReplayGuard | null = isReplayActive
      ? {
          active: true,
          lastOpenMs: lastBar.openTimeMs,
          lastIsComplete: lastBar.isComplete !== false,
        }
      : null;

    const commonCacheKey = `${symbolLabel}|${footprintVersion}|${fpMap.size}|${settings.rowCount}|${settings.confluenceThreshold}|${pricePrecision}|${tfMins}|${isReplayActive ? 1 : 0}`;
    const fullDataKey = `${replayCandles.length}|${firstBar.openTimeMs}|${lastBar.openTimeMs}|${lastBar.close}|${lastBar.high}|${lastBar.low}|${lastBar.volume}|${lastBar.buyVolume ?? ''}|${lastBar.isComplete ? 1 : 0}|${commonCacheKey}`;

    // =========================================================================
    // PART A: Global V·D·T Profile (Visible / Session / Periodic / Last N)
    // =========================================================================
    if (settings.enabled && !settings.hidden) {
      if (settings.scope === 'periodic') {
        const vis = controller.getSourceCandleVisibleRange?.() ?? null;
        const periodic = computePeriodicVdtTripleProfiles({
          candles: replayCandles,
          footprintMap: fpMap,
          settings,
          pricePrecision,
          timeframeMinutes: tfMins,
          isForexNy: marketFlags.isForexNy,
          isIndianMarket: marketFlags.isIndianMarket,
          visibleIndexRange: vis,
          maxVisibleBuckets: 24,
          preGroupedBuckets: periodicRawBuckets,
          bucketCache: periodicBucketCacheRef.current,
          cacheKeyPrefix: `${settings.periodicPeriod ?? '1D'}|${commonCacheKey}`,
          replayGuard,
          expectedSymbol: symbolLabel,
        });

        if (periodic.timeframeTooLarge) {
          syncPeriodicNotice(
            `Chart TF (${timeframe}) ≥ ${periodic.period} Periodic — switch to lower TF or larger period`,
          );
          syncHudDisplay(null);
        } else {
          syncPeriodicNotice(null);
          syncHudDisplay(periodic.latestResult);

          for (let bIdx = 0; bIdx < periodic.buckets.length; bIdx += 1) {
            const bucket = periodic.buckets[bIdx];
            const firstXRaw = timeToX(bucket.startTimeMs);
            const lastCandle = bucket.candles[bucket.candles.length - 1];
            const nextStartRaw = bucket.nextBucketStartMs ? timeToX(bucket.nextBucketStartMs) : null;
            const lastCandleXRaw = timeToX(lastCandle.openTimeMs);

            // Skip off-screen buckets whose coordinates all project to null (no phantom x=0..140 stack)
            if (firstXRaw === null && lastCandleXRaw === null && nextStartRaw === null) {
              continue;
            }

            const sliceLeft = firstXRaw !== null ? firstXRaw : 0;
            let sliceRight: number;
            if (nextStartRaw !== null && nextStartRaw > sliceLeft + 8) {
              sliceRight = nextStartRaw;
            } else if (lastCandleXRaw !== null && lastCandleXRaw > sliceLeft + 8) {
              sliceRight = Math.min(width - 6, lastCandleXRaw + 24);
            } else {
              sliceRight = Math.min(width - 6, sliceLeft + 120);
            }

            if (sliceRight < 0 || sliceLeft > width) continue;
            const clampedLeft = Math.max(2, sliceLeft);
            const clampedRight = Math.min(width - 4, sliceRight);
            const sliceW = clampedRight - clampedLeft;
            if (sliceW < 28) continue;

            // Vertical period boundary separator
            if (sliceLeft >= 2 && sliceLeft <= width - 2) {
              ctx.save();
              ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(148, 163, 184, 0.16)';
              ctx.lineWidth = 1;
              ctx.setLineDash([3, 4]);
              ctx.beginPath();
              ctx.moveTo(Math.round(sliceLeft) + 0.5, 4);
              ctx.lineTo(Math.round(sliceLeft) + 0.5, height - 4);
              ctx.stroke();
              ctx.restore();
            }

            // Clipped period header badge at top of bucket (switches to compactLabel when narrow)
            if (sliceW >= 42) {
              const badgeX = clampedLeft + 4;
              const badgeY = 8;
              ctx.save();
              ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
              const fullW = ctx.measureText(bucket.label).width;
              const useCompactLbl = fullW + 20 > sliceW - 8;
              const headerText = useCompactLbl ? bucket.compactLabel : bucket.label;
              const lblW = useCompactLbl ? ctx.measureText(headerText).width : fullW;
              const pillW = Math.min(sliceW - 8, Math.ceil(lblW + 18));
              if (pillW >= 30) {
                drawRoundedRect(ctx, badgeX, badgeY, pillW, 17, 4);
                ctx.fillStyle = isLight ? 'rgba(241, 245, 249, 0.90)' : 'rgba(15, 23, 42, 0.80)';
                ctx.fill();
                ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(148, 163, 184, 0.22)';
                ctx.lineWidth = 1;
                ctx.stroke();

                const sideDot =
                  bucket.result.hud.contextSide === 'BUYERS'
                    ? isLight
                      ? '#059669'
                      : '#34D399'
                    : bucket.result.hud.contextSide === 'SELLERS'
                      ? isLight
                        ? '#E11D48'
                        : '#FB7185'
                      : isLight
                        ? '#64748B'
                        : '#94A3B8';
                ctx.fillStyle = sideDot;
                ctx.beginPath();
                ctx.arc(badgeX + 7, badgeY + 8.5, 2.5, 0, Math.PI * 2);
                ctx.fill();

                ctx.save();
                ctx.beginPath();
                ctx.rect(badgeX + 12, badgeY, Math.max(0, pillW - 14), 17);
                ctx.clip();
                ctx.fillStyle = isLight ? '#0F172A' : '#CBD5E1';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                ctx.fillText(headerText, badgeX + 13, badgeY + 9);
                ctx.restore();
              }
              ctx.restore();
            }

            // Period VWAP curve
            if (settings.showVwapLine && bucket.result.vwapPoints.length >= 2) {
              ctx.save();
              ctx.beginPath();
              let started = false;
              for (let i = 0; i < bucket.result.vwapPoints.length; i += 1) {
                const pt = bucket.result.vwapPoints[i];
                const x = timeToX(pt.openTimeMs);
                const y = priceToY(pt.value);
                if (x === null || y === null || x < clampedLeft || x > clampedRight) continue;
                if (!started) {
                  ctx.moveTo(x, y);
                  started = true;
                } else {
                  ctx.lineTo(x, y);
                }
              }
              if (started) {
                ctx.strokeStyle = isLight ? 'rgba(2, 132, 199, 0.5)' : 'rgba(125, 211, 252, 0.45)';
                ctx.lineWidth = 1.35;
                ctx.stroke();
              }
              ctx.restore();
            }

            // Period Triple-Confluence primary band + dashed POC spanning the slice
            if (settings.showConfluenceZones && bucket.result.zones.length > 0) {
              const zone = bucket.result.zones[0];
              const yHigh = priceToY(zone.highPrice);
              const yLow = priceToY(zone.lowPrice);
              const yPoc = priceToY(zone.pocPrice);
              if (yHigh !== null && yLow !== null) {
                const bandTop = Math.min(yHigh, yLow);
                const bandH = Math.max(3, Math.abs(yLow - yHigh));
                const isBuy = zone.side === 'BUYERS';
                ctx.fillStyle = isBuy ? 'rgba(16, 185, 129, 0.11)' : 'rgba(244, 63, 94, 0.10)';
                ctx.fillRect(clampedLeft + 1, bandTop, Math.max(2, sliceW - 2), bandH);
                nextHitRegions.push({
                  left: clampedLeft + 1,
                  right: clampedRight - 1,
                  top: bandTop - 4,
                  bottom: bandTop + bandH + 4,
                });

                if (yPoc !== null) {
                  ctx.save();
                  ctx.beginPath();
                  ctx.setLineDash([4, 4]);
                  ctx.moveTo(clampedLeft + 1, Math.round(yPoc) + 0.5);
                  ctx.lineTo(clampedRight - 2, Math.round(yPoc) + 0.5);
                  ctx.strokeStyle = isBuy
                    ? isLight
                      ? 'rgba(5, 150, 105, 0.8)'
                      : 'rgba(52, 211, 153, 0.78)'
                    : isLight
                      ? 'rgba(225, 29, 72, 0.8)'
                      : 'rgba(251, 113, 133, 0.78)';
                  ctx.lineWidth = 1.15;
                  ctx.stroke();
                  ctx.restore();
                }
              }
            }

            // Period 3-column VOLUME | DELTA | TIME stack with balanced opacity so candles remain legible
            const widthRatio = Math.max(0.24, Math.min(0.54, (settings.widthPercent || 24) / 56));
            const stackW = Math.max(
              32,
              Math.min(sliceW - 8, Math.min(200, Math.floor(sliceW * widthRatio))),
            );
            const stackX = clampedLeft + 4;
            const showColHdrs = sliceW >= 72 && stackW >= 46;
            const geom = drawThreeColumnVdtStack({
              ctx,
              result: bucket.result,
              stackLeft: stackX,
              totalStackW: stackW,
              headerY: 32,
              clipTopY: 30,
              clipBottomY: height - 4,
              isLight,
              dimLvnRows: settings.dimLvnRows,
              priceToY,
              showColumnHeaders: showColHdrs,
              compactHeaders: stackW < 152,
              alphaScale: 0.76,
            });
            nextHoverTargets.push({
              stackLeft: geom.stackLeft,
              stackRight: geom.stackRight,
              topY: 28,
              bottomY: height - 4,
              result: bucket.result,
              label: `${bucket.compactLabel} (${periodic.period})`,
            });
            nextHitRegions.push({
              left: geom.stackLeft - 4,
              right: geom.stackRight + 4,
              top: 8,
              bottom: height - 4,
            });
          }
        }
      } else {
        syncPeriodicNotice(null);

        // Single-scope V·D·T Profile (Visible Range / Current Session / Last N Bars) with 60-FPS caching
        let cacheKey = '';
        let result: VdtTripleProfileResult | null = null;
        let hasCandlesForScope = true;

        if (settings.scope === 'visible') {
          const vis = controller.getSourceCandleVisibleRange?.();
          let fromIdx = 0;
          let toIdx = replayCandles.length - 1;
          if (vis && Number.isFinite(vis.from) && Number.isFinite(vis.to)) {
            fromIdx = Math.max(0, Math.floor(vis.from) - 1);
            toIdx = Math.min(replayCandles.length - 1, Math.ceil(vis.to) + 1);
            if (fromIdx > toIdx) {
              hasCandlesForScope = false;
            }
          }
          cacheKey = `visible|${fromIdx}|${toIdx}|${fullDataKey}`;
          if (hasCandlesForScope) {
            if (singleScopeCacheRef.current?.key === cacheKey) {
              result = singleScopeCacheRef.current.result;
            } else {
              const scopedCandles =
                fromIdx === 0 && toIdx === replayCandles.length - 1
                  ? replayCandles
                  : replayCandles.slice(fromIdx, toIdx + 1);
              result = computeVdtTripleProfile({
                candles: scopedCandles,
                footprintMap: fpMap,
                settings,
                pricePrecision,
                timeframeMinutes: tfMins,
                minCandles: 1,
                replayGuard,
                expectedSymbol: symbolLabel,
              });
              singleScopeCacheRef.current = { key: cacheKey, result };
            }
          }
        } else if (settings.scope === 'session') {
          const sessionMode = resolveSessionDayMode(
            chartSettings.timezone,
            instrument?.dataProvider,
            instrument?.symbol || symbolLabel,
            instrument?.id,
          );
          cacheKey = `session|${sessionMode}|${fullDataKey}`;
          if (singleScopeCacheRef.current?.key === cacheKey) {
            result = singleScopeCacheRef.current.result;
          } else {
            // O(sessionBars) backward tail scan instead of scanning all 35k candles from 0
            const targetDay = formatSessionDayKeyForMode(lastBar.openTimeMs, sessionMode);
            let sessionStartIdx = replayCandles.length - 1;
            while (
              sessionStartIdx > 0 &&
              formatSessionDayKeyForMode(replayCandles[sessionStartIdx - 1].openTimeMs, sessionMode) ===
                targetDay
            ) {
              sessionStartIdx -= 1;
            }
            const scopedCandles = replayCandles.slice(sessionStartIdx);
            result = computeVdtTripleProfile({
              candles: scopedCandles,
              footprintMap: fpMap,
              settings,
              pricePrecision,
              timeframeMinutes: tfMins,
              minCandles: 1,
              replayGuard,
              expectedSymbol: symbolLabel,
            });
            singleScopeCacheRef.current = { key: cacheKey, result };
          }
        } else {
          // last_n
          const n = Math.max(20, Math.min(1000, Math.round(settings.lookbackBars || 200)));
          cacheKey = `last_n|${n}|${fullDataKey}`;
          if (singleScopeCacheRef.current?.key === cacheKey) {
            result = singleScopeCacheRef.current.result;
          } else {
            const scopedCandles =
              replayCandles.length > n ? replayCandles.slice(-n) : replayCandles;
            result = computeVdtTripleProfile({
              candles: scopedCandles,
              footprintMap: fpMap,
              settings,
              pricePrecision,
              timeframeMinutes: tfMins,
              minCandles: 1,
              replayGuard,
              expectedSymbol: symbolLabel,
            });
            singleScopeCacheRef.current = { key: cacheKey, result };
          }
        }

        syncHudDisplay(result);

        if (result) {
          const widthPct = Math.max(14, Math.min(40, settings.widthPercent || 24)) / 100;
          const totalStackW = Math.max(138, Math.min(340, Math.floor(width * widthPct)));
          const rightPad = 8;
          const stackRight = width - rightPad;
          const stackLeft = Math.max(40, stackRight - totalStackW);
          const headerTopY = 14;
          const dividerTopY = headerTopY + 14;

          // 1. Scoped VWAP Curve
          if (settings.showVwapLine && result.vwapPoints.length >= 2) {
            ctx.save();
            ctx.beginPath();
            let started = false;
            for (let i = 0; i < result.vwapPoints.length; i += 1) {
              const pt = result.vwapPoints[i];
              const x = timeToX(pt.openTimeMs);
              const y = priceToY(pt.value);
              if (x === null || y === null || x > stackLeft - 6) continue;
              if (!started) {
                ctx.moveTo(x, y);
                started = true;
              } else {
                ctx.lineTo(x, y);
              }
            }
            if (started) {
              ctx.strokeStyle = isLight ? 'rgba(2, 132, 199, 0.58)' : 'rgba(125, 211, 252, 0.52)';
              ctx.lineWidth = 1.65;
              ctx.lineJoin = 'round';
              ctx.stroke();
            }
            ctx.restore();
          }

          // 2. Triple-Confluence Zones + Dashed POC + Purple "Hours Here" Bracket
          if (settings.showConfluenceZones && result.zones.length > 0) {
            for (const zone of result.zones) {
              const yHigh = priceToY(zone.highPrice);
              const yLow = priceToY(zone.lowPrice);
              const yPoc = priceToY(zone.pocPrice);
              if (yHigh === null || yLow === null) continue;

              const bandTop = Math.min(yHigh, yLow);
              const bandH = Math.max(4, Math.abs(yLow - yHigh));
              const isBuy = zone.side === 'BUYERS';

              const xStartRaw = timeToX(zone.bracketStartMs);
              const xEndRaw = timeToX(zone.bracketEndMs);
              const zoneStartX =
                xStartRaw !== null ? Math.max(6, Math.min(stackLeft - 24, xStartRaw - 10)) : 8;
              const zoneRightX = stackLeft - 4;

              if (zoneRightX > zoneStartX + 4) {
                ctx.fillStyle = isBuy
                  ? zone.isPrimary
                    ? isLight
                      ? 'rgba(16, 185, 129, 0.13)'
                      : 'rgba(16, 185, 129, 0.12)'
                    : 'rgba(16, 185, 129, 0.06)'
                  : zone.isPrimary
                    ? isLight
                      ? 'rgba(244, 63, 94, 0.12)'
                      : 'rgba(244, 63, 94, 0.11)'
                    : 'rgba(244, 63, 94, 0.06)';
                ctx.fillRect(zoneStartX, bandTop, zoneRightX - zoneStartX, bandH);
                nextHitRegions.push({
                  left: zoneStartX,
                  right: zoneRightX,
                  top: bandTop - 4,
                  bottom: bandTop + bandH + 4,
                });

                if (yPoc !== null && zone.isPrimary) {
                  ctx.save();
                  ctx.beginPath();
                  ctx.setLineDash([4, 4]);
                  ctx.moveTo(zoneStartX, Math.round(yPoc) + 0.5);
                  ctx.lineTo(zoneRightX, Math.round(yPoc) + 0.5);
                  ctx.strokeStyle = isBuy
                    ? isLight
                      ? 'rgba(5, 150, 105, 0.85)'
                      : 'rgba(52, 211, 153, 0.82)'
                    : isLight
                      ? 'rgba(225, 29, 72, 0.85)'
                      : 'rgba(251, 113, 133, 0.82)';
                  ctx.lineWidth = 1.25;
                  ctx.stroke();
                  ctx.restore();
                }
              }

              // Guard off-screen / behind-stack brackets so no phantom bracket pins onto unrelated bars
              if (
                zone.isPrimary &&
                settings.showTimeBracket &&
                xStartRaw !== null &&
                xEndRaw !== null &&
                xEndRaw >= 8 &&
                xStartRaw <= stackLeft - 10
              ) {
                const bx1 = Math.max(10, Math.min(stackLeft - 44, xStartRaw));
                const bx2 = Math.max(bx1 + 26, Math.min(stackLeft - 14, xEndRaw));
                const bracketY = Math.min(height - 14, bandTop + bandH + 10);

                ctx.save();
                ctx.strokeStyle = isLight ? '#7C3AED' : '#A78BFA';
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.moveTo(bx1, bracketY - 4);
                ctx.lineTo(bx1, bracketY + 4);
                ctx.moveTo(bx1, bracketY);
                ctx.lineTo(bx2, bracketY);
                ctx.moveTo(bx2, bracketY - 4);
                ctx.lineTo(bx2, bracketY + 4);
                ctx.stroke();

                const badgeText = zone.durationLabel;
                ctx.font =
                  '600 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
                const textW = ctx.measureText(badgeText).width;
                const pillW = Math.ceil(textW + 16);
                const pillH = 20;
                const pillX = Math.max(
                  10,
                  Math.min(stackLeft - pillW - 10, Math.round((bx1 + bx2 - pillW) / 2)),
                );
                const pillY = Math.max(dividerTopY + 4, bandTop - pillH - 8);

                drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 5);
                ctx.fillStyle = isLight ? 'rgba(245, 243, 255, 0.94)' : 'rgba(30, 27, 58, 0.90)';
                ctx.fill();
                ctx.strokeStyle = isLight
                  ? 'rgba(124, 58, 237, 0.55)'
                  : 'rgba(167, 139, 250, 0.58)';
                ctx.lineWidth = 1;
                ctx.stroke();

                ctx.fillStyle = isLight ? '#5B21B6' : '#DDD6FE';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(badgeText, pillX + pillW / 2, pillY + pillH / 2 + 0.5);
                ctx.restore();
              }
            }
          }

          // 3. Synchronized Right-Side 3-Column Stack
          const geom = drawThreeColumnVdtStack({
            ctx,
            result,
            stackLeft,
            totalStackW,
            headerY: headerTopY,
            clipTopY: dividerTopY,
            clipBottomY: height - 4,
            isLight,
            dimLvnRows: settings.dimLvnRows,
            priceToY,
            showColumnHeaders: true,
          });
          nextHoverTargets.push({
            stackLeft: geom.stackLeft,
            stackRight: geom.stackRight,
            topY: dividerTopY,
            bottomY: height - 4,
            result,
          });
          nextHitRegions.push({
            left: geom.stackLeft - 4,
            right: geom.stackRight + 4,
            top: headerTopY - 6,
            bottom: height - 4,
          });
        }
      }
    } else {
      syncPeriodicNotice(null);
      syncHudDisplay(null);
    }

    // =========================================================================
    // PART B: Fixed Range V·D·T ('frvdt') Drawings + Live Drag Preview
    // =========================================================================
    const frEntries: Array<{
      id: string;
      p0: ChartPoint;
      p1: ChartPoint;
      isDraft: boolean;
      isSelected: boolean;
    }> = [];

    if (fixedRangeDrawings && fixedRangeDrawings.length > 0) {
      for (const d of fixedRangeDrawings) {
        if (d.tool === 'frvdt' && d.visible !== false && d.points.length >= 2) {
          frEntries.push({
            id: d.id,
            p0: d.points[0],
            p1: d.points[1],
            isDraft: false,
            isSelected: selectedDrawingId === d.id,
          });
        }
      }
    }

    if (draftFixedRangePoints && draftFixedRangePoints.length >= 2) {
      frEntries.push({
        id: 'frvdt-draft-preview',
        p0: draftFixedRangePoints[0],
        p1: draftFixedRangePoints[1],
        isDraft: true,
        isSelected: false,
      });
    }

    for (const entry of frEntries) {
      if (!Number.isFinite(entry.p0.timeSec) || !Number.isFinite(entry.p1.timeSec)) continue;
      const t0Sec = normalizeEpochSec(entry.p0.timeSec);
      const t1Sec = normalizeEpochSec(entry.p1.timeSec);
      const minTSec = Math.min(t0Sec, t1Sec);
      const maxTSec = Math.max(t0Sec, t1Sec);
      const minMs = minTSec * 1000;
      const maxMs = maxTSec * 1000 + 999; // Matches Math.floor(openTimeMs / 1000) <= maxTSec exactly

      // O(log N) binary search matching computeRangePriceBounds exact [minTSec, maxTSec]
      const startIdx = lowerBoundCandlesByTime(replayCandles, minMs);
      const endExclusive = upperBoundCandlesByTime(replayCandles, maxMs);
      if (endExclusive <= startIdx) continue;

      const x0Raw = timeToX(minTSec * 1000);
      const x1Raw = timeToX(maxTSec * 1000);
      if (x0Raw === null && x1Raw === null) {
        // Check if inner candles are visible when both outer endpoints scrolled off-screen
        const firstInX = timeToX(replayCandles[startIdx].openTimeMs);
        const lastInX = timeToX(replayCandles[endExclusive - 1].openTimeMs);
        if (firstInX === null && lastInX === null) continue;
      }

      const resolvedX0 = x0Raw ?? 0;
      const resolvedX1 = x1Raw ?? width;
      const boxLeft = Math.min(resolvedX0, resolvedX1);
      const boxRight = Math.max(resolvedX0, resolvedX1);
      const boxW = boxRight - boxLeft;
      if (boxRight < 0 || boxLeft > width || boxW < 12) continue;

      const rFirst = replayCandles[startIdx];
      const rLast = replayCandles[endExclusive - 1];
      const frCacheKey = `${startIdx}|${endExclusive}|${rFirst.openTimeMs}|${rLast.openTimeMs}|${rLast.close}|${rLast.high}|${rLast.low}|${rLast.volume}|${rLast.buyVolume ?? ''}|${rLast.isComplete ? 1 : 0}|${commonCacheKey}`;

      let frResult: VdtTripleProfileResult | null;
      const frCache = frvdtCacheRef.current;
      if (frCache.has(frCacheKey)) {
        frResult = frCache.get(frCacheKey) ?? null;
        frCache.delete(frCacheKey);
        frCache.set(frCacheKey, frResult);
      } else {
        const rangeCandles = replayCandles.slice(startIdx, endExclusive);
        frResult = computeVdtTripleProfile({
          candles: rangeCandles,
          footprintMap: fpMap,
          settings,
          pricePrecision,
          timeframeMinutes: tfMins,
          minCandles: 1,
          replayGuard,
          expectedSymbol: symbolLabel,
        });
        if (frCache.size >= 64) {
          const oldest = frCache.keys().next().value;
          if (oldest !== undefined) frCache.delete(oldest);
        }
        frCache.set(frCacheKey, frResult);
      }
      if (!frResult) continue;

      const yTopRaw = priceToY(frResult.maxPrice);
      const yBotRaw = priceToY(frResult.minPrice);
      if (yTopRaw === null || yBotRaw === null) continue;

      const boxTop = Math.max(4, Math.min(yTopRaw, yBotRaw) - 4);
      const boxBottom = Math.min(height - 4, Math.max(yTopRaw, yBotRaw) + 4);
      const boxH = boxBottom - boxTop;
      if (boxH < 16) continue;

      const alphaScale = entry.isDraft ? 0.85 : 1;
      const clampedLeft = Math.max(2, boxLeft);
      const clampedRight = Math.min(width - 2, boxRight);
      const visBoxW = clampedRight - clampedLeft;
      if (visBoxW < 16) continue;

      ctx.save();
      if (alphaScale < 1) ctx.globalAlpha = alphaScale;

      // Subtle institutional backdrop fill inside Fixed Range bounds
      ctx.fillStyle = isLight
        ? entry.isSelected
          ? 'rgba(14, 165, 233, 0.08)'
          : 'rgba(241, 245, 249, 0.24)'
        : entry.isSelected
          ? 'rgba(34, 211, 238, 0.07)'
          : 'rgba(8, 13, 26, 0.26)';
      ctx.fillRect(clampedLeft, boxTop, visBoxW, boxH);

      // Guard narrow visible box so stack never spills past the right border
      if (visBoxW < 34) {
        ctx.restore();
        continue;
      }

      const maxStackForBox = Math.max(26, visBoxW - 8);
      const desiredStackW = Math.floor(
        visBoxW * Math.max(0.32, Math.min(0.62, (settings.widthPercent || 24) / 52)),
      );
      const stackW = Math.min(maxStackForBox, Math.min(250, Math.max(36, desiredStackW)));
      const stackLeft = Math.max(clampedLeft + 4, clampedRight - stackW - 4);
      const headerY = Math.max(10, boxTop + 8);
      const bodyTopY = boxTop + 20;

      // Scoped VWAP inside the Fixed Range box
      if (settings.showVwapLine && frResult.vwapPoints.length >= 2) {
        ctx.save();
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < frResult.vwapPoints.length; i += 1) {
          const pt = frResult.vwapPoints[i];
          const x = timeToX(pt.openTimeMs);
          const y = priceToY(pt.value);
          if (x === null || y === null || x < clampedLeft || x > stackLeft - 3) continue;
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        if (started) {
          ctx.strokeStyle = isLight ? 'rgba(2, 132, 199, 0.56)' : 'rgba(125, 211, 252, 0.52)';
          ctx.lineWidth = 1.45;
          ctx.stroke();
        }
        ctx.restore();
      }

      // Primary Triple-Confluence Zone + Dashed POC + "Xh Here" pill inside box
      if (settings.showConfluenceZones && frResult.zones.length > 0) {
        const zone = frResult.zones[0];
        const zyHigh = priceToY(zone.highPrice);
        const zyLow = priceToY(zone.lowPrice);
        const zyPoc = priceToY(zone.pocPrice);
        if (zyHigh !== null && zyLow !== null) {
          const zTop = Math.min(zyHigh, zyLow);
          const zH = Math.max(3, Math.abs(zyLow - zyHigh));
          const isBuy = zone.side === 'BUYERS';
          const zSpanW = Math.max(0, stackLeft - clampedLeft - 4);

          if (zSpanW > 8) {
            ctx.fillStyle = isBuy ? 'rgba(16, 185, 129, 0.13)' : 'rgba(244, 63, 94, 0.12)';
            ctx.fillRect(clampedLeft + 2, zTop, zSpanW, zH);

            if (zyPoc !== null) {
              ctx.save();
              ctx.beginPath();
              ctx.setLineDash([4, 4]);
              ctx.moveTo(clampedLeft + 2, Math.round(zyPoc) + 0.5);
              ctx.lineTo(stackLeft - 3, Math.round(zyPoc) + 0.5);
              ctx.strokeStyle = isBuy
                ? isLight
                  ? 'rgba(5, 150, 105, 0.85)'
                  : 'rgba(52, 211, 153, 0.84)'
                : isLight
                  ? 'rgba(225, 29, 72, 0.85)'
                  : 'rgba(251, 113, 133, 0.84)';
              ctx.lineWidth = 1.25;
              ctx.stroke();
              ctx.restore();
            }

            if (settings.showTimeBracket) {
              const badgeText = zone.durationLabel;
              ctx.save();
              ctx.font =
                '600 9.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
              const tw = ctx.measureText(badgeText).width;
              const pw = Math.ceil(tw + 12);
              const ph = 17;
              if (pw <= stackLeft - clampedLeft - 10) {
                const px = Math.max(clampedLeft + 4, Math.min(stackLeft - pw - 6, clampedLeft + 8));
                const py = Math.max(bodyTopY + 2, zTop - ph - 4);
                drawRoundedRect(ctx, px, py, pw, ph, 4);
                ctx.fillStyle = isLight ? 'rgba(245, 243, 255, 0.94)' : 'rgba(30, 27, 58, 0.90)';
                ctx.fill();
                ctx.strokeStyle = isLight
                  ? 'rgba(124, 58, 237, 0.5)'
                  : 'rgba(167, 139, 250, 0.55)';
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.fillStyle = isLight ? '#5B21B6' : '#DDD6FE';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(badgeText, px + pw / 2, py + ph / 2 + 0.5);
              }
              ctx.restore();
            }
          }
        }
      }

      // Synchronized 3-column VOLUME | DELTA | TIME stack inside Fixed Range box
      const frGeom = drawThreeColumnVdtStack({
        ctx,
        result: frResult,
        stackLeft,
        totalStackW: stackW,
        headerY,
        clipTopY: bodyTopY,
        clipBottomY: boxBottom - 2,
        isLight,
        dimLvnRows: settings.dimLvnRows,
        priceToY,
        showColumnHeaders: stackW >= 56 && boxH >= 48,
        compactHeaders: stackW < 152,
        alphaScale,
      });

      // Compact top-left context header pill inside the Fixed Range box
      if (visBoxW >= 96) {
        const tag =
          frResult.hud.biasLabel !== '—'
            ? `V·D·T · ${frResult.hud.contextLabel} · ${frResult.hud.biasLabel}`
            : `V·D·T · ${frResult.hud.contextLabel}`;
        ctx.save();
        ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        const tw = ctx.measureText(tag).width;
        const maxTagW = Math.max(0, stackLeft - clampedLeft - 10);
        const pillW = Math.min(maxTagW, Math.ceil(tw + 14));
        if (pillW >= 56) {
          drawRoundedRect(ctx, clampedLeft + 5, boxTop + 4, pillW, 16, 4);
          ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(8, 12, 24, 0.86)';
          ctx.fill();
          ctx.strokeStyle =
            frResult.hud.contextSide === 'BUYERS'
              ? 'rgba(52, 211, 153, 0.45)'
              : frResult.hud.contextSide === 'SELLERS'
                ? 'rgba(251, 113, 133, 0.45)'
                : 'rgba(56, 189, 248, 0.35)';
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.save();
          ctx.beginPath();
          ctx.rect(clampedLeft + 8, boxTop + 4, Math.max(0, pillW - 6), 16);
          ctx.clip();
          ctx.fillStyle =
            frResult.hud.contextSide === 'BUYERS'
              ? isLight
                ? '#059669'
                : '#34D399'
              : frResult.hud.contextSide === 'SELLERS'
                ? isLight
                  ? '#E11D48'
                  : '#FB7185'
                : isLight
                  ? '#0369A1'
                  : '#67E8F9';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(tag, clampedLeft + 11, boxTop + 12.5);
          ctx.restore();
        }
        ctx.restore();
      }

      if (!entry.isDraft) {
        nextHoverTargets.push({
          stackLeft: frGeom.stackLeft,
          stackRight: frGeom.stackRight,
          topY: boxTop,
          bottomY: boxBottom,
          result: frResult,
          label: 'FIXED V·D·T',
        });
      }

      ctx.restore();
    }

    hoverTargetsRef.current = nextHoverTargets;
    hitRegionsRef.current = nextHitRegions;
    ctx.restore();
  }, [
    chartSettings.timezone,
    controllerRef,
    draftFixedRangePoints,
    fixedRangeDrawings,
    footprintCandlesMapRef,
    footprintVersion,
    instrument?.dataProvider,
    instrument?.id,
    instrument?.symbol,
    isLight,
    isReplayActive,
    marketFlags.isForexNy,
    marketFlags.isIndianMarket,
    periodicRawBuckets,
    plotBounds.height,
    plotBounds.width,
    pricePrecision,
    replayCandles,
    selectedDrawingId,
    settings,
    symbolLabel,
    syncHudDisplay,
    syncPeriodicNotice,
    timeframe,
  ]);

  const requestDraw = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = window.requestAnimationFrame(() => {
      rafIdRef.current = null;
      draw();
    });
  }, [draw]);

  const hitTestPoint = useCallback(
    (plotX: number, plotY: number): boolean => {
      if (!settings.enabled || settings.hidden) return false;
      const regions = hitRegionsRef.current;
      for (let i = 0; i < regions.length; i += 1) {
        const r = regions[i];
        if (plotX >= r.left && plotX <= r.right && plotY >= r.top && plotY <= r.bottom) {
          return true;
        }
      }
      return false;
    },
    [settings.enabled, settings.hidden],
  );

  useImperativeHandle(ref, () => ({ requestDraw, hitTestPoint }), [requestDraw, hitTestPoint]);

  useEffect(() => {
    requestDraw();
  }, [requestDraw, svgTick, footprintVersion, plotBounds.width, plotBounds.height]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  // O(1) mouse hover inspection over ANY visible 3-column V·D·T stack (detached cleanly when hidden)
  useEffect(() => {
    if (!hasVisibleContent) {
      setHoveredTooltip(null);
      return;
    }
    const clearTooltip = () => setHoveredTooltip((prev) => (prev ? null : prev));

    const handleMouseMove = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest('[role="dialog"], .chart-context-menu')) {
        clearTooltip();
        return;
      }
      const canvas = canvasRef.current;
      const targets = hoverTargetsRef.current;
      const controller = controllerRef.current;
      if (!canvas || targets.length === 0 || !controller) {
        clearTooltip();
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;

      let matchedTarget: HoverableVdtStack | null = null;
      for (let t = targets.length - 1; t >= 0; t -= 1) {
        const tgt = targets[t];
        if (
          localX >= tgt.stackLeft - 4 &&
          localX <= tgt.stackRight + 4 &&
          localY >= tgt.topY &&
          localY <= tgt.bottomY
        ) {
          matchedTarget = tgt;
          break;
        }
      }
      if (!matchedTarget) {
        clearTooltip();
        return;
      }

      // O(1) price bin lookup via coordinateToPrice, with graceful fallback when mock omits it
      let matched: VdtProfileRow | null = null;
      const res = matchedTarget.result;
      const hoveredPrice = controller.coordinateToPrice?.(localY);
      if (
        typeof hoveredPrice === 'number' &&
        Number.isFinite(hoveredPrice) &&
        res.priceStep > 0
      ) {
        const idx = Math.floor((hoveredPrice - res.minPrice) / res.priceStep);
        if (idx >= 0 && idx < res.rows.length) {
          matched = res.rows[idx];
        }
      } else {
        for (let i = 0; i < res.rows.length; i += 1) {
          const row = res.rows[i];
          const yTop = controller.priceToCoordinate(row.priceHigh);
          const yBot = controller.priceToCoordinate(row.priceLow);
          if (yTop === null || yBot === null) continue;
          const rMin = Math.min(yTop, yBot);
          const rMax = Math.max(yTop, yBot);
          if (localY >= rMin && localY <= rMax) {
            matched = row;
            break;
          }
        }
      }

      if (matched) {
        const qY = Math.round(localY / 4) * 4;
        setHoveredTooltip((prev) => {
          if (
            prev &&
            prev.row.index === matched!.index &&
            prev.label === matchedTarget!.label &&
            prev.stackLeft === matchedTarget!.stackLeft &&
            Math.abs(prev.y - qY) < 4
          ) {
            return prev;
          }
          return {
            row: matched!,
            stackLeft: matchedTarget!.stackLeft,
            stackRight: matchedTarget!.stackRight,
            y: qY,
            label: matchedTarget!.label,
          };
        });
      } else {
        clearTooltip();
      }
    };

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('blur', clearTooltip);
    document.addEventListener('mouseleave', clearTooltip);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('blur', clearTooltip);
      document.removeEventListener('mouseleave', clearTooltip);
    };
  }, [controllerRef, hasVisibleContent]);

  if (!shouldRenderAnything) return null;

  const hud = settings.enabled && !settings.hidden ? hudDisplay : null;
  const contextColor =
    hud?.contextSide === 'BUYERS'
      ? isLight
        ? '#059669'
        : '#34D399'
      : hud?.contextSide === 'SELLERS'
        ? isLight
          ? '#E11D48'
          : '#FB7185'
        : isLight
          ? '#475569'
          : '#94A3B8';
  const biasColor =
    hud?.biasLabel === 'LONG'
      ? isLight
        ? '#059669'
        : '#10B981'
      : hud?.biasLabel === 'SHORT'
        ? isLight
          ? '#E11D48'
          : '#F43F5E'
        : isLight
          ? '#64748B'
          : '#94A3B8';

  const scopeBadge =
    settings.scope === 'periodic'
      ? `${settings.periodicPeriod ?? '1D'} PER`
      : settings.scope === 'session'
        ? 'SESS'
        : settings.scope === 'last_n'
          ? `${settings.lookbackBars}B`
          : null;

  const contextHudNode =
    settings.enabled && !settings.hidden && settings.showTopHud && !isHudMinimized && hud ? (
      <div
        data-testid="vdt-top-context-hud"
        style={{
          ...(hudPortalContainer
            ? { position: 'relative' as const }
            : {
                position: 'absolute' as const,
                left: plotBounds.left + 12,
                top: plotBounds.top + 44,
                zIndex: 14,
              }),
          display: 'inline-flex',
          alignItems: 'center',
          gap: 11,
          padding: '4px 10px',
          borderRadius: 6,
          backgroundColor: isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(8, 12, 24, 0.86)',
          border: `1px solid ${isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(56, 189, 248, 0.24)'}`,
          boxShadow: isLight
            ? '0 4px 14px rgba(15, 23, 42, 0.08)'
            : '0 6px 18px rgba(0, 0, 0, 0.42)',
          pointerEvents: 'none',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          userSelect: 'none',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span style={{ fontSize: 10, fontWeight: 700, color: isLight ? '#0F172A' : '#F8FAFC' }}>
            {symbolLabel}
          </span>
          <span style={{ fontSize: 8.5, color: isLight ? '#64748B' : '#94A3B8' }}>
            {String(timeframe).toUpperCase()}
            {scopeBadge ? ` · ${scopeBadge}` : ''}
          </span>
        </div>

        <div
          style={{
            width: 1,
            height: 20,
            backgroundColor: isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(148, 163, 184, 0.18)',
          }}
        />

        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span style={{ fontSize: 8, letterSpacing: '0.06em', color: '#64748B' }}>CONTEXT</span>
          <span
            data-testid="vdt-hud-context-label"
            style={{ fontSize: 10, fontWeight: 700, color: contextColor, letterSpacing: '0.03em' }}
          >
            {hud.contextLabel}
          </span>
        </div>

        <div
          style={{
            width: 1,
            height: 20,
            backgroundColor: isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(148, 163, 184, 0.18)',
          }}
        />

        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span style={{ fontSize: 8, letterSpacing: '0.06em', color: '#64748B' }}>BIAS</span>
          <span
            data-testid="vdt-hud-bias-label"
            style={{ fontSize: 10, fontWeight: 700, color: biasColor }}
          >
            {hud.biasLabel}
          </span>
        </div>

        <div
          style={{
            width: 1,
            height: 20,
            backgroundColor: isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(148, 163, 184, 0.18)',
          }}
        />

        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span style={{ fontSize: 8, letterSpacing: '0.06em', color: '#64748B' }}>SETUP</span>
          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              color: isLight ? '#0284C7' : '#38BDF8',
              letterSpacing: '0.04em',
            }}
          >
            {hud.setupLabel}
          </span>
        </div>
      </div>
    ) : null;

  const periodicNoticeNode =
    settings.enabled && !settings.hidden && periodicTfNotice ? (
      <div
        data-testid="vdt-periodic-tf-notice"
        style={{
          ...(hudPortalContainer
            ? { position: 'relative' as const }
            : {
                position: 'absolute' as const,
                left: plotBounds.left + 12,
                top: plotBounds.top + 44,
                zIndex: 14,
              }),
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          padding: '4px 9px',
          borderRadius: 6,
          backgroundColor: isLight ? 'rgba(254, 243, 199, 0.92)' : 'rgba(30, 27, 58, 0.88)',
          border: `1px solid ${isLight ? 'rgba(217, 119, 6, 0.35)' : 'rgba(167, 139, 250, 0.4)'}`,
          color: isLight ? '#92400E' : '#DDD6FE',
          fontSize: 10.5,
          fontWeight: 600,
          pointerEvents: 'none',
        }}
      >
        {periodicTfNotice}
      </div>
    ) : null;

  const portalStack =
    settings.enabled && hudPortalContainer
      ? createPortal(
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 4,
              pointerEvents: 'none',
            }}
          >
            <div
              data-testid="vdt-profile-legend-row"
              title="Double-click for V·D·T Profile settings"
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onOpenSettings?.();
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '2px 7px',
                borderRadius: 5,
                backgroundColor: isLight ? 'rgba(241, 245, 249, 0.88)' : 'rgba(15, 23, 42, 0.72)',
                border: `1px solid ${isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(56, 189, 248, 0.24)'}`,
                fontSize: 11,
                color: isLight ? '#0F172A' : '#E2E8F0',
                pointerEvents: 'auto',
                cursor: 'pointer',
                userSelect: 'none',
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: 'linear-gradient(135deg, #22D3EE, #34D399, #A78BFA)',
                  flexShrink: 0,
                  opacity: settings.hidden ? 0.45 : 1,
                }}
              />
              <span style={{ fontWeight: 700, letterSpacing: '0.02em' }}>
                V·D·T Profile
                {settings.scope === 'periodic' ? ` (${settings.periodicPeriod ?? '1D'})` : ''}
              </span>
              <span style={{ color: contextColor, fontWeight: 600, fontSize: 10.5 }}>
                {hud ? hud.contextLabel : 'VOLUME · DELTA · TIME'}
              </span>
              <button
                type="button"
                title={settings.hidden ? 'Show V·D·T Profile' : 'Hide V·D·T Profile'}
                data-testid="vdt-legend-toggle-hide"
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateSettings?.({ hidden: !settings.hidden });
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 2,
                  cursor: 'pointer',
                  color: isLight ? '#475569' : '#94A3B8',
                  display: 'inline-flex',
                }}
              >
                {settings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                title={isHudMinimized ? 'Expand Top Context HUD' : 'Minimize Top Context HUD'}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleHudMinimized();
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 2,
                  cursor: 'pointer',
                  color: isLight ? '#475569' : '#94A3B8',
                  display: 'inline-flex',
                }}
              >
                {isHudMinimized ? <Maximize2 size={11} /> : <Minus size={11} />}
              </button>
              <button
                type="button"
                title="V·D·T Triple Profile Settings"
                data-testid="vdt-legend-settings-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings?.();
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 2,
                  cursor: 'pointer',
                  color: isLight ? '#475569' : '#94A3B8',
                  display: 'inline-flex',
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                title="Remove V·D·T Triple Profile"
                data-testid="vdt-legend-remove-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleOff?.();
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 2,
                  cursor: 'pointer',
                  color: '#F43F5E',
                  display: 'inline-flex',
                }}
              >
                <SolidTrashIcon size={12} />
              </button>
            </div>
            {contextHudNode}
            {periodicNoticeNode}
          </div>,
          hudPortalContainer,
        )
      : null;

  // Flip tooltip to right of stack when left-edge Periodic/FRVDT stack has insufficient left space
  const tooltipWidth = 172;
  const tooltipLeft = hoveredTooltip
    ? hoveredTooltip.stackLeft - 12 - tooltipWidth >= 8
      ? plotBounds.left + hoveredTooltip.stackLeft - 12 - tooltipWidth
      : Math.min(
          plotBounds.left + Math.max(8, plotBounds.width - tooltipWidth - 8),
          plotBounds.left + hoveredTooltip.stackRight + 10,
        )
    : 0;

  return (
    <>
      <canvas
        ref={canvasRef}
        data-testid="vdt-triple-profile-canvas"
        style={{
          position: 'absolute',
          left: plotBounds.left,
          top: plotBounds.top,
          width: Math.max(1, plotBounds.width),
          height: Math.max(1, plotBounds.height),
          pointerEvents: 'none',
          zIndex: 6,
        }}
      />

      {/* Fallback HUD placement only when no left-stack portal container is provided */}
      {!hudPortalContainer && contextHudNode}
      {!hudPortalContainer && periodicNoticeNode}

      {/* Interactive Hover Tooltip with WCAG-safe Dark & Light Mode Contrast */}
      {hoveredTooltip && (
        <div
          data-testid="vdt-hover-tooltip"
          style={{
            position: 'absolute',
            left: tooltipLeft,
            top: Math.max(
              plotBounds.top + 12,
              Math.min(
                plotBounds.top + plotBounds.height - 104,
                plotBounds.top + hoveredTooltip.y - 38,
              ),
            ),
            width: tooltipWidth,
            zIndex: 20,
            padding: '6px 9px',
            borderRadius: 6,
            backgroundColor: isLight ? 'rgba(255, 255, 255, 0.97)' : 'rgba(9, 13, 25, 0.94)',
            border: `1px solid ${isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(56, 189, 248, 0.34)'}`,
            boxShadow: isLight
              ? '0 6px 18px rgba(15, 23, 42, 0.12)'
              : '0 8px 22px rgba(0, 0, 0, 0.45)',
            pointerEvents: 'none',
            fontSize: 10.5,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            color: isLight ? '#0F172A' : '#E2E8F0',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, marginBottom: 4 }}>
            <span>@ {hoveredTooltip.row.priceFormatted}</span>
            {hoveredTooltip.row.isTripleConfluence ? (
              <span style={{ color: isLight ? '#0284C7' : '#22D3EE', fontSize: 9.5 }}>3× ALIGN</span>
            ) : hoveredTooltip.label ? (
              <span style={{ color: isLight ? '#64748B' : '#94A3B8', fontSize: 9 }}>
                {hoveredTooltip.label}
              </span>
            ) : null}
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              color: isLight ? '#0369A1' : '#67E8F9',
            }}
          >
            <span>VOL</span>
            <span>{formatVdtCompactVolume(hoveredTooltip.row.volume)}</span>
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              color:
                hoveredTooltip.row.delta >= 0
                  ? isLight
                    ? '#059669'
                    : '#34D399'
                  : isLight
                    ? '#E11D48'
                    : '#FB7185',
            }}
          >
            <span>DELTA</span>
            <span>
              {hoveredTooltip.row.delta >= 0 ? '+' : ''}
              {formatVdtCompactVolume(hoveredTooltip.row.delta)}
            </span>
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              color: isLight ? '#6D28D9' : '#C4B5FD',
            }}
          >
            <span>TIME</span>
            <span>
              {formatVdtDuration(hoveredTooltip.row.timeMs)} ({hoveredTooltip.row.timeBars}b)
            </span>
          </div>
        </div>
      )}

      {portalStack}
    </>
  );
});
