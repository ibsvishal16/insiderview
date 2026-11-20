import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import {
  createSharedPriceCoordinateMapper,
  type PriceCoordinateSnapshot,
} from '../chart-engine';
import { backendClient } from '../services/backend-client';
import {
  DEFAULT_INDICATORS,
  DEFAULT_WORKSPACE_LAYOUT,
  useAppStore,
} from '../store/useAppStore';
import type {
  CanonicalCandle,
  FootprintCandle,
  Instrument,
} from '../types/market';

const CATALOG: Instrument[] = [
  {
    id: 'COINDCX:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether (Spot)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'COINDCX',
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
    id: 'COINDCX:FUTURES:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether (Futures)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'COINDCX',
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

function makeCandles(instrumentId: string, startMs = Date.UTC(2026, 10, 11, 23, 0, 0)): CanonicalCandle[] {
  return Array.from({ length: 5 }, (_, i) => ({
    instrumentId,
    symbol: 'BTCUSDT',
    productType: instrumentId.includes('FUTURES') ? 'FUTURES' : 'SPOT',
    timeframe: '1h',
    openTimeMs: startMs + i * 3_600_000,
    open: 90000 + i * 10,
    high: 90025 + i * 10,
    low: 89980 + i * 10,
    close: 90015 + i * 10,
    volume: 15 + i,
    isComplete: true,
    source: 'COINDCX_SPOT_REST',
    ingestedAt: new Date(startMs).toISOString(),
  }));
}

function makeFpCandle(
  instrumentId: string,
  openTimeMs: number,
  bidVol: number,
  askVol: number,
  unclVol = 0,
): FootprintCandle {
  return {
    instrumentId,
    symbol: 'BTCUSDT',
    provider: 'COINDCX',
    productType: instrumentId.includes('FUTURES') ? 'FUTURES' : 'SPOT',
    timeframe: '1h',
    candleOpenMs: openTimeMs,
    tickSize: 0.01,
    captureStartMs: openTimeMs,
    lastTradeMs: openTimeMs + 1000,
    totalBidVolume: bidVol,
    totalAskVolume: askVol,
    totalUnclassifiedVolume: unclVol,
    candleDelta: askVol - bidVol,
    totalVolume: bidVol + askVol + unclVol,
    tradeCount: 10,
    unclassifiedTradeCount: unclVol > 0 ? 1 : 0,
    provenance: 'COINDCX_SPOT_LIVE_WS',
    aggressorClassification: unclVol > 0 ? 'PARTIAL_UNCLASSIFIED' : 'EXCHANGE_MAKER_FLAG',
    completenessStatus: 'COMPLETE',
    hasMissingData: false,
    isComplete: true,
    updatedAtMs: openTimeMs + 2000,
    levels: [],
  };
}

describe('Phase 8.1 — Shared Coordinate Contract & Chart Layer Cleanup', () => {
  beforeEach(() => {
    backendClient.invalidateCache();
    useAppStore.setState({
      authState: 'AUTHENTICATED',
      connectionState: 'CONNECTED',
      instruments: CATALOG,
      selectedInstrumentId: 'COINDCX:SPOT:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
      activeTimeframe: '1h',
      activeChartType: 'candlestick',
      indicators: DEFAULT_INDICATORS.map((i) => ({ ...i, params: { ...i.params } })),
      workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT, watchlistCollapsed: false },
    });
  });

  it('retains shared price coordinate helper after Heatmap and Large Order removal', () => {
    const coordSnap: PriceCoordinateSnapshot = {
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      revision: 1,
      contentTopViewportPx: 0,
      contentHeightPx: 400,
      devicePixelRatio: 1,
      scaleMode: 'regular',
      minPrice: 89900,
      maxPrice: 90100,
      inverted: false,
      autoScale: true,
      supported: true,
      unsupportedReason: null,
    };
    const linearSource = {
      getSnapshot: () => coordSnap,
      priceToCoordinate: (p: number) => ((90100 - p) / 200) * 400,
      coordinateToPrice: (y: number) => 90100 - (y / 400) * 200,
    };
    const mapper = createSharedPriceCoordinateMapper(coordSnap, linearSource);
    expect(mapper.priceToChartY(89950)).toBeCloseTo(300, 1);
    expect(mapper.priceToChartY(90050)).toBeCloseTo(100, 1);
  });

  it('removes Layers button, Footprint Overlay, Large Order 3D Bubbles, Walls, Candle Analytics, Delta/CVD & Heatmap while keeping Footprint chart type', async () => {
    const startMs = Date.UTC(2026, 10, 11, 23, 0, 0);
    const candles = makeCandles('COINDCX:SPOT:BTCUSDT', startMs);
    useAppStore.setState({ candles });
    (window as unknown as { insiderview?: unknown }).insiderview = {
      system: {
        getStatus: vi.fn().mockResolvedValue({
          state: 'CONNECTED',
          port: 8000,
          uptimeSeconds: 10,
          database: null,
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
        get: vi.fn().mockResolvedValue({
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1h',
          count: candles.length,
          candles,
          gaps: [],
        }),
      },
      footprint: { get: vi.fn(), availability: vi.fn() },
      stream: { subscribe: vi.fn(), unsubscribe: vi.fn(), getStatus: vi.fn(), onEvent: () => () => {} },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        isMaximized: vi.fn().mockResolvedValue(false),
        close: vi.fn(),
      },
    };

    vi.spyOn(backendClient, 'getHealthStatus').mockResolvedValue({
      state: 'CONNECTED',
      port: 8000,
      uptimeSeconds: 10,
      database: null,
      lastCheckedAt: new Date().toISOString(),
      errorMessage: null,
    });
    vi.spyOn(backendClient, 'fetchInstruments').mockResolvedValue({
      count: CATALOG.length,
      instruments: CATALOG,
    });
    vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async ({ instrumentId }) => ({
      instrumentId: instrumentId || 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      count: candles.length,
      candles: makeCandles(instrumentId || 'COINDCX:SPOT:BTCUSDT', startMs),
      gaps: [],
    }));
    vi.spyOn(backendClient, 'fetchFootprintClusters').mockResolvedValue({
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      productType: 'SPOT',
      provider: 'COINDCX',
      timeframe: '1h',
      tickSize: 0.01,
      count: 1,
      hasData: true,
      historicalFootprintAvailable: true,
      aggressorMethod: 'EXCHANGE_MAKER_FLAG',
      limitation: 'Captured trades only',
      candles: [makeFpCandle('COINDCX:SPOT:BTCUSDT', candles[0].openTimeMs, 4, 9, 1)],
      availability: {
        instrumentId: 'COINDCX:SPOT:BTCUSDT',
        timeframe: '1h',
        hasCapturedFootprint: true,
        capturedCandleCount: 1,
        capturedClusterCount: 0,
        earliestCandleMs: candles[0].openTimeMs,
        latestCandleMs: candles[0].openTimeMs,
        retentionDays: 10,
        retentionCutoffMs: startMs - 864_000_000,
        historicalFootprintAvailable: true,
        historicalLimitation: 'None',
        requestedRangeHasMissingHistory: false,
        recordedGaps: [],
      },
      provenance: 'COINDCX_SPOT_LIVE_WS',
    });

    render(<App />);

    // Top Header Layers button & popover must be completely absent
    await screen.findByTestId('chart-drawings-svg');
    expect(screen.queryByTestId('orderflow-layers-btn')).toBeNull();
    expect(screen.queryByTestId('orderflow-layers-popover')).toBeNull();
    expect(screen.queryByTestId('layer-toggle-heatmap')).toBeNull();
    expect(screen.queryByTestId('heatmap-controls-box')).toBeNull();
    expect(screen.queryByTestId('heatmap-canvas-overlay')).toBeNull();
    expect(screen.queryByTestId('layer-toggle-walls')).toBeNull();
    expect(screen.queryByTestId('layer-toggle-cvd')).toBeNull();
    expect(screen.queryByTestId('layer-toggle-candle-analytics')).toBeNull();
    expect(screen.queryByTestId('layer-toggle-large-orders')).toBeNull();
    expect(screen.queryByTestId('layer-toggle-footprint')).toBeNull();
    expect(screen.queryByTestId('large-order-bubble-canvas')).toBeNull();
    expect(screen.queryByTestId('delta-cvd-panel')).toBeNull();
    expect(screen.queryByTestId('per-candle-analytics-panel')).toBeNull();
    expect(screen.queryByTestId('liquidity-wall-canvas-overlay')).toBeNull();
    expect(screen.queryByTestId('right-dock-tab-liquidity')).toBeNull();

    // Standalone Footprint chart type continues to mount cleanly via Chart Type selector
    act(() => {
      useAppStore.getState().setActiveChartType('footprint');
    });
    await screen.findByTestId('footprint-canvas-overlay');
    expect(screen.queryByTestId('footprint-mode-overlay-btn')).toBeNull();

    // Switch to Forex OTC -> no heatmap/walls/CVD banners exist
    act(() => {
      useAppStore.getState().setSelectedInstrument(CATALOG[2]);
    });
    expect(screen.queryByTestId('heatmap-unavailable-badge')).toBeNull();
    expect(screen.queryByTestId('cvd-unavailable-text')).toBeNull();
    expect(screen.queryByTestId('per-candle-unavailable-text')).toBeNull();
  });
});
