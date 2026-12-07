import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CHART_SETTINGS,
  buildChartSeriesForType,
  calculateRenkoBricks,
  roundRenkoAtrBoxSize,
  sanitizeChartSettings,
} from '../chart-engine';
import { CoinDcxRestAdapter } from '../../electron/feeds';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

const RENKO_TEST_CANDLES: CanonicalCandle[] = [
  {
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTimeMs: 1700000000000,
    open: 100,
    high: 135,
    low: 95,
    close: 130,
    volume: 10,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T00:00:00Z',
  },
  {
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTimeMs: 1700000060000,
    open: 130,
    high: 132,
    low: 95,
    close: 100,
    volume: 12,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T00:01:00Z',
  },
];

describe('Renko Settings, Brick Colors & Default ATR 1*14', () => {
  beforeEach(() => {
    backendClient.invalidateCache();
    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      activeTimeframe: '1m',
      activeChartType: 'renko',
      candles: [],
      dataGaps: [],
      isLoadingCandles: false,
      crosshairData: null,
      isSettingsModalOpen: false,
      settingsModalSection: null,
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    });
  });

  it('defaults Renko to ATR 1 * 14, Close source, and dedicated brick colors', () => {
    expect(DEFAULT_CHART_SETTINGS.renkoMethod).toBe('ATR');
    expect(DEFAULT_CHART_SETTINGS.renkoSource).toBe('CLOSE');
    expect(DEFAULT_CHART_SETTINGS.renkoAtrMultiplier).toBe(1);
    expect(DEFAULT_CHART_SETTINGS.renkoAtrPeriod).toBe(14);
    expect(DEFAULT_CHART_SETTINGS.renkoBullishColor).toBe('#2EBD85');
    expect(DEFAULT_CHART_SETTINGS.renkoBearishColor).toBe('#F6465D');

    const sanitized = sanitizeChartSettings({
      renkoBullishColor: '#00ffaa',
      renkoBearishColor: 'not-a-hex',
    });
    expect(sanitized.renkoBullishColor).toBe('#00FFAA');
    expect(sanitized.renkoBearishColor).toBe(DEFAULT_CHART_SETTINGS.renkoBearishColor);
  });

  it('applies renkoBullishColor and renkoBearishColor to Renko bricks', () => {
    const res = buildChartSeriesForType({
      candles: RENKO_TEST_CANDLES,
      chartType: 'renko',
      settings: {
        renkoMethod: 'FIXED',
        renkoBoxSize: 10,
        renkoSource: 'OHLC',
        renkoBullishColor: '#11AA22',
        renkoBearishColor: '#CC3344',
      },
    });

    const bullBricks = res.candleData.filter((b) => b.close > b.open);
    const bearBricks = res.candleData.filter((b) => b.close < b.open);
    expect(bullBricks.length).toBeGreaterThan(0);
    expect(bearBricks.length).toBeGreaterThan(0);

    for (const b of bullBricks) {
      expect(b.color).toBe('#11AA22');
      expect(b.borderColor).toBe('#11AA22');
      expect(b.wickColor).toBe('#11AA22');
    }
    for (const b of bearBricks) {
      expect(b.color).toBe('#CC3344');
      expect(b.borderColor).toBe('#CC3344');
      expect(b.wickColor).toBe('#CC3344');
    }
  });

  it('opens Renko Settings directly on double-click when activeChartType is renko', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      count: RENKO_TEST_CANDLES.length,
      candles: RENKO_TEST_CANDLES,
      gaps: [],
    });
    useAppStore.setState({ candles: RENKO_TEST_CANDLES });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(useAppStore.getState().candles.length).toBeGreaterThan(0);
    });

    const chartHost = await screen.findByTestId('lightweight-chart-container');
    fireEvent.dblClick(chartHost);

    await waitFor(() => {
      expect(useAppStore.getState().isSettingsModalOpen).toBe(true);
    });

    const renkoSection = await screen.findByTestId('settings-section-renko');
    expect(renkoSection).toBeInTheDocument();
    expect(screen.getByTestId('setting-renko-bullish-color')).toBeInTheDocument();
    expect(screen.getByTestId('setting-renko-bearish-color')).toBeInTheDocument();
    expect(screen.getByTestId('setting-renko-method')).toHaveValue('ATR');
    const multInput = screen.getByTestId('setting-renko-atr-multiplier') as HTMLInputElement;
    const periodInput = screen.getByTestId('setting-renko-atr-period') as HTMLInputElement;
    expect(multInput.type).toBe('text');
    expect(periodInput.type).toBe('text');
    expect(multInput).toHaveValue('1');
    expect(periodInput).toHaveValue('14');

    // Verify manual typing (clearing, typing intermediate decimal, and committing)
    fireEvent.focus(multInput);
    fireEvent.change(multInput, { target: { value: '' } });
    expect(multInput).toHaveValue('');
    fireEvent.change(multInput, { target: { value: '0.' } });
    expect(multInput).toHaveValue('0.');
    fireEvent.change(multInput, { target: { value: '0.5' } });
    fireEvent.blur(multInput);
    expect(useAppStore.getState().chartSettings.renkoAtrMultiplier).toBe(0.5);

    fireEvent.focus(periodInput);
    fireEvent.change(periodInput, { target: { value: '' } });
    fireEvent.change(periodInput, { target: { value: '21' } });
    fireEvent.blur(periodInput);
    expect(useAppStore.getState().chartSettings.renkoAtrPeriod).toBe(21);
  });

  it('does not open Renko Settings on double-click for candlestick chart', async () => {
    useAppStore.setState({ activeChartType: 'candlestick' });
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      count: RENKO_TEST_CANDLES.length,
      candles: RENKO_TEST_CANDLES,
      gaps: [],
    });
    useAppStore.setState({ candles: RENKO_TEST_CANDLES });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(useAppStore.getState().candles.length).toBeGreaterThan(0);
    });

    const chartHost = await screen.findByTestId('lightweight-chart-container');
    fireEvent.dblClick(chartHost);

    // Should not open Renko settings section on candlestick chart
    expect(useAppStore.getState().settingsModalSection).not.toBe('renko');
  });

  it('computes CoinDCX / TradingView Close-source Renko wicks, nice ATR steps, and Futures 0.1 tick precision', () => {
    expect(DEFAULT_CHART_SETTINGS.renkoWicks).toBe(true);
    expect(roundRenkoAtrBoxSize(814.82)).toBe(815);
    expect(roundRenkoAtrBoxSize(921.84, 0.1)).toBe(921.8);
    expect(roundRenkoAtrBoxSize(459.36)).toBe(459);
    expect(roundRenkoAtrBoxSize(14.37)).toBe(14.4);
    expect(roundRenkoAtrBoxSize(0.001234)).toBe(0.00123);

    // Exact CoinDCX B-BTC_USDT 15m sequence with boxSize = 815:
    // 42,380 -> drop to 41,311.9 (brick 42,380 -> 41,565), bounce to 41,685.8 (uncommitted),
    // reversal to 43,300 (brick 42,380 -> 43,195 with lower wick to 41,565),
    // continuation up to 46,615.3 -> ends at O 45,640 H 46,455 L 45,640 C 46,455!
    const closes = [42400, 41311.9, 41685.8, 43300, 44100, 44900, 45700, 46615.3];
    const cdxCandles: CanonicalCandle[] = closes.map((c, idx) => ({
      symbol: 'BTCUSDT',
      instrumentId: 'COINDCX_FUTURES:BTCUSDT',
      timeframe: '15m',
      openTimeMs: 1796472000000 + idx * 900_000,
      open: c,
      high: c + 120,
      low: c - 500,
      close: c,
      volume: 100,
      isComplete: idx < closes.length - 1,
      source: 'COINDCX_TEST',
      ingestedAt: '2026-12-06T00:00:00Z',
    }));

    const wicked = calculateRenkoBricks(cdxCandles, 815, null, 'CLOSE', { wicks: true });
    expect(wicked.bricks[0]).toMatchObject({
      open: 42380,
      high: 42400,
      low: 41565,
      close: 41565,
      direction: -1,
    });
    // First bullish reversal brick has exact lower wick back to 41,565 (not polluted by candle.low = 40,811.9)
    expect(wicked.bricks[1]).toMatchObject({
      open: 42380,
      high: 43195,
      low: 41565,
      close: 43195,
      direction: 1,
    });
    // Latest completed brick matches CoinDCX header: O 45,640.0 H 46,455.0 L 45,640.0 C 46,455.0
    const lastBrick = wicked.bricks[wicked.bricks.length - 1];
    expect(lastBrick).toMatchObject({
      open: 45640,
      high: 46455,
      low: 45640,
      close: 46455,
      direction: 1,
    });

    const wickless = calculateRenkoBricks(cdxCandles, 815, null, 'CLOSE', { wicks: false });
    expect(wickless.bricks[1].low).toBe(42380);

    // CoinDCX Futures BTCUSDT default precision matches CoinDCX 0.1 tick_increment
    const adapter = new CoinDcxRestAdapter();
    const defaults = adapter.getDefaultInstruments();
    const futBtc = defaults.find((i) => i.id === 'COINDCX_FUTURES:BTCUSDT');
    const spotBtc = defaults.find((i) => i.id === 'COINDCX_SPOT:BTCUSDT');
    expect(futBtc?.pricePrecision).toBe(1);
    expect(futBtc?.pipSize).toBe(0.1);
    expect(spotBtc?.pricePrecision).toBe(2);
    expect(spotBtc?.pipSize).toBe(0.01);
  });
});
