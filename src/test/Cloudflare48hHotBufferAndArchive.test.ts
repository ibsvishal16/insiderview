import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import {
  getHotOhlcBufferStats,
  getOrRefreshHotOhlcBuffer,
  OHLC_HOT_RETENTION_MS,
  pruneExpiredOhlcBuffer,
} from '../../cloudflare/worker/src/ohlcBuffer';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  WorkerEnv,
} from '../../cloudflare/worker/src/types';
import { archiveCloudHotBufferToLocalDb } from '../../electron/feeds/cloudflare-hot-buffer-sync';
import type { StoredCandle } from '../../electron/storage/types';

function createInMemoryD1WithMigrations(): { db: D1DatabaseLike; writeCount: () => number; readCount: () => number } {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['0001_init.sql', '0002_ohlc_hot_buffer.sql']) {
    const sql = fs.readFileSync(
      path.resolve(process.cwd(), 'cloudflare/worker/migrations', file),
      'utf8',
    );
    sqlite.exec(sql);
  }

  let writes = 0;
  let reads = 0;

  const wrapStmt = (sql: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return wrapStmt(sql, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      reads += 1;
      const row = sqlite.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName) return (row[colName] as T) ?? null;
      return row as T;
    },
    async all<T = Record<string, unknown>>() {
      reads += 1;
      const rows = sqlite.prepare(sql).all(...(bound as never[])) as T[];
      return { results: rows, success: true };
    },
    async run() {
      writes += 1;
      sqlite.prepare(sql).run(...(bound as never[]));
      return { success: true };
    },
  });

  const db: D1DatabaseLike = {
    prepare(sql: string) {
      return wrapStmt(sql);
    },
    async batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]> {
      const out: T[] = [];
      for (const s of statements) {
        out.push((await s.run()) as T);
      }
      return out;
    },
  };

  return { db, writeCount: () => writes, readCount: () => reads };
}

describe('Cloudflare 48h Rolling Hot OHLC Buffer -> Desktop Permanent Archive + Auto-Purge', () => {
  it('packs 48h candles into 1 D1 row, throttles writes, archives permanently to Desktop DB, and auto-purges expired cloud data after 48h', async () => {
    const { db, writeCount } = createInMemoryD1WithMigrations();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-super-secret-key-for-cloudflare-worker-256bit',
      ALLOWED_ORIGINS: '*',
    };

    const nowMs = Date.now();
    const fiveDaysAgoMs = nowMs - 5 * 24 * 3_600_000;
    const thirtyHoursAgoMs = nowMs - 30 * 3_600_000;
    const twoHoursAgoMs = nowMs - 2 * 3_600_000;

    let upstreamCalls = 0;
    const mockUpstream = async (url: string): Promise<Response> => {
      upstreamCalls += 1;
      if (url.includes('binance.vision') || url.includes('api.binance.com')) {
        // Returns 1 bar older than 48h (must be dropped from D1!) + 2 bars inside 48h
        return new Response(
          JSON.stringify([
            [fiveDaysAgoMs, '45000', '45500', '44800', '45200', '100', fiveDaysAgoMs + 900_000],
            [thirtyHoursAgoMs, '47000', '47600', '46900', '47500', '85', thirtyHoursAgoMs + 900_000],
            [twoHoursAgoMs, '48000', '48400', '47900', '48300', '64', twoHoursAgoMs + 900_000],
          ]),
          { status: 200 },
        );
      }
      return new Response('[]', { status: 404 });
    };

    const workerFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const req = new Request(input, { method: init?.method, headers: init?.headers, body: init?.body });
      return handleWorkerRequest(req, env, mockUpstream);
    };

    // 1. First request refreshes 48h hot buffer in D1 (strictly discards 5-day-old bar!)
    const r1 = await workerFetch(
      'https://sync.test/api/market/candles?provider=BINANCE_SPOT&symbol=BTCUSDT&timeframe=15m&window=48h&limit=200',
    );
    expect(r1.status).toBe(200);
    const j1 = (await r1.json()) as {
      ok: boolean;
      window: string;
      cacheStatus: string;
      candles: Array<{ openTimeMs: number; close: number }>;
    };
    expect(j1.ok).toBe(true);
    expect(j1.window).toBe('48h');
    expect(j1.cacheStatus).toBe('D1_HOT_REFRESHED');
    expect(j1.candles).toHaveLength(2); // 5-day-old bar stripped!
    expect(j1.candles[0].openTimeMs).toBe(thirtyHoursAgoMs);
    expect(upstreamCalls).toBe(1);

    const writesAfterFirst = writeCount();

    // 2. Second request inside minRefreshIntervalMs -> D1_HOT_HIT (0 upstream calls, 0 D1 writes!)
    const r2 = await workerFetch(
      'https://sync.test/api/market/candles?provider=BINANCE_SPOT&symbol=BTCUSDT&timeframe=15m&window=48h&limit=200',
    );
    const j2 = (await r2.json()) as { cacheStatus: string; candles: unknown[] };
    expect(j2.cacheStatus).toBe('D1_HOT_HIT');
    expect(j2.candles).toHaveLength(2);
    expect(upstreamCalls).toBe(1);
    expect(writeCount()).toBe(writesAfterFirst);

    // 3. Verify D1 buffer stats: only 1 compact row stored (< 250 bytes!)
    const statsRes = await workerFetch('https://sync.test/api/market/buffer-stats');
    const stats = (await statsRes.json()) as { activeRows: number; totalBarsBuffered: number; approxBytes: number };
    expect(stats.activeRows).toBe(1);
    expect(stats.totalBarsBuffered).toBe(2);
    expect(stats.approxBytes).toBeLessThan(250);

    // 4. Desktop archives the 48h Cloudflare buffer permanently into its local DB sink
    const permanentDesktopDb = new Map<number, StoredCandle>();
    const archiveSummary = await archiveCloudHotBufferToLocalDb({
      workerUrl: 'https://sync.test',
      targets: [
        {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          provider: 'BINANCE_SPOT',
          symbol: 'BTCUSDT',
          productType: 'SPOT',
          timeframe: '15m',
        },
      ],
      sink: {
        async upsertCandlesBatch(rows) {
          for (const row of rows) {
            permanentDesktopDb.set(row.openTimeMs, row);
          }
          return rows.length;
        },
        async getLatestCandleOpenTimeMs() {
          if (permanentDesktopDb.size === 0) return null;
          return Math.max(...permanentDesktopDb.keys());
        },
      },
      fetchFn: workerFetch,
    });
    expect(archiveSummary.ok).toBe(true);
    expect(archiveSummary.totalArchived).toBe(2);
    expect(permanentDesktopDb.size).toBe(2);

    // 5. Simulate 20 hours later (30h-old bar is now 50h old -> > 48h; 2h-old bar is 22h old -> still kept!)
    const midPrune = await pruneExpiredOhlcBuffer(db, nowMs + 20 * 3_600_000, OHLC_HOT_RETENTION_MS);
    expect(midPrune.trimmedRows).toBe(1);
    expect(midPrune.remainingRows).toBe(1);
    const midStats = await getHotOhlcBufferStats(db);
    expect(midStats.totalBarsBuffered).toBe(1); // Only 1 bar still within 48h!

    // 6. Simulate 49 hours later -> ALL 48h cloud buffer rows auto-purged from Cloudflare D1!
    const fullPrune = await pruneExpiredOhlcBuffer(db, nowMs + 49 * 3_600_000, OHLC_HOT_RETENTION_MS);
    expect(fullPrune.deletedExpiredRows).toBe(1);
    expect(fullPrune.remainingRows).toBe(0);
    const afterStats = await getHotOhlcBufferStats(db);
    expect(afterStats.activeRows).toBe(0);
    expect(afterStats.totalBarsBuffered).toBe(0);

    // 7. Desktop permanent archive STILL has all historical bars intact after Cloudflare removal!
    expect(permanentDesktopDb.size).toBe(2);
    expect(permanentDesktopDb.get(thirtyHoursAgoMs)?.close).toBe(47500);
    expect(permanentDesktopDb.get(twoHoursAgoMs)?.close).toBe(48300);
  });

  it('enforces hard LRU max-rows cap so D1 can never exceed Free Tier storage', async () => {
    const { db } = createInMemoryD1WithMigrations();
    const nowMs = Date.now();
    const mockFetch = async () =>
      new Response(
        JSON.stringify([[nowMs - 3_600_000, '100', '105', '98', '103', '10', nowMs]]),
        { status: 200 },
      );

    for (const sym of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT']) {
      await getOrRefreshHotOhlcBuffer(
        db,
        { provider: 'BINANCE_SPOT', symbol: sym, timeframe: '15m', limit: 50, nowMs: nowMs + sym.charCodeAt(0) },
        mockFetch,
      );
    }

    const report = await pruneExpiredOhlcBuffer(db, nowMs + 1000, OHLC_HOT_RETENTION_MS, 2);
    expect(report.evictedOverflowRows).toBe(2);
    expect(report.remainingRows).toBe(2);
  });
});
