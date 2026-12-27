import React, { useEffect, useRef, useState } from 'react';
import {
  FOOTPRINT_LOOKBACK_MS,
  computeThirtyDayBarBudget,
  historicalDataManager,
} from '../../../services/historical-data-manager';
import { backendClient } from '../../../services/backend-client';
import { useAppStore } from '../../../store/useAppStore';
import type {
  FootprintAvailability,
  FootprintCandle,
  Timeframe,
  Instrument,
  BackendConnectionState,
  OrderflowMarkersSettings,
} from '../../../types/market';
import { getNominalTimeframeDurationSec } from '../../../utils/timeframe';
import { rendererFrameCapController } from '../../../utils/frameRateLimiter';
import type { FootprintCanvasHandle } from '../FootprintCanvasOverlay';
import { isForexInstrument } from '../../../utils/orderflowTarget';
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

  const [initialFpLoadSeq, setInitialFpLoadSeq] = useState(0);

  // 2c. Load persisted + in-memory Footprint clusters whenever Footprint overlay or Delta Profile is active
  useEffect(() => {
    footprintCandlesMapRef.current.clear();
    footprintCandlesSortedRef.current = [];
    footprintOverlayRef.current?.clear();
    const isForex = isForexInstrument(activeInstrument ?? null, effectiveInstrumentId || selectedSymbol);
    const wantsOrderflowMarkersFp =
      Boolean(
        orderflowMarkersSettings.divergenceMarkersEnabled ||
          orderflowMarkersSettings.hvnProfileEnabled ||
          orderflowMarkersSettings.imbalanceLevelsEnabled ||
          orderflowMarkersSettings.heavyAbsorptionEnabled,
      ) && !isForex;
    if (
      !isFootprintActive &&
      !hasDeltaProfileTool &&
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

    const applyFootprintList = (
      incoming: FootprintCandle[],
      availability: FootprintAvailability | null,
      loading: boolean,
    ) => {
      const mergedMap = footprintCandlesMapRef.current;
      for (const c of incoming) {
        const existing = mergedMap.get(c.candleOpenMs);
        if (!existing || (c.updatedAtMs ?? 0) >= (existing.updatedAtMs ?? 0)) {
          mergedMap.set(c.candleOpenMs, c);
        }
      }
      const sortedMerged = Array.from(mergedMap.values()).sort(
        (a, b) => a.candleOpenMs - b.candleOpenMs,
      );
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

      if (useAppStore.getState().isReplayActive) {
        return;
      }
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
        if (cancelled || useAppStore.getState().isReplayActive) return;
        const sortedMerged = applyFootprintList(
          fpWindow.candles,
          fpWindow.availability ?? null,
          false,
        );
        setInitialFpLoadSeq((s) => (s + 1) % 1_000_000);

        // For dense timeframes, progressively backfill older chunks within the active hardware-profile budget.
        if (isFootprintActive && targetHistoryBars > immediateBars && fpWindow.hasMoreBefore && sortedMerged.length > 0) {
          let oldestMs = sortedMerged[0].candleOpenMs;
          const maxBudget = targetHistoryBars;
          for (let step = 0; step < 20 && !cancelled && oldestMs > historyStartMs; step += 1) {
            await new Promise((r) => setTimeout(r, 10));
            if (cancelled || useAppStore.getState().isReplayActive) break;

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

            if (cancelled || useAppStore.getState().isReplayActive) break;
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
    orderflowMarkersSettings.divergenceMarkersEnabled,
    orderflowMarkersSettings.hvnProfileEnabled,
    orderflowMarkersSettings.imbalanceLevelsEnabled,
    orderflowMarkersSettings.heavyAbsorptionEnabled,
    setCandlesAndGaps,
  ]);

  // 2d. Tail self-heal: if the candlestick series finishes loading newer right-edge bar(s)
  // (e.g. today's live forming 1D candle) after initial footprint load, hydrate those missing tail bar(s) cleanly.
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const latestChartBarOpenMs = useAppStore((s) =>
    s.candles.length > 0 ? s.candles[s.candles.length - 1]?.openTimeMs ?? 0 : 0,
  );
  const lastTailHydrateKeyRef = useRef<string>('');
  useEffect(() => {
    if (!isFootprintActive || isReplayActive || connectionState !== 'CONNECTED' || latestChartBarOpenMs <= 0) return;
    if (footprintCandlesMapRef.current.has(latestChartBarOpenMs)) return;
    if (footprintCandlesSortedRef.current.length === 0) return;

    const tailKey = `${(effectiveInstrumentId || selectedSymbol).trim().toUpperCase()}::${activeTimeframe}::${latestChartBarOpenMs}`;
    if (lastTailHydrateKeyRef.current === tailKey) return;
    lastTailHydrateKeyRef.current = tailKey;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (
        cancelled ||
        useAppStore.getState().isReplayActive ||
        footprintCandlesMapRef.current.has(latestChartBarOpenMs)
      ) {
        return;
      }
      void backendClient
        .fetchFootprintClusters({
          instrumentId: effectiveInstrumentId,
          symbol: selectedSymbol,
          timeframe: activeTimeframe,
          limit: 6,
        })
        .then((resp) => {
          if (
            cancelled ||
            useAppStore.getState().isReplayActive ||
            !resp?.candles ||
            resp.candles.length === 0
          ) {
            return;
          }
          const mergedMap = footprintCandlesMapRef.current;
          let changed = false;
          for (const c of resp.candles) {
            const existing = mergedMap.get(c.candleOpenMs);
            if (
              !existing ||
              (c.updatedAtMs ?? 0) > (existing.updatedAtMs ?? 0) ||
              c.totalVolume > existing.totalVolume ||
              c.levels.length > existing.levels.length
            ) {
              mergedMap.set(c.candleOpenMs, c);
              changed = true;
            }
          }
          if (!changed) return;
          const sortedMerged = Array.from(mergedMap.values()).sort(
            (a, b) => a.candleOpenMs - b.candleOpenMs,
          );
          footprintCandlesSortedRef.current = sortedMerged;
          if (isOrderflowBarFootprintActiveRef.current) {
            syncDerivedBarFootprintsRef.current();
          } else {
            footprintOverlayRef.current?.setCandles(sortedMerged);
          }
          setFootprintMeta((prev) => ({
            ...prev,
            loading: false,
            availability: resp.availability ?? prev.availability,
            latestCandle: sortedMerged[sortedMerged.length - 1] ?? prev.latestCandle,
            candleCount: sortedMerged.length,
          }));
          setFootprintVersion((v) => (v + 1) % 1_000_000_000);
          setSvgTick((t) => t + 1);
        })
        .catch(() => {});
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    isFootprintActive,
    isReplayActive,
    initialFpLoadSeq,
    connectionState,
    effectiveInstrumentId,
    selectedSymbol,
    activeTimeframe,
    latestChartBarOpenMs,
  ]);

}
