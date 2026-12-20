import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  aggregateTicksToBins,
  rankScannerRows,
} from '../../electron/workers/compute-worker';
import { RuntimeHealthWatchdog } from '../../electron/watchdog';
import {
  BinanceWsStreamEngine,
  L2SequenceBook,
  type WsLike,
} from '../../electron/feeds/binance-ws-stream';
import { MarketFeedManager } from '../../electron/feeds/market-feed-manager';
import type { MarketFeedAdapter, OrderBookSnapshotDTO } from '../../electron/feeds/types';
import { TickTapeJournal } from '../../electron/storage/tick-tape-journal';
import { SqliteAppStore } from '../../electron/storage/sqlite-app-store';
import { StorageEngine } from '../../electron/storage/storage-engine';
import {
  FootprintLabelSpriteAtlas,
  hexToRgbaCached,
} from '../chart-engine/footprint-sprite-atlas';
import {
  CoalescedCandleFlusher,
  CoalescedQuoteFlusher,
  LiveMarketBus,
} from '../services/live-market-bus';
import type { CanonicalCandle, InstrumentTickerSnapshot } from '../types/market';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup on Windows
    }
  }
});

// ============================================================================
// POINT 1: Electron Runtime Health Watchdog & Background Compute Worker
// ============================================================================

describe('Point 1: RuntimeHealthWatchdog & Compute Worker', () => {
  it('aggregates ticks into sorted price bins and ranks scanner rows accurately', () => {
    const bins = aggregateTicksToBins(
      [
        { price: 100.0, qty: 2.5, side: 'BUY' },
        { price: 100.0, qty: 1.0, side: 'SELL' },
        { price: 99.5, qty: 4.0, side: 'SELL' },
        { price: 100.5, qty: 3.0, side: 'BUY' },
      ],
      0.5,
    );
    expect(bins.map((b) => b.priceLevel)).toEqual([99.5, 100, 100.5]);
    expect(bins[1].askVolume).toBeCloseTo(2.5);
    expect(bins[1].bidVolume).toBeCloseTo(1.0);
    expect(bins[1].delta).toBeCloseTo(1.5);
    expect(bins[1].tradeCount).toBe(2);

    const ranked = rankScannerRows(
      [
        { sym: 'A', pct: 1.2 },
        { sym: 'B', pct: 5.5 },
        { sym: 'C', pct: -2.1 },
      ],
      'pct',
      'desc',
      2,
    );
    expect(ranked.map((r) => r.sym)).toEqual(['B', 'A']);
  });

  it('tracks memory pressure with cooldown mitigation, renderer unresponsiveness, and inline fallback', async () => {
    const mitigations: number[] = [];
    const watchdog = new RuntimeHealthWatchdog({
      workerScriptPath: path.join(os.tmpdir(), 'nonexistent-compute-worker.js'),
      enableWorker: true,
      sampleIntervalMs: 60_000,
      mainRssWarnMb: 256,
      rendererRssWarnMb: 256,
      mitigationCooldownMs: 60_000,
      // Simulate a 400 MB renderer process so CRITICAL pressure triggers deterministically
      getAppMetrics: () => [{ type: 'Tab', memory: { workingSetSize: 400 * 1024 } }],
      onMemoryPressure: () => {
        mitigations.push(Date.now());
      },
    });

    watchdog.start();
    try {
      const snap1 = watchdog.getSnapshot();
      expect(snap1.workerState).toBe('FALLBACK_INLINE');
      expect(snap1.memoryPressureState).toBe('CRITICAL');
      expect(snap1.rendererRssMb).toBe(400);
      expect(mitigations.length).toBe(1);

      // Second immediate sample must respect cooldown and NOT re-trigger mitigation
      watchdog.sampleNow();
      expect(mitigations.length).toBe(1);

      // Unresponsive / responsive tracking
      watchdog.recordWindowUnresponsive();
      expect(watchdog.getSnapshot().isRendererUnresponsive).toBe(true);
      expect(watchdog.getSnapshot().unresponsiveCount).toBe(1);
      watchdog.recordWindowResponsive();
      expect(watchdog.getSnapshot().isRendererUnresponsive).toBe(false);

      // Inline fallback compute execution works transparently
      const pong = await watchdog.runOffThreadTask<{ pong: boolean }>('ping');
      expect(pong.pong).toBe(true);
      expect(watchdog.getSnapshot().workerTasksCompleted).toBe(1);
    } finally {
      await watchdog.stop();
    }
  });

  it('spawns and executes tasks on the real compiled Node worker_threads compute worker', async () => {
    const compiledWorkerPath = path.resolve(
      process.cwd(),
      'dist-electron',
      'workers',
      'compute-worker.js',
    );
    if (!fs.existsSync(compiledWorkerPath)) return;

    const watchdog = new RuntimeHealthWatchdog({
      workerScriptPath: compiledWorkerPath,
      enableWorker: true,
      sampleIntervalMs: 60_000,
    });
    watchdog.start();
    try {
      expect(watchdog.getSnapshot().workerState).toBe('ONLINE');
      const pong = await watchdog.runOffThreadTask<{ pong: boolean }>('ping', undefined, 5_000);
      expect(pong.pong).toBe(true);

      const bins = await watchdog.runOffThreadTask<Array<{ priceLevel: number; delta: number }>>(
        'aggregate_ticks_to_bins',
        {
          tickSize: 1,
          ticks: [
            { price: 100, qty: 3, side: 'BUY' },
            { price: 100, qty: 1, side: 'SELL' },
          ],
        },
        5_000,
      );
      expect(bins).toHaveLength(1);
      expect(bins[0].delta).toBe(2);
      expect(watchdog.getSnapshot().workerTasksCompleted).toBe(2);
    } finally {
      await watchdog.stop();
    }
  });
});

// ============================================================================
// POINT 2: Native Push WebSocket Tick + L2 Depth Engine & Sequence Validation
// ============================================================================

class MockWebSocket implements WsLike {
  public static instances: MockWebSocket[] = [];
  public readonly url: string;
  public readyState = 0;
  public onopen: ((ev: unknown) => void) | null = null;
  public onmessage: ((ev: { data: unknown }) => void) | null = null;
  public onerror: ((ev: unknown) => void) | null = null;
  public onclose: ((ev: unknown) => void) | null = null;
  public closed = false;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  public emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  public emitJson(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  public emitClose(): void {
    this.readyState = 3;
    this.onclose?.({});
  }

  public close(): void {
    this.closed = true;
    this.readyState = 3;
  }
}

function makeBaseBookSnapshot(
  instrumentId: string,
  symbol: string,
  productType: 'SPOT' | 'FUTURES',
  sequence: number,
): OrderBookSnapshotDTO {
  return {
    instrumentId,
    symbol,
    provider: productType === 'FUTURES' ? 'BINANCE_FUTURES' : 'BINANCE_SPOT',
    productType,
    tickSize: 0.01,
    status: 'SYNCHRONIZED',
    statusReason: null,
    sequence,
    exchangeTimestampMs: Date.now(),
    updatedAtMs: Date.now(),
    requestedDepth: 50,
    supportedMaxDepth: 500,
    aggregationStep: 0,
    rawBidCount: 1,
    rawAskCount: 1,
    bestBid: 100,
    bestAsk: 101,
    spread: 1,
    spreadPct: 0.99,
    midpoint: 100.5,
    totalBidQty: 5,
    totalAskQty: 4,
    bids: [{ price: 100, quantity: 5, total: 5 }],
    asks: [{ price: 101, quantity: 4, total: 4 }],
    metrics: { snapshotCount: 1, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
  };
}

describe('Point 2: L2SequenceBook, BinanceWsStreamEngine & Hybrid MarketFeedManager', () => {
  it('validates Spot & Futures L2 sequence IDs, replays buffered diffs, and detects gaps', () => {
    const spotBook = new L2SequenceBook('BINANCE_SPOT:BTCUSDT', 'BTCUSDT', 'SPOT');

    // Diff arrives before REST snapshot -> buffered
    expect(
      spotBook.applyDiff({
        U: 101,
        u: 102,
        b: [['100', '7.5']],
        a: [['101', '0'], ['101.5', '3']],
        E: 1_700_000_000_000,
      }),
    ).toBe('BUFFERED_AWAITING_SNAPSHOT');

    // Seed snapshot at sequence 100 -> buffered diff [101..102] replays cleanly!
    spotBook.seedSnapshot(makeBaseBookSnapshot('BINANCE_SPOT:BTCUSDT', 'BTCUSDT', 'SPOT', 100), 100);
    expect(spotBook.isSynced()).toBe(true);
    expect(spotBook.getLastUpdateId()).toBe(102);
    const dto = spotBook.toSnapshotDTO(20);
    expect(dto.status).toBe('SYNCHRONIZED');
    expect(dto.bids[0]).toEqual({ price: 100, quantity: 7.5, total: 7.5 });
    expect(dto.asks[0]).toEqual({ price: 101.5, quantity: 3, total: 3 });

    // Stale diff dropped
    expect(
      spotBook.applyDiff({ U: 100, u: 102, b: [], a: [], E: 1_700_000_000_100 }),
    ).toBe('STALE_DROPPED');

    // Sequence gap detected (U = 110 > 103)
    expect(
      spotBook.applyDiff({ U: 110, u: 112, b: [['99', '2']], a: [], E: 1_700_000_000_200 }),
    ).toBe('SEQUENCE_GAP');
    expect(spotBook.isSynced()).toBe(false);

    // Futures `pu` continuity check
    const futBook = new L2SequenceBook('BINANCE_FUTURES:BTCUSDT', 'BTCUSDT', 'FUTURES');
    futBook.seedSnapshot(makeBaseBookSnapshot('BINANCE_FUTURES:BTCUSDT', 'BTCUSDT', 'FUTURES', 500), 500);
    expect(
      futBook.applyDiff({ U: 501, u: 505, pu: 500, b: [['100', '9']], a: [], E: 1_700_000_001_000 }),
    ).toBe('APPLIED');
    expect(
      futBook.applyDiff({ U: 510, u: 512, pu: 509, b: [['100', '1']], a: [], E: 1_700_000_001_100 }),
    ).toBe('SEQUENCE_GAP');
  });

  it('streams aggTrade, kline, depth diffs and triggers resync/gap-heal via mock WebSocket', () => {
    MockWebSocket.instances = [];
    const candles: unknown[] = [];
    const ticks: unknown[] = [];
    const books: OrderBookSnapshotDTO[] = [];
    const resyncs: string[] = [];
    const gapHeals: string[] = [];

    const engine = new BinanceWsStreamEngine({
      webSocketCtor: MockWebSocket,
      callbacks: {
        onCandleUpdate: (c) => candles.push(c),
        onTradeUpdate: (t) => ticks.push(t),
        onOrderBookUpdate: (b) => books.push(b),
        onOrderBookResyncNeeded: (id) => resyncs.push(id),
        onReconnectGapHeal: (pt) => gapHeals.push(pt),
      },
    });

    engine.syncLeases([
      {
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        productType: 'SPOT',
        timeframe: '1m',
        includeTrades: true,
        includeOrderBook: true,
      },
    ]);

    expect(MockWebSocket.instances.length).toBe(1);
    const ws = MockWebSocket.instances[0];
    expect(ws.url).toContain('btcusdt@aggTrade');
    expect(ws.url).toContain('btcusdt@kline_1m');
    expect(ws.url).toContain('btcusdt@depth@100ms');

    ws.emitOpen();
    expect(engine.getTelemetry().spotState).toBe('CONNECTED');

    // Emit aggTrade
    ws.emitJson({
      stream: 'btcusdt@aggTrade',
      data: { e: 'aggTrade', s: 'BTCUSDT', a: 777, p: '64250.5', q: '0.4', T: 1_700_000_000_000, m: false, E: Date.now() },
    });
    expect(ticks.length).toBe(1);

    // Emit kline
    ws.emitJson({
      stream: 'btcusdt@kline_1m',
      data: {
        e: 'kline',
        s: 'BTCUSDT',
        E: Date.now(),
        k: { t: 1_700_000_000_000, i: '1m', o: '64200', h: '64300', l: '64150', c: '64250.5', v: '12.5', V: '8.0', n: 45, x: false },
      },
    });
    expect(candles.length).toBe(1);

    // Seed L2 snapshot then apply in-order depth diff
    engine.seedOrderBookSnapshot(
      'BINANCE_SPOT:BTCUSDT',
      makeBaseBookSnapshot('BINANCE_SPOT:BTCUSDT', 'BTCUSDT', 'SPOT', 200),
      200,
    );
    ws.emitJson({
      stream: 'btcusdt@depth@100ms',
      data: { e: 'depthUpdate', s: 'BTCUSDT', E: Date.now(), U: 201, u: 202, b: [['100', '12']], a: [] },
    });
    expect(books.length).toBe(1);
    expect(books[0].bids[0].quantity).toBe(12);

    // Emit gapped diff -> triggers resync callback
    ws.emitJson({
      stream: 'btcusdt@depth@100ms',
      data: { e: 'depthUpdate', s: 'BTCUSDT', E: Date.now(), U: 250, u: 251, b: [], a: [] },
    });
    expect(resyncs).toEqual(['BINANCE_SPOT:BTCUSDT']);

    // Force reconnect -> second onopen triggers reconnect gap-heal
    engine.forceReconnectAll();
    expect(MockWebSocket.instances.length).toBe(2);
    MockWebSocket.instances[1].emitOpen();
    expect(gapHeals).toEqual(['SPOT']);

    engine.stop();
  });

  it('skips redundant 1s REST polls in MarketFeedManager when push WS is fresh', async () => {
    MockWebSocket.instances = [];
    const baseDir = makeTempDir('iv-hybrid-ws-');
    const storage = new StorageEngine({
      baseDir,
      sqliteDbPath: ':memory:',
      duckDbPath: ':memory:',
      enableTickJournal: false,
      enableBootBackup: false,
    });
    await storage.start();

    const fetchCandlesMock = vi.fn().mockResolvedValue([]);
    const fetchTradesMock = vi.fn().mockResolvedValue([]);
    const fetchBookMock = vi.fn().mockResolvedValue(
      makeBaseBookSnapshot('BINANCE_SPOT:BTCUSDT', 'BTCUSDT', 'SPOT', 100),
    );
    const mockAdapter: MarketFeedAdapter = {
      id: 'BINANCE',
      canHandle: (id) => id.toUpperCase().includes('BTCUSDT') || id.toUpperCase().startsWith('BINANCE'),
      getDefaultInstruments: () => [],
      fetchInstruments: async () => [],
      fetchCandles: fetchCandlesMock,
      fetchRecentTrades: fetchTradesMock,
      fetchOrderBook: fetchBookMock,
      getStatus: () => [],
    };

    const mgr = new MarketFeedManager({
      storage,
      adapters: [mockAdapter],
      enableAutoPoll: false,
      enableWebSocket: true,
      webSocketCtor: MockWebSocket,
    });
    mgr.start();
    try {
      mgr.subscribe({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        ownerId: 'chart-1',
      });
      expect(MockWebSocket.instances.length).toBe(1);
      const ws = MockWebSocket.instances[0];
      ws.emitOpen();
      // Deliver fresh WS kline event
      ws.emitJson({
        stream: 'btcusdt@kline_1m',
        data: {
          e: 'kline',
          s: 'BTCUSDT',
          E: Date.now(),
          k: { t: 1_700_000_000_000, i: '1m', o: '100', h: '105', l: '99', c: '104', v: '10', V: '6', n: 5, x: false },
        },
      });

      // Normal REST poll sweep should yield to fresh WS (0 REST calls!)
      await mgr.pollActiveSubscriptions();
      expect(fetchCandlesMock).toHaveBeenCalledTimes(0);
      expect(fetchTradesMock).toHaveBeenCalledTimes(0);

      // Forced gap-heal poll still executes REST
      await mgr.pollActiveSubscriptions({ force: true });
      expect(fetchCandlesMock).toHaveBeenCalledTimes(1);

      const status = mgr.getProvidersStatus();
      expect(status.transport).toBe('HYBRID_WS_REST');
    } finally {
      mgr.stop();
      await storage.stop();
    }
  });
});

// ============================================================================
// POINT 3: Footprint Label Sprite Atlas & Cached Color Parser
// ============================================================================

describe('Point 3: FootprintLabelSpriteAtlas & hexToRgbaCached', () => {
  it('converts 3-digit and 6-digit hex colors with clamped alpha consistently', () => {
    expect(hexToRgbaCached('#089981', 0.5)).toBe('rgba(8, 153, 129, 0.5)');
    expect(hexToRgbaCached('#f0a', 1.5)).toBe('rgba(255, 0, 170, 1)');
    expect(hexToRgbaCached('#F23645', -0.2)).toBe('rgba(242, 54, 69, 0)');
    // Cached hit returns exact same result
    expect(hexToRgbaCached('#089981', 0.25)).toBe('rgba(8, 153, 129, 0.25)');
  });

  it('transparently falls back to ctx.fillText when drawImage or offscreen canvas is unavailable', () => {
    const atlas = new FootprintLabelSpriteAtlas(256);
    const fillText = vi.fn();
    const mockCtx = {
      font: '',
      fillStyle: '',
      textAlign: '',
      fillText,
    } as unknown as CanvasRenderingContext2D;

    atlas.drawCenteredLabel(mockCtx, '1.25K', 50, 20, 40, '600 10px Inter', '#a7f3d0', 2);
    expect(fillText).toHaveBeenCalledWith('1.25K', 50, 20, 40);
    expect(atlas.getStats().fallbacks).toBe(1);

    atlas.clear();
    expect(atlas.getStats().fallbacks).toBe(0);
  });
});

// ============================================================================
// POINT 4: Strict Tick Tape WAL Durability + SQLite Integrity & Auto-Backup
// ============================================================================

describe('Point 4: TickTapeJournal & SqliteAppStore Integrity/Auto-Backup', () => {
  it('recovers ticks across torn trailing lines and rotates safely under concurrent appends', async () => {
    const baseDir = makeTempDir('iv-tick-wal-');
    const journal = new TickTapeJournal({ baseDir });

    journal.appendTicks([
      {
        tradeId: 't1',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        timestampMs: 1_700_000_001_000,
        price: 50000,
        qty: 0.5,
        quoteValue: 25000,
        side: 'BUY',
      },
      {
        tradeId: 't2',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        timestampMs: 1_700_000_002_000,
        price: 50001,
        qty: 0.2,
        quoteValue: 10000.2,
        side: 'SELL',
      },
    ]);
    await journal.flushPendingAsync();

    // Simulate power-loss torn JSON line at EOF
    fs.appendFileSync(journal.activeFilePath, '{"tradeId":"t3","instrumentId":"BINANCE_SP', 'utf8');

    // Rotate active file -> concurrent tick arrives -> commit rotated segment
    const rotated = journal.rotateForCheckpoint();
    expect(rotated).not.toBeNull();

    // Concurrent tick lands in brand-new active file
    journal.appendTicks([
      {
        tradeId: 't4',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        timestampMs: 1_700_000_004_000,
        price: 50010,
        qty: 1.0,
        quoteValue: 50010,
        side: 'BUY',
      },
    ]);

    // Before commit, recovery sees t1, t2 (torn t3 ignored), AND t4
    const allRecovered = journal.readAllPendingTicks();
    expect(allRecovered.ticks.map((t) => t.tradeId)).toEqual(['t1', 't2', 't4']);

    // Commit ONLY rotated segment -> concurrent t4 MUST survive!
    journal.commitFiles([rotated!]);
    const remaining = journal.readAllPendingTicks();
    expect(remaining.ticks.map((t) => t.tradeId)).toEqual(['t4']);
  });

  it('creates capped rolling SQLite backups via VACUUM INTO and auto-restores on DB corruption', () => {
    const baseDir = makeTempDir('iv-sqlite-bak-');
    const dbPath = path.join(baseDir, 'app_state.sqlite3');

    const store1 = new SqliteAppStore(dbPath);
    store1.open();
    store1.saveSetting('user_theme_sentinel', { theme: 'institutional-dark', v: 42 }, 'ui');

    // Create 4 rolling backups with maxBackups = 3 -> retention pruned to 3
    for (let i = 0; i < 4; i += 1) {
      const bak = store1.createVerifiedBackup(3);
      expect(bak).not.toBeNull();
    }
    expect(store1.getIntegrityStatus().backupCount).toBe(3);
    store1.close();

    // Corrupt primary SQLite database file with garbage bytes
    fs.writeFileSync(dbPath, 'CORRUPTED_SQLITE_HEADER_BYTES_SIMULATING_POWER_LOSS_000000000000');

    // Re-open -> PRAGMA quick_check / open detects corruption, quarantines, and restores latest verified backup!
    const store2 = new SqliteAppStore(dbPath);
    store2.open();
    try {
      const status = store2.getIntegrityStatus();
      expect(status.integrityOk).toBe(true);
      expect(status.restoredFromBackup).toBe(true);
      const restoredSetting = store2.getSetting('user_theme_sentinel');
      expect(restoredSetting.value).toEqual({ theme: 'institutional-dark', v: 42 });
    } finally {
      store2.close();
    }
  });

  it('replays uncheckpointed WAL ticks into DuckDB & HotCache automatically on StorageEngine boot', async () => {
    const baseDir = makeTempDir('iv-storage-wal-');
    // Pre-seed crash journal as if previous process died before DuckDB flush
    const preJournal = new TickTapeJournal({ baseDir });
    preJournal.appendTicks([
      {
        tradeId: 'crash-tick-1',
        instrumentId: 'BINANCE_SPOT:ETHUSDT',
        symbol: 'ETHUSDT',
        provider: 'BINANCE_SPOT',
        timestampMs: 1_700_000_100_000,
        price: 3200.5,
        qty: 2.0,
        quoteValue: 6401,
        side: 'BUY',
      },
    ]);

    const engine = new StorageEngine({
      baseDir,
      flushIntervalMs: 60_000,
    });
    await engine.start();
    try {
      const res = await engine.getTimeSales({ instrumentId: 'BINANCE_SPOT:ETHUSDT', limit: 10 });
      expect(res.ticks.length).toBe(1);
      expect(res.ticks[0].tradeId).toBe('crash-tick-1');

      const tel = await engine.getTelemetry();
      expect(tel.durability?.sqliteIntegrityOk).toBe(true);
      expect(tel.durability?.sqliteBackupCount).toBeGreaterThanOrEqual(1);
      expect(tel.durability?.tickJournalReplayedCount).toBe(1);
      expect(tel.durability?.tickJournalBytes).toBe(0);
    } finally {
      await engine.stop();
    }
  });
});

// ============================================================================
// POINT 5: Zero-React LiveMarketBus & Coalesced Store Flushers
// ============================================================================

describe('Point 5: LiveMarketBus & Coalesced Quote/Candle Flushers', () => {
  it('delivers quotes and candles at 0ms to direct subscribers with clean unsubscribe', () => {
    const bus = new LiveMarketBus();
    const targeted: number[] = [];
    const wildcards: string[] = [];

    const offTarget = bus.subscribeQuote('BINANCE_SPOT:BTCUSDT', (q) => targeted.push(q.lastPrice));
    const offAny = bus.subscribeQuote('*', (q) => wildcards.push(q.instrumentId));

    const snap: InstrumentTickerSnapshot = {
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      lastPrice: 65123.45,
      changeAbs: 100,
      changePercent: 0.15,
      volume: 1000,
      isPartial: false,
      updatedAtMs: Date.now(),
    };
    bus.publishQuote(snap);
    expect(targeted).toEqual([65123.45]);
    expect(wildcards).toEqual(['BINANCE_SPOT:BTCUSDT']);
    expect(bus.getLatestQuote('BINANCE_SPOT:BTCUSDT')?.lastPrice).toBe(65123.45);

    offTarget();
    offAny();
    bus.publishQuote({ ...snap, lastPrice: 65200 });
    expect(targeted).toEqual([65123.45]);
    expect(bus.getStats().quoteSubscribers).toBe(0);
  });

  it('coalesces high-frequency quote & candle bursts into bounded batches without dropping latest value', () => {
    vi.useFakeTimers();
    try {
      const quoteBatches: Array<Record<string, InstrumentTickerSnapshot>> = [];
      const qFlusher = new CoalescedQuoteFlusher(200, (batch) => quoteBatches.push(batch));

      const baseSnap = (p: number): InstrumentTickerSnapshot => ({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        lastPrice: p,
        changeAbs: 0,
        changePercent: 0,
        volume: 10,
        isPartial: false,
        updatedAtMs: Date.now(),
      });

      // Leading tick flushes immediately (0ms perceived latency)
      qFlusher.enqueue('BINANCE_SPOT:BTCUSDT', baseSnap(100));
      expect(quoteBatches.length).toBe(1);

      // 10 rapid ticks within 200ms coalesce into ONE trailing flush with latest price (110)
      for (let i = 1; i <= 10; i += 1) {
        qFlusher.enqueue('BINANCE_SPOT:BTCUSDT', baseSnap(100 + i));
      }
      expect(quoteBatches.length).toBe(1);
      vi.advanceTimersByTime(210);
      expect(quoteBatches.length).toBe(2);
      expect(quoteBatches[1]['BINANCE_SPOT:BTCUSDT'].lastPrice).toBe(110);
      qFlusher.dispose();

      const candleFlushes: CanonicalCandle[] = [];
      const cFlusher = new CoalescedCandleFlusher(60, (c) => candleFlushes.push(c));
      const mkCandle = (close: number, openTimeMs = 1_700_000_000_000): CanonicalCandle => ({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        openTimeMs,
        open: 100,
        high: Math.max(100, close),
        low: 99,
        close,
        volume: 10,
        isComplete: false,
        source: 'ws',
        ingestedAt: new Date().toISOString(),
      });

      cFlusher.enqueue(mkCandle(101));
      expect(candleFlushes.length).toBe(1);
      cFlusher.enqueue(mkCandle(102));
      cFlusher.enqueue(mkCandle(103));
      cFlusher.enqueue(mkCandle(104));
      expect(candleFlushes.length).toBe(1);
      vi.advanceTimersByTime(65);
      expect(candleFlushes.length).toBe(2);
      expect(candleFlushes[1].close).toBe(104);
      cFlusher.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
