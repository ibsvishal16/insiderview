import { describe, it, expect, beforeEach, vi } from 'vitest';
import { detectDiagonalImbalances } from '../chart-engine/footprint';

describe('ISTS-5.3: Footprint & Order-Flow Imbalance Acceptance', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // Footprint Imbalance Calculation (1:5 configured ratio)
  // -------------------------------------------------------------------------
  it('Workstream 7: Footprint diagonal imbalance detects configured 1:5 ratio and isolates unclassified volume', () => {
    // Lower level at 100.0: bidVolume=2.0, askVolume=1.0
    // Upper level at 101.0: bidVolume=1.0, askVolume=10.0 (10.0 >= 5 * 2.0 -> Ask Imbalance!)
    const sortedLevels = [
      {
        priceLevel: 100.0,
        bidVolume: 2.0,
        askVolume: 1.0,
        delta: -1.0,
        unclassifiedVolume: 50.0, // High unclassified must NOT trigger fake imbalance
        totalVolume: 53.0,
        tradeCount: 10,
        buyTradeCount: 2,
        sellTradeCount: 2,
        unclassifiedTradeCount: 6,
      },
      {
        priceLevel: 101.0,
        bidVolume: 1.0,
        askVolume: 10.0,
        delta: 9.0,
        unclassifiedVolume: 0.0,
        totalVolume: 11.0,
        tradeCount: 5,
        buyTradeCount: 4,
        sellTradeCount: 1,
        unclassifiedTradeCount: 0,
      },
    ];

    const { bidImbalancePrices, askImbalancePrices } = detectDiagonalImbalances(
      sortedLevels,
      1.0, // tickStep = 1.0
      5.0, // ratioThreshold = 1:5 ratio
      0,   // minVolume = 0
    );

    // Ask Imbalance detected at 101.0 (10.0 >= 5 * 2.0)
    expect(askImbalancePrices.has(101.0)).toBe(true);
    expect(bidImbalancePrices.has(100.0)).toBe(false);
  });
});

