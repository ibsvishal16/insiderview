import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  computeBarDeltaSeries,
  computeIndicatorSeries,
} from '../chart-engine/indicators';
import { detectLiquiditySpoofPulls } from '../components/chart/DepthHeatmapCanvasOverlay';
import {
  computeChartDeltaDivergenceMarkers,
  computeChartSweepMarkers,
  computeSpeedBurstHighlights,
  sanitizeOrderflowMarkersSettings,
  upsertChartSweepMarker,
} from '../utils/orderflowChartMarkers';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { IndicatorSettingsModal } from '../components/chart/IndicatorSettingsModal';
import { OrderflowMarkersSettingsModal } from '../components/chart/OrderflowMarkersSettingsModal';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
  type CanonicalCandle,
  type FootprintCandle,
  type OrderBookHistorySnapshot,
} from '../types/market';

function makeCandle(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
  extra?: Partial<CanonicalCandle>,
): CanonicalCandle {
  return {
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTimeMs: 1_700_000_000_000 + idx * 60_000,
    open,
    high,
    low,
    close,
    volume,
    isComplete: true,
    source: 'test',
    ingestedAt: '2026-01-01T00:00:00Z',
    ...extra,
  };
}

describe('Orderflow Indicators 100% Parity Upgrades', () => {
  beforeEach(() => {
    useAppStore.setState({
      isIndicatorsModalOpen: false,
      isOrderflowMarkersSettingsModalOpen: false,
      depthHeatmapEnabled: false,
      orderflowMarkersSettings: { ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS },
      chartSweepMarkers: [],
      indicators: [],
    });
  });

  describe('1. Per-Bar Delta Oscillator with Max/Min Delta Wicks (bar_delta)', () => {
    it('anchors every bar at open=0 with close=delta and valid Max/Min Delta wicks', () => {
      const candles: CanonicalCandle[] = [
        makeCandle(0, 100, 108, 98, 105, 500, { buyVolume: 350, sellVolume: 150 }),
        makeCandle(1, 105, 110, 96, 99, 600, { buyVolume: 180, sellVolume: 420 }),
        makeCandle(2, 99, 104, 95, 101, 400),
      ];
      const fpMap = new Map<number, FootprintCandle>();
      fpMap.set(candles[0].openTimeMs, {
        instrumentId: 'BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        timeframe: '1m',
        candleOpenMs: candles[0].openTimeMs,
        tickSize: 0.5,
        captureStartMs: candles[0].openTimeMs,
        lastTradeMs: candles[0].openTimeMs + 50_000,
        totalBidVolume: 150,
        totalAskVolume: 350,
        totalUnclassifiedVolume: 0,
        candleDelta: 200,
        totalVolume: 500,
        tradeCount: 25,
        unclassifiedTradeCount: 0,
        provenance: 'LIVE_TRADE',
        aggressorClassification: 'EXPLICIT_SIDE',
        completenessStatus: 'COMPLETE',
        isComplete: true,
        hasMissingData: false,
        levels: [
          {
            priceLevel: 100,
            bidVolume: 90,
            askVolume: 45,
            unclassifiedVolume: 0,
            totalVolume: 135,
            delta: -45,
            tradeCount: 8,
            unclassifiedTradeCount: 0,
          },
          {
            priceLevel: 105,
            bidVolume: 60,
            askVolume: 305,
            unclassifiedVolume: 0,
            totalVolume: 365,
            delta: 245,
            tradeCount: 17,
            unclassifiedTradeCount: 0,
          },
        ],
        updatedAtMs: candles[0].openTimeMs + 59_000,
      });

      const res = computeBarDeltaSeries(candles, fpMap);
      expect(res.candles).toHaveLength(3);
      expect(res.zeroLine).toHaveLength(3);
      expect(res.deltaProvenance).toBe('MIXED');

      // Bar 0 uses exact Footprint level positive/negative delta envelope (+245 / -45)
      expect(res.candles[0].open).toBe(0);
      expect(res.candles[0].close).toBe(200);
      expect(res.candles[0].high).toBe(245);
      expect(res.candles[0].low).toBe(-45);

      // Bar 1 uses canonical buyVolume - sellVolume = -240 with upper/lower wicks
      expect(res.candles[1].open).toBe(0);
      expect(res.candles[1].close).toBe(-240);
      expect(res.candles[1].high).toBeGreaterThanOrEqual(0);
      expect(res.candles[1].low).toBeLessThanOrEqual(-240);

      // Every bar satisfies low <= min(0, close) <= max(0, close) <= high
      for (const bar of res.candles) {
        expect(bar.open).toBe(0);
        expect(bar.low).toBeLessThanOrEqual(Math.min(0, bar.close));
        expect(bar.high).toBeGreaterThanOrEqual(Math.max(0, bar.close));
      }

      // Integrated into computeIndicatorSeries as oscillator candle pane
      const series = computeIndicatorSeries(candles, {
        id: 'bar_delta_1',
        typeId: 'bar_delta',
        name: 'Per-Bar Delta',
        enabled: true,
        params: {},
      });
      expect(series).not.toBeNull();
      expect(series?.pane).toBe('oscillator');
      expect(series?.candles?.[0].data).toHaveLength(3);
      expect(series?.lines[0].key).toBe('zero');
    });
  });

  describe('2. DOM Levels Heatmap Spoof & Liquidity Pull Detection', () => {
    it('flags pulled liquidity walls that vanish without price trading through, and ignores traded-through walls', () => {
      const snap1: OrderBookHistorySnapshot = {
        instrumentId: 'BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        timestampMs: 1_700_000_000_000,
        sequence: 1,
        tickSize: 1,
        bestBid: 100,
        bestAsk: 101,
        bids: [
          { price: 100, quantity: 10 },
          { price: 99, quantity: 12 },
          { price: 95, quantity: 120 }, // Large resting BID wall far below best bid
        ],
        asks: [
          { price: 101, quantity: 10 },
          { price: 102, quantity: 11 },
          { price: 105, quantity: 110 }, // Large resting ASK wall above best ask
        ],
      };
      // Snapshot 2: BID wall at 95 vanished while bestBid stayed at 100 (SPOOF/PULL!).
      // ASK wall at 105 vanished, BUT bestAsk moved up to 106 (traded through — NOT spoof!).
      const snap2: OrderBookHistorySnapshot = {
        instrumentId: 'BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        timestampMs: 1_700_000_001_000,
        sequence: 2,
        tickSize: 1,
        bestBid: 100,
        bestAsk: 106,
        bids: [
          { price: 100, quantity: 12 },
          { price: 99, quantity: 10 },
          { price: 95, quantity: 5 },
        ],
        asks: [
          { price: 106, quantity: 15 },
          { price: 107, quantity: 12 },
        ],
      };

      const pulls = detectLiquiditySpoofPulls([snap1, snap2], 2.5);
      expect(pulls).toHaveLength(1);
      expect(pulls[0].side).toBe('BID');
      expect(pulls[0].price).toBe(95);
      expect(pulls[0].vanishedQty).toBeCloseTo(115, 5);

      // Disconnect gap (> 15s) between snapshots must NOT produce false spoof/pull alerts
      const snapAfterGap: OrderBookHistorySnapshot = {
        ...snap2,
        timestampMs: snap1.timestampMs + 30_000,
      };
      expect(detectLiquiditySpoofPulls([snap1, snapAfterGap], 2.5)).toHaveLength(0);
    });
  });

  describe('3. On-Chart Delta Divergence, Sweep & Speed of Tape Burst Engines', () => {
    it('detects bearish swing-high and bullish swing-low Delta Divergences', () => {
      const candles: CanonicalCandle[] = [
        makeCandle(0, 100, 102, 99, 101, 100, { buyVolume: 60, sellVolume: 40 }),
        makeCandle(1, 101, 104, 100, 103, 100, { buyVolume: 65, sellVolume: 35 }),
        makeCandle(2, 103, 106, 102, 105, 100, { buyVolume: 70, sellVolume: 30 }),
        makeCandle(3, 105, 108, 104, 107, 100, { buyVolume: 65, sellVolume: 35 }),
        // Swing High at idx 4 with strongly negative delta (bearish divergence)
        makeCandle(4, 107, 112, 105, 106, 200, { buyVolume: 50, sellVolume: 150 }),
        makeCandle(5, 106, 107, 102, 103, 120, { buyVolume: 40, sellVolume: 80 }),
        makeCandle(6, 103, 104, 99, 100, 120, { buyVolume: 45, sellVolume: 75 }),
        makeCandle(7, 100, 101, 96, 97, 120, { buyVolume: 40, sellVolume: 80 }),
        // Swing Low at idx 8 with strongly positive delta (bullish divergence)
        makeCandle(8, 97, 99, 91, 98, 220, { buyVolume: 170, sellVolume: 50 }),
        makeCandle(9, 98, 102, 97, 101, 130, { buyVolume: 90, sellVolume: 40 }),
      ];

      const markers = computeChartDeltaDivergenceMarkers({
        candles,
        settings: {
          ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
          divergenceMarkersEnabled: true,
          divergenceLookback: 3,
        },
      });
      expect(markers.some((m) => m.direction === 'BEARISH' && m.price === 112)).toBe(true);
      expect(markers.some((m) => m.direction === 'BULLISH' && m.price === 91)).toBe(true);
    });

    it('detects historical Sweeps and Speed of Tape bursts, and bounds live sweep upserts', () => {
      const candles: CanonicalCandle[] = [];
      for (let i = 0; i < 12; i += 1) {
        if (i === 9) {
          // Explosive bullish sweep & speed burst bar
          candles.push(makeCandle(i, 100, 112, 99.5, 111.5, 950));
        } else {
          candles.push(makeCandle(i, 100, 102, 99, 101, 100));
        }
      }

      const sweeps = computeChartSweepMarkers({
        candles,
        tickSize: 0.5,
        settings: { ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS, sweepMarkersEnabled: true },
      });
      expect(sweeps.length).toBeGreaterThanOrEqual(1);
      expect(sweeps[0].side).toBe('BUY');

      const bursts = computeSpeedBurstHighlights({
        candles,
        settings: {
          ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
          speedBurstEnabled: true,
          speedBurstMinRatio: 2.2,
        },
      });
      expect(bursts).toHaveLength(1);
      expect(bursts[0].candleOpenMs).toBe(candles[9].openTimeMs);
      expect(bursts[0].paceRatio).toBeGreaterThanOrEqual(9);

      // Ring buffer merge within 10s + cap enforcement
      let list = upsertChartSweepMarker([], {
        instrumentId: 'BTCUSDT',
        symbol: 'BTCUSDT',
        price: 50000,
        side: 'BUY',
        totalQty: 5,
        fillCount: 3,
        priceLevelsSwept: 3,
        timestampMs: 1_700_000_000_000,
      }, 10);
      list = upsertChartSweepMarker(list, {
        instrumentId: 'BTCUSDT',
        symbol: 'BTCUSDT',
        price: 50000,
        side: 'BUY',
        totalQty: 9,
        fillCount: 5,
        priceLevelsSwept: 4,
        timestampMs: 1_700_000_004_000,
      }, 10);
      expect(list).toHaveLength(1);
      expect(list[0].totalQty).toBe(9);
      expect(list[0].priceLevelsSwept).toBe(4);
    });
  });

  describe('4. IndicatorsModal & OrderflowMarkersSettingsModal Integration', () => {
    it('toggles new Orderflow Indicators and opens dedicated OrderflowMarkersSettingsModal via gear button', () => {
      useAppStore.setState({ isIndicatorsModalOpen: true });
      render(
        <>
          <IndicatorsModal />
          <OrderflowMarkersSettingsModal />
        </>,
      );

      // Switch to Indicators tab
      fireEvent.click(screen.getByTestId('indicators-pill-indicators'));

      // Mini-scalp / Market-Making indicators are removed from UI
      expect(screen.queryByTestId('script-row-dom_levels_heatmap')).toBeNull();
      expect(screen.queryByTestId('script-row-atas_speed_of_tape_overlay')).toBeNull();
      expect(screen.queryByTestId('script-row-pace_of_tape')).toBeNull();

      // Toggle Intraday/Swing Delta Divergence, Passive Absorption, and Per-Bar Delta
      fireEvent.click(screen.getByTestId('script-row-atas_sweep_divergence'));
      expect(useAppStore.getState().orderflowMarkersSettings.divergenceMarkersEnabled).toBe(true);
      expect(useAppStore.getState().orderflowMarkersSettings.sweepMarkersEnabled).toBe(false);

      fireEvent.click(screen.getByTestId('script-row-atas_iceberg_absorption'));
      expect(useAppStore.getState().orderflowMarkersSettings.absorptionMarkersEnabled).toBe(true);
      expect(useAppStore.getState().orderflowMarkersSettings.icebergMarkersEnabled).toBe(false);

      fireEvent.click(screen.getByTestId('script-row-bar_delta'));
      expect(useAppStore.getState().indicators.some((i) => i.typeId === 'bar_delta')).toBe(true);

      // Click gear button on ATAS Cluster Search -> closes IndicatorsModal & opens OrderflowMarkersSettingsModal
      fireEvent.click(screen.getByTestId('script-settings-btn-atas_cluster_search'));
      expect(useAppStore.getState().isIndicatorsModalOpen).toBe(false);
      expect(useAppStore.getState().isOrderflowMarkersSettingsModalOpen).toBe(true);
      expect(screen.getByTestId('orderflow-markers-settings-modal')).toBeTruthy();

      // Customize Intraday/Swing settings inside OrderflowMarkersSettingsModal
      fireEvent.change(screen.getByTestId('ofm-cluster-metric'), { target: { value: 'delta-abs' } });
      fireEvent.change(screen.getByTestId('ofm-cluster-shape'), { target: { value: 'diamond' } });
      fireEvent.change(screen.getByTestId('ofm-dyn-va'), { target: { value: '75' } });
      fireEvent.change(screen.getByTestId('ofm-div-lookback'), { target: { value: '8' } });
      fireEvent.change(screen.getByTestId('ofm-abs-ratio'), { target: { value: '2.4' } });

      const st = useAppStore.getState().orderflowMarkersSettings;
      expect(st.clusterSearchMetric).toBe('delta-abs');
      expect(st.clusterSearchShape).toBe('diamond');
      expect(st.dynamicLevelsValueAreaPct).toBe(75);
      expect(st.divergenceLookback).toBe(8);
      expect(st.absorptionMinRatio).toBe(2.4);

      // Reset defaults works
      fireEvent.click(screen.getByTestId('ofm-reset-defaults-btn'));
      expect(useAppStore.getState().orderflowMarkersSettings.clusterSearchMetric).toBe('volume');
      expect(useAppStore.getState().orderflowMarkersSettings.absorptionMinRatio).toBe(1.8);

      // Done button closes modal
      fireEvent.click(screen.getByTestId('ofm-settings-done-btn'));
      expect(useAppStore.getState().isOrderflowMarkersSettingsModalOpen).toBe(false);
    });

    it('sanitizes corrupt OrderflowMarkersSettings and renders Up/Down color pickers for bar_delta in IndicatorSettingsModal', () => {
      const sanitized = sanitizeOrderflowMarkersSettings({
        clusterSearchMetric: 'invalid-metric' as unknown as 'volume',
        clusterSearchMin: 500,
        clusterSearchMax: 100, // less than min -> clamped to min
        dynamicLevelsValueAreaPct: 0, // below 50 -> clamped to 50
        divergenceLookback: Number.NaN, // NaN -> default 5
        speedBurstMinRatio: -5, // below 1.3 -> clamped to 1.3
        absorptionMinRatio: 99, // above 5 -> clamped to 5
      });
      expect(sanitized.clusterSearchMetric).toBe('volume');
      expect(sanitized.clusterSearchMax).toBe(500);
      expect(sanitized.dynamicLevelsValueAreaPct).toBe(50);
      expect(sanitized.divergenceLookback).toBe(5);
      expect(sanitized.speedBurstMinRatio).toBe(1.3);
      expect(sanitized.absorptionMinRatio).toBe(5);

      // bar_delta inside IndicatorSettingsModal shows Up/Down candle colors, NOT a Period input
      useAppStore.getState().addIndicator('bar_delta');
      const barDeltaInd = useAppStore.getState().indicators.find((i) => i.typeId === 'bar_delta');
      expect(barDeltaInd).toBeTruthy();
      useAppStore.getState().openIndicatorSettingsModal(barDeltaInd!.id);

      render(<IndicatorSettingsModal />);
      expect(screen.queryByTestId('indicator-param-period')).toBeNull();
      fireEvent.click(screen.getByTestId('indicator-tab-appearance'));
      expect(screen.getByTestId('indicator-cvd-up-color-picker')).toBeTruthy();
      expect(screen.getByTestId('indicator-cvd-down-color-picker')).toBeTruthy();
    });

    it('enables LeftDrawingBar Delete button for Orderflow indicators and clears them via Delete Indicators', () => {
      useAppStore.setState({
        drawings: [],
        indicators: [],
        orderflowMarkersSettings: {
          ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
          dynamicLevelsEnabled: true,
          sweepMarkersEnabled: true,
        },
        depthHeatmapEnabled: true,
      });

      render(<LeftDrawingBar />);
      const deleteBtn = screen.getByTestId('drawing-action-delete') as HTMLButtonElement;
      expect(deleteBtn.disabled).toBe(false);

      fireEvent.click(deleteBtn);
      fireEvent.click(screen.getByTestId('drawing-delete-indicators-btn'));

      const state = useAppStore.getState();
      expect(state.orderflowMarkersSettings.dynamicLevelsEnabled).toBe(false);
      expect(state.orderflowMarkersSettings.sweepMarkersEnabled).toBe(false);
      expect(state.depthHeatmapEnabled).toBe(false);
    });
  });
});
