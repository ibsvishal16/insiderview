import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ChartSettingsModal } from '../components/chart/ChartSettingsModal';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';
import {
  buildDeltaBars,
  buildRangeBars,
  buildVolumeBars,
} from '../chart-engine/orderflow-bars';
import { buildChartSeriesForType, usesLogicalOrderflowTimeMap } from '../chart-engine/chart-type-switcher';
import {
  calculatePaceOfTapeSeries,
  computeIndicatorSeries,
} from '../chart-engine/indicators';
import {
  updateIcebergLevelOnTrade,
  updateIcebergLevelsOnDepth,
  type IcebergLevelState,
} from '../utils/orderflowDom';
import type { CanonicalCandle } from '../types/market';

function makeCandles(count = 20): CanonicalCandle[] {
  const baseMs = Date.UTC(2026, 5, 1, 9, 15, 0);
  return Array.from({ length: count }, (_, i) => {
    const open = 100 + i * 1.5;
    const close = i % 3 === 0 ? open - 1.2 : open + 2.2;
    const high = Math.max(open, close) + 1.1;
    const low = Math.min(open, close) - 0.9;
    return {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: baseMs + i * 60_000,
      closeTimeMs: baseMs + (i + 1) * 60_000 - 1,
      open,
      high,
      low,
      close,
      volume: i === count - 1 ? 600 : 120 + (i % 4) * 20,
      provider: 'BINANCE',
      isClosed: true,
      isComplete: true,
      source: 'REST',
      ingestedAt: new Date(baseMs).toISOString(),
    };
  });
}

describe('Orderflow Pro Upgrades (Iceberg, Range/Vol/Delta Bars, PoT, Screener)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    try {
      window.localStorage?.clear?.();
    } catch {}
  });

  it('detects hidden Iceberg reloads on trade + depth replenishment', () => {
    const tracker = new Map<number, IcebergLevelState>();
    const now = Date.now();

    updateIcebergLevelOnTrade(tracker, {
      price: 25000,
      tradeQty: 90,
      visibleQty: 100,
      aggressorSide: 'BUY',
      nowMs: now,
    });
    updateIcebergLevelsOnDepth(tracker, [{ price: 25000, quantity: 100 }], now + 500);
    const state = updateIcebergLevelOnTrade(tracker, {
      price: 25000,
      tradeQty: 95,
      visibleQty: 100,
      aggressorSide: 'BUY',
      nowMs: now + 1000,
    });

    expect(state.isActive).toBe(true);
    expect(state.executedQty).toBe(185);
    expect(state.reloadCount).toBeGreaterThanOrEqual(1);
  });

  it('builds deterministic Range Bars, Volume Bars, and Delta Bars via chart-type-switcher', () => {
    const candles = makeCandles(25);

    const rangeRes = buildRangeBars(candles, 3.0, 0.01, true);
    expect(rangeRes.bars.length).toBeGreaterThan(2);
    expect(rangeRes.timeMap.size).toBe(rangeRes.bars.length);
    // GoCharting-style wickless Range Bars: every bar has open/close snapped to high/low extremes
    for (const b of rangeRes.bars) {
      expect(b.high).toBe(Math.max(b.open, b.close));
      expect(b.low).toBe(Math.min(b.open, b.close));
    }

    const volRes = buildVolumeBars(candles, 250);
    expect(volRes.bars.length).toBeGreaterThan(2);

    const deltaRes = buildDeltaBars(candles, 80);
    expect(deltaRes.bars.length).toBeGreaterThan(2);

    expect(usesLogicalOrderflowTimeMap('range-bars')).toBe(true);
    expect(usesLogicalOrderflowTimeMap('tick-bars')).toBe(true);
    expect(usesLogicalOrderflowTimeMap('point-and-figure')).toBe(true);
    expect(usesLogicalOrderflowTimeMap('candlestick')).toBe(false);

    const fixedPipe = buildChartSeriesForType({
      candles,
      chartType: 'range-bars',
      pipSize: 0.01,
      settings: { rangeBarMode: 'fixed', rangeBarSize: 4.5, rangeBarWickless: true },
    });
    expect(fixedPipe.candleData.length).toBeGreaterThan(1);
    expect(fixedPipe.candleData[0].wickColor).toBe('rgba(0, 0, 0, 0)');
    expect(fixedPipe.candleData[fixedPipe.candleData.length - 1].close).toBe(
      candles[candles.length - 1].close,
    );

    // Volatile spike/drop must never leave trailing Range Bar close drifted away from actual spot
    const volatileCandles = makeCandles(8);
    volatileCandles[3] = {
      ...volatileCandles[3],
      open: 105,
      high: 405,
      low: 80,
      close: 90,
    };
    const syncedRange = buildRangeBars(volatileCandles, 5.0, 0.01, true);
    expect(syncedRange.bars[syncedRange.bars.length - 1].close).toBe(
      volatileCandles[volatileCandles.length - 1].close,
    );

    // GoCharting 1x Range reversal check: Bull brick [100..105] followed by drop to 100 produces Bear brick sharing [100..105] peak band!
    const baseTime = Date.UTC(2026, 5, 1, 10, 0, 0);
    const stepCandles: CanonicalCandle[] = [
      { ...candles[0], openTimeMs: baseTime, open: 100, high: 105, low: 100, close: 105 },
      { ...candles[0], openTimeMs: baseTime + 60_000, open: 105, high: 110, low: 105, close: 110 },
      { ...candles[0], openTimeMs: baseTime + 120_000, open: 110, high: 110, low: 100, close: 100 },
    ];
    const gcRange = buildRangeBars(stepCandles, 5, 0.01, true);
    expect(gcRange.bars[0]).toMatchObject({ open: 100, close: 105, high: 105, low: 100, isBullish: true });
    expect(gcRange.bars[1]).toMatchObject({ open: 105, close: 110, high: 110, low: 105, isBullish: true });
    expect(gcRange.bars[2]).toMatchObject({ open: 110, close: 105, high: 110, low: 105, isBullish: false });
    expect(gcRange.bars[3]).toMatchObject({ open: 105, close: 100, high: 105, low: 100, isBullish: false });

    for (const ct of ['range-bars', 'tick-bars', 'point-and-figure'] as const) {
      const pipe = buildChartSeriesForType({
        candles,
        chartType: ct,
        pipSize: 0.01,
      });
      expect(pipe.candleData.length).toBeGreaterThan(0);
      expect(pipe.legendsByTimeSec.size).toBe(pipe.candleData.length);
      expect(pipe.renkoTimeMap.size).toBe(pipe.candleData.length);
    }
  });

  it('computes Pace of Tape oscillator accurately', () => {
    const candles = makeCandles(15);
    const potSeries = calculatePaceOfTapeSeries(candles, 10);
    expect(potSeries.main.length).toBe(15);
    expect(potSeries.main[potSeries.main.length - 1].value).toBeGreaterThan(2);

    const computedPot = computeIndicatorSeries(candles, {
      id: 'pace1',
      typeId: 'pace_of_tape',
      name: 'Pace of Tape',
      enabled: true,
      params: { lookback: 10 },
      color: '#FACC15',
    });
    expect(computedPot?.pane).toBe('oscillator');
    expect(computedPot?.lines.length).toBe(2);
  });

  it('routes fetchOrderflowScanner through window.insiderview.scanner.orderflow IPC when running in Electron', async () => {
    const mockResponse = {
      market: 'CRYPTO' as const,
      signalFilter: 'ALL',
      updatedAt: new Date().toISOString(),
      status: 'OK' as const,
      summary: {
        scannedCount: 1,
        signalsCount: 1,
        bullishCount: 1,
        bearishCount: 0,
        nseRecordedCandles: 0,
        nseRecordedSymbols: 0,
      },
      items: [],
    };
    const ipcSpy = vi.fn().mockResolvedValue(mockResponse);
    const prevInsiderview = (window as any).insiderview;
    (window as any).insiderview = {
      ...(prevInsiderview || {}),
      scanner: {
        ...((prevInsiderview && prevInsiderview.scanner) || {}),
        orderflow: ipcSpy,
      },
    };
    try {
      const out = await backendClient.fetchOrderflowScanner({
        market: 'CRYPTO',
        signalFilter: 'ALL',
        refresh: true,
      });
      expect(ipcSpy).toHaveBeenCalledWith({
        market: 'CRYPTO',
        signalFilter: 'ALL',
        refresh: true,
      });
      expect(out.status).toBe('OK');
      expect(out.summary.scannedCount).toBe(1);
    } finally {
      (window as any).insiderview = prevInsiderview;
    }
  });

  it('opens specific settings sections (range-bars/renko/point-and-figure) in ChartSettingsModal and moves modal smoothly on header drag', () => {
    vi.spyOn(backendClient, 'saveChartSettings').mockResolvedValue({ ok: true } as any);
    useAppStore.getState().setSettingsModalOpen(true, 'range-bars');

    render(<ChartSettingsModal />);
    expect(screen.getByTestId('settings-section-range-bars')).toBeInTheDocument();
    expect(screen.getByTestId('setting-range-bar-wickless')).toBeInTheDocument();

    // Switch to Renko & Point & Figure sections via nav (removed Volume/Delta Bars nav tabs are absent)
    expect(screen.queryByTestId('settings-nav-volume-bars')).toBeNull();
    expect(screen.queryByTestId('settings-nav-delta-bars')).toBeNull();
    fireEvent.click(screen.getByTestId('settings-nav-renko'));
    expect(screen.getByTestId('settings-section-renko')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('settings-nav-point-and-figure'));
    expect(screen.getByTestId('settings-section-point-and-figure')).toBeInTheDocument();

    // Drag modal via mouse on header
    const header = screen.getByTestId('chart-settings-header');
    const dialog = screen.getByTestId('chart-settings-modal');
    expect(dialog).toHaveStyle({ transform: 'translate(0px, 0px)' });

    fireEvent.mouseDown(header, { button: 0, clientX: 200, clientY: 150 });
    fireEvent.mouseMove(window, { clientX: 320, clientY: 105 });
    fireEvent.mouseUp(window);

    expect(dialog).toHaveStyle({ transform: 'translate(120px, -45px)' });
    useAppStore.getState().setSettingsModalOpen(false);
  });
});
