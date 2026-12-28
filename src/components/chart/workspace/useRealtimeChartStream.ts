import React, { useEffect } from 'react';
import {
  CandlestickChartController,
  isValidCanonicalCandle,
  mergeLiveFootprintUpdate,
  type ChartDrawingObject,
} from '../../../chart-engine';
import { backendClient } from '../../../services/backend-client';
import { CoalescedCandleFlusher, CoalescedQuoteFlusher, liveMarketBus } from '../../../services/live-market-bus';
import { historicalDataManager } from '../../../services/historical-data-manager';
import { mergeCandlePreservingRange } from '../../../utils/candle-merge';
import { getOptionStrikeMeta, isOptionSymbolLike, parseOptionContract } from '../../../services/trading/OptionPricingEngine';
import { useAppStore } from '../../../store/useAppStore';
import type {
  CanonicalCandle,
  FootprintCandle,
  FootprintLiveUpdateEvent,
  InstrumentTickerSnapshot,
  Timeframe,
  Instrument,
} from '../../../types/market';
import { getNominalTimeframeDurationSec, isSameTimeframe, isTickTimeframe } from '../../../utils/timeframe';
import { tickAggregator } from '../../../chart-engine/tick-aggregator';
import { rendererFrameCapController } from '../../../utils/frameRateLimiter';
import { buildQuoteTickerSnapshot } from '../../../utils/live-price';
import type { FootprintCanvasHandle } from '../FootprintCanvasOverlay';
import type { OrderflowMarkersCanvasHandle } from '../OrderflowMarkersCanvasOverlay';
import type { VdtTripleProfileCanvasHandle } from '../VdtTripleProfileCanvasOverlay';
import { isForexInstrument } from '../../../utils/orderflowTarget';
import type { ChartViewportSvgHostHandle } from '../ChartViewportSvgHost';
import type { AppState } from '../../../store/types';
import type { FootprintMetaState } from './drawingRenderTypes';

export interface UseRealtimeChartStreamParams {
  effectiveInstrumentId: string | undefined;
  selectedInstrumentId: string;
  selectedSymbol: string;
  activeTimeframe: Timeframe;
  activeInstrument: Instrument | undefined;
  effectiveCandlesRef: React.MutableRefObject<CanonicalCandle[]>;
  isTradeFootprintActive: boolean;
  isOrderflowBarFootprintActiveRef: React.MutableRefObject<boolean>;
  effectivePrecision: number;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  chartPricePublisherRef: React.MutableRefObject<() => void>;
  lastDerivedFpSyncMsRef: React.MutableRefObject<number>;
  syncDerivedBarFootprintsRef: React.MutableRefObject<() => void>;
  footprintCandlesMapRef: React.MutableRefObject<Map<number, FootprintCandle>>;
  footprintCandlesSortedRef: React.MutableRefObject<FootprintCandle[]>;
  footprintOverlayRef: React.MutableRefObject<FootprintCanvasHandle | null>;
  footprintSummaryTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  lastLiveFootprintSyncMsRef: React.MutableRefObject<number>;
  orderflowMarkersOverlayRef: React.MutableRefObject<OrderflowMarkersCanvasHandle | null>;
  vdtProfileOverlayRef?: React.MutableRefObject<VdtTripleProfileCanvasHandle | null>;
  svgViewportHostRef: React.MutableRefObject<ChartViewportSvgHostHandle | null>;
  activeSeriesKeyRef: React.MutableRefObject<string>;
  drawingsRef: React.MutableRefObject<ChartDrawingObject[]>;
  lastSvgTickTimeRef: React.MutableRefObject<number>;
  recordLiveCandleUpdate: AppState['recordLiveCandleUpdate'];
  setStreamStatus: AppState['setStreamStatus'];
  setCandlesAndGaps: AppState['setCandlesAndGaps'];
  setFootprintMeta: React.Dispatch<React.SetStateAction<FootprintMetaState>>;
  setFootprintVersion: React.Dispatch<React.SetStateAction<number>>;
  setSvgTick: React.Dispatch<React.SetStateAction<number>>;
}

export function useRealtimeChartStream(params: UseRealtimeChartStreamParams): void {
  const {
    effectiveInstrumentId,
    selectedInstrumentId,
    selectedSymbol,
    activeTimeframe,
    activeInstrument,
    effectiveCandlesRef,
    isTradeFootprintActive,
    isOrderflowBarFootprintActiveRef,
    effectivePrecision,
    controllerRef,
    chartPricePublisherRef,
    lastDerivedFpSyncMsRef,
    syncDerivedBarFootprintsRef,
    footprintCandlesMapRef,
    footprintCandlesSortedRef,
    footprintOverlayRef,
    footprintSummaryTimerRef,
    lastLiveFootprintSyncMsRef,
    orderflowMarkersOverlayRef,
    vdtProfileOverlayRef,
    svgViewportHostRef,
    activeSeriesKeyRef,
    drawingsRef,
    lastSvgTickTimeRef,
    recordLiveCandleUpdate,
    setStreamStatus,
    setCandlesAndGaps,
    setFootprintMeta,
    setFootprintVersion,
    setSvgTick,
  } = params;

  // 2b. Listen to real-time WebSocket stream events via contextBridge without React re-render storms
  useEffect(() => {
    const streamApi = window.insiderview?.stream;
    if (!streamApi?.onEvent) {
      return;
    }
    const targetKey = (effectiveInstrumentId || selectedSymbol).trim().toUpperCase();
    const expectedProduct = activeInstrument?.productType;

    let isEffectDisposed = false;
    let lastDirectTradeTickMs = 0;
    let lastTickQuotePrice = 0;
    let pendingTickFormingCandle: CanonicalCandle | null = null;
    let tickFrameRafId: number | null = null;

    const flushPendingTickFrame = () => {
      tickFrameRafId = null;
      if (isEffectDisposed || useAppStore.getState().isReplayActive) {
        pendingTickFormingCandle = null;
        return;
      }
      const latest = pendingTickFormingCandle;
      pendingTickFormingCandle = null;
      if (!latest) return;
      controllerRef.current?.updateCandle(latest);
      liveMarketBus.publishCandle(
        effectiveInstrumentId || selectedInstrumentId || selectedSymbol,
        activeTimeframe,
        latest,
      );
      candleFlusher.enqueue(latest);
      chartPricePublisherRef.current();
    };

    const pushAggregatedTick = (
      price: number,
      qty: number,
      timestampMs: number,
      side?: 'BUY' | 'SELL' | 'UNKNOWN',
      fallbackInstId?: string,
    ) => {
      if (!isTickTimeframe(activeTimeframe) || !Number.isFinite(price) || price <= 0) return;
      const tickSeriesIdentity = effectiveInstrumentId || selectedInstrumentId || selectedSymbol;
      const tickRes = tickAggregator.processTick(
        tickSeriesIdentity,
        activeTimeframe,
        {
          price,
          quantity: qty,
          timestampMs,
          side,
        },
        {
          symbol: selectedSymbol,
          instrumentId: effectiveInstrumentId || selectedInstrumentId || fallbackInstId,
        },
      );
      if (!tickRes) return;
      rendererFrameCapController.recordEventReceived('candle');
      // Commit completed tick bars immediately so multi-bar bursts never drop a bar
      if (tickRes.completedCandle) {
        controllerRef.current?.updateCandle({
          ...tickRes.completedCandle,
          instrumentId: effectiveInstrumentId || selectedInstrumentId || fallbackInstId,
        });
      }
      pendingTickFormingCandle = {
        ...tickRes.updatedCandle,
        instrumentId: effectiveInstrumentId || selectedInstrumentId || fallbackInstId,
      };
      // Coalesce forming-bar paint + DOM price publish to 1 frame (60 FPS smooth even at 500 trades/sec!)
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        if (tickFrameRafId === null) {
          tickFrameRafId = window.requestAnimationFrame(flushPendingTickFrame);
        }
      } else {
        flushPendingTickFrame();
      }
    };

    const matchesActiveInstrumentEvent = (rawInstId: unknown, rawSym: unknown): boolean => {
      const evInstId = String(rawInstId || '').trim().toUpperCase();
      if (
        evInstId &&
        (evInstId === targetKey ||
          (effectiveInstrumentId && evInstId === effectiveInstrumentId.toUpperCase()))
      ) {
        return true;
      }
      const targetSym = String(rawSym || '').trim().toUpperCase();
      if (!targetSym) return false;
      const curSym = selectedSymbol.toUpperCase();
      if (targetSym === curSym) return true;
      const normTargetSym = targetSym.replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
      const normCurSym = curSym.replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
      return normTargetSym === normCurSym;
    };

    const quoteFlusher = new CoalescedQuoteFlusher(200, (batch) => {
      if (useAppStore.getState().isReplayActive) return;
      // Price alerts are already evaluated at 0ms on each live_quote_update; skip duplicate alert pass here!
      useAppStore.getState().setBatchTickerSnapshots(batch, { skipAlertEvaluation: true });
    });
    const candleFlusher = new CoalescedCandleFlusher(60, (candle) => {
      if (useAppStore.getState().isReplayActive) return;
      recordLiveCandleUpdate(candle);
      if (isOrderflowBarFootprintActiveRef.current) {
        const nowSync = Date.now();
        if (nowSync - lastDerivedFpSyncMsRef.current >= 120) {
          lastDerivedFpSyncMsRef.current = nowSync;
          syncDerivedBarFootprintsRef.current();
        }
      }
    });

    const unsubscribe = streamApi.onEvent((event) => {
      if (useAppStore.getState().isReplayActive) {
        if (event.type !== 'stream_status_changed') {
          return;
        }
      }
      if (event.type === 'candles_reconciled') {
        const payload = event.payload;
        const eventInstId = String(payload.instrumentId || payload.symbol || '')
          .trim()
          .toUpperCase();
        const eventTf = String(payload.timeframe || '');
        const rawCandles = Array.isArray(payload.candles)
          ? (payload.candles as CanonicalCandle[]).filter(isValidCanonicalCandle)
          : [];
        if (rawCandles.length > 0) {
          for (const rc of rawCandles) {
            backendClient.upsertCachedCandle(eventInstId, eventTf, rc);
          }
          const targetSym = String(payload.symbol || '').toUpperCase();
          const curSym = selectedSymbol.toUpperCase();
          const normTargetSym = targetSym.replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
          const normCurSym = curSym.replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
          const symMatch = targetSym === curSym || normTargetSym === normCurSym;
          const isMatch =
            isSameTimeframe(eventTf, activeTimeframe) &&
            (eventInstId === targetKey ||
              (effectiveInstrumentId && eventInstId === effectiveInstrumentId.toUpperCase()) ||
              symMatch);
          const rec = historicalDataManager.reconcileCandles(
            eventInstId,
            eventTf,
            rawCandles,
            controllerRef.current?.getSourceCandleVisibleRange(),
          );
          if (isMatch && rec.updatedWindow && rec.candles) {
            const st = useAppStore.getState();
            setCandlesAndGaps(rec.candles, st.dataGaps, st.candleCoverage, null);
          }
          const isForex = isForexInstrument(activeInstrument ?? null, effectiveInstrumentId || selectedSymbol);
          const ofmRec = useAppStore.getState().orderflowMarkersSettings;
          const wantsOrderflowMarkersRec =
            Boolean(
              ofmRec?.divergenceMarkersEnabled ||
                ofmRec?.hvnProfileEnabled ||
                ofmRec?.imbalanceLevelsEnabled ||
                ofmRec?.heavyAbsorptionEnabled,
            ) && !isForex;
          const needsFootprintClusters =
            isTradeFootprintActive ||
            isOrderflowBarFootprintActiveRef.current ||
            wantsOrderflowMarkersRec ||
            Boolean(useAppStore.getState().vdtProfileSettings?.enabled) ||
            drawingsRef.current.some((d) => d.tool === 'adp' || d.tool === 'frdp' || d.tool === 'frvdt');
          if (isMatch && needsFootprintClusters) {
            const tfSec = Math.max(1, getNominalTimeframeDurationSec(activeTimeframe) ?? 60);
            const reconciledStartMs = rawCandles[0].openTimeMs;
            const reconciledEndMs = rawCandles[rawCandles.length - 1].openTimeMs + tfSec * 1000;
            const captureKey = activeSeriesKeyRef.current;
            void backendClient
              .fetchFootprintClusters({
                instrumentId: effectiveInstrumentId,
                symbol: selectedSymbol,
                timeframe: activeTimeframe,
                startTimeMs: reconciledStartMs,
                endTimeMs: reconciledEndMs,
                limit: Math.max(10, rawCandles.length + 2),
              })
              .then((fpResp) => {
                if (
                  isEffectDisposed ||
                  activeSeriesKeyRef.current !== captureKey ||
                  useAppStore.getState().isReplayActive
                ) {
                  return;
                }
                if (!fpResp?.candles || fpResp.candles.length === 0) return;
                const mergedMap = new Map<number, FootprintCandle>(footprintCandlesMapRef.current);
                for (const c of fpResp.candles) {
                  const existing = mergedMap.get(c.candleOpenMs);
                  if (!existing || (c.updatedAtMs ?? 0) >= (existing.updatedAtMs ?? 0)) {
                    mergedMap.set(c.candleOpenMs, c);
                  }
                }
                const sorted = Array.from(mergedMap.values()).sort(
                  (a, b) => a.candleOpenMs - b.candleOpenMs,
                );
                footprintCandlesMapRef.current = mergedMap;
                footprintCandlesSortedRef.current = sorted;
                if (isOrderflowBarFootprintActiveRef.current) {
                  syncDerivedBarFootprintsRef.current();
                } else {
                  footprintOverlayRef.current?.setCandles(sorted);
                }
                setFootprintMeta((prev) => ({
                  ...prev,
                  latestCandle: sorted[sorted.length - 1] ?? prev.latestCandle,
                  candleCount: sorted.length,
                }));
                setFootprintVersion((v) => (v + 1) % 1_000_000_000);
                setSvgTick((t) => t + 1);
              })
              .catch(() => {});
          }
        }
        return;
      }
      if (event.type === 'live_candle_update') {
        const payload = event.payload;
        const eventInstId = String(payload.instrumentId || payload.symbol || '')
          .trim()
          .toUpperCase();
        const eventTf = String(payload.timeframe || '');
        const rawCandle = payload.candle as CanonicalCandle | undefined;
        const rawCompleted = payload.completedCandle as CanonicalCandle | undefined;

        if (rawCompleted && isValidCanonicalCandle(rawCompleted)) {
          backendClient.upsertCachedCandle(eventInstId, eventTf, rawCompleted);
        }
        if (rawCandle && isValidCanonicalCandle(rawCandle)) {
          backendClient.upsertCachedCandle(eventInstId, eventTf, rawCandle);
        }

        const liveApplied =
          rawCandle && isValidCanonicalCandle(rawCandle)
            ? historicalDataManager.applyLiveCandle(
                eventInstId,
                eventTf,
                rawCandle,
                rawCompleted && isValidCanonicalCandle(rawCompleted) ? rawCompleted : undefined,
                controllerRef.current?.getSourceCandleVisibleRange(),
              )
            : { updatedWindow: false, candles: null };

        const targetSym = String(payload.symbol || '').toUpperCase();
        const curSym = selectedSymbol.toUpperCase();
        const normTargetSym = targetSym.replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
        const normCurSym = curSym.replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
        const symMatch =
          targetSym === curSym ||
          normTargetSym === normCurSym;

        const isActiveMatch =
          isSameTimeframe(eventTf, activeTimeframe) &&
          (eventInstId === targetKey ||
            (effectiveInstrumentId && eventInstId === effectiveInstrumentId.toUpperCase()) ||
            symMatch);

        if (
          isTickTimeframe(activeTimeframe) &&
          Date.now() - lastDirectTradeTickMs > 2_500 &&
          (symMatch || eventInstId === targetKey) &&
          rawCandle &&
          isValidCanonicalCandle(rawCandle)
        ) {
          pushAggregatedTick(
            rawCandle.close,
            rawCandle.volume,
            Date.now(),
            'UNKNOWN',
            rawCandle.instrumentId,
          );
        }

        if (isActiveMatch && rawCandle && isValidCanonicalCandle(rawCandle)) {
          const seriesWin = historicalDataManager.peekSeriesWindow(
            effectiveInstrumentId || selectedSymbol,
            activeTimeframe,
          );
          const currentCandles = useAppStore.getState().candles;
          const prevMatchingCandle =
            (seriesWin?.liveCandle && seriesWin.liveCandle.openTimeMs === rawCandle.openTimeMs
              ? seriesWin.liveCandle
              : null) ??
            (currentCandles.length > 0 && currentCandles[currentCandles.length - 1].openTimeMs === rawCandle.openTimeMs
              ? currentCandles[currentCandles.length - 1]
              : null);
          const mergedLiveCandle =
            liveApplied.appliedCandle && liveApplied.appliedCandle.openTimeMs === rawCandle.openTimeMs
              ? mergeCandlePreservingRange(prevMatchingCandle, liveApplied.appliedCandle)
              : mergeCandlePreservingRange(prevMatchingCandle, rawCandle);
          const mergedCompletedCandle = liveApplied.appliedCompletedCandle ?? rawCompleted;

          if (!seriesWin?.hasMoreAfter || liveApplied.updatedWindow) {
            if (mergedCompletedCandle && isValidCanonicalCandle(mergedCompletedCandle)) {
              controllerRef.current?.updateCandle(mergedCompletedCandle);
            }
            controllerRef.current?.updateCandle(mergedLiveCandle);
            chartPricePublisherRef.current();
          }
          liveMarketBus.publishCandle(
            effectiveInstrumentId || selectedInstrumentId || eventInstId,
            activeTimeframe,
            mergedLiveCandle,
          );
          candleFlusher.enqueue(mergedLiveCandle);
          rendererFrameCapController.recordEventReceived('candle');
          if (
            (isTradeFootprintActive || isOrderflowBarFootprintActiveRef.current) &&
            typeof backendClient.fetchLatestFootprint === 'function'
          ) {
            const nowFpMs = Date.now();
            const isRolloverFp = Boolean(mergedCompletedCandle);
            if (isRolloverFp || nowFpMs - lastLiveFootprintSyncMsRef.current >= 2500) {
              lastLiveFootprintSyncMsRef.current = nowFpMs;
              const reqInstId = effectiveInstrumentId || selectedSymbol;
              const reqSym = selectedSymbol;
              const reqTf = activeTimeframe;
              const captureSeriesKey = activeSeriesKeyRef.current;
              void backendClient
                .fetchLatestFootprint({
                  instrumentId: reqInstId,
                  symbol: reqSym,
                  timeframe: reqTf,
                })
                .then((resp) => {
                  if (
                    isEffectDisposed ||
                    activeSeriesKeyRef.current !== captureSeriesKey ||
                    useAppStore.getState().isReplayActive
                  ) {
                    return;
                  }
                  if (!resp?.available || !resp.candle) return;
                  const fpCandle = resp.candle;
                  const firstCluster = fpCandle.levels[0] ?? {
                    priceLevel: mergedLiveCandle.close,
                    bidVolume: 0,
                    askVolume: 0,
                    unclassifiedVolume: 0,
                    delta: 0,
                    totalVolume: 0,
                    tradeCount: 0,
                    unclassifiedTradeCount: 0,
                  };
                  const fpEvt: FootprintLiveUpdateEvent = {
                    instrumentId: fpCandle.instrumentId || reqInstId,
                    symbol: fpCandle.symbol || reqSym,
                    productType: fpCandle.productType || activeInstrument?.productType || 'SPOT',
                    timeframe: reqTf,
                    candleOpenMs: fpCandle.candleOpenMs,
                    priceLevel: firstCluster.priceLevel,
                    tickSize: fpCandle.tickSize,
                    wasRollover: isRolloverFp,
                    wasOutOfOrder: false,
                    cluster: firstCluster,
                    candle: fpCandle,
                  };
                  historicalDataManager.applyLiveFootprint(fpEvt.instrumentId, reqTf, fpEvt);
                  const merged = mergeLiveFootprintUpdate(footprintCandlesMapRef.current, fpEvt, {
                    expectedInstrumentId: effectiveInstrumentId,
                    expectedTimeframe: reqTf,
                    maxCandles: 500,
                  });
                  if (merged) {
                    if (isOrderflowBarFootprintActiveRef.current) {
                      syncDerivedBarFootprintsRef.current();
                    } else {
                      footprintOverlayRef.current?.applyLiveUpdate(fpEvt);
                    }
                  }
                })
                .catch(() => {});
            }
          }
          const hasVdtLiveTarget =
            Boolean(useAppStore.getState().vdtProfileSettings?.enabled) ||
            drawingsRef.current.some((d) => d.tool === 'frvdt');
          if (
            hasVdtLiveTarget ||
            drawingsRef.current.some((d) => d.tool === 'avp' || d.tool === 'frvp' || d.tool === 'adp' || d.tool === 'frdp')
          ) {
            const now = Date.now();
            if (now - lastSvgTickTimeRef.current >= 80) {
              lastSvgTickTimeRef.current = now;
              svgViewportHostRef.current?.syncNow(false);
              if (hasVdtLiveTarget) {
                vdtProfileOverlayRef?.current?.requestDraw();
              }
            }
          }
        } else if (!isActiveMatch && rawCandle && isValidCanonicalCandle(rawCandle) && isSameTimeframe(eventTf, activeTimeframe)) {
          const isOption = isOptionSymbolLike(curSym, effectiveInstrumentId);

          if (isOption) {
            const parsed = parseOptionContract(curSym);
            const cleanTarget = targetSym.replace(/^(?:NSE|BSE):/i, '').replace(/^B-/, '').replace(/-(?:INDEX|EQ)$/, '').replace(/USDT|USD|_|-|\s+/g, '');
            const cleanUnd = parsed.underlying.replace(/USDT|USD|_|-|\s+/g, '');
            const cleanLookup = parsed.underlyingLookupSymbol.replace(/USDT|USD|_|-|\s+/g, '');
            const isUnderlyingMatch =
              cleanTarget === cleanUnd ||
              cleanTarget === cleanLookup ||
              targetSym === parsed.underlyingLookupSymbol ||
              targetSym === parsed.underlying;

            if (isUnderlyingMatch) {
              const isCall = parsed.optionType === 'CALL';
              const cachedMeta = getOptionStrikeMeta(curSym);

              // Check existing latest candle to maintain smooth continuity and avoid dropping to zero
              const existingCandles = effectiveCandlesRef.current;
              const currentLatest = existingCandles && existingCandles.length > 0 ? existingCandles[existingCandles.length - 1] : null;

              // Authoritative reference LTP: Prioritize live exchange mark price from option chain meta cache
              const storeSnaps = useAppStore.getState().tickerSnapshots;
              const storeLtp = (effectiveInstrumentId ? storeSnaps[effectiveInstrumentId]?.lastPrice : undefined) ??
                               storeSnaps[curSym]?.lastPrice ??
                               storeSnaps[`COINDCX:OPTIONS:${curSym}`]?.lastPrice ??
                               storeSnaps[`OPTION:${curSym}`]?.lastPrice;
              const refPrice = (cachedMeta?.ltp && cachedMeta.ltp > 0) ? cachedMeta.ltp :
                               (storeLtp && storeLtp > 0) ? storeLtp :
                               (currentLatest && currentLatest.close > 0) ? currentLatest.close : 0;

              // If no reliable reference price exists yet, skip underlying tick to prevent uncalibrated spikes while mounting
              if (refPrice <= 0) return;

              const isSameCandle = Boolean(currentLatest && currentLatest.openTimeMs === rawCandle.openTimeMs);
              const optOpen = isSameCandle && currentLatest!.open > 0
                ? currentLatest!.open
                : (currentLatest && currentLatest.close > 0 ? currentLatest.close : refPrice);

              const delta = isCall ? 0.5 : -0.5;
              const dSpot = rawCandle.close - rawCandle.open;
              const dSpotHigh = rawCandle.high - rawCandle.open;
              const dSpotLow = rawCandle.low - rawCandle.open;

              const optClose = Math.max(0.01, refPrice + dSpot * delta);

              const dMove1 = dSpotHigh * delta;
              const dMove2 = dSpotLow * delta;
              const maxMove = Math.max(0, dMove1, dMove2);
              const minMove = Math.min(0, dMove1, dMove2);

              let optHigh = Math.max(optOpen, optClose, optOpen + maxMove);
              let optLow = Math.min(optOpen, optClose, optOpen + minMove);

              if (isSameCandle && currentLatest) {
                optHigh = Math.max(optHigh, currentLatest.high);
                if (currentLatest.low > refPrice * 0.50) {
                  optLow = Math.min(optLow, currentLatest.low);
                }
              }

              // Strict reasonable floor: 1m low can NEVER plunge more than 20% away from min(optOpen, optClose, refPrice)
              const safeFloor = Math.max(0.01, Math.min(optOpen, optClose, refPrice) * 0.80);
              optLow = Math.max(safeFloor, optLow);
              optHigh = Math.max(optOpen, optClose, optHigh);

              // Discard any impossible zero-price corrupted update
              if (optClose <= 0) return;

              const mappedCandle: CanonicalCandle = {
                ...rawCandle,
                instrumentId: effectiveInstrumentId || `OPTION:${selectedSymbol}`,
                symbol: selectedSymbol,
                open: Number(optOpen.toFixed(effectivePrecision)),
                close: Number(optClose.toFixed(effectivePrecision)),
                high: Number(optHigh.toFixed(effectivePrecision)),
                low: Number(optLow.toFixed(effectivePrecision)),
              };

              controllerRef.current?.updateCandle(mappedCandle);
              recordLiveCandleUpdate(mappedCandle);
              chartPricePublisherRef.current();
              rendererFrameCapController.recordEventReceived('candle');

              if (mappedCandle.close > 0) {
                const optSnap: InstrumentTickerSnapshot = {
                  instrumentId: selectedSymbol,
                  lastPrice: mappedCandle.close,
                  changeAbs: 0,
                  changePercent: 0,
                  volume: mappedCandle.volume,
                  isPartial: false,
                  updatedAtMs: mappedCandle.openTimeMs,
                };
                useAppStore.getState().setTickerSnapshot(selectedSymbol, optSnap);
                if (effectiveInstrumentId && effectiveInstrumentId !== selectedSymbol) {
                  useAppStore.getState().setTickerSnapshot(effectiveInstrumentId, { ...optSnap, instrumentId: effectiveInstrumentId });
                }
                useAppStore.getState().setTickerSnapshot(`OPTION:${selectedSymbol}`, { ...optSnap, instrumentId: `OPTION:${selectedSymbol}` });
              }
            }
          }
        }
      } else if (event.type === 'stream_status_changed') {
        const payload = event.payload;
        const evProduct = String(payload.productType || '');
        const evProvider = String(payload.provider || '').toUpperCase();
        const evInstId = String(payload.instrumentId || '').trim().toUpperCase();
        const evSym = String(payload.symbol || '').trim().toUpperCase();
        const adapterStatus = payload.adapterStatus as
          | {
              state?: 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR';
              active_channels?: string[];
              last_error?: string | null;
            }
          | undefined;
        const rawChannel =
          adapterStatus?.active_channels?.[0] ||
          (payload.channelName ? String(payload.channelName) : null);
        const channelSym = rawChannel && rawChannel.includes('@')
          ? rawChannel.split('@')[0].trim().toUpperCase()
          : '';
        const normCurSym = selectedSymbol.toUpperCase().replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
        const normEvSym = evSym.replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
        const normChanSym = channelSym.replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');

        const symbolDisqualified =
          (evInstId &&
            evInstId !== targetKey &&
            (!effectiveInstrumentId || evInstId !== effectiveInstrumentId.toUpperCase()) &&
            normEvSym &&
            normEvSym !== normCurSym) ||
          (normEvSym && normEvSym !== normCurSym) ||
          (normChanSym && normChanSym !== normCurSym);

        const activeProvUpper = (activeInstrument?.dataProvider || '').toUpperCase();
        const providerDisqualified =
          Boolean(evProvider && activeProvUpper && !evProvider.startsWith(activeProvUpper.split('_')[0]) && !activeProvUpper.startsWith(evProvider.split('_')[0]));

        const matchesCurrent =
          !symbolDisqualified &&
          !providerDisqualified &&
          ((!expectedProduct || evProduct === expectedProduct) ||
            Boolean(evProvider && activeProvUpper === evProvider));

        if (matchesCurrent) {
          const rawState =
            adapterStatus?.state ||
            (typeof payload.state === 'string'
              ? (payload.state as 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR')
              : undefined);

          if (rawState) {
            const rawErr =
              adapterStatus?.last_error ?? (payload.error ? String(payload.error) : null);
            setStreamStatus(
              rawState,
              rawChannel,
              rawErr,
            );
          }
        }
      } else if (event.type === 'live_trade_update') {
        if (isTickTimeframe(activeTimeframe)) {
          const p = event.payload as Record<string, unknown> | undefined;
          if (p && matchesActiveInstrumentEvent(p.instrumentId, p.symbol)) {
            const price = Number(p.price ?? p.p);
            const qty = Number(p.qty ?? p.quantity ?? p.q ?? 1);
            const ts = Number(p.timestampMs ?? p.ts ?? Date.now());
            const rawSide = String(p.side || '').toUpperCase();
            const side: 'BUY' | 'SELL' | 'UNKNOWN' =
              rawSide === 'BUY' || rawSide === 'SELL' ? rawSide : 'UNKNOWN';
            if (Number.isFinite(price) && price > 0) {
              lastDirectTradeTickMs = Date.now();
              pushAggregatedTick(
                price,
                Number.isFinite(qty) && qty > 0 ? qty : 1,
                Number.isFinite(ts) && ts > 0 ? ts : Date.now(),
                side,
                typeof p.instrumentId === 'string' ? p.instrumentId : undefined,
              );
            }
          }
        }
      } else if (event.type === 'live_quote_update') {
        const p = event.payload;
        const instId = String(p?.instrumentId || '').trim();
        if (instId) {
          const store = useAppStore.getState();
          const prevSnap = liveMarketBus.getLatestQuote(instId) ?? store.tickerSnapshots[instId];
          const quoteSnap = buildQuoteTickerSnapshot(p, prevSnap);
          if (quoteSnap) {
            // Instant 0ms delivery to non-React subscribers (canvas overlays, orderflow widgets)
            liveMarketBus.publishQuote(quoteSnap);
            // Coalesced batch mutation into Zustand (prevents full tickerSnapshots clone on every WS tick)
            quoteFlusher.enqueue(quoteSnap.instrumentId, quoteSnap);
            // Keep price alerts and paper order/position fills exact on every live tick
            if (typeof quoteSnap.lastPrice === 'number' && quoteSnap.lastPrice > 0) {
              store.evaluatePriceAlerts(quoteSnap.instrumentId, quoteSnap.lastPrice);
              store.evaluatePaperOrdersAndPositions(
                quoteSnap.lastPrice,
                quoteSnap.updatedAtMs || Date.now(),
                quoteSnap.instrumentId,
              );
              // Quote-driven Tick Bar fallback for Forex/CFD/NSE instruments without trade tape
              if (
                isTickTimeframe(activeTimeframe) &&
                Date.now() - lastDirectTradeTickMs > 2_000 &&
                matchesActiveInstrumentEvent(quoteSnap.instrumentId, p?.symbol) &&
                quoteSnap.lastPrice !== lastTickQuotePrice
              ) {
                lastTickQuotePrice = quoteSnap.lastPrice;
                pushAggregatedTick(
                  quoteSnap.lastPrice,
                  1,
                  quoteSnap.updatedAtMs || Date.now(),
                  'UNKNOWN',
                  quoteSnap.instrumentId,
                );
              }
            }
          }
        }
      } else if (event.type === 'stream_gap_recorded') {
        const payload = event.payload;
        const eventInstId = String(payload.instrumentId || '').toUpperCase();
        const eventTf = String(payload.timeframe || '');
        const partialCandle = payload.candle as CanonicalCandle | undefined;
        if (
          eventInstId === targetKey &&
          isSameTimeframe(eventTf, activeTimeframe) &&
          partialCandle &&
          isValidCanonicalCandle(partialCandle)
        ) {
          controllerRef.current?.updateCandle(partialCandle);
          recordLiveCandleUpdate(partialCandle);
          const hasVdtLiveTarget =
            Boolean(useAppStore.getState().vdtProfileSettings?.enabled) ||
            drawingsRef.current.some((d) => d.tool === 'frvdt');
          if (
            hasVdtLiveTarget ||
            drawingsRef.current.some((d) => d.tool === 'avp' || d.tool === 'frvp' || d.tool === 'adp' || d.tool === 'frdp')
          ) {
            const now = Date.now();
            if (now - lastSvgTickTimeRef.current >= 80) {
              lastSvgTickTimeRef.current = now;
              svgViewportHostRef.current?.syncNow(false);
              if (hasVdtLiveTarget) {
                vdtProfileOverlayRef?.current?.requestDraw();
              }
            }
          }
        }
      } else if (event.type === 'live_footprint_update') {
        const fpEvent = event.payload as unknown as FootprintLiveUpdateEvent;
        const eventInstId = String(fpEvent?.instrumentId || fpEvent?.symbol || '')
          .trim()
          .toUpperCase();
        const eventTf = String(fpEvent?.timeframe || '');
        const isActiveFpMatch =
          isSameTimeframe(eventTf, activeTimeframe) &&
          (eventInstId === targetKey ||
            (!effectiveInstrumentId &&
              String(fpEvent?.symbol || '').toUpperCase() === selectedSymbol.toUpperCase()));

        const hasDeltaProfile = drawingsRef.current.some((d) => d.tool === 'adp' || d.tool === 'frdp' || d.tool === 'frvdt');
        const wantsVdtFp = Boolean(useAppStore.getState().vdtProfileSettings?.enabled);
        const ofm = useAppStore.getState().orderflowMarkersSettings;
        const wantsOrderflowMarkersFp = Boolean(
          ofm?.divergenceMarkersEnabled ||
            ofm?.hvnProfileEnabled ||
            ofm?.imbalanceLevelsEnabled ||
            ofm?.heavyAbsorptionEnabled,
        );
        const wantsLiveFp = isTradeFootprintActive || isOrderflowBarFootprintActiveRef.current;
        if ((wantsLiveFp || hasDeltaProfile || wantsVdtFp || wantsOrderflowMarkersFp) && isActiveFpMatch && fpEvent?.candle) {
          historicalDataManager.applyLiveFootprint(eventInstId, eventTf, fpEvent);
          const merged = mergeLiveFootprintUpdate(footprintCandlesMapRef.current, fpEvent, {
            expectedInstrumentId: effectiveInstrumentId,
            expectedTimeframe: activeTimeframe,
            maxCandles: 500,
          });
          if (merged) {
            liveMarketBus.publishFootprint(fpEvent);
            if (isOrderflowBarFootprintActiveRef.current) {
              const nowSync = Date.now();
              if (nowSync - lastDerivedFpSyncMsRef.current >= 120) {
                lastDerivedFpSyncMsRef.current = nowSync;
                syncDerivedBarFootprintsRef.current();
              }
            } else if (isTradeFootprintActive) {
              footprintOverlayRef.current?.applyLiveUpdate(fpEvent);
            }
            if (hasDeltaProfile || wantsVdtFp || wantsOrderflowMarkersFp) {
              const now = Date.now();
              if (now - lastSvgTickTimeRef.current >= 80) {
                lastSvgTickTimeRef.current = now;
                svgViewportHostRef.current?.syncNow(false);
                orderflowMarkersOverlayRef.current?.requestDraw();
                if (wantsVdtFp || drawingsRef.current.some((d) => d.tool === 'frvdt')) {
                  vdtProfileOverlayRef?.current?.requestDraw();
                }
              }
            }
            if (!footprintSummaryTimerRef.current) {
              footprintSummaryTimerRef.current = setTimeout(() => {
                footprintSummaryTimerRef.current = null;
                const sorted = Array.from(footprintCandlesMapRef.current.values()).sort(
                  (a, b) => a.candleOpenMs - b.candleOpenMs,
                );
                footprintCandlesSortedRef.current = sorted;
                const latest = sorted.length > 0 ? sorted[sorted.length - 1] : null;
                const anyGap = sorted.some(
                  (c) =>
                    c.completenessStatus === 'PARTIAL_RECONNECT_GAP' ||
                    c.completenessStatus === 'GAP_DETECTED' ||
                    c.completenessStatus === 'DEGRADED_LOCAL_OVERFLOW' ||
                    c.completenessStatus === 'DEGRADED_UNKNOWN_ATTRIBUTION',
                );
                setFootprintMeta((prev) => ({
                  ...prev,
                  latestCandle: latest,
                  candleCount: footprintCandlesMapRef.current.size,
                  hasGap: anyGap,
                }));
                setFootprintVersion((v) => (v + 1) % 1_000_000_000);
              }, 160);
            }
          }
        }
      }
    });

    return () => {
      isEffectDisposed = true;
      pendingTickFormingCandle = null;
      if (
        tickFrameRafId !== null &&
        typeof window !== 'undefined' &&
        typeof window.cancelAnimationFrame === 'function'
      ) {
        window.cancelAnimationFrame(tickFrameRafId);
        tickFrameRafId = null;
      }
      // Dispose without flushing so symbol/timeframe switches never write stale candles/quotes into Zustand
      quoteFlusher.dispose();
      candleFlusher.dispose();
      if (footprintSummaryTimerRef.current) {
        clearTimeout(footprintSummaryTimerRef.current);
        footprintSummaryTimerRef.current = null;
      }
      unsubscribe();
    };
  }, [
    effectiveInstrumentId,
    selectedSymbol,
    activeTimeframe,
    activeInstrument?.productType,
    activeInstrument?.dataProvider,
    isTradeFootprintActive,
    recordLiveCandleUpdate,
    setStreamStatus,
  ]);

}
