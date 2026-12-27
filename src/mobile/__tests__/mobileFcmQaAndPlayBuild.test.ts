import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  __resetFcmTokenCacheForTests,
  checkBackgroundAlertHit,
  evaluateBackgroundAlertsAndPush,
  parseFcmServiceAccount,
  parseProviderAndSymbolForAlert,
  sendPushToUserDevices,
} from '../../../cloudflare/worker/src/pushNotifications';
import type { D1DatabaseLike, WorkerEnv } from '../../../cloudflare/worker/src/types';
import { pruneRecordWithPriorityKeys } from '../mobileViewportGuard';
import { registerNativePushTokenListener } from '../mobileNativeBridge';
import { clearFailedQuoteCache, getFailedQuoteCacheSize } from '../mobileMarketFeed';

function generateTestServiceAccountJson(): string {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return JSON.stringify({
    project_id: 'insiderview-test-proj',
    client_email: 'fcm-test@insiderview-test-proj.iam.gserviceaccount.com',
    private_key: privateKey,
    token_uri: 'https://oauth2.googleapis.com/token',
  });
}

describe('B5 Background FCM Push, B6 Memory/QA Hardening & B7 Play Store Flavor Compliance', () => {
  it('B5: parses FCM service account safely and evaluates background alert trigger conditions accurately', () => {
    expect(parseFcmServiceAccount(undefined)).toBeNull();
    expect(parseFcmServiceAccount('not-json')).toBeNull();
    expect(parseFcmServiceAccount(JSON.stringify({ project_id: 'p1' }))).toBeNull();

    const validSa = parseFcmServiceAccount(generateTestServiceAccountJson());
    expect(validSa?.project_id).toBe('insiderview-test-proj');

    expect(checkBackgroundAlertHit('crossing_up', 25_500, 25_450, 25_400)).toBe(true);
    expect(checkBackgroundAlertHit('crossing_up', 25_500, 25_450, 25_460)).toBe(false);
    expect(checkBackgroundAlertHit('crossing_down', 94_000, 94_500, 94_800)).toBe(true);
    expect(checkBackgroundAlertHit('crossing_down', 95_000, 94_500, 94_800)).toBe(false);
    // Newly synced crossing alerts require an observed baseline price so first tick never false-fires
    expect(checkBackgroundAlertHit('crossing', 100.05, 100, null)).toBe(false);
    expect(checkBackgroundAlertHit('crossing', 100.05, 100, 99.8)).toBe(true);
    expect(checkBackgroundAlertHit('crossing', 105, 100, null)).toBe(false);

    // 3-segment & 2-segment instrumentId resolution for killed-app Worker cron quote evaluation
    expect(parseProviderAndSymbolForAlert('BINANCE:SPOT:BTCUSDT', 'BTCUSDT')).toEqual({
      provider: 'BINANCE_SPOT',
      symbol: 'BTCUSDT',
    });
    expect(parseProviderAndSymbolForAlert('BINANCE:FUTURES:ETHUSDT', 'ETHUSDT')).toEqual({
      provider: 'BINANCE_FUTURES',
      symbol: 'ETHUSDT',
    });
    expect(parseProviderAndSymbolForAlert('COINDCX:FUTURES:BTCUSDT', 'BTCUSDT')).toEqual({
      provider: 'COINDCX_FUTURES',
      symbol: 'BTCUSDT',
    });
    expect(parseProviderAndSymbolForAlert('COINDCX:SPOT:BTCINR', 'BTCINR')).toEqual({
      provider: 'COINDCX_SPOT',
      symbol: 'BTCINR',
    });
    expect(parseProviderAndSymbolForAlert('EXNESS:FOREX:EURUSD', 'EURUSD')).toEqual({
      provider: 'EXNESS_API',
      symbol: 'EURUSD',
    });
    expect(parseProviderAndSymbolForAlert('NSE:STOCK:RELIANCE', 'RELIANCE')).toEqual({
      provider: 'FYERS',
      symbol: 'RELIANCE',
    });
    expect(parseProviderAndSymbolForAlert('BINANCE_FUTURES:SOLUSDT', 'SOLUSDT')).toEqual({
      provider: 'BINANCE_FUTURES',
      symbol: 'SOLUSDT',
    });
  });

  it('B5: dispatches real RS256 FCM HTTP v1 pushes, marks once-alerts TRIGGERED, and prunes 404 UNREGISTERED tokens', async () => {
    __resetFcmTokenCacheForTests();
    const deletedDevices: string[] = [];
    const updatedAlerts: string[] = [];

    const mockDb: D1DatabaseLike = {
      prepare(query: string) {
        let boundValues: unknown[] = [];
        const stmt: ReturnType<D1DatabaseLike['prepare']> = {
          bind(...values: unknown[]) {
            boundValues = values;
            return stmt;
          },
          async first<T>() {
            return null as T | null;
          },
          async all<T>() {
            if (query.includes('FROM push_device_tokens') && query.includes('GROUP BY user_id')) {
              return { results: [{ user_id: 'u_1' }] as T[], success: true };
            }
            if (query.includes('FROM sync_entities')) {
              return {
                results: [
                  {
                    user_id: 'u_1',
                    entity_key: 'al_btc_1',
                    payload_json: JSON.stringify({
                      id: 'al_btc_1',
                      instrumentId: 'BINANCE_SPOT:BTCUSDT',
                      symbol: 'BTCUSDT',
                      condition: 'crossing_up',
                      targetPrice: 95_000,
                      lastBgEvalPrice: 94_800,
                      triggerMode: 'once',
                      status: 'ACTIVE',
                      sourceKind: 'price',
                      message: 'Breakout!',
                    }),
                  },
                ] as T[],
                success: true,
              };
            }
            if (query.includes('SELECT device_id, push_token, platform')) {
              return {
                results: [
                  { device_id: 'dev_ok', push_token: 'tok_valid_1234567890abcdef', platform: 'android' },
                  { device_id: 'dev_stale', push_token: 'tok_stale_1234567890abcdef', platform: 'android' },
                ] as T[],
                success: true,
              };
            }
            return { results: [] as T[], success: true };
          },
          async run() {
            if (query.includes('DELETE FROM push_device_tokens')) {
              deletedDevices.push(String(boundValues[1] || ''));
            }
            if (query.includes('UPDATE sync_entities')) {
              updatedAlerts.push(String(boundValues[0] || ''));
            }
            return { success: true };
          },
        };
        return stmt;
      },
      async batch<T = unknown>(statements: Parameters<D1DatabaseLike['batch']>[0]): Promise<T[]> {
        const results: unknown[] = [];
        for (const s of statements) {
          results.push(await s.run());
        }
        return results as T[];
      },
    };

    const env: WorkerEnv = {
      DB: mockDb,
      FCM_SERVICE_ACCOUNT_JSON: generateTestServiceAccountJson(),
    };

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'ya29.mock-fcm-token', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('fcm.googleapis.com/v1/projects/insiderview-test-proj/messages:send')) {
        const body = String(init?.body || '');
        if (body.includes('tok_stale_')) {
          return new Response(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'UNREGISTERED' } }), {
            status: 404,
          });
        }
        return new Response(JSON.stringify({ name: 'projects/insiderview-test-proj/messages/m1' }), {
          status: 200,
        });
      }
      // Binance 24hr ticker mock (used by fetchCloudQuote)
      return new Response(
        JSON.stringify({
          symbol: 'BTCUSDT',
          lastPrice: '96250.50',
          price: '96250.50',
          bidPrice: '96250.00',
          askPrice: '96251.00',
          priceChangePercent: '1.45',
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    });

    const evalRes = await evaluateBackgroundAlertsAndPush(env, mockFetch as unknown as typeof fetch);
    expect(evalRes.checkedUsers).toBe(1);
    expect(evalRes.checkedAlerts).toBe(1);
    expect(evalRes.triggered).toBe(1);
    expect(evalRes.pushesSent).toBe(1);
    expect(deletedDevices).toEqual(['dev_stale']);
    expect(updatedAlerts).toHaveLength(1);
    expect(JSON.parse(updatedAlerts[0]).status).toBe('TRIGGERED');

    // Direct dispatch without FCM configured degrades gracefully with zero crash
    const noFcm = await sendPushToUserDevices({ DB: mockDb }, 'u_1', { title: 'Hi', body: 'Test' });
    expect(noFcm.ok).toBe(false);
    expect(noFcm.reason).toBe('fcm_not_configured');
  });

  it('B5: gates Android PushNotifications.register() on hasFirebaseConfig=true so missing google-services.json never crashes', async () => {
    const registerSpy = vi.fn(async () => {});
    const origCap = (window as unknown as { Capacitor?: unknown }).Capacitor;
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        InsiderviewNative: {
          getRuntimeDiagnostics: async () => ({
            versionName: '0.2.0-beta.28',
            versionCode: 34,
            sdkInt: 35,
            manufacturer: 'Test',
            model: 'Phone',
            isDebuggable: false,
            notificationsEnabled: true,
            hasFirebaseConfig: false,
          }),
        },
        PushNotifications: {
          addListener: () => ({ remove: () => {} }),
          requestPermissions: async () => ({ receive: 'granted' }),
          register: registerSpy,
        },
      },
    };
    try {
      const cleanup = registerNativePushTokenListener(() => {});
      await new Promise((r) => setTimeout(r, 20));
      expect(registerSpy).not.toHaveBeenCalled();
      cleanup();
    } finally {
      (window as unknown as { Capacitor?: unknown }).Capacitor = origCap;
    }
  });

  it('B6: 30-min memory stress guard bounds watchlist quotes to <= 400 while protecting active, favorites & positions', () => {
    const hugeQuotes: Record<string, { price: number; changePct: number }> = {};
    for (let i = 0; i < 1_200; i += 1) {
      hugeQuotes[`NSE_OPT:NIFTY:2026-12-18:${20000 + i}:CE`] = { price: 10 + i * 0.1, changePct: 1.5 };
    }
    const protectedIds = [
      'NSE_OPT:NIFTY:2026-12-18:20000:CE',
      'NSE_OPT:NIFTY:2026-12-18:20005:CE',
      'NSE_OPT:NIFTY:2026-12-18:20012:CE',
    ];
    const pruned = pruneRecordWithPriorityKeys(hugeQuotes, 400, protectedIds);
    expect(Object.keys(pruned)).toHaveLength(400);
    for (const id of protectedIds) {
      expect(pruned[id]).toBeDefined();
    }
    clearFailedQuoteCache();
    expect(getFailedQuoteCacheSize()).toBe(0);
  });

  it('B7: Play Store flavor omits REQUEST_INSTALL_PACKAGES while Direct flavor keeps it and FCM channel is declared', () => {
    const root = path.resolve(__dirname, '..', '..', '..');
    const mainManifest = fs.readFileSync(
      path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
      'utf8',
    );
    const playManifest = fs.readFileSync(
      path.join(root, 'android', 'app', 'src', 'play', 'AndroidManifest.xml'),
      'utf8',
    );
    const directManifest = fs.readFileSync(
      path.join(root, 'android', 'app', 'src', 'direct', 'AndroidManifest.xml'),
      'utf8',
    );
    const buildGradle = fs.readFileSync(path.join(root, 'android', 'app', 'build.gradle'), 'utf8');

    const nativePlugin = fs.readFileSync(
      path.join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'insiderview', 'mobile', 'InsiderviewNativePlugin.java'),
      'utf8',
    );
    expect(mainManifest).not.toContain('REQUEST_INSTALL_PACKAGES');
    expect(mainManifest).not.toContain('UpdateFileProvider');
    expect(mainManifest).toContain('com.google.firebase.messaging.default_notification_channel_id');
    expect(mainManifest).toContain('insiderview_price_alerts');
    expect(nativePlugin).toMatch(/public void load\(\)[\s\S]*ensureAlertNotificationChannel\(/);
    expect(playManifest).not.toContain('REQUEST_INSTALL_PACKAGES');
    expect(directManifest).toContain('REQUEST_INSTALL_PACKAGES');
    expect(directManifest).toContain('UpdateFileProvider');
    expect(buildGradle).toContain('flavorDimensions += "distribution"');
    expect(buildGradle).toContain('ALLOW_SELF_UPDATE');
  });
});
