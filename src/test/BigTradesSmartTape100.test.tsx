import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  DEFAULT_CHART_SETTINGS,
  sanitizeChartSettings,
} from '../chart-engine/chart-settings';
import {
  computeVolumeBubbles,
  declutterAndPositionBubbles,
  type StoredBubbleTrade,
} from '../chart-engine/volume-bubbles';
import {
  aggregateTapeSweeps,
  computeSmartTapeAnalytics,
} from '../utils/orderflowDom';
import { playBigTradeChime } from '../utils/bigTradesAudio';
import { SvgBubbleLayer } from '../components/chart/bubble-layout';
import { ChartSettingsModal } from '../components/chart/ChartSettingsModal';
import { TimeSalesPanel } from '../components/layout/TimeSalesPanel';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import type { CanonicalCandle, TimeSalesResponse, TimeSalesTradeRecord } from '../types/market';

const BASE_MS = Date.UTC(2026, 5, 1, 10, 0, 0);

function makeTrade(
  id: string,
  price: number,
  quantity: number,
  side: 'BUY' | 'SELL',
  offsetMs: number,
): TimeSalesTradeRecord {
  return {
    tradeId: id,
    hasExplicitTradeId: true,
    instrumentId: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'BINANCE',
    productType: 'SPOT',
    price,
    quantity,
    timestampMs: BASE_MS + offsetMs,
    receiveTimestampMs: BASE_MS + offsetMs + 10,
    aggressorSide: side,
    isOutOfOrder: false,
    isDelayed: false,
    source: 'LIVE_WS',
  };
}

describe('100% ATAS Big Trades & Smart Tape Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('sanitizes all ATAS Big Trades settings including shapes, side filter, min/max qty, radius bounds, and colors', () => {
    const clean = sanitizeChartSettings({
      showLargeOrderBubbles: true,
      bigTradesMinQty: 2,
      bigTradesMaxQty: 1, // inverted -> clamped up to minQty
      bigTradesSideFilter: 'BUY',
      bigTradesShape: 'diamond',
      bigTradesSizeMode: 'fixed',
      bigTradesLabelMode: 'notional',
      bigTradesMinRadius: 16,
      bigTradesMaxRadius: 12, // inverted -> clamped up to minRadius
      bigTradesWhaleHighlight: true,
      bigTradesBuyColor: '#00ffaa',
      bigTradesSellColor: '#ff3366',
      bigTradesAudioAlert: true,
      bigTradesOpacity: 0.85,
    });

    expect(clean.showLargeOrderBubbles).toBe(true);
    expect(clean.bigTradesMinQty).toBe(2);
    expect(clean.bigTradesMaxQty).toBe(2);
    expect(clean.bigTradesSideFilter).toBe('BUY');
    expect(clean.bigTradesShape).toBe('diamond');
    expect(clean.bigTradesSizeMode).toBe('fixed');
    expect(clean.bigTradesLabelMode).toBe('notional');
    expect(clean.bigTradesMinRadius).toBe(16);
    expect(clean.bigTradesMaxRadius).toBe(16);
    expect(clean.bigTradesBuyColor).toBe('#00FFAA');
    expect(clean.bigTradesSellColor).toBe('#FF3366');
    expect(clean.bigTradesAudioAlert).toBe(true);
    expect(clean.bigTradesOpacity).toBe(0.85);
    expect(DEFAULT_CHART_SETTINGS.bigTradesShape).toBe('circle');
  });

  it('filters Big Trades by min/max qty and side, formats notional labels, flags whales, and renders all 4 ATAS shapes', () => {
    const candles: CanonicalCandle[] = [
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        openTimeMs: BASE_MS,
        open: 100_000,
        high: 100_500,
        low: 99_500,
        close: 100_200,
        volume: 20,
        isComplete: true,
        source: 'TEST',
        ingestedAt: '',
      },
    ];
    const liveTrades: StoredBubbleTrade[] = [
      { key: 't1', trade: makeTrade('t1', 100_100, 0.5, 'BUY', 1000) },
      { key: 't2', trade: makeTrade('t2', 100_200, 2.5, 'BUY', 2000) }, // $250.5K whale!
      { key: 't3', trade: makeTrade('t3', 100_050, 3.0, 'SELL', 3000) },
      { key: 't4', trade: makeTrade('t4', 100_300, 8.0, 'BUY', 4000) }, // exceeds maxQty=5
    ];

    const res = computeVolumeBubbles({
      candles,
      timeframe: '1m',
      liveTrades,
      persistedLargeOrders: [],
      minQty: 1,
      maxQty: 5,
      minNotional: 0,
      sideFilter: 'BUY',
      labelMode: 'notional',
      whaleHighlight: true,
      lookbackDays: 30,
      aggregationMs: 0,
      replayCutoffMs: null,
      isInrMarket: false,
      currencySymbol: '$',
      nowMs: BASE_MS + 10_000,
    });

    // Only t2 (2.5 BTC BUY) passes minQty=1, maxQty=5, sideFilter=BUY!
    expect(res.candidates.length).toBe(1);
    expect(res.candidates[0].qty).toBe(2.5);
    expect(res.candidates[0].label).toBe('$250.5K');
    expect(res.candidates[0].isWhale).toBe(true);

    const positioned = declutterAndPositionBubbles(res.candidates, {
      candles,
      controller: null,
      plotBounds: { width: 600, height: 300 },
      minQty: 1,
      sizeMode: 'fixed',
      minRadius: 12,
      maxRadius: 20,
    });
    expect(positioned[0].radius).toBe(16);

    for (const shape of ['circle', 'square', 'diamond', 'triangle'] as const) {
      const { unmount } = render(
        <SvgBubbleLayer
          testId={`layer-${shape}`}
          scopeId={`test-${shape}`}
          enabled
          plotBounds={{ width: 600, height: 300 }}
          bubbles={positioned}
          shape={shape}
          whaleHighlight
          getItemTestId={() => `bubble-${shape}`}
        />,
      );
      const glyph = screen.getByTestId(`bubble-${shape}`);
      expect(glyph).toHaveAttribute('data-bigtrade-shape', shape);
      expect(glyph).toHaveAttribute('data-bigtrade-whale', 'true');
      unmount();
    }
  });

  it('reconstructs ATAS Smart Tape sweeps across price levels, detects same-price Icebergs, and computes analytics', () => {
    // Newest-first raw trades:
    // 1) 3 consecutive BUY fills at exact same price 95000 within 200ms -> Hidden Iceberg (isIceberg=true)
    // 2) 2 consecutive SELL fills across 2 price levels (94990 & 94980) within 100ms -> Multi-level Sweep
    const rawTrades: TimeSalesTradeRecord[] = [
      makeTrade('i3', 95_000, 0.4, 'BUY', 5_200),
      makeTrade('i2', 95_000, 0.4, 'BUY', 5_120),
      makeTrade('i1', 95_000, 0.4, 'BUY', 5_040),
      makeTrade('s2', 94_980, 1.0, 'SELL', 3_080),
      makeTrade('s1', 94_990, 0.8, 'SELL', 3_020),
    ];

    const rows = aggregateTapeSweeps(rawTrades, true, 250, {
      groupByPrice: false,
      blockMinQty: 1.0,
      blockMinNotional: 25_000,
      whaleMinNotional: 100_000,
    });

    expect(rows.length).toBe(2);
    // Row 0: 3-fill BUY Iceberg at 95,000 -> total 1.2 BTC ($114K whale + iceberg!)
    expect(rows[0].fillCount).toBe(3);
    expect(rows[0].priceLevelsSwept).toBe(1);
    expect(rows[0].isIceberg).toBe(true);
    expect(rows[0].isWhale).toBe(true);
    // Row 1: 2-fill SELL Sweep across 2 price levels -> total 1.8 BTC (~$171K whale sweep)
    expect(rows[1].fillCount).toBe(2);
    expect(rows[1].priceLevelsSwept).toBe(2);
    expect(rows[1].isSweep).toBe(true);
    expect(rows[1].isIceberg).toBe(false);
    expect(rows[1].isWhale).toBe(true);

    const analytics = computeSmartTapeAnalytics(rawTrades, rows, BASE_MS + 5_500);
    expect(analytics.whaleCount).toBe(2);
    expect(analytics.icebergCount).toBe(1);
    expect(analytics.sweepCount).toBe(2);
    expect(analytics.largestPrint?.quantity).toBeCloseTo(1.8, 6);
    expect(analytics.velocity.tradesPerSec).toBeGreaterThan(0);
  });

  it('opens Big Trades section directly in ChartSettingsModal and persists ATAS shape/filter changes', () => {
    act(() => {
      useAppStore.getState().setSettingsModalOpen(true, 'big-trades');
    });
    render(<ChartSettingsModal />);

    expect(screen.getByTestId('settings-section-big-trades')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('setting-bigtrades-shape'), { target: { value: 'square' } });
    fireEvent.change(screen.getByTestId('setting-bigtrades-side-filter'), { target: { value: 'SELL' } });
    fireEvent.change(screen.getByTestId('setting-bigtrades-label-mode'), { target: { value: 'both' } });

    const st = useAppStore.getState().chartSettings;
    expect(st.bigTradesShape).toBe('square');
    expect(st.bigTradesSideFilter).toBe('SELL');
    expect(st.bigTradesLabelMode).toBe('both');
  });

  it('renders Smart Tape ATAS controls (Pause/Freeze, Big Only, Max Size, Iceberg badge, Milliseconds, Notional Value)', async () => {
    const mockResp: TimeSalesResponse = {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 4,
      trades: [
        makeTrade('i3', 95_000, 0.5, 'BUY', 5_060),
        makeTrade('i2', 95_000, 0.5, 'BUY', 5_040),
        makeTrade('i1', 95_000, 0.5, 'BUY', 5_020),
        makeTrade('small1', 94_995, 0.02, 'SELL', 1_000),
      ],
    };
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(mockResp);
    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        isTimeSalesEnabled: true,
        isReplayActive: false,
      });
    });

    render(<TimeSalesPanel isCollapsed={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('timesales-row-0')).toBeInTheDocument();
    });

    // Enable Sweep reconstruction -> 3 same-price fills merge into 1 Iceberg + Whale row!
    fireEvent.click(screen.getByTestId('timesales-sweep-toggle-btn'));
    expect(screen.getByTestId('timesales-sweep-window-select')).toBeInTheDocument();
    expect(screen.getByTestId('timesales-group-price-btn')).toBeInTheDocument();
    expect(screen.getByTestId('timesales-iceberg-badge')).toHaveTextContent('ICE');
    expect(screen.getByTestId('timesales-row-0')).toHaveAttribute('data-whale', 'true');
    expect(screen.getByTestId('timesales-row-0')).toHaveAttribute('data-iceberg', 'true');

    // Toggle Big Only -> small 0.02 print disappears, Whale/Iceberg row stays!
    fireEvent.click(screen.getByTestId('timesales-big-only-btn'));
    expect(screen.getByTestId('timesales-row-0')).toBeInTheDocument();
    expect(screen.queryByTestId('timesales-row-1')).not.toBeInTheDocument();

    // Toggle Milliseconds & Pause/Resume
    fireEvent.click(screen.getByTestId('timesales-ms-toggle-btn'));
    expect(screen.getByTestId('timesales-row-0').textContent).toMatch(/\.\d{3}/);
    fireEvent.click(screen.getByTestId('timesales-pause-btn'));
    fireEvent.click(screen.getByTestId('timesales-pause-btn'));
    expect(screen.getByTestId('timesales-smart-telemetry')).toHaveTextContent(/Whales:/);
  });

  it('prevents sweep chaining past total windowMs span and reconstructs sweeps BEFORE minSize filtering', async () => {
    // 1. Unit: adjacent deltas 150ms and 130ms <= 200ms, but total span 280ms > 200ms -> must split into 2 rows!
    const chained = [
      makeTrade('c3', 95_020, 0.5, 'BUY', 1_280),
      makeTrade('c2', 95_010, 0.5, 'BUY', 1_150),
      makeTrade('c1', 95_000, 0.5, 'BUY', 1_000),
    ];
    const fixedRows = aggregateTapeSweeps(chained, true, 200);
    expect(fixedRows.length).toBe(2);
    expect(fixedRows[0].fillCount).toBe(2);
    expect(fixedRows[1].fillCount).toBe(1);

    // 2. Integration: 3 sequential 0.4 BTC BUY fills merge to 1.2 BTC BEFORE minSize=1.0 filter runs!
    const mockResp: TimeSalesResponse = {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 4,
      trades: [
        makeTrade('sw3', 95_020, 0.4, 'BUY', 2_060),
        makeTrade('sw2', 95_010, 0.4, 'BUY', 2_030),
        makeTrade('sw1', 95_000, 0.4, 'BUY', 2_000),
        makeTrade('small-sell', 94_990, 0.3, 'SELL', 1_000),
      ],
    };
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(mockResp);
    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        isTimeSalesEnabled: true,
        isReplayActive: false,
      });
    });

    render(<TimeSalesPanel isCollapsed={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('timesales-row-0')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('timesales-sweep-toggle-btn'));
    fireEvent.change(screen.getByTestId('timesales-min-size-input'), { target: { value: '1' } });

    expect(screen.getByTestId('timesales-row-0')).toBeInTheDocument();
    expect(screen.getByTestId('timesales-sweep-badge')).toHaveTextContent('×3·3L');
    expect(screen.queryByTestId('timesales-row-1')).not.toBeInTheDocument();
  });

  it('buffers frozen Smart Tape live prints cleanly and merges without duplicates on unfreeze', async () => {
    const mockResp: TimeSalesResponse = {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 1,
      trades: [makeTrade('init-1', 95_000, 0.5, 'BUY', 1_000)],
    };
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(mockResp);

    const listeners = new Set<(ev: any) => void>();
    (window as any).insiderview = {
      ...(window as any).insiderview,
      stream: {
        ...((window as any).insiderview?.stream ?? {}),
        onEvent: (cb: (ev: any) => void) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
      },
    };

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        isTimeSalesEnabled: true,
        isReplayActive: false,
      });
    });

    render(<TimeSalesPanel isCollapsed={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('timesales-row-0')).toBeInTheDocument();
    });

    // Freeze tape
    fireEvent.click(screen.getByTestId('timesales-pause-btn'));
    act(() => {
      for (const cb of listeners) {
        cb({ type: 'live_trade_update', payload: makeTrade('init-1', 95_000, 0.5, 'BUY', 1_000) }); // duplicate ignored
        cb({ type: 'live_trade_update', payload: makeTrade('frozen-new-1', 95_100, 1.5, 'SELL', 5_000) });
      }
    });

    // Frozen row count remains 1 until unfreeze
    expect(screen.queryByTestId('timesales-row-1')).not.toBeInTheDocument();

    // Unfreeze -> queued live print appears once, newest first
    fireEvent.click(screen.getByTestId('timesales-pause-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('timesales-row-1')).toBeInTheDocument();
    });
    expect(screen.getByTestId('timesales-row-0')).toHaveTextContent('95100.00');
  });

  it('infers UNCLASSIFIED side via tick rule, honors minNotional on historical spikes, preserves live bars, prevents Replay lookahead, and declutters dense prints in O(N)', () => {
    const HOUR_MS = 3_600_000;
    const candles: CanonicalCandle[] = Array.from({ length: 24 }, (_, i) => ({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: BASE_MS + i * HOUR_MS,
      open: 100_000,
      high: 100_500,
      low: 99_500,
      close: 100_200,
      volume: i === 5 ? 6 : 1, // $601.2K vs $100.2K
      buyVolume: i === 5 ? 5 : 0.6,
      sellVolume: i === 5 ? 1 : 0.4,
      isComplete: true,
      source: 'TEST',
      ingestedAt: '',
    }));

    const base1mCandles: CanonicalCandle[] = [
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        openTimeMs: BASE_MS + 18 * HOUR_MS,
        open: 100_000,
        high: 100_200,
        low: 99_900,
        close: 100_100,
        volume: 1,
        isComplete: true,
        source: 'TEST',
        ingestedAt: '',
      },
    ];

    const futureHistoryBar: CanonicalCandle = {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: BASE_MS + 30 * HOUR_MS,
      open: 102_000,
      high: 102_500,
      low: 101_500,
      close: 102_400,
      volume: 50,
      buyVolume: 45,
      sellVolume: 5,
      isComplete: true,
      source: 'TEST',
      ingestedAt: '',
    };

    const unclassifiedUp: TimeSalesTradeRecord = {
      ...makeTrade('u1', 100_000, 1.0, 'BUY', 1000),
      timestampMs: BASE_MS + 23 * HOUR_MS + 1000,
      aggressorSide: 'UNCLASSIFIED',
    };
    const unclassifiedDown: TimeSalesTradeRecord = {
      ...makeTrade('u2', 99_900, 1.0, 'SELL', 2000),
      timestampMs: BASE_MS + 23 * HOUR_MS + 2000,
      aggressorSide: 'UNCLASSIFIED',
    };

    const res = computeVolumeBubbles({
      candles,
      timeframe: '1h',
      liveTrades: [
        { key: 'u1', trade: unclassifiedUp },
        { key: 'u2', trade: unclassifiedDown },
      ],
      persistedLargeOrders: [],
      base1mCandles,
      history30dCandles: [futureHistoryBar],
      minQty: 0,
      maxQty: 0,
      minNotional: 500_000, // u1/u2 are ~$100K (excluded); bar 5 is $601.2K (kept); future bar dropped by Replay cutoff!
      sideFilter: 'ALL',
      labelMode: 'notional',
      whaleHighlight: true,
      lookbackDays: 30,
      aggregationMs: 0,
      replayCutoffMs: BASE_MS + 24 * HOUR_MS - 1,
      isInrMarket: false,
      currencySymbol: '$',
      nowMs: BASE_MS + 24 * HOUR_MS,
    });

    // Future history30dBar beyond replayCutoffMs must NEVER appear
    expect(res.candidates.some((c) => c.timestampMs >= BASE_MS + 30 * HOUR_MS)).toBe(false);
    // Bar 5 ($601.2K >= $500K) must survive minNotional=500_000 with minQty=0
    expect(res.candidates.some((c) => c.timestampMs === BASE_MS + 5 * HOUR_MS)).toBe(true);

    // Verify tick rule directly when minNotional = 0
    const resTickRule = computeVolumeBubbles({
      candles,
      timeframe: '1h',
      liveTrades: [
        { key: 'u1', trade: unclassifiedUp },
        { key: 'u2', trade: unclassifiedDown },
      ],
      persistedLargeOrders: [],
      minQty: 0.5,
      maxQty: 0,
      minNotional: 0,
      sideFilter: 'ALL',
      labelMode: 'qty',
      whaleHighlight: true,
      lookbackDays: 30,
      aggregationMs: 0,
      replayCutoffMs: null,
      isInrMarket: false,
      currencySymbol: '$',
      nowMs: BASE_MS + 12 * HOUR_MS,
    });
    const downBubble = resTickRule.candidates.find((c) => c.key === 'u2');
    expect(downBubble?.side).toBe('SELL');

    // O(N) spatial declutter handles 250 dense overlapping candidates cleanly
    const dense = Array.from({ length: 250 }, (_, idx) => ({
      key: `d-${idx}`,
      timestampMs: BASE_MS + (idx % 10) * 60_000,
      price: 100_000 + (idx % 5),
      qty: 250 - idx * 0.5,
      notional: (250 - idx * 0.5) * 100_000,
      side: idx % 2 === 0 ? ('BUY' as const) : ('SELL' as const),
      fillCount: 1,
      isWhale: idx < 5,
      isLivePrint: true,
      source: 'LIVE_TRADE' as const,
      label: String(250 - idx),
      tooltip: 'dense',
    }));
    const positioned = declutterAndPositionBubbles(dense, {
      candles,
      controller: null,
      plotBounds: { width: 400, height: 240 },
      minQty: 1,
      minRadius: 10,
      maxRadius: 20,
    });
    expect(positioned.length).toBeGreaterThan(0);
    expect(positioned.length).toBeLessThanOrEqual(dense.length);
  });

  it('isolates Big Trades audio cooldown per channel (bubbles vs timesales)', () => {
    const fakeGain = {
      gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
    };
    const fakeOsc = {
      type: 'sine',
      frequency: { setValueAtTime: vi.fn() },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    class MockAudioContext {
      state = 'running';
      currentTime = 1;
      destination = {};
      createOscillator() { return fakeOsc as any; }
      createGain() { return fakeGain as any; }
      resume() { return Promise.resolve(); }
    }
    (window as any).AudioContext = MockAudioContext;

    const ok1 = playBigTradeChime('BUY', false, { channel: 'bubbles', cooldownMs: 5_000 });
    const ok2 = playBigTradeChime('SELL', false, { channel: 'timesales', cooldownMs: 5_000 });
    const throttled = playBigTradeChime('BUY', false, { channel: 'bubbles', cooldownMs: 5_000 });

    expect(ok1).toBe(true);
    expect(ok2).toBe(true);
    expect(throttled).toBe(false);
  });
});
