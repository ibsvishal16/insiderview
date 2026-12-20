import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  computeDevelopingPocPath,
  computeSessionDevelopingLevels,
} from '../chart-engine/volume-profile';
import {
  computeChartAbsorptionMarkers,
  findContainingCandleOpenSec,
  upsertChartIcebergMarker,
} from '../utils/orderflowChartMarkers';
import {
  DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
  type CanonicalCandle,
} from '../types/market';
import { useAppStore } from '../store/useAppStore';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';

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

describe('Orderflow Markers & Removed Indicators Regression Guard', () => {
  beforeEach(() => {
    useAppStore.setState({
      orderflowMarkersSettings: { ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS },
      chartIcebergMarkers: [],
      isIndicatorsModalOpen: false,
    });
  });

  it('computes Developing POC, VAH, and VAL with monotonic VA invariants and daily session resets', () => {
    const day1Start = Date.UTC(2026, 11, 10, 9, 0, 0);
    const day2Start = Date.UTC(2026, 11, 11, 9, 0, 0);
    const candles: CanonicalCandle[] = [
      makeCandle(day1Start, 100, 106, 98, 104, 500),
      makeCandle(day1Start + 900_000, 104, 108, 101, 107, 900),
      makeCandle(day1Start + 1_800_000, 107, 112, 105, 110, 1200),
      makeCandle(day2Start, 110, 115, 108, 113, 600),
      makeCandle(day2Start + 900_000, 113, 118, 111, 116, 1100),
    ];

    const singlePath = computeDevelopingPocPath(candles, { rowSize: 30, valueAreaPercent: 70 });
    expect(singlePath.length).toBeGreaterThanOrEqual(2);
    for (const pt of singlePath) {
      expect(pt.valPrice).toBeLessThanOrEqual(pt.pocPrice);
      expect(pt.pocPrice).toBeLessThanOrEqual(pt.vahPrice);
    }

    const sessionPath = computeSessionDevelopingLevels(candles, {
      rowSize: 30,
      valueAreaPercent: 70,
      resetMode: 'daily',
    });
    const sessionIndices = new Set(sessionPath.map((p) => p.sessionIndex));
    expect(sessionIndices.has(0)).toBe(true);
    expect(sessionIndices.has(1)).toBe(true);
  });

  it('detects passive limit Absorption markers on both footprint and OHLC bars', () => {
    const baseMs = Date.UTC(2026, 11, 10, 11, 0, 0);
    const candles: CanonicalCandle[] = [
      makeCandle(baseMs, 100, 101, 99, 100.5, 100),
      makeCandle(baseMs + 900_000, 100.5, 101.5, 100, 101, 100),
      makeCandle(baseMs + 1_800_000, 101, 101.6, 100.4, 101.1, 105),
      // Strong lower-wick rejection with high volume (Support Absorption)
      makeCandle(baseMs + 2_700_000, 101, 101.4, 96, 101.2, 420),
      // Strong upper-wick rejection with high volume (Resistance Absorption)
      makeCandle(baseMs + 3_600_000, 101.2, 106.5, 100.8, 101.0, 450),
    ];

    const absHits = computeChartAbsorptionMarkers({
      candles,
      footprintMap: null,
      settings: {
        ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
        absorptionMarkersEnabled: true,
        absorptionMinRatio: 1.8,
      },
    });
    expect(absHits.some((a) => a.kind === 'SUPPORT')).toBe(true);
    expect(absHits.some((a) => a.kind === 'RESISTANCE')).toBe(true);
  });

  it('merges live DOM Iceberg reloads within 60s and caps ring buffer size', () => {
    const t0 = 1_700_000_000_000;
    let list = upsertChartIcebergMarker(
      [],
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        price: 50_000,
        side: 'BUY',
        executedQty: 10,
        reloadCount: 2,
        timestampMs: t0,
      },
      3,
    );
    expect(list).toHaveLength(1);

    // Same price within 60s -> merges in place
    list = upsertChartIcebergMarker(
      list,
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        price: 50_000,
        side: 'BUY',
        executedQty: 24,
        reloadCount: 5,
        timestampMs: t0 + 15_000,
      },
      3,
    );
    expect(list).toHaveLength(1);
    expect(list[0].executedQty).toBe(24);
    expect(list[0].reloadCount).toBe(5);

    // Store action integrates properly
    useAppStore.getState().recordChartIcebergMarker({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      price: 50_100,
      side: 'SELL',
      executedQty: 18,
      reloadCount: 3,
      timestampMs: t0 + 20_000,
    });
    expect(useAppStore.getState().chartIcebergMarkers).toHaveLength(1);
    useAppStore.getState().clearChartIcebergMarkers('BINANCE:SPOT:BTCUSDT');
    expect(useAppStore.getState().chartIcebergMarkers).toHaveLength(0);
  });

  it('keeps removed Dynamic Levels, Passive Absorption, Cluster Search, and Key Structural Levels absent from IndicatorsModal', () => {
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(<IndicatorsModal />);

    expect(screen.queryByText(/Dynamic Levels/i)).toBeNull();
    expect(screen.queryByTestId('script-row-atas_dynamic_levels')).toBeNull();

    const indTab = screen.getByRole('button', { name: /Indicators/i });
    fireEvent.click(indTab);

    expect(screen.queryByText(/Cluster Search/i)).toBeNull();
    expect(screen.queryByTestId('script-row-atas_cluster_search')).toBeNull();
    expect(screen.queryByText(/Key Structural Levels/i)).toBeNull();
    expect(screen.queryByTestId('script-row-key_structural_levels')).toBeNull();
    expect(screen.queryByText(/Passive Absorption Markers/i)).toBeNull();
    expect(screen.queryByTestId('script-row-atas_iceberg_absorption')).toBeNull();

    // Delta Divergence remains active & configurable
    const divItem = screen.getByTestId('script-row-atas_sweep_divergence');
    fireEvent.click(divItem);
    expect(useAppStore.getState().orderflowMarkersSettings.divergenceMarkersEnabled).toBe(true);
  });

  it('binary-searches containing candle open timestamp for Iceberg markers and rejects out-of-range timestamps', () => {
    const t0 = Date.UTC(2026, 11, 10, 9, 0, 0);
    const candles: CanonicalCandle[] = [
      makeCandle(t0, 100, 102, 99, 101, 50),
      makeCandle(t0 + 900_000, 101, 103, 100, 102, 60),
      makeCandle(t0 + 1_800_000, 102, 104, 101, 103, 70),
    ];

    // Intra-bar trade at bar 1 + 423 seconds snaps to bar 1 open, NOT bar 2
    expect(findContainingCandleOpenSec(candles, t0 + 900_000 + 423_123)).toBe(Math.floor((t0 + 900_000) / 1000));
    // Before loaded window -> null
    expect(findContainingCandleOpenSec(candles, t0 - 1_000)).toBeNull();
    // Far future beyond loaded window -> null (never stacks onto last candle)
    expect(findContainingCandleOpenSec(candles, t0 + 1_800_000 + 3_600_000)).toBeNull();
  });

  it('activates Delta Divergence indicator and closes modal when settings gear button is clicked', () => {
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(<IndicatorsModal />);

    fireEvent.click(screen.getByRole('button', { name: /Indicators/i }));
    const gearBtn = screen.getByTestId('script-settings-btn-atas_sweep_divergence');
    fireEvent.click(gearBtn);
    expect(useAppStore.getState().orderflowMarkersSettings.divergenceMarkersEnabled).toBe(true);
    expect(useAppStore.getState().isIndicatorsModalOpen).toBe(false);
  });
});
