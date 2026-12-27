import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import {
  buildViewportScreenBubbles,
  compactCandlesForBubbleWorker,
  computeInstitutionalVolumeBubbles,
  extractFootprintLevelsForWorker,
  formatCompactBubbleValue,
  resolveBubbleDataTier,
  resolveEffectiveBubbleMode,
  type BubbleKeyLevel,
  type BubbleViewportStabilityState,
  type InstitutionalBubbleEngineResult,
  type ScreenVolumeBubble,
} from '../../chart-engine/institutional-volume-bubbles';
import { getMarketPeriodKeys, resolvePeriodMarketMode } from '../../chart-engine/period-separators';
import { computeVolumeProfile } from '../../chart-engine/volume-profile';
import type {
  AppThemeId,
  CanonicalCandle,
  FootprintCandle,
  InstitutionalVolumeBubbleSettings,
  Instrument,
} from '../../types/market';
import type {
  VolumeBubblesWorkerRequest,
  VolumeBubblesWorkerResponse,
} from '../../workers/volumeBubbles.worker';

export interface InstitutionalVolumeBubbleHandle {
  requestDraw: () => void;
  hitTestBubble: (plotX: number, plotY: number) => boolean;
}

export interface InstitutionalVolumeBubbleOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
  footprintCandlesMapRef?: React.MutableRefObject<Map<number, FootprintCandle>>;
  footprintVersion?: number;
  instrument: Instrument | null;
  settings: InstitutionalVolumeBubbleSettings;
  appTheme: AppThemeId;
  timeframe: string;
  svgTick?: number;
}

const CANVAS_UI_FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif";

function hexToRgbaSafe(hex: string, alpha: number): string {
  const clean = hex.trim().replace('#', '');
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  return hex;
}

function computeContextKeyLevels(
  candles: readonly CanonicalCandle[],
  instrument: Instrument | null,
): BubbleKeyLevel[] {
  if (candles.length < 10) return [];
  const levels: BubbleKeyLevel[] = [];

  // 1. Market-Aware Session VWAP (Forex NY 17:00 rollover / India IST / Crypto UTC)
  const marketMode = resolvePeriodMarketMode(
    instrument
      ? {
          symbol: instrument.symbol,
          provider: instrument.dataProvider,
          instrumentId: instrument.id,
          assetCategory: instrument.assetCategory,
        }
      : null,
  );
  const latestDayKey = getMarketPeriodKeys(candles[candles.length - 1].openTimeMs, marketMode).dayKey;
  let pvSum = 0;
  let vSum = 0;
  for (let i = candles.length - 1; i >= 0; i--) {
    const c = candles[i];
    if (
      getMarketPeriodKeys(c.openTimeMs, marketMode).dayKey !== latestDayKey &&
      candles.length - i > 20
    ) {
      break;
    }
    const tp = (c.high + c.low + c.close) / 3;
    const v = c.volume > 0 ? c.volume : 1;
    pvSum += tp * v;
    vSum += v;
  }
  if (vSum > 0) {
    levels.push({ price: pvSum / vSum, label: 'VWAP' });
  }

  // 2. Recent structural Volume Profile POC / VAH / VAL (last 250 bars)
  const vpSlice = candles.length > 250 ? candles.slice(candles.length - 250) : candles.slice();
  const vp = computeVolumeProfile(vpSlice, {
    provider: instrument?.dataProvider,
    productType: instrument?.productType,
    pipSize: instrument?.pipSize,
    pricePrecision: instrument?.pricePrecision,
    rowSize: 36,
    valueAreaPercent: 70,
  });
  if (vp) {
    levels.push({ price: vp.pocPrice, label: 'POC' });
    levels.push({ price: vp.vahPrice, label: 'VAH' });
    levels.push({ price: vp.valPrice, label: 'VAL' });
  }
  return levels;
}

export const InstitutionalVolumeBubbleOverlay = forwardRef<
  InstitutionalVolumeBubbleHandle,
  InstitutionalVolumeBubbleOverlayProps
>(function InstitutionalVolumeBubbleOverlay(
  {
    controllerRef,
    plotBounds,
    candles,
    footprintCandlesMapRef,
    footprintVersion = 0,
    instrument,
    settings,
    appTheme,
    timeframe,
    svgTick,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef(0);
  const resultRevisionRef = useRef(0);
  const lastDrawSigRef = useRef('');
  const screenBubblesRef = useRef<ScreenVolumeBubble[]>([]);
  const viewportStabilityRef = useRef<BubbleViewportStabilityState>({
    visibleIds: new Set<string>(),
    mergedChildToDom: new Map<string, string>(),
  });
  const lastEngineStructKeyRef = useRef('');
  const lastEngineDispatchMsRef = useRef(0);
  const liveThrottleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPointerPlotRef = useRef<{ x: number; y: number } | null>(null);

  const isEnabled = settings.enabled;
  const isHidden = Boolean(settings.hidden);
  const isLight = appTheme === 'light';

  const [engineResult, setEngineResult] = useState<InstitutionalBubbleEngineResult>(() => ({
    resolvedMode: resolveEffectiveBubbleMode(settings.mode, timeframe),
    dataTier: resolveBubbleDataTier(instrument, candles, false),
    bubbles: [],
    totalBarsScanned: 0,
    pCutoffValue: 0,
    p99Value: 0,
  }));
  const [hoveredBubble, setHoveredBubble] = useState<ScreenVolumeBubble | null>(null);
  const [pinnedTouch, setPinnedTouch] = useState(false);
  const pinnedTouchRef = useRef(false);
  const lastTouchEndMsRef = useRef(0);

  const engineResultRef = useRef(engineResult);
  engineResultRef.current = engineResult;

  const commitEngineResult = useCallback((next: InstitutionalBubbleEngineResult) => {
    resultRevisionRef.current += 1;
    setEngineResult(next);
  }, []);

  useEffect(() => {
    pinnedTouchRef.current = false;
    setPinnedTouch(false);
    setHoveredBubble(null);
    lastPointerPlotRef.current = null;
    viewportStabilityRef.current.visibleIds.clear();
    viewportStabilityRef.current.mergedChildToDom.clear();
  }, [
    instrument?.id,
    timeframe,
    settings.mode,
    settings.percentileCutoff,
    settings.minRelativeVolume,
    settings.maxVisibleBubbles,
    settings.collisionMergeRatio,
  ]);

  // Initialize background Worker (safe fallback to synchronous engine in JSDOM/restricted envs)
  useEffect(() => {
    if (!isEnabled || isHidden) return;
    if (typeof Worker === 'undefined') return;
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL('../../workers/volumeBubbles.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (event: MessageEvent<VolumeBubblesWorkerResponse>) => {
        if (event.data && event.data.requestId === requestIdRef.current) {
          commitEngineResult(event.data.result);
        }
      };
      worker.onerror = () => {
        workerRef.current?.terminate();
        workerRef.current = null;
        // Synchronous fallback so mobile/CSP Worker failures never leave bubbles blank
        const pending = lastWorkerSyncFallbackRef.current;
        if (pending && pending.requestId === requestIdRef.current) {
          commitEngineResult(computeInstitutionalVolumeBubbles(pending.input));
        }
      };
      workerRef.current = worker;
    } catch {
      workerRef.current = null;
    }
    return () => {
      if (worker) {
        worker.terminate();
      }
      workerRef.current = null;
    };
  }, [isEnabled, isHidden]);

  // Compute structural key levels ONLY when bar count / bar open time / symbol changes (not on every live tick!)
  const candlesRef = useRef(candles);
  candlesRef.current = candles;
  const keyLevelStructKey =
    isEnabled && !isHidden && settings.contextKeyLevelDimming
      ? `${instrument?.id ?? ''}|${candles.length}|${candles[0]?.openTimeMs ?? 0}|${candles[candles.length - 1]?.openTimeMs ?? 0}`
      : '';
  const contextKeyLevels = useMemo<BubbleKeyLevel[] | undefined>(() => {
    if (!keyLevelStructKey) return undefined;
    return computeContextKeyLevels(candlesRef.current, instrument);
  }, [keyLevelStructKey, instrument]);

  const engineSettingsKey = `${settings.mode}|${settings.percentileCutoff}|${settings.minRelativeVolume}|${settings.useTimeOfDayNorm ? 1 : 0}|${settings.useNotionalUsd ? 1 : 0}|${settings.showInstitutionalRays ? 1 : 0}|${settings.contextKeyLevelDimming ? 1 : 0}`;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const lastWorkerSyncFallbackRef = useRef<{
    requestId: number;
    input: Parameters<typeof computeInstitutionalVolumeBubbles>[0];
  } | null>(null);

  // Run heavy institutional clustering/percentile/seasonality/ray engine in Worker (or sync fallback).
  // Pure visual settings (opacity, colors, radius, maxVisible, mergeRatio) bypass Worker completely (0.2ms)!
  // Same-bar live price ticks throttle to 400ms; new bars, Replay steps, TF/symbol/filter changes run immediately.
  useEffect(() => {
    if (liveThrottleTimerRef.current) {
      clearTimeout(liveThrottleTimerRef.current);
      liveThrottleTimerRef.current = null;
    }
    if (!isEnabled || isHidden || !candles || candles.length < 5) {
      // Invalidate any in-flight Worker reply from previous symbol/series so stale bubbles can never resurrect
      requestIdRef.current += 1;
      lastWorkerSyncFallbackRef.current = null;
      lastEngineStructKeyRef.current = '';
      commitEngineResult({
        resolvedMode: resolveEffectiveBubbleMode(settingsRef.current.mode, timeframe),
        dataTier: resolveBubbleDataTier(instrument, candles, false),
        bubbles: [],
        totalBarsScanned: 0,
        pCutoffValue: 0,
        p99Value: 0,
      });
      return;
    }

    const firstMs = candles[0]?.openTimeMs ?? 0;
    const lastMs = candles[candles.length - 1]?.openTimeMs ?? 0;
    const structKey = `${instrument?.id ?? ''}|${timeframe}|${candles.length}|${firstMs}|${lastMs}|${footprintVersion}|${engineSettingsKey}`;
    const isStructuralOrSettingChange = structKey !== lastEngineStructKeyRef.current;

    const dispatchCompute = () => {
      lastEngineStructKeyRef.current = structKey;
      lastEngineDispatchMsRef.current = Date.now();
      const curSettings = settingsRef.current;
      const compactInst = instrument
        ? {
            id: instrument.id,
            symbol: instrument.symbol,
            dataProvider: instrument.dataProvider,
            assetCategory: instrument.assetCategory,
            pipSize: instrument.pipSize,
            pricePrecision: instrument.pricePrecision,
            productType: instrument.productType,
          }
        : null;
      const isOrderflowTier = resolveBubbleDataTier(compactInst, candles, false) === 'REAL_ORDERFLOW';
      const fpLevels = isOrderflowTier
        ? extractFootprintLevelsForWorker(candles, footprintCandlesMapRef?.current)
        : undefined;

      const reqId = ++requestIdRef.current;
      const syncInput = {
        candles,
        timeframe,
        settings: curSettings,
        instrument: compactInst,
        footprintLevelsByOpenMs: fpLevels,
        keyLevels: contextKeyLevels,
      };
      const worker = workerRef.current;
      if (worker) {
        try {
          lastWorkerSyncFallbackRef.current = { requestId: reqId, input: syncInput };
          const msg: VolumeBubblesWorkerRequest = {
            requestId: reqId,
            payload: {
              candles: compactCandlesForBubbleWorker(candles),
              timeframe,
              settings: curSettings,
              instrument: compactInst,
              footprintLevelsByOpenMs: fpLevels,
              keyLevels: contextKeyLevels,
            },
          };
          worker.postMessage(msg);
          return;
        } catch {
          // Fall through to synchronous computation
        }
      }
      lastWorkerSyncFallbackRef.current = null;
      const syncRes = computeInstitutionalVolumeBubbles(syncInput);
      commitEngineResult(syncRes);
    };

    const elapsedMs = Date.now() - lastEngineDispatchMsRef.current;
    if (isStructuralOrSettingChange || elapsedMs >= 400) {
      dispatchCompute();
    } else {
      liveThrottleTimerRef.current = setTimeout(() => {
        liveThrottleTimerRef.current = null;
        dispatchCompute();
      }, 400 - elapsedMs);
    }

    return () => {
      if (liveThrottleTimerRef.current) {
        clearTimeout(liveThrottleTimerRef.current);
        liveThrottleTimerRef.current = null;
      }
    };
  }, [
    isEnabled,
    isHidden,
    candles,
    timeframe,
    engineSettingsKey,
    instrument,
    footprintCandlesMapRef,
    footprintVersion,
    contextKeyLevels,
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
        screenBubblesRef.current = [];
        return;
      }

      const w = plotBounds.width;
      const h = plotBounds.height;
      const dpr = typeof window !== 'undefined' ? Math.max(1, Math.min(2, window.devicePixelRatio || 1)) : 1;
      const targetW = Math.max(1, Math.round(w * dpr));
      const targetH = Math.max(1, Math.round(h * dpr));

      const res = engineResultRef.current;
      const viewportSig =
        typeof controller.getViewportSyncSignature === 'function'
          ? controller.getViewportSyncSignature()
          : '';
      const drawSig = `${viewportSig}|rev:${resultRevisionRef.current}|${targetW}x${targetH}|${dpr}|${appTheme}|${res.resolvedMode}|${res.dataTier}|${res.bubbles.length}|${res.pCutoffValue}|${settings.maxVisibleBubbles}|${settings.minRadiusPx}|${settings.maxRadiusPx}|${settings.collisionMergeRatio}|${settings.showDeltaSplit}|${settings.showTrappedRing}|${settings.showInstitutionalRays}|${settings.contextKeyLevelDimming}|${settings.showVolumeText}|${settings.opacity}|${settings.buyColor}|${settings.sellColor}|${settings.neutralColor}|${settings.trappedColor}|${settings.rayColor}`;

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

      if (res.bubbles.length === 0) {
        screenBubblesRef.current = [];
        return;
      }

      const timeToX = (timeSec: number) => controller.timeToCoordinate(timeSec);
      const priceToY = (price: number) => controller.priceToCoordinate(price);

      // 1. Draw Untested Institutional Rays (Swing / Top 1% mega-prints)
      // Guard visible time bounds so off-screen FUTURE rays never leak backwards into history!
      if (settings.showInstitutionalRays) {
        const prec = instrument?.pricePrecision ?? 2;
        const placedRayLabelYs: number[] = [];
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
        for (let i = 0; i < res.bubbles.length; i++) {
          const b = res.bubbles[i];
          if (!b.hasRay || b.rayBroken) continue;
          if (b.openTimeMs > lastVisibleMs) continue;
          const y = priceToY(b.anchorPrice);
          if (y === null || !Number.isFinite(y) || y < 6 || y > h - 6) continue;
          const rawX = timeToX(b.timeSec);
          const xStart = rawX !== null && Number.isFinite(rawX) ? Math.max(0, rawX) : 0;
          if (xStart >= w - 4) continue;

          const rayCol =
            b.side === 'buy'
              ? settings.buyColor
              : b.side === 'sell'
                ? settings.sellColor
                : settings.rayColor;
          ctx.strokeStyle = rayCol;
          ctx.globalAlpha = Math.max(0.28, 0.52 * b.decayAlpha);
          ctx.lineWidth = 1.15;
          if (typeof ctx.setLineDash === 'function') ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(xStart, Math.round(y) + 0.5);
          ctx.lineTo(w, Math.round(y) + 0.5);
          ctx.stroke();

          // Mark institutional defense wick touches with crisp tiny diamonds/dots
          if (b.defenseTouchTimeSecs.length > 0 && typeof ctx.arc === 'function') {
            ctx.globalAlpha = 0.85;
            ctx.fillStyle = rayCol;
            for (let t = 0; t < b.defenseTouchTimeSecs.length; t++) {
              const tx = timeToX(b.defenseTouchTimeSecs[t]);
              if (tx === null || !Number.isFinite(tx) || tx < 0 || tx > w) continue;
              ctx.beginPath();
              ctx.arc(tx, y, 2.5, 0, Math.PI * 2);
              ctx.fill();
            }
          }

          // Compact right-edge price tag (collision-checked)
          if (
            typeof ctx.fillText === 'function' &&
            placedRayLabelYs.every((py) => Math.abs(py - y) >= 15)
          ) {
            placedRayLabelYs.push(y);
            const tag = `INST ${b.anchorPrice.toFixed(prec)}`;
            ctx.font = `600 9px ${CANVAS_UI_FONT_FAMILY}`;
            const tw =
              typeof ctx.measureText === 'function' ? ctx.measureText(tag).width : tag.length * 5.2;
            const pillW = Math.ceil(tw) + 10;
            const pillX = w - pillW - 4;
            const pillY = Math.max(2, Math.min(h - 15, y - 7));
            ctx.globalAlpha = 0.92;
            if (typeof ctx.fillRect === 'function') {
              ctx.fillStyle = isLight ? 'rgba(255,255,255,0.92)' : 'rgba(17,21,31,0.88)';
              ctx.fillRect(pillX, pillY, pillW, 13);
              ctx.fillStyle = rayCol;
              ctx.fillRect(pillX, pillY, 2, 13);
            }
            ctx.fillStyle = isLight ? '#131722' : rayCol;
            ctx.textAlign = 'left';
            ctx.fillText(tag, pillX + 5, pillY + 9.5);
          }
        }
        ctx.restore();
      }

      // 2. Viewport Top-N + Dominant-Anchor Collision Lock Pass (< 0.3ms, hysteresis-stabilized)
      const screenBubbles = buildViewportScreenBubbles(
        res.bubbles,
        res.resolvedMode,
        res.dataTier,
        settings,
        w,
        h,
        timeToX,
        priceToY,
        viewportStabilityRef.current,
      );
      screenBubblesRef.current = screenBubbles;

      // Re-sync hovered bubble against live viewport coordinates & merged cluster values
      if (lastPointerPlotRef.current) {
        const { x: px, y: py } = lastPointerPlotRef.current;
        let nextHover: ScreenVolumeBubble | null = null;
        for (let i = screenBubbles.length - 1; i >= 0; i--) {
          const b = screenBubbles[i];
          if (Math.hypot(px - b.x, py - b.y) <= b.radius + 4) {
            nextHover = b;
            break;
          }
        }
        setHoveredBubble((prev) => {
          // If touch-pinned and bubble shifted due to auto-scale/live tick, follow by record id before clearing
          let resolved = nextHover;
          if (!resolved && prev && pinnedTouchRef.current) {
            resolved = screenBubbles.find((b) => b.record.id === prev.record.id) ?? null;
          }
          if (!resolved && pinnedTouchRef.current) {
            pinnedTouchRef.current = false;
            setPinnedTouch(false);
          }
          if (!prev && !resolved) return prev;
          if (
            prev &&
            resolved &&
            prev.record.id === resolved.record.id &&
            prev.clusterCount === resolved.clusterCount &&
            prev.totalVolume === resolved.totalVolume &&
            Math.abs(prev.x - resolved.x) < 0.75 &&
            Math.abs(prev.y - resolved.y) < 0.75
          ) {
            return prev;
          }
          return resolved;
        });
      }

      // 3. Render Bubbles with Institutional Encoding
      for (let i = 0; i < screenBubbles.length; i++) {
        const sb = screenBubbles[i];
        const { x, y, radius: r, record } = sb;

        ctx.save();
        ctx.globalAlpha = sb.effectiveOpacity;

        const baseColor =
          sb.side === 'buy'
            ? settings.buyColor
            : sb.side === 'sell'
              ? settings.sellColor
              : settings.neutralColor;

        const drawPieSplit =
          res.dataTier === 'REAL_ORDERFLOW' &&
          settings.showDeltaSplit &&
          (sb.conviction === 'battle' || sb.conviction === 'mixed');

        if (drawPieSplit && typeof ctx.arc === 'function') {
          const buyFrac = sb.totalVolume > 0 ? Math.max(0.05, Math.min(0.95, sb.buyVolume / sb.totalVolume)) : 0.5;
          const startAngle = -Math.PI / 2;
          const splitAngle = startAngle + buyFrac * Math.PI * 2;

          // Buy slice
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.arc(x, y, r, startAngle, splitAngle);
          ctx.closePath();
          ctx.fillStyle = hexToRgbaSafe(settings.buyColor, isLight ? 0.36 : 0.42);
          ctx.fill();

          // Sell slice
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.arc(x, y, r, splitAngle, startAngle + Math.PI * 2);
          ctx.closePath();
          ctx.fillStyle = hexToRgbaSafe(settings.sellColor, isLight ? 0.36 : 0.42);
          ctx.fill();

          // Crisp dividing hairline between buy and sell pie slices
          if (buyFrac > 0.06 && buyFrac < 0.94) {
            ctx.beginPath();
            ctx.moveTo(x, y - r);
            ctx.lineTo(x, y);
            ctx.lineTo(x + Math.cos(splitAngle) * r, y + Math.sin(splitAngle) * r);
            ctx.strokeStyle = isLight ? 'rgba(255, 255, 255, 0.55)' : 'rgba(15, 19, 28, 0.55)';
            ctx.lineWidth = 0.85;
            ctx.stroke();
          }

          // Crisp outer ring (amber battle ring when balanced -20%..+20%)
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.strokeStyle = sb.conviction === 'battle' ? settings.neutralColor : baseColor;
          ctx.lineWidth = sb.conviction === 'battle' ? 1.8 : 1.35;
          ctx.stroke();
        } else if (typeof ctx.arc === 'function') {
          // Solid initiative bubble (Tier 1) or Honest OHLC Effort bubble (Tier 2)
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = hexToRgbaSafe(baseColor, res.dataTier === 'OHLC_EFFORT' ? 0.24 : isLight ? 0.34 : 0.38);
          ctx.fill();
          ctx.strokeStyle = baseColor;
          ctx.lineWidth = sb.conviction === 'initiative' ? 1.75 : 1.4;
          ctx.stroke();

          // Tier 2 Effort Climax subtle inner concentric ring when effortScore >= 1.8
          if (res.dataTier === 'OHLC_EFFORT' && record.effortScore >= 1.8 && r >= 8) {
            ctx.beginPath();
            ctx.arc(x, y, r * 0.58, 0, Math.PI * 2);
            ctx.strokeStyle = hexToRgbaSafe(settings.neutralColor, 0.72);
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }

        // Layer 5: 2-Stage Outcome Rings (Stage 1 Live Absorption / Stage 2 Confirmed Trapped)
        if (settings.showTrappedRing && record.outcome !== 'none' && typeof ctx.arc === 'function') {
          ctx.save();
          if (record.outcome === 'trapped_buyers' || record.outcome === 'trapped_sellers') {
            ctx.beginPath();
            ctx.arc(x, y, r + 4, 0, Math.PI * 2);
            ctx.strokeStyle = settings.trappedColor;
            ctx.lineWidth = 1.75;
            if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 3]);
            ctx.stroke();
          } else if (record.outcome === 'live_absorption') {
            ctx.beginPath();
            ctx.arc(x, y, r + 3, 0, Math.PI * 2);
            ctx.strokeStyle = settings.neutralColor;
            ctx.lineWidth = 1.4;
            ctx.stroke();
          }
          ctx.restore();
        }

        // Compact Volume / Notional Label inside large bubbles (with subtle contrast halo over wicks)
        if (settings.showVolumeText && r >= 12 && typeof ctx.fillText === 'function') {
          const useUsd = settings.useNotionalUsd && res.dataTier === 'REAL_ORDERFLOW';
          const lbl = formatCompactBubbleValue(useUsd ? sb.notionalUsd : sb.totalVolume, useUsd);
          ctx.font = `600 ${r >= 18 ? 10 : 9}px ${CANVAS_UI_FONT_FAMILY}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          if (typeof ctx.strokeText === 'function') {
            ctx.strokeStyle = isLight ? 'rgba(255, 255, 255, 0.86)' : 'rgba(11, 14, 20, 0.86)';
            ctx.lineWidth = 2.4;
            ctx.lineJoin = 'round';
            ctx.strokeText(lbl, x, y + 0.5);
          }
          ctx.fillStyle = isLight ? '#131722' : '#F1F5F9';
          ctx.fillText(lbl, x, y + 0.5);
        }

        // Dominant-Anchor Cluster Count Badge (e.g. x3)
        if (sb.clusterCount > 1 && typeof ctx.fillText === 'function') {
          const badgeTxt = `×${sb.clusterCount}`;
          const bx = x + r * 0.72;
          const by = y - r * 0.72;
          if (typeof ctx.arc === 'function') {
            ctx.beginPath();
            ctx.arc(bx, by, 7, 0, Math.PI * 2);
            ctx.fillStyle = isLight ? '#131722' : '#1E2536';
            ctx.fill();
            ctx.strokeStyle = baseColor;
            ctx.lineWidth = 1;
            ctx.stroke();
          }
          ctx.font = `700 8px ${CANVAS_UI_FONT_FAMILY}`;
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(badgeTxt, bx, by + 0.5);
        }

        ctx.restore();
      }
    },
    [
      appTheme,
      controllerRef,
      instrument?.pricePrecision,
      isEnabled,
      isHidden,
      isLight,
      plotBounds.height,
      plotBounds.width,
      settings,
    ],
  );

  const drawOverlayRef = useRef(drawOverlay);
  drawOverlayRef.current = drawOverlay;

  useImperativeHandle(
    ref,
    () => ({
      requestDraw: () => drawOverlayRef.current(false),
      hitTestBubble: (plotX: number, plotY: number) => {
        const list = screenBubblesRef.current;
        for (let i = list.length - 1; i >= 0; i--) {
          const b = list[i];
          if (Math.hypot(plotX - b.x, plotY - b.y) <= b.radius + 5) {
            return true;
          }
        }
        return false;
      },
    }),
    [],
  );

  useEffect(() => {
    drawOverlay(true);
  }, [drawOverlay, engineResult]);

  useEffect(() => {
    drawOverlayRef.current(false);
  }, [svgTick]);

  // Passive hover + touch tap-to-inspect bound to parent container (zero pointer-event blocking!)
  useEffect(() => {
    if (!isEnabled || isHidden) {
      pinnedTouchRef.current = false;
      setPinnedTouch(false);
      setHoveredBubble(null);
      return;
    }
    const parent = hostRef.current?.parentElement;
    if (!parent) return;

    const findBubbleAt = (px: number, py: number, slop: number): ScreenVolumeBubble | null => {
      const list = screenBubblesRef.current;
      for (let i = list.length - 1; i >= 0; i--) {
        const b = list[i];
        if (Math.hypot(px - b.x, py - b.y) <= b.radius + slop) {
          return b;
        }
      }
      return null;
    };

    const onMove = (ev: MouseEvent) => {
      // Ignore synthetic mousemove fired right after a touch tap on mobile browsers
      if (Date.now() - lastTouchEndMsRef.current < 600) return;
      if (pinnedTouchRef.current) return;
      const rect = parent.getBoundingClientRect();
      const px = ev.clientX - rect.left - plotBounds.left;
      const py = ev.clientY - rect.top - plotBounds.top;
      if (px < 0 || py < 0 || px > plotBounds.width || py > plotBounds.height) {
        lastPointerPlotRef.current = null;
        setHoveredBubble((prev) => (prev ? null : prev));
        return;
      }
      lastPointerPlotRef.current = { x: px, y: py };
      const match = findBubbleAt(px, py, 4);
      setHoveredBubble((prev) => {
        if (!prev && !match) return prev;
        if (
          prev &&
          match &&
          prev.record.id === match.record.id &&
          prev.clusterCount === match.clusterCount &&
          prev.totalVolume === match.totalVolume &&
          Math.abs(prev.x - match.x) < 0.75 &&
          Math.abs(prev.y - match.y) < 0.75
        ) {
          return prev;
        }
        return match;
      });
    };
    const onLeave = () => {
      if (pinnedTouchRef.current) return;
      lastPointerPlotRef.current = null;
      setHoveredBubble(null);
    };

    let touchStart: { x: number; y: number; timeMs: number; moved: boolean } | null = null;
    const dismissTouchTooltip = () => {
      if (!pinnedTouchRef.current) return;
      pinnedTouchRef.current = false;
      lastPointerPlotRef.current = null;
      setPinnedTouch(false);
      setHoveredBubble(null);
    };

    const onTouchStart = (ev: TouchEvent) => {
      if (ev.touches.length !== 1) {
        touchStart = null;
        dismissTouchTooltip();
        return;
      }
      const t = ev.touches[0];
      touchStart = { x: t.clientX, y: t.clientY, timeMs: Date.now(), moved: false };
    };

    const onTouchMove = (ev: TouchEvent) => {
      if (!touchStart || ev.touches.length !== 1) {
        touchStart = null;
        dismissTouchTooltip();
        return;
      }
      const t = ev.touches[0];
      if (Math.hypot(t.clientX - touchStart.x, t.clientY - touchStart.y) > 10) {
        touchStart.moved = true;
        dismissTouchTooltip();
      }
    };

    const onTouchEnd = (ev: TouchEvent) => {
      lastTouchEndMsRef.current = Date.now();
      const start = touchStart;
      touchStart = null;
      if (!start || start.moved || Date.now() - start.timeMs > 450) return;
      const changed = ev.changedTouches[0];
      if (!changed) return;
      const targetEl = ev.target as HTMLElement | null;
      if (
        targetEl?.closest?.(
          'button, input, select, textarea, [data-interactive-overlay="true"], [data-testid="volume-bubble-hover-tooltip"], [data-testid="mobile-drawing-overlay"], [data-testid="mobile-chart-extras-overlay"], [data-testid="mobile-order-lines-overlay"]',
        )
      ) {
        return;
      }

      const rect = parent.getBoundingClientRect();
      const px = changed.clientX - rect.left - plotBounds.left;
      const py = changed.clientY - rect.top - plotBounds.top;
      if (px < 0 || py < 0 || px > plotBounds.width || py > plotBounds.height) {
        dismissTouchTooltip();
        return;
      }
      const match = findBubbleAt(px, py, 10);
      if (match) {
        pinnedTouchRef.current = true;
        lastPointerPlotRef.current = { x: match.x, y: match.y };
        setPinnedTouch(true);
        setHoveredBubble(match);
      } else {
        dismissTouchTooltip();
      }
    };

    parent.addEventListener('mousemove', onMove, { passive: true });
    parent.addEventListener('mouseleave', onLeave, { passive: true });
    parent.addEventListener('touchstart', onTouchStart, { passive: true });
    parent.addEventListener('touchmove', onTouchMove, { passive: true });
    parent.addEventListener('touchend', onTouchEnd, { passive: true });
    return () => {
      parent.removeEventListener('mousemove', onMove);
      parent.removeEventListener('mouseleave', onLeave);
      parent.removeEventListener('touchstart', onTouchStart);
      parent.removeEventListener('touchmove', onTouchMove);
      parent.removeEventListener('touchend', onTouchEnd);
    };
  }, [isEnabled, isHidden, plotBounds.left, plotBounds.top, plotBounds.width, plotBounds.height]);

  // Subscribe to chart pan/zoom/paint updates
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller || !isEnabled || isHidden) return;
    let rafId = 0;
    let lastSig = '';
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
      lastSig = controller.getViewportSyncSignature?.() ?? '';
      schedule();
    });
    const unsubPaint =
      typeof controller.subscribeAfterPaint === 'function'
        ? controller.subscribeAfterPaint(() => {
            const sig = controller.getViewportSyncSignature?.() ?? '';
            if (sig && sig !== lastSig) {
              lastSig = sig;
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

  // Release GPU canvas backing store on unmount
  useEffect(() => {
    return () => {
      const c = canvasRef.current;
      if (c) {
        c.width = 0;
        c.height = 0;
      }
      screenBubblesRef.current = [];
      lastDrawSigRef.current = '';
    };
  }, []);

  if (!isEnabled || isHidden) return null;

  const prec = instrument?.pricePrecision ?? 2;
  const tooltipW = Math.min(248, Math.max(180, plotBounds.width - 16));
  // Smart left/right flip & clamp so mobile portrait & right-edge live candles stay readable
  const rawTooltipX = hoveredBubble
    ? hoveredBubble.x + hoveredBubble.radius + 10 + tooltipW <= plotBounds.width - 8
      ? hoveredBubble.x + hoveredBubble.radius + 10
      : hoveredBubble.x - hoveredBubble.radius - tooltipW - 10
    : 0;
  const tooltipX = hoveredBubble
    ? Math.max(8, Math.min(Math.max(8, plotBounds.width - tooltipW - 8), rawTooltipX))
    : 0;
  const tooltipY = hoveredBubble
    ? Math.max(8, Math.min(Math.max(8, plotBounds.height - 252), hoveredBubble.y - 54))
    : 0;

  return (
    <div
      ref={hostRef}
      data-testid="institutional-volume-bubble-overlay"
      data-bubble-mode={engineResult.resolvedMode}
      data-bubble-tier={engineResult.dataTier}
      style={{
        position: 'absolute',
        left: plotBounds.left,
        top: plotBounds.top,
        width: plotBounds.width,
        height: plotBounds.height,
        pointerEvents: 'none',
        zIndex: 7,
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

      {hoveredBubble && (() => {
        const isRealOrderflow = engineResult.dataTier === 'REAL_ORDERFLOW';
        const useUsd = isRealOrderflow && settings.useNotionalUsd;
        const totVol = Math.max(hoveredBubble.totalVolume, 1e-9);
        const buyFrac = Math.max(0, Math.min(1, hoveredBubble.buyVolume / totVol));
        const buyPct = Math.round(buyFrac * 100);
        const sellPct = 100 - buyPct;
        const buyNotional = hoveredBubble.notionalUsd * buyFrac;
        const sellNotional = hoveredBubble.notionalUsd * (1 - buyFrac);
        const netDeltaRaw = useUsd
          ? buyNotional - sellNotional
          : hoveredBubble.buyVolume - hoveredBubble.sellVolume;
        const deltaPct = Math.round(hoveredBubble.deltaRatio * 100);

        return (
        <div
          data-testid="volume-bubble-hover-tooltip"
          style={{
            position: 'absolute',
            left: tooltipX,
            top: tooltipY,
            width: tooltipW,
            maxHeight: Math.max(120, plotBounds.height - 16),
            overflowY: 'auto',
            padding: '9px 11px',
            borderRadius: 7,
            background: isLight ? 'rgba(255, 255, 255, 0.97)' : 'rgba(17, 21, 31, 0.95)',
            border: isLight ? '1px solid #E0E3EB' : '1px solid #2A3142',
            boxShadow: isLight
              ? '0 8px 24px rgba(15, 23, 42, 0.12)'
              : '0 8px 24px rgba(0, 0, 0, 0.55)',
            color: isLight ? '#131722' : '#E3E6EE',
            fontFamily: 'var(--font-ui)',
            fontSize: 11,
            lineHeight: 1.45,
            pointerEvents: pinnedTouch ? 'auto' : 'none',
            zIndex: 30,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 6 }}>
            <span
              style={{
                fontWeight: 700,
                color:
                  hoveredBubble.side === 'buy'
                    ? settings.buyColor
                    : hoveredBubble.side === 'sell'
                      ? settings.sellColor
                      : settings.neutralColor,
              }}
            >
              {engineResult.dataTier === 'OHLC_EFFORT'
                ? 'OHLC Effort Climax'
                : hoveredBubble.conviction === 'battle'
                  ? 'Absorption Battle'
                  : hoveredBubble.side === 'buy'
                    ? 'Buy Initiative'
                    : 'Sell Initiative'}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  fontSize: 9.5,
                  fontWeight: 600,
                  padding: '1px 5px',
                  borderRadius: 4,
                  background: isLight ? '#F0F3FA' : 'rgba(255,255,255,0.08)',
                  color: isLight ? '#555A65' : '#9598A1',
                  textTransform: 'uppercase',
                }}
              >
                {engineResult.resolvedMode}
                {hoveredBubble.clusterCount > 1 ? ` ×${hoveredBubble.clusterCount}` : ''}
              </span>
              {pinnedTouch && (
                <button
                  type="button"
                  data-testid="vb-tooltip-dismiss-btn"
                  aria-label="Close Bubble Details"
                  onClick={() => {
                    pinnedTouchRef.current = false;
                    lastPointerPlotRef.current = null;
                    setPinnedTouch(false);
                    setHoveredBubble(null);
                  }}
                  style={{
                    border: 'none',
                    background: isLight ? '#E2E8F0' : 'rgba(255,255,255,0.12)',
                    color: isLight ? '#334155' : '#CBD5E1',
                    borderRadius: 4,
                    width: 18,
                    height: 18,
                    lineHeight: '18px',
                    textAlign: 'center',
                    fontSize: 12,
                    fontWeight: 700,
                    padding: 0,
                    cursor: 'pointer',
                  }}
                >
                  ×
                </button>
              )}
            </div>
          </div>

          {isRealOrderflow && (
            <div data-testid="vb-tooltip-buyer-seller-bar" style={{ marginBottom: 7 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 10,
                  fontWeight: 700,
                  marginBottom: 3,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <span style={{ color: settings.buyColor }}>Buyers {buyPct}%</span>
                <span style={{ color: settings.sellColor }}>{sellPct}% Sellers</span>
              </div>
              <div
                style={{
                  display: 'flex',
                  height: 5,
                  borderRadius: 999,
                  overflow: 'hidden',
                  background: isLight ? '#EBEBEB' : '#232938',
                }}
              >
                <div style={{ width: `${buyPct}%`, background: settings.buyColor }} />
                <div style={{ width: `${sellPct}%`, background: settings.sellColor }} />
              </div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '2px 8px' }}>
            {isRealOrderflow && (
              <>
                <span style={{ color: isLight ? '#6A6D78' : '#8A90A0' }}>Buy (Aggressive)</span>
                <span
                  data-testid="vb-tooltip-buy-vol"
                  style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: settings.buyColor }}
                >
                  {formatCompactBubbleValue(useUsd ? buyNotional : hoveredBubble.buyVolume, useUsd)}
                  {useUsd ? ` (${formatCompactBubbleValue(hoveredBubble.buyVolume, false)})` : ''}
                </span>

                <span style={{ color: isLight ? '#6A6D78' : '#8A90A0' }}>Sell (Aggressive)</span>
                <span
                  data-testid="vb-tooltip-sell-vol"
                  style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: settings.sellColor }}
                >
                  {formatCompactBubbleValue(useUsd ? sellNotional : hoveredBubble.sellVolume, useUsd)}
                  {useUsd ? ` (${formatCompactBubbleValue(hoveredBubble.sellVolume, false)})` : ''}
                </span>

                <span style={{ color: isLight ? '#6A6D78' : '#8A90A0' }}>Net Delta</span>
                <span
                  data-testid="vb-tooltip-net-delta"
                  style={{
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                    color: hoveredBubble.deltaRatio >= 0 ? settings.buyColor : settings.sellColor,
                  }}
                >
                  {netDeltaRaw >= 0 ? '+' : '-'}
                  {formatCompactBubbleValue(Math.abs(netDeltaRaw), useUsd)} ({deltaPct >= 0 ? '+' : ''}
                  {deltaPct}%)
                </span>
              </>
            )}

            <span style={{ color: isLight ? '#6A6D78' : '#8A90A0' }}>
              {useUsd ? 'Total Notional' : 'Total Volume'}
            </span>
            <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
              {formatCompactBubbleValue(
                useUsd ? hoveredBubble.notionalUsd : hoveredBubble.totalVolume,
                useUsd,
              )}
            </span>

            <span style={{ color: isLight ? '#6A6D78' : '#8A90A0' }}>Session RelVol</span>
            <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
              {hoveredBubble.record.relativeVolume.toFixed(1)}×
            </span>

            <span style={{ color: isLight ? '#6A6D78' : '#8A90A0' }}>Effort / Result</span>
            <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
              {hoveredBubble.record.effortScore.toFixed(1)}×
            </span>

            <span style={{ color: isLight ? '#6A6D78' : '#8A90A0' }}>Anchor Price</span>
            <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
              {hoveredBubble.record.anchorPrice.toFixed(prec)}
            </span>
          </div>

          {(hoveredBubble.record.outcome !== 'none' ||
            hoveredBubble.record.nearKeyLevel ||
            (hoveredBubble.record.hasRay && !hoveredBubble.record.rayBroken)) && (
            <div
              style={{
                marginTop: 5,
                paddingTop: 4,
                borderTop: isLight ? '1px solid #EBEBEB' : '1px solid #232938',
                display: 'flex',
                flexWrap: 'wrap',
                gap: 4,
              }}
            >
              {hoveredBubble.record.outcome === 'live_absorption' && (
                <span style={{ fontSize: 10, fontWeight: 600, color: settings.neutralColor }}>
                  ● Live Absorption
                </span>
              )}
              {hoveredBubble.record.outcome === 'trapped_buyers' && (
                <span style={{ fontSize: 10, fontWeight: 600, color: settings.trappedColor }}>
                  ⚠ Trapped Buyers
                </span>
              )}
              {hoveredBubble.record.outcome === 'trapped_sellers' && (
                <span style={{ fontSize: 10, fontWeight: 600, color: settings.trappedColor }}>
                  ⚠ Trapped Sellers
                </span>
              )}
              {hoveredBubble.record.nearKeyLevel && (
                <span style={{ fontSize: 10, fontWeight: 600, color: '#38BDF8' }}>
                  ◆ Near {hoveredBubble.record.nearKeyLevel}
                </span>
              )}
              {hoveredBubble.record.hasRay && !hoveredBubble.record.rayBroken && (
                <span style={{ fontSize: 10, fontWeight: 600, color: settings.rayColor }}>
                  → Untested Ray
                  {hoveredBubble.record.defenseTouchTimeSecs.length > 0
                    ? ` (${hoveredBubble.record.defenseTouchTimeSecs.length}× held)`
                    : ''}
                </span>
              )}
            </div>
          )}
        </div>
        );
      })()}
    </div>
  );
});
