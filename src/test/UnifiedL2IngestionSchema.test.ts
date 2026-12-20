import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  L2ColumnRingBuffer,
  LocalL2BookSynchronizer,
  dequantizeTickIdxToPrice,
  deserializePersistedRecordToNormalizedL2,
  filterPersistedL2HistoryByReplayCutoff,
  isPriceIdxWithinReportedWindow,
  normalizeTradeTick,
  packLevelsToFloat64Array,
  quantizePriceToTickIdx,
  serializeNormalizedL2ToPersistedRecord,
  unpackSnapshotLevels,
} from '../chart-engine/l2-orderbook-engine';
import { L2_SIDE_ASK, L2_SIDE_BID } from '../types/l2Heatmap';
import { L2SequenceBook, type WebSocketCtorLike, type WsLike } from '../../electron/feeds/binance-ws-stream';
import {
  FYERS_TBT_DEFAULT_WS_URL,
  FyersTbtDepthAdapter,
} from '../../electron/feeds/fyers-tbt-depth-adapter';
import { FyersWsStreamEngine } from '../../electron/feeds/multi-broker-ws-stream';
import { StorageEngine } from '../../electron/storage/storage-engine';

class MockWebSocket implements WsLike {
  public static instances: MockWebSocket[] = [];
  public readonly url: string;
  public readyState = 0;
  public binaryType?: string;
  public onopen: ((ev: unknown) => void) | null = null;
  public onmessage: ((ev: { data: unknown }) => void) | null = null;
  public onerror: ((ev: unknown) => void) | null = null;
  public onclose: ((ev: unknown) => void) | null = null;
  public readonly sent: string[] = [];
  public closed = false;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  public send(data: string): void {
    this.sent.push(data);
  }

  public close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  public emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  public emitMessage(data: unknown): void {
    this.onmessage?.({ data });
  }
}

describe('Phase A — Unified L2 Ingestion Schema, Local Book Sync, FYERS TBT & Replay Capture', () => {
  afterEach(() => {
    MockWebSocket.instances = [];
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. INTEGER TICK QUANTIZATION
  // =========================================================================
  describe('1. Integer Tick Quantization & Trade Normalization', () => {
    it('eliminates IEEE-754 floating-point key drift across Crypto, NSE, and Forex tick sizes', () => {
      // Classic IEEE-754 hazard: 80.1 + 0.1 + 0.1 === 80.30000000000001 !== 80.3 (and 0.1 + 0.2 !== 0.3)
      const sumFloat = 80.1 + 0.1 + 0.1;
      expect(sumFloat).not.toBe(80.3);
      const idxA = quantizePriceToTickIdx(sumFloat, 0.1);
      const idxB = quantizePriceToTickIdx(80.3, 0.1);
      expect(idxA).toBe(803);
      expect(idxB).toBe(803);
      expect(idxA).toBe(idxB);
      expect(quantizePriceToTickIdx(80.1 + 0.2, 0.1)).toBe(803);
      expect(quantizePriceToTickIdx(0.1 + 0.2, 0.1)).toBe(3);
      expect(dequantizeTickIdxToPrice(idxA!, 0.1)).toBe(80.3);

      // NSE 0.05 tick precision
      expect(quantizePriceToTickIdx(24500.1 + 0.2, 0.05)).toBe(quantizePriceToTickIdx(24500.3, 0.05));
      expect(dequantizeTickIdxToPrice(490006, 0.05)).toBe(24500.3);

      // Forex 5-digit pipette
      expect(quantizePriceToTickIdx(1.10001 + 0.00002, 0.00001)).toBe(
        quantizePriceToTickIdx(1.10003, 0.00001),
      );
    });

    it('rejects NaN, Infinity, zero, and negative prices/tick sizes cleanly', () => {
      expect(quantizePriceToTickIdx(NaN, 0.1)).toBeNull();
      expect(quantizePriceToTickIdx(Infinity, 0.1)).toBeNull();
      expect(quantizePriceToTickIdx(-Infinity, 0.1)).toBeNull();
      expect(quantizePriceToTickIdx(0, 0.1)).toBeNull();
      expect(quantizePriceToTickIdx(-12.5, 0.1)).toBeNull();
      expect(quantizePriceToTickIdx(100, 0)).toBeNull();
      expect(quantizePriceToTickIdx(100, -0.05)).toBeNull();
      expect(quantizePriceToTickIdx(100, NaN)).toBeNull();

      expect(
        normalizeTradeTick({
          symbol: 'BTCUSDT',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          timestampMs: 1_700_000_000_000,
          price: 80.1 + 0.2,
          qty: 2.5,
          tickSize: 0.1,
          aggressorSide: 'BUY',
        }),
      ).toEqual({
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timestampMs: 1_700_000_000_000,
        priceIdx: 803,
        price: 80.3,
        qty: 2.5,
        aggressorSide: 'BUY',
      });

      expect(
        normalizeTradeTick({
          symbol: 'BTCUSDT',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          timestampMs: 1_700_000_000_000,
          price: 0,
          qty: 5,
          tickSize: 0.1,
        }),
      ).toBeNull();
    });

    it('round-trips Float64Array packed level buffers without precision or orderCount loss', () => {
      const levels = [
        { priceIdx: 490000, price: 24500, qty: 1250, orderCount: 14 },
        { priceIdx: 489999, price: 24499.95, qty: 800, orderCount: 9 },
      ];
      const packed = packLevelsToFloat64Array(levels);
      expect(packed).toBeInstanceOf(Float64Array);
      expect(unpackSnapshotLevels(packed, 0.05)).toEqual(levels);
    });
  });

  // =========================================================================
  // 2. BINANCE DETERMINISTIC LOCAL BOOK SYNCHRONIZER (FULL_1000)
  // =========================================================================
  describe('2. Binance Local Book Synchronizer (FULL_1000)', () => {
    it('buffers early WS diffs, drops stale u < lastUpdateId, bridges U <= lastUpdateId <= u, deletes qty === 0, and triggers resync on gap', () => {
      const resyncReasons: string[] = [];
      const sync = new LocalL2BookSynchronizer({
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE_FUTURES:BTCUSDT',
        exchange: 'BINANCE',
        provider: 'BINANCE_FUTURES',
        tickSize: 0.1,
        depthCapability: 'FULL_1000',
        binanceProductType: 'FUTURES',
        onResyncRequired: (r) => resyncReasons.push(r),
      });

      // Early WS diffs arrive before REST snapshot completes -> buffered
      expect(
        sync.applyBinanceDiff({
          U: 95,
          u: 99,
          E: 1_700_000_000_100,
          b: [['80.1', '999']],
          a: [],
        }),
      ).toBe('BUFFERED_AWAITING_SNAPSHOT');
      expect(
        sync.applyBinanceDiff({
          U: 100,
          u: 102,
          E: 1_700_000_000_200,
          // Float sum 80.1 + 0.2 should update 80.3 cleanly; 80.1 set to 0 deletes level
          b: [
            [80.1 + 0.2, '42.5'],
            ['80.1', '0'],
          ],
          a: [['80.5', '18.0']],
        }),
      ).toBe('BUFFERED_AWAITING_SNAPSHOT');
      expect(sync.isSynced()).toBe(false);

      // REST snapshot arrives at lastUpdateId = 100:
      //  - Diff 95..99 is stale (u < 100) and dropped
      //  - Diff 100..102 bridges cleanly (U <= 100 <= u) and replays
      const snap = sync.seedBinanceSnapshot({
        lastUpdateId: 100,
        timestampMs: 1_700_000_000_150,
        bids: [
          ['80.3', '10.0'],
          ['80.1', '25.0'],
          ['79.9', '15.0'],
        ],
        asks: [
          ['80.4', '12.0'],
          ['80.5', '5.0'],
        ],
      });

      expect(sync.isSynced()).toBe(true);
      expect(sync.getLastSequenceId()).toBe(102);
      expect(snap.depthCapability).toBe('FULL_1000');
      expect(sync.getLevelQty('BID', 803)).toBe(42.5); // Updated cleanly despite 80.1 + 0.2 float drift
      expect(sync.getLevelQty('BID', 801)).toBe(0); // Deleted by qty === 0
      expect(sync.getLevelQty('BID', 799)).toBe(15.0);
      expect(sync.getLevelQty('ASK', 805)).toBe(18.0);
      expect(snap.windowMinBidIdx).toBe(799);
      expect(snap.windowMaxAskIdx).toBe(805);
      expect(sync.getMetrics().staleEventsCount).toBe(1);

      // Next continuous Futures diff (pu === 102) applies cleanly
      expect(
        sync.applyBinanceDiff({
          U: 103,
          u: 105,
          pu: 102,
          E: 1_700_000_000_300,
          b: [['80.3', '50.0']],
          a: [['80.4', '0']],
        }),
      ).toBe('APPLIED');
      expect(sync.getLevelQty('BID', 803)).toBe(50.0);
      expect(sync.getLevelQty('ASK', 804)).toBe(0);

      // Out-of-order stale diff after bridge -> dropped cleanly
      expect(
        sync.applyBinanceDiff({
          U: 101,
          u: 104,
          pu: 100,
          E: 1_700_000_000_250,
          b: [['80.3', '1.0']],
          a: [],
        }),
      ).toBe('STALE_DROPPED');
      expect(sync.getLevelQty('BID', 803)).toBe(50.0);

      // Sequence gap (pu = 109 !== 105) -> marks unsynced & triggers resync
      expect(
        sync.applyBinanceDiff({
          U: 110,
          u: 112,
          pu: 109,
          E: 1_700_000_000_400,
          b: [['80.3', '99.0']],
          a: [],
        }),
      ).toBe('SEQUENCE_GAP');
      expect(sync.isSynced()).toBe(false);
      expect(sync.getMetrics().gapResyncCount).toBe(1);
      expect(resyncReasons).toHaveLength(1);
      expect(resyncReasons[0]).toContain('sequence gap');
    });

    it('quantizes levels inside Electron L2SequenceBook to eliminate float key duplication and expose FULL_1000 bounds', () => {
      const book = new L2SequenceBook('BINANCE_SPOT:SOLUSDT', 'SOLUSDT', 'SPOT');
      book.seedSnapshot(
        {
          instrumentId: 'BINANCE_SPOT:SOLUSDT',
          symbol: 'SOLUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          tickSize: 0.1,
          status: 'SYNCHRONIZED',
          statusReason: null,
          sequence: 500,
          exchangeTimestampMs: 1_700_000_000_000,
          updatedAtMs: 1_700_000_000_000,
          requestedDepth: 50,
          supportedMaxDepth: 1000,
          aggregationStep: 0,
          rawBidCount: 2,
          rawAskCount: 1,
          bestBid: 80.3,
          bestAsk: 80.4,
          spread: 0.1,
          spreadPct: 0.12,
          midpoint: 80.35,
          totalBidQty: 30,
          totalAskQty: 15,
          bids: [
            { price: 80.3, quantity: 20, total: 20 },
            { price: 80.2, quantity: 10, total: 30 },
          ],
          asks: [{ price: 80.4, quantity: 15, total: 15 }],
          metrics: { snapshotCount: 1, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
        },
        500,
      );

      // Apply diff with 80.1 + 0.2 (80.30000000000001) — must overwrite 80.3 rather than duplicate it
      const res = book.applyDiff({
        U: 501,
        u: 502,
        E: 1_700_000_000_250,
        b: [[String(80.1 + 0.2), '35']],
        a: [],
      });
      expect(res).toBe('APPLIED');
      const dto = book.toSnapshotDTO(50, 1_700_000_000_250);
      expect(dto.depthCapability).toBe('FULL_1000');
      expect(dto.bids).toHaveLength(2);
      expect(dto.bids[0]).toEqual({ price: 80.3, quantity: 35, total: 35 });
      expect(dto.windowMinBidIdx).toBe(802);
      expect(dto.windowMaxAskIdx).toBe(804);
    });
  });

  // =========================================================================
  // 3. FYERS 50-LEVEL TBT & 5-LEVEL SHALLOW WINDOW GUARD
  // =========================================================================
  describe('3. FYERS TBT 50-Level, Anomaly Filtering, Plan Cap Fallback & Window Horizon Guard', () => {
    it('applies FYERS TBT 50-level snapshots & diffs preserving nord counts and filtering price=0 anomalies', () => {
      const sync = new LocalL2BookSynchronizer({
        symbol: 'NIFTY26DECFUT',
        instrumentId: 'FYERS:FUT:NIFTY26DECFUT',
        exchange: 'NSE',
        provider: 'FYERS_TBT',
        tickSize: 0.05,
        depthCapability: 'TBT_50',
      });

      const bidLevels = Array.from({ length: 50 }, (_, num) => ({
        num,
        price: Number((24500 - num * 0.05).toFixed(2)),
        qty: 75 * (num + 1),
        nord: num + 2,
      }));
      // Inject an invalid FYERS exchange anomaly (price = 0, qty > 0)
      bidLevels.push({ num: 49, price: 0, qty: 9999, nord: 50 });

      const askLevels = Array.from({ length: 50 }, (_, num) => ({
        num,
        price: Number((24500.05 + num * 0.05).toFixed(2)),
        qty: 150,
        nord: 4,
      }));

      const snap = sync.applyFyersTbtPacket({
        snapshot: true,
        timestampMs: 1_700_000_001_000,
        sequenceId: 1,
        bids: bidLevels,
        asks: askLevels,
      });

      expect(snap.depthCapability).toBe('TBT_50');
      expect(snap.isFullSnapshot).toBe(true);
      expect(Array.isArray(snap.bids) ? snap.bids.length : 0).toBe(50);
      expect(Array.isArray(snap.asks) ? snap.asks.length : 0).toBe(50);
      expect(sync.getMetrics().anomaliesFilteredCount).toBe(1);
      // Verify nord order count preserved at best bid
      expect(sync.getLevelOrderCount('BID', quantizePriceToTickIdx(24500, 0.05)!)).toBe(2);
      expect(snap.windowMinBidIdx).toBe(quantizePriceToTickIdx(24497.55, 0.05));
      expect(snap.windowMaxAskIdx).toBe(quantizePriceToTickIdx(24502.5, 0.05));

      // Apply incremental diff: slot 0 moves up to 24500.05? No, update slot 0 qty & nord + filter another price=0 ghost
      const diffSnap = sync.applyFyersTbtPacket({
        snapshot: false,
        timestampMs: 1_700_000_001_250,
        sequenceId: 2,
        bids: [
          { num: 0, price: 24500, qty: 450, nord: 11 },
          { num: 1, price: 0, qty: 500, nord: 3 }, // invalid anomaly filtered
        ],
      });
      expect(diffSnap.isFullSnapshot).toBe(false);
      expect(sync.getLevelQty('BID', quantizePriceToTickIdx(24500, 0.05)!)).toBe(450);
      expect(sync.getLevelOrderCount('BID', quantizePriceToTickIdx(24500, 0.05)!)).toBe(11);
      expect(sync.getMetrics().anomaliesFilteredCount).toBe(2);
    });

    it('enforces FYERS TBT Standard 1-symbol plan cap, sends type 1/2 protocol messages, and falls back gracefully on entitlement errors', () => {
      const receivedBooks: Array<{ symbol: string; cap?: string; bids: number; nord?: number }> = [];
      const fallbacks: Array<{ inst: string; reason: string }> = [];

      const adapter = new FyersTbtDepthAdapter({
        enabled: true,
        plan: 'STANDARD',
        getAuthToken: () => 'APPID:valid-token',
        webSocketCtor: MockWebSocket as unknown as WebSocketCtorLike,
        callbacks: {
          onOrderBookUpdate: (snap) => {
            receivedBooks.push({
              symbol: snap.symbol,
              cap: snap.depthCapability,
              bids: snap.bids.length,
              nord: snap.bids[0]?.orderCount,
            });
          },
          onFallbackToShallow: (inst, _fyersSym, reason) => {
            fallbacks.push({ inst, reason });
          },
        },
      });

      // Request 2 symbols on STANDARD (max 1) -> first accepted, second cleanly falls back to 5-level dp
      const syncRes = adapter.syncLeases([
        { instrumentId: 'FYERS:STOCK:RELIANCE', symbol: 'RELIANCE', fyersSymbol: 'NSE:RELIANCE-EQ', tickSize: 0.05 },
        { instrumentId: 'FYERS:STOCK:TCS', symbol: 'TCS', fyersSymbol: 'NSE:TCS-EQ', tickSize: 0.05 },
      ]);
      expect(syncRes.accepted).toHaveLength(1);
      expect(syncRes.accepted[0].symbol).toBe('RELIANCE');
      expect(syncRes.fellBackToShallow).toHaveLength(1);
      expect(syncRes.fellBackToShallow[0].symbol).toBe('TCS');
      expect(fallbacks).toHaveLength(1);
      expect(fallbacks[0].reason).toContain('STANDARD plan allows max 1');

      expect(MockWebSocket.instances).toHaveLength(1);
      const ws = MockWebSocket.instances[0];
      expect(ws.url.startsWith(FYERS_TBT_DEFAULT_WS_URL)).toBe(true);

      // Open socket -> verifies FYERS TBT type:1 subscribe + type:2 resumeChannels frames
      ws.emitOpen();
      expect(ws.sent).toHaveLength(2);
      const subMsg = JSON.parse(ws.sent[0]);
      const resumeMsg = JSON.parse(ws.sent[1]);
      expect(subMsg).toEqual({
        type: 1,
        data: { subs: 1, symbols: ['NSE:RELIANCE-EQ'], mode: 'depth', channel: '1' },
      });
      expect(resumeMsg).toEqual({
        type: 2,
        data: { resumeChannels: ['1'], pauseChannels: [] },
      });

      // Deliver 50-level TBT snapshot with price=0 anomaly + nord
      ws.emitMessage(
        JSON.stringify({
          symbol: 'NSE:RELIANCE-EQ',
          snapshot: true,
          timestampMs: 1_700_000_005_000,
          bids: [
            { num: 0, price: 2950.5, qty: 1200, nord: 17 },
            { num: 1, price: 0, qty: 500, nord: 2 },
          ],
          asks: [{ num: 0, price: 2950.55, qty: 900, nord: 8 }],
        }),
      );
      expect(receivedBooks).toHaveLength(1);
      expect(receivedBooks[0]).toEqual({ symbol: 'RELIANCE', cap: 'TBT_50', bids: 1, nord: 17 });
      expect(adapter.hasActiveSyncedBook('FYERS:STOCK:RELIANCE')).toBe(true);
      expect(adapter.getTelemetry().anomaliesFilteredCount).toBe(1);

      // Simulate FYERS TBT entitlement/auth rejection -> graceful fallback without throwing
      ws.emitMessage(JSON.stringify({ s: 'error', code: 403, message: 'TBT entitlement not active' }));
      expect(adapter.getTelemetry().state).toBe('FALLBACK_SHALLOW');
      expect(adapter.hasActiveSyncedBook('FYERS:STOCK:RELIANCE')).toBe(false);
      expect(fallbacks.some((f) => f.reason.includes('entitlement'))).toBe(true);

      adapter.stop();
    });

    it('prevents out-of-window scrolled levels on FYERS SHALLOW_5 from being misclassified as pulled/spoofed', () => {
      const sync = new LocalL2BookSynchronizer({
        symbol: 'RELIANCE',
        instrumentId: 'FYERS:STOCK:RELIANCE',
        exchange: 'NSE',
        provider: 'FYERS',
        tickSize: 0.05,
        depthCapability: 'SHALLOW_5',
      });

      // T1: Top 5 bids = 2950.00 down to 2949.80 (windowMinBidIdx = 58996)
      const t1 = sync.applyFyersShallowSnapshot({
        timestampMs: 1_700_000_010_000,
        bids: [
          { price: 2950.0, volume: 500, ord: 5 },
          { price: 2949.95, volume: 400, ord: 4 },
          { price: 2949.9, volume: 600, ord: 6 },
          { price: 2949.85, volume: 300, ord: 3 },
          { price: 2949.8, volume: 900, ord: 9 },
        ],
        asks: [
          { price: 2950.05, volume: 400, ord: 4 },
          { price: 2950.1, volume: 450, ord: 5 },
          { price: 2950.15, volume: 500, ord: 5 },
          { price: 2950.2, volume: 550, ord: 6 },
          { price: 2950.25, volume: 800, ord: 7 },
        ],
      });
      expect(t1.depthCapability).toBe('SHALLOW_5');
      expect(t1.windowMinBidIdx).toBe(quantizePriceToTickIdx(2949.8, 0.05));
      expect(t1.windowMaxAskIdx).toBe(quantizePriceToTickIdx(2950.25, 0.05));

      // T2: Price rallies +0.50 -> Top 5 bids now 2950.50..2950.30 (windowMinBidIdx = 59006)
      const t2 = sync.applyFyersShallowSnapshot({
        timestampMs: 1_700_000_010_500,
        bids: [
          { price: 2950.5, volume: 500 },
          { price: 2950.45, volume: 400 },
          // Note: 2950.40 is genuinely missing inside the top-5 window!
          { price: 2950.35, volume: 300 },
          { price: 2950.3, volume: 700 },
        ],
        asks: [
          { price: 2950.55, volume: 300 },
          { price: 2950.6, volume: 350 },
        ],
      });

      const oldDeepBidIdx = quantizePriceToTickIdx(2949.8, 0.05)!;
      const inWindowMissingBidIdx = quantizePriceToTickIdx(2950.4, 0.05)!;
      const farAboveAskIdx = quantizePriceToTickIdx(2951.0, 0.05)!;
      const inWindowAskIdx = quantizePriceToTickIdx(2950.55, 0.05)!;

      // Old deep bid scrolled past 5-level horizon -> OUT of window (do NOT flag as spoofed/pulled!)
      expect(isPriceIdxWithinReportedWindow(oldDeepBidIdx, 'BID', t2)).toBe(false);
      // Level inside active reported window -> IN window (genuine pull/fill)
      expect(isPriceIdxWithinReportedWindow(inWindowMissingBidIdx, 'BID', t2)).toBe(true);
      // Far ask above 5-level horizon -> OUT of window
      expect(isPriceIdxWithinReportedWindow(farAboveAskIdx, 'ASK', t2)).toBe(false);
      expect(isPriceIdxWithinReportedWindow(inWindowAskIdx, 'ASK', t2)).toBe(true);
    });

    it('wires FYERS Data Socket 5-level dp frames into SHALLOW_5 OrderBookSnapshotDTO without breaking ticks', () => {
      const ticks: number[] = [];
      const books: Array<{ cap?: string; bestBid: number | null; bestAsk: number | null; nord?: number }> = [];
      const engine = new FyersWsStreamEngine({
        getAuthToken: () => 'APPID:header.eyJleHAiOjQxMDI0NDQ4MDB9.sig',
        webSocketCtor: MockWebSocket as unknown as WebSocketCtorLike,
        callbacks: {
          onTradeTick: (tick) => ticks.push(tick.price),
          onOrderBookUpdate: (snap) =>
            books.push({
              cap: snap.depthCapability,
              bestBid: snap.bestBid,
              bestAsk: snap.bestAsk,
              nord: snap.bids[0]?.orderCount,
            }),
        },
      });

      engine.syncLeases([
        {
          instrumentId: 'FYERS:STOCK:SBIN',
          symbol: 'SBIN',
          fyersSymbol: 'NSE:SBIN-EQ',
          tickSize: 0.05,
        },
      ]);
      const ws = MockWebSocket.instances[0];
      ws.emitOpen();
      ws.emitMessage(
        JSON.stringify({
          symbol: 'NSE:SBIN-EQ',
          ltp: 820.25,
          ltq: 50,
          dp: {
            bids: [
              { price: 820.2, volume: 1500, ord: 12 },
              { price: 0, volume: 999, ord: 1 },
            ],
            asks: [{ price: 820.25, volume: 1100, ord: 8 }],
          },
        }),
      );

      expect(ticks).toEqual([820.25]);
      expect(books).toEqual([{ cap: 'SHALLOW_5', bestBid: 820.2, bestAsk: 820.25, nord: 12 }]);
      engine.stop();
    });
  });

  // =========================================================================
  // 4. BOUNDED RING BUFFER MEMORY CAP & INGESTION THROUGHPUT BENCHMARK
  // =========================================================================
  describe('4. L2ColumnRingBuffer Bounded Memory Cap & Throughput', () => {
    it('caps 5,000 sequential L2 updates at maxSlices=4,000 with typed arrays well within frame budget', () => {
      const ring = new L2ColumnRingBuffer({
        maxSlices: 4_000,
        sampleIntervalMs: 250,
        maxLevelsPerSide: 50,
      });

      const baseTs = 1_700_000_000_000;
      const bids = Array.from({ length: 25 }, (_, i) => ({
        priceIdx: 100_000 - i,
        price: 1000 - i * 0.01,
        qty: 10 + i,
      }));
      const asks = Array.from({ length: 25 }, (_, i) => ({
        priceIdx: 100_001 + i,
        price: 1000.01 + i * 0.01,
        qty: 12 + i,
      }));

      // Verify sub-interval throttling (<250ms skipped cleanly)
      const first = ring.sampleFromSnapshot({
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        exchange: 'BINANCE',
        provider: 'BINANCE_SPOT',
        timestampMs: baseTs,
        sequenceId: 1,
        tickSize: 0.01,
        depthCapability: 'FULL_1000',
        bids,
        asks,
        windowMinBidIdx: 99_976,
        windowMaxAskIdx: 100_025,
        bestBidIdx: 100_000,
        bestAskIdx: 100_001,
        isFullSnapshot: true,
      });
      expect(first).not.toBeNull();
      const throttled = ring.sampleFromSnapshot({
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        exchange: 'BINANCE',
        provider: 'BINANCE_SPOT',
        timestampMs: baseTs + 100, // < 250ms
        sequenceId: 2,
        tickSize: 0.01,
        depthCapability: 'FULL_1000',
        bids,
        asks,
        windowMinBidIdx: 99_976,
        windowMaxAskIdx: 100_025,
        bestBidIdx: 100_000,
        bestAskIdx: 100_001,
        isFullSnapshot: false,
      });
      expect(throttled).toBeNull();
      expect(ring.length).toBe(1);

      ring.clear();

      // Benchmark 5,000 sequential quantized 250ms slices (50 levels each = 250,000 levels total)
      const tStart = performance.now();
      for (let i = 0; i < 5_000; i += 1) {
        ring.sampleFromSnapshot({
          symbol: 'BTCUSDT',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          exchange: 'BINANCE',
          provider: 'BINANCE_SPOT',
          timestampMs: baseTs + i * 250,
          sequenceId: i + 1,
          tickSize: 0.01,
          depthCapability: 'FULL_1000',
          bids,
          asks,
          windowMinBidIdx: 99_976,
          windowMaxAskIdx: 100_025,
          bestBidIdx: 100_000,
          bestAskIdx: 100_001,
          isFullSnapshot: i === 0,
        });
      }
      const elapsedMs = performance.now() - tStart;

      const stats = ring.getStats();
      expect(ring.length).toBe(4_000);
      expect(stats.totalIngested).toBe(5_000);
      expect(stats.totalEvicted).toBe(1_000);
      // Oldest retained slice is index 1000; newest is index 4999
      expect(ring.getAt(0)?.timestampMs).toBe(baseTs + 1_000 * 250);
      expect(ring.getLatest()?.timestampMs).toBe(baseTs + 4_999 * 250);
      // Verify compact typed arrays inside slice
      const latest = ring.getLatest()!;
      expect(latest.priceIdx).toBeInstanceOf(Int32Array);
      expect(latest.qty).toBeInstanceOf(Float32Array);
      expect(latest.side).toBeInstanceOf(Uint8Array);
      expect(latest.side[0]).toBe(L2_SIDE_BID);
      expect(latest.side[25]).toBe(L2_SIDE_ASK);
      // Bounded RAM: 4,000 slices * ~550 bytes ≈ ~2.2 MB (< 8 MB generous ceiling)
      expect(stats.estimatedMemoryBytes).toBeLessThan(8 * 1024 * 1024);
      // Fast ingestion: 5,000 slices comfortably < 1500ms (<< 0.3ms per slice)
      expect(elapsedMs).toBeLessThan(1_500);
      console.info(
        `[Phase A L2 Benchmark] 5,000 slices (50 levels/slice) ingested in ${elapsedMs.toFixed(1)}ms ` +
          `(${Math.round(5_000 / Math.max(0.001, elapsedMs / 1000))} slices/s, ` +
          `ring RAM ≈ ${(stats.estimatedMemoryBytes / (1024 * 1024)).toFixed(2)} MB)`,
      );

      // Binary search replay cursor lookup — zero future leakage
      const cursorMs = baseTs + 2_500 * 250 + 120;
      const atCursor = ring.getLatestSliceAtOrBefore(cursorMs);
      expect(atCursor?.timestampMs).toBe(baseTs + 2_500 * 250);
      expect(ring.getLatestSliceAtOrBefore(baseTs + 500 * 250)).toBeNull(); // Before retained oldest slice
      const rangeSlices = ring.getSlicesInRange(baseTs + 2_498 * 250, baseTs + 4_999 * 250, cursorMs);
      expect(rangeSlices.every((s) => s.timestampMs <= cursorMs)).toBe(true);
      expect(rangeSlices).toHaveLength(3); // 2498, 2499, 2500
    });
  });

  // =========================================================================
  // 5. DUCKDB / LOCAL STORAGE BAR REPLAY STRICT CUTOFF
  // =========================================================================
  describe('5. DuckDB Local Replay Capture & Strict Future-Leak Cutoff', () => {
    it('persists NormalizedL2Snapshot metadata in DuckDB and enforces strict timestampMs <= replayCursorMs', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insiderview-l2-phase-a-'));
      const storage = new StorageEngine({ baseDir: tmpDir });
      await storage.start();
      try {
        const baseTs = Date.now() - 10 * 60_000;
        const sync = new LocalL2BookSynchronizer({
          symbol: 'NIFTY',
          instrumentId: 'FYERS:FUT:NIFTY',
          exchange: 'NSE',
          provider: 'FYERS_TBT',
          tickSize: 0.05,
          depthCapability: 'TBT_50',
        });

        const s1 = sync.applyFyersTbtPacket({
          snapshot: true,
          timestampMs: baseTs,
          sequenceId: 10,
          bids: [
            { num: 0, price: 24500.0, qty: 300, nord: 5 },
            { num: 1, price: 24499.95, qty: 450, nord: 7 },
          ],
          asks: [{ num: 0, price: 24500.05, qty: 250, nord: 4 }],
        });
        const s2 = sync.applyFyersTbtPacket({
          snapshot: false,
          timestampMs: baseTs + 5_000,
          sequenceId: 11,
          bids: [{ num: 0, price: 24500.0, qty: 900, nord: 19 }],
          asks: [{ num: 0, price: 24500.05, qty: 200, nord: 3 }],
        });
        const s3Future = sync.applyFyersTbtPacket({
          snapshot: false,
          timestampMs: baseTs + 15_000,
          sequenceId: 12,
          bids: [{ num: 0, price: 24500.0, qty: 5000, nord: 88 }],
          asks: [{ num: 0, price: 24500.05, qty: 100, nord: 2 }],
        });

        storage.ingestDepthSnapshot(serializeNormalizedL2ToPersistedRecord(s1, 'FUTURES'));
        storage.ingestDepthSnapshot(serializeNormalizedL2ToPersistedRecord(s2, 'FUTURES'));
        storage.ingestDepthSnapshot(serializeNormalizedL2ToPersistedRecord(s3Future, 'FUTURES'));
        await storage.flushWriteBuffer();

        // Query strictly at replayCursorMs = baseTs + 5_000 -> s3Future MUST NEVER leak!
        const replayCursorMs = baseTs + 5_000;
        const rows = await storage.getDepthSnapshots({
          instrumentId: 'FYERS:FUT:NIFTY',
          replayCursorMs,
          endTimeMs: baseTs + 60_000, // Even if caller passed wider endTimeMs, replayCursorMs clamps it!
          limit: 100,
        });

        expect(rows).toHaveLength(2);
        expect(rows.every((r) => r.timestampMs <= replayCursorMs)).toBe(true);
        const latestAtCursor = rows[rows.length - 1];
        expect(latestAtCursor.timestampMs).toBe(baseTs + 5_000);
        expect(latestAtCursor.depthCapability).toBe('TBT_50');
        expect(latestAtCursor.windowMinBidIdx).toBe(quantizePriceToTickIdx(24499.95, 0.05));
        expect(latestAtCursor.windowMaxAskIdx).toBe(quantizePriceToTickIdx(24500.05, 0.05));
        expect(latestAtCursor.bids[0]).toEqual({ price: 24500, quantity: 900, orderCount: 19 });

        // Round-trip back to NormalizedL2Snapshot for Phase B Replay Heatmap
        const restored = deserializePersistedRecordToNormalizedL2(latestAtCursor);
        expect(restored.depthCapability).toBe('TBT_50');
        expect(restored.bestBidIdx).toBe(quantizePriceToTickIdx(24500, 0.05));
        expect(restored.windowMinBidIdx).toBe(quantizePriceToTickIdx(24499.95, 0.05));

        // Pure helper double-guard
        expect(filterPersistedL2HistoryByReplayCutoff([s1, s2, s3Future], replayCursorMs)).toHaveLength(2);
      } finally {
        await storage.stop();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
