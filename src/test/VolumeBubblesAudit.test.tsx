import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  CandlestickChartController,
  alignBubbleBucketOpenMs,
  computeAdaptiveBubbleFloors,
  computeAdaptivePriceStep,
  computeVolumeBubbles,
  declutterAndPositionBubbles,
  mergeInstitutionalLiveSweeps,
  resolveBubbleScreenXY,
  type BubbleCandidate,
  type PersistedLargeOrderBubble,
  type StoredBubbleTrade,
} from '../chart-engine';
import { VolumeBubblesOverlay } from '../components/chart/VolumeBubblesOverlay';
import {
  drawBubblesToCanvas,
  getCanvasRenderedBubbles,
  shouldShowSplitDeltaRing,
} from '../components/chart/bubble-layout';
import { backendClient } from '../services/backend-client';
import { DEFAULT_CHART_SETTINGS, useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, FootprintCandle, Instrument, TimeSalesTradeRecord } from '../types/market';

const BASE_MS = Date.UTC(2026, 11, 14, 9, 0, 0);

function makeCandle(
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
  overrides: Partial<CanonicalCandle> = {},
): CanonicalCandle {
  return {
    instrumentId: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTimeMs,
    open,
    high,
    low,
    close,
    volume,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: new Date(openTimeMs).toISOString(),
    ...overrides,
  };
}

function makeTrade(
  id: string,
  timestampMs: number,
  price: number,
  quantity: number,
  side: 'BUY' | 'SELL',
  instrumentId = 'BINANCE:SPOT:BTCUSDT',
  symbol = 'BTCUSDT',
): TimeSalesTradeRecord {
  return {
    tradeId: id,
    hasExplicitTradeId: true,
    instrumentId,
    symbol,
    provider: 'BINANCE',
    productType: 'SPOT',
    timestampMs,
    receiveTimestampMs: timestampMs,
    price,
    quantity,
    aggressorSide: side,
    isOutOfOrder: false,
    isDelayed: false,
    source: 'REST',
  };
}

describe('Volume Bubbles Deep Audit & Hardening Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as { insiderview?: unknown }).insiderview;
    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      isReplayActive: false,
      connectionState: 'CONNECTED',
      chartSettings: {
        ...DEFAULT_CHART_SETTINGS,
        showLargeOrderBubbles: true,
        bigTradesMinQty: 0,
        bigTradesMaxQty: 0,
        bigTradesMinNotional: 0,
        bigTradesAggregationMs: 0,
        bigTradesMinRadius: 10,
        bigTradesMaxRadius: 22,
        priceScaleMode: 'regular',
        logScale: false,
        autoScale: true,
      },
    });
  });

  it('clamps extreme outlier radii via robust P95 sqrt scaling, survives zero/NaN edge cases, and detects multi-regime open + midday spikes', () => {
    // 1. Extreme 10,000x outlier must clamp strictly to maxRadius without flattening mid-tier institutional prints to minRadius
    const singleCandle = [makeCandle(BASE_MS, 50_000, 50_500, 49_500, 50_200, 100)];
    const candidateSizes = [0.05, 0.1, 0.25, 0.4, 0.6, 0.8, 1.0, 500.0]; // 10,000x outlier!
    const candidates: BubbleCandidate[] = candidateSizes.map((qty, idx) => ({
      key: `c-${idx}`,
      side: idx % 2 === 0 ? 'BUY' : 'SELL',
      qty,
      price: 50_000 + idx * 10,
      timestampMs: BASE_MS + idx * 1_000,
      tooltip: `qty=${qty}`,
    }));

    const positioned = declutterAndPositionBubbles(candidates, {
      candles: singleCandle,
      controller: {
        timeToCoordinate: () => 200,
        priceToCoordinate: (p) => 400 - (p - 49_500) * 0.2,
      },
      plotBounds: { width: 900, height: 500 },
      minQty: 0,
      sizeMode: 'proportional',
      minRadius: 10,
      maxRadius: 22,
    });

    expect(positioned).toHaveLength(candidateSizes.length);
    const byKey = new Map(positioned.map((b) => [b.key, b]));
    for (const b of positioned) {
      expect(Number.isFinite(b.x)).toBe(true);
      expect(Number.isFinite(b.y)).toBe(true);
      expect(Number.isFinite(b.radius)).toBe(true);
      expect(b.radius).toBeGreaterThanOrEqual(10);
      expect(b.radius).toBeLessThanOrEqual(22);
    }
    // Outlier clamps cleanly to 22; mid-tier fractional BTC print (0.4 BTC) stays clearly differentiated above minRadius (10)!
    expect(byKey.get('c-7')!.radius).toBe(22);
    expect(byKey.get('c-3')!.radius).toBeGreaterThan(14);
    expect(byKey.get('c-3')!.radius).toBeLessThan(22);

    // 2. Zero-volume, empty, single-bar, negative/NaN prices and NaN radii produce zero NaN/Infinity
    const emptyRes = computeVolumeBubbles({
      candles: [],
      timeframe: '1m',
      liveTrades: [],
      persistedLargeOrders: [],
      minQty: 0,
      minNotional: 0,
      lookbackDays: 30,
      aggregationMs: 0,
      replayCutoffMs: null,
      isInrMarket: false,
      currencySymbol: '$',
      nowMs: BASE_MS,
    });
    expect(emptyRes.candidates).toEqual([]);

    const zeroVolCandles = Array.from({ length: 30 }, (_, i) =>
      makeCandle(BASE_MS + i * 60_000, 100, 102, 99, 101, 0),
    );
    const zeroRes = computeVolumeBubbles({
      candles: zeroVolCandles,
      timeframe: '1m',
      liveTrades: [],
      persistedLargeOrders: [],
      minQty: 0,
      minNotional: 0,
      lookbackDays: 30,
      aggregationMs: 0,
      replayCutoffMs: null,
      isInrMarket: false,
      currencySymbol: '$',
      nowMs: BASE_MS + 30 * 60_000,
    });
    expect(zeroRes.candidates).toEqual([]);

    // Non-positive price must return null safely in resolveBubbleScreenXY (crucial for LOG scale)
    expect(
      resolveBubbleScreenXY(
        { timeToCoordinate: () => 100, priceToCoordinate: () => 200 },
        singleCandle,
        { width: 800, height: 400 },
        BASE_MS,
        0,
      ),
    ).toBeNull();
    expect(
      resolveBubbleScreenXY(
        { timeToCoordinate: () => 100, priceToCoordinate: () => 200 },
        singleCandle,
        { width: 800, height: 400 },
        BASE_MS,
        -50,
      ),
    ).toBeNull();

    // NaN minRadius / maxRadius fallback safely
    const nanRadPos = declutterAndPositionBubbles([candidates[0]], {
      candles: singleCandle,
      controller: null,
      plotBounds: { width: 800, height: 400 },
      minQty: 0,
      minRadius: Number.NaN,
      maxRadius: Number.POSITIVE_INFINITY,
    });
    expect(nanRadPos).toHaveLength(1);
    expect(Number.isFinite(nanRadPos[0].radius)).toBe(true);

    // 3. Session-adaptive rolling threshold detects BOTH 9:15 AM high-vol open spike AND 12:30 PM midday institutional spike
    const multiRegimeCandles: CanonicalCandle[] = Array.from({ length: 120 }, (_, i) => {
      const isOpenSession = i < 40;
      const baseVol = isOpenSession ? 1_000 : 120; // Open is ~8.3x midday baseline
      let vol = baseVol;
      if (i === 12) vol = 3_800; // Morning open whale print (3.8x open baseline)
      if (i === 85) vol = 750; // Midday institutional block (6.25x midday baseline, yet < open average 1000!)
      return makeCandle(
        BASE_MS + i * 60_000,
        1_000,
        1_015,
        990,
        i === 85 ? 1_012 : 1_005,
        vol,
        {
          instrumentId: 'FYERS:STOCK:RELIANCE',
          symbol: 'RELIANCE',
          buyVolume: vol * 0.75,
          sellVolume: vol * 0.25,
        },
      );
    });

    const adaptiveRes = computeVolumeBubbles({
      candles: multiRegimeCandles,
      timeframe: '1m',
      liveTrades: [],
      persistedLargeOrders: [],
      minQty: 0,
      minNotional: 0,
      lookbackDays: 30,
      aggregationMs: 0,
      replayCutoffMs: null,
      isInrMarket: true,
      currencySymbol: '₹',
      nowMs: BASE_MS + 120 * 60_000,
    });

    const detectedTs = new Set(adaptiveRes.candidates.map((c) => c.timestampMs));
    expect(detectedTs.has(multiRegimeCandles[12].openTimeMs)).toBe(true); // 9:15 AM open spike
    expect(detectedTs.has(multiRegimeCandles[85].openTimeMs)).toBe(true); // 12:30 PM midday institutional print
  });

  it('re-projects Volume Bubbles within sub-pixel tolerance when toggling Normal -> Logarithmic -> Percentage scales', async () => {
    vi.spyOn(backendClient, 'fetchLargeOrders').mockResolvedValue({ count: 0, events: [] });
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 0,
      trades: [],
    });

    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 900, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 500, configurable: true });
    document.body.appendChild(container);

    const controller = new CandlestickChartController({
      container,
      settings: { ...DEFAULT_CHART_SETTINGS, scaleMarginTop: 0, scaleMarginBottom: 0 },
    });

    const candles = [
      makeCandle(BASE_MS, 100, 120, 100, 115, 20),
      makeCandle(BASE_MS + 60_000, 115, 550, 110, 500, 40),
      makeCandle(BASE_MS + 120_000, 500, 1_000, 450, 950, 35),
    ];
    controller.setCandles(candles);

    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(candles[1].openTimeMs, {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: candles[1].openTimeMs,
      tickSize: 1,
      captureStartMs: candles[1].openTimeMs,
      lastTradeMs: candles[1].openTimeMs + 30_000,
      totalBidVolume: 20,
      totalAskVolume: 180,
      totalUnclassifiedVolume: 0,
      candleDelta: 160,
      totalVolume: 200,
      tradeCount: 25,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE',
      aggressorClassification: 'EXACT',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: candles[1].openTimeMs + 30_000,
      levels: [
        {
          priceLevel: 500,
          bidVolume: 20,
          askVolume: 180,
          unclassifiedVolume: 0,
          delta: 160,
          totalVolume: 200,
          tradeCount: 25,
          unclassifiedTradeCount: 0,
        },
      ],
    });

    useAppStore.setState({
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
        bigTradesMinQty: 50,
        priceScaleMode: 'regular',
        logScale: false,
      },
    });

    const { unmount } = render(
      <VolumeBubblesOverlay
        controllerRef={{ current: controller }}
        plotBounds={{ left: 0, top: 0, width: 820, height: 470 }}
        candles={candles}
        footprintCandlesMapRef={{ current: fpMap }}
        instrument={null}
        selectedSymbol="BTCUSDT"
        timeframe="1m"
        svgTick={1}
      />,
    );

    // 1. Normal scale projection on HiDPI canvas
    const expectedLinearY = controller.priceToCoordinate(500)!;
    const overlayCanvas = await screen.findByTestId('volume-bubbles-overlay');
    expect(overlayCanvas.tagName).toBe('CANVAS');
    expect(overlayCanvas.getAttribute('data-renderer')).toBe('canvas');
    const getFirstBubbleY = () => getCanvasRenderedBubbles(overlayCanvas)[0]?.y ?? Number.NaN;
    expect(Math.abs(getFirstBubbleY() - expectedLinearY)).toBeLessThan(0.05);

    // 2. Toggle to Logarithmic scale -> controller.applySettings notifies VolumeBubblesOverlay directly
    act(() => {
      controller.applySettings({ priceScaleMode: 'logarithmic', logScale: true });
      useAppStore.getState().updateChartSettings({ priceScaleMode: 'logarithmic', logScale: true });
    });
    const expectedLogY = controller.priceToCoordinate(500)!;
    expect(expectedLogY).toBeLessThan(expectedLinearY - 15);
    expect(Math.abs(getFirstBubbleY() - expectedLogY)).toBeLessThan(0.05);

    // 3. Toggle to Percentage scale -> bubble re-projects cleanly back to percentage scale Y
    act(() => {
      controller.applySettings({ priceScaleMode: 'percentage', logScale: false });
      useAppStore.getState().updateChartSettings({ priceScaleMode: 'percentage', logScale: false });
    });
    const expectedPctY = controller.priceToCoordinate(500)!;
    expect(Math.abs(getFirstBubbleY() - expectedPctY)).toBeLessThan(0.05);

    unmount();
    controller.dispose();
    container.remove();
  });

  it('aligns Forex/CFD 4h bubbles to NY 17:00 DST-aware rollover buckets and clears stale bubbles immediately on symbol switch', async () => {
    // 1. Winter EST (Dec 2026): NY 17:00 rollover = 22:00 UTC -> 4h buckets at 22, 02, 06, 10, 14, 18 UTC (NOT 00, 04, 08!)
    const winterTradeMs = Date.UTC(2026, 11, 14, 5, 30, 0); // 05:30 UTC falls in 02:00-06:00 NY-aligned 4h bar!
    const expectedWinter4hOpen = Date.UTC(2026, 11, 14, 2, 0, 0);
    expect(
      alignBubbleBucketOpenMs(winterTradeMs, '4h', {
        symbol: 'XAUUSD',
        provider: 'EXNESS',
        instrumentId: 'EXNESS:METALS:XAUUSD',
        assetCategory: 'METALS',
      }),
    ).toBe(expectedWinter4hOpen);

    // Summer EDT (July 2026): NY 17:00 rollover = 21:00 UTC -> 4h buckets at 21, 01, 05, 09, 13, 17 UTC
    const summerTradeMs = Date.UTC(2026, 6, 14, 4, 30, 0); // 04:30 UTC falls in 01:00-05:00 NY-aligned 4h bar!
    const expectedSummer4hOpen = Date.UTC(2026, 6, 14, 1, 0, 0);
    expect(
      alignBubbleBucketOpenMs(summerTradeMs, '4h', {
        symbol: 'EURUSD',
        provider: 'EXNESS',
        instrumentId: 'EXNESS:FOREX:EURUSD',
        assetCategory: 'FOREX',
      }),
    ).toBe(expectedSummer4hOpen);

    // resolveBubbleScreenXY uses NY-aligned 4h open for newly rolled live CFD bar past lastOpenMs
    const seenRequestedSecs: number[] = [];
    const pos = resolveBubbleScreenXY(
      {
        timeToCoordinate: (sec) => {
          seenRequestedSecs.push(sec);
          return sec === expectedWinter4hOpen / 1000 ? 440 : null;
        },
        priceToCoordinate: () => 220,
      },
      [
        makeCandle(Date.UTC(2026, 11, 13, 18, 0, 0), 2600, 2610, 2595, 2605, 100, { timeframe: '4h' }),
        makeCandle(Date.UTC(2026, 11, 13, 22, 0, 0), 2605, 2615, 2600, 2612, 120, { timeframe: '4h' }),
      ],
      { width: 900, height: 500 },
      winterTradeMs,
      2610,
      4 * 3_600_000,
      false,
      {
        timeframe: '4h',
        marketContext: {
          symbol: 'XAUUSD',
          provider: 'EXNESS',
          instrumentId: 'EXNESS:METALS:XAUUSD',
          assetCategory: 'METALS',
        },
      },
    );
    expect(pos).toEqual({ x: 440, y: 220 });
    expect(seenRequestedSecs).toContain(expectedWinter4hOpen / 1000);

    // 2. Symbol switch immediately drops old-symbol bubbles with ZERO stale-frame bleed
    const btcInst: Instrument = {
      id: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      displayName: 'BTC/USDT',
      assetCategory: 'CRYPTO',
      baseCurrency: 'BTC',
      quoteCurrency: 'USDT',
      dataProvider: 'BINANCE',
      productType: 'SPOT',
      pricePrecision: 2,
      pipSize: 0.01,
      isActive: true,
      feedStatus: 'ACTIVE',
    };
    const ethInst: Instrument = {
      ...btcInst,
      id: 'BINANCE:SPOT:ETHUSDT',
      symbol: 'ETHUSDT',
      displayName: 'ETH/USDT',
      baseCurrency: 'ETH',
    };

    vi.spyOn(backendClient, 'fetchLargeOrders').mockImplementation(async (params) => {
      if (params?.instrumentId === btcInst.id) {
        return {
          count: 1,
          events: [
            {
              eventId: 'btc-whale-999',
              instrumentId: btcInst.id,
              symbol: 'BTCUSDT',
              provider: 'BINANCE',
              timestampMs: BASE_MS + 60_000,
              price: 90_000,
              qty: 7.5,
              notionalValue: 675_000,
              side: 'BUY',
            },
          ],
        };
      }
      return { count: 0, events: [] };
    });
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: btcInst.id,
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 0,
      trades: [],
    });

    const btcCandles = [
      makeCandle(BASE_MS, 89_800, 90_200, 89_700, 90_000, 10),
      makeCandle(BASE_MS + 60_000, 90_000, 90_300, 89_900, 90_100, 10),
    ];
    const ethCandles = [
      makeCandle(BASE_MS, 3_200, 3_220, 3_190, 3_210, 10, { instrumentId: ethInst.id, symbol: 'ETHUSDT' }),
      makeCandle(BASE_MS + 60_000, 3_210, 3_230, 3_200, 3_220, 10, { instrumentId: ethInst.id, symbol: 'ETHUSDT' }),
    ];

    const controllerRef = {
      current: {
        timeToCoordinate: () => 220,
        priceToCoordinate: () => 240,
      } as never,
    };

    const { rerender } = render(
      <VolumeBubblesOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        candles={btcCandles}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={btcInst}
        selectedSymbol="BTCUSDT"
        timeframe="1m"
        svgTick={1}
      />,
    );

    const overlayCanvas = screen.getByTestId('volume-bubbles-overlay');
    await waitFor(() => {
      const rendered = getCanvasRenderedBubbles(overlayCanvas);
      expect(rendered.some((b) => b.isLivePrint && b.side === 'BUY' && b.label === '7.5')).toBe(true);
    });

    // Switch synchronously to ETHUSDT -> BTC whale bubble MUST vanish immediately (no stale render!)
    rerender(
      <VolumeBubblesOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        candles={ethCandles}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={ethInst}
        selectedSymbol="ETHUSDT"
        timeframe="1m"
        svgTick={2}
      />,
    );
    expect(getCanvasRenderedBubbles(overlayCanvas).some((b) => b.isLivePrint && b.side === 'BUY')).toBe(false);
  });

  it('enforces strict Bar Replay cutoff across live tape, persisted whales, footprint clusters, and fetch ranges', async () => {
    const replayCursorMs = BASE_MS + 2 * 60_000 + 59_999; // Bar index 2 inclusive
    const candles = Array.from({ length: 5 }, (_, i) =>
      makeCandle(BASE_MS + i * 60_000, 60_000, 60_100, 59_900, 60_050, i === 4 ? 5000 : 15),
    );

    const liveTrades: StoredBubbleTrade[] = [
      { key: 'past-live', trade: makeTrade('past-live', BASE_MS + 60_000 + 5_000, 60_040, 2.0, 'BUY') },
      { key: 'future-live', trade: makeTrade('future-live', BASE_MS + 3 * 60_000 + 5_000, 60_060, 10.0, 'SELL') },
    ];
    const persistedWhales: PersistedLargeOrderBubble[] = [
      { key: 'past-whale', side: 'BUY', qty: 3.0, price: 60_020, notionalValue: 180_060, timestampMs: BASE_MS + 2 * 60_000 },
      { key: 'future-whale', side: 'SELL', qty: 9.0, price: 60_080, notionalValue: 540_720, timestampMs: BASE_MS + 4 * 60_000 },
    ];
    const chartFpMap = new Map<number, FootprintCandle>();
    // Footprint cluster whose bar opened before cutoff but contains future trades past replayCursorMs
    chartFpMap.set(candles[2].openTimeMs, {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: candles[2].openTimeMs,
      tickSize: 1,
      captureStartMs: candles[2].openTimeMs,
      lastTradeMs: replayCursorMs + 120_000, // Future leak!
      totalBidVolume: 10,
      totalAskVolume: 300,
      totalUnclassifiedVolume: 0,
      candleDelta: 290,
      totalVolume: 310,
      tradeCount: 20,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE',
      aggressorClassification: 'EXACT',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: replayCursorMs + 120_000,
      levels: [
        {
          priceLevel: 60_045,
          bidVolume: 10,
          askVolume: 300,
          unclassifiedVolume: 0,
          delta: 290,
          totalVolume: 310,
          tradeCount: 20,
          unclassifiedTradeCount: 0,
        },
      ],
    });

    const engineRes = computeVolumeBubbles({
      candles,
      timeframe: '1m',
      liveTrades,
      persistedLargeOrders: persistedWhales,
      chartFpMap,
      minQty: 1,
      minNotional: 0,
      lookbackDays: 30,
      aggregationMs: 0,
      replayCutoffMs: replayCursorMs,
      isInrMarket: false,
      currencySymbol: '$',
      nowMs: BASE_MS + 10 * 60_000,
    });

    expect(engineRes.candidates.every((c) => c.timestampMs <= replayCursorMs)).toBe(true);
    expect(engineRes.candidates.some((c) => c.key === 'future-live')).toBe(false);
    expect(engineRes.candidates.some((c) => c.key === 'future-whale')).toBe(false);
    expect(engineRes.candidates.some((c) => c.source === 'FOOTPRINT_CLUSTER')).toBe(false);
    expect(engineRes.candidates.some((c) => c.key === 'past-whale')).toBe(true);

    // Overlay fetchLargeOrders MUST clamp endTimeMs <= replayCutoffMs (never + DAY_MS)
    const fetchLargeSpy = vi.spyOn(backendClient, 'fetchLargeOrders').mockResolvedValue({ count: 0, events: [] });
    useAppStore.setState({ isReplayActive: true });
    const replayCandles = candles.slice(0, 3);
    render(
      <VolumeBubblesOverlay
        controllerRef={{ current: { timeToCoordinate: () => 200, priceToCoordinate: () => 200 } as never }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 400 }}
        candles={replayCandles}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={null}
        selectedSymbol="BTCUSDT"
        timeframe="1m"
        svgTick={1}
      />,
    );

    await waitFor(() => {
      expect(fetchLargeSpy).toHaveBeenCalled();
    });
    const reqArgs = fetchLargeSpy.mock.calls[0]?.[0];
    expect(reqArgs?.endTimeMs).toBeLessThanOrEqual(replayCursorMs);
  });

  it('culls off-screen bubbles, caps dense zoomed-out blobs, and projects 5,000 bars well within 16ms budget', () => {
    const totalBars = 5_000;
    const candles5k: CanonicalCandle[] = Array.from({ length: totalBars }, (_, i) => {
      const price = 50_000 + Math.sin(i * 0.03) * 400;
      const isSpike = i % 15 === 0;
      return makeCandle(
        BASE_MS + i * 60_000,
        price,
        price + 30,
        price - 30,
        price + (i % 2 === 0 ? 15 : -15),
        isSpike ? 600 + (i % 7) * 50 : 20,
      );
    });

    // Build 600 dense candidates across 5,000 bars (many off-screen, many stacked on zoomed-out screen)
    const denseCandidates: BubbleCandidate[] = Array.from({ length: 600 }, (_, idx) => {
      const barIdx = Math.min(totalBars - 1, idx * 8);
      const bar = candles5k[barIdx];
      return {
        key: `dense-${idx}`,
        side: idx % 2 === 0 ? 'BUY' : 'SELL',
        qty: 100 + (idx % 50) * 20,
        price: bar.close,
        timestampMs: bar.openTimeMs,
        tooltip: `dense-${idx}`,
      };
    });

    // Simulate zoomed-in view showing only last 500 bars inside [0, 1000] px (first 4,500 bars are off-screen x < 0!)
    const firstVisibleSec = candles5k[4_500].openTimeMs / 1000;
    const t0 = performance.now();
    const visiblePositioned = declutterAndPositionBubbles(denseCandidates, {
      candles: candles5k,
      controller: {
        timeToCoordinate: (sec) => ((sec - firstVisibleSec) / 60) * 2,
        priceToCoordinate: (p) => 250 - (p - 50_000) * 0.2,
      },
      plotBounds: { width: 1000, height: 500 },
      minQty: 0,
      maxVisibleBubbles: 120,
    });
    const elapsedMs = performance.now() - t0;

    expect(visiblePositioned.length).toBeGreaterThan(0);
    expect(visiblePositioned.length).toBeLessThanOrEqual(120);
    // Every accepted bubble must be near/inside viewport (offscreen bars at x < -100 are strictly culled)
    expect(visiblePositioned.every((b) => b.x >= -100 && b.x <= 1100)).toBe(true);
    // Must stay far inside 16ms 60 FPS frame budget (allow generous 60ms CI headroom, typically < 2ms)
    expect(elapsedMs).toBeLessThan(60);

    // Simulate ultra-zoomed-out view packing ALL 600 candidates into a narrow 80px horizontal strip -> anti-blob cap prevents 600 stacked circles
    const zoomedOutPositioned = declutterAndPositionBubbles(denseCandidates, {
      candles: candles5k,
      controller: {
        timeToCoordinate: (sec) => 100 + ((sec - BASE_MS / 1000) / (totalBars * 60)) * 80,
        priceToCoordinate: () => 250,
      },
      plotBounds: { width: 1000, height: 500 },
      minQty: 0,
      maxVisibleBubbles: 180,
    });
    // Per-cell density cap keeps the 80px strip crisp instead of dumping 180 overlapping circles on top of each other
    expect(zoomedOutPositioned.length).toBeLessThanOrEqual(24);
  });

  it('merges multi-level Institutional Market Sweeps within 300ms, prevents chaining, and adapts auto floors by asset liquidity', () => {
    // 1. Multi-level institutional BUY sweep across 4 distinct price levels within 180ms -> 1 merged VWAP sweep bubble
    const sweepTrades = [
      { key: 's1', side: 'BUY' as const, qty: 1.0, price: 46_500, timestampMs: BASE_MS + 100 },
      { key: 's2', side: 'BUY' as const, qty: 1.5, price: 46_510, timestampMs: BASE_MS + 150 },
      { key: 's3', side: 'BUY' as const, qty: 2.0, price: 46_522, timestampMs: BASE_MS + 210 },
      { key: 's4', side: 'BUY' as const, qty: 0.5, price: 46_536, timestampMs: BASE_MS + 280 },
      // Separate trade 340ms after first fill (> 300ms total span cap) -> must NOT chain!
      { key: 's5', side: 'BUY' as const, qty: 1.0, price: 46_550, timestampMs: BASE_MS + 440 },
    ];
    const merged = mergeInstitutionalLiveSweeps(sweepTrades, 300);
    expect(merged).toHaveLength(2);
    expect(merged[0].isSweep).toBe(true);
    expect(merged[0].fillCount).toBe(4);
    expect(merged[0].priceLevelsSwept).toBe(4);
    expect(merged[0].qty).toBeCloseTo(5.0, 6);
    const expectedVwap = (1 * 46_500 + 1.5 * 46_510 + 2 * 46_522 + 0.5 * 46_536) / 5.0;
    expect(merged[0].price).toBeCloseTo(expectedVwap, 4);
    expect(merged[1].isSweep).toBe(false);
    expect(merged[1].key).toBe('s5');

    // Adaptive price step scales cleanly across asset prices (~4 bps snapped to 1/2/5*10^n)
    expect(computeAdaptivePriceStep(100_000)).toBe(50);
    expect(computeAdaptivePriceStep(46_100)).toBe(20);
    expect(computeAdaptivePriceStep(100)).toBeCloseTo(0.05, 6);

    // 2. Asset-Adaptive Auto Floor: mega-cap BTC scales UP to block $8K retail noise; small-cap alt scales DOWN to show $2.5K whales
    const megaBtcCandles = Array.from({ length: 30 }, (_, i) =>
      makeCandle(BASE_MS + i * 60_000, 60_000, 60_100, 59_900, 60_000, 50), // $3,000,000/min turnover
    );
    const smallAltCandles = Array.from({ length: 30 }, (_, i) =>
      makeCandle(BASE_MS + i * 60_000, 2.0, 2.05, 1.95, 2.0, 15_000, {
        instrumentId: 'BINANCE:SPOT:ALTUSDT',
        symbol: 'ALTUSDT',
      }), // $30,000/min turnover
    );
    const btcFloors = computeAdaptiveBubbleFloors(megaBtcCandles, '1m', false);
    const altFloors = computeAdaptiveBubbleFloors(smallAltCandles, '1m', false);
    expect(btcFloors.liveNotionalFloor).toBeGreaterThanOrEqual(100_000); // Blocks $8K retail noise on BTC!
    expect(altFloors.liveNotionalFloor).toBeLessThanOrEqual(2_000); // Surfaces $2.5K whales on small-cap alt!
    expect(altFloors.barNotionalFloor).toBeGreaterThanOrEqual(3_000);
    expect(altFloors.barNotionalFloor).toBeLessThan(btcFloors.barNotionalFloor);
  });

  it('computes Split Buy/Sell Delta Ratio, renders HiDPI DPR canvas with dashed estimated vs solid exact rings, and shows Split HUD on hover', async () => {
    // 1. Two-sided absorption OHLC spike (52% Buy / 48% Sell) vs exact Footprint dominant sweep (94% Buy)
    const candles = Array.from({ length: 24 }, (_, i) =>
      makeCandle(
        BASE_MS + i * 60_000,
        50_000,
        50_100,
        49_900,
        50_050,
        i === 10 ? 500 : 20,
        {
          buyVolume: i === 10 ? 260 : 10, // 52% Buy / 48% Sell absorption battle!
          sellVolume: i === 10 ? 240 : 10,
        },
      ),
    );

    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(candles[15].openTimeMs, {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: candles[15].openTimeMs,
      tickSize: 1,
      captureStartMs: candles[15].openTimeMs,
      lastTradeMs: candles[15].openTimeMs + 10_000,
      totalBidVolume: 12,
      totalAskVolume: 188,
      totalUnclassifiedVolume: 0,
      candleDelta: 176,
      totalVolume: 200,
      tradeCount: 20,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE',
      aggressorClassification: 'EXACT',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: candles[15].openTimeMs + 10_000,
      levels: [
        {
          priceLevel: 50_040,
          bidVolume: 12,
          askVolume: 188,
          unclassifiedVolume: 0,
          delta: 176,
          totalVolume: 200,
          tradeCount: 20,
          unclassifiedTradeCount: 0,
        },
      ],
    });

    const res = computeVolumeBubbles({
      candles,
      timeframe: '1m',
      liveTrades: [],
      persistedLargeOrders: [],
      chartFpMap: fpMap,
      minQty: 100,
      minNotional: 0,
      lookbackDays: 30,
      aggregationMs: 0,
      replayCutoffMs: null,
      isInrMarket: false,
      currencySymbol: '$',
      nowMs: BASE_MS + 25 * 60_000,
    });

    const absorptionOhlc = res.candidates.find((c) => c.source === 'OHLC_SPIKE');
    const exactFp = res.candidates.find((c) => c.source === 'FOOTPRINT_CLUSTER');
    expect(absorptionOhlc).toBeDefined();
    expect(absorptionOhlc!.isEstimated).toBe(true);
    expect(absorptionOhlc!.buyRatio).toBeCloseTo(0.52, 2);
    expect(absorptionOhlc!.tooltip).toContain('Split 52%B/48%S');

    expect(exactFp).toBeDefined();
    expect(exactFp!.isEstimated).toBe(false);
    expect(exactFp!.buyRatio).toBeCloseTo(0.94, 2);

    // 2. Verify HiDPI DPR scaling (1.5x) + dashed stroke for estimated vs solid for exact + split dual arcs
    const positioned = declutterAndPositionBubbles(res.candidates, {
      candles,
      controller: {
        timeToCoordinate: (sec) => 120 + (sec - BASE_MS / 1000) * 0.5,
        priceToCoordinate: (p) => 300 - (p - 49_900),
      },
      plotBounds: { width: 900, height: 500 },
      minQty: 100,
    });

    const posOhlc = positioned.find((b) => b.source === 'OHLC_SPIKE')!;
    const posFp = positioned.find((b) => b.source === 'FOOTPRINT_CLUSTER')!;
    expect(shouldShowSplitDeltaRing(posOhlc)).toBe(true);
    expect(shouldShowSplitDeltaRing(posFp)).toBe(false);

    const prevDpr = window.devicePixelRatio;
    Object.defineProperty(window, 'devicePixelRatio', { value: 1.5, configurable: true });
    try {
      const mockCanvas = document.createElement('canvas');
      const setLineDashCalls: number[][] = [];
      const arcCalls: Array<{ r: number; start: number; end: number }> = [];
      const mockCtx = {
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn((_x: number, _y: number, r: number, start: number, end: number) => {
          arcCalls.push({ r, start, end });
        }),
        fill: vi.fn(),
        stroke: vi.fn(),
        setLineDash: vi.fn((dash: number[]) => {
          setLineDashCalls.push([...dash]);
        }),
        strokeText: vi.fn(),
        fillText: vi.fn(),
        createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      };
      vi.spyOn(mockCanvas, 'getContext').mockReturnValue(mockCtx as unknown as CanvasRenderingContext2D);

      drawBubblesToCanvas(mockCanvas, { width: 900, height: 500 }, positioned, true, {
        shape: 'circle',
        whaleHighlight: true,
      });

      // HiDPI backing store strictly 900*1.5 = 1350 x 500*1.5 = 750
      expect(mockCanvas.width).toBe(1350);
      expect(mockCanvas.height).toBe(750);
      // Estimated OHLC bar spike uses dashed border; exact FP print uses solid border
      expect(setLineDashCalls.some((d) => d.length === 2 && d[0] > 0)).toBe(true);
      expect(setLineDashCalls.some((d) => d.length === 0)).toBe(true);
      // Split Buy/Sell ring emits partial arcs (not just full 2*PI circles!)
      expect(arcCalls.some((a) => Math.abs(a.end - a.start) < Math.PI * 1.9)).toBe(true);
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', { value: prevDpr, configurable: true });
    }

    // 3. Hovering over the 52/48 absorption bubble on the chart host displays the Split Buy/Sell HUD bar
    vi.spyOn(backendClient, 'fetchLargeOrders').mockResolvedValue({ count: 0, events: [] });
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 0,
      trades: [],
    });
    useAppStore.setState({
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
        bigTradesMinQty: 100,
      },
    });
    const { container } = render(
      <div data-testid="chart-host">
        <VolumeBubblesOverlay
          controllerRef={{
            current: {
              timeToCoordinate: (sec: number) => 120 + (sec - BASE_MS / 1000) * 0.5,
              priceToCoordinate: (p: number) => 300 - (p - 49_900),
            } as never,
          }}
          plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
          candles={candles}
          footprintCandlesMapRef={{ current: fpMap }}
          instrument={null}
          selectedSymbol="BTCUSDT"
          timeframe="1m"
          svgTick={1}
        />
      </div>,
    );

    const canvasEl = screen.getByTestId('volume-bubbles-overlay');
    vi.spyOn(canvasEl, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 900,
      bottom: 500,
      width: 900,
      height: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const targetBubble = getCanvasRenderedBubbles(canvasEl).find((b) => b.source === 'OHLC_SPIKE')!;
    expect(targetBubble).toBeDefined();

    fireEvent.mouseMove(container.querySelector('[data-testid="chart-host"]')!, {
      clientX: targetBubble.x,
      clientY: targetBubble.y,
    });

    const hud = await screen.findByTestId('bigtrade-hover-hud');
    expect(hud).toHaveTextContent('52% Buy');
    expect(hud).toHaveTextContent('48% Sell');
    expect(hud).toHaveTextContent('BAR SPIKE (EST)');
  });
});
