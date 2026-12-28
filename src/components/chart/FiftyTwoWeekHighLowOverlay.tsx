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
  computeFiftyTwoWeekHighLow,
  formatShortLevelDate,
  getFiftyTwoWeekLineDash,
  hexToRgba,
  isFiftyTwoWeekVisibleOnTimeframe,
  type CandlestickChartController,
  type FiftyTwoWeekComputedLevels,
} from '../../chart-engine';
import { backendClient } from '../../services/backend-client';
import type {
  AppThemeId,
  CanonicalCandle,
  FiftyTwoWeekHighLowSettings,
  FiftyTwoWeekLineConfig,
  Instrument,
  Timeframe,
} from '../../types/market';
import { useControllerViewportSync } from './workspace/useControllerViewportSync';

export type FiftyTwoWeekHitTarget = 'high' | 'low' | 'mid';

export interface FiftyTwoWeekHighLowHandle {
  requestDraw: () => void;
  hitTestPoint: (plotX: number, plotY: number) => FiftyTwoWeekHitTarget | null;
  getComputedLevels: () => FiftyTwoWeekComputedLevels | null;
}

export interface FiftyTwoWeekHighLowOverlayProps {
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
  settings: FiftyTwoWeekHighLowSettings;
  appTheme: AppThemeId;
  svgTick?: number;
  onUpdateSettings?: (partial: Partial<FiftyTwoWeekHighLowSettings>) => void;
  onToggleOff?: () => void;
  onOpenSettings?: () => void;
  onLevelsComputed?: (levels: FiftyTwoWeekComputedLevels | null) => void;
  hudPortalContainer?: HTMLDivElement | null;
}

interface RenderedLevelHitRegion {
  kind: FiftyTwoWeekHitTarget;
  y: number;
  x1: number;
  x2: number;
  pillX: number;
  pillY: number;
  pillW: number;
  pillH: number;
}

const DAILY_FETCH_COOLDOWN_MS = 5 * 60_000;
const MAX_DAILY_CACHE_ENTRIES = 40;
const LINE_HIT_TOLERANCE_PX = 8;

function trimOldestEntries<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const firstKey = map.keys().next().value;
    if (firstKey === undefined) break;
    map.delete(firstKey);
  }
}

function formatPriceWithCommas(price: number, precision: number): string {
  if (!Number.isFinite(price)) return '—';
  const safePrec = Math.max(0, Math.min(8, Math.round(precision)));
  try {
    return price.toLocaleString('en-US', {
      minimumFractionDigits: safePrec,
      maximumFractionDigits: safePrec,
    });
  } catch {
    return price.toFixed(safePrec);
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  if (typeof ctx.quadraticCurveTo === 'function') {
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
  } else {
    ctx.rect(x, y, w, h);
  }
}

export const FiftyTwoWeekHighLowOverlay = forwardRef<
  FiftyTwoWeekHighLowHandle,
  FiftyTwoWeekHighLowOverlayProps
>(function FiftyTwoWeekHighLowOverlay(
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
    settings,
    appTheme,
    svgTick = 0,
    onUpdateSettings,
    onToggleOff,
    onOpenSettings,
    onLevelsComputed,
    hudPortalContainer,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hitRegionsRef = useRef<RenderedLevelHitRegion[]>([]);
  const dailyCacheRef = useRef<Map<string, CanonicalCandle[]>>(new Map());
  const lastAttemptRef = useRef<Map<string, number>>(new Map());
  const reqSeqRef = useRef(0);

  const effectiveInstrumentId = instrument?.id || '';
  const ownerKey = `${(effectiveInstrumentId || selectedSymbol).trim().toUpperCase()}::w${settings.lookbackWeeks}::v${providerConfigVersion}`;

  const [dailyState, setDailyState] = useState<{
    ownerKey: string;
    candles: CanonicalCandle[];
    loading: boolean;
  }>({ ownerKey: '', candles: [], loading: false });

  const isTfVisible = useMemo(
    () => isFiftyTwoWeekVisibleOnTimeframe(settings.visibility, activeTimeframe),
    [settings.visibility, activeTimeframe],
  );

  const isRenderActive = Boolean(settings.enabled && !settings.hidden && isTfVisible);
  const viewportSyncTick = useControllerViewportSync(controllerRef, isRenderActive, ownerKey);

  // Hydrate 1D historical candles so 52W High/Low is exact on intraday timeframes (1m, 5m, 15m, 1h, 4h)
  useEffect(() => {
    if (!settings.enabled || isReplayActive) return;
    const sym = (instrument?.symbol || selectedSymbol || '').trim();
    if (!sym) return;

    const cached = dailyCacheRef.current.get(ownerKey);
    const now = Date.now();
    const lastTry = lastAttemptRef.current.get(ownerKey) ?? 0;

    if (cached && cached.length > 0) {
      setDailyState({ ownerKey, candles: cached, loading: false });
      if (now - lastTry < DAILY_FETCH_COOLDOWN_MS) return;
    }

    if (connectionState === 'DISCONNECTED') return;
    if (now - lastTry < DAILY_FETCH_COOLDOWN_MS) return;

    lastAttemptRef.current.set(ownerKey, now);
    trimOldestEntries(lastAttemptRef.current, MAX_DAILY_CACHE_ENTRIES);

    const seq = ++reqSeqRef.current;
    const requiredLimit = Math.min(2000, Math.max(400, settings.lookbackWeeks * 7 + 20));
    setDailyState((prev) => ({
      ownerKey,
      candles: prev.ownerKey === ownerKey ? prev.candles : [],
      loading: true,
    }));

    void backendClient
      .fetchCandles({
        ...(effectiveInstrumentId ? { instrumentId: effectiveInstrumentId } : {}),
        symbol: sym,
        timeframe: '1D',
        limit: requiredLimit,
        autoBackfill: true,
        staleWhileRevalidate: true,
        priority: 'low',
      })
      .then((res) => {
        if (seq !== reqSeqRef.current) return;
        const rows = Array.isArray(res?.candles) ? res.candles : [];
        if (rows.length > 0) {
          dailyCacheRef.current.set(ownerKey, rows);
          trimOldestEntries(dailyCacheRef.current, MAX_DAILY_CACHE_ENTRIES);
          setDailyState({ ownerKey, candles: rows, loading: false });
        } else {
          setDailyState((prev) =>
            prev.ownerKey === ownerKey ? { ...prev, loading: false } : { ownerKey, candles: [], loading: false },
          );
        }
      })
      .catch(() => {
        if (seq !== reqSeqRef.current) return;
        setDailyState((prev) =>
          prev.ownerKey === ownerKey ? { ...prev, loading: false } : { ownerKey, candles: [], loading: false },
        );
      });
  }, [
    settings.enabled,
    settings.lookbackWeeks,
    isReplayActive,
    ownerKey,
    effectiveInstrumentId,
    instrument?.symbol,
    selectedSymbol,
    connectionState,
  ]);

  const effectiveDailyCandles = dailyState.ownerKey === ownerKey ? dailyState.candles : [];

  const computedLevels = useMemo(
    () =>
      settings.enabled
        ? computeFiftyTwoWeekHighLow({
            dailyCandles: effectiveDailyCandles,
            chartCandles: candles,
            settings,
            livePrice,
            isReplayActive,
          })
        : null,
    [settings, effectiveDailyCandles, candles, livePrice, isReplayActive],
  );

  const computedLevelsRef = useRef<FiftyTwoWeekComputedLevels | null>(computedLevels);
  computedLevelsRef.current = computedLevels;

  useEffect(() => {
    onLevelsComputed?.(computedLevels);
  }, [computedLevels, onLevelsComputed]);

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
    const levels = computedLevelsRef.current;
    if (!isRenderActive || !controller || !levels || width <= 4 || height <= 4) {
      ctx.restore();
      return;
    }

    const isLight = appTheme === 'light';
    const priceToY = (price: number): number | null => {
      const y = controller.priceToCoordinate(price);
      return typeof y === 'number' && Number.isFinite(y) ? y : null;
    };
    const timeToX = (timeSec: number): number | null => {
      if (!Number.isFinite(timeSec) || timeSec <= 0) return null;
      const x = controller.timeToCoordinate(timeSec);
      return typeof x === 'number' && Number.isFinite(x) ? x : null;
    };

    const yHigh = priceToY(levels.highPrice);
    const yLow = priceToY(levels.lowPrice);
    const yMid = priceToY(levels.midPrice);

    // Optional shaded zone between 52W High & 52W Low
    if (
      settings.showShadedZone &&
      settings.shadedZoneOpacity > 0 &&
      yHigh !== null &&
      yLow !== null
    ) {
      const topY = Math.max(0, Math.min(yHigh, yLow));
      const botY = Math.min(height, Math.max(yHigh, yLow));
      if (botY > topY) {
        ctx.fillStyle = hexToRgba(settings.highLine.color, settings.shadedZoneOpacity);
        ctx.fillRect(0, topY, width, botY - topY);
      }
    }

    interface LevelSpec {
      kind: FiftyTwoWeekHitTarget;
      line: FiftyTwoWeekLineConfig;
      price: number;
      timeSec: number;
      y: number | null;
      distPct: number | null;
      showDate: boolean;
    }

    const specs: LevelSpec[] = [
      {
        kind: 'high',
        line: settings.highLine,
        price: levels.highPrice,
        timeSec: levels.highTimeSec,
        y: yHigh,
        distPct: levels.highDistancePct,
        showDate: settings.showDateInLabel,
      },
      {
        kind: 'low',
        line: settings.lowLine,
        price: levels.lowPrice,
        timeSec: levels.lowTimeSec,
        y: yLow,
        distPct: levels.lowDistancePct,
        showDate: settings.showDateInLabel,
      },
      {
        kind: 'mid',
        line: settings.midLine,
        price: levels.midPrice,
        timeSec: Math.max(levels.highTimeSec, levels.lowTimeSec),
        y: yMid,
        distPct: null,
        showDate: false,
      },
    ];

    const placedPillYCenters: number[] = [];

    for (const spec of specs) {
      if (!spec.line.enabled || spec.y === null) continue;
      if (spec.y < -20 || spec.y > height + 20) continue;

      const lineWidth = Math.max(1, Math.min(4, Math.round(spec.line.lineWidth)));
      const snappedY = Math.round(spec.y) + (lineWidth % 2 === 1 ? 0.5 : 0);

      let x1 = 0;
      let originVisibleX: number | null = null;
      if (settings.extendMode === 'from_level') {
        const anchorX = timeToX(spec.timeSec);
        if (anchorX !== null) {
          if (anchorX >= 0 && anchorX <= width - 12) {
            x1 = Math.round(anchorX);
            originVisibleX = x1;
          } else if (anchorX > width - 12) {
            x1 = Math.max(0, width - 80);
          } else {
            x1 = 0;
          }
        }
      } else if (settings.extendMode === 'right_half') {
        x1 = Math.round(width * 0.55);
      }
      const x2 = width;

      // Draw crisp horizontal line
      ctx.save();
      ctx.globalAlpha = Math.max(0.1, Math.min(1, spec.line.opacity));
      ctx.strokeStyle = spec.line.color;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(getFiftyTwoWeekLineDash(spec.line.lineStyle, lineWidth));
      ctx.beginPath();
      ctx.moveTo(x1, snappedY);
      ctx.lineTo(x2, snappedY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Draw origin anchor dot when in 'from_level' mode and origin bar is visible
      if (originVisibleX !== null && spec.kind !== 'mid') {
        ctx.fillStyle = spec.line.color;
        ctx.beginPath();
        ctx.arc(originVisibleX, snappedY, Math.max(3, lineWidth + 1.5), 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = isLight ? '#FFFFFF' : '#0E1320';
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }
      ctx.restore();

      // Build label pill
      let pillX = 0;
      let pillY = 0;
      let pillW = 0;
      let pillH = 0;

      if (settings.showLabels) {
        const parts: string[] = [];
        const baseLabel = (spec.line.labelText || '').trim();
        if (baseLabel) parts.push(baseLabel);
        if (settings.showPriceInLabel) {
          parts.push(formatPriceWithCommas(spec.price, effectivePrecision));
        }
        if (settings.showDistancePct && spec.distPct !== null && Number.isFinite(spec.distPct)) {
          const sign = spec.distPct >= 0 ? '+' : '';
          parts.push(`(${sign}${spec.distPct.toFixed(1)}%)`);
        }
        if (spec.showDate && spec.timeSec > 0) {
          const dateLabel = formatShortLevelDate(spec.timeSec);
          if (dateLabel) parts.push(`· ${dateLabel}`);
        }

        const textStr = parts.join(' ');
        if (textStr) {
          ctx.save();
          ctx.font = "600 10.5px -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif";
          const measured = ctx.measureText(textStr);
          const textW = Math.ceil(measured.width);
          pillW = textW + 14;
          pillH = 19;

          let desiredCenterY = spec.y - pillH / 2 - 4;
          if (desiredCenterY < 10) {
            desiredCenterY = spec.y + pillH / 2 + 4;
          }
          // Avoid overlapping adjacent pills when High/Low are tight on screen
          for (const usedY of placedPillYCenters) {
            if (Math.abs(desiredCenterY - usedY) < pillH + 2) {
              desiredCenterY = spec.kind === 'low' ? usedY + pillH + 3 : usedY - pillH - 3;
            }
          }
          desiredCenterY = Math.max(pillH / 2 + 2, Math.min(height - pillH / 2 - 2, desiredCenterY));
          placedPillYCenters.push(desiredCenterY);

          pillY = Math.round(desiredCenterY - pillH / 2);
          if (settings.labelPosition === 'left') {
            pillX = Math.max(8, x1 + 8);
          } else {
            pillX = Math.max(8, width - pillW - 10);
          }

          const pillBg = isLight
            ? 'rgba(255, 255, 255, 0.94)'
            : appTheme === 'nebula'
              ? 'rgba(11, 16, 36, 0.92)'
              : 'rgba(17, 21, 30, 0.92)';

          drawRoundedRectPath(ctx, pillX, pillY, pillW, pillH, 4);
          ctx.fillStyle = pillBg;
          ctx.fill();
          ctx.strokeStyle = hexToRgba(spec.line.color, 0.65);
          ctx.lineWidth = 1;
          ctx.stroke();

          // Left accent bar inside pill
          ctx.fillStyle = spec.line.color;
          ctx.fillRect(pillX + 1, pillY + 3, 2.5, pillH - 6);

          ctx.fillStyle = isLight ? '#0F172A' : '#E2E8F0';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(textStr, pillX + 8, pillY + pillH / 2 + 0.5);
          ctx.restore();
        }
      }

      hitRegionsRef.current.push({
        kind: spec.kind,
        y: spec.y,
        x1,
        x2,
        pillX,
        pillY,
        pillW,
        pillH,
      });
    }

    ctx.restore();
  }, [
    plotBounds.width,
    plotBounds.height,
    controllerRef,
    isRenderActive,
    appTheme,
    settings,
    effectivePrecision,
  ]);

  useEffect(() => {
    drawOverlay();
  }, [drawOverlay, computedLevels, svgTick, viewportSyncTick]);

  useImperativeHandle(
    ref,
    () => ({
      requestDraw: drawOverlay,
      hitTestPoint: (plotX: number, plotY: number): FiftyTwoWeekHitTarget | null => {
        if (!isRenderActive) return null;
        for (const r of hitRegionsRef.current) {
          // Check label pill bounds first
          if (
            r.pillW > 0 &&
            plotX >= r.pillX - 4 &&
            plotX <= r.pillX + r.pillW + 4 &&
            plotY >= r.pillY - 4 &&
            plotY <= r.pillY + r.pillH + 4
          ) {
            return r.kind;
          }
          // Check horizontal line segment with generous ±8px touch/double-click band
          if (
            plotX >= r.x1 - 4 &&
            plotX <= r.x2 + 4 &&
            Math.abs(plotY - r.y) <= LINE_HIT_TOLERANCE_PX
          ) {
            return r.kind;
          }
        }
        return null;
      },
      getComputedLevels: () => computedLevelsRef.current,
    }),
    [drawOverlay, isRenderActive],
  );

  if (!settings.enabled) return null;

  const isHidden = Boolean(settings.hidden);
  const legendNode = (
    <div
      className={`chart-indicator-status-row${isHidden ? ' hidden' : ''}`}
      data-testid="fifty-two-week-legend-row"
      title="Double-click for 52W High/Low Settings"
      style={{ pointerEvents: 'auto' }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest('button')) return;
        e.stopPropagation();
        onOpenSettings?.();
      }}
    >
      <span
        style={{
          width: 7,
          height: 7,
          borderRadius: '50%',
          background: `linear-gradient(135deg, ${settings.highLine.color} 50%, ${settings.lowLine.color} 50%)`,
          flexShrink: 0,
          opacity: isHidden || !isTfVisible ? 0.4 : 1,
        }}
      />
      <span
        style={{
          color: isHidden ? 'var(--text-muted)' : 'var(--text-primary)',
          fontWeight: 600,
        }}
      >
        {settings.lookbackWeeks}W High/Low
      </span>
      {settings.coordinateMode === 'custom' && (
        <span
          style={{
            fontSize: 10,
            fontWeight: 600,
            padding: '0 4px',
            borderRadius: 3,
            background: 'rgba(245, 158, 11, 0.16)',
            color: '#F59E0B',
          }}
        >
          Custom
        </span>
      )}
      {!isHidden && !isTfVisible && (
        <span
          data-testid="fifty-two-week-tf-hidden-badge"
          style={{ fontSize: 10.5, fontWeight: 500, color: '#F59E0B' }}
        >
          (Hidden on {activeTimeframe})
        </span>
      )}
      {!isHidden && isTfVisible && computedLevels && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
          {settings.highLine.enabled && (
            <span style={{ color: settings.highLine.color, fontWeight: 600 }}>
              H {formatPriceWithCommas(computedLevels.highPrice, effectivePrecision)}
            </span>
          )}
          {settings.lowLine.enabled && (
            <span style={{ color: settings.lowLine.color, fontWeight: 600 }}>
              L {formatPriceWithCommas(computedLevels.lowPrice, effectivePrecision)}
            </span>
          )}
        </span>
      )}
      <div className="indicator-status-actions">
        <button
          type="button"
          className="ind-action-btn"
          data-testid="fifty-two-week-legend-toggle-hide"
          title={isHidden ? 'Show 52W High/Low' : 'Hide 52W High/Low'}
          onClick={(e) => {
            e.stopPropagation();
            onUpdateSettings?.({ hidden: !isHidden });
          }}
        >
          {isHidden ? <EyeOff size={12} /> : <Eye size={12} />}
        </button>
        <button
          type="button"
          className="ind-action-btn"
          data-testid="fifty-two-week-legend-settings-btn"
          title="52W High/Low Settings"
          onClick={(e) => {
            e.stopPropagation();
            onOpenSettings?.();
          }}
        >
          <Settings size={12} />
        </button>
        <button
          type="button"
          className="ind-action-btn danger"
          data-testid="fifty-two-week-legend-remove-btn"
          title="Remove 52W High/Low"
          onClick={(e) => {
            e.stopPropagation();
            onToggleOff?.();
          }}
        >
          <SolidTrashIcon size={12} />
        </button>
      </div>
    </div>
  );

  return (
    <>
      <canvas
        ref={canvasRef}
        data-testid="fifty-two-week-canvas-overlay"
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
      {hudPortalContainer ? createPortal(legendNode, hudPortalContainer) : null}
    </>
  );
});
