import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { IMPLEMENTED_INDICATORS_CATALOG } from '../chart-engine/indicators';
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

  describe('1. Removed Per-Bar Delta Oscillator Cleanup', () => {
    it('completely removes bar_delta from IMPLEMENTED_INDICATORS_CATALOG and IndicatorsModal', () => {
      expect(IMPLEMENTED_INDICATORS_CATALOG.some((item) => String(item.typeId) === 'bar_delta')).toBe(false);
      useAppStore.setState({ isIndicatorsModalOpen: true });
      render(<IndicatorsModal />);
      fireEvent.click(screen.getByRole('button', { name: /Indicators/i }));
      expect(screen.queryByTestId('script-row-bar_delta')).toBeNull();
      expect(screen.queryByText(/Per-Bar Delta Oscillator/i)).toBeNull();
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

      // Toggle Intraday/Swing Delta Divergence; Passive Absorption, Per-Bar Delta & Mansfield RS are removed
      fireEvent.click(screen.getByTestId('script-row-atas_sweep_divergence'));
      expect(useAppStore.getState().orderflowMarkersSettings.divergenceMarkersEnabled).toBe(true);
      expect(useAppStore.getState().orderflowMarkersSettings.sweepMarkersEnabled).toBe(false);

      expect(screen.queryByTestId('script-row-atas_iceberg_absorption')).toBeNull();
      expect(screen.queryByTestId('script-row-atas_cluster_search')).toBeNull();
      expect(screen.queryByTestId('script-row-key_structural_levels')).toBeNull();
      expect(screen.queryByTestId('script-row-bar_delta')).toBeNull();
      expect(screen.queryByTestId('script-row-mansfield_rs')).toBeNull();

      // Click gear button on Delta Divergence -> closes IndicatorsModal & opens OrderflowMarkersSettingsModal
      fireEvent.click(screen.getByTestId('script-settings-btn-atas_sweep_divergence'));
      expect(useAppStore.getState().isIndicatorsModalOpen).toBe(false);
      expect(useAppStore.getState().isOrderflowMarkersSettingsModalOpen).toBe(true);
      expect(screen.getByTestId('orderflow-markers-settings-modal')).toBeTruthy();

      // Removed Dynamic Levels, Passive Absorption & Cluster Search sections must be absent from OrderflowMarkersSettingsModal
      expect(screen.queryByTestId('ofm-dyn-enabled')).toBeNull();
      expect(screen.queryByTestId('ofm-dyn-va')).toBeNull();
      expect(screen.queryByTestId('ofm-abs-enabled')).toBeNull();
      expect(screen.queryByTestId('ofm-abs-ratio')).toBeNull();
      expect(screen.queryByTestId('ofm-cluster-enabled')).toBeNull();
      expect(screen.queryByTestId('ofm-cluster-metric')).toBeNull();

      // Customize Swing Delta Divergence settings inside OrderflowMarkersSettingsModal
      fireEvent.change(screen.getByTestId('ofm-div-lookback'), { target: { value: '8' } });

      const st = useAppStore.getState().orderflowMarkersSettings;
      expect(st.divergenceLookback).toBe(8);

      // Reset defaults works
      fireEvent.click(screen.getByTestId('ofm-reset-defaults-btn'));
      expect(useAppStore.getState().orderflowMarkersSettings.divergenceLookback).toBe(5);

      // Done button closes modal
      fireEvent.click(screen.getByTestId('ofm-settings-done-btn'));
      expect(useAppStore.getState().isOrderflowMarkersSettingsModalOpen).toBe(false);
    });

    it('sanitizes corrupt OrderflowMarkersSettings and renders Up/Down color pickers for CVD candles in IndicatorSettingsModal', () => {
      const sanitized = sanitizeOrderflowMarkersSettings({
        dynamicLevelsEnabled: true, // removed feature -> always forced false
        absorptionMarkersEnabled: true, // removed feature -> always forced false
        dynamicLevelsValueAreaPct: 0, // below 50 -> clamped to 50
        divergenceLookback: Number.NaN, // NaN -> default 5
        speedBurstMinRatio: -5, // below 1.3 -> clamped to 1.3
        absorptionMinRatio: 99, // above 5 -> clamped to 5
      });
      expect(sanitized.dynamicLevelsEnabled).toBe(false);
      expect(sanitized.absorptionMarkersEnabled).toBe(false);
      expect(sanitized.dynamicLevelsValueAreaPct).toBe(50);
      expect(sanitized.divergenceLookback).toBe(5);
      expect(sanitized.speedBurstMinRatio).toBe(1.3);
      expect(sanitized.absorptionMinRatio).toBe(5);

      // CVD in candles plot mode shows Up/Down candle colors, NOT a Period input
      useAppStore.getState().addIndicator('cvd');
      const cvdInd = useAppStore.getState().indicators.find((i) => i.typeId === 'cvd');
      expect(cvdInd).toBeTruthy();
      useAppStore.getState().updateIndicator(cvdInd!.id, { plotType: 'candles' });
      useAppStore.getState().openIndicatorSettingsModal(cvdInd!.id);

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
          divergenceMarkersEnabled: true,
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
      expect(state.orderflowMarkersSettings.divergenceMarkersEnabled).toBe(false);
      expect(state.orderflowMarkersSettings.dynamicLevelsEnabled).toBe(false);
      expect(state.orderflowMarkersSettings.sweepMarkersEnabled).toBe(false);
      expect(state.depthHeatmapEnabled).toBe(false);
    });
  });
});
