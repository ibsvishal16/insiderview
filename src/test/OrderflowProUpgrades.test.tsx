import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { OrderBookRow } from '../components/layout/OrderBookRow';
import { BarStatsMatrixOverlay } from '../components/chart/BarStatsMatrixOverlay';
import { ChartSettingsModal } from '../components/chart/ChartSettingsModal';
import { ScannerWorkspace } from '../components/scanner/ScannerWorkspace';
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
import type { CanonicalCandle, FootprintCandle } from '../types/market';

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

describe('Orderflow Pro Upgrades (Iceberg, Range/Vol/Delta Bars, Bar Stats Matrix, PoT, Screener)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    try {
      window.localStorage?.clear?.();
    } catch {}
  });

  it('detects hidden Iceberg reloads on DOM trade + depth replenishment and renders badge in OrderBookRow', () => {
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

    render(
      <OrderBookRow
        side="ask"
        price={25000}
        quantity={100}
        total={200}
        barWidthPct={50}
        pricePrecision={2}
        qtyPrecision={0}
        textColor="#fff"
        subTextColor="#888"
        sideColor="#F23645"
        barBgColor="rgba(242,54,69,0.1)"
        testId="orderbook-ask-row-0"
        showProColumns
        pullStackDelta={15}
        icebergInfo={{
          reloadCount: state.reloadCount,
          executedQty: state.executedQty,
          isActive: state.isActive,
        }}
      />,
    );

    expect(screen.getByTestId('orderbook-iceberg-orderbook-ask-row-0')).toHaveTextContent('ICE');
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
    expect(usesLogicalOrderflowTimeMap('volume-bars')).toBe(true);
    expect(usesLogicalOrderflowTimeMap('delta-bars')).toBe(true);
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

    for (const ct of ['range-bars', 'volume-bars', 'delta-bars'] as const) {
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

  it('computes Pace of Tape oscillator and renders BarStatsMatrixOverlay aligned with chart coordinates', () => {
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

    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(candles[0].openTimeMs, {
      candleOpenMs: candles[0].openTimeMs,
      totalVolume: 300,
      totalAskVolume: 210,
      totalBidVolume: 90,
      totalUnclassifiedVolume: 0,
      candleDelta: 120,
      tradeCount: 45,
      levels: [
        { price: 100, askVolume: 120, bidVolume: 40, unclassifiedVolume: 0, delta: 80, totalVolume: 160, tradeCount: 25 },
        { price: 101, askVolume: 90, bidVolume: 50, unclassifiedVolume: 0, delta: 40, totalVolume: 140, tradeCount: 20 },
      ],
    } as unknown as FootprintCandle);

    const mockCtrlRef = {
      current: {
        timeToCoordinate: (sec: number) => {
          const idx = candles.findIndex((c) => Math.floor(c.openTimeMs / 1000) === sec);
          return idx >= 0 ? 120 + idx * 45 : null;
        },
      } as any,
    };
    const fpRef = { current: fpMap };
    const onClose = vi.fn();

    render(
      <BarStatsMatrixOverlay
        active
        controllerRef={mockCtrlRef}
        candles={candles}
        footprintCandlesMapRef={fpRef}
        hoveredTimeMs={candles[0].openTimeMs}
        plotLeft={50}
        plotWidth={800}
        svgTick={1}
        appTheme="dark"
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId('bar-stats-matrix-overlay')).toBeInTheDocument();
    expect(screen.getByText('Delta')).toBeInTheDocument();
    expect(screen.getByTitle('Delta: +120 (Footprint)')).toHaveTextContent('+120');
    expect(screen.getByTitle('Cum Δ: +120 (Footprint)')).toHaveTextContent('+120');

    // Vertical resize presets (S/M/L/XL) & +/- controls enlarge row height cleanly
    expect(screen.getByTestId('bar-stats-row-delta')).toHaveStyle({ height: '18px' });
    fireEvent.click(screen.getByTestId('bar-stats-size-XL'));
    expect(screen.getByTestId('bar-stats-row-delta')).toHaveStyle({ height: '40px' });
    fireEvent.click(screen.getByTestId('bar-stats-height-dec'));
    expect(screen.getByTestId('bar-stats-row-delta')).toHaveStyle({ height: '36px' });

    fireEvent.click(screen.getByTestId('bar-stats-close-btn'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders Live Orderflow Signal Screener in ScannerWorkspace with NSE Recorder status and opens Footprint Chart', async () => {
    vi.spyOn(backendClient, 'fetchOrderflowScanner').mockResolvedValue({
      market: 'CRYPTO',
      signalFilter: 'ALL',
      updatedAt: new Date().toISOString(),
      status: 'OK',
      summary: {
        scannedCount: 10,
        signalsCount: 3,
        bullishCount: 2,
        bearishCount: 1,
        nseRecordedCandles: 42,
        nseRecordedSymbols: 3,
      },
      items: [
        {
          symbol: 'BTCUSDT',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          market: 'CRYPTO',
          lastPrice: 95400,
          changePct: 1.45,
          barDelta: 125.4,
          deltaPct: 38.2,
          cvd: 480.2,
          paceRatio: 2.6,
          buyPct: 69.1,
          wallSide: 'BID',
          wallPrice: 95100,
          wallQty: 45.5,
          signals: [
            { code: 'STACKED_BUY_IMBALANCE', label: 'Stacked Buy Imbalance', side: 'BULLISH' },
            { code: 'PACE_BURST', label: 'Pace Burst 2.6x', side: 'BULLISH' },
          ],
          bias: 'BULLISH',
          score: 60,
          provenance: 'BINANCE_TAKER_LIVE',
        },
      ],
    });
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchSectorRotation').mockResolvedValue({
      timeframe: '1D',
      indiaVix: { last: 16.68, pct1d: -0.95 },
      benchmark: {
        index: 'NIFTY 50',
        last: 25607.2,
        pct1d: -1.07,
        pct1w: -0.75,
        pct1m: 12.56,
        pct1y: -2.32,
        advances: 10,
        declines: 40,
      },
      summary: {
        totalSectors: 0,
        inflowCount: 0,
        outflowCount: 0,
        topInflowSector: null,
        topOutflowSector: null,
      },
      sectors: [],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);
    fireEvent.click(screen.getByTestId('scanner-title-item-orderflow-scanner'));

    await waitFor(() => {
      expect(screen.getByTestId('orderflow-scanner-panel')).toBeInTheDocument();
      expect(screen.getByTestId('of-scan-row-BTCUSDT')).toBeInTheDocument();
      expect(screen.getByTestId('of-scan-nse-recorder-card')).toHaveTextContent('42 FP Bars');
    });

    fireEvent.click(screen.getByTestId('of-scan-refresh-btn'));
    await waitFor(() => {
      expect(backendClient.fetchOrderflowScanner).toHaveBeenCalledWith({
        market: 'CRYPTO',
        signalFilter: 'ALL',
        refresh: true,
      });
    });

    fireEvent.click(screen.getByTestId('of-scan-open-BTCUSDT'));
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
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

  it('opens specific settings sections (range-bars/volume-bars/delta-bars) in ChartSettingsModal and moves modal smoothly on header drag', () => {
    vi.spyOn(backendClient, 'saveChartSettings').mockResolvedValue({ ok: true } as any);
    useAppStore.getState().setSettingsModalOpen(true, 'range-bars');

    render(<ChartSettingsModal />);
    expect(screen.getByTestId('settings-section-range-bars')).toBeInTheDocument();
    expect(screen.getByTestId('setting-range-bar-wickless')).toBeInTheDocument();

    // Switch to Volume Bars & Delta Bars sections via nav
    fireEvent.click(screen.getByTestId('settings-nav-volume-bars'));
    expect(screen.getByTestId('settings-section-volume-bars')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('settings-nav-delta-bars'));
    expect(screen.getByTestId('settings-section-delta-bars')).toBeInTheDocument();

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
