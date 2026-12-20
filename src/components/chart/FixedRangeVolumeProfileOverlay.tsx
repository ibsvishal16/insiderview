import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import {
  computeVolumeProfile,
  formatVolumeProfileVolume,
  type VolumeProfileResult,
} from '../../chart-engine/volume-profile';
import { useAppStore } from '../../store/useAppStore';
import type {
  AppThemeId,
  CanonicalCandle,
  Instrument,
  VolumeProfileSettings,
} from '../../types/market';
import { Settings, X } from 'lucide-react';

export interface FixedRangeVolumeProfileOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
  instrument: Instrument | null;
  settings: VolumeProfileSettings;
  appTheme: AppThemeId;
  onUpdateSettings?: (partial: Partial<VolumeProfileSettings>) => void;
  onToggleOff?: () => void;
}

export const FixedRangeVolumeProfileOverlay: React.FC<FixedRangeVolumeProfileOverlayProps> = ({
  controllerRef,
  plotBounds,
  candles,
  instrument,
  settings,
  appTheme,
  onUpdateSettings,
  onToggleOff,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [frameTick, setFrameTick] = useState(0);
  const [profileResult, setProfileResult] = useState<VolumeProfileResult | null>(null);
  const cachedFrvpKeyRef = useRef<string>('');
  const cachedFrvpResultRef = useRef<VolumeProfileResult | null>(null);

  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const isEnabled = settings.enabled;

  // Dragging boundary handles
  const [activeDrag, setActiveDrag] = useState<'bar1' | 'bar2' | null>(null);
  const dragRef = useRef<{
    handle: 'bar1' | 'bar2';
    startX: number;
    initialBar1: number;
    initialBar2: number;
  } | null>(null);

  // Synchronize when chart visible range OR vertical price scale (Log/%/Auto/axis drag) updates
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
          setFrameTick((t) => (t + 1) % 1000000);
        });
      } else {
        setFrameTick((t) => (t + 1) % 1000000);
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

  // Initial bar coordinates fallback to last 40 bars if not set
  useEffect(() => {
    if (!candles || candles.length === 0) return;
    if (!settings.coordinateBar1 || !settings.coordinateBar2 || settings.coordinateBar1 === settings.coordinateBar2) {
      const len = candles.length;
      const b1 = Math.max(0, len - 50);
      const b2 = Math.max(b1 + 5, len - 5);
      onUpdateSettings?.({ coordinateBar1: b1, coordinateBar2: b2 });
    }
  }, [candles, settings.coordinateBar1, settings.coordinateBar2, onUpdateSettings]);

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
      setProfileResult(null);
      return;
    }

    const bar1 = Math.min(settings.coordinateBar1 ?? 0, settings.coordinateBar2 ?? candles.length - 1);
    const bar2 = Math.max(settings.coordinateBar1 ?? 0, settings.coordinateBar2 ?? candles.length - 1);

    const fromIdx = Math.max(0, Math.min(candles.length - 1, bar1));
    const toIdx = Math.max(fromIdx, Math.min(candles.length - 1, bar2));
    const sampleCandles = candles.slice(fromIdx, toIdx + 1);

    if (sampleCandles.length === 0) {
      setProfileResult(null);
      return;
    }

    const lastBar = sampleCandles[sampleCandles.length - 1];
    const cacheKey = `${fromIdx}:${toIdx}:${sampleCandles[0]?.openTimeMs ?? 0}:${lastBar?.openTimeMs ?? 0}:${lastBar?.close ?? 0}:${lastBar?.volume ?? 0}:${settings.rowsLayout ?? ''}:${settings.rowSize}:${settings.volumeMode ?? ''}:${settings.valueAreaPercent}:${instrument?.id ?? ''}`;
    let res = cachedFrvpResultRef.current;
    if (!res || cachedFrvpKeyRef.current !== cacheKey) {
      res = computeVolumeProfile(sampleCandles, {
        provider: instrument?.dataProvider,
        productType: instrument?.productType,
        pipSize: instrument?.pipSize,
        pricePrecision: instrument?.pricePrecision,
        rowsLayout: settings.rowsLayout,
        rowSize: settings.rowSize,
        volumeMode: settings.volumeMode,
        valueAreaPercent: settings.valueAreaPercent,
      });
      cachedFrvpKeyRef.current = cacheKey;
      cachedFrvpResultRef.current = res;
      setProfileResult(res);
    }
    if (!res || res.rows.length === 0 || res.maxRowVolume <= 0) {
      return;
    }

    // Resolve X pixel coordinates of bar 1 and bar 2
    let x1 = controller.logicalToCoordinate(fromIdx);
    let x2 = controller.logicalToCoordinate(toIdx);

    // Fallbacks if outside visible viewport
    if (x1 === null || !Number.isFinite(x1)) x1 = 50;
    if (x2 === null || !Number.isFinite(x2)) x2 = Math.max(x1 + 60, w * 0.7);

    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    const boxW = Math.max(40, maxX - minX);

    // 1. Draw Range Box Fill & Vertical Boundary Lines
    ctx.save();
    if (settings.showHistogramBox) {
      ctx.fillStyle = settings.histogramBoxColor || 'rgba(41, 98, 255, 0.08)';
      ctx.fillRect(minX, 0, boxW, h);
    }

    if (settings.showBoxBorder) {
      ctx.strokeStyle = settings.boxBorderColor || '#2962FF';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);

      // Bar 1 boundary
      ctx.beginPath();
      ctx.moveTo(minX, 0);
      ctx.lineTo(minX, h);
      ctx.stroke();

      // Bar 2 boundary
      ctx.beginPath();
      ctx.moveTo(maxX, 0);
      ctx.lineTo(maxX, h);
      ctx.stroke();
    }

    // Circular grab handles
    ctx.setLineDash([]);
    ctx.fillStyle = '#2962FF';
    ctx.beginPath();
    ctx.arc(minX, h * 0.5, 5, 0, Math.PI * 2);
    ctx.arc(maxX, h * 0.5, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (!settings.showVolumeProfile) {
      return;
    }

    // 2. Draw Volume Histogram Bars
    const maxBarW = Math.max(20, boxW * (settings.widthPercent / 100));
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
      if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -20 || yCenter > h + 20) {
        continue;
      }
      const yTop = controller.priceToCoordinate(row.price + halfStep) ?? yCenter - 2;
      const yBot = controller.priceToCoordinate(row.price - halfStep) ?? yCenter + 2;

      const barTop = Math.min(yTop, yBot);
      const barH = Math.max(1, Math.abs(yBot - yTop) - 0.5);

      const alpha = row.inValueArea ? settings.valueAreaOpacity : settings.outsideValueAreaOpacity;
      const upColor = row.inValueArea ? settings.vaUpColor || settings.upVolumeColor : settings.upVolumeColor;
      const downColor = row.inValueArea ? settings.vaDownColor || settings.downVolumeColor : settings.downVolumeColor;

      if (volMode === 'delta') {
        const rowDelta = row.buyVolume - row.sellVolume;
        const deltaW = Math.max(1, (Math.abs(rowDelta) / maxAbsRowDelta) * maxBarW);
        const startX = isRight ? maxX - deltaW : minX;
        ctx.fillStyle = rowDelta >= 0 ? upColor : downColor;
        ctx.globalAlpha = alpha;
        ctx.fillRect(startX, barTop, deltaW, barH);
      } else if (volMode === 'total') {
        const barW = Math.max(1, (row.totalVolume / res.maxRowVolume) * maxBarW);
        const startX = isRight ? maxX - barW : minX;
        ctx.fillStyle = upColor;
        ctx.globalAlpha = alpha;
        ctx.fillRect(startX, barTop, barW, barH);
      } else {
        const barW = Math.max(1, (row.totalVolume / res.maxRowVolume) * maxBarW);
        const buyFraction = row.totalVolume > 0 ? row.buyVolume / row.totalVolume : 0.5;
        const buyW = barW * buyFraction;
        const sellW = barW - buyW;

        if (isRight) {
          const startX = maxX - barW;
          ctx.fillStyle = upColor;
          ctx.globalAlpha = alpha;
          ctx.fillRect(startX, barTop, buyW, barH);

          ctx.fillStyle = downColor;
          ctx.globalAlpha = alpha * 0.95;
          ctx.fillRect(startX + buyW, barTop, sellW, barH);
        } else {
          ctx.fillStyle = upColor;
          ctx.globalAlpha = alpha;
          ctx.fillRect(minX, barTop, buyW, barH);

          ctx.fillStyle = downColor;
          ctx.globalAlpha = alpha * 0.95;
          ctx.fillRect(minX + buyW, barTop, sellW, barH);
        }
      }
    }
    ctx.globalAlpha = 1.0;

    // 3. Draw VAH / VAL Lines
    if (settings.showVah || settings.showVal || settings.showVahValLines) {
      const yVah = controller.priceToCoordinate(res.vahPrice);
      const yVal = controller.priceToCoordinate(res.valPrice);
      const extendRight = settings.extendRight;
      const lineEndX = extendRight ? w : maxX;

      ctx.save();
      ctx.strokeStyle = settings.vahColor || settings.vahValColor || '#38BDF8';
      ctx.lineWidth = 1.25;
      ctx.setLineDash(settings.vahLineStyle === 'solid' ? [] : [4, 4]);

      if (settings.showVah && yVah !== null && yVah >= 0 && yVah <= h) {
        ctx.beginPath();
        ctx.moveTo(minX, yVah);
        ctx.lineTo(lineEndX, yVah);
        ctx.stroke();

        ctx.fillStyle = settings.vahColor || '#38BDF8';
        ctx.font = '10px "Inter", -apple-system, system-ui, sans-serif';
        ctx.fillText(`VAH ${res.vahPrice.toFixed(instrument?.pricePrecision ?? 2)}`, minX + 6, yVah - 3);
      }

      if (settings.showVal && yVal !== null && yVal >= 0 && yVal <= h) {
        ctx.beginPath();
        ctx.moveTo(minX, yVal);
        ctx.lineTo(lineEndX, yVal);
        ctx.stroke();

        ctx.fillStyle = settings.valColor || '#38BDF8';
        ctx.font = '10px "Inter", -apple-system, system-ui, sans-serif';
        ctx.fillText(`VAL ${res.valPrice.toFixed(instrument?.pricePrecision ?? 2)}`, minX + 6, yVal + 11);
      }
      ctx.restore();
    }

    // 4. Draw POC Line
    if (settings.showPoc || settings.showPocLine) {
      const yPoc = controller.priceToCoordinate(res.pocPrice);
      if (yPoc !== null && yPoc >= 0 && yPoc <= h) {
        const extendRight = settings.extendRight;
        const lineEndX = extendRight ? w : maxX;

        ctx.save();
        ctx.strokeStyle = settings.pocColor || '#FACC15';
        ctx.lineWidth = 1.75;
        ctx.setLineDash(settings.pocLineStyle === 'dashed' ? [4, 4] : []);
        ctx.beginPath();
        ctx.moveTo(minX, yPoc);
        ctx.lineTo(lineEndX, yPoc);
        ctx.stroke();

        ctx.fillStyle = settings.pocColor || '#FACC15';
        ctx.font = 'bold 10px "Inter", -apple-system, system-ui, sans-serif';
        ctx.fillText(`POC ${res.pocPrice.toFixed(instrument?.pricePrecision ?? 2)}`, minX + 6, yPoc - 4);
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

  useEffect(() => {
    drawProfile();
  }, [drawProfile, frameTick]);

  if (!isEnabled) {
    return null;
  }

  const isDark = appTheme === 'dark' || appTheme === 'midnight';
  const badgeBg = isDark ? 'rgba(19, 23, 34, 0.90)' : 'rgba(255, 255, 255, 0.94)';
  const badgeBorder = isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(0, 0, 0, 0.14)';
  const badgeText = isDark ? '#D1D4DC' : '#131722';

  // Drag handlers for boundary lines
  const handlePointerDown = (handle: 'bar1' | 'bar2', e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setActiveDrag(handle);
    dragRef.current = {
      handle,
      startX: e.clientX,
      initialBar1: settings.coordinateBar1 ?? 0,
      initialBar2: settings.coordinateBar2 ?? candles.length - 1,
    };

    const controller = controllerRef.current;
    controller?.setScrollAndPanDisabled?.(true);

    const onPointerMove = (ev: PointerEvent) => {
      if (!dragRef.current || !controller) return;
      const dx = ev.clientX - dragRef.current.startX;
      const logicalDelta = Math.round(dx / 8); // approximate bar delta
      if (dragRef.current.handle === 'bar1') {
        const nextB1 = Math.max(0, dragRef.current.initialBar1 + logicalDelta);
        onUpdateSettings?.({ coordinateBar1: nextB1 });
      } else {
        const nextB2 = Math.max(0, dragRef.current.initialBar2 + logicalDelta);
        onUpdateSettings?.({ coordinateBar2: nextB2 });
      }
    };

    const onPointerUp = () => {
      setActiveDrag(null);
      dragRef.current = null;
      controller?.setScrollAndPanDisabled?.(false);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
  };

  const controller = controllerRef.current;
  const bar1 = Math.min(settings.coordinateBar1 ?? 0, settings.coordinateBar2 ?? candles.length - 1);
  const bar2 = Math.max(settings.coordinateBar1 ?? 0, settings.coordinateBar2 ?? candles.length - 1);
  const x1 = controller?.logicalToCoordinate(bar1) ?? 50;
  const x2 = controller?.logicalToCoordinate(bar2) ?? plotBounds.width * 0.7;
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);

  return (
    <div
      className="frvp-overlay-container"
      data-testid="frvp-overlay"
      onDoubleClick={(e) => {
        e.stopPropagation();
        openFRVPSettingsModal('frvp');
      }}
      style={{
        position: 'absolute',
        left: plotBounds.left,
        top: plotBounds.top,
        width: plotBounds.width,
        height: plotBounds.height,
        pointerEvents: 'none',
        overflow: 'hidden',
        zIndex: 6,
        cursor: activeDrag ? 'ew-resize' : 'default',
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

      {/* Interactive boundary drag handles */}
      <div
        data-testid="frvp-handle-bar1"
        onPointerDown={(e) => handlePointerDown('bar1', e)}
        style={{
          position: 'absolute',
          left: minX - 8,
          top: 0,
          width: 16,
          height: '100%',
          cursor: 'ew-resize',
          pointerEvents: 'auto',
          zIndex: 7,
        }}
      />
      <div
        data-testid="frvp-handle-bar2"
        onPointerDown={(e) => handlePointerDown('bar2', e)}
        style={{
          position: 'absolute',
          left: maxX - 8,
          top: 0,
          width: 16,
          height: '100%',
          cursor: 'ew-resize',
          pointerEvents: 'auto',
          zIndex: 7,
        }}
      />

      {/* Floating HUD Pill on top of FRVP Box */}
      {profileResult && (
        <div
          className="frvp-hud-pill"
          data-testid="frvp-hud"
          onDoubleClick={(e) => {
            e.stopPropagation();
            openFRVPSettingsModal('frvp');
          }}
          style={{
            position: 'absolute',
            top: 10,
            left: Math.max(10, Math.min(plotBounds.width - 280, minX + 8)),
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
            boxShadow: '0 2px 6px rgba(0, 0, 0, 0.2)',
            pointerEvents: 'auto',
            backdropFilter: 'blur(4px)',
            userSelect: 'none',
            zIndex: 8,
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
            <span style={{ fontWeight: 600 }}>FRVP</span>
            <span style={{ opacity: 0.65, fontSize: 10 }}>
              ({profileResult.volumeType === 'REAL_VOLUME' ? 'Binance Real' : 'Forex Intra'})
            </span>
          </div>

          <span style={{ opacity: 0.35 }}>|</span>

          <span>
            POC: <b style={{ color: settings.pocColor }}>{Number.isFinite(profileResult.pocPrice) ? profileResult.pocPrice.toFixed(instrument?.pricePrecision ?? 2) : '--'}</b>
          </span>

          <span style={{ opacity: 0.35 }}>|</span>

          <span>
            Total: <b>{formatVolumeProfileVolume(profileResult.totalVolume)}</b>
          </span>

          <span style={{ opacity: 0.35 }}>|</span>

          {/* Settings button */}
          <button
            type="button"
            title="Open FRVP Settings (Double-click)"
            data-testid="frvp-open-settings-btn"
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
            onClick={() => openFRVPSettingsModal('frvp')}
          >
            <Settings size={12} />
          </button>

          {/* Close button */}
          <button
            type="button"
            title="Turn off Fixed Range Volume Profile"
            data-testid="frvp-close-btn"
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
};
