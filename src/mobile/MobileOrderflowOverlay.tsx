import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import type { CanonicalCandle, FootprintCandle, Timeframe } from '../types/market';
import {
  VOLUME_BUBBLES_MIN_LOOKBACK_DAYS,
  computeVolumeBubbles,
  declutterAndPositionBubbles,
  formatCompactBubbleValue,
  isForexInstrument,
  type PersistedLargeOrderBubble,
} from '../chart-engine/volume-bubbles';
import { drawBubblesToCanvas } from '../components/chart/bubble-layout';
import {
  fetchCloudFootprintArchive,
  fetchCloudWhaleArchive,
  type CloudWhaleArchiveEvent,
} from '../services/cloudTickArchiveClient';
import { getNominalTimeframeDurationSec } from '../utils/timeframe';

export interface MobileOrderflowOverlayProps {
  controller: CandlestickChartController | null;
  candles: readonly CanonicalCandle[];
  instrumentId: string;
  symbol: string;
  provider: string;
  timeframe: Timeframe;
  showVolumeBubbles: boolean;
  showFootprint: boolean;
  pricePrecision?: number;
  /** Optional preloaded cloud whale prints (used by tests or parent cache) */
  initialCloudWhales?: readonly CloudWhaleArchiveEvent[];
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
  const rawTakerBuy = (candle as { takerBuyBaseVolume?: number }).takerBuyBaseVolume;
  const takerBuy =
    typeof rawTakerBuy === 'number' &&
    Number.isFinite(rawTakerBuy) &&
    rawTakerBuy >= 0 &&
    rawTakerBuy <= totalVol * 1.05
      ? Math.min(totalVol, rawTakerBuy)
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
    // Slightly skew ask share upward near highs and bid share near lows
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
    showVolumeBubbles,
    showFootprint,
    pricePrecision = 2,
    initialCloudWhales,
    initialCloudFootprint,
  }) {
    const fpCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const bubblesCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const rafIdRef = useRef<number | null>(null);

    const anyEnabled = showVolumeBubbles || showFootprint;
    const isForex = useMemo(() => {
      if (isForexInstrument(null, instrumentId)) return true;
      const upProv = String(provider || '').trim().toUpperCase();
      const upId = String(instrumentId || '').trim().toUpperCase();
      if (upProv === 'EXNESS' || upProv === 'SWISSQUOTE' || upProv === 'DUKASCOPY' || upProv === 'FOREX') {
        return true;
      }
      return upId.startsWith('EXNESS:') || upId.startsWith('SWISSQUOTE:') || upId.startsWith('DUKASCOPY:');
    }, [instrumentId, provider]);
    const isInrMarket = useMemo(() => {
      const upProv = String(provider || '').toUpperCase();
      const upId = String(instrumentId || '').toUpperCase();
      return (
        upProv === 'FYERS' ||
        upProv === 'NSE' ||
        upProv === 'MCX' ||
        upId.startsWith('NSE:') ||
        upId.startsWith('MCX:') ||
        upId.startsWith('FYERS:')
      );
    }, [provider, instrumentId]);
    const currencySymbol = isInrMarket ? '₹' : '$';

    const ownerKey = `${instrumentId}::${timeframe}`;
    const [cloudWhalesState, setCloudWhalesState] = useState<{
      owner: string;
      events: CloudWhaleArchiveEvent[];
    }>(() => ({
      owner: ownerKey,
      events: initialCloudWhales ? [...initialCloudWhales] : [],
    }));
    const [cloudFpState, setCloudFpState] = useState<{
      owner: string;
      candles: FootprintCandle[];
    }>(() => ({
      owner: ownerKey,
      candles: initialCloudFootprint ? [...initialCloudFootprint] : [],
    }));

    // Keep state immediately aligned with optional preloaded props (used in tests)
    useEffect(() => {
      if (initialCloudWhales) {
        setCloudWhalesState({ owner: ownerKey, events: [...initialCloudWhales] });
      }
    }, [initialCloudWhales, ownerKey]);

    useEffect(() => {
      if (initialCloudFootprint) {
        setCloudFpState({ owner: ownerKey, candles: [...initialCloudFootprint] });
      }
    }, [initialCloudFootprint, ownerKey]);

    // Fetch 30-day Cloud Whale Archive for Mobile Volume Bubbles
    useEffect(() => {
      if (!showVolumeBubbles || isForex || !instrumentId || initialCloudWhales) return;
      const ac = new AbortController();
      const latestMs = candles.length > 0 ? candles[candles.length - 1].openTimeMs : Date.now();
      const earliestMs = Math.max(
        latestMs - VOLUME_BUBBLES_MIN_LOOKBACK_DAYS * 86_400_000,
        candles.length > 0 ? candles[0].openTimeMs : latestMs - 7 * 86_400_000,
      );
      void fetchCloudWhaleArchive({
        instrumentId,
        startTimeMs: earliestMs,
        endTimeMs: latestMs + 60_000,
        limit: 200,
        signal: ac.signal,
      }).then((events) => {
        if (!ac.signal.aborted) {
          setCloudWhalesState({ owner: ownerKey, events });
        }
      });
      return () => ac.abort();
    }, [showVolumeBubbles, isForex, instrumentId, ownerKey, candles.length, initialCloudWhales]);

    // Fetch 30-day Cloud Footprint Archive for Mobile Footprint
    useEffect(() => {
      if (!showFootprint || isForex || !instrumentId || initialCloudFootprint) return;
      const ac = new AbortController();
      const latestMs = candles.length > 0 ? candles[candles.length - 1].openTimeMs : Date.now();
      const earliestMs = candles.length > 0 ? candles[0].openTimeMs : latestMs - 7 * 86_400_000;
      void fetchCloudFootprintArchive({
        instrumentId,
        timeframe,
        startTimeMs: earliestMs,
        endTimeMs: latestMs + 60_000,
        limit: 200,
        signal: ac.signal,
      }).then((res) => {
        if (!ac.signal.aborted) {
          setCloudFpState({ owner: ownerKey, candles: res.candles });
        }
      });
      return () => ac.abort();
    }, [showFootprint, isForex, instrumentId, timeframe, ownerKey, candles.length, initialCloudFootprint]);

    const activeCloudWhales = useMemo<PersistedLargeOrderBubble[]>(() => {
      if (cloudWhalesState.owner !== ownerKey) return [];
      return cloudWhalesState.events.map((ev) => ({
        key: ev.eventId,
        side: ev.side,
        qty: ev.qty,
        price: ev.price,
        notionalValue: ev.notionalValue,
        timestampMs: ev.timestampMs,
      }));
    }, [cloudWhalesState, ownerKey]);

    const activeCloudFpMap = useMemo(() => {
      const m = new Map<number, FootprintCandle>();
      if (cloudFpState.owner !== ownerKey) return m;
      for (let i = 0; i < cloudFpState.candles.length; i += 1) {
        const c = cloudFpState.candles[i];
        m.set(c.candleOpenMs, c);
      }
      return m;
    }, [cloudFpState, ownerKey]);

    const bubbleCandidates = useMemo(() => {
      if (!showVolumeBubbles || isForex || candles.length < 2) return [];
      const result = computeVolumeBubbles({
        candles,
        timeframe,
        liveTrades: [],
        persistedLargeOrders: activeCloudWhales,
        chartFpMap: activeCloudFpMap.size > 0 ? activeCloudFpMap : undefined,
        minQty: 0,
        minNotional: 0,
        sideFilter: 'ALL',
        labelMode: 'qty',
        whaleHighlight: true,
        lookbackDays: VOLUME_BUBBLES_MIN_LOOKBACK_DAYS,
        aggregationMs: 300,
        replayCutoffMs: null,
        isInrMarket,
        currencySymbol,
      });
      return result.candidates;
    }, [
      showVolumeBubbles,
      isForex,
      candles,
      timeframe,
      activeCloudWhales,
      activeCloudFpMap,
      isInrMarket,
      currencySymbol,
    ]);

    const latestRef = useRef({
      controller,
      candles,
      timeframe,
      showVolumeBubbles,
      showFootprint,
      isForex,
      bubbleCandidates,
      activeCloudFpMap,
      pricePrecision,
    });
    latestRef.current = {
      controller,
      candles,
      timeframe,
      showVolumeBubbles,
      showFootprint,
      isForex,
      bubbleCandidates,
      activeCloudFpMap,
      pricePrecision,
    };

    const drawAll = () => {
      const {
        controller: ctrl,
        candles: barList,
        timeframe: tf,
        showVolumeBubbles: bubblesOn,
        showFootprint: fpOn,
        isForex: forexDisabled,
        bubbleCandidates: candidates,
        activeCloudFpMap: fpMap,
      } = latestRef.current;

      const fpCanvas = fpCanvasRef.current;
      const bubCanvas = bubblesCanvasRef.current;

      const clearCanvas = (c: HTMLCanvasElement | null) => {
        if (!c) return;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, c.width, c.height);
        }
      };

      if (!ctrl || forexDisabled || barList.length < 2) {
        clearCanvas(fpCanvas);
        if (bubCanvas) {
          drawBubblesToCanvas(bubCanvas, { width: 1, height: 1 }, [], false, {
            shape: 'circle',
            whaleHighlight: true,
          });
        }
        return;
      }

      const bounds = ctrl.getPlotAreaBounds();
      if (bounds.width <= 10 || bounds.height <= 10) return;

      // Lock both overlay canvases 1:1 to the chart plot area so CSS pixels === backing bitmap
      // pixels (never stretched across the right price scale or bottom time axis).
      const { cssW: plotW, cssH: plotH } = syncCanvasPlotRect(fpCanvas, bounds);
      syncCanvasPlotRect(bubCanvas, bounds);

      // 1. Mobile Footprint Canvas (Auto-LOD: Detailed Bid×Ask Ladder when zoomed in, POC + Delta Micro-Bars when zoomed out)
      if (fpCanvas) {
        if (!fpOn) {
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

            const range = ctrl.getVisibleLogicalRange();
            const fromIdx =
              range && Number.isFinite(range.from)
                ? Math.max(0, Math.floor(range.from) - 1)
                : Math.max(0, barList.length - 60);
            const toIdx =
              range && Number.isFinite(range.to)
                ? Math.min(barList.length - 1, Math.ceil(range.to) + 1)
                : barList.length - 1;

            const visibleBars: Array<{ bar: CanonicalCandle; x: number; fp: MobileFootprintBarView }> = [];
            for (let i = fromIdx; i <= toIdx; i += 1) {
              const bar = barList[i];
              if (!bar) continue;
              const x = ctrl.timeToCoordinate(Math.floor(bar.openTimeMs / 1000));
              if (x === null || !Number.isFinite(x) || x < -40 || x > plotW + 40) continue;
              const fp = buildMobileFootprintBar(bar, fpMap.get(bar.openTimeMs));
              if (!fp) continue;
              visibleBars.push({ bar, x, fp });
            }

            let barSpacing = 12;
            if (visibleBars.length >= 2) {
              let minStep = Infinity;
              for (let i = 1; i < visibleBars.length; i += 1) {
                const dx = Math.abs(visibleBars[i].x - visibleBars[i - 1].x);
                if (dx > 0.5 && dx < minStep) minStep = dx;
              }
              if (Number.isFinite(minStep)) barSpacing = minStep;
            } else if (visibleBars.length === 1) {
              barSpacing = Math.max(36, plotW / 8);
            }

            const detailedMode = barSpacing >= 34;
            fpCanvas.dataset.footprintBars = String(visibleBars.length);
            fpCanvas.dataset.footprintLod = detailedMode ? 'ladder' : 'compact';

            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, plotW, plotH);
            ctx.clip();

            let maxAbsDelta = 1;
            for (let i = 0; i < visibleBars.length; i += 1) {
              const ad = Math.abs(visibleBars[i].fp.delta);
              if (ad > maxAbsDelta) maxAbsDelta = ad;
            }

            const deltaBaselineY = Math.max(24, plotH - 14);
            const maxDeltaBarH = 18;

            for (let i = 0; i < visibleBars.length; i += 1) {
              const { x, fp } = visibleBars[i];

              if (detailedMode) {
                const halfW = Math.max(12, Math.min(34, (barSpacing - 4) * 0.48));
                let maxLevelVol = 1;
                for (let j = 0; j < fp.levels.length; j += 1) {
                  if (fp.levels[j].total > maxLevelVol) maxLevelVol = fp.levels[j].total;
                }

                for (let j = 0; j < fp.levels.length; j += 1) {
                  const lv = fp.levels[j];
                  const yTopRaw = ctrl.priceToCoordinate(lv.price + fp.step * 0.5);
                  const yBotRaw = ctrl.priceToCoordinate(lv.price - fp.step * 0.5);
                  if (yTopRaw === null || yBotRaw === null || !Number.isFinite(yTopRaw) || !Number.isFinite(yBotRaw)) {
                    continue;
                  }
                  const yTop = Math.min(yTopRaw, yBotRaw);
                  const yBot = Math.max(yTopRaw, yBotRaw);
                  const rowH = Math.max(3, yBot - yTop);
                  const intensity = Math.max(0.16, Math.min(0.68, lv.total / maxLevelVol));

                  // Left half = Bid (red heat), Right half = Ask (green heat)
                  ctx.fillStyle = `rgba(239, 68, 68, ${(intensity * (lv.bid / Math.max(1e-9, lv.total))).toFixed(3)})`;
                  ctx.fillRect(x - halfW, yTop + 0.5, halfW - 0.5, Math.max(1.5, rowH - 1));

                  ctx.fillStyle = `rgba(34, 197, 94, ${(intensity * (lv.ask / Math.max(1e-9, lv.total))).toFixed(3)})`;
                  ctx.fillRect(x + 0.5, yTop + 0.5, halfW - 0.5, Math.max(1.5, rowH - 1));

                  // Highlight POC level with gold frame
                  if (Math.abs(lv.price - fp.pocPrice) <= fp.step * 0.25) {
                    ctx.strokeStyle = '#F59E0B';
                    ctx.lineWidth = 1.25;
                    ctx.strokeRect(x - halfW + 0.5, yTop + 0.5, halfW * 2 - 1, Math.max(2, rowH - 1));
                  }

                  if (rowH >= 10) {
                    const fontSize = Math.min(9.5, Math.max(7.5, rowH - 2.5));
                    ctx.font = `700 ${fontSize.toFixed(1)}px ${MOBILE_FP_FONT}`;
                    ctx.textBaseline = 'middle';
                    const midY = yTop + rowH * 0.5;
                    ctx.fillStyle = 'rgba(254, 202, 202, 0.95)';
                    ctx.textAlign = 'right';
                    ctx.fillText(formatCompactBubbleValue(lv.bid), x - 2, midY);
                    ctx.fillStyle = 'rgba(187, 247, 208, 0.95)';
                    ctx.textAlign = 'left';
                    ctx.fillText(formatCompactBubbleValue(lv.ask), x + 2, midY);
                  }
                }

                // Per-bar Delta footer pill
                const dSign = fp.delta >= 0 ? '+' : '-';
                ctx.font = `700 8.5px ${MOBILE_FP_FONT}`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillStyle = fp.delta >= 0 ? '#4ADE80' : '#F87171';
                ctx.fillText(`${dSign}${formatCompactBubbleValue(Math.abs(fp.delta))}`, x, plotH - 8);
              } else {
                // Compact LOD: Crisp gold POC marker + bottom Delta micro-histogram
                const pocY = ctrl.priceToCoordinate(fp.pocPrice);
                if (pocY !== null && Number.isFinite(pocY)) {
                  const markerHalf = Math.max(2.5, Math.min(7, barSpacing * 0.36));
                  ctx.fillStyle = '#F59E0B';
                  ctx.fillRect(x - markerHalf, pocY - 1.25, markerHalf * 2, 2.5);
                }
                const normDelta = Math.min(1, Math.abs(fp.delta) / maxAbsDelta);
                const barH = Math.max(2, normDelta * maxDeltaBarH);
                const barW = Math.max(2, Math.min(8, barSpacing * 0.55));
                ctx.fillStyle = fp.delta >= 0 ? 'rgba(34, 197, 94, 0.72)' : 'rgba(239, 68, 68, 0.72)';
                ctx.fillRect(x - barW * 0.5, deltaBaselineY - barH, barW, barH);
              }
            }
            ctx.restore();
          }
        }
      }

      // 2. Mobile Volume Bubbles Canvas (HiDPI Split Buy/Sell Delta Ring + Golden Whale Halos)
      if (bubCanvas) {
        if (!bubblesOn || candidates.length === 0) {
          drawBubblesToCanvas(
            bubCanvas,
            { width: plotW, height: plotH },
            [],
            false,
            { shape: 'circle', whaleHighlight: true },
          );
        } else {
          const intervalMs = Math.max(60_000, (getNominalTimeframeDurationSec(tf) ?? 60) * 1000);
          const positioned = declutterAndPositionBubbles(candidates, {
            candles: barList,
            controller: ctrl,
            plotBounds: { width: plotW, height: plotH },
            minQty: 0,
            minRadius: 9,
            maxRadius: 16,
            maxVisibleBubbles: 70,
            sizeMode: 'proportional',
            cullOffscreen: true,
            precomputedIntervalMs: intervalMs,
            timeframe: tf,
            marketContext: { instrumentId, symbol: _symbol, provider },
          });
          drawBubblesToCanvas(
            bubCanvas,
            { width: plotW, height: plotH },
            positioned,
            true,
            {
              shape: 'circle',
              whaleHighlight: true,
              buyColor: '#22C55E',
              sellColor: '#EF4444',
              opacity: 0.92,
            },
          );
        }
      }
    };

    const scheduleDrawRef = useRef<() => void>(() => {});
    scheduleDrawRef.current = () => {
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        drawAll();
        return;
      }
      if (rafIdRef.current !== null) return;
      rafIdRef.current = window.requestAnimationFrame(() => {
        rafIdRef.current = null;
        drawAll();
      });
    };

    useEffect(() => {
      scheduleDrawRef.current();
    }, [
      controller,
      candles,
      timeframe,
      showVolumeBubbles,
      showFootprint,
      isForex,
      bubbleCandidates,
      activeCloudFpMap,
    ]);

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
      let ro: ResizeObserver | null = null;
      const parentEl = bubblesCanvasRef.current?.parentElement ?? fpCanvasRef.current?.parentElement;
      if (parentEl && typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(() => {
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
    }, [controller, anyEnabled]);

    useEffect(() => {
      return () => {
        if (fpCanvasRef.current) {
          fpCanvasRef.current.width = 0;
          fpCanvasRef.current.height = 0;
        }
        if (bubblesCanvasRef.current) {
          bubblesCanvasRef.current.width = 0;
          bubblesCanvasRef.current.height = 0;
        }
      };
    }, []);

    if (!controller || !anyEnabled || candles.length < 2) return null;

    const badgeText = isForex
      ? 'Orderflow N/A (Forex OTC)'
      : [
          showVolumeBubbles
            ? activeCloudWhales.length > 0
              ? `Bubbles · ${activeCloudWhales.length} Archive`
              : 'Bubbles'
            : '',
          showFootprint
            ? activeCloudFpMap.size > 0
              ? 'Footprint (EXACT)'
              : 'Footprint (EST)'
            : '',
        ]
          .filter(Boolean)
          .join(' + ');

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
          ref={fpCanvasRef}
          data-testid="mobile-footprint-canvas"
          data-plot-aligned="true"
          style={{
            ...initialPlotStyle,
            zIndex: 8,
          }}
        />
        <canvas
          ref={bubblesCanvasRef}
          data-testid="mobile-volume-bubbles-canvas"
          data-plot-aligned="true"
          style={{
            ...initialPlotStyle,
            zIndex: 9,
          }}
        />
        {badgeText && (
          <div
            data-testid="mobile-orderflow-badge"
            style={{
              position: 'absolute',
              top: 6,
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
