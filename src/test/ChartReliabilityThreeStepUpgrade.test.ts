import { describe, expect, it, vi } from 'vitest';
import {
  pairDukascopyBidAskToMidpoint,
  sanitizeSeriesBatchBeforeStorage,
} from '../../electron/storage/candle-quality-gate';
import {
  extractLatestContiguousTail,
  isUnhealedSeriesIslandGap,
} from '../../electron/storage/continuity-watermark';
import { MarketHotCache } from '../../electron/storage/hot-ring-buffer';
import { resolveCanonicalBaseTimeframe } from '../../electron/feeds/timeframe-utils';
import { ExnessRestAdapter } from '../../electron/feeds/exness-rest-adapter';
import { MarketFeedManager } from '../../electron/feeds/market-feed-manager';
import { StorageEngine } from '../../electron/storage/storage-engine';
import type { StoredCandle } from '../../electron/storage/types';
import { mergeCandlePreservingRange } from '../utils/candle-merge';
import { resampleCanonicalCandlesLocally } from '../utils/local-candle-resampler';
import { HistoricalDataManager } from '../services/historical-data-manager';
import { backendClient } from '../services/backend-client';
import { sanitizeCachedCandlesForSeries } from '../mobile/webHistoryCache';
import { sanitizeAndAlignMobileCandles } from '../mobile/mobileTimeframeAlign';
import { sanitizeForexSeriesCandles } from '../../electron/feeds/forex-session-utils';
import { fetchCloudCandles } from '../../cloudflare/worker/src/marketProxy';
import type { CanonicalCandle } from '../types/market';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

function makeStoredCandle(
  overrides: Partial<StoredCandle> & { openTimeMs: number; open: number; close: number },
): StoredCandle {
  const { openTimeMs, open, close, ...rest } = overrides;
  const high = rest.high ?? Math.max(open, close);
  const low = rest.low ?? Math.min(open, close);
  return {
    instrumentId: rest.instrumentId ?? 'EXNESS:FOREX:EURUSD',
    symbol: rest.symbol ?? 'EURUSD',
    provider: rest.provider ?? 'EXNESS_API',
    productType: rest.productType ?? 'FOREX',
    timeframe: rest.timeframe ?? '1m',
    openTimeMs,
    open,
    high: Math.max(open, close, high, low),
    low: Math.min(open, close, high, low),
    close,
    volume: rest.volume ?? 100,
    isComplete: rest.isComplete ?? true,
    source: rest.source ?? 'dukascopy_ecn_midpoint',
    updatedAtMs: rest.updatedAtMs ?? openTimeMs + 60_000,
    ...rest,
  };
}

function makeCanonicalCandle(
  overrides: Partial<CanonicalCandle> & { openTimeMs: number; open: number; close: number },
): CanonicalCandle {
  const { openTimeMs, open, close, ...rest } = overrides;
  const high = rest.high ?? Math.max(open, close);
  const low = rest.low ?? Math.min(open, close);
  return {
    instrumentId: rest.instrumentId ?? 'EXNESS:FOREX:EURUSD',
    symbol: rest.symbol ?? 'EURUSD',
    provider: rest.provider ?? 'EXNESS_API',
    productType: rest.productType ?? 'FOREX',
    timeframe: rest.timeframe ?? '1m',
    openTimeMs,
    open,
    high: Math.max(open, close, high, low),
    low: Math.min(open, close, high, low),
    close,
    volume: rest.volume ?? 100,
    isComplete: rest.isComplete ?? true,
    source: rest.source ?? 'EXNESS_API_REST',
    ingestedAt: rest.ingestedAt ?? new Date(openTimeMs).toISOString(),
    ...rest,
  };
}

describe('Chart Reliability Permanent 3-Step Architecture Upgrade', () => {
  describe('Step 1: Midpoint Basis, Pre-Storage 3-Layer Quality Gate & Authoritative Overwrite', () => {
    it('pairs Dukascopy Bid + Ask rows into true Midpoint OHLC and blocks NY-rollover raw-BID low plunge', () => {
      const wed1000 = Date.UTC(2026, 11, 23, 10, 0, 0);
      const wed2200 = Date.UTC(2026, 11, 23, 22, 0, 0); // NY rollover

      // Normal bar: Bid 1.0800..1.0810, Ask 1.0802..1.0812 -> Midpoint 1.0801..1.0811
      // Rollover bar: Ask stays flat ~1.0810, but raw BID low plunges 120 pips to 1.0690 (> 50 bps spread blowout!)
      const paired = pairDukascopyBidAskToMidpoint({
        bidRows: [
          [wed1000, 1.0800, 1.0810, 1.0798, 1.0808, 40],
          [wed2200, 1.0808, 1.0810, 1.0690, 1.0807, 15],
        ],
        askRows: [
          [wed1000, 1.0802, 1.0812, 1.0800, 1.0810, 60],
          [wed2200, 1.0810, 1.0812, 1.0806, 1.0809, 25],
        ],
        symbol: 'EURUSD',
        bucketMs: 60_000,
        pricePrecision: 5,
      });

      const normal = paired.get(wed1000)!;
      expect(normal.usedMidpoint).toBe(true);
      expect(normal.open).toBeCloseTo(1.0801, 5);
      expect(normal.high).toBeCloseTo(1.0811, 5);
      expect(normal.low).toBeCloseTo(1.0799, 5);
      expect(normal.close).toBeCloseTo(1.0809, 5);
      expect(normal.buyVolume).toBe(60);
      expect(normal.sellVolume).toBe(40);
      expect(normal.volume).toBe(100);

      const rollover = paired.get(wed2200)!;
      expect(rollover.spreadBlowoutSkipped).toBe(true);
      // Rollover downward fake raw-BID wick (1.0690) MUST NOT pull Midpoint low down by 60 pips!
      expect(rollover.low).toBeGreaterThan(1.0800);
    });

    it('produces canonical dukascopy_ecn_midpoint 1m bars in ExnessRestAdapter.fetchBackgroundBidAsk1mChunk', async () => {
      const wedMs = Date.UTC(2026, 11, 23, 12, 0, 0);
      const adapter = new ExnessRestAdapter({
        minPollIntervalMs: 0,
        fetchFn: async (input) => {
          const url = String(input);
          if (url.includes('offer_side=A')) {
            return new Response(
              `cb([[${wedMs - 60_000}, 1.0802, 1.0812, 1.0800, 1.0810, 55]])`,
              { status: 200 },
            );
          }
          return new Response(
            `cb([[${wedMs - 60_000}, 1.0800, 1.0810, 1.0798, 1.0808, 45]])`,
            { status: 200 },
          );
        },
      });

      const bars = await adapter.fetchBackgroundBidAsk1mChunk({
        symbol: 'EURUSD',
        endTimeMs: wedMs,
        limit: 10,
      });
      expect(bars.length).toBe(1);
      expect(bars[0].source).toBe('dukascopy_ecn_midpoint');
      expect(bars[0].open).toBeCloseTo(1.0801, 5);
      expect(bars[0].close).toBeCloseTo(1.0809, 5);
      expect(bars[0].buyVolume).toBe(55);
      expect(bars[0].sellVolume).toBe(45);
    });

    it('pre-storage quality gate drops closed holiday barcodes, clamps isolated bad-tick wicks, preserves genuine news moves, and smooths tiny mixed-source micro-gaps', () => {
      const wedStart = Date.UTC(2026, 11, 23, 10, 0, 0);
      const xmasBarcodeMs = Date.UTC(2026, 11, 25, 8, 0, 0); // Christmas Day closed FX holiday

      // 8 clean baseline 5m bars (~0.0005 range each)
      const baseline: StoredCandle[] = [];
      for (let i = 0; i < 8; i += 1) {
        const px = 0.6010 + i * 0.0001;
        baseline.push(
          makeStoredCandle({
            instrumentId: 'EXNESS:FOREX:CADCHF',
            symbol: 'CADCHF',
            timeframe: '5m',
            openTimeMs: wedStart + i * 300_000,
            open: px,
            high: px + 0.0003,
            low: px - 0.0002,
            close: px + 0.0001,
            source: 'dukascopy_ecn',
          }),
        );
      }

      // Bar 8: isolated 180-pip raw-BID rollover spike wick down to 0.5830 on a tiny body!
      const spikedBar = makeStoredCandle({
        instrumentId: 'EXNESS:FOREX:CADCHF',
        symbol: 'CADCHF',
        timeframe: '5m',
        openTimeMs: wedStart + 8 * 300_000,
        open: 0.6018,
        high: 0.6020,
        low: 0.5830, // 3% fake wick on FX!
        close: 0.6019,
        source: 'dukascopy_ecn',
      });

      // Bar 9: mixed-source Swissquote live transition with tiny 2-bp open drift (0.6019 -> 0.60202)
      const mixedBoundaryBar = makeStoredCandle({
        instrumentId: 'EXNESS:FOREX:CADCHF',
        symbol: 'CADCHF',
        timeframe: '5m',
        openTimeMs: wedStart + 9 * 300_000,
        open: 0.60202,
        high: 0.6022,
        low: 0.60195,
        close: 0.6021,
        source: 'swissquote_live',
      });

      // Bar 10: genuine news breakout with large sustained body -> MUST NOT be clipped
      const realNewsBar = makeStoredCandle({
        instrumentId: 'EXNESS:FOREX:CADCHF',
        symbol: 'CADCHF',
        timeframe: '5m',
        openTimeMs: wedStart + 10 * 300_000,
        open: 0.6021,
        high: 0.6085,
        low: 0.6020,
        close: 0.6080,
        source: 'dukascopy_ecn_midpoint',
      });

      // Holiday barcode bar -> MUST BE DROPPED before storage
      const holidayBar = makeStoredCandle({
        instrumentId: 'EXNESS:FOREX:CADCHF',
        symbol: 'CADCHF',
        timeframe: '5m',
        openTimeMs: xmasBarcodeMs,
        open: 0.6000,
        high: 0.6025,
        low: 0.5980,
        close: 0.5990,
        source: 'swissquote_live',
      });

      const res = sanitizeSeriesBatchBeforeStorage([
        ...baseline,
        spikedBar,
        mixedBoundaryBar,
        realNewsBar,
        holidayBar,
      ]);

      expect(res.stats.droppedClosedCalendar).toBe(1);
      expect(res.stats.clampedSpikeWicks).toBe(1);
      expect(res.stats.smoothedMixedGaps).toBe(1);

      const outSpike = res.candles.find((c) => c.openTimeMs === spikedBar.openTimeMs)!;
      expect(outSpike.low).toBeGreaterThan(0.598); // 0.5830 fake wick neutralized!

      const outMixed = res.candles.find((c) => c.openTimeMs === mixedBoundaryBar.openTimeMs)!;
      expect(outMixed.open).toBeCloseTo(0.6019, 5); // tiny Bid<->Mid jump smoothed!

      const outNews = res.candles.find((c) => c.openTimeMs === realNewsBar.openTimeMs)!;
      expect(outNews.high).toBeCloseTo(0.6085, 5); // real news move preserved untouched!
      expect(outNews.close).toBeCloseTo(0.6080, 5);
    });

    it('authoritative finalized historical bar cleanly overwrites a polluted live-quote spike wick in mergeCandlePreservingRange', () => {
      const openMs = Date.UTC(2026, 11, 23, 14, 0, 0);
      const pollutedLive = makeCanonicalCandle({
        openTimeMs: openMs,
        timeframe: '5m',
        open: 0.4648,
        high: 0.4650,
        low: 0.4510, // bad live quote tick plunged 138 pips!
        close: 0.4647,
        isComplete: false,
        source: 'EXNESS_API_LIVE_QUOTES',
      });

      const authoritativeClosed = makeCanonicalCandle({
        openTimeMs: openMs,
        timeframe: '5m',
        open: 0.4648,
        high: 0.4651,
        low: 0.4645, // clean official close
        close: 0.4649,
        volume: 850,
        isComplete: true,
        source: 'EXNESS_API_REST',
      });

      const merged = mergeCandlePreservingRange(pollutedLive, authoritativeClosed);
      expect(merged.isComplete).toBe(true);
      expect(merged.low).toBeCloseTo(0.4645, 5); // Polluted 0.4510 live wick GONE!
      expect(merged.high).toBeCloseTo(0.4651, 5);
      expect(merged.close).toBeCloseTo(0.4649, 5);
    });
  });

  describe('Step 2: 3-Base-Resolution RAM Engine, Contiguous Watermark & Shared Multi-Chart Stream', () => {
    it('maps derived timeframes cleanly to the 3 canonical base resolutions (1m / 1h / 1D)', () => {
      expect(resolveCanonicalBaseTimeframe('1m')).toBeNull();
      expect(resolveCanonicalBaseTimeframe('5m')).toBe('1m');
      expect(resolveCanonicalBaseTimeframe('15m')).toBe('1m');
      expect(resolveCanonicalBaseTimeframe('30m')).toBe('1m');
      expect(resolveCanonicalBaseTimeframe('1h')).toBeNull();
      expect(resolveCanonicalBaseTimeframe('4h')).toBe('1h');
      expect(resolveCanonicalBaseTimeframe('12h')).toBe('1h');
      expect(resolveCanonicalBaseTimeframe('1D')).toBeNull();
      expect(resolveCanonicalBaseTimeframe('1W')).toBe('1D');
      expect(resolveCanonicalBaseTimeframe('1M')).toBe('1D');
    });

    it('resamples 5m/15m directly from Tier-1 RAM 1m base in < 5ms and rolls up live ticks into warm derived timeframes', () => {
      const hot = new MarketHotCache();
      const startMs = Date.UTC(2026, 11, 23, 10, 0, 0);
      const bars1m: StoredCandle[] = [];
      for (let i = 0; i < 60; i += 1) {
        const px = 1.1000 + i * 0.0001;
        bars1m.push(
          makeStoredCandle({
            timeframe: '1m',
            openTimeMs: startMs + i * 60_000,
            open: px,
            high: px + 0.0002,
            low: px - 0.0001,
            close: px + 0.0001,
            volume: 10,
            isComplete: i < 59,
          }),
        );
      }
      hot.upsertCandlesBatch(bars1m);
      hot.markCandleSeriesHydrated('EXNESS:FOREX:EURUSD', '1m');

      const derived5m = hot.resampleFromBaseInRam('EXNESS:FOREX:EURUSD', '5m', 12);
      expect(derived5m).not.toBeNull();
      expect(derived5m!.length).toBe(12);
      expect(derived5m![0].open).toBeCloseTo(1.1000, 5);
      expect(derived5m![0].close).toBeCloseTo(1.1005, 5);
      expect(hot.ramResampleHits).toBe(1);

      // Seed derived 5m into hotCache, then send a live 1m tick and verify live roll-up updates 5m automatically
      hot.upsertCandlesBatch(derived5m!);
      const liveTick1m = makeStoredCandle({
        timeframe: '1m',
        openTimeMs: startMs + 59 * 60_000,
        open: 1.1059,
        high: 1.1088,
        low: 1.1058,
        close: 1.1085,
        isComplete: false,
        updatedAtMs: Date.now(),
      });
      hot.upsertCandle(liveTick1m);
      const rolled = hot.rollUpLiveCandleToCachedDerived(liveTick1m);
      expect(rolled.length).toBeGreaterThanOrEqual(1);
      const latest5m = hot.getRecentCandles('EXNESS:FOREX:EURUSD', '5m', 1)![0];
      expect(latest5m.high).toBeCloseTo(1.1088, 5);
      expect(latest5m.close).toBeCloseTo(1.1085, 5);
    });

    it('isolates the latest contiguous tail on unbounded loads instead of stitching a Dec 5 -> Dec 23 disconnected island gap', () => {
      // Dec 4 14:00 UTC (island 1) vs Dec 23 05:00 UTC (island 2 — 18-day midweek gap!)
      const dec4 = Date.UTC(2026, 11, 4, 14, 0, 0);
      const dec23 = Date.UTC(2026, 11, 23, 5, 0, 0);
      const poisoned: StoredCandle[] = [
        makeStoredCandle({ instrumentId: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', timeframe: '5m', openTimeMs: dec4, open: 3780, close: 3785 }),
        makeStoredCandle({ instrumentId: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', timeframe: '5m', openTimeMs: dec4 + 300_000, open: 3785, close: 3792 }),
        makeStoredCandle({ instrumentId: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', timeframe: '5m', openTimeMs: dec23, open: 3628, close: 3620 }),
        makeStoredCandle({ instrumentId: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', timeframe: '5m', openTimeMs: dec23 + 300_000, open: 3620, close: 3615 }),
        makeStoredCandle({ instrumentId: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', timeframe: '5m', openTimeMs: dec23 + 600_000, open: 3615, close: 3610 }),
      ];

      const extracted = extractLatestContiguousTail(poisoned, '5m', 'EXNESS:FOREX:XAUUSD', 'XAUUSD');
      expect(extracted.hasDisconnectedIsland).toBe(true);
      expect(extracted.droppedOlderIslandCount).toBe(2);
      expect(extracted.candles.map((c) => c.openTimeMs)).toEqual([
        dec23,
        dec23 + 300_000,
        dec23 + 600_000,
      ]);

      // Legitimate Forex Friday -> Sunday weekend gap MUST NOT be treated as an island hole!
      const friClose = Date.UTC(2026, 11, 18, 21, 55, 0);
      const sunOpen = Date.UTC(2026, 11, 20, 22, 0, 0);
      expect(isUnhealedSeriesIslandGap(friClose, sunOpen, '5m', 300_000, 'EXNESS:FOREX:XAUUSD', 'XAUUSD')).toBe(false);
    });

    it('shares ONE upstream EXNESS poll across multi-chart panes watching the same symbol on 5m, 15m, and 1h', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-shared-stream-'));
      const storage = new StorageEngine({
        baseDir: tmpDir,
        sqliteDbPath: ':memory:',
        duckDbPath: ':memory:',
        enableTickJournal: false,
        enableBootBackup: false,
      });
      await storage.start();
      try {
        const nowMs = Date.UTC(2026, 11, 23, 14, 10, 0); // Wednesday active market
        vi.useFakeTimers();
        vi.setSystemTime(nowMs);

        // Seed 1 bar per timeframe so leases are warm
        storage.ingestCandles([
          makeStoredCandle({ instrumentId: 'EXNESS:FOREX:AUDUSD', symbol: 'AUDUSD', timeframe: '5m', openTimeMs: nowMs, open: 0.6510, close: 0.6512, isComplete: false, updatedAtMs: nowMs }),
          makeStoredCandle({ instrumentId: 'EXNESS:FOREX:AUDUSD', symbol: 'AUDUSD', timeframe: '15m', openTimeMs: Date.UTC(2026, 11, 23, 14, 0, 0), open: 0.6508, close: 0.6512, isComplete: false, updatedAtMs: nowMs }),
          makeStoredCandle({ instrumentId: 'EXNESS:FOREX:AUDUSD', symbol: 'AUDUSD', timeframe: '1h', openTimeMs: Date.UTC(2026, 11, 23, 14, 0, 0), open: 0.6505, close: 0.6512, isComplete: false, updatedAtMs: nowMs }),
        ]);

        const fetchCandlesMock = vi.fn(async (req: { timeframe: string }) => {
          const openTimeMs =
            req.timeframe === '5m'
              ? nowMs
              : Date.UTC(2026, 11, 23, 14, 0, 0);
          return [
            makeStoredCandle({
              instrumentId: 'EXNESS:FOREX:AUDUSD',
              symbol: 'AUDUSD',
              timeframe: req.timeframe,
              openTimeMs,
              open: 0.6510,
              high: 0.6525,
              low: 0.6510,
              close: 0.6522,
              isComplete: false,
              updatedAtMs: Date.now(),
            }),
          ];
        });

        const fakeExnessAdapter = {
          id: 'EXNESS_API',
          displayName: 'Exness Test',
          canHandle: (id: string) => id.startsWith('EXNESS:'),
          listInstruments: async () => [],
          fetchCandles: fetchCandlesMock,
          fetchRecentTrades: async () => [],
          fetchOrderBook: async () => ({} as never),
          getStatus: () => [],
        };

        const mgr = new MarketFeedManager({
          storage,
          adapters: [fakeExnessAdapter as never],
          enableAutoPoll: false,
          enableWebSocket: false,
        });

        await mgr.subscribe({ instrumentId: 'EXNESS:FOREX:AUDUSD', symbol: 'AUDUSD', timeframe: '5m', ownerId: 'pane-1' });
        await mgr.subscribe({ instrumentId: 'EXNESS:FOREX:AUDUSD', symbol: 'AUDUSD', timeframe: '15m', ownerId: 'pane-2' });
        await mgr.subscribe({ instrumentId: 'EXNESS:FOREX:AUDUSD', symbol: 'AUDUSD', timeframe: '1h', ownerId: 'pane-3' });

        // First poll seeds lastPolledAtMs (outage/init); advance 2s for steady-state shared sweep
        await mgr.pollActiveSubscriptions({ force: true });
        fetchCandlesMock.mockClear();

        vi.setSystemTime(nowMs + 2_000);
        await mgr.pollActiveSubscriptions();

        // ONLY ONE upstream fetch (the lowest timeframe: 5m) should fire for all 3 panes!
        expect(fetchCandlesMock).toHaveBeenCalledTimes(1);
        expect(fetchCandlesMock.mock.calls[0][0].timeframe).toBe('5m');

        // All 3 timeframes in storage must reflect the exact same live close 0.6522!
        const c15 = (await storage.getCandles({ instrumentId: 'EXNESS:FOREX:AUDUSD', symbol: 'AUDUSD', timeframe: '15m', limit: 1 })).candles[0];
        const c1h = (await storage.getCandles({ instrumentId: 'EXNESS:FOREX:AUDUSD', symbol: 'AUDUSD', timeframe: '1h', limit: 1 })).candles[0];
        expect(c15.close).toBeCloseTo(0.6522, 5);
        expect(c1h.close).toBeCloseTo(0.6522, 5);
      } finally {
        vi.useRealTimers();
        await storage.stop();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('Step 3: Renderer RAM Local Resampler & Instant SWR Timeframe Switching', () => {
    it('instantly synthesizes 15m and 1h SWR windows in renderer RAM from warm 1m candles with zero IPC and rolls up live ticks', async () => {
      const wedNow = Date.UTC(2026, 11, 23, 14, 0, 0);
      vi.useFakeTimers();
      vi.setSystemTime(wedNow);
      const fetchSpy = vi.spyOn(backendClient, 'fetchCandles');
      try {
        const hdm = new HistoricalDataManager();
        const start1m = wedNow - 300 * 60_000; // 5 hours of 1m bars = 20 x 15m bars = 5 x 1h bars
        const bars1m: CanonicalCandle[] = [];
        for (let i = 0; i < 300; i += 1) {
          const px = 1.0800 + i * 0.00005;
          bars1m.push(
            makeCanonicalCandle({
              timeframe: '1m',
              openTimeMs: start1m + i * 60_000,
              open: px,
              high: px + 0.0001,
              low: px - 0.00005,
              close: px + 0.00004,
              volume: 5,
              isComplete: i < 299,
            }),
          );
        }

        // Seed ONLY 1m into renderer RAM cache via loadInitialWindow
        fetchSpy.mockResolvedValueOnce({
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          timeframe: '1m',
          count: bars1m.length,
          candles: bars1m,
          gaps: [],
          coverage: undefined,
          hasMoreBefore: true,
        });
        await hdm.loadInitialWindow({
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          timeframe: '1m',
          limit: 300,
        });
        fetchSpy.mockClear();

        // Switching to 15m or 1h gets an instant `< 3ms` locally resampled SWR preview (zero IPC!)
        const swr15m = hdm.peekSwrSeriesWindow('EXNESS:FOREX:EURUSD', '15m');
        expect(swr15m).not.toBeNull();
        expect(swr15m!.candles.length).toBe(20);
        expect(swr15m!.candles[0].open).toBeCloseTo(bars1m[0].open, 5);
        expect(fetchSpy).not.toHaveBeenCalled();

        const swr1h = hdm.peekSwrSeriesWindow('EXNESS:FOREX:EURUSD', '1h');
        expect(swr1h).not.toBeNull();
        expect(swr1h!.candles.length).toBe(5);
        expect(fetchSpy).not.toHaveBeenCalled();

        // Seed 15m explicitly, push a live 1m tick -> verify 15m cache updates in RAM automatically!
        fetchSpy.mockResolvedValueOnce({
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          timeframe: '15m',
          count: swr15m!.candles.length,
          candles: swr15m!.candles,
          gaps: [],
          coverage: undefined,
          hasMoreBefore: true,
        });
        await hdm.loadInitialWindow({
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          timeframe: '15m',
          limit: 20,
        });

        hdm.applyLiveCandle(
          'EXNESS:FOREX:EURUSD',
          '1m',
          makeCanonicalCandle({
            timeframe: '1m',
            openTimeMs: wedNow - 60_000,
            open: 1.0950,
            high: 1.0999,
            low: 1.0948,
            close: 1.0995,
            isComplete: false,
          }),
        );
        const updated15m = hdm.peekSeriesWindow('EXNESS:FOREX:EURUSD', '15m')!;
        expect(updated15m.candles[updated15m.candles.length - 1].high).toBeCloseTo(1.0999, 5);
        expect(updated15m.candles[updated15m.candles.length - 1].close).toBeCloseTo(1.0995, 5);
      } finally {
        fetchSpy.mockRestore();
        vi.useRealTimers();
      }
    });

    it('aligns locally resampled Forex 4h buckets strictly to DST-aware NY 17:00 rollover', () => {
      // Dec 23 2026 (EST -> NY rollover 22:00 UTC -> 4h buckets: 22:00, 02:00, 06:00, 10:00, 14:00, 18:00 UTC)
      const start1h = Date.UTC(2026, 11, 22, 22, 0, 0);
      const bars1h: CanonicalCandle[] = [];
      for (let i = 0; i < 8; i += 1) {
        bars1h.push(
          makeCanonicalCandle({
            timeframe: '1h',
            openTimeMs: start1h + i * 3_600_000,
            open: 1.08 + i * 0.001,
            close: 1.0805 + i * 0.001,
          }),
        );
      }
      const derived4h = resampleCanonicalCandlesLocally(
        bars1h,
        '4h',
        'EXNESS:FOREX:EURUSD',
        start1h + 9 * 3_600_000,
      );
      expect(derived4h.length).toBe(2);
      expect(derived4h[0].openTimeMs).toBe(Date.UTC(2026, 11, 22, 22, 0, 0));
      expect(derived4h[1].openTimeMs).toBe(Date.UTC(2026, 11, 23, 2, 0, 0));
    });

    it('purges zombie Dec 25 Christmas bars from browser IndexedDB cache and keeps Desktop vs Browser 4h rollover wicks identical', () => {
      const dec24_1400 = Date.UTC(2026, 11, 24, 14, 0, 0);
      const dec24_1800 = Date.UTC(2026, 11, 24, 18, 0, 0);
      const dec24_2200_xmas = Date.UTC(2026, 11, 24, 22, 0, 0); // Christmas NY trading day start
      const dec25_0200_xmas = Date.UTC(2026, 11, 25, 2, 0, 0);

      const idbBars: CanonicalCandle[] = [
        makeCanonicalCandle({ instrumentId: 'EXNESS:FOREX:CADCHF', symbol: 'CADCHF', timeframe: '4h', openTimeMs: dec24_1400, open: 0.6015, high: 0.6020, low: 0.6007, close: 0.60086, volume: 42000 }),
        makeCanonicalCandle({ instrumentId: 'EXNESS:FOREX:CADCHF', symbol: 'CADCHF', timeframe: '4h', openTimeMs: dec24_1800, open: 0.60086, high: 0.60141, low: 0.60027, close: 0.60122, volume: 54615.16 }),
        makeCanonicalCandle({ instrumentId: 'EXNESS:FOREX:CADCHF', symbol: 'CADCHF', timeframe: '4h', openTimeMs: dec24_2200_xmas, open: 0.60089, high: 0.60105, low: 0.59937, close: 0.60099, volume: 58.05 }),
        makeCanonicalCandle({ instrumentId: 'EXNESS:FOREX:CADCHF', symbol: 'CADCHF', timeframe: '4h', openTimeMs: dec25_0200_xmas, open: 0.60099, high: 0.60102, low: 0.59850, close: 0.60095, volume: 22.1 }),
      ];

      const cleanedIdb = sanitizeCachedCandlesForSeries(idbBars, 'EXNESS:FOREX:CADCHF', '4h');
      expect(cleanedIdb.map((c) => c.openTimeMs)).toEqual([dec24_1400, dec24_1800]);
      expect(cleanedIdb[cleanedIdb.length - 1].close).toBeCloseTo(0.60122, 5);

      // Verify Browser and Desktop repair a 25-pip NY-rollover 4h raw-BID downward wick identically
      const t0 = Date.UTC(2026, 11, 21, 6, 0, 0);
      const rawDesktop: StoredCandle[] = [];
      const rawBrowser: CanonicalCandle[] = [];
      for (let i = 0; i < 8; i += 1) {
        const ts = t0 + i * 14_400_000;
        const isRolloverBar = ts === Date.UTC(2026, 11, 21, 22, 0, 0);
        const low = isRolloverBar ? 0.5985 : 0.6012; // 27-pip raw-BID rollover wick on CADCHF 4h!
        rawDesktop.push(
          makeStoredCandle({
            instrumentId: 'EXNESS:FOREX:CADCHF',
            symbol: 'CADCHF',
            timeframe: '4h',
            openTimeMs: ts,
            open: 0.6018,
            high: 0.6024,
            low,
            close: 0.6019,
            source: 'dukascopy_ecn',
          }),
        );
        rawBrowser.push(
          makeCanonicalCandle({
            instrumentId: 'EXNESS:FOREX:CADCHF',
            symbol: 'CADCHF',
            timeframe: '4h',
            openTimeMs: ts,
            open: 0.6018,
            high: 0.6024,
            low,
            close: 0.6019,
            source: 'cloudflare_edge',
          }),
        );
      }

      const desktopClean = sanitizeForexSeriesCandles(rawDesktop, '4h', 14_400_000, 'CADCHF').candles;
      const browserClean = sanitizeAndAlignMobileCandles(
        rawBrowser,
        { id: 'EXNESS:FOREX:CADCHF', provider: 'EXNESS_API', symbol: 'CADCHF' },
        '4h',
      );
      const dRoll = desktopClean.find((c) => c.openTimeMs === Date.UTC(2026, 11, 21, 22, 0, 0))!;
      const bRoll = browserClean.find((c) => c.openTimeMs === Date.UTC(2026, 11, 21, 22, 0, 0))!;
      expect(dRoll.low).toBeGreaterThan(0.6005);
      expect(bRoll.low).toBeGreaterThan(0.6005);
      expect(bRoll.low).toBeCloseTo(dRoll.low, 5);
    });

    it('Cloudflare Worker pairs Dukascopy Bid + Ask into true Midpoint OHLC, blocks rollover plunge, and falls back gracefully on Ask 429', async () => {
      const wed1000 = Date.UTC(2026, 11, 23, 10, 0, 0);
      const wed2200 = Date.UTC(2026, 11, 23, 22, 0, 0);
      const nowMock = Date.UTC(2026, 11, 24, 8, 0, 0);
      vi.useFakeTimers();
      vi.setSystemTime(nowMock);
      try {
        const pairedFetch = vi.fn(async (input: string) => {
          const u = new URL(input);
          if (u.searchParams.get('offer_side') === 'A') {
            return new Response(
              `cb([[${wed1000}, 0.60120, 0.60160, 0.60100, 0.60140, 60],[${wed2200}, 0.60140, 0.60150, 0.60110, 0.60135, 30]])`,
              { status: 200 },
            );
          }
          return new Response(
            `cb([[${wed1000}, 0.60100, 0.60140, 0.60080, 0.60120, 40],[${wed2200}, 0.60120, 0.60130, 0.59200, 0.60115, 20]])`,
            { status: 200 },
          );
        });

        const midBars = await fetchCloudCandles(
          { provider: 'EXNESS_API', symbol: 'CADCHF', timeframe: '1h', limit: 10, skipQuoteOverlay: true },
          pairedFetch as never,
        );
        expect(midBars.length).toBe(2);
        // Normal bar: exact Midpoint (Bid + Ask) / 2 + real Ask/Bid volume split
        expect(midBars[0].open).toBeCloseTo(0.60110, 5);
        expect(midBars[0].close).toBeCloseTo(0.60130, 5);
        expect(midBars[0].buyVolume).toBe(60);
        expect(midBars[0].sellVolume).toBe(40);
        // Rollover bar: 92-pip raw-BID low plunge (0.59200) MUST NOT drag Midpoint low down!
        expect(midBars[1].low).toBeGreaterThan(0.60080);

        // Graceful fallback when Ask side returns HTTP 429
        const ask429Fetch = vi.fn(async (input: string) => {
          const u = new URL(input);
          if (u.searchParams.get('offer_side') === 'A') {
            return new Response('Too Many Requests', { status: 429 });
          }
          return new Response(
            `cb([[${wed1000}, 0.60100, 0.60140, 0.60080, 0.60120, 40]])`,
            { status: 200 },
          );
        });
        const fallbackBars = await fetchCloudCandles(
          { provider: 'EXNESS_API', symbol: 'CADCHF', timeframe: '1h', limit: 10, skipQuoteOverlay: true },
          ask429Fetch as never,
        );
        expect(fallbackBars.length).toBe(1);
        expect(fallbackBars[0].close).toBeCloseTo(0.60120, 5);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
