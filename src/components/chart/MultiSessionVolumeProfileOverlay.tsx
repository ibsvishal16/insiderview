import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import {
  computeVolumeProfile,
  type VolumeProfileResult,
} from '../../chart-engine/volume-profile';
import type {
  AppThemeId,
  CanonicalCandle,
  Instrument,
  VolumeProfileSettings,
} from '../../types/market';
import { useAppStore } from '../../store/useAppStore';

export interface MultiSessionVolumeProfileHandle {
  requestDraw: () => void;
}

export interface MultiSessionVolumeProfileOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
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
  const clean = tf.trim().toLowerCase();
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
  if (clean.endsWith('mo') || clean.endsWith('m')) {
    return 43200;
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

function getSessionKey(timestampMs: number): string {
  const d = new Date(timestampMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function getPeriodicKey(timestampMs: number, period: '1D' | '1W' | '1M' | '4h' | '1h' = '1W'): string {
  const d = new Date(timestampMs);
  if (period === '1h') {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}T${String(d.getUTCHours()).padStart(2, '0')}`;
  }
  if (period === '4h') {
    const block4h = Math.floor(d.getUTCHours() / 4) * 4;
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}T${String(block4h).padStart(2, '0')}`;
  }
  if (period === '1D') {
    return getSessionKey(timestampMs);
  }
  if (period === '1M') {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  // 1W (Week): group by Monday-based ISO week
  const day = d.getUTCDay() || 7;
  const monday = new Date(d);
  monday.setUTCDate(d.getUTCDate() - day + 1);
  return `${monday.getUTCFullYear()}-W${String(monday.getUTCMonth() + 1).padStart(2, '0')}-${String(monday.getUTCDate()).padStart(2, '0')}`;
}

export const MultiSessionVolumeProfileOverlay = forwardRef<
  MultiSessionVolumeProfileHandle,
  MultiSessionVolumeProfileOverlayProps
>(function MultiSessionVolumeProfileOverlay(
  {
    controllerRef,
    plotBounds,
    candles,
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
  const [frameTick, setFrameTick] = useState(0);
  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const cachedGroupProfilesRef = useRef<Map<string, VolumeProfileResult>>(new Map());

  const isEnabled = settings.enabled;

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

    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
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

    // 1. Group candles into sessions or periods
    const groupsMap = new Map<string, CanonicalCandle[]>();
    for (const c of candles) {
      const key =
        mode === 'session'
          ? getSessionKey(c.openTimeMs)
          : getPeriodicKey(c.openTimeMs, settings.period ?? '1W');
      let arr = groupsMap.get(key);
      if (!arr) {
        arr = [];
        groupsMap.set(key, arr);
      }
      arr.push(c);
    }

    const groups: CandleSessionGroup[] = Array.from(groupsMap.entries()).map(([id, grpCandles]) => ({
      id,
      candles: grpCandles,
    }));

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
      const groupKey = `${group.id}:${candleCount}:${lastGroupCandle?.close}:${settings.rowSize}:${settings.valueAreaPercent}:${instrument?.symbol ?? ''}:${instrument?.pipSize ?? ''}`;

      let res = cachedGroupProfilesRef.current.get(groupKey) ?? null;
      if (!res) {
        res = computeVolumeProfile(group.candles, {
          provider: instrument?.dataProvider,
          productType: instrument?.productType,
          pipSize: instrument?.pipSize,
          pricePrecision: instrument?.pricePrecision,
          rowsCount: settings.rowSize,
          valueAreaPercent: settings.valueAreaPercent,
        });
        if (res) {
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

        for (const row of res.rows) {
          const yCenter = controller.priceToCoordinate(row.price);
          if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -10 || yCenter > h + 10) {
            continue;
          }

          const yTop = controller.priceToCoordinate(row.price + halfStep) ?? yCenter - 2;
          const yBot = controller.priceToCoordinate(row.price - halfStep) ?? yCenter + 2;
          const barTop = Math.min(yTop, yBot);
          const barH = Math.max(1, Math.abs(yBot - yTop) - 0.5);

          const barW = Math.max(1, (row.totalVolume / res.maxRowVolume) * maxBarW);
          const buyFrac = row.totalVolume > 0 ? row.buyVolume / row.totalVolume : 0.5;
          const buyW = barW * buyFrac;
          const sellW = barW - buyW;

          const alpha = row.inValueArea
            ? (settings.valueAreaOpacity ?? 0.65)
            : (settings.outsideValueAreaOpacity ?? 0.22);

          const upCol = row.inValueArea
            ? (settings.vaUpColor || settings.upVolumeColor || '#00BCD4')
            : (settings.upVolumeColor || '#00BCD4');
          const downCol = row.inValueArea
            ? (settings.vaDownColor || settings.downVolumeColor || '#E91E63')
            : (settings.downVolumeColor || '#E91E63');

          ctx.globalAlpha = alpha;
          if (typeof ctx.fillRect === 'function') {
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
        ctx.globalAlpha = 1.0;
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
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(startX, yVah);
          ctx.lineTo(startX + boxW, yVah);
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
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(startX, yVal);
          ctx.lineTo(startX + boxW, yVal);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    onBoundsCalculated?.(computedBoxes);
  }, [
    candles,
    controllerRef,
    instrument,
    isEnabled,
    mode,
    onBoundsCalculated,
    plotBounds.height,
    plotBounds.width,
    settings,
    timeframe,
  ]);

  useImperativeHandle(
    ref,
    () => ({
      requestDraw: () => {
        drawOverlay();
      },
    }),
    [drawOverlay],
  );

  useEffect(() => {
    drawOverlay();
  }, [drawOverlay, svgTick, frameTick]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller || !isEnabled) return;
    let rafId = 0;
    const unsub = controller.subscribeVisibleRangeChange(() => {
      if (rafId !== 0) return;
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          setFrameTick((t) => (t + 1) % 1000000);
        });
      } else {
        setFrameTick((t) => (t + 1) % 1000000);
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
        openFRVPSettingsModal(mode === 'session' ? 'svp' : 'pvp');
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
