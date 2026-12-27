import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatusBar } from '../components/layout/StatusBar';
import { OhlcHeader } from '../components/chart/OhlcHeader';
import {
  formatBrowserTabTitle,
  resolveChartDataSourceLabel,
  resolveFootprintProvenanceBadge,
  resolveStatusBarFeedLabel,
} from '../utils/liveDataSource';
import { useAppStore } from '../store/useAppStore';
import { LiveFootprintAssembler } from '../../electron/orderflow/live-footprint-assembler';
import { OrderflowEngine } from '../../electron/orderflow/orderflow-engine';
import { LiveEventBatcher } from '../../electron/feeds/live-event-batcher';
import { MarketFeedManager } from '../../electron/feeds/market-feed-manager';
import { ExnessRestAdapter } from '../../electron/feeds/exness-rest-adapter';
import { ForexBootstrapSyncService } from '../../electron/feeds/forex-bootstrap-sync';
import {
  buildDukascopyBi5Url,
  classifySwissEcnTicks,
  decompressLzmaRaw,
  DukascopyBi5TickClient,
  getDukascopyPointScale,
  parseDukascopyBi5Records,
} from '../../electron/feeds/dukascopy-bi5-ticks';
import {
  CoinDcxWsStreamEngine,
  FyersWsStreamEngine,
} from '../../electron/feeds/multi-broker-ws-stream';
import type { WsLike } from '../../electron/feeds/binance-ws-stream';
import type { MarketFeedAdapter } from '../../electron/feeds/types';
import { StorageEngine } from '../../electron/storage/storage-engine';
import {
  formatFootprintCellVolume,
  resolveFootprintAvailabilityState,
} from '../chart-engine/footprint';
import { CoalescedCandleFlusher, LiveMarketBus } from '../services/live-market-bus';

// Real Python `lzma.compress(..., format=lzma.FORMAT_ALONE)` of 3 big-endian 20-byte Dukascopy .bi5 tick records:
//  Rec 0: deltaMs=1000, askInt=110520, bidInt=110500, askVol=1.5, bidVol=2.0
//  Rec 1: deltaMs=2500, askInt=110540, bidInt=110520, askVol=3.0, bidVol=1.0
//  Rec 2: deltaMs=4000, askInt=110510, bidInt=110490, askVol=1.2, bidVol=4.5
const REAL_LZMA_BI5_BASE64 =
  'XQAAgAD//////////wAAYAxRSLjE/Tosh1dAb2X0l9bH50bgK/oZ4rK7aSk2T9fdnEBAf8tXT0+qeUCeMGZNx/9KMQAA';

class MockBrokerWs implements WsLike {
  public static instances: MockBrokerWs[] = [];
  public readonly url: string;
  public readonly sent: string[] = [];
  public readyState = 0;
  public onopen: ((ev: unknown) => void) | null = null;
  public onmessage: ((ev: { data: unknown }) => void) | null = null;
  public onerror: ((ev: unknown) => void) | null = null;
  public onclose: ((ev: unknown) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockBrokerWs.instances.push(this);
  }

  public send(data: string): void {
    this.sent.push(data);
  }

  public emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  public emitMessage(data: unknown): void {
    this.onmessage?.({ data });
  }

  public close(): void {
    this.readyState = 3;
  }
}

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
      // Ignore Windows temp handle race
    }
  }
});

// ============================================================================
// STEP 1: System Health Telemetry Bridge & StatusBar Live Diagnostics UI
// ============================================================================

describe('Step 1: StatusBar Live Watchdog, WS Transport & Durability Diagnostics UI', () => {
  it('fetches and displays live WS transport, Event-Loop Lag, RAM, and SQLite/WAL durability inside System Diagnostics popover', async () => {
    const prevBridge = (window as unknown as { insiderview?: unknown }).insiderview;
    (window as unknown as { insiderview?: unknown }).insiderview = {
      system: {
        getStatus: vi.fn().mockResolvedValue({
          state: 'CONNECTED',
          port: null,
          uptimeSeconds: 120,
          database: {
            connected: true,
            path: 'app_state.sqlite3',
            journalMode: 'wal',
            foreignKeys: true,
            schemaVersion: '1',
            instrumentCount: 45,
            totalSizeBytes: 2_097_152,
            sqliteSizeBytes: 524_288,
            duckdbSizeBytes: 1_048_576,
            parquetSizeBytes: 524_288,
            parquetFilesCount: 2,
          },
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        }),
        getHealthTelemetry: vi.fn().mockResolvedValue({
          watchdog: {
            startedAtMs: Date.now() - 60_000,
            uptimeSec: 60,
            eventLoopLagP50Ms: 2.1,
            eventLoopLagP95Ms: 8.4,
            eventLoopLagP99Ms: 12.0,
            eventLoopLagMaxMs: 18.5,
            mainRssMb: 182.5,
            mainHeapUsedMb: 74.2,
            rendererRssMb: 310.4,
            memoryPressureState: 'NORMAL',
            memoryMitigationsTriggered: 0,
            lastMitigationAtMs: null,
            workerState: 'ONLINE',
            workerRestarts: 0,
            workerTasksCompleted: 12,
            unresponsiveCount: 0,
            isRendererUnresponsive: false,
            lastCheckedAtMs: Date.now(),
          },
          storage: {
            durability: {
              sqliteIntegrityOk: true,
              sqliteRestoredFromBackup: false,
              sqliteLastBackupAtMs: Date.now() - 5_000,
              sqliteBackupCount: 3,
              tickJournalEnabled: true,
              tickJournalBytes: 16_384,
              tickJournalAppendedCount: 420,
              tickJournalReplayedCount: 0,
            },
          },
          timestampMs: Date.now(),
        }),
      },
      instruments: {
        providerStatus: vi.fn().mockResolvedValue({
          transport: 'HYBRID_WS_REST',
          ws: {
            activeStreams: 3,
            avgLatencyMs: 22.5,
            sequenceGapsDetected: 0,
            reconnectCount: 1,
          },
        }),
      },
    };

    try {
      act(() => {
        useAppStore.setState({ connectionState: 'CONNECTED', streamState: 'CONNECTED' });
      });
      const { unmount } = render(<StatusBar />);
      fireEvent.click(screen.getByTestId('statusbar-diagnostics-btn'));

      await waitFor(() => {
        expect(screen.getByTestId('diag-feed-transport')).toHaveTextContent('LIVE WS (3 ch · 22.5ms)');
        expect(screen.getByTestId('diag-eventloop-lag')).toHaveTextContent('8.4 ms · Worker ONLINE');
        expect(screen.getByTestId('diag-runtime-memory')).toHaveTextContent('182.5 MB / 310.4 MB');
        expect(screen.getByTestId('diag-durability-status')).toHaveTextContent('3 bak · WAL 16.0 KB');
      });
      unmount();
    } finally {
      (window as unknown as { insiderview?: unknown }).insiderview = prevBridge;
    }
  });
});

// ============================================================================
// STEP 2: Live Tick-by-Tick Footprint Assembler & Coalesced Stream Emission
// ============================================================================

describe('Step 2: LiveFootprintAssembler & MarketFeedManager Live Footprint Emission', () => {
  it('assembles tick-by-tick Bid/Ask levels, rolls over cleanly on new bar, and coalesces in LiveEventBatcher', () => {
    const assembler = new LiveFootprintAssembler();
    const t0 = 1_700_000_040_000; // Inside 1m bucket 1_700_000_040_000

    const u1 = assembler.ingestTick(
      {
        tradeId: '1',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        timestampMs: t0 + 1_000,
        price: 65000.2,
        qty: 2.5,
        quoteValue: 162500.5,
        side: 'BUY',
      },
      [{ timeframe: '1m', tickSize: 1, pricePrecision: 2 }],
    );
    expect(u1).toHaveLength(1);
    expect(u1[0].candle.totalAskVolume).toBeCloseTo(2.5);
    expect(u1[0].candle.candleDelta).toBeCloseTo(2.5);

    const u2 = assembler.ingestTick(
      {
        tradeId: '2',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        timestampMs: t0 + 2_000,
        price: 65000.1,
        qty: 1.0,
        quoteValue: 65000.1,
        side: 'SELL',
      },
      [{ timeframe: '1m', tickSize: 1, pricePrecision: 2 }],
    );
    expect(u2[0].candle.levels).toHaveLength(1);
    expect(u2[0].candle.levels[0].askVolume).toBeCloseTo(2.5);
    expect(u2[0].candle.levels[0].bidVolume).toBeCloseTo(1.0);
    expect(u2[0].candle.candleDelta).toBeCloseTo(1.5);

    // Coalescing inside LiveEventBatcher collapses multiple ticks for same bar into 1 frame event
    const emitted: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const batcher = new LiveEventBatcher({
      sink: (ev) => emitted.push({ type: ev.type, payload: ev.payload }),
    });
    batcher.pushFootprintUpdate(u1[0] as unknown as Record<string, unknown>);
    batcher.pushFootprintUpdate(u2[0] as unknown as Record<string, unknown>);
    batcher.flushNow();
    const fpEvents = emitted.filter((e) => e.type === 'live_footprint_update');
    expect(fpEvents).toHaveLength(1);
    expect((fpEvents[0].payload.candle as { tradeCount: number }).tradeCount).toBe(2);
    batcher.stop();
  });

  it('emits live_footprint_update automatically when Binance WS @aggTrade arrives in MarketFeedManager', async () => {
    MockBrokerWs.instances = [];
    const baseDir = makeTempDir('iv-live-fp-');
    const storage = new StorageEngine({
      baseDir,
      sqliteDbPath: ':memory:',
      duckDbPath: ':memory:',
      enableTickJournal: false,
      enableBootBackup: false,
    });
    await storage.start();

    const emitted: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const batcher = new LiveEventBatcher({
      sink: (ev) => emitted.push({ type: ev.type, payload: ev.payload }),
    });
    const mockAdapter: MarketFeedAdapter = {
      id: 'BINANCE',
      canHandle: () => true,
      getDefaultInstruments: () => [],
      fetchInstruments: async () => [],
      fetchCandles: async () => [],
      fetchRecentTrades: async () => [],
      fetchOrderBook: async () => {
        throw new Error('skip');
      },
      getStatus: () => [],
    };

    const mgr = new MarketFeedManager({
      storage,
      adapters: [mockAdapter],
      liveBatcher: batcher,
      enableAutoPoll: false,
      enableWebSocket: true,
      webSocketCtor: MockBrokerWs,
    });
    mgr.start();
    try {
      mgr.subscribe({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        ownerId: 'chart-fp',
      });
      const ws = MockBrokerWs.instances[0];
      ws.emitOpen();
      ws.emitMessage(
        JSON.stringify({
          stream: 'btcusdt@aggTrade',
          data: {
            e: 'aggTrade',
            s: 'BTCUSDT',
            a: 9001,
            p: '65100.50',
            q: '0.75',
            T: 1_700_000_045_000,
            m: false,
            E: Date.now(),
          },
        }),
      );
      batcher.flushNow();

      const fpEv = emitted.find((e) => e.type === 'live_footprint_update');
      expect(fpEv).toBeDefined();
      expect(fpEv?.payload.timeframe).toBe('1m');
      expect((fpEv?.payload.candle as { totalAskVolume: number }).totalAskVolume).toBeCloseTo(0.75);
    } finally {
      mgr.stop();
      batcher.stop();
      await storage.stop();
    }
  });
});

// ============================================================================
// STEP 3: Dukascopy Swiss ECN `.bi5` LZMA1 Real-Tick Forex Footprint & Swissquote Live BBO
// ============================================================================

describe('Step 3: Dukascopy Swiss ECN .bi5 LZMA1 Decoder & Real-Tick Forex Footprint', () => {
  it('decompresses a real LZMA1 .bi5 archive, parses 20-byte records, and classifies BUY/SELL via Quote-Rule', () => {
    const compressed = Uint8Array.from(Buffer.from(REAL_LZMA_BI5_BASE64, 'base64'));
    const decompressed = decompressLzmaRaw(compressed);
    expect(decompressed.byteLength).toBe(60); // 3 × 20-byte records

    const hourStartMs = Date.UTC(2026, 5, 10, 14, 0, 0); // June 10, 2026 14:00 UTC
    expect(buildDukascopyBi5Url('EUR/USD', hourStartMs)).toBe(
      'https://datafeed.dukascopy.com/datafeed/EURUSD/2026/05/10/14h_ticks.bi5',
    );
    expect(getDukascopyPointScale('EURUSD')).toBe(100_000);
    expect(getDukascopyPointScale('XAUUSD')).toBe(1_000);
    expect(getDukascopyPointScale('USDJPY')).toBe(1_000);

    const rawTicks = parseDukascopyBi5Records(decompressed, hourStartMs, 100_000);
    expect(rawTicks).toHaveLength(3);
    expect(rawTicks[0].ask).toBeCloseTo(1.1052, 5);
    expect(rawTicks[0].bid).toBeCloseTo(1.1050, 5);
    expect(rawTicks[1].timestampMs).toBe(hourStartMs + 2500);

    const classified = classifySwissEcnTicks(rawTicks, {
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      pricePrecision: 5,
    });
    expect(classified).toHaveLength(3);
    // Tick 1 upticked from 1.1051 -> 1.1053 => BUY
    expect(classified[1].side).toBe('BUY');
    // Tick 2 downticked from 1.1053 -> 1.1050 => SELL
    expect(classified[2].side).toBe('SELL');
  });

  it('hydrates Dukascopy .bi5 ticks in OrderflowEngine into real SWISS_ECN_TICKS Forex Footprint', async () => {
    const baseDir = makeTempDir('iv-swiss-fp-');
    const storage = new StorageEngine({
      baseDir,
      sqliteDbPath: ':memory:',
      duckDbPath: ':memory:',
      enableTickJournal: false,
      enableBootBackup: false,
    });
    await storage.start();

    const compressedBytes = Buffer.from(REAL_LZMA_BI5_BASE64, 'base64');
    const bi5Client = new DukascopyBi5TickClient({
      fetchFn: async () =>
        new Response(compressedBytes, {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
    });

    const hourStartMs = Date.UTC(2026, 5, 10, 14, 0, 0);
    const decodedTicks = await bi5Client.fetchHourlyTicks({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      dukascopySymbol: 'EUR/USD',
      pricePrecision: 5,
      hourStartMs,
    });
    expect(decodedTicks).toHaveLength(3);

    const engine = new OrderflowEngine(storage, {
      fetchSwissEcnTicks: async () => decodedTicks,
    });

    try {
      const fp = await engine.computeFootprint({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '1m',
        startTimeMs: hourStartMs,
        endTimeMs: hourStartMs + 60_000,
        limit: 1,
      });

      expect(fp.provenance).toBe('SWISS_ECN_TICKS');
      expect(fp.aggressorMethod).toBe('SWISS_ECN_QUOTE_RULE');
      const candles = fp.candles as Array<{
        provenance: string;
        aggressorClassification: string;
        isEstimated: boolean;
        tradeCount: number;
        levels: unknown[];
      }>;
      expect(candles).toHaveLength(1);
      expect(candles[0].provenance).toBe('SWISS_ECN_TICKS');
      expect(candles[0].aggressorClassification).toBe('SWISS_ECN_QUOTE_RULE');
      expect(candles[0].isEstimated).toBe(false);
      expect(candles[0].tradeCount).toBe(3);

      // UI availability resolver MUST accept SWISS_ECN_TICKS for FOREX without showing UNAVAILABLE
      const uiState = resolveFootprintAvailabilityState({
        candles: candles as unknown as import('../types/market').FootprintCandle[],
        productType: 'FOREX',
        innerCandle: false,
      });
      expect(uiState.kind).not.toBe('UNSUPPORTED_INSTRUMENT');
      expect(uiState.hasData).toBe(true);
    } finally {
      await storage.stop();
    }
  });

  it('emits Quote-Rule classified Swissquote live BBO ticks from ExnessRestAdapter', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 11, 9, 14, 0, 0));
    try {
      const swissTicks: unknown[] = [];
      let callNum = 0;
      const adapter = new ExnessRestAdapter({
        minPollIntervalMs: 60_000,
        fetchFn: async (input) => {
          const url = String(input);
          if (url.includes('forex-data-feed.swissquote.com')) {
            callNum += 1;
            const bid = callNum === 1 ? 1.1050 : 1.1052;
            const ask = callNum === 1 ? 1.1052 : 1.1054;
            return new Response(
              JSON.stringify([{ ts: Date.now(), spreadProfilePrices: [{ bid, ask }] }]),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          const now = Math.floor(Date.now() / 60_000) * 60_000;
          return new Response(
            `cb([[${now}, 1.1050, 1.1055, 1.1048, 1.1051, 25]])`,
            { status: 200, headers: { 'Content-Type': 'application/javascript' } },
          );
        },
      });
      adapter.setLiveSwissTickSink((t) => swissTicks.push(t));

      // Seed poll cache with initial fetch
      await adapter.fetchCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', timeframe: '1m', limit: 3 });
      // Second poll hits Swissquote live BBO fast-path -> emits live tick #1
      await adapter.fetchCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', timeframe: '1m', limit: 3 });
      // Third poll ticks higher -> emits BUY tick #2
      await adapter.fetchCandles({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', timeframe: '1m', limit: 3 });

      expect(swissTicks.length).toBeGreaterThanOrEqual(2);
      expect((swissTicks[swissTicks.length - 1] as { side: string }).side).toBe('BUY');
    } finally {
      vi.useRealTimers();
    }
  });
});

// ============================================================================
// STEP 4: Multi-Broker Native WebSockets (CoinDCX & FYERS)
// ============================================================================

describe('Step 4: Multi-Broker Native Push WebSockets (CoinDCX & FYERS)', () => {
  it('handles CoinDCX Socket.IO join/ping/new-trade/candlestick/depth-update frames cleanly', () => {
    MockBrokerWs.instances = [];
    const candles: unknown[] = [];
    const trades: unknown[] = [];
    const books: unknown[] = [];

    const engine = new CoinDcxWsStreamEngine({
      webSocketCtor: MockBrokerWs,
      callbacks: {
        onCandleUpdate: (c) => candles.push(c),
        onTradeUpdate: (t) => trades.push(t),
        onOrderBookUpdate: (b) => books.push(b),
      },
    });

    engine.syncLeases([
      {
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        productType: 'FUTURES',
        providerPair: 'B-BTC_USDT',
        timeframe: '1m',
        includeTrades: true,
        includeOrderBook: true,
      },
    ]);

    expect(MockBrokerWs.instances).toHaveLength(1);
    const ws = MockBrokerWs.instances[0];
    ws.emitOpen();
    expect(ws.sent.some((m) => m.includes('B-BTC_USDT_1m-futures'))).toBe(true);

    // Socket.IO ping -> pong
    ws.emitMessage('2');
    expect(ws.sent).toContain('3');

    // new-trade
    ws.emitMessage(
      `42${JSON.stringify(['new-trade', { data: JSON.stringify({ s: 'B-BTC_USDT', p: '64500', q: '0.5', T: 1700000000000, m: false, t: 'cdx-1' }) }])}`,
    );
    expect(trades).toHaveLength(1);

    // candlestick
    ws.emitMessage(
      `42${JSON.stringify(['candlestick', { data: JSON.stringify({ s: 'B-BTC_USDT', t: 1700000000000, o: '64400', h: '64600', l: '64350', c: '64500', v: '10', i: '1m', x: false }) }])}`,
    );
    expect(candles).toHaveLength(1);

    // depth-update
    ws.emitMessage(
      `42${JSON.stringify(['depth-update', { data: JSON.stringify({ s: 'B-BTC_USDT', vs: 999, bids: { '64499': '2.0' }, asks: { '64501': '1.5' } }) }])}`,
    );
    expect(books).toHaveLength(1);
    expect(engine.isInstrumentFresh('COINDCX_FUTURES:BTCUSDT')).toBe(true);
    engine.stop();
  });

  it('connects FYERS WS only when authenticated and classifies live Quote-Rule ticks', () => {
    MockBrokerWs.instances = [];
    let token: string | null = null;
    const ticks: Array<{ side: string; price: number }> = [];

    const engine = new FyersWsStreamEngine({
      webSocketCtor: MockBrokerWs,
      getAuthToken: () => token,
      callbacks: {
        onTradeTick: (t) => ticks.push({ side: t.side, price: t.price }),
      },
    });

    // Unauthenticated -> stays IDLE, opens 0 sockets
    engine.syncLeases([
      { instrumentId: 'FYERS:STOCK:RELIANCE', symbol: 'RELIANCE', fyersSymbol: 'NSE:RELIANCE-EQ' },
    ]);
    expect(MockBrokerWs.instances).toHaveLength(0);
    expect(engine.getTelemetry().state).toBe('IDLE');

    // Authenticated -> connects, subscribes, and classifies BUY at ask & SELL at bid
    token = 'APPID-100:SECRET_TOKEN';
    engine.syncLeases([
      { instrumentId: 'FYERS:STOCK:RELIANCE', symbol: 'RELIANCE', fyersSymbol: 'NSE:RELIANCE-EQ' },
    ]);
    expect(MockBrokerWs.instances).toHaveLength(1);
    const ws = MockBrokerWs.instances[0];
    ws.emitOpen();
    expect(ws.sent.some((m) => m.includes('NSE:RELIANCE-EQ'))).toBe(true);

    ws.emitMessage(
      JSON.stringify({ symbol: 'NSE:RELIANCE-EQ', ltp: 2950.5, ltq: 100, bp: 2950.0, ap: 2950.5, exch_feed_time: 1700000000 }),
    );
    ws.emitMessage(
      JSON.stringify({ symbol: 'NSE:RELIANCE-EQ', ltp: 2950.0, ltq: 50, bp: 2950.0, ap: 2950.5, exch_feed_time: 1700000001 }),
    );
    expect(ticks).toEqual([
      { side: 'BUY', price: 2950.5 },
      { side: 'SELL', price: 2950.0 },
    ]);
    engine.stop();
  });
});

// ============================================================================
// STEP 5: LiveMarketBus Direct OrderBook & Trade Channels
// ============================================================================

describe('Step 5: LiveMarketBus Direct OrderBook & Trade Pub/Sub', () => {
  it('publishes OrderBook snapshots and Trade ticks at 0ms with clean unsubscribe', () => {
    const bus = new LiveMarketBus();
    const receivedBooks: number[] = [];
    const receivedTrades: string[] = [];

    const offBook = bus.subscribeOrderBook('BINANCE_SPOT:BTCUSDT', (b) => {
      receivedBooks.push(b.bestBid ?? 0);
    });
    const offTrade = bus.subscribeTrade('BINANCE_SPOT:BTCUSDT', (t) => {
      receivedTrades.push(t.tradeId);
    });

    bus.publishOrderBook({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      tickSize: 0.01,
      status: 'SYNCHRONIZED',
      statusReason: null,
      sequence: 500,
      exchangeTimestampMs: Date.now(),
      updatedAtMs: Date.now(),
      requestedDepth: 50,
      supportedMaxDepth: 500,
      aggregationStep: 0,
      rawBidCount: 1,
      rawAskCount: 1,
      bestBid: 65000,
      bestAsk: 65001,
      spread: 1,
      spreadPct: 0.001,
      midpoint: 65000.5,
      totalBidQty: 5,
      totalAskQty: 4,
      bids: [{ price: 65000, quantity: 5, total: 5 }],
      asks: [{ price: 65001, quantity: 4, total: 4 }],
      metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
    });
    bus.publishTrade({
      tradeId: 'tr-1',
      hasExplicitTradeId: true,
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      price: 65001,
      quantity: 0.5,
      timestampMs: Date.now(),
      receiveTimestampMs: Date.now(),
      aggressorSide: 'BUY',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'binance_ws',
    });

    expect(receivedBooks).toEqual([65000]);
    expect(receivedTrades).toEqual(['tr-1']);
    expect(bus.getLatestOrderBook('BINANCE_SPOT:BTCUSDT')?.sequence).toBe(500);

    offBook();
    offTrade();
    expect(bus.getStats().orderBookSubscribers).toBe(0);
    expect(bus.getStats().tradeSubscribers).toBe(0);
  });
});

// ============================================================================
// DEEP AUDIT REGRESSION SUITE (P0/P1 Bug-Fix Lockdowns)
// ============================================================================

describe('Deep Audit Regression Lockdowns', () => {
  it('preserves completedCandle & wasRollover in LiveEventBatcher on same-frame coalesce', () => {
    const emitted: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const batcher = new LiveEventBatcher({
      sink: (ev) => emitted.push({ type: ev.type, payload: ev.payload }),
    });
    const base = {
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      timeframe: '1m',
      openTimeMs: 1_700_000_060_000,
      open: 100,
      high: 105,
      low: 99,
      close: 102,
      volume: 10,
      isComplete: false,
      source: 'binance_ws',
      updatedAtMs: Date.now(),
    };
    const completed = { ...base, openTimeMs: 1_700_000_000_000, isComplete: true };

    // Rollover event followed immediately by a normal intrabar update in the same 33ms frame
    batcher.pushCandleUpdate(base, { completedCandle: completed, wasRollover: true });
    batcher.pushCandleUpdate({ ...base, close: 104 }, { completedCandle: null, wasRollover: false });
    batcher.flushNow();

    const ev = emitted.find((e) => e.type === 'live_candle_update');
    expect(ev?.payload.wasRollover).toBe(true);
    expect((ev?.payload.completedCandle as { openTimeMs: number } | null)?.openTimeMs).toBe(1_700_000_000_000);
    expect((ev?.payload.candle as { close: number }).close).toBe(104);
    batcher.stop();
  });

  it('auto-coarsens LiveFootprintAssembler bins instead of dropping volume and aligns 1W to Monday UTC', () => {
    const assembler = new LiveFootprintAssembler({ maxLevelsPerCandle: 64 });
    // Wed 2026-06-10 14:00 UTC -> Monday 2026-06-08 00:00 UTC
    const wedMs = Date.UTC(2026, 5, 10, 14, 0, 0);
    const expectedMonMs = Date.UTC(2026, 5, 8, 0, 0, 0);
    const weekly = assembler.ingestTick(
      {
        tradeId: 'w1',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        timestampMs: wedMs,
        price: 65000,
        qty: 1,
        quoteValue: 65000,
        side: 'BUY',
      },
      [{ timeframe: '1W', tickSize: 10 }],
    );
    expect(weekly[0].candle.candleOpenMs).toBe(expectedMonMs);

    // Feed 90 distinct price levels into a 64-level cap -> MUST auto-coarsen (2x) and preserve 100% of totalVolume!
    for (let i = 0; i < 90; i += 1) {
      assembler.ingestTickFast(
        {
          tradeId: `v-${i}`,
          instrumentId: 'BINANCE_SPOT:ETHUSDT',
          symbol: 'ETHUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: 1_700_000_000_000 + i * 100,
          price: 3000 + i * 0.5,
          qty: 1,
          quoteValue: 3000,
          side: 'BUY',
        },
        [{ timeframe: '1m', tickSize: 0.5 }],
      );
    }
    const drained = assembler.drainDirtyPayloads().find((p) => p.symbol === 'ETHUSDT');
    expect(drained).toBeDefined();
    expect(drained!.candle.totalVolume).toBe(90);
    expect(drained!.candle.tickSize).toBeGreaterThan(0.5);
  });

  it('keeps CoinDCX incremental depth-update levels intact and isolates Spot vs Futures pairs', () => {
    MockBrokerWs.instances = [];
    const books: Array<{ instrumentId: string; bids: Array<{ price: number; quantity: number }> }> = [];
    const engine = new CoinDcxWsStreamEngine({
      webSocketCtor: MockBrokerWs,
      callbacks: {
        onCandleUpdate: () => {},
        onTradeUpdate: () => {},
        onOrderBookUpdate: (b) => books.push({ instrumentId: b.instrumentId, bids: b.bids }),
      },
    });
    engine.syncLeases([
      {
        instrumentId: 'COINDCX_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        productType: 'SPOT',
        providerPair: 'B-BTC_USDT',
        timeframe: '1m',
        includeTrades: false,
        includeOrderBook: true,
      },
      {
        instrumentId: 'COINDCX_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        productType: 'FUTURES',
        providerPair: 'B-BTC_USDT',
        timeframe: '1m',
        includeTrades: false,
        includeOrderBook: true,
      },
    ]);
    const ws = MockBrokerWs.instances[0];
    ws.emitOpen();

    // Snapshot with 2 bid levels on Futures
    ws.emitMessage(
      `42${JSON.stringify(['depth-snapshot', { channel: 'B-BTC_USDT@orderbook@20-futures', data: JSON.stringify({ s: 'B-BTC_USDT', bids: { '65000': '3', '64999': '5' }, asks: { '65001': '2' } }) }])}`,
    );
    // Incremental update removes 64999 ('0') and adds 64998 ('7') while keeping 65000 ('3')!
    ws.emitMessage(
      `42${JSON.stringify(['depth-update', { channel: 'B-BTC_USDT@orderbook@20-futures', data: JSON.stringify({ s: 'B-BTC_USDT', bids: { '64999': '0', '64998': '7' } }) }])}`,
    );

    const last = books[books.length - 1];
    expect(last.instrumentId).toBe('COINDCX_FUTURES:BTCUSDT');
    expect(last.bids.map((b) => [b.price, b.quantity])).toEqual([
      [65000, 3],
      [64998, 7],
    ]);
    engine.stop();
  });

  it('prevents CoalescedCandleFlusher rollover drops, enforces dispose guard, and preserves negative cell volume sign', () => {
    vi.useFakeTimers();
    try {
      const flushed: Array<{ openTimeMs: number; close: number }> = [];
      const flusher = new CoalescedCandleFlusher(60, (c) =>
        flushed.push({ openTimeMs: c.openTimeMs, close: c.close }),
      );
      const mk = (openTimeMs: number, close: number) => ({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m' as const,
        openTimeMs,
        open: 100,
        high: close,
        low: 99,
        close,
        volume: 5,
        isComplete: false,
        source: 'ws',
        ingestedAt: new Date().toISOString(),
      });

      flusher.enqueue(mk(1_700_000_000_000, 101)); // Leading edge
      flusher.enqueue(mk(1_700_000_000_000, 105)); // Pending inside 60ms window
      flusher.enqueue(mk(1_700_000_060_000, 106)); // Rollover bar arrives while 105 is pending!

      // Both 105 (previous bar final close) AND 106 (new bar open) must have flushed without dropping 105!
      expect(flushed).toEqual([
        { openTimeMs: 1_700_000_000_000, close: 101 },
        { openTimeMs: 1_700_000_000_000, close: 105 },
        { openTimeMs: 1_700_000_060_000, close: 106 },
      ]);

      flusher.dispose();
      flusher.enqueue(mk(1_700_000_120_000, 110));
      vi.advanceTimersByTime(100);
      expect(flushed).toHaveLength(3);

      // Negative whole-number cell volume sign preservation
      expect(formatFootprintCellVolume(-25)).toBe('-25');
      expect(formatFootprintCellVolume(-15000)).toBe('-15.0K');
      expect(formatFootprintCellVolume(-2_500_000)).toBe('-2.5M');
    } finally {
      vi.useRealTimers();
    }
  });

  it('never collapses a full 1D EXNESS_API BTCUSD candle to 1-2 rows when only a few minutes of live 1s bars were captured', async () => {
    const baseDir = makeTempDir('iv-1d-partial-1s-');
    const storage = new StorageEngine({
      baseDir,
      sqliteDbPath: ':memory:',
      duckDbPath: ':memory:',
      enableTickJournal: false,
      enableBootBackup: false,
    });
    await storage.start();

    try {
      const dayOpenMs = Date.UTC(2026, 11, 9, 0, 0, 0);
      // Full 1D BTCUSD bar (O 47328 H 49900 L 46830 C 49755 Vol 17840 — exact scenario from screenshot!)
      storage.ingestCandles([
        {
          instrumentId: 'EXNESS:FOREX:BTCUSD',
          symbol: 'BTCUSD',
          provider: 'EXNESS_API',
          productType: 'FOREX',
          timeframe: '1D',
          openTimeMs: dayOpenMs,
          open: 47328.09,
          high: 49900.01,
          low: 46830.64,
          close: 49755.65,
          volume: 17840.48,
          isComplete: false,
          source: 'binance_rest',
          updatedAtMs: dayOpenMs + 14 * 3_600_000,
        },
      ]);

      // Simulate 15 seconds of captured live 1s bars near 49755 (tiny sliver of the day!)
      const partial1s = Array.from({ length: 15 }, (_, idx) => ({
        instrumentId: 'EXNESS:FOREX:BTCUSD',
        symbol: 'BTCUSD',
        provider: 'EXNESS_API',
        productType: 'FOREX',
        timeframe: '1s',
        openTimeMs: dayOpenMs + 14 * 3_600_000 + idx * 1_000,
        open: 49750,
        high: 49760,
        low: 49745,
        close: 49755,
        volume: 1,
        isComplete: true,
        source: 'exness_live_1s',
        updatedAtMs: dayOpenMs + 14 * 3_600_000 + idx * 1_000,
      }));
      storage.ingestCandles(partial1s);
      await storage.flushWriteBuffer();

      const engine = new OrderflowEngine(storage);
      const fp = await engine.computeFootprint({
        instrumentId: 'EXNESS:FOREX:BTCUSD',
        symbol: 'BTCUSD',
        timeframe: '1D',
        limit: 5,
      });

      const candles = fp.candles as Array<{
        totalVolume: number;
        levels: Array<{ priceLevel: number }>;
      }>;
      expect(candles).toHaveLength(1);
      // MUST span the full day's price ladder (>= 6 rows across 46830..49900) and preserve full ~17,840 volume!
      expect(candles[0].levels.length).toBeGreaterThanOrEqual(6);
      expect(candles[0].totalVolume).toBeGreaterThan(15_000);
      const highestLv = candles[0].levels[0].priceLevel;
      const lowestLv = candles[0].levels[candles[0].levels.length - 1].priceLevel;
      expect(highestLv - lowestLv).toBeGreaterThan(2_000);
    } finally {
      await storage.stop();
    }
  });

  it('displays actual live data feed names instead of EXNESS_API on chart header, status bar, and footprint badge', () => {
    // 1. BTCUSD / ETHUSD -> Binance Spot
    const { rerender } = render(
      <OhlcHeader
        symbol="BTCUSD"
        displayName="Bitcoin / US Dollar"
        provider="FOREX · EXNESS_API"
        timeframe="1D"
        chartType="candlestick"
        pricePrecision={2}
      />,
    );
    expect(screen.getByTestId('chart-header-subtitle')).toHaveTextContent('CRYPTO');
    expect(screen.getByTestId('chart-header-subtitle')).toHaveTextContent('BINANCE_SPOT');
    expect(screen.getByTestId('chart-header-subtitle').textContent).not.toMatch(/FOREX/i);
    expect(screen.getByTestId('chart-header-subtitle').textContent).not.toMatch(/EXNESS/i);

    // 2. XAUUSD -> METALS · SWISSQUOTE · DUKASCOPY (never FOREX)
    rerender(
      <OhlcHeader
        symbol="XAUUSD"
        displayName="Gold / US Dollar"
        provider="FOREX · EXNESS_API"
        timeframe="1h"
        chartType="candlestick"
        pricePrecision={2}
      />,
    );
    expect(screen.getByTestId('chart-header-subtitle')).toHaveTextContent('METALS');
    expect(screen.getByTestId('chart-header-subtitle')).toHaveTextContent('SWISSQUOTE · DUKASCOPY');
    expect(screen.getByTestId('chart-header-subtitle').textContent).not.toMatch(/FOREX/i);
    expect(screen.getByTestId('chart-header-subtitle').textContent).not.toMatch(/EXNESS/i);

    // 3. USOIL -> COMMODITY · DUKASCOPY (never FOREX)
    rerender(
      <OhlcHeader
        symbol="USOIL"
        displayName="US Crude Oil (WTI)"
        provider="FOREX · EXNESS_API"
        timeframe="1h"
        chartType="candlestick"
        pricePrecision={2}
      />,
    );
    expect(screen.getByTestId('chart-header-subtitle')).toHaveTextContent('COMMODITY');
    expect(screen.getByTestId('chart-header-subtitle')).toHaveTextContent('DUKASCOPY');
    expect(screen.getByTestId('chart-header-subtitle').textContent).not.toMatch(/FOREX/i);
    expect(screen.getByTestId('chart-header-subtitle').textContent).not.toMatch(/EXNESS/i);

    // 4. Non-Exness providers remain untouched
    expect(resolveChartDataSourceLabel({ provider: 'BINANCE_FUTURES', symbol: 'BTCUSDT' })).toBe('BINANCE_FUTURES');
    expect(resolveChartDataSourceLabel({ provider: 'FYERS', symbol: 'NIFTY50' })).toBe('FYERS');

    // 5. StatusBar & Footprint badge labels use truthful upstream feed names
    expect(resolveStatusBarFeedLabel({ dataProvider: 'EXNESS_API', symbol: 'BTCUSD' })).toBe('Binance Spot');
    expect(resolveStatusBarFeedLabel({ dataProvider: 'EXNESS_API', symbol: 'EURUSD' })).toBe('Swissquote · Dukascopy');
    expect(resolveStatusBarFeedLabel({ dataProvider: 'EXNESS_API', symbol: 'USOIL' })).toBe('Dukascopy');
    expect(resolveFootprintProvenanceBadge({ provenance: 'SWISS_ECN_TICKS', symbol: 'EURUSD' })).toBe('DUKASCOPY · SWISS ECN');
    expect(resolveFootprintProvenanceBadge({ provenance: 'EXNESS_1S_INTRABAR_LIVE', symbol: 'BTCUSD' })).toBe('BINANCE SPOT · 1S LIVE');
    expect(resolveFootprintProvenanceBadge({ provenance: 'EXNESS_REAL_INTRABAR', symbol: 'XAUUSD' })).toBe('DUKASCOPY · INTRABAR');

    // 6. TradingView-style live browser/window tab title formatting
    expect(
      formatBrowserTabTitle({
        activeWorkspace: 'chart',
        symbol: 'BTCUSD',
        price: 49753.63,
        changePercent: -0.04,
        precision: 2,
      }),
    ).toBe('BTCUSD 49,753.63 ▼ -0.04% · Insiderview');
    expect(
      formatBrowserTabTitle({
        activeWorkspace: 'chart',
        symbol: 'EURUSD',
        price: 1.08425,
        changePercent: 0.12,
        precision: 5,
      }),
    ).toBe('EURUSD 1.08425 ▲ +0.12% · Insiderview');
    expect(formatBrowserTabTitle({ activeWorkspace: 'options', symbol: 'BTCUSD', price: 49753 })).toBe(
      'Option Chain · Insiderview',
    );
    expect(formatBrowserTabTitle({ activeWorkspace: 'scanner', symbol: 'BTCUSD', price: 49753 })).toBe(
      'Market Scanner · Insiderview',
    );
  });

  it('never coalesces a 350-bar Forex chart switch onto a concurrent 2-bar watchlist poll and chunks Dukascopy history cleanly', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 11, 9, 14, 0, 0));
    try {
      const requestedUrls: string[] = [];
      const nowHourMs = Math.floor(Date.now() / 3_600_000) * 3_600_000;
      const isWeekendBar = (ts: number) => {
        const d = new Date(ts);
        const day = d.getUTCDay();
        const hr = d.getUTCHours();
        return day === 6 || (day === 5 && hr >= 22) || (day === 0 && hr < 22);
      };

      const mockFetch = vi.fn(async (input: string | URL): Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }> => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('swissquote.com')) {
          return {
            ok: true,
            status: 200,
            json: async () => [{ spreadProfilePrices: [{ bid: 1.1, ask: 1.1001 }] }],
            text: async () => '[]',
          };
        }
        const parsedUrl = new URL(url);
        const lim = Number(parsedUrl.searchParams.get('limit') || '10');
        const endTs = Number(parsedUrl.searchParams.get('timestamp') || String(nowHourMs));
        let cursor = Math.floor(endTs / 3_600_000) * 3_600_000;
        // Delay the tiny watchlist poll slightly so the concurrent chart switch overlaps it
        if (lim <= 12) {
          await new Promise((r) => setTimeout(r, 25));
        }
        const rows: Array<[number, number, number, number, number, number]> = [];
        while (rows.length < lim) {
          if (!isWeekendBar(cursor)) {
            const idx = rows.length;
            const p = 1.1 + idx * 0.0001;
            rows.push([cursor, p, p + 0.0005, p - 0.0005, p + 0.0002, 100]);
          }
          cursor -= 3_600_000;
        }
        const body = `cb(${JSON.stringify(rows)});`;
        return {
          ok: true,
          status: 200,
          json: async () => rows,
          text: async () => body,
        };
      });

      const adapter = new ExnessRestAdapter({
        fetchFn: mockFetch as unknown as typeof fetch,
        minPollIntervalMs: 0,
      });

      // 1. Multi-chunk cursor stepping: 700 bars splits into <= 350-bar Dukascopy chunks
      const deep = await adapter.fetchCandles({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        timeframe: '1h',
        limit: 700,
      });
      expect(deep.length).toBe(700);
      const dukaLimits = requestedUrls
        .filter((u) => u.includes('dukascopy.com'))
        .map((u) => Number(new URL(u).searchParams.get('limit')));
      expect(dukaLimits.length).toBeGreaterThanOrEqual(2);
      expect(Math.max(...dukaLimits)).toBeLessThanOrEqual(350);

      // 2. MarketFeedManager must NOT coalesce a 350-bar chart load onto a concurrent 2-bar watchlist poll
      const baseDir = makeTempDir('iv-forex-coalesce-');
      const storage = new StorageEngine({
        baseDir,
        sqliteDbPath: ':memory:',
        duckDbPath: ':memory:',
        enableTickJournal: false,
        enableBootBackup: false,
      });
      await storage.start();
      const mgr = new MarketFeedManager({
        storage,
        adapters: [adapter],
        enableAutoPoll: false,
      });

      try {
        const [watchlistRes, chartRes] = await Promise.all([
          mgr.getCandles({
            instrumentId: 'EXNESS:FOREX:GBPUSD',
            symbol: 'GBPUSD',
            timeframe: '1h',
            limit: 2,
            autoBackfill: true,
          }),
          mgr.getCandles({
            instrumentId: 'EXNESS:FOREX:GBPUSD',
            symbol: 'GBPUSD',
            timeframe: '1h',
            limit: 350,
            autoBackfill: true,
          }),
        ]);
        expect(watchlistRes.candles.length).toBe(2);
        expect(chartRes.candles.length).toBe(350);
      } finally {
        mgr.stop();
        await storage.stop();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('syncs 2Y Forex 1D/1h OHLC + 30D 1m Bid/Ask via ForexBootstrapSyncService, resamples 4h/15m in DuckDB, and falls back to freeserv TICK on .bi5 503', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 11, 9, 14, 0, 0));
    try {
      const nowMs = Math.floor(Date.now() / 3_600_000) * 3_600_000;
      const isWeekendTs = (ts: number, isDaily: boolean) => {
        const d = new Date(ts);
        const day = d.getUTCDay();
        if (isDaily) return day === 0 || day === 6;
        const hr = d.getUTCHours();
        return day === 6 || (day === 5 && hr >= 22) || (day === 0 && hr < 22);
      };
      const mockFetch = vi.fn(
        async (
          input: string | URL,
        ): Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string>; arrayBuffer: () => Promise<ArrayBuffer> }> => {
          const url = String(input);
          if (url.includes('datafeed.dukascopy.com')) {
            return {
              ok: false,
              status: 503,
              json: async () => ({}),
              text: async () => '503 Service Unavailable',
              arrayBuffer: async () => new ArrayBuffer(0),
            };
          }
          const parsed = new URL(url);
          const iv = parsed.searchParams.get('interval') || '1HOUR';
          const side = parsed.searchParams.get('offer_side') || 'B';
          const endTs = Number(parsed.searchParams.get('timestamp') || String(nowMs));
          if (iv === 'TICK') {
            const tickRows = [
              [endTs - 3_000, 1.1050, 1.1051, 3_000_000, 5_000_000],
              [endTs - 2_000, 1.1052, 1.1053, 2_000_000, 6_000_000],
              [endTs - 1_000, 1.1051, 1.1052, 7_000_000, 1_500_000],
            ];
            const body = `cb(${JSON.stringify(tickRows)});`;
            return {
              ok: true,
              status: 200,
              json: async () => tickRows,
              text: async () => body,
              arrayBuffer: async () => new TextEncoder().encode(body).buffer,
            };
          }
          const stepMs = iv === '1DAY' ? 86_400_000 : iv === '1HOUR' ? 3_600_000 : 60_000;
          let cursor = Math.floor(endTs / stepMs) * stepMs;
          const vol = side === 'A' ? 140 : 100;
          const rows: Array<[number, number, number, number, number, number]> = [];
          while (rows.length < 120) {
            if (!isWeekendTs(cursor, iv === '1DAY')) {
              const idx = rows.length;
              const p = 1.1 + (idx % 10) * 0.0005;
              rows.push([cursor, p, p + 0.001, p - 0.001, p + 0.0004, vol]);
            }
            cursor -= stepMs;
          }
          const body = `cb(${JSON.stringify(rows)});`;
          return {
            ok: true,
            status: 200,
            json: async () => rows,
            text: async () => body,
            arrayBuffer: async () => new TextEncoder().encode(body).buffer,
          };
        },
      );

      const adapter = new ExnessRestAdapter({
        fetchFn: mockFetch as unknown as typeof fetch,
        minPollIntervalMs: 0,
      });

      // 1. Verify freeserv TICK fallback when datafeed .bi5 returns 503
      const fallbackTicks = await adapter.fetchSwissEcnHistoricalTicks({
        instrumentId: 'EXNESS:FOREX:EURUSD',
        symbol: 'EURUSD',
        startTimeMs: nowMs - 60_000,
        endTimeMs: nowMs,
        maxHours: 1,
      });
      expect(fallbackTicks.length).toBe(3);
      expect(fallbackTicks.some((t) => t.side === 'BUY')).toBe(true);
      expect(fallbackTicks.some((t) => t.side === 'SELL')).toBe(true);

      // 2. Verify resumable ForexBootstrapSyncService + DuckDB 4h/15m resampling with real Bid/Ask volumes
      const baseDir = makeTempDir('iv-forex-sync-');
      const storage = new StorageEngine({
        baseDir,
        sqliteDbPath: ':memory:',
        duckDbPath: ':memory:',
        enableTickJournal: false,
        enableBootBackup: false,
      });
      await storage.start();

      try {
        const sync = new ForexBootstrapSyncService({
          storage,
          exnessAdapter: adapter,
          symbols: ['EURUSD'],
          ohlcLookbackDays: 3,
          bidAskLookbackDays: 1,
          chunkDelayMs: 0,
          startupDelayMs: 0,
        });
        sync.start();
        await sync.waitUntilIdle();
        await storage.flushWriteBuffer();

        const status = sync.getStatus();
        expect(status.stage).toBe('completed');
        expect(status.percentComplete).toBe(100);
        expect(status.dailyCompletedSymbols).toBe(1);
        expect(status.hourlyCompletedSymbols).toBe(1);
        expect(status.bidAskCompletedSymbols).toBe(1);
        expect(status.totalBarsDownloaded).toBeGreaterThan(200);

        // DuckDB resamples 4h from stored 1h and 15m (with real Bid/Ask buyVolume/sellVolume) from stored 1m
        const resampled4h = await storage.getCandles({
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          timeframe: '4h',
          limit: 50,
        });
        expect(resampled4h.source).toBe('duckdb_resampled');
        expect(resampled4h.candles.length).toBeGreaterThan(0);

        const resampled15m = await storage.getCandles({
          instrumentId: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          timeframe: '15m',
          limit: 50,
        });
        expect(resampled15m.source).toBe('duckdb_resampled');
        expect(resampled15m.candles.length).toBeGreaterThan(0);
        expect(resampled15m.candles[0].buyVolume).toBeGreaterThan(0);
        expect(resampled15m.candles[0].sellVolume).toBeGreaterThan(0);

        // Restarting service loads SQLite checkpoint -> immediately 100% completed without re-downloading
        const syncRestarted = new ForexBootstrapSyncService({
          storage,
          exnessAdapter: adapter,
          symbols: ['EURUSD'],
          ohlcLookbackDays: 3,
          bidAskLookbackDays: 1,
          chunkDelayMs: 0,
          startupDelayMs: 0,
        });
        expect(syncRestarted.getStatus().stage).toBe('completed');
        expect(syncRestarted.getStatus().percentComplete).toBe(100);
      } finally {
        await storage.stop();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
