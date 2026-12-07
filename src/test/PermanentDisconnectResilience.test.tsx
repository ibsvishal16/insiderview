import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { OrderBookPanel } from '../components/layout/OrderBookPanel';
import { BinanceRestAdapter } from '../../electron/feeds/binance-rest-adapter';
import { CoinDcxRestAdapter } from '../../electron/feeds/coindcx-rest-adapter';
import { LiveEventBatcher } from '../../electron/feeds/live-event-batcher';
import { MarketFeedManager } from '../../electron/feeds/market-feed-manager';
import type { MarketFeedAdapter } from '../../electron/feeds/types';
import { StorageEngine } from '../../electron/storage/storage-engine';
import { useAppStore } from '../store/useAppStore';

describe('Permanent Disconnect & ISP Timeout Resilience', () => {
  it('seamlessly fails over BINANCE_FUTURES and BINANCE_SPOT when fapi.binance.com & api.binance.com time out, and trips circuit breaker', async () => {
    let fapiCalls = 0;
    let blockedApiCalls = 0;
    const nowMs = 1_760_000_120_000;

    const mockFetch = vi.fn(async (url: string) => {
      if (url.startsWith('https://fapi.binance.com')) {
        fapiCalls += 1;
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }
      if (url.startsWith('https://api.binance.com')) {
        blockedApiCalls += 1;
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }
      if (url.includes('public.coindcx.com/market_data/candlesticks')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            s: 'ok',
            data: [
              { time: nowMs - 120_000, open: 59600, high: 59640, low: 59580, close: 59620, volume: 120 },
              { time: nowMs - 60_000, open: 59620, high: 59650, low: 59610, close: 59635, volume: 95 },
              { time: nowMs, open: 59635, high: 59660, low: 59625, close: 59655, volume: 40 },
            ],
          }),
        } as unknown as Response;
      }
      if (url.includes('public.coindcx.com/market_data/v3/orderbook/B-BTC_USDT-futures')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ts: nowMs,
            vs: 888,
            bids: { '59654.0': '2.5', '59653.0': '4.0' },
            asks: { '59655.0': '1.8', '59656.0': '3.2' },
          }),
        } as unknown as Response;
      }
      if (url.includes('public.coindcx.com/market_data/trade_history')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { id: 'f1', p: 59655.0, q: 0.45, T: nowMs, m: false },
            { id: 'f2', p: 59654.0, q: 0.30, T: nowMs - 500, m: true },
          ],
        } as unknown as Response;
      }
      if (url.startsWith('https://data-api.binance.vision/api/v3/klines')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            [nowMs - 60_000, '59610', '59645', '59600', '59630', '88.5', nowMs - 1, '0', 100, '45.0'],
            [nowMs, '59630', '59658', '59620', '59650', '31.2', nowMs + 59_999, '0', 42, '18.0'],
          ],
        } as unknown as Response;
      }
      if (url.startsWith('https://data-api.binance.vision/api/v3/exchangeInfo')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            symbols: [
              {
                symbol: 'BTCUSDT',
                status: 'TRADING',
                baseAsset: 'BTC',
                quoteAsset: 'USDT',
                pricePrecision: 2,
                quantityPrecision: 5,
                filters: [
                  { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                  { filterType: 'LOT_SIZE', stepSize: '0.00001' },
                ],
              },
            ],
          }),
        } as unknown as Response;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const adapter = new BinanceRestAdapter({
      fetchFn: mockFetch as unknown as typeof fetch,
      timeoutMs: 2000,
    });

    // 1. Spot prioritizes unblocked data-api.binance.vision FIRST (0 calls to blocked api.binance.com!)
    const spotCandles = await adapter.fetchCandles({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      limit: 2,
    });
    expect(spotCandles).toHaveLength(2);
    expect(blockedApiCalls).toBe(0);

    // 2. Futures fails over seamlessly on first fapi timeout & trips 5-minute circuit breaker
    const futCandles1 = await adapter.fetchCandles({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      limit: 3,
    });
    expect(futCandles1).toHaveLength(3);
    expect(futCandles1[2].provider).toBe('BINANCE_FUTURES');
    expect(futCandles1[2].close).toBe(59655);
    expect(fapiCalls).toBe(1);

    // 3. Subsequent Futures candles, orderbook, and trades skip fapi.binance.com completely (fapiCalls stays 1!)
    const futCandles2 = await adapter.fetchCandles({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      limit: 3,
    });
    const futBook = await adapter.fetchOrderBook({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      depth: 20,
    });
    const futTrades = await adapter.fetchRecentTrades({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      limit: 10,
    });
    expect(futCandles2).toHaveLength(3);
    expect(futBook.status).toBe('SYNCHRONIZED');
    expect(futBook.bestBid).toBe(59654);
    expect(futTrades).toHaveLength(2);
    expect(fapiCalls).toBe(1); // Circuit breaker prevented every subsequent timeout!

    // 4. Catalog discovery still populates BOTH BINANCE_SPOT and BINANCE_FUTURES when fapi is blocked
    const instruments = await adapter.fetchInstruments();
    expect(instruments.some((i) => i.id === 'BINANCE_SPOT:BTCUSDT')).toBe(true);
    expect(instruments.some((i) => i.id === 'BINANCE_FUTURES:BTCUSDT')).toBe(true);
  });

  it('isolates OrderBook/Trades poll errors from chart status and auto-heals multi-bar candle gaps via candles_reconciled', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-resilience-'));
    const storage = new StorageEngine({ baseDir: tmpDir });
    await storage.start();

    const emitted: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const batcher = new LiveEventBatcher({
      sink: (ev) => emitted.push({ type: ev.type, payload: ev.payload }),
    });

    const t0 = 1_760_000_000_000;
    let pollRound = 0;
    const requestedLimits: number[] = [];

    const mockAdapter: MarketFeedAdapter = {
      id: 'BINANCE',
      canHandle: () => true,
      getDefaultInstruments: () => [],
      fetchInstruments: async () => [],
      getStatus: () => [],
      fetchCandles: async (req) => {
        requestedLimits.push(req.limit ?? 0);
        if (pollRound === 0) {
          // Initial poll at t0
          return [
            {
              instrumentId: 'BINANCE_FUTURES:BTCUSDT',
              symbol: 'BTCUSDT',
              provider: 'BINANCE_FUTURES',
              productType: 'FUTURES',
              timeframe: '1m',
              openTimeMs: t0,
              open: 59500,
              high: 59520,
              low: 59490,
              close: 59510,
              volume: 50,
              isComplete: false,
              source: 'binance_rest',
              updatedAtMs: Date.now(),
            },
          ];
        }
        // Round >= 1: 5 minutes jumped forward (t0 -> t0 + 300_000)!
        // If limit <= 3, return only latest 3 bars (t+3m, t+4m, t+5m) — triggering automatic bridge fetch!
        const allBars = [0, 1, 2, 3, 4, 5].map((m) => ({
          instrumentId: 'BINANCE_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_FUTURES',
          productType: 'FUTURES',
          timeframe: '1m',
          openTimeMs: t0 + m * 60_000,
          open: 59500 + m * 10,
          high: 59520 + m * 10,
          low: 59490 + m * 10,
          close: 59510 + m * 10,
          volume: 50,
          isComplete: m < 5,
          source: 'binance_rest',
          updatedAtMs: Date.now(),
        }));
        return allBars.slice(-(req.limit ?? 3));
      },
      fetchRecentTrades: async () => {
        throw new Error('Orderflow trades endpoint temporary timeout');
      },
      fetchOrderBook: async () => {
        throw new Error('Orderflow depth endpoint temporary timeout');
      },
    };

    const manager = new MarketFeedManager({
      storage,
      adapters: [mockAdapter],
      liveBatcher: batcher,
      enableAutoPoll: false,
    });
    manager.start();

    try {
      manager.subscribe({
        instrumentId: 'BINANCE_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        ownerId: 'panel:orderbook',
        streamType: 'DEPTH',
      });

      // Poll 0: trades & orderbook throw errors, but candles succeed -> ZERO RECONNECTING events!
      for (let i = 0; i < 5; i++) {
        await manager.pollActiveSubscriptions();
      }
      batcher.flushNow();
      expect(
        emitted.some((e) => e.type === 'stream_status_changed' && e.payload.state === 'RECONNECTING'),
      ).toBe(false);

      // Poll 1 after a 5-minute time jump: manager detects missing bars (t+1m, t+2m), fetches bridge bars, and emits candles_reconciled!
      emitted.length = 0;
      requestedLimits.length = 0;
      pollRound = 1;
      await manager.pollActiveSubscriptions();
      batcher.flushNow();

      expect(requestedLimits[0]).toBe(3);
      expect(requestedLimits[1]).toBeGreaterThanOrEqual(8); // Auto-bridge gap-heal fetch!
      const recEvent = emitted.find((e) => e.type === 'candles_reconciled');
      expect(recEvent).toBeDefined();
      expect((recEvent?.payload.candles as unknown[]).length).toBe(6); // All bars t0..t+5m reconciled with zero gap!
    } finally {
      manager.stop();
      batcher.stop();
      await storage.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('immediately clears a stuck RECONNECTING banner to CONNECTED as soon as a live candle arrives for the active chart', () => {
    useAppStore.setState({
      selectedInstrumentId: 'BINANCE_FUTURES:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
      activeTimeframe: '1m',
      streamState: 'RECONNECTING',
      streamError: 'The operation was aborted due to timeout',
    });

    useAppStore.getState().recordLiveCandleUpdate({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: 1_760_000_000_000,
      open: 59600,
      high: 59630,
      low: 59595,
      close: 59625,
      volume: 12.5,
      isComplete: false,
      source: 'binance_rest',
      ingestedAt: new Date().toISOString(),
    });

    expect(useAppStore.getState().streamState).toBe('CONNECTED');
    expect(useAppStore.getState().streamError).toBeNull();
  });

  it('isolates stalled OrderBook/Trade leases from fast sibling leases and recovers immediately on handleNetworkResume()', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-nonblock-resume-'));
    const storage = new StorageEngine({ baseDir: tmpDir });
    await storage.start();

    const emitted: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const batcher = new LiveEventBatcher({
      sink: (ev) => emitted.push({ type: ev.type, payload: ev.payload }),
    });

    const t0 = 1_760_100_000_000;
    let releaseHungOrderBook!: () => void;
    const hungOrderBookPromise = new Promise<void>((resolve) => {
      releaseHungOrderBook = resolve;
    });
    let failEth = true;
    let ethResetCalls = 0;

    const slowBtcAdapter: MarketFeedAdapter = {
      id: 'BINANCE',
      canHandle: (id) => id.includes('BTCUSDT'),
      getDefaultInstruments: () => [],
      fetchInstruments: async () => [],
      getStatus: () => [],
      fetchCandles: async () => [
        {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timeframe: '1m',
          openTimeMs: t0,
          open: 60000,
          high: 60050,
          low: 59980,
          close: 60030,
          volume: 10,
          isComplete: false,
          source: 'binance_rest',
          updatedAtMs: Date.now(),
        },
      ],
      fetchRecentTrades: async () => [],
      fetchOrderBook: async () => {
        await hungOrderBookPromise;
        return {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          tickSize: 0.01,
          status: 'SYNCHRONIZED',
          statusReason: null,
          sequence: 1,
          exchangeTimestampMs: Date.now(),
          updatedAtMs: Date.now(),
          requestedDepth: 50,
          supportedMaxDepth: 500,
          aggregationStep: 0.01,
          rawBidCount: 0,
          rawAskCount: 0,
          bestBid: 60029,
          bestAsk: 60030,
          spread: 1,
          spreadPct: 0.001,
          midpoint: 60029.5,
          totalBidQty: 0,
          totalAskQty: 0,
          bids: [],
          asks: [],
          metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
        };
      },
    };

    const ethAdapter: MarketFeedAdapter = {
      id: 'COINDCX',
      canHandle: (id) => id.includes('ETHUSDT'),
      getDefaultInstruments: () => [],
      fetchInstruments: async () => [],
      getStatus: () => [],
      resetCircuitBreakers: () => {
        ethResetCalls += 1;
      },
      fetchCandles: async (req) => {
        if (failEth) {
          throw new Error('ETH network timeout');
        }
        const count = Math.min(20, req.limit ?? 3);
        return Array.from({ length: count }, (_, idx) => ({
          instrumentId: 'COINDCX_SPOT:ETHUSDT',
          symbol: 'ETHUSDT',
          provider: 'COINDCX_SPOT',
          productType: 'SPOT',
          timeframe: '1m',
          openTimeMs: t0 + idx * 60_000,
          open: 3000 + idx,
          high: 3010 + idx,
          low: 2995 + idx,
          close: 3005 + idx,
          volume: 25,
          isComplete: idx < count - 1,
          source: 'coindcx_rest',
          updatedAtMs: Date.now(),
        }));
      },
      fetchRecentTrades: async () => [],
      fetchOrderBook: async () => ({
        instrumentId: 'COINDCX_SPOT:ETHUSDT',
        symbol: 'ETHUSDT',
        provider: 'COINDCX_SPOT',
        productType: 'SPOT',
        tickSize: 0.01,
        status: 'SYNCHRONIZED',
        statusReason: null,
        sequence: 1,
        exchangeTimestampMs: Date.now(),
        updatedAtMs: Date.now(),
        requestedDepth: 50,
        supportedMaxDepth: 500,
        aggregationStep: 0.01,
        rawBidCount: 0,
        rawAskCount: 0,
        bestBid: 3004,
        bestAsk: 3005,
        spread: 1,
        spreadPct: 0.03,
        midpoint: 3004.5,
        totalBidQty: 0,
        totalAskQty: 0,
        bids: [],
        asks: [],
        metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
      }),
    };

    const manager = new MarketFeedManager({
      storage,
      adapters: [slowBtcAdapter, ethAdapter],
      liveBatcher: batcher,
      enableAutoPoll: false,
    });
    manager.start();

    try {
      manager.subscribe({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        ownerId: 'pane-btc',
        streamType: 'DEPTH',
      });
      manager.subscribe({
        instrumentId: 'COINDCX_SPOT:ETHUSDT',
        symbol: 'ETHUSDT',
        timeframe: '1m',
        ownerId: 'pane-eth',
      });

      // Poll 1: BTC lease starts hanging on slow OrderBook, but NOT blocking async sweep from finishing ETH lease's candle error!
      const sweepPromise = manager.pollActiveSubscriptions();
      await Promise.race([
        sweepPromise,
        new Promise<void>((r) => setTimeout(r, 80)),
      ]);
      batcher.flushNow();
      // ETH backoff skips regular poll until timer expires, whereas network recovery immediately clears backoff & gap-heals!
      failEth = false;
      const blockedPolls = await manager.pollActiveSubscriptions();
      // Even though ETH is in backoff and BTC lease is still in-flight, ETH shouldn't poll until backoff clears
      expect(blockedPolls).toBe(0);

      // Now trigger OS wake / network online recovery: resets adapters + clears backoff + heals missed ETH bars immediately!
      const resumedPolls = await manager.handleNetworkResume('window_online');
      batcher.flushNow();

      expect(ethResetCalls).toBe(1);
      expect(resumedPolls).toBeGreaterThanOrEqual(1);
      expect(
        emitted.some(
          (e) =>
            e.type === 'candles_reconciled' &&
            e.payload.instrumentId === 'COINDCX_SPOT:ETHUSDT' &&
            (e.payload.candles as unknown[]).length >= 12,
        ),
      ).toBe(true);
    } finally {
      releaseHungOrderBook();
      manager.stop();
      batcher.stop();
      await storage.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('retries transient CoinDCX 502 blips cleanly and serves cached live-poll candles during brief outages', async () => {
    let attempts = 0;
    const nowMs = Date.now();
    const mockFetch = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' });
      }
      if (attempts <= 2) {
        return new Response(
          JSON.stringify({
            s: 'ok',
            data: [
              { time: Math.floor(nowMs / 1000) - 60, open: 3000, high: 3010, low: 2995, close: 3008, volume: 12 },
              { time: Math.floor(nowMs / 1000), open: 3008, high: 3020, low: 3005, close: 3015, volume: 8 },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error('Brief socket hang up');
    });

    const adapter = new CoinDcxRestAdapter({
      fetchFn: mockFetch as unknown as typeof fetch,
      timeoutMs: 2_000,
    });

    // 1. First attempt returns 502 -> automatically retried (attempts becomes 2) and succeeds invisibly!
    const first = await adapter.fetchCandles({
      instrumentId: 'COINDCX_FUTURES:ETHUSDT',
      symbol: 'ETHUSDT',
      timeframe: '1m',
      limit: 3,
    });
    expect(attempts).toBe(2);
    expect(first).toHaveLength(2);
    expect(first[1].close).toBe(3015);

    // 2. Next live poll encounters transient socket error (even after retry) -> returns warm pollCache seamlessly
    const cachedGrace = await adapter.fetchCandles({
      instrumentId: 'COINDCX_FUTURES:ETHUSDT',
      symbol: 'ETHUSDT',
      timeframe: '1m',
      limit: 3,
    });
    expect(cachedGrace).toHaveLength(2);
    expect(cachedGrace[1].close).toBe(3015);
  });

  it('preserves outage duration across adapter stale-cache responses and immediately gap-heals once live candles return', async () => {
    vi.useFakeTimers();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-stale-outage-'));
    const storage = new StorageEngine({ baseDir: tmpDir });
    await storage.start();

    const emitted: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const batcher = new LiveEventBatcher({
      sink: (ev) => emitted.push({ type: ev.type, payload: ev.payload }),
    });

    const t0 = 1_760_200_000_000;
    vi.setSystemTime(t0 + 5_000);
    let phase: 'initial' | 'stale_grace' | 'live_recovered' = 'initial';
    const requestedLimits: number[] = [];

    const mockAdapter: MarketFeedAdapter = {
      id: 'BINANCE',
      canHandle: () => true,
      getDefaultInstruments: () => [],
      fetchInstruments: async () => [],
      getStatus: () => [],
      fetchCandles: async (req) => {
        requestedLimits.push(req.limit ?? 3);
        if (phase === 'initial' || phase === 'stale_grace') {
          return [
            {
              instrumentId: 'BINANCE_SPOT:BTCUSDT',
              symbol: 'BTCUSDT',
              provider: 'BINANCE_SPOT',
              productType: 'SPOT',
              timeframe: '1m',
              openTimeMs: t0,
              open: 61000,
              high: 61020,
              low: 60990,
              close: 61010,
              volume: 5,
              isComplete: false,
              source: 'binance_rest',
              // Frozen timestamp from initial fetch — even when served later as stale grace!
              updatedAtMs: t0 + 4_000,
            },
          ];
        }
        const now = Date.now();
        const cnt = Math.min(20, req.limit ?? 3);
        return Array.from({ length: cnt }, (_, idx) => ({
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timeframe: '1m',
          openTimeMs: t0 + idx * 60_000,
          open: 61000 + idx,
          high: 61030 + idx,
          low: 60990 + idx,
          close: 61015 + idx,
          volume: 8,
          isComplete: idx < cnt - 1,
          source: 'binance_rest',
          updatedAtMs: now,
        }));
      },
      fetchRecentTrades: async () => [],
      fetchOrderBook: async () => {
        throw new Error('skip');
      },
    };

    const manager = new MarketFeedManager({
      storage,
      adapters: [mockAdapter],
      liveBatcher: batcher,
      enableAutoPoll: false,
    });
    manager.start();

    try {
      manager.subscribe({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        ownerId: 'pane-stale',
      });

      // 1. Healthy poll at t0 + 5s sets lastPolledAtMs = t0 + 5s
      await manager.pollActiveSubscriptions();
      batcher.flushNow();
      expect(emitted.filter((e) => e.type === 'live_candle_update')).toHaveLength(1);

      // 2. Advance 16s during Wi-Fi blip while adapter keeps serving stale cache (updatedAtMs = t0 + 4s <= t0 + 5s)
      emitted.length = 0;
      phase = 'stale_grace';
      vi.setSystemTime(t0 + 21_000);
      await manager.pollActiveSubscriptions();
      batcher.flushNow();
      // Must NOT emit stale candle or reset lastPolledAtMs!
      expect(emitted.filter((e) => e.type === 'live_candle_update')).toHaveLength(0);

      // 3. Real live data returns -> wallClockGapMs (16s >= 15s) is preserved so manager immediately triggers gap-heal (limit >= 12)!
      requestedLimits.length = 0;
      phase = 'live_recovered';
      vi.setSystemTime(t0 + 22_000);
      await manager.pollActiveSubscriptions();
      batcher.flushNow();

      expect(requestedLimits[0]).toBeGreaterThanOrEqual(12);
      expect(
        emitted.some(
          (e) =>
            e.type === 'candles_reconciled' &&
            e.payload.instrumentId === 'BINANCE_SPOT:BTCUSDT',
        ),
      ).toBe(true);
    } finally {
      manager.stop();
      batcher.stop();
      await storage.stop();
      vi.useRealTimers();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects small out-of-order OrderBook jitter but accepts mirror-failover epoch sequence resets cleanly', () => {
    vi.useFakeTimers();
    let streamCallback: ((event: any) => void) | null = null;
    (window as any).insiderview = {
      stream: {
        onEvent: vi.fn((cb) => {
          streamCallback = cb;
          return () => {
            streamCallback = null;
          };
        }),
      },
    };

    try {
      act(() => {
        useAppStore.setState({
          selectedInstrumentId: 'BINANCE:FUTURES:BTCUSDT',
          isOrderBookEnabled: true,
        });
      });

      const { unmount } = render(<OrderBookPanel isCollapsed={false} />);

      const makeBook = (sequence: number, bestBid: number, bestAsk: number) => ({
        instrumentId: 'BINANCE:FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_FUTURES',
        productType: 'FUTURES',
        tickSize: 0.1,
        status: 'SYNCHRONIZED',
        statusReason: null,
        sequence,
        exchangeTimestampMs: Date.now(),
        updatedAtMs: Date.now(),
        requestedDepth: 50,
        supportedMaxDepth: 500,
        aggregationStep: 0.1,
        rawBidCount: 1,
        rawAskCount: 1,
        bestBid,
        bestAsk,
        spread: bestAsk - bestBid,
        spreadPct: 0.01,
        midpoint: (bestBid + bestAsk) / 2,
        totalBidQty: 2,
        totalAskQty: 2,
        bids: [{ price: bestBid, quantity: 2, total: 2 }],
        asks: [{ price: bestAsk, quantity: 2, total: 2 }],
        metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
      });

      // 1. Primary fapi snapshot with huge sequence
      act(() => {
        streamCallback?.({ type: 'live_orderbook_update', payload: makeBook(5_800_000_000_000, 60000, 60001) });
      });
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(screen.getByTestId('orderbook-bid-row-0')).toHaveTextContent('60000.00');

      // 2. Small backward jitter within same epoch -> must be rejected
      act(() => {
        streamCallback?.({ type: 'live_orderbook_update', payload: makeBook(5_799_999_999_990, 59900, 59901) });
      });
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(screen.getByTestId('orderbook-bid-row-0')).toHaveTextContent('60000.00');

      // 3. Mirror failover epoch reset (e.g. CoinDCX mirror vs = 888, drop >= 1M) -> accepted cleanly!
      act(() => {
        streamCallback?.({ type: 'live_orderbook_update', payload: makeBook(888, 60100, 60101) });
      });
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(screen.getByTestId('orderbook-bid-row-0')).toHaveTextContent('60100.00');

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends both startTime and endTime on CoinDCX Spot left-scroll pagination so historical candles load past 30 days', async () => {
    const requestedUrls: string[] = [];
    const targetEndMs = Date.UTC(2026, 10, 7, 0, 0, 0) - 1;
    const fakeCandleMs = targetEndMs - 3_600_000;

    const adapter = new CoinDcxRestAdapter({
      fetchFn: async (input) => {
        requestedUrls.push(String(input));
        return new Response(
          JSON.stringify([
            { time: fakeCandleMs, open: 75000, high: 75500, low: 74800, close: 75200, volume: 120 },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });

    const candles = await adapter.fetchCandles({
      instrumentId: 'COINDCX_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      limit: 300,
      endTimeMs: targetEndMs,
    });

    expect(requestedUrls).toHaveLength(1);
    const parsedUrl = new URL(requestedUrls[0]);
    expect(parsedUrl.searchParams.get('endTime')).toBe(String(Math.floor(targetEndMs)));
    expect(Number(parsedUrl.searchParams.get('startTime'))).toBeGreaterThan(0);
    expect(Number(parsedUrl.searchParams.get('startTime'))).toBeLessThan(Math.floor(targetEndMs));
    expect(candles).toHaveLength(1);
    expect(candles[0].openTimeMs).toBe(fakeCandleMs);
  });
});
