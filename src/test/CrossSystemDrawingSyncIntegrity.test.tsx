import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { render, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  WorkerEnv,
} from '../../cloudflare/worker/src/types';
import {
  CloudSyncClient,
  sharedCloudSyncClient,
  type CloudSyncLocalSnapshot,
} from '../services/cloudSyncClient';
import {
  applyMergedCloudSnapshotToDesktopStore,
  buildDesktopSyncSnapshot,
} from '../components/settings/CloudSyncModal';
import { StatusBar } from '../components/layout/StatusBar';
import { sanitizeUserDrawings, useAppStore } from '../store/useAppStore';
import { getDefaultDrawingStyleForTool } from '../chart-engine/drawing-tools';
import type { ChartDrawingObject } from '../chart-engine';

function createInMemoryD1(): D1DatabaseLike {
  const db = new DatabaseSync(':memory:');
  const migrationSql = fs.readFileSync(
    path.resolve(process.cwd(), 'cloudflare/worker/migrations/0001_init.sql'),
    'utf8',
  );
  db.exec(migrationSql);

  const wrapStmt = (sql: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return wrapStmt(sql, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const row = db.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName) return (row[colName] as T) ?? null;
      return row as T;
    },
    async all<T = Record<string, unknown>>() {
      const rows = db.prepare(sql).all(...(bound as never[])) as T[];
      return { results: rows, success: true };
    },
    async run() {
      db.prepare(sql).run(...(bound as never[]));
      return { success: true };
    },
  });

  return {
    prepare(sql: string) {
      return wrapStmt(sql);
    },
    async batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]> {
      const out: T[] = [];
      for (const s of statements) out.push((await s.run()) as T);
      return out;
    },
  };
}

function createWorkerFetchBridge(env: WorkerEnv) {
  return async (input: string, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, {
      method: init?.method,
      headers: init?.headers,
      body: init?.body,
    });
    return handleWorkerRequest(req, env);
  };
}

function makeHLine(id: string, price: number, ts: number, updatedAtMs?: number): ChartDrawingObject {
  return {
    ...getDefaultDrawingStyleForTool('hline'),
    id,
    instrumentId: 'BINANCE_SPOT:BTCUSDT',
    tool: 'hline',
    points: [{ timeSec: 1797000000, price }],
    createdAtMs: ts,
    ...(updatedAtMs !== undefined ? { updatedAtMs } : {}),
  };
}

describe('Cross-System Drawing / Level Sync Integrity (Anti-Auto-Delete Hardening)', () => {
  beforeEach(() => {
    try {
      window.localStorage.clear();
      window.sessionStorage.clear();
    } catch {
      // Ignore node storage warning
    }
    sharedCloudSyncClient.logout({ skipRemoteRevoke: true });
    useAppStore.setState({
      authState: 'AUTHENTICATED',
      currentUser: {
        id: 'user-1',
        email: 'trader@insiderview.app',
        fullName: 'Trader',
        createdAt: new Date().toISOString(),
      } as any,
      drawings: [],
      drawingsHistory: [],
      drawingsFuture: [],
      drawingsHistoryBySymbol: {},
      drawingsFutureBySymbol: {},
      selectedDrawingId: null,
      editingDrawingId: null,
    });
  });

  afterEach(() => {
    sharedCloudSyncClient.logout({ skipRemoteRevoke: true });
  });

  it('never generates fake tombstones when StatusBar is mounted during logout/reset or stale SQLite hydration', async () => {
    const t0 = Date.now() - 20_000;
    const lvl1 = makeHLine('lvl_keep_1', 64200, t0, t0);
    const lvl2 = makeHLine('lvl_keep_2', 65800, t0, t0);

    sharedCloudSyncClient.adoptSession('tok-desktop-b-1234567890123456', {
      id: 'user-1',
      email: 'trader@insiderview.app',
      displayName: 'Trader',
    });
    useAppStore.setState({ drawings: [lvl1, lvl2] });

    const { unmount } = render(<StatusBar />);

    try {
      // 1. Stale SQLite workspace hydration (only has lvl1, missing lvl2) must NOT create tombstone for lvl2
      act(() => {
        useAppStore.getState().setAuthenticatedSession({
          authenticated: true,
          user: {
            id: 'user-1',
            email: 'trader@insiderview.app',
            fullName: 'Trader',
          } as any,
          workspace: {
            chart_drawings: { value: { drawings: [lvl1] } },
          },
        } as any);
      });
      // Same-user re-hydration preserves lvl2 AND records zero tombstones!
      expect(useAppStore.getState().drawings.map((d) => d.id).sort()).toEqual([
        'lvl_keep_1',
        'lvl_keep_2',
      ]);
      expect(Object.keys(sharedCloudSyncClient.getState().tombstones)).toHaveLength(0);

      // 2. applyWorkspaceFromServer replacing drawings with a partial subset must NOT generate fake tombstones
      act(() => {
        useAppStore.getState().applyWorkspaceFromServer({
          chart_drawings: { value: { drawings: [lvl1] } },
        });
      });
      expect(Object.keys(sharedCloudSyncClient.getState().tombstones)).toHaveLength(0);

      // 3. Logout / clearAuthSessionAndResetWorkspace wiping drawings -> [] must NEVER record fake tombstones!
      act(() => {
        useAppStore.setState({ drawings: [lvl1, lvl2] });
        useAppStore.getState().clearAuthSessionAndResetWorkspace();
      });
      expect(useAppStore.getState().drawings).toHaveLength(0);
      expect(Object.keys(sharedCloudSyncClient.getState().tombstones)).toHaveLength(0);
    } finally {
      unmount();
    }
  });

  it('preserves updatedAtMs in sanitizeUserDrawings and retains newest drawings beyond legacy 500 cap', () => {
    const created = Date.now() - 60_000;
    const moved = Date.now() - 1_000;
    const raw = [makeHLine('lvl_ts_1', 70100, created, moved)];

    const cleaned = sanitizeUserDrawings(raw);
    expect(cleaned).toHaveLength(1);
    expect(cleaned[0].createdAtMs).toBe(created);
    expect(cleaned[0].updatedAtMs).toBe(moved);

    // Beyond 500 drawings (e.g., 650 levels across symbols) must NOT drop newest tail
    const many = Array.from({ length: 650 }, (_, i) =>
      makeHLine(`lvl_bulk_${i}`, 50000 + i, created + i, created + i),
    );
    const cleanedMany = sanitizeUserDrawings(many);
    expect(cleanedMany).toHaveLength(650);
    expect(cleanedMany[cleanedMany.length - 1].id).toBe('lvl_bulk_649');
  });

  it('propagates explicit user deletion to another PC, and cleanly resurrects on Ctrl+Z Undo across D1 & both PCs', async () => {
    const env: WorkerEnv = {
      DB: createInMemoryD1(),
      JWT_SECRET: 'test-cross-system-sync-secret-256bit-key',
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
    };
    const workerFetch = createWorkerFetchBridge(env);

    const pcA = new CloudSyncClient({
      initialState: {
        serverUrl: 'https://sync.test',
        deviceId: 'desktop_pc_a',
        token: null,
        user: null,
        tombstones: {},
      },
      fetchFn: workerFetch,
    });
    const pcB = new CloudSyncClient({
      initialState: {
        serverUrl: 'https://sync.test',
        deviceId: 'desktop_pc_b',
        token: null,
        user: null,
        tombstones: {},
      },
      fetchFn: workerFetch,
    });

    await pcA.register('levels@insiderview.app', 'StrongLevels#2026', 'PC A');
    await pcB.login('levels@insiderview.app', 'StrongLevels#2026');

    const t1 = Date.now() - 10_000;
    const lvlA1 = makeHLine('lvl_a1', 91000, t1, t1);
    const lvlA2 = makeHLine('lvl_a2', 92500, t1, t1);

    const basePrefs = {
      selectedInstrumentId: 'BINANCE_SPOT:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
      activeTimeframe: '15m' as const,
      activeChartType: 'candlestick' as const,
      updatedAtMs: t1,
    };

    // 1. PC A creates 2 levels and pushes to Cloudflare D1
    const snapA1: CloudSyncLocalSnapshot = {
      drawings: [lvlA1, lvlA2],
      indicators: [],
      alerts: [],
      watchlists: [],
      preferences: basePrefs,
    };
    const pushA1 = await pcA.syncNow(snapA1);
    expect(pushA1.pushedCount).toBeGreaterThanOrEqual(2);

    // 2. PC B syncs and receives both levels
    const snapBEmpty: CloudSyncLocalSnapshot = {
      drawings: [],
      indicators: [],
      alerts: [],
      watchlists: [],
      preferences: { ...basePrefs, updatedAtMs: 1 },
    };
    const pullB1 = await pcB.syncNow(snapBEmpty);
    expect(pullB1.merged.drawings.map((d) => d.id).sort()).toEqual(['lvl_a1', 'lvl_a2']);

    // 3. PC B idle poll with skipPushIfClean pushes 0 redundant writes to D1
    const idleB = await pcB.syncNow(pullB1.merged, { skipPushIfClean: true });
    expect(idleB.pushedCount).toBe(0);
    expect(idleB.merged.drawings.map((d) => d.id).sort()).toEqual(['lvl_a1', 'lvl_a2']);

    // 4. Explicit user delete of lvl_a2 on PC A -> syncs to D1 -> PC B deletes lvl_a2
    const tDel = Date.now() - 2_000;
    pcA.recordLocalDeletion('drawing', 'lvl_a2', tDel);
    const snapA2: CloudSyncLocalSnapshot = {
      ...snapA1,
      drawings: [lvlA1],
    };
    const pushADel = await pcA.syncNow(snapA2);
    expect(pushADel.pushedCount).toBeGreaterThanOrEqual(1);

    const pullB2 = await pcB.syncNow(idleB.merged, { skipPushIfClean: true });
    expect(pullB2.merged.drawings.map((d) => d.id)).toEqual(['lvl_a1']);

    // 5. User presses Ctrl+Z (Undo) on PC A -> clears local tombstone & bumps updatedAtMs > tDel
    //    -> D1 resurrects lvl_a2 -> PC B restores lvl_a2 cleanly without re-deleting it!
    const tUndo = tDel + 500;
    pcA.clearLocalDeletion('drawing', 'lvl_a2');
    const resurrectedLvlA2 = { ...lvlA2, updatedAtMs: tUndo };
    const snapAUndo: CloudSyncLocalSnapshot = {
      ...snapA1,
      drawings: [lvlA1, resurrectedLvlA2],
    };
    const pushAUndo = await pcA.syncNow(snapAUndo);
    expect(pushAUndo.pushedCount).toBeGreaterThanOrEqual(1);
    expect(pushAUndo.merged.drawings.map((d) => d.id).sort()).toEqual(['lvl_a1', 'lvl_a2']);

    const pullB3 = await pcB.syncNow(pullB2.merged, { skipPushIfClean: true });
    expect(pullB3.merged.drawings.map((d) => d.id).sort()).toEqual(['lvl_a1', 'lvl_a2']);
    // Obsolete tombstone on PC B was cleared on resurrection!
    expect(pcB.getTombstoneTimestamp('drawing', 'lvl_a2')).toBe(0);

    // 6. Store-level removeDrawing + undoDrawings integration test on sharedCloudSyncClient
    sharedCloudSyncClient.adoptSession('tok-store-test-123456789012345', {
      id: 'user-1',
      email: 'trader@insiderview.app',
      displayName: 'Trader',
    });
    useAppStore.getState().addDrawing(makeHLine('lvl_store_undo', 95000, t1, t1));
    useAppStore.getState().removeDrawing('lvl_store_undo');
    const delTombTs = sharedCloudSyncClient.getTombstoneTimestamp('drawing', 'lvl_store_undo');
    expect(delTombTs).toBeGreaterThan(0);

    // Press Ctrl+Z (Undo) -> tombstone cleared AND restored drawing has updatedAtMs > delTombTs!
    useAppStore.getState().undoDrawings('BINANCE_SPOT:BTCUSDT');
    expect(sharedCloudSyncClient.getTombstoneTimestamp('drawing', 'lvl_store_undo')).toBe(0);
    const restored = useAppStore.getState().drawings.find((d) => d.id === 'lvl_store_undo');
    expect(restored).toBeDefined();
    expect(restored!.updatedAtMs!).toBeGreaterThan(delTombTs);

    // Applying a remote merged snapshot via CloudSyncModal helper never records fake tombstones
    const snapBefore = buildDesktopSyncSnapshot();
    applyMergedCloudSnapshotToDesktopStore({ ...snapBefore, drawings: [] });
    expect(sharedCloudSyncClient.getTombstoneTimestamp('drawing', 'lvl_store_undo')).toBe(0);
  });
});
