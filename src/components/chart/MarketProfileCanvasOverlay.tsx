import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Columns, Eye, EyeOff, Layers, Settings as LucideSettings, X } from 'lucide-react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import {
  computeMarketProfile,
  getTpoBracketColor,
  TPO_LETTERS,
  type MarketProfileResult,
} from '../../chart-engine/market-profile';
import type {
  AppThemeId,
  CanonicalCandle,
  Instrument,
  MarketProfileSettings,
} from '../../types/market';
import { useAppStore } from '../../store/useAppStore';

export interface MarketProfileCanvasHandle {
  requestDraw: () => void;
}

export interface MarketProfileCanvasOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  active: boolean;
  candles: CanonicalCandle[];
  instrument: Instrument | null;
  settings: MarketProfileSettings;
  appTheme: AppThemeId;
  svgTick?: number;
  onUpdateSettings?: (partial: Partial<MarketProfileSettings>) => void;
  onToggleOff?: () => void;
  onOpenSettings?: () => void;
  hudPortalContainer?: HTMLDivElement | null;
}

export const MarketProfileCanvasOverlay = forwardRef<
  MarketProfileCanvasHandle,
  MarketProfileCanvasOverlayProps
>(function MarketProfileCanvasOverlay(
  {
    controllerRef,
    plotBounds,
    active,
    candles,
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
  const animFrameIdRef = useRef<number | null>(null);
  const cachedProfileRef = useRef<MarketProfileResult | null>(null);
  const lastCacheKeyRef = useRef<string>('');
  const openSettingsModal = useAppStore((s) => s.openMarketProfileSettingsModal);

  // Compute profile results with intelligent windowing & caching
  const profileResult = useMemo<MarketProfileResult | null>(() => {
    if (!active || candles.length === 0) {
      cachedProfileRef.current = null;
      lastCacheKeyRef.current = '';
      return null;
    }

    // Window candles to at most latest 500 candles to guarantee instant 60fps calculation
    const sampleCandles = candles.length > 500 ? candles.slice(-500) : candles;
    const candleCount = sampleCandles.length;
    const lastCandle = sampleCandles[candleCount - 1];
    const lastTime = lastCandle.openTimeMs;
    const lastClose = Math.round(lastCandle.close * 100);

    const cacheKey = `${candleCount}:${lastTime}:${lastClose}:${settings.mode}:${settings.bracketPeriodMinutes}:${settings.tickSizeMultiplier}:${settings.sessionMode}:${settings.valueAreaPercent}:${instrument?.symbol ?? ''}:${instrument?.pipSize ?? ''}`;

    if (cacheKey === lastCacheKeyRef.current && cachedProfileRef.current) {
      return cachedProfileRef.current;
    }

    const res = computeMarketProfile(
      sampleCandles,
      settings,
      instrument?.pricePrecision ?? 2,
      instrument?.pipSize ?? 0.01,
    );

    lastCacheKeyRef.current = cacheKey;
    cachedProfileRef.current = res;
    return res;
  }, [active, settings, candles, instrument?.symbol, instrument?.pricePrecision, instrument?.pipSize]);

  // Main drawing routine
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = plotBounds.width;
    const height = plotBounds.height;

    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    if (!active || !settings.enabled || !profileResult || profileResult.sessions.length === 0) {
      return;
    }

    const controller = controllerRef.current;
    if (!controller) return;

    const priceToY = (price: number): number => {
      const coord = controller.priceToCoordinate(price);
      return coord !== null && Number.isFinite(coord) ? coord : 0;
    };
    const timeToX = (timeMs: number): number => {
      const coord = controller.timeToCoordinate(Math.floor(timeMs / 1000));
      return coord !== null && Number.isFinite(coord) ? coord : 0;
    };
    const converters = { priceToY, timeToX };
    const isLight = appTheme === 'light';

    ctx.save();
    // Clip to plot bounds
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();

    for (let sIdx = 0; sIdx < profileResult.sessions.length; sIdx++) {
      const session = profileResult.sessions[sIdx];
      if (session.rows.length === 0) continue;

      // 1. Session horizontal boundaries
      let sessionStartX = 0;
      let sessionEndX = width;

      if (settings.sessionMode === 'daily') {
        const t0 = Math.floor(session.startTimeMs / 1000);
        const t1 = Math.floor(session.endTimeMs / 1000);
        const x0 = controller.timeToCoordinate(t0);
        const x1 = controller.timeToCoordinate(t1);

        // If neither coordinate is resolvable on screen, skip
        if (x0 === null && x1 === null) continue;

        const resolvedStartX = x0 !== null ? x0 : (x1 !== null ? x1 - 200 : null);
        const resolvedEndX = x1 !== null ? x1 : (x0 !== null ? x0 + 200 : null);

        if (resolvedStartX === null || resolvedEndX === null) continue;

        sessionStartX = Math.min(resolvedStartX, resolvedEndX);
        sessionEndX = Math.max(resolvedStartX, resolvedEndX);

        // Natural viewport culling: if session is completely off-screen, skip
        if (sessionEndX < -60 || sessionStartX > width + 60) continue;
      }

      const availableWidth = Math.max(80, (sessionEndX - sessionStartX) * (settings.widthPercent / 100));
      const isLatestSession = sIdx === profileResult.sessions.length - 1;

      // 2. Render Value Area Shading
      if (settings.showValueArea && settings.valueAreaShading) {
        const vahY = converters.priceToY(session.vahPrice);
        const valY = converters.priceToY(session.valPrice);
        const topY = Math.min(vahY, valY);
        const vaHeight = Math.max(4, Math.abs(valY - vahY));

        ctx.fillStyle = isLight ? 'rgba(0, 188, 212, 0.08)' : 'rgba(0, 229, 255, 0.06)';
        ctx.fillRect(sessionStartX, topY, availableWidth + 40, vaHeight);

        // VAH dashed boundary line
        ctx.strokeStyle = settings.vahColor || '#00E5FF';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(sessionStartX, vahY);
        ctx.lineTo(sessionStartX + availableWidth + 60, vahY);
        ctx.stroke();

        // VAL dashed boundary line
        ctx.strokeStyle = settings.valColor || '#00E5FF';
        ctx.beginPath();
        ctx.moveTo(sessionStartX, valY);
        ctx.lineTo(sessionStartX + availableWidth + 60, valY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Labels
        ctx.font = 'bold 9px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillStyle = settings.vahColor || '#00E5FF';
        ctx.fillText(`VAH ${session.vahPrice}`, sessionStartX + availableWidth + 8, vahY - 3);

        ctx.fillStyle = settings.valColor || '#00E5FF';
        ctx.fillText(`VAL ${session.valPrice}`, sessionStartX + availableWidth + 8, valY + 11);
      }

      // 3. Render Dual Profile: Volume Profile Bars alongside TPO
      if (settings.showVolumeProfile && session.maxRowVolume > 0) {
        const vpMaxWidth = availableWidth * 0.45;
        for (const row of session.rows) {
          if (row.volume <= 0) continue;
          const y = converters.priceToY(row.price);
          if (y < -20 || y > height + 20) continue;

          const barLen = (row.volume / session.maxRowVolume) * vpMaxWidth;
          const barHeight = Math.max(1, Math.abs(converters.priceToY(row.price - session.priceStep) - y) - 1);

          ctx.fillStyle = row.inTpoVa
            ? (isLight ? 'rgba(41, 98, 255, 0.35)' : 'rgba(41, 98, 255, 0.45)')
            : (isLight ? 'rgba(100, 116, 139, 0.25)' : 'rgba(148, 163, 184, 0.22)');
          ctx.fillRect(sessionStartX, y - barHeight / 2, barLen, barHeight);
        }
      }

      // 4. Render TPO Letters or Profile Bars
      if (settings.showTpoProfile) {
        const maxLetters = Math.max(1, session.maxRowTpoCount);
        const letterSpacing = Math.min(10, Math.max(6, availableWidth / maxLetters));

        for (const row of session.rows) {
          const y = converters.priceToY(row.price);
          if (y < -20 || y > height + 20) continue;

          if (settings.mode === 'split') {
            // Split mode: Plot brackets along time axis
            for (const b of row.brackets) {
              const bx = converters.timeToX(b.startMs);
              if (bx < -30 || bx > width + 30) continue;

              const char = b.letter;
              ctx.font = 'bold 9px monospace, sans-serif';
              ctx.fillStyle = getTpoBracketColor(b.index, settings.colorScheme);
              ctx.fillText(char, bx, y + 3);
            }
          } else {
            // Merged mode: Classic horizontal bell curve stack
            const chars = row.letters;
            const barH = Math.max(3, Math.abs(converters.priceToY(row.price - session.priceStep) - y) - 1);
            if (settings.showLetters && chars.length > 0 && barH >= 6) {
              const fontSize = Math.min(11, Math.max(8, Math.floor(barH * 0.9)));
              ctx.font = `bold ${fontSize}px monospace, monospace`;
              ctx.textBaseline = 'middle';
              for (let cIdx = 0; cIdx < chars.length; cIdx++) {
                const char = chars[cIdx];
                const charX = sessionStartX + cIdx * letterSpacing;
                if (charX > width) break;

                const letterIdx = TPO_LETTERS.indexOf(char);
                ctx.fillStyle = getTpoBracketColor(letterIdx >= 0 ? letterIdx : cIdx, settings.colorScheme);
                ctx.fillText(char, charX, y);
              }
            } else {
              // Compact horizontal bar fallback (super fast 60fps rendering)
              const barLen = (row.tpoCount / maxLetters) * availableWidth;
              ctx.fillStyle = row.isTpoPoc ? settings.tpoPocColor : (row.inTpoVa ? '#38BDF8' : '#64748b');
              ctx.fillRect(sessionStartX, y - barH / 2, barLen, barH);
            }
          }

          // Single Print Tail Highlight
          if (settings.showSinglePrints && row.isSinglePrint) {
            ctx.fillStyle = settings.singlePrintColor || '#00E676';
            ctx.fillRect(sessionStartX - 6, y - 4, 3, 8);
          }
        }
      }

      // 5. Initial Balance (IB) Bracket & Extensions
      if (settings.showInitialBalance && session.ibHigh !== null && session.ibLow !== null) {
        const ibTopY = converters.priceToY(session.ibHigh);
        const ibBotY = converters.priceToY(session.ibLow);
        const ibX = sessionStartX - 10;

        ctx.strokeStyle = settings.ibColor || '#E040FB';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([]);
        ctx.beginPath();
        // Bracket line
        ctx.moveTo(ibX, ibTopY);
        ctx.lineTo(ibX, ibBotY);
        // Top tick
        ctx.moveTo(ibX - 4, ibTopY);
        ctx.lineTo(ibX + 4, ibTopY);
        // Bottom tick
        ctx.moveTo(ibX - 4, ibBotY);
        ctx.lineTo(ibX + 4, ibBotY);
        ctx.stroke();

        ctx.font = 'bold 9px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillStyle = settings.ibColor || '#E040FB';
        ctx.fillText('IBH', ibX - 24, ibTopY + 3);
        ctx.fillText('IBL', ibX - 24, ibBotY + 3);

        // IB Extensions
        if (settings.showIbExtensions && session.ibExtensions) {
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 3]);
          ctx.strokeStyle = isLight ? 'rgba(224, 64, 251, 0.65)' : 'rgba(224, 64, 251, 0.45)';

          const ext15HY = converters.priceToY(session.ibExtensions.ext1_5High);
          const ext15LY = converters.priceToY(session.ibExtensions.ext1_5Low);

          ctx.beginPath();
          ctx.moveTo(sessionStartX, ext15HY);
          ctx.lineTo(sessionStartX + availableWidth + 40, ext15HY);
          ctx.moveTo(sessionStartX, ext15LY);
          ctx.lineTo(sessionStartX + availableWidth + 40, ext15LY);
          ctx.stroke();

          ctx.fillText(`+1.5x IB (${session.ibExtensions.ext1_5High})`, sessionStartX + availableWidth + 4, ext15HY - 2);
          ctx.fillText(`-1.5x IB (${session.ibExtensions.ext1_5Low})`, sessionStartX + availableWidth + 4, ext15LY + 9);
          ctx.setLineDash([]);
        }
      }

      // 6. TPO Point of Control (POC) Line
      if (settings.showTpoPoc && session.tpoPocPrice > 0) {
        const pocY = converters.priceToY(session.tpoPocPrice);
        const pocColor = settings.tpoPocColor || '#FF9800';
        const shouldExtendTpoPoc = settings.extendTpoPoc && isLatestSession;

        ctx.strokeStyle = pocColor;
        ctx.lineWidth = 2;
        ctx.setLineDash(shouldExtendTpoPoc ? [6, 4] : []);
        ctx.beginPath();
        ctx.moveTo(sessionStartX, pocY);
        ctx.lineTo(shouldExtendTpoPoc ? width : sessionStartX + availableWidth + 60, pocY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Label Badge
        ctx.fillStyle = pocColor;
        const pocText = `TPO POC ${session.tpoPocPrice}`;
        ctx.font = 'bold 10px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        const tWidth = ctx.measureText(pocText).width;
        const badgeX = shouldExtendTpoPoc ? width - tWidth - 14 : sessionStartX + availableWidth + 8;

        ctx.fillRect(badgeX - 4, pocY - 8, tWidth + 8, 16);
        ctx.fillStyle = '#000000';
        ctx.fillText(pocText, badgeX, pocY + 4);
      }

      // 7. Volume Point of Control (VPOC) Line
      if (settings.showVolumeProfile && settings.showVPoc && session.vPocPrice > 0) {
        const vpocY = converters.priceToY(session.vPocPrice);
        const vpocColor = settings.vPocColor || '#E91E63';
        const shouldExtendVPoc = settings.extendVPoc && isLatestSession;

        ctx.strokeStyle = vpocColor;
        ctx.lineWidth = 1.5;
        ctx.setLineDash(shouldExtendVPoc ? [3, 3] : [6, 4]);
        ctx.beginPath();
        ctx.moveTo(sessionStartX, vpocY);
        ctx.lineTo(shouldExtendVPoc ? width : sessionStartX + availableWidth + 40, vpocY);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = vpocColor;
        const vpocText = `VPOC ${session.vPocPrice}`;
        ctx.font = 'bold 9px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        const vpWidth = ctx.measureText(vpocText).width;
        const vBadgeX = shouldExtendVPoc ? width - vpWidth - 14 : sessionStartX + availableWidth + 8;

        ctx.fillRect(vBadgeX - 3, vpocY - 7, vpWidth + 6, 14);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(vpocText, vBadgeX, vpocY + 3);
      }

      // 8. Poor High / Poor Low Badges
      if (settings.showPoorExtremes) {
        if (session.poorHigh) {
          const phY = converters.priceToY(session.highPrice);
          ctx.fillStyle = settings.poorExtremeColor || '#FF5252';
          ctx.font = 'bold 9px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
          ctx.fillText('POOR HIGH', sessionStartX, phY - 6);
        }
        if (session.poorLow) {
          const plY = converters.priceToY(session.lowPrice);
          ctx.fillStyle = settings.poorExtremeColor || '#FF5252';
          ctx.font = 'bold 9px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
          ctx.fillText('POOR LOW', sessionStartX, plY + 14);
        }
      }
    }

    ctx.restore();
  }, [
    active,
    settings,
    profileResult,
    controllerRef,
    plotBounds.width,
    plotBounds.height,
    appTheme,
  ]);

  useImperativeHandle(ref, () => ({
    requestDraw: () => {
      if (animFrameIdRef.current !== null) return;
      animFrameIdRef.current = requestAnimationFrame(() => {
        animFrameIdRef.current = null;
        draw();
      });
    },
  }), [draw]);

  useEffect(() => {
    draw();
  }, [draw, svgTick]);

  if (!active) return null;

  const isHidden = Boolean(settings.hidden);

  const handleToggleHidden = (e: React.MouseEvent) => {
    e.stopPropagation();
    const nextHidden = !isHidden;
    if (onUpdateSettings) {
      onUpdateSettings({ hidden: nextHidden });
    } else {
      useAppStore.getState().updateMarketProfileSettings({ hidden: nextHidden });
    }
  };

  const hudPill = (
    <div
      data-testid="market-profile-hud"
      data-hud-pill="market-profile"
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (onOpenSettings) onOpenSettings();
        else openSettingsModal();
      }}
      style={{
        position: hudPortalContainer ? 'static' : 'absolute',
        ...(hudPortalContainer ? {} : { top: 8, left: 8 }),
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '3px 8px',
        background: 'rgba(19, 23, 34, 0.88)',
        border: '1px solid rgba(255, 255, 255, 0.12)',
        borderRadius: '6px',
        backdropFilter: 'blur(8px)',
        zIndex: 20,
        pointerEvents: 'auto',
        userSelect: 'none',
        cursor: 'pointer',
        opacity: isHidden ? 0.55 : 1,
      }}
    >
      <span
        style={{
          fontSize: '11px',
          fontWeight: 600,
          color: '#FF9800',
          letterSpacing: '0.04em',
          marginRight: '2px',
          textDecoration: isHidden ? 'line-through' : 'none',
        }}
      >
        TPO Profile
      </span>

      {/* Mode Toggle: Merged vs Split */}
      {!isHidden && (
        <button
          type="button"
          data-testid="tpo-mode-toggle"
          title={`Switch to ${settings.mode === 'merged' ? 'Split' : 'Merged'} mode`}
          onClick={(e) => {
            e.stopPropagation();
            const nextMode = settings.mode === 'merged' ? 'split' : 'merged';
            onUpdateSettings?.({ mode: nextMode });
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '3px',
            padding: '2px 6px',
            fontSize: '10px',
            fontWeight: 600,
            background: 'rgba(255, 255, 255, 0.08)',
            border: '1px solid rgba(255, 255, 255, 0.15)',
            borderRadius: '4px',
            color: '#E2E8F0',
            cursor: 'pointer',
          }}
        >
          {settings.mode === 'merged' ? <Layers size={11} /> : <Columns size={11} />}
          <span>{settings.mode === 'merged' ? 'Merged' : 'Split'}</span>
        </button>
      )}

      {/* Hide / Show button */}
      <button
        type="button"
        data-testid="market-profile-hide-btn"
        title={isHidden ? 'Show Market Profile' : 'Hide Market Profile'}
        aria-label={isHidden ? 'Show Market Profile' : 'Hide Market Profile'}
        onClick={handleToggleHidden}
        onDoubleClick={(e) => e.stopPropagation()}
        style={{
          background: 'none',
          border: 'none',
          color: '#94A3B8',
          cursor: 'pointer',
          padding: '2px',
          display: 'grid',
          placeItems: 'center',
        }}
      >
        {isHidden ? <EyeOff size={13} /> : <Eye size={13} />}
      </button>

      {/* Settings button */}
      <button
        type="button"
        data-testid="market-profile-settings-btn"
        title="Market Profile Settings"
        onClick={(e) => {
          e.stopPropagation();
          if (onOpenSettings) onOpenSettings();
          else openSettingsModal();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        style={{
          background: 'none',
          border: 'none',
          color: '#94A3B8',
          cursor: 'pointer',
          padding: '2px',
          display: 'grid',
          placeItems: 'center',
        }}
      >
        <LucideSettings size={13} />
      </button>

      {/* Close / Toggle Off */}
      <button
        type="button"
        data-testid="market-profile-close-btn"
        title="Turn off Market Profile"
        onClick={(e) => {
          e.stopPropagation();
          if (onToggleOff) onToggleOff();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        style={{
          background: 'none',
          border: 'none',
          color: '#94A3B8',
          cursor: 'pointer',
          padding: '2px',
          display: 'grid',
          placeItems: 'center',
        }}
      >
        <X size={13} />
      </button>
    </div>
  );

  return (
    <div
      data-testid="market-profile-overlay"
      onDoubleClick={(e) => {
        if (isHidden) return;
        e.stopPropagation();
        if (onOpenSettings) onOpenSettings();
        else openSettingsModal();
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
        data-testid="market-profile-canvas"
        style={{
          width: '100%',
          height: '100%',
          display: isHidden ? 'none' : 'block',
        }}
      />

      {/* Interactive hit zones over active market profile sessions for double-click to open settings */}
      {!isHidden && profileResult &&
        profileResult.sessions.map((s, idx) => {
          const controller = controllerRef.current;
          let x1 = 0;
          let x2 = plotBounds.width;
          if (controller) {
            const coord0 = controller.timeToCoordinate(Math.floor(s.startTimeMs / 1000));
            const coord1 = controller.timeToCoordinate(Math.floor(s.endTimeMs / 1000));
            if (coord0 !== null && coord1 !== null) {
              x1 = Math.min(coord0, coord1);
              x2 = Math.max(coord0, coord1);
            } else if (coord0 !== null) {
              x1 = coord0;
              x2 = coord0 + 150;
            } else if (coord1 !== null) {
              x1 = Math.max(0, coord1 - 150);
              x2 = coord1;
            }
          }
          const yTop = controller
            ? Math.max(0, controller.priceToCoordinate(s.highPrice) ?? 0)
            : 0;
          const yBottom = controller
            ? Math.min(plotBounds.height, controller.priceToCoordinate(s.lowPrice) ?? plotBounds.height)
            : plotBounds.height;
          const hitHeight = Math.max(40, yBottom - yTop);
          const hitWidth = Math.max(80, (x2 - x1) * (settings.widthPercent / 100));

          return (
            <div
              key={s.sessionKey || idx}
              data-testid={`market-profile-hit-zone-${idx}`}
              title="Double-click to open Market Profile Settings"
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (onOpenSettings) onOpenSettings();
                else openSettingsModal();
              }}
              style={{
                position: 'absolute',
                left: `${Math.max(0, x1)}px`,
                top: `${yTop}px`,
                width: `${hitWidth}px`,
                height: `${hitHeight}px`,
                pointerEvents: 'auto',
                cursor: 'pointer',
                backgroundColor: 'transparent',
              }}
            />
          );
        })}

      {/* Floating HUD Pill: ATAS Quick Controls (portaled into unified left indicator stack when available) */}
      {hudPortalContainer ? createPortal(hudPill, hudPortalContainer) : hudPill}
    </div>
  );
});
