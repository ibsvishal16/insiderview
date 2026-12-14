import { describe, it, expect, beforeEach } from 'vitest';
import {
  computeCandleOrderFlowMetrics,
  DEFAULT_FOOTPRINT_SETTINGS,
  deleteCustomFootprintTemplate,
  detectDiagonalImbalances,
  detectStackedImbalances,
  FOOTPRINT_PRO_TEMPLATES,
  loadCustomFootprintTemplates,
  sanitizeFootprintSettings,
  saveCustomFootprintTemplate,
} from '../chart-engine/footprint';
import type { FootprintCandle, FootprintClusterLevel } from '../types/market';

function makeLevel(priceLevel: number, bidVolume: number, askVolume: number, trades = 10): FootprintClusterLevel {
  return {
    priceLevel,
    bidVolume,
    askVolume,
    unclassifiedVolume: 0,
    totalVolume: bidVolume + askVolume,
    delta: askVolume - bidVolume,
    tradeCount: trades,
    unclassifiedTradeCount: 0,
  };
}

function makeFootprintCandle(levels: FootprintClusterLevel[]): FootprintCandle {
  const totalBidVolume = levels.reduce((s, l) => s + l.bidVolume, 0);
  const totalAskVolume = levels.reduce((s, l) => s + l.askVolume, 0);
  return {
    instrumentId: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'BINANCE',
    productType: 'SPOT',
    timeframe: '15m',
    candleOpenMs: Date.UTC(2026, 11, 13, 9, 0, 0),
    tickSize: 1,
    captureStartMs: Date.UTC(2026, 11, 13, 9, 0, 0),
    lastTradeMs: Date.UTC(2026, 11, 13, 9, 14, 0),
    totalBidVolume,
    totalAskVolume,
    totalUnclassifiedVolume: 0,
    candleDelta: totalAskVolume - totalBidVolume,
    totalVolume: totalBidVolume + totalAskVolume,
    tradeCount: levels.reduce((s, l) => s + l.tradeCount, 0),
    unclassifiedTradeCount: 0,
    provenance: 'LIVE_WS_TRADES',
    aggressorClassification: 'EXCHANGE_MAKER_FLAG',
    completenessStatus: 'COMPLETE',
    isComplete: true,
    hasMissingData: false,
    updatedAtMs: Date.UTC(2026, 11, 13, 9, 14, 0),
    levels,
  };
}

describe('Footprint Cluster 100% Parity (ATAS + MotiveWave Upgrades)', () => {
  beforeEach(() => {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.clear();
    }
  });

  it('filters noisy imbalances via minDiff, supports horizontal mode, and guards zero-print edges', () => {
    const levels: FootprintClusterLevel[] = [
      makeLevel(100, 2, 10),   // small retail bid=2
      makeLevel(101, 30, 12),  // Ask=12 vs diag Bid=2 -> 6x ratio, diff=10 (noise!)
      makeLevel(102, 5, 150),  // Ask=150 vs diag Bid=30 -> 5x ratio, diff=120 (institutional!)
      makeLevel(103, 0, 8),    // zero-edge Ask=8 vs diag Bid=5 (not zero) / horizontal Bid=0
    ];

    // Without minDiff: level 101 triggers (12 >= 3*2)
    const rawDiag = detectDiagonalImbalances(levels, 1, 3.0, 0, { mode: 'diagonal', minDiff: 0 });
    expect(rawDiag.askImbalancePrices.has(101)).toBe(true);
    expect(rawDiag.askImbalancePrices.has(102)).toBe(true);

    // With minDiff=50: noisy level 101 (diff=10) is filtered out; institutional 102 (diff=120) remains!
    const filteredDiag = detectDiagonalImbalances(levels, 1, 3.0, 0, { mode: 'diagonal', minDiff: 50 });
    expect(filteredDiag.askImbalancePrices.has(101)).toBe(false);
    expect(filteredDiag.askImbalancePrices.has(102)).toBe(true);

    // Horizontal mode compares same-price Ask[p] vs Bid[p]
    const horiz = detectDiagonalImbalances(levels, 1, 3.0, 0, {
      mode: 'horizontal',
      minDiff: 0,
      ignoreZeroEdge: true,
    });
    expect(horiz.askImbalancePrices.has(100)).toBe(true); // 10 >= 3*2
    expect(horiz.askImbalancePrices.has(102)).toBe(true); // 150 >= 3*5
    expect(horiz.askImbalancePrices.has(103)).toBe(false); // opposite bid === 0 rejected by ignoreZeroEdge when minVol=0 & minDiff=0
  });

  it('computes ATAS Delta Finish (trapped traders pullback from intra-bar extreme delta)', () => {
    // Bullish sweep: strong positive delta at bottom/mid (+400), then heavy selling at highs (-300) -> net +100, maxDelta +400, deltaFinish = -300
    const trappedBuyersCandle = makeFootprintCandle([
      makeLevel(100, 20, 220),  // delta +200 (running +200)
      makeLevel(101, 20, 220),  // delta +200 (running +400 = maxDelta)
      makeLevel(102, 320, 20),  // delta -300 (running +100 = candleDelta)
    ]);
    const mBull = computeCandleOrderFlowMetrics(trappedBuyersCandle, {
      tickStep: 1,
      ohlcIsBearish: false,
    });
    expect(mBull.candleDelta).toBe(100);
    expect(mBull.maxDelta).toBe(400);
    expect(mBull.deltaFinish).toBe(-300);
    expect(mBull.isDeltaTrapped).toBe(true);

    // Bearish sweep (high->low): heavy selling at top (-400), absorbed at lows (+300) -> net -100, minDelta -400, deltaFinish = +300
    const trappedSellersCandle = makeFootprintCandle([
      makeLevel(100, 20, 320),  // delta +300 (swept last in bearish order -> running -100)
      makeLevel(101, 220, 20),  // delta -200 (running -400 = minDelta)
      makeLevel(102, 220, 20),  // delta -200 (swept first -> running -200)
    ]);
    const mBear = computeCandleOrderFlowMetrics(trappedSellersCandle, {
      tickStep: 1,
      ohlcIsBearish: true,
    });
    expect(mBear.candleDelta).toBe(-100);
    expect(mBear.minDelta).toBe(-400);
    expect(mBear.deltaFinish).toBe(300);
    expect(mBear.isDeltaTrapped).toBe(true);
  });

  it('sanitizes new ATAS + MotiveWave style modes, imbalance filters, and persists custom pro templates', () => {
    const sanitized = sanitizeFootprintSettings({
      styleMode: 'profile-bid-ask',
      imbalanceMode: 'horizontal',
      imbalanceMinDiff: 75,
      imbalanceIgnoreZeroEdge: true,
      showBarDeltaFinish: true,
      autoLodEnabled: false,
    });
    expect(sanitized.styleMode).toBe('profile-bid-ask');
    expect(sanitized.imbalanceMode).toBe('horizontal');
    expect(sanitized.imbalanceMinDiff).toBe(75);
    expect(sanitized.imbalanceIgnoreZeroEdge).toBe(true);
    expect(sanitized.autoLodEnabled).toBe(false);

    expect(sanitizeFootprintSettings({ styleMode: 'delta-pct' }).styleMode).toBe('delta-pct');
    expect(sanitizeFootprintSettings({ styleMode: 'bid-ask-delta' }).styleMode).toBe('bid-ask-delta');

    // All 4 built-in templates exist
    expect(FOOTPRINT_PRO_TEMPLATES.map((t) => t.id)).toEqual([
      'atas-classic',
      'pro-profile-bid-ask',
      'motivewave-delta-pct',
      'institutional-auction',
    ]);

    // Custom template save -> load -> delete lifecycle + collision-safe non-ASCII & punctuation IDs
    const afterSave = saveCustomFootprintTemplate('My Scalp Setup', {
      ...DEFAULT_FOOTPRINT_SETTINGS,
      styleMode: 'profile-bid-ask',
      imbalanceMinDiff: 40,
    });
    expect(afterSave).toHaveLength(1);
    expect(loadCustomFootprintTemplates()[0].name).toBe('My Scalp Setup');

    const withHash = saveCustomFootprintTemplate('Scalp #1', DEFAULT_FOOTPRINT_SETTINGS);
    const withSpace = saveCustomFootprintTemplate('Scalp 1', DEFAULT_FOOTPRINT_SETTINGS);
    const withHindi1 = saveCustomFootprintTemplate('निफ्टी', DEFAULT_FOOTPRINT_SETTINGS);
    const withHindi2 = saveCustomFootprintTemplate('बैंकनिफ्टी', DEFAULT_FOOTPRINT_SETTINGS);
    expect(withHash.length).toBe(2);
    expect(withSpace.length).toBe(3);
    expect(withHindi1.length).toBe(4);
    expect(withHindi2.length).toBe(5);
    expect(deleteCustomFootprintTemplate(afterSave[0].id)).toHaveLength(4);
  });

  it('preserves imbalanceMode & dataMode on partial updates, handles fractional crypto zero-edge, candleDelta===0 traps, and stride-binned stacked zones', () => {
    // P0 #1: partial update must preserve fallback imbalanceMode & dataMode
    const base = sanitizeFootprintSettings({
      imbalanceMode: 'horizontal',
      dataMode: 'executed-trades-only',
    });
    const afterPartial = sanitizeFootprintSettings({ showValueArea: true }, base);
    expect(afterPartial.imbalanceMode).toBe('horizontal');
    expect(afterPartial.dataMode).toBe('executed-trades-only');

    // P0 #2: fractional crypto (0.5 BTC vs 0) with minVolume=0.2 and ignoreZeroEdge=true must NOT be dropped
    const btcLevels: FootprintClusterLevel[] = [
      makeLevel(65_000, 0, 0.5),
      makeLevel(65_001, 0.1, 0.1),
    ];
    const btcImb = detectDiagonalImbalances(btcLevels, 1, 3.0, 0.2, {
      mode: 'horizontal',
      ignoreZeroEdge: true,
    });
    expect(btcImb.askImbalancePrices.has(65_000)).toBe(true);

    // P1 #8: candleDelta === 0 after -400 bearish excursion -> trapped sellers (+400)
    const zeroDeltaTrap = makeFootprintCandle([
      makeLevel(100, 0, 400), // swept last in bearish order -> brings running delta from -400 back to 0
      makeLevel(101, 400, 0), // swept first -> running -400 = minDelta
    ]);
    const mZero = computeCandleOrderFlowMetrics(zeroDeltaTrap, { tickStep: 1, ohlcIsBearish: true });
    expect(mZero.candleDelta).toBe(0);
    expect(mZero.minDelta).toBe(-400);
    expect(mZero.deltaFinish).toBe(400);
    expect(mZero.isDeltaTrapped).toBe(true);

    // P1 #11: stride-binned levels (gap=5 while tickStep=1) still form a stacked zone
    const strideLevels: FootprintClusterLevel[] = [
      makeLevel(100, 5, 10),
      makeLevel(105, 5, 100),
      makeLevel(110, 5, 100),
      makeLevel(115, 5, 100),
    ];
    const strideImb = detectDiagonalImbalances(strideLevels, 1, 3.0, 0);
    const stacked = detectStackedImbalances(strideLevels, 1, strideImb.askImbalancePrices, 'BUY', 3, 1_700_000_000_000);
    expect(stacked).toHaveLength(1);
    expect(stacked[0].levelsCount).toBe(3);
  });
});
