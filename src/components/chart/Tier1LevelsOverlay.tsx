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
import {
  computeCprPivots,
  computeOrbLevels,
  computePrevHighLowLevels,
  getFiftyTwoWeekLineDash,
  hexToRgba,
  isFiftyTwoWeekVisibleOnTimeframe,
  type CandlestickChartController,
  type CprComputedResult,
  type OrbComputedResult,
  type PrevHighLowComputedResult,
} from '../../chart-engine';
import { backendClient } from '../../services/backend-client';
import type {
  AppThemeId,
  CanonicalCandle,
  CprPivotsSettings,
  FiftyTwoWeekLineConfig,
  FiftyTwoWeekLineExtend,
  Instrument,
  OrbSettings,
  PrevHighLowSettings,
  Timeframe,
} from '../../types/market';
import { useControllerViewportSync } from './workspace/useControllerViewportSync';

export type Tier1LevelTarget = 'cpr' | 'prev_hlc' | 'orb';

export interface Tier1ComputedBundle {
  cpr: CprComputedResult | null;
  prevHlc: PrevHighLowComputedResult | null;
  orb: OrbComputedResult | null;
}

export interface Tier1LevelsOverlayHandle {
  requestDraw: () => void;
  hitTestPoint: (plotX: number, plotY: number, includeBoxes?: boolean) => Tier1LevelTarget | null;
  getComputedLevels: () => Tier1ComputedBundle;
}

export interface Tier1LevelsOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: readonly CanonicalCandle[];
  instrument: Instrument | null;
  selectedSymbol: string;
  activeTimeframe: Timeframe;
  effectivePrecision: number;
  connectionState?: string;
  providerConfigVersion?: number;
  isReplayActive?: boolean;
  livePrice?: number | null;
  cprSettings: CprPivotsSettings;
  prevHlcSettings: PrevHighLowSettings;
  orbSettings: OrbSettings;
  appTheme: AppThemeId;
  svgTick?: number;
  onUpdateCpr?: (partial: Partial<CprPivotsSettings>) => void;
  onToggleCprOff?: () => void;
  onUpdatePrevHlc?: (partial: Partial<PrevHighLowSettings>) => void;
  onTogglePrevHlcOff?: () => void;
  onUpdateOrb?: (partial: Partial<OrbSettings>) => void;
  onToggleOrbOff?: () => void;
  onOpenSettings?: (target: Tier1LevelTarget) => void;
  onLevelsComputed?: (bundle: Tier1ComputedBundle) => void;
  hudPortalContainer?: HTMLDivElement | null;
}

interface HitRegion {
  target: Tier1LevelTarget;
  y: number;
  x1: number;
  x2: number;
  pillX: number;
  pillY: number;
  pillW: number;
  pillH: number;
  boxRect?: { x: number; y: number; w: number; h: number };
}

const DAILY_COOLDOWN_MS = 5 * 60_000;
const MAX_CACHE = 40;
const LINE_HIT_TOLERANCE_PX = 8;

function trimMap<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const first = map.keys().next().value;
    if (first === undefined) break;
    map.delete(first);
  }
}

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

export const Tier1LevelsOverlay = forwardRef<Tier1LevelsOverlayHandle, Tier1LevelsOverlayProps>(
  function Tier1LevelsOverlay(
    {
      controllerRef,
      plotBounds,
      candles,
      instrument,
      selectedSymbol,
      activeTimeframe,
      effectivePrecision,
      connectionState = 'CONNECTED',
      providerConfigVersion = 0,
      isReplayActive = false,
      livePrice = null,
      cprSettings,
      prevHlcSettings,
      orbSettings,
      appTheme,
      svgTick = 0,
      onUpdateCpr,
      onToggleCprOff,
      onUpdatePrevHlc,
      onTogglePrevHlcOff,
      onUpdateOrb,
      onToggleOrbOff,
      onOpenSettings,
      onLevelsComputed,
      hudPortalContainer,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const hitRegionsRef = useRef<HitRegion[]>([]);
    const dailyCacheRef = useRef<Map<string, CanonicalCandle[]>>(new Map());
    const lastAttemptRef = useRef<Map<string, number>>(new Map());
    const reqSeqRef = useRef(0);

    const anyEnabled = Boolean(cprSettings.enabled || prevHlcSettings.enabled || orbSettings.enabled);
    const needsDaily = Boolean(cprSettings.enabled || prevHlcSettings.enabled);
    const effectiveInstrumentId = instrument?.id || '';
    const ownerKey = `${(effectiveInstrumentId || selectedSymbol).trim().toUpperCase()}::v${providerConfigVersion}`;

    const [dailyState, setDailyState] = useState<{ ownerKey: string; candles: CanonicalCandle[] }>({
      ownerKey: '',
      candles: [],
    });

    const isCprTfVisible = useMemo(
      () => isFiftyTwoWeekVisibleOnTimeframe(cprSettings.visibility, activeTimeframe),
      [cprSettings.visibility, activeTimeframe],
    );
    const isPrevHlcTfVisible = useMemo(
      () => isFiftyTwoWeekVisibleOnTimeframe(prevHlcSettings.visibility, activeTimeframe),
      [prevHlcSettings.visibility, activeTimeframe],
    );
    const isOrbTfVisible = useMemo(
      () => isFiftyTwoWeekVisibleOnTimeframe(orbSettings.visibility, activeTimeframe),
      [orbSettings.visibility, activeTimeframe],
    );

    const isCprRender = Boolean(cprSettings.enabled && !cprSettings.hidden && isCprTfVisible);
    const isPrevHlcRender = Boolean(
      prevHlcSettings.enabled && !prevHlcSettings.hidden && isPrevHlcTfVisible,
    );
    const isOrbRender = Boolean(orbSettings.enabled && !orbSettings.hidden && isOrbTfVisible);
    const anyRenderActive = isCprRender || isPrevHlcRender || isOrbRender;

    const viewportSyncTick = useControllerViewportSync(controllerRef, anyRenderActive, ownerKey);

    // One-shot 1D history hydration for accurate Daily/Weekly/Monthly CPR & Prev H/L/C on intraday TFs
    useEffect(() => {
      if (!needsDaily || isReplayActive) return;
      const sym = (instrument?.symbol || selectedSymbol || '').trim();
      if (!sym) return;

      const cached = dailyCacheRef.current.get(ownerKey);
      const now = Date.now();
      const lastTry = lastAttemptRef.current.get(ownerKey) ?? 0;

      if (cached && cached.length > 0) {
        setDailyState({ ownerKey, candles: cached });
        if (now - lastTry < DAILY_COOLDOWN_MS) return;
      }
      if (connectionState === 'DISCONNECTED' || now - lastTry < DAILY_COOLDOWN_MS) return;

      lastAttemptRef.current.set(ownerKey, now);
      trimMap(lastAttemptRef.current, MAX_CACHE);
      const seq = ++reqSeqRef.current;

      void backendClient
        .fetchCandles({
          ...(effectiveInstrumentId ? { instrumentId: effectiveInstrumentId } : {}),
          symbol: sym,
          timeframe: '1D',
          limit: 95,
          autoBackfill: true,
          staleWhileRevalidate: true,
          priority: 'low',
        })
        .then((res) => {
          if (seq !== reqSeqRef.current) return;
          const rows = Array.isArray(res?.candles) ? res.candles : [];
          if (rows.length > 0) {
            dailyCacheRef.current.set(ownerKey, rows);
            trimMap(dailyCacheRef.current, MAX_CACHE);
            setDailyState({ ownerKey, candles: rows });
          }
        })
        .catch(() => {
          // Allow clean retry on reconnect or next trigger instead of locking out for 5 minutes
          if (seq === reqSeqRef.current) {
            lastAttemptRef.current.delete(ownerKey);
          }
        });
    }, [
      needsDaily,
      isReplayActive,
      ownerKey,
      effectiveInstrumentId,
      instrument?.symbol,
      selectedSymbol,
      connectionState,
    ]);

    const effectiveDaily = dailyState.ownerKey === ownerKey ? dailyState.candles : [];
    const hint = useMemo(
      () => ({
        provider: instrument?.dataProvider,
        symbol: instrument?.symbol || selectedSymbol,
        instrumentId: effectiveInstrumentId,
      }),
      [instrument?.dataProvider, instrument?.symbol, selectedSymbol, effectiveInstrumentId],
    );

    const computedCpr = useMemo(
      () =>
        cprSettings.enabled
          ? computeCprPivots({
              dailyCandles: effectiveDaily,
              chartCandles: candles,
              settings: cprSettings,
              hint,
              isReplayActive,
            })
          : null,
      [cprSettings, effectiveDaily, candles, hint, isReplayActive],
    );

    const computedPrevHlc = useMemo(
      () =>
        prevHlcSettings.enabled
          ? computePrevHighLowLevels({
              dailyCandles: effectiveDaily,
              chartCandles: candles,
              settings: prevHlcSettings,
              livePrice,
              hint,
              isReplayActive,
            })
          : null,
      [prevHlcSettings, effectiveDaily, candles, livePrice, hint, isReplayActive],
    );

    const computedOrb = useMemo(
      () =>
        orbSettings.enabled
          ? computeOrbLevels({
              chartCandles: candles,
              settings: orbSettings,
              livePrice,
              hint,
              isReplayActive,
            })
          : null,
      [orbSettings, candles, livePrice, hint, isReplayActive],
    );

    const bundle = useMemo<Tier1ComputedBundle>(
      () => ({
        cpr: computedCpr,
        prevHlc: computedPrevHlc,
        orb: computedOrb,
      }),
      [computedCpr, computedPrevHlc, computedOrb],
    );

    const bundleRef = useRef<Tier1ComputedBundle>(bundle);
    bundleRef.current = bundle;

    // Fingerprint key level values so live WebSocket ticks that don't move CPR/Prev H-L/ORB
    // prices never trigger full CandlestickChartWorkspace parent re-renders.
    const lastReportedSigRef = useRef<string>('');
    useEffect(() => {
      if (!onLevelsComputed) return;
      const sig = JSON.stringify([
        bundle.cpr?.autoPrevHigh ?? null,
        bundle.cpr?.autoPrevLow ?? null,
        bundle.cpr?.autoPrevClose ?? null,
        bundle.prevHlc?.autoPdh ?? null,
        bundle.prevHlc?.autoPdl ?? null,
        bundle.prevHlc?.autoPdc ?? null,
        bundle.prevHlc?.autoPwh ?? null,
        bundle.prevHlc?.autoPwl ?? null,
        bundle.prevHlc?.autoPmh ?? null,
        bundle.prevHlc?.autoPml ?? null,
        bundle.orb?.autoOrh ?? null,
        bundle.orb?.autoOrl ?? null,
      ]);
      if (sig === lastReportedSigRef.current) return;
      lastReportedSigRef.current = sig;
      onLevelsComputed(bundle);
    }, [bundle, onLevelsComputed]);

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

      const priceToY = (p: number): number | null => {
        const y = controller.priceToCoordinate(p);
        return typeof y === 'number' && Number.isFinite(y) ? y : null;
      };
      const timeToX = (sec: number): number | null => {
        if (!Number.isFinite(sec) || sec <= 0) return null;
        const x = controller.timeToCoordinate(sec);
        return typeof x === 'number' && Number.isFinite(x) ? x : null;
      };

      const drawHorizontalLevel = (opts: {
        target: Tier1LevelTarget;
        price: number;
        lineCfg: FiftyTwoWeekLineConfig;
        x1: number;
        labelText: string;
        showLabel: boolean;
        labelPos: 'left' | 'right';
      }) => {
        const y = priceToY(opts.price);
        if (y === null || y < -20 || y > height + 20) return;

        const lw = Math.max(1, Math.min(4, Math.round(opts.lineCfg.lineWidth)));
        const snappedY = Math.round(y) + (lw % 2 === 1 ? 0.5 : 0);

        ctx.save();
        ctx.globalAlpha = Math.max(0.1, Math.min(1, opts.lineCfg.opacity));
        ctx.strokeStyle = opts.lineCfg.color;
        ctx.lineWidth = lw;
        ctx.setLineDash(getFiftyTwoWeekLineDash(opts.lineCfg.lineStyle, lw));
        ctx.beginPath();
        ctx.moveTo(opts.x1, snappedY);
        ctx.lineTo(width, snappedY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        let pillX = 0;
        let pillY = 0;
        let pillW = 0;
        let pillH = 0;

        if (opts.showLabel && opts.labelText) {
          ctx.save();
          ctx.font = "600 10.5px -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif";
          const tw = Math.ceil(ctx.measureText(opts.labelText).width);
          pillW = tw + 14;
          pillH = 18;
          const sidePlaced = opts.labelPos === 'left' ? placedLeftPillYs : placedRightPillYs;
          const minStep = pillH + 2;
          let centerY = y - pillH / 2 - 3;
          if (centerY < 10) centerY = y + pillH / 2 + 3;
          const hasCollision = (cy: number) => sidePlaced.some((u) => Math.abs(cy - u) < minStep);
          if (hasCollision(centerY)) {
            let bestY = centerY;
            let found = false;
            for (let step = 1; step <= 10; step += 1) {
              const candDown = centerY + step * minStep;
              if (candDown <= height - pillH / 2 - 2 && !hasCollision(candDown)) {
                bestY = candDown;
                found = true;
                break;
              }
              const candUp = centerY - step * minStep;
              if (candUp >= pillH / 2 + 2 && !hasCollision(candUp)) {
                bestY = candUp;
                found = true;
                break;
              }
            }
            if (found) centerY = bestY;
          }
          centerY = Math.max(pillH / 2 + 2, Math.min(height - pillH / 2 - 2, centerY));
          sidePlaced.push(centerY);

          pillY = Math.round(centerY - pillH / 2);
          pillX = opts.labelPos === 'left' ? Math.max(8, opts.x1 + 8) : Math.max(8, width - pillW - 10);

          drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
          ctx.fillStyle = pillBg;
          ctx.fill();
          ctx.strokeStyle = hexToRgba(opts.lineCfg.color, 0.65);
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.fillStyle = opts.lineCfg.color;
          ctx.fillRect(pillX + 1, pillY + 3, 2.5, pillH - 6);

          ctx.fillStyle = pillText;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(opts.labelText, pillX + 8, pillY + pillH / 2 + 0.5);
          ctx.restore();
        }

        hitRegionsRef.current.push({
          target: opts.target,
          y,
          x1: opts.x1,
          x2: width,
          pillX,
          pillY,
          pillW,
          pillH,
        });
      };

      // 1. CPR & Pivot Points
      if (isCprRender && cur.cpr) {
        const cpr = cur.cpr;
        const x1 = resolveSpanX1(cprSettings.extendMode, cpr.sessionStartSec, timeToX, width);

        // Optional shaded CPR cloud between TC & BC
        if (cprSettings.showCprCloud && cprSettings.cprCloudOpacity > 0) {
          const yTc = priceToY(cpr.tc);
          const yBc = priceToY(cpr.bc);
          if (yTc !== null && yBc !== null) {
            const topY = Math.max(0, Math.min(yTc, yBc));
            const botY = Math.min(height, Math.max(yTc, yBc));
            if (botY > topY) {
              ctx.fillStyle = hexToRgba(cprSettings.cprLine.color, cprSettings.cprCloudOpacity);
              ctx.fillRect(x1, topY, width - x1, botY - topY);
              hitRegionsRef.current.push({
                target: 'cpr',
                y: (topY + botY) / 2,
                x1,
                x2: width,
                pillX: 0,
                pillY: 0,
                pillW: 0,
                pillH: 0,
                boxRect: { x: x1, y: topY, w: Math.max(1, width - x1), h: botY - topY },
              });
            }
          }
        }

        for (const lvl of cpr.levels) {
          const cfg =
            lvl.group === 'cpr'
              ? cprSettings.cprLine
              : lvl.group === 'pivot'
                ? cprSettings.pivotLine
                : lvl.group === 'resistance'
                  ? cprSettings.resistanceLine
                  : lvl.group === 'support'
                    ? cprSettings.supportLine
                    : cprSettings.virginCprLine;
          if (!cfg.enabled) continue;
          const text = cprSettings.showPriceInLabel
            ? `${lvl.label} ${formatPriceCommas(lvl.price, effectivePrecision)}`
            : lvl.label;
          drawHorizontalLevel({
            target: 'cpr',
            price: lvl.price,
            lineCfg: cfg,
            x1,
            labelText: text,
            showLabel: cprSettings.showLabels,
            labelPos: cprSettings.labelPosition,
          });
        }
      }

      // 2. Previous Day / Week / Month High-Low-Close
      if (isPrevHlcRender && cur.prevHlc) {
        const phl = cur.prevHlc;
        const rows: Array<{ price: number | null; cfg: FiftyTwoWeekLineConfig; anchorSec: number }> = [
          { price: phl.pdh, cfg: prevHlcSettings.pdhLine, anchorSec: phl.daySessionStartSec },
          { price: phl.pdl, cfg: prevHlcSettings.pdlLine, anchorSec: phl.daySessionStartSec },
          { price: phl.pdc, cfg: prevHlcSettings.pdcLine, anchorSec: phl.daySessionStartSec },
          { price: phl.pwh, cfg: prevHlcSettings.pwhLine, anchorSec: phl.weekSessionStartSec },
          { price: phl.pwl, cfg: prevHlcSettings.pwlLine, anchorSec: phl.weekSessionStartSec },
          { price: phl.pmh, cfg: prevHlcSettings.pmhLine, anchorSec: phl.monthSessionStartSec },
          { price: phl.pml, cfg: prevHlcSettings.pmlLine, anchorSec: phl.monthSessionStartSec },
        ];
        for (const row of rows) {
          if (row.price === null || !row.cfg.enabled) continue;
          const x1 = resolveSpanX1(prevHlcSettings.extendMode, row.anchorSec, timeToX, width);
          const parts: string[] = [];
          if (row.cfg.labelText.trim()) parts.push(row.cfg.labelText.trim());
          if (prevHlcSettings.showPriceInLabel) parts.push(formatPriceCommas(row.price, effectivePrecision));
          if (prevHlcSettings.showDistancePct && phl.referencePrice > 0 && row.price > 0) {
            const pct = ((phl.referencePrice - row.price) / row.price) * 100;
            parts.push(`(${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`);
          }
          drawHorizontalLevel({
            target: 'prev_hlc',
            price: row.price,
            lineCfg: row.cfg,
            x1,
            labelText: parts.join(' '),
            showLabel: prevHlcSettings.showLabels,
            labelPos: prevHlcSettings.labelPosition,
          });
        }
      }

      // 3. Opening Range Breakout (ORB)
      if (isOrbRender && cur.orb) {
        const orb = cur.orb;
        const x1 = resolveSpanX1(orbSettings.extendMode, orb.rangeStartSec, timeToX, width);
        const yOrh = priceToY(orb.orh);
        const yOrl = priceToY(orb.orl);

        if (orbSettings.showOrbBox && orbSettings.orbBoxOpacity > 0 && yOrh !== null && yOrl !== null) {
          const topY = Math.max(0, Math.min(yOrh, yOrl));
          const botY = Math.min(height, Math.max(yOrh, yOrl));
          const startX = timeToX(orb.rangeStartSec);
          const endX = timeToX(orb.rangeEndSec) ?? timeToX(orb.lastOrbBarSec);
          const boxX = startX !== null ? Math.max(0, Math.round(startX)) : x1;
          const boxRight =
            endX !== null
              ? Math.min(width, Math.max(boxX + 18, Math.round(endX)))
              : Math.min(width, boxX + 24);
          if (botY > topY && boxRight > boxX) {
            ctx.fillStyle = hexToRgba(orbSettings.highLine.color, orbSettings.orbBoxOpacity);
            ctx.fillRect(boxX, topY, boxRight - boxX, botY - topY);
            ctx.strokeStyle = hexToRgba(orbSettings.highLine.color, 0.35);
            ctx.lineWidth = 1;
            ctx.strokeRect(boxX + 0.5, topY + 0.5, Math.max(1, boxRight - boxX - 1), Math.max(1, botY - topY - 1));
            hitRegionsRef.current.push({
              target: 'orb',
              y: (topY + botY) / 2,
              x1: boxX,
              x2: boxRight,
              pillX: 0,
              pillY: 0,
              pillW: 0,
              pillH: 0,
              boxRect: { x: boxX, y: topY, w: boxRight - boxX, h: botY - topY },
            });
          }
        }

        const orbLines: Array<{ price: number; cfg: FiftyTwoWeekLineConfig; label: string }> = [];
        if (orbSettings.highLine.enabled) {
          orbLines.push({ price: orb.orh, cfg: orbSettings.highLine, label: orbSettings.highLine.labelText || 'ORH' });
        }
        if (orbSettings.lowLine.enabled) {
          orbLines.push({ price: orb.orl, cfg: orbSettings.lowLine, label: orbSettings.lowLine.labelText || 'ORL' });
        }
        if (orbSettings.midLine.enabled) {
          orbLines.push({ price: orb.orm, cfg: orbSettings.midLine, label: orbSettings.midLine.labelText || 'ORM' });
        }
        if (orbSettings.showTargets && orbSettings.targetLine.enabled && orb.rangeSize > 0) {
          const baseT = orbSettings.targetLine.labelText || 'ORB';
          orbLines.push(
            { price: orb.targetUp1, cfg: orbSettings.targetLine, label: `${baseT} +${orbSettings.targetMultiplier1}R` },
            { price: orb.targetDown1, cfg: orbSettings.targetLine, label: `${baseT} -${orbSettings.targetMultiplier1}R` },
          );
          if (orbSettings.targetMultiplier2 > orbSettings.targetMultiplier1) {
            orbLines.push(
              { price: orb.targetUp2, cfg: orbSettings.targetLine, label: `${baseT} +${orbSettings.targetMultiplier2}R` },
              { price: orb.targetDown2, cfg: orbSettings.targetLine, label: `${baseT} -${orbSettings.targetMultiplier2}R` },
            );
          }
        }

        for (const item of orbLines) {
          const text = orbSettings.showPriceInLabel
            ? `${item.label} ${formatPriceCommas(item.price, effectivePrecision)}`
            : item.label;
          drawHorizontalLevel({
            target: 'orb',
            price: item.price,
            lineCfg: item.cfg,
            x1,
            labelText: text,
            showLabel: orbSettings.showLabels,
            labelPos: orbSettings.labelPosition,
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
      isCprRender,
      isPrevHlcRender,
      isOrbRender,
      cprSettings,
      prevHlcSettings,
      orbSettings,
      effectivePrecision,
    ]);

    useEffect(() => {
      drawOverlay();
    }, [drawOverlay, bundle, svgTick, viewportSyncTick]);

    useImperativeHandle(
      ref,
      () => ({
        requestDraw: drawOverlay,
        hitTestPoint: (plotX: number, plotY: number, includeBoxes = true): Tier1LevelTarget | null => {
          if (!anyRenderActive) return null;
          // Pass 1 (highest priority): Pills and horizontal level lines (reverse draw order)
          // so lines passing inside an ORB box or CPR cloud never lose double-clicks to a background fill.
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
          // Pass 2 (fallback): Shaded background boxes (ORB box / CPR cloud)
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
        getComputedLevels: () => bundleRef.current,
      }),
      [drawOverlay, anyRenderActive],
    );

    if (!anyEnabled) return null;

    const legendNodes = (
      <>
        {cprSettings.enabled && (
          <div
            className={`chart-indicator-status-row${cprSettings.hidden ? ' hidden' : ''}`}
            data-testid="cpr-pivots-legend-row"
            title="Double-click for CPR & Pivots Settings"
            style={{ pointerEvents: 'auto' }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('button')) return;
              e.stopPropagation();
              onOpenSettings?.('cpr');
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: cprSettings.pivotLine.color,
                flexShrink: 0,
                opacity: cprSettings.hidden || !isCprTfVisible ? 0.4 : 1,
              }}
            />
            <span style={{ color: cprSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: 600 }}>
              CPR &amp; Pivots ({cprSettings.pivotMethod === 'camarilla' ? 'Cam' : cprSettings.pivotMethod === 'fibonacci' ? 'Fib' : cprSettings.pivotMethod === 'cpr_only' ? 'CPR' : 'Std'})
            </span>
            {!cprSettings.hidden && !isCprTfVisible && (
              <span data-testid="cpr-tf-hidden-badge" style={{ fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                (Hidden on {activeTimeframe})
              </span>
            )}
            {!cprSettings.hidden && isCprTfVisible && bundle.cpr && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                <span style={{ color: cprSettings.pivotLine.color, fontWeight: 600 }}>
                  PP {formatPriceCommas(bundle.cpr.pivot, effectivePrecision)}
                </span>
                {bundle.cpr.isNarrowCpr && (
                  <span style={{ fontSize: 10, padding: '0 4px', borderRadius: 3, background: 'rgba(59, 130, 246, 0.16)', color: '#60A5FA', fontWeight: 600 }}>
                    Narrow
                  </span>
                )}
              </span>
            )}
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="cpr-legend-toggle-hide"
                title={cprSettings.hidden ? 'Show CPR & Pivots' : 'Hide CPR & Pivots'}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateCpr?.({ hidden: !cprSettings.hidden });
                }}
              >
                {cprSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="cpr-legend-settings-btn"
                title="CPR & Pivots Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings?.('cpr');
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="cpr-legend-remove-btn"
                title="Remove CPR & Pivots"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCprOff?.();
                }}
              >
                <SolidTrashIcon size={12} />
              </button>
            </div>
          </div>
        )}

        {prevHlcSettings.enabled && (
          <div
            className={`chart-indicator-status-row${prevHlcSettings.hidden ? ' hidden' : ''}`}
            data-testid="prev-hlc-legend-row"
            title="Double-click for Previous Day/Week/Month H/L Settings"
            style={{ pointerEvents: 'auto' }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('button')) return;
              e.stopPropagation();
              onOpenSettings?.('prev_hlc');
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: `linear-gradient(135deg, ${prevHlcSettings.pdhLine.color} 50%, ${prevHlcSettings.pdlLine.color} 50%)`,
                flexShrink: 0,
                opacity: prevHlcSettings.hidden || !isPrevHlcTfVisible ? 0.4 : 1,
              }}
            />
            <span style={{ color: prevHlcSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: 600 }}>
              Prev Day/Week/Month H/L
            </span>
            {!prevHlcSettings.hidden && !isPrevHlcTfVisible && (
              <span data-testid="prev-hlc-tf-hidden-badge" style={{ fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                (Hidden on {activeTimeframe})
              </span>
            )}
            {!prevHlcSettings.hidden && isPrevHlcTfVisible && bundle.prevHlc && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                {bundle.prevHlc.pdh !== null && (
                  <span style={{ color: prevHlcSettings.pdhLine.color, fontWeight: 600 }}>
                    PDH {formatPriceCommas(bundle.prevHlc.pdh, effectivePrecision)}
                  </span>
                )}
                {bundle.prevHlc.pdl !== null && (
                  <span style={{ color: prevHlcSettings.pdlLine.color, fontWeight: 600 }}>
                    PDL {formatPriceCommas(bundle.prevHlc.pdl, effectivePrecision)}
                  </span>
                )}
              </span>
            )}
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="prev-hlc-legend-toggle-hide"
                title={prevHlcSettings.hidden ? 'Show Prev H/L' : 'Hide Prev H/L'}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdatePrevHlc?.({ hidden: !prevHlcSettings.hidden });
                }}
              >
                {prevHlcSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="prev-hlc-legend-settings-btn"
                title="Prev H/L Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings?.('prev_hlc');
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="prev-hlc-legend-remove-btn"
                title="Remove Prev H/L"
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePrevHlcOff?.();
                }}
              >
                <SolidTrashIcon size={12} />
              </button>
            </div>
          </div>
        )}

        {orbSettings.enabled && (
          <div
            className={`chart-indicator-status-row${orbSettings.hidden ? ' hidden' : ''}`}
            data-testid="orb-legend-row"
            title="Double-click for Opening Range Breakout Settings"
            style={{ pointerEvents: 'auto' }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest('button')) return;
              e.stopPropagation();
              onOpenSettings?.('orb');
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: orbSettings.highLine.color,
                flexShrink: 0,
                opacity: orbSettings.hidden || !isOrbTfVisible ? 0.4 : 1,
              }}
            />
            <span style={{ color: orbSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: 600 }}>
              ORB ({orbSettings.durationMinutes}m)
            </span>
            {!orbSettings.hidden && !isOrbTfVisible && (
              <span data-testid="orb-tf-hidden-badge" style={{ fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}>
                (Hidden on {activeTimeframe})
              </span>
            )}
            {!orbSettings.hidden && isOrbTfVisible && bundle.orb && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                <span style={{ color: orbSettings.highLine.color, fontWeight: 600 }}>
                  H {formatPriceCommas(bundle.orb.orh, effectivePrecision)}
                </span>
                <span style={{ color: orbSettings.lowLine.color, fontWeight: 600 }}>
                  L {formatPriceCommas(bundle.orb.orl, effectivePrecision)}
                </span>
              </span>
            )}
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="orb-legend-toggle-hide"
                title={orbSettings.hidden ? 'Show ORB' : 'Hide ORB'}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateOrb?.({ hidden: !orbSettings.hidden });
                }}
              >
                {orbSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="orb-legend-settings-btn"
                title="ORB Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings?.('orb');
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="orb-legend-remove-btn"
                title="Remove ORB"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleOrbOff?.();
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
          data-testid="tier1-levels-canvas-overlay"
          style={{
            position: 'absolute',
            left: `${plotBounds.left}px`,
            top: `${plotBounds.top}px`,
            width: `${Math.max(0, plotBounds.width)}px`,
            height: `${Math.max(0, plotBounds.height)}px`,
            pointerEvents: 'none',
            zIndex: 9,
          }}
        />
        {hudPortalContainer ? createPortal(legendNodes, hudPortalContainer) : null}
      </>
    );
  },
);
