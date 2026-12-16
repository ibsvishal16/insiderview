import React, { memo, useEffect, useRef } from 'react';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import type { CanonicalCandle } from '../types/market';
import {
  DEFAULT_MOBILE_VP_CONFIG,
  type MobileVolumeProfileConfig,
} from './mobileVolumeProfileConfig';

export { DEFAULT_MOBILE_VP_CONFIG, type MobileVolumeProfileConfig };

interface ProfileBinStats {
  minPrice: number;
  maxPrice: number;
  step: number;
  rows: number;
  totalVol: Float64Array;
  buyVol: Float64Array;
  sellVol: Float64Array;
  maxTotal: number;
  maxAbsDelta: number;
  pocIdx: number;
  vaLowIdx: number;
  vaHighIdx: number;
}

function computeProfileBins(
  slice: readonly CanonicalCandle[],
  rows = 32,
  mode: 'volume' | 'tpo' = 'volume',
): ProfileBinStats | null {
  if (slice.length === 0) return null;
  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const c of slice) {
    if (Number.isFinite(c.low) && c.low < minPrice) minPrice = c.low;
    if (Number.isFinite(c.high) && c.high > maxPrice) maxPrice = c.high;
  }
  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice) || !(maxPrice > minPrice)) {
    return null;
  }

  const step = (maxPrice - minPrice) / rows;
  const totalVol = new Float64Array(rows);
  const buyVol = new Float64Array(rows);
  const sellVol = new Float64Array(rows);

  for (const c of slice) {
    if (!Number.isFinite(c.low) || !Number.isFinite(c.high) || !Number.isFinite(c.close) || !Number.isFinite(c.open)) {
      continue;
    }
    const lo = Math.max(0, Math.min(rows - 1, Math.floor((c.low - minPrice) / step)));
    const hi = Math.max(0, Math.min(rows - 1, Math.floor((c.high - minPrice) / step)));
    const spanBins = Math.max(1, hi - lo + 1);
    const weight = mode === 'tpo' ? 1 : Math.max(0.0001, c.volume || 1) / spanBins;
    const range = Math.max(1e-9, c.high - c.low);
    const closePos = Math.max(0, Math.min(1, (c.close - c.low) / range));
    const buyShare = c.close >= c.open ? 0.5 + closePos * 0.35 : 0.15 + closePos * 0.35;
    for (let i = lo; i <= hi; i += 1) {
      totalVol[i] += weight;
      buyVol[i] += weight * buyShare;
      sellVol[i] += weight * (1 - buyShare);
    }
  }

  let maxTotal = 0;
  let maxAbsDelta = 0;
  let pocIdx = 0;
  let grandTotal = 0;
  for (let i = 0; i < rows; i += 1) {
    const t = totalVol[i];
    grandTotal += t;
    if (t > maxTotal) {
      maxTotal = t;
      pocIdx = i;
    }
    const ad = Math.abs(buyVol[i] - sellVol[i]);
    if (ad > maxAbsDelta) maxAbsDelta = ad;
  }
  if (maxTotal <= 0 || grandTotal <= 0) return null;

  const targetVa = grandTotal * 0.7;
  let vaLowIdx = pocIdx;
  let vaHighIdx = pocIdx;
  let accVa = totalVol[pocIdx];
  while (accVa < targetVa && (vaLowIdx > 0 || vaHighIdx < rows - 1)) {
    const nextUp = vaHighIdx < rows - 1 ? totalVol[vaHighIdx + 1] : -1;
    const nextDn = vaLowIdx > 0 ? totalVol[vaLowIdx - 1] : -1;
    if (nextUp >= nextDn && vaHighIdx < rows - 1) {
      vaHighIdx += 1;
      accVa += totalVol[vaHighIdx];
    } else if (vaLowIdx > 0) {
      vaLowIdx -= 1;
      accVa += totalVol[vaLowIdx];
    } else {
      break;
    }
  }

  return {
    minPrice,
    maxPrice,
    step,
    rows,
    totalVol,
    buyVol,
    sellVol,
    maxTotal,
    maxAbsDelta,
    pocIdx,
    vaLowIdx,
    vaHighIdx,
  };
}

function getSessionBucketKey(openTimeMs: number, period: 'day' | 'week', isNse: boolean): number {
  const offsetMs = isNse ? 5.5 * 3_600_000 : 0;
  const shifted = openTimeMs + offsetMs;
  if (period === 'week') {
    const WEEK_MS = 604_800_000;
    const MON_OFFSET_MS = 4 * 86_400_000;
    return Math.floor((shifted - MON_OFFSET_MS) / WEEK_MS);
  }
  return Math.floor(shifted / 86_400_000);
}

interface SessionGroupComputed {
  key: number;
  candles: CanonicalCandle[];
  firstSec: number;
  lastSec: number;
  volStats: ProfileBinStats | null;
  tpoStats: ProfileBinStats | null;
}

interface DevelopingCurvePrices {
  key: number;
  points: Array<{ tSec: number; poc: number; vah: number; val: number }>;
}

interface CachedViewportCompute {
  sig: string;
  structuralSig: string;
  computedAtMs: number;
  visibleStats: ProfileBinStats | null;
  dayGroups: SessionGroupComputed[];
  weekGroups: SessionGroupComputed[];
  developingCurves: DevelopingCurvePrices[];
}

function buildSessionGroups(
  slice: readonly CanonicalCandle[],
  period: 'day' | 'week',
  isNse: boolean,
  needVol: boolean,
  needTpo: boolean,
): SessionGroupComputed[] {
  const groups: Array<{ key: number; candles: CanonicalCandle[] }> = [];
  for (const c of slice) {
    const k = getSessionBucketKey(c.openTimeMs, period, isNse);
    const last = groups[groups.length - 1];
    if (last && last.key === k) {
      last.candles.push(c);
    } else {
      groups.push({ key: k, candles: [c] });
    }
  }
  return groups.slice(-10).map((g) => ({
    key: g.key,
    candles: g.candles,
    firstSec: Math.floor(g.candles[0].openTimeMs / 1000),
    lastSec: Math.floor(g.candles[g.candles.length - 1].openTimeMs / 1000),
    volStats: needVol && g.candles.length >= 2 ? computeProfileBins(g.candles, 24, 'volume') : null,
    tpoStats: needTpo && g.candles.length >= 2 ? computeProfileBins(g.candles, 24, 'tpo') : null,
  }));
}

function buildDevelopingCurves(dayGroups: readonly SessionGroupComputed[]): DevelopingCurvePrices[] {
  const curves: DevelopingCurvePrices[] = [];
  for (const grp of dayGroups) {
    if (grp.candles.length < 3) continue;
    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of grp.candles) {
      if (Number.isFinite(c.low) && c.low < minP) minP = c.low;
      if (Number.isFinite(c.high) && c.high > maxP) maxP = c.high;
    }
    if (!Number.isFinite(minP) || !Number.isFinite(maxP) || !(maxP > minP)) continue;
    const rows = 28;
    const step = (maxP - minP) / rows;
    const bins = new Float64Array(rows);
    let grand = 0;
    const pts: Array<{ tSec: number; poc: number; vah: number; val: number }> = [];

    for (const c of grp.candles) {
      if (!Number.isFinite(c.low) || !Number.isFinite(c.high)) continue;
      const lo = Math.max(0, Math.min(rows - 1, Math.floor((c.low - minP) / step)));
      const hi = Math.max(0, Math.min(rows - 1, Math.floor((c.high - minP) / step)));
      const per = Math.max(0.0001, c.volume || 1) / Math.max(1, hi - lo + 1);
      for (let b = lo; b <= hi; b += 1) {
        bins[b] += per;
        grand += per;
      }
      let maxV = 0;
      let pocIdx = 0;
      for (let b = 0; b < rows; b += 1) {
        if (bins[b] > maxV) {
          maxV = bins[b];
          pocIdx = b;
        }
      }
      let vaLo = pocIdx;
      let vaHi = pocIdx;
      let acc = bins[pocIdx];
      const tgt = grand * 0.7;
      while (acc < tgt && (vaLo > 0 || vaHi < rows - 1)) {
        const up = vaHi < rows - 1 ? bins[vaHi + 1] : -1;
        const dn = vaLo > 0 ? bins[vaLo - 1] : -1;
        if (up >= dn && vaHi < rows - 1) {
          vaHi += 1;
          acc += bins[vaHi];
        } else if (vaLo > 0) {
          vaLo -= 1;
          acc += bins[vaLo];
        } else {
          break;
        }
      }
      pts.push({
        tSec: Math.floor(c.openTimeMs / 1000),
        poc: minP + (pocIdx + 0.5) * step,
        vah: minP + (vaHi + 1) * step,
        val: minP + vaLo * step,
      });
    }
    if (pts.length >= 2) {
      curves.push({ key: grp.key, points: pts });
    }
  }
  return curves;
}

interface MobileVolumeProfileOverlayProps {
  controller: CandlestickChartController | null;
  candles: readonly CanonicalCandle[];
  config: MobileVolumeProfileConfig;
  pricePrecision: number;
  provider?: string;
}

/**
 * High-FPS Canvas 2D Volume Profile & Market Profile Overlay:
 *  - Renders directly onto a single DPR-aware `<canvas>` with zero React re-renders per pan/zoom/tick
 *  - Memoizes histogram bins & session groups across pan/Y-zoom/crosshair moves
 *  - Respects `plotLeft`/`plotTop` bounds cleanly even when Left Price Scale is active
 */
export const MobileVolumeProfileOverlay: React.FC<MobileVolumeProfileOverlayProps> = memo(
  ({ controller, candles, config, pricePrecision, provider = '' }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const computeCacheRef = useRef<CachedViewportCompute | null>(null);
    const lastDrawnSigRef = useRef<string>('');
    const rafIdRef = useRef<number | null>(null);

    const anyEnabled =
      config.vrvp || config.svp || config.pvp || config.vdp || config.developingLevels || config.tpo;

    const latestPropsRef = useRef({
      controller,
      candles,
      config,
      pricePrecision,
      provider,
      anyEnabled,
    });
    latestPropsRef.current = {
      controller,
      candles,
      config,
      pricePrecision,
      provider,
      anyEnabled,
    };

    const drawCanvas = () => {
      const canvas = canvasRef.current;
      const {
        controller: ctrl,
        candles: barList,
        config: cfg,
        pricePrecision: prec,
        provider: prov,
        anyEnabled: active,
      } = latestPropsRef.current;

      if (!canvas) return;
      const cssW = canvas.clientWidth;
      const cssH = canvas.clientHeight;
      if (cssW <= 0 || cssH <= 0) return;

      const dpr = Math.max(1, Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1));
      const devW = Math.round(cssW * dpr);
      const devH = Math.round(cssH * dpr);
      const sizeChanged = canvas.width !== devW || canvas.height !== devH;

      if (!ctrl || !active || barList.length < 3) {
        if (lastDrawnSigRef.current !== 'EMPTY' || sizeChanged) {
          if (canvas.width !== devW) canvas.width = devW;
          if (canvas.height !== devH) canvas.height = devH;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, cssW, cssH);
          }
          lastDrawnSigRef.current = 'EMPTY';
        }
        return;
      }

      const bounds = ctrl.getPlotAreaBounds();
      if (bounds.width <= 10 || bounds.height <= 10) return;

      const range = ctrl.getVisibleLogicalRange();
      const fromIdx =
        range && Number.isFinite(range.from)
          ? Math.max(0, Math.floor(range.from))
          : Math.max(0, barList.length - 100);
      const toIdx =
        range && Number.isFinite(range.to)
          ? Math.min(barList.length - 1, Math.ceil(range.to))
          : barList.length - 1;
      if (toIdx < fromIdx || toIdx - fromIdx + 1 < 2) return;

      const isNse = prov === 'FYERS' || prov === 'NSE';
      const firstVisible = barList[fromIdx];
      const lastVisible = barList[toIdx];
      const activeKey = `${cfg.vrvp ? 1 : 0}${cfg.svp ? 1 : 0}${cfg.pvp ? 1 : 0}${cfg.vdp ? 1 : 0}${cfg.developingLevels ? 1 : 0}${cfg.tpo ? 1 : 0}`;
      const seriesKey = `${barList[0]?.instrumentId ?? ''}:${barList[0]?.timeframe ?? ''}`;
      const structuralSig = `${seriesKey}:${fromIdx}:${toIdx}:${barList.length}:${isNse ? 1 : 0}:${activeKey}:${firstVisible?.openTimeMs ?? 0}:${lastVisible.openTimeMs}`;
      const safeLastClose = Number.isFinite(lastVisible.close) ? lastVisible.close.toFixed(4) : '0';
      const safeLastVol = Number.isFinite(lastVisible.volume) ? lastVisible.volume.toFixed(2) : '0';
      const sig = `${structuralSig}:${safeLastClose}:${safeLastVol}`;
      const viewportSig = ctrl.getViewportSyncSignature?.() ?? `${fromIdx}:${toIdx}:${bounds.width}:${bounds.height}`;
      const nowMs = Date.now();

      let computed = computeCacheRef.current;
      if (
        !computed ||
        computed.structuralSig !== structuralSig ||
        (computed.sig !== sig && nowMs - computed.computedAtMs >= 1_000)
      ) {
        const visibleSlice = barList.slice(fromIdx, toIdx + 1);
        const visibleStats = cfg.vrvp || cfg.vdp ? computeProfileBins(visibleSlice, 34, 'volume') : null;
        const needDayVol = cfg.svp || cfg.developingLevels;
        const dayGroups =
          needDayVol || cfg.tpo
            ? buildSessionGroups(visibleSlice, 'day', isNse, cfg.svp, cfg.tpo)
            : [];
        const weekGroups = cfg.pvp
          ? buildSessionGroups(visibleSlice, 'week', isNse, true, false)
          : [];
        const developingCurves = cfg.developingLevels ? buildDevelopingCurves(dayGroups) : [];
        computed = {
          sig,
          structuralSig,
          computedAtMs: nowMs,
          visibleStats,
          dayGroups,
          weekGroups,
          developingCurves,
        };
        computeCacheRef.current = computed;
      }

      // Skip redundant full canvas clear + repaint when viewport & bin data are unchanged (e.g. crosshair moves)
      const fullDrawSig = `${viewportSig}|${computed.sig}|${devW}x${devH}|${prec}`;
      if (!sizeChanged && lastDrawnSigRef.current === fullDrawSig) {
        return;
      }
      lastDrawnSigRef.current = fullDrawSig;

      if (canvas.width !== devW) canvas.width = devW;
      if (canvas.height !== devH) canvas.height = devH;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      const plotLeft = bounds.left;
      const plotTop = bounds.top;
      const plotRight = bounds.left + bounds.width;
      const plotBottom = bounds.top + bounds.height;

      const toPlotY = (price: number): number | null => {
        const py = ctrl.priceToCoordinate(price);
        return py !== null && Number.isFinite(py) ? plotTop + py : null;
      };
      const toPlotX = (timeSec: number): number | null => {
        const px = ctrl.timeToCoordinate(timeSec);
        return px !== null && Number.isFinite(px) ? plotLeft + px : null;
      };

      ctx.save();
      ctx.beginPath();
      ctx.rect(plotLeft, plotTop, bounds.width, bounds.height);
      ctx.clip();

      const drawHistogram = (
        stats: ProfileBinStats,
        anchorMode: 'right_edge' | 'left_edge',
        anchorX: number,
        maxWidthPx: number,
        spanStartX: number,
        spanEndX: number,
        styleMode: 'volume' | 'delta' | 'tpo',
        showLabels: boolean,
      ) => {
        const pocPrice = stats.minPrice + (stats.pocIdx + 0.5) * stats.step;
        const vahPrice = stats.minPrice + (stats.vaHighIdx + 1) * stats.step;
        const valPrice = stats.minPrice + stats.vaLowIdx * stats.step;
        const pocY = toPlotY(pocPrice);
        const vahY = toPlotY(vahPrice);
        const valY = toPlotY(valPrice);

        const clampedSpanStart = Math.max(plotLeft, spanStartX);
        const clampedSpanEnd = Math.min(plotRight, spanEndX);

        if (vahY !== null && valY !== null) {
          ctx.fillStyle =
            styleMode === 'delta'
              ? 'rgba(168, 85, 247, 0.045)'
              : styleMode === 'tpo'
                ? 'rgba(20, 184, 166, 0.055)'
                : 'rgba(59, 130, 246, 0.055)';
          ctx.fillRect(
            clampedSpanStart,
            Math.min(vahY, valY),
            Math.max(2, clampedSpanEnd - clampedSpanStart),
            Math.max(1, Math.abs(valY - vahY)),
          );
        }

        for (let i = 0; i < stats.rows; i += 1) {
          const binLow = stats.minPrice + i * stats.step;
          const binHigh = binLow + stats.step;
          const yHigh = toPlotY(binHigh);
          const yLow = toPlotY(binLow);
          if (yHigh === null || yLow === null) continue;
          const yTop = Math.min(yHigh, yLow);
          const barH = Math.max(1.2, Math.abs(yLow - yHigh) - 0.8);
          if (yTop + barH < plotTop || yTop > plotBottom) continue;

          const inVa = i >= stats.vaLowIdx && i <= stats.vaHighIdx;
          const isPoc = i === stats.pocIdx;

          if (styleMode === 'delta') {
            const delta = stats.buyVol[i] - stats.sellVol[i];
            const ratio = stats.maxAbsDelta > 0 ? Math.abs(delta) / stats.maxAbsDelta : 0;
            const w = Math.max(1, ratio * maxWidthPx);
            const x = anchorMode === 'right_edge' ? anchorX - w : anchorX;
            ctx.fillStyle = isPoc
              ? '#F59E0B'
              : delta >= 0
                ? inVa
                  ? 'rgba(16, 185, 129, 0.72)'
                  : 'rgba(16, 185, 129, 0.34)'
                : inVa
                  ? 'rgba(244, 63, 94, 0.72)'
                  : 'rgba(244, 63, 94, 0.34)';
            ctx.fillRect(x, yTop, w, barH);
          } else if (styleMode === 'tpo') {
            const ratio = stats.maxTotal > 0 ? stats.totalVol[i] / stats.maxTotal : 0;
            const w = Math.max(1, ratio * maxWidthPx);
            const x = anchorMode === 'right_edge' ? anchorX - w : anchorX;
            ctx.fillStyle = isPoc
              ? 'rgba(245, 158, 11, 0.82)'
              : inVa
                ? 'rgba(20, 184, 166, 0.58)'
                : 'rgba(100, 116, 139, 0.34)';
            ctx.fillRect(x, yTop, w, barH);
          } else {
            const totRatio = stats.maxTotal > 0 ? stats.totalVol[i] / stats.maxTotal : 0;
            const totalW = Math.max(1, totRatio * maxWidthPx);
            const buyFrac = stats.totalVol[i] > 0 ? stats.buyVol[i] / stats.totalVol[i] : 0.5;
            const buyW = totalW * buyFrac;
            const sellW = totalW - buyW;
            const alpha = inVa ? 0.66 : 0.3;
            const sellCol = isPoc ? '#F59E0B' : `rgba(239, 83, 80, ${alpha})`;
            const buyCol = isPoc ? '#FBBF24' : `rgba(38, 166, 154, ${alpha})`;
            if (anchorMode === 'right_edge') {
              ctx.fillStyle = sellCol;
              ctx.fillRect(anchorX - totalW, yTop, sellW, barH);
              ctx.fillStyle = buyCol;
              ctx.fillRect(anchorX - buyW, yTop, buyW, barH);
            } else {
              ctx.fillStyle = buyCol;
              ctx.fillRect(anchorX, yTop, buyW, barH);
              ctx.fillStyle = sellCol;
              ctx.fillRect(anchorX + buyW, yTop, sellW, barH);
            }
          }
        }

        // VAH & VAL lines
        ctx.save();
        ctx.strokeStyle = styleMode === 'tpo' ? 'rgba(45,212,191,0.65)' : 'rgba(96,165,250,0.65)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        if (vahY !== null && vahY >= plotTop && vahY <= plotBottom) {
          ctx.beginPath();
          ctx.moveTo(clampedSpanStart, vahY);
          ctx.lineTo(clampedSpanEnd, vahY);
          ctx.stroke();
        }
        if (valY !== null && valY >= plotTop && valY <= plotBottom) {
          ctx.beginPath();
          ctx.moveTo(clampedSpanStart, valY);
          ctx.lineTo(clampedSpanEnd, valY);
          ctx.stroke();
        }
        ctx.restore();

        // POC Gold line & badge
        if (pocY !== null && pocY >= plotTop && pocY <= plotBottom) {
          ctx.save();
          ctx.strokeStyle = '#F59E0B';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 3]);
          ctx.beginPath();
          ctx.moveTo(clampedSpanStart, pocY);
          ctx.lineTo(clampedSpanEnd, pocY);
          ctx.stroke();
          ctx.restore();

          if (showLabels) {
            const labelStr = `${styleMode === 'delta' ? 'Δ-POC ' : styleMode === 'tpo' ? 'TPO ' : 'POC '}${pocPrice.toFixed(prec)}`;
            ctx.font = '700 9px system-ui, -apple-system, Roboto, sans-serif';
            const measuredW = typeof ctx.measureText === 'function' ? ctx.measureText(labelStr).width : labelStr.length * 5.6;
            const boxW = Math.min(Math.max(66, Math.ceil(measuredW) + 10), Math.max(72, bounds.width - 8));
            const boxX = Math.max(
              plotLeft + 4,
              Math.min(plotRight - boxW - 4, anchorMode === 'right_edge' ? plotRight - boxW - 4 : anchorX + 4),
            );
            const boxY = Math.max(plotTop + 2, Math.min(plotBottom - 16, pocY - 15));
            ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
            ctx.fillRect(boxX, boxY, boxW, 14);
            ctx.strokeStyle = '#F59E0B';
            ctx.lineWidth = 0.7;
            ctx.strokeRect(boxX, boxY, boxW, 14);
            ctx.fillStyle = '#FBBF24';
            ctx.fillText(labelStr, boxX + 5, boxY + 10);
          }
        }
      };

      const rightBarMaxW = Math.max(48, Math.min(115, bounds.width * 0.28));
      if (cfg.vrvp && computed.visibleStats) {
        drawHistogram(computed.visibleStats, 'right_edge', plotRight, rightBarMaxW, plotLeft, plotRight, 'volume', true);
      }
      if (cfg.vdp && computed.visibleStats) {
        drawHistogram(
          computed.visibleStats,
          cfg.vrvp ? 'left_edge' : 'right_edge',
          cfg.vrvp ? plotLeft : plotRight,
          Math.max(40, Math.min(95, bounds.width * 0.24)),
          plotLeft,
          plotRight,
          'delta',
          !cfg.vrvp,
        );
      }

      const drawSessionList = (
        groups: readonly SessionGroupComputed[],
        styleMode: 'volume' | 'tpo',
      ) => {
        for (let idx = 0; idx < groups.length; idx += 1) {
          const grp = groups[idx];
          const stats = styleMode === 'tpo' ? grp.tpoStats : grp.volStats;
          if (!stats) continue;
          const xFirst = toPlotX(grp.firstSec);
          const xLast = toPlotX(grp.lastSec);
          const startX = xFirst !== null ? Math.max(plotLeft, xFirst) : plotLeft;
          const endX = xLast !== null ? Math.min(plotRight, Math.max(startX + 24, xLast)) : plotRight;
          const maxW = Math.max(18, Math.min(86, (endX - startX) * 0.42));
          if (xFirst !== null && xFirst > plotLeft + 2 && xFirst < plotRight - 2) {
            ctx.save();
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
            ctx.lineWidth = 1;
            ctx.setLineDash([2, 3]);
            ctx.beginPath();
            ctx.moveTo(xFirst, plotTop);
            ctx.lineTo(xFirst, plotBottom);
            ctx.stroke();
            ctx.restore();
          }
          drawHistogram(
            stats,
            'left_edge',
            startX,
            maxW,
            startX,
            endX,
            styleMode,
            idx === groups.length - 1,
          );
        }
      };

      if (cfg.svp) drawSessionList(computed.dayGroups, 'volume');
      if (cfg.pvp) drawSessionList(computed.weekGroups, 'volume');
      if (cfg.tpo) drawSessionList(computed.dayGroups, 'tpo');

      if (cfg.developingLevels && computed.developingCurves.length > 0) {
        for (const curve of computed.developingCurves) {
          const strokeCurve = (
            selector: (p: { tSec: number; poc: number; vah: number; val: number }) => number,
            strokeStyle: string,
            lineWidth: number,
            dashed: boolean,
          ) => {
            ctx.save();
            ctx.strokeStyle = strokeStyle;
            ctx.lineWidth = lineWidth;
            if (dashed) ctx.setLineDash([3, 2]);
            ctx.beginPath();
            let started = false;
            for (const p of curve.points) {
              const x = toPlotX(p.tSec);
              const y = toPlotY(selector(p));
              if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
              if (!started) {
                ctx.moveTo(x, y);
                started = true;
              } else {
                ctx.lineTo(x, y);
              }
            }
            if (started) ctx.stroke();
            ctx.restore();
          };
          strokeCurve((p) => p.vah, 'rgba(56,189,248,0.75)', 1.1, true);
          strokeCurve((p) => p.val, 'rgba(56,189,248,0.75)', 1.1, true);
          strokeCurve((p) => p.poc, '#F59E0B', 1.8, false);
        }
      }

      ctx.restore();
    };

    const scheduleDrawRef = useRef<() => void>(() => {});
    scheduleDrawRef.current = () => {
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        drawCanvas();
        return;
      }
      if (rafIdRef.current !== null) return;
      rafIdRef.current = window.requestAnimationFrame(() => {
        rafIdRef.current = null;
        drawCanvas();
      });
    };

    useEffect(() => {
      scheduleDrawRef.current();
    }, [controller, candles, config, pricePrecision, provider, anyEnabled]);

    useEffect(() => {
      if (!controller || !anyEnabled) {
        scheduleDrawRef.current();
        return;
      }
      const unsubPaint = controller.subscribeAfterPaint(() => {
        scheduleDrawRef.current();
      });
      const unsubRange = !controller.hasAfterPaintSupport?.()
        ? controller.subscribeVisibleRangeChange(() => {
            scheduleDrawRef.current();
          })
        : () => {};
      return () => {
        unsubPaint();
        unsubRange();
        if (rafIdRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
      };
    }, [controller, anyEnabled]);

    // Release GPU canvas backing store cleanly on unmount
    useEffect(() => {
      return () => {
        const c = canvasRef.current;
        if (c) {
          c.width = 0;
          c.height = 0;
        }
        computeCacheRef.current = null;
        lastDrawnSigRef.current = '';
      };
    }, []);

    if (!controller || !anyEnabled || candles.length < 3) return null;

    return (
      <canvas
        ref={canvasRef}
        data-testid="mobile-volume-profile-overlay"
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          zIndex: 7,
          pointerEvents: 'none',
        }}
      />
    );
  },
);
