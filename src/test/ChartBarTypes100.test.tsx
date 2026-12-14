import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  buildTradeRenkoBricks,
  calculateRenkoBricks,
} from '../chart-engine/renko';
import {
  buildSecondsCandlesFromTrades,
  buildTradeRangeBars,
  buildTradeReversalBars,
  computeNonTimeBarProgress,
  filterCandlesBySessionMode,
  isTimestampInRthSession,
} from '../chart-engine/orderflow-bars';
import { buildChartSeriesForType } from '../chart-engine/chart-type-switcher';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import { TopToolbar } from '../components/layout/TopToolbar';
import { ChartSettingsModal } from '../components/chart/ChartSettingsModal';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, TimeSalesTradeRecord } from '../types/market';

function makeCandle(
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 100,
  provider = 'BINANCE',
): CanonicalCandle {
  return {
    symbol: 'BTCUSDT',
    provider,
    timeframe: '1m',
    openTimeMs,
    open,
    high,
    low,
    close,
    volume,
    isComplete: true,
    source: 'test',
    ingestedAt: '2026-01-01T00:00:00Z',
  };
}

function makeTrade(
  idx: number,
  timestampMs: number,
  price: number,
  quantity: number,
  aggressorSide: 'BUY' | 'SELL' = 'BUY',
): TimeSalesTradeRecord {
  return {
    tradeId: `t-${idx}`,
    hasExplicitTradeId: true,
    instrumentId: 'BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'BINANCE',
    productType: 'SPOT',
    price,
    quantity,
    timestampMs,
    receiveTimestampMs: timestampMs,
    aggressorSide,
    isOutOfOrder: false,
    isDelayed: false,
    source: 'test',
  };
}

describe('Chart & Bar Types 100% Parity Upgrades', () => {
  beforeEach(() => {
    useAppStore.setState({
      activeChartType: 'candlestick',
      activeTimeframe: '15m',
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
      isSettingsModalOpen: false,
    });
  });

  describe('1. Classic, Mean/Median, and Hybrid/UniRenko (preserving Classic Renko)', () => {
    const baseMs = 1_700_000_000_000;
    const trendCandles: CanonicalCandle[] = [
      makeCandle(baseMs + 0 * 60_000, 100, 112, 99, 110, 100),
      makeCandle(baseMs + 1 * 60_000, 110, 125, 108, 122, 120),
      makeCandle(baseMs + 2 * 60_000, 122, 134, 120, 132, 140),
      makeCandle(baseMs + 3 * 60_000, 132, 133, 108, 110, 180),
      makeCandle(baseMs + 4 * 60_000, 110, 112, 95, 96, 150),
    ];

    it('preserves Classic Renko as default and produces distinct Mean & UniRenko brick structures', () => {
      const classic = calculateRenkoBricks(trendCandles, 10, null, 'OHLC', {
        variant: 'classic',
        wicks: true,
      });
      const mean = calculateRenkoBricks(trendCandles, 10, null, 'OHLC', {
        variant: 'mean',
        wicks: true,
      });
      const unirenko = calculateRenkoBricks(trendCandles, 10, null, 'OHLC', {
        variant: 'unirenko',
        wicks: true,
        unirenkoTrendStep: 0.5,
        unirenkoReversalStep: 2.0,
        unirenkoOpenOffsetPct: 50,
      });

      expect(classic.bricks.length).toBeGreaterThanOrEqual(4);
      // Classic continuation brick opens at previous brick close
      expect(classic.bricks[1].open).toBe(classic.bricks[0].close);

      // Mean/Median Renko brick opens at 50% midpoint of prior brick body
      expect(mean.bricks.length).toBeGreaterThan(classic.bricks.length);
      const expectedMeanOpen = (mean.bricks[0].open + mean.bricks[0].close) / 2;
      expect(mean.bricks[1].open).toBeCloseTo(expectedMeanOpen, 6);

      // UniRenko with 0.5x trend step & 2.0x reversal step produces more trend bricks than Classic
      // while filtering whipsaw reversals more strictly than Mean (1.5x reversal), opening at 50% midpoint
      expect(unirenko.bricks.length).toBeGreaterThan(classic.bricks.length);
      expect(unirenko.bricks.length).toBeLessThanOrEqual(mean.bricks.length);
      const expectedUniOpen = (unirenko.bricks[0].open + unirenko.bricks[0].close) / 2;
      expect(unirenko.bricks[1].open).toBeCloseTo(expectedUniOpen, 6);

      // Default tickExactNonTimeBars must be false (opt-in) so Renko never blocks on 50k SQLite trade fetches
      expect(DEFAULT_CHART_SETTINGS.tickExactNonTimeBars).toBe(false);

      // Performance guard: 5,000 candles through Classic, Mean, and UniRenko must each stay ultra-fast
      const largeCandles: CanonicalCandle[] = [];
      let p = 50_000;
      for (let i = 0; i < 5_000; i += 1) {
        const delta = Math.sin(i * 0.13) * 80;
        const nextP = Math.max(1000, p + delta);
        largeCandles.push(
          makeCandle(baseMs + i * 60_000, p, Math.max(p, nextP) + 25, Math.min(p, nextP) - 25, nextP, 100),
        );
        p = nextP;
      }
      const tStart = performance.now();
      const cOut = calculateRenkoBricks(largeCandles, 100, null, 'OHLC', { alreadyValidated: true, variant: 'classic', wicks: true });
      const mOut = calculateRenkoBricks(largeCandles, 100, null, 'OHLC', { alreadyValidated: true, variant: 'mean', wicks: true });
      const uOut = calculateRenkoBricks(largeCandles, 100, null, 'OHLC', { alreadyValidated: true, variant: 'unirenko', wicks: true });
      const elapsedMs = performance.now() - tStart;
      expect(cOut.bricks.length).toBeGreaterThan(50);
      expect(mOut.bricks.length).toBeGreaterThan(50);
      expect(uOut.bricks.length).toBeGreaterThan(50);
      expect(elapsedMs).toBeLessThan(250);
    });
  });

  describe('2. True Seconds Timeframes (1s, 5s, 10s, 15s, 30s) Builder', () => {
    it('aggregates executed prints into epoch-aligned 5s canonical candles with exact buy/sell splits', () => {
      const t0 = 1_700_000_000_000; // divisible by 5000ms
      const trades: TimeSalesTradeRecord[] = [
        makeTrade(1, t0 + 100, 100, 2, 'BUY'),
        makeTrade(2, t0 + 1200, 103, 3, 'BUY'),
        makeTrade(3, t0 + 4800, 101, 1, 'SELL'),
        // Next 5s bucket
        makeTrade(4, t0 + 5200, 102, 4, 'SELL'),
        makeTrade(5, t0 + 8900, 99, 2, 'SELL'),
      ];
      const secCandles = buildSecondsCandlesFromTrades(trades, 5, {
        symbol: 'BTCUSDT',
        timeframe: '5s',
      });
      expect(secCandles).toHaveLength(2);
      expect(secCandles[0].openTimeMs).toBe(t0);
      expect(secCandles[0].open).toBe(100);
      expect(secCandles[0].high).toBe(103);
      expect(secCandles[0].low).toBe(100);
      expect(secCandles[0].close).toBe(101);
      expect(secCandles[0].buyVolume).toBe(5);
      expect(secCandles[0].sellVolume).toBe(1);
      expect(secCandles[0].tradeCount).toBe(3);
      expect(secCandles[0].isComplete).toBe(true);

      expect(secCandles[1].openTimeMs).toBe(t0 + 5000);
      expect(secCandles[1].close).toBe(99);
      expect(secCandles[1].sellVolume).toBe(6);
      expect(secCandles[1].isComplete).toBe(false);
    });
  });

  describe('3. Tick-Exact Range, Reversal & Renko Trade Builders', () => {
    it('builds Tick-Exact Range, Reversal, and Renko bars with exact executed volume & delta', () => {
      const t0 = 1_700_000_000_000;
      const prices = [100, 103, 106, 110, 114, 118, 121, 115, 109, 104, 100];
      const trades = prices.map((p, i) =>
        makeTrade(i, t0 + i * 1000, p, 10, i < 7 ? 'BUY' : 'SELL'),
      );

      const rangeRes = buildTradeRangeBars(trades, 10, 0.5, false, 'grid');
      expect(rangeRes.bars.length).toBeGreaterThanOrEqual(2);
      expect(rangeRes.bars.reduce((s, b) => s + b.volume, 0)).toBe(trades.length * 10);

      const revRes = buildTradeReversalBars(trades, 10, 5, 0.5);
      expect(revRes.bars.length).toBeGreaterThanOrEqual(2);
      expect(revRes.bars[0].high).toBeGreaterThanOrEqual(121);

      const renkoRes = buildTradeRenkoBricks(trades, 10, { variant: 'classic', wicks: true });
      expect(renkoRes.bricks.length).toBeGreaterThanOrEqual(2);
      expect(renkoRes.bricks[0].volume).toBeGreaterThan(0);
    });
  });

  describe('4. Equivolume Proportional Width, HLC Bars, Step-Line & Price Histogram', () => {
    it('assigns proportional widthScale on Volume Candles and builds HLC, Step-Line, and Price Histogram cleanly', () => {
      const baseMs = 1_700_000_000_000;
      const candles = [
        makeCandle(baseMs + 0 * 60_000, 100, 105, 98, 103, 50), // low volume
        makeCandle(baseMs + 1 * 60_000, 103, 110, 102, 109, 500), // high volume (10x)
        makeCandle(baseMs + 2 * 60_000, 109, 112, 106, 107, 150),
      ];

      const volOut = buildChartSeriesForType({
        candles,
        chartType: 'volume-candles',
        settings: { ...DEFAULT_CHART_SETTINGS, volumeCandlesProportionalWidth: true },
      });
      expect(volOut.candleData).toHaveLength(3);
      expect(volOut.candleData[1].widthScale).toBeGreaterThan(volOut.candleData[0].widthScale!);

      const hlcOut = buildChartSeriesForType({ candles, chartType: 'hlc-bars' });
      expect(hlcOut.candleData).toHaveLength(3);

      const stepOut = buildChartSeriesForType({ candles, chartType: 'step-line' });
      expect(stepOut.lineData).toHaveLength(3);

      const histOut = buildChartSeriesForType({ candles, chartType: 'price-histogram' });
      expect(histOut.lineData).toHaveLength(3);
      expect(histOut.lineData[0].color).toBeTruthy();
    });
  });

  describe('5. Non-Time Bar Progress Gauge & RTH / ETH Session Filter', () => {
    it('computes accurate live completion progress for Volume, Delta, Tick, Range, and Renko bars', () => {
      const dummyBar = {
        logicalTimeSec: 1700000000,
        sourceTimeMs: 1700000000000,
        sourceStartMs: 1700000000000,
        sourceEndMs: 1700000000000,
        open: 100,
        high: 106,
        low: 100,
        close: 106,
        volume: 340,
        buyVolume: 235,
        sellVolume: 105,
        delta: 130,
        tradeCount: 370,
        isBullish: true,
      };
      const volProg = computeNonTimeBarProgress({
        chartType: 'volume-bars',
        lastBar: dummyBar,
        threshold: 500,
      });
      expect(volProg?.pct).toBe(68);
      expect(volProg?.label).toContain('340');

      const deltaProg = computeNonTimeBarProgress({
        chartType: 'delta-bars',
        lastBar: dummyBar,
        threshold: 250,
      });
      expect(deltaProg?.pct).toBe(52);

      const tickProg = computeNonTimeBarProgress({
        chartType: 'tick-bars',
        lastBar: dummyBar,
        threshold: 500,
      });
      expect(tickProg?.pct).toBe(74);

      const rangeProg = computeNonTimeBarProgress({
        chartType: 'range-bars',
        lastBar: dummyBar,
        threshold: 10,
      });
      expect(rangeProg?.pct).toBe(60);

      const renkoProg = computeNonTimeBarProgress({
        chartType: 'renko',
        lastBar: dummyBar,
        renkoBoxSize: 10,
        renkoVariant: 'mean',
        livePrice: 108.5,
      });
      expect(renkoProg?.pct).toBe(50);
    });

    it('filters RTH vs ETH sessions accurately for India (FYERS) and Global markets', () => {
      // Monday 2026-01-05 UTC:
      // 02:00 UTC (07:30 IST -> pre-market, outside NSE RTH)
      // 05:00 UTC (10:30 IST -> inside NSE 09:15-15:30 IST RTH)
      // 12:00 UTC (17:30 IST -> post-market, outside NSE RTH)
      const preMs = Date.UTC(2026, 0, 5, 2, 0, 0);
      const rthMs = Date.UTC(2026, 0, 5, 5, 0, 0);
      const postMs = Date.UTC(2026, 0, 5, 12, 0, 0);
      const fyersCandles = [
        makeCandle(preMs, 100, 101, 99, 100, 10, 'FYERS'),
        makeCandle(rthMs, 100, 102, 100, 101, 20, 'FYERS'),
        makeCandle(postMs, 101, 102, 100, 101, 15, 'FYERS'),
      ];

      expect(filterCandlesBySessionMode(fyersCandles, 'ETH', 'FYERS')).toHaveLength(3);
      const rthOnly = filterCandlesBySessionMode(fyersCandles, 'RTH', 'FYERS');
      expect(rthOnly).toHaveLength(1);
      expect(rthOnly[0].openTimeMs).toBe(rthMs);

      // Daily/Weekly/Monthly bars (open at 00:00 UTC) must NEVER be filtered out by RTH mode
      const dailyCandles = [
        { ...makeCandle(Date.UTC(2026, 0, 5, 0, 0, 0), 100, 105, 99, 104, 500, 'FYERS'), timeframe: '1D' },
        { ...makeCandle(Date.UTC(2026, 0, 6, 0, 0, 0), 104, 108, 103, 107, 600, 'FYERS'), timeframe: '1D' },
      ];
      expect(filterCandlesBySessionMode(dailyCandles, 'RTH', 'FYERS')).toHaveLength(2);
      expect(isTimestampInRthSession(preMs, 'FYERS', '1m')).toBe(false);
      expect(isTimestampInRthSession(rthMs, 'FYERS', '1m')).toBe(true);
      expect(isTimestampInRthSession(Date.UTC(2026, 0, 5, 0, 0, 0), 'FYERS', '1D')).toBe(true);

      // Flash-spike protection in Tick-Exact Renko (never strands prevClose when >200 boxes jumped)
      const spikeTrades = [
        makeTrade(0, 1_700_000_000_000, 100, 1, 'BUY'),
        makeTrade(1, 1_700_000_001_000, 5000, 1, 'BUY'), // 490 boxes in 1 trade (>200 guard)
        makeTrade(2, 1_700_000_002_000, 5015, 1, 'BUY'), // continues cleanly after resnap
      ];
      const spikeRenko = buildTradeRenkoBricks(spikeTrades, 10, { variant: 'classic' });
      expect(spikeRenko.bricks.length).toBeGreaterThanOrEqual(200);
      expect(spikeRenko.bricks[spikeRenko.bricks.length - 1].close).toBeGreaterThanOrEqual(5010);
    });

    it('toggles ETH/RTH from TopToolbar and switches Renko Variant in ChartSettingsModal', () => {
      render(<TopToolbar />);
      const sessionBtn = screen.getByTestId('toolbar-session-filter-btn');
      expect(sessionBtn.textContent).toBe('ETH');
      fireEvent.click(sessionBtn);
      expect(useAppStore.getState().chartSettings.sessionFilterMode).toBe('RTH');
      expect(sessionBtn.textContent).toBe('RTH');

      // Switch to Renko and open ChartSettingsModal to switch between Classic -> Mean -> UniRenko
      useAppStore.setState({ activeChartType: 'renko' });
      useAppStore.getState().setSettingsModalOpen(true, 'renko');
      render(<ChartSettingsModal />);
      const variantSelect = screen.getByTestId('setting-renko-variant') as HTMLSelectElement;
      expect(variantSelect.value).toBe('classic');
      fireEvent.change(variantSelect, { target: { value: 'unirenko' } });
      expect(useAppStore.getState().chartSettings.renkoVariant).toBe('unirenko');
      expect(screen.getByTestId('setting-unirenko-trend')).toBeTruthy();
      expect(screen.getByTestId('setting-unirenko-reversal')).toBeTruthy();
      expect(screen.getByTestId('setting-unirenko-offset')).toBeTruthy();
    });
  });
});
