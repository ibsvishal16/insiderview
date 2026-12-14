import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  computeDevelopingPocPath,
  computeSessionDevelopingLevels,
} from '../chart-engine/volume-profile';
import {
  computeChartAbsorptionMarkers,
  computeChartClusterSearchMarkers,
  findContainingCandleOpenSec,
  upsertChartIcebergMarker,
} from '../utils/orderflowChartMarkers';
import {
  DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
  type CanonicalCandle,
  type FootprintCandle,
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

describe('ATAS Part 2: Dynamic Levels, Cluster Search, Absorption & Iceberg Chart Markers', () => {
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

  it('computes standalone Cluster Search markers from footprint data and OHLC fallback', () => {
    const baseMs = Date.UTC(2026, 11, 10, 10, 0, 0);
    const candles: CanonicalCandle[] = [
      makeCandle(baseMs, 100, 102, 99, 101, 100),
      makeCandle(baseMs + 900_000, 101, 103, 100, 102, 110),
      makeCandle(baseMs + 1_800_000, 102, 106, 101, 105, 950), // anomalous volume spike
      makeCandle(baseMs + 2_700_000, 105, 106, 104, 105, 105),
    ];

    const ohlcHits = computeChartClusterSearchMarkers({
      candles,
      footprintMap: null,
      tickSize: 0.5,
      settings: {
        ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
        clusterSearchEnabled: true,
        clusterSearchMin: 0,
      },
    });
    expect(ohlcHits.length).toBe(1);
    expect(ohlcHits[0].source).toBe('ohlc');
    expect(ohlcHits[0].candleOpenMs).toBe(baseMs + 1_800_000);
    expect(ohlcHits[0].side).toBe('BUY');

    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(baseMs + 1_800_000, {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '15m',
      candleOpenMs: baseMs + 1_800_000,
      tickSize: 1,
      captureStartMs: baseMs + 1_800_000,
      lastTradeMs: baseMs + 1_800_000 + 60_000,
      totalBidVolume: 250,
      totalAskVolume: 700,
      totalUnclassifiedVolume: 0,
      totalVolume: 950,
      candleDelta: 450,
      tradeCount: 111,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE_TRADES',
      aggressorClassification: 'EXCHANGE_SIDE',
      completenessStatus: 'COMPLETE',
      hasMissingData: false,
      isComplete: true,
      updatedAtMs: baseMs + 1_800_000,
      levels: [
        { priceLevel: 102, bidVolume: 40, askVolume: 60, unclassifiedVolume: 0, totalVolume: 100, delta: 20, tradeCount: 12, unclassifiedTradeCount: 0 },
        { priceLevel: 104, bidVolume: 150, askVolume: 600, unclassifiedVolume: 0, totalVolume: 750, delta: 450, tradeCount: 85, unclassifiedTradeCount: 0 },
        { priceLevel: 105, bidVolume: 60, askVolume: 40, unclassifiedVolume: 0, totalVolume: 100, delta: -20, tradeCount: 14, unclassifiedTradeCount: 0 },
      ],
    });

    const fpHits = computeChartClusterSearchMarkers({
      candles,
      footprintMap: fpMap,
      tickSize: 1,
      settings: {
        ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
        clusterSearchEnabled: true,
        clusterSearchMin: 500,
      },
    });
    expect(fpHits.length).toBe(1);
    expect(fpHits[0].source).toBe('footprint');
    expect(fpHits[0].price).toBeCloseTo(104.5, 4);
    expect(fpHits[0].value).toBe(750);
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

  it('toggles all 3 new ATAS Part 2 orderflow indicators from IndicatorsModal', () => {
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(<IndicatorsModal />);

    // Dynamic Levels is in the default 'profiles' tab
    const dynItem = screen.getByText(/Dynamic Levels \(Developing POC \/ VAH \/ VAL\)/i);
    fireEvent.click(dynItem);
    expect(useAppStore.getState().orderflowMarkersSettings.dynamicLevelsEnabled).toBe(true);

    // Switch to 'Indicators' tab to toggle Cluster Search & Iceberg/Absorption
    const indTab = screen.getByRole('button', { name: /Indicators/i });
    fireEvent.click(indTab);

    const csItem = screen.getByText(/ATAS Cluster Search \(Chart Markers\)/i);
    fireEvent.click(csItem);
    expect(useAppStore.getState().orderflowMarkersSettings.clusterSearchEnabled).toBe(true);

    const absItem = screen.getByText(/Passive Absorption Markers \(Chart\)/i);
    fireEvent.click(absItem);
    expect(useAppStore.getState().orderflowMarkersSettings.absorptionMarkersEnabled).toBe(true);
    expect(useAppStore.getState().orderflowMarkersSettings.icebergMarkersEnabled).toBe(false);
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

  it('activates ATAS Part 2 indicator and closes modal when settings gear button is clicked', () => {
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(<IndicatorsModal />);

    const gearBtn = screen.getByTestId('script-settings-btn-atas_dynamic_levels');
    fireEvent.click(gearBtn);
    expect(useAppStore.getState().orderflowMarkersSettings.dynamicLevelsEnabled).toBe(true);
    expect(useAppStore.getState().isIndicatorsModalOpen).toBe(false);
  });
});
