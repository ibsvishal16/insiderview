import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  FOOTPRINT_RENDERING_ENABLED,
  buildChartSeriesForType,
  computeCandleOrderFlowMetrics,
  detectDiagonalImbalances,
  formatFootprintCellVolume,
  groupFootprintLevelsByTickStep,
  mergeLiveFootprintUpdate,
  resolveEffectiveTickStep,
  resolveFootprintAvailabilityState,
  sanitizeFootprintSettings,
  snapPriceToTickStep,
} from '../chart-engine';
import { FootprintCanvasOverlay, type FootprintCanvasHandle } from '../components/chart/FootprintCanvasOverlay';
import { backendClient } from '../services/backend-client';
import {
  DEFAULT_INDICATORS,
  DEFAULT_WORKSPACE_LAYOUT,
  useAppStore,
} from '../store/useAppStore';
import type {
  CanonicalCandle,
  FootprintCandle,
  FootprintLiveUpdateEvent,
  Instrument,
} from '../types/market';

const CATALOG: Instrument[] = [
  {
    id: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether (Spot)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    productType: 'SPOT',
    providerSymbol: 'BTCUSDT',
    providerPair: 'B-BTC_USDT',
    pipSize: 0.01,
    pricePrecision: 2,
    quantityPrecision: 5,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
  {
    id: 'BINANCE:FUTURES:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether (Futures)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    productType: 'FUTURES',
    providerSymbol: 'BTCUSDT',
    providerPair: 'B-BTC_USDT',
    pipSize: 0.1,
    pricePrecision: 1,
    quantityPrecision: 3,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
  {
    id: 'EXNESS:FOREX:EURUSD',
    symbol: 'EURUSD',
    displayName: 'Euro / US Dollar',
    assetCategory: 'FOREX',
    baseCurrency: 'EUR',
    quoteCurrency: 'USD',
    dataProvider: 'EXNESS_API',
    productType: 'FOREX',
    pipSize: 0.0001,
    pricePrecision: 5,
    isActive: true,
    feedStatus: 'CATALOG_ONLY',
  },
];

function makeCandles(instrumentId: string, count = 25): CanonicalCandle[] {
  const baseMs = Date.UTC(2026, 10, 10, 12, 0, 0);
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < count; i++) {
    const base = 74000 + i * 5;
    out.push({
      instrumentId,
      symbol: 'BTCUSDT',
      productType: instrumentId.includes('FUTURES') ? 'FUTURES' : 'SPOT',
      timeframe: '1m',
      openTimeMs: baseMs + i * 60_000,
      open: base,
      high: base + 12,
      low: base - 8,
      close: base + 4,
      volume: 10 + i,
      isComplete: i < count - 1,
      source: 'BINANCE_SPOT_REST',
      ingestedAt: new Date(baseMs).toISOString(),
    });
  }
  return out;
}

describe('Phase 6.2 — Footprint Chart Rendering, Order-Flow Math & Live Validation', () => {
  beforeEach(() => {
    backendClient.invalidateCache();
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    useAppStore.setState({
      connectionState: 'CONNECTED',
      instruments: CATALOG,
      workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
      indicators: DEFAULT_INDICATORS.map((i) => ({ ...i, params: { ...i.params } })),
      drawings: [],
    });
  });

  it('computes accurate Bid/Ask, Delta, Total Volume, POC, Diagonal Imbalances, and unclassified isolation', () => {
    expect(FOOTPRINT_RENDERING_ENABLED).toBe(true);

    const fpCandle: FootprintCandle = {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: Date.UTC(2026, 10, 10, 12, 0, 0),
      tickSize: 1,
      captureStartMs: Date.UTC(2026, 10, 10, 12, 0, 1),
      lastTradeMs: Date.UTC(2026, 10, 10, 12, 0, 50),
      totalBidVolume: 8.5,
      totalAskVolume: 14.0,
      totalUnclassifiedVolume: 2.5,
      candleDelta: 5.5,
      totalVolume: 25.0,
      tradeCount: 22,
      unclassifiedTradeCount: 2,
      provenance: 'BINANCE_SPOT_LIVE_WS',
      aggressorClassification: 'PARTIAL_UNCLASSIFIED',
      completenessStatus: 'PARTIAL_LIVE_SESSION',
      isComplete: false,
      hasMissingData: false,
      updatedAtMs: 1000,
      levels: [
        {
          priceLevel: 74000,
          bidVolume: 1.0,
          askVolume: 0.5,
          unclassifiedVolume: 0,
          delta: -0.5,
          totalVolume: 1.5,
          tradeCount: 3,
          unclassifiedTradeCount: 0,
        },
        {
          priceLevel: 74001,
          bidVolume: 0.5,
          askVolume: 4.5, // Ask 4.5 >= 3.0 * Bid(74000=1.0) => Buy/Ask Imbalance!
          unclassifiedVolume: 2.5, // Unclassified isolated from Bid/Ask!
          delta: 4.0,
          totalVolume: 7.5, // Max total volume => POC!
          tradeCount: 9,
          unclassifiedTradeCount: 2,
        },
        {
          priceLevel: 74002,
          bidVolume: 6.0, // Bid 6.0 >= 3.0 * Ask(74003=1.0) => Sell/Bid Imbalance!
          askVolume: 8.0, // Ask 8.0 >= 3.0 * Bid(74001=0.5) => Buy/Ask Imbalance!
          unclassifiedVolume: 0,
          delta: 2.0,
          totalVolume: 14.0, // Actually 14.0 is max volume => POC!
          tradeCount: 7,
          unclassifiedTradeCount: 0,
        },
        {
          priceLevel: 74003,
          bidVolume: 1.0,
          askVolume: 1.0,
          unclassifiedVolume: 0,
          delta: 0,
          totalVolume: 2.0,
          tradeCount: 3,
          unclassifiedTradeCount: 0,
        },
      ],
    };

    const metrics = computeCandleOrderFlowMetrics(fpCandle, {
      tickStep: 1,
      imbalanceRatio: 3.0,
      imbalanceMinVolume: 0,
    });

    expect(metrics.totalBidVolume).toBe(8.5);
    expect(metrics.totalAskVolume).toBe(14.0);
    expect(metrics.totalUnclassifiedVolume).toBe(2.5);
    expect(metrics.candleDelta).toBe(5.5); // Ask 14 - Bid 8.5
    expect(metrics.totalVolume).toBe(25.0);
    expect(metrics.pocPriceLevel).toBe(74002);
    expect(metrics.hasUnclassified).toBe(true);
    expect(metrics.buyImbalanceCount).toBe(2); // 74001 and 74002
    expect(metrics.sellImbalanceCount).toBe(1); // 74002 vs 74003 ask

    // Higher threshold (e.g. 5.0x) excludes 74001 (4.5 / 1.0 = 4.5x < 5.0x)
    const strictImbalances = detectDiagonalImbalances(metrics.levels, 1, 5.0, 0);
    expect(strictImbalances.askImbalancePrices.has(74001)).toBe(false);
    expect(strictImbalances.askImbalancePrices.has(74002)).toBe(true); // 8.0 / 0.5 = 16x
    expect(strictImbalances.bidImbalancePrices.has(74002)).toBe(true); // 6.0 / 1.0 = 6x
  });

  it('snaps and groups levels cleanly to exact tick multiples and handles auto zoom tick step', () => {
    expect(snapPriceToTickStep(73693.59, 0.1)).toBe(73693.5);
    expect(snapPriceToTickStep(73693.99, 1)).toBe(73693);

    const grouped = groupFootprintLevelsByTickStep(
      [
        { priceLevel: 74000.1, bidVolume: 1, askVolume: 2, unclassifiedVolume: 0, delta: 1, totalVolume: 3, tradeCount: 1, unclassifiedTradeCount: 0 },
        { priceLevel: 74000.8, bidVolume: 3, askVolume: 1, unclassifiedVolume: 0.5, delta: -2, totalVolume: 4.5, tradeCount: 2, unclassifiedTradeCount: 1 },
        { priceLevel: 74001.2, bidVolume: 0, askVolume: 4, unclassifiedVolume: 0, delta: 4, totalVolume: 4, tradeCount: 1, unclassifiedTradeCount: 0 },
      ],
      1.0,
    );
    expect(grouped).toHaveLength(2);
    expect(grouped[0].priceLevel).toBe(74000);
    expect(grouped[0].bidVolume).toBe(4);
    expect(grouped[0].askVolume).toBe(3);
    expect(grouped[0].unclassifiedVolume).toBe(0.5);
    expect(grouped[0].delta).toBe(-1);
    expect(grouped[1].priceLevel).toBe(74001);

    // Auto tick step increases cleanly when 1x tick height is too small on zoomed-out chart
    const autoStep = resolveEffectiveTickStep({
      baseTickSize: 0.1,
      tickMultiplier: 'auto',
      referencePrice: 74000,
      minRowHeightPx: 14,
      priceToCoordinate: (p) => 500 - (p - 73900) * 1.5, // 1.5 px per $1 -> need >= $10 step for >= 14px
    });
    expect(autoStep).toBe(10);

    const exactStep = resolveEffectiveTickStep({
      baseTickSize: 0.1,
      tickMultiplier: 1,
      referencePrice: 74000,
      priceToCoordinate: (p) => 500 - (p - 73900) * 1.5,
    });
    expect(exactStep).toBe(0.1);

    // Manual Block Size snaps cleanly to tick grid
    expect(
      resolveEffectiveTickStep({
        baseTickSize: 0.1,
        tickMultiplier: 'auto',
        blockSizeMode: 'manual',
        manualBlockSize: 2.5,
      }),
    ).toBe(2.5);

    // ATR-based Block Size uses Wilder's ATR(14) * 1 by default (and custom multiplier/period)
    const atrCandles = makeCandles('BINANCE:SPOT:BTCUSDT', 25); // each bar TR = 20 -> ATR(14) = 20
    expect(
      resolveEffectiveTickStep({
        baseTickSize: 0.1,
        tickMultiplier: 'auto',
        blockSizeMode: 'atr',
        atrMultiplier: 1,
        atrPeriod: 14,
        candles: atrCandles,
      }),
    ).toBe(20);
    expect(
      resolveEffectiveTickStep({
        baseTickSize: 0.1,
        tickMultiplier: 'auto',
        blockSizeMode: 'atr',
        atrMultiplier: 0.5,
        atrPeriod: 7,
        candles: atrCandles,
      }),
    ).toBe(10);
  });

  it('merges live WS events without duplicates, respects Spot vs Futures isolation, and accepts out-of-order buckets', () => {
    const map = new Map<number, FootprintCandle>();
    const baseOpen = Date.UTC(2026, 10, 10, 12, 0, 0);

    const spotEvt: FootprintLiveUpdateEvent = {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: baseOpen,
      priceLevel: 74000,
      tickSize: 0.01,
      wasRollover: false,
      wasOutOfOrder: false,
      cluster: {
        priceLevel: 74000,
        bidVolume: 0,
        askVolume: 1.5,
        unclassifiedVolume: 0,
        delta: 1.5,
        totalVolume: 1.5,
        tradeCount: 1,
        unclassifiedTradeCount: 0,
      },
      candle: {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        timeframe: '1m',
        candleOpenMs: baseOpen,
        tickSize: 0.01,
        captureStartMs: baseOpen + 100,
        lastTradeMs: baseOpen + 100,
        totalBidVolume: 0,
        totalAskVolume: 1.5,
        totalUnclassifiedVolume: 0,
        candleDelta: 1.5,
        totalVolume: 1.5,
        tradeCount: 1,
        unclassifiedTradeCount: 0,
        provenance: 'BINANCE_SPOT_LIVE_WS',
        aggressorClassification: 'EXCHANGE_MAKER_FLAG',
        completenessStatus: 'PARTIAL_LIVE_SESSION',
        isComplete: false,
        hasMissingData: false,
        updatedAtMs: 2000,
        levels: [
          {
            priceLevel: 74000,
            bidVolume: 0,
            askVolume: 1.5,
            unclassifiedVolume: 0,
            delta: 1.5,
            totalVolume: 1.5,
            tradeCount: 1,
            unclassifiedTradeCount: 0,
          },
        ],
      },
    };

    expect(
      mergeLiveFootprintUpdate(map, spotEvt, {
        expectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        expectedTimeframe: '1m',
      }),
    ).toBe(true);
    expect(map.size).toBe(1);

    // Futures event rejected when isolated to Spot!
    expect(
      mergeLiveFootprintUpdate(
        map,
        {
          ...spotEvt,
          instrumentId: 'BINANCE:FUTURES:BTCUSDT',
          productType: 'FUTURES',
          candle: { ...spotEvt.candle, instrumentId: 'BINANCE:FUTURES:BTCUSDT', updatedAtMs: 3000 },
        },
        { expectedInstrumentId: 'BINANCE:SPOT:BTCUSDT', expectedTimeframe: '1m' },
      ),
    ).toBe(false);

    // Stale duplicate event ignored (updatedAtMs < existing 2000)
    expect(
      mergeLiveFootprintUpdate(
        map,
        { ...spotEvt, candle: { ...spotEvt.candle, updatedAtMs: 1500 } },
        { expectedInstrumentId: 'BINANCE:SPOT:BTCUSDT', expectedTimeframe: '1m' },
      ),
    ).toBe(false);

    // Out-of-order prior bucket accepted cleanly
    const priorOpen = baseOpen - 60_000;
    expect(
      mergeLiveFootprintUpdate(
        map,
        {
          ...spotEvt,
          candleOpenMs: priorOpen,
          wasOutOfOrder: true,
          candle: { ...spotEvt.candle, candleOpenMs: priorOpen, updatedAtMs: 2100 },
        },
        { expectedInstrumentId: 'BINANCE:SPOT:BTCUSDT', expectedTimeframe: '1m' },
      ),
    ).toBe(true);
    expect(map.size).toBe(2);
  });

  it('integrates Footprint mode with API loading, live WS updates, visual controls, Forex/empty states, zoom/pan, and candlestick return without regressions', async () => {
    const spotCandles = makeCandles('BINANCE:SPOT:BTCUSDT', 20);
    const futuresCandles = makeCandles('BINANCE:FUTURES:BTCUSDT', 20);
    const spotOpen = spotCandles[spotCandles.length - 1].openTimeMs;
    const futuresOpen = futuresCandles[futuresCandles.length - 1].openTimeMs;

    const spotFpCandle: FootprintCandle = {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: spotOpen,
      tickSize: 0.01,
      captureStartMs: spotOpen + 1000,
      lastTradeMs: spotOpen + 25000,
      totalBidVolume: 2.0,
      totalAskVolume: 6.5,
      totalUnclassifiedVolume: 0,
      candleDelta: 4.5,
      totalVolume: 8.5,
      tradeCount: 12,
      unclassifiedTradeCount: 0,
      provenance: 'BINANCE_SPOT_LIVE_WS',
      aggressorClassification: 'EXCHANGE_MAKER_FLAG',
      completenessStatus: 'PARTIAL_LIVE_SESSION',
      isComplete: false,
      hasMissingData: false,
      updatedAtMs: 5000,
      levels: [
        {
          priceLevel: 74095,
          bidVolume: 2.0,
          askVolume: 0.5,
          unclassifiedVolume: 0,
          delta: -1.5,
          totalVolume: 2.5,
          tradeCount: 4,
          unclassifiedTradeCount: 0,
        },
        {
          priceLevel: 74096,
          bidVolume: 0,
          askVolume: 6.0,
          unclassifiedVolume: 0,
          delta: 6.0,
          totalVolume: 6.0,
          tradeCount: 8,
          unclassifiedTradeCount: 0,
        },
      ],
    };

    const futuresGapFpCandle: FootprintCandle = {
      ...spotFpCandle,
      instrumentId: 'BINANCE:FUTURES:BTCUSDT',
      productType: 'FUTURES',
      candleOpenMs: futuresOpen,
      tickSize: 0.1,
      totalBidVolume: 10.0,
      totalAskVolume: 4.0,
      candleDelta: -6.0,
      totalVolume: 14.0,
      completenessStatus: 'PARTIAL_RECONNECT_GAP',
      hasMissingData: true,
    };

    let streamListener: ((event: { type: string; seq: number; timestampMs: number; payload: Record<string, unknown> }) => void) | null = null;
    const fpGetMock = vi.fn().mockImplementation(async (params: { instrumentId?: string; timeframe: string }) => {
      const id = (params.instrumentId || 'BINANCE:SPOT:BTCUSDT').toUpperCase();
      if (params.timeframe !== '1m') {
        return {
          instrumentId: id,
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: id.includes('FUTURES') ? 'FUTURES' : 'SPOT',
          timeframe: params.timeframe,
          tickSize: 0.01,
          count: 0,
          candles: [],
          hasData: false,
          historicalFootprintAvailable: false,
          aggressorMethod: 'EXCHANGE_MAKER_FLAG_ON_LIVE_CAPTURE',
          provenance: 'NO_CAPTURED_TRADES_YET',
          limitation: 'No historical Footprint replay.',
          availability: {
            instrumentId: id,
            timeframe: params.timeframe,
            hasCapturedFootprint: false,
            capturedCandleCount: 0,
            capturedClusterCount: 0,
            earliestCandleMs: null,
            latestCandleMs: null,
            retentionDays: 10,
            retentionCutoffMs: 0,
            historicalFootprintAvailable: false,
            historicalLimitation: 'No 10-day historical tick replay available.',
            requestedRangeHasMissingHistory: true,
            recordedGaps: [],
          },
        };
      }
      if (id === 'BINANCE:FUTURES:BTCUSDT') {
        return {
          instrumentId: id,
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'FUTURES',
          timeframe: '1m',
          tickSize: 0.1,
          count: 1,
          candles: [futuresGapFpCandle],
          hasData: true,
          historicalFootprintAvailable: false,
          aggressorMethod: 'EXCHANGE_MAKER_FLAG',
          provenance: 'BINANCE_FUTURES_LIVE_WS',
          limitation: 'No historical replay.',
          availability: {
            instrumentId: id,
            timeframe: '1m',
            hasCapturedFootprint: true,
            capturedCandleCount: 1,
            capturedClusterCount: 2,
            earliestCandleMs: futuresOpen,
            latestCandleMs: futuresOpen,
            retentionDays: 10,
            retentionCutoffMs: 0,
            historicalFootprintAvailable: false,
            historicalLimitation: 'No historical replay.',
            requestedRangeHasMissingHistory: true,
            recordedGaps: [],
          },
        };
      }
      return {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        timeframe: '1m',
        tickSize: 0.01,
        count: 1,
        candles: [spotFpCandle],
        hasData: true,
        historicalFootprintAvailable: false,
        aggressorMethod: 'EXCHANGE_MAKER_FLAG',
        provenance: 'BINANCE_SPOT_LIVE_WS',
        limitation: 'No historical replay.',
        availability: {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          timeframe: '1m',
          hasCapturedFootprint: true,
          capturedCandleCount: 1,
          capturedClusterCount: 2,
          earliestCandleMs: spotOpen,
          latestCandleMs: spotOpen,
          retentionDays: 10,
          retentionCutoffMs: 0,
          historicalFootprintAvailable: false,
          historicalLimitation: 'No historical replay.',
          requestedRangeHasMissingHistory: true,
          recordedGaps: [],
        },
      };
    });

    window.insiderview = {
      system: {
        getStatus: vi.fn().mockResolvedValue({
          state: 'CONNECTED',
          port: 55100,
          uptimeSeconds: 10,
          database: {
            connected: true,
            path: 'market.sqlite3',
            journalMode: 'wal',
            foreignKeys: true,
            schemaVersion: '4',
            instrumentCount: 3,
          },
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        }),
        getDiagnostics: vi.fn().mockResolvedValue({ status: 'healthy' }),
        onStatusChanged: () => () => {},
      },
      instruments: {
        list: vi.fn().mockResolvedValue({ count: CATALOG.length, instruments: CATALOG }),
      },
      candles: {
        get: vi.fn().mockImplementation(async (p: { instrumentId?: string; timeframe: string }) => {
          const isFut = (p.instrumentId || '').includes('FUTURES');
          return {
            instrumentId: isFut ? 'BINANCE:FUTURES:BTCUSDT' : 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            timeframe: p.timeframe,
            count: 20,
            candles: isFut ? futuresCandles : spotCandles,
            gaps: [],
          };
        }),
      },
      footprint: {
        get: fpGetMock,
        latest: vi.fn(),
        availability: vi.fn(),
      },
      stream: {
        subscribe: vi.fn().mockResolvedValue({ status: 'SUBSCRIBED', streamState: 'CONNECTED' }),
        unsubscribe: vi.fn().mockResolvedValue({ status: 'UNSUBSCRIBED' }),
        getStatus: vi.fn(),
        onEvent: (cb) => {
          streamListener = cb;
          return () => {
            streamListener = null;
          };
        },
      },
      auth: {
        getSession: vi.fn().mockResolvedValue({
          ok: true,
          authenticated: true,
          rememberMe: true,
          user: {
            id: 'user-fp',
            fullName: 'Footprint Tester',
            email: 'fp@insiderview.local',
            termsAcceptedAt: '2026-11-10T18:00:00Z',
            termsVersion: '1.0',
            isActive: true,
            createdAt: '2026-11-10T18:00:00Z',
            updatedAt: '2026-11-10T18:00:00Z',
            lastLoginAt: '2026-11-10T18:00:00Z',
            version: 1,
          },
          workspace: {},
        }),
        login: vi.fn(),
        register: vi.fn(),
        logout: vi.fn().mockResolvedValue({ ok: true }),
        importLegacyWorkspace: vi.fn(),
      },
      workspace: {
        getAll: vi.fn().mockResolvedValue({ userId: 'user-fp', settings: {} }),
        saveKey: vi.fn().mockResolvedValue({ ok: true, key: 'workspace_profile', version: 1 }),
      },
      settings: {
        get: vi.fn().mockResolvedValue({ key: 'chart_settings', exists: false, value: null, updatedAt: null }),
        set: vi.fn().mockResolvedValue({ key: 'chart_settings', value: {}, category: 'chart', updatedAt: 'now' }),
      },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        isMaximized: vi.fn().mockResolvedValue(false),
        close: vi.fn(),
      },
    };

    act(() => {
      useAppStore.getState().setAuthenticatedSession({
        authenticated: true,
        user: {
          id: 'user-fp',
          fullName: 'Footprint Tester',
          email: 'fp@insiderview.local',
          termsAcceptedAt: '2026-11-10T18:00:00Z',
          termsVersion: '1.0',
          isActive: true,
          createdAt: '2026-11-10T18:00:00Z',
          updatedAt: '2026-11-10T18:00:00Z',
          lastLoginAt: '2026-11-10T18:00:00Z',
          version: 1,
        },
      });
    });

    const { unmount } = render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    // Switch to 1m Spot and enable Footprint via Dropdown
    act(() => {
      useAppStore.getState().setActiveTimeframe('1m');
    });
    fireEvent.click(screen.getByTestId('chart-type-dropdown-btn'));
    fireEvent.click(screen.getByTestId('chart-type-menu-option-footprint'));

    await waitFor(() => {
      expect(screen.getByTestId('footprint-canvas-overlay')).toBeInTheDocument();
      expect(screen.getByTestId('footprint-metrics-readout')).toBeInTheDocument();
    });
    expect(fpGetMock).toHaveBeenCalledWith(
      expect.objectContaining({ instrumentId: 'BINANCE:SPOT:BTCUSDT', timeframe: '1m' }),
    );
    expect(screen.getByTestId('footprint-delta-value')).toHaveTextContent('+4.50');
    expect(screen.getByTestId('footprint-poc-value')).toHaveTextContent('POC 74096.00');

    // Push live WS Footprint update for Spot -> updates summary cleanly; Futures event must NOT pollute Spot!
    act(() => {
      streamListener?.({
        type: 'live_footprint_update',
        seq: 1,
        timestampMs: Date.now(),
        payload: {
          instrumentId: 'BINANCE:FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          productType: 'FUTURES',
          timeframe: '1m',
          candleOpenMs: spotOpen,
          priceLevel: 74097,
          tickSize: 0.1,
          wasRollover: false,
          wasOutOfOrder: false,
          cluster: { priceLevel: 74097, bidVolume: 50, askVolume: 0, unclassifiedVolume: 0, delta: -50, totalVolume: 50, tradeCount: 5, unclassifiedTradeCount: 0 },
          candle: { ...futuresGapFpCandle, updatedAtMs: 9999 },
        },
      });
    });
    expect(screen.getByTestId('footprint-delta-value')).toHaveTextContent('+4.50');

    act(() => {
      streamListener?.({
        type: 'live_footprint_update',
        seq: 2,
        timestampMs: Date.now(),
        payload: {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          productType: 'SPOT',
          timeframe: '1m',
          candleOpenMs: spotOpen,
          priceLevel: 74096,
          tickSize: 0.01,
          wasRollover: false,
          wasOutOfOrder: false,
          cluster: { priceLevel: 74096, bidVolume: 0, askVolume: 9.0, unclassifiedVolume: 0, delta: 9.0, totalVolume: 9.0, tradeCount: 10, unclassifiedTradeCount: 0 },
          candle: {
            ...spotFpCandle,
            totalAskVolume: 9.5,
            candleDelta: 7.5,
            totalVolume: 11.5,
            updatedAtMs: 7000,
            levels: [
              spotFpCandle.levels[0],
              { ...spotFpCandle.levels[1], askVolume: 9.0, delta: 9.0, totalVolume: 9.0 },
            ],
          },
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('footprint-delta-value')).toHaveTextContent('+7.50');
    });

    // Visual Controls popover toggling
    fireEvent.click(screen.getByTestId('footprint-controls-btn'));
    expect(screen.getByTestId('footprint-controls-popover')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('footprint-toggle-delta'));
    expect(screen.queryByTestId('footprint-delta-value')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('footprint-toggle-delta'));
    expect(screen.getByTestId('footprint-delta-value')).toBeInTheDocument();
    expect(useAppStore.getState().footprintSettings.styleMode).toBe('bid-ask');
    expect(useAppStore.getState().footprintSettings.clusterAlignment).toBe('right');
    fireEvent.click(screen.getByTestId('footprint-style-volume-btn'));
    expect(useAppStore.getState().footprintSettings.styleMode).toBe('volume');
    fireEvent.click(screen.getByTestId('footprint-style-delta-btn'));
    expect(useAppStore.getState().footprintSettings.styleMode).toBe('delta');
    fireEvent.click(screen.getByTestId('footprint-style-bidask-btn'));
    expect(useAppStore.getState().footprintSettings.styleMode).toBe('bid-ask');
    fireEvent.change(screen.getByTestId('footprint-poc-color-input'), { target: { value: '#38bdf8' } });
    fireEvent.change(screen.getByTestId('footprint-bid-imb-color-input'), { target: { value: '#e11d48' } });
    fireEvent.change(screen.getByTestId('footprint-ask-imb-color-input'), { target: { value: '#22c55e' } });
    expect(useAppStore.getState().footprintSettings.pocColor).toBe('#38BDF8');
    expect(useAppStore.getState().footprintSettings.bidImbalanceColor).toBe('#E11D48');
    expect(useAppStore.getState().footprintSettings.askImbalanceColor).toBe('#22C55E');
    fireEvent.change(screen.getByTestId('footprint-select-tick-step'), { target: { value: '10' } });
    fireEvent.click(screen.getByTestId('footprint-blocksize-manual-btn'));
    fireEvent.change(screen.getByTestId('footprint-manual-block-size-input'), { target: { value: '2.5' } });
    expect(useAppStore.getState().footprintSettings.blockSizeMode).toBe('manual');
    expect(useAppStore.getState().footprintSettings.manualBlockSize).toBe(2.5);

    fireEvent.click(screen.getByTestId('footprint-blocksize-atr-btn'));
    expect(useAppStore.getState().footprintSettings.blockSizeMode).toBe('atr');
    expect(useAppStore.getState().footprintSettings.atrMultiplier).toBe(1);
    expect(useAppStore.getState().footprintSettings.atrPeriod).toBe(14);
    expect(screen.getByTestId('footprint-controls-btn')).toHaveTextContent('');
    const atrMultEl = screen.getByTestId('footprint-atr-multiplier-input') as HTMLInputElement;
    const atrPeriodEl = screen.getByTestId('footprint-atr-period-input') as HTMLInputElement;
    expect(atrMultEl.type).toBe('text');
    expect(atrPeriodEl.type).toBe('text');
    fireEvent.change(atrMultEl, { target: { value: '0.5' } });
    fireEvent.change(atrPeriodEl, { target: { value: '20' } });
    expect(useAppStore.getState().footprintSettings.atrMultiplier).toBe(0.5);
    expect(useAppStore.getState().footprintSettings.atrPeriod).toBe(20);

    fireEvent.click(screen.getByTestId('footprint-blocksize-auto-btn'));
    expect(useAppStore.getState().footprintSettings.blockSizeMode).toBe('auto');
    fireEvent.change(screen.getByTestId('footprint-select-imbalance-ratio'), { target: { value: '4' } });
    fireEvent.change(screen.getByTestId('footprint-slider-font-size'), { target: { value: '12' } });
    fireEvent.change(screen.getByTestId('footprint-slider-opacity'), { target: { value: '0.6' } });
    expect(useAppStore.getState().footprintSettings.tickMultiplier).toBe(10);
    expect(useAppStore.getState().footprintSettings.imbalanceRatio).toBe(4);
    expect(useAppStore.getState().footprintSettings.fontSize).toBe(12);
    expect(useAppStore.getState().footprintSettings.cellOpacity).toBe(0.6);

    // Draggable header interaction
    const controlsHeader = screen.getByTestId('footprint-controls-header');
    fireEvent.mouseDown(controlsHeader, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 180, clientY: 160 });
    fireEvent.mouseUp(window);

    // Cell coloring on/off and color pickers
    fireEvent.click(screen.getByTestId('footprint-toggle-cell-color'));
    expect(useAppStore.getState().footprintSettings.showCellColor).toBe(false);
    fireEvent.change(screen.getByTestId('footprint-buy-color-input'), { target: { value: '#10b981' } });
    expect(useAppStore.getState().footprintSettings.buyCellColor).toBe('#10B981');
    fireEvent.change(screen.getByTestId('footprint-sell-color-input'), { target: { value: '#ef4444' } });
    expect(useAppStore.getState().footprintSettings.sellCellColor).toBe('#EF4444');

    // Bar header metrics (Cum Δ, Δ Ch, Δ, V) checkboxes and font size slider
    fireEvent.click(screen.getByTestId('footprint-toggle-bar-cvd'));
    expect(useAppStore.getState().footprintSettings.showBarCvd).toBe(false);
    fireEvent.click(screen.getByTestId('footprint-toggle-bar-delta-change'));
    expect(useAppStore.getState().footprintSettings.showBarDeltaChange).toBe(false);
    fireEvent.click(screen.getByTestId('footprint-toggle-bar-delta'));
    expect(useAppStore.getState().footprintSettings.showBarDelta).toBe(false);
    fireEvent.click(screen.getByTestId('footprint-toggle-bar-total-volume'));
    expect(useAppStore.getState().footprintSettings.showBarTotalVolume).toBe(false);
    fireEvent.change(screen.getByTestId('footprint-slider-bar-stats-font-size'), { target: { value: '13' } });
    expect(useAppStore.getState().footprintSettings.barStatsFontSize).toBe(13);

    // Clicking anywhere on the chart outside the settings popover closes it cleanly
    const wrapper = screen.getByTestId('chart-drawings-svg').parentElement!;
    expect(screen.getByTestId('footprint-controls-popover')).toBeInTheDocument();
    fireEvent.mouseDown(wrapper, { button: 0, clientX: 250, clientY: 200 });
    expect(screen.queryByTestId('footprint-controls-popover')).not.toBeInTheDocument();

    // Zoom & pan interactions do not crash Footprint overlay
    fireEvent.wheel(wrapper, { deltaY: -120 });
    fireEvent.mouseMove(window, { clientX: 220, clientY: 200 });
    fireEvent.mouseUp(window);

    // Switch to Futures -> shows PARTIAL · GAP honestly!
    act(() => {
      useAppStore.getState().setSelectedInstrument(CATALOG[1]);
    });
    await waitFor(() => {
      expect(screen.getByTestId('footprint-availability-badge')).toHaveTextContent('PARTIAL · GAP');
    });

    // Switch timeframe to 15m -> shows empty live-wait state in badge and moves detail into Info popover (no bottom-left banner)
    act(() => {
      useAppStore.getState().setActiveTimeframe('15m');
    });
    await waitFor(() => {
      expect(screen.getByTestId('footprint-availability-badge')).toHaveTextContent('LIVE WAIT (NO HIST)');
      expect(screen.queryByTestId('footprint-empty-banner')).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('footprint-info-btn'));
    expect(screen.getByTestId('footprint-info-popover')).toBeInTheDocument();
    expect(screen.getByTestId('footprint-info-detail-message')).toBeInTheDocument();

    // Switch to Forex -> shows FOREX · UNAVAILABLE honestly
    act(() => {
      useAppStore.getState().setSelectedInstrument(CATALOG[2]);
    });
    await waitFor(() => {
      expect(screen.getByTestId('footprint-availability-badge')).toHaveTextContent('FOREX · UNAVAILABLE');
    });

    // Ensure 'FP' button is removed from Top Header, and exiting Footprint via HUD close button returns to Candlestick
    expect(screen.queryByTestId('footprint-quick-toggle')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('footprint-close-btn'));
    expect(useAppStore.getState().activeChartType).toBe('candlestick');
    expect(screen.queryByTestId('footprint-canvas-overlay')).not.toBeInTheDocument();
    expect(screen.getByTestId('lightweight-chart-container')).toBeInTheDocument();

    // Sanitization & cell formatting sanity checks
    expect(
      sanitizeFootprintSettings(
        {
          imbalanceRatio: 99,
          fontSize: 2,
          styleMode: 'delta',
          blockSizeMode: 'atr',
          manualBlockSize: 5,
          atrMultiplier: 1.5,
          atrPeriod: 21,
          pocColor: '#abcdef',
          bidImbalanceColor: 'invalid-color',
          askImbalanceColor: '#10b981',
          buyCellColor: '#10b981',
          sellCellColor: '#ef4444',
          barStatsFontSize: 30, // exceeds max 16, clamps to 16
        },
        DEFAULT_FOOTPRINT_SETTINGS,
      ),
    ).toEqual(
      expect.objectContaining({
        imbalanceRatio: 10,
        fontSize: 8,
        styleMode: 'delta',
        blockSizeMode: 'atr',
        manualBlockSize: 5,
        atrMultiplier: 1.5,
        atrPeriod: 21,
        pocColor: '#ABCDEF',
        bidImbalanceColor: '#FF6B78',
        askImbalanceColor: '#10B981',
        buyCellColor: '#10B981',
        sellCellColor: '#EF4444',
        showCellColor: true,
        showBarHeaderStats: true,
        showBarDelta: true,
        showBarTotalVolume: true,
        showBarCvd: true,
        showBarDeltaChange: true,
        barStatsFontSize: 16,
      }),
    );
    expect(DEFAULT_FOOTPRINT_SETTINGS.blockSizeMode).toBe('auto');
    expect(DEFAULT_FOOTPRINT_SETTINGS.atrMultiplier).toBe(1);
    expect(DEFAULT_FOOTPRINT_SETTINGS.atrPeriod).toBe(14);
    expect(DEFAULT_FOOTPRINT_SETTINGS.styleMode).toBe('bid-ask');
    expect(DEFAULT_FOOTPRINT_SETTINGS.clusterAlignment).toBe('right');
    expect(formatFootprintCellVolume(150)).toBe('150');
    expect(formatFootprintCellVolume(25)).toBe('25');

    unmount();
  }, 25000);

  it('keeps underlying candlestick body, border, and wick transparent in Footprint mode while preserving Candlestick mode', () => {
    const sampleCandles = makeCandles('BINANCE:SPOT:BTCUSDT', 3);
    const footprintPipeline = buildChartSeriesForType({
      candles: sampleCandles,
      chartType: 'footprint',
      pipSize: 0.01,
    });
    expect(footprintPipeline.candleData).toHaveLength(3);
    for (const bar of footprintPipeline.candleData) {
      expect(bar.color).toBe('rgba(0, 0, 0, 0)');
      expect(bar.borderColor).toBe('rgba(0, 0, 0, 0)');
      expect(bar.wickColor).toBe('rgba(0, 0, 0, 0)');
    }

    const candlestickPipeline = buildChartSeriesForType({
      candles: sampleCandles,
      chartType: 'candlestick',
      pipSize: 0.01,
    });
    expect(candlestickPipeline.candleData).toHaveLength(3);
    for (const bar of candlestickPipeline.candleData) {
      expect(bar.color).not.toBe('rgba(0, 0, 0, 0)');
    }
  });

  it('renders transparent base candles for footprint and toggles cleanly via toggleFootprintMode without footprint-inner', () => {
    const sampleCandles = makeCandles('BINANCE:SPOT:BTCUSDT', 3);
    const fpPipeline = buildChartSeriesForType({
      candles: sampleCandles,
      chartType: 'footprint',
      pipSize: 0.01,
    });
    expect(fpPipeline.candleData).toHaveLength(3);
    for (const bar of fpPipeline.candleData) {
      expect(bar.color).toBe('rgba(0, 0, 0, 0)');
      expect(bar.borderColor).toBe('rgba(0, 0, 0, 0)');
      expect(bar.wickColor).toBe('rgba(0, 0, 0, 0)');
    }

    useAppStore.getState().setActiveChartType('footprint');
    expect(useAppStore.getState().activeChartType).toBe('footprint');
    useAppStore.getState().toggleFootprintMode();
    expect(useAppStore.getState().activeChartType).toBe('candlestick');
  });

  it('labels footprint-inner HUD clearly as ESTIMATED for COMPLETE_ESTIMATED and GAP_DETECTED', () => {
    const baseOpen = Date.UTC(2026, 10, 10, 12, 0, 0);
    const completeEstCandle: FootprintCandle = {
      instrumentId: 'BINANCE:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'FUTURES',
      timeframe: '1h',
      candleOpenMs: baseOpen,
      tickSize: 0.5,
      captureStartMs: baseOpen,
      lastTradeMs: baseOpen + 3540_000,
      totalBidVolume: 40,
      totalAskVolume: 60,
      totalUnclassifiedVolume: 0,
      candleDelta: 20,
      totalVolume: 100,
      tradeCount: 60,
      unclassifiedTradeCount: 0,
      provenance: 'OHLCV_1M_ESTIMATED',
      aggressorClassification: 'ESTIMATED_OHLCV_1M',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      isEstimated: true,
      expectedInnerCount: 60,
      observedInnerCount: 60,
      missingInnerCount: 0,
      updatedAtMs: baseOpen + 3600_000,
      levels: [
        {
          priceLevel: 74000,
          bidVolume: 40,
          askVolume: 60,
          unclassifiedVolume: 0,
          delta: 20,
          totalVolume: 100,
          tradeCount: 60,
          unclassifiedTradeCount: 0,
        },
      ],
    };

    const availComplete = resolveFootprintAvailabilityState({
      productType: 'FUTURES',
      candles: [completeEstCandle],
      availability: null,
    });
    expect(availComplete.kind).toBe('READY');

    const mockControllerRef = { current: null };
    const { rerender, unmount } = render(
      <FootprintCanvasOverlay
        controllerRef={mockControllerRef}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        active
        innerCandle
        instrument={CATALOG[0]}
        selectedSymbol="BTCUSDT"
        timeframe="1h"
        settings={DEFAULT_FOOTPRINT_SETTINGS}
        appTheme="dark"
        availabilityState={availComplete}
        loading={false}
        error={null}
        summaryCandle={completeEstCandle}
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleFootprintOff={vi.fn()}
      />,
    );
    expect(screen.getByTestId('footprint-availability-badge')).toHaveTextContent('Footprint (Intrabar)');
    expect(screen.queryByTestId('footprint-empty-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('footprint-controls-btn')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('footprint-info-btn'));
    expect(screen.getByTestId('footprint-info-popover')).toBeInTheDocument();
    expect(screen.getByTestId('footprint-info-status-tag')).toHaveTextContent('ESTIMATED · 1m OHLCV');
    expect(screen.getByTestId('footprint-info-metrics')).toBeInTheDocument();

    const gapEstCandle: FootprintCandle = {
      ...completeEstCandle,
      completenessStatus: 'GAP_DETECTED',
      isComplete: false,
      hasMissingData: true,
      observedInnerCount: 52,
      missingInnerCount: 8,
    };
    const availGap = resolveFootprintAvailabilityState({
      productType: 'FUTURES',
      candles: [gapEstCandle],
      availability: null,
    });
    expect(availGap.kind).toBe('PARTIAL_GAP');

    rerender(
      <FootprintCanvasOverlay
        controllerRef={mockControllerRef}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        active
        innerCandle
        instrument={CATALOG[0]}
        selectedSymbol="BTCUSDT"
        timeframe="1h"
        settings={DEFAULT_FOOTPRINT_SETTINGS}
        appTheme="dark"
        availabilityState={availGap}
        loading={false}
        error={null}
        summaryCandle={gapEstCandle}
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleFootprintOff={vi.fn()}
      />,
    );
    expect(screen.getByTestId('footprint-availability-badge')).toHaveTextContent('Footprint (Intrabar)');
    expect(screen.getByTestId('footprint-info-status-tag')).toHaveTextContent('ESTIMATED · GAP_DETECTED');
    expect(screen.getByTestId('footprint-info-metrics')).toHaveTextContent('52/60');

    unmount();
  }, 25000);

  it('clears the full physical canvas backing buffer at fractional DPR and clips cleanly inside plot borders', () => {
    const prevDpr = window.devicePixelRatio;
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1.25 });
    const getCtxOrig = HTMLCanvasElement.prototype.getContext;
    const clearCalls: Array<{ w: number; h: number }> = [];
    const rectCalls: Array<{ w: number; h: number }> = [];
    const setTransformCalls: number[][] = [];
    let clipCalled = false;

    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, contextId: string) {
      const base = (getCtxOrig.call(this, contextId as any) || {}) as Record<string, any>;
      return {
        ...base,
        canvas: this,
        setTransform: (...args: number[]) => setTransformCalls.push(args),
        clearRect: (_x: number, _y: number, cw: number, ch: number) => clearCalls.push({ w: cw, h: ch }),
        rect: (_x: number, _y: number, rw: number, rh: number) => rectCalls.push({ w: rw, h: rh }),
        clip: () => {
          clipCalled = true;
        },
      } as any;
    };

    try {
      const mockCtrlRef = {
        current: {
          getIsDisposed: () => false,
          getBarSpacing: () => 24,
          getValidCandles: () => [],
          getPriceCoordinateMapper: () => null,
          priceToCoordinate: () => 100,
          timeToCoordinate: () => 100,
          subscribeVisibleRangeChange: () => () => {},
        } as any,
      };

      const { unmount } = render(
        <FootprintCanvasOverlay
          controllerRef={mockCtrlRef}
          plotBounds={{ left: 0, top: 0, width: 971.6, height: 496.8 }}
          active
          innerCandle
          instrument={CATALOG[0]}
          selectedSymbol="BTCUSDT"
          timeframe="1D"
          settings={DEFAULT_FOOTPRINT_SETTINGS}
          appTheme="dark"
          availabilityState={{
            kind: 'READY',
            hasData: false,
            historicalAvailable: true,
            message: 'ok',
          }}
          loading={false}
          error={null}
          summaryCandle={null}
          onUpdateSettings={vi.fn()}
          onResetSettings={vi.fn()}
          onToggleFootprintOff={vi.fn()}
        />,
      );

      const canvas = screen.getByTestId('footprint-canvas-overlay') as HTMLCanvasElement;
      expect(canvas.style.width).toBe('971px');
      expect(canvas.style.height).toBe('496px');
      // 971 * 1.25 = 1213.75 -> rounded to 1214; clearRect must receive 1214 (full canvas.width), not 971!
      expect(canvas.width).toBe(1214);
      expect(canvas.height).toBe(620);
      expect(setTransformCalls[0]).toEqual([1, 0, 0, 1, 0, 0]);
      expect(clearCalls[0]).toEqual({ w: 1214, h: 620 });
      expect(clipCalled).toBe(true);
      expect(rectCalls).toContainEqual({ w: 970, h: 495 });

      unmount();
    } finally {
      HTMLCanvasElement.prototype.getContext = getCtxOrig;
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: prevDpr });
    }
  });

  it('toggles Total Volume (Buy / Sell) footer independently of showDelta and showClusterBorder across volume and bid-ask modes', () => {
    const getCtxOrig = HTMLCanvasElement.prototype.getContext;
    const drawnTexts: string[] = [];

    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, contextId: string) {
      const base = (getCtxOrig.call(this, contextId as any) || {}) as Record<string, any>;
      return {
        ...base,
        canvas: this,
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        arc: vi.fn(),
        arcTo: vi.fn(),
        closePath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        setLineDash: vi.fn(),
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
        measureText: (txt: string) => ({ width: txt.length * 6 }),
        fillText: (txt: string) => {
          drawnTexts.push(String(txt));
        },
      } as any;
    };

    try {
      const openTimeMs = Date.UTC(2026, 11, 9, 12, 0, 0);
      const ohlc: CanonicalCandle[] = [
        {
          symbol: 'BTCUSDT',
          timeframe: '1h',
          openTimeMs,
          open: 47500,
          high: 47600,
          low: 47400,
          close: 47550,
          volume: 1200,
          isComplete: true,
          source: 'test',
          ingestedAt: new Date(openTimeMs).toISOString(),
        },
      ];
      const fpCandles: FootprintCandle[] = [
        {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          timeframe: '1h',
          candleOpenMs: openTimeMs,
          tickSize: 10,
          captureStartMs: openTimeMs,
          lastTradeMs: openTimeMs + 3_500_000,
          totalBidVolume: 480,
          totalAskVolume: 720,
          totalUnclassifiedVolume: 0,
          candleDelta: 240,
          totalVolume: 1200,
          tradeCount: 150,
          unclassifiedTradeCount: 0,
          provenance: 'BINANCE_SPOT_LIVE_WS',
          aggressorClassification: 'EXCHANGE_MAKER_FLAG',
          completenessStatus: 'COMPLETE_SESSION',
          isComplete: true,
          hasMissingData: false,
          updatedAtMs: openTimeMs + 3_500_000,
          levels: [
            { priceLevel: 47450, bidVolume: 180, askVolume: 120, unclassifiedVolume: 0, delta: -60, totalVolume: 300, tradeCount: 40, unclassifiedTradeCount: 0 },
            { priceLevel: 47500, bidVolume: 200, askVolume: 400, unclassifiedVolume: 0, delta: 200, totalVolume: 600, tradeCount: 70, unclassifiedTradeCount: 0 },
            { priceLevel: 47550, bidVolume: 100, askVolume: 200, unclassifiedVolume: 0, delta: 100, totalVolume: 300, tradeCount: 40, unclassifiedTradeCount: 0 },
          ],
        },
      ];

      const overlayRef = { current: null as FootprintCanvasHandle | null };
      const mockCtrlRef = {
        current: {
          getIsDisposed: () => false,
          getBarSpacing: () => 84,
          getValidCandles: () => ohlc,
          getPriceCoordinateMapper: () => null,
          priceToCoordinate: (price: number) => 400 - (price - 47400) * 0.5,
          timeToCoordinate: () => 250,
          getVisibleLogicalRange: () => ({ from: 0, to: 10 }),
          subscribeVisibleRangeChange: () => () => {},
        } as any,
      };

      const renderWith = (settingsOverride: Partial<typeof DEFAULT_FOOTPRINT_SETTINGS>) => (
        <FootprintCanvasOverlay
          ref={overlayRef}
          controllerRef={mockCtrlRef}
          plotBounds={{ left: 0, top: 0, width: 960, height: 600 }}
          active
          innerCandle={false}
          instrument={CATALOG[0]}
          selectedSymbol="BTCUSDT"
          timeframe="1h"
          settings={{
            ...DEFAULT_FOOTPRINT_SETTINGS,
            showDelta: false,
            showClusterBorder: false,
            ...settingsOverride,
          }}
          appTheme="dark"
          availabilityState={{
            kind: 'READY',
            hasData: true,
            historicalAvailable: true,
            message: 'ok',
          }}
          loading={false}
          error={null}
          summaryCandle={fpCandles[0]}
          onUpdateSettings={vi.fn()}
          onResetSettings={vi.fn()}
          onToggleFootprintOff={vi.fn()}
        />
      );

      // 1. MotiveWave Summary Table (default): Bid/Ask with showDelta: false, showBarHeaderStats: false, showBarCvd: true, showBarTotalVolume: true
      const { rerender, unmount } = render(
        renderWith({ styleMode: 'bid-ask', showBarHeaderStats: false, showBarTotalVolume: true, showBarCvd: true }),
      );
      act(() => {
        overlayRef.current?.setCandles(fpCandles);
        overlayRef.current?.requestDraw();
      });
      expect(drawnTexts).toContain('Sell | Buy');
      expect(drawnTexts).toContain('Cum Δ');

      // 2. Toggle showBarTotalVolume: false & showBarCvd: false in MotiveWave Table mode
      drawnTexts.length = 0;
      rerender(renderWith({ styleMode: 'bid-ask', showBarHeaderStats: false, showBarTotalVolume: false, showBarCvd: false }));
      act(() => {
        overlayRef.current?.requestDraw();
      });
      expect(drawnTexts).not.toContain('Sell | Buy');
      expect(drawnTexts).not.toContain('Cum Δ');

      // 3. Volume mode in MotiveWave Table mode -> renders Total Vol and hides when OFF
      drawnTexts.length = 0;
      rerender(renderWith({ styleMode: 'volume', showBarTotalVolume: true, showBarCvd: false }));
      act(() => {
        overlayRef.current?.requestDraw();
      });
      expect(drawnTexts).toContain('Total Vol');

      drawnTexts.length = 0;
      rerender(renderWith({ styleMode: 'volume', showBarTotalVolume: false, showBarCvd: false }));
      act(() => {
        overlayRef.current?.requestDraw();
      });
      expect(drawnTexts).not.toContain('Total Vol');

      // 4. Classic Above/Below placement ('candle') -> Total Sell & Total Buy + independent Cum Δ
      drawnTexts.length = 0;
      rerender(renderWith({ styleMode: 'bid-ask', barStatsPlacement: 'candle', showBarTotalVolume: true, showBarCvd: true }));
      act(() => {
        overlayRef.current?.requestDraw();
      });
      expect(drawnTexts).toContain('Total Sell');
      expect(drawnTexts).toContain('Total Buy');
      expect(drawnTexts).toContain('Cum Δ');

      drawnTexts.length = 0;
      rerender(renderWith({ styleMode: 'bid-ask', barStatsPlacement: 'candle', showBarTotalVolume: false, showBarCvd: false }));
      act(() => {
        overlayRef.current?.requestDraw();
      });
      expect(drawnTexts).not.toContain('Total Sell');
      expect(drawnTexts).not.toContain('Total Buy');
      expect(drawnTexts).not.toContain('Cum Δ');

      unmount();
    } finally {
      HTMLCanvasElement.prototype.getContext = getCtxOrig;
    }
  });

  it('supports Left / Middle / Right cluster alignment across Bid×Ask, Total Vol, and Delta plus green/red defaults and imbalance corner markers', () => {
    const getCtxOrig = HTMLCanvasElement.prototype.getContext;
    const textCalls: Array<{ text: string; x: number; fillStyle: string }> = [];
    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];
    const fillCalls: string[] = [];
    let currentFillStyle = '#000000';

    HTMLCanvasElement.prototype.getContext = (() => ({
      setTransform: () => {},
      clearRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      rect: () => {},
      arcTo: () => {},
      closePath: () => {},
      fill: () => {
        fillCalls.push(currentFillStyle);
      },
      stroke: () => {},
      strokeRect: () => {},
      setLineDash: () => {},
      save: () => {},
      restore: () => {},
      clip: () => {},
      measureText: (t: string) => ({ width: String(t).length * 6 }),
      set fillStyle(v: string) {
        currentFillStyle = v;
      },
      get fillStyle() {
        return currentFillStyle;
      },
      fillRect: (x: number, y: number, w: number, h: number) => {
        fillRectCalls.push({ x, y, w, h, fillStyle: currentFillStyle });
      },
      fillText: (t: unknown, x: number) => {
        textCalls.push({ text: String(t), x, fillStyle: currentFillStyle });
      },
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    try {
      expect(DEFAULT_FOOTPRINT_SETTINGS.styleMode).toBe('bid-ask');
      expect(DEFAULT_FOOTPRINT_SETTINGS.clusterAlignment).toBe('right');
      expect(DEFAULT_FOOTPRINT_SETTINGS.showVolumeHistogram).toBe(false);
      expect(DEFAULT_FOOTPRINT_SETTINGS.buyCellColor).toBe('#089981');
      expect(DEFAULT_FOOTPRINT_SETTINGS.sellCellColor).toBe('#F23645');
      expect(DEFAULT_FOOTPRINT_SETTINGS.askImbalanceColor).toBe('#22C55E');
      expect(DEFAULT_FOOTPRINT_SETTINGS.bidImbalanceColor).toBe('#FF6B78');

      const onUpdateSettings = vi.fn();
      const baseTime = 1_760_000_000_000;
      const ohlc: CanonicalCandle[] = [
        {
          symbol: 'BTCUSDT',
          timeframe: '1h',
          openTimeMs: baseTime,
          open: 47500,
          high: 47600,
          low: 47400,
          close: 47550,
          volume: 900,
          isComplete: true,
          source: 'test',
          ingestedAt: new Date(baseTime).toISOString(),
        },
      ];
      // Diagonal bid/ask ratios > 3x to trigger both Bid & Ask imbalances cleanly
      const fpCandles: FootprintCandle[] = [
        {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          timeframe: '1h',
          candleOpenMs: baseTime,
          tickSize: 50,
          captureStartMs: baseTime,
          lastTradeMs: baseTime + 3_500_000,
          totalBidVolume: 250,
          totalAskVolume: 650,
          totalUnclassifiedVolume: 0,
          candleDelta: 400,
          totalVolume: 900,
          tradeCount: 85,
          unclassifiedTradeCount: 0,
          provenance: 'BINANCE_SPOT_LIVE_WS',
          aggressorClassification: 'EXCHANGE_MAKER_FLAG',
          completenessStatus: 'COMPLETE_SESSION',
          isComplete: true,
          hasMissingData: false,
          updatedAtMs: baseTime + 3_500_000,
          levels: [
            { priceLevel: 47450, bidVolume: 1500, askVolume: 20, unclassifiedVolume: 0, delta: -1480, totalVolume: 1520, tradeCount: 20, unclassifiedTradeCount: 0 },
            { priceLevel: 47500, bidVolume: 30, askVolume: 400, unclassifiedVolume: 0, delta: 370, totalVolume: 430, tradeCount: 40, unclassifiedTradeCount: 0 },
            { priceLevel: 47550, bidVolume: 20, askVolume: 230, unclassifiedVolume: 0, delta: 210, totalVolume: 250, tradeCount: 25, unclassifiedTradeCount: 0 },
          ],
        },
      ];

      const overlayRef = { current: null as FootprintCanvasHandle | null };
      const mockCtrlRef = {
        current: {
          getIsDisposed: () => false,
          getBarSpacing: () => 84,
          getValidCandles: () => ohlc,
          getPriceCoordinateMapper: () => null,
          priceToCoordinate: (price: number) => 400 - (price - 47400) * 0.5,
          timeToCoordinate: () => 250,
          getVisibleLogicalRange: () => ({ from: 0, to: 10 }),
          subscribeVisibleRangeChange: () => () => {},
        } as any,
      };

      const renderOverlay = (settingsOverride: Partial<typeof DEFAULT_FOOTPRINT_SETTINGS>) => (
        <FootprintCanvasOverlay
          ref={overlayRef}
          controllerRef={mockCtrlRef}
          plotBounds={{ left: 0, top: 0, width: 960, height: 600 }}
          active
          innerCandle={false}
          instrument={CATALOG[0]}
          selectedSymbol="BTCUSDT"
          timeframe="1h"
          settings={{
            ...DEFAULT_FOOTPRINT_SETTINGS,
            imbalanceRatio: 3.0,
            imbalanceMinVolume: 0,
            ...settingsOverride,
          }}
          appTheme="dark"
          availabilityState={{
            kind: 'READY',
            hasData: true,
            historicalAvailable: true,
            message: 'ok',
          }}
          loading={false}
          error={null}
          summaryCandle={fpCandles[0]}
          onUpdateSettings={onUpdateSettings}
          onResetSettings={vi.fn()}
          onToggleFootprintOff={vi.fn()}
        />
      );

      // 1. UI cluster alignment buttons & quick buy/sell imbalance color pickers
      const { rerender, unmount } = render(renderOverlay({ styleMode: 'bid-ask', clusterAlignment: 'center' }));
      fireEvent.click(screen.getByTestId('footprint-controls-btn'));
      fireEvent.click(screen.getByTestId('footprint-align-left-btn'));
      expect(onUpdateSettings).toHaveBeenCalledWith({ clusterAlignment: 'left' });
      fireEvent.click(screen.getByTestId('footprint-align-right-btn'));
      expect(onUpdateSettings).toHaveBeenCalledWith({ clusterAlignment: 'right' });
      fireEvent.click(screen.getByTestId('footprint-align-center-btn'));
      expect(onUpdateSettings).toHaveBeenCalledWith({ clusterAlignment: 'center' });

      fireEvent.change(screen.getByTestId('footprint-quick-ask-imb-color-input'), {
        target: { value: '#16A34A' },
      });
      expect(onUpdateSettings).toHaveBeenCalledWith({ askImbalanceColor: '#16a34a' });
      fireEvent.change(screen.getByTestId('footprint-quick-bid-imb-color-input'), {
        target: { value: '#DC2626' },
      });
      expect(onUpdateSettings).toHaveBeenCalledWith({ bidImbalanceColor: '#dc2626' });
      fireEvent.click(screen.getByTestId('footprint-toggle-volume-histogram'));
      expect(onUpdateSettings).toHaveBeenCalledWith({ showVolumeHistogram: true });

      // 2. Bid x Ask alignment check relative to centerX = 250
      act(() => {
        overlayRef.current?.setCandles(fpCandles);
      });

      const getLabelXs = () =>
        textCalls
          .filter((c) => ['400', '430', '+370', '200'].includes(c.text))
          .map((c) => c.x);

      // 'left' -> all Bid/Ask labels strictly left of candle spine near colRight (286..290)
      textCalls.length = 0;
      fillRectCalls.length = 0;
      fillCalls.length = 0;
      rerender(renderOverlay({ styleMode: 'bid-ask', clusterAlignment: 'left' }));
      act(() => {
        overlayRef.current?.requestDraw();
      });
      const leftModeXs = getLabelXs();
      expect(leftModeXs.length).toBeGreaterThan(0);
      expect(Math.max(...leftModeXs)).toBeLessThan(282);
      // Vertical edge imbalance bars drawn along outer block edges in Ask (Green #22C55E) & Bid (Red #FF6B78)
      // WITHOUT bright imbalance background fill boxes behind the numbers
      expect(fillRectCalls.some((r) => r.fillStyle === '#22C55E' && r.w >= 2 && r.w <= 4 && r.h >= 10)).toBe(true);
      expect(fillRectCalls.some((r) => r.fillStyle === '#FF6B78' && r.w >= 2 && r.w <= 4 && r.h >= 10)).toBe(true);
      expect(fillCalls.some((f) => f.includes('34, 197, 94') || f.includes('255, 107, 120'))).toBe(false);

      // Minimal / text mode (showCellColor: false, showVolumeHistogram: false) -> vertical edge bars with zero box/histogram fills
      fillRectCalls.length = 0;
      fillCalls.length = 0;
      rerender(renderOverlay({ styleMode: 'bid-ask', clusterAlignment: 'right', showCellColor: false, showVolumeHistogram: false }));
      act(() => {
        overlayRef.current?.requestDraw();
      });
      expect(fillRectCalls.some((r) => r.fillStyle === '#22C55E' && r.w >= 2 && r.w <= 4 && r.h >= 10)).toBe(true);
      expect(fillRectCalls.some((r) => r.fillStyle === '#FF6B78' && r.w >= 2 && r.w <= 4 && r.h >= 10)).toBe(true);
      expect(fillCalls.some((f) => f.includes('34, 197, 94') || f.includes('255, 107, 120'))).toBe(false);
      expect(fillCalls.length).toBe(0);

      // Volume Histogram Bars toggled ON even when showCellColor is OFF -> draws proportional histogram fills
      fillCalls.length = 0;
      rerender(renderOverlay({ styleMode: 'bid-ask', clusterAlignment: 'right', showCellColor: false, showVolumeHistogram: true }));
      act(() => {
        overlayRef.current?.requestDraw();
      });
      expect(fillCalls.some((f) => f.includes('8, 153, 129'))).toBe(true);
      expect(fillCalls.some((f) => f.includes('242, 54, 69'))).toBe(true);

      // 'right' -> all Bid/Ask labels strictly right of candle spine near colLeft (212..216)
      textCalls.length = 0;
      rerender(renderOverlay({ styleMode: 'bid-ask', clusterAlignment: 'right' }));
      act(() => {
        overlayRef.current?.requestDraw();
      });
      const rightModeXs = getLabelXs();
      expect(rightModeXs.length).toBeGreaterThan(0);
      expect(Math.min(...rightModeXs)).toBeGreaterThan(218);

      // 3. Total Volume mode uses green/red (NOT blue) and shifts cleanly across left / center / right
      textCalls.length = 0;
      fillRectCalls.length = 0;
      fillCalls.length = 0;
      rerender(renderOverlay({ styleMode: 'volume', clusterAlignment: 'center' }));
      act(() => {
        overlayRef.current?.requestDraw();
      });
      const volCenterXs = textCalls.filter((c) => c.text === '430').map((c) => c.x);
      expect(volCenterXs[0]).toBe(250);
      const allFills = [...fillCalls, ...fillRectCalls.map((r) => r.fillStyle)];
      expect(allFills.some((f) => f.includes('59, 130, 246'))).toBe(false);
      expect(allFills.some((f) => f.includes('8, 153, 129'))).toBe(true);
      expect(allFills.some((f) => f.includes('242, 54, 69'))).toBe(true);

      textCalls.length = 0;
      rerender(renderOverlay({ styleMode: 'delta', clusterAlignment: 'left' }));
      act(() => {
        overlayRef.current?.requestDraw();
      });
      const deltaLeftXs = textCalls.filter((c) => c.text === '+370').map((c) => c.x);
      expect(deltaLeftXs[0]).toBeLessThan(250);

      textCalls.length = 0;
      rerender(renderOverlay({ styleMode: 'delta', clusterAlignment: 'right' }));
      act(() => {
        overlayRef.current?.requestDraw();
      });
      const deltaRightXs = textCalls.filter((c) => c.text === '+370').map((c) => c.x);
      expect(deltaRightXs[0]).toBeGreaterThan(250);

      unmount();
    } finally {
      HTMLCanvasElement.prototype.getContext = getCtxOrig;
    }
  });
});
