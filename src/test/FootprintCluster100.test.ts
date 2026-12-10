import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  computeBarCotHighLow,
  evaluateClusterSearchMatches,
  resolveFootprintAvailabilityState,
  sanitizeFootprintSettings,
} from '../chart-engine/footprint';
import type { FootprintCandle, FootprintClusterLevel, FootprintDisplaySettings } from '../types/market';

const SAMPLE_LEVELS: FootprintClusterLevel[] = [
  // Lower wick (100)
  { priceLevel: 100, bidVolume: 220, askVolume: 40, unclassifiedVolume: 0, delta: -180, totalVolume: 260, tradeCount: 25, unclassifiedTradeCount: 0 },
  // Body (102, 104, 106)
  { priceLevel: 102, bidVolume: 100, askVolume: 120, unclassifiedVolume: 0, delta: 20, totalVolume: 220, tradeCount: 30, unclassifiedTradeCount: 0 },
  { priceLevel: 104, bidVolume: 250, askVolume: 650, unclassifiedVolume: 0, delta: 400, totalVolume: 900, tradeCount: 110, unclassifiedTradeCount: 0 },
  { priceLevel: 106, bidVolume: 140, askVolume: 180, unclassifiedVolume: 0, delta: 40, totalVolume: 320, tradeCount: 40, unclassifiedTradeCount: 0 },
  // Upper wick (108, 110)
  { priceLevel: 108, bidVolume: 80, askVolume: 420, unclassifiedVolume: 0, delta: 340, totalVolume: 500, tradeCount: 60, unclassifiedTradeCount: 0 },
  { priceLevel: 110, bidVolume: 30, askVolume: 120, unclassifiedVolume: 0, delta: 90, totalVolume: 150, tradeCount: 15, unclassifiedTradeCount: 0 },
];

describe('ATAS 100% Footprint & Cluster Suite', () => {
  it('sanitizes all 6 ATAS style modes, proportional scaling, cutoff, whale highlight, and Cluster Search settings', () => {
    const modes = ['bid-ask', 'bid-ask-profile', 'volume-delta', 'volume', 'delta', 'trades'] as const;
    for (const m of modes) {
      const s = sanitizeFootprintSettings({ styleMode: m });
      expect(s.styleMode).toBe(m);
    }

    const pro = sanitizeFootprintSettings({
      styleMode: 'bid-ask-profile',
      scalingMode: 'visible-viewport',
      minClusterVolumeFilter: 50,
      whaleClusterThreshold: 500,
      whaleClusterColor: '#ffaa00',
      clusterSearchEnabled: true,
      clusterSearchMetric: 'delta-pos',
      clusterSearchMin: 200,
      clusterSearchMax: 1000,
      clusterSearchLocation: 'upper-wick',
      clusterSearchBarDirection: 'bullish',
      clusterSearchColor: '#38bdf8',
      showClusterHoverInspector: true,
      showBarCotHighLow: true,
    });

    expect(pro.scalingMode).toBe('visible-viewport');
    expect(pro.minClusterVolumeFilter).toBe(50);
    expect(pro.whaleClusterThreshold).toBe(500);
    expect(pro.whaleClusterColor).toBe('#FFAA00');
    expect(pro.clusterSearchEnabled).toBe(true);
    expect(pro.clusterSearchMetric).toBe('delta-pos');
    expect(pro.clusterSearchMin).toBe(200);
    expect(pro.clusterSearchMax).toBe(1000);
    expect(pro.clusterSearchLocation).toBe('upper-wick');
    expect(pro.clusterSearchBarDirection).toBe('bullish');
    expect(pro.clusterSearchColor).toBe('#38BDF8');
    expect(pro.showClusterHoverInspector).toBe(true);
    expect(pro.showBarCotHighLow).toBe(true);
  });

  it('computes ATAS COT High & COT Low with exact total delta conservation', () => {
    const cot = computeBarCotHighLow(SAMPLE_LEVELS, 110, 100);
    // Mid = 105: levels >= 105 are 106 (+40), 108 (+340), 110 (+90) => cotHigh = +470
    // levels < 105 are 100 (-180), 102 (+20), 104 (+400) => cotLow = +240
    expect(cot.cotHigh).toBeCloseTo(470, 6);
    expect(cot.cotLow).toBeCloseTo(240, 6);
    const totalDelta = SAMPLE_LEVELS.reduce((acc, lv) => acc + (lv.askVolume - lv.bidVolume), 0);
    expect(cot.cotHigh + cot.cotLow).toBeCloseTo(totalDelta, 6);
  });

  it('evaluates ATAS Cluster Search across volume, signed delta, trades, location, bar direction, and imbalance', () => {
    const baseSettings: FootprintDisplaySettings = {
      ...DEFAULT_FOOTPRINT_SETTINGS,
      clusterSearchEnabled: true,
    };

    // 1. Upper-wick positive delta >= 300 on bullish bar (open=102, close=106, high=110, low=100)
    const upperWickPos = evaluateClusterSearchMatches({
      candleOpenMs: 1_000_000,
      levels: SAMPLE_LEVELS,
      effectiveTickStep: 2,
      open: 102,
      high: 110,
      low: 100,
      close: 106,
      settings: {
        ...baseSettings,
        clusterSearchMetric: 'delta-pos',
        clusterSearchMin: 300,
        clusterSearchLocation: 'upper-wick',
        clusterSearchBarDirection: 'bullish',
      },
    });
    expect(Array.from(upperWickPos.keys())).toEqual([108]);
    expect(upperWickPos.get(108)?.side).toBe('BUY');

    // 2. Bearish-only filter rejects bullish bar
    const bearishOnly = evaluateClusterSearchMatches({
      candleOpenMs: 1_000_000,
      levels: SAMPLE_LEVELS,
      effectiveTickStep: 2,
      open: 102,
      high: 110,
      low: 100,
      close: 106,
      settings: {
        ...baseSettings,
        clusterSearchMetric: 'volume',
        clusterSearchMin: 100,
        clusterSearchBarDirection: 'bearish',
      },
    });
    expect(bearishOnly.size).toBe(0);

    // 3. Lower-wick negative delta >= 150
    const lowerWickNeg = evaluateClusterSearchMatches({
      candleOpenMs: 1_000_000,
      levels: SAMPLE_LEVELS,
      effectiveTickStep: 2,
      open: 102,
      high: 110,
      low: 100,
      close: 106,
      settings: {
        ...baseSettings,
        clusterSearchMetric: 'delta-neg',
        clusterSearchMin: 150,
        clusterSearchLocation: 'lower-wick',
      },
    });
    expect(Array.from(lowerWickNeg.keys())).toEqual([100]);
    expect(lowerWickNeg.get(100)?.side).toBe('SELL');

    // 4. Trades count >= 100 inside candle body
    const bodyTrades = evaluateClusterSearchMatches({
      candleOpenMs: 1_000_000,
      levels: SAMPLE_LEVELS,
      effectiveTickStep: 2,
      open: 102,
      high: 110,
      low: 100,
      close: 106,
      settings: {
        ...baseSettings,
        clusterSearchMetric: 'trades',
        clusterSearchMin: 100,
        clusterSearchLocation: 'body',
      },
    });
    expect(Array.from(bodyTrades.keys())).toEqual([104]);

    // 5. Imbalance-only filter
    const imbOnly = evaluateClusterSearchMatches({
      candleOpenMs: 1_000_000,
      levels: SAMPLE_LEVELS,
      effectiveTickStep: 2,
      open: 102,
      high: 110,
      low: 100,
      close: 106,
      settings: {
        ...baseSettings,
        clusterSearchMetric: 'imbalance',
        clusterSearchMin: 400,
      },
      imbalanceIndices: { buyIndices: new Set([2, 4]), sellIndices: new Set([0]) },
    });
    expect(Array.from(imbOnly.keys())).toEqual([104, 108]);
  });

  it('normalizes inverted clusterSearchMax < clusterSearchMin, ignores null/blank numerics, and allows HYBRID_SWISS_ECN_INTRABAR on Forex', () => {
    const normalized = sanitizeFootprintSettings({
      minClusterVolumeFilter: null as unknown as number,
      whaleClusterThreshold: '' as unknown as number,
      clusterSearchMin: 500,
      clusterSearchMax: 200,
    });
    expect(normalized.minClusterVolumeFilter).toBe(DEFAULT_FOOTPRINT_SETTINGS.minClusterVolumeFilter);
    expect(normalized.whaleClusterThreshold).toBe(DEFAULT_FOOTPRINT_SETTINGS.whaleClusterThreshold);
    expect(normalized.clusterSearchMin).toBe(500);
    expect(normalized.clusterSearchMax).toBe(500);

    const hybridFxCandle: FootprintCandle = {
      instrumentId: 'EXNESS:AUDJPY',
      symbol: 'AUDJPY',
      provider: 'EXNESS_API',
      productType: 'FOREX',
      timeframe: '15m',
      candleOpenMs: 1_700_000_000_000,
      tickSize: 0.01,
      captureStartMs: 1_700_000_000_000,
      lastTradeMs: 1_700_000_600_000,
      totalBidVolume: 300,
      totalAskVolume: 400,
      totalUnclassifiedVolume: 0,
      candleDelta: 100,
      totalVolume: 700,
      tradeCount: 45,
      unclassifiedTradeCount: 0,
      provenance: 'HYBRID_SWISS_ECN_INTRABAR',
      aggressorClassification: 'SWISS_ECN_QUOTE_RULE',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      isEstimated: false,
      updatedAtMs: 1_700_000_600_000,
      levels: SAMPLE_LEVELS,
    };

    const availability = resolveFootprintAvailabilityState({
      candles: [hybridFxCandle],
      availability: null,
      productType: 'FOREX',
      innerCandle: false,
    });
    expect(availability.hasData).toBe(true);
    expect(availability.kind).not.toBe('UNSUPPORTED_INSTRUMENT');
  });
});
