import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppUpdateModal } from '../components/settings/AppUpdateModal';
import { UserProfileMenu } from '../components/layout/UserProfileMenu';
import { StatusBar } from '../components/layout/StatusBar';
import { useAppStore } from '../store/useAppStore';
import type { AppUpdaterState } from '../types/market';

const updaterModulePath = '../../electron/updater';

describe('Offline / Local Installer Updater & AppUpdateModal', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'insiderview-updater-test-'));
    act(() => {
      useAppStore.setState({
        isUpdateModalOpen: false,
        updaterState: null,
        dismissedUpdateVersion: null,
      });
    });
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    if (typeof window !== 'undefined' && (window as any).insiderview) {
      delete (window as any).insiderview;
    }
  });

  it('compares semver strings and parses latest.yml manifests accurately', async () => {
    const updater = await import(/* @vite-ignore */ updaterModulePath);

    expect(updater.compareSemver('0.2.0', '0.1.0')).toBeGreaterThan(0);
    expect(updater.compareSemver('v1.0.0', '0.9.9')).toBeGreaterThan(0);
    expect(updater.compareSemver('0.2.0-beta.1', '0.2.0')).toBeLessThan(0);
    expect(updater.compareSemver('0.1.0', '0.1.0')).toBe(0);

    expect(updater.extractVersionFromInstallerName('Insiderview Desktop Setup-0.2.5.exe')).toBe('0.2.5');
    expect(updater.extractVersionFromInstallerName('Insiderview-Setup-1.2.3-rc.1.exe')).toBe('1.2.3-rc.1');

    const parsed = updater.parseLatestYml(`
version: 0.2.0
files:
  - url: Insiderview Desktop Setup-0.2.0.exe
    sha512: abc123==
path: Insiderview Desktop Setup-0.2.0.exe
sha512: abc123==
releaseDate: '2026-11-29T00:00:00.000Z'
releaseNotes: |
  Fixed Binance Futures orderbook sync.
  Moved Range Bar settings to Chart Settings modal.
`);
    expect(parsed.version).toBe('0.2.0');
    expect(parsed.path).toBe('Insiderview Desktop Setup-0.2.0.exe');
    expect(parsed.sha512).toBe('abc123==');
    expect(parsed.releaseDate).toBe('2026-11-29T00:00:00.000Z');
    expect(parsed.releaseNotes).toContain('Fixed Binance Futures orderbook sync.');
  });

  it('verifies latest.yml SHA-512 checksum and rejects tampered installers or traversal paths', async () => {
    const updater = await import(/* @vite-ignore */ updaterModulePath);

    const folder = path.join(tempRoot, 'updates');
    fs.mkdirSync(folder, { recursive: true });
    const exeName = 'Insiderview Desktop Setup-0.2.0.exe';
    const exePath = path.join(folder, exeName);
    const payload = Buffer.from('MOCK_NSIS_INSTALLER_BINARY_V020');
    fs.writeFileSync(exePath, payload);
    const sha512 = crypto.createHash('sha512').update(payload).digest('base64');

    fs.writeFileSync(
      path.join(folder, 'latest.yml'),
      `version: 0.2.0\npath: ${exeName}\nsha512: ${sha512}\nreleaseDate: '2026-11-29T00:00:00Z'\n`,
      'utf-8',
    );

    const okScan = await updater.scanOfflineUpdateFolder(folder, '0.1.0');
    expect(okScan.status).toBe('update-available');
    expect(okScan.candidate?.version).toBe('0.2.0');
    expect(okScan.candidate?.sha512Verified).toBe(true);
    expect(okScan.candidate?.isNewerThanCurrent).toBe(true);

    // Same version reports up-to-date
    const sameScan = await updater.scanOfflineUpdateFolder(folder, '0.2.0');
    expect(sameScan.status).toBe('up-to-date');
    expect(sameScan.candidate?.isNewerThanCurrent).toBe(false);

    // Tamper with exe bytes -> must fail SHA-512 verification
    fs.writeFileSync(exePath, Buffer.from('CORRUPTED_BINARY'));
    await expect(updater.scanOfflineUpdateFolder(folder, '0.1.0')).rejects.toThrow(
      /SHA-512 integrity check failed/i,
    );

    // Path traversal outside folder -> must reject
    fs.writeFileSync(
      path.join(folder, 'latest.yml'),
      `version: 0.9.9\npath: ../evil.exe\n`,
      'utf-8',
    );
    await expect(updater.scanOfflineUpdateFolder(folder, '0.1.0')).rejects.toThrow(
      /Unsafe installer path/i,
    );
  });

  it('persists update folder, stops backend before spawning installer, and triggers shutdown', async () => {
    const updater = await import(/* @vite-ignore */ updaterModulePath);

    const userData = path.join(tempRoot, 'userdata');
    const updatesDir = path.join(tempRoot, 'shared-releases');
    fs.mkdirSync(userData, { recursive: true });
    fs.mkdirSync(updatesDir, { recursive: true });

    fs.writeFileSync(path.join(updatesDir, 'Insiderview Desktop Setup-0.1.5.exe'), Buffer.from('OLD'));
    fs.writeFileSync(path.join(updatesDir, 'Insiderview Desktop Setup-0.3.0.exe'), Buffer.from('NEW'));

    const service1 = new updater.OfflineUpdaterService({
      userDataPath: userData,
      currentVersion: '0.1.0',
      appName: 'Insiderview Desktop',
      isPackaged: true,
    });

    const res1 = await service1.setFolderAndCheck(updatesDir);
    expect(res1.status).toBe('update-available');
    expect(res1.candidate?.version).toBe('0.3.0');
    expect(res1.configuredFolder).toBe(updatesDir);

    // Reload new instance -> configured folder stays persisted
    const service2 = new updater.OfflineUpdaterService({
      userDataPath: userData,
      currentVersion: '0.1.0',
      appName: 'Insiderview Desktop',
      isPackaged: true,
    });
    const res2 = await service2.checkFolderUpdates();
    expect(res2.configuredFolder).toBe(updatesDir);
    expect(res2.candidate?.fileName).toBe('Insiderview Desktop Setup-0.3.0.exe');

    const callOrder: string[] = [];
    const launchRes = await service2.launchPendingInstallerAndShutdown({
      beforeSpawnStopBackend: async () => {
        callOrder.push('stopBackend');
      },
      spawnInstallerFn: (p: string) => {
        callOrder.push(`spawn:${path.basename(p)}`);
      },
      triggerAppExit: async () => {
        callOrder.push('exitApp');
      },
    });

    expect(launchRes.started).toBe(true);
    expect(launchRes.version).toBe('0.3.0');
    expect(callOrder.slice(0, 2)).toEqual(['stopBackend', 'spawn:Insiderview Desktop Setup-0.3.0.exe']);

    await new Promise((r) => setTimeout(r, 200));
    expect(callOrder).toEqual(['stopBackend', 'spawn:Insiderview Desktop Setup-0.3.0.exe', 'exitApp']);
  });

  it('opens VS Code-style Check for Updates dialog from UserProfileMenu and shows clean no-updates state without manual pickers', async () => {
    const upToDateState: AppUpdaterState = {
      currentVersion: '0.2.0-beta.4',
      appName: 'Insiderview Desktop',
      platform: 'win32',
      isPackaged: true,
      configuredFolder: null,
      lastCheckedAt: '2026-12-13T12:00:00.000Z',
      status: 'up-to-date',
      candidate: null,
      error: null,
    };

    const checkGithubSpy = vi.fn(async () => upToDateState);

    (window as any).insiderview = {
      updater: {
        getInfo: vi.fn(async () => upToDateState),
        checkGithub: checkGithubSpy,
        install: vi.fn(),
      },
    };

    render(
      <>
        <UserProfileMenu />
        <AppUpdateModal />
      </>,
    );

    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    expect(screen.getByTestId('menu-user-manual-btn')).toHaveTextContent('User Manual');
    expect(screen.getByTestId('menu-check-updates-btn')).toHaveTextContent('Check for Updates...');
    fireEvent.click(screen.getByTestId('menu-check-updates-btn'));

    expect(await screen.findByTestId('app-update-modal')).toBeInTheDocument();
    await waitFor(() => {
      expect(checkGithubSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('update-uptodate-banner')).toHaveTextContent(
        'There are currently no updates available.',
      );
    });
    expect(screen.getByTestId('update-current-version-badge')).toHaveTextContent('v0.2.0-beta.4');
    // Confirm manual folder & manual .exe pickers are removed
    expect(screen.queryByTestId('update-select-folder-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('update-select-installer-btn')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('update-ok-btn'));
    expect(useAppStore.getState().isUpdateModalOpen).toBe(false);
  });

  it('parses GitHub repo URLs, checks GitHub releases, downloads .exe with SHA-512 verification, and updates UI notifications', async () => {
    const updater = await import(/* @vite-ignore */ updaterModulePath);

    expect(updater.parseGithubRepoInput('vishal/Insiderview-Desktop')).toEqual({
      owner: 'vishal',
      repo: 'Insiderview-Desktop',
    });
    expect(updater.parseGithubRepoInput('https://github.com/vishal/Insiderview-Desktop.git')).toEqual({
      owner: 'vishal',
      repo: 'Insiderview-Desktop',
    });
    expect(updater.parseGithubRepoInput('invalid-repo')).toBeNull();

    const userData = path.join(tempRoot, 'github-userdata');
    const service = new updater.OfflineUpdaterService({
      userDataPath: userData,
      currentVersion: '0.1.0',
      appName: 'Insiderview Desktop',
      isPackaged: true,
    });
    expect(service.getState().githubRepo).toBe('ibsvishal16/insiderview');
    expect(service.getState().autoCheckGithub).toBe(true);

    const exeBytes = Buffer.from('GITHUB_RELEASE_NSIS_INSTALLER_V040');
    const exeSha = crypto.createHash('sha512').update(exeBytes).digest('base64');
    const ymlText = `version: 0.4.0\npath: Insiderview Desktop Setup-0.4.0.exe\nsha512: ${exeSha}\n`;

    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes('/releases/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v0.4.0',
            name: 'v0.4.0 — GitHub Auto-Update & Gemini AI',
            body: '- Added GitHub Releases auto-notify\n- Added Gemini AI Assistant',
            published_at: '2026-11-29T12:00:00Z',
            html_url: 'https://github.com/vishal/Insiderview-Desktop/releases/tag/v0.4.0',
            assets: [
              {
                name: 'Insiderview Desktop Setup-0.4.0.exe',
                size: exeBytes.length,
                browser_download_url: 'https://github.com/vishal/Insiderview-Desktop/releases/download/v0.4.0/Insiderview-Desktop-Setup-0.4.0.exe',
              },
              {
                name: 'latest.yml',
                size: ymlText.length,
                browser_download_url: 'https://github.com/vishal/Insiderview-Desktop/releases/download/v0.4.0/latest.yml',
              },
            ],
          }),
        } as unknown as Response;
      }
      if (url.endsWith('latest.yml')) {
        return {
          ok: true,
          status: 200,
          text: async () => ymlText,
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(exeBytes.length) }),
        arrayBuffer: async () => exeBytes.buffer.slice(exeBytes.byteOffset, exeBytes.byteOffset + exeBytes.byteLength),
      } as unknown as Response;
    });

    const checked = await service.setGithubConfig({
      repoInput: 'https://github.com/vishal/Insiderview-Desktop',
      autoCheckGithub: true,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(checked.status).toBe('update-available');
    expect(checked.githubRepo).toBe('vishal/Insiderview-Desktop');
    expect(checked.candidate?.version).toBe('0.4.0');
    expect(checked.candidate?.downloaded).toBe(false);

    const downloaded = await service.downloadGithubUpdate({
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(downloaded.status).toBe('update-available');
    expect(downloaded.candidate?.downloaded).toBe(true);
    expect(downloaded.candidate?.sha512Verified).toBe(true);
    expect(fs.existsSync(downloaded.candidate!.filePath)).toBe(true);

    // Reload instance -> remembers repo & detects cached downloaded installer
    const serviceReloaded = new updater.OfflineUpdaterService({
      userDataPath: userData,
      currentVersion: '0.1.0',
      appName: 'Insiderview Desktop',
      isPackaged: true,
    });
    const rechecked = await serviceReloaded.checkGithubUpdates({
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(rechecked.candidate?.downloaded).toBe(true);

    // Verify StatusBar & UserProfileMenu show update notification badge and modal downloads/installs
    const availableState: AppUpdaterState = {
      currentVersion: '0.1.0',
      appName: 'Insiderview Desktop',
      platform: 'win32',
      isPackaged: true,
      configuredFolder: null,
      lastCheckedAt: '2026-11-29T12:00:00Z',
      status: 'update-available',
      githubRepo: 'vishal/Insiderview-Desktop',
      autoCheckGithub: true,
      candidate: {
        version: '0.4.0',
        fileName: 'Insiderview Desktop Setup-0.4.0.exe',
        filePath: '',
        fileSizeBytes: exeBytes.length,
        sha512Expected: null,
        sha512Verified: false,
        releaseDate: '2026-11-29T12:00:00Z',
        releaseNotes: 'Patch notes from GitHub',
        source: 'github-release',
        isNewerThanCurrent: true,
        releaseUrl: 'https://github.com/vishal/Insiderview-Desktop/releases/tag/v0.4.0',
        downloadUrl: 'https://github.com/vishal/Insiderview-Desktop/releases/download/v0.4.0/setup.exe',
        downloaded: false,
      },
      error: null,
    };

    const downloadedState: AppUpdaterState = {
      ...availableState,
      candidate: {
        ...availableState.candidate!,
        filePath: 'C:\\temp\\setup.exe',
        sha512Verified: true,
        downloaded: true,
        downloadProgress: 100,
      },
    };

    const installSpy = vi.fn(async () => ({
      started: true,
      fileName: 'Insiderview Desktop Setup-0.4.0.exe',
      version: '0.4.0',
    }));

    (window as any).insiderview = {
      updater: {
        getInfo: vi.fn(async () => availableState),
        setGithubConfig: vi.fn(async () => availableState),
        checkGithub: vi.fn(async () => availableState),
        downloadGithub: vi.fn(async () => downloadedState),
        openReleaseUrl: vi.fn(async () => true),
        selectFolder: vi.fn(async () => availableState),
        check: vi.fn(async () => availableState),
        selectInstaller: vi.fn(async () => availableState),
        install: installSpy,
      },
    };

    act(() => {
      useAppStore.getState().setUpdaterState(availableState);
    });

    render(
      <>
        <UserProfileMenu />
        <StatusBar />
        <AppUpdateModal />
      </>,
    );

    // StatusBar pill indicates available GitHub update
    const statusPill = screen.getByTestId('statusbar-update-pill');
    expect(statusPill).toHaveTextContent('Update v0.4.0');

    // UserProfileMenu displays badge next to App Updates & Version
    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    expect(screen.getByTestId('menu-update-available-badge')).toHaveTextContent('v0.4.0');

    // Clicking StatusBar pill opens AppUpdateModal
    fireEvent.click(statusPill);
    expect(await screen.findByTestId('app-update-modal')).toBeInTheDocument();
    expect(await screen.findByTestId('update-candidate-card')).toHaveTextContent('Version 0.4.0 is available.');
    expect(screen.getByTestId('update-candidate-status-pill')).toHaveTextContent('v0.1.0 → v0.4.0');

    // Download & then install
    fireEvent.click(screen.getByTestId('update-download-github-btn'));
    const installBtn = await screen.findByTestId('update-install-btn');
    expect(installBtn).toHaveTextContent('Restart to Update');
    fireEvent.click(installBtn);
    await waitFor(() => {
      expect(installSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('prevents NSIS MAX_PATH upgrade failures: excludes @capacitor from Desktop packaging, cleans legacy installs pre-uninstall, and passes --updated on win32', async () => {
    const repoRoot = path.resolve(__dirname, '..', '..');
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const prodDeps = Object.keys(pkg.dependencies ?? {});
    expect(prodDeps.filter((d) => d.startsWith('@capacitor/'))).toEqual([]);
    expect(Object.keys(pkg.devDependencies ?? {})).toContain('@capacitor/android');

    const builderYml = fs.readFileSync(path.join(repoRoot, 'electron-builder.yml'), 'utf8');
    expect(builderYml).toContain('!**/node_modules/@capacitor{,/**/*}');

    const installerNsh = fs.readFileSync(path.join(repoRoot, 'build', 'installer.nsh'), 'utf8');
    expect(installerNsh).toContain('Section "-PreInstallCleanup"');
    expect(installerNsh).toContain('resources\\app.asar.unpacked\\node_modules\\@capacitor');
    expect(installerNsh).toContain('\\\\?\\${TARGET_DIR}\\resources\\app.asar.unpacked\\node_modules\\@capacitor');
    expect(installerNsh).not.toMatch(/taskkill\.exe"?\s+[^\r\n]*\/T\b/i);

    const updater = await import(/* @vite-ignore */ updaterModulePath);
    const userData = path.join(tempRoot, 'win-args-userdata');
    const updatesDir = path.join(tempRoot, 'win-args-updates');
    fs.mkdirSync(userData, { recursive: true });
    fs.mkdirSync(updatesDir, { recursive: true });
    fs.writeFileSync(path.join(updatesDir, 'Insiderview Desktop Setup-0.9.0.exe'), Buffer.from('NEW'));

    const service = new updater.OfflineUpdaterService({
      userDataPath: userData,
      currentVersion: '0.2.0',
      appName: 'Insiderview Desktop',
      isPackaged: true,
    });
    await service.setFolderAndCheck(updatesDir);

    let capturedArgs: string[] = [];
    await service.launchPendingInstallerAndShutdown({
      beforeSpawnStopBackend: async () => {},
      spawnInstallerFn: (_p: string, args: string[]) => {
        capturedArgs = args;
      },
      triggerAppExit: async () => {},
    });
    if (process.platform === 'win32') {
      expect(capturedArgs).toEqual(['--updated']);
    } else {
      expect(capturedArgs).toEqual([]);
    }
  });
});
