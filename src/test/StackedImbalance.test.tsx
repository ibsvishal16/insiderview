import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  detectStackedImbalances,
  computeCandleOrderFlowMetrics,
  evaluateMitigationAndNakedPocs,
  DEFAULT_FOOTPRINT_SETTINGS,
  sanitizeFootprintSettings,
} from '../chart-engine/footprint';
import { FootprintCanvasOverlay } from '../components/chart/FootprintCanvasOverlay';
import type { FootprintCandle, FootprintClusterLevel, StackedImbalanceZone } from '../types/market';

function makeLevel(priceLevel: number, bidVolume: number, askVolume: number): FootprintClusterLevel {
  return {
    priceLevel,
    bidVolume,
    askVolume,
    totalVolume: bidVolume + askVolume,
    delta: askVolume - bidVolume,
    unclassifiedVolume: 0,
    tradeCount: 1,
    unclassifiedTradeCount: 0,
  };
}

describe('Stacked Imbalance Orderflow Engine & Settings', () => {
  it('sanitizes stacked imbalance settings with proper fallbacks and bounds', () => {
    const s1 = sanitizeFootprintSettings();
    expect(s1.highlightStackedImbalance).toBe(true);
    expect(s1.stackedImbalanceMinLevels).toBe(3);
    expect(s1.stackedBuyColor).toBe('#089981');
    expect(s1.stackedSellColor).toBe('#F23645');
    expect(s1.extendStackedZones).toBe(true);
    expect(s1.unmitigatedZonesOnly).toBe(false);
    expect(s1.showNakedPoc).toBe(true);
    expect(s1.nakedPocColor).toBe('#F59E0B');

    const s2 = sanitizeFootprintSettings({
      highlightStackedImbalance: false,
      stackedImbalanceMinLevels: 5,
      stackedBuyColor: '#00FF00',
      stackedSellColor: '#FF0000',
      extendStackedZones: false,
      unmitigatedZonesOnly: true,
      showNakedPoc: false,
      nakedPocColor: '#EAB308',
    });
    expect(s2.highlightStackedImbalance).toBe(false);
    expect(s2.stackedImbalanceMinLevels).toBe(5);
    expect(s2.stackedBuyColor).toBe('#00FF00');
    expect(s2.stackedSellColor).toBe('#FF0000');
    expect(s2.extendStackedZones).toBe(false);
    expect(s2.unmitigatedZonesOnly).toBe(true);
    expect(s2.showNakedPoc).toBe(false);
    expect(s2.nakedPocColor).toBe('#EAB308');

    // Clamping: Min levels clamped between 2 and 10
    const s3 = sanitizeFootprintSettings({ stackedImbalanceMinLevels: 1 });
    expect(s3.stackedImbalanceMinLevels).toBe(2);
    const s4 = sanitizeFootprintSettings({ stackedImbalanceMinLevels: 50 });
    expect(s4.stackedImbalanceMinLevels).toBe(10);
  });

  it('detects 3 consecutive diagonal buy imbalances as an institutional Buy Stacked Imbalance zone', () => {
    const levels: FootprintClusterLevel[] = [
      makeLevel(100, 10, 10),
      makeLevel(101, 5, 50),
      makeLevel(102, 2, 80),
      makeLevel(103, 3, 90),
      makeLevel(104, 20, 20),
    ];
    const buyImbalancePrices = new Set([101, 102, 103]);

    const zones = detectStackedImbalances(levels, 1, buyImbalancePrices, 'BUY', 3, 1700000000000);
    expect(zones.length).toBe(1);
    expect(zones[0].side).toBe('BUY');
    expect(zones[0].levelsCount).toBe(3);
    expect(zones[0].priceBottom).toBe(101);
    expect(zones[0].priceTop).toBe(103);
    expect(zones[0].prices).toEqual([101, 102, 103]);
  });

  it('rejects broken or non-consecutive imbalances when minLevels is not satisfied', () => {
    const levels: FootprintClusterLevel[] = [
      makeLevel(100, 10, 10),
      makeLevel(101, 5, 50),
      makeLevel(102, 20, 20),
      makeLevel(103, 3, 90),
    ];
    // 101 and 103 are imbalances, but 102 is NOT. The run is broken!
    const buyImbalancePrices = new Set([101, 103]);

    const zones = detectStackedImbalances(levels, 1, buyImbalancePrices, 'BUY', 3, 1700000000000);
    expect(zones.length).toBe(0);
  });

  it('detects 4 consecutive sell imbalances as an institutional Sell Stacked Imbalance zone', () => {
    const levels: FootprintClusterLevel[] = [
      makeLevel(200, 150, 10),
      makeLevel(201, 200, 5),
      makeLevel(202, 180, 8),
      makeLevel(203, 120, 6),
      makeLevel(204, 10, 10),
    ];
    const sellImbalancePrices = new Set([200, 201, 202, 203]);

    const zones = detectStackedImbalances(levels, 1, sellImbalancePrices, 'SELL', 3, 1700000000000);
    expect(zones.length).toBe(1);
    expect(zones[0].side).toBe('SELL');
    expect(zones[0].levelsCount).toBe(4);
    expect(zones[0].priceBottom).toBe(200);
    expect(zones[0].priceTop).toBe(203);
  });

  it('computes candle order flow metrics and marks isStackedImbalance on affected cluster levels', () => {
    const candle: FootprintCandle = {
      candleOpenMs: 1700000000000,
      timeframe: '1m',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      tickSize: 1,
      captureStartMs: null,
      lastTradeMs: null,
      levels: [
        makeLevel(500, 10, 5),
        // 501: Ask=60 vs 500 Bid=10 -> 6.0x imbalance!
        makeLevel(501, 10, 60),
        // 502: Ask=80 vs 501 Bid=10 -> 8.0x imbalance!
        makeLevel(502, 10, 80),
        // 503: Ask=100 vs 502 Bid=10 -> 10.0x imbalance!
        makeLevel(503, 10, 100),
        makeLevel(504, 10, 10),
      ],
      totalVolume: 305,
      totalBidVolume: 50,
      totalAskVolume: 255,
      totalUnclassifiedVolume: 0,
      candleDelta: 205,
      tradeCount: 20,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE',
      aggressorClassification: 'BID_ASK',
      completenessStatus: 'COMPLETE',
      hasMissingData: false,
      updatedAtMs: 1700000060000,
      isComplete: true,
    };

    const metrics = computeCandleOrderFlowMetrics(candle, {
      tickStep: 1,
      imbalanceRatio: 3.0,
      highlightStackedImbalance: true,
      stackedImbalanceMinLevels: 3,
    });

    expect(metrics.stackedImbalanceZones.length).toBe(1);
    expect(metrics.stackedImbalanceZones[0].side).toBe('BUY');
    expect(metrics.stackedImbalanceZones[0].levelsCount).toBe(3);

    const lvl501 = metrics.levels.find((l) => l.priceLevel === 501);
    const lvl502 = metrics.levels.find((l) => l.priceLevel === 502);
    const lvl503 = metrics.levels.find((l) => l.priceLevel === 503);
    const lvl504 = metrics.levels.find((l) => l.priceLevel === 504);

    expect(lvl501?.isStackedImbalance).toBe(true);
    expect(lvl501?.stackedSide).toBe('BUY');
    expect(lvl502?.isStackedImbalance).toBe(true);
    expect(lvl503?.isStackedImbalance).toBe(true);
    expect(lvl504?.isStackedImbalance).toBe(false);
  });

  it('renders Stacked Imbalances settings UI in Footprint settings panel and triggers callbacks', () => {
    const onUpdateSettings = vi.fn();
    const onResetSettings = vi.fn();
    const onToggleFootprintOff = vi.fn();

    render(
      <FootprintCanvasOverlay
        controllerRef={{ current: null }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 600 }}
        active={true}
        instrument={null}
        selectedSymbol="BTCUSDT"
        timeframe="1m"
        settings={{
          ...DEFAULT_FOOTPRINT_SETTINGS,
          highlightStackedImbalance: true,
          stackedImbalanceMinLevels: 3,
        }}
        appTheme="dark"
        availabilityState={{
          kind: 'READY',
          hasData: true,
          historicalAvailable: true,
          message: 'Ready',
        }}
        loading={false}
        error={null}
        summaryCandle={null}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={onResetSettings}
        onToggleFootprintOff={onToggleFootprintOff}
      />
    );

    // Open Settings HUD
    const settingsBtn = screen.getByTestId('footprint-controls-btn');
    fireEvent.click(settingsBtn);

    // Verify Stacked Imbalance toggle is present and clickable
    const toggleStacked = screen.getByTestId('footprint-toggle-stacked-imbalance');
    expect(toggleStacked).toBeInTheDocument();
    fireEvent.click(toggleStacked);
    expect(onUpdateSettings).toHaveBeenCalledWith({ highlightStackedImbalance: false });

    // Verify Min Consecutive levels buttons (2, 3, 4, 5)
    const btn4 = screen.getByTestId('footprint-stacked-levels-4');
    expect(btn4).toBeInTheDocument();
    fireEvent.click(btn4);
    expect(onUpdateSettings).toHaveBeenCalledWith({ stackedImbalanceMinLevels: 4 });

    // Verify Extend S/R Zones toggle
    const extendToggle = screen.getByTestId('footprint-toggle-extend-stacked');
    expect(extendToggle).toBeInTheDocument();
    fireEvent.click(extendToggle);
    expect(onUpdateSettings).toHaveBeenCalledWith({ extendStackedZones: false });

    // Verify Unmitigated Only toggle
    const unmitigatedToggle = screen.getByTestId('footprint-toggle-unmitigated-only');
    expect(unmitigatedToggle).toBeInTheDocument();
    fireEvent.click(unmitigatedToggle);
    expect(onUpdateSettings).toHaveBeenCalledWith({ unmitigatedZonesOnly: true });

    // Verify Naked POC toggle
    const nakedPocToggle = screen.getByTestId('footprint-toggle-naked-poc');
    expect(nakedPocToggle).toBeInTheDocument();
    fireEvent.click(nakedPocToggle);
    expect(onUpdateSettings).toHaveBeenCalledWith({ showNakedPoc: false });

    // Verify Naked POC color input
    const nakedPocColorInput = screen.getByTestId('footprint-naked-poc-color');
    fireEvent.change(nakedPocColorInput, { target: { value: '#eab308' } });
    expect(onUpdateSettings).toHaveBeenCalledWith({ nakedPocColor: '#eab308' });

    // Verify Stacked Buy/Sell color inputs
    const buyColorInput = screen.getByTestId('footprint-stacked-buy-color');
    fireEvent.change(buyColorInput, { target: { value: '#22c55e' } });
    expect(onUpdateSettings).toHaveBeenCalledWith({ stackedBuyColor: '#22c55e' });
  });

  describe('Unmitigated S/R Zones & Naked POC Mitigation Engine', () => {
    it('detects unmitigated vs mitigated Buy and Sell stacked imbalance zones correctly', () => {
      const baseMs = 1700000000000;
      const zones: StackedImbalanceZone[] = [
        // Zone 1: Buy support at 100-103 created at baseMs
        {
          candleOpenMs: baseMs,
          side: 'BUY',
          priceBottom: 100,
          priceTop: 103,
          levelsCount: 4,
          prices: [100, 101, 102, 103],
        },
        // Zone 2: Sell resistance at 150-153 created at baseMs
        {
          candleOpenMs: baseMs,
          side: 'SELL',
          priceBottom: 150,
          priceTop: 153,
          levelsCount: 4,
          prices: [150, 151, 152, 153],
        },
      ];

      // Future bars:
      // Bar 1 (baseMs + 60s): high=130, low=110 (does NOT touch 100-103 or 150-153)
      // Bar 2 (baseMs + 120s): high=125, low=102 (touches 103 -> mitigates Buy Zone 1!)
      const futureBars = [
        { openTimeMs: baseMs + 60000, high: 130, low: 110 },
        { openTimeMs: baseMs + 120000, high: 125, low: 102 },
      ];

      const pocs = [
        { candleOpenMs: baseMs, price: 102, volume: 500 }, // Touched at Bar 2
        { candleOpenMs: baseMs, price: 145, volume: 800 }, // Never touched -> Naked POC!
      ];

      const result = evaluateMitigationAndNakedPocs({
        zones,
        pocs,
        futureBars,
        tickStep: 1,
      });

      // Buy Zone 1 was mitigated at Bar 2 (baseMs + 120000)
      expect(result.zones[0].isMitigated).toBe(true);
      expect(result.zones[0].mitigatedAtMs).toBe(baseMs + 120000);

      // Sell Zone 2 was NEVER touched (future high was max 130, zone is 150) -> UNMITIGATED!
      expect(result.zones[1].isMitigated).toBe(false);
      expect(result.zones[1].mitigatedAtMs).toBeNull();

      // POC 102 touched at Bar 2 -> Mitigated
      expect(result.nakedPocs[0].isMitigated).toBe(true);
      expect(result.nakedPocs[0].mitigatedAtMs).toBe(baseMs + 120000);

      // POC 145 never touched -> NAKED!
      expect(result.nakedPocs[1].isMitigated).toBe(false);
      expect(result.nakedPocs[1].mitigatedAtMs).toBeNull();
    });

    it('mitigates Sell zone when subsequent bar rallies through bottom price', () => {
      const baseMs = 1700000000000;
      const zones: StackedImbalanceZone[] = [
        {
          candleOpenMs: baseMs,
          side: 'SELL',
          priceBottom: 200,
          priceTop: 203,
          levelsCount: 4,
          prices: [200, 201, 202, 203],
        },
      ];

      const futureBars = [
        { openTimeMs: baseMs + 60000, high: 201, low: 190 }, // rallies up to 201 >= 200!
      ];

      const result = evaluateMitigationAndNakedPocs({
        zones,
        pocs: [],
        futureBars,
        tickStep: 1,
      });

      expect(result.zones[0].isMitigated).toBe(true);
      expect(result.zones[0].mitigatedAtMs).toBe(baseMs + 60000);
    });
  });
});
