import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  computeCandleOrderFlowMetrics,
  detectAuctionSignals,
  detectUnfinishedBusiness,
  evaluateMitigationAndNakedPocs,
  sanitizeFootprintSettings,
} from '../chart-engine/footprint';
import { FootprintCanvasOverlay, type FootprintCanvasHandle } from '../components/chart/FootprintCanvasOverlay';
import type { CanonicalCandle, FootprintCandle, FootprintClusterLevel } from '../types/market';

function makeLevel(
  priceLevel: number,
  bidVolume: number,
  askVolume: number,
  tradeCount = 5,
): FootprintClusterLevel {
  return {
    priceLevel,
    bidVolume,
    askVolume,
    unclassifiedVolume: 0,
    delta: askVolume - bidVolume,
    totalVolume: bidVolume + askVolume,
    tradeCount,
    unclassifiedTradeCount: 0,
  };
}

describe('Footprint Pro Pack (Unfinished Business, Absorption, Exhaustion, LVN & Expanded Bar Stats)', () => {
  it('sanitizes Pro Pack settings with clean defaults and valid hex colors', () => {
    const def = sanitizeFootprintSettings();
    expect(def.showUnfinishedBusiness).toBe(false);
    expect(def.unfinishedBusinessColor).toBe('#A855F7');
    expect(def.showAbsorptionZones).toBe(false);
    expect(def.absorptionColor).toBe('#F97316');
    expect(def.showExhaustionPrints).toBe(false);
    expect(def.exhaustionColor).toBe('#06B6D4');
    expect(def.showSinglePrintNodes).toBe(false);
    expect(def.showBarMaxMinDelta).toBe(false);
    expect(def.showBarBuySellPct).toBe(false);
    expect(def.showBarDeltaPct).toBe(false);
    expect(def.showBarTradeCount).toBe(false);

    const custom = sanitizeFootprintSettings({
      showNakedPoc: true,
      showUnfinishedBusiness: true,
      unfinishedBusinessColor: '#c084fc',
      showAbsorptionZones: true,
      showExhaustionPrints: true,
      showSinglePrintNodes: true,
      showBarMaxMinDelta: true,
      showBarBuySellPct: true,
      showBarTradeCount: true,
      showBarDeltaPct: true,
    });
    // Exhaustion, nPOC, and Auction/UB overlays are permanently disabled even for legacy saved profiles
    expect(custom.showNakedPoc).toBe(false);
    expect(custom.showUnfinishedBusiness).toBe(false);
    expect(custom.unfinishedBusinessColor).toBe('#C084FC');
    expect(custom.showAbsorptionZones).toBe(false);
    expect(custom.showExhaustionPrints).toBe(false);
    expect(custom.showSinglePrintNodes).toBe(false);
    expect(custom.showBarMaxMinDelta).toBe(true);
    expect(custom.showBarBuySellPct).toBe(true);
    expect(custom.showBarTradeCount).toBe(true);
    expect(custom.showBarDeltaPct).toBe(true);
  });

  it('detects Unfinished Business extremes and mitigates them only when future bars sweep beyond the extreme', () => {
    const baseMs = 1700000000000;
    const levels: FootprintClusterLevel[] = [
      makeLevel(100, 12, 8), // Unfinished LOW (askVolume > 0 & bidVolume > 0)
      makeLevel(101, 20, 25),
      makeLevel(102, 6, 14), // Unfinished HIGH (bidVolume > 0 & askVolume > 0)
    ];

    const ubs = detectUnfinishedBusiness(levels, baseMs);
    expect(ubs).toHaveLength(2);
    expect(ubs[0]).toMatchObject({ extreme: 'LOW', price: 100, bidVolume: 12, askVolume: 8 });
    expect(ubs[1]).toMatchObject({ extreme: 'HIGH', price: 102, bidVolume: 6, askVolume: 14 });

    // Finished auction levels: 0 ask at low, 0 bid at high
    const finished = detectUnfinishedBusiness(
      [makeLevel(100, 12, 0), makeLevel(101, 20, 20), makeLevel(102, 0, 14)],
      baseMs,
    );
    expect(finished).toHaveLength(0);

    // Mitigation: Bar 1 sweeps 103 (> 102 HIGH -> mitigates HIGH), but low stays at 100.5 (> 100 LOW -> unmitigated LOW)
    const evaluated = evaluateMitigationAndNakedPocs({
      zones: [],
      pocs: [],
      unfinishedLevels: ubs,
      futureBars: [{ openTimeMs: baseMs + 60_000, high: 103, low: 100.5 }],
      tickStep: 1,
    });

    expect(evaluated.unfinishedLevels[0].isMitigated).toBe(false);
    expect(evaluated.unfinishedLevels[0].mitigatedAtMs).toBeNull();
    expect(evaluated.unfinishedLevels[1].isMitigated).toBe(true);
    expect(evaluated.unfinishedLevels[1].mitigatedAtMs).toBe(baseMs + 60_000);
  });

  it('detects Absorption, Exhaustion Prints, Single-Print LVNs, and expanded bar metrics (Max/Min Delta, B%/S%, COT Δ%)', () => {
    const candleOpenMs = 1700000000000;
    // Avg volume ~ 100: top heavy passive sell absorption at 104, low-volume node at 101, tapering exhaustion at bottom
    const levels: FootprintClusterLevel[] = [
      makeLevel(100, 10, 5, 2), // total 15 (bottom taper)
      makeLevel(101, 15, 20, 3), // total 35
      makeLevel(102, 80, 70, 15), // total 150 (flanks 103)
      makeLevel(103, 10, 10, 2), // total 20 -> LVN single print! (<= 0.28 * avg, neighbors >= 0.85 * avg)
      makeLevel(104, 100, 80, 18), // total 180 (flanks 103)
      makeLevel(105, 80, 220, 30), // total 300 -> Heavy aggressive Ask hitting passive sell wall at top!
    ];
    // Recompute delta cleanly:
    // 100: -5, 101: +5, 102: -10, 103: 0, 104: -20, 105: +140? Make bar overall bearish for top Sell Absorption:
    levels[1] = makeLevel(101, 120, 20, 10); // heavy net selling inside lower body so candleDelta < 0
    levels[2] = makeLevel(102, 110, 40, 12);
    levels[4] = makeLevel(104, 130, 50, 14);

    const candle: FootprintCandle = {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs,
      tickSize: 1,
      captureStartMs: candleOpenMs,
      lastTradeMs: candleOpenMs + 59_000,
      totalBidVolume: 560,
      totalAskVolume: 355,
      totalUnclassifiedVolume: 0,
      candleDelta: -205,
      totalVolume: 915,
      tradeCount: 70,
      unclassifiedTradeCount: 0,
      provenance: 'BINANCE_SPOT_LIVE_WS',
      aggressorClassification: 'EXACT_AGGRESSOR',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: candleOpenMs + 60_000,
      levels,
    };

    const metrics = computeCandleOrderFlowMetrics(candle, {
      tickStep: 1,
      ohlcIsBearish: true,
    });

    expect(metrics.auctionSignals.some((s) => s.kind === 'ABSORPTION' && s.side === 'SELL' && s.priceLevel === 105)).toBe(true);
    expect(metrics.auctionSignals.some((s) => s.kind === 'EXHAUSTION' && s.side === 'BUY' && s.priceLevel === 100)).toBe(true);
    expect(metrics.auctionSignals.some((s) => s.kind === 'SINGLE_PRINT' && s.priceLevel === 103)).toBe(true);
    expect(metrics.maxDelta).toBeGreaterThanOrEqual(0);
    expect(metrics.minDelta).toBeLessThanOrEqual(metrics.candleDelta);
    expect(metrics.buyPct + metrics.sellPct).toBe(100);
    expect(metrics.deltaPct).toBe(Math.round((metrics.candleDelta / metrics.totalVolume) * 100));
    expect(metrics.tradeCount).toBe(70);

    // Also test top tapering exhaustion directly
    const exhTop = detectAuctionSignals({
      sortedLevels: [
        makeLevel(100, 50, 50),
        makeLevel(101, 40, 60),
        makeLevel(102, 20, 30),
        makeLevel(103, 0, 8),
      ],
      totalVolume: 258,
      candleDelta: 48,
      candleOpenMs,
      isBearishClose: false,
    });
    expect(exhTop.some((s) => s.kind === 'EXHAUSTION' && s.side === 'SELL' && s.priceLevel === 103)).toBe(true);
  });

  it('renders expanded bar stats & auction overlays on canvas and exposes Pro controls in HUD popover', () => {
    const candleOpenMs = 1700000000000;
    const fillTextSpy = vi.fn();
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          setTransform: vi.fn(),
          clearRect: vi.fn(),
          fillRect: vi.fn(),
          strokeRect: vi.fn(),
          beginPath: vi.fn(),
          rect: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          stroke: vi.fn(),
          setLineDash: vi.fn(),
          save: vi.fn(),
          restore: vi.fn(),
          fillText: fillTextSpy,
          measureText: (t: string) => ({ width: t.length * 6 }),
        }) as unknown as CanvasRenderingContext2D,
    );

    const ohlc: CanonicalCandle[] = [
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        productType: 'SPOT',
        timeframe: '1m',
        openTimeMs: candleOpenMs,
        open: 104,
        high: 105,
        low: 100,
        close: 101,
        volume: 800,
        isComplete: true,
        source: 'LIVE_WS',
        ingestedAt: new Date(candleOpenMs).toISOString(),
      },
    ];

    const fpCandle: FootprintCandle = {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs,
      tickSize: 1,
      captureStartMs: candleOpenMs,
      lastTradeMs: candleOpenMs + 59_000,
      totalBidVolume: 480,
      totalAskVolume: 335,
      totalUnclassifiedVolume: 0,
      candleDelta: -145,
      totalVolume: 815,
      tradeCount: 45,
      unclassifiedTradeCount: 0,
      provenance: 'BINANCE_SPOT_LIVE_WS',
      aggressorClassification: 'EXACT_AGGRESSOR',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: candleOpenMs + 60_000,
      levels: [
        makeLevel(100, 10, 5, 2),
        makeLevel(101, 100, 30, 8),
        makeLevel(102, 120, 60, 10),
        makeLevel(103, 5, 5, 1),
        makeLevel(104, 150, 35, 10),
        makeLevel(105, 95, 200, 14),
      ],
    };

    const ref = React.createRef<FootprintCanvasHandle>();
    const onUpdateSettings = vi.fn();
    const mockController = {
      getIsDisposed: () => false,
      getBarSpacing: () => 80,
      getValidCandles: () => ohlc,
      getPriceCoordinateMapper: () => ({
        priceToChartY: (p: number) => 400 - (p - 100) * 30,
      }),
      priceToCoordinate: (p: number) => 400 - (p - 100) * 30,
      timeToCoordinate: () => 200,
      subscribeVisibleRangeChange: () => () => {},
    } as never;

    render(
      <FootprintCanvasOverlay
        ref={ref}
        controllerRef={{ current: mockController }}
        plotBounds={{ left: 0, top: 0, width: 900, height: 600 }}
        active
        instrument={null}
        selectedSymbol="BTCUSDT"
        timeframe="1m"
        settings={{
          ...DEFAULT_FOOTPRINT_SETTINGS,
          showBarTradeCount: true,
          showBarMaxMinDelta: true,
          showBarBuySellPct: true,
          showBarDeltaPct: true,
          showAbsorptionZones: true,
          showExhaustionPrints: true,
          showSinglePrintNodes: true,
          showUnfinishedBusiness: true,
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
        summaryCandle={fpCandle}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={vi.fn()}
        onToggleFootprintOff={vi.fn()}
      />,
    );

    ref.current?.setCandles([fpCandle]);
    ref.current?.requestDraw();

    const drawnTexts = fillTextSpy.mock.calls.map((c) => String(c[0]));
    expect(drawnTexts.some((t) => t.startsWith('MΔ:'))).toBe(true);
    expect(drawnTexts.some((t) => t.startsWith('B/S:'))).toBe(true);
    expect(drawnTexts.some((t) => t.startsWith('Δ%:'))).toBe(true);
    expect(drawnTexts.some((t) => t.startsWith('T:'))).toBe(true);
    // Exhaustion, nPOC, and Unfinished Auction overlays must NOT draw on the Footprint chart
    expect(drawnTexts.some((t) => t === 'ABS')).toBe(false);
    expect(drawnTexts.some((t) => t === 'EXH')).toBe(false);
    expect(drawnTexts.some((t) => t === 'LVN')).toBe(false);
    expect(drawnTexts.some((t) => t.startsWith('nPOC'))).toBe(false);
    expect(drawnTexts.some((t) => t.startsWith('UB '))).toBe(false);

    // Open HUD settings and verify compact dropdowns + streamlined core controls
    fireEvent.click(screen.getByTestId('footprint-controls-btn'));
    expect(screen.getByTestId('footprint-auction-signals-card')).toBeInTheDocument();

    // Quick Preset & Footprint Mode are compact dropdowns
    const presetSelect = screen.getByTestId('footprint-preset-select') as HTMLSelectElement;
    expect(presetSelect.tagName).toBe('SELECT');
    fireEvent.change(presetSelect, { target: { value: 'volume-delta-pro' } });
    expect(onUpdateSettings).toHaveBeenCalledWith(expect.objectContaining({ styleMode: 'volume-delta' }));

    const modeSelect = screen.getByTestId('footprint-style-mode-select') as HTMLSelectElement;
    expect(modeSelect.tagName).toBe('SELECT');
    fireEvent.change(modeSelect, { target: { value: 'profile-bid-ask' } });
    expect(onUpdateSettings).toHaveBeenCalledWith({ styleMode: 'profile-bid-ask' });

    fireEvent.click(screen.getByTestId('footprint-toggle-bar-maxmin-delta'));
    expect(onUpdateSettings).toHaveBeenCalledWith({ showBarMaxMinDelta: false });

    // Removed toggles (Exhaustion / Absorption / Single-Print / nPOC / Unfinished Auction) must stay absent
    expect(screen.queryByTestId('footprint-toggle-absorption')).not.toBeInTheDocument();
    expect(screen.queryByTestId('footprint-toggle-exhaustion')).not.toBeInTheDocument();
    expect(screen.queryByTestId('footprint-toggle-single-print')).not.toBeInTheDocument();
    expect(screen.queryByTestId('footprint-toggle-naked-poc')).not.toBeInTheDocument();
    expect(screen.queryByTestId('footprint-toggle-unfinished-business')).not.toBeInTheDocument();

    getContextSpy.mockRestore();
  });
});
