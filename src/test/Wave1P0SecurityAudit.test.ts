import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockAppListeners = new Map<string, (...args: any[]) => void>();

vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    on: vi.fn((event: string, cb: (...args: any[]) => void) => {
      mockAppListeners.set(event, cb);
    }),
  },
  BrowserWindow: vi.fn(),
  session: {
    defaultSession: {
      webRequest: {
        onBeforeSendHeaders: vi.fn(),
        onHeadersReceived: vi.fn(),
      },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
    },
  },
  shell: {
    openExternal: vi.fn(async () => {}),
  },
}));

vi.mock('../../electron/logger', () => ({
  logDesktopEvent: vi.fn(),
}));

const securityModulePath = '../../electron/security';
const updaterModulePath = '../../electron/updater';

describe('Wave 1 P0 Release & Security Hardening Audit', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insiderview-wave1-p0-'));
    mockAppListeners.clear();
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it('isolates Play App Signing cert pinning from upload keystore in Android Gradle & ProGuard & native tests', () => {
    const gradle = fs.readFileSync(path.resolve(process.cwd(), 'android/app/build.gradle'), 'utf-8');
    // Must compute flavor-specific cert SHA-256 instead of leaking upload key into Play flavor
    expect(gradle).toContain('INSIDERVIEW_PLAY_SIGNING_CERT_SHA256');
    expect(gradle).toContain('expectedDirectCertSha256');
    expect(gradle).toContain('expectedPlayCertSha256');
    expect(gradle).toMatch(/play\s*\{[\s\S]*expectedPlayCertSha256/);
    expect(gradle).toMatch(/direct\s*\{[\s\S]*expectedDirectCertSha256/);

    const proguard = fs.readFileSync(path.resolve(process.cwd(), 'android/app/proguard-rules.pro'), 'utf-8');
    expect(proguard).toContain('-keep class com.insiderview.mobile.ChartShareFileProvider { *; }');
    expect(proguard).toContain('-keep class com.insiderview.mobile.UpdateFileProvider { *; }');

    const instTest = fs.readFileSync(
      path.resolve(process.cwd(), 'android/app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java'),
      'utf-8',
    );
    expect(instTest).toContain('"com.insiderview.mobile"');
    expect(instTest).not.toContain('"com.getcapacitor.app"');

    const jvmSecurityTest = fs.readFileSync(
      path.resolve(process.cwd(), 'android/app/src/test/java/com/insiderview/mobile/InsiderviewNativeSecurityUnitTest.java'),
      'utf-8',
    );
    expect(jvmSecurityTest).toContain('playFlavorEmptyExpectedCertNeverTriggersFalseTamper');
    expect(jvmSecurityTest).toContain('externalBrowserGuardAllowsHttpsOnly');
    expect(jvmSecurityTest).toContain('pngHeaderValidationAcceptsOnlyValidPngMagicBytes');
  });

  it('hardens InsiderviewNativePlugin.java against thread starvation, OOM, non-PNG payloads, cleartext URLs, fail-open SHA-256, and privacy pref conflation', () => {
    const java = fs.readFileSync(
      path.resolve(process.cwd(), 'android/app/src/main/java/com/insiderview/mobile/InsiderviewNativePlugin.java'),
      'utf-8',
    );
    // Dedicated mediaExecutor so chart share/save never starves behind APK downloads
    expect(java).toContain('mediaExecutor = Executors.newSingleThreadExecutor()');
    expect(java).toContain('mediaExecutor.shutdownNow()');
    // Pre-decode base64 size cap + PNG magic byte check
    expect(java).toContain('MAX_SHARED_CHART_BASE64_CHARS');
    expect(java).toContain('hasValidPngHeader(pngBytes)');
    // Activity lifecycle check before launching share chooser
    expect(java).toContain('if (activity.isFinishing() || activity.isDestroyed())');
    // Fail-closed SHA-256 manifest fetch when sha256Url is supplied
    expect(java).toContain('Unable to verify APK SHA-256 checksum manifest — update blocked for security.');
    // HTTPS-only external browser guard + null context check
    expect(java).toContain('isSafeExternalBrowserUrl(rawUrl)');
    expect(java).not.toContain('!url.startsWith("http://")');
    // Distinct cold-start vs recents privacy prefs
    expect(java).toContain('.putBoolean(MainActivity.PREF_COLD_START_PRIVACY, enabled)');
    expect(java).toContain('.putBoolean(MainActivity.PREF_RECENTS_PRIVACY, recentsBlocked)');
    // Honest API 26-28 private fallback reporting
    expect(java).toContain('usedPrivateFallback ? "App Pictures/Insiderview" : "Pictures/Insiderview"');
  });

  it('enforces strict Electron production CSP, blocks <webview>, tracks authorized pop-outs, and gates Prod DevTools', async () => {
    const security = await import(/* @vite-ignore */ securityModulePath);

    const prodCsp = security.buildCspDirectives(false);
    expect(prodCsp).not.toContain('127.0.0.1');
    expect(prodCsp).toContain("script-src 'self'");
    expect(prodCsp).not.toContain("'unsafe-inline'; worker-src");

    const devCsp = security.buildCspDirectives(true);
    expect(devCsp).toContain('http://127.0.0.1:5173');

    const wcListeners = new Map<string, (...args: any[]) => void>();
    const mockWebContents = {
      on: vi.fn((event: string, cb: (...args: any[]) => void) => {
        wcListeners.set(event, cb);
      }),
      setWindowOpenHandler: vi.fn(),
      session: {
        webRequest: {
          onBeforeSendHeaders: vi.fn(),
          onHeadersReceived: vi.fn(),
        },
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
      },
    };
    const appWindows = new Set<any>();
    const fakeMainWindow = { webContents: mockWebContents } as any;

    security.applySecurityPolicy(fakeMainWindow, false, appWindows);

    // will-attach-webview must unconditionally preventDefault
    const webviewHandler = wcListeners.get('will-attach-webview');
    expect(webviewHandler).toBeTypeOf('function');
    const preventDefault = vi.fn();
    webviewHandler!({ preventDefault }, {}, { src: 'https://evil.example' });
    expect(preventDefault).toHaveBeenCalledTimes(1);

    // did-create-window must register child pop-out window into appWindows and remove on close
    const createWinHandler = wcListeners.get('did-create-window');
    expect(createWinHandler).toBeTypeOf('function');
    let childClosedCb: (() => void) | undefined;
    const childWin = {
      isDestroyed: () => false,
      on: vi.fn((ev: string, cb: () => void) => {
        if (ev === 'closed') childClosedCb = cb;
      }),
    };
    createWinHandler!(childWin);
    expect(appWindows.has(childWin)).toBe(true);
    childClosedCb?.();
    expect(appWindows.has(childWin)).toBe(false);

    // main.ts gates F12 / Ctrl+Shift+I DevTools strictly on isDev and nulls mainWindow on closed
    const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/main.ts'), 'utf-8');
    expect(mainSrc).toMatch(/if\s*\(isDev\)\s*\{\s*mainWindow\?\.webContents\.toggleDevTools\(\)/);
    expect(mainSrc).toContain('mainWindow = null;');
    expect(mainSrc).toContain('applySecurityPolicy(mainWindow, isDev, appWindows);');
  });

  it('locks packaged auto-updater to official repo, requires SHA-512 manifest, and enforces Authenticode before launch', async () => {
    const updater = await import(/* @vite-ignore */ updaterModulePath);

    expect(updater.isTrustedOfficialGithubRepo('ibsvishal16', 'insiderview')).toBe(true);
    expect(updater.isTrustedOfficialGithubRepo('ibsvishal16', 'insiderview-releases')).toBe(true);
    expect(updater.isTrustedOfficialGithubRepo('attacker', 'insiderview')).toBe(false);

    // Tampered persisted config must be reset when enforceOfficialRepo is true
    fs.writeFileSync(
      path.join(tempDir, 'update-config.json'),
      JSON.stringify({ githubOwner: 'attacker', githubRepo: 'evil-fork', autoCheckGithub: true }),
      'utf-8',
    );
    const lockedSvc = new updater.OfflineUpdaterService({
      userDataPath: tempDir,
      currentVersion: '0.2.0',
      appName: 'Insiderview Desktop',
      isPackaged: true,
      enforceOfficialRepo: true,
    });
    expect(lockedSvc.getState().githubRepo).toBe('ibsvishal16/insiderview');

    // Attempt to repoint to untrusted repo must fail closed
    const blockedRepo = await lockedSvc.setGithubConfig({
      repoInput: 'https://github.com/attacker/evil-fork',
    });
    expect(blockedRepo.status).toBe('error');
    expect(blockedRepo.error).toMatch(/Untrusted update repository blocked/i);
    expect(blockedRepo.githubRepo).toBe('ibsvishal16/insiderview');

    // Fail closed when latest.yml returns HTTP 500
    const releaseCheckFetch = vi.fn(async (url: string) => {
      if (url.includes('latest-release')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            tagName: 'v0.3.0',
            version: '0.3.0',
            windows: {
              fileName: 'Insiderview Desktop Setup 0.3.0.exe',
              downloadUrl: 'https://github.com/ibsvishal16/insiderview/releases/download/v0.3.0/setup.exe',
              latestYmlUrl: 'https://github.com/ibsvishal16/insiderview/releases/download/v0.3.0/latest.yml',
              sizeBytes: 100,
            },
          }),
        } as unknown as Response;
      }
      if (url.endsWith('latest.yml')) {
        return { ok: false, status: 500, text: async () => 'err' } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      } as unknown as Response;
    });

    await lockedSvc.checkGithubUpdates({ fetchImpl: releaseCheckFetch as unknown as typeof fetch });
    const failedDl = await lockedSvc.downloadGithubUpdate({
      fetchImpl: releaseCheckFetch as unknown as typeof fetch,
    });
    expect(failedDl.status).toBe('error');
    expect(failedDl.error).toMatch(/SHA-512 manifest \(latest\.yml\) download failed/i);
    expect(failedDl.candidate?.downloaded).toBe(false);

    // Authenticode verification hook must block launching tampered installer BEFORE stopping backend
    const exePath = path.join(tempDir, 'Insiderview Desktop Setup 0.3.0.exe');
    fs.writeFileSync(exePath, Buffer.from('TAMPERED_EXE'));
    await lockedSvc.selectManualInstaller(exePath);

    const beforeStopSpy = vi.fn(async () => {});
    const spawnSpy = vi.fn();
    await expect(
      lockedSvc.launchPendingInstallerAndShutdown({
        beforeSpawnStopBackend: beforeStopSpy,
        triggerAppExit: async () => {},
        spawnInstallerFn: spawnSpy,
        verifyAuthenticodeFn: async () => ({
          ok: false,
          status: 'HashMismatch',
          error: 'Installer Authenticode signature status is HashMismatch.',
        }),
      }),
    ).rejects.toThrow(/HashMismatch/i);
    expect(beforeStopSpy).not.toHaveBeenCalled();
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('configures Electron Fuses and full CI security/release gates across Node 24, Windows signing, and Android tests', () => {
    const builderYml = fs.readFileSync(path.resolve(process.cwd(), 'electron-builder.yml'), 'utf-8');
    expect(builderYml).toContain('electronFuses:');
    expect(builderYml).toContain('runAsNode: false');
    expect(builderYml).toContain('enableCookieEncryption: true');
    expect(builderYml).toContain('enableNodeOptionsEnvironmentVariable: false');
    expect(builderYml).toContain('enableNodeCliInspectArguments: false');
    expect(builderYml).toContain('enableEmbeddedAsarIntegrityValidation: true');
    expect(builderYml).toContain('onlyLoadAppFromAsar: true');
    expect(builderYml).toContain('loadBrowserProcessSpecificV8Snapshot: false');

    const releaseYml = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/release.yml'), 'utf-8');
    expect(releaseYml).not.toContain('node-version: 20');
    expect(releaseYml).toContain('npm run test:ci');
    expect(releaseYml).toContain('node --test scripts/test_verify_windows_signing.mjs');
    expect(releaseYml).toContain('scripts/verify-windows-signing.mjs');
    expect(releaseYml).toContain('scripts/verify-windows-artifact-signatures.ps1');
    expect(releaseYml).toContain('INSIDERVIEW_PLAY_SIGNING_CERT_SHA256');
    expect(releaseYml).toContain('testDirectDebugUnitTest');

    const securityYml = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/security.yml'), 'utf-8');
    expect(securityYml).toContain('IpcSecurityAndCredentialSanitization.test.ts');
    expect(securityYml).toContain('LiveBrokerOrderSafety.test.ts');
    expect(securityYml).toContain('Wave1P0SecurityAudit.test.ts');
    expect(securityYml).toContain('npm run test:ci');
    expect(securityYml).toContain('node --test scripts/test_verify_windows_signing.mjs');
    expect(securityYml).toContain('testDirectDebugUnitTest');
  });

  it('aggregates all 5 exchanges in Electron Main-Process MultiVenueWideBookService without weakening renderer CSP', async () => {
    const wideBookModPath = '../../electron/feeds/multi-venue-wide-book';
    const mod = await import(/* @vite-ignore */ wideBookModPath);

    // Honest symbol filtering: crypto only, never Forex/NSE/INR
    expect(mod.extractCryptoBaseForWideBook({ instrumentId: 'EXNESS:FOREX:BTCUSD', symbol: 'BTCUSD', dataProvider: 'EXNESS_API' })).toBe('BTC');
    expect(mod.extractCryptoBaseForWideBook({ instrumentId: 'COINDCX_SPOT:ETHUSDT', symbol: 'ETHUSDT', dataProvider: 'COINDCX' })).toBe('ETH');
    expect(mod.extractCryptoBaseForWideBook({ instrumentId: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', dataProvider: 'EXNESS_API' })).toBeNull();
    expect(mod.extractCryptoBaseForWideBook({ instrumentId: 'FYERS:NSE:RELIANCE-EQ', symbol: 'RELIANCE', dataProvider: 'FYERS' })).toBeNull();
    expect(mod.extractCryptoBaseForWideBook({ instrumentId: 'COINDCX_SPOT:BTCINR', symbol: 'BTCINR', dataProvider: 'COINDCX' })).toBeNull();

    const calledUrls: string[] = [];
    const seenUserAgents: string[] = [];
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      calledUrls.push(url);
      const ua = (init?.headers as Record<string, string> | undefined)?.['User-Agent'] || '';
      seenUserAgents.push(ua);
      const jsonResp = (data: unknown) =>
        ({ ok: true, status: 200, json: async () => data }) as unknown as Response;

      if (url.includes('binance.vision')) {
        return jsonResp({
          bids: [['49990', '10'], ['49000', '200']],
          asks: [['50010', '12'], ['51000', '180']],
        });
      }
      if (url.includes('coinbase.com')) {
        return jsonResp({
          bids: [['49995', '8'], ['48000', '150']],
          asks: [['50005', '9'], ['52000', '140']],
        });
      }
      if (url.includes('kraken.com')) {
        return jsonResp({
          result: {
            XXBTZUSD: {
              bids: [['49980', '7'], ['47000', '120']],
              asks: [['50020', '6'], ['53000', '110']],
            },
          },
        });
      }
      if (url.includes('okx.com')) {
        return jsonResp({
          data: [{
            bids: [['49985', '5'], ['46000', '90']],
            asks: [['50015', '5'], ['54000', '95']],
          }],
        });
      }
      if (url.includes('bitfinex.com')) {
        return jsonResp([
          [49900, 3, 25],
          [45000, 4, 300],
          [50100, 3, -22],
          [55000, 5, -280],
        ]);
      }
      return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
    });

    const svc = new mod.MultiVenueWideBookService({ fetchFn: mockFetch });
    const snap = await svc.getWideBook({
      instrumentId: 'EXNESS:FOREX:BTCUSD',
      symbol: 'BTCUSD',
      dataProvider: 'EXNESS_API',
    });

    expect(snap).not.toBeNull();
    expect(snap!.venueCount).toBe(5);
    expect(snap!.venues).toEqual(['Binance', 'Coinbase', 'Kraken', 'OKX', 'Bitfinex']);
    expect(snap!.minPrice).toBeLessThanOrEqual(45_000);
    expect(snap!.maxPrice).toBeGreaterThanOrEqual(55_000);
    expect(snap!.bids.every((b: { price: number }) => b.price < snap!.midpoint)).toBe(true);
    expect(snap!.asks.every((a: { price: number }) => a.price > snap!.midpoint)).toBe(true);
    expect(seenUserAgents.every((ua) => ua.includes('Insiderview-Desktop'))).toBe(true);

    // 9s TTL cache prevents redundant bursts on immediate repeat calls
    const callCountAfterFirst = calledUrls.length;
    const cachedSnap = await svc.getWideBook({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      dataProvider: 'BINANCE_SPOT',
    });
    expect(cachedSnap).toEqual(snap);
    expect(calledUrls.length).toBe(callCountAfterFirst);

    // Electron IPC handler & preload must expose orderbook:wide-book securely without expanding renderer CSP
    const ipcSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/ipc-handlers.ts'), 'utf-8');
    const preloadSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/preload.ts'), 'utf-8');
    expect(ipcSrc).toContain("'orderbook:wide-book'");
    expect(preloadSrc).toContain("ipcRenderer.invoke('orderbook:wide-book', params)");
  });
});
