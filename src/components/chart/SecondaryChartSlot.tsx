import React, { useEffect, useRef, useState, useCallback } from 'react';
import { createChart, CandlestickSeries, type IChartApi, type ISeriesApi, type Time } from 'lightweight-charts';
import { Maximize2 } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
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
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const [lastPrice, setLastPrice] = useState<number | null>(null);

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

    chartRef.current = chart;
    seriesRef.current = series;

    // Fetch initial candles for this specific slot
    let isMounted = true;

    void backendClient
      .fetchCandles({
        instrumentId: tab.instrumentId,
        symbol: tab.symbol,
        timeframe: tab.timeframe,
        limit: 150,
      })
      .then((data) => {
        if (!isMounted || !data || !data.candles) return;
        const formatted = data.candles.map((c: CanonicalCandle) => ({
          time: Math.floor(c.openTimeMs / 1000) as Time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        }));
        series.setData(formatted);
        chart.timeScale().fitContent();
        if (data.candles.length > 0) {
          setLastPrice(data.candles[data.candles.length - 1].close);
        }
      })
      .catch((err) => {
        console.warn(`[SecondaryChartSlot ${tab.symbol}] candle load error:`, err);
      });

    // Resize observer
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        const last = entries[entries.length - 1];
        if (!last) return;
        const { width, height } = last.contentRect;
        if (width > 0 && height > 0) {
          chart.applyOptions({ width, height });
        }
      });
      ro.observe(el);
    }

    return () => {
      isMounted = false;
      if (ro) ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [tab.instrumentId, tab.symbol, tab.timeframe, isDark]);

  // Live WebSocket streaming listener
  useEffect(() => {
    if (typeof window === 'undefined' || !window.insiderview?.stream?.onEvent) return;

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
          payload.timeframe === tab.timeframe &&
          payload.candle &&
          seriesRef.current
        ) {
          const c = payload.candle;
          seriesRef.current.update({
            time: Math.floor(c.openTimeMs / 1000) as Time,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
          });
          setLastPrice(c.close);
        }
      }
    });

    return () => unsubscribe();
  }, [tab.instrumentId, tab.symbol, tab.timeframe]);

  const handleTimeframeChange = useCallback(
    (e: React.MouseEvent, tf: Timeframe) => {
      e.stopPropagation();
      useAppStore.getState().updateActiveTabInfo({ timeframe: tf });
      // Also update slot's own tab in chartTabs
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
          {lastPrice !== null && (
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
