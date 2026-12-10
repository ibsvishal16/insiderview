import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RollingTickRateMeter, type WsLike } from '../../electron/feeds/binance-ws-stream';
import { CoinDcxWsStreamEngine, FyersWsStreamEngine } from '../../electron/feeds/multi-broker-ws-stream';
import {
  LiveEventBatcher,
  packOrderBookLevels,
  unpackOrderBookLevels,
  type RendererStreamEvent,
} from '../../electron/feeds/live-event-batcher';
import { LiveFootprintAssembler } from '../../electron/orderflow/live-footprint-assembler';
import { StorageEngine } from '../../electron/storage/storage-engine';
import type { OrderBookSnapshotDTO } from '../../electron/feeds/types';
import { scanFootprintImbalancesKernel } from '../workers/orderflow-kernels';
import { OrderflowWorkerClient } from '../workers/orderflowWorkerClient';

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
      // ignore Windows cleanup race
    }
  }
});

class MockSocket implements WsLike {
  public readyState = 1;
  public binaryType?: string;
  public onopen: ((ev: unknown) => void) | null = null;
  public onmessage: ((ev: { data: unknown }) => void) | null = null;
  public onerror: ((ev: unknown) => void) | null = null;
  public onclose: ((ev: unknown) => void) | null = null;
  public sent: string[] = [];
  public closed = false;
  constructor(public readonly url: string) {}
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
  }
}

describe('ATAS 3-Pillar Institutional Upgrades (Connectivity, Storage, Performance)', () => {
  it('Pillar 1: tracks rolling tick throughput, CoinDCX RTT latency, and safe topic-mapped FYERS binary frames', () => {
    const meter = new RollingTickRateMeter();
    const baseMs = 1_760_000_000_000;
    for (let i = 0; i < 15; i += 1) {
      meter.record(baseMs + i * 200);
    }
    expect(meter.getRatePerSec(baseMs + 2800)).toBeGreaterThanOrEqual(4.5);

    // CoinDCX WS: Socket.IO ping/pong + defensive timestamp parsing (no NaN / 1970)
    const sockets: MockSocket[] = [];
    const coinDcxTicks: Array<{ timestampMs: number; price: number }> = [];
    const coinDcx = new CoinDcxWsStreamEngine({
      webSocketCtor: class extends MockSocket {
        constructor(url: string) {
          super(url);
          sockets.push(this);
        }
      },
      callbacks: {
        onCandleUpdate: () => {},
        onTradeUpdate: (t) => coinDcxTicks.push({ timestampMs: t.timestampMs, price: t.price }),
        onOrderBookUpdate: () => {},
      },
    });
    coinDcx.syncLeases([
      {
        instrumentId: 'COINDCX_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        productType: 'SPOT',
        providerPair: 'B-BTC_USDT',
        timeframe: '1m',
        includeTrades: true,
        includeOrderBook: false,
      },
    ]);
    const sock = sockets[0];
    sock.onopen?.({});
    // Trade with invalid empty timestamp must fall back to nowMs (never 0 or NaN)
    sock.onmessage?.({
      data: `42${JSON.stringify(['new-trade', { s: 'B-BTC_USDT', p: '90500', q: '0.25', T: '', m: false }])}`,
    });
    expect(coinDcxTicks).toHaveLength(1);
    expect(coinDcxTicks[0].timestampMs).toBeGreaterThan(1_700_000_000_000);
    expect(coinDcx.getTelemetry().ticksPerSec).toBeGreaterThan(0);
    coinDcx.stop();

    // FYERS WS: binaryType='arraybuffer' + strict topicId mapping (never misroutes across symbols)
    const fyersSockets: MockSocket[] = [];
    const fyersTicks: Array<{ instrumentId: string; price: number }> = [];
    const fyers = new FyersWsStreamEngine({
      getAuthToken: () => 'APP-100:TOKEN',
      webSocketCtor: class extends MockSocket {
        constructor(url: string) {
          super(url);
          fyersSockets.push(this);
        }
      },
      callbacks: {
        onTradeTick: (t) => fyersTicks.push({ instrumentId: t.instrumentId, price: t.price }),
      },
    });
    fyers.syncLeases([
      { instrumentId: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY 50', fyersSymbol: 'NSE:NIFTY50-INDEX' },
      { instrumentId: 'FYERS:STOCK:RELIANCE', symbol: 'RELIANCE', fyersSymbol: 'NSE:RELIANCE-EQ' },
    ]);
    const fSock = fyersSockets[0];
    expect(fSock.binaryType).toBe('arraybuffer');
    fSock.onopen?.({});

    // Build valid HSM snapshot binary frame (respType=6, scripCount=1, dataType='S'=83, topicId=7, 5 fields)
    const buf = new ArrayBuffer(29);
    const dv = new DataView(buf);
    dv.setUint16(0, 29, false);
    dv.setUint8(2, 6);
    dv.setUint16(3, 1, false);
    dv.setUint8(5, 83); // 'S'
    dv.setUint16(6, 7, false); // topicId = 7
    dv.setUint8(8, 5); // 5 int32 fields
    dv.setInt32(9, 135250, false); // 1352.50 INR
    dv.setInt32(13, 100, false); // ltq = 100
    dv.setInt32(17, 0, false);
    dv.setInt32(21, 135240, false); // bid
    dv.setInt32(25, 135260, false); // ask

    // Before topicId=7 is explicitly mapped, binary frame MUST be dropped (zero misrouting!)
    fSock.onmessage?.({ data: buf });
    expect(fyersTicks).toHaveLength(0);

    // Once topicId=7 is mapped to RELIANCE, binary frame routes strictly to RELIANCE
    fSock.onmessage?.({ data: JSON.stringify({ topic_id: 7, symbol: 'NSE:RELIANCE-EQ' }) });
    fSock.onmessage?.({ data: buf });
    expect(fyersTicks).toHaveLength(1);
    expect(fyersTicks[0]).toEqual({ instrumentId: 'FYERS:STOCK:RELIANCE', price: 1352.5 });
    fyers.stop();
  });

  it('Pillar 2: persists pre-indexed DuckDB footprint clusters via Appender, protects real clusters from estimated overwrite, and guards partial rollovers', async () => {
    const dir = makeTempDir('iv-atas-fp-store-');
    const storage = new StorageEngine({ baseDir: dir, flushIntervalMs: 50, enableTickJournal: false, enableBootBackup: false });
    await storage.start();

    try {
      const tOpen = 1_760_000_000_000;
      const written = await storage.upsertFootprintClusters([
        {
          instrumentId: 'binance_spot:btcusdt', // lowercase input must normalize
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timeframe: '1h',
          candleOpenMs: tOpen,
          tickSize: 10,
          totalBidVolume: 40,
          totalAskVolume: 85,
          totalUnclassifiedVolume: 0,
          candleDelta: 45,
          totalVolume: 125,
          tradeCount: 310,
          provenance: 'LIVE_WS_TRADES',
          aggressorClassification: 'EXCHANGE_MAKER_FLAG',
          isEstimated: false,
          updatedAtMs: tOpen + 3_599_000,
          levelsPacked: [
            [90020, 10, 50, 0, 120],
            [90010, 30, 35, 0, 190],
          ],
        },
      ]);
      expect(written).toBe(1);

      // Attempting to overwrite a real-tick cluster with an estimated cluster MUST preserve the real-tick cluster
      await storage.upsertFootprintClusters([
        {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timeframe: '1h',
          candleOpenMs: tOpen,
          tickSize: 10,
          totalBidVolume: 1,
          totalAskVolume: 1,
          totalUnclassifiedVolume: 0,
          candleDelta: 0,
          totalVolume: 2,
          tradeCount: 2,
          provenance: 'ESTIMATED_OHLCV',
          aggressorClassification: 'OHLCV_PROXY',
          isEstimated: true,
          updatedAtMs: tOpen + 3_600_000,
          levelsPacked: [[90010, 1, 1, 0, 2]],
        },
      ]);

      const queried = await storage.getFootprintClusters({
        instrumentId: 'binance_spot:btcusdt',
        timeframe: '1h',
      });
      expect(queried).toHaveLength(1);
      expect(queried[0].isEstimated).toBe(false);
      expect(queried[0].totalVolume).toBe(125);
      expect(queried[0].levelsPacked).toHaveLength(2);

      const tel = await storage.getTelemetry();
      expect(tel.duckdb.footprintClusterRows).toBe(1);

      // LiveFootprintAssembler rollover guard:
      // 1. Mid-bar partial capture (started 50s into a 1m bar) MUST NOT persist via onBarCompleted,
      //    yet STILL flushes final bar state to drainDirtyPayloads!
      const persistedCompleted: number[] = [];
      const assembler = new LiveFootprintAssembler({
        onBarCompleted: (c) => persistedCompleted.push(c.candleOpenMs),
      });
      const bar1Open = Math.floor(Date.now() / 60_000) * 60_000;
      const spec = [{ timeframe: '1m', tickSize: 1 }];
      assembler.ingestTickFast(
        {
          tradeId: 't1',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: bar1Open + 50_000, // late mid-bar tail!
          price: 90000,
          qty: 1,
          quoteValue: 90000,
          side: 'BUY',
        },
        spec,
      );
      assembler.ingestTickFast(
        {
          tradeId: 't2',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: bar1Open + 60_500, // bar 2 open!
          price: 90002,
          qty: 2,
          quoteValue: 180004,
          side: 'BUY',
        },
        spec,
      );
      expect(persistedCompleted).toHaveLength(0);
      const drained = assembler.drainDirtyPayloads();
      // Both closed bar1 AND new bar2 must be flushed (never drop final ticks of closed bar)
      expect(drained).toHaveLength(2);
      expect(drained[0].candle.candleOpenMs).toBe(bar1Open);
      expect(drained[0].candle.isComplete).toBe(true);
      expect(drained[1].candle.candleOpenMs).toBe(bar1Open + 60_000);

      // Bar 2 started near open (+500ms); after >=2 trades and rollover to bar 3, it MUST persist!
      assembler.ingestTickFast(
        {
          tradeId: 't3',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: bar1Open + 70_000,
          price: 90003,
          qty: 1,
          quoteValue: 90003,
          side: 'SELL',
        },
        spec,
      );
      assembler.ingestTickFast(
        {
          tradeId: 't4',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: bar1Open + 120_500, // bar 3 open -> rolls over bar 2
          price: 90005,
          qty: 1,
          quoteValue: 90005,
          side: 'BUY',
        },
        spec,
      );
      expect(persistedCompleted).toEqual([bar1Open + 60_000]);

      const cleared = await storage.clearFootprintClusters('BINANCE_SPOT:BTCUSDT');
      expect(cleared).toBe(1);
    } finally {
      await storage.stop();
    }
  });

  it('Pillar 3: packs L2 OrderBook into Float64Array in single-frame IPC batch and runs tickSize-aware worker kernels accurately', async () => {
    // 1. Float64Array L2 OrderBook binary pack/unpack exact fidelity
    const rawLevels = [
      { price: 90125.5, quantity: 1.25, total: 1.25 },
      { price: 90124.0, quantity: 3.5, total: 4.75 },
    ];
    const packed = packOrderBookLevels(rawLevels);
    expect(packed).toBeInstanceOf(Float64Array);
    expect(packed.length).toBe(6);
    expect(unpackOrderBookLevels(packed)).toEqual(rawLevels);

    // 2. Single-frame batchSink delivers all frame events in ONE call and avoids phantom timer in beforeFlushHook
    const batches: RendererStreamEvent[][] = [];
    const batcher = new LiveEventBatcher({
      batchSink: (events) => batches.push(events),
      packOrderBookBinary: true,
      flushIntervalMs: 33,
    });
    batcher.setBeforeFlushHook(() => {
      batcher.pushFootprintUpdate({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timeframe: '1m',
        candle: { candleOpenMs: 1_760_000_000_000 },
      });
    });

    const book: OrderBookSnapshotDTO = {
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      tickSize: 0.5,
      status: 'SYNCHRONIZED',
      statusReason: null,
      sequence: 1001,
      exchangeTimestampMs: Date.now(),
      updatedAtMs: Date.now(),
      requestedDepth: 2,
      supportedMaxDepth: 500,
      aggregationStep: 0,
      rawBidCount: 2,
      rawAskCount: 1,
      bestBid: 90125.5,
      bestAsk: 90126.0,
      spread: 0.5,
      spreadPct: 0.00055,
      midpoint: 90125.75,
      totalBidQty: 4.75,
      totalAskQty: 2.0,
      bids: rawLevels,
      asks: [{ price: 90126.0, quantity: 2.0, total: 2.0 }],
      metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
    };
    batcher.pushOrderBookUpdate(book);
    batcher.pushQuoteUpdate({ instrumentId: 'BINANCE_SPOT:BTCUSDT', lastPrice: 90125.75 });
    const emitted = batcher.flushNow();
    expect(emitted).toBe(3); // footprint + quote + orderbook
    expect(batches).toHaveLength(1);
    const obEvt = batches[0].find((e) => e.type === 'live_orderbook_update');
    expect(obEvt?.payload.bidsPacked).toBeInstanceOf(Float64Array);
    expect(unpackOrderBookLevels(obEvt?.payload.bidsPacked as Float64Array)).toEqual(rawLevels);
    expect(batcher.stats().totalBatchesEmitted).toBe(1);
    batcher.stop();

    // 3. Footprint imbalance kernel respects tickSize adjacency & unsorted input
    const scan = scanFootprintImbalancesKernel({
      candles: [
        {
          candleOpenMs: 1_760_000_000_000,
          tickSize: 1,
          // Deliberately unsorted with a multi-tick gap between 103 and 100
          levels: [
            { priceLevel: 100, bidVolume: 10, askVolume: 80, totalVolume: 90 },
            { priceLevel: 105, bidVolume: 5, askVolume: 100, totalVolume: 105 },
            { priceLevel: 104, bidVolume: 10, askVolume: 120, totalVolume: 130 },
            { priceLevel: 103, bidVolume: 10, askVolume: 90, totalVolume: 100 },
          ],
        },
      ],
      imbalanceRatioPct: 300,
      minImbalanceVolume: 20,
      stackedMinCount: 3,
    });
    // 105, 104, 103 are contiguous (gap of 1 each) -> 1 stacked BUY zone of length 3; 100 is separated by a gap!
    expect(scan.stackedZones).toHaveLength(1);
    expect(scan.stackedZones[0]).toMatchObject({ side: 'BUY', startPrice: 103, endPrice: 105, count: 3 });
    expect(scan.pocByCandle[1_760_000_000_000]).toBe(104);

    // 4. Volume profile + Renko kernels via OrderflowWorkerClient (sync fallback in Vitest)
    const workerClient = new OrderflowWorkerClient();
    const vp = await workerClient.computeVolumeProfile({
      candles: [
        { open: 100, high: 105, low: 99, close: 104, volume: 500 },
        { open: 104, high: 106, low: 102, close: 103, volume: 800 },
      ],
      rowCount: 20,
    });
    expect(vp.totalVolume).toBeCloseTo(1300, 3);
    expect(vp.vahPrice).toBeGreaterThanOrEqual(vp.pocPrice);
    expect(vp.valPrice).toBeLessThanOrEqual(vp.pocPrice);

    const renko = await workerClient.buildRenkoBricks({
      candles: [
        { timeSec: 1000, open: 100, high: 101, low: 99, close: 100, volume: 10 },
        { timeSec: 1060, open: 100, high: 104, low: 100, close: 103.5, volume: 30 },
        { timeSec: 1120, open: 103.5, high: 103.5, low: 99, close: 99.5, volume: 40 },
      ],
      brickSize: 1,
    });
    expect(renko.length).toBeGreaterThanOrEqual(4);
    expect(renko[0].direction).toBe(1);
    expect(renko[renko.length - 1].direction).toBe(-1);

    // Dispose cleanly without throwing
    workerClient.dispose();
    expect(workerClient.getStats().workerActive).toBe(false);
  });
});
