import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import {
  computeVolumeProfile,
  formatVolumeProfileVolume,
  type VolumeProfileResult,
} from '../../chart-engine/volume-profile';
import type {
  AppThemeId,
  CanonicalCandle,
  Instrument,
  VolumeProfileSettings,
} from '../../types/market';
import { Settings, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';

export interface VolumeProfileCanvasHandle {
  requestDraw: () => void;
}

export interface VolumeProfileCanvasOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
  instrument: Instrument | null;
  settings: VolumeProfileSettings;
  appTheme: AppThemeId;
  svgTick?: number;
  onUpdateSettings?: (partial: Partial<VolumeProfileSettings>) => void;
  onToggleOff?: () => void;
}

export const VolumeProfileCanvasOverlay = forwardRef<
  VolumeProfileCanvasHandle,
  VolumeProfileCanvasOverlayProps
>(function VolumeProfileCanvasOverlay(
  {
    controllerRef,
    plotBounds,
    candles,
    instrument,
    settings,
    appTheme,
    svgTick,
    onUpdateSettings: _onUpdateSettings,
    onToggleOff,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [profileResult, setProfileResult] = useState<VolumeProfileResult | null>(null);
  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const selectedVolumeProfileId = useAppStore((s) => s.selectedVolumeProfileId);
  const setSelectedVolumeProfileId = useAppStore((s) => s.setSelectedVolumeProfileId);
  const setSelectedIndicatorId = useAppStore((s) => s.setSelectedIndicatorId);
  const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);

  const isEnabled = settings.enabled;

  const lastProfileKeyRef = useRef<string>('');
  const cachedProfileRef = useRef<VolumeProfileResult | null>(null);

  const drawProfile = useCallback(() => {
    const canvas = canvasRef.current;
    const controller = controllerRef.current;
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

    if (!candles || candles.length === 0) {
      setProfileResult(null);
      cachedProfileRef.current = null;
      lastProfileKeyRef.current = '';
      return;
    }

    // Determine visible subset of candles
    const vis = controller.getSourceCandleVisibleRange();
    const visFrom = vis && Number.isFinite(vis.from) ? Math.floor(vis.from) : -1;
    const visTo = vis && Number.isFinite(vis.to) ? Math.ceil(vis.to) : -1;
    const candleCount = candles.length;
    const lastCandleTime = candleCount > 0 ? candles[candleCount - 1].openTimeMs : 0;
    const lastCandleClose = candleCount > 0 ? candles[candleCount - 1].close : 0;
    const profileKey = `${visFrom}:${visTo}:${candleCount}:${lastCandleTime}:${lastCandleClose}:${settings.rowSize}:${settings.valueAreaPercent}:${instrument?.symbol ?? ''}:${instrument?.pipSize ?? ''}`;

    let res: VolumeProfileResult | null = cachedProfileRef.current;

    if (profileKey !== lastProfileKeyRef.current || !res) {
      let sampleCandles = candles;
      if (vis && Number.isFinite(vis.from) && Number.isFinite(vis.to)) {
        const fromIdx = Math.max(0, Math.floor(vis.from) - 2);
        const toIdx = Math.min(candles.length - 1, Math.ceil(vis.to) + 2);
        if (toIdx >= fromIdx) {
          sampleCandles = candles.slice(fromIdx, toIdx + 1);
        }
      }

      res = computeVolumeProfile(sampleCandles, {
        provider: instrument?.dataProvider,
        productType: instrument?.productType,
        pipSize: instrument?.pipSize,
        pricePrecision: instrument?.pricePrecision,
        rowsCount: settings.rowSize,
        valueAreaPercent: settings.valueAreaPercent,
      });

      cachedProfileRef.current = res;
      lastProfileKeyRef.current = profileKey;
      setProfileResult(res);
    }

    if (!res || res.rows.length === 0 || res.maxRowVolume <= 0) {
      return;
    }

    const maxBarW = Math.max(40, w * (settings.widthPercent / 100));
    const isRight = settings.placement === 'right';
    const halfStep = res.priceStep * 0.5;

    // 1. Draw Histogram Rows
    for (const row of res.rows) {
      const yCenter = controller.priceToCoordinate(row.price);
      if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -20 || yCenter > h + 20) {
        continue;
      }
      const yTop = controller.priceToCoordinate(row.price + halfStep) ?? yCenter - 2;
      const yBot = controller.priceToCoordinate(row.price - halfStep) ?? yCenter + 2;

      const barTop = Math.min(yTop, yBot);
      const barH = Math.max(1, Math.abs(yBot - yTop) - 0.5);

      const barW = Math.max(1, (row.totalVolume / res.maxRowVolume) * maxBarW);
      const buyFraction = row.totalVolume > 0 ? row.buyVolume / row.totalVolume : 0.5;
      const buyW = barW * buyFraction;
      const sellW = barW - buyW;

      const alpha = row.inValueArea ? settings.valueAreaOpacity : settings.outsideValueAreaOpacity;

      if (isRight) {
        // Right placement: bars anchor to right edge
        const startX = w - barW;
        // Buy volume
        ctx.fillStyle = settings.upVolumeColor;
        ctx.globalAlpha = alpha;
        ctx.fillRect(startX, barTop, buyW, barH);

        // Sell volume
        ctx.fillStyle = settings.downVolumeColor;
        ctx.globalAlpha = alpha * 0.95;
        ctx.fillRect(startX + buyW, barTop, sellW, barH);
      } else {
        // Left placement: bars anchor to left edge
        // Buy volume
        ctx.fillStyle = settings.upVolumeColor;
        ctx.globalAlpha = alpha;
        ctx.fillRect(0, barTop, buyW, barH);

        // Sell volume
        ctx.fillStyle = settings.downVolumeColor;
        ctx.globalAlpha = alpha * 0.95;
        ctx.fillRect(buyW, barTop, sellW, barH);
      }
    }
    ctx.globalAlpha = 1.0;

    // 2. Draw Value Area Boundaries (VAH & VAL Lines)
    if (settings.showVahValLines) {
      const yVah = controller.priceToCoordinate(res.vahPrice);
      const yVal = controller.priceToCoordinate(res.valPrice);

      ctx.save();
      ctx.strokeStyle = settings.vahValColor || '#2962FF';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 4]);

      // VAH Line
      if (yVah !== null && yVah >= 0 && yVah <= h) {
        ctx.beginPath();
        if (isRight) {
          ctx.moveTo(w - maxBarW, yVah);
          ctx.lineTo(w, yVah);
        } else {
          ctx.moveTo(0, yVah);
          ctx.lineTo(maxBarW, yVah);
        }
        ctx.stroke();

        // Label
        if (settings.showLabels) {
          ctx.fillStyle = settings.vahValColor || '#2962FF';
          ctx.font = '10px "Inter", -apple-system, system-ui, sans-serif';
          ctx.textAlign = isRight ? 'right' : 'left';
          const labelX = isRight ? w - 6 : 6;
          ctx.fillText(`VAH ${res.vahPrice.toFixed(instrument?.pricePrecision ?? 2)}`, labelX, yVah - 3);
        }
      }

      // VAL Line
      if (yVal !== null && yVal >= 0 && yVal <= h) {
        ctx.beginPath();
        if (isRight) {
          ctx.moveTo(w - maxBarW, yVal);
          ctx.lineTo(w, yVal);
        } else {
          ctx.moveTo(0, yVal);
          ctx.lineTo(maxBarW, yVal);
        }
        ctx.stroke();

        // Label
        if (settings.showLabels) {
          ctx.fillStyle = settings.vahValColor || '#2962FF';
          ctx.font = '10px "Inter", -apple-system, system-ui, sans-serif';
          ctx.textAlign = isRight ? 'right' : 'left';
          const labelX = isRight ? w - 6 : 6;
          ctx.fillText(`VAL ${res.valPrice.toFixed(instrument?.pricePrecision ?? 2)}`, labelX, yVal + 11);
        }
      }
      ctx.restore();
    }

    // 3. Draw POC (Point of Control) Line
    if (settings.showPocLine) {
      const yPoc = controller.priceToCoordinate(res.pocPrice);
      if (yPoc !== null && yPoc >= 0 && yPoc <= h) {
        ctx.save();
        ctx.strokeStyle = settings.pocColor || '#FACC15';
        ctx.lineWidth = 1.75;
        ctx.setLineDash([]);
        ctx.beginPath();
        if (isRight) {
          ctx.moveTo(w - maxBarW - 15, yPoc);
          ctx.lineTo(w, yPoc);
        } else {
          ctx.moveTo(0, yPoc);
          ctx.lineTo(maxBarW + 15, yPoc);
        }
        ctx.stroke();

        // Highlight badge
        if (settings.showLabels) {
          ctx.fillStyle = settings.pocColor || '#FACC15';
          ctx.font = 'bold 10px "Inter", -apple-system, system-ui, sans-serif';
          ctx.textAlign = isRight ? 'right' : 'left';
          const labelX = isRight ? w - 6 : 6;
          ctx.fillText(`POC ${res.pocPrice.toFixed(instrument?.pricePrecision ?? 2)}`, labelX, yPoc - 4);
        }
        ctx.restore();
      }
    }
  }, [
    controllerRef,
    isEnabled,
    plotBounds.width,
    plotBounds.height,
    candles,
    instrument,
    settings,
  ]);

  const rafIdRef = useRef<number>(0);

  const scheduleDraw = useCallback(() => {
    if (!profileResult || profileResult.rows.length === 0) return;
    const chartId = instrument?.id || 'default';
    rafIdRef.current = rendererFrameCapController.scheduleChartOverlay(chartId, 'volume-profile', () => {
      rafIdRef.current = 0;
      drawProfile();
    });
  }, [drawProfile, instrument?.id, profileResult]);

  useImperativeHandle(
    ref,
    () => ({
      requestDraw: () => {
        drawProfile();
      },
    }),
    [drawProfile],
  );

  useEffect(() => {
    drawProfile();
  }, [drawProfile, svgTick]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller || !isEnabled) return;
    const unsub = controller.subscribeVisibleRangeChange(() => {
      scheduleDraw();
    });
    return () => {
      unsub();
      if (rafIdRef.current !== 0 && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
    };
  }, [controllerRef, isEnabled, scheduleDraw]);

  if (!isEnabled) {
    return null;
  }

  const isRight = settings.placement === 'right';
  const isDark = appTheme === 'dark' || appTheme === 'midnight';
  const badgeBg = isDark ? 'rgba(19, 23, 34, 0.88)' : 'rgba(255, 255, 255, 0.92)';
  const badgeBorder = isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.12)';
  const badgeText = isDark ? '#D1D4DC' : '#131722';

  return (
    <div
      className="volume-profile-overlay-container"
      data-testid="volume-profile-overlay"
      onDoubleClick={(e) => {
        e.stopPropagation();
        openFRVPSettingsModal('vrvp');
      }}
      style={{
        position: 'absolute',
        left: plotBounds.left,
        top: plotBounds.top,
        width: plotBounds.width,
        height: plotBounds.height,
        pointerEvents: 'none',
        overflow: 'hidden',
        zIndex: 5,
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
        }}
      />

      {/* Interactive hit zone over the volume profile bars for click selection and double-click settings */}
      {profileResult && (
        <div
          data-testid="volume-profile-hit-zone"
          title="Click to select, Double-click to open Volume Profile Settings"
          onClick={(e) => {
            e.stopPropagation();
            setSelectedVolumeProfileId('vrvp');
            setSelectedIndicatorId(null);
            setSelectedDrawingId(null);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            openFRVPSettingsModal('vrvp');
          }}
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            [isRight ? 'right' : 'left']: 0,
            width: `${Math.max(40, (plotBounds.width * (settings.widthPercent || 30)) / 100)}px`,
            pointerEvents: 'auto',
            cursor: 'pointer',
            border: selectedVolumeProfileId === 'vrvp' ? '1px dashed #2962FF' : 'none',
          }}
        />
      )}

      {/* Institutional Profile Info Header Pill */}
      {profileResult && (
        <div
          className="volume-profile-hud-pill"
          data-testid="volume-profile-hud"
          onClick={(e) => {
            e.stopPropagation();
            setSelectedVolumeProfileId('vrvp');
            setSelectedIndicatorId(null);
            setSelectedDrawingId(null);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            openFRVPSettingsModal('vrvp');
          }}
          style={{
            position: 'absolute',
            top: 10,
            [isRight ? 'right' : 'left']: 12,
            background: badgeBg,
            border: `1px solid ${badgeBorder}`,
            borderRadius: 4,
            padding: '4px 8px',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 11,
            fontWeight: 600,
            color: badgeText,
            boxShadow: '0 2px 6px rgba(0, 0, 0, 0.15)',
            pointerEvents: 'auto',
            backdropFilter: 'blur(4px)',
            userSelect: 'none',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <span
              style={{
                display: 'inline-block',
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: profileResult.volumeType === 'REAL_VOLUME' ? '#089981' : '#2962FF',
              }}
            />
            <span style={{ fontWeight: 600 }}>
              {profileResult.volumeType === 'REAL_VOLUME' ? 'Binance Real Vol' : 'Forex Intra-Vol'}
            </span>
          </div>

          <span style={{ opacity: 0.35 }}>|</span>

          <span>
            POC: <b style={{ color: settings.pocColor }}>{profileResult.pocPrice.toFixed(instrument?.pricePrecision ?? 2)}</b>
          </span>

          <span style={{ opacity: 0.35 }}>|</span>

          <span>
            Total: <b>{formatVolumeProfileVolume(profileResult.totalVolume)}</b>
          </span>

          <span style={{ opacity: 0.35 }}>|</span>

          {/* Settings button */}
          <button
            type="button"
            title="Open Volume Profile Settings (Double-click)"
            data-testid="vp-open-settings-btn"
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: 'inherit',
              padding: 2,
              display: 'flex',
              alignItems: 'center',
              opacity: 0.75,
            }}
            onClick={() => openFRVPSettingsModal('vrvp')}
          >
            <Settings size={12} />
          </button>

          {/* Quick close button */}
          <button
            type="button"
            title="Turn off Volume Profile"
            data-testid="vp-close-btn"
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: 'inherit',
              padding: 2,
              display: 'flex',
              alignItems: 'center',
              opacity: 0.75,
            }}
            onClick={() => onToggleOff?.()}
          >
            <X size={12} />
          </button>
        </div>
      )}
    </div>
  );
});
