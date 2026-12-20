import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Eye, EyeOff, Settings, X } from 'lucide-react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import type {
  AppThemeId,
  CanonicalCandle,
  Instrument,
  KeyLevelsSettings,
  SmcSettings,
} from '../../types/market';
import {
  computeStructuralLevels,
  type StructuralLevelsResult,
} from '../../utils/structuralLevelsEngine';
import { computeSmcAnalysis, type SmcAnalysisResult } from '../../utils/smcEngine';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';

export interface StructuralAndSmcCanvasHandle {
  requestDraw: () => void;
}

export interface StructuralAndSmcCanvasOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
  instrument: Instrument | null;
  keyLevelsSettings: KeyLevelsSettings;
  smcSettings: SmcSettings;
  appTheme: AppThemeId;
  svgTick?: number;
  onUpdateKeyLevels?: (patch: Partial<KeyLevelsSettings>) => void;
  onUpdateSmc?: (patch: Partial<SmcSettings>) => void;
  onOpenSettings?: (tab: 'levels' | 'smc') => void;
  hudPortalContainer?: HTMLDivElement | null;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  return `rgba(56, 189, 248, ${alpha})`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export const StructuralAndSmcCanvasOverlay = forwardRef<
  StructuralAndSmcCanvasHandle,
  StructuralAndSmcCanvasOverlayProps
>(function StructuralAndSmcCanvasOverlay(
  {
    controllerRef,
    plotBounds,
    candles,
    instrument,
    keyLevelsSettings,
    smcSettings,
    appTheme,
    svgTick,
    onUpdateKeyLevels,
    onUpdateSmc,
    onOpenSettings,
    hudPortalContainer,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const levelsCacheRef = useRef<{ key: string; result: StructuralLevelsResult }>({
    key: '',
    result: {
      levels: [],
      zones: [],
      latestSummary: {
        pdh: null,
        pdl: null,
        pdc: null,
        pwh: null,
        pwl: null,
        pmh: null,
        pml: null,
        cprPivot: null,
        cprTop: null,
        cprBottom: null,
        isNarrowCpr: false,
        virginCprCount: 0,
        camH4: null,
        camH3: null,
        camL3: null,
        camL4: null,
        orh: null,
        orl: null,
      },
    },
  });
  const smcCacheRef = useRef<{ key: string; result: SmcAnalysisResult }>({
    key: '',
    result: { trend: 'NEUTRAL', structures: [], fvgs: [], orderBlocks: [], liquidityLevels: [] },
  });

  const anyActive = keyLevelsSettings.enabled || smcSettings.enabled;

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const controller = controllerRef.current;
    if (!canvas || !controller || controller.getIsDisposed()) return;

    const w = Math.floor(plotBounds.width);
    const h = Math.floor(plotBounds.height);
    if (w <= 0 || h <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(w * dpr));
    const targetH = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (!anyActive || candles.length < 2) return;

    const isLight = appTheme === 'light';
    const firstC = candles[0];
    const lastC = candles[candles.length - 1];
    const baseKey = `${instrument?.id ?? ''}:${candles.length}:${firstC.openTimeMs}:${lastC.openTimeMs}:${lastC.high}:${lastC.low}:${lastC.close}`;

    const mapTimeX = (sec: number, fallback: number): number => {
      const x = controller.timeToCoordinate(sec);
      return x !== null && Number.isFinite(x) ? x : fallback;
    };

    ctx.save();
    if (typeof ctx.clip === 'function') {
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.clip();
    }

    // =========================================================================
    // LAYER A: Key Structural Levels (PDH/PDL/PDC, PWH/PWL, PMH/PML, CPR, Camarilla, ORB)
    // =========================================================================
    if (keyLevelsSettings.enabled && !keyLevelsSettings.hidden) {
      const lvlKey = `${baseKey}:${JSON.stringify(keyLevelsSettings)}`;
      let res = levelsCacheRef.current.result;
      if (levelsCacheRef.current.key !== lvlKey) {
        res = computeStructuralLevels({
          candles,
          settings: keyLevelsSettings,
          provider: instrument?.dataProvider,
          symbol: instrument?.symbol,
        });
        levelsCacheRef.current = { key: lvlKey, result: res };
      }

      // 1. Shaded Zones (CPR band, Virgin CPR, ORB band)
      for (const z of res.zones) {
        const yTop = controller.priceToCoordinate(z.topPrice);
        const yBot = controller.priceToCoordinate(z.bottomPrice);
        if (yTop === null || yBot === null) continue;
        const x1 = Math.max(0, mapTimeX(z.startTimeSec, 0));
        const x2 = z.extendRight ? w : Math.min(w, mapTimeX(z.endTimeSec, w));
        if (x2 <= 0 || x1 >= w || x2 - x1 < 2) continue;

        const top = Math.min(yTop, yBot);
        const height = Math.max(2, Math.abs(yBot - yTop));
        ctx.save();
        ctx.fillStyle = hexToRgba(
          z.color,
          z.kind === 'VIRGIN_CPR' ? (isLight ? 0.16 : 0.14) : isLight ? 0.1 : 0.08,
        );
        ctx.fillRect(x1, top, x2 - x1, height);
        if (z.kind === 'VIRGIN_CPR') {
          ctx.strokeStyle = hexToRgba(z.color, 0.72);
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = 1;
          ctx.strokeRect(x1 + 0.5, top + 0.5, Math.max(1, x2 - x1 - 1), Math.max(1, height - 1));
          if (keyLevelsSettings.showLabels && top > 12 && top < h - 12) {
            ctx.font = '700 8.5px ui-monospace, "JetBrains Mono", Consolas, monospace';
            ctx.fillStyle = z.color;
            ctx.textAlign = 'right';
            ctx.textBaseline = 'bottom';
            ctx.fillText(z.label, Math.min(w - 6, x2 - 4), top - 2);
          }
        }
        ctx.restore();
      }

      // 2. Crisp Horizontal Price Level Lines + Right-Aligned Compact Labels
      const usedLabelYs: number[] = [];
      ctx.save();
      ctx.font = '700 9px ui-monospace, "JetBrains Mono", Consolas, monospace';
      ctx.textBaseline = 'middle';

      for (const lv of res.levels) {
        const y = controller.priceToCoordinate(lv.price);
        if (y === null || !Number.isFinite(y) || y < -10 || y > h + 10) continue;
        const x1 = Math.max(0, mapTimeX(lv.startTimeSec, 0));
        const x2 = lv.extendRight ? w : Math.min(w, mapTimeX(lv.endTimeSec, w));
        if (x2 <= 0 || x1 >= w || x2 - x1 < 2) continue;

        ctx.strokeStyle = lv.color;
        ctx.lineWidth = lv.lineWidth;
        ctx.globalAlpha = lv.extendRight ? 0.9 : 0.52;
        ctx.setLineDash(lv.dashed ? [5, 4] : []);
        ctx.beginPath();
        ctx.moveTo(x1, Math.round(y) + 0.5);
        ctx.lineTo(x2, Math.round(y) + 0.5);
        ctx.stroke();

        // Draw right-edge badge for active/extended levels (avoiding vertical label collision)
        if (keyLevelsSettings.showLabels && lv.extendRight && y > 10 && y < h - 10) {
          const collides = usedLabelYs.some((uy) => Math.abs(uy - y) < 13);
          if (!collides) {
            usedLabelYs.push(y);
            const tw = ctx.measureText(lv.label).width;
            const bw = tw + 8;
            const bx = w - bw - 4;
            ctx.globalAlpha = 1;
            ctx.setLineDash([]);
            ctx.fillStyle = isLight ? 'rgba(255,255,255,0.92)' : 'rgba(11,15,24,0.88)';
            ctx.strokeStyle = hexToRgba(lv.color, 0.78);
            ctx.lineWidth = 1;
            ctx.beginPath();
            drawRoundedRect(ctx, bx, y - 6.5, bw, 13, 3);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = lv.color;
            ctx.textAlign = 'center';
            ctx.fillText(lv.label, bx + bw * 0.5, y + 0.5);
          }
        }
      }
      ctx.restore();
    }

    // =========================================================================
    // LAYER B: Smart Money Concepts (FVG, Order Blocks, BOS / CHoCH, EQH / EQL)
    // =========================================================================
    if (smcSettings.enabled && !smcSettings.hidden) {
      const smcKey = `${baseKey}:${JSON.stringify(smcSettings)}`;
      let smc = smcCacheRef.current.result;
      if (smcCacheRef.current.key !== smcKey) {
        // Bound SMC lookback to latest 1,200 candles so calculation stays < 2ms on huge datasets
        const slice = candles.length > 1200 ? candles.slice(-1200) : candles;
        smc = computeSmcAnalysis({ candles: slice, settings: smcSettings });
        smcCacheRef.current = { key: smcKey, result: smc };
      }

      const bullCol = smcSettings.bullishColor || '#10B981';
      const bearCol = smcSettings.bearishColor || '#F43F5E';

      // 1. Fair Value Gaps (FVG)
      for (const fvg of smc.fvgs) {
        const yTop = controller.priceToCoordinate(fvg.topPrice);
        const yBot = controller.priceToCoordinate(fvg.bottomPrice);
        if (yTop === null || yBot === null) continue;
        const x1 = Math.max(0, mapTimeX(fvg.startTimeSec, 0));
        const x2 = fvg.mitigated ? Math.min(w, mapTimeX(fvg.endTimeSec, w)) : w;
        if (x2 <= 0 || x1 >= w || x2 - x1 < 3) continue;

        const col = fvg.direction === 'BULLISH' ? bullCol : bearCol;
        const top = Math.min(yTop, yBot);
        const height = Math.max(3, Math.abs(yBot - yTop));
        ctx.save();
        ctx.fillStyle = hexToRgba(col, fvg.mitigated ? 0.06 : isLight ? 0.14 : 0.12);
        ctx.strokeStyle = hexToRgba(col, fvg.mitigated ? 0.25 : 0.55);
        ctx.lineWidth = 1;
        ctx.fillRect(x1, top, x2 - x1, height);
        ctx.strokeRect(x1 + 0.5, top + 0.5, Math.max(1, x2 - x1 - 1), Math.max(1, height - 1));
        if (height >= 11 && x2 - x1 >= 34) {
          ctx.font = '700 8px ui-monospace, "JetBrains Mono", Consolas, monospace';
          ctx.fillStyle = hexToRgba(col, 0.9);
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(fvg.direction === 'BULLISH' ? 'FVG +' : 'FVG −', x1 + 4, top + height * 0.5);
        }
        ctx.restore();
      }

      // 2. Institutional Order Blocks (OB)
      for (const ob of smc.orderBlocks) {
        const yTop = controller.priceToCoordinate(ob.topPrice);
        const yBot = controller.priceToCoordinate(ob.bottomPrice);
        if (yTop === null || yBot === null) continue;
        const x1 = Math.max(0, mapTimeX(ob.startTimeSec, 0));
        const x2 = ob.mitigated ? Math.min(w, mapTimeX(ob.endTimeSec, w)) : w;
        if (x2 <= 0 || x1 >= w || x2 - x1 < 4) continue;

        const col = ob.direction === 'BULLISH' ? '#38BDF8' : '#FB923C';
        const top = Math.min(yTop, yBot);
        const height = Math.max(4, Math.abs(yBot - yTop));
        ctx.save();
        ctx.fillStyle = hexToRgba(col, ob.mitigated ? 0.06 : isLight ? 0.16 : 0.14);
        ctx.strokeStyle = hexToRgba(col, ob.mitigated ? 0.3 : 0.72);
        ctx.lineWidth = 1.1;
        ctx.fillRect(x1, top, x2 - x1, height);
        ctx.strokeRect(x1 + 0.5, top + 0.5, Math.max(1, x2 - x1 - 1), Math.max(1, height - 1));
        if (height >= 11 && x2 - x1 >= 38) {
          ctx.font = '700 8px ui-monospace, "JetBrains Mono", Consolas, monospace';
          ctx.fillStyle = col;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          const lbl = ob.direction === 'BULLISH' ? 'OB Demand' : 'OB Supply';
          ctx.fillText(lbl, Math.min(w - 6, x2 - 4), top + height * 0.5);
        }
        ctx.restore();
      }

      // 3. BOS & CHoCH Structural Break Lines
      ctx.save();
      ctx.font = '700 8.5px ui-monospace, "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const st of smc.structures) {
        const y = controller.priceToCoordinate(st.price);
        if (y === null || y < -10 || y > h + 10) continue;
        const x1 = mapTimeX(st.pivotTimeSec, -1);
        const x2 = mapTimeX(st.breakTimeSec, -1);
        if (x2 < 0 || x1 > w || x2 <= x1) continue;

        const col = st.direction === 'BULLISH' ? bullCol : bearCol;
        const clampedX1 = Math.max(0, x1);
        const clampedX2 = Math.min(w, x2);
        ctx.strokeStyle = col;
        ctx.lineWidth = st.kind === 'CHoCH' ? 1.5 : 1.15;
        ctx.setLineDash(st.kind === 'CHoCH' ? [] : [4, 3]);
        ctx.beginPath();
        ctx.moveTo(clampedX1, Math.round(y) + 0.5);
        ctx.lineTo(clampedX2, Math.round(y) + 0.5);
        ctx.stroke();

        const midX = (clampedX1 + clampedX2) * 0.5;
        const label = st.kind === 'CHoCH'
          ? st.direction === 'BULLISH' ? 'CHoCH ↑' : 'CHoCH ↓'
          : st.direction === 'BULLISH' ? 'BOS ↑' : 'BOS ↓';
        const tw = ctx.measureText(label).width;
        const bw = tw + 8;
        const badgeY = st.direction === 'BULLISH' ? Math.max(10, y - 9) : Math.min(h - 10, y + 9);
        ctx.setLineDash([]);
        ctx.fillStyle = isLight ? 'rgba(255,255,255,0.92)' : 'rgba(11,15,24,0.9)';
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.beginPath();
        drawRoundedRect(ctx, midX - bw * 0.5, badgeY - 6.5, bw, 13, 3);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = col;
        ctx.fillText(label, midX, badgeY + 0.5);
      }
      ctx.restore();

      // 4. Equal Highs (EQH) & Equal Lows (EQL) Liquidity Pools
      ctx.save();
      ctx.font = '700 8.5px ui-monospace, "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const liq of smc.liquidityLevels) {
        const y = controller.priceToCoordinate(liq.price);
        if (y === null || y < -10 || y > h + 10) continue;
        const x1 = mapTimeX(liq.startTimeSec, -1);
        const x2 = mapTimeX(liq.endTimeSec, -1);
        if (x2 < 0 || x1 > w || x2 <= x1) continue;

        const col = liq.kind === 'EQH' ? '#F59E0B' : '#38BDF8';
        ctx.strokeStyle = hexToRgba(col, liq.swept ? 0.45 : 0.9);
        ctx.lineWidth = 1.2;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(Math.max(0, x1), Math.round(y) + 0.5);
        ctx.lineTo(Math.min(w, x2), Math.round(y) + 0.5);
        ctx.stroke();

        const midX = (Math.max(0, x1) + Math.min(w, x2)) * 0.5;
        const label = liq.swept ? `${liq.kind} ✓` : `${liq.kind} $$$`;
        const badgeY = liq.kind === 'EQH' ? Math.max(10, y - 9) : Math.min(h - 10, y + 9);
        ctx.fillStyle = hexToRgba(col, liq.swept ? 0.65 : 0.95);
        ctx.fillText(label, midX, badgeY);
      }
      ctx.restore();
    }

    ctx.restore();
  }, [anyActive, appTheme, candles, controllerRef, instrument, keyLevelsSettings, plotBounds.height, plotBounds.width, smcSettings]);

  const requestDraw = useCallback(() => {
    if (rafRef.current !== null) return;
    const chartId = instrument?.id || 'default';
    const scheduledId = rendererFrameCapController.scheduleChartOverlay(
      chartId,
      'structural-smc',
      () => {
        rafRef.current = null;
        draw();
      },
    );
    if (scheduledId !== 0) {
      rafRef.current = scheduledId;
    }
  }, [draw, instrument?.id]);

  useImperativeHandle(ref, () => ({ requestDraw }), [requestDraw]);

  useEffect(() => {
    draw();
  }, [draw, svgTick]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  if (!anyActive) return null;

  const activeLevelTags: string[] = [];
  if (keyLevelsSettings.showPdhPdlPdc) activeLevelTags.push('PDH/L');
  if (keyLevelsSettings.showCpr) activeLevelTags.push('CPR');
  if (keyLevelsSettings.showCamarilla) activeLevelTags.push('Cam');
  if (keyLevelsSettings.showOrb) activeLevelTags.push(`ORB ${keyLevelsSettings.orbMinutes}m`);
  if (keyLevelsSettings.showPwhPwl) activeLevelTags.push('PWH/L');

  const smcTags: string[] = [];
  if (smcSettings.showStructure) smcTags.push('BOS/CHoCH');
  if (smcSettings.showFvg) smcTags.push('FVG');
  if (smcSettings.showOrderBlocks) smcTags.push('OB');
  if (smcSettings.showEqualHighsLows) smcTags.push('EQH/L');

  const hud = hudPortalContainer
    ? createPortal(
        <div
          data-testid="structural-smc-hud"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: 4,
            pointerEvents: 'none',
          }}
        >
          {keyLevelsSettings.enabled && (
            <div
              className={`chart-indicator-status-row${keyLevelsSettings.hidden ? ' hidden' : ''}`}
              data-testid="indicator-status-key-levels"
              style={{ pointerEvents: 'auto' }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onOpenSettings?.('levels');
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  backgroundColor: '#38BDF8',
                  flexShrink: 0,
                  opacity: keyLevelsSettings.hidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: keyLevelsSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                  textDecoration: keyLevelsSettings.hidden ? 'line-through' : 'none',
                }}
              >
                Key Levels{activeLevelTags.length > 0 ? ` (${activeLevelTags.slice(0, 4).join(' · ')})` : ''}
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="key-levels-hide-btn"
                  title={keyLevelsSettings.hidden ? 'Show Key Structural Levels' : 'Hide Key Structural Levels'}
                  aria-label={keyLevelsSettings.hidden ? 'Show Key Structural Levels' : 'Hide Key Structural Levels'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateKeyLevels?.({ hidden: !keyLevelsSettings.hidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {keyLevelsSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                {onOpenSettings && (
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="key-levels-settings-btn"
                    title="Key Structural Levels Settings"
                    aria-label="Key Levels Settings"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenSettings('levels');
                    }}
                  >
                    <Settings size={12} />
                  </button>
                )}
                <button
                  type="button"
                  className="ind-action-btn danger"
                  data-testid="key-levels-remove-btn"
                  title="Remove Key Structural Levels"
                  aria-label="Remove Key Structural Levels"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateKeyLevels?.({ enabled: false, hidden: false });
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}

          {smcSettings.enabled && (
            <div
              className={`chart-indicator-status-row${smcSettings.hidden ? ' hidden' : ''}`}
              data-testid="indicator-status-smc"
              style={{ pointerEvents: 'auto' }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onOpenSettings?.('smc');
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  backgroundColor: smcSettings.bullishColor || '#10B981',
                  flexShrink: 0,
                  opacity: smcSettings.hidden ? 0.4 : 1,
                }}
              />
              <span
                style={{
                  color: smcSettings.hidden ? 'var(--text-muted)' : 'var(--text-primary)',
                  fontWeight: 600,
                  textDecoration: smcSettings.hidden ? 'line-through' : 'none',
                }}
              >
                Smart Money Concepts{smcTags.length > 0 ? ` (${smcTags.join(' · ')})` : ''}
              </span>
              <div className="indicator-status-actions">
                <button
                  type="button"
                  className="ind-action-btn"
                  data-testid="smc-hide-btn"
                  title={smcSettings.hidden ? 'Show Smart Money Concepts' : 'Hide Smart Money Concepts'}
                  aria-label={smcSettings.hidden ? 'Show Smart Money Concepts' : 'Hide Smart Money Concepts'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSmc?.({ hidden: !smcSettings.hidden });
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {smcSettings.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                {onOpenSettings && (
                  <button
                    type="button"
                    className="ind-action-btn"
                    data-testid="smc-settings-btn"
                    title="Smart Money Concepts Settings"
                    aria-label="Smart Money Concepts Settings"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenSettings('smc');
                    }}
                  >
                    <Settings size={12} />
                  </button>
                )}
                <button
                  type="button"
                  className="ind-action-btn danger"
                  data-testid="smc-remove-btn"
                  title="Remove Smart Money Concepts"
                  aria-label="Remove Smart Money Concepts"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateSmc?.({ enabled: false, hidden: false });
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}
        </div>,
        hudPortalContainer,
      )
    : null;

  return (
    <>
      <canvas
        ref={canvasRef}
        data-testid="structural-smc-canvas"
        style={{
          position: 'absolute',
          left: plotBounds.left,
          top: plotBounds.top,
          width: plotBounds.width,
          height: plotBounds.height,
          pointerEvents: 'none',
          zIndex: 13,
        }}
      />
      {hud}
    </>
  );
});
