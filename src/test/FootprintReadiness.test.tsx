import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  FOOTPRINT_RENDERING_ENABLED,
  buildFootprintRenderRows,
  resolveFootprintAvailabilityState,
} from '../chart-engine';
import { BackendCommunicationClient } from '../services/backend-client';
import type { FootprintCandle } from '../types/market';

describe('Phase 5.1 + 6.1 — Footprint Frontend Contracts & Chart Readiness', () => {
  beforeEach(() => {
    delete window.insiderview;
  });

  it('exposes honest empty and unsupported states cleanly without touching chart rendering', async () => {
    expect(FOOTPRINT_RENDERING_ENABLED).toBe(true);

    const client = new BackendCommunicationClient();
    const emptyNoBridge = await client.fetchFootprintClusters({
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });
    expect(emptyNoBridge.hasData).toBe(false);
    expect(emptyNoBridge.historicalFootprintAvailable).toBe(false);
    expect(emptyNoBridge.candles).toEqual([]);

    const forexState = resolveFootprintAvailabilityState({
      candles: [],
      productType: 'FOREX',
    });
    expect(forexState.kind).toBe('UNSUPPORTED_INSTRUMENT');
    expect(forexState.hasData).toBe(false);

    const emptyState = resolveFootprintAvailabilityState({
      candles: [],
      availability: emptyNoBridge.availability,
      productType: 'SPOT',
    });
    expect(emptyState.kind).toBe('UNAVAILABLE_EMPTY');
    expect(emptyState.historicalAvailable).toBe(false);
  });

  it('calls Electron IPC footprint handlers and projects clusters onto chart Y coordinates cleanly', async () => {
    const sampleCandle: FootprintCandle = {
      instrumentId: 'COINDCX:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX',
      productType: 'FUTURES',
      timeframe: '1m',
      candleOpenMs: 1794400200000,
      tickSize: 0.1,
      captureStartMs: 1794400200100,
      lastTradeMs: 1794400245000,
      totalBidVolume: 1.5,
      totalAskVolume: 3.0,
      totalUnclassifiedVolume: 0,
      candleDelta: 1.5,
      totalVolume: 4.5,
      tradeCount: 5,
      unclassifiedTradeCount: 0,
      provenance: 'COINDCX_FUTURES_LIVE_WS',
      aggressorClassification: 'EXCHANGE_MAKER_FLAG',
      completenessStatus: 'PARTIAL_LIVE_SESSION',
      isComplete: false,
      hasMissingData: true,
      updatedAtMs: 1794400245005,
      levels: [
        {
          priceLevel: 73700.0,
          bidVolume: 1.5,
          askVolume: 0.5,
          unclassifiedVolume: 0,
          delta: -1.0,
          totalVolume: 2.0,
          tradeCount: 2,
          unclassifiedTradeCount: 0,
        },
        {
          priceLevel: 73700.5,
          bidVolume: 0,
          askVolume: 2.5,
          unclassifiedVolume: 0,
          delta: 2.5,
          totalVolume: 2.5,
          tradeCount: 3,
          unclassifiedTradeCount: 0,
        },
      ],
    };

    const getMock = vi.fn().mockResolvedValue({
      instrumentId: sampleCandle.instrumentId,
      symbol: 'BTCUSDT',
      provider: 'COINDCX',
      productType: 'FUTURES',
      timeframe: '1m',
      tickSize: 0.1,
      count: 1,
      candles: [sampleCandle],
      hasData: true,
      historicalFootprintAvailable: false,
      aggressorMethod: 'EXCHANGE_MAKER_FLAG',
      provenance: 'COINDCX_FUTURES_LIVE_WS',
      limitation: 'No 10-day historical tick replay.',
      availability: {
        instrumentId: sampleCandle.instrumentId,
        timeframe: '1m',
        hasCapturedFootprint: true,
        capturedCandleCount: 1,
        capturedClusterCount: 2,
        earliestCandleMs: 1794400200000,
        latestCandleMs: 1794400200000,
        retentionDays: 10,
        retentionCutoffMs: 1793536200000,
        historicalFootprintAvailable: false,
        historicalLimitation: 'No 10-day historical tick replay.',
        requestedRangeHasMissingHistory: false,
        recordedGaps: [],
      },
    });
    const latestMock = vi.fn().mockResolvedValue({
      instrumentId: sampleCandle.instrumentId,
      symbol: 'BTCUSDT',
      provider: 'COINDCX',
      productType: 'FUTURES',
      timeframe: '1m',
      available: true,
      candle: sampleCandle,
      provenance: 'COINDCX_FUTURES_LIVE_WS',
      historicalFootprintAvailable: false,
      limitation: 'No 10-day historical tick replay.',
    });
    const availMock = vi.fn().mockResolvedValue({
      instrumentId: sampleCandle.instrumentId,
      timeframe: '1m',
      hasCapturedFootprint: true,
      capturedCandleCount: 1,
      capturedClusterCount: 2,
      earliestCandleMs: 1794400200000,
      latestCandleMs: 1794400200000,
      retentionDays: 10,
      retentionCutoffMs: 1793536200000,
      historicalFootprintAvailable: false,
      historicalLimitation: 'No 10-day historical tick replay.',
      requestedRangeHasMissingHistory: false,
      recordedGaps: [],
    });

    window.insiderview = {
      system: { getStatus: vi.fn(), getDiagnostics: vi.fn(), onStatusChanged: () => () => {} },
      instruments: { list: vi.fn() },
      candles: { get: vi.fn() },
      footprint: { get: getMock, latest: latestMock, availability: availMock },
      windowControls: { minimize: vi.fn(), toggleMaximize: vi.fn(), isMaximized: vi.fn(), close: vi.fn() },
    };

    const client = new BackendCommunicationClient();
    const fpResp = await client.fetchFootprintClusters({
      instrumentId: 'COINDCX:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });
    const latestResp = await client.fetchLatestFootprint({
      instrumentId: 'COINDCX:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });
    const availResp = await client.fetchFootprintAvailability({
      instrumentId: 'COINDCX:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });

    expect(getMock).toHaveBeenCalledTimes(1);
    expect(latestMock).toHaveBeenCalledTimes(1);
    expect(availMock).toHaveBeenCalledTimes(1);
    expect(fpResp.count).toBe(1);
    expect(latestResp.available).toBe(true);
    expect(availResp.retentionDays).toBe(10);

    const uiState = resolveFootprintAvailabilityState({
      candles: fpResp.candles,
      availability: availResp,
      productType: 'FUTURES',
    });
    expect(uiState.kind).toBe('PARTIAL_LIVE_ONLY');
    expect(uiState.hasData).toBe(true);

    const rows = buildFootprintRenderRows(
      sampleCandle.levels,
      (p) => (p === 73700.0 ? 220 : p === 73700.5 ? 200 : null),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].yPx).toBe(220);
    expect(rows[0].bidShare).toBeCloseTo(0.75);
    expect(rows[1].askShare).toBeCloseTo(1.0);
  });
});
