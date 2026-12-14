import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  WorkerEnv,
} from '../../cloudflare/worker/src/types';
import { SqliteAppStore } from '../../electron/storage/sqlite-app-store';
import {
  CloudSyncClient,
  sharedCloudSyncClient,
  type CloudSyncLocalSnapshot,
} from '../services/cloudSyncClient';
import {
  applyMergedCloudSnapshotToDesktopStore,
  CloudSyncModal,
  WEB_COMPANION_URL,
} from '../components/settings/CloudSyncModal';
import { useAppStore } from '../store/useAppStore';
import { buildQrSvgPath, encodeQrMatrix } from '../utils/qrCodeSvg';

function createInMemoryD1(): D1DatabaseLike {
  const db = new DatabaseSync(':memory:');
  for (const file of ['0001_init.sql', '0002_ohlc_hot_buffer.sql', '0003_auth_otp_and_oauth.sql']) {
    const sql = fs.readFileSync(path.resolve(process.cwd(), 'cloudflare/worker/migrations', file), 'utf8');
    db.exec(sql);
  }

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

describe('Unified Cloud Login, Zero-Noop Sync Isolation & ISO Mobile QR Code', () => {
  let tempDir: string;
  let sqliteStore: SqliteAppStore;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insiderview-unified-auth-'));
    sqliteStore = new SqliteAppStore(path.join(tempDir, 'app_state.sqlite3'));
    sqliteStore.open();
    sharedCloudSyncClient.logout();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sqliteStore.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    sharedCloudSyncClient.logout();
  });

  it('encodes valid ISO/IEC 18004 QR matrices with finder, timing, dark module & crisp SVG path', () => {
    const baseQr = encodeQrMatrix(WEB_COMPANION_URL);
    expect(baseQr.version).toBe(3);
    expect(baseQr.size).toBe(29);

    const emailQr = encodeQrMatrix(`${WEB_COMPANION_URL}/?email=trader.pro@gmail.com`);
    expect(emailQr.version).toBeGreaterThanOrEqual(4);
    expect(emailQr.size).toBe(emailQr.version * 4 + 17);

    // Verify all 3 finder pattern centers & outer borders
    const checkFinder = (m: boolean[][], top: number, left: number) => {
      for (let dr = 0; dr < 7; dr += 1) {
        for (let dc = 0; dc < 7; dc += 1) {
          const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const isCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          expect(m[top + dr][left + dc]).toBe(isBorder || isCore);
        }
      }
    };
    const n = emailQr.size;
    checkFinder(emailQr.modules, 0, 0);
    checkFinder(emailQr.modules, 0, n - 7);
    checkFinder(emailQr.modules, n - 7, 0);

    // Alternating timing strips
    for (let i = 8; i < n - 8; i += 1) {
      expect(emailQr.modules[6][i]).toBe(i % 2 === 0);
      expect(emailQr.modules[i][6]).toBe(i % 2 === 0);
    }

    // Always-dark module at (size - 8, 8)
    expect(emailQr.modules[n - 8][8]).toBe(true);

    const svg = buildQrSvgPath(WEB_COMPANION_URL);
    expect(svg.viewBoxSize).toBe(29 + 8);
    expect(svg.pathD.length).toBeGreaterThan(200);
  });

  it('clears tombstones on logout and account switch, and avoids no-op Zustand store mutations on unchanged sync', () => {
    const client = new CloudSyncClient({
      initialState: { serverUrl: 'https://sync.test' },
      fetchFn: async () => new Response('{}'),
    });

    client.adoptSession('tok-alice-12345678901234567890', {
      id: 'u1',
      email: 'alice@example.com',
      displayName: 'Alice',
    });
    client.recordLocalDeletion('drawing', 'drw_1', 1_700_000_000_000);
    expect(client.getState().tombstones['drawing::drw_1']).toBe(1_700_000_000_000);

    // Switching directly to Bob must wipe Alice's tombstones
    client.adoptSession('tok-bob-12345678901234567890', {
      id: 'u2',
      email: 'bob@example.com',
      displayName: 'Bob',
    });
    expect(Object.keys(client.getState().tombstones)).toHaveLength(0);
    expect(client.getState().user?.email).toBe('bob@example.com');

    // Logging out must also wipe tombstones
    client.recordLocalDeletion('alert', 'alt_9', 1_700_000_000_123);
    client.logout();
    expect(client.getState().token).toBeNull();
    expect(Object.keys(client.getState().tombstones)).toHaveLength(0);

    // Zero-noop check on applyMergedCloudSnapshotToDesktopStore
    const before = useAppStore.getState();
    const sameSnapshot: CloudSyncLocalSnapshot = {
      drawings: [...before.drawings],
      indicators: [...before.indicators],
      alerts: [...before.alerts],
      watchlists: [...before.watchlists],
      preferences: {
        selectedInstrumentId: before.selectedInstrumentId,
        selectedSymbol: before.selectedSymbol,
        activeTimeframe: before.activeTimeframe,
        activeChartType: before.activeChartType,
        updatedAtMs: Date.now(),
      },
    };
    const mutatedFirst = applyMergedCloudSnapshotToDesktopStore(sameSnapshot);
    expect(mutatedFirst).toBe(false);
    expect(useAppStore.getState().drawings).toBe(before.drawings);
    expect(useAppStore.getState().watchlists).toBe(before.watchlists);
  });

  it('unifies Desktop register/login with Cloudflare D1, handles Web-created account fallback on new PC, and stays offline-resilient', async () => {
    const env: WorkerEnv = {
      DB: createInMemoryD1(),
      JWT_SECRET: 'test-unified-jwt-secret-256bit-key',
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
    };

    const workerFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const req = new Request(url, {
        method: init?.method,
        headers: init?.headers,
        body: init?.body,
      });
      return handleWorkerRequest(req, env);
    });

    // Load BackendSupervisor via dynamic path string so web tsconfig does not typecheck Electron Main files
    const supervisorModPath = '../../electron/backend-supervisor';
    const { BackendSupervisor } = (await import(/* @vite-ignore */ supervisorModPath)) as {
      BackendSupervisor: new (rootDir: string) => {
        storage: { isStarted: () => boolean; appStore: SqliteAppStore };
        persistRememberedToken: (t: string) => void;
        clearRememberedToken: () => void;
        scheduleDeferredBackgroundSync: () => void;
        registerUserAccount: (p: Record<string, unknown>) => Promise<Record<string, unknown>>;
        loginUserAccount: (p: Record<string, unknown>) => Promise<Record<string, unknown>>;
      };
    };
    const supervisor = new BackendSupervisor(tempDir);
    supervisor.storage = { isStarted: () => true, appStore: sqliteStore };
    supervisor.persistRememberedToken = () => {};
    supervisor.clearRememberedToken = () => {};
    supervisor.scheduleDeferredBackgroundSync = () => {};

    // 1. Desktop Register -> creates BOTH Local SQLite + Cloudflare D1 account with cloudToken
    const regResp = await supervisor.registerUserAccount({
      fullName: 'Unified Trader',
      email: 'unified@insiderview.app',
      password: 'UnifiedPass#2026',
      confirmPassword: 'UnifiedPass#2026',
      acceptTerms: true,
      rememberMe: true,
      serverUrl: 'https://sync.test',
    });
    expect(regResp.authenticated).toBe(true);
    expect(regResp.cloudSyncActive).toBe(true);
    expect(typeof regResp.cloudToken).toBe('string');
    expect((regResp.cloudUser as { email: string }).email).toBe('unified@insiderview.app');

    // 2. Account created on Mobile/Web first (NOT in local SQLite yet!) -> Desktop Sign In falls back to Cloud & syncs local SQLite!
    const mobileRegRes = await handleWorkerRequest(
      new Request('https://sync.test/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'mobileonly@insiderview.app',
          password: 'MobileFirst#2026',
          displayName: 'Mobile Trader',
        }),
      }),
      env,
    );
    expect(mobileRegRes.status).toBe(201);

    const newPcLogin = await supervisor.loginUserAccount({
      email: 'mobileonly@insiderview.app',
      password: 'MobileFirst#2026',
      rememberMe: true,
      serverUrl: 'https://sync.test',
    });
    expect(newPcLogin.authenticated).toBe(true);
    expect(newPcLogin.cloudSyncActive).toBe(true);
    expect(typeof newPcLogin.cloudToken).toBe('string');
    expect((newPcLogin.user as { email: string }).email).toBe('mobileonly@insiderview.app');

    // 3. Completely Offline Desktop Sign In -> still works instantly from newly synced local SQLite!
    workerFetch.mockRejectedValueOnce(new Error('Network offline'));
    const offlineLogin = await supervisor.loginUserAccount({
      email: 'mobileonly@insiderview.app',
      password: 'MobileFirst#2026',
      rememberMe: true,
      serverUrl: 'https://sync.test',
    });
    expect(offlineLogin.authenticated).toBe(true);
    expect((offlineLogin.user as { email: string }).email).toBe('mobileonly@insiderview.app');
  });

  it('renders the scannable Mobile & Web Companion QR Code card in CloudSyncModal', () => {
    const { unmount } = render(<CloudSyncModal open={true} onClose={() => {}} />);
    expect(screen.getByTestId('cloud-sync-mobile-qr-card')).toBeInTheDocument();
    expect(screen.getByTestId('cloud-sync-qr-svg')).toBeInTheDocument();
    expect(screen.getByTestId('cloud-sync-open-web-btn')).toBeInTheDocument();
    expect(screen.getByTestId('cloud-sync-copy-web-btn')).toBeInTheDocument();
    unmount();
  });
});
