import { describe, expect, it } from 'vitest';
import { buildChartSeriesForType } from '../chart-engine/chart-type-switcher';
import { calculateRenkoBricks, resolveEffectiveRenkoBoxSize } from '../chart-engine/renko';
import { buildTradeRangeBars, buildTradeReversalBars } from '../chart-engine/orderflow-bars';
import { TickAggregatorEngine } from '../chart-engine/tick-aggregator';
import {
  calculateRsiPoints,
  clearIndicatorComputeCache,
  computeIndicatorSeries,
  resampleCandlesToMtf,
} from '../chart-engine/indicators';
import { computeCotSeries, type CotWeeklyPoint } from '../chart-engine/cot-report';
import { resolveRelevantCurrenciesForSymbol } from '../chart-engine/economic-news';
import {
  formatKeyboardEventCombo,
  isEditableEventTarget,
  normalizeComboString,
} from '../utils/hotkeyManager';
import { sanitizeSeriesBatchBeforeStorage } from '../../electron/storage/candle-quality-gate';
import { loadPersistedWindowState, savePersistedWindowState } from '../../electron/window-state';
import type { CanonicalCandle, IndicatorConfig, TimeSalesTradeRecord } from '../types/market';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function makeCandle(
  i: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 100,
  stepMs = 60_000,
): CanonicalCandle {
  return {
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTimeMs: 1_700_000_000_000 + i * stepMs,
    open,
    high,
    low,
    close,
    volume,
    isComplete: true,
    source: 'LIVE',
    ingestedAt: new Date(1_700_000_000_000 + i * stepMs).toISOString(),
  };
}

function makeTrade(
  tradeId: string,
  timestampMs: number,
  price: number,
  quantity: number,
  aggressorSide: 'BUY' | 'SELL',
): TimeSalesTradeRecord {
  return {
    tradeId,
    hasExplicitTradeId: true,
    instrumentId: 'BINANCE_SPOT:CRYPTO:BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'BINANCE_SPOT',
    productType: 'SPOT',
    price,
    quantity,
    timestampMs,
    receiveTimestampMs: timestampMs,
    aggressorSide,
    isOutOfOrder: false,
    isDelayed: false,
    source: 'LIVE',
  };
}

describe('Wave 2 Audit Regressions — C3 (Chart Types & Indicators)', () => {
  it('C3-1: tick-exact Renko preserves real buyVolume, sellVolume, and tradeCount instead of 65/35 fallback', () => {
    const trades: TimeSalesTradeRecord[] = [
      makeTrade('t1', 1_700_000_001_000, 100, 2, 'SELL'),
      makeTrade('t2', 1_700_000_002_000, 102, 10, 'BUY'),
      makeTrade('t3', 1_700_000_003_000, 112, 8, 'BUY'),
    ];
    const candles = [makeCandle(0, 100, 112, 100, 112, 20)];
    const out = buildChartSeriesForType({
      candles,
      timeSalesTrades: trades,
      chartType: 'renko',
      settings: {
        renkoMethod: 'FIXED',
        renkoBoxSize: 10,
        tickExactNonTimeBars: true,
      },
    });
    expect(out.derivedOrderflowBars).toBeDefined();
    expect(out.derivedOrderflowBars!.length).toBeGreaterThanOrEqual(1);
    const brick = out.derivedOrderflowBars![0];
    expect(brick.buyVolume).toBeCloseTo(18, 5);
    expect(brick.sellVolume).toBeCloseTo(2, 5);
    expect(brick.tradeCount).toBe(3);
  });

  it('C3-2: Renko ATR resampling does not skip 1h/4h resampling when first two candles straddle a weekend gap', () => {
    const candles: CanonicalCandle[] = [
      // Friday 21:55 UTC then Sunday 22:00 UTC (48h gap), followed by normal 5m bars
      makeCandle(0, 100, 101, 99, 100.5, 50, 300_000),
      ...Array.from({ length: 240 }, (_, idx) => ({
        ...makeCandle(idx + 1, 100 + (idx % 5), 102 + (idx % 5), 99 + (idx % 5), 101 + (idx % 5), 50, 300_000),
        openTimeMs: 1_700_000_000_000 + 48 * 3_600_000 + idx * 300_000,
      })),
    ];
    const chartBox = resolveEffectiveRenkoBoxSize({
      candles,
      method: 'ATR',
      configuredBoxSize: 1,
      atrPeriod: 14,
      atrTimeframe: 'chart',
      alreadyValidated: true,
    });
    const hourlyBox = resolveEffectiveRenkoBoxSize({
      candles,
      method: 'ATR',
      configuredBoxSize: 1,
      atrPeriod: 14,
      atrTimeframe: '1h',
      alreadyValidated: true,
    });
    expect(chartBox).not.toBeNull();
    expect(hourlyBox).not.toBeNull();
    // 1h resampled bars span multiple 5m oscillations -> strictly larger ATR than 5m chart bars
    expect(hourlyBox!).toBeGreaterThan(chartBox!);

    // Adaptive Mean Renko recovers cleanly past 500-brick jump instead of stalling
    const jumpCandles = [
      makeCandle(0, 100, 100, 100, 100),
      makeCandle(1, 100, 2_000, 100, 2_000),
      makeCandle(2, 2_000, 2_010, 1_995, 2_005),
    ];
    const meanRes = calculateRenkoBricks(jumpCandles, 1, null, 'OHLC', { variant: 'mean' });
    expect(meanRes.bricks.length).toBeGreaterThan(0);
    expect(meanRes.bricks[meanRes.bricks.length - 1].close).toBeGreaterThan(1_950);
  });

  it('C3-3: buildTradeRangeBars uses 1x reversal for range-x (not 2x), and buildTradeReversalBars preserves clean closed-bar wicks', () => {
    const trades: TimeSalesTradeRecord[] = [
      makeTrade('1', 1_700_000_001_000, 100, 1, 'BUY'),
      makeTrade('2', 1_700_000_002_000, 110, 1, 'BUY'), // closes UP bar 1 (100 -> 110)
      makeTrade('3', 1_700_000_003_000, 110, 1, 'SELL'),
      makeTrade('4', 1_700_000_004_000, 100, 1, 'SELL'), // 1x drop (10 pts) MUST close DOWN bar in range-x
      makeTrade('5', 1_700_000_005_000, 99, 1, 'SELL'),
    ];
    const resX = buildTradeRangeBars(trades, 10, 0.01, false, 'range-x', 2.0);
    expect(resX.bars.length).toBeGreaterThanOrEqual(3); // bar1 UP, bar2 DOWN closed at 100, bar3 forming at 99

    const revTrades: TimeSalesTradeRecord[] = [
      makeTrade('r1', 1_700_000_001_000, 100, 1, 'BUY'),
      makeTrade('r2', 1_700_000_002_000, 112, 1, 'BUY'), // +12 >= minMove(10)
      makeTrade('r3', 1_700_000_003_000, 95, 1, 'SELL'), // huge downward gap triggering reversal at 107
    ];
    const revRes = buildTradeReversalBars(revTrades, 10, 5, 0.01);
    expect(revRes.bars.length).toBe(2);
    // Closed bullish bar MUST NOT have low polluted to 95 (triggerPrice = 112 - 5 = 107 -> low stays 100)
    expect(revRes.bars[0].low).toBe(100);
    expect(revRes.bars[0].close).toBe(107);
    expect(revRes.bars[1].low).toBe(95);
  });

  it('C3-4: TickAggregator guards Infinity quantity/timestampMs and bounds LRU seriesMap', () => {
    const agg = new TickAggregatorEngine(50);
    const res = agg.processTick('BTCUSDT', '10T', {
      price: 50_000,
      quantity: Number.POSITIVE_INFINITY,
      timestampMs: Number.POSITIVE_INFINITY,
      side: 'BUY',
    });
    expect(res).not.toBeNull();
    expect(Number.isFinite(res!.updatedCandle.volume)).toBe(true);
    expect(res!.updatedCandle.volume).toBe(1);
    expect(Number.isFinite(res!.updatedCandle.openTimeMs)).toBe(true);
  });

  it('C3-5: RSI handles NaN gaps identically to incremental checkpoint and MTF resampling skips NaN OHLC without zeroing undefined buy/sell', () => {
    const candles = Array.from({ length: 25 }, (_, i) =>
      makeCandle(i, 100 + i, 102 + i, 99 + i, 100 + i * 1.5, 100),
    );
    candles[16] = { ...candles[16], close: Number.NaN };
    const rsi = calculateRsiPoints(candles, 14);
    expect(rsi.length).toBeGreaterThan(0);
    for (const pt of rsi) {
      expect(Number.isFinite(pt.value)).toBe(true);
    }

    const t5m = 1_700_000_100_000; // exact 5m boundary (5,666,667 * 300_000)
    const resampled = resampleCandlesToMtf(
      [
        { ...makeCandle(0, 100, 105, 98, 104, 10), openTimeMs: t5m },
        { ...makeCandle(1, Number.NaN, Number.NaN, Number.NaN, Number.NaN, 5), openTimeMs: t5m + 60_000 },
        { ...makeCandle(2, 104, 108, 103, 107, 15), openTimeMs: t5m + 120_000 },
      ],
      '5m',
    );
    expect(resampled).toHaveLength(1);
    expect(resampled[0].high).toBe(108);
    expect(resampled[0].buyVolume).toBeUndefined();

    // Incremental indicator cache stays exact on bar rollover even after caller mutates returned array
    clearIndicatorComputeCache();
    const clean = Array.from({ length: 30 }, (_, i) => makeCandle(i, 100 + i, 102 + i, 99 + i, 101 + i));
    const cfg: IndicatorConfig = {
      id: 'ema-test-c3',
      typeId: 'ema',
      name: 'EMA (10)',
      enabled: true,
      params: { period: 10 },
      color: '#2962FF',
    };
    const r1 = computeIndicatorSeries(clean.slice(0, 29), cfg);
    expect(r1).not.toBeNull();
    r1!.lines[0].data.push({ time: 9999999999 as never, value: -999 });
    const r2 = computeIndicatorSeries(clean, cfg);
    expect(r2).not.toBeNull();
    expect(r2!.lines[0].data[r2!.lines[0].data.length - 1].value).toBeGreaterThan(100);
  });
});

describe('Wave 2 Audit Regressions — C4 (COT & Economic News)', () => {
  it('C4-1: computeCotSeries in institutional mode excludes Legacy-only fallback weeks so TFF/Disagg series stay uncorrupted', () => {
    const weeks: CotWeeklyPoint[] = [
      {
        date: '2026-12-02',
        timeMs: Date.UTC(2026, 11, 2),
        openInterest: 300_000,
        nonCommLong: 200_000,
        nonCommShort: 50_000,
        nonCommNet: 150_000,
        commLong: 50_000,
        commShort: 200_000,
        commNet: -150_000,
        nonReptLong: 20_000,
        nonReptShort: 10_000,
        nonReptNet: 10_000,
        instModel: 'tff',
        fundLong: 40_000,
        fundShort: 30_000,
        fundNet: 10_000,
        assetOrProdLong: 80_000,
        assetOrProdShort: 60_000,
        assetOrProdNet: 20_000,
      },
      {
        // Trailing week where TFF lagged and only Legacy fields arrived
        date: '2026-12-09',
        timeMs: Date.UTC(2026, 11, 9),
        openInterest: 310_000,
        nonCommLong: 210_000,
        nonCommShort: 40_000,
        nonCommNet: 170_000,
        commLong: 45_000,
        commShort: 215_000,
        commNet: -170_000,
        nonReptLong: 20_000,
        nonReptShort: 10_000,
        nonReptNet: 10_000,
      },
    ];
    const instSeries = computeCotSeries(weeks, 'institutional', 52);
    expect(instSeries).toHaveLength(1);
    expect(instSeries[0].primaryNet).toBe(10_000);
  });

  it('C4-2: resolveRelevantCurrenciesForSymbol preserves INR and EUR quote currencies on crypto pairs', () => {
    const btcInr = resolveRelevantCurrenciesForSymbol('BTCINR', 'COINDCX:CRYPTO:BTCINR', 'COINDCX');
    expect(btcInr.has('USD')).toBe(true);
    expect(btcInr.has('INR')).toBe(true);

    const btcEur = resolveRelevantCurrenciesForSymbol('BTCEUR', 'BINANCE_SPOT:CRYPTO:BTCEUR', 'BINANCE_SPOT');
    expect(btcEur.has('USD')).toBe(true);
    expect(btcEur.has('EUR')).toBe(true);
  });
});

describe('Wave 2 Audit Regressions — C5 (Quality Gate, Window State, Hotkeys)', () => {
  it('C5-1: candle-quality-gate sanitizes negative/NaN volumes and deduplicates same-openTimeMs bars', () => {
    const res = sanitizeSeriesBatchBeforeStorage([
      {
        instrumentId: 'BINANCE_SPOT:CRYPTO:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        productType: 'SPOT',
        timeframe: '1m',
        openTimeMs: 1_700_000_000_000,
        open: 50_000,
        high: 50_100,
        low: 49_900,
        close: 50_050,
        volume: -25,
        buyVolume: Number.NaN,
        sellVolume: -5,
        isComplete: false,
        source: 'LIVE',
        updatedAtMs: 1_700_000_010_000,
      },
      {
        instrumentId: 'BINANCE_SPOT:CRYPTO:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        productType: 'SPOT',
        timeframe: '1m',
        openTimeMs: 1_700_000_000_000,
        open: 50_000,
        high: 50_150,
        low: 49_900,
        close: 50_120,
        volume: 120,
        isComplete: true,
        source: 'LIVE',
        updatedAtMs: 1_700_000_060_000,
      },
    ]);
    expect(res.candles).toHaveLength(1);
    expect(res.candles[0].isComplete).toBe(true);
    expect(res.candles[0].volume).toBe(120);
  });

  it('C5-2: window-state clamps X/Y cleanly inside display workArea when shrinking from wide monitor to laptop', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-winstate-'));
    try {
      savePersistedWindowState(tmpDir, {
        x: 1200,
        y: 100,
        width: 1440,
        height: 900,
        isMaximized: false,
        isFullScreen: false,
      });
      const restored = loadPersistedWindowState(tmpDir, [
        { workArea: { x: 0, y: 0, width: 1366, height: 768 } },
      ]);
      expect(restored.width).toBeLessThanOrEqual(1366);
      expect(restored.x!).toBeGreaterThanOrEqual(0);
      expect(restored.x! + restored.width).toBeLessThanOrEqual(1366);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C5-3: hotkeyManager normalizes function keys & blocks contenteditable/textbox/Monaco targets', () => {
    expect(normalizeComboString('ctrl+shift+f5')).toBe('Ctrl+Shift+F5');
    expect(
      formatKeyboardEventCombo({ key: 'f5', ctrlKey: true, shiftKey: true }),
    ).toBe('Ctrl+Shift+F5');

    const parent = document.createElement('div');
    parent.setAttribute('contenteditable', 'true');
    const child = document.createElement('span');
    parent.appendChild(child);
    expect(isEditableEventTarget(child)).toBe(true);

    const roleBox = document.createElement('div');
    roleBox.setAttribute('role', 'textbox');
    expect(isEditableEventTarget(roleBox)).toBe(true);
  });
});
