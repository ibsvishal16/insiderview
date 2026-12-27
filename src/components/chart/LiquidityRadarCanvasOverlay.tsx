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
import { Eye, EyeOff, Settings } from 'lucide-react';
import { SolidTrashIcon } from '../icons/SolidTrashIcon';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import {
  clusterWideLiquidityForViewport,
  formatRadarAge,
  formatRadarQty,
  inferWideBookNativeStep,
  resolveZoomAdaptiveBucketStep,
  syncWideBookGhostMemory,
  type ClusteredWideLiquidityView,
  type LiquidityRadarDomLevel,
  type LiquidityRadarFrame,
  type LiquidityRadarSpoofGhost,
  type LiquidityRadarSummary,
  type LiquidityRadarWhaleRail,
  type WideLiquidityGhostMemoryEntry,
} from '../../chart-engine/liquidity-radar';
import { l2MarketFeedHub } from '../../services/l2MarketFeedHub';
import { useAppStore } from '../../store/useAppStore';
import type {
  AppThemeId,
  Instrument,
  LiquidityRadarSensitivity,
  LiquidityRadarSettings,
  WideLiquidityBookSnapshot,
} from '../../types/market';

export interface LiquidityRadarCanvasHandle {
  requestDraw: () => void;
}

export interface LiquidityRadarCanvasOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  instrument: Instrument | null;
  settings: LiquidityRadarSettings;
  appTheme: AppThemeId;
  svgTick?: number;
  onUpdateSettings?: (partial: Partial<LiquidityRadarSettings>) => void;
  onToggleOff?: () => void;
  onOpenSettings?: () => void;
  hudPortalContainer?: HTMLDivElement | null;
}

interface RadarPalette {
  bidSolid: string;
  bidWall: string;
  bidGhostFill: string;
  bidGhostStroke: string;
  bidRailRgb: string;
  askSolid: string;
  askWall: string;
  askGhostFill: string;
  askGhostStroke: string;
  askRailRgb: string;
  spoofRgb: string;
  spoofText: string;
  spoofPillBg: string;
  icebergRgb: string;
  icebergText: string;
  icebergPillBg: string;
  wallPillBg: string;
  wallPillText: string;
  divider: string;
  stackTick: string;
  pullTick: string;
  hudBg: string;
  hudBorder: string;
  hudText: string;
  hudSub: string;
}

function getRadarPalette(theme: AppThemeId): RadarPalette {
  if (theme === 'light') {
    return {
      bidSolid: 'rgba(5, 150, 105, 0.50)',
      bidWall: 'rgba(5, 150, 105, 0.82)',
      bidGhostFill: 'rgba(16, 185, 129, 0.16)',
      bidGhostStroke: 'rgba(5, 150, 105, 0.55)',
      bidRailRgb: '5, 150, 105',
      askSolid: 'rgba(225, 29, 72, 0.48)',
      askWall: 'rgba(225, 29, 72, 0.80)',
      askGhostFill: 'rgba(244, 63, 94, 0.16)',
      askGhostStroke: 'rgba(225, 29, 72, 0.55)',
      askRailRgb: '225, 29, 72',
      spoofRgb: '217, 119, 6',
      spoofText: '#92400E',
      spoofPillBg: 'rgba(254, 243, 199, 0.94)',
      icebergRgb: '2, 132, 199',
      icebergText: '#075985',
      icebergPillBg: 'rgba(224, 242, 254, 0.94)',
      wallPillBg: 'rgba(255, 255, 255, 0.92)',
      wallPillText: '#0F172A',
      divider: 'rgba(15, 23, 42, 0.12)',
      stackTick: '#0284C7',
      pullTick: '#D97706',
      hudBg: 'rgba(255, 255, 255, 0.92)',
      hudBorder: 'rgba(15, 23, 42, 0.14)',
      hudText: '#0F172A',
      hudSub: '#475569',
    };
  }

  if (theme === 'nebula') {
    return {
      bidSolid: 'rgba(54, 214, 184, 0.42)',
      bidWall: 'rgba(54, 214, 184, 0.84)',
      bidGhostFill: 'rgba(54, 214, 184, 0.16)',
      bidGhostStroke: 'rgba(54, 214, 184, 0.56)',
      bidRailRgb: '54, 214, 184',
      askSolid: 'rgba(248, 113, 133, 0.42)',
      askWall: 'rgba(248, 113, 133, 0.84)',
      askGhostFill: 'rgba(248, 113, 133, 0.16)',
      askGhostStroke: 'rgba(248, 113, 133, 0.56)',
      askRailRgb: '248, 113, 133',
      spoofRgb: '251, 191, 36',
      spoofText: '#FDE68A',
      spoofPillBg: 'rgba(30, 22, 8, 0.92)',
      icebergRgb: '34, 211, 238',
      icebergText: '#A5F3FC',
      icebergPillBg: 'rgba(8, 25, 42, 0.92)',
      wallPillBg: 'rgba(9, 13, 30, 0.95)',
      wallPillText: '#E2E8F0',
      divider: 'rgba(124, 92, 255, 0.18)',
      stackTick: '#22D3EE',
      pullTick: '#FBBF24',
      hudBg: 'rgba(9, 13, 30, 0.88)',
      hudBorder: 'rgba(124, 92, 255, 0.28)',
      hudText: '#F1F5F9',
      hudSub: '#94A3B8',
    };
  }

  // dark & midnight
  return {
    bidSolid: 'rgba(38, 166, 154, 0.42)',
    bidWall: 'rgba(16, 185, 129, 0.82)',
    bidGhostFill: 'rgba(38, 166, 154, 0.16)',
    bidGhostStroke: 'rgba(52, 211, 153, 0.55)',
    bidRailRgb: '16, 185, 129',
    askSolid: 'rgba(239, 83, 80, 0.42)',
    askWall: 'rgba(244, 63, 94, 0.82)',
    askGhostFill: 'rgba(239, 83, 80, 0.16)',
    askGhostStroke: 'rgba(251, 113, 133, 0.55)',
    askRailRgb: '244, 63, 94',
    spoofRgb: '245, 158, 11',
    spoofText: '#FDE68A',
    spoofPillBg: 'rgba(28, 19, 6, 0.92)',
    icebergRgb: '56, 189, 248',
    icebergText: '#BAE6FD',
    icebergPillBg: 'rgba(8, 23, 38, 0.92)',
    wallPillBg: 'rgba(12, 18, 30, 0.95)',
    wallPillText: '#E2E8F0',
    divider: 'rgba(148, 163, 184, 0.14)',
    stackTick: '#38BDF8',
    pullTick: '#F59E0B',
    hudBg: 'rgba(12, 18, 30, 0.88)',
    hudBorder: 'rgba(148, 163, 184, 0.20)',
    hudText: '#E2E8F0',
    hudSub: '#94A3B8',
  };
}

function formatCompactNotional(notionalUsd: number): string {
  if (!Number.isFinite(notionalUsd) || notionalUsd < 10_000) return '';
  if (notionalUsd >= 1_000_000_000) return `$${(notionalUsd / 1_000_000_000).toFixed(1)}B`;
  if (notionalUsd >= 1_000_000) return `$${(notionalUsd / 1_000_000).toFixed(1)}M`;
  return `$${Math.round(notionalUsd / 1_000)}K`;
}

/**
 * Perceptual outlier-resistant width curve for right-edge Ghost-Shadow DOM bars.
 * Strictly monotonic so the dominant mega-wall always renders widest, while mid-tier
 * institutional walls ($2M–$5M) remain crisp and legible instead of collapsing to 2–5px stubs.
 */
export function computePerceptualDomBarWidthPx(
  qty: number,
  scaleRefQty: number,
  maxBarWidth: number,
): number {
  if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(scaleRefQty) || scaleRefQty <= 0) {
    return 0;
  }
  const safeMax = Math.max(8, maxBarWidth);
  const ratio = Math.max(0, Math.min(1, qty / scaleRefQty));
  const perceptual = Math.pow(ratio, 0.48);
  return Math.max(2, Math.min(safeMax, Number((perceptual * safeMax).toFixed(2))));
}

/**
 * Reserves safe vertical headroom below the top OHLC / LIVE WS header strip and above
 * the bottom edge / floating drawing toolbar so radar beams and pills never collide or clip.
 */
export function computeRadarSafeVerticalBounds(plotHeightPx: number): {
  topSafeY: number;
  bottomSafeY: number;
} {
  const safeH = Math.max(60, Math.floor(plotHeightPx));
  const topSafeY = Math.min(42, Math.max(12, Math.floor(safeH * 0.14)));
  const bottomPad = Math.min(28, Math.max(12, Math.floor(safeH * 0.08)));
  const bottomSafeY = Math.max(topSafeY + 24, safeH - bottomPad);
  return { topSafeY, bottomSafeY };
}

/**
 * Filters near-price spoof alerts against active macro book scale (suppressing tiny retail
 * cancel noise like -0.8 BTC beside $30M macro walls), deduplicates alerts stacked within
 * the same narrow vertical band, and caps simultaneous alerts so active candles stay clean.
 */
export function filterAndDedupeSpoofGhosts(params: {
  spoofs: ReadonlyArray<LiquidityRadarSpoofGhost>;
  priceToY: (price: number) => number | null;
  topSafeY: number;
  bottomSafeY: number;
  wideWallThreshold: number;
  isWideClusterActive: boolean;
  sensitivity: LiquidityRadarSensitivity;
  maxAlerts?: number;
  minVerticalGapPx?: number;
}): Array<{ ghost: LiquidityRadarSpoofGhost; y: number }> {
  const {
    spoofs,
    priceToY,
    topSafeY,
    bottomSafeY,
    wideWallThreshold,
    isWideClusterActive,
    sensitivity,
    maxAlerts = 2,
    minVerticalGapPx = 24,
  } = params;

  if (!spoofs || spoofs.length === 0) return [];

  const macroMult =
    sensitivity === 'conservative' ? 0.16 : sensitivity === 'aggressive' ? 0.05 : 0.1;
  const minPulledQty =
    isWideClusterActive && wideWallThreshold > 0 ? wideWallThreshold * macroMult : 0;

  const candidates: Array<{ ghost: LiquidityRadarSpoofGhost; y: number; score: number }> = [];
  for (let i = 0; i < spoofs.length; i++) {
    const ghost = spoofs[i];
    if (ghost.pulledQty < minPulledQty) continue;
    const y = priceToY(ghost.price);
    if (y == null || y < topSafeY || y > bottomSafeY) continue;
    const score = ghost.pulledQty * Math.max(0.25, ghost.opacity01);
    candidates.push({ ghost, y, score });
  }

  candidates.sort((a, b) => b.score - a.score);

  const selected: Array<{ ghost: LiquidityRadarSpoofGhost; y: number }> = [];
  for (let i = 0; i < candidates.length && selected.length < maxAlerts; i++) {
    const cand = candidates[i];
    const collides = selected.some((s) => Math.abs(s.y - cand.y) < minVerticalGapPx);
    if (!collides) {
      selected.push({ ghost: cand.ghost, y: cand.y });
    }
  }
  return selected;
}

/**
 * Scales Whale Rail stroke thickness, horizontal beam reach, glow halo, and opacity
 * proportionally to order size relative to the largest reference wall on screen.
 */
export function computeProportionalRailVisual(params: {
  qty: number;
  maxVisibleQty: number;
  railRight: number;
  plotWidth: number;
  isIceberg?: boolean;
}): {
  weight01: number;
  lineWidth: number;
  glowWidth: number;
  glowAlpha: number;
  startAlpha: number;
  endAlpha: number;
  railStartX: number;
} {
  const { qty, maxVisibleQty, railRight, plotWidth, isIceberg = false } = params;
  const safeMax = Math.max(1e-9, maxVisibleQty);
  const rawRatio = Math.max(0, Math.min(1, qty / safeMax));
  const curved = Math.pow(rawRatio, 0.58);
  const weight01 = isIceberg ? Math.max(0.62, curved) : curved;

  // Crisp thickness hierarchy: ~1.1px (smaller walls) up to 4.0px (dominant mega-wall)
  const lineWidth = Number((0.9 + weight01 * 3.1).toFixed(2));
  const glowWidth = weight01 >= 0.45 ? Number((lineWidth + 3.2 + weight01 * 3.6).toFixed(2)) : 0;
  const glowAlpha = weight01 >= 0.45 ? Number((0.08 + weight01 * 0.16).toFixed(3)) : 0;

  // Horizontal beam reach scales from ~20% of chart width (small wall) to ~58% (dominant wall)
  const minSpan = Math.max(92, Math.floor(plotWidth * 0.2));
  const maxSpan = Math.max(minSpan + 24, Math.floor(plotWidth * 0.58));
  const spanPx = Math.round(minSpan + weight01 * (maxSpan - minSpan));
  const railStartX = Math.max(12, railRight - spanPx);

  const startAlpha = Number((0.16 + weight01 * 0.28).toFixed(3));
  const endAlpha = Number((0.46 + weight01 * 0.5).toFixed(3));

  return { weight01, lineWidth, glowWidth, glowAlpha, startAlpha, endAlpha, railStartX };
}

function drawRoundedPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, h / 2, w / 2);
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

export const LiquidityRadarCanvasOverlay = forwardRef<
  LiquidityRadarCanvasHandle,
  LiquidityRadarCanvasOverlayProps
>(function LiquidityRadarCanvasOverlay(
  {
    controllerRef,
    plotBounds,
    instrument,
    settings,
    appTheme,
    svgTick,
    onUpdateSettings,
    onToggleOff,
    onOpenSettings,
    hudPortalContainer,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const latestFrameRef = useRef<LiquidityRadarFrame | null>(null);
  const latestWideBookRef = useRef<WideLiquidityBookSnapshot | null>(null);
  const wideGhostMemoryRef = useRef<Map<string, WideLiquidityGhostMemoryEntry>>(new Map());
  const wideClusterCacheRef = useRef<{
    key: string;
    view: ClusteredWideLiquidityView;
  } | null>(null);
  const ghostWindowSecRef = useRef(settings.ghostWindowSec);
  ghostWindowSecRef.current = settings.ghostWindowSec;
  const rafRef = useRef<number | null>(null);

  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const useMultiVenueWide = settings.multiVenueWideRange !== false;

  const [wideMeta, setWideMeta] = useState<{
    venueCount: number;
    venues: string[];
    minPrice: number;
    maxPrice: number;
  } | null>(null);
  const [wideWallsCount, setWideWallsCount] = useState(0);

  const [hudSummary, setHudSummary] = useState<LiquidityRadarSummary>({
    status: 'UNAVAILABLE',
    statusReason: 'Waiting for live L2 order book…',
    activeWallsCount: 0,
    recentSpoofsCount: 0,
    activeIcebergsCount: 0,
    wallThreshold: 0,
  });

  const palette = useMemo(() => getRadarPalette(appTheme), [appTheme]);

  const instrumentId = instrument?.id ?? '';
  const instrumentSymbol = instrument?.symbol ?? '';

  // Keep shared hub engine config synced with user settings
  useEffect(() => {
    if (!instrumentId || !instrumentSymbol) return;
    l2MarketFeedHub.updateRadarConfig(instrumentId, instrumentSymbol, {
      sensitivity: settings.sensitivity,
      ghostWindowSec: settings.ghostWindowSec,
      maxRailsPerSide: settings.maxRailsPerSide,
    });
  }, [
    instrumentId,
    instrumentSymbol,
    settings.sensitivity,
    settings.ghostWindowSec,
    settings.maxRailsPerSide,
  ]);

  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = Math.max(1, Math.floor(plotBounds.width));
    const height = Math.max(1, Math.floor(plotBounds.height));
    const dpr =
      typeof window !== 'undefined' ? Math.max(1, Math.min(2, window.devicePixelRatio || 1)) : 1;

    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (!settings.enabled || settings.hidden || isReplayActive) {
      ctx.restore();
      return;
    }

    const controller = controllerRef.current;
    const frame = latestFrameRef.current;
    const wideBook = useMultiVenueWide ? latestWideBookRef.current : null;
    if (!controller || ((!frame || frame.summary.status === 'UNAVAILABLE') && !wideBook)) {
      ctx.restore();
      return;
    }

    const priceToY = (p: number): number | null => {
      const y = controller.priceToCoordinate(p);
      if (y == null || !Number.isFinite(y)) return null;
      return y;
    };

    // Resolve Zoom-Adaptive Wide-Range Clustered DOM & Macro Walls when Multi-Venue Wide Book is active
    let activeDomLevels: LiquidityRadarDomLevel[] = frame?.domLevels ?? [];
    let activeMaxDomQty = frame?.maxDomQty ?? 0;
    let activeDomScaleRef = frame?.maxDomQty ?? 0;
    let activeWideWallThreshold = 0;
    let activeWhaleRails: LiquidityRadarWhaleRail[] = frame?.whaleRails ?? [];
    let effectiveStep = frame?.tickSize ?? 0.01;
    let refMid = frame?.midpoint ?? wideBook?.midpoint ?? null;
    let isWideClusterActive = false;

    if (wideBook && typeof controller.coordinateToPrice === 'function') {
      const pTop = controller.coordinateToPrice(0);
      const pBot = controller.coordinateToPrice(height);
      if (
        pTop != null &&
        pBot != null &&
        Number.isFinite(pTop) &&
        Number.isFinite(pBot) &&
        Math.abs(pTop - pBot) > 0
      ) {
        const visibleMinPrice = Math.min(pTop, pBot);
        const visibleMaxPrice = Math.max(pTop, pBot);
        const baseTick = frame?.tickSize ?? 0.01;
        const nativeStep = inferWideBookNativeStep(
          wideBook,
          visibleMinPrice,
          visibleMaxPrice,
          baseTick,
        );
        const adaptiveStep = resolveZoomAdaptiveBucketStep(
          visibleMaxPrice - visibleMinPrice,
          height,
          baseTick,
        );
        const bucketStep = Math.max(adaptiveStep, nativeStep);
        const minIdx = Math.floor(visibleMinPrice / bucketStep);
        const maxIdx = Math.ceil(visibleMaxPrice / bucketStep);
        const cacheKey = `${wideBook.updatedAtMs}|${bucketStep}|${minIdx}|${maxIdx}|${settings.sensitivity}|${settings.maxRailsPerSide}|${settings.ghostWindowSec}`;

        let clustered: ClusteredWideLiquidityView;
        if (wideClusterCacheRef.current?.key === cacheKey) {
          clustered = wideClusterCacheRef.current.view;
        } else {
          // NEVER clear wideGhostMemoryRef on zoom transitions — raw-level memory preserves wall age & deltas!
          clustered = clusterWideLiquidityForViewport({
            wideBook,
            visibleMinPrice,
            visibleMaxPrice,
            plotHeightPx: height,
            sensitivity: settings.sensitivity,
            maxRailsPerSide: settings.maxRailsPerSide,
            ghostWindowSec: settings.ghostWindowSec,
            nowMs: wideBook.updatedAtMs,
            ghostMemory: wideGhostMemoryRef.current,
            baseTick,
          });
          wideClusterCacheRef.current = { key: cacheKey, view: clustered };
          const nextWideWalls = clustered.whaleRails.length;
          setWideWallsCount((prev) => (prev === nextWideWalls ? prev : nextWideWalls));
        }

        if (clustered.domLevels.length > 0 && clustered.maxDomQty > 0) {
          isWideClusterActive = true;
          activeDomLevels = clustered.domLevels;
          activeMaxDomQty = clustered.maxDomQty;
          activeDomScaleRef = Math.max(clustered.scaleRefQty, clustered.maxDomQty);
          activeWideWallThreshold = clustered.wallThreshold;
          effectiveStep = clustered.bucketStep;
          // Anchor rowHeightPx to visible viewport midpoint so log-scale & off-screen pan stay exact
          refMid = (visibleMinPrice + visibleMaxPrice) * 0.5;

          // Merge surgical near-price Iceberg rails FIRST + top Macro Multi-Venue Whale Walls
          const nearIcebergs = (frame?.whaleRails ?? []).filter((r) => r.status === 'ICEBERG');
          const mergedRails: LiquidityRadarWhaleRail[] = [...nearIcebergs];
          for (let i = 0; i < clustered.whaleRails.length; i++) {
            const mr = clustered.whaleRails[i];
            const my = priceToY(mr.price);
            if (my == null) continue;
            const collidesWithIceberg = nearIcebergs.some((ir) => {
              const iy = priceToY(ir.price);
              return iy != null && Math.abs(iy - my) < 18;
            });
            if (!collidesWithIceberg) mergedRails.push(mr);
          }
          activeWhaleRails = mergedRails;
        }
      }
    }

    // Determine crisp row height from effective visual bucket step (clamped to native resolution, no dot gaps)
    let rowHeightPx = 5;
    if (refMid != null && effectiveStep > 0) {
      const y1 = priceToY(refMid);
      const y2 = priceToY(refMid + effectiveStep);
      if (y1 != null && y2 != null) {
        const maxBarH = isWideClusterActive ? 18 : 14;
        const gapPx = isWideClusterActive ? 1 : 0.8;
        rowHeightPx = Math.max(2.5, Math.min(maxBarH, Math.abs(y1 - y2) - gapPx));
      }
    }

    const domWidth = settings.showGhostDom
      ? Math.max(52, Math.min(130, Math.round(settings.domWidthPx)))
      : 0;
    const domRight = width;
    const domLeft = domRight - domWidth;
    const maxBarWidth = Math.max(16, domWidth - 8);
    const effectiveDomScaleRef = Math.max(1e-9, activeDomScaleRef || activeMaxDomQty);

    // PASS 1: Right-Edge Ghost-Shadow DOM (Perceptual outlier-resistant scaling so mid-tier walls stay crisp)
    if (settings.showGhostDom && activeDomLevels.length > 0 && activeMaxDomQty > 0) {
      ctx.strokeStyle = palette.divider;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(domLeft + 0.5, 0);
      ctx.lineTo(domLeft + 0.5, height);
      ctx.stroke();

      for (let i = 0; i < activeDomLevels.length; i++) {
        const lv = activeDomLevels[i];
        const y = priceToY(lv.price);
        if (y == null || y < -rowHeightPx || y > height + rowHeightPx) continue;

        const barTop = Math.round(y - rowHeightPx / 2);
        const barH = Math.max(2, Math.round(rowHeightPx));

        if (lv.ghostPeakQty > lv.currentQty * 1.15) {
          const ghostW = computePerceptualDomBarWidthPx(
            lv.ghostPeakQty,
            effectiveDomScaleRef,
            maxBarWidth,
          );
          const gx = domRight - 3 - ghostW;
          ctx.fillStyle = lv.side === 'BID' ? palette.bidGhostFill : palette.askGhostFill;
          ctx.fillRect(gx, barTop, ghostW, barH);

          ctx.save();
          ctx.strokeStyle = lv.hasSpoofGhost
            ? `rgba(${palette.spoofRgb}, 0.85)`
            : lv.side === 'BID'
              ? palette.bidGhostStroke
              : palette.askGhostStroke;
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 2]);
          ctx.beginPath();
          ctx.moveTo(gx + 0.5, barTop);
          ctx.lineTo(gx + 0.5, barTop + barH);
          ctx.stroke();
          ctx.restore();
        }

        if (lv.currentQty > 0) {
          const curW = computePerceptualDomBarWidthPx(
            lv.currentQty,
            effectiveDomScaleRef,
            maxBarWidth,
          );
          const cx = domRight - 3 - curW;
          if (lv.isIceberg) {
            ctx.fillStyle = `rgba(${palette.icebergRgb}, 0.78)`;
          } else if (lv.isWall) {
            ctx.fillStyle = lv.side === 'BID' ? palette.bidWall : palette.askWall;
          } else {
            ctx.fillStyle = lv.side === 'BID' ? palette.bidSolid : palette.askSolid;
          }
          ctx.fillRect(cx, barTop, curW, barH);
        }

        if (Math.abs(lv.recentDeltaQty) >= Math.max(lv.currentQty * 0.03, activeMaxDomQty * 0.02)) {
          ctx.fillStyle = lv.recentDeltaQty > 0 ? palette.stackTick : palette.pullTick;
          ctx.fillRect(domRight - 2, barTop, 2.5, barH);
        }
      }
    }

    const { topSafeY, bottomSafeY } = computeRadarSafeVerticalBounds(height);
    const railRight = settings.showGhostDom ? domLeft - 4 : width - 8;
    const spoofSpanPx = Math.min(Math.floor(width * 0.42), 380);
    const spoofLeft = Math.max(12, railRight - spoofSpanPx);

    // Prepare filtered/deduplicated Spoof Ghosts (macro-scale filtered, max 2 alerts, >=24px apart)
    const visibleSpoofs =
      settings.showSpoofAlerts && frame && frame.spoofGhosts.length > 0 && railRight > spoofLeft + 24
        ? filterAndDedupeSpoofGhosts({
            spoofs: frame.spoofGhosts,
            priceToY,
            topSafeY,
            bottomSafeY,
            wideWallThreshold: activeWideWallThreshold,
            isWideClusterActive,
            sensitivity: settings.sensitivity,
            maxAlerts: 2,
            minVerticalGapPx: 24,
          })
        : [];

    // Prepare visible Whale & Iceberg rails strictly inside safe header/footer vertical bounds
    interface PreparedRail {
      rail: LiquidityRadarWhaleRail;
      y: number;
      isIcebergRail: boolean;
      rgb: string;
    }
    const visibleIcebergRails: PreparedRail[] = [];
    const visibleMacroRails: PreparedRail[] = [];
    let maxVisibleRailQty = 0;

    if (settings.showWhaleRails && activeWhaleRails.length > 0 && railRight > 36) {
      for (let i = 0; i < activeWhaleRails.length; i++) {
        const rail = activeWhaleRails[i];
        const y = priceToY(rail.price);
        if (y == null || y < topSafeY || y > bottomSafeY) continue;
        if (rail.qty > maxVisibleRailQty) maxVisibleRailQty = rail.qty;
        const isIcebergRail = rail.status === 'ICEBERG' && settings.showIcebergBadges;
        const rgb = isIcebergRail
          ? palette.icebergRgb
          : rail.side === 'BID'
            ? palette.bidRailRgb
            : palette.askRailRgb;
        if (isIcebergRail) {
          visibleIcebergRails.push({ rail, y, isIcebergRail, rgb });
        } else {
          visibleMacroRails.push({ rail, y, isIcebergRail, rgb });
        }
      }
    }

    // Anchor rail thickness scale to canonical reference so scrolling a mega-wall off-screen never snaps small rails
    const railScaleDenom = Math.max(
      maxVisibleRailQty,
      isWideClusterActive ? activeDomScaleRef : activeMaxDomQty,
      1,
    );

    const drawRailBeam = (item: PreparedRail) => {
      const ySnap = Math.round(item.y) + 0.5;
      const visual = computeProportionalRailVisual({
        qty: item.rail.qty,
        maxVisibleQty: railScaleDenom,
        railRight,
        plotWidth: width,
        isIceberg: item.isIcebergRail,
      });

      ctx.save();
      if (visual.glowWidth > 0) {
        const glowStart = Math.max(
          visual.railStartX,
          railRight - Math.round((railRight - visual.railStartX) * 0.65),
        );
        const glowGrad = ctx.createLinearGradient(glowStart, ySnap, railRight, ySnap);
        glowGrad.addColorStop(0, `rgba(${item.rgb}, 0)`);
        glowGrad.addColorStop(1, `rgba(${item.rgb}, ${visual.glowAlpha})`);
        ctx.strokeStyle = glowGrad;
        ctx.lineWidth = visual.glowWidth;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(glowStart, ySnap);
        ctx.lineTo(railRight, ySnap);
        ctx.stroke();
      }

      const grad = ctx.createLinearGradient(visual.railStartX, ySnap, railRight, ySnap);
      grad.addColorStop(0, `rgba(${item.rgb}, 0)`);
      grad.addColorStop(0.28, `rgba(${item.rgb}, ${visual.startAlpha})`);
      grad.addColorStop(1, `rgba(${item.rgb}, ${visual.endAlpha})`);
      ctx.strokeStyle = grad;
      ctx.lineWidth = visual.lineWidth;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(visual.railStartX, ySnap);
      ctx.lineTo(railRight, ySnap);
      ctx.stroke();
      ctx.restore();
    };

    // PASS 2: ALL Horizontal Beams & Dashed Lines FIRST (strictly underneath ALL pills — zero line-over-text!)
    for (let i = 0; i < visibleMacroRails.length; i++) {
      drawRailBeam(visibleMacroRails[i]);
    }
    for (let i = 0; i < visibleIcebergRails.length; i++) {
      drawRailBeam(visibleIcebergRails[i]);
    }
    for (let i = 0; i < visibleSpoofs.length; i++) {
      const { ghost, y } = visibleSpoofs[i];
      const ySnap = Math.round(y) + 0.5;
      const alpha = Math.max(0.2, ghost.opacity01);

      ctx.save();
      const grad = ctx.createLinearGradient(spoofLeft, ySnap, railRight, ySnap);
      grad.addColorStop(0, `rgba(${palette.spoofRgb}, 0)`);
      grad.addColorStop(0.35, `rgba(${palette.spoofRgb}, ${(0.45 * alpha).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${palette.spoofRgb}, ${(0.92 * alpha).toFixed(3)})`);
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(spoofLeft, ySnap);
      ctx.lineTo(railRight, ySnap);
      ctx.stroke();
      ctx.restore();
    }

    // PASS 3: ALL Label Pills ON TOP of ALL lines (Priority: Iceberg -> Spoof -> Largest Whale Walls)
    const usedLabelYs: number[] = [];
    const canPlaceLabelAt = (y: number): boolean => {
      for (let i = 0; i < usedLabelYs.length; i++) {
        if (Math.abs(usedLabelYs[i] - y) < 21) return false;
      }
      return true;
    };

    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textBaseline = 'middle';
    const nowDrawMs = Date.now();

    const drawRailPill = (item: PreparedRail) => {
      if (!canPlaceLabelAt(item.y)) return;
      usedLabelYs.push(item.y);

      const { rail, isIcebergRail, rgb } = item;
      const liveAgeMs =
        typeof rail.firstSeenMs === 'number' && rail.firstSeenMs > 0
          ? Math.max(rail.ageMs, nowDrawMs - rail.firstSeenMs)
          : rail.ageMs;
      const liveAgeText = formatRadarAge(liveAgeMs);
      const notionalTag = isWideClusterActive ? formatCompactNotional(rail.qty * rail.price) : '';
      const deltaThreshold = Math.max(rail.qty * 0.03, 0.01);
      const isAdding = rail.recentDeltaQty >= deltaThreshold;
      const isPulling = rail.recentDeltaQty <= -deltaThreshold;
      const deltaSuffix = isAdding
        ? ` ▲+${formatRadarQty(rail.recentDeltaQty)}`
        : isPulling
          ? ` ▼-${formatRadarQty(Math.abs(rail.recentDeltaQty))}`
          : rail.status === 'STACKING'
            ? ' ▲'
            : '';

      const baseText = isIcebergRail
        ? `❄ ICEBERG · ${formatRadarQty(rail.qty)} (${formatRadarQty(rail.absorbedQty)})`
        : notionalTag
          ? `${formatRadarQty(rail.qty)} (${notionalTag}) · ${liveAgeText}`
          : `${formatRadarQty(rail.qty)} · ${liveAgeText}`;
      const fullLabel = isIcebergRail ? baseText : `${baseText}${deltaSuffix}`;

      const baseW = ctx.measureText(baseText).width;
      const deltaW = !isIcebergRail && deltaSuffix ? ctx.measureText(deltaSuffix).width : 0;
      const pillW = Math.ceil(baseW + deltaW) + 12;
      const pillH = 16;
      const pillX = Math.max(8, railRight - pillW - 2);
      const pillY = Math.round(item.y - pillH / 2);

      drawRoundedPill(ctx, pillX, pillY, pillW, pillH, 4);
      ctx.fillStyle = isIcebergRail ? palette.icebergPillBg : palette.wallPillBg;
      ctx.fill();
      ctx.strokeStyle = isAdding
        ? 'rgba(16, 185, 129, 0.82)'
        : isPulling
          ? 'rgba(245, 158, 11, 0.82)'
          : `rgba(${rgb}, ${isIcebergRail ? 0.78 : 0.55})`;
      ctx.lineWidth = isAdding || isPulling ? 1.25 : 1;
      ctx.stroke();

      const textY = pillY + pillH / 2 + 0.5;
      ctx.fillStyle = isIcebergRail ? palette.icebergText : palette.wallPillText;
      ctx.fillText(isIcebergRail ? fullLabel : baseText, pillX + 6, textY);
      if (!isIcebergRail && deltaSuffix) {
        ctx.fillStyle = isAdding ? palette.stackTick : isPulling ? palette.pullTick : palette.stackTick;
        ctx.fillText(deltaSuffix, pillX + 6 + baseW, textY);
      }
    };

    // 3a. Iceberg pills FIRST (never suppressed by transient spoof alerts!)
    visibleIcebergRails.sort((a, b) => b.rail.absorbedQty - a.rail.absorbedQty);
    for (let i = 0; i < visibleIcebergRails.length; i++) {
      drawRailPill(visibleIcebergRails[i]);
    }

    // 3b. Filtered Spoof Pull pills SECOND
    for (let i = 0; i < visibleSpoofs.length; i++) {
      const { ghost, y } = visibleSpoofs[i];
      if (!canPlaceLabelAt(y)) continue;
      usedLabelYs.push(y);

      const alpha = Math.max(0.32, ghost.opacity01);
      const label = `⚡ PULLED -${ghost.pulledPct}% (-${formatRadarQty(ghost.pulledQty)})`;
      const textW = ctx.measureText(label).width;
      const pillW = Math.ceil(textW) + 12;
      const pillH = 16;
      const pillX = Math.max(8, railRight - pillW - 2);
      const pillY = Math.round(y - pillH / 2);

      ctx.save();
      ctx.globalAlpha = alpha;
      drawRoundedPill(ctx, pillX, pillY, pillW, pillH, 4);
      ctx.fillStyle = palette.spoofPillBg;
      ctx.fill();
      ctx.strokeStyle = `rgba(${palette.spoofRgb}, 0.72)`;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = palette.spoofText;
      ctx.fillText(label, pillX + 6, pillY + pillH / 2 + 0.5);
      ctx.restore();
    }

    // 3c. Whale Wall pills THIRD (largest institutional wall always wins label collision!)
    visibleMacroRails.sort((a, b) => b.rail.qty - a.rail.qty);
    for (let i = 0; i < visibleMacroRails.length; i++) {
      drawRailPill(visibleMacroRails[i]);
    }

    ctx.restore();
  }, [
    controllerRef,
    isReplayActive,
    palette,
    plotBounds.height,
    plotBounds.width,
    settings.domWidthPx,
    settings.enabled,
    settings.ghostWindowSec,
    settings.hidden,
    settings.maxRailsPerSide,
    settings.sensitivity,
    settings.showGhostDom,
    settings.showIcebergBadges,
    settings.showSpoofAlerts,
    settings.showWhaleRails,
    useMultiVenueWide,
  ]);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current != null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      drawCanvas();
    });
  }, [drawCanvas]);

  useImperativeHandle(
    ref,
    () => ({
      requestDraw: scheduleDraw,
    }),
    [scheduleDraw],
  );

  // Re-draw on pan/zoom/resize/theme/settings/replay changes
  useEffect(() => {
    scheduleDraw();
  }, [
    scheduleDraw,
    svgTick,
    isReplayActive,
    plotBounds.left,
    plotBounds.top,
    plotBounds.width,
    plotBounds.height,
  ]);

  useEffect(() => {
    return () => {
      if (rafRef.current != null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  // Subscribe to the shared coalesced L2 & Tape Feed Hub (zero duplicate polling or duplicate engine!)
  useEffect(() => {
    latestFrameRef.current = null;
    latestWideBookRef.current = null;
    wideGhostMemoryRef.current.clear();
    wideClusterCacheRef.current = null;
    setWideMeta(null);
    setWideWallsCount(0);
    setHudSummary({
      status: 'UNAVAILABLE',
      statusReason: instrument ? 'Connecting to L2 order book…' : 'Select an instrument',
      activeWallsCount: 0,
      recentSpoofsCount: 0,
      activeIcebergsCount: 0,
      wallThreshold: 0,
    });
    scheduleDraw();

    if (!settings.enabled || settings.hidden || isReplayActive || !instrumentId || !instrumentSymbol) {
      return;
    }

    const unsubscribe = l2MarketFeedHub.subscribe(
      {
        instrumentId,
        symbol: instrumentSymbol,
        dataProvider: instrument?.dataProvider,
        needOrderBook: true,
        needTrades: true,
        needWideBook: useMultiVenueWide,
        radarConfig: {
          sensitivity: settings.sensitivity,
          ghostWindowSec: settings.ghostWindowSec,
          maxRailsPerSide: settings.maxRailsPerSide,
        },
      },
      (evt) => {
        if (evt.wideBook) {
          latestWideBookRef.current = evt.wideBook;
          const wb = evt.wideBook;
          syncWideBookGhostMemory(
            wb,
            wideGhostMemoryRef.current,
            wb.updatedAtMs || Date.now(),
            ghostWindowSecRef.current,
          );
          setWideMeta((prev) => {
            if (
              prev &&
              prev.venueCount === wb.venueCount &&
              Math.round(prev.minPrice) === Math.round(wb.minPrice) &&
              Math.round(prev.maxPrice) === Math.round(wb.maxPrice)
            ) {
              return prev;
            }
            return {
              venueCount: wb.venueCount,
              venues: wb.venues,
              minPrice: wb.minPrice,
              maxPrice: wb.maxPrice,
            };
          });
        }
        if (evt.radarFrame) {
          latestFrameRef.current = evt.radarFrame;
          const summary = evt.radarFrame.summary;
          setHudSummary((prev) => {
            if (
              prev.status === summary.status &&
              prev.statusReason === summary.statusReason &&
              prev.activeWallsCount === summary.activeWallsCount &&
              prev.recentSpoofsCount === summary.recentSpoofsCount &&
              prev.activeIcebergsCount === summary.activeIcebergsCount
            ) {
              return prev;
            }
            return summary;
          });
        }
        if (evt.radarFrame || evt.wideBook) {
          scheduleDraw();
        }
      },
    );

    return () => {
      unsubscribe();
    };
    // Config changes are synced via updateRadarConfig without tearing down the hub subscription
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instrument, instrumentId, instrumentSymbol, isReplayActive, scheduleDraw, settings.enabled, settings.hidden, useMultiVenueWide]);

  const hasLiveWideBook = Boolean(useMultiVenueWide && wideMeta && wideMeta.venueCount > 0);

  // Smooth 1s live wall-age timer tick ONLY while whale rails or wide walls are visible (zero re-clustering, pure canvas repaint)
  const hasVisibleWalls =
    settings.showWhaleRails &&
    ((hasLiveWideBook && wideWallsCount > 0) || hudSummary.activeWallsCount > 0);
  useEffect(() => {
    if (!hasVisibleWalls || !settings.enabled || settings.hidden || isReplayActive) {
      return;
    }
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      scheduleDraw();
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [hasVisibleWalls, isReplayActive, scheduleDraw, settings.enabled, settings.hidden]);

  // Run smooth decay timer ONLY while spoof ghosts are actively fading on screen (zero idle timers!)
  const hasActiveSpoofs = hudSummary.recentSpoofsCount > 0;
  useEffect(() => {
    if (!hasActiveSpoofs || !settings.enabled || settings.hidden || isReplayActive || !instrumentId) {
      return;
    }
    const timer = window.setInterval(() => {
      l2MarketFeedHub.refreshRadarFrame(instrumentId, instrumentSymbol);
    }, 350);
    return () => window.clearInterval(timer);
  }, [hasActiveSpoofs, instrumentId, instrumentSymbol, isReplayActive, settings.enabled, settings.hidden]);

  if (!settings.enabled) return null;

  const isLight = appTheme === 'light';
  const dotBg =
    hudSummary.status === 'UNAVAILABLE' && !hasLiveWideBook
      ? '#64748B'
      : hudSummary.status === 'STALE'
        ? '#F59E0B'
        : hudSummary.recentSpoofsCount > 0
          ? '#F59E0B'
          : hudSummary.activeIcebergsCount > 0
            ? '#22D3EE'
            : appTheme === 'nebula'
              ? '#36D6B8'
              : '#10B981';

  const statusText = (() => {
    if (isReplayActive) return 'PAUSED IN REPLAY';
    if (settings.hidden) return 'HIDDEN';
    if (hudSummary.status === 'UNAVAILABLE') {
      return hasLiveWideBook ? 'WIDE BOOK LIVE' : 'L2 UNAVAILABLE';
    }
    if (hudSummary.status === 'STALE') return 'RESYNCING L2';
    const parts: string[] = [];
    const effectiveWallsCount = hasLiveWideBook && wideWallsCount > 0
      ? wideWallsCount
      : hudSummary.activeWallsCount;
    if (effectiveWallsCount > 0) {
      parts.push(`${effectiveWallsCount} ${effectiveWallsCount === 1 ? 'WALL' : 'WALLS'}`);
    }
    if (hudSummary.recentSpoofsCount > 0 && settings.showSpoofAlerts) {
      parts.push(`⚡ ${hudSummary.recentSpoofsCount} SPOOF`);
    }
    if (hudSummary.activeIcebergsCount > 0 && settings.showIcebergBadges) {
      parts.push(`❄ ${hudSummary.activeIcebergsCount} ICEBERG`);
    }
    if (parts.length === 0) {
      return hudSummary.status === 'SHALLOW' ? 'L2 SHALLOW' : 'SCANNING L2';
    }
    return parts.join(' · ');
  })();

  const statusColor =
    (hudSummary.status === 'UNAVAILABLE' && !hasLiveWideBook) || isReplayActive
      ? palette.hudSub
      : hudSummary.status === 'STALE' || hudSummary.recentSpoofsCount > 0
        ? isLight
          ? '#B45309'
          : '#FBBF24'
        : hudSummary.activeIcebergsCount > 0
          ? isLight
            ? '#0284C7'
            : '#38BDF8'
          : appTheme === 'nebula'
            ? '#36D6B8'
            : isLight
              ? '#059669'
              : '#34D399';

  const hudTooltip = useMemo(() => {
    if (useMultiVenueWide && wideMeta && wideMeta.venueCount > 0) {
      const loStr = wideMeta.minPrice.toLocaleString('en-US', { maximumFractionDigits: 2 });
      const hiStr = wideMeta.maxPrice.toLocaleString('en-US', { maximumFractionDigits: 2 });
      return `Wide-Range Liquidity Radar (${wideMeta.venueCount} ${wideMeta.venueCount === 1 ? 'venue' : 'venues'}: ${wideMeta.venues.join(' · ')}) · Range ${loStr} – ${hiStr}`;
    }
    return hudSummary.statusReason || 'Insiderview Liquidity Radar — Spoof-Aware DOM & Whale Rails';
  }, [hudSummary.statusReason, useMultiVenueWide, wideMeta]);

  const hudRow = (
    <div
      data-testid="liquidity-radar-hud-pill"
      title={hudTooltip}
      onDoubleClick={() => onOpenSettings?.()}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '2px 8px',
        borderRadius: 6,
        backgroundColor: palette.hudBg,
        border: `1px solid ${palette.hudBorder}`,
        fontSize: 11,
        lineHeight: '16px',
        color: palette.hudText,
        pointerEvents: 'auto',
        cursor: 'pointer',
        userSelect: 'none',
        width: 'fit-content',
      }}
    >
      <span
        style={{
          width: 7,
          height: 7,
          borderRadius: '50%',
          backgroundColor: dotBg,
          boxShadow:
            hudSummary.status !== 'UNAVAILABLE' && !settings.hidden
              ? `0 0 6px ${dotBg}`
              : 'none',
          flexShrink: 0,
          opacity: settings.hidden ? 0.45 : 1,
        }}
      />
      <span style={{ fontWeight: 700, letterSpacing: '0.02em' }}>Liquidity Radar</span>
      {useMultiVenueWide && wideMeta && wideMeta.venueCount > 0 && !settings.hidden && !isReplayActive && (
        <span
          data-testid="liquidity-radar-venues-badge"
          style={{
            fontSize: 9.5,
            fontWeight: 700,
            padding: '0 5px',
            borderRadius: 4,
            background: isLight ? 'rgba(2, 132, 199, 0.12)' : 'rgba(56, 189, 248, 0.16)',
            color: isLight ? '#0369A1' : '#38BDF8',
            letterSpacing: '0.03em',
          }}
        >
          {wideMeta.venueCount > 1 ? `${wideMeta.venueCount} VENUES` : 'DEEP 5000'}
        </span>
      )}
      <span
        data-testid="liquidity-radar-hud-status"
        style={{ color: statusColor, fontWeight: 600, fontSize: 10.5 }}
      >
        {statusText}
      </span>
      <button
        type="button"
        title={settings.hidden ? 'Show Liquidity Radar' : 'Hide Liquidity Radar'}
        data-testid="liquidity-radar-toggle-hide"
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
          color: palette.hudSub,
          display: 'inline-flex',
        }}
      >
        {settings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
      </button>
      <button
        type="button"
        title="Liquidity Radar Settings"
        data-testid="liquidity-radar-settings-btn"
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
          color: palette.hudSub,
          display: 'inline-flex',
        }}
      >
        <Settings size={12} />
      </button>
      <button
        type="button"
        title="Remove Liquidity Radar"
        data-testid="liquidity-radar-remove-btn"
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
  );

  const portalNode = hudPortalContainer ? createPortal(hudRow, hudPortalContainer) : null;

  return (
    <>
      <canvas
        ref={canvasRef}
        data-testid="liquidity-radar-canvas"
        style={{
          position: 'absolute',
          left: plotBounds.left,
          top: plotBounds.top,
          width: Math.max(1, plotBounds.width),
          height: Math.max(1, plotBounds.height),
          pointerEvents: 'none',
          zIndex: 7,
        }}
      />
      {!hudPortalContainer && (
        <div
          style={{
            position: 'absolute',
            left: plotBounds.left + 10,
            top: plotBounds.top + 38,
            zIndex: 18,
            pointerEvents: 'none',
          }}
        >
          {hudRow}
        </div>
      )}
      {portalNode}
    </>
  );
});
