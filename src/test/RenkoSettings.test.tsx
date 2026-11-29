import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CHART_SETTINGS,
  buildChartSeriesForType,
  sanitizeChartSettings,
} from '../chart-engine';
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
    expect(DEFAULT_CHART_SETTINGS.renkoBullishColor).toBe('#089981');
    expect(DEFAULT_CHART_SETTINGS.renkoBearishColor).toBe('#F23645');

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
});
