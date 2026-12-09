import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  AreaSeries,
  BarSeries,
  BaselineSeries,
  CandlestickSeries,
  LineSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Time,
} from 'lightweight-charts';
import { Maximize2 } from 'lucide-react';
import { buildChartSeriesForType, usesLogicalOrderflowTimeMap } from '../../chart-engine/chart-type-switcher';
import { backendClient } from '../../services/backend-client';
import { historicalDataManager } from '../../services/historical-data-manager';
import { useAppStore } from '../../store/useAppStore';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
import { mergeCandlePreservingRange } from '../../utils/candle-merge';
import { isSameTimeframe } from '../../utils/timeframe';
import type { CanonicalCandle, ChartTabItem, Timeframe } from '../../types/market';

export interface SecondaryChartSlotProps {
  tab: ChartTabItem;
  isActive: boolean;
  slotIndex: number;
  onSelect: () => void;
  onMaximize?: () => void;
}

const QUICK_TIMEFRAMES: Timeframe[] = ['5m', '15m', '1h', '4h', '1D'];

export const SecondaryChartSlot: React.FC<SecondaryChartSlotProps> = ({
  tab,
  isActive,
  slotIndex,
  onSelect,
  onMaximize,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null);
  const barSeriesRef = useRef<ISeriesApi<'Bar', Time> | null>(null);
  const lineSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const areaSeriesRef = useRef<ISeriesApi<'Area', Time> | null>(null);
  const baselineSeriesRef = useRef<ISeriesApi<'Baseline', Time> | null>(null);
  const candlesCacheRef = useRef<CanonicalCandle[]>([]);
  const appTheme = useAppStore((s) => s.appTheme);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const connectionState = useAppStore((s) => s.connectionState);
  const isDark = appTheme !== 'light';
  const [lastPrice, setLastPrice] = useState<number | null>(null);

  const renderSlotData = useCallback(
    (rawList: readonly CanonicalCandle[], fitViewport = false) => {
      const chart = chartRef.current;
      const candleS = seriesRef.current;
      const barS = barSeriesRef.current;
      const lineS = lineSeriesRef.current;
      const areaS = areaSeriesRef.current;
      const baseS = baselineSeriesRef.current;
      if (!chart || !candleS || !barS || !lineS || !areaS || !baseS || rawList.length === 0) {
        return;
      }
      const secondaryLimit = rendererFrameCapController.getProfileBudgets().secondarySlotLimit;
      const sliced = rawList.length > secondaryLimit ? rawList.slice(-secondaryLimit) : rawList;
      candlesCacheRef.current = sliced.slice();

      const ct = tab.chartType || 'candlestick';
      const settings = useAppStore.getState().chartSettings;
      const pipe = buildChartSeriesForType({
        candles: sliced,
        chartType: ct,
        settings,
      });

      const isLine = ct === 'line';
      const isArea = ct === 'area';
      const isBase = ct === 'baseline';
      const isBar = ct === 'bar';
      const isCandle = !isLine && !isArea && !isBase && !isBar;

      candleS.applyOptions({ visible: isCandle });
      barS.applyOptions({ visible: isBar });
      lineS.applyOptions({ visible: isLine });
      areaS.applyOptions({ visible: isArea });
      baseS.applyOptions({ visible: isBase });

      if (isLine) {
        lineS.setData(pipe.lineData);
        candleS.setData([]);
        barS.setData([]);
        areaS.setData([]);
        baseS.setData([]);
      } else if (isArea) {
        areaS.setData(pipe.lineData);
        candleS.setData([]);
        barS.setData([]);
        lineS.setData([]);
        baseS.setData([]);
      } else if (isBase) {
        if (pipe.lineData.length > 0) {
          let minV = Infinity;
          let maxV = -Infinity;
          for (const pt of pipe.lineData) {
            if (pt.value < minV) minV = pt.value;
            if (pt.value > maxV) maxV = pt.value;
          }
          const mid = Number.isFinite(minV) && Number.isFinite(maxV) ? (minV + maxV) * 0.5 : pipe.lineData[0].value;
          baseS.applyOptions({
            baseValue: {
              type: 'price',
              price: (settings.baselineBasePrice ?? 0) > 0 ? settings.baselineBasePrice! : mid,
            },
          });
        }
        baseS.setData(pipe.lineData);
        candleS.setData([]);
        barS.setData([]);
        lineS.setData([]);
        areaS.setData([]);
      } else if (isBar) {
        barS.setData(pipe.candleData);
        candleS.setData([]);
        lineS.setData([]);
        areaS.setData([]);
        baseS.setData([]);
      } else {
        candleS.setData(pipe.candleData);
        barS.setData([]);
        lineS.setData([]);
        areaS.setData([]);
        baseS.setData([]);
      }

      if (fitViewport) {
        chart.timeScale().fitContent();
      }
      setLastPrice(sliced[sliced.length - 1].close);
    },
    [tab.chartType],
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
      timeScale: {
        borderColor: isDark ? 'rgba(42, 46, 57, 0.6)' : 'rgba(224, 227, 235, 0.8)',
        timeVisible: true,
        secondsVisible: false,
      },
      rightPriceScale: {
        borderColor: isDark ? 'rgba(42, 46, 57, 0.6)' : 'rgba(224, 227, 235, 0.8)',
        scaleMargins: { top: 0.1, bottom: 0.1 },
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
    const barSeries = chart.addSeries(BarSeries, {
      upColor: '#089981',
      downColor: '#F23645',
      visible: false,
    });
    const lineSeries = chart.addSeries(LineSeries, {
      color: '#2962FF',
      lineWidth: 2,
      visible: false,
    });
    const areaSeries = chart.addSeries(AreaSeries, {
      lineColor: '#2962FF',
      topColor: 'rgba(41, 98, 255, 0.35)',
      bottomColor: 'rgba(41, 98, 255, 0)',
      lineWidth: 2,
      visible: false,
    });
    const baselineSeries = chart.addSeries(BaselineSeries, {
      baseValue: { type: 'price', price: 0 },
      topLineColor: '#089981',
      bottomLineColor: '#F23645',
      lineWidth: 2,
      visible: false,
    });

    chartRef.current = chart;
    seriesRef.current = series;
    barSeriesRef.current = barSeries;
    lineSeriesRef.current = lineSeries;
    areaSeriesRef.current = areaSeries;
    baselineSeriesRef.current = baselineSeries;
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
      rendererFrameCapController.unregisterChartPanel(panelKey);
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      if (ro) ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      barSeriesRef.current = null;
      lineSeriesRef.current = null;
      areaSeriesRef.current = null;
      baselineSeriesRef.current = null;
    };
  }, [tab.instrumentId, tab.symbol, tab.timeframe, tab.id, renderSlotData]);

  // Re-render secondary slot series cleanly when chartSettings or tab.chartType updates
  useEffect(() => {
    if (candlesCacheRef.current.length > 0) {
      renderSlotData(candlesCacheRef.current, false);
    }
  }, [chartSettings, tab.chartType, renderSlotData]);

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

  // Apply theme palette changes without tearing down chart controllers or streams
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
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
      },
    });
  }, [isDark]);

  // Live WebSocket streaming listener (throttled state header updates on secondary panels)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.insiderview?.stream?.onEvent) return;
    const panelKey = `secondary-slot-${tab.id}`;
    let pendingCandle: CanonicalCandle | null = null;

    const unsubscribe = window.insiderview.stream.onEvent((event) => {
      if (event.type === 'live_candle_update' && event.payload) {
        const payload = event.payload as unknown as {
          instrumentId?: string;
          symbol?: string;
          timeframe?: string;
          candle?: CanonicalCandle;
        };
        const targetId = tab.instrumentId || tab.symbol;
        const pId = payload.instrumentId || payload.symbol;
        if (
          (pId === targetId || payload.symbol === tab.symbol) &&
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
            const ct = tab.chartType || 'candlestick';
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
            } else if (ct === 'area') {
              areaSeriesRef.current?.update({ time: t, value: c.close });
            } else if (ct === 'baseline') {
              baselineSeriesRef.current?.update({ time: t, value: c.close });
            } else if (ct === 'bar') {
              barSeriesRef.current?.update({
                time: t,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
              });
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
        const pId = payload.instrumentId || payload.symbol;
        if (
          (pId === targetId || payload.symbol === tab.symbol) &&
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
      // Update only this secondary slot's own tab without mutating the active tab
      useAppStore.setState((prev) => ({
        chartTabs: prev.chartTabs.map((t) => (t.id === tab.id ? { ...t, timeframe: tf } : t)),
      }));
    },
    [tab.id]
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
              ${lastPrice.toFixed(2)}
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
            ct === 'volume-bars' ||
            ct === 'delta-bars'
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
      />
    </div>
  );
};
