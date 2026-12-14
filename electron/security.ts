import { app, BrowserWindow, session } from 'electron';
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

/**
 * Enforces strict Content Security Policy (CSP), blocks external navigation,
 * denies all permission requests, and blocks popup window creation.
 */
export function applySecurityPolicy(mainWindow: BrowserWindow, isDev: boolean): void {
  const cspDirectives = isDev
    ? [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "worker-src 'self' blob:",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: https://lh3.googleusercontent.com",
        "font-src 'self' data:",
        "connect-src 'self' ws://127.0.0.1:5173 http://127.0.0.1:5173 http://127.0.0.1:* ws://127.0.0.1:* https://*.workers.dev https://insiderview-web.pages.dev",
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
        "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:* https://*.workers.dev https://insiderview-web.pages.dev",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
      ].join('; ');

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = Object.entries(details.responseHeaders ?? {});
    const existingCsp = headers
      .filter(([name]) => name.toLowerCase() === 'content-security-policy')
      .flatMap(([, values]) => values ?? []);
    callback({
      responseHeaders: {
        ...Object.fromEntries(headers.filter(([name]) => name.toLowerCase() !== 'content-security-policy')),
        'Content-Security-Policy': [...existingCsp, cspDirectives],
      },
    });
  });

  // Deny all browser permission requests (camera, microphone, geolocation, notifications, etc.)
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    logDesktopEvent('security_permission_blocked', `Blocked permission request: ${permission}`, 'WARN', {
      permission,
    });
    callback(false);
  });

  // Allow authorized internal application pop-out windows (e.g. Option Chain new window)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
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
            preload: path.join(__dirname, 'preload.js'),
          },
        },
      };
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
  mainWindow.webContents.on('will-navigate', rejectUntrustedNavigation);
  mainWindow.webContents.on('will-redirect', rejectUntrustedNavigation);
}
