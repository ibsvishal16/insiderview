import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import workerEntry, { handleWorkerRequest } from '../../../cloudflare/worker/src/index';
import { isTrustedGithubAssetUrl, parseSha256FromSumsText } from '../../../cloudflare/worker/src/latestRelease';
import {
  consumeAndVerifyIntegrityNonce,
  issueIntegrityChallengeNonce,
  pruneSecurityTables,
  resetPlayIntegrityOAuthCacheForTest,
  verifyPlayIntegrityRequest,
} from '../../../cloudflare/worker/src/sessionSecurity';
import type { D1DatabaseLike, D1PreparedStatementLike, WorkerEnv } from '../../../cloudflare/worker/src/types';
import {
  checkForMobileAppUpdate,
  parseApkSha256FromSums,
  resolveExpectedApkSha256,
  shouldReplaceDiscoveredUpdate,
  type MobileUpdateCheckResult,
} from '../mobileAppUpdater';
import {
  buildPlayIntegrityAttestationHeaders,
  downloadAndInstallNativeApk,
  getNativeDeviceIntegrityStatus,
  installCachedNativeApk,
  requestNativePlayIntegrityToken,
  resetPlayIntegrityClientCacheForTest,
  setNativeScreenPrivacy,
} from '../mobileNativeBridge';
import { MobileBrokerConnectModal } from '../MobileBrokerConnectModal';
import { MobileCoinDcxConnectModal } from '../MobileCoinDcxConnectModal';
import { MobileCoinDcxLivePanel } from '../MobileCoinDcxLivePanel';
import { MobileMenuScreen, type MobilePalette } from '../MobileScreens';

function createRealSqliteD1(): { db: D1DatabaseLike; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  for (const mig of [
    '0001_init.sql',
    '0002_ohlc_hot_buffer.sql',
    '0003_auth_otp_and_oauth.sql',
    '0004_telemetry_and_push.sql',
    '0005_fyers_token_cache.sql',
    '0006_user_broker_connections.sql',
    '0007_tier1_security.sql',
    '0008_tier2_security.sql',
  ]) {
    const sql = fs.readFileSync(path.resolve(process.cwd(), 'cloudflare/worker/migrations', mig), 'utf-8');
    raw.exec(sql);
  }
  const db: D1DatabaseLike = {
    prepare(query: string): D1PreparedStatementLike {
      let bound: unknown[] = [];
      const stmt: D1PreparedStatementLike = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
          const row = raw.prepare(query).get(...(bound as never[])) as Record<string, unknown> | undefined;
          if (!row) return null;
          if (colName) return (row[colName] as T) ?? null;
          return row as T;
        },
        async all<T = Record<string, unknown>>() {
          const results = raw.prepare(query).all(...(bound as never[])) as T[];
          return { results, success: true };
        },
        async run() {
          const info = raw.prepare(query).run(...(bound as never[]));
          return { success: true, meta: { changes: Number(info.changes ?? 0) } };
        },
      };
      return stmt;
    },
    async batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]> {
      const out: T[] = [];
      for (const s of statements) out.push((await s.run()) as T);
      return out;
    },
  };
  return { db, raw };
}

async function generateTestServiceAccountJson(): Promise<string> {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey));
  const b64 = Buffer.from(pkcs8).toString('base64').replace(/(.{64})/g, '$1\n');
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
  return JSON.stringify({
    client_email: 'integrity-verifier@insiderview-test.iam.gserviceaccount.com',
    private_key: pem,
    token_uri: 'https://oauth2.googleapis.com/token',
  });
}

const TEST_PALETTE: MobilePalette = {
  bg: '#0B0F19',
  surface: '#111827',
  surfaceAlt: '#1F2937',
  inputBg: '#0F172A',
  border: '#1F2937',
  borderStrong: '#334155',
  text: '#E2E8F0',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#3B82F6',
  accentSoft: 'rgba(59,130,246,0.14)',
  accentText: '#60A5FA',
  green: '#10B981',
  red: '#EF4444',
  legendBg: 'rgba(15,23,42,0.85)',
};

const WORKER_ORIGIN = 'https://insiderview-cloud-sync.insiderview-app.workers.dev';
const TEST_SECRET = 'tier2-security-test-secret-0123456789abcdef';
const VALID_APK_SHA = 'a'.repeat(64);
const VALID_DEBUG_APK_SHA = 'c'.repeat(64);
const VALID_EXE_SHA = 'b'.repeat(64);

describe('Tier 2 Anti-Tamper & Banking-Grade Mobile Security (Audited)', () => {
  afterEach(() => {
    delete (window as unknown as { Capacitor?: unknown }).Capacitor;
    resetPlayIntegrityOAuthCacheForTest();
    resetPlayIntegrityClientCacheForTest();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('parses GNU/BSD SHA256SUMS accurately, refuses wrong-file collisions, preserves D1 sha256 on transient failures, and heals late checksums', async () => {
    const sumsText = [
      `${VALID_EXE_SHA}  *./dist/Insiderview.Desktop.Setup.0.2.0-beta.40.exe`,
      `${VALID_DEBUG_APK_SHA}  Insiderview-Mobile-0.2.0-beta.40-debug.apk`,
      `SHA256 (Insiderview-Mobile-0.2.0-beta.40.apk) = ${VALID_APK_SHA.toUpperCase()}`,
    ].join('\r\n');

    expect(parseSha256FromSumsText(sumsText, 'Insiderview-Mobile-0.2.0-beta.40.apk')).toBe(VALID_APK_SHA);
    expect(parseApkSha256FromSums(sumsText, 'Insiderview-Mobile-0.2.0-beta.40.apk')).toBe(VALID_APK_SHA);
    // Must NEVER substitute an unrelated APK hash when explicit targetFileName does not match!
    expect(parseSha256FromSumsText(`${VALID_DEBUG_APK_SHA}  app-debug.apk`, 'Insiderview-Mobile-0.2.0-beta.40.apk')).toBeNull();
    expect(parseApkSha256FromSums(`${VALID_DEBUG_APK_SHA}  app-debug.apk`, 'Insiderview-Mobile-0.2.0-beta.40.apk')).toBeNull();
    // Bare 64-hex must be rejected when targetFileName is specified without allowBareHex
    expect(parseSha256FromSumsText(VALID_EXE_SHA, 'Insiderview-Mobile-0.2.0-beta.40.apk')).toBeNull();

    const releasePayload = [
      {
        tag_name: 'v0.2.0-beta.40',
        name: 'Insiderview v0.2.0-beta.40',
        body: 'Tier 2 Audited Hardening',
        published_at: '2026-12-17T10:00:00Z',
        html_url: 'https://github.com/ibsvishal16/insiderview/releases/tag/v0.2.0-beta.40',
        draft: false,
        prerelease: true,
        assets: [
          // Debug APK and .exe.sha256 listed BEFORE release APK & SHA256SUMS.txt to prove asset selector ignores traps
          {
            name: 'Insiderview.Desktop.Setup.0.2.0-beta.40.exe.sha256',
            size: 64,
            browser_download_url:
              'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.40/Insiderview.Desktop.Setup.0.2.0-beta.40.exe.sha256',
          },
          {
            name: 'Insiderview-Mobile-0.2.0-beta.40-debug.apk',
            size: 14_000_000,
            browser_download_url:
              'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.40/Insiderview-Mobile-0.2.0-beta.40-debug.apk',
          },
          {
            name: 'Insiderview-Mobile-0.2.0-beta.40.apk',
            size: 12_400_000,
            browser_download_url:
              'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.40/Insiderview-Mobile-0.2.0-beta.40.apk',
          },
          {
            name: 'SHA256SUMS.txt',
            size: 210,
            browser_download_url:
              'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.40/SHA256SUMS.txt',
          },
        ],
      },
    ];

    const { db } = createRealSqliteD1();
    const env = { DB: db, JWT_SECRET: TEST_SECRET } as WorkerEnv;

    // 1. Late SHA256SUMS.txt upload: first fetch gets 404 on SHA256SUMS.txt -> shorter 5s cache header
    let shaAvailable = false;
    const mockFetch = async (input: string) => {
      if (input.includes('SHA256SUMS.txt')) {
        if (!shaAvailable) return new Response('not yet', { status: 404 });
        return new Response(sumsText, { status: 200, headers: { 'Content-Type': 'text/plain' } });
      }
      return new Response(JSON.stringify(releasePayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const firstRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/app/latest-release?platform=android`),
      env,
      mockFetch,
    );
    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get('Cache-Control')).toContain('max-age=5');
    const firstJson = (await firstRes.json()) as {
      android: { fileName: string; sha256?: string | null; sha256Url?: string | null };
    };
    expect(firstJson.android.fileName).toBe('Insiderview-Mobile-0.2.0-beta.40.apk');
    expect(firstJson.android.sha256Url).toContain('SHA256SUMS.txt');
    expect(firstJson.android.sha256 ?? null).toBeNull();

    // 2. SHA256SUMS.txt appears -> heals & caches verified sha256 with 30s TTL
    shaAvailable = true;
    const healedRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/app/latest-release?platform=android`),
      env,
      mockFetch,
    );
    expect(healedRes.headers.get('Cache-Control')).toContain('max-age=30');
    const healedJson = (await healedRes.json()) as { android: { sha256?: string } };
    expect(healedJson.android.sha256).toBe(VALID_APK_SHA);

    // 3. Subsequent transient SHA256SUMS.txt failure MUST preserve previously verified D1 sha256!
    shaAvailable = false;
    const preservedRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/app/latest-release?platform=android`),
      env,
      mockFetch,
    );
    const preservedJson = (await preservedRes.json()) as { android: { sha256?: string } };
    expect(preservedJson.android.sha256).toBe(VALID_APK_SHA);

    // 4. Mobile updater requests ?platform=android, blocks hop-0 CDN / evil SHA256 URLs, and forwards sha256Url natively
    let seenEdgeUrl = '';
    const upd = await checkForMobileAppUpdate({
      currentVersion: '0.2.0-beta.39',
      serverUrl: WORKER_ORIGIN,
      fetchImpl: async (u) => {
        seenEdgeUrl = String(u);
        return new Response(JSON.stringify(healedJson), { status: 200 });
      },
    });
    expect(seenEdgeUrl).toContain('platform=android');
    expect(upd.status).toBe('update-available');
    expect(upd.apkSha256).toBe(VALID_APK_SHA);
    expect(await resolveExpectedApkSha256(upd)).toBe(VALID_APK_SHA);

    // shouldReplaceDiscoveredUpdate MUST NOT erase verified apkSha256 on same-version fallback or null version
    expect(
      shouldReplaceDiscoveredUpdate(upd, { ...upd, apkSha256: null }),
    ).toBe(false);
    expect(
      shouldReplaceDiscoveredUpdate(upd, { ...upd, latestVersion: null } as MobileUpdateCheckResult),
    ).toBe(false);

    // Untrusted / hop-0 CDN / userinfo / port SHA256 URLs are rejected without fetching
    const evilFetch = vi.fn();
    for (const badUrl of [
      'https://evil-cdn.attacker.example/SHA256SUMS.txt',
      'https://objects.githubusercontent.com/attacker/SHA256SUMS.txt',
      'https://user@github.com/ibsvishal16/insiderview/releases/download/v1/SHA256SUMS.txt',
      'https://github.com:8443/ibsvishal16/insiderview/releases/download/v1/SHA256SUMS.txt',
      'https://github.com/ibsvishal16/insiderview/releases/download/v1/../../evil/SHA256SUMS.txt',
    ]) {
      const r = await resolveExpectedApkSha256(
        { ...upd, apkSha256: null, apkSha256Url: badUrl },
        evilFetch as unknown as typeof fetch,
      );
      expect(r).toBeNull();
    }
    expect(evilFetch).not.toHaveBeenCalled();

    // Native bridge forwards sha256Url & apkFileName for CORS-free native fallback
    const downloadSpy = vi.fn().mockResolvedValue({ ok: true, stage: 'installing', downloadedBytes: 12_400_000 });
    const cachedSpy = vi.fn().mockResolvedValue({ ok: true, stage: 'installing' });
    const privacySpy = vi.fn().mockResolvedValue({ ok: true, enabled: true, recentsBlocked: true });
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        InsiderviewNative: {
          downloadAndInstallUpdate: downloadSpy,
          installCachedUpdate: cachedSpy,
          setScreenPrivacy: privacySpy,
        },
      },
    };
    await downloadAndInstallNativeApk(upd.apkDownloadUrl!, upd.latestVersion!, VALID_APK_SHA, {
      sha256Url: upd.apkSha256Url,
      apkFileName: upd.apkFileName,
    });
    expect(downloadSpy).toHaveBeenCalledWith({
      url: upd.apkDownloadUrl,
      version: '0.2.0-beta.40',
      expectedSha256: VALID_APK_SHA,
      sha256Url: upd.apkSha256Url,
      apkFileName: upd.apkFileName,
    });
    await installCachedNativeApk('0.2.0-beta.40', VALID_APK_SHA, {
      sha256Url: upd.apkSha256Url,
      apkFileName: upd.apkFileName,
    });
    expect(cachedSpy).toHaveBeenCalledWith({
      version: '0.2.0-beta.40',
      expectedSha256: VALID_APK_SHA,
      sha256Url: upd.apkSha256Url,
      apkFileName: upd.apkFileName,
    });
    await setNativeScreenPrivacy(false, true);
    expect(privacySpy).toHaveBeenCalledWith({ enabled: false, recentsBlocked: true });
  });

  it('verifies all Android native Tier 2 audit hardenings (Manifest <queries>, AOSP signer fix, BuildConfig.DEBUG, ProGuard, TLS pins)', () => {
    const manifest = fs.readFileSync(
      path.resolve(process.cwd(), 'android/app/src/main/AndroidManifest.xml'),
      'utf-8',
    );
    expect(manifest).toContain('<queries>');
    expect(manifest).toContain('com.android.vending');
    expect(manifest).toContain('com.google.android.play.core.integrityservice.BIND_INTEGRITY_SERVICE');
    expect(manifest).toContain('com.topjohnwu.magisk');
    expect(manifest).toContain('me.weishu.kernelsu');

    const javaSource = fs.readFileSync(
      path.resolve(process.cwd(), 'android/app/src/main/java/com/insiderview/mobile/InsiderviewNativePlugin.java'),
      'utf-8',
    );
    expect(javaSource).not.toContain('lower.endsWith(".githubusercontent.com")');
    expect(javaSource).not.toContain('lowerRaw.contains("%2f")');
    expect(javaSource).toContain('lowerOriginAndPath.contains("%2f")');
    expect(javaSource).toContain('"release-assets.githubusercontent.com"');
    expect(javaSource).toContain('"objects.githubusercontent.com"');
    expect(javaSource).toContain('"github-releases.githubusercontent.com"');
    expect(javaSource).toContain('GET_SIGNING_CERTIFICATES | (long) PackageManager.GET_SIGNATURES');
    expect(javaSource).toContain('parseTrustedUpdateUri');
    expect(javaSource).toContain('MAX_VALID_APK_BYTES');
    expect(javaSource).toContain('!BuildConfig.DEBUG');
    expect(javaSource).toContain('EXPECTED_RELEASE_SIGNING_CERT_SHA256');
    expect(javaSource).toContain('manifest_debuggable_tampered');
    expect(javaSource).toContain('integrityExecutor');
    expect(javaSource).toContain('setRecentsScreenshotEnabled');
    // Must use precise hooking signatures (never bare "gadget" or "substrate" that cause stock-ROM false positives!)
    expect(javaSource).toContain('"frida-gadget"');
    expect(javaSource).toContain('"libsubstrate.so"');
    expect(javaSource).not.toContain('"gadget",');
    expect(javaSource).not.toContain('"substrate",');

    const mainActivity = fs.readFileSync(
      path.resolve(process.cwd(), 'android/app/src/main/java/com/insiderview/mobile/MainActivity.java'),
      'utf-8',
    );
    expect(mainActivity).toContain('applyColdStartScreenPrivacy');
    expect(mainActivity).toContain('if (!BuildConfig.DEBUG)');

    const proguard = fs.readFileSync(
      path.resolve(process.cwd(), 'android/app/proguard-rules.pro'),
      'utf-8',
    );
    expect(proguard).not.toContain('-keep class com.insiderview.mobile.InsiderviewNativePlugin { *; }');
    expect(proguard).toContain('PlayCoreDialogWrapperActivity');

    const xml = fs.readFileSync(
      path.resolve(process.cwd(), 'android/app/src/main/res/xml/network_security_config.xml'),
      'utf-8',
    );
    expect(xml).toContain('cleartextTrafficPermitted="false"');
    expect(xml).toContain('insiderview-cloud-sync.insiderview-app.workers.dev');
    expect(xml).not.toContain('<certificates src="user"');

    const expMatch = /<pin-set\s+expiration="(\d{4}-\d{2}-\d{2})">/.exec(xml);
    expect(expMatch).not.toBeNull();
    expect(new Date(expMatch![1]).getTime()).toBeGreaterThan(Date.now());

    const pins = Array.from(xml.matchAll(/<pin\s+digest="SHA-256">([A-Za-z0-9+/=]+)<\/pin>/g)).map((m) => m[1]);
    expect(pins.length).toBeGreaterThanOrEqual(12);
    expect(pins).toContain('C5+lpZ7tcVwmwQIMcRtPbsQtWLABXhQzejna0wHFr8M='); // ISRG Root X1
    expect(pins).toContain('diGVwiVYbubAI3RW4hB9xU8e/CH2GnkuvVFZE8zmgzI='); // ISRG Root X2
    expect(pins).toContain('hxqRlPTu1bMS/0DITB1SSu0vd4u/8l8TjPgfaAp63Gc='); // GTS Root R1
    expect(pins).toContain('QXnt2YHvdHR3tJYmQIr0Paosp6t/nggsEGD4QJZ3Q0g='); // GTS Root R3
    expect(pins).toContain('x4QzPSC810K5/cMjb05Qm4k3Bw5zBn4lTdO/nEW/Td4='); // USERTrust RSA
    for (const pin of pins) {
      expect(Buffer.from(pin, 'base64').length).toBe(32);
    }
  });

  it('allows signed GitHub CDN %2F query redirects, heals SHA-256 across 302 redirects, and proxies zero-redirect APK/SHA-256 safely', async () => {
    const signedCdnShaRedirect =
      'https://release-assets.githubusercontent.com/github-production-release-asset/1476573444/188cd095-976d-4403-b425-00743bbda6c1?sp=r&sv=2018-11-09&sig=eJD9uIxBormXictWcMp%2F8wVJVE79uYW2X6mNSFdq6Pc%3D&response-content-disposition=attachment%3B%20filename%3DSHA256SUMS.txt&response-content-type=application%2Foctet-stream';
    const signedCdnApkRedirect =
      'https://release-assets.githubusercontent.com/github-production-release-asset/1476573444/0d542e5a-e7dd-4c1a-a69e-3411cc443d68?sp=r&sig=ANhJ1ggzHFkCNGIxLZlDs4GkLvevMuUgRvxzPNzmqio%3D&response-content-type=application%2Fvnd.android.package-archive';

    // Redirect hop MUST allow %2F in signed SAS query params while blocking hop-0 CDN & encoded path traversal
    expect(isTrustedGithubAssetUrl(signedCdnShaRedirect, 'ibsvishal16', 'insiderview', true)).toBe(true);
    expect(isTrustedGithubAssetUrl(signedCdnApkRedirect, 'ibsvishal16', 'insiderview', true)).toBe(true);
    expect(isTrustedGithubAssetUrl(signedCdnApkRedirect, 'ibsvishal16', 'insiderview', false)).toBe(false);
    expect(
      isTrustedGithubAssetUrl(
        'https://release-assets.githubusercontent.com/path%2Ftraversal/file.apk?ok=1',
        'ibsvishal16',
        'insiderview',
        true,
      ),
    ).toBe(false);
    expect(
      isTrustedGithubAssetUrl(
        'https://github.com/ibsvishal16/insiderview/releases/download/v1/%2e%2e/evil.apk',
        'ibsvishal16',
        'insiderview',
        false,
      ),
    ).toBe(false);

    // Client resolveExpectedApkSha256 permits %2F in query string but rejects %2F in path
    expect(
      await resolveExpectedApkSha256(
        {
          status: 'update-available',
          currentVersion: '0.2.0-beta.41',
          latestVersion: '0.2.0-beta.42',
          tagName: 'v0.2.0-beta.42',
          apkDownloadUrl: 'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.42/Insiderview-Mobile-0.2.0-beta.42.apk',
          apkFileName: 'Insiderview-Mobile-0.2.0-beta.42.apk',
          apkSizeBytes: 1_680_000,
          apkSha256: null,
          apkSha256Url:
            'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.42/SHA256SUMS.txt?sig=a%2Fb',
          releaseUrl: null,
          releaseNotes: null,
          publishedAt: null,
          checkedAtIso: new Date().toISOString(),
          error: null,
        },
        (async () =>
          new Response(`${VALID_APK_SHA}  Insiderview-Mobile-0.2.0-beta.42.apk\n`, {
            status: 200,
          })) as unknown as typeof fetch,
      ),
    ).toBe(VALID_APK_SHA);

    const { db } = createRealSqliteD1();
    const env = { DB: db, JWT_SECRET: TEST_SECRET } as WorkerEnv;
    const ghReleases = [
      {
        tag_name: 'v0.2.0-beta.42',
        name: 'Insiderview v0.2.0-beta.42',
        draft: false,
        prerelease: true,
        assets: [
          {
            name: 'Insiderview-Mobile-0.2.0-beta.42.apk',
            size: 1_680_000,
            browser_download_url:
              'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.42/Insiderview-Mobile-0.2.0-beta.42.apk',
          },
          {
            name: 'SHA256SUMS.txt',
            size: 210,
            browser_download_url:
              'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.42/SHA256SUMS.txt',
          },
        ],
      },
    ];
    const mockFetch = async (input: string) => {
      if (input === 'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.42/SHA256SUMS.txt') {
        return new Response(null, { status: 302, headers: { Location: signedCdnShaRedirect } });
      }
      if (input === signedCdnShaRedirect) {
        return new Response(`${VALID_APK_SHA}  Insiderview-Mobile-0.2.0-beta.42.apk\n`, { status: 200 });
      }
      if (input === 'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.42/Insiderview-Mobile-0.2.0-beta.42.apk') {
        return new Response(null, { status: 302, headers: { Location: signedCdnApkRedirect } });
      }
      if (input === signedCdnApkRedirect) {
        return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
          status: 200,
          headers: { 'Content-Length': '4', 'Content-Type': 'application/vnd.android.package-archive' },
        });
      }
      return new Response(JSON.stringify(ghReleases), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    // Production Workers origin exposes zero-redirect URLs + embedded SHA-256 hydrated through 302 CDN redirect
    const latestRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/app/latest-release?platform=android`),
      env,
      mockFetch,
    );
    expect(latestRes.status).toBe(200);
    const latestJson = (await latestRes.json()) as {
      android: { downloadUrl: string; sha256?: string | null; sha256Url?: string | null };
    };
    expect(latestJson.android.sha256).toBe(VALID_APK_SHA);
    expect(latestJson.android.downloadUrl).toBe(
      `${WORKER_ORIGIN}/api/app/android-apk?tag=v0.2.0-beta.42&file=Insiderview-Mobile-0.2.0-beta.42.apk`,
    );
    expect(latestJson.android.sha256Url).toBe(
      `${WORKER_ORIGIN}/api/app/android-sha256?tag=v0.2.0-beta.42&asset=SHA256SUMS.txt`,
    );

    const apkRes = await handleWorkerRequest(new Request(latestJson.android.downloadUrl), env, mockFetch);
    expect(apkRes.status).toBe(200);
    expect(apkRes.headers.get('Content-Type')).toBe('application/vnd.android.package-archive');
    expect(apkRes.headers.get('Content-Length')).toBe('4');
    const apkBytes = new Uint8Array(await apkRes.arrayBuffer());
    expect(Array.from(apkBytes)).toEqual([0x50, 0x4b, 0x03, 0x04]);

    const shaRes = await handleWorkerRequest(new Request(latestJson.android.sha256Url!), env, mockFetch);
    expect(shaRes.status).toBe(200);
    expect(await shaRes.text()).toContain(VALID_APK_SHA);

    // Tampered tag or APK filename must be rejected cleanly with 400
    const badTag = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/app/android-apk?tag=v1/../../evil&file=evil.apk`),
      env,
      mockFetch,
    );
    expect(badTag.status).toBe(400);
    const badFile = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/app/android-apk?tag=v0.2.0-beta.42&file=evil.apk`),
      env,
      mockFetch,
    );
    expect(badFile.status).toBe(400);

    const mobileAppSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/mobile/MobileApp.tsx'), 'utf-8');
    expect(mobileAppSrc).toContain('mobile-update-browser-btn');
  });

  it('enforces full Play Integrity verification matrix (real RS256 OAuth, cert pinning, licensing, purpose binding, 401 retry, and fail-closed nonces)', async () => {
    const { db, raw } = createRealSqliteD1();
    const saJson = await generateTestServiceAccountJson();
    const pinnedCertHex = '11'.repeat(32);
    const pinnedCertB64Url = Buffer.from(pinnedCertHex, 'hex')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');

    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: TEST_SECRET,
      JWT_ISSUER: 'insiderview-cloud',
      PLAY_INTEGRITY_ENABLED: 'true',
      PLAY_INTEGRITY_REQUIRE_ALL: 'true',
      PLAY_INTEGRITY_PACKAGE_NAME: 'com.insiderview.mobile',
      PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER: '123456789012',
      PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON: saJson,
      PLAY_INTEGRITY_CERT_SHA256: pinnedCertHex,
      PLAY_INTEGRITY_REQUIRE_LICENSED: 'true',
    };

    const regRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.20' },
        body: JSON.stringify({ email: 'tier2-full@insiderview.in', password: 'StrongPassword#2026' }),
      }),
      env,
    );
    expect(regRes.status).toBe(201);
    const { token, user } = (await regRes.json()) as { token: string; user: { id: string } };

    // 1. PLAY_INTEGRITY_REQUIRE_ALL='true' blocks spoofing X-Client-Platform: web or omitting headers!
    const spoofedPlatform = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/coindcx/order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Client-Platform': 'web',
        },
        body: JSON.stringify({ marketType: 'FUTURES', symbol: 'BTCUSDT', side: 'BUY', orderType: 'MARKET', quantity: 1 }),
      }),
      env,
    );
    expect(spoofedPlatform.status).toBe(403);

    // 2. Purpose-bound nonce issued for /api/coindcx/connect CANNOT be replayed on /api/coindcx/order
    const connectNonceRes = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/api/security/integrity/nonce`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ purpose: '/api/coindcx/connect' }),
      }),
      env,
    );
    expect(connectNonceRes.status).toBe(200);
    const connectNonce = ((await connectNonceRes.json()) as { nonce: string }).nonce;
    const crossEndpointCheck = await consumeAndVerifyIntegrityNonce(
      env,
      connectNonce,
      user.id,
      TEST_SECRET,
      Date.now(),
      '/api/coindcx/order',
    );
    expect(crossEndpointCheck.ok).toBe(false);

    // 3. Full RS256 OAuth + decodeIntegrityToken verification with 401 token eviction & retry!
    let oauthCalls = 0;
    let decodeCalls = 0;
    let simulateFirst401 = true;
    let verdictOverrides: Record<string, unknown> = {};
    const mockGoogleFetch = async (input: string) => {
      if (input.includes('oauth2.googleapis.com/token')) {
        oauthCalls += 1;
        return new Response(
          JSON.stringify({ access_token: `goog-tok-${oauthCalls}`, expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (input.includes(':decodeIntegrityToken')) {
        decodeCalls += 1;
        if (simulateFirst401) {
          simulateFirst401 = false;
          return new Response('unauthorized', { status: 401 });
        }
        return new Response(
          JSON.stringify({
            tokenPayloadExternal: {
              requestDetails: {
                requestPackageName: 'com.insiderview.mobile',
                nonce: verdictOverrides.nonce,
                timestampMillis: verdictOverrides.timestampMillis ?? Date.now(),
              },
              appIntegrity: {
                appRecognitionVerdict: verdictOverrides.appRecognitionVerdict ?? 'PLAY_RECOGNIZED',
                packageName: 'com.insiderview.mobile',
                certificateSha256Digest: verdictOverrides.certificateSha256Digest ?? [pinnedCertB64Url],
              },
              deviceIntegrity: {
                deviceRecognitionVerdict: verdictOverrides.deviceRecognitionVerdict ?? ['MEETS_DEVICE_INTEGRITY'],
              },
              accountDetails: {
                appLicensingVerdict: verdictOverrides.appLicensingVerdict ?? 'LICENSED',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('unexpected', { status: 404 });
    };

    const goodChallenge = await issueIntegrityChallengeNonce(env, user.id, TEST_SECRET, Date.now(), '/api/coindcx/order');
    verdictOverrides = { nonce: goodChallenge.nonce };
    const verifiedOk = await verifyPlayIntegrityRequest(
      new Request(`${WORKER_ORIGIN}/api/coindcx/order`, {
        method: 'POST',
        headers: {
          'X-Client-Platform': 'android-play',
          'X-Integrity-Nonce': goodChallenge.nonce,
          'X-Integrity-Token': 'eyJ.valid-play-token',
        },
      }),
      env,
      user.id,
      TEST_SECRET,
      mockGoogleFetch,
      Date.now(),
      '/api/coindcx/order',
    );
    expect(verifiedOk.ok).toBe(true);
    expect(verifiedOk.enforced).toBe(true);
    expect(oauthCalls).toBe(2); // Evicted stale OAuth token on 401 & refreshed once!
    expect(decodeCalls).toBe(2);

    // 4. Reject tampered certificate digest, unlicensed binary, MEETS_BASIC_INTEGRITY-only, and future timestamp!
    const rejectionCases = [
      { label: 'cert mismatch', overrides: { certificateSha256Digest: ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'] } },
      { label: 'unlicensed', overrides: { appLicensingVerdict: 'UNLICENSED' } },
      { label: 'basic only', overrides: { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'] } },
      { label: 'unrecognized app', overrides: { appRecognitionVerdict: 'UNRECOGNIZED_VERSION' } },
      { label: 'future timestamp', overrides: { timestampMillis: Date.now() + 5 * 60_000 } },
    ];
    for (const tc of rejectionCases) {
      const ch = await issueIntegrityChallengeNonce(env, user.id, TEST_SECRET, Date.now(), '/api/coindcx/order');
      verdictOverrides = { nonce: ch.nonce, ...tc.overrides };
      const res = await verifyPlayIntegrityRequest(
        new Request(`${WORKER_ORIGIN}/api/coindcx/order`, {
          method: 'POST',
          headers: {
            'X-Client-Platform': 'android-play',
            'X-Integrity-Nonce': ch.nonce,
            'X-Integrity-Token': 'eyJ.test',
          },
        }),
        env,
        user.id,
        TEST_SECRET,
        mockGoogleFetch,
        Date.now(),
        '/api/coindcx/order',
      );
      expect(res.ok, `Expected rejection for ${tc.label}`).toBe(false);
      expect(res.status, `Expected 403 for ${tc.label}`).toBe(403);
    }

    // 5. Fail-closed single-use nonce consumption when D1 returns missing meta.changes or missing table
    const brokenDb: D1DatabaseLike = {
      prepare() {
        const stmt: D1PreparedStatementLike = {
          bind() {
            return stmt;
          },
          async first() {
            return null;
          },
          async all() {
            return { results: [], success: true };
          },
          async run() {
            return { success: true }; // missing meta.changes!
          },
        };
        return stmt;
      },
      async batch() {
        return [];
      },
    };
    const chForBroken = await issueIntegrityChallengeNonce(env, user.id, TEST_SECRET);
    const brokenRes = await consumeAndVerifyIntegrityNonce(
      { ...env, DB: brokenDb },
      chForBroken.nonce,
      user.id,
      TEST_SECRET,
    );
    expect(brokenRes.ok).toBe(false);

    // 6. pruneSecurityTables deletes used nonces cleanly
    await pruneSecurityTables(env, Date.now());
    const remainingUsed = raw
      .prepare('SELECT COUNT(*) as c FROM security_integrity_nonces WHERE used_at_ms IS NOT NULL')
      .get() as { c: number };
    expect(remainingUsed.c).toBe(0);

    // 7. Edge cache wrapper never caches POST /api/security/integrity/nonce
    const directRes = await workerEntry.fetch(
      new Request(`${WORKER_ORIGIN}/api/security/integrity/nonce`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(directRes.status).toBe(200);
    expect(directRes.headers.get('Cache-Control')).toBe('no-store');
  });

  it('wires client-side Play Integrity attestation headers, fails closed on native probe errors, and blocks CoinDCX/Broker UI on compromised devices', async () => {
    // 1. End-to-end client Play Integrity header builder
    const piTokenSpy = vi.fn().mockResolvedValue({ ok: true, available: true, token: 'pi-signed-token-xyz' });
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        InsiderviewNative: {
          getRuntimeDiagnostics: vi.fn().mockResolvedValue({
            versionName: '0.2.0-beta.40',
            versionCode: 46,
            sdkInt: 35,
            manufacturer: 'Google',
            model: 'Pixel',
            isDebuggable: false,
            notificationsEnabled: true,
            hasFirebaseConfig: true,
            distributionChannel: 'play',
            allowSelfUpdate: false,
          }),
          requestPlayIntegrityToken: piTokenSpy,
        },
      },
    };

    const nonceFetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          nonce: 'A'.repeat(75),
          playIntegrityEnabled: true,
          cloudProjectNumber: '123456789012',
        }),
        { status: 200 },
      ),
    );
    const headers = await buildPlayIntegrityAttestationHeaders(
      WORKER_ORIGIN,
      'jwt-token-123',
      '/api/coindcx/order',
      nonceFetchSpy as unknown as typeof fetch,
    );
    expect(headers['X-Client-Platform']).toBe('android-play');
    expect(headers['X-Integrity-Nonce']).toBe('A'.repeat(75));
    expect(headers['X-Integrity-Token']).toBe('pi-signed-token-xyz');
    expect(piTokenSpy).toHaveBeenCalledWith({
      nonce: 'A'.repeat(75),
      cloudProjectNumber: '123456789012',
    });

    // 2. Native probe throwing an exception MUST fail closed (ok: false)
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        InsiderviewNative: {
          getDeviceIntegrityStatus: vi.fn().mockRejectedValue(new Error('hooked crash')),
        },
      },
    };
    const crashedIntegrity = await getNativeDeviceIntegrityStatus();
    expect(crashedIntegrity.ok).toBe(false);
    expect(crashedIntegrity.reasons).toContain('integrity_probe_error');

    // Graceful fallback when requestPlayIntegrityToken plugin method is unavailable
    const piRes = await requestNativePlayIntegrityToken('a'.repeat(32));
    expect(piRes.ok).toBe(false);
    expect(piRes.available).toBe(false);

    // 3. Compromised device blocks CoinDCX Connect modal, Broker Connect modal, and shows banner on Live Panel + Menu
    const blockedStatus = {
      ok: true,
      isNative: true,
      compromised: true,
      liveTradingBlocked: true,
      riskLevel: 'blocked' as const,
      reasons: ['root_detected', 'hooking_framework_detected'],
      isRooted: true,
      isHookDetected: true,
      isDebuggerAttached: false,
      isRepackaged: false,
      isDebuggable: false,
      isEmulator: false,
      packageName: 'com.insiderview.mobile',
      signingCertSha256: 'deadbeef',
      distributionChannel: 'direct',
      playIntegrityAvailable: false,
    };

    const fetchSpy = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, connections: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    const { unmount: unmountCdx } = render(
      <MobileCoinDcxConnectModal
        open
        palette={TEST_PALETTE}
        workerUrl={WORKER_ORIGIN}
        authToken="jwt-token-123"
        status={null}
        deviceIntegrityBlocked
        deviceIntegrityReasons={blockedStatus.reasons}
        onUpdated={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('mobile-coindcx-integrity-block-banner')).toBeTruthy();
    unmountCdx();

    const { unmount: unmountBroker } = render(
      <MobileBrokerConnectModal
        open
        brokerId="fyers"
        palette={TEST_PALETTE}
        workerUrl={WORKER_ORIGIN}
        authToken="jwt-token-123"
        connection={null}
        deviceIntegrityBlocked
        deviceIntegrityReasons={blockedStatus.reasons}
        onUpdated={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('mobile-broker-integrity-block-banner')).toBeTruthy();
    unmountBroker();

    const { unmount: unmountLive } = render(
      <MobileCoinDcxLivePanel
        palette={TEST_PALETTE}
        isSignedIn
        status={{
          connected: true,
          verified: true,
          maskedKey: 'cdx***123',
          clientLabel: 'Trader',
          defaultMarginCurrency: 'INR',
          defaultLeverage: 5,
          defaultMarginMode: 'isolated',
          connectedAtMs: Date.now(),
          updatedAtMs: Date.now(),
        }}
        account={null}
        loading={false}
        deviceIntegrityBlocked
        deviceIntegrityReasons={blockedStatus.reasons}
        onRefresh={vi.fn()}
        onOpenConnectModal={vi.fn()}
        onExitPosition={vi.fn()}
        onCancelOrder={vi.fn()}
      />,
    );
    expect(screen.getByTestId('mobile-coindcx-live-integrity-banner')).toBeTruthy();
    unmountLive();

    const togglePrivacy = vi.fn();
    render(
      <MobileMenuScreen
        palette={TEST_PALETTE}
        cloudState={{
          serverUrl: WORKER_ORIGIN,
          token: 'jwt-token-123',
          refreshToken: 'ivrt_sample',
          user: { id: 'u1', email: 'trader@insiderview.in', displayName: 'Trader' },
          deviceId: 'dev_test_1',
          autoSyncEnabled: true,
          lastSyncedAtMs: Date.now(),
          lastSyncError: null,
          syncing: false,
          tombstones: {},
        }}
        theme="dark"
        onChangeTheme={vi.fn()}
        hapticsEnabled
        onToggleHaptics={vi.fn()}
        drawingsCount={0}
        indicatorsCount={0}
        alertsCount={0}
        favoritesCount={0}
        onSignOut={vi.fn()}
        hardwareKeystoreActive
        screenPrivacyEnabled
        onToggleScreenPrivacy={togglePrivacy}
        deviceIntegrity={blockedStatus}
      />,
    );
    expect(screen.getByTestId('mobile-menu-device-integrity-badge').textContent).toBe('BLOCKED');
    const privacyBtn = screen.getByTestId('mobile-menu-screen-privacy-toggle');
    fireEvent.click(privacyBtn);
    expect(togglePrivacy).toHaveBeenCalledTimes(1);
  });
});
