import http from 'node:http';
import crypto from 'node:crypto';
import { shell } from 'electron';
import type { TradingBrokerId } from './trading-vault';

export interface OAuthCallbackPayload {
  broker: TradingBrokerId;
  authCode?: string;
  accessToken?: string;
  accountId?: string;
  state?: string;
  error?: string;
}

const DEFAULT_LOOPBACK_PORT = 41937;

function renderHtmlResult(title: string, detail: string, ok: boolean): string {
  const accent = ok ? '#10B981' : '#F43F5E';
  const autoCloseScript = ok
    ? `<script>setTimeout(function(){try{window.open('','_self');}catch(e){}try{window.close();}catch(e){}}, 600);</script>`
    : '';
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${title} — Insiderview</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0B0E14; color: #E2E8F0; display: grid; place-items: center; min-height: 100vh; }
    .card { max-width: 440px; padding: 28px; border-radius: 14px; background: #121826; border: 1px solid ${accent}; text-align: center; box-shadow: 0 20px 60px rgba(0,0,0,0.45); }
    h1 { margin: 0 0 10px; font-size: 18px; color: ${accent}; }
    p { margin: 0; font-size: 13px; color: #94A3B8; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
    <p>${detail}</p>
  </div>
  ${autoCloseScript}
</body>
</html>`;
}

/**
 * Parses deep-link callback URLs of the form:
 * insiderview://broker-auth?broker=fyers&auth_code=...&token=...&account_id=...
 */
export function parseBrokerDeepLink(rawUrl: string): OAuthCallbackPayload | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'insiderview:') return null;
    const hostOrPath = `${parsed.hostname}${parsed.pathname}`.toLowerCase();
    if (!hostOrPath.includes('broker-auth')) return null;

    const brokerRaw = (parsed.searchParams.get('broker') || '').toUpperCase();
    if (brokerRaw !== 'FYERS' && brokerRaw !== 'COINDCX' && brokerRaw !== 'EXNESS') {
      return null;
    }

    return {
      broker: brokerRaw as TradingBrokerId,
      authCode:
        parsed.searchParams.get('auth_code') ||
        parsed.searchParams.get('code') ||
        undefined,
      accessToken:
        parsed.searchParams.get('access_token') ||
        parsed.searchParams.get('token') ||
        undefined,
      accountId: parsed.searchParams.get('account_id') || undefined,
      state: parsed.searchParams.get('state') || undefined,
      error: parsed.searchParams.get('error') || undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Starts a short-lived local loopback OAuth listener on 127.0.0.1 and launches
 * the official broker login page in the user's system browser.
 * Automatically shuts down once the callback arrives or times out.
 */
let activeLoopbackServer: http.Server | null = null;
let activeLoopbackAbort: ((reason: string) => void) | null = null;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function runBrowserOAuthFlow(params: {
  broker: TradingBrokerId;
  buildAuthUrl: (redirectUri: string, state: string) => string;
  preferredRedirectUri?: string;
  timeoutMs?: number;
  onStateGenerated?: (state: string) => void;
}): Promise<OAuthCallbackPayload> {
  // Abort & close any stale prior loopback listener before starting a new OAuth attempt (prevents EADDRINUSE)
  if (activeLoopbackAbort) {
    try {
      activeLoopbackAbort('Superseded by a newer OAuth login attempt.');
    } catch {
      // ignore
    }
    activeLoopbackAbort = null;
  }
  if (activeLoopbackServer) {
    try {
      (activeLoopbackServer as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
      activeLoopbackServer.close();
    } catch {
      // ignore
    }
    activeLoopbackServer = null;
  }

  const state = crypto.randomBytes(16).toString('hex');
  params.onStateGenerated?.(state);
  const timeoutMs = params.timeoutMs ?? 180_000;

  let listenPort = DEFAULT_LOOPBACK_PORT;
  let redirectHost = '127.0.0.1';
  let callbackPath = `/callback/${params.broker.toLowerCase()}`;

  if (params.preferredRedirectUri) {
    try {
      const u = new URL(params.preferredRedirectUri);
      if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') {
        redirectHost = u.hostname;
        if (u.port) {
          const parsedPort = Number(u.port);
          if (Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535) {
            listenPort = parsedPort;
          }
        }
        if (u.pathname) callbackPath = u.pathname;
      }
    } catch {
      // Fall back to default loopback
    }
  }

  return new Promise<OAuthCallbackPayload>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;

    const server = http.createServer((req, res) => {
      if (!req.url) {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }

      const reqUrl = new URL(req.url, `http://${redirectHost}:${listenPort}`);
      const isExpectedPath =
        reqUrl.pathname === callbackPath ||
        reqUrl.pathname.startsWith('/callback') ||
        (callbackPath === '/' && reqUrl.pathname === '/');
      if (!isExpectedPath) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }

      const authCode =
        reqUrl.searchParams.get('auth_code') ||
        reqUrl.searchParams.get('code') ||
        undefined;
      const accessToken =
        reqUrl.searchParams.get('access_token') ||
        reqUrl.searchParams.get('token') ||
        undefined;
      const accountId = reqUrl.searchParams.get('account_id') || undefined;
      const returnedState = reqUrl.searchParams.get('state') || undefined;
      const errParam = reqUrl.searchParams.get('error') || undefined;

      const finishAfterResponse = (payload: OAuthCallbackPayload) => {
        if (settled) return;
        settled = true;
        let closed = false;
        const doClose = () => {
          if (closed) return;
          closed = true;
          cleanup();
        };
        res.once('finish', doClose);
        const fallbackClose = setTimeout(doClose, 250);
        fallbackClose.unref?.();
        resolve(payload);
      };

      if (errParam) {
        const safeErr = escapeHtml(errParam);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
        res.end(
          renderHtmlResult(
            `${params.broker} Login Cancelled`,
            `Broker returned: ${safeErr}. You can close this tab and return to Insiderview Desktop.`,
            false,
          ),
        );
        finishAfterResponse({ broker: params.broker, error: errParam });
        return;
      }

      // CSRF protection: verify OAuth state is present and matches the nonce we generated
      if (!returnedState || returnedState !== state) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
        res.end(
          renderHtmlResult(
            `${params.broker} Security Check Failed`,
            'OAuth state mismatch detected. Please close this tab and retry login from Insiderview Desktop.',
            false,
          ),
        );
        finishAfterResponse({ broker: params.broker, error: 'OAuth state mismatch (CSRF check failed)' });
        return;
      }

      if (!authCode && !accessToken) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
        res.end(
          renderHtmlResult(
            `${params.broker} Auth Code Missing`,
            'No auth_code or access_token was received in callback URL. Please retry login from Insiderview Desktop.',
            false,
          ),
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
      res.end(
        renderHtmlResult(
          `${params.broker} Connected`,
          'Authentication captured securely by Insiderview Desktop Trading Vault. You can close this browser tab now.',
          true,
        ),
      );
      finishAfterResponse({
        broker: params.broker,
        authCode,
        accessToken,
        accountId,
        state: returnedState,
      });
    });

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (activeLoopbackServer === server) {
        activeLoopbackServer = null;
        activeLoopbackAbort = null;
      }
      try {
        (server as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
        server.close();
      } catch {
        // Ignore close errors
      }
    };

    const failFlow = (reason: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(reason));
    };

    server.on('error', (err) => {
      failFlow(`OAuth loopback listener failed on 127.0.0.1:${listenPort}: ${err.message}`);
    });

    activeLoopbackServer = server;
    activeLoopbackAbort = failFlow;
    server.listen(listenPort, '127.0.0.1', () => {
      server.unref?.();
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
      const redirectUri = `http://${redirectHost}:${actualPort}${callbackPath}`;
      const authUrl = params.buildAuthUrl(redirectUri, state);

      timer = setTimeout(() => {
        failFlow(`${params.broker} browser login timed out after ${Math.round(timeoutMs / 1000)}s.`);
      }, timeoutMs);
      timer.unref?.();

      void shell.openExternal(authUrl).catch((err) => {
        failFlow(`Failed to launch browser login: ${err instanceof Error ? err.message : String(err)}`);
      });
    });
  });
}
