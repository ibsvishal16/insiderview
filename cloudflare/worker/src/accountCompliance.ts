/**
 * Google Play Store Compliance Module for Insiderview Cloud Edge Worker:
 *  - Permanent Account & Cloud Data Deletion (`DELETE /api/auth/account` + web form `/account-delete`)
 *  - Public hosted Privacy Policy (`GET /privacy`)
 *  - Public hosted Terms of Service & Paper-Trading / Non-SEBI Disclaimer (`GET /terms`)
 */

import { isValidEmail, normalizeEmail, verifyPassword } from './auth';
import { deleteOtpCache } from './authOAuthOtp';
import { revokeAllUserSessions } from './sessionSecurity';
import type { WorkerEnv } from './types';

const DUMMY_PBKDF2_HASH =
  'pbkdf2_sha256$100000$00112233445566778899aabbccddeeff$00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

export interface AccountDeletionResult {
  ok: boolean;
  deleted: boolean;
  userId?: string;
  clearedScopes?: string[];
  error?: string;
}

/**
 * Permanently erases a user account and ALL associated synced cloud data, push tokens,
 * encrypted broker connections, and auth artifacts from Cloudflare D1.
 */
export async function permanentlyDeleteUserAccount(
  env: WorkerEnv,
  userId: string,
  userEmail?: string | null,
): Promise<AccountDeletionResult> {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) {
    return { ok: false, deleted: false, error: 'Valid userId is required.' };
  }

  let resolvedEmail = userEmail ? normalizeEmail(userEmail) : '';
  if (!resolvedEmail) {
    try {
      const row = await env.DB.prepare('SELECT email FROM users WHERE id = ?')
        .bind(cleanUserId)
        .first<{ email: string }>();
      if (row?.email) resolvedEmail = normalizeEmail(row.email);
    } catch {
      // Best-effort email lookup
    }
  }

  const clearedScopes: string[] = [];
  const criticalFailures: string[] = [];
  const tryDelete = async (scope: string, sql: string, critical: boolean, ...binds: unknown[]) => {
    try {
      await env.DB.prepare(sql).bind(...binds).run();
      clearedScopes.push(scope);
    } catch (err) {
      const msg = String(err instanceof Error ? err.message : err || '').toLowerCase();
      const missingTable = msg.includes('no such table') || msg.includes('no such column');
      if (critical && !missingTable) {
        criticalFailures.push(scope);
      }
    }
  };

  // Delete all dependent user data BEFORE deleting `users` or revoking the caller's session so
  // any transient D1 error leaves the account intact and allows the user to cleanly retry!
  await tryDelete('user_broker_connections', 'DELETE FROM user_broker_connections WHERE user_id = ?', true, cleanUserId);
  await tryDelete('coindcx_order_idempotency', 'DELETE FROM coindcx_order_idempotency WHERE user_id = ?', true, cleanUserId);
  await tryDelete('user_trading_risk_caps', 'DELETE FROM user_trading_risk_caps WHERE user_id = ?', true, cleanUserId);
  await tryDelete('user_daily_trading_usage', 'DELETE FROM user_daily_trading_usage WHERE user_id = ?', true, cleanUserId);
  await tryDelete('user_known_devices', 'DELETE FROM user_known_devices WHERE user_id = ?', true, cleanUserId);
  await tryDelete('security_audit_logs', 'DELETE FROM security_audit_logs WHERE user_id = ?', true, cleanUserId);
  await tryDelete('oauth_identities', 'DELETE FROM oauth_identities WHERE user_id = ?', true, cleanUserId);
  await tryDelete('sync_entities', 'DELETE FROM sync_entities WHERE user_id = ?', true, cleanUserId);
  await tryDelete('push_device_tokens', 'DELETE FROM push_device_tokens WHERE user_id = ?', true, cleanUserId);
  await tryDelete('ai_daily_quota', 'DELETE FROM ai_daily_quota WHERE subject_key = ?', true, `user:${cleanUserId}`);
  await tryDelete('user_ai_wallet', 'DELETE FROM user_ai_wallet WHERE user_id = ?', true, cleanUserId);
  await tryDelete('ai_credit_ledger', 'DELETE FROM ai_credit_ledger WHERE user_id = ?', true, cleanUserId);
  await tryDelete('revoked_jwt_ids', 'DELETE FROM revoked_jwt_ids WHERE user_id = ?', false, cleanUserId);
  await tryDelete('security_integrity_nonces', 'DELETE FROM security_integrity_nonces WHERE user_id = ?', false, cleanUserId);
  await tryDelete('oauth_pending_sessions', 'DELETE FROM oauth_pending_sessions WHERE user_id = ?', false, cleanUserId);
  await tryDelete('oauth_session_refresh_tokens', 'DELETE FROM oauth_session_refresh_tokens WHERE user_id = ?', false, cleanUserId);
  const escapeSqlLike = (val: string): string =>
    val.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
  const escapedUserId = escapeSqlLike(cleanUserId);

  await tryDelete('broker_request_votes', 'DELETE FROM broker_request_votes WHERE voter_key = ?', false, `user:${cleanUserId}`);
  await tryDelete(
    'security_rate_limits',
    "DELETE FROM security_rate_limits WHERE bucket_key LIKE ? ESCAPE '\\'",
    false,
    `%:${escapedUserId}`,
  );
  if (resolvedEmail) {
    await deleteOtpCache(resolvedEmail);
    const escapedEmail = escapeSqlLike(resolvedEmail);
    await tryDelete('email_otps', 'DELETE FROM email_otps WHERE email = ?', false, resolvedEmail);
    await tryDelete(
      'security_rate_limits_email',
      "DELETE FROM security_rate_limits WHERE bucket_key LIKE ? ESCAPE '\\'",
      false,
      `%:${escapedEmail}`,
    );
  }

  if (criticalFailures.length > 0) {
    return {
      ok: false,
      deleted: false,
      userId: cleanUserId,
      clearedScopes,
      error: `Account deletion could not complete cleanly (${criticalFailures.join(', ')}). Please retry.`,
    };
  }

  // All sensitive child data erased cleanly — now revoke all active sessions & delete the user record
  try {
    await revokeAllUserSessions(env, cleanUserId);
  } catch {
    criticalFailures.push('session_revocation');
  }
  await tryDelete('user_refresh_tokens', 'DELETE FROM user_refresh_tokens WHERE user_id = ?', true, cleanUserId);
  if (criticalFailures.length > 0) {
    return {
      ok: false,
      deleted: false,
      userId: cleanUserId,
      clearedScopes,
      error: `Account deletion could not revoke all sessions cleanly (${criticalFailures.join(', ')}). Please retry.`,
    };
  }
  await tryDelete('users', 'DELETE FROM users WHERE id = ?', true, cleanUserId);

  if (criticalFailures.length > 0) {
    return {
      ok: false,
      deleted: false,
      userId: cleanUserId,
      clearedScopes,
      error: `Account deletion could not complete cleanly (${criticalFailures.join(', ')}). Please retry.`,
    };
  }

  return {
    ok: true,
    deleted: true,
    userId: cleanUserId,
    clearedScopes,
  };
}

/**
 * Public web deletion handler so users who already uninstalled the Android app can
 * still permanently delete their Insiderview account & cloud data per Google Play Policy.
 */
export async function deleteAccountByEmailAndPassword(
  env: WorkerEnv,
  rawEmail: string,
  password: string,
): Promise<{ status: number; body: AccountDeletionResult }> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email) || !password || password.length < 6) {
    return {
      status: 400,
      body: { ok: false, deleted: false, error: 'Enter your registered email and account password.' },
    };
  }

  const user = await env.DB.prepare('SELECT id, email, password_hash FROM users WHERE email = ?')
    .bind(email)
    .first<{ id: string; email: string; password_hash: string }>();

  if (!user) {
    // Run constant-work dummy PBKDF2 check & return generic 401 to prevent email enumeration
    await verifyPassword(password, DUMMY_PBKDF2_HASH);
    return {
      status: 401,
      body: {
        ok: false,
        deleted: false,
        error:
          'Invalid email or password. If you signed up with Google Sign-In, sign in inside the Insiderview app and use Menu -> Delete Account.',
      },
    };
  }

  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) {
    return {
      status: 401,
      body: {
        ok: false,
        deleted: false,
        error:
          'Invalid email or password. If you signed up with Google Sign-In, sign in inside the Insiderview app and use Menu -> Delete Account.',
      },
    };
  }

  const res = await permanentlyDeleteUserAccount(env, user.id, user.email);
  return { status: res.ok ? 200 : 500, body: res };
}

/**
 * GDPR Art. 20 / India DPDP Data Portability Export (`GET /api/auth/account/export`).
 * Exports user profile, synced entities, masked broker connection metadata, and risk caps.
 * Strictly omits password hashes, refresh token hashes, and encrypted broker secret payloads.
 */
export async function exportUserAccountData(
  env: WorkerEnv,
  userId: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) {
    return { status: 400, body: { ok: false, error: 'Valid userId is required.' } };
  }

  let profile: { id: string; email: string; display_name?: string; created_at_ms?: number } | null = null;
  try {
    profile = await env.DB.prepare('SELECT id, email, display_name, created_at_ms FROM users WHERE id = ? LIMIT 1')
      .bind(cleanUserId)
      .first<{ id: string; email: string; display_name?: string; created_at_ms?: number }>();
  } catch {
    profile = null;
  }

  const safeAll = async <T>(sql: string, ...binds: unknown[]): Promise<T[]> => {
    try {
      const res = await env.DB.prepare(sql).bind(...binds).all<T>();
      return Array.isArray(res.results) ? res.results : [];
    } catch {
      return [];
    }
  };

  const syncEntities = await safeAll<{
    entity_type: string;
    entity_key: string;
    payload_json: string;
    deleted: number;
    updated_at_ms: number;
  }>(
    'SELECT entity_type, entity_key, payload_json, deleted, updated_at_ms FROM sync_entities WHERE user_id = ? ORDER BY updated_at_ms DESC LIMIT 2000',
    cleanUserId,
  );

  const brokerConnections = await safeAll<{
    broker_id: string;
    status: string;
    verified: number;
    is_primary: number;
    connect_mode: string;
    client_label: string;
    connected_at_ms: number;
    updated_at_ms: number;
  }>(
    'SELECT broker_id, status, verified, is_primary, connect_mode, client_label, connected_at_ms, updated_at_ms FROM user_broker_connections WHERE user_id = ?',
    cleanUserId,
  );

  const pushDevices = await safeAll<{ platform: string; updated_at_ms: number }>(
    'SELECT platform, updated_at_ms FROM push_device_tokens WHERE user_id = ?',
    cleanUserId,
  );

  const auditEvents = await safeAll<{
    event_type: string;
    severity: string;
    summary: string;
    created_at_ms: number;
  }>(
    'SELECT event_type, severity, summary, created_at_ms FROM security_audit_logs WHERE user_id = ? ORDER BY created_at_ms DESC LIMIT 200',
    cleanUserId,
  );

  return {
    status: 200,
    body: {
      ok: true,
      exportedAtIso: new Date().toISOString(),
      account: profile
        ? {
            id: profile.id,
            email: profile.email,
            displayName: profile.display_name || null,
            createdAtMs: Number(profile.created_at_ms) || null,
          }
        : { id: cleanUserId },
      syncEntities: syncEntities.map((r) => ({
        entityType: r.entity_type,
        entityKey: r.entity_key,
        deleted: Boolean(r.deleted),
        updatedAtMs: Number(r.updated_at_ms) || 0,
        payload: (() => {
          try {
            return JSON.parse(r.payload_json);
          } catch {
            return {};
          }
        })(),
      })),
      brokerConnections: brokerConnections.map((b) => ({
        brokerId: b.broker_id,
        status: b.status,
        verified: Boolean(b.verified),
        isPrimary: Boolean(b.is_primary),
        connectMode: b.connect_mode,
        clientLabel: b.client_label,
        connectedAtMs: Number(b.connected_at_ms) || null,
        updatedAtMs: Number(b.updated_at_ms) || null,
      })),
      pushDevicesCount: pushDevices.length,
      recentSecurityAuditEvents: auditEvents,
    },
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wrapLegalHtml(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)} — Insiderview</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0B0F19; color: #E2E8F0; line-height: 1.65; }
    main { max-width: 760px; margin: 0 auto; padding: 28px 18px 56px; }
    .badge { display: inline-block; padding: 3px 9px; border-radius: 999px; background: rgba(41,98,255,0.18); color: #60A5FA; font-size: 11px; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; }
    h1 { font-size: 26px; margin: 10px 0 6px; color: #F8FAFC; }
    h2 { font-size: 17px; margin: 24px 0 8px; color: #F8FAFC; border-bottom: 1px solid #1E293B; padding-bottom: 6px; }
    p, li { color: #CBD5E1; font-size: 14px; }
    ul { padding-left: 20px; }
    .card { background: #111827; border: 1px solid #1F2937; border-radius: 12px; padding: 16px; margin: 16px 0; }
    .warn { background: rgba(245,158,11,0.12); border: 1px solid rgba(245,158,11,0.35); color: #FCD34D; }
    .danger { background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.4); }
    a { color: #60A5FA; }
    label { display: block; font-size: 12px; font-weight: 700; color: #94A3B8; margin: 10px 0 4px; }
    input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #334155; background: #0F172A; color: #F8FAFC; font-size: 14px; }
    button { margin-top: 14px; padding: 11px 16px; border-radius: 9px; border: none; background: #DC2626; color: #FFFFFF; font-size: 14px; font-weight: 800; cursor: pointer; width: 100%; }
    button:disabled { opacity: 0.6; cursor: wait; }
    .nav { display: flex; gap: 14px; flex-wrap: wrap; margin-top: 28px; padding-top: 16px; border-top: 1px solid #1E293B; font-size: 13px; }
  </style>
</head>
<body>
  <main>
    <span class="badge">Insiderview Platform · Legal &amp; Data Safety</span>
    <h1>${escapeHtml(title)}</h1>
    ${bodyHtml}
    <nav class="nav">
      <a href="/privacy">Privacy Policy</a>
      <a href="/terms">Terms &amp; Financial Disclaimer</a>
      <a href="/account-delete">Delete Account &amp; Data</a>
    </nav>
  </main>
</body>
</html>`;
}

export function renderPrivacyPolicyHtml(workerOrigin: string): string {
  const origin = escapeHtml(workerOrigin.replace(/\/+$/, ''));
  return wrapLegalHtml(
    'Privacy Policy',
    `<p>Effective Date: December 16, 2026 · Applies to Insiderview Mobile (Android), Insiderview Web, and Insiderview Desktop.</p>
    <div class="card">
      <strong>Summary:</strong> We collect only the minimum data needed to authenticate your account, sync your charts/alerts across your own devices, and securely store optional broker API connections you explicitly configure. We <strong>never sell</strong> your personal data or share it with third-party advertisers.
    </div>
    <h2>1. Data We Collect</h2>
    <ul>
      <li><strong>Account Information:</strong> Email address, display name, and salted PBKDF2-SHA256 password hash (or Google OAuth subject verification), plus transactional OTP delivery via Resend when Email OTP login or password reset is requested.</li>
      <li><strong>User Workspace Data:</strong> Watchlists, chart drawings, indicator layouts, price alerts, and simulated paper-trading balances/positions synced across your devices.</li>
      <li><strong>Optional Broker Connections:</strong> If you manually connect your own broker API (Dhan, Upstox, FYERS, Zerodha, Angel One, Motilal Oswal, Groww, Samco, 5paisa, Sahi, CoinDCX, or Delta Exchange), your credentials/tokens are encrypted at rest with <strong>AES-256-GCM</strong> using per-user HKDF-derived keys and are used solely to authenticate market data or explicitly authorized order execution requests for your session.</li>
      <li><strong>Optional AI Market-Tape &amp; Voice Processing:</strong> When you invoke Insiderview AI Analyst or Voice Talk, sanitized market-tape summaries or voice audio clips are processed ephemerally via Cloudflare Workers AI (LLM / Whisper) and are never used to train models or persisted beyond quota counters.</li>
      <li><strong>Security Audit Logs, Push Tokens &amp; Crash Diagnostics:</strong> Tamper-evident security audit logs (login devices, risk-cap changes, broker connect/order summaries), optional Firebase Cloud Messaging (FCM) device token (for background price alerts), and PII-scrubbed startup/crash metrics (no passwords, JWTs, emails, or API keys are ever logged).</li>
    </ul>
    <h2>2. Encryption &amp; Security</h2>
    <p>All traffic uses HTTPS/TLS encryption in transit. Cloud sync sessions use short-lived HS256 JWTs with rotating refresh tokens, Android local backups are disabled (<code>allowBackup=false</code>), and optional broker credentials are encrypted with AES-256-GCM.</p>
    <h2>3. Data Retention, Portability Export &amp; Permanent Account Deletion</h2>
    <p>Crash diagnostics are pruned automatically after 14 days. Under GDPR and India&apos;s DPDP Act, you may export your cloud data via <code>GET ${origin}/api/auth/account/export</code> (authenticated) or permanently delete your account and all cloud-synced data at any time:</p>
    <ul>
      <li><strong>In-App (Android / Web / Desktop):</strong> Open <em>Menu -&gt; Legal &amp; Account -&gt; Delete Account &amp; Cloud Data</em>.</li>
      <li><strong>Web Portal (even after uninstalling the app):</strong> Visit <a href="${origin}/account-delete">${origin}/account-delete</a>.</li>
    </ul>
    <h2>4. Grievance Officer &amp; Contact (India DPDP Act §13)</h2>
    <p>Privacy, data portability, or grievance requests: <a href="mailto:support@insiderview.app">support@insiderview.app</a> · DPDP Grievance Officer: <a href="mailto:grievance@insiderview.app">grievance@insiderview.app</a> (response SLA within 7 business days).</p>`,
  );
}

export function renderTermsAndDisclaimerHtml(): string {
  return wrapLegalHtml(
    'Terms of Service & Financial Disclaimer',
    `<p>Effective Date: December 26, 2026</p>
    <div class="card warn">
      <strong>IMPORTANT FINANCIAL &amp; PAPER TRADING DISCLAIMER:</strong><br/>
      Insiderview provides technical charting, market scanners, option-chain analytics, AI-assisted market tape commentary, and <strong>100% simulated Paper Trading</strong> strictly for educational and analytical purposes (Google Play Android builds support simulated Paper Trading and BYO market-data connectivity only).
      Insiderview is <strong>NOT</strong> a SEBI-registered investment advisor, research analyst, or stock broker. Nothing in this app constitutes buy/sell recommendations, financial advice, or guaranteed profits. Backtested or Monte Carlo quantitative results are hypothetical and do not guarantee future performance.
    </div>
    <h2>1. Simulated Paper Trading &amp; Optional BYO Live Execution</h2>
    <p>All paper trading accounts (NSE INR, Exness USD, CoinDCX INR, Binance USD) use virtual funds only. Brokerage fees, slippage, and Black-Scholes time decay estimates are mathematical simulations and may differ from live exchange executions. Where optional Bring-Your-Own (BYO) live order routing is enabled (Insiderview Desktop, Web, and Direct APK), all real-money orders are initiated solely by you using your own exchange/broker API keys and you bear 100% of market, leverage, and liquidation risk.</p>
    <h2>2. Bring-Your-Own (BYO) Broker Connectivity</h2>
    <p>Users may optionally connect their own broker APIs (Dhan, Upstox, FYERS, Zerodha, Angel One, Motilal Oswal, Groww, Samco, 5paisa, Sahi, CoinDCX, Delta Exchange, MT5) using their own credentials or official broker login. You are solely responsible for complying with your broker's API terms of service, exchange rules, and credential security (keep Withdrawals disabled on exchange API keys). You may disconnect and wipe any stored broker credentials at any time.</p>
    <h2>3. Market Data Accuracy</h2>
    <p>Real-time and delayed market feeds depend on third-party exchanges and broker APIs. Insiderview does not guarantee uninterrupted uptime or zero-latency accuracy during extreme market volatility.</p>
    <h2>4. Acceptable Use</h2>
    <p>You agree not to abuse API rate limits, redistribute exchange data commercially without proper licensing, or attempt unauthorized access to other users' workspaces.</p>`,
  );
}

export function renderWebAccountDeletionHtml(workerOrigin: string): string {
  const origin = escapeHtml(workerOrigin.replace(/\/+$/, ''));
  return wrapLegalHtml(
    'Delete Account & Cloud Data',
    `<p>Use this page to permanently delete your Insiderview account and erase all associated cloud data (synced charts, drawings, indicators, alerts, paper-trading records, FCM push tokens, and encrypted broker connections).</p>
    <div class="card">
      <strong>Fastest Method (In-App):</strong> Open <em>Insiderview Mobile -&gt; Menu -&gt; Delete Account &amp; Cloud Data</em>. Works for both Email/Password and Google Sign-In accounts immediately.
    </div>
    <div class="card danger">
      <strong>Web Account Deletion (Email &amp; Password Accounts):</strong>
      <form id="delForm">
        <label for="email">Registered Email Address</label>
        <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@example.com" />
        <label for="password">Account Password</label>
        <input id="password" name="password" type="password" required autocomplete="current-password" placeholder="Enter your password" />
        <label for="confirm">Type <code>DELETE</code> to confirm permanent erasure</label>
        <input id="confirm" name="confirm" type="text" required placeholder="DELETE" />
        <button id="submitBtn" type="submit">Permanently Delete My Account &amp; Data</button>
      </form>
      <p id="statusMsg" style="margin-top:12px;font-weight:700;"></p>
    </div>
    <script>
      const form = document.getElementById('delForm');
      const btn = document.getElementById('submitBtn');
      const msg = document.getElementById('statusMsg');
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const email = document.getElementById('email').value.trim();
        const password = document.getElementById('password').value;
        const confirm = document.getElementById('confirm').value.trim().toUpperCase();
        if (confirm !== 'DELETE') {
          msg.style.color = '#F87171';
          msg.textContent = 'Please type DELETE exactly to confirm permanent account deletion.';
          return;
        }
        btn.disabled = true;
        msg.style.color = '#93C5FD';
        msg.textContent = 'Deleting account and erasing all cloud records...';
        try {
          const r = await fetch('${origin}/api/auth/account/delete-by-credentials', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password, confirmText: 'DELETE' }),
          });
          const data = await r.json();
          if (r.ok && data.ok) {
            msg.style.color = '#34D399';
            msg.textContent = 'Account permanently deleted. All synced cloud data, alerts, push tokens, and broker connections have been erased.';
            form.reset();
          } else {
            msg.style.color = '#F87171';
            msg.textContent = data.error || 'Unable to delete account.';
          }
        } catch (err) {
          msg.style.color = '#F87171';
          msg.textContent = 'Network error. Please try again.';
        } finally {
          btn.disabled = false;
        }
      });
    </script>`,
  );
}
