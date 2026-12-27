import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Columns, Eye, EyeOff, Layers, Settings as LucideSettings } from 'lucide-react';
import { SolidTrashIcon } from '../icons/SolidTrashIcon';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import {
  computeMarketProfile,
  getTpoBracketColor,
  TPO_LETTERS,
  type MarketProfileResult,
  type MarketProfileSession,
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
  hitTestPoint: (plotX: number, plotY: number) => boolean;
}

export interface MarketProfileSessionLayout {
  session: MarketProfileSession;
  sessionIndex: number;
  isLatestSession: boolean;
  sessionStartX: number;
  slotEndX: number;
  slotWidth: number;
  availableWidth: number;
  lineEndX: number;
}

/**
 * Compute non-overlapping horizontal slot boundaries for Market Profile (TPO) sessions.
 * Ensures adjacent daily profiles never bleed into the next day even on zoomed-out
 * higher timeframes (e.g. 4h / 1D where 1 day spans ~20-35px), while preserving full
 * institutional bell-curve width on intraday timeframes.
 */
export function computeMarketProfileSessionLayouts(params: {
  sessions: readonly MarketProfileSession[];
  sessionMode: MarketProfileSettings['sessionMode'];
  widthPercent: number;
  plotWidth: number;
  barSpacing: number;
  timeToCoordinate: (timeSec: number) => number | null;
}): MarketProfileSessionLayout[] {
  const { sessions, sessionMode, plotWidth, timeToCoordinate } = params;
  if (sessions.length === 0 || !Number.isFinite(plotWidth) || plotWidth <= 0) {
    return [];
  }

  const pct = Math.max(15, Math.min(95, Number.isFinite(params.widthPercent) ? params.widthPercent : 70)) / 100;
  const safeBarSpacing = Number.isFinite(params.barSpacing) && params.barSpacing > 0 ? params.barSpacing : 8;
  const halfBar = Math.max(1, safeBarSpacing * 0.5);

  if (sessionMode !== 'daily') {
    const out: MarketProfileSessionLayout[] = [];
    for (let sIdx = 0; sIdx < sessions.length; sIdx++) {
      const session = sessions[sIdx];
      if (session.rows.length === 0) continue;
      const sessionStartX = 8;
      const slotEndX = Math.max(sessionStartX + 40, plotWidth - 8);
      const slotWidth = slotEndX - sessionStartX;
      const availableWidth = Math.max(28, Math.min(plotWidth * 0.45, slotWidth * pct));
      const lineEndX = Math.min(plotWidth - 6, sessionStartX + availableWidth + 16);
      out.push({
        session,
        sessionIndex: sIdx,
        isLatestSession: sIdx === sessions.length - 1,
        sessionStartX,
        slotEndX,
        slotWidth,
        availableWidth,
        lineEndX,
      });
    }
    return out;
  }

  interface RawResolvedSession {
    session: MarketProfileSession;
    sessionIndex: number;
    rawStartX: number;
    rawEndX: number;
  }

  const resolved: RawResolvedSession[] = [];
  for (let sIdx = 0; sIdx < sessions.length; sIdx++) {
    const session = sessions[sIdx];
    if (session.rows.length === 0) continue;

    const t0 = Math.floor(session.startTimeMs / 1000);
    const t1 = Math.floor(session.endTimeMs / 1000);
    const x0 = timeToCoordinate(t0);
    const x1 = timeToCoordinate(t1);

    const validX0 = x0 !== null && Number.isFinite(x0) ? x0 : null;
    const validX1 = x1 !== null && Number.isFinite(x1) ? x1 : null;
    if (validX0 === null && validX1 === null) continue;

    const fallbackSpan = Math.max(
      18,
      Math.min(200, safeBarSpacing * Math.max(4, session.brackets.length)),
    );

    const rawStartX = validX0 !== null ? validX0 - halfBar : validX1! + halfBar - fallbackSpan;
    const rawEndX = validX1 !== null ? validX1 + halfBar : validX0! - halfBar + fallbackSpan;

    resolved.push({
      session,
      sessionIndex: sIdx,
      rawStartX: Math.min(rawStartX, rawEndX),
      rawEndX: Math.max(rawStartX, rawEndX),
    });
  }

  if (resolved.length === 0) return [];

  // Estimate natural 1-day pixel pitch from adjacent resolved sessions
  const daySteps: number[] = [];
  for (let i = 0; i < resolved.length - 1; i++) {
    const step = resolved[i + 1].rawStartX - resolved[i].rawStartX;
    if (Number.isFinite(step) && step > 4) {
      daySteps.push(step);
    }
  }
  daySteps.sort((a, b) => a - b);
  const medianDayStep = daySteps.length > 0 ? daySteps[daySteps.length >> 1] : null;

  const layouts: MarketProfileSessionLayout[] = [];
  for (let i = 0; i < resolved.length; i++) {
    const cur = resolved[i];
    const next = i + 1 < resolved.length ? resolved[i + 1] : null;
    const isLatestSession = cur.sessionIndex === sessions.length - 1;

    let slotEndX: number;
    let slotWidth: number;

    if (next && next.rawStartX > cur.rawStartX + 4) {
      // Strictly bound historical session to end before the next day starts (zero horizontal bleed)
      slotEndX = next.rawStartX - 2;
      slotWidth = Math.max(6, slotEndX - cur.rawStartX);
    } else {
      const rawSpan = Math.max(safeBarSpacing, cur.rawEndX - cur.rawStartX);
      const naturalDaySpan = Math.max(rawSpan, medianDayStep ?? safeBarSpacing * 6);
      const clampedLatestWidth = Math.max(16, Math.min(plotWidth * 0.45, naturalDaySpan));
      slotEndX = cur.rawStartX + clampedLatestWidth;
      slotWidth = clampedLatestWidth;
    }

    const availableWidth = isLatestSession
      ? Math.max(12, Math.min(slotWidth * pct, Math.max(12, slotWidth - 2)))
      : Math.max(6, Math.min(slotWidth * pct, Math.max(6, slotWidth - 4)));

    const lineEndX = isLatestSession
      ? Math.min(plotWidth - 6, cur.rawStartX + availableWidth + Math.min(20, Math.max(8, slotWidth * 0.25)))
      : Math.min(slotEndX, cur.rawStartX + availableWidth + Math.min(8, Math.max(2, slotWidth * 0.12)));

    // Viewport culling: skip sessions fully off-screen
    if (Math.max(slotEndX, lineEndX) < -80 || cur.rawStartX > plotWidth + 80) {
      continue;
    }

    layouts.push({
      session: cur.session,
      sessionIndex: cur.sessionIndex,
      isLatestSession,
      sessionStartX: cur.rawStartX,
      slotEndX,
      slotWidth,
      availableWidth,
      lineEndX,
    });
  }

  return layouts;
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
  const cachedProfileRef = useRef<MarketProfileResult | null>(null);
  const lastCacheKeyRef = useRef<string>('');
  const hitBoxesRef = useRef<Array<{ left: number; right: number; top: number; bottom: number }>>([]);
  const openSettingsModal = useAppStore((s) => s.openMarketProfileSettingsModal);

  // Compute profile results with intelligent windowing & caching
  const profileResult = useMemo<MarketProfileResult | null>(() => {
    if (!active || candles.length === 0) {
      cachedProfileRef.current = null;
      lastCacheKeyRef.current = '';
      return null;
    }

    // Respect active viewport range in 'visible_range' mode (and widen daily cap to 1500 so panning back works)
    let sampleCandles = candles;
    const ctrlVis =
      settings.sessionMode === 'visible_range' &&
      typeof controllerRef.current?.getSourceCandleVisibleRange === 'function'
        ? controllerRef.current.getSourceCandleVisibleRange()
        : null;
    if (ctrlVis && Number.isFinite(ctrlVis.from) && Number.isFinite(ctrlVis.to)) {
      const fromIdx = Math.max(0, Math.floor(ctrlVis.from) - 2);
      const toIdx = Math.min(candles.length - 1, Math.ceil(ctrlVis.to) + 2);
      if (toIdx >= fromIdx) {
        sampleCandles = candles.slice(fromIdx, toIdx + 1);
      }
    } else if (candles.length > 1500) {
      sampleCandles = candles.slice(-1500);
    }
    const candleCount = sampleCandles.length;
    const firstCandle = sampleCandles[0];
    const lastCandle = sampleCandles[candleCount - 1];
    const cacheKey = `${firstCandle.openTimeMs}:${candleCount}:${lastCandle.openTimeMs}:${lastCandle.high}:${lastCandle.low}:${lastCandle.close}:${lastCandle.volume}:${settings.mode}:${settings.bracketPeriodMinutes}:${settings.tickSizeMultiplier}:${settings.sessionMode}:${settings.valueAreaPercent}:${instrument?.id ?? instrument?.symbol ?? ''}:${instrument?.pipSize ?? ''}`;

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
    if (width <= 0 || height <= 0) return;

    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (!active || !settings.enabled || settings.hidden || !profileResult || profileResult.sessions.length === 0) {
      hitBoxesRef.current = [];
      return;
    }

    const controller = controllerRef.current;
    if (!controller) return;

    const priceToY = (price: number): number | null => {
      const coord = controller.priceToCoordinate(price);
      return coord !== null && Number.isFinite(coord) ? coord : null;
    };
    const timeToX = (timeMs: number): number | null => {
      const coord = controller.timeToCoordinate(Math.floor(timeMs / 1000));
      return coord !== null && Number.isFinite(coord) ? coord : null;
    };

    const barSpacing =
      typeof controller.getBarSpacing === 'function' ? controller.getBarSpacing() : 8;
    const layouts = computeMarketProfileSessionLayouts({
      sessions: profileResult.sessions,
      sessionMode: settings.sessionMode,
      widthPercent: settings.widthPercent,
      plotWidth: width,
      barSpacing,
      timeToCoordinate: (timeSec) => controller.timeToCoordinate(timeSec),
    });

    if (layouts.length === 0) {
      hitBoxesRef.current = [];
      return;
    }

    const nextHitBoxes: Array<{ left: number; right: number; top: number; bottom: number }> = [];
    for (let i = 0; i < layouts.length; i += 1) {
      const ly = layouts[i];
      if (ly.session.rows.length === 0) continue;
      const yHi = priceToY(ly.session.highPrice);
      const yLo = priceToY(ly.session.lowPrice);
      if (yHi === null || yLo === null) continue;
      nextHitBoxes.push({
        left: ly.sessionStartX - 6,
        right: Math.max(ly.sessionStartX + ly.availableWidth + 6, ly.lineEndX),
        top: Math.min(yHi, yLo) - 6,
        bottom: Math.max(yHi, yLo) + 6,
      });
    }
    hitBoxesRef.current = nextHitBoxes;

    const isLight = appTheme === 'light';
    const prec = Math.max(0, Math.min(8, instrument?.pricePrecision ?? 2));
    const fmtPrice = (p: number) => (Number.isFinite(p) ? p.toFixed(prec) : '--');

    ctx.save();
    // Clip to plot bounds
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();

    for (let lIdx = 0; lIdx < layouts.length; lIdx++) {
      const layout = layouts[lIdx];
      const { session, isLatestSession, sessionStartX, slotEndX, slotWidth, availableWidth, lineEndX } = layout;
      if (session.rows.length === 0) continue;

      // Label visibility thresholds so narrow zoomed-out sessions never pile text onto adjacent days
      const canShowInlineLabels = isLatestSession || slotWidth >= 115;
      const canShowIbText = slotWidth >= 95;
      const canShowPoorBadges = isLatestSession || slotWidth >= 85;
      const occupiedRightLabelYs: number[] = [];

      const reserveRightLabelY = (y: number, minGap = 13): boolean => {
        if (!Number.isFinite(y) || y < 10 || y > height - 8) return false;
        if (occupiedRightLabelYs.some((existing) => Math.abs(existing - y) < minGap)) {
          return false;
        }
        occupiedRightLabelYs.push(y);
        return true;
      };

      const drawRightLabel = (
        text: string,
        y: number,
        color: string,
        font = '600 9.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      ) => {
        ctx.font = font;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const textW = ctx.measureText(text).width;
        const labelX = lineEndX + 5;
        // Stop historical labels from bleeding into the next session slot, and keep latest inside canvas
        const maxRightX = isLatestSession ? width - 4 : slotEndX - 2;
        if (labelX + textW > maxRightX) return;
        if (!reserveRightLabelY(y)) return;
        ctx.fillStyle = color;
        ctx.fillText(text, labelX, y);
      };

      // 1. Render Value Area Shading & Boundary Lines
      const vahY = priceToY(session.vahPrice);
      const valY = priceToY(session.valPrice);
      if (settings.showValueArea && settings.valueAreaShading && vahY !== null && valY !== null) {
        const topY = Math.min(vahY, valY);
        const vaHeight = Math.max(4, Math.abs(valY - vahY));

        ctx.fillStyle = isLight ? 'rgba(0, 188, 212, 0.09)' : 'rgba(0, 229, 255, 0.07)';
        ctx.fillRect(sessionStartX, topY, availableWidth, vaHeight);

        // VAH dashed boundary line
        ctx.strokeStyle = settings.vahColor || '#00E5FF';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(sessionStartX, vahY);
        ctx.lineTo(lineEndX, vahY);
        ctx.stroke();

        // VAL dashed boundary line
        ctx.strokeStyle = settings.valColor || '#00E5FF';
        ctx.beginPath();
        ctx.moveTo(sessionStartX, valY);
        ctx.lineTo(lineEndX, valY);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 2. Render Dual Profile: Volume Profile Bars alongside TPO
      if (settings.showVolumeProfile && session.maxRowVolume > 0) {
        const vpMaxWidth = availableWidth * 0.45;
        for (const row of session.rows) {
          if (row.volume <= 0) continue;
          const y = priceToY(row.price);
          if (y === null || y < -20 || y > height + 20) continue;

          const yPrev = priceToY(row.price - session.priceStep);
          const barLen = (row.volume / session.maxRowVolume) * vpMaxWidth;
          const barHeight = Math.max(1, (yPrev !== null ? Math.abs(yPrev - y) : 4) - 1);

          ctx.fillStyle = row.inTpoVa
            ? (isLight ? 'rgba(41, 98, 255, 0.35)' : 'rgba(41, 98, 255, 0.45)')
            : (isLight ? 'rgba(100, 116, 139, 0.25)' : 'rgba(148, 163, 184, 0.22)');
          ctx.fillRect(sessionStartX, y - barHeight / 2, barLen, barHeight);
        }
      }

      // 3. Render TPO Letters or Profile Bars
      if (settings.showTpoProfile) {
        const maxLetters = Math.max(1, session.maxRowTpoCount);
        const letterSpacing = Math.min(10, Math.max(6, availableWidth / maxLetters));
        const allowLetters = settings.showLetters && availableWidth >= 28;

        for (const row of session.rows) {
          const y = priceToY(row.price);
          if (y === null || y < -20 || y > height + 20) continue;

          if (settings.mode === 'split') {
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            for (const b of row.brackets) {
              const bx = timeToX(b.startMs);
              if (bx === null || bx < -30 || bx > width + 30) continue;

              ctx.font = 'bold 9px monospace, sans-serif';
              ctx.fillStyle = getTpoBracketColor(b.index, settings.colorScheme);
              ctx.fillText(b.letter, bx, y);
            }
          } else {
            const chars = row.letters;
            const yPrev = priceToY(row.price - session.priceStep);
            const barH = Math.max(2, (yPrev !== null ? Math.abs(yPrev - y) : 4) - 1);
            const rowBrackets = Array.isArray(row.brackets) && row.brackets.length > 0 ? row.brackets : null;
            if (allowLetters && (rowBrackets ? rowBrackets.length : chars.length) > 0 && barH >= 7) {
              const fontSize = Math.min(11, Math.max(8, Math.floor(barH * 0.88)));
              ctx.font = `bold ${fontSize}px monospace`;
              ctx.textAlign = 'left';
              ctx.textBaseline = 'middle';
              const maxCharRight = sessionStartX + availableWidth;
              const count = rowBrackets ? rowBrackets.length : chars.length;
              for (let cIdx = 0; cIdx < count; cIdx++) {
                const charX = sessionStartX + cIdx * letterSpacing;
                if (charX + 5 > maxCharRight || charX > width) break;

                const token = rowBrackets ? rowBrackets[cIdx].letter : chars[cIdx];
                const letterIdx = rowBrackets ? rowBrackets[cIdx].index : TPO_LETTERS.indexOf(token);
                ctx.fillStyle = getTpoBracketColor(letterIdx >= 0 ? letterIdx : cIdx, settings.colorScheme, isLight);
                ctx.fillText(token, charX, y);
              }
            } else {
              // Compact horizontal histogram bar strictly bounded inside availableWidth
              const barLen = Math.max(2, (row.tpoCount / maxLetters) * availableWidth);
              ctx.fillStyle = row.isTpoPoc
                ? (settings.tpoPocColor || '#FF9800')
                : row.inTpoVa
                  ? (isLight ? 'rgba(2, 132, 199, 0.72)' : 'rgba(56, 189, 248, 0.74)')
                  : (isLight ? 'rgba(100, 116, 139, 0.45)' : 'rgba(148, 163, 184, 0.46)');
              ctx.fillRect(sessionStartX, y - barH / 2, barLen, barH);
            }
          }

          // Single Print Tail Highlight
          if (settings.showSinglePrints && row.isSinglePrint) {
            const spOffset = slotWidth >= 60 ? 5 : 2;
            ctx.fillStyle = settings.singlePrintColor || '#00E676';
            ctx.fillRect(sessionStartX - spOffset, y - 3, 2.5, 6);
          }
        }
      }

      // 4. Initial Balance (IB) Bracket & Extensions
      const ibTopY = session.ibHigh !== null ? priceToY(session.ibHigh) : null;
      const ibBotY = session.ibLow !== null ? priceToY(session.ibLow) : null;
      const ext15HY = session.ibExtensions ? priceToY(session.ibExtensions.ext1_5High) : null;
      const ext15LY = session.ibExtensions ? priceToY(session.ibExtensions.ext1_5Low) : null;

      if (settings.showInitialBalance && ibTopY !== null && ibBotY !== null) {
        const ibX = sessionStartX - (slotWidth >= 70 ? 7 : 3);
        const tickHalf = slotWidth >= 70 ? 3.5 : 2;

        ctx.strokeStyle = settings.ibColor || '#E040FB';
        ctx.lineWidth = slotWidth >= 60 ? 2.2 : 1.5;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(ibX, ibTopY);
        ctx.lineTo(ibX, ibBotY);
        ctx.moveTo(ibX - tickHalf, ibTopY);
        ctx.lineTo(ibX + tickHalf, ibTopY);
        ctx.moveTo(ibX - tickHalf, ibBotY);
        ctx.lineTo(ibX + tickHalf, ibBotY);
        ctx.stroke();

        // Only render IBH/IBL text when there is enough room left of the bracket (zero bleed onto prior day)
        if (canShowIbText && Math.abs(ibBotY - ibTopY) >= 13 && ibX > 28) {
          ctx.font = 'bold 9px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
          ctx.fillStyle = settings.ibColor || '#E040FB';
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          ctx.fillText('IBH', ibX - tickHalf - 3, ibTopY);
          ctx.fillText('IBL', ibX - tickHalf - 3, ibBotY);
        }

        // IB Extensions lines (clipped cleanly to lineEndX)
        if (settings.showIbExtensions && session.ibExtensions && ext15HY !== null && ext15LY !== null) {
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 3]);
          ctx.strokeStyle = isLight ? 'rgba(224, 64, 251, 0.65)' : 'rgba(224, 64, 251, 0.45)';
          ctx.beginPath();
          ctx.moveTo(sessionStartX, ext15HY);
          ctx.lineTo(lineEndX, ext15HY);
          ctx.moveTo(sessionStartX, ext15LY);
          ctx.lineTo(lineEndX, ext15LY);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // 5. TPO Point of Control (POC) Line + Priority Badge
      const pocY = session.tpoPocPrice > 0 ? priceToY(session.tpoPocPrice) : null;
      if (settings.showTpoPoc && pocY !== null) {
        const pocColor = settings.tpoPocColor || '#FF9800';
        const shouldExtendTpoPoc = settings.extendTpoPoc && isLatestSession;

        ctx.strokeStyle = pocColor;
        ctx.lineWidth = isLatestSession ? 1.8 : 1.3;
        ctx.setLineDash(shouldExtendTpoPoc ? [6, 4] : []);
        ctx.beginPath();
        ctx.moveTo(sessionStartX, pocY);
        ctx.lineTo(shouldExtendTpoPoc ? width : lineEndX, pocY);
        ctx.stroke();
        ctx.setLineDash([]);

        if (shouldExtendTpoPoc || canShowInlineLabels) {
          const pocText = `TPO POC ${fmtPrice(session.tpoPocPrice)}`;
          ctx.font = 'bold 10px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          const tWidth = ctx.measureText(pocText).width;
          const badgeX = shouldExtendTpoPoc ? Math.max(8, width - tWidth - 14) : lineEndX + 5;
          const fitsInside = shouldExtendTpoPoc || badgeX + tWidth + 6 <= (isLatestSession ? width - 4 : slotEndX - 2);

          if (fitsInside) {
            if (!shouldExtendTpoPoc || badgeX <= lineEndX + 90) {
              reserveRightLabelY(pocY, 16);
            }
            ctx.fillStyle = pocColor;
            ctx.fillRect(badgeX - 4, pocY - 8, tWidth + 8, 16);
            ctx.fillStyle = '#000000';
            ctx.fillText(pocText, badgeX, pocY);
          }
        }
      }

      // 6. Value Area Text Labels (priority after POC, collision-guarded, Light-theme contrast safe)
      if (settings.showValueArea && settings.valueAreaShading && canShowInlineLabels && vahY !== null && valY !== null) {
        const defaultVaColor = isLight ? '#0369A1' : '#00E5FF';
        const vahCol =
          isLight && (!settings.vahColor || settings.vahColor.toUpperCase() === '#00E5FF')
            ? defaultVaColor
            : (settings.vahColor || defaultVaColor);
        const valCol =
          isLight && (!settings.valColor || settings.valColor.toUpperCase() === '#00E5FF')
            ? defaultVaColor
            : (settings.valColor || defaultVaColor);
        drawRightLabel(`VAH ${fmtPrice(session.vahPrice)}`, vahY, vahCol);
        drawRightLabel(`VAL ${fmtPrice(session.valPrice)}`, valY, valCol);
      }

      // 7. Volume Point of Control (VPOC) Line & Badge
      const vpocY =
        settings.showVolumeProfile && settings.showVPoc && session.vPocPrice > 0
          ? priceToY(session.vPocPrice)
          : null;
      if (vpocY !== null) {
        const vpocColor = settings.vPocColor || '#E91E63';
        const shouldExtendVPoc = settings.extendVPoc && isLatestSession;

        ctx.strokeStyle = vpocColor;
        ctx.lineWidth = 1.4;
        ctx.setLineDash(shouldExtendVPoc ? [3, 3] : [6, 4]);
        ctx.beginPath();
        ctx.moveTo(sessionStartX, vpocY);
        ctx.lineTo(shouldExtendVPoc ? width : lineEndX, vpocY);
        ctx.stroke();
        ctx.setLineDash([]);

        if (shouldExtendVPoc || canShowInlineLabels) {
          const vpocText = `VPOC ${fmtPrice(session.vPocPrice)}`;
          ctx.font = 'bold 9px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          const vpWidth = ctx.measureText(vpocText).width;
          const vBadgeX = shouldExtendVPoc ? Math.max(8, width - vpWidth - 14) : lineEndX + 5;
          const fitsInside = shouldExtendVPoc || vBadgeX + vpWidth + 4 <= (isLatestSession ? width - 4 : slotEndX - 2);

          if (fitsInside && (shouldExtendVPoc || reserveRightLabelY(vpocY, 15))) {
            ctx.fillStyle = vpocColor;
            ctx.fillRect(vBadgeX - 3, vpocY - 7, vpWidth + 6, 14);
            ctx.fillStyle = '#FFFFFF';
            ctx.fillText(vpocText, vBadgeX, vpocY);
          }
        }
      }

      // 8. IB Extension Labels (lowest right-column priority, strictly collision-guarded)
      if (
        settings.showInitialBalance &&
        settings.showIbExtensions &&
        session.ibExtensions &&
        canShowInlineLabels &&
        ext15HY !== null &&
        ext15LY !== null
      ) {
        const ibLabelColor = settings.ibColor || '#E040FB';
        drawRightLabel(`+1.5x IB (${fmtPrice(session.ibExtensions.ext1_5High)})`, ext15HY, ibLabelColor);
        drawRightLabel(`-1.5x IB (${fmtPrice(session.ibExtensions.ext1_5Low)})`, ext15LY, ibLabelColor);
      }

      // 9. Poor High / Poor Low Badges
      if (settings.showPoorExtremes && canShowPoorBadges) {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.font = 'bold 9px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillStyle = settings.poorExtremeColor || '#FF5252';
        if (session.poorHigh) {
          const phY = priceToY(session.highPrice);
          if (phY !== null && phY > 14 && phY < height - 6) {
            ctx.fillText('POOR HIGH', sessionStartX, phY - 5);
          }
        }
        if (session.poorLow) {
          const plY = priceToY(session.lowPrice);
          if (plY !== null && plY > 6 && plY < height - 14) {
            ctx.fillText('POOR LOW', sessionStartX, plY + 12);
          }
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
    instrument?.pricePrecision,
  ]);

  const drawRef = useRef(draw);
  drawRef.current = draw;

  useImperativeHandle(
    ref,
    () => ({
      requestDraw: () => {
        drawRef.current();
      },
      hitTestPoint: (plotX: number, plotY: number) => {
        if (!active || !settings.enabled || settings.hidden) return false;
        const boxes = hitBoxesRef.current;
        for (let i = 0; i < boxes.length; i += 1) {
          const b = boxes[i];
          if (plotX >= b.left && plotX <= b.right && plotY >= b.top && plotY <= b.bottom) {
            return true;
          }
        }
        return false;
      },
    }),
    [active, settings.enabled, settings.hidden],
  );

  useEffect(() => {
    draw();
  }, [draw, svgTick]);

  // Direct viewport subscription so TPO Profile stays 100% locked to candles on pan/zoom/resize
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller || !active || !settings.enabled) return;
    if (typeof controller.subscribeVisibleRangeChange !== 'function') return;

    let rafId = 0;
    const unsub = controller.subscribeVisibleRangeChange(() => {
      if (rafId !== 0) return;
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          drawRef.current();
        });
      } else {
        drawRef.current();
      }
    });
    return () => {
      unsub();
      if (rafId !== 0 && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [controllerRef, active, settings.enabled]);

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

  const selectedIndicatorId = useAppStore((s) => s.selectedIndicatorId);
  const setSelectedIndicatorId = useAppStore((s) => s.setSelectedIndicatorId);
  const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);
  const setSelectedVolumeProfileId = useAppStore((s) => s.setSelectedVolumeProfileId);
  const isMarketProfileSelected = selectedIndicatorId === '__overlay:market_profile';

  const hudPill = (
    <div
      data-testid="market-profile-hud"
      data-hud-pill="market-profile"
      aria-selected={isMarketProfileSelected}
      title="Click to select (press Delete to remove), Double-click for settings"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        setSelectedIndicatorId('__overlay:market_profile');
        setSelectedDrawingId(null);
        setSelectedVolumeProfileId(null);
      }}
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
        background: isMarketProfileSelected
          ? 'rgba(41, 98, 255, 0.16)'
          : appTheme === 'light'
            ? 'rgba(255, 255, 255, 0.92)'
            : 'rgba(19, 23, 34, 0.88)',
        border: isMarketProfileSelected
          ? '1px solid #2962FF'
          : appTheme === 'light'
            ? '1px solid rgba(15, 23, 42, 0.14)'
            : '1px solid rgba(255, 255, 255, 0.12)',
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
          color: appTheme === 'light' ? '#C2410C' : '#FF9800',
          letterSpacing: '0.04em',
          marginRight: '2px',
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
            background: appTheme === 'light' ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.08)',
            border: appTheme === 'light' ? '1px solid rgba(15, 23, 42, 0.14)' : '1px solid rgba(255, 255, 255, 0.15)',
            borderRadius: '4px',
            color: appTheme === 'light' ? '#0F172A' : '#E2E8F0',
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
        <SolidTrashIcon size={13} />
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
          pointerEvents: 'none',
        }}
      />

      {/* Floating HUD Pill: ATAS Quick Controls (portaled into unified left indicator stack when available) */}
      {hudPortalContainer ? createPortal(hudPill, hudPortalContainer) : hudPill}
    </div>
  );
});
