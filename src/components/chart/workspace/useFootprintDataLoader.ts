import React, { useEffect } from 'react';
import {
  FOOTPRINT_LOOKBACK_MS,
  computeThirtyDayBarBudget,
  historicalDataManager,
} from '../../../services/historical-data-manager';
import type {
  FootprintAvailability,
  FootprintCandle,
  Timeframe,
  ChartSettings,
  Instrument,
  BackendConnectionState,
  OrderflowMarkersSettings,
} from '../../../types/market';
import { getNominalTimeframeDurationSec } from '../../../utils/timeframe';
import { rendererFrameCapController } from '../../../utils/frameRateLimiter';
import type { FootprintCanvasHandle } from '../FootprintCanvasOverlay';
import { isForexInstrument } from '../../../chart-engine/volume-bubbles';
import type { AppState } from '../../../store/types';
import type { FootprintMetaState } from './drawingRenderTypes';

export interface UseFootprintDataLoaderParams {
  isFootprintActive: boolean;
  hasDeltaProfileTool: boolean;
  effectiveInstrumentId: string | undefined;
  selectedSymbol: string;
  activeTimeframe: Timeframe;
  activeInstrument: Instrument | undefined;
  connectionState: BackendConnectionState;
  chartSettings: ChartSettings;
  orderflowMarkersSettings: OrderflowMarkersSettings;
  isOrderflowBarFootprintActiveRef: React.MutableRefObject<boolean>;
  footprintCandlesMapRef: React.MutableRefObject<Map<number, FootprintCandle>>;
  footprintCandlesSortedRef: React.MutableRefObject<FootprintCandle[]>;
  footprintOverlayRef: React.MutableRefObject<FootprintCanvasHandle | null>;
  syncDerivedBarFootprintsRef: React.MutableRefObject<() => void>;
  setCandlesAndGaps: AppState['setCandlesAndGaps'];
  setFootprintMeta: React.Dispatch<React.SetStateAction<FootprintMetaState>>;
  setFootprintVersion: React.Dispatch<React.SetStateAction<number>>;
  setSvgTick: React.Dispatch<React.SetStateAction<number>>;
}

export function useFootprintDataLoader(params: UseFootprintDataLoaderParams): void {
  const {
    isFootprintActive,
    hasDeltaProfileTool,
    effectiveInstrumentId,
    selectedSymbol,
    activeTimeframe,
    activeInstrument,
    connectionState,
    chartSettings,
    orderflowMarkersSettings,
    isOrderflowBarFootprintActiveRef,
    footprintCandlesMapRef,
    footprintCandlesSortedRef,
    footprintOverlayRef,
    syncDerivedBarFootprintsRef,
    setCandlesAndGaps,
    setFootprintMeta,
    setFootprintVersion,
    setSvgTick,
  } = params;

  // 2c. Load persisted + in-memory Footprint clusters whenever Footprint overlay or Delta Profile is active
  useEffect(() => {
    footprintCandlesMapRef.current.clear();
    footprintCandlesSortedRef.current = [];
    footprintOverlayRef.current?.clear();
    const showVolumeBubbles = Boolean(chartSettings.showLargeOrderBubbles);
    const isForex = isForexInstrument(activeInstrument ?? null, effectiveInstrumentId || selectedSymbol);
    const wantsOrderflowMarkersFp =
      Boolean(orderflowMarkersSettings.divergenceMarkersEnabled) && !isForex;
    if (
      !isFootprintActive &&
      !hasDeltaProfileTool &&
      (!showVolumeBubbles || isForex) &&
      !wantsOrderflowMarkersFp
    ) {
      return;
    }
    if (connectionState !== 'CONNECTED') {
      return;
    }
    let cancelled = false;
    setFootprintMeta((prev) => ({ ...prev, loading: true, error: null }));

    const profileBudgets = rendererFrameCapController.getProfileBudgets();
    const targetHistoryBars = Math.min(
      computeThirtyDayBarBudget(activeTimeframe),
      profileBudgets.maxActiveCandles,
    );
    const timeframeMs = Math.max(
      1_000,
      (getNominalTimeframeDurationSec(activeTimeframe) ?? 60) * 1_000,
    );
    const historyStartMs = Date.now() - Math.min(FOOTPRINT_LOOKBACK_MS, targetHistoryBars * timeframeMs);
    const immediateBars = Math.min(
      targetHistoryBars,
      Math.max(profileBudgets.initialCandleLimit, profileBudgets.overlayMaxBars),
    );
    const historyPageSize = Math.max(250, Math.min(3000, profileBudgets.overlayMaxBars * 4));
    const fpIdentity = effectiveInstrumentId || selectedSymbol;

    const existingSeries = historicalDataManager.peekSwrSeriesWindow(fpIdentity, activeTimeframe);
    if (
      isFootprintActive &&
      (!existingSeries || (existingSeries.hasMoreBefore && existingSeries.candles.length < immediateBars))
    ) {
      void historicalDataManager
        .loadInitialWindow({
          instrumentId: effectiveInstrumentId,
          symbol: selectedSymbol,
          timeframe: activeTimeframe,
          limit: immediateBars,
          staleWhileRevalidate: true,
        })
        .then((res) => {
          if (cancelled) return;
          const prevCount = existingSeries?.candles.length ?? 0;
          if (res.candles.length > prevCount) {
            setCandlesAndGaps(res.candles, res.gaps, res.coverage ?? null, res.error ?? null);
          }
        })
        .catch(() => {});
    }

    const applyFootprintList = (
      incoming: FootprintCandle[],
      availability: FootprintAvailability | null,
      loading: boolean,
    ) => {
      const mergedMap = new Map<number, FootprintCandle>(footprintCandlesMapRef.current);
      for (const c of incoming) {
        const existing = mergedMap.get(c.candleOpenMs);
        if (!existing || (c.updatedAtMs ?? 0) >= (existing.updatedAtMs ?? 0)) {
          mergedMap.set(c.candleOpenMs, c);
        }
      }
      const sortedMerged = Array.from(mergedMap.values()).sort(
        (a, b) => a.candleOpenMs - b.candleOpenMs,
      );
      footprintCandlesMapRef.current = mergedMap;
      footprintCandlesSortedRef.current = sortedMerged;
      if (isOrderflowBarFootprintActiveRef.current) {
        syncDerivedBarFootprintsRef.current();
      } else {
        footprintOverlayRef.current?.setCandles(sortedMerged);
      }
      const latest = sortedMerged.length > 0 ? sortedMerged[sortedMerged.length - 1] : null;
      const hasGap = sortedMerged.some(
        (c) =>
          c.completenessStatus === 'PARTIAL_RECONNECT_GAP' ||
          c.completenessStatus === 'GAP_DETECTED' ||
          c.completenessStatus === 'BACKFILL_UNAVAILABLE' ||
          c.completenessStatus === 'DEGRADED_LOCAL_OVERFLOW' ||
          c.completenessStatus === 'DEGRADED_UNKNOWN_ATTRIBUTION',
      );
      setFootprintMeta({
        loading,
        error: null,
        availability,
        latestCandle: latest,
        candleCount: sortedMerged.length,
        hasGap,
      });
      setFootprintVersion((v) => (v + 1) % 1_000_000_000);
      setSvgTick((t) => t + 1);
      return sortedMerged;
    };

    const fpLoader = historicalDataManager.loadInitialFootprint({
      instrumentId: effectiveInstrumentId,
      symbol: selectedSymbol,
      timeframe: activeTimeframe,
      limit: immediateBars,
      ...(immediateBars >= targetHistoryBars ? { startTimeMs: historyStartMs } : {}),
      maxActiveFootprintCandles: targetHistoryBars,
    });
    void fpLoader
      .then(async (fpWindow) => {
        if (cancelled) return;
        const sortedMerged = applyFootprintList(
          fpWindow.candles,
          fpWindow.availability ?? null,
          false,
        );

        // For dense timeframes, progressively backfill older chunks within the active hardware-profile budget.
        if (isFootprintActive && targetHistoryBars > immediateBars && fpWindow.hasMoreBefore && sortedMerged.length > 0) {
          let oldestMs = sortedMerged[0].candleOpenMs;
          const maxBudget = targetHistoryBars;
          for (let step = 0; step < 20 && !cancelled && oldestMs > historyStartMs; step += 1) {
            await new Promise((r) => setTimeout(r, 10));
            if (cancelled) break;

            const currentWin = historicalDataManager.getFootprintWindow(fpIdentity, activeTimeframe);
            if (!currentWin || !currentWin.hasMoreBefore) break;

            const [candlePageRes, fpList] = await Promise.all([
              historicalDataManager.loadOlderPage({
                instrumentId: effectiveInstrumentId,
                symbol: selectedSymbol,
                timeframe: activeTimeframe,
                pageSize: historyPageSize,
                maxActiveCandles: maxBudget,
              }),
              historicalDataManager.loadOlderFootprintPage({
                instrumentId: effectiveInstrumentId,
                symbol: selectedSymbol,
                timeframe: activeTimeframe,
                endTimeMs: oldestMs - 1,
                limit: historyPageSize,
                maxActiveFootprintCandles: maxBudget,
              }),
            ]);

            if (cancelled) break;
            if (candlePageRes && candlePageRes.addedCount > 0) {
              setCandlesAndGaps(
                candlePageRes.candles,
                candlePageRes.gaps,
                candlePageRes.coverage ?? null,
                candlePageRes.error ?? null,
              );
            }
            if (fpList.length === 0 || fpList[0].candleOpenMs >= oldestMs) {
              break;
            }
            oldestMs = fpList[0].candleOpenMs;
            applyFootprintList(fpList, currentWin.availability ?? fpWindow.availability ?? null, false);
          }
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setFootprintMeta({
          loading: false,
          error: msg,
          availability: null,
          latestCandle: null,
          candleCount: 0,
          hasGap: false,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    isFootprintActive,
    effectiveInstrumentId,
    selectedSymbol,
    activeTimeframe,
    activeInstrument?.productType,
    connectionState,
    hasDeltaProfileTool,
    chartSettings.showLargeOrderBubbles,
    orderflowMarkersSettings.divergenceMarkersEnabled,
    setCandlesAndGaps,
  ]);

}
