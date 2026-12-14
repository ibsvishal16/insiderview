import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { buildIntraBarTicks } from '../utils/tickReplayEngine';
import {
  findNearestSyncedBarMatch,
  findNearestSyncedBarTimeSec,
  multiChartSyncBus,
} from '../utils/multiChartSyncBus';
import { useAppStore, DEFAULT_MULTI_CHART_SYNC } from '../store/useAppStore';
import { ReplayControlBar } from '../components/chart/ReplayControlBar';
import type { CanonicalCandle } from '../types/market';

function makeCandle(
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
): CanonicalCandle {
  return {
    symbol: 'BTCUSDT',
    timeframe: '15m',
    openTimeMs,
    open,
    high,
    low,
    close,
    volume,
    isComplete: true,
    source: 'rest',
    ingestedAt: new Date(openTimeMs).toISOString(),
  };
}

describe('ATAS Part 3: Tick-by-Tick Market Replay & Multi-Chart Sync', () => {
  beforeEach(() => {
    useAppStore.setState({
      isReplayActive: false,
      isReplaySelecting: false,
      isReplayPlaying: false,
      replayCutIndex: 0,
      replayGranularity: 'bar',
      replayTicksPerBar: 8,
      replayTickIndex: 0,
      replayCurrentTicks: [],
      replayFullCandles: [],
      candles: [],
      multiChartLayout: '1x',
      multiChartSync: { ...DEFAULT_MULTI_CHART_SYNC },
    });
  });

  it('reconstructs bullish and bearish intra-bar ticks preserving exact OHLCV invariants', () => {
    const t0 = Date.UTC(2026, 11, 10, 10, 0, 0);
    const bull = makeCandle(t0, 100, 112, 95, 108, 1200);
    const bullTicks = buildIntraBarTicks(bull, 12, 900_000);

    expect(bullTicks).toHaveLength(12);
    expect(bullTicks[0].price).toBe(100);
    expect(bullTicks[0].formingCandle.isComplete).toBe(false);
    const lastBull = bullTicks[bullTicks.length - 1];
    expect(lastBull.price).toBe(108);
    expect(lastBull.formingCandle.high).toBe(112);
    expect(lastBull.formingCandle.low).toBe(95);
    expect(lastBull.formingCandle.close).toBe(108);
    expect(lastBull.formingCandle.volume).toBeCloseTo(1200, 5);
    expect(lastBull.formingCandle.isComplete).toBe(true);

    const bear = makeCandle(t0 + 900_000, 108, 115, 92, 96, 850);
    const bearTicks = buildIntraBarTicks(bear, 8, 900_000);
    const lastBear = bearTicks[bearTicks.length - 1];
    expect(lastBear.formingCandle.high).toBe(115);
    expect(lastBear.formingCandle.low).toBe(92);
    expect(lastBear.formingCandle.close).toBe(96);
    expect(lastBear.formingCandle.volume).toBeCloseTo(850, 5);
  });

  it('steps intra-bar tick-by-tick in store and supports ReplayControlBar toggle + scrubber', () => {
    const t0 = Date.UTC(2026, 11, 10, 10, 0, 0);
    const full = [
      makeCandle(t0, 100, 105, 98, 103, 100),
      makeCandle(t0 + 900_000, 103, 110, 101, 109, 200),
      makeCandle(t0 + 1_800_000, 109, 112, 104, 106, 150),
    ];

    useAppStore.setState({ candles: full });
    useAppStore.getState().setReplayCutIndex(0);
    expect(useAppStore.getState().candles).toHaveLength(1);

    render(<ReplayControlBar />);
    const toggleBtn = screen.getByTestId('replay-granularity-toggle');
    expect(toggleBtn).toHaveTextContent('BAR');
    fireEvent.click(toggleBtn);
    expect(useAppStore.getState().replayGranularity).toBe('tick');

    // Step forward enters bar 1 at tick 0 (forming)
    act(() => {
      useAppStore.getState().stepReplayForward();
    });
    let st = useAppStore.getState();
    expect(st.replayCutIndex).toBe(1);
    expect(st.replayTickIndex).toBe(0);
    expect(st.candles).toHaveLength(2);
    expect(st.candles[1].isComplete).toBe(false);

    // Step forward 2 more ticks, then step backward 1 tick -> stays on bar 1 at tick 1
    act(() => {
      useAppStore.getState().stepReplayForward();
      useAppStore.getState().stepReplayForward();
      useAppStore.getState().stepReplayBackward();
    });
    st = useAppStore.getState();
    expect(st.replayCutIndex).toBe(1);
    expect(st.replayTickIndex).toBe(1);

    // Switching tick -> bar mid-bar restores the complete bar 1 candle (no partial corruption)
    act(() => {
      useAppStore.getState().setReplayGranularity('bar');
    });
    st = useAppStore.getState();
    expect(st.candles[1].close).toBe(109);
    expect(st.candles[1].isComplete).toBe(true);

    // Re-enable tick mode, enter final bar (bar 2) at tick 0, and verify toggleReplayPlay resumes instead of resetting to bar 0
    act(() => {
      useAppStore.getState().setReplayGranularity('tick');
      useAppStore.getState().stepReplayForward();
    });
    expect(useAppStore.getState().replayCutIndex).toBe(2);
    expect(useAppStore.getState().replayTickIndex).toBe(0);
    act(() => {
      useAppStore.getState().toggleReplayPlay();
    });
    expect(useAppStore.getState().isReplayPlaying).toBe(true);
    expect(useAppStore.getState().replayCutIndex).toBe(2);

    // Scrubber jumps directly to bar 2
    const scrubber = screen.getByTestId('replay-scrubber');
    fireEvent.change(scrubber, { target: { value: '2' } });
    expect(useAppStore.getState().replayCutIndex).toBe(2);
    expect(useAppStore.getState().candles).toHaveLength(3);
  });

  it('snaps multi-timeframe crosshair timestamps via binary search, enforces right-edge tolerance, and prevents stale clear clobbering', () => {
    const barSecs = [1000, 1900, 2800, 3700]; // 15m bars (900s step)
    expect(findNearestSyncedBarTimeSec(barSecs, 2150)).toBe(1900);
    expect(findNearestSyncedBarMatch(barSecs, 2150)).toEqual({ index: 1, timeSec: 1900 });
    expect(findNearestSyncedBarTimeSec(barSecs, 999)).toBeNull();
    // Within 2x step (3700 + 1800 = 5500) -> pins to last bar; far beyond -> null
    expect(findNearestSyncedBarTimeSec(barSecs, 4500)).toBe(3700);
    expect(findNearestSyncedBarTimeSec(barSecs, 10_000)).toBeNull();

    const spy = vi.fn();
    const unsub = multiChartSyncBus.subscribe(spy);
    multiChartSyncBus.publishCrosshair({
      sourceSlotId: 'tab-1',
      timeSec: 2150,
      price: 50_000,
      symbol: 'BTCUSDT',
    });
    // Exact duplicate should be deduplicated
    multiChartSyncBus.publishCrosshair({
      sourceSlotId: 'tab-1',
      timeSec: 2150,
      price: 50_000,
      symbol: 'BTCUSDT',
    });
    expect(spy).toHaveBeenCalledTimes(1);

    // Pane 2 publishes hover; delayed Pane 1 mouseleave clear must NOT clobber Pane 2
    multiChartSyncBus.publishCrosshair({
      sourceSlotId: 'tab-2',
      timeSec: 2800,
      price: 50_100,
      symbol: 'BTCUSDT',
    });
    multiChartSyncBus.clear('tab-1');
    expect(spy).toHaveBeenCalledTimes(2);

    // Disabling crosshair sync broadcasts a clearAll to unfreeze sibling crosshairs
    useAppStore.getState().setMultiChartSync({ crosshair: false });
    expect(spy).toHaveBeenCalledTimes(3);
    expect(spy.mock.calls[2][0].timeSec).toBeNull();
    unsub();
  });

  it('syncs symbol (preserving MTF timeframes) and timeframe across visible multi-chart tabs', () => {
    useAppStore.setState({
      multiChartLayout: '2h',
      activeTabId: 'tab-a',
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      activeTimeframe: '5m',
      chartTabs: [
        {
          id: 'tab-a',
          tabType: 'chart',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '5m',
          chartType: 'candlestick',
          title: 'BTCUSDT · 5m',
        },
        {
          id: 'tab-b',
          tabType: 'chart',
          instrumentId: 'BINANCE:SPOT:SOLUSDT',
          symbol: 'SOLUSDT',
          timeframe: '1h',
          chartType: 'candlestick',
          title: 'SOLUSDT · 1h',
        },
      ],
    });

    // Enable Symbol sync -> tab-b immediately aligns to BTCUSDT while keeping its 1h timeframe!
    useAppStore.getState().setMultiChartSync({ symbol: true });
    let tabs = useAppStore.getState().chartTabs;
    expect(tabs[1].symbol).toBe('BTCUSDT');
    expect(tabs[1].timeframe).toBe('1h');

    // Change symbol to ETHUSDT -> both tabs switch to ETHUSDT, keeping 5m & 1h
    useAppStore.getState().setSelectedSymbol('ETHUSDT');
    tabs = useAppStore.getState().chartTabs;
    expect(tabs[0].symbol).toBe('ETHUSDT');
    expect(tabs[1].symbol).toBe('ETHUSDT');
    expect(tabs[0].timeframe).toBe('5m');
    expect(tabs[1].timeframe).toBe('1h');

    // Enable Timeframe sync and switch to 15m -> both tabs switch to 15m
    useAppStore.getState().setMultiChartSync({ timeframe: true });
    useAppStore.getState().setActiveTimeframe('15m');
    tabs = useAppStore.getState().chartTabs;
    expect(tabs[0].timeframe).toBe('15m');
    expect(tabs[1].timeframe).toBe('15m');
  });
});
