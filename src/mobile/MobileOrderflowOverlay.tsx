import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import type { CanonicalCandle, FootprintCandle, Timeframe } from '../types/market';
import { DEFAULT_ORDERFLOW_MARKERS_SETTINGS } from '../types/market';
import {
  computeAtasOrderflowTrio,
  type AtasOrderflowTrioResult,
} from '../chart-engine/atas-orderflow-trio';
import { isForexInstrument } from '../utils/orderflowTarget';
import { fetchCloudFootprintArchive } from '../services/cloudTickArchiveClient';

export interface MobileOrderflowOverlayProps {
  controller: CandlestickChartController | null;
  candles: readonly CanonicalCandle[];
  instrumentId: string;
  symbol: string;
  provider: string;
  timeframe: Timeframe;
  showFootprint: boolean;
  showHvnProfile?: boolean;
  showImbalanceLevels?: boolean;
  showHeavyAbsorption?: boolean;
  isLight?: boolean;
  pricePrecision?: number;
  /** Optional preloaded cloud footprint bars (used by tests or parent cache) */
  initialCloudFootprint?: readonly FootprintCandle[];
}

export interface MobileFootprintLevel {
  price: number;
  bid: number;
  ask: number;
  total: number;
}

export interface MobileFootprintBarView {
  openTimeMs: number;
  step: number;
  pocPrice: number;
  totalBid: number;
  totalAsk: number;
  delta: number;
  isEstimated: boolean;
  levels: MobileFootprintLevel[];
}

const MOBILE_FP_MAX_LEVELS = 8;
const MOBILE_FP_FONT = "'Inter', 'Segoe UI', -apple-system, Roboto, sans-serif";
const EMPTY_ATAS_TRIO: AtasOrderflowTrioResult = {
  hvnZones: [],
  imbalanceLevels: [],
  absorptionCircles: [],
};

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

function formatCompactFpValue(qty: number): string {
  if (!Number.isFinite(qty) || qty <= 0) return '0';
  if (qty >= 1_000_000) return `${(qty / 1_000_000).toFixed(1)}M`;
  if (qty >= 1_000) return `${(qty / 1_000).toFixed(1)}K`;
  if (qty >= 100) return `${Math.round(qty)}`;
  if (qty >= 10) return qty.toFixed(1);
  return qty.toFixed(2);
}

function syncCanvasPlotRect(
  canvas: HTMLCanvasElement | null,
  bounds: { left: number; top: number; width: number; height: number },
): { cssW: number; cssH: number } {
  const cssW = Math.max(1, Math.round(bounds.width));
  const cssH = Math.max(1, Math.round(bounds.height));
  if (!canvas) return { cssW, cssH };
  const leftPx = `${Math.round(bounds.left)}px`;
  const topPx = `${Math.round(bounds.top)}px`;
  const widthPx = `${cssW}px`;
  const heightPx = `${cssH}px`;
  if (canvas.style.left !== leftPx) canvas.style.left = leftPx;
  if (canvas.style.top !== topPx) canvas.style.top = topPx;
  if (canvas.style.width !== widthPx) canvas.style.width = widthPx;
  if (canvas.style.height !== heightPx) canvas.style.height = heightPx;
  canvas.dataset.plotAligned = 'true';
  return { cssW, cssH };
}

/**
 * Pure helper: builds compact quantized Bid×Ask levels for a single candle on Mobile.
 * Uses exact 30-day Cloud Footprint Archive levels when present; otherwise falls back to
 * an OHLCV / taker-buy volume split across 5–8 clean price levels (`isEstimated = true`).
 */
export function buildMobileFootprintBar(
  candle: CanonicalCandle,
  exactBar?: FootprintCandle | null,
): MobileFootprintBarView | null {
  if (exactBar && Array.isArray(exactBar.levels) && exactBar.levels.length > 0) {
    let pocPrice = exactBar.levels[0].priceLevel;
    let maxVol = -1;
    const levels: MobileFootprintLevel[] = [];
    for (let i = 0; i < exactBar.levels.length; i += 1) {
      const lv = exactBar.levels[i];
      if (!Number.isFinite(lv.priceLevel) || lv.priceLevel <= 0) continue;
      const bid = Math.max(0, lv.bidVolume || 0);
      const ask = Math.max(0, lv.askVolume || 0);
      const total = Math.max(0, lv.totalVolume || bid + ask);
      if (total <= 0) continue;
      if (total > maxVol) {
        maxVol = total;
        pocPrice = lv.priceLevel;
      }
      levels.push({ price: lv.priceLevel, bid, ask, total });
    }
    if (levels.length > 0) {
      const sorted = levels.sort((a, b) => a.price - b.price);
      let step = exactBar.tickSize > 0 ? exactBar.tickSize : 0;
      if (sorted.length >= 2) {
        const span = sorted[sorted.length - 1].price - sorted[0].price;
        if (span > 0) step = Math.max(step, span / Math.max(1, sorted.length - 1));
      }
      if (!(step > 0)) step = Math.max(1e-6, (candle.high - candle.low) / Math.max(1, sorted.length));
      return {
        openTimeMs: candle.openTimeMs,
        step,
        pocPrice,
        totalBid: exactBar.totalBidVolume,
        totalAsk: exactBar.totalAskVolume,
        delta: exactBar.candleDelta,
        isEstimated: Boolean(exactBar.isEstimated),
        levels: sorted,
      };
    }
  }

  if (
    !Number.isFinite(candle.open) ||
    !Number.isFinite(candle.high) ||
    !Number.isFinite(candle.low) ||
    !Number.isFinite(candle.close) ||
    !(candle.high > 0) ||
    !(candle.low > 0)
  ) {
    return null;
  }

  const totalVol = Math.max(0, Number.isFinite(candle.volume) ? candle.volume : 0);
  if (totalVol <= 0) return null;

  const range = Math.max(candle.high - candle.low, candle.close * 1e-5);
  const rows = range > 0 ? Math.min(MOBILE_FP_MAX_LEVELS, 6) : 1;
  const step = range / rows;
  const rawBuyVol =
    typeof candle.buyVolume === 'number' && Number.isFinite(candle.buyVolume) && candle.buyVolume >= 0
      ? candle.buyVolume
      : typeof candle.sellVolume === 'number' &&
          Number.isFinite(candle.sellVolume) &&
          candle.sellVolume >= 0 &&
          candle.sellVolume <= totalVol * 1.05
        ? Math.max(0, totalVol - candle.sellVolume)
        : (candle as { takerBuyBaseVolume?: number }).takerBuyBaseVolume;
  const takerBuy =
    typeof rawBuyVol === 'number' &&
    Number.isFinite(rawBuyVol) &&
    rawBuyVol >= 0 &&
    rawBuyVol <= totalVol * 1.05
      ? Math.min(totalVol, rawBuyVol)
      : null;
  const bodyTop = Math.max(candle.open, candle.close);
  const bodyBot = Math.min(candle.open, candle.close);
  const closePos = Math.max(0, Math.min(1, (candle.close - candle.low) / range));
  const baseAskShare =
    takerBuy !== null
      ? takerBuy / totalVol
      : candle.close >= candle.open
        ? 0.52 + closePos * 0.28
        : 0.2 + closePos * 0.28;

  const weights: number[] = [];
  let weightSum = 0;
  for (let i = 0; i < rows; i += 1) {
    const mid = candle.low + (i + 0.5) * step;
    const inBody = mid >= bodyBot && mid <= bodyTop;
    const w = inBody ? 1.65 : 0.75;
    weights.push(w);
    weightSum += w;
  }

  const levels: MobileFootprintLevel[] = [];
  let pocPrice = candle.close;
  let maxVol = -1;
  let totalAsk = 0;
  let totalBid = 0;
  for (let i = 0; i < rows; i += 1) {
    const price = candle.low + (i + 0.5) * step;
    const levelVol = (totalVol * weights[i]) / Math.max(1e-9, weightSum);
    const frac = rows > 1 ? i / (rows - 1) : 0.5;
    const localAskShare = Math.max(0.08, Math.min(0.92, baseAskShare + (frac - 0.5) * 0.14));
    const ask = levelVol * localAskShare;
    const bid = Math.max(0, levelVol - ask);
    totalAsk += ask;
    totalBid += bid;
    if (levelVol > maxVol) {
      maxVol = levelVol;
      pocPrice = price;
    }
    levels.push({ price, bid, ask, total: levelVol });
  }

  return {
    openTimeMs: candle.openTimeMs,
    step,
    pocPrice,
    totalBid,
    totalAsk,
    delta: totalAsk - totalBid,
    isEstimated: true,
    levels,
  };
}

export const MobileOrderflowOverlay: React.FC<MobileOrderflowOverlayProps> = memo(
  function MobileOrderflowOverlay({
    controller,
    candles,
    instrumentId,
    symbol: _symbol,
    provider,
    timeframe,
    showFootprint,
    showHvnProfile = false,
    showImbalanceLevels = false,
    showHeavyAbsorption = false,
    isLight = false,
    pricePrecision: _pricePrecision = 2,
    initialCloudFootprint,
  }) {
    const fpCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const mountedCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const rafIdRef = useRef<number | null>(null);
    const lastViewportSigRef = useRef<string>('');
    const fpBarCacheRef = useRef<
      Map<number, { vol: number; close: number; fpUpdated: number; view: MobileFootprintBarView | null }>
    >(new Map());
    const atasMemoRef = useRef<{
      key: string;
      computedAtMs: number;
      result: AtasOrderflowTrioResult;
    }>({ key: '', computedAtMs: 0, result: EMPTY_ATAS_TRIO });

    const anyAtasTrio = Boolean(showHvnProfile || showImbalanceLevels || showHeavyAbsorption);
    const anyOverlayActive = Boolean(showFootprint || anyAtasTrio);
    const hasMinCandles = candles.length >= 2;

    const isForex = useMemo(() => {
      if (isForexInstrument({ dataProvider: provider }, instrumentId)) return true;
      const upProv = String(provider || '').trim().toUpperCase();
      const upId = String(instrumentId || '').trim().toUpperCase();
      if (
        upProv === 'EXNESS' ||
        upProv === 'EXNESS_API' ||
        upProv === 'SWISSQUOTE' ||
        upProv === 'DUKASCOPY' ||
        upProv === 'FOREX'
      ) {
        return true;
      }
      return upId.startsWith('EXNESS:') || upId.startsWith('SWISSQUOTE:') || upId.startsWith('DUKASCOPY:');
    }, [instrumentId, provider]);

    const fpOwnerKey = `${instrumentId}::${timeframe}`;
    const [cloudFpState, setCloudFpState] = useState<{
      owner: string;
      candles: FootprintCandle[];
    }>(() => ({
      owner: fpOwnerKey,
      candles: initialCloudFootprint ? [...initialCloudFootprint] : [],
    }));

    useEffect(() => {
      fpBarCacheRef.current.clear();
      if (initialCloudFootprint) {
        setCloudFpState({ owner: fpOwnerKey, candles: [...initialCloudFootprint] });
      } else if (isForex) {
        setCloudFpState((prev) => (prev.candles.length > 0 ? { owner: fpOwnerKey, candles: [] } : prev));
      }
    }, [initialCloudFootprint, fpOwnerKey, isForex]);

    // Fetch 30-day Cloud Footprint Archive for Mobile Footprint / ATAS Trio
    const hasOverlayCandles = candles.length > 0;
    const earliestCandleMs = candles.length > 0 ? candles[0].openTimeMs : 0;
    useEffect(() => {
      if (!anyOverlayActive || isForex || !instrumentId || initialCloudFootprint || !hasOverlayCandles) return;
      const sample = candles[candles.length - 1];
      if (sample?.instrumentId && sample.instrumentId.toUpperCase() !== instrumentId.toUpperCase()) return;
      if (sample?.timeframe && sample.timeframe !== timeframe) return;
      let cancelled = false;
      const latestMs = candles.length > 0 ? candles[candles.length - 1].openTimeMs : Date.now();
      const earliestMs = earliestCandleMs > 0 ? earliestCandleMs : latestMs - 7 * 86_400_000;
      void fetchCloudFootprintArchive({
        instrumentId,
        timeframe,
        startTimeMs: earliestMs,
        endTimeMs: latestMs + 60_000,
        limit: 200,
      }).then((res) => {
        if (!cancelled) {
          setCloudFpState({ owner: fpOwnerKey, candles: res.candles });
        }
      });
      return () => {
        cancelled = true;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [anyOverlayActive, isForex, instrumentId, timeframe, fpOwnerKey, hasOverlayCandles, earliestCandleMs, initialCloudFootprint]);

    const activeCloudFpMap = useMemo(() => {
      const m = new Map<number, FootprintCandle>();
      if (cloudFpState.owner !== fpOwnerKey) return m;
      for (let i = 0; i < cloudFpState.candles.length; i += 1) {
        const c = cloudFpState.candles[i];
        m.set(c.candleOpenMs, c);
      }
      return m;
    }, [cloudFpState, fpOwnerKey]);

    // Cache ATAS Trio across 120Hz pan/zoom & throttle intra-bar live tick churn (recomputes immediately on bar rollover/toggle)
    const cachedAtasTrio = useMemo(() => {
      if (!anyAtasTrio || candles.length < 5) return EMPTY_ATAS_TRIO;
      const sample = candles[candles.length - 1];
      if (sample?.instrumentId && instrumentId && sample.instrumentId.toUpperCase() !== instrumentId.toUpperCase()) {
        return EMPTY_ATAS_TRIO;
      }
      if (sample?.timeframe && sample.timeframe !== timeframe) {
        return EMPTY_ATAS_TRIO;
      }
      const winSlice = candles.length > 600 ? candles.slice(candles.length - 600) : candles;
      const firstMs = winSlice[0].openTimeMs;
      const lastBar = winSlice[winSlice.length - 1];
      const structuralKey = `${fpOwnerKey}:${winSlice.length}:${firstMs}:${lastBar.openTimeMs}:${lastBar.isComplete ? 1 : 0}:${activeCloudFpMap.size}:${showHvnProfile ? 1 : 0}:${showImbalanceLevels ? 1 : 0}:${showHeavyAbsorption ? 1 : 0}`;
      const now = Date.now();
      if (
        atasMemoRef.current.key === structuralKey &&
        now - atasMemoRef.current.computedAtMs < 950
      ) {
        return atasMemoRef.current.result;
      }
      const next = computeAtasOrderflowTrio({
        candles: winSlice,
        footprintMap: activeCloudFpMap.size > 0 ? activeCloudFpMap : null,
        settings: {
          ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
          hvnProfileEnabled: Boolean(showHvnProfile),
          imbalanceLevelsEnabled: Boolean(showImbalanceLevels),
          heavyAbsorptionEnabled: Boolean(showHeavyAbsorption),
        },
      });
      atasMemoRef.current = { key: structuralKey, computedAtMs: now, result: next };
      return next;
    }, [
      anyAtasTrio,
      candles,
      instrumentId,
      timeframe,
      fpOwnerKey,
      activeCloudFpMap,
      showHvnProfile,
      showImbalanceLevels,
      showHeavyAbsorption,
    ]);

    const latestRef = useRef({
      controller,
      candles,
      showFootprint,
      showHvnProfile,
      showImbalanceLevels,
      showHeavyAbsorption,
      isLight,
      isForex,
      activeCloudFpMap,
      cachedAtasTrio,
    });
    latestRef.current = {
      controller,
      candles,
      showFootprint,
      showHvnProfile,
      showImbalanceLevels,
      showHeavyAbsorption,
      isLight,
      isForex,
      activeCloudFpMap,
      cachedAtasTrio,
    };

    const drawAll = () => {
      const {
        controller: ctrl,
        candles: barList,
        showFootprint: fpOn,
        showHvnProfile: hvnOn,
        showImbalanceLevels: imbOn,
        showHeavyAbsorption: absOn,
        isLight: lightMode,
        isForex: forexDisabled,
        activeCloudFpMap: fpMap,
        cachedAtasTrio: trio,
      } = latestRef.current;

      const fpCanvas = fpCanvasRef.current;

      const clearCanvas = (c: HTMLCanvasElement | null) => {
        if (!c) return;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, c.width, c.height);
        }
      };

      if (!ctrl || barList.length < 2) {
        clearCanvas(fpCanvas);
        return;
      }

      const bounds = ctrl.getPlotAreaBounds();
      if (bounds.width <= 10 || bounds.height <= 10) return;

      const { cssW: plotW, cssH: plotH } = syncCanvasPlotRect(fpCanvas, bounds);

      if (fpCanvas) {
        const shouldDrawFp = fpOn && !forexDisabled;
        const shouldDrawAtas = hvnOn || imbOn || absOn;
        if (!shouldDrawFp && !shouldDrawAtas) {
          fpCanvas.dataset.footprintBars = '0';
          fpCanvas.dataset.footprintLod = 'off';
          clearCanvas(fpCanvas);
        } else {
          const dpr = Math.max(1, Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1));
          const devW = Math.round(plotW * dpr);
          const devH = Math.round(plotH * dpr);
          if (fpCanvas.width !== devW) fpCanvas.width = devW;
          if (fpCanvas.height !== devH) fpCanvas.height = devH;
          const ctx = fpCanvas.getContext('2d');
          if (ctx) {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, devW, devH);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            const maxIdx = barList.length - 1;
            const range = ctrl.getSourceCandleVisibleRange?.() ?? ctrl.getVisibleLogicalRange();
            if (range && Number.isFinite(range.from) && Number.isFinite(range.to)) {
              if (Math.floor(range.from) > maxIdx + 2 || Math.ceil(range.to) < -2) {
                fpCanvas.dataset.footprintBars = '0';
                return;
              }
            }
            const fromIdx =
              range && Number.isFinite(range.from)
                ? Math.max(0, Math.min(maxIdx, Math.floor(range.from) - 1))
                : Math.max(0, barList.length - 60);
            const toIdx =
              range && Number.isFinite(range.to)
                ? Math.max(0, Math.min(maxIdx, Math.ceil(range.to) + 1))
                : maxIdx;
            if (fromIdx > toIdx) {
              fpCanvas.dataset.footprintBars = '0';
              return;
            }

            if (shouldDrawFp) {
              const visibleCount = Math.max(1, toIdx - fromIdx + 1);
              const logicalSpan =
                range && Number.isFinite(range.from) && Number.isFinite(range.to)
                  ? Math.max(visibleCount, range.to - range.from)
                  : visibleCount;
              const fallbackSpacing = plotW / Math.max(1, logicalSpan);
              const cullPad = Math.max(40, fallbackSpacing);

              const visibleBars: Array<{ bar: CanonicalCandle; x: number; fp: MobileFootprintBarView }> = [];
              let maxAbsDelta = 1;
              const barCache = fpBarCacheRef.current;

              for (let i = fromIdx; i <= toIdx; i += 1) {
                const bar = barList[i];
                const x = ctrl.timeToCoordinate(Math.floor(bar.openTimeMs / 1000));
                if (x === null || x < -cullPad || x > plotW + cullPad) continue;
                const exact = fpMap.get(bar.openTimeMs) ?? null;
                const fpUpd = exact?.updatedAtMs ?? 0;
                const cached = barCache.get(bar.openTimeMs);
                let fp: MobileFootprintBarView | null;
                if (
                  cached &&
                  cached.vol === bar.volume &&
                  cached.close === bar.close &&
                  cached.fpUpdated === fpUpd
                ) {
                  fp = cached.view;
                } else {
                  fp = buildMobileFootprintBar(bar, exact);
                  if (barCache.size > 400) barCache.clear();
                  barCache.set(bar.openTimeMs, { vol: bar.volume, close: bar.close, fpUpdated: fpUpd, view: fp });
                }
                if (!fp) continue;
                maxAbsDelta = Math.max(maxAbsDelta, Math.abs(fp.delta));
                visibleBars.push({ bar, x, fp });
              }

              // Measure real pixel pitch between adjacent visible candles so right-whitespace / short histories
              // never inflate barSpacing and cause overlapping detailed footprint ladders on mobile screens.
              let measuredSpacing = Number.POSITIVE_INFINITY;
              for (let k = 1; k < visibleBars.length; k += 1) {
                const dx = Math.abs(visibleBars[k].x - visibleBars[k - 1].x);
                if (dx > 0.5 && dx < measuredSpacing) {
                  measuredSpacing = dx;
                }
              }
              const barSpacing = Number.isFinite(measuredSpacing) ? measuredSpacing : fallbackSpacing;
              const isDetailedLod = barSpacing >= 26;
              fpCanvas.dataset.footprintLod = isDetailedLod ? 'detailed' : 'summary';
              fpCanvas.dataset.footprintBars = String(visibleBars.length);

              ctx.save();
              ctx.beginPath();
              ctx.rect(0, 0, plotW, plotH);
              ctx.clip();

              if (isDetailedLod) {
                const halfCellW = Math.max(11, Math.min(28, barSpacing * 0.44));
                const showNumbers = barSpacing >= 38;
                const fontSize = barSpacing >= 56 ? 9 : 8;
                const bidTextCol = lightMode ? '#991B1B' : 'rgba(254, 202, 202, 0.95)';
                const askTextCol = lightMode ? '#065F46' : 'rgba(187, 247, 208, 0.95)';
                const deltaPosCol = lightMode ? '#047857' : '#4ADE80';
                const deltaNegCol = lightMode ? '#B91C1C' : '#F87171';
                ctx.font = `600 ${fontSize}px ${MOBILE_FP_FONT}`;
                ctx.textBaseline = 'middle';

                for (let b = 0; b < visibleBars.length; b += 1) {
                  const { bar, x, fp } = visibleBars[b];
                  let barMaxLevel = 1;
                  for (let k = 0; k < fp.levels.length; k += 1) {
                    if (fp.levels[k].total > barMaxLevel) barMaxLevel = fp.levels[k].total;
                  }

                  for (let k = 0; k < fp.levels.length; k += 1) {
                    const lv = fp.levels[k];
                    const yTop = ctrl.priceToCoordinate(lv.price + fp.step * 0.45);
                    const yBot = ctrl.priceToCoordinate(lv.price - fp.step * 0.45);
                    if (yTop === null || yBot === null) continue;
                    const cellTop = Math.min(yTop, yBot);
                    const cellH = Math.max(7, Math.min(18, Math.abs(yBot - yTop)));
                    if (cellTop + cellH < 0 || cellTop > plotH) continue;

                    const intensity = Math.max(0.16, Math.min(0.75, lv.total / barMaxLevel));
                    const isPoc = Math.abs(lv.price - fp.pocPrice) <= fp.step * 0.25;
                    const buyDom = lv.ask >= lv.bid;
                    const bidImb = lv.bid > Math.max(1e-9, lv.ask) * 2.5;
                    const askImb = lv.ask > Math.max(1e-9, lv.bid) * 2.5;

                    ctx.fillStyle = buyDom
                      ? `rgba(16, 185, 129, ${(intensity * (lightMode ? 0.30 : 0.42)).toFixed(2)})`
                      : `rgba(244, 63, 94, ${(intensity * (lightMode ? 0.30 : 0.42)).toFixed(2)})`;
                    ctx.fillRect(x - halfCellW, cellTop, halfCellW * 2, cellH - 1);

                    if (isPoc) {
                      ctx.strokeStyle = lightMode ? 'rgba(217, 119, 6, 0.95)' : 'rgba(250, 204, 21, 0.95)';
                      ctx.lineWidth = 1.25;
                      ctx.strokeRect(x - halfCellW + 0.5, cellTop + 0.5, halfCellW * 2 - 1, cellH - 2);
                    }

                    if (showNumbers && cellH >= 8.5) {
                      const midY = cellTop + cellH * 0.5;
                      ctx.textAlign = 'right';
                      ctx.fillStyle = bidImb ? (lightMode ? '#DC2626' : '#FCA5A5') : bidTextCol;
                      ctx.fillText(formatCompactFpValue(lv.bid), x - 2, midY);

                      ctx.textAlign = 'left';
                      ctx.fillStyle = askImb ? (lightMode ? '#059669' : '#86EFAC') : askTextCol;
                      ctx.fillText(formatCompactFpValue(lv.ask), x + 2, midY);
                    }
                  }

                  const yLow = ctrl.priceToCoordinate(bar.low);
                  if (yLow !== null && yLow < plotH - 12) {
                    const deltaLabel = `${fp.delta >= 0 ? '+' : '-'}${formatCompactFpValue(Math.abs(fp.delta))}`;
                    ctx.textAlign = 'center';
                    ctx.fillStyle = fp.delta >= 0 ? deltaPosCol : deltaNegCol;
                    ctx.fillText(deltaLabel, x, Math.min(plotH - 8, yLow + 10));
                  }
                }
              } else {
                const deltaBaselineY = plotH - 4;
                const maxDeltaBarH = Math.min(22, plotH * 0.12);
                for (let b = 0; b < visibleBars.length; b += 1) {
                  const { x, fp } = visibleBars[b];
                  const pocY = ctrl.priceToCoordinate(fp.pocPrice);
                  if (pocY !== null && pocY >= 0 && pocY <= plotH) {
                    const tickW = Math.max(3, Math.min(9, barSpacing * 0.6));
                    ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
                    ctx.lineWidth = 1.5;
                    ctx.beginPath();
                    ctx.moveTo(x - tickW * 0.5, pocY);
                    ctx.lineTo(x + tickW * 0.5, pocY);
                    ctx.stroke();
                  }
                  const normDelta = Math.min(1, Math.abs(fp.delta) / maxAbsDelta);
                  const barH = Math.max(2, normDelta * maxDeltaBarH);
                  const barW = Math.max(2, Math.min(8, barSpacing * 0.55));
                  ctx.fillStyle = fp.delta >= 0 ? 'rgba(34, 197, 94, 0.72)' : 'rgba(239, 68, 68, 0.72)';
                  ctx.fillRect(x - barW * 0.5, deltaBaselineY - barH, barW, barH);
                }
              }
              ctx.restore();
            } else {
              fpCanvas.dataset.footprintBars = '0';
              fpCanvas.dataset.footprintLod = 'off';
            }

            // 2. Mobile ATAS Orderflow Trio (Full Desktop Visual Parity + Light-Mode Contrast + Cull Guards)
            if (shouldDrawAtas && barList.length >= 5) {
              const minVisSec = Math.floor(barList[fromIdx].openTimeMs / 1000);
              const maxVisSec = Math.floor(barList[toIdx].openTimeMs / 1000);
              const visSpanSec = Math.max(1, maxVisSec - minVisSec);
              const visStartX = ctrl.timeToCoordinate(minVisSec);
              const visEndX = ctrl.timeToCoordinate(maxVisSec);

              const resolveX = (sec: number): number | null => {
                const direct = ctrl.timeToCoordinate(sec);
                if (direct !== null && Number.isFinite(direct)) return direct;
                if (sec <= minVisSec) return 0;
                if (sec >= maxVisSec) return plotW;
                if (visStartX !== null && visEndX !== null) {
                  return visStartX + ((sec - minVisSec) / visSpanSec) * (visEndX - visStartX);
                }
                return null;
              };

              ctx.save();
              ctx.beginPath();
              ctx.rect(0, 0, plotW, plotH);
              ctx.clip();

              // 2a. HVN Profile — Rounded Two-Tone Split Bars + Scaled Band Height + MeasureText Fit
              if (hvnOn && trio.hvnZones.length > 0) {
                ctx.font = `700 9px ${MOBILE_FP_FONT}`;
                ctx.textBaseline = 'middle';
                const labelCol = lightMode ? '#0F172A' : '#F8FAFC';
                for (let i = 0; i < trio.hvnZones.length; i += 1) {
                  const z = trio.hvnZones[i];
                  if (z.endTimeSec !== null && z.endTimeSec < minVisSec) continue;
                  if (z.startTimeSec > maxVisSec) continue;
                  const sx = resolveX(z.startTimeSec);
                  const ex = z.endTimeSec !== null ? resolveX(z.endTimeSec) : plotW;
                  if (sx === null || ex === null) continue;
                  if (ex <= 0 || sx >= plotW) continue;

                  const x1 = Math.max(0, sx);
                  const x2 = Math.min(plotW, z.mitigated ? Math.max(x1 + 2, ex) : Math.max(x1 + 14, ex));
                  const barW = x2 - x1;
                  if (barW <= 0) continue;

                  const yTopRaw = ctrl.priceToCoordinate(z.priceHigh);
                  const yBotRaw = ctrl.priceToCoordinate(z.priceLow);
                  const ym = ctrl.priceToCoordinate(z.centerPrice);
                  if (ym === null) continue;
                  const rawH = yTopRaw !== null && yBotRaw !== null ? Math.abs(yBotRaw - yTopRaw) : 14;
                  const bh = Math.max(12, Math.min(20, rawH));
                  const yTop = ym - bh * 0.5;
                  if (yTop + bh < -10 || yTop > plotH + 10) continue;

                  const isBuy = z.dominantSide === 'BUY';
                  const domFrac = Math.max(0.5, Math.min(1, z.dominantPct / 100));
                  const splitX = x1 + barW * domFrac;

                  ctx.save();
                  ctx.beginPath();
                  drawRoundedRect(ctx, x1, yTop, barW, bh, 2.5);
                  if (typeof ctx.clip === 'function') {
                    ctx.clip();
                    const showSplit = barW > 38 && z.dominantPct < 99;
                    ctx.fillStyle = isBuy
                      ? z.mitigated
                        ? (lightMode ? 'rgba(59,130,246,0.13)' : 'rgba(59,130,246,0.18)')
                        : (lightMode ? 'rgba(59,130,246,0.24)' : 'rgba(59,130,246,0.34)')
                      : z.mitigated
                        ? (lightMode ? 'rgba(217,119,6,0.13)' : 'rgba(217,119,6,0.18)')
                        : (lightMode ? 'rgba(217,119,6,0.24)' : 'rgba(217,119,6,0.34)');
                    ctx.fillRect(x1, yTop, showSplit ? Math.max(1, splitX - x1) : barW, bh);
                    if (showSplit) {
                      ctx.fillStyle = isBuy
                        ? (z.mitigated ? 'rgba(217,119,6,0.14)' : 'rgba(217,119,6,0.28)')
                        : (z.mitigated ? 'rgba(59,130,246,0.14)' : 'rgba(59,130,246,0.28)');
                      ctx.fillRect(splitX, yTop, Math.max(1, x2 - splitX), bh);
                    }
                  } else {
                    ctx.fillStyle = isBuy ? 'rgba(59,130,246,0.28)' : 'rgba(217,119,6,0.28)';
                    ctx.fill();
                  }
                  ctx.restore();

                  ctx.strokeStyle = isBuy
                    ? (z.mitigated ? 'rgba(59,130,246,0.35)' : 'rgba(59,130,246,0.75)')
                    : (z.mitigated ? 'rgba(217,119,6,0.35)' : 'rgba(217,119,6,0.75)');
                  ctx.lineWidth = z.mitigated ? 0.75 : 1.05;
                  ctx.beginPath();
                  drawRoundedRect(ctx, x1, yTop, barW, bh, 2.5);
                  ctx.stroke();

                  const lw = ctx.measureText(z.label).width;
                  if (barW >= lw + 10) {
                    ctx.textAlign = 'right';
                    ctx.fillStyle = labelCol;
                    ctx.fillText(z.label, x2 - 5, ym + 0.5);
                  }
                }
              }

              // 2b. Imbalance Levels — Glowing Rays + High-Contrast Pill Badges + Collision Avoidance
              if (imbOn && trio.imbalanceLevels.length > 0) {
                ctx.font = `700 8px ${MOBILE_FP_FONT}`;
                ctx.textBaseline = 'middle';
                const pillBg = lightMode ? 'rgba(255,255,255,0.95)' : 'rgba(10,14,22,0.88)';
                const placedTags: Array<{ x: number; w: number; y: number }> = [];

                for (let i = 0; i < trio.imbalanceLevels.length; i += 1) {
                  const lv = trio.imbalanceLevels[i];
                  if (lv.endTimeSec !== null && lv.endTimeSec < minVisSec) continue;
                  if (lv.startTimeSec > maxVisSec) continue;
                  const sx = resolveX(lv.startTimeSec);
                  const ex = lv.endTimeSec !== null ? resolveX(lv.endTimeSec) : plotW;
                  if (sx === null || ex === null) continue;
                  if (ex <= 0 || sx >= plotW) continue;

                  const x1 = Math.max(0, sx);
                  const x2 = Math.min(plotW, lv.mitigated ? Math.max(x1 + 2, ex) : Math.max(x1 + 12, ex));
                  if (x2 <= x1) continue;

                  const y = ctrl.priceToCoordinate(lv.price);
                  if (y === null || y < -14 || y > plotH + 14) continue;

                  const isBuy = lv.side === 'BUY';
                  const ribH = lv.mitigated ? 2.5 : 4;
                  ctx.fillStyle = isBuy
                    ? (lv.mitigated ? 'rgba(16,185,129,0.10)' : 'rgba(16,185,129,0.22)')
                    : (lv.mitigated ? 'rgba(239,68,68,0.10)' : 'rgba(239,68,68,0.22)');
                  ctx.fillRect(x1, y - ribH * 0.5, x2 - x1, ribH);

                  ctx.strokeStyle = isBuy
                    ? (lv.mitigated ? 'rgba(16,185,129,0.48)' : '#10B981')
                    : (lv.mitigated ? 'rgba(239,68,68,0.48)' : '#EF4444');
                  ctx.lineWidth = lv.mitigated ? 0.85 : 1.35;
                  ctx.beginPath();
                  ctx.moveTo(x1, y);
                  ctx.lineTo(x2, y);
                  ctx.stroke();

                  const tw = ctx.measureText(lv.label).width;
                  const bw = tw + 8;
                  if (x1 > plotW - bw - 3 && x2 - x1 < bw) continue;
                  const tagX = Math.max(2, Math.min(plotW - bw - 3, x1 + 3));
                  let tagY = isBuy ? Math.min(plotH - 9, y + 9) : Math.max(9, y - 9);
                  for (let attempt = 0; attempt < 3; attempt += 1) {
                    const collides = placedTags.some(
                      (pt) => Math.abs(pt.y - tagY) < 12 && tagX < pt.x + pt.w + 3 && tagX + bw + 3 > pt.x,
                    );
                    if (!collides) break;
                    tagY = isBuy ? Math.min(plotH - 9, tagY + 13) : Math.max(9, tagY - 13);
                  }
                  placedTags.push({ x: tagX, w: bw, y: tagY });

                  ctx.fillStyle = pillBg;
                  ctx.strokeStyle = isBuy
                    ? (lv.mitigated ? 'rgba(16,185,129,0.42)' : 'rgba(16,185,129,0.82)')
                    : (lv.mitigated ? 'rgba(239,68,68,0.42)' : 'rgba(239,68,68,0.82)');
                  ctx.lineWidth = 0.85;
                  ctx.beginPath();
                  drawRoundedRect(ctx, tagX, tagY - 6, bw, 12, 3);
                  ctx.fill();
                  ctx.stroke();

                  ctx.textAlign = 'center';
                  ctx.fillStyle = lightMode
                    ? (isBuy ? '#047857' : '#B91C1C')
                    : (isBuy ? '#10B981' : '#EF4444');
                  ctx.fillText(lv.label, tagX + bw * 0.5, tagY + 0.5);
                }
              }

              // 2c. Heavy Absorption — Glowing Wick Circles + Confluence Outer Halo Ring + Adaptive Radius
              if (absOn && trio.absorptionCircles.length > 0) {
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                for (let i = 0; i < trio.absorptionCircles.length; i += 1) {
                  const ab = trio.absorptionCircles[i];
                  if (ab.timeSec < minVisSec || ab.timeSec > maxVisSec) continue;
                  const x = ctrl.timeToCoordinate(ab.timeSec);
                  const y = ctrl.priceToCoordinate(ab.price);
                  if (x === null || y === null || x < -26 || x > plotW + 26 || y < -26 || y > plotH + 26) continue;

                  const isBuyAbs = ab.side === 'BUY_ABSORPTION';
                  const baseR = Math.round(9.5 + ab.intensity * 6);
                  ctx.font = `800 8px ${MOBILE_FP_FONT}`;
                  const textW = ctx.measureText(ab.label).width;
                  const r = Math.min(22, Math.max(baseR, Math.ceil(textW * 0.5 + 3.5)));

                  ctx.fillStyle = isBuyAbs
                    ? (ab.onZoneConfluence ? 'rgba(239,68,68,0.22)' : 'rgba(239,68,68,0.14)')
                    : (ab.onZoneConfluence ? 'rgba(16,185,129,0.22)' : 'rgba(16,185,129,0.14)');
                  ctx.beginPath();
                  ctx.arc(x, y, r + (ab.onZoneConfluence ? 5.5 : 3.5), 0, Math.PI * 2);
                  ctx.fill();

                  if (ab.onZoneConfluence) {
                    ctx.strokeStyle = isBuyAbs ? 'rgba(239,68,68,0.58)' : 'rgba(16,185,129,0.58)';
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.arc(x, y, r + 4, 0, Math.PI * 2);
                    ctx.stroke();
                  }

                  ctx.fillStyle = isBuyAbs
                    ? (lightMode ? 'rgba(220,38,38,0.82)' : 'rgba(239,68,68,0.50)')
                    : (lightMode ? 'rgba(5,150,105,0.82)' : 'rgba(16,185,129,0.50)');
                  ctx.strokeStyle = isBuyAbs ? '#EF4444' : '#10B981';
                  ctx.lineWidth = ab.onZoneConfluence ? 1.7 : 1.3;
                  ctx.beginPath();
                  ctx.arc(x, y, r, 0, Math.PI * 2);
                  ctx.fill();
                  ctx.stroke();

                  ctx.fillStyle = '#FFFFFF';
                  ctx.fillText(ab.label, x, y + 0.5);
                }
              }
              ctx.restore();
            }
          }
        }
      }
    };

    const drawAllRef = useRef(drawAll);
    drawAllRef.current = drawAll;

    const scheduleDrawRef = useRef<() => void>(() => {});
    scheduleDrawRef.current = () => {
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        drawAllRef.current();
        return;
      }
      if (rafIdRef.current !== null) return;
      rafIdRef.current = window.requestAnimationFrame(() => {
        rafIdRef.current = null;
        drawAllRef.current();
      });
    };

    useEffect(() => {
      lastViewportSigRef.current = '';
      scheduleDrawRef.current();
    }, [
      controller,
      candles,
      timeframe,
      showFootprint,
      showHvnProfile,
      showImbalanceLevels,
      showHeavyAbsorption,
      isLight,
      isForex,
      activeCloudFpMap,
      cachedAtasTrio,
    ]);

    useEffect(() => {
      if (!controller || !anyOverlayActive || !hasMinCandles) {
        scheduleDrawRef.current();
        return;
      }
      // Draw synchronously inside afterPaint only when viewport signature changes -> zero 1-frame fling lag & zero idle crosshair redraws!
      const unsubPaint = controller.subscribeAfterPaint(() => {
        const sig = controller.getViewportSyncSignature?.() ?? '';
        if (sig && sig === lastViewportSigRef.current) return;
        lastViewportSigRef.current = sig;
        drawAllRef.current();
      });
      const unsubRange = !controller.hasAfterPaintSupport?.()
        ? controller.subscribeVisibleRangeChange(() => {
            scheduleDrawRef.current();
          })
        : () => {};
      let ro: ResizeObserver | null = null;
      const parentEl =
        controller.getChartContainerElement?.() ?? fpCanvasRef.current?.parentElement ?? null;
      if (parentEl && typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(() => {
          lastViewportSigRef.current = '';
          scheduleDrawRef.current();
        });
        ro.observe(parentEl);
      }
      return () => {
        unsubPaint();
        unsubRange();
        ro?.disconnect();
        if (
          rafIdRef.current !== null &&
          typeof window !== 'undefined' &&
          typeof window.cancelAnimationFrame === 'function'
        ) {
          window.cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
      };
    }, [controller, anyOverlayActive, hasMinCandles]);

    useEffect(() => {
      return () => {
        const canvas = mountedCanvasRef.current;
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
          mountedCanvasRef.current = null;
        }
      };
    }, []);

    if (!controller || !anyOverlayActive || !hasMinCandles) return null;

    const badgeText = showFootprint
      ? isForex
        ? 'Footprint N/A (Forex OTC)'
        : activeCloudFpMap.size > 0
          ? 'Footprint (EXACT)'
          : 'Footprint (EST)'
      : '';

    const initialBounds = controller.getPlotAreaBounds();
    const initialPlotStyle: React.CSSProperties =
      initialBounds && initialBounds.width > 10 && initialBounds.height > 10
        ? {
            position: 'absolute',
            left: `${Math.round(initialBounds.left)}px`,
            top: `${Math.round(initialBounds.top)}px`,
            width: `${Math.max(1, Math.round(initialBounds.width))}px`,
            height: `${Math.max(1, Math.round(initialBounds.height))}px`,
            pointerEvents: 'none',
          }
        : {
            position: 'absolute',
            left: 0,
            top: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
          };

    return (
      <>
        <canvas
          ref={(el) => {
            fpCanvasRef.current = el;
            if (el) mountedCanvasRef.current = el;
          }}
          data-testid="mobile-footprint-canvas"
          data-plot-aligned="true"
          style={{
            ...initialPlotStyle,
            zIndex: 8,
          }}
        />
        {badgeText && (
          <div
            data-testid="mobile-orderflow-badge"
            style={{
              position: 'absolute',
              bottom: 28,
              right: 64,
              zIndex: 11,
              pointerEvents: 'none',
              padding: '2px 7px',
              borderRadius: 999,
              backgroundColor: 'rgba(15, 23, 42, 0.78)',
              border: '1px solid rgba(148, 163, 184, 0.28)',
              color: isForex ? '#FBBF24' : '#E2E8F0',
              fontSize: 9.5,
              fontWeight: 700,
              letterSpacing: '0.02em',
              whiteSpace: 'nowrap',
            }}
          >
            {badgeText}
          </div>
        )}
      </>
    );
  },
);
