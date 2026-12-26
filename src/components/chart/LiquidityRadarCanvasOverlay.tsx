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
  formatRadarQty,
  type LiquidityRadarFrame,
  type LiquidityRadarSummary,
} from '../../chart-engine/liquidity-radar';
import { l2MarketFeedHub } from '../../services/l2MarketFeedHub';
import { useAppStore } from '../../store/useAppStore';
import type {
  AppThemeId,
  Instrument,
  LiquidityRadarSettings,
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
      wallPillBg: 'rgba(9, 13, 30, 0.90)',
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
    wallPillBg: 'rgba(12, 18, 30, 0.90)',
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
  const rafRef = useRef<number | null>(null);

  const isReplayActive = useAppStore((s) => s.isReplayActive);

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
    if (!controller || !frame || frame.summary.status === 'UNAVAILABLE') {
      ctx.restore();
      return;
    }

    const priceToY = (p: number): number | null => {
      const y = controller.priceToCoordinate(p);
      if (y == null || !Number.isFinite(y)) return null;
      return y;
    };

    // Determine crisp row height from tick size
    let rowHeightPx = 5;
    if (frame.midpoint != null && frame.tickSize > 0) {
      const y1 = priceToY(frame.midpoint);
      const y2 = priceToY(frame.midpoint + frame.tickSize);
      if (y1 != null && y2 != null) {
        rowHeightPx = Math.max(2, Math.min(14, Math.abs(y1 - y2) - 0.8));
      }
    }

    const domWidth = settings.showGhostDom
      ? Math.max(52, Math.min(130, Math.round(settings.domWidthPx)))
      : 0;
    const domRight = width;
    const domLeft = domRight - domWidth;
    const maxBarWidth = Math.max(16, domWidth - 8);

    // 1. Right-Edge Ghost-Shadow DOM
    if (settings.showGhostDom && frame.domLevels.length > 0 && frame.maxDomQty > 0) {
      ctx.strokeStyle = palette.divider;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(domLeft + 0.5, 0);
      ctx.lineTo(domLeft + 0.5, height);
      ctx.stroke();

      for (let i = 0; i < frame.domLevels.length; i++) {
        const lv = frame.domLevels[i];
        const y = priceToY(lv.price);
        if (y == null || y < -rowHeightPx || y > height + rowHeightPx) continue;

        const barTop = Math.round(y - rowHeightPx / 2);
        const barH = Math.max(2, Math.round(rowHeightPx));

        if (lv.ghostPeakQty > lv.currentQty * 1.15) {
          const ghostW = Math.max(
            2,
            Math.min(maxBarWidth, (lv.ghostPeakQty / frame.maxDomQty) * maxBarWidth),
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
          const curW = Math.max(
            2,
            Math.min(maxBarWidth, (lv.currentQty / frame.maxDomQty) * maxBarWidth),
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

        if (Math.abs(lv.recentDeltaQty) >= frame.maxDomQty * 0.08) {
          ctx.fillStyle = lv.recentDeltaQty > 0 ? palette.stackTick : palette.pullTick;
          ctx.fillRect(domRight - 2, barTop, 2, barH);
        }
      }
    }

    const usedLabelYs: number[] = [];
    const canPlaceLabelAt = (y: number): boolean => {
      for (let i = 0; i < usedLabelYs.length; i++) {
        if (Math.abs(usedLabelYs[i] - y) < 19) return false;
      }
      return true;
    };

    const railRight = settings.showGhostDom ? domLeft - 4 : width - 8;
    const railLeft = Math.max(12, Math.floor(width * 0.42));
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textBaseline = 'middle';

    // 2. Spoof Pull Ghosts
    if (settings.showSpoofAlerts && frame.spoofGhosts.length > 0 && railRight > railLeft + 24) {
      for (let i = 0; i < frame.spoofGhosts.length; i++) {
        const ghost = frame.spoofGhosts[i];
        const y = priceToY(ghost.price);
        if (y == null || y < 10 || y > height - 10) continue;

        const ySnap = Math.round(y) + 0.5;
        const alpha = Math.max(0.18, ghost.opacity01);

        ctx.save();
        const grad = ctx.createLinearGradient(railLeft, ySnap, railRight, ySnap);
        grad.addColorStop(0, `rgba(${palette.spoofRgb}, 0)`);
        grad.addColorStop(0.35, `rgba(${palette.spoofRgb}, ${(0.45 * alpha).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${palette.spoofRgb}, ${(0.92 * alpha).toFixed(3)})`);
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(railLeft, ySnap);
        ctx.lineTo(railRight, ySnap);
        ctx.stroke();
        ctx.restore();

        if (canPlaceLabelAt(y)) {
          usedLabelYs.push(y);
          const label = `⚡ PULLED -${ghost.pulledPct}% (-${formatRadarQty(ghost.pulledQty)})`;
          const textW = ctx.measureText(label).width;
          const pillW = Math.ceil(textW) + 12;
          const pillH = 16;
          const pillX = Math.max(8, railRight - pillW - 2);
          const pillY = Math.round(y - pillH / 2);

          ctx.save();
          ctx.globalAlpha = Math.max(0.32, alpha);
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
      }
    }

    // 3. Whale-Only Laser Rails
    if (settings.showWhaleRails && frame.whaleRails.length > 0 && railRight > railLeft + 24) {
      for (let i = 0; i < frame.whaleRails.length; i++) {
        const rail = frame.whaleRails[i];
        const y = priceToY(rail.price);
        if (y == null || y < 10 || y > height - 10) continue;

        const ySnap = Math.round(y) + 0.5;
        const isIcebergRail = rail.status === 'ICEBERG' && settings.showIcebergBadges;
        const rgb = isIcebergRail
          ? palette.icebergRgb
          : rail.side === 'BID'
            ? palette.bidRailRgb
            : palette.askRailRgb;

        ctx.save();
        const grad = ctx.createLinearGradient(railLeft, ySnap, railRight, ySnap);
        grad.addColorStop(0, `rgba(${rgb}, 0)`);
        grad.addColorStop(0.28, `rgba(${rgb}, ${(0.28 + rail.intensity01 * 0.2).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${rgb}, ${(0.68 + rail.intensity01 * 0.27).toFixed(3)})`);
        ctx.strokeStyle = grad;
        ctx.lineWidth = isIcebergRail ? 2 : 1.5;
        ctx.beginPath();
        ctx.moveTo(railLeft, ySnap);
        ctx.lineTo(railRight, ySnap);
        ctx.stroke();

        if (isIcebergRail || rail.intensity01 >= 0.7) {
          ctx.strokeStyle = `rgba(${rgb}, ${isIcebergRail ? 0.2 : 0.12})`;
          ctx.lineWidth = isIcebergRail ? 5 : 4;
          ctx.beginPath();
          ctx.moveTo(Math.max(railLeft, railRight - 140), ySnap);
          ctx.lineTo(railRight, ySnap);
          ctx.stroke();
        }
        ctx.restore();

        if (canPlaceLabelAt(y)) {
          usedLabelYs.push(y);
          const label = isIcebergRail
            ? `❄ ICEBERG · ${formatRadarQty(rail.qty)} (${formatRadarQty(rail.absorbedQty)})`
            : `${formatRadarQty(rail.qty)} · ${rail.ageLabel}${rail.status === 'STACKING' ? ' ▲' : ''}`;
          const textW = ctx.measureText(label).width;
          const pillW = Math.ceil(textW) + 12;
          const pillH = 16;
          const pillX = Math.max(8, railRight - pillW - 2);
          const pillY = Math.round(y - pillH / 2);

          drawRoundedPill(ctx, pillX, pillY, pillW, pillH, 4);
          ctx.fillStyle = isIcebergRail ? palette.icebergPillBg : palette.wallPillBg;
          ctx.fill();
          ctx.strokeStyle = `rgba(${rgb}, ${isIcebergRail ? 0.78 : 0.55})`;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = isIcebergRail ? palette.icebergText : palette.wallPillText;
          ctx.fillText(label, pillX + 6, pillY + pillH / 2 + 0.5);
        }
      }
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
    settings.hidden,
    settings.showGhostDom,
    settings.showIcebergBadges,
    settings.showSpoofAlerts,
    settings.showWhaleRails,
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
        needOrderBook: true,
        needTrades: true,
        radarConfig: {
          sensitivity: settings.sensitivity,
          ghostWindowSec: settings.ghostWindowSec,
          maxRailsPerSide: settings.maxRailsPerSide,
        },
      },
      (evt) => {
        if (!evt.radarFrame) return;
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
        scheduleDraw();
      },
    );

    return () => {
      unsubscribe();
    };
    // Config changes are synced via updateRadarConfig without tearing down the hub subscription
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instrument, instrumentId, instrumentSymbol, isReplayActive, scheduleDraw, settings.enabled, settings.hidden]);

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
    hudSummary.status === 'UNAVAILABLE'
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
    if (hudSummary.status === 'UNAVAILABLE') return 'L2 UNAVAILABLE';
    if (hudSummary.status === 'STALE') return 'RESYNCING L2';
    const parts: string[] = [];
    if (hudSummary.activeWallsCount > 0) {
      parts.push(`${hudSummary.activeWallsCount} ${hudSummary.activeWallsCount === 1 ? 'WALL' : 'WALLS'}`);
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
    hudSummary.status === 'UNAVAILABLE' || isReplayActive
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

  const hudRow = (
    <div
      data-testid="liquidity-radar-hud-pill"
      title={hudSummary.statusReason || 'Insiderview Liquidity Radar — Spoof-Aware DOM & Whale Rails'}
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
