import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import { fetchEdgeFiiDii } from '../../cloudflare/worker/src/optionsScannerProxy';
import type { WorkerEnv } from '../../cloudflare/worker/src/types';
import { checkForMobileAppUpdate, shouldReplaceDiscoveredUpdate, type MobileUpdateCheckResult } from '../mobile/mobileAppUpdater';
import { OfflineUpdaterService } from '../../electron/updater';
import { compareAppSemver } from '../utils/appVersion';
// @ts-expect-error ESM release helper script
import { computeNextVersion, readCurrentVersions, syncAllPlatformVersions } from '../../scripts/release-all.mjs';

describe('Unified 3-Platform Release & Auto-Update System (Web + Desktop + Android)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insiderview-release-all-'));
    fs.mkdirSync(path.join(tempDir, 'android', 'app'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'public'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 'package.json'),
      JSON.stringify({ name: 'insiderview-desktop', version: '0.2.0-beta.4' }, null, 2),
      'utf8',
    );
    fs.writeFileSync(
      path.join(tempDir, 'android', 'app', 'build.gradle'),
      `android {\n  defaultConfig {\n    versionCode 10\n    versionName "0.2.0-beta.4"\n  }\n}\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(tempDir, 'public', 'sw.js'),
      `const CACHE_NAME = 'insiderview-web-shell-v26';\nconst ASSET_CACHE_NAME = 'insiderview-web-assets-v26';\n`,
      'utf8',
    );
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('compares pre-release semver numerically (beta.10 > beta.9) and computes next bumps accurately', () => {
    expect(compareAppSemver('0.2.0-beta.10', '0.2.0-beta.9')).toBeGreaterThan(0);
    expect(compareAppSemver('0.2.0', '0.2.0-beta.10')).toBeGreaterThan(0);
    expect(compareAppSemver('0.2.0-beta.4', '0.2.0-beta.4')).toBe(0);

    expect(computeNextVersion('0.2.0-beta.4', 'beta')).toBe('0.2.0-beta.5');
    expect(computeNextVersion('0.2.0-beta.9', 'beta')).toBe('0.2.0-beta.10');
    expect(computeNextVersion('0.2.0-beta.4', 'patch')).toBe('0.2.0');
    expect(computeNextVersion('0.2.0', 'patch')).toBe('0.2.1');
    expect(computeNextVersion('0.2.0', 'minor')).toBe('0.3.0');
    expect(computeNextVersion('0.2.0', 'major')).toBe('1.0.0');
  });

  it('atomically syncs package.json, Android build.gradle, and Web sw.js while respecting dry-run', () => {
    const dry = syncAllPlatformVersions('0.2.0-beta.5', { rootDir: tempDir, dryRun: true });
    expect(dry.next.packageVersion).toBe('0.2.0-beta.5');
    expect(dry.next.androidVersionCode).toBe(11);
    expect(dry.next.swCacheVersion).toBe(27);
    // Dry-run must NOT mutate files
    expect(readCurrentVersions(tempDir).packageVersion).toBe('0.2.0-beta.4');

    const applied = syncAllPlatformVersions('0.2.0-beta.5', { rootDir: tempDir, dryRun: false });
    expect(applied.dryRun).toBe(false);
    const after = readCurrentVersions(tempDir);
    expect(after.packageVersion).toBe('0.2.0-beta.5');
    expect(after.androidVersionName).toBe('0.2.0-beta.5');
    expect(after.androidVersionCode).toBe(11);
    expect(after.swCacheVersion).toBe(27);
  });

  it('serves unified Web + Windows + Android release metadata from Cloudflare Worker /api/app/latest-release', async () => {
    const mockFetch = async () =>
      new Response(
        JSON.stringify([
          {
            tag_name: 'v0.2.0-beta.5',
            name: 'Insiderview v0.2.0-beta.5',
            body: 'Candle continuity & unified 3-platform update support.',
            published_at: '2026-12-15T10:00:00Z',
            html_url: 'https://github.com/ibsvishal16/insiderview/releases/tag/v0.2.0-beta.5',
            draft: false,
            prerelease: true,
            assets: [
              {
                name: 'Insiderview.Desktop.Setup.0.2.0-beta.5.exe',
                size: 110_000_000,
                browser_download_url: 'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.5/Insiderview.Desktop.Setup.0.2.0-beta.5.exe',
              },
              {
                name: 'latest.yml',
                size: 420,
                browser_download_url: 'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.5/latest.yml',
              },
              {
                name: 'Insiderview-Mobile-0.2.0-beta.5.apk',
                size: 1_200_000,
                browser_download_url: 'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.5/Insiderview-Mobile-0.2.0-beta.5.apk',
              },
            ],
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const env = {
      DB: {} as WorkerEnv['DB'],
      JWT_SECRET: 'unit-test-secret',
      ALLOWED_ORIGINS: '*',
      WEB_APP_ORIGIN: 'https://insiderview-web.pages.dev',
    } as WorkerEnv;

    const res = await handleWorkerRequest(
      new Request('https://sync.test/api/app/latest-release'),
      env,
      mockFetch,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toContain('max-age=30');
    const json = (await res.json()) as {
      ok: boolean;
      version: string;
      windows: { fileName: string; downloadUrl: string; latestYmlUrl: string };
      android: { fileName: string; downloadUrl: string; sizeBytes: number };
      web: { url: string; version: string };
    };
    expect(json.ok).toBe(true);
    expect(json.version).toBe('0.2.0-beta.5');
    expect(json.windows.fileName).toContain('.exe');
    expect(json.windows.latestYmlUrl).toContain('latest.yml');
    expect(json.android.fileName).toBe('Insiderview-Mobile-0.2.0-beta.5.apk');
    expect(json.android.sizeBytes).toBe(1_200_000);
    expect(json.web.url).toBe('https://insiderview-web.pages.dev');
  });

  it('mobileAppUpdater detects newer APK via Edge and falls back cleanly to GitHub Releases', async () => {
    // 1. Edge primary path -> update available
    const edgeRes = await checkForMobileAppUpdate({
      currentVersion: '0.2.0-beta.4',
      serverUrl: 'https://edge.test',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            ok: true,
            tagName: 'v0.2.0-beta.5',
            version: '0.2.0-beta.5',
            android: {
              fileName: 'Insiderview-Mobile-0.2.0-beta.5.apk',
              downloadUrl: 'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.5/Insiderview-Mobile-0.2.0-beta.5.apk',
              sizeBytes: 1_250_000,
            },
          }),
          { status: 200 },
        ),
    });
    expect(edgeRes.status).toBe('update-available');
    expect(edgeRes.latestVersion).toBe('0.2.0-beta.5');
    expect(edgeRes.apkDownloadUrl).toContain('.apk');

    // 2. Edge fails -> falls back to GitHub Releases and reports up-to-date when on latest
    const ghFallback = await checkForMobileAppUpdate({
      currentVersion: '0.2.0-beta.5',
      serverUrl: 'https://edge.test',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes('edge.test')) {
          return new Response('Edge error', { status: 502 });
        }
        return new Response(
          JSON.stringify([
            {
              tag_name: 'v0.2.0-beta.5',
              draft: false,
              assets: [
                {
                  name: 'Insiderview-Mobile-0.2.0-beta.5.apk',
                  size: 1_250_000,
                  browser_download_url: 'https://example.com/app.apk',
                },
              ],
            },
          ]),
          { status: 200 },
        );
      },
    });
    expect(ghFallback.status).toBe('up-to-date');
    expect(ghFallback.latestVersion).toBe('0.2.0-beta.5');
  });

  it('selects highest numeric semver (beta.11 over beta.9) even when GitHub sorts prereleases lexicographically', async () => {
    const mockReleases = [
      {
        tag_name: 'v0.2.0-beta.9',
        draft: false,
        prerelease: true,
        assets: [{ name: 'Insiderview.Desktop.Setup.0.2.0-beta.9.exe', size: 110_000_000, browser_download_url: 'https://example.com/beta9.exe' }],
      },
      {
        tag_name: 'v0.2.0-beta.8',
        draft: false,
        prerelease: true,
        assets: [],
      },
      {
        tag_name: 'v0.2.0-beta.11',
        draft: false,
        prerelease: true,
        assets: [
          { name: 'Insiderview.Desktop.Setup.0.2.0-beta.11.exe', size: 113_000_000, browser_download_url: 'https://example.com/beta11.exe' },
          { name: 'Insiderview-Mobile-0.2.0-beta.11.apk', size: 1_210_000, browser_download_url: 'https://example.com/beta11.apk' },
        ],
      },
    ];
    const env = {
      DB: {} as WorkerEnv['DB'],
      JWT_SECRET: 'unit-test-secret',
      ALLOWED_ORIGINS: '*',
      WEB_APP_ORIGIN: 'https://insiderview-web.pages.dev',
    } as WorkerEnv;
    const workerRes = await handleWorkerRequest(
      new Request('https://sync.test/api/app/latest-release'),
      env,
      async () => new Response(JSON.stringify(mockReleases), { status: 200 }),
    );
    expect(workerRes.status).toBe(200);
    const workerJson = (await workerRes.json()) as { version: string; android: { fileName: string } | null };
    expect(workerJson.version).toBe('0.2.0-beta.11');
    expect(workerJson.android?.fileName).toBe('Insiderview-Mobile-0.2.0-beta.11.apk');

    const mobileRes = await checkForMobileAppUpdate({
      currentVersion: '0.2.0-beta.9',
      serverUrl: 'https://edge.test',
      fetchImpl: async (input) =>
        String(input).includes('edge.test')
          ? new Response('Edge error', { status: 502 })
          : new Response(JSON.stringify(mockReleases), { status: 200 }),
    });
    expect(mobileRes.status).toBe('update-available');
    expect(mobileRes.latestVersion).toBe('0.2.0-beta.11');
    expect(mobileRes.apkFileName).toBe('Insiderview-Mobile-0.2.0-beta.11.apk');
  });

  it('mobileAppUpdater passes cache: no-store and ?refresh=true when forceRefresh is enabled', async () => {
    let seenUrl = '';
    let seenCache: RequestCache | undefined;
    const res = await checkForMobileAppUpdate({
      currentVersion: '0.2.0-beta.16',
      serverUrl: 'https://edge.test',
      forceRefresh: true,
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenCache = init?.cache;
        return new Response(
          JSON.stringify({
            ok: true,
            tagName: 'v0.2.0-beta.18',
            version: '0.2.0-beta.18',
            android: {
              fileName: 'Insiderview-Mobile-0.2.0-beta.18.apk',
              downloadUrl: 'https://github.com/ibsvishal16/insiderview/releases/download/v0.2.0-beta.18/Insiderview-Mobile-0.2.0-beta.18.apk',
              sizeBytes: 1_210_000,
            },
          }),
          { status: 200 },
        );
      },
    });
    expect(seenUrl).toBe('https://edge.test/api/app/latest-release?platform=android&refresh=true');
    expect(seenCache).toBe('no-store');
    expect(res.status).toBe('update-available');
    expect(res.latestVersion).toBe('0.2.0-beta.18');
  });

  it('fetchEdgeFiiDii returns distinct 10D, 20D, and 30D trading sessions without 12-day cap', async () => {
    const sampleCsv = [
      'Participant wise Open Interest (no. of contracts) as on Test',
      'Client Type,Future Index Long,Future Index Short,Future Stock Long,Future Stock Short,Option Index Call Long,Option Index Put Long,Option Index Call Short,Option Index Put Short,Option Stock Call Long,Option Stock Put Long,Option Stock Call Short,Option Stock Put Short,Total Long Contracts,Total Short Contracts',
      'Client,300000,200000,1500000,800000,400000,350000,380000,320000,0,0,0,0,2550000,1700000',
      'DII,120000,80000,200000,400000,10000,20000,5000,10000,0,0,0,0,350000,495000',
      'FII,90000,180000,900000,850000,250000,300000,280000,220000,0,0,0,0,1540000,1530000',
      'Pro,70000,120000,300000,250000,150000,140000,145000,160000,0,0,0,0,660000,675000',
    ].join('\n');

    const mockFetch = async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('fao_participant_oi_')) {
        return new Response(sampleCsv, { status: 200, headers: { 'Content-Type': 'text/csv' } });
      }
      if (url.includes('fiidiiTradeReact')) {
        return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('', { status: 200, headers: { 'set-cookie': 'nsit=test; Path=/' } });
    };

    const r10 = (await fetchEdgeFiiDii({ days: 10 }, mockFetch)) as { days: number; history: unknown[] };
    const r20 = (await fetchEdgeFiiDii({ days: 20 }, mockFetch)) as { days: number; history: unknown[] };
    const r30 = (await fetchEdgeFiiDii({ days: 30 }, mockFetch)) as { days: number; history: unknown[] };

    expect(r10.days).toBe(10);
    expect(r10.history.length).toBe(10);
    expect(r20.days).toBe(20);
    expect(r20.history.length).toBe(20);
    expect(r30.days).toBe(30);
    expect(r30.history.length).toBe(30);
  });

  it('skips all intermediate versions (beta.28 -> beta.34 in one jump) and ignores half-built tags without APK', async () => {
    const mockReleases = [
      {
        tag_name: 'v0.2.0-beta.35',
        draft: false,
        prerelease: true,
        assets: [], // CI still building — no APK or EXE yet!
      },
      {
        tag_name: 'v0.2.0-beta.30',
        draft: false,
        prerelease: true,
        assets: [
          { name: 'Insiderview-Mobile-0.2.0-beta.30.apk', size: 1_500_000, browser_download_url: 'https://example.com/beta30.apk' },
          { name: 'Insiderview.Desktop.Setup.0.2.0-beta.30.exe', size: 108_000_000, browser_download_url: 'https://example.com/beta30.exe' },
        ],
      },
      {
        tag_name: 'v0.2.0-beta.34',
        draft: false,
        prerelease: true,
        assets: [
          { name: 'Insiderview-Mobile-0.2.0-beta.34.apk', size: 1_620_000, browser_download_url: 'https://example.com/beta34.apk' },
          { name: 'Insiderview.Desktop.Setup.0.2.0-beta.34.exe', size: 109_000_000, browser_download_url: 'https://example.com/beta34.exe' },
        ],
      },
      {
        tag_name: 'v0.2.0-beta.29',
        draft: false,
        prerelease: true,
        assets: [
          { name: 'Insiderview-Mobile-0.2.0-beta.29.apk', size: 1_480_000, browser_download_url: 'https://example.com/beta29.apk' },
        ],
      },
    ];

    const env = {
      DB: {} as WorkerEnv['DB'],
      JWT_SECRET: 'unit-test-secret',
      ALLOWED_ORIGINS: '*',
      WEB_APP_ORIGIN: 'https://insiderview-web.pages.dev',
    } as WorkerEnv;

    // Worker default & android queries MUST jump straight to beta.34 (skipping beta.29..33 & unready beta.35)
    const workerRes = await handleWorkerRequest(
      new Request('https://sync.test/api/app/latest-release?platform=android'),
      env,
      async () => new Response(JSON.stringify(mockReleases), { status: 200 }),
    );
    expect(workerRes.status).toBe(200);
    const workerJson = (await workerRes.json()) as { version: string; android: { downloadUrl: string } | null };
    expect(workerJson.version).toBe('0.2.0-beta.34');
    expect(workerJson.android?.downloadUrl).toBe('https://example.com/beta34.apk');

    // Mobile client on beta.28 with Edge down MUST jump straight to beta.34 (NOT beta.29 or unready beta.35)
    const mobileRes = await checkForMobileAppUpdate({
      currentVersion: '0.2.0-beta.28',
      serverUrl: 'https://edge.test',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes('edge.test')) return new Response('502', { status: 502 });
        return new Response(JSON.stringify(mockReleases), { status: 200 });
      },
    });
    expect(mobileRes.status).toBe('update-available');
    expect(mobileRes.latestVersion).toBe('0.2.0-beta.34');
    expect(mobileRes.apkDownloadUrl).toBe('https://example.com/beta34.apk');
  });

  it('recovers seamlessly from GitHub API HTTP 403 rate-limit via zero-limit releases.atom + HEAD probes', async () => {
    const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>tag:github.com,2008:Repository/123/v0.2.0-beta.34</id>
    <updated>2026-12-16T12:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/ibsvishal16/insiderview/releases/tag/v0.2.0-beta.34"/>
    <title>Insiderview v0.2.0-beta.34 (Web + Desktop + Android)</title>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/123/v0.2.0-beta.29</id>
    <updated>2026-12-16T09:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/ibsvishal16/insiderview/releases/tag/v0.2.0-beta.29"/>
    <title>Insiderview v0.2.0-beta.29</title>
  </entry>
</feed>`;

    const env = {
      DB: {} as WorkerEnv['DB'],
      JWT_SECRET: 'unit-test-secret',
      ALLOWED_ORIGINS: '*',
      WEB_APP_ORIGIN: 'https://insiderview-web.pages.dev',
    } as WorkerEnv;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('api.github.com')) {
        return new Response('{"message":"API rate limit exceeded"}', { status: 403 });
      }
      if (url.endsWith('/releases.atom')) {
        return new Response(atomXml, { status: 200, headers: { 'Content-Type': 'application/atom+xml' } });
      }
      if ((init?.method || 'GET').toUpperCase() === 'HEAD' && url.includes('v0.2.0-beta.34')) {
        if (url.endsWith('.apk')) {
          return new Response(null, { status: 200, headers: { 'content-length': '1640000' } });
        }
        if (url.endsWith('.exe')) {
          return new Response(null, { status: 200, headers: { 'content-length': '109000000' } });
        }
        return new Response(null, { status: 200, headers: { 'content-length': '400' } });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await handleWorkerRequest(
      new Request('https://sync.test/api/app/latest-release?refresh=true'),
      env,
      mockFetch,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      version: string;
      source: string;
      android: { fileName: string; sizeBytes: number; downloadUrl: string } | null;
      windows: { fileName: string; sizeBytes: number; downloadUrl: string; latestYmlUrl: string | null } | null;
    };
    expect(json.ok).toBe(true);
    expect(json.version).toBe('0.2.0-beta.34');
    expect(json.source).toBe('github-atom');
    expect(json.android?.fileName).toBe('Insiderview-Mobile-0.2.0-beta.34.apk');
    expect(json.android?.sizeBytes).toBe(1_640_000);
    expect(json.windows?.fileName).toBe('Insiderview.Desktop.Setup.0.2.0-beta.34.exe');
    expect(json.windows?.sizeBytes).toBe(109_000_000);
    expect(json.windows?.latestYmlUrl).toContain('latest.yml');
  });

  it('enforces monotonic non-regression in both Worker D1 snapshot and client updater state', async () => {
    const kv = new Map<string, string>();
    const mockDb = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        const stmt = {
          bind(...vals: unknown[]) {
            bound = vals;
            return stmt;
          },
          async first<T>() {
            if (sql.includes('SELECT value_json')) {
              const val = kv.get(String(bound[0]));
              return (val ? { value_json: val } : null) as T | null;
            }
            return null;
          },
          async all<T>() {
            return { results: [] as T[], success: true };
          },
          async run() {
            if (sql.includes('INSERT INTO system_kv_cache')) {
              kv.set(String(bound[0]), String(bound[1]));
            }
            return { success: true };
          },
        };
        return stmt;
      },
      async batch() {
        return [];
      },
    } as unknown as WorkerEnv['DB'];

    const env = {
      DB: mockDb,
      JWT_SECRET: 'unit-test-secret',
      ALLOWED_ORIGINS: '*',
      WEB_APP_ORIGIN: 'https://insiderview-web.pages.dev',
    } as WorkerEnv;

    // First call resolves v0.2.0-beta.34 and snapshots it to D1
    const first = await handleWorkerRequest(
      new Request('https://sync.test/api/app/latest-release'),
      env,
      async () =>
        new Response(
          JSON.stringify([
            {
              tag_name: 'v0.2.0-beta.34',
              draft: false,
              assets: [
                { name: 'Insiderview-Mobile-0.2.0-beta.34.apk', size: 1_600_000, browser_download_url: 'https://example.com/b34.apk' },
                { name: 'Insiderview.Desktop.Setup.0.2.0-beta.34.exe', size: 109_000_000, browser_download_url: 'https://example.com/b34.exe' },
              ],
            },
          ]),
          { status: 200 },
        ),
    );
    expect(first.status).toBe(200);
    expect(((await first.json()) as { version: string }).version).toBe('0.2.0-beta.34');

    // Second call simulates stale GitHub mirror returning older v0.2.0-beta.29 -> MUST NOT regress!
    const second = await handleWorkerRequest(
      new Request('https://sync.test/api/app/latest-release'),
      env,
      async () =>
        new Response(
          JSON.stringify([
            {
              tag_name: 'v0.2.0-beta.29',
              draft: false,
              assets: [
                { name: 'Insiderview-Mobile-0.2.0-beta.29.apk', size: 1_500_000, browser_download_url: 'https://example.com/b29.apk' },
              ],
            },
          ]),
          { status: 200 },
        ),
    );
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as { version: string; source: string };
    expect(secondJson.version).toBe('0.2.0-beta.34');
    expect(secondJson.source).toBe('d1-snapshot');

    // Client monotonic guard: once beta.34 is discovered, stale beta.29 MUST be ignored, beta.35 accepted
    const base: MobileUpdateCheckResult = {
      status: 'update-available',
      currentVersion: '0.2.0-beta.28',
      latestVersion: '0.2.0-beta.34',
      tagName: 'v0.2.0-beta.34',
      apkDownloadUrl: 'https://example.com/b34.apk',
      apkFileName: 'Insiderview-Mobile-0.2.0-beta.34.apk',
      apkSizeBytes: 1_600_000,
      releaseUrl: 'https://github.com/ibsvishal16/insiderview/releases/tag/v0.2.0-beta.34',
      releaseNotes: null,
      publishedAt: null,
      checkedAtIso: new Date().toISOString(),
      error: null,
    };
    expect(
      shouldReplaceDiscoveredUpdate(base, { ...base, latestVersion: '0.2.0-beta.29', tagName: 'v0.2.0-beta.29' }),
    ).toBe(false);
    expect(
      shouldReplaceDiscoveredUpdate(base, { ...base, latestVersion: '0.2.0-beta.35', tagName: 'v0.2.0-beta.35' }),
    ).toBe(true);
  });

  it('Desktop OfflineUpdaterService queries Edge first for unified repo and jumps directly from beta.28 to beta.34', async () => {
    const userData = path.join(tempDir, 'desktop-direct-jump');
    fs.mkdirSync(userData, { recursive: true });
    const updater = new OfflineUpdaterService({
      userDataPath: userData,
      currentVersion: '0.2.0-beta.28',
      appName: 'Insiderview Desktop',
      isPackaged: true,
    });

    const seenUrls: string[] = [];
    const snap = await updater.checkGithubUpdates({
      fetchImpl: async (input) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.includes('/api/app/latest-release')) {
          return new Response(
            JSON.stringify({
              ok: true,
              tagName: 'v0.2.0-beta.34',
              version: '0.2.0-beta.34',
              prerelease: true,
              windows: {
                fileName: 'Insiderview.Desktop.Setup.0.2.0-beta.34.exe',
                downloadUrl: 'https://example.com/Insiderview.Desktop.Setup.0.2.0-beta.34.exe',
                sizeBytes: 109_000_000,
                latestYmlUrl: 'https://example.com/latest.yml',
              },
            }),
            { status: 200 },
          );
        }
        return new Response('Should not hit GitHub API when Edge succeeded', { status: 500 });
      },
    });

    expect(seenUrls[0]).toContain('/api/app/latest-release?platform=windows&refresh=true');
    expect(snap.status).toBe('update-available');
    expect(snap.candidate?.version).toBe('0.2.0-beta.34');
    expect(snap.candidate?.fileName).toBe('Insiderview.Desktop.Setup.0.2.0-beta.34.exe');
  });
});
