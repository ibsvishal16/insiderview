import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CandleCloseCountdownBadge } from '../components/chart/ChartLiveOverlays';
import { historicalDataManager } from '../services/historical-data-manager';
import { backendClient } from '../services/backend-client';
import { mergeCandlePreservingRange } from '../utils/candle-merge';
import type { CanonicalCandle } from '../types/market';

const makeCandle = (overrides: Partial<CanonicalCandle> = {}): CanonicalCandle => ({
  openTimeMs: Date.UTC(2026, 11, 1, 0, 0, 0),
  open: 111.765,
  high: 112.628,
  low: 111.698,
  close: 112.612,
  volume: 0,
  isComplete: false,
  source: 'EXNESS_API_REST',
  ingestedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, 0)).toISOString(),
  instrumentId: 'EXNESS:FOREX:CADJPY',
  symbol: 'CADJPY',
  timeframe: '1M',
  ...overrides,
});

describe('CADJPY Candle Integrity Repair (Defects A & C)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    (backendClient as unknown as { seriesCache: Map<string, unknown> }).seriesCache?.clear?.();
  });

  it('preserves REST open & accumulated range across first and multiple live quote updates in HistoricalDataManager & BackendClient', async () => {
    const rest1M = makeCandle();
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'EXNESS:FOREX:CADJPY',
      symbol: 'CADJPY',
      timeframe: '1M',
      count: 1,
      candles: [rest1M],
      gaps: [],
      hasMoreBefore: false,
    });

    await historicalDataManager.loadInitialWindow({
      instrumentId: 'EXNESS:FOREX:CADJPY',
      symbol: 'CADJPY',
      timeframe: '1M',
      bypassCache: true,
    });

    // Populate backendClient seriesCache and confirm upsertCachedCandle preserves open=111.765
    (backendClient as unknown as { seriesCache: Map<string, { candles: CanonicalCandle[]; gaps: never[]; cachedAtMs: number }> }).seriesCache.set(
      'EXNESS:FOREX:CADJPY:1M',
      { candles: [rest1M], gaps: [], cachedAtMs: Date.now() },
    );

    const quote1: CanonicalCandle = makeCandle({
      open: 112.612,
      high: 112.612,
      low: 112.498,
      close: 112.498,
      source: 'EXNESS_API_LIVE_QUOTES',
      isComplete: false,
    });
    const quote2: CanonicalCandle = makeCandle({
      open: 112.498,
      high: 112.710,
      low: 112.498,
      close: 112.695,
      source: 'EXNESS_API_LIVE_QUOTES',
      isComplete: false,
    });

    backendClient.upsertCachedCandle('EXNESS:FOREX:CADJPY', '1M', quote1);
    const apply1 = historicalDataManager.applyLiveCandle('EXNESS:FOREX:CADJPY', '1M', quote1);
    expect(apply1.updatedWindow).toBe(true);
    expect(apply1.appliedCandle?.open).toBeCloseTo(111.765, 3);
    expect(apply1.appliedCandle?.low).toBeCloseTo(111.698, 3);
    expect(apply1.appliedCandle?.high).toBeCloseTo(112.628, 3);
    expect(apply1.appliedCandle?.close).toBeCloseTo(112.498, 3);

    backendClient.upsertCachedCandle('EXNESS:FOREX:CADJPY', '1M', quote2);
    const apply2 = historicalDataManager.applyLiveCandle('EXNESS:FOREX:CADJPY', '1M', quote2);
    expect(apply2.appliedCandle?.open).toBeCloseTo(111.765, 3);
    expect(apply2.appliedCandle?.low).toBeCloseTo(111.698, 3);
    expect(apply2.appliedCandle?.high).toBeCloseTo(112.710, 3);
    expect(apply2.appliedCandle?.close).toBeCloseTo(112.695, 3);

    const cachedAfter = (
      backendClient as unknown as { seriesCache: Map<string, { candles: CanonicalCandle[] }> }
    ).seriesCache.get('EXNESS:FOREX:CADJPY:1M')?.candles[0];
    expect(cachedAfter?.open).toBeCloseTo(111.765, 3);
    expect(cachedAfter?.high).toBeCloseTo(112.710, 3);
    expect(cachedAfter?.low).toBeCloseTo(111.698, 3);
    expect(cachedAfter?.close).toBeCloseTo(112.695, 3);
  });

  it('merges deterministically when live quote arrives while loadInitialWindow is still in flight', async () => {
    const restDec1 = makeCandle({
      timeframe: '1D',
      open: 111.765,
      high: 112.507,
      low: 111.698,
      close: 112.427,
    });
    let resolveFetch!: (val: Awaited<ReturnType<typeof backendClient.fetchCandles>>) => void;
    vi.spyOn(backendClient, 'fetchCandles').mockReturnValue(
      new Promise((res) => {
        resolveFetch = res;
      }),
    );

    const loadPromise = historicalDataManager.loadInitialWindow({
      instrumentId: 'EXNESS:FOREX:CADJPY',
      symbol: 'CADJPY',
      timeframe: '1D',
      bypassCache: true,
    });

    // Live quote arrives concurrently BEFORE REST promise resolves
    historicalDataManager.applyLiveCandle(
      'EXNESS:FOREX:CADJPY',
      '1D',
      makeCandle({
        timeframe: '1D',
        open: 112.428,
        high: 112.617,
        low: 112.422,
        close: 112.502,
        source: 'EXNESS_API_LIVE_QUOTES',
        isComplete: false,
      }),
    );

    resolveFetch({
      instrumentId: 'EXNESS:FOREX:CADJPY',
      symbol: 'CADJPY',
      timeframe: '1D',
      count: 1,
      candles: [restDec1],
      gaps: [],
      hasMoreBefore: false,
    });

    const loaded = await loadPromise;
    expect(loaded.candles).toHaveLength(1);
    expect(loaded.candles[0].open).toBeCloseTo(111.765, 3);
    expect(loaded.candles[0].low).toBeCloseTo(111.698, 3);
    expect(loaded.candles[0].high).toBeCloseTo(112.617, 3);
    expect(loaded.candles[0].close).toBeCloseTo(112.502, 3);
  });

  it('never downgrades a completed historical candle or mutates its open on quote-only updates', () => {
    const completed = makeCandle({
      openTimeMs: Date.UTC(2026, 10, 30, 0, 0, 0),
      timeframe: '1D',
      open: 111.957,
      high: 112.051,
      low: 111.650,
      close: 111.768,
      isComplete: true,
      source: 'EXNESS_API_REST',
    });
    const badIncomplete = makeCandle({
      openTimeMs: Date.UTC(2026, 10, 30, 0, 0, 0),
      timeframe: '1D',
      open: 112.000,
      high: 112.000,
      low: 112.000,
      close: 112.000,
      isComplete: false,
      source: 'EXNESS_API_LIVE_QUOTES',
    });

    const merged = mergeCandlePreservingRange(completed, badIncomplete);
    expect(merged.isComplete).toBe(true);
    expect(merged.open).toBeCloseTo(111.957, 3);
    expect(merged.close).toBeCloseTo(111.768, 3);

    // New day bucket creates a separate candle cleanly
    const nextDay = makeCandle({
      openTimeMs: Date.UTC(2026, 11, 2, 0, 0, 0),
      timeframe: '1D',
      open: 112.555,
      high: 112.555,
      low: 112.555,
      close: 112.555,
      isComplete: false,
      source: 'EXNESS_API_LIVE_QUOTES',
    });
    const rollRes = mergeCandlePreservingRange(undefined, nextDay);
    expect(rollRes.openTimeMs).toBe(Date.UTC(2026, 11, 2, 0, 0, 0));
  });

  it('renders 1D, 1W, and 1M candle close countdowns cleanly on one non-wrapping line without vertical clipping', () => {
    const fakeCtrl = {
      priceToCoordinate: () => 120,
    } as unknown as import('../chart-engine').CandlestickChartController;
    const fakeWrapper = {
      clientWidth: 900,
      clientHeight: 500,
    } as unknown as HTMLDivElement;

    for (const [tf, openMs, nowMs, expectedText] of [
      // Forex 1D follows DST-aware NY 17:00 rollover (22:00 UTC in Dec EST -> 04:43:14 remaining from 17:16:46 UTC)
      ['1D', Date.UTC(2026, 11, 1, 0, 0, 0), Date.UTC(2026, 11, 1, 17, 16, 46), '04:43:14'],
      ['1W', Date.UTC(2026, 10, 29, 0, 0, 0), Date.UTC(2026, 11, 1, 17, 17, 1), '4d 06:42:59'],
      ['1M', Date.UTC(2026, 11, 1, 0, 0, 0), Date.UTC(2026, 11, 1, 17, 17, 8), '30d 06:42:52'],
    ] as const) {
      vi.useFakeTimers();
      vi.setSystemTime(nowMs);
      const { unmount } = render(
        <CandleCloseCountdownBadge
          controllerRef={{ current: fakeCtrl }}
          wrapperRef={{ current: fakeWrapper }}
          plotBounds={{ top: 0, left: 48, width: 790, height: 460 }}
          activeTimeframe={tf}
          candles={[makeCandle({ timeframe: tf, openTimeMs: openMs, close: 112.502 })]}
          selectedSymbol="CADJPY"
          selectedInstrumentId="EXNESS:FOREX:CADJPY"
          activeInstrument={{ id: 'EXNESS:FOREX:CADJPY', symbol: 'CADJPY', dataProvider: 'EXNESS_API', assetCategory: 'FOREX' } as never}
          isCandleVisible={true}
          priceScalePosition="right"
          bullishColor="#089981"
          bearishColor="#f23645"
          svgTick={0}
        />,
      );

      const badge = screen.getByTestId('candle-close-countdown');
      expect(badge.textContent).toBe(expectedText);
      expect(badge.style.whiteSpace).toBe('nowrap');
      expect(badge.style.width).toBe('max-content');
      expect(badge.style.minHeight).toBe('19px');
      expect(badge.style.height).toBe('');
      unmount();
      vi.useRealTimers();
    }
  });
});
