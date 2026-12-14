import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import {
  computeIndicatorSeries,
  resampleCandlesToMtf,
} from '../chart-engine/indicators';
import { computePositionSizing } from '../utils/positionSizer';
import { IndicatorSettingsModal } from '../components/chart/IndicatorSettingsModal';
import { DrawingQuickToolbar } from '../components/chart/DrawingQuickToolbar';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, IndicatorConfig } from '../types/market';
import type { ChartDrawingObject } from '../chart-engine';

function make15mCandles(count: number, startMs: number): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < count; i += 1) {
    const base = 100 + Math.sin(i / 6) * 5 + i * 0.25;
    out.push({
      symbol: 'BTCUSDT',
      timeframe: '15m',
      openTimeMs: startMs + i * 15 * 60_000,
      open: base,
      high: base + 1.5,
      low: base - 1.2,
      close: base + 0.6,
      volume: 100,
      buyVolume: 60,
      sellVolume: 40,
      isComplete: true,
      source: 'TEST',
      ingestedAt: '',
    });
  }
  return out;
}

describe('Phase 3 (Intraday, Swing & Positional): Multi-Timeframe (MTF) Indicators + On-Chart R:R Position Sizer', () => {
  beforeEach(() => {
    useAppStore.setState({
      indicators: [],
      isIndicatorSettingsModalOpen: false,
      editingIndicatorId: null,
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      connectedTradingAccount: 'PAPER',
      paperPositions: [],
      paperOrders: [],
      paperAccount: {
        initialBalance: 100_000,
        balance: 100_000,
        equity: 100_000,
        currency: 'USD',
      },
      candles: [
        {
          symbol: 'BTCUSDT',
          timeframe: '15m',
          openTimeMs: Date.UTC(2026, 5, 1, 10, 0, 0),
          open: 50_000,
          high: 50_200,
          low: 49_800,
          close: 50_020,
          volume: 100,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '',
        },
      ],
      latestLiveCandle: null,
    });
  });

  describe('1. Multi-Timeframe (MTF) Indicator Resampling & Causal Step Projection', () => {
    it('resamples 15m candles into exact 1h OHLCV buckets and projects EMA [1h] cleanly without lookahead', () => {
      const startMs = Date.UTC(2026, 5, 1, 0, 0, 0);
      const candles15m = make15mCandles(48, startMs); // 12 full hours of 15m bars

      const htf1h = resampleCandlesToMtf(candles15m, '1h');
      expect(htf1h).toHaveLength(12);
      expect(htf1h[0].open).toBe(candles15m[0].open);
      expect(htf1h[0].close).toBe(candles15m[3].close);
      expect(htf1h[0].volume).toBe(400);
      expect(htf1h[0].buyVolume).toBe(240);

      const emaConfig: IndicatorConfig = {
        id: 'ema-mtf-1',
        typeId: 'ema',
        name: 'EMA (5)',
        enabled: true,
        mtfTimeframe: '1h',
        color: '#F59E0B',
        params: { period: 5 },
      };
      const series = computeIndicatorSeries(candles15m, emaConfig, { timeframe: '15m' });
      expect(series).not.toBeNull();
      expect(series!.label).toBe('EMA (5) [1h]');

      const pts = series!.lines[0].data;
      expect(pts.length).toBeGreaterThan(20);

      // All four 15m bars inside the same 1h bucket must share the exact same projected HTF EMA value
      const lastHourStartSec = Math.floor(htf1h[11].openTimeMs / 1000);
      const lastHourPts = pts.filter((p) => Number(p.time) >= lastHourStartSec);
      expect(lastHourPts).toHaveLength(4);
      expect(lastHourPts[0].value).toBe(lastHourPts[1].value);
      expect(lastHourPts[1].value).toBe(lastHourPts[2].value);
      expect(lastHourPts[2].value).toBe(lastHourPts[3].value);
    });

    it('lets user configure MTF Timeframe inside IndicatorSettingsModal and saves to store', () => {
      useAppStore.getState().addIndicator('ema');
      const ind = useAppStore.getState().indicators[0];
      expect(ind).toBeTruthy();
      useAppStore.getState().openIndicatorSettingsModal(ind.id);

      render(<IndicatorSettingsModal />);
      const mtfSelect = screen.getByTestId('indicator-mtf-timeframe-select') as HTMLSelectElement;
      expect(mtfSelect.value).toBe('chart');

      fireEvent.change(mtfSelect, { target: { value: '1D' } });
      fireEvent.click(screen.getByTestId('indicator-settings-apply-btn'));

      const updated = useAppStore.getState().indicators.find((i) => i.id === ind.id);
      expect(updated?.mtfTimeframe).toBe('1D');

      // Reopen and click Reset Defaults -> resets MTF back to 'chart'
      act(() => {
        useAppStore.getState().openIndicatorSettingsModal(ind.id);
      });
      fireEvent.click(screen.getByTestId('indicator-reset-defaults-btn'));
      expect(useAppStore.getState().indicators.find((i) => i.id === ind.id)?.mtfTimeframe).toBe('chart');
    });
  });

  describe('2. On-Chart R:R Position Sizer & 1-Click Trade Execution', () => {
    it('computes exact Risk % quantity, R:R ratio, and MARKET/LIMIT/STOP order types', () => {
      // Market entry (within 0.15% of live price $50,020)
      const longMkt = computePositionSizing({
        side: 'BUY',
        entryPrice: 50_000,
        stopPrice: 49_000,
        targetPrice: 52_500,
        accountEquity: 100_000,
        riskFraction: 0.01,
        currentMarketPrice: 50_020,
      });
      expect(longMkt.valid).toBe(true);
      expect(longMkt.recommendedQty).toBe(1);
      expect(longMkt.riskAmount).toBe(1_000);
      expect(longMkt.riskRewardRatio).toBeCloseTo(2.5, 4);
      expect(longMkt.orderType).toBe('MARKET');

      // Pullback Buy below current market -> LIMIT
      const longLimit = computePositionSizing({
        side: 'BUY',
        entryPrice: 48_000,
        stopPrice: 47_500,
        targetPrice: 49_500,
        accountEquity: 100_000,
        riskFraction: 0.01,
        currentMarketPrice: 50_000,
      });
      expect(longLimit.orderType).toBe('LIMIT');
      expect(longLimit.recommendedQty).toBe(2);
      expect(longLimit.riskRewardRatio).toBeCloseTo(3.0, 4);

      // Breakout Buy above current market -> STOP
      const longStop = computePositionSizing({
        side: 'BUY',
        entryPrice: 51_000,
        stopPrice: 50_500,
        targetPrice: 52_000,
        accountEquity: 100_000,
        riskFraction: 0.01,
        currentMarketPrice: 50_000,
      });
      expect(longStop.orderType).toBe('STOP');

      // Invalid geometry (stop above entry on BUY) -> valid=false
      const invalid = computePositionSizing({
        side: 'BUY',
        entryPrice: 50_000,
        stopPrice: 51_000,
        targetPrice: 52_000,
        accountEquity: 100_000,
        riskFraction: 0.01,
      });
      expect(invalid.valid).toBe(false);
    });

    it('updates Risk % and places a 1-Click Paper Order with SL & TP directly from DrawingQuickToolbar', () => {
      let drawing: ChartDrawingObject = {
        id: 'pos-long-1',
        tool: 'longPosition',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        points: [
          { timeSec: 1_780_000_000, price: 50_000 }, // Entry
          { timeSec: 1_780_003_600, price: 52_500 }, // Target
          { timeSec: 1_780_003_600, price: 49_000 }, // Stop
        ],
        color: '#089981',
        accountSize: 100_000,
        riskValue: 0.01,
        createdAtMs: Date.now(),
      };

      const onUpdate = (patch: Partial<ChartDrawingObject>) => {
        drawing = { ...drawing, ...patch };
      };

      const { rerender } = render(
        <DrawingQuickToolbar
          drawing={drawing}
          globalLocked={false}
          onUpdate={onUpdate}
          onOpenSettings={() => {}}
          onDelete={() => {}}
          onClose={() => {}}
        />,
      );

      expect(screen.getByTestId('drawing-quick-sizing-summary')).toHaveTextContent('1:2.5');
      expect(screen.getByTestId('drawing-quick-place-order')).toHaveTextContent('Buy 1');

      // Change Risk % from 1% -> 2% -> Qty doubles to 2!
      fireEvent.change(screen.getByTestId('drawing-quick-risk-select'), { target: { value: '2' } });
      expect(drawing.riskValue).toBeCloseTo(0.02, 4);

      rerender(
        <DrawingQuickToolbar
          drawing={drawing}
          globalLocked={false}
          onUpdate={onUpdate}
          onOpenSettings={() => {}}
          onDelete={() => {}}
          onClose={() => {}}
        />,
      );
      expect(screen.getByTestId('drawing-quick-place-order')).toHaveTextContent('Buy 2');

      // Click 1-Click Place Order -> creates Paper position with qty=2, SL=49000, TP=52500!
      fireEvent.click(screen.getByTestId('drawing-quick-place-order'));

      const state = useAppStore.getState();
      expect(state.paperPositions).toHaveLength(1);
      expect(state.paperPositions[0].side).toBe('BUY');
      expect(state.paperPositions[0].qty).toBe(2);
      expect(state.paperPositions[0].stopLoss).toBe(49_000);
      expect(state.paperPositions[0].takeProfit).toBe(52_500);
      expect(screen.getByTestId('drawing-quick-order-feedback')).toHaveTextContent('BUY 2');
    });
  });
});
