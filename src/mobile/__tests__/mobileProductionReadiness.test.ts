import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  __resetMobileTelemetryForTests,
  flushMobileTelemetry,
  getMobileTelemetrySnapshot,
  initMobileTelemetry,
  markMobileChartFirstRender,
  recordTelemetryError,
  registerPushDeviceTokenWithCloud,
  scrubTelemetryText,
} from '../mobileTelemetry';
import { MobileErrorBoundary } from '../MobileErrorBoundary';
import {
  getNativeRuntimeDiagnostics,
  registerNativePushTokenListener,
  requestMobileNotificationPermission,
  showMobileAlertNotification,
} from '../mobileNativeBridge';
import {
  getTelemetryHealthSummary,
  ingestTelemetryBatch,
  pruneExpiredTelemetryEvents,
  registerPushDeviceToken,
  unregisterPushDeviceToken,
} from '../../../cloudflare/worker/src/telemetryPush';
import { getOrRefreshHotOhlcBuffer } from '../../../cloudflare/worker/src/ohlcBuffer';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  WorkerEnv,
} from '../../../cloudflare/worker/src/types';

function createMockD1(opts?: { throwQuota?: boolean }): {
  db: D1DatabaseLike;
  telemetryRows: Array<Record<string, unknown>>;
  pushRows: Map<string, Record<string, unknown>>;
} {
  const telemetryRows: Array<Record<string, unknown>> = [];
  const pushRows = new Map<string, Record<string, unknown>>();

  const makeStmt = (sql: string, params: unknown[] = []) => ({
    bind: (...vals: unknown[]) => makeStmt(sql, vals),
    first: async <T = Record<string, unknown>>() => null as T | null,
    all: async <T = Record<string, unknown>>() => {
      if (sql.includes('FROM client_telemetry_events')) {
        const since = Number(params[0] || 0);
        const filtered = telemetryRows.filter((r) => Number(r.created_at_ms) >= since);
        return { results: filtered as T[], success: true };
      }
      return { results: [] as T[], success: true };
    },
    run: async () => {
      if (opts?.throwQuota && (sql.includes('INSERT') || sql.includes('CREATE TABLE'))) {
        throw new Error('7500: Your account has exceeded D1 daily row write limit');
      }
      if (sql.includes('INSERT INTO client_telemetry_events')) {
        telemetryRows.push({
          kind: params[0],
          platform: params[1],
          app_version: params[2],
          message: params[3],
          stack: params[4],
          metrics_json: params[5],
          created_at_ms: params[6],
        });
      } else if (sql.includes('INSERT INTO push_device_tokens')) {
        pushRows.set(`${params[0]}::${params[1]}`, {
          user_id: params[0],
          device_id: params[1],
          platform: params[2],
          push_token: params[3],
          app_version: params[4],
        });
      } else if (sql.includes('DELETE FROM push_device_tokens')) {
        pushRows.delete(`${params[0]}::${params[1]}`);
      } else if (sql.includes('DELETE FROM client_telemetry_events')) {
        const cutoff = Number(params[0] || 0);
        const before = telemetryRows.length;
        for (let i = telemetryRows.length - 1; i >= 0; i -= 1) {
          if (Number(telemetryRows[i].created_at_ms) < cutoff) {
            telemetryRows.splice(i, 1);
          }
        }
        return { success: true, meta: { changes: before - telemetryRows.length } };
      }
      return { success: true, meta: { changes: 1 } };
    },
  });

  const db: D1DatabaseLike = {
    prepare: (sql: string) => makeStmt(sql),
    batch: async <T = unknown>(stmts: D1PreparedStatementLike[]) => {
      const out: T[] = [];
      for (const s of stmts) {
        out.push((await s.run()) as T);
      }
      return out;
    },
  };

  return { db, telemetryRows, pushRows };
}

describe('Mobile Production Readiness: Telemetry, ErrorBoundary, Native Alerts & Worker Backend', () => {
  beforeEach(() => {
    __resetMobileTelemetryForTests();
    delete (window as unknown as { Capacitor?: unknown }).Capacitor;
  });

  it('scrubs JWTs, Bearer tokens, API keys, emails and passwords from telemetry text', () => {
    const raw =
      'Auth failed for trader@insiderview.io with Bearer abcdef1234567890 token=mySuperSecret123 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.sig1234567890 key re_1234567890abcdefghij';
    const clean = scrubTelemetryText(raw);
    expect(clean).not.toContain('trader@insiderview.io');
    expect(clean).not.toContain('abcdef1234567890');
    expect(clean).not.toContain('mySuperSecret123');
    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(clean).not.toContain('re_1234567890abcdefghij');
    expect(clean).toContain('[REDACTED_EMAIL]');
    expect(clean).toContain('[REDACTED_JWT]');
    expect(clean).toContain('[REDACTED_KEY]');
  });

  it('deduplicates repeated errors, records cold-start TTID, and flushes cleanly to /api/telemetry/report', async () => {
    initMobileTelemetry({ serverUrl: 'https://worker.test', appVersion: '0.2.0-beta.4' });

    expect(recordTelemetryError('window_error', 'Canvas context lost')).toBe(true);
    expect(recordTelemetryError('window_error', 'Canvas context lost')).toBe(false);

    const ttid = markMobileChartFirstRender('BTCUSDT', 500);
    expect(typeof ttid).toBe('number');
    expect(getMobileTelemetrySnapshot().queuedCount).toBe(2);

    const posted: Array<{ url: string; body: string }> = [];
    const ok = await flushMobileTelemetry(async (url, init) => {
      posted.push({ url: String(url), body: String(init?.body || '') });
      return new Response(JSON.stringify({ ok: true, accepted: 2 }), { status: 200 });
    });

    expect(ok).toBe(true);
    expect(posted).toHaveLength(1);
    expect(posted[0].url).toBe('https://worker.test/api/telemetry/report');
    expect(getMobileTelemetrySnapshot().queuedCount).toBe(0);
    expect(getMobileTelemetrySnapshot().lastFlushOk).toBe(true);
  });

  it('MobileErrorBoundary catches render crashes and displays recovery controls', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Crashy: React.FC = () => {
      throw new Error('Simulated chart WebGL crash');
    };
    render(
      React.createElement(MobileErrorBoundary, null, React.createElement(Crashy)),
    );
    expect(screen.getByTestId('mobile-error-boundary')).toBeInTheDocument();
    expect(screen.getByText(/Simulated chart WebGL crash/i)).toBeInTheDocument();
    expect(screen.getByTestId('mobile-error-reload-btn')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-error-reset-btn')).toBeInTheDocument();
    expect(getMobileTelemetrySnapshot().errorCount).toBeGreaterThanOrEqual(1);
    spy.mockRestore();
  });

  it('routes native alert notifications, runtime diagnostics, and push tokens through Capacitor plugins', async () => {
    const showSpy = vi.fn(async () => ({ ok: true, id: 42 }));
    const permSpy = vi.fn(async () => ({ granted: true, status: 'granted' }));
    const diagSpy = vi.fn(async () => ({
      versionName: '0.2.0-beta.4',
      versionCode: 3,
      sdkInt: 35,
      manufacturer: 'Google',
      model: 'Pixel 8',
      isDebuggable: false,
      notificationsEnabled: true,
      hasFirebaseConfig: false,
    }));
    const regCallbacks: Array<(data: { value?: string }) => void> = [];
    (window as unknown as { Capacitor: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        InsiderviewNative: {
          showAlertNotification: showSpy,
          requestNotificationPermission: permSpy,
          getRuntimeDiagnostics: diagSpy,
        },
        PushNotifications: {
          requestPermissions: async () => ({ receive: 'granted' }),
          register: async () => {},
          addListener: (event: string, cb: (data: { value?: string }) => void) => {
            if (event === 'registration') regCallbacks.push(cb);
            return { remove: () => {} };
          },
        },
      },
    };

    const diag = await getNativeRuntimeDiagnostics();
    expect(diag.isNative).toBe(true);
    expect(diag.versionCode).toBe(3);
    expect(diag.isDebuggable).toBe(false);

    const perm = await requestMobileNotificationPermission();
    expect(perm.granted).toBe(true);

    const shown = await showMobileAlertNotification({
      title: 'BTCUSDT Alert',
      body: 'Crossed 95000',
      symbol: 'BTCUSDT',
    });
    expect(shown).toBe(true);
    expect(showSpy).toHaveBeenCalledTimes(1);

    const receivedTokens: string[] = [];
    const cleanup = registerNativePushTokenListener((tok) => receivedTokens.push(tok));
    regCallbacks.forEach((cb) => cb({ value: 'fcm_token_example_1234567890abcdef' }));
    expect(receivedTokens).toEqual(['fcm_token_example_1234567890abcdef']);
    cleanup();

    const regOk = await registerPushDeviceTokenWithCloud({
      serverUrl: 'https://worker.test',
      authToken: 'jwt-test',
      deviceId: 'dev_android_1',
      pushToken: 'fcm_token_example_1234567890abcdef',
      platform: 'android',
      fetchFn: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    });
    expect(regOk).toBe(true);
  });

  it('Worker telemetryPush ingests, summarizes, prunes >14d rows, registers push tokens, and survives D1 quota limits', async () => {
    const { db, telemetryRows, pushRows } = createMockD1();
    const env = { DB: db } as WorkerEnv;

    const payload = JSON.stringify({
      events: [
        {
          kind: 'startup_vitals',
          platform: 'android',
          appVersion: '0.2.0-beta.4',
          message: 'Chart interactive for user@example.com',
          tsMs: Date.now(),
          metrics: { ttidMs: 620 },
        },
        {
          kind: 'react_crash',
          platform: 'android',
          appVersion: '0.2.0-beta.4',
          message: 'Crash with Bearer secretTokenValue999',
          tsMs: Date.now() - 20 * 86_400_000, // older than 14 days
        },
      ],
    });

    const ingestRes = await ingestTelemetryBatch(db, payload);
    expect(ingestRes.status).toBe(200);
    expect(ingestRes.body.accepted).toBe(2);
    expect(String(telemetryRows[0].message)).toContain('[REDACTED_EMAIL]');
    expect(String(telemetryRows[1].message)).toContain('Bearer [REDACTED]');

    // Verify oversized payload rejection
    const huge = await ingestTelemetryBatch(db, 'x'.repeat(9000));
    expect(huge.status).toBe(413);

    // Verify summary & 14-day retention pruning
    const summary = await getTelemetryHealthSummary(db, 24);
    expect(summary.startupSamples).toBe(1);
    expect(summary.avgTtidMs).toBe(620);

    // Force an old timestamp on row 1 to test pruning
    telemetryRows[1].created_at_ms = Date.now() - 20 * 86_400_000;
    const pruned = await pruneExpiredTelemetryEvents(db);
    expect(pruned.deletedCount).toBe(1);
    expect(telemetryRows).toHaveLength(1);

    // Push token upsert + unregister
    const reg = await registerPushDeviceToken(env, 'usr_1', {
      deviceId: 'dev_pixel',
      platform: 'android',
      token: 'fcm_device_token_1234567890abcdef',
      appVersion: '0.2.0-beta.4',
    });
    expect(reg.status).toBe(200);
    expect(pushRows.size).toBe(1);

    const del = await unregisterPushDeviceToken(env, 'usr_1', 'dev_pixel');
    expect(del.status).toBe(200);
    expect(pushRows.size).toBe(0);

    // Verify graceful 202 degradation when D1 hits daily free-tier write cap
    const { db: quotaDb } = createMockD1({ throwQuota: true });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const degraded = await ingestTelemetryBatch(quotaDb, payload);
    expect(degraded.status).toBe(202);
    expect(degraded.body.ok).toBe(true);
    warnSpy.mockRestore();

    // Verify OHLC hot buffer ALSO survives D1 daily write cap cleanly via UPSTREAM_BYPASS
    const nowMs = Date.now();
    const ohlcRes = await getOrRefreshHotOhlcBuffer(
      quotaDb,
      { provider: 'BINANCE_SPOT', symbol: 'BTCUSDT', timeframe: '15m', limit: 2, nowMs },
      async () =>
        new Response(
          JSON.stringify([
            [nowMs - 900_000, '90000', '90500', '89800', '90200', '12.5', nowMs - 1],
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    expect(ohlcRes.cacheStatus).toBe('UPSTREAM_BYPASS');
    expect(ohlcRes.candles.length).toBe(1);
    expect(ohlcRes.candles[0].close).toBe(90200);
  });
});
