// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const registeredHandlers = new Map<string, (event: any, ...args: any[]) => any>();

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => process.cwd()),
    getVersion: vi.fn(() => '0.2.0-beta.13'),
    getAppPath: vi.fn(() => process.cwd()),
    isPackaged: false,
  },
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn(),
  },
  shell: {
    openExternal: vi.fn(async () => undefined),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (event: any, ...args: any[]) => any) => {
      registeredHandlers.set(channel, handler);
    }),
    removeHandler: vi.fn((channel: string) => {
      registeredHandlers.delete(channel);
    }),
  },
  BrowserWindow: {
    fromWebContents: vi.fn(),
  },
}));

vi.mock('../../electron/logger', () => ({
  logDesktopEvent: vi.fn(),
}));

const ipcModulePath = '../../electron/ipc-handlers';
const oauthBrowserModulePath = '../../electron/oauth-browser';

describe('Desktop Google OAuth IPC, Auto-Close Helper & Insiderview Icon', () => {
  it('preserves full >128-char stateless iv1 OAuth state in auth:poll-google-and-login and refocuses window on completion', async () => {
    registeredHandlers.clear();
    const { BrowserWindow } = await import('electron');
    const { registerIpcHandlers } = await import(/* @vite-ignore */ ipcModulePath);

    const mainFrame = { routingId: 1 };
    const fakeWebContents = { id: 101, isDestroyed: () => false, mainFrame };
    const fakeMainWindow = {
      webContents: fakeWebContents,
      isDestroyed: vi.fn(() => false),
      isMinimized: vi.fn(() => false),
      restore: vi.fn(),
      show: vi.fn(),
      isAlwaysOnTop: vi.fn(() => false),
      setAlwaysOnTop: vi.fn(),
      focus: vi.fn(),
    };
    (BrowserWindow.fromWebContents as any).mockReturnValue(fakeMainWindow);

    const longStatelessState =
      'iv1.' +
      'eyJjdiI6IlBa204NnJxWm16WGw3alB0X0RYUDdfTlc5TldIRFdhOVhqNGNmNTNDeUFiIiwiY3QiOiJkZXNrdG9wIiwicm8iOm51bGwsImV4cCI6MTc5NzI4MDgyMDExMiwibiI6IjEyMzQ1Njc4OTAifQ' +
      '.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcdef';
    expect(longStatelessState.length).toBeGreaterThan(190);

    const pollSpy = vi.fn(async (params: { state: string }) => ({
      ok: true,
      status: 'completed',
      echoedState: params.state,
    }));

    const fakeSupervisor = {
      pollGoogleOAuthAndLogin: pollSpy,
    };
    const fakeOrchestrator = {
      isShuttingDown: () => false,
    };

    registerIpcHandlers(fakeMainWindow as any, fakeSupervisor as any, fakeOrchestrator as any);
    const handler = registeredHandlers.get('auth:poll-google-and-login');
    expect(handler).toBeDefined();

    const fakeEvent = {
      sender: fakeWebContents,
      senderFrame: mainFrame,
    };

    const result = await handler!(fakeEvent, {
      state: longStatelessState,
      serverUrl: 'https://insiderview-cloud-sync.insiderview-app.workers.dev',
      rememberMe: true,
    });

    expect(pollSpy).toHaveBeenCalledTimes(1);
    expect(pollSpy.mock.calls[0][0].state).toBe(longStatelessState);
    expect(result.status).toBe('completed');
    expect(fakeMainWindow.show).toHaveBeenCalled();
    expect(fakeMainWindow.focus).toHaveBeenCalled();
  });

  it('validates OAuth URLs, Chromium registry commands, and safe popup window titles', async () => {
    const mod = await import(/* @vite-ignore */ oauthBrowserModulePath);

    expect(mod.isAllowedOAuthUrl('https://accounts.google.com/o/oauth2/v2/auth?state=abc')).not.toBeNull();
    expect(mod.isAllowedOAuthUrl('https://insiderview-cloud-sync.insiderview-app.workers.dev/api/auth/google/callback')).not.toBeNull();
    expect(mod.isAllowedOAuthUrl('http://accounts.google.com/insecure')).toBeNull();
    expect(mod.isAllowedOAuthUrl('https://evil.example.com/phish')).toBeNull();

    expect(
      mod.shouldUseDedicatedAppPopup(new URL('https://accounts.google.com/o/oauth2/v2/auth')),
    ).toBe(true);
    expect(
      mod.shouldUseDedicatedAppPopup(new URL('https://insiderview-cloud-sync.insiderview-app.workers.dev/api/health')),
    ).toBe(false);

    expect(
      mod.parseBrowserExeFromRegistryCommand(
        '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --single-argument %1',
      ),
    ).toEqual({
      exePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      processName: 'msedge',
    });
    expect(
      mod.parseBrowserExeFromRegistryCommand(
        '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" -- "%1"',
      ),
    ).toEqual({
      exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      processName: 'chrome',
    });
    expect(
      mod.parseBrowserExeFromRegistryCommand('"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -url "%1"'),
    ).toBeNull();

    // Multi-tab Edge window MUST never be matched as safe to close
    expect(
      mod.isSafeTrackedPopupTitleForClose(
        'Signed in to Insiderview — Insiderview and 4 more pages - Personal - Microsoft\u200B Edge',
      ),
    ).toBe(false);
    expect(mod.isSafeTrackedPopupTitleForClose('Signed in to Insiderview — Insiderview')).toBe(true);
    expect(
      mod.isExactOAuthSuccessPopupTitle('Signed in to Insiderview\u200B — Insiderview'),
    ).toBe(true);
    expect(
      mod.isExactOAuthSuccessPopupTitle(
        'Signed in to Insiderview — Insiderview - Personal - Microsoft Edge',
      ),
    ).toBe(false);
  });

  it('ships a multi-resolution Insiderview Windows desktop icon in build/icon.ico', () => {
    const icoPath = path.resolve(process.cwd(), 'build', 'icon.ico');
    const pngPath = path.resolve(process.cwd(), 'build', 'icon.png');
    expect(fs.existsSync(icoPath)).toBe(true);
    expect(fs.existsSync(pngPath)).toBe(true);

    const buf = fs.readFileSync(icoPath);
    // Valid ICO header: reserved=0, type=1 (icon), count >= 6
    expect(buf.readUInt16LE(0)).toBe(0);
    expect(buf.readUInt16LE(2)).toBe(1);
    const count = buf.readUInt16LE(4);
    expect(count).toBeGreaterThanOrEqual(6);

    const sizes: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const entryOffset = 6 + i * 16;
      const w = buf.readUInt8(entryOffset);
      sizes.push(w === 0 ? 256 : w);
    }
    expect(sizes).toContain(256);
    expect(sizes).toContain(48);
    expect(sizes).toContain(32);
    expect(sizes).toContain(16);

    // NSIS custom install script refreshes shortcut icon path & Windows IconCache
    const nshPath = path.resolve(process.cwd(), 'build', 'installer.nsh');
    expect(fs.existsSync(nshPath)).toBe(true);
    const nshText = fs.readFileSync(nshPath, 'utf-8');
    expect(nshText).toContain('insiderview-icon.ico');
    expect(nshText).toContain('ie4uinit.exe');
    expect(nshText).toContain('SHChangeNotify');
  });

  it('floats OhlcHeader transparently over the chart canvas without a solid bar background', () => {
    const auraCss = fs.readFileSync(path.resolve(process.cwd(), 'src', 'styles', 'aura.css'), 'utf-8');
    const globalsCss = fs.readFileSync(path.resolve(process.cwd(), 'src', 'styles', 'globals.css'), 'utf-8');
    const auraHeaderMatch = /\.chart-header-overlay\s*\{[^}]+\}/.exec(auraCss);
    const globalsHeaderMatch = /\.chart-header-overlay\s*\{[^}]+\}/.exec(globalsCss);
    expect(auraHeaderMatch?.[0]).toContain('position: absolute');
    expect(auraHeaderMatch?.[0]).toContain('background: transparent');
    expect(auraHeaderMatch?.[0]).toContain('pointer-events: none');
    expect(globalsHeaderMatch?.[0]).toContain('position: absolute');
    expect(globalsHeaderMatch?.[0]).toContain('background: transparent');
  });
});
