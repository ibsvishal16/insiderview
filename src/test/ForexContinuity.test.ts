import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ExnessRestAdapter } from '../../electron/feeds/exness-rest-adapter';
import { ForexBootstrapSyncService } from '../../electron/feeds/forex-bootstrap-sync';
import { StorageEngine } from '../../electron/storage/storage-engine';
import { isCandleSeriesContinuous, isForexMarketClosedAt } from '../utils/timeframe';
import { HistoricalDataManager } from '../services/historical-data-manager';
import { backendClient } from '../services/backend-client';
import type { CanonicalCandle } from '../types/market';

function makeFxCandle(openTimeMs: number, timeframe: string = '1h'): CanonicalCandle {
  return {
    instrumentId: 'EXNESS:FOREX:EURUSD',
    symbol: 'EURUSD',
    timeframe,
    openTimeMs,
    open: 1.084,
    high: 1.085,
    low: 1.083,
    close: 1.0845,
    volume: 0,
    isComplete: true,
    source: 'EXNESS_API_REST',
    ingestedAt: '2026-11-26T00:00:00.000Z',
  };
}

describe('Forex Candle Series Continuity & Cache Invalidation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('permits legitimate Fri->Sun weekend closures but detects weekday missing candles', () => {
    const fri20 = Date.UTC(2026, 10, 13, 20, 0, 0);
    const fri21 = Date.UTC(2026, 10, 13, 21, 0, 0);
    const sun22 = Date.UTC(2026, 10, 15, 22, 0, 0);
    const sun23 = Date.UTC(2026, 10, 15, 23, 0, 0);

    expect(
      isCandleSeriesContinuous(
        [
          { openTimeMs: fri20 },
          { openTimeMs: fri21 },
          { openTimeMs: sun22 },
          { openTimeMs: sun23 },
        ],
        '1h',
        'EXNESS:FOREX:EURUSD',
      ),
    ).toBe(true);

    // Saturday market closed check against Friday close candle
    const satNoon = Date.UTC(2026, 10, 14, 12, 0, 0);
    expect(isForexMarketClosedAt(satNoon, fri21, 'EXNESS:FOREX:EURUSD')).toBe(true);

    // Weekday missing hour gap (Wed 11:00 -> Wed 13:00) must fail continuity
    const wed11 = Date.UTC(2026, 10, 25, 11, 0, 0);
    const wed13 = Date.UTC(2026, 10, 25, 13, 0, 0);
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: wed11 }, { openTimeMs: wed13 }],
        '1h',
        'EXNESS:FOREX:EURUSD',
      ),
    ).toBe(false);

    // XAUUSD daily break (21:45 -> 23:00 on 15m) is normal and continuous
    const xau2145 = Date.UTC(2026, 10, 10, 21, 45, 0);
    const xau2300 = Date.UTC(2026, 10, 10, 23, 0, 0);
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: xau2145 }, { openTimeMs: xau2300 }],
        '15m',
        'EXNESS:FOREX:XAUUSD',
      ),
    ).toBe(true);
  });

  it('evicts gapped Forex RAM series in HistoricalDataManager and reloads clean bars', async () => {
    const hdm = new HistoricalDataManager();
    const baseHour = Math.floor(Date.now() / 3_600_000) * 3_600_000;

    // Seed broken Forex response on first load (gap at baseHour - 2h)
    const fetchSpy = vi
      .spyOn(backendClient, 'fetchCandles')
      .mockResolvedValueOnce({
        instrumentId: 'EXNESS:FOREX:GBPUSD',
        symbol: 'GBPUSD',
        timeframe: '1h',
        count: 3,
        candles: [
          makeFxCandle(baseHour - 4 * 3_600_000, '1h'),
          makeFxCandle(baseHour - 3 * 3_600_000, '1h'),
          // Missing baseHour - 2h and - 1h!
          makeFxCandle(baseHour, '1h'),
        ],
        gaps: [],
        hasMoreBefore: false,
      })
      .mockResolvedValueOnce({
        instrumentId: 'EXNESS:FOREX:GBPUSD',
        symbol: 'GBPUSD',
        timeframe: '1h',
        count: 5,
        candles: [
          makeFxCandle(baseHour - 4 * 3_600_000, '1h'),
          makeFxCandle(baseHour - 3 * 3_600_000, '1h'),
          makeFxCandle(baseHour - 2 * 3_600_000, '1h'),
          makeFxCandle(baseHour - 1 * 3_600_000, '1h'),
          makeFxCandle(baseHour, '1h'),
        ],
        gaps: [],
        hasMoreBefore: false,
      });

    await hdm.loadInitialWindow({
      instrumentId: 'EXNESS:FOREX:GBPUSD',
      symbol: 'GBPUSD',
      timeframe: '1h',
    });

    // Cached series contains weekday gap -> must NOT return broken cached bars!
    expect(hdm.getSeriesWindow('EXNESS:FOREX:GBPUSD', '1h')).toBeNull();

    const healed = await hdm.loadInitialWindow({
      instrumentId: 'EXNESS:FOREX:GBPUSD',
      symbol: 'GBPUSD',
      timeframe: '1h',
    });
    expect(healed.candles).toHaveLength(5);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(hdm.getSeriesWindow('EXNESS:FOREX:GBPUSD', '1h')).not.toBeNull();
  });

  it('treats Forex 1D weekend skips and Metals/Oil 1h breaks as continuous and never wipes active scroll-left pagination on live ticks', async () => {
    // 1. GBPAUD 1D Friday -> Sunday (48h) and Friday -> Monday (72h) must be continuous
    const friDaily = Date.UTC(2026, 10, 20, 0, 0, 0);
    const sunDaily = Date.UTC(2026, 10, 22, 0, 0, 0);
    const monDaily = Date.UTC(2026, 10, 23, 0, 0, 0);
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: friDaily }, { openTimeMs: sunDaily }],
        '1D',
        'EXNESS:FOREX:GBPAUD',
      ),
    ).toBe(true);
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: friDaily }, { openTimeMs: monDaily }],
        '1D',
        'EXNESS:FOREX:GBPAUD',
      ),
    ).toBe(true);

    // 2. XAUUSD / USOIL 1h daily 20:00Z -> 22:00Z CME break must be continuous
    const oct28_20 = Date.UTC(2026, 9, 28, 20, 0, 0);
    const oct28_22 = Date.UTC(2026, 9, 28, 22, 0, 0);
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: oct28_20 }, { openTimeMs: oct28_22 }],
        '1h',
        'EXNESS:FOREX:XAUUSD',
      ),
    ).toBe(true);
    expect(
      isCandleSeriesContinuous(
        [{ openTimeMs: oct28_20 }, { openTimeMs: oct28_22 }],
        '1h',
        'EXNESS:FOREX:USOIL',
      ),
    ).toBe(true);

    // 3. peekSeriesWindow must NEVER delete active seriesMap entry so scroll-left stays alive
    const hdm = new HistoricalDataManager();
    const t0 = Date.UTC(2026, 10, 25, 11, 0, 0);
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValueOnce({
      instrumentId: 'EXNESS:FOREX:GBPAUD',
      symbol: 'GBPAUD',
      timeframe: '1h',
      count: 2,
      candles: [
        makeFxCandle(t0, '1h'),
        makeFxCandle(t0 + 2 * 3_600_000, '1h'), // even with an irregular gap
      ],
      gaps: [],
      hasMoreBefore: true,
    });
    await hdm.loadInitialWindow({
      instrumentId: 'EXNESS:FOREX:GBPAUD',
      symbol: 'GBPAUD',
      timeframe: '1h',
    });
    expect(hdm.peekSeriesWindow('EXNESS:FOREX:GBPAUD', '1h')).not.toBeNull();
    expect(hdm.shouldPrefetchOlder('EXNESS:FOREX:GBPAUD', '1h', { from: -20, to: 100 })).toBe(true);
  });

  it('trips Dukascopy HTTP 429 circuit breaker immediately without retry spam and keeps EURUSD LIVE via Swissquote BBO', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 11, 9, 14, 0, 0)); // Open Forex weekday (Wed 14:00 UTC)
    try {
    let dukaCalls = 0;
    let sqCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('freeserv.dukascopy.com')) {
        dukaCalls += 1;
        return new Response('{"error":"Too Many Requests (Rate limited)."}', {
          status: 429,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('forex-data-feed.swissquote.com')) {
        sqCalls += 1;
        return new Response(
          JSON.stringify([{ ts: Date.now(), spreadProfilePrices: [{ bid: 1.08754, ask: 1.08762 }] }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('[]', { status: 200 });
    };

    const adapter = new ExnessRestAdapter({ fetchFn: mockFetch });
    await expect(
      adapter.fetchCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', timeframe: '1h', limit: 17 }),
    ).rejects.toThrow(/429/);

    expect(dukaCalls).toBe(1);
    expect(adapter.getDukascopyRateLimitRemainingMs()).toBeGreaterThanOrEqual(25_000);

    // Second call during cooldown must fail-fast WITHOUT making another network request to freeserv
    await expect(
      adapter.fetchCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', timeframe: '1h', limit: 17 }),
    ).rejects.toThrow(/cooldown/i);
    expect(dukaCalls).toBe(1);

    // Live Swissquote BBO overlay on locally cached DuckDB candle keeps EURUSD LIVE with zero 429 errors!
    const nowBucket = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    const ticked = await adapter.tickCandleWithSwissquote('EXNESS:FOREX:EURUSD', '1h', [
      {
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '1h',
        openTimeMs: nowBucket,
        open: 1.08734,
        high: 1.0875,
        low: 1.0872,
        close: 1.0874,
        volume: 10,
        isComplete: false,
        source: 'dukascopy_ecn',
        updatedAtMs: Date.now() - 5_000,
      },
    ]);
    expect(sqCalls).toBe(1);
    expect(ticked).not.toBeNull();
    expect(ticked![ticked!.length - 1].close).toBeCloseTo(1.08758, 5);
    expect(adapter.getStatus()[0].status).toBe('OK');
    } finally {
      vi.useRealTimers();
    }
  });

  it('automatically fills missed PC-off / sleep downtime gap via Stage 4 delta_catchup on restart without re-downloading 2Y history', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-forex-delta-'));
    const storage = new StorageEngine({ baseDir: tmpDir, enableBootBackup: false, enableTickJournal: false });
    await storage.start();

    try {
      // Seed SQLite with a completed initial 2Y sync whose last sync was 18 hours ago (PC turned off overnight)
      const eighteenHoursAgo = Date.now() - 18 * 3_600_000;
      storage.appStore.saveSetting(
        'forex_bootstrap_sync_v1',
        {
          version: 1,
          paused: false,
          anchorNowMs: eighteenHoursAgo,
          symbols: {
            EURUSD: {
              dailyCursorMs: eighteenHoursAgo - 730 * 86_400_000,
              dailyDone: true,
              hourlyCursorMs: eighteenHoursAgo - 730 * 86_400_000,
              hourlyDone: true,
              bidAskCursorMs: eighteenHoursAgo - 30 * 86_400_000,
              bidAskDone: true,
              lastDeltaSyncedAtMs: eighteenHoursAgo,
              barsDownloaded: 1000,
              updatedAtMs: eighteenHoursAgo,
            },
          },
        },
        'sync',
      );

      const calls: Array<{ kind: string; tf: string; limit?: number }> = [];
      const mockAdapter = {
        getDukascopyRateLimitRemainingMs: () => 0,
        fetchBackgroundOhlcChunk: async (p: { symbol: string; timeframe: '1D' | '1h' | '1m'; endTimeMs: number; limit?: number }) => {
          calls.push({ kind: 'ohlc', tf: p.timeframe, limit: p.limit });
          return [
            {
              instrumentId: 'EXNESS:FOREX:EURUSD',
              symbol: 'EURUSD',
              provider: 'EXNESS_API',
              productType: 'FOREX',
              timeframe: p.timeframe,
              openTimeMs: eighteenHoursAgo - 60_000,
              open: 1.085,
              high: 1.087,
              low: 1.084,
              close: 1.0865,
              volume: 100,
              isComplete: true,
              source: 'dukascopy_ecn',
              updatedAtMs: Date.now(),
            },
          ];
        },
        fetchBackgroundBidAsk1mChunk: async (p: { symbol: string; endTimeMs: number; limit?: number }) => {
          calls.push({ kind: 'bidask', tf: '1m', limit: p.limit });
          return [
            {
              instrumentId: 'EXNESS:FOREX:EURUSD',
              symbol: 'EURUSD',
              provider: 'EXNESS_API',
              productType: 'FOREX',
              timeframe: '1m',
              openTimeMs: eighteenHoursAgo - 60_000,
              open: 1.086,
              high: 1.0865,
              low: 1.0858,
              close: 1.0864,
              volume: 55,
              buyVolume: 30,
              sellVolume: 25,
              isComplete: true,
              source: 'dukascopy_ecn_bidask',
              updatedAtMs: Date.now(),
            },
          ];
        },
      } as unknown as ExnessRestAdapter;

      const observedStages: string[] = [];
      const sync = new ForexBootstrapSyncService({
        storage,
        exnessAdapter: mockAdapter,
        symbols: ['EURUSD'],
        chunkDelayMs: 0,
        startupDelayMs: 0,
        minDeltaGapMs: 15 * 60_000,
        onStatusChange: (st) => observedStages.push(st.stage),
      });

      sync.start();
      await sync.waitUntilIdle();

      expect(observedStages).toContain('delta_catchup');
      expect(sync.getStatus().stage).toBe('completed');
      // Fetched ONLY 1D + 1h + 1m delta chunks (3 focused calls, NOT 2 years of history!)
      expect(calls.map((c) => `${c.kind}:${c.tf}`)).toEqual(['ohlc:1D', 'ohlc:1h', 'bidask:1m']);

      // Immediate second wake/trigger must do ZERO extra HTTP calls since gap is now < 15 min
      const callsBefore = calls.length;
      sync.triggerDeltaCatchUp();
      await sync.waitUntilIdle();
      expect(calls.length).toBe(callsBefore);
      sync.stop();
    } finally {
      await storage.stop();
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore tmp cleanup lock
      }
    }
  });

  it('rotates past a failing symbol (e.g. AUDJPY transient error / 429) instead of stalling at 74% and uses 1000-bar chunks', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-forex-rotate-'));
    const storage = new StorageEngine({ baseDir: tmpDir, enableBootBackup: false, enableTickJournal: false });
    await storage.start();

    try {
      let audjpyBidAskAttempts = 0;
      const callOrder: string[] = [];
      let observedMaxLimit = 0;

      const mockAdapter = {
        getDukascopyRateLimitRemainingMs: () => 0,
        fetchBackgroundOhlcChunk: async (p: { symbol: string; timeframe: '1D' | '1h' | '1m'; endTimeMs: number; limit?: number }) => {
          observedMaxLimit = Math.max(observedMaxLimit, p.limit ?? 0);
          callOrder.push(`${p.symbol}:${p.timeframe}`);
          return [
            {
              instrumentId: `EXNESS:FOREX:${p.symbol}`,
              symbol: p.symbol,
              provider: 'EXNESS_API',
              productType: 'FOREX',
              timeframe: p.timeframe,
              openTimeMs: p.endTimeMs - 800 * 86_400_000,
              open: 100,
              high: 101,
              low: 99,
              close: 100.5,
              volume: 50,
              isComplete: true,
              source: 'dukascopy_ecn',
              updatedAtMs: Date.now(),
            },
          ];
        },
        fetchBackgroundBidAsk1mChunk: async (p: { symbol: string; endTimeMs: number; limit?: number }) => {
          observedMaxLimit = Math.max(observedMaxLimit, p.limit ?? 0);
          callOrder.push(`${p.symbol}:1m`);
          if (p.symbol === 'AUDJPY' && audjpyBidAskAttempts < 3) {
            audjpyBidAskAttempts += 1;
            throw new Error('Dukascopy returned transient empty window for AUD/JPY');
          }
          return [
            {
              instrumentId: `EXNESS:FOREX:${p.symbol}`,
              symbol: p.symbol,
              provider: 'EXNESS_API',
              productType: 'FOREX',
              timeframe: '1m',
              openTimeMs: p.endTimeMs - 35 * 86_400_000,
              open: 100,
              high: 100.5,
              low: 99.8,
              close: 100.2,
              volume: 40,
              buyVolume: 22,
              sellVolume: 18,
              isComplete: true,
              source: 'dukascopy_ecn_bidask',
              updatedAtMs: Date.now(),
            },
          ];
        },
      } as unknown as ExnessRestAdapter;

      const sync = new ForexBootstrapSyncService({
        storage,
        exnessAdapter: mockAdapter,
        symbols: ['AUDJPY', 'EURCHF'],
        chunkDelayMs: 0,
        startupDelayMs: 0,
      });

      sync.start();
      await sync.waitUntilIdle();

      // Must use 1000-bar background chunks
      expect(observedMaxLimit).toBe(1000);
      // After 3 failures on AUDJPY:1m, EURCHF:1h & EURCHF:1m MUST run BEFORE AUDJPY:1m retries!
      const eurchf1mIdx = callOrder.indexOf('EURCHF:1m');
      const fourthAudjpyIdx = callOrder.lastIndexOf('AUDJPY:1m');
      expect(eurchf1mIdx).toBeGreaterThan(-1);
      expect(eurchf1mIdx).toBeLessThan(fourthAudjpyIdx);

      // Ultimately BOTH symbols finish cleanly at 100%
      const finalStatus = sync.getStatus();
      expect(finalStatus.percentComplete).toBe(100);
      expect(finalStatus.stage).toBe('completed');
      expect(finalStatus.bidAskCompletedSymbols).toBe(2);
      sync.stop();
    } finally {
      await storage.stop();
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore tmp cleanup lock
      }
    }
  });

  it('anchors fresh Day-2 ForexBootstrapSync series to current Date.now() (not yesterday anchorNowMs), resamples Forex 23h in DuckDB with NY rollover + 1h remainder, and blocks stale peekSwrSeriesWindow cache poisoning', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-forex-day2-'));
    const storage = new StorageEngine({ baseDir: tmpDir, enableBootBackup: false, enableTickJournal: false });
    await storage.start();

    try {
      const nowMs = Date.now();
      const yesterdayAnchorMs = nowMs - 25 * 3_600_000;

      // 1. Seed SQLite checkpoint as if bootstrap started 25 hours ago (dailyDone=true, hourly/bidAsk not yet started)
      storage.appStore.saveSetting(
        'forex_bootstrap_sync_v1',
        {
          version: 1,
          paused: false,
          anchorNowMs: yesterdayAnchorMs,
          symbols: {
            EURJPY: {
              dailyCursorMs: yesterdayAnchorMs - 730 * 86_400_000,
              dailyDone: true,
              hourlyCursorMs: null,
              hourlyDone: false,
              bidAskCursorMs: null,
              bidAskDone: false,
              lastDeltaSyncedAtMs: null,
              barsDownloaded: 500,
              updatedAtMs: yesterdayAnchorMs,
            },
          },
        },
        'sync',
      );

      let firstHourlyEndMs = 0;
      let firstBidAskEndMs = 0;
      const mockAdapter = {
        getDukascopyRateLimitRemainingMs: () => 0,
        fetchBackgroundOhlcChunk: async (p: { symbol: string; timeframe: '1D' | '1h' | '1m'; endTimeMs: number }) => {
          if (p.timeframe === '1h' && firstHourlyEndMs === 0) {
            firstHourlyEndMs = p.endTimeMs;
          }
          return [
            {
              instrumentId: `EXNESS:FOREX:${p.symbol}`,
              symbol: p.symbol,
              provider: 'EXNESS_API',
              productType: 'FOREX',
              timeframe: p.timeframe,
              openTimeMs: p.endTimeMs - 800 * 86_400_000,
              open: 172.9,
              high: 173.1,
              low: 172.5,
              close: 172.901,
              volume: 100,
              isComplete: true,
              source: 'dukascopy_ecn',
              updatedAtMs: Date.now(),
            },
          ];
        },
        fetchBackgroundBidAsk1mChunk: async (p: { symbol: string; endTimeMs: number }) => {
          if (firstBidAskEndMs === 0) {
            firstBidAskEndMs = p.endTimeMs;
          }
          return [
            {
              instrumentId: `EXNESS:FOREX:${p.symbol}`,
              symbol: p.symbol,
              provider: 'EXNESS_API',
              productType: 'FOREX',
              timeframe: '1m',
              openTimeMs: p.endTimeMs - 35 * 86_400_000,
              open: 172.9,
              high: 172.92,
              low: 172.88,
              close: 172.901,
              volume: 20,
              buyVolume: 10,
              sellVolume: 10,
              isComplete: true,
              source: 'dukascopy_ecn_bidask',
              updatedAtMs: Date.now(),
            },
          ];
        },
      } as unknown as ExnessRestAdapter;

      const sync = new ForexBootstrapSyncService({
        storage,
        exnessAdapter: mockAdapter,
        symbols: ['EURJPY'],
        chunkDelayMs: 0,
        startupDelayMs: 0,
      });
      sync.start();
      await sync.waitUntilIdle();
      sync.stop();

      // Newly started hourly & 1m series MUST anchor to current nowMs (within 60s), NOT 25h-old yesterdayAnchorMs!
      expect(firstHourlyEndMs).toBeGreaterThanOrEqual(nowMs - 5_000);
      expect(firstBidAskEndMs).toBeGreaterThanOrEqual(nowMs - 5_000);

      // 2. Verify DuckDB SQL 1h -> 23h resampling aligns Forex NY 17:00 rollover (23h + 1h remainder bars, both complete)
      const nyDay1 = Date.UTC(2026, 11, 20, 22, 0, 0); // Sun 20 Dec 22:00 UTC (EST)
      const nyDay1Rem = Date.UTC(2026, 11, 21, 21, 0, 0); // Mon 21 Dec 21:00 UTC (1h remainder)
      const nyDay2 = Date.UTC(2026, 11, 21, 22, 0, 0); // Mon 21 Dec 22:00 UTC (next NY day)
      const nyDay2Rem = Date.UTC(2026, 11, 22, 21, 0, 0); // Tue 22 Dec 21:00 UTC (1h remainder)
      const hourlyBars = [];
      for (let h = 0; h < 48; h += 1) {
        hourlyBars.push({
          instrumentId: 'EXNESS:FOREX:EURJPY',
          symbol: 'EURJPY',
          provider: 'EXNESS_API',
          productType: 'FOREX',
          timeframe: '1h',
          openTimeMs: nyDay1 + h * 3_600_000,
          open: 172.5 + h * 0.01,
          high: 172.6 + h * 0.01,
          low: 172.4 + h * 0.01,
          close: 172.55 + h * 0.01,
          volume: 100,
          buyVolume: 50,
          sellVolume: 50,
          tradeCount: 10,
          isComplete: true,
          source: 'dukascopy_ecn',
          updatedAtMs: Date.UTC(2026, 11, 23, 0, 0, 0),
        });
      }
      await storage.marketStore.upsertCandlesBatch(hourlyBars);
      const resampled23h = await storage.marketStore.resampleCandlesFrom1h({
        instrumentId: 'EXNESS:FOREX:EURJPY',
        symbol: 'EURJPY',
        timeframe: '23h',
        startTimeMs: nyDay1,
        endTimeMs: nyDay2Rem,
        limit: 20,
      });
      expect(resampled23h.map((c) => c.openTimeMs)).toEqual([nyDay1, nyDay1Rem, nyDay2, nyDay2Rem]);
      expect(resampled23h.map((c) => c.volume)).toEqual([2300, 100, 2300, 100]);

      // 3. Verify HistoricalDataManager.peekSwrSeriesWindow rejects 25h-stale Forex series
      // and does NOT touch lastAccessedAtMs to block loadInitialWindow revalidation!
      const hdm = new HistoricalDataManager();
      const staleNow = Date.UTC(2026, 11, 22, 8, 55, 0); // Tue 22 Dec 14:25 IST (market open)
      vi.useFakeTimers({ now: staleNow });
      try {
        const staleBars: CanonicalCandle[] = Array.from({ length: 25 }, (_, i) =>
          makeFxCandle(staleNow - (49 - i) * 3_600_000, '1h'),
        ).map((c) => ({ ...c, instrumentId: 'EXNESS:FOREX:EURJPY', symbol: 'EURJPY' }));
        const freshBars: CanonicalCandle[] = Array.from({ length: 25 }, (_, i) =>
          makeFxCandle(staleNow - (24 - i) * 3_600_000, '1h'),
        ).map((c) => ({ ...c, instrumentId: 'EXNESS:FOREX:EURJPY', symbol: 'EURJPY', close: 172.901 }));

        const fetchSpy = vi
          .spyOn(backendClient, 'fetchCandles')
          .mockResolvedValueOnce({
            instrumentId: 'EXNESS:FOREX:EURJPY',
            symbol: 'EURJPY',
            timeframe: '1h',
            count: staleBars.length,
            candles: staleBars,
            gaps: [],
            hasMoreBefore: false,
          })
          .mockResolvedValueOnce({
            instrumentId: 'EXNESS:FOREX:EURJPY',
            symbol: 'EURJPY',
            timeframe: '1h',
            count: freshBars.length,
            candles: freshBars,
            gaps: [],
            hasMoreBefore: false,
          });

        await hdm.loadInitialWindow({
          instrumentId: 'EXNESS:FOREX:EURJPY',
          symbol: 'EURJPY',
          timeframe: '1h',
        });

        // 25h-stale Forex window must NOT be returned by peekSwrSeriesWindow
        expect(hdm.peekSwrSeriesWindow('EXNESS:FOREX:EURJPY', '1h')).toBeNull();
        // Subsequent loadInitialWindow MUST call backend (not serve stale window as "recently accessed")
        const reloaded = await hdm.loadInitialWindow({
          instrumentId: 'EXNESS:FOREX:EURJPY',
          symbol: 'EURJPY',
          timeframe: '1h',
        });
        expect(fetchSpy).toHaveBeenCalledTimes(2);
        expect(reloaded.candles[reloaded.candles.length - 1].close).toBe(172.901);
      } finally {
        vi.useRealTimers();
      }
    } finally {
      await storage.stop();
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore tmp cleanup lock
      }
    }
  });
});
