import { app, BrowserWindow, session, shell, type WebContents } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logDesktopEvent } from './logger';

export function isAllowedApplicationNavigation(candidate: string, isDev: boolean, appPath = app.getAppPath()): boolean {
  try {
    const url = new URL(candidate);
    if (isDev) {
      return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port === '5173' &&
        !url.username && !url.password;
    }
    if (url.protocol !== 'file:' || url.host !== '') return false;
    const requestedPath = path.normalize(fileURLToPath(url)).toLowerCase();
    const allowedPath = path.normalize(path.join(appPath, 'dist', 'index.html')).toLowerCase();
    return requestedPath === allowedPath;
  } catch {
    return false;
  }
}

export const DEFAULT_CLOUD_WORKER_ORIGIN =
  'https://insiderview-cloud-sync.insiderview-app.workers.dev';

const ALLOWED_APP_WEB_ORIGINS = new Set<string>([
  'https://app.insiderview.in',
  'https://insiderview.in',
  'https://insiderview-web.pages.dev',
  'https://insiderview.pages.dev',
]);

export function getPinnedWorkerOrigins(): string[] {
  const origins = new Set<string>([DEFAULT_CLOUD_WORKER_ORIGIN]);
  const envOverrides = [
    process.env.INSIDERVIEW_CLOUD_WORKER_URL,
    process.env.CLOUD_SYNC_URL,
    process.env.VITE_CLOUD_SYNC_URL,
  ];
  for (const raw of envOverrides) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    try {
      const parsed = new URL(raw.trim());
      if (parsed.protocol === 'https:' && parsed.hostname && !parsed.username && !parsed.password) {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore malformed env overrides
    }
  }
  return Array.from(origins);
}

function isPinnedWorkerUrl(rawUrl: string, pinnedOrigins: ReadonlySet<string>): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && pinnedOrigins.has(parsed.origin);
  } catch {
    return false;
  }
}

const ALLOWED_EXTERNAL_POPUP_HOSTS = new Set<string>([
  'gemini.google.com',
  'insiderview-web.pages.dev',
  'insiderview.pages.dev',
  'app.insiderview.in',
  'insiderview.in',
  // Official Broker Developer / API Portals (Unified 13-Broker Hub)
  'myapi.fyers.in',
  'api-t1.fyers.in',
  'api.fyers.in',
  'login.fyers.in',
  'web.dhan.co',
  'developers.kite.trade',
  'kite.zerodha.com',
  'account.upstox.com',
  'api.upstox.com',
  'smartapi.angelbroking.com',
  'invest.motilaloswal.com',
  'groww.in',
  'developers.stocknote.com',
  'www.5paisa.com',
  'dev-openapi.5paisa.com',
  'sahi.com',
  'coindcx.com',
  'www.delta.exchange',
  'india.delta.exchange',
  'www.metatrader5.com',
  'www.exness.com',
]);

export function isAllowedExternalBrowserPopup(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol === 'https:' &&
      !parsed.username &&
      !parsed.password &&
      ALLOWED_EXTERNAL_POPUP_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      return parsed;
    }
  } catch {
    // Reject malformed URLs
  }
  return null;
}

const sessionPolicyApplied = new WeakSet<object>();
const guardedWebContents = new WeakSet<object>();
let webContentsCreatedHookAttached = false;

export function buildCspDirectives(
  isDev: boolean,
  pinnedWorkerOrigins: string[] = getPinnedWorkerOrigins(),
): string {
  const pinnedWorkerCsp = pinnedWorkerOrigins.join(' ');
  const binanceMarketWsCsp =
    'wss://fstream.binance.com wss://data-stream.binance.vision wss://stream.binance.com:9443';

  return isDev
    ? [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "worker-src 'self' blob:",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: https://lh3.googleusercontent.com",
        "font-src 'self' data:",
        `connect-src 'self' ws://127.0.0.1:5173 http://127.0.0.1:5173 http://127.0.0.1:* ws://127.0.0.1:* ${pinnedWorkerCsp} https://insiderview-web.pages.dev https://api.telegram.org ${binanceMarketWsCsp}`,
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
      ].join('; ')
    : [
        "default-src 'self'",
        "script-src 'self'",
        "worker-src 'self' blob:",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: https://lh3.googleusercontent.com",
        "font-src 'self' data:",
        `connect-src 'self' ${pinnedWorkerCsp} https://insiderview-web.pages.dev https://api.telegram.org ${binanceMarketWsCsp}`,
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
      ].join('; ');
}

function applyWebContentsGuards(
  webContents: WebContents,
  isDev: boolean,
  appWindows?: Set<BrowserWindow>,
): void {
  if (!webContents || guardedWebContents.has(webContents)) return;
  guardedWebContents.add(webContents);

  // Unconditionally block <webview> tag attachment across all frames
  webContents.on('will-attach-webview', (event, _webPreferences, params) => {
    event.preventDefault();
    logDesktopEvent('security_webview_blocked', 'Blocked unauthorized <webview> attachment', 'WARN', {
      src: params?.src,
    });
  });

  // Register any authorized internal window.open() child BrowserWindow into appWindows
  // so validateIpcSender accepts its legitimate IPC calls and cleans up on close.
  webContents.on('did-create-window', (childWin) => {
    if (appWindows && childWin && !childWin.isDestroyed()) {
      appWindows.add(childWin);
      childWin.on('closed', () => {
        appWindows.delete(childWin);
      });
    }
  });

  // Allow authorized internal application pop-out windows (e.g. Option Chain new window)
  // and delegate explicitly allowlisted external links (e.g. Gemini Web) to the OS browser.
  webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedApplicationNavigation(url, isDev)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1400,
          height: 900,
          minWidth: 1024,
          minHeight: 680,
          frame: true,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            preload: path.join(__dirname, 'preload.js'),
          },
        },
      };
    }
    const allowedExternal = isAllowedExternalBrowserPopup(url);
    if (allowedExternal && typeof shell?.openExternal === 'function') {
      void shell.openExternal(allowedExternal.toString()).catch(() => {});
      return { action: 'deny' };
    }
    logDesktopEvent('security_popup_blocked', `Blocked unauthorized popup window to: ${url}`, 'WARN', { url });
    return { action: 'deny' };
  });

  // Only the exact application origin (dev) or bundled entry point (production) may load.
  const rejectUntrustedNavigation = (event: Electron.Event, navigationUrl: string) => {
    if (isAllowedApplicationNavigation(navigationUrl, isDev)) return;
    event.preventDefault();
    logDesktopEvent('security_navigation_blocked', `Blocked unauthorized navigation to: ${navigationUrl}`, 'WARN', {
      navigationUrl,
    });
  };
  webContents.on('will-navigate', rejectUntrustedNavigation);
  webContents.on('will-redirect', rejectUntrustedNavigation);
}

/**
 * Enforces strict Content Security Policy (CSP), blocks external navigation,
 * denies all permission requests, and blocks popup window creation.
 */
export function applySecurityPolicy(
  mainWindow: BrowserWindow,
  isDev: boolean,
  appWindows?: Set<BrowserWindow>,
): void {
  const targetSession = mainWindow.webContents?.session ?? session.defaultSession;
  if (targetSession && !sessionPolicyApplied.has(targetSession)) {
    sessionPolicyApplied.add(targetSession);
    const pinnedWorkerOrigins = getPinnedWorkerOrigins();
    const pinnedOriginSet = new Set(pinnedWorkerOrigins);
    const cspDirectives = buildCspDirectives(isDev, pinnedWorkerOrigins);

    // Packaged Electron Desktop loads bundled `dist/index.html` over `file://` (`Origin: null`).
    // Rewrite Origin ONLY for our pinned Worker origin(s) inside the trusted Electron app so
    // the public Worker keeps strict non-wildcard CORS without ever allowlisting `null` globally.
    if (!isDev) {
      const workerUrlFilter = {
        urls: pinnedWorkerOrigins.map((origin) => `${origin}/*`),
      };
      targetSession.webRequest.onBeforeSendHeaders(workerUrlFilter, (details, callback) => {
        if (!isPinnedWorkerUrl(details.url, pinnedOriginSet)) {
          callback({ requestHeaders: details.requestHeaders });
          return;
        }
        const reqHeaders = { ...(details.requestHeaders ?? {}) };
        const existingOriginKey = Object.keys(reqHeaders).find((k) => k.toLowerCase() === 'origin');
        const curOrigin = existingOriginKey ? String(reqHeaders[existingOriginKey] || '') : '';
        if (!curOrigin || curOrigin === 'null') {
          if (existingOriginKey) delete reqHeaders[existingOriginKey];
          reqHeaders['Origin'] = 'https://app.insiderview.in';
        }
        callback({ requestHeaders: reqHeaders });
      });
    }

    targetSession.webRequest.onHeadersReceived((details, callback) => {
      const headers = Object.entries(details.responseHeaders ?? {});
      const existingCsp = headers
        .filter(([name]) => name.toLowerCase() === 'content-security-policy')
        .flatMap(([, values]) => values ?? []);
      const nextHeaders: Record<string, string[]> = {
        ...Object.fromEntries(headers.filter(([name]) => name.toLowerCase() !== 'content-security-policy')),
        'Content-Security-Policy': [...existingCsp, cspDirectives],
      };
      if (!isDev && isPinnedWorkerUrl(details.url, pinnedOriginSet)) {
        const acaoKey = Object.keys(nextHeaders).find((k) => k.toLowerCase() === 'access-control-allow-origin');
        const acaoVals = acaoKey ? nextHeaders[acaoKey] : [];
        if (acaoKey && acaoVals?.some((v) => ALLOWED_APP_WEB_ORIGINS.has(v))) {
          delete nextHeaders[acaoKey];
          // Map allowlisted app Origin on our pinned Worker response for packaged file:// null-origin renderer
          nextHeaders['Access-Control-Allow-Origin'] = ['null'];
        }
      }
      callback({ responseHeaders: nextHeaders });
    });

    // Deny all browser permission requests EXCEPT audio-only microphone and desktop notifications on our trusted app origin
    targetSession.setPermissionCheckHandler?.((webContents, permission, requestingOrigin, details) => {
      const originUrl =
        (typeof webContents?.getURL === 'function' ? webContents.getURL() : '') || requestingOrigin || '';
      if (!isAllowedApplicationNavigation(originUrl, isDev)) {
        return false;
      }
      if (permission === 'notifications') {
        return true;
      }
      if (permission === 'media') {
        const mediaType = (details as { mediaType?: string } | undefined)?.mediaType;
        return !mediaType || mediaType === 'audio';
      }
      return false;
    });

    targetSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const originUrl = typeof webContents?.getURL === 'function' ? webContents.getURL() : '';
      const mediaTypes = (details as { mediaTypes?: string[] } | undefined)?.mediaTypes;
      const isTrustedOrigin = isAllowedApplicationNavigation(originUrl, isDev);
      if (permission === 'notifications' && isTrustedOrigin) {
        callback(true);
        return;
      }
      const isAudioOnlyMic =
        permission === 'media' &&
        isTrustedOrigin &&
        Array.isArray(mediaTypes) &&
        mediaTypes.length > 0 &&
        mediaTypes.every((t) => t === 'audio');
      if (isAudioOnlyMic) {
        callback(true);
        return;
      }
      logDesktopEvent('security_permission_blocked', `Blocked permission request: ${permission}`, 'WARN', {
        permission,
      });
      callback(false);
    });
  }

  if (!webContentsCreatedHookAttached && typeof app?.on === 'function') {
    webContentsCreatedHookAttached = true;
    app.on('web-contents-created', (_event, contents) => {
      applyWebContentsGuards(contents, isDev, appWindows);
    });
  }

  applyWebContentsGuards(mainWindow.webContents, isDev, appWindows);
}
