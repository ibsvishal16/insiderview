import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  CandlestickSeries,
  LineSeries,
  PriceScaleMode,
  TickMarkType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Time,
} from '../../tv-engine';
import { Maximize2 } from 'lucide-react';
import { formatBottomAxisTick, formatCrosshairAxisTime } from '../../chart-engine/CandlestickChartController';
import { buildChartSeriesForType, usesLogicalOrderflowTimeMap } from '../../chart-engine/chart-type-switcher';
import { resolveExchangeIanaTimezone } from '../../utils/timezones';
import { backendClient } from '../../services/backend-client';
import { isSameInstrumentId } from '../../services/cloudSyncClient';
import { historicalDataManager } from '../../services/historical-data-manager';
import { useAppStore } from '../../store/useAppStore';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
import { mergeCandlePreservingRange } from '../../utils/candle-merge';
import { isSameTimeframe } from '../../utils/timeframe';
import {
  findNearestSyncedBarMatch,
  multiChartSyncBus,
} from '../../utils/multiChartSyncBus';
import type { CanonicalCandle, ChartTabItem, Timeframe } from '../../types/market';

export interface SecondaryChartSlotProps {
  tab: ChartTabItem;
  isActive: boolean;
  slotIndex: number;
  onSelect: () => void;
  onMaximize?: () => void;
}

const QUICK_TIMEFRAMES: Timeframe[] = ['5m', '15m', '1h', '4h', '1D'];

function normalizeLogicalMapSec(raw: number): number {
  return raw > 1e11 ? Math.floor(raw / 1000) : raw;
}

function normalizeLogicalMapMs(raw: number): number {
  return raw > 1e11 ? raw : raw * 1000;
}

function resolveSecondarySlotCurrencyPrefix(instrumentId: string, symbol: string): string {
  const upId = (instrumentId || '').trim().toUpperCase();
  const upSym = (symbol || '').trim().toUpperCase();
  if (
    upId.startsWith('FYERS:') ||
    upId.startsWith('NSE:') ||
    upId.startsWith('BSE:') ||
    upId.startsWith('MCX:') ||
    upSym.endsWith('INR')
  ) {
    return '₹';
  }
  if (upId.startsWith('EXNESS:') || upId.startsWith('SWISSQUOTE:') || upId.startsWith('DUKASCOPY:')) {
    return '';
  }
  return '$';
}

export const SecondaryChartSlot: React.FC<SecondaryChartSlotProps> = React.memo(({
  tab,
  isActive,
  slotIndex,
  onSelect,
  onMaximize,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null);
  const lineSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const candlesCacheRef = useRef<CanonicalCandle[]>([]);
  const appTheme = useAppStore((s) => s.appTheme);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const drawings = useAppStore((s) => s.drawings);
  const drawingsHidden = useAppStore((s) => s.drawingsHidden);
  const connectionState = useAppStore((s) => s.connectionState);
  const [overlayTick, setOverlayTick] = useState(0);
  const slotExchangeIana = useAppStore((s) => {
    const inst =
      s.instruments.find((i) => i.id === tab.instrumentId) ??
      s.instruments.find((i) => i.symbol === tab.symbol);
    return resolveExchangeIanaTimezone(inst);
  });
  const isDark = appTheme !== 'light';
  const [lastPrice, setLastPrice] = useState<number | null>(null);
  const loadingOlderRef = useRef(false);
  const renderedCountRef = useRef(0);
  const renderedTimeSecsRef = useRef<number[]>([]);
  const renkoTimeMapRef = useRef<Map<number, number>>(new Map());
  const chartTypeRef = useRef(tab.chartType || 'candlestick');
  chartTypeRef.current = tab.chartType || 'candlestick';

  const matchingDrawings = useMemo(() => {
    if (drawingsHidden || drawings.length === 0) return [];
    const targetInst = (tab.instrumentId || tab.symbol).trim().toUpperCase();
    const targetSym = tab.symbol.trim().toUpperCase();
    return drawings.filter((d) => {
      if (d.visible === false || !Array.isArray(d.points) || d.points.length === 0) return false;
      const dInst = (d.instrumentId || '').trim().toUpperCase();
      if (!dInst) return false;
      return (
        dInst === targetInst ||
        dInst === targetSym ||
        isSameInstrumentId(dInst, targetInst) ||
        dInst.endsWith(`:${targetSym}`)
      );
    });
  }, [drawings, drawingsHidden, tab.instrumentId, tab.symbol]);

  const hasMatchingDrawingsRef = useRef(matchingDrawings.length > 0);
  hasMatchingDrawingsRef.current = matchingDrawings.length > 0;
  const pricePrefix = useMemo(
    () => resolveSecondarySlotCurrencyPrefix(tab.instrumentId, tab.symbol),
    [tab.instrumentId, tab.symbol],
  );

  const renderSlotData = useCallback(
    (rawList: readonly CanonicalCandle[], fitViewport = false) => {
      const chart = chartRef.current;
      const candleS = seriesRef.current;
      const lineS = lineSeriesRef.current;
      if (!chart || !candleS || !lineS || rawList.length === 0) {
        return;
      }
      const secondaryLimit = rendererFrameCapController.getProfileBudgets().secondarySlotLimit;
      const maxRetainedBars = Math.max(secondaryLimit, 35_000);
      const sliced = rawList.length > maxRetainedBars ? rawList.slice(-maxRetainedBars) : rawList;
      candlesCacheRef.current = sliced.slice();

      const ct = chartTypeRef.current;
      const settings = useAppStore.getState().chartSettings;
      const pipe = buildChartSeriesForType({
        candles: sliced,
        chartType: ct,
        settings,
      });

      const isLine = ct === 'line';
      const isCandle = !isLine;

      const prevRange = !fitViewport ? chart.timeScale().getVisibleLogicalRange() : null;
      const prevTimeSecs = renderedTimeSecsRef.current;
      const prevRenkoTimeMap = renkoTimeMapRef.current;
      const prevAnchorIdx =
        prevRange && prevTimeSecs.length > 0
          ? Math.max(0, Math.min(prevTimeSecs.length - 1, Math.round(prevRange.from)))
          : -1;
      const prevAnchorTime = prevAnchorIdx >= 0 ? prevTimeSecs[prevAnchorIdx] : undefined;

      candleS.applyOptions({ visible: isCandle });
      lineS.applyOptions({ visible: isLine, lineType: 0 });

      if (isLine) {
        lineS.setData(pipe.lineData);
        candleS.setData([]);
      } else {
        const visibleCandles =
          ct === 'point-and-figure' || ct === 'footprint' || settings.orderflowBarFootprintOverlay
            ? pipe.candleData.map((bar) => {
                const up = bar.close >= bar.open;
                const col = up ? settings.bullishColor : settings.bearishColor;
                return { ...bar, color: col, borderColor: col, wickColor: col };
              })
            : pipe.candleData;
        candleS.setData(visibleCandles);
        lineS.setData([]);
      }

      const nextTimeSecs = (isLine ? pipe.lineData : pipe.candleData).map((d) =>
        Number(d.time),
      );
      renderedTimeSecsRef.current = nextTimeSecs;
      renkoTimeMapRef.current = pipe.renkoTimeMap;
      renderedCountRef.current = nextTimeSecs.length;

      if (fitViewport) {
        chart.timeScale().fitContent();
      } else if (
        prevRange &&
        prevAnchorTime !== undefined &&
        prevAnchorIdx >= 0 &&
        nextTimeSecs.length > 0
      ) {
        // Preserve exact anchor bar index via binary search so right-edge live appends do not jump
        // while left-edge older history prepends keep the user's exact candles locked in place.
        let nextAnchorIdx = prevAnchorIdx;
        if (usesLogicalOrderflowTimeMap(ct)) {
          const prevRaw = prevRenkoTimeMap.get(prevAnchorTime);
          const prevSourceMs =
            typeof prevRaw === 'number' && Number.isFinite(prevRaw)
              ? normalizeLogicalMapMs(prevRaw)
              : undefined;
          if (typeof prevSourceMs === 'number' && Number.isFinite(prevSourceMs)) {
            let lo = 0;
            let hi = nextTimeSecs.length - 1;
            let found = nextTimeSecs.length - 1;
            while (lo <= hi) {
              const mid = (lo + hi) >> 1;
              const tSec = nextTimeSecs[mid];
              const mapped = pipe.renkoTimeMap.get(tSec);
              const srcMs = mapped !== undefined ? normalizeLogicalMapMs(mapped) : tSec * 1000;
              if (srcMs >= prevSourceMs) {
                found = mid;
                hi = mid - 1;
              } else {
                lo = mid + 1;
              }
            }
            nextAnchorIdx = found;
          }
        } else {
          let lo = 0;
          let hi = nextTimeSecs.length - 1;
          let found = nextTimeSecs.length - 1;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (nextTimeSecs[mid] >= prevAnchorTime) {
              found = mid;
              hi = mid - 1;
            } else {
              lo = mid + 1;
            }
          }
          nextAnchorIdx = found;
        }
        const delta = nextAnchorIdx - prevAnchorIdx;
        if (delta !== 0) {
          chart.timeScale().setVisibleLogicalRange({
            from: prevRange.from + delta,
            to: prevRange.to + delta,
          });
        }
      }
      setLastPrice(sliced[sliced.length - 1].close);
    },
    [],
  );

  // Initialize and mount LightweightCharts
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      width: el.clientWidth || 400,
      height: el.clientHeight || 300,
      layout: {
        background: { color: isDark ? '#131722' : '#ffffff' },
        textColor: isDark ? '#787B86' : '#131722',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: isDark ? 'rgba(42, 46, 57, 0.4)' : 'rgba(235, 238, 244, 0.7)' },
        horzLines: { color: isDark ? 'rgba(42, 46, 57, 0.4)' : 'rgba(235, 238, 244, 0.7)' },
      },
      localization: {
        timeFormatter: (time: Time): string => {
          const st = useAppStore.getState();
          const inst =
            st.instruments.find((i) => i.id === tab.instrumentId) ??
            st.instruments.find((i) => i.symbol === tab.symbol);
          const logicalMap = usesLogicalOrderflowTimeMap(chartTypeRef.current)
            ? renkoTimeMapRef.current
            : undefined;
          return formatCrosshairAxisTime(
            time,
            logicalMap,
            st.chartSettings.timezone,
            false,
            resolveExchangeIanaTimezone(inst),
          );
        },
      },
      timeScale: {
        borderColor: isDark ? 'rgba(42, 46, 57, 0.6)' : 'rgba(224, 227, 235, 0.8)',
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
          const st = useAppStore.getState();
          const inst =
            st.instruments.find((i) => i.id === tab.instrumentId) ??
            st.instruments.find((i) => i.symbol === tab.symbol);
          const logicalMap = usesLogicalOrderflowTimeMap(chartTypeRef.current)
            ? renkoTimeMapRef.current
            : undefined;
          return formatBottomAxisTick(time, tickMarkType, logicalMap, {
            timezone: st.chartSettings.timezone,
            exchangeTimezone: resolveExchangeIanaTimezone(inst),
            showDateLabels: st.chartSettings.showDateLabels,
            showTimeLabels: st.chartSettings.showTimeLabels,
          });
        },
      },
      rightPriceScale: {
        borderColor: isDark ? 'rgba(42, 46, 57, 0.6)' : 'rgba(224, 227, 235, 0.8)',
        scaleMargins: { top: 0.12, bottom: 0.10 },
      },
      crosshair: {
        mode: 1,
      },
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#089981',
      downColor: '#F23645',
      borderUpColor: '#089981',
      borderDownColor: '#F23645',
      wickUpColor: '#089981',
      wickDownColor: '#F23645',
    });
    const lineSeries = chart.addSeries(LineSeries, {
      color: '#2962FF',
      lineWidth: 2,
      visible: false,
    });

    chartRef.current = chart;
    seriesRef.current = series;
    lineSeriesRef.current = lineSeries;
    const panelKey = `secondary-slot-${tab.id}`;
    rendererFrameCapController.registerChartPanel(panelKey, false);

    let isMounted = true;
    const secondaryLimit = rendererFrameCapController.getProfileBudgets().secondarySlotLimit;
    const applySlotCandles = (rawList: readonly CanonicalCandle[]) => {
      if (!isMounted || !rawList || rawList.length === 0) return;
      renderSlotData(rawList, true);
    };

    const cached = historicalDataManager.getSeriesWindow(
      tab.instrumentId || tab.symbol,
      tab.timeframe,
    );
    if (cached && cached.candles.length > 0) {
      applySlotCandles(cached.candles);
    } else {
      void historicalDataManager
        .loadInitialWindow({
          instrumentId: tab.instrumentId,
          symbol: tab.symbol,
          timeframe: tab.timeframe,
          limit: secondaryLimit,
        })
        .then((data) => {
          if (isMounted && data?.candles?.length) {
            applySlotCandles(data.candles);
          }
        })
        .catch((err) => {
          if (isMounted) {
            console.warn(`[SecondaryChartSlot ${tab.symbol}] candle load error:`, err);
          }
        });
    }

    // Multi-Chart 60Hz Crosshair Sync (zero React re-renders)
    let isApplyingRemoteCrosshair = false;
    const onSecondaryCrosshairMove = (param: { time?: Time; point?: { x: number; y: number } }) => {
      if (!isMounted || isApplyingRemoteCrosshair) return;
      const st = useAppStore.getState();
      if (st.multiChartLayout === '1x' || !st.multiChartSync.crosshair) return;
      if (typeof param.time === 'number' && Number.isFinite(param.time)) {
        // Resolve real Unix timestamp (seconds) when this pane uses a logical orderflow time map
        const mappedRaw = usesLogicalOrderflowTimeMap(chartTypeRef.current)
          ? renkoTimeMapRef.current.get(param.time)
          : param.time;
        if (typeof mappedRaw !== 'number' || !Number.isFinite(mappedRaw)) return;
        const realTimeSec = normalizeLogicalMapSec(mappedRaw);

        const activeS = chartTypeRef.current === 'line' ? lineSeries : series;
        const yPrice =
          param.point && typeof activeS.coordinateToPrice === 'function'
            ? activeS.coordinateToPrice(param.point.y)
            : null;
        multiChartSyncBus.publishCrosshair({
          sourceSlotId: tab.id,
          timeSec: realTimeSec,
          price: typeof yPrice === 'number' && Number.isFinite(yPrice) ? yPrice : null,
          symbol: tab.symbol,
        });
      } else {
        multiChartSyncBus.clear(tab.id);
      }
    };
    chart.subscribeCrosshairMove(onSecondaryCrosshairMove);

    const unsubscribeSyncBus = multiChartSyncBus.subscribe((ev) => {
      if (!isMounted || ev.sourceSlotId === tab.id) return;
      const st = useAppStore.getState();
      if (ev.sourceSlotId !== '__broadcast__' && (st.multiChartLayout === '1x' || !st.multiChartSync.crosshair)) {
        return;
      }
      isApplyingRemoteCrosshair = true;
      try {
        if (ev.timeSec === null) {
          if (typeof chart.clearCrosshairPosition === 'function') {
            chart.clearCrosshairPosition();
          }
          return;
        }
        const activeS = chartTypeRef.current === 'line' ? lineSeries : series;
        const sameSymbol = Boolean(ev.symbol && ev.symbol === tab.symbol);

        // Handle logical-time-mapped chart types (Renko / Range / Volume / Delta)
        if (usesLogicalOrderflowTimeMap(chartTypeRef.current) && renkoTimeMapRef.current.size > 0) {
          let bestKey: number | null = null;
          let bestRealSec = -Infinity;
          let minRealSec = Infinity;
          let maxRealSec = -Infinity;
          renkoTimeMapRef.current.forEach((rawReal, logicalKey) => {
            const realSec = normalizeLogicalMapSec(rawReal);
            if (realSec < minRealSec) minRealSec = realSec;
            if (realSec > maxRealSec) maxRealSec = realSec;
            if (realSec <= ev.timeSec! && realSec >= bestRealSec) {
              bestRealSec = realSec;
              bestKey = logicalKey;
            }
          });
          if (bestKey === null || ev.timeSec < minRealSec || ev.timeSec > maxRealSec + 7200) {
            if (typeof chart.clearCrosshairPosition === 'function') {
              chart.clearCrosshairPosition();
            }
            return;
          }
          const fallbackClose =
            candlesCacheRef.current.length > 0
              ? candlesCacheRef.current[candlesCacheRef.current.length - 1].close
              : 0;
          const targetPrice =
            sameSymbol && ev.price !== null && Number.isFinite(ev.price) ? ev.price : fallbackClose;
          if (typeof chart.setCrosshairPosition === 'function') {
            chart.setCrosshairPosition(targetPrice, bestKey as Time, activeS);
          }
          return;
        }

        const match = findNearestSyncedBarMatch(renderedTimeSecsRef.current, ev.timeSec);
        if (!match) {
          if (typeof chart.clearCrosshairPosition === 'function') {
            chart.clearCrosshairPosition();
          }
          return;
        }
        const snappedBar = candlesCacheRef.current[match.index];
        const fallbackPrice =
          snappedBar?.close ??
          (candlesCacheRef.current.length > 0
            ? candlesCacheRef.current[candlesCacheRef.current.length - 1].close
            : 0);
        const targetPrice =
          sameSymbol && ev.price !== null && Number.isFinite(ev.price) ? ev.price : fallbackPrice;
        if (typeof chart.setCrosshairPosition === 'function') {
          chart.setCrosshairPosition(targetPrice, match.timeSec as Time, activeS);
        }
      } catch {
        // Ignore if series has no matching coordinate
      } finally {
        isApplyingRemoteCrosshair = false;
      }
    });

    // Load older history automatically on zoom-out or scroll-left in secondary multi-chart panes
    // Coalesce drawing overlay sync via rAF and skip React re-renders completely when no drawings exist!
    let overlaySyncRaf = 0;
    const onSecondaryRangeChange = (logicalRange: { from: number; to: number } | null) => {
      if (isMounted && hasMatchingDrawingsRef.current && !overlaySyncRaf) {
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          overlaySyncRaf = window.requestAnimationFrame(() => {
            overlaySyncRaf = 0;
            if (isMounted) setOverlayTick((t) => (t + 1) % 1_000_000);
          });
        } else {
          setOverlayTick((t) => (t + 1) % 1_000_000);
        }
      }
      if (!isMounted || !logicalRange || loadingOlderRef.current || !window.insiderview?.candles) {
        return;
      }
      if (useAppStore.getState().isReplayActive) {
        return;
      }
      const identity = tab.instrumentId || tab.symbol;
      if (!historicalDataManager.shouldPrefetchOlder(identity, tab.timeframe, logicalRange)) {
        return;
      }
      const isDerived = usesLogicalOrderflowTimeMap(chartTypeRef.current);
      const upperId = identity.trim().toUpperCase();
      const upperSym = tab.symbol.trim().toUpperCase();
      const isDuka = upperId.startsWith('EXNESS:') && upperSym !== 'BTCUSD' && upperSym !== 'ETHUSD';
      const pageSize = historicalDataManager.computeRecommendedOlderPageSize(logicalRange, {
        isDukascopy: isDuka,
        isDerived,
      });

      loadingOlderRef.current = true;
      void historicalDataManager
        .loadOlderPage({
          instrumentId: tab.instrumentId,
          symbol: tab.symbol,
          timeframe: tab.timeframe,
          visibleRange: logicalRange,
          pageSize,
          ...(isDerived ? { maxActiveCandles: 35_000 } : {}),
        })
        .then((res) => {
          if (!isMounted || !res || (res.addedCount === 0 && res.evictedCount === 0)) return;
          renderSlotData(res.candles, false);
        })
        .catch(() => {})
        .finally(() => {
          loadingOlderRef.current = false;
        });
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onSecondaryRangeChange);

    // Resize observer with rAF coalescing
    let ro: ResizeObserver | null = null;
    let resizeRaf = 0;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        const last = entries[entries.length - 1];
        if (!last) return;
        const { width, height } = last.contentRect;
        if (width > 0 && height > 0) {
          if (resizeRaf) cancelAnimationFrame(resizeRaf);
          resizeRaf = requestAnimationFrame(() => {
            resizeRaf = 0;
            if (isMounted) chart.applyOptions({ width, height });
          });
        }
      });
      ro.observe(el);
    }

    return () => {
      isMounted = false;
      loadingOlderRef.current = false;
      renderedCountRef.current = 0;
      renderedTimeSecsRef.current = [];
      renkoTimeMapRef.current = new Map();
      candlesCacheRef.current = [];
      rendererFrameCapController.unregisterChartPanel(panelKey);
      if (overlaySyncRaf) cancelAnimationFrame(overlaySyncRaf);
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      if (ro) ro.disconnect();
      unsubscribeSyncBus();
      chart.unsubscribeCrosshairMove(onSecondaryCrosshairMove);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onSecondaryRangeChange);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      lineSeriesRef.current = null;
    };
  }, [tab.instrumentId, tab.symbol, tab.timeframe, tab.id]);

  // Re-render secondary slot series cleanly when chartSettings, resolved exchange timezone, or tab.chartType updates
  useEffect(() => {
    const chart = chartRef.current;
    if (chart) {
      const exchangeTz = slotExchangeIana;
      chart.applyOptions({
        localization: {
          timeFormatter: (time: Time): string => {
            const logicalMap = usesLogicalOrderflowTimeMap(chartTypeRef.current)
              ? renkoTimeMapRef.current
              : undefined;
            return formatCrosshairAxisTime(time, logicalMap, chartSettings.timezone, false, exchangeTz);
          },
        },
        timeScale: {
          tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
            const logicalMap = usesLogicalOrderflowTimeMap(chartTypeRef.current)
              ? renkoTimeMapRef.current
              : undefined;
            return formatBottomAxisTick(time, tickMarkType, logicalMap, {
              timezone: chartSettings.timezone,
              exchangeTimezone: exchangeTz,
              showDateLabels: chartSettings.showDateLabels,
              showTimeLabels: chartSettings.showTimeLabels,
            });
          },
        },
      });
    }
    if (candlesCacheRef.current.length > 0) {
      renderSlotData(candlesCacheRef.current, false);
    }
  }, [chartSettings, slotExchangeIana, tab.chartType, tab.instrumentId, tab.symbol, renderSlotData]);

  // Separate non-exclusive stream lease so backend reconnects re-subscribe without destroying the chart canvas
  useEffect(() => {
    if (!window.insiderview?.stream) return;
    const ownerId = `chart-slot:${tab.id}`;
    void backendClient
      .subscribeStream({
        instrumentId: tab.instrumentId,
        symbol: tab.symbol,
        timeframe: tab.timeframe,
        exclusiveView: false,
        autoBackfill: false,
        ownerId,
        streamType: 'BARS',
        reason: 'secondary_chart_slot',
      })
      .catch(() => {});

    return () => {
      void backendClient
        .unsubscribeStream({
          instrumentId: tab.instrumentId || tab.symbol,
          timeframe: tab.timeframe,
          ownerId,
        })
        .catch(() => {});
    };
  }, [tab.instrumentId, tab.symbol, tab.timeframe, tab.id, connectionState]);

  // Apply theme palette & price-scale mode changes without tearing down chart controllers or streams
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const effectiveMode = tab.priceScaleMode ?? (chartSettings.logScale ? 'logarithmic' : chartSettings.priceScaleMode);
    const tvScaleMode =
      effectiveMode === 'logarithmic'
        ? PriceScaleMode.Logarithmic
        : effectiveMode === 'percentage'
          ? PriceScaleMode.Percentage
          : effectiveMode === 'indexed100'
            ? PriceScaleMode.IndexedTo100
            : PriceScaleMode.Normal;
    chart.applyOptions({
      layout: {
        background: { color: isDark ? '#131722' : '#ffffff' },
        textColor: isDark ? '#787B86' : '#131722',
      },
      grid: {
        vertLines: { color: isDark ? 'rgba(42, 46, 57, 0.4)' : 'rgba(235, 238, 244, 0.7)' },
        horzLines: { color: isDark ? 'rgba(42, 46, 57, 0.4)' : 'rgba(235, 238, 244, 0.7)' },
      },
      timeScale: {
        borderColor: isDark ? 'rgba(42, 46, 57, 0.6)' : 'rgba(224, 227, 235, 0.8)',
      },
      rightPriceScale: {
        borderColor: isDark ? 'rgba(42, 46, 57, 0.6)' : 'rgba(224, 227, 235, 0.8)',
        mode: tvScaleMode,
        ...(typeof tab.autoScale === 'boolean' ? { autoScale: tab.autoScale } : {}),
      },
    });
    seriesRef.current?.applyOptions({
      upColor: chartSettings.bullishColor || '#089981',
      downColor: chartSettings.bearishColor || '#F23645',
      borderUpColor: chartSettings.bullishColor || '#089981',
      borderDownColor: chartSettings.bearishColor || '#F23645',
      wickUpColor: chartSettings.bullishColor || '#089981',
      wickDownColor: chartSettings.bearishColor || '#F23645',
    });
    if (hasMatchingDrawingsRef.current) {
      setOverlayTick((t) => (t + 1) % 1_000_000);
    }
  }, [
    isDark,
    chartSettings.priceScaleMode,
    chartSettings.logScale,
    chartSettings.bullishColor,
    chartSettings.bearishColor,
    tab.priceScaleMode,
    tab.autoScale,
  ]);

  // Live WebSocket streaming listener (throttled state header updates on secondary panels)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.insiderview?.stream?.onEvent) return;
    const panelKey = `secondary-slot-${tab.id}`;
    let pendingCandle: CanonicalCandle | null = null;

    const unsubscribe = window.insiderview.stream.onEvent((event) => {
      // Never inject live future ticks into secondary panes during Bar Replay
      if (useAppStore.getState().isReplayActive) return;

      if (event.type === 'live_candle_update' && event.payload) {
        const payload = event.payload as unknown as {
          instrumentId?: string;
          symbol?: string;
          timeframe?: string;
          candle?: CanonicalCandle;
        };
        const targetId = tab.instrumentId || tab.symbol;
        const pId = payload.instrumentId || payload.symbol || '';
        const matchesInstrument =
          (pId && isSameInstrumentId(pId, targetId)) ||
          (!payload.instrumentId && payload.symbol === tab.symbol);
        if (
          matchesInstrument &&
          isSameTimeframe(payload.timeframe, tab.timeframe) &&
          payload.candle &&
          seriesRef.current
        ) {
          const seriesWin = historicalDataManager.getSeriesWindow(targetId, tab.timeframe);
          const prevMatching =
            seriesWin?.liveCandle && seriesWin.liveCandle.openTimeMs === payload.candle.openTimeMs
              ? seriesWin.liveCandle
              : seriesWin?.candles.find((bar) => bar.openTimeMs === payload.candle!.openTimeMs);
          pendingCandle = mergeCandlePreservingRange(prevMatching, payload.candle);
          rendererFrameCapController.scheduleChartOverlay(panelKey, 'series-live', () => {
            const c = pendingCandle;
            if (!c || !seriesRef.current) return;
            const ct = chartTypeRef.current;
            const cache = candlesCacheRef.current;
            const matchIdx = cache.findIndex(
              (item) => Math.floor(item.openTimeMs / 1000) === Math.floor(c.openTimeMs / 1000),
            );
            if (matchIdx >= 0) {
              cache[matchIdx] = c;
            } else {
              cache.push(c);
            }
            if (
              usesLogicalOrderflowTimeMap(ct) ||
              ct === 'heikin-ashi' ||
              ct === 'hollow-candles' ||
              ct === 'volume-candles'
            ) {
              renderSlotData(cache, false);
              return;
            }
            const t = Math.floor(c.openTimeMs / 1000) as Time;
            if (ct === 'line') {
              lineSeriesRef.current?.update({ time: t, value: c.close });
            } else {
              seriesRef.current.update({
                time: t,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
              });
            }
            setLastPrice(c.close);
          });
        }
      } else if (event.type === 'candles_reconciled' && event.payload) {
        const payload = event.payload as unknown as {
          instrumentId?: string;
          symbol?: string;
          timeframe?: string;
          candles?: CanonicalCandle[];
        };
        const targetId = tab.instrumentId || tab.symbol;
        const pId = payload.instrumentId || payload.symbol || '';
        const matchesInstrument =
          (pId && isSameInstrumentId(pId, targetId)) ||
          (!payload.instrumentId && payload.symbol === tab.symbol);
        if (
          matchesInstrument &&
          isSameTimeframe(payload.timeframe, tab.timeframe) &&
          Array.isArray(payload.candles) &&
          payload.candles.length > 0 &&
          seriesRef.current
        ) {
          const rec = historicalDataManager.reconcileCandles(targetId, tab.timeframe, payload.candles);
          const mergedList = rec.candles && rec.candles.length > 0 ? rec.candles : payload.candles;
          renderSlotData(mergedList, false);
        }
      }
    });

    return () => unsubscribe();
  }, [tab.instrumentId, tab.symbol, tab.timeframe, tab.id]);

  const handleTimeframeChange = useCallback(
    (e: React.MouseEvent, tf: Timeframe) => {
      e.stopPropagation();
      const st = useAppStore.getState();
      if (st.multiChartSync.timeframe) {
        st.setActiveTimeframe(tf);
        useAppStore.setState((prev) => ({
          chartTabs: prev.chartTabs.map((t) => ({ ...t, timeframe: tf })),
        }));
      } else {
        useAppStore.setState((prev) => ({
          chartTabs: prev.chartTabs.map((t) => (t.id === tab.id ? { ...t, timeframe: tf } : t)),
        }));
      }
    },
    [tab.id],
  );

  return (
    <div
      data-testid={`multi-chart-slot-${slotIndex}`}
      data-slot-active={isActive ? 'true' : 'false'}
      onClick={onSelect}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        border: 'none',
        borderRadius: 0,
        background: isDark ? '#131722' : '#ffffff',
        cursor: 'pointer',
        boxSizing: 'border-box',
      }}
    >
      {/* Slot Mini Header Bar */}
      <div
        data-testid={`slot-header-${slotIndex}`}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '4px 8px',
          background: isDark ? '#1E222D' : '#F1F3F6',
          borderBottom: isDark ? '1px solid rgba(255, 255, 255, 0.06)' : '1px solid #E0E3EB',
          fontSize: '11px',
          height: '28px',
          boxSizing: 'border-box',
          zIndex: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span
            data-testid={`slot-badge-${slotIndex}`}
            style={{
              padding: '1px 5px',
              borderRadius: '3px',
              background: isActive
                ? 'var(--accent-primary, #2962FF)'
                : isDark
                  ? 'rgba(255, 255, 255, 0.12)'
                  : '#e2e8f0',
              color: isActive ? '#FFFFFF' : isDark ? '#FFFFFF' : '#1e293b',
              fontWeight: 600,
              fontSize: '10px',
              letterSpacing: '0.3px',
            }}
          >
            #{slotIndex + 1}{isActive ? ' ACTIVE' : ''}
          </span>
          <span style={{ fontWeight: 600, color: isDark ? '#D1D4DC' : '#0f172a' }}>
            {tab.symbol}
          </span>
          <span style={{ color: isDark ? '#787B86' : '#475569', fontSize: '10px' }}>
            {tab.timeframe}
          </span>
          {typeof lastPrice === 'number' && Number.isFinite(lastPrice) && (
            <span style={{ color: isDark ? '#089981' : '#047857', fontWeight: 600, marginLeft: 4 }}>
              {pricePrefix}{lastPrice.toFixed(lastPrice < 10 ? 4 : 2)}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          {QUICK_TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={(e) => handleTimeframeChange(e, tf)}
              style={{
                background:
                  tab.timeframe === tf
                    ? 'var(--accent-primary-muted, rgba(41, 98, 255, 0.16))'
                    : 'transparent',
                border:
                  tab.timeframe === tf
                    ? '1px solid var(--accent-primary, #2962FF)'
                    : 'none',
                color:
                  tab.timeframe === tf
                    ? 'var(--accent-primary, #2962FF)'
                    : isDark
                      ? '#787B86'
                      : '#475569',
                borderRadius: '3px',
                padding: '1px 4px',
                fontSize: '10px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {tf}
            </button>
          ))}

          {onMaximize && (
            <button
              type="button"
              title="Maximize this chart (1x)"
              onClick={(e) => {
                e.stopPropagation();
                onMaximize();
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: isDark ? '#787B86' : '#475569',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                padding: '2px',
                marginLeft: '4px',
              }}
            >
              <Maximize2 size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Chart Canvas Host */}
      <div
        ref={containerRef}
        onDoubleClick={(e) => {
          const chart = chartRef.current;
          const host = containerRef.current;
          if (!chart || !host) return;
          const rect = host.getBoundingClientRect();
          const relX = e.clientX - rect.left;
          const relY = e.clientY - rect.top;
          // Ignore double-clicks on right price scale or bottom time axis
          if (relX > rect.width - 56 || relY > rect.height - 26) return;
          const store = useAppStore.getState();
          store.setActiveChartTab(tab.id);
          const ct = tab.chartType;
          if (
            ct === 'renko' ||
            ct === 'line-break' ||
            ct === 'range-bars' ||
            ct === 'point-and-figure'
          ) {
            store.setSettingsModalOpen(true, ct);
          } else {
            store.setSettingsModalOpen(true, 'symbol');
          }
        }}
        style={{
          flex: 1,
          width: '100%',
          height: 'calc(100% - 28px)',
          position: 'relative',
        }}
      >
        {/* Lightweight synced read-only drawings overlay (zero base canvas redraws) */}
        {matchingDrawings.length > 0 && (() => {
          void overlayTick;
          const chart = chartRef.current;
          const ct = tab.chartType || 'candlestick';
          const activeS = ct === 'line' ? lineSeriesRef.current : seriesRef.current;
          if (!chart || !activeS) return null;
          const matching = matchingDrawings;
          const timeSecs = renderedTimeSecsRef.current;
          const ts = chart.timeScale();
          const resolveX = (tSec: number): number | null => {
            const direct = ts.timeToCoordinate(tSec as Time);
            if (direct !== null && Number.isFinite(direct)) return direct;
            if (timeSecs.length < 2) return null;
            const match = findNearestSyncedBarMatch(timeSecs, tSec);
            if (!match) return null;
            const x = ts.logicalToCoordinate(match.index as never);
            return x !== null && Number.isFinite(x) ? x : null;
          };
          return (
            <svg
              data-testid={`secondary-slot-drawings-${slotIndex}`}
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                pointerEvents: 'none',
                zIndex: 6,
                overflow: 'hidden',
              }}
            >
              {matching.map((d) => {
                const col = d.color || '#2962FF';
                const lw = Math.max(1, d.lineWidth || 1.5);
                const dash =
                  d.lineStyle === 'dashed' ? '5 4' : d.lineStyle === 'dotted' ? '2 3' : undefined;
                if (d.tool === 'hline' || d.tool === 'hray') {
                  const y = activeS.priceToCoordinate(d.points[0].price);
                  if (y === null || !Number.isFinite(y)) return null;
                  const xStart = d.tool === 'hray' ? resolveX(d.points[0].timeSec) ?? 0 : 0;
                  return (
                    <line
                      key={d.id}
                      x1={xStart}
                      x2="100%"
                      y1={y}
                      y2={y}
                      stroke={col}
                      strokeWidth={lw}
                      strokeDasharray={dash}
                    />
                  );
                }
                if (d.tool === 'vline') {
                  const x = resolveX(d.points[0].timeSec);
                  if (x === null) return null;
                  return (
                    <line
                      key={d.id}
                      x1={x}
                      x2={x}
                      y1="0"
                      y2="100%"
                      stroke={col}
                      strokeWidth={lw}
                      strokeDasharray={dash}
                    />
                  );
                }
                if (d.points.length >= 2) {
                  const x1 = resolveX(d.points[0].timeSec);
                  const y1 = activeS.priceToCoordinate(d.points[0].price);
                  const x2 = resolveX(d.points[1].timeSec);
                  const y2 = activeS.priceToCoordinate(d.points[1].price);
                  if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
                  if (d.tool === 'rectangle' || d.tool === 'fibRetracement') {
                    return (
                      <rect
                        key={d.id}
                        x={Math.min(x1, x2)}
                        y={Math.min(y1, y2)}
                        width={Math.max(1, Math.abs(x2 - x1))}
                        height={Math.max(1, Math.abs(y2 - y1))}
                        fill={col}
                        fillOpacity={0.12}
                        stroke={col}
                        strokeWidth={lw}
                        strokeDasharray={dash}
                      />
                    );
                  }
                  return (
                    <line
                      key={d.id}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke={col}
                      strokeWidth={lw}
                      strokeDasharray={dash}
                    />
                  );
                }
                return null;
              })}
            </svg>
          );
        })()}

        {/* Compact per-pane Bottom-Right Price-Axis Footer (%, log, A) */}
        {(() => {
          const paneMode =
            tab.priceScaleMode ??
            (chartSettings.logScale ? 'logarithmic' : chartSettings.priceScaleMode);
          const paneAuto = tab.autoScale ?? chartSettings.autoScale !== false;
          const isPercent = paneMode === 'percentage';
          const isLog = paneMode === 'logarithmic';
          const isDarkTheme = appTheme !== 'light';
          const btnStyle = (active: boolean): React.CSSProperties => ({
            background: active
              ? isDarkTheme
                ? 'rgba(41, 98, 255, 0.22)'
                : 'rgba(41, 98, 255, 0.14)'
              : 'transparent',
            color: active ? '#2962FF' : isDarkTheme ? '#9598A1' : '#5D606B',
            border: 'none',
            borderRadius: 3,
            padding: '0px 4px',
            height: 16,
            minWidth: 16,
            fontSize: 9.5,
            fontWeight: active ? 700 : 600,
            lineHeight: '15px',
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          });
          const updatePaneScale = (patch: Partial<Pick<ChartTabItem, 'priceScaleMode' | 'autoScale'>>) => {
            useAppStore.setState((prev) => ({
              chartTabs: prev.chartTabs.map((t) => (t.id === tab.id ? { ...t, ...patch } : t)),
            }));
          };
          return (
            <div
              data-testid={`secondary-price-scale-footer-${slotIndex}`}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'absolute',
                right: 3,
                bottom: 2,
                zIndex: 12,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 1,
                padding: '1px 2px',
                borderRadius: 3,
                background: isDarkTheme ? 'rgba(19, 23, 34, 0.9)' : 'rgba(255, 255, 255, 0.92)',
                border: `1px solid ${isDarkTheme ? 'rgba(54, 58, 69, 0.8)' : 'rgba(224, 227, 235, 0.95)'}`,
                pointerEvents: 'auto',
                userSelect: 'none',
              }}
            >
              <button
                type="button"
                data-testid={`secondary-scale-percent-btn-${slotIndex}`}
                aria-pressed={isPercent}
                title="Percentage Scale (%)"
                style={btnStyle(isPercent)}
                onClick={() => updatePaneScale({ priceScaleMode: isPercent ? 'regular' : 'percentage' })}
              >
                %
              </button>
              <button
                type="button"
                data-testid={`secondary-scale-log-btn-${slotIndex}`}
                aria-pressed={isLog}
                title="Logarithmic Scale (Log)"
                style={btnStyle(isLog)}
                onClick={() => updatePaneScale({ priceScaleMode: isLog ? 'regular' : 'logarithmic' })}
              >
                log
              </button>
              <button
                type="button"
                data-testid={`secondary-scale-auto-btn-${slotIndex}`}
                aria-pressed={paneAuto}
                title="Auto Scale"
                style={btnStyle(paneAuto)}
                onClick={() => updatePaneScale({ autoScale: !paneAuto })}
              >
                A
              </button>
            </div>
          );
        })()}
      </div>
    </div>
  );
});
