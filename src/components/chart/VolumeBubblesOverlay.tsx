import React, {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { backendClient } from '../../services/backend-client';
import { computeReplayCutoffTimestampMs } from '../../utils/timeframe';
import { useAppStore } from '../../store/useAppStore';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import type {
  CanonicalCandle,
  FootprintCandle,
  Instrument,
  Timeframe,
  TimeSalesTradeRecord,
} from '../../types/market';
import {
  declutterAndPositionBubbles,
  formatBubblePrice,
  isForexInstrument,
  SvgBubbleLayer,
  type BubbleCandidate,
  type PositionedBubble,
} from './bubble-layout';

export interface VolumeBubblesOverlayHandle {
  syncNow: (useFlushSync?: boolean) => void;
}

interface VolumeBubblesOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
  footprintCandlesMapRef: React.MutableRefObject<Map<number, FootprintCandle>>;
  instrument: Instrument | null;
  selectedSymbol: string;
  timeframe?: Timeframe;
  svgTick: number;
}

interface StoredBubbleTrade {
  key: string;
  trade: TimeSalesTradeRecord;
}

export const VolumeBubblesOverlay = forwardRef<VolumeBubblesOverlayHandle, VolumeBubblesOverlayProps>(
  function VolumeBubblesOverlay(
    {
      controllerRef,
      plotBounds,
      candles,
      footprintCandlesMapRef,
      instrument,
      selectedSymbol,
      timeframe = '1m',
      svgTick,
    },
    ref,
  ) {
  const rawUid = useId();
  const scopeId = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');

  const chartSettings = useAppStore((s) => s.chartSettings);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const replayCutoffMs = useMemo(
    () => computeReplayCutoffTimestampMs(candles, isReplayActive),
    [candles, isReplayActive],
  );
  const targetInstrumentId = instrument?.id || selectedInstrumentId || selectedSymbol;
  const targetSymbol = instrument?.symbol || selectedSymbol;
  const enabled = Boolean(chartSettings.showLargeOrderBubbles) && !isForexInstrument(instrument, targetInstrumentId);
  const [paintTick, setPaintTick] = useState(0);
  const isCommittingRef = useRef(true);
  isCommittingRef.current = true;

  useLayoutEffect(() => {
    isCommittingRef.current = false;
  });

  useImperativeHandle(
    ref,
    () => ({
      syncNow: (useFlushSync = false) => {
        const bump = () => setPaintTick((t) => (t + 1) % 1_000_000_000);
        if (useFlushSync && !isCommittingRef.current) {
          try {
            flushSync(bump);
            return;
          } catch {
            // Fall back to scheduled update if called from an unsupported lifecycle context
          }
        }
        bump();
      },
    }),
    [],
  );
  const minQty = Math.max(0, Number(chartSettings.bigTradesMinQty ?? 0));
  const aggMs = Math.max(0, Number(chartSettings.bigTradesAggregationMs ?? 0));

  const [liveTrades, setLiveTrades] = useState<StoredBubbleTrade[]>([]);
  const [base1mCandles, setBase1mCandles] = useState<CanonicalCandle[]>([]);
  const [base1mFpMap, setBase1mFpMap] = useState<Map<number, FootprintCandle>>(() => new Map());
  const seenKeysRef = useRef<Set<string>>(new Set());
  const activeTargetRef = useRef<string>(targetInstrumentId);

  // Immediately clear live bubbles & base 1m cache on instrument switch
  useEffect(() => {
    activeTargetRef.current = targetInstrumentId;
    seenKeysRef.current.clear();
    setLiveTrades([]);
    setBase1mCandles([]);
    setBase1mFpMap(new Map());
  }, [targetInstrumentId]);

  // Fetch timeframe-independent base 1m candles + 1m Footprint clusters whenever chart TF != 1m
  const hasRealCandles = candles.length >= 2;
  useEffect(() => {
    if (!enabled || !hasRealCandles || timeframe === '1m') {
      if (timeframe === '1m') {
        setBase1mCandles([]);
        setBase1mFpMap(new Map());
      }
      return;
    }

    let cancelled = false;
    const reqInstId = targetInstrumentId;
    const reqSymbol = targetSymbol;

    const loadBase1m = async () => {
      try {
        if (typeof backendClient.fetchCandles === 'function') {
          const resp = await backendClient.fetchCandles({
            instrumentId: reqInstId,
            symbol: reqSymbol,
            timeframe: '1m',
            limit: 500,
          });
          if (!cancelled && activeTargetRef.current === reqInstId && Array.isArray(resp?.candles) && resp.candles.length > 0) {
            setBase1mCandles(resp.candles);
          }
        }
      } catch {
        // Ignore gracefully and retain fallback to active candles if base 1m unavailable
      }

      try {
        const provider =
          instrument?.dataProvider ||
          (reqInstId.startsWith('BINANCE')
            ? 'BINANCE'
            : reqInstId.startsWith('COINDCX')
              ? 'COINDCX'
              : reqInstId.startsWith('FYERS')
                ? 'FYERS'
                : 'OTHER');
        if ((provider === 'BINANCE' || provider === 'COINDCX' || provider === 'FYERS') && typeof backendClient.fetchFootprintClusters === 'function') {
          const fpResp = await backendClient.fetchFootprintClusters({
            instrumentId: reqInstId,
            symbol: reqSymbol,
            timeframe: '1m',
            limit: 260,
          });
          if (!cancelled && activeTargetRef.current === reqInstId && Array.isArray(fpResp?.candles) && fpResp.candles.length > 0) {
            const nextMap = new Map<number, FootprintCandle>();
            for (const c of fpResp.candles) {
              nextMap.set(c.candleOpenMs, c);
            }
            setBase1mFpMap(nextMap);
          }
        }
      } catch {
        // Optional historical 1m footprint fetch
      }
    };

    void loadBase1m();
    return () => {
      cancelled = true;
    };
  }, [enabled, hasRealCandles, timeframe, targetInstrumentId, targetSymbol, instrument?.dataProvider]);

  // Poll live Time & Sales with per-effect in-flight mutex & race protection when Volume Bubbles are ON (paused in Replay)
  useEffect(() => {
    if (!enabled || isReplayActive) {
      return;
    }

    let cancelled = false;
    let localInFlight = false;
    const reqInstId = targetInstrumentId;
    const reqSymbol = targetSymbol;

    const pollOnce = async () => {
      if (cancelled || localInFlight) return;
      localInFlight = true;
      try {
        const resp = await backendClient.fetchTimeSales({
          instrumentId: reqInstId,
          symbol: reqSymbol,
          limit: 120,
          seedRecent: true,
        });
        if (cancelled || activeTargetRef.current !== reqInstId) {
          return;
        }
        const respInst = String(resp?.instrumentId || '').trim().toUpperCase();
        if (respInst && respInst !== reqInstId.trim().toUpperCase()) {
          return;
        }
        const incoming = Array.isArray(resp?.trades) ? resp.trades : [];
        if (incoming.length === 0) return;

        // Disambiguate identical fills within the same batch using batch occurrence index
        const batchFingerprintCounts = new Map<string, number>();
        const additions: StoredBubbleTrade[] = [];

        for (const t of incoming) {
          if (!t || !Number.isFinite(t.price) || !Number.isFinite(t.quantity) || t.quantity <= 0) {
            continue;
          }
          let dedupKey: string;
          if (t.hasExplicitTradeId && t.tradeId) {
            dedupKey = `id:${t.tradeId}`;
          } else {
            const fpBase = `fp:${t.timestampMs}:${t.price}:${t.quantity}:${t.aggressorSide}`;
            const occ = batchFingerprintCounts.get(fpBase) ?? 0;
            batchFingerprintCounts.set(fpBase, occ + 1);
            dedupKey = `${fpBase}#${occ}`;
          }
          if (seenKeysRef.current.has(dedupKey)) {
            continue;
          }
          seenKeysRef.current.add(dedupKey);
          additions.push({ key: dedupKey, trade: t });
        }

        if (additions.length > 0) {
          setLiveTrades((prev) => {
            const next = [...prev, ...additions].slice(-250);
            if (seenKeysRef.current.size > 1000) {
              const retained = new Set<string>();
              for (let i = 0; i < next.length; i++) {
                retained.add(next[i].key);
              }
              seenKeysRef.current = retained;
            }
            return next;
          });
        }
      } catch {
        // Preserve existing rendered bubbles on transient API/network errors
      } finally {
        localInFlight = false;
      }
    };

    void pollOnce();
    const timer = window.setInterval(() => {
      void pollOnce();
    }, 2000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [enabled, isReplayActive, targetInstrumentId, targetSymbol]);

  const displayBubbles = useMemo<PositionedBubble[]>(() => {
    void svgTick;
    if (!enabled) return [];

    const visibleLiveTrades =
      replayCutoffMs !== null
        ? liveTrades.filter((item) => item.trade.timestampMs <= replayCutoffMs)
        : liveTrades;

    // 1. Live Time & Sales processing (Timeframe-Independent: fixed ms bucket, NOT active TF candle!)
    let aggregatedLive: Array<{
      key: string;
      side: 'BUY' | 'SELL';
      qty: number;
      price: number;
      timestampMs: number;
    }> = [];

    const effectiveAggMs = aggMs > 0 ? aggMs : candles.length >= 2 && minQty === 0 ? 15_000 : 0;

    if (effectiveAggMs > 0) {
      const buckets = new Map<
        string,
        { key: string; side: 'BUY' | 'SELL'; qty: number; priceSum: number; ts: number }
      >();
      for (const item of visibleLiveTrades) {
        const t = item.trade;
        const side: 'BUY' | 'SELL' = t.aggressorSide === 'SELL' ? 'SELL' : 'BUY';
        const bucketTs = Math.floor(t.timestampMs / effectiveAggMs) * effectiveAggMs;
        const priceSlot =
          t.price >= 1000
            ? Math.round(t.price / 2) * 2
            : t.price >= 10
              ? Math.round(t.price * 2) / 2
              : Number(t.price.toFixed(3));
        const bKey = `${bucketTs}:${side}:${priceSlot}`;
        const cur = buckets.get(bKey);
        if (!cur) {
          buckets.set(bKey, {
            key: `agg:${bKey}`,
            side,
            qty: t.quantity,
            priceSum: t.price * t.quantity,
            ts: bucketTs,
          });
        } else {
          cur.qty += t.quantity;
          cur.priceSum += t.price * t.quantity;
        }
      }
      for (const b of buckets.values()) {
        aggregatedLive.push({
          key: b.key,
          side: b.side,
          qty: b.qty,
          price: b.priceSum / Math.max(1e-9, b.qty),
          timestampMs: b.ts,
        });
      }
    } else {
      for (const item of visibleLiveTrades) {
        const t = item.trade;
        aggregatedLive.push({
          key: item.key,
          side: t.aggressorSide === 'SELL' ? 'SELL' : 'BUY',
          qty: t.quantity,
          price: t.price,
          timestampMs: t.timestampMs,
        });
      }
    }

    if (minQty > 0) {
      aggregatedLive = aggregatedLive.filter((b) => b.qty >= minQty);
    } else if (candles.length >= 2 && aggregatedLive.length > 3) {
      const qtys = aggregatedLive.map((b) => b.qty);
      const mean = qtys.reduce((a, b) => a + b, 0) / qtys.length;
      const variance = qtys.reduce((a, b) => a + (b - mean) ** 2, 0) / qtys.length;
      const std = Math.sqrt(variance);
      const autoLiveThr = Math.max(mean + 1.5 * std, 0.1);
      aggregatedLive = aggregatedLive
        .filter((b) => b.qty >= autoLiveThr)
        .sort((a, b) => b.qty - a.qty)
        .slice(0, 2);
    } else if (candles.length >= 2) {
      aggregatedLive = aggregatedLive.filter((b) => b.qty >= 0.05);
    }

    // Track 1m-minute buckets covered by live prints so historical 1m clusters don't double-plot on live ticks
    const liveMinuteBuckets = new Set<number>();
    for (const b of aggregatedLive) {
      liveMinuteBuckets.add(Math.floor(b.timestampMs / 60_000) * 60_000);
    }

    // 2. Timeframe-Independent Historical Source: prefer base 1m Footprint & Candles when available
    const useBase1mCandles = timeframe !== '1m' && base1mCandles.length >= 20;
    const useBase1mFp = timeframe !== '1m' && base1mFpMap.size > 0;

    const minChartMs = candles.length > 0 ? candles[0].openTimeMs : 0;
    const rawMaxMs = candles.length > 0 ? candles[candles.length - 1].openTimeMs + 86_400_000 : Infinity;
    const maxChartMs = replayCutoffMs !== null ? Math.min(rawMaxMs, replayCutoffMs) : rawMaxMs;

    const sourceCandles = (useBase1mCandles ? base1mCandles : candles)
      .filter((c) => c.openTimeMs >= minChartMs && c.openTimeMs <= maxChartMs)
      .slice(-400);
    const fpMap = useBase1mFp ? base1mFpMap : footprintCandlesMapRef.current;

    const historicalRaw: Array<{
      key: string;
      side: 'BUY' | 'SELL';
      qty: number;
      price: number;
      timestampMs: number;
    }> = [];

    const fpCoveredMs = new Set<number>();

    if (sourceCandles.length > 0 && fpMap.size > 0) {
      const fpSamples: Array<{ candleMs: number; price: number; side: 'BUY' | 'SELL'; mag: number }> = [];
      for (const c of sourceCandles) {
        const fp = fpMap.get(c.openTimeMs);
        if (!fp || !Array.isArray(fp.levels) || fp.levels.length === 0) continue;
        fpCoveredMs.add(c.openTimeMs);
        const minBucket = Math.floor(c.openTimeMs / 60_000) * 60_000;
        if (liveMinuteBuckets.has(minBucket)) continue;

        const sortedLevels = [...fp.levels].sort(
          (a, b) => Math.abs(b.delta || b.totalVolume) - Math.abs(a.delta || a.totalVolume),
        );
        for (const lvl of sortedLevels.slice(0, 1)) {
          const rawDelta = Number.isFinite(lvl.delta) ? lvl.delta : 0;
          const mag = rawDelta !== 0 ? Math.abs(rawDelta) : lvl.totalVolume;
          if (mag <= 0) continue;
          fpSamples.push({
            candleMs: c.openTimeMs,
            price: lvl.priceLevel,
            side: rawDelta >= 0 ? 'BUY' : 'SELL',
            mag,
          });
        }
      }

      if (fpSamples.length > 0) {
        const mags = fpSamples.map((s) => s.mag);
        const mean = mags.reduce((a, b) => a + b, 0) / mags.length;
        const variance = mags.reduce((a, b) => a + (b - mean) ** 2, 0) / mags.length;
        const autoThr = Math.max(0.05, mean + 1.65 * Math.sqrt(variance));
        const effThr = minQty > 0 ? minQty : autoThr;

        const sortedFiltered = fpSamples
          .filter((s) => s.mag >= effThr)
          .sort((a, b) => b.mag - a.mag);
        const filtered = minQty > 0 ? sortedFiltered : sortedFiltered.slice(0, 14);

        for (const s of filtered) {
          historicalRaw.push({
            key: `fp:${s.candleMs}:${s.price}:${s.side}`,
            side: s.side,
            qty: s.mag,
            price: s.price,
            timestampMs: s.candleMs,
          });
        }
      }
    }

    // Cover older visible bars that lack Footprint data (using 1m base candles when available)
    const uncoveredCandles = sourceCandles.filter(
      (c) => !liveMinuteBuckets.has(Math.floor(c.openTimeMs / 60_000) * 60_000) && !fpCoveredMs.has(c.openTimeMs),
    );
    if (sourceCandles.length >= 20 && uncoveredCandles.length >= 10) {
      const vols = uncoveredCandles.map((c) => Number(c.volume || 0)).filter((v) => v > 0);
      if (vols.length >= 10) {
        const meanVol = vols.reduce((a, b) => a + b, 0) / vols.length;
        const varVol = vols.reduce((a, b) => a + (b - meanVol) ** 2, 0) / vols.length;
        const autoVolThr = Math.max(0.05, meanVol + 1.65 * Math.sqrt(varVol));
        const effThr = minQty > 0 ? minQty : autoVolThr;
        const sortedSpikes = uncoveredCandles
          .filter((c) => Number(c.volume || 0) >= effThr)
          .sort((a, b) => Number(b.volume || 0) - Number(a.volume || 0));
        const spikes = minQty > 0 ? sortedSpikes : sortedSpikes.slice(0, 12);

        for (const c of spikes) {
          const isBuy = c.close >= c.open;
          const range = Math.max(1e-9, c.high - c.low);
          const anchorPrice = isBuy ? c.low + range * 0.42 : c.high - range * 0.42;
          historicalRaw.push({
            key: `ohlc:${c.openTimeMs}:${isBuy ? 'BUY' : 'SELL'}`,
            side: isBuy ? 'BUY' : 'SELL',
            qty: Number(c.volume || 0),
            price: anchorPrice,
            timestampMs: c.openTimeMs,
          });
        }
      }
    }

    const candidates: BubbleCandidate[] = [
      ...aggregatedLive,
      ...historicalRaw,
    ].map((item, idx) => {
      const timeStr = new Date(item.timestampMs).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      const sideLabel = item.side === 'BUY' ? '🟢 LARGE BUY' : '🔴 LARGE SELL';
      const tooltip = `${sideLabel} • Qty: ${item.qty.toFixed(2)} • Price: ${formatBubblePrice(item.price)} • ${timeStr}`;
      return {
        key: item.key,
        side: item.side,
        qty: item.qty,
        price: item.price,
        timestampMs: item.timestampMs,
        tooltip,
        isLivePrint: idx < aggregatedLive.length,
      };
    });

    return declutterAndPositionBubbles(candidates, {
      candles,
      controller: controllerRef.current,
      plotBounds,
      minQty,
    });
  }, [
    enabled,
    liveTrades,
    candles,
    timeframe,
    base1mCandles,
    base1mFpMap,
    footprintCandlesMapRef,
    controllerRef,
    plotBounds,
    minQty,
    aggMs,
    replayCutoffMs,
    svgTick,
    paintTick,
  ]);

  return (
    <SvgBubbleLayer
      testId="volume-bubbles-overlay"
      scopeId={scopeId}
      enabled={enabled}
      plotBounds={plotBounds}
      bubbles={displayBubbles}
      getItemTestId={(b) =>
        b.isLivePrint
          ? b.side === 'BUY'
            ? 'chart-3d-ball-buy'
            : 'chart-3d-ball-sell'
          : b.side === 'BUY'
            ? 'chart-volume-bubble-buy'
            : 'chart-volume-bubble-sell'
      }
    />
  );
});
