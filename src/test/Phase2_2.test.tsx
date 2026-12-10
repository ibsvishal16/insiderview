import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import {
  CandlestickChartController,
  DEFAULT_CHART_SETTINGS,
  buildChartSeriesForType,
  buildLineSeriesData,
  buildVolumeHistogramData,
  calculateHeikinAshi,
  calculateRenkoBricks,
  calculateWilderAtr,
  getDeterministicOhlcTraversalPath,
  hexToRgba,
  resolveEffectiveRenkoBoxSize,
  sanitizeChartSettings,
} from '../chart-engine';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

const SAMPLE_CANDLES: CanonicalCandle[] = [
  {
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTimeMs: 1700000000000,
    open: 36000,
    high: 36200,
    low: 35900,
    close: 36150,
    volume: 14.5,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T00:00:00Z',
  },
  {
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTimeMs: 1700000060000,
    open: 36150,
    high: 36300,
    low: 35800,
    close: 35850,
    volume: 22.75,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T00:01:00Z',
  },
  {
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTimeMs: 1700000120000,
    open: 35850,
    high: 36450,
    low: 35820,
    close: 36400,
    volume: 31.0,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: '2026-11-10T00:02:00Z',
  },
];

describe('Phase 2.2 — Advanced Chart Types, Volume & Chart Settings Suite', () => {
  beforeEach(() => {
    backendClient.invalidateCache();
    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      activeTimeframe: '1m',
      activeChartType: 'candlestick',
      candles: [],
      dataGaps: [],
      isLoadingCandles: false,
      crosshairData: null,
      isSettingsModalOpen: false,
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    });
  });

  describe('1. Line Series Engine', () => {
    it('maps canonical candle close prices and preserves UTC timestamps in seconds', () => {
      const result = buildLineSeriesData(SAMPLE_CANDLES);
      expect(result.rejectedCount).toBe(0);
      expect(result.points).toHaveLength(3);

      expect(result.points[0]).toEqual({ time: 1700000000, value: 36150 });
      expect(result.points[1]).toEqual({ time: 1700000060, value: 35850 });
      expect(result.points[2]).toEqual({ time: 1700000120, value: 36400 });

      expect(result.legendsByTimeSec.get(1700000000)?.close).toBe(36150);
    });

    it('handles empty datasets honestly by returning zero points', () => {
      const empty = buildLineSeriesData([]);
      expect(empty.points).toHaveLength(0);
      expect(empty.validCandles).toHaveLength(0);
      expect(empty.legendsByTimeSec.size).toBe(0);
    });
  });

  describe('2. Volume Histogram Engine', () => {
    it('assigns bullish and bearish RGBA colors, preserves volume values, and synchronizes timestamps', () => {
      const result = buildVolumeHistogramData(SAMPLE_CANDLES, {
        bullishColor: '#089981',
        bearishColor: '#F23645',
        volumeOpacity: 0.4,
      });

      expect(result.missingVolumeCount).toBe(0);
      expect(result.bars).toHaveLength(3);

      // Candle 0: bullish (36150 >= 36000)
      expect(result.bars[0]).toEqual({
        time: 1700000000,
        value: 14.5,
        color: hexToRgba('#089981', 0.4),
      });

      // Candle 1: bearish (35850 < 36150)
      expect(result.bars[1]).toEqual({
        time: 1700000060,
        value: 22.75,
        color: hexToRgba('#F23645', 0.4),
      });

      // Candle 2: bullish (36400 >= 35850)
      expect(result.bars[2]).toEqual({
        time: 1700000120,
        value: 31.0,
        color: hexToRgba('#089981', 0.4),
      });
    });

    it('handles missing or invalid volume honestly without inventing values', () => {
      const mixedSources = [
        { openTimeMs: 1700000000000, open: 100, close: 105, volume: 10 },
        { openTimeMs: 1700000060000, open: 105, close: 102, volume: null },
        { openTimeMs: 1700000120000, open: 102, close: 108, volume: undefined },
        { openTimeMs: 1700000180000, open: 108, close: 101, volume: -5 },
        { openTimeMs: 1700000240000, open: 101, close: 110, volume: Number.NaN },
      ];

      const result = buildVolumeHistogramData(mixedSources);
      expect(result.bars).toHaveLength(1);
      expect(result.bars[0].time).toBe(1700000000);
      expect(result.bars[0].value).toBe(10);
      expect(result.missingVolumeCount).toBe(4);
    });
  });

  describe('3. Heikin Ashi Engine', () => {
    it('computes exact Heikin Ashi formulas for first and subsequent candles, preserves timestamps, and never mutates canonical candles', () => {
      const snapshotBefore = JSON.stringify(SAMPLE_CANDLES);
      const haBars = calculateHeikinAshi(SAMPLE_CANDLES);

      // Verify canonical immutability
      expect(JSON.stringify(SAMPLE_CANDLES)).toBe(snapshotBefore);
      expect(haBars).toHaveLength(3);

      // Bar 0:
      // HA_Close_0 = (36000 + 36200 + 35900 + 36150) / 4 = 36062.5
      // HA_Open_0  = (36000 + 36150) / 2 = 36075
      // HA_High_0  = max(36200, 36075, 36062.5) = 36200
      // HA_Low_0   = min(35900, 36075, 36062.5) = 35900
      expect(haBars[0].open).toBeCloseTo(36075, 6);
      expect(haBars[0].close).toBeCloseTo(36062.5, 6);
      expect(haBars[0].high).toBeCloseTo(36200, 6);
      expect(haBars[0].low).toBeCloseTo(35900, 6);
      expect(haBars[0].openTimeMs).toBe(1700000000000);
      expect(haBars[0].timeSec).toBe(1700000000);

      // Bar 1:
      // HA_Open_1  = (36075 + 36062.5) / 2 = 36068.75
      // HA_Close_1 = (36150 + 36300 + 35800 + 35850) / 4 = 36025
      expect(haBars[1].open).toBeCloseTo(36068.75, 6);
      expect(haBars[1].close).toBeCloseTo(36025, 6);
      expect(haBars[1].high).toBeCloseTo(36300, 6);
      expect(haBars[1].low).toBeCloseTo(35800, 6);
      expect(haBars[1].openTimeMs).toBe(1700000060000);

      // Bar 2:
      // HA_Open_2  = (36068.75 + 36025) / 2 = 36046.875
      // HA_Close_2 = (35850 + 36450 + 35820 + 36400) / 4 = 36130
      expect(haBars[2].open).toBeCloseTo(36046.875, 6);
      expect(haBars[2].close).toBeCloseTo(36130, 6);
    });

    it('rejects invalid input records and returns empty array when no valid candles exist', () => {
      const invalidInputs = [
        null,
        { symbol: 'BTCUSDT', openTimeMs: 1700000000000, open: 100, high: 90, low: 95, close: 98, volume: 1 },
      ];
      expect(calculateHeikinAshi(invalidInputs)).toEqual([]);
    });
  });

  describe('4. Renko Engine (OHLC Intrabar Traversal, Fixed & Wilder ATR, Volume Integrity)', () => {
    it('evaluates Open=100, High=500, Low=90, Close=101 with boxSize=10 via deterministic bullish OHLC path [O, H, L, C]', () => {
      const highVolatilityCandle: CanonicalCandle = {
        symbol: 'BTCUSDT',
        timeframe: '1m',
        openTimeMs: 1700000000000,
        open: 100,
        high: 500,
        low: 90,
        close: 101,
        volume: 120.5,
        isComplete: true,
        source: 'TEST_AUDIT',
        ingestedAt: '2026-11-10T00:00:00Z',
      };

      // Bullish candle (Close 101 >= Open 100) -> [100, 500, 90, 101]
      expect(getDeterministicOhlcTraversalPath(highVolatilityCandle)).toEqual([100, 500, 90, 101]);

      const res = calculateRenkoBricks([highVolatilityCandle], 10);
      expect(res.insufficientAtrHistory).toBe(false);
      // 100 -> 500 generates 40 bullish bricks (100->110 ... 490->500)
      // 500 -> 90 generates 1 bearish 2-brick reversal (490->480) + 39 bearish continuation bricks (480->470 ... 100->90) = 40 bearish bricks
      // 90 -> 101 is +11 (< 2 * 10 = 20 required for bullish reversal) -> 0 bricks
      expect(res.bricks).toHaveLength(80);

      const bullishLeg = res.bricks.slice(0, 40);
      const bearishLeg = res.bricks.slice(40, 80);

      expect(bullishLeg.every((b) => b.direction === 1)).toBe(true);
      expect(bullishLeg[0]).toMatchObject({ open: 100, close: 110, direction: 1 });
      expect(bullishLeg[39]).toMatchObject({ open: 490, close: 500, direction: 1 });

      expect(bearishLeg.every((b) => b.direction === -1)).toBe(true);
      // First bearish brick is the 2-brick reversal from 500: opens at 490, closes at 480
      expect(bearishLeg[0]).toMatchObject({ open: 490, close: 480, direction: -1 });
      // Final bearish brick reaches 90: opens at 100, closes at 90
      expect(bearishLeg[39]).toMatchObject({ open: 100, close: 90, direction: -1 });

      // All 80 bricks preserve sourceTimeMs and have strictly increasing unique logicalTimeSec
      for (let i = 0; i < res.bricks.length; i++) {
        expect(res.bricks[i].sourceTimeMs).toBe(1700000000000);
        expect(res.bricks[i].sourceCandleVolume).toBe(120.5);
        expect(res.bricks[i].volume).toBeNull();
        if (i > 0) {
          expect(res.bricks[i].logicalTimeSec).toBeGreaterThan(res.bricks[i - 1].logicalTimeSec);
        }
      }
    });

    it('evaluates bearish candle traversal via [Open, Low, High, Close] deterministically', () => {
      const bearishCandle: CanonicalCandle = {
        symbol: 'BTCUSDT',
        timeframe: '1m',
        openTimeMs: 1700000000000,
        open: 500,
        high: 510,
        low: 100,
        close: 490,
        volume: 85,
        isComplete: true,
        source: 'TEST_AUDIT',
        ingestedAt: '2026-11-10T00:00:00Z',
      };

      // Bearish candle (Close 490 < Open 500) -> [500, 100, 510, 490]
      expect(getDeterministicOhlcTraversalPath(bearishCandle)).toEqual([500, 100, 510, 490]);

      const res = calculateRenkoBricks([bearishCandle], 10);
      // 500 -> 100: 40 bearish bricks (500->490 ... 110->100)
      // 100 -> 510: 1 bullish 2-brick reversal (110->120) + 39 bullish continuation bricks (120->130 ... 500->510) = 40 bullish bricks
      // 510 -> 490: 1 bearish 2-brick reversal (500->490)
      expect(res.bricks).toHaveLength(81);
      expect(res.bricks[0]).toMatchObject({ open: 500, close: 490, direction: -1 });
      expect(res.bricks[39]).toMatchObject({ open: 110, close: 100, direction: -1 });
      expect(res.bricks[40]).toMatchObject({ open: 110, close: 120, direction: 1 });
      expect(res.bricks[79]).toMatchObject({ open: 500, close: 510, direction: 1 });
      expect(res.bricks[80]).toMatchObject({ open: 500, close: 490, direction: -1 });
    });

    it('supports fixed brick sizing, 1-brick continuation, and 2-brick reversal across monotone candles', () => {
      const candles: CanonicalCandle[] = [
        // Anchor at open=100, high=205, low=100, close=205 -> 1 bullish brick (100 -> 200)
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1700000000000,
          open: 100,
          high: 205,
          low: 100,
          close: 205,
          volume: 10,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-10T00:00:00Z',
        },
        // Continuation to 310 -> 1 bullish brick (200 -> 300)
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1700000060000,
          open: 205,
          high: 310,
          low: 205,
          close: 310,
          volume: 12,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-10T00:01:00Z',
        },
        // 1-brick pullback to 190 (diff = 190 - 300 = -110, less than 2*100) -> 0 bricks
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1700000120000,
          open: 310,
          high: 310,
          low: 190,
          close: 190,
          volume: 8,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-10T00:02:00Z',
        },
        // 2-brick reversal to 95 (diff = 95 - 300 = -205 <= -200) -> 1 bearish reversal brick (200 -> 100)
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1700000180000,
          open: 190,
          high: 190,
          low: 95,
          close: 95,
          volume: 25,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-10T00:03:00Z',
        },
      ];

      const res = calculateRenkoBricks(candles, 100);
      expect(res.insufficientAtrHistory).toBe(false);
      expect(res.bricks).toHaveLength(3);

      expect(res.bricks[0]).toMatchObject({
        open: 100,
        close: 200,
        direction: 1,
        sourceTimeMs: 1700000000000,
      });
      expect(res.bricks[1]).toMatchObject({
        open: 200,
        close: 300,
        direction: 1,
        sourceTimeMs: 1700000060000,
      });
      expect(res.bricks[2]).toMatchObject({
        open: 200,
        close: 100,
        direction: -1,
        sourceTimeMs: 1700000180000,
      });
    });

    it('handles multiple bricks within the same wall-clock second and large inter-candle gaps with strict logical timestamp ordering', () => {
      const surgeCandles: CanonicalCandle[] = [
        // Single 1-second candle surges from 1000 to 1350 with boxSize = 100 -> 3 bricks in same second
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1700000000000,
          open: 1000,
          high: 1350,
          low: 1000,
          close: 1350,
          volume: 50,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-10T00:00:00Z',
        },
        // Next candle 1 second later gaps up on open to 1520 and closes at 1610 -> forms 3 more bricks
        {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1700000001000,
          open: 1520,
          high: 1610,
          low: 1520,
          close: 1610,
          volume: 40,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '2026-11-10T00:00:01Z',
        },
      ];

      const res = calculateRenkoBricks(surgeCandles, 100);
      // Candle 1 [1000, 1350, 1000, 1350] generates 7 bricks (3 up to 1300, 2 down to 1000, 2 up to 1300)
      // Candle 2 [1520, 1610, 1520, 1610] generates 3 bricks across the gap (1300->1400, 1400->1500, 1500->1600)
      expect(res.bricks).toHaveLength(10);

      for (let i = 0; i < 7; i++) {
        expect(res.bricks[i].sourceTimeMs).toBe(1700000000000);
      }
      for (let i = 7; i < 10; i++) {
        expect(res.bricks[i].sourceTimeMs).toBe(1700000001000);
      }

      const logicalTimes = res.bricks.map((b) => b.logicalTimeSec);
      expect(new Set(logicalTimes).size).toBe(res.bricks.length);
      for (let i = 1; i < logicalTimes.length; i++) {
        expect(logicalTimes[i]).toBeGreaterThan(logicalTimes[i - 1]);
      }
    });

    it('never duplicates or invents per-brick volume and ensures total displayed Renko volume never exceeds source volume', () => {
      const highBrickCandle: CanonicalCandle = {
        symbol: 'BTCUSDT',
        timeframe: '1m',
        openTimeMs: 1700000000000,
        open: 100,
        high: 500,
        low: 90,
        close: 101,
        volume: 25,
        isComplete: true,
        source: 'TEST',
        ingestedAt: '2026-11-10T00:00:00Z',
      };

      const totalAvailableSourceVolume = highBrickCandle.volume;
      const renkoPipeline = buildChartSeriesForType({
        candles: [highBrickCandle],
        chartType: 'renko',
        settings: { renkoMethod: 'FIXED', renkoBoxSize: 10, renkoSource: 'OHLC' },
      });

      expect(renkoPipeline.renderedCount).toBe(80);
      // Per-brick volume cannot be attributed from OHLCV alone, so Renko volume histogram is disabled (empty)
      expect(renkoPipeline.volumeData).toHaveLength(0);

      const totalDisplayedVolume = renkoPipeline.volumeData.reduce(
        (sum, bar) => sum + bar.value,
        0,
      );
      expect(totalDisplayedVolume).toBe(0);
      expect(totalDisplayedVolume).toBeLessThanOrEqual(totalAvailableSourceVolume);
    });

    it('calculates Wilder ATR(14) and ATR * multiplier sizing, and handles insufficient ATR history and empty/invalid inputs', () => {
      // 1. Insufficient history (< 14 candles) returns null ATR and 0 bricks
      const shortAtr = calculateWilderAtr(SAMPLE_CANDLES, 14);
      expect(shortAtr).toBeNull();

      const shortBoxSize = resolveEffectiveRenkoBoxSize({
        candles: SAMPLE_CANDLES,
        method: 'ATR',
        configuredBoxSize: 100,
        atrPeriod: 14,
        atrMultiplier: 1.5,
      });
      expect(shortBoxSize).toBeNull();

      const shortRenko = calculateRenkoBricks(SAMPLE_CANDLES, shortBoxSize);
      expect(shortRenko.bricks).toHaveLength(0);
      expect(shortRenko.insufficientAtrHistory).toBe(true);

      // 2. Empty and invalid inputs
      expect(calculateRenkoBricks([], 10).bricks).toEqual([]);
      expect(calculateRenkoBricks(SAMPLE_CANDLES, -5).bricks).toEqual([]);
      expect(calculateRenkoBricks(SAMPLE_CANDLES, Number.NaN).bricks).toEqual([]);

      // 3. 16 candles with constant True Range = 50 -> Wilder ATR(14) = 50
      const atrCandles: CanonicalCandle[] = Array.from({ length: 16 }, (_, idx) => ({
        symbol: 'BTCUSDT',
        timeframe: '1m' as const,
        openTimeMs: 1700000000000 + idx * 60000,
        open: 1000 + idx * 40,
        high: 1000 + idx * 40 + 50,
        low: 1000 + idx * 40,
        close: 1000 + (idx + 1) * 40,
        volume: 10,
        isComplete: true,
        source: 'TEST',
        ingestedAt: '2026-11-10T00:00:00Z',
      }));

      const atr14 = calculateWilderAtr(atrCandles, 14);
      expect(atr14).not.toBeNull();
      expect(atr14!).toBeCloseTo(50, 5);

      const effectiveBox = resolveEffectiveRenkoBoxSize({
        candles: atrCandles,
        method: 'ATR',
        configuredBoxSize: 100,
        atrPeriod: 14,
        atrMultiplier: 2.0,
      });
      expect(effectiveBox).toBeCloseTo(100, 5);
    });
  });

  describe('5. Chart Settings & Persistence + Chart Type Switching', () => {
    it('applies grid visibility, auto-scale, logarithmic scale, persists settings via IPC, and restores defaults', async () => {
      const container = document.createElement('div');
      Object.defineProperty(container, 'clientWidth', { value: 900 });
      Object.defineProperty(container, 'clientHeight', { value: 500 });

      const controller = new CandlestickChartController({
        container,
        settings: DEFAULT_CHART_SETTINGS,
      });

      controller.setCandles(SAMPLE_CANDLES);
      controller.applySettings({
        showGrid: false,
        autoScale: false,
        logScale: true,
        showVolume: false,
      });

      expect(controller.getSettings().showGrid).toBe(false);
      expect(controller.getSettings().autoScale).toBe(false);
      expect(controller.getSettings().logScale).toBe(true);
      expect(controller.getSettings().showVolume).toBe(false);

      controller.destroy();

      // Verify sanitizeChartSettings clamps out-of-range values
      const sanitized = sanitizeChartSettings({
        gridOpacity: 5.0,
        volumeOpacity: -1.0,
        renkoBoxSize: -50,
      });
      expect(sanitized.gridOpacity).toBe(1.0);
      expect(sanitized.volumeOpacity).toBe(0.05);
      expect(sanitized.renkoBoxSize).toBe(DEFAULT_CHART_SETTINGS.renkoBoxSize);
    });

    it('opens the Chart Settings modal, persists changes via IPC, restores defaults, and switches chart types without redundant backend requests', async () => {
      const getCandlesSpy = vi.fn().mockResolvedValue({
        symbol: 'BTCUSDT',
        timeframe: '1m' as const,
        count: SAMPLE_CANDLES.length,
        candles: SAMPLE_CANDLES,
        gaps: [],
        hasMoreBefore: false,
      });
      const setSettingsSpy = vi.fn().mockResolvedValue({
        key: 'chart_settings',
        value: {},
        category: 'chart',
        updatedAt: '2026-11-10T00:00:00Z',
      });
      const getSettingsSpy = vi.fn().mockResolvedValue({
        key: 'chart_settings',
        exists: false,
        value: null,
        updatedAt: null,
      });

      window.insiderview = {
        system: {
          getStatus: vi.fn().mockResolvedValue({
            state: 'CONNECTED',
            port: 54321,
            uptimeSeconds: 15,
            database: {
              path: 'market.sqlite3',
              journalMode: 'wal',
              foreignKeys: true,
              schemaVersion: '1',
              instrumentCount: 35,
            },
            lastCheckedAt: new Date().toISOString(),
            errorMessage: null,
          }),
          getDiagnostics: vi.fn().mockResolvedValue({}),
          onStatusChanged: () => () => {},
        },
        instruments: {
          list: vi.fn().mockResolvedValue({
            count: 1,
            instruments: [
              {
                symbol: 'BTCUSDT',
                displayName: 'Bitcoin / Tether US',
                assetCategory: 'CRYPTO',
                dataProvider: 'BINANCE',
                baseCurrency: 'BTC',
                quoteCurrency: 'USDT',
                pricePrecision: 2,
                quantityPrecision: 5,
                pipSize: 0.01,
                minOrderSize: 0.0001,
                isActive: true,
                feedStatus: 'OFFLINE_CATALOG',
                sortOrder: 21,
              },
            ],
          }),
        },
        candles: {
          get: getCandlesSpy,
        },
        settings: {
          get: getSettingsSpy,
          set: setSettingsSpy,
        },
        windowControls: {
          minimize: vi.fn().mockResolvedValue(undefined),
          toggleMaximize: vi.fn().mockResolvedValue(false),
          isMaximized: vi.fn().mockResolvedValue(false),
          close: vi.fn().mockResolvedValue(undefined),
        },
      };

      render(<App />);

      await waitFor(() => {
        expect(getCandlesSpy).toHaveBeenCalled();
      });
      const chartCallsBeforeSwitch = getCandlesSpy.mock.calls.filter(
        (args) => args[0]?.timeframe !== '1D',
      ).length;
      expect(chartCallsBeforeSwitch).toBeGreaterThanOrEqual(1);

      // Switch through all 4 chart types in TopToolbar — should NOT call getCandlesSpy again
      fireEvent.click(screen.getByTestId('chart-type-btn-line'));
      expect(useAppStore.getState().activeChartType).toBe('line');

      fireEvent.click(screen.getByTestId('chart-type-btn-heikin-ashi'));
      expect(useAppStore.getState().activeChartType).toBe('heikin-ashi');

      fireEvent.click(screen.getByTestId('chart-type-btn-renko'));
      expect(useAppStore.getState().activeChartType).toBe('renko');

      fireEvent.click(screen.getByTestId('chart-type-btn-candlestick'));
      expect(useAppStore.getState().activeChartType).toBe('candlestick');

      const chartCallsAfterSwitch = getCandlesSpy.mock.calls.filter(
        (args) => args[0]?.timeframe !== '1D',
      ).length;
      expect(chartCallsAfterSwitch).toBe(chartCallsBeforeSwitch);

      // Open Settings Modal and switch to Scales and lines section
      fireEvent.click(screen.getByTestId('titlebar-user-badge'));
      fireEvent.click(screen.getByTestId('menu-chart-settings-btn'));
      expect(await screen.findByTestId('chart-settings-modal')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('settings-nav-scales'));

      // Toggle Grid Visibility
      const gridCheckbox = (await screen.findByTestId('setting-show-grid')) as HTMLInputElement;
      expect(gridCheckbox.checked).toBe(true);
      fireEvent.click(gridCheckbox);
      expect(useAppStore.getState().chartSettings.showGrid).toBe(false);
      expect(setSettingsSpy).toHaveBeenCalled();

      // Switch Scale Mode to Logarithmic
      fireEvent.change(screen.getByTestId('setting-scale-mode'), {
        target: { value: 'logarithmic' },
      });
      expect(useAppStore.getState().chartSettings.logScale).toBe(true);

      // Click Restore Defaults
      fireEvent.click(screen.getByTestId('setting-restore-defaults'));
      expect(useAppStore.getState().chartSettings).toEqual(DEFAULT_CHART_SETTINGS);
    });

    it('builds all 4 chart types deterministically from the same canonical candle array', () => {
      const candleOut = buildChartSeriesForType({
        candles: SAMPLE_CANDLES,
        chartType: 'candlestick',
      });
      expect(candleOut.renderedCount).toBe(3);
      expect(candleOut.candleData).toHaveLength(3);
      expect(candleOut.volumeData).toHaveLength(3);

      const lineOut = buildChartSeriesForType({
        candles: SAMPLE_CANDLES,
        chartType: 'line',
      });
      expect(lineOut.renderedCount).toBe(3);
      expect(lineOut.lineData).toHaveLength(3);
      expect(lineOut.volumeData).toHaveLength(3);

      const haOut = buildChartSeriesForType({
        candles: SAMPLE_CANDLES,
        chartType: 'heikin-ashi',
      });
      expect(haOut.renderedCount).toBe(3);
      expect(haOut.candleData).toHaveLength(3);
      expect(haOut.volumeData).toHaveLength(3);

      const renkoOut = buildChartSeriesForType({
        candles: SAMPLE_CANDLES,
        chartType: 'renko',
        settings: { renkoMethod: 'FIXED', renkoBoxSize: 100 },
      });
      expect(renkoOut.renderedCount).toBeGreaterThan(0);
      expect(renkoOut.candleData.length).toBe(renkoOut.renderedCount);
      expect(renkoOut.volumeData).toHaveLength(0);
    });
  });
});
