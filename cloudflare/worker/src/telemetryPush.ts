/**
 * Production Crash / Android Vitals Telemetry & Push Device Token Registry
 * for Insiderview Cloud Worker (Cloudflare D1).
 *
 * Free-Tier Safety:
 *  - Telemetry payload strictly bounded (<= 8 KB, max 10 events per batch)
 *  - PII / JWT scrubbing enforced server-side as defense-in-depth
 *  - Automatic 14-day retention pruning inside the 6-hour Cloudflare Cron
 */

import type { D1DatabaseLike, WorkerEnv } from './types';

export const TELEMETRY_RETENTION_DAYS = 14;
export const PUSH_TOKEN_STALE_DAYS = 90;
export const PUSH_MAX_DEVICES_PER_USER = 12;
export const TELEMETRY_MAX_EVENTS_PER_BATCH = 10;
export const TELEMETRY_MAX_BODY_BYTES = 8_192;
const PUSH_TOKEN_CHARSET_RE = /^[A-Za-z0-9:._-]{16,512}$/;

const ALLOWED_KINDS = new Set([
  'startup_vitals',
  'react_crash',
  'window_error',
  'unhandled_rejection',
  'runtime_warn',
  'vitals_heartbeat',
]);

const ALLOWED_PLATFORMS = new Set(['android', 'ios', 'web', 'desktop']);

export function sanitizeTelemetryString(raw: unknown, maxLen: number): string {
  const str = typeof raw === 'string' ? raw : '';
  const scrubbed = str
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\b\d{5,15}:[A-Za-z0-9_-]{20,128}\b/g, '[REDACTED_BOT_TOKEN]')
    .replace(/\b(password|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|token)\s*[:=]\s*[^\s,&;'"}\]]+/gi, '$1=[REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]');
  return scrubbed.trim().slice(0, maxLen);
}

export interface TelemetryReportEventInput {
  kind?: string;
  platform?: string;
  appVersion?: string;
  message?: string;
  stack?: string;
  tsMs?: number;
  metrics?: Record<string, unknown>;
}

export interface TelemetryReportResult {
  ok: boolean;
  accepted: number;
  error?: string;
}

const ensuredSchemaDbs = new WeakSet<object>();

export function isD1QuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    msg.includes('7500') ||
    msg.toLowerCase().includes('daily row write limit') ||
    msg.toLowerCase().includes('exceeded') ||
    msg.toLowerCase().includes('quota')
  );
}

async function ensureTelemetryPushSchema(db: D1DatabaseLike): Promise<void> {
  if (ensuredSchemaDbs.has(db as unknown as object)) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS client_telemetry_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        platform TEXT NOT NULL,
        app_version TEXT NOT NULL,
        message TEXT NOT NULL,
        stack TEXT,
        metrics_json TEXT,
        created_at_ms INTEGER NOT NULL
      )`,
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS push_device_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        push_token TEXT NOT NULL,
        app_version TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        UNIQUE(user_id, device_id)
      )`,
    ),
  ]);
  ensuredSchemaDbs.add(db as unknown as object);
}

export async function ingestTelemetryBatch(
  db: D1DatabaseLike,
  rawBodyText: string,
): Promise<{ status: number; body: TelemetryReportResult }> {
  const rawByteLen = rawBodyText ? new TextEncoder().encode(rawBodyText).byteLength : 0;
  if (!rawBodyText || rawByteLen > TELEMETRY_MAX_BODY_BYTES) {
    return {
      status: 413,
      body: { ok: false, accepted: 0, error: 'Telemetry payload exceeds 8 KB limit.' },
    };
  }
  let parsed: { events?: TelemetryReportEventInput[]; diagnostics?: Record<string, unknown> };
  try {
    parsed = JSON.parse(rawBodyText);
  } catch {
    return {
      status: 400,
      body: { ok: false, accepted: 0, error: 'Invalid JSON telemetry payload.' },
    };
  }

  const events = Array.isArray(parsed?.events)
    ? parsed.events.slice(0, TELEMETRY_MAX_EVENTS_PER_BATCH)
    : [];
  if (events.length === 0) {
    return { status: 200, body: { ok: true, accepted: 0 } };
  }

  const nowMs = Date.now();
  const diag = parsed?.diagnostics && typeof parsed.diagnostics === 'object' ? parsed.diagnostics : null;
  const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [];

  for (const ev of events) {
    const kind = typeof ev?.kind === 'string' && ALLOWED_KINDS.has(ev.kind) ? ev.kind : 'runtime_warn';
    const rawPlat = typeof ev?.platform === 'string' ? ev.platform.toLowerCase() : 'web';
    const platform = ALLOWED_PLATFORMS.has(rawPlat) ? rawPlat : 'web';
    const appVersion = sanitizeTelemetryString(ev?.appVersion || diag?.versionName || 'unknown', 32) || 'unknown';
    const message = sanitizeTelemetryString(ev?.message || kind, 400) || kind;
    const stack = ev?.stack ? sanitizeTelemetryString(ev.stack, 900) : null;
    const safeMetrics: Record<string, string | number | boolean> = {};
    if (ev?.metrics && typeof ev.metrics === 'object') {
      let metricCount = 0;
      for (const [mk, mv] of Object.entries(ev.metrics)) {
        if (metricCount >= 20) break;
        const safeKey = sanitizeTelemetryString(mk, 40);
        if (!safeKey) continue;
        if (typeof mv === 'number' && Number.isFinite(mv)) {
          safeMetrics[safeKey] = mv;
          metricCount += 1;
        } else if (typeof mv === 'boolean') {
          safeMetrics[safeKey] = mv;
          metricCount += 1;
        } else if (typeof mv === 'string') {
          safeMetrics[safeKey] = sanitizeTelemetryString(mv, 80);
          metricCount += 1;
        }
      }
    }
    const mergedMetrics: Record<string, string | number | boolean> = {
      ...safeMetrics,
      ...(typeof diag?.sdkInt === 'number' && Number.isFinite(diag.sdkInt) ? { sdkInt: diag.sdkInt } : {}),
      ...(typeof diag?.model === 'string' && diag.model ? { model: sanitizeTelemetryString(diag.model, 48) } : {}),
    };
    const rawMetricsJson = JSON.stringify(mergedMetrics);
    const metricsJson =
      rawMetricsJson.length <= 600
        ? rawMetricsJson
        : JSON.stringify({
            truncated: true,
            ...(typeof mergedMetrics.ttidMs === 'number' ? { ttidMs: mergedMetrics.ttidMs } : {}),
            ...(typeof mergedMetrics.sdkInt === 'number' ? { sdkInt: mergedMetrics.sdkInt } : {}),
          });
    const createdAtMs =
      typeof ev?.tsMs === 'number' && Number.isFinite(ev.tsMs) && Math.abs(nowMs - ev.tsMs) < 7 * 86_400_000
        ? Math.floor(ev.tsMs)
        : nowMs;

    stmts.push(
      db
        .prepare(
          `INSERT INTO client_telemetry_events
             (kind, platform, app_version, message, stack, metrics_json, created_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(kind, platform, appVersion, message, stack, metricsJson, createdAtMs),
    );
  }

  if (stmts.length > 0) {
    try {
      await ensureTelemetryPushSchema(db);
      await db.batch(stmts);
    } catch (err) {
      if (isD1QuotaError(err)) {
        // Degrade gracefully when Cloudflare D1 Free-Tier daily write quota is reached:
        // Log structured JSON to Workers Observability stdout and return 202 so clients don't retry-storm.
        console.warn('[telemetry:d1_quota_fallback]', JSON.stringify({ count: stmts.length }));
        return { status: 202, body: { ok: true, accepted: stmts.length } };
      }
      throw err;
    }
  }
  return { status: 200, body: { ok: true, accepted: stmts.length } };
}

export async function getTelemetryHealthSummary(
  db: D1DatabaseLike,
  windowHours = 24,
): Promise<{
  ok: true;
  windowHours: number;
  countsByKind: Record<string, number>;
  recentCrashCount: number;
  startupSamples: number;
  avgTtidMs: number | null;
}> {
  const clampedHours = Math.max(1, Math.min(24 * TELEMETRY_RETENTION_DAYS, Math.floor(windowHours)));
  const sinceMs = Date.now() - clampedHours * 3_600_000;
  let rows: { results: Array<{ kind: string; metrics_json: string | null }>; success: boolean };
  try {
    rows = await db
      .prepare(
        `SELECT kind, metrics_json
           FROM client_telemetry_events
          WHERE created_at_ms >= ?
          ORDER BY created_at_ms DESC
          LIMIT 500`,
      )
      .bind(sinceMs)
      .all<{ kind: string; metrics_json: string | null }>();
  } catch {
    return {
      ok: true,
      windowHours: clampedHours,
      countsByKind: {},
      recentCrashCount: 0,
      startupSamples: 0,
      avgTtidMs: null,
    };
  }

  const countsByKind: Record<string, number> = {};
  let recentCrashCount = 0;
  let ttidSum = 0;
  let startupSamples = 0;

  for (const r of rows.results || []) {
    countsByKind[r.kind] = (countsByKind[r.kind] || 0) + 1;
    if (r.kind === 'react_crash' || r.kind === 'window_error' || r.kind === 'unhandled_rejection') {
      recentCrashCount += 1;
    }
    if (r.kind === 'startup_vitals' && r.metrics_json) {
      try {
        const m = JSON.parse(r.metrics_json) as { ttidMs?: number };
        if (typeof m.ttidMs === 'number' && Number.isFinite(m.ttidMs) && m.ttidMs > 0) {
          ttidSum += m.ttidMs;
          startupSamples += 1;
        }
      } catch {
        // Ignore malformed metric JSON
      }
    }
  }

  return {
    ok: true,
    windowHours: clampedHours,
    countsByKind,
    recentCrashCount,
    startupSamples,
    avgTtidMs: startupSamples > 0 ? Math.round(ttidSum / startupSamples) : null,
  };
}

export async function registerPushDeviceToken(
  env: WorkerEnv,
  userId: string,
  payload: {
    deviceId?: string;
    platform?: string;
    token?: string;
    appVersion?: string;
  } | null,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const deviceId = sanitizeTelemetryString(payload?.deviceId || '', 96);
  const rawPlat = String(payload?.platform || 'android').trim().toLowerCase();
  const platform = ALLOWED_PLATFORMS.has(rawPlat) ? rawPlat : 'android';
  const pushToken = String(payload?.token || '').trim();
  const appVersion = sanitizeTelemetryString(payload?.appVersion || 'unknown', 32) || 'unknown';

  if (!deviceId || !PUSH_TOKEN_CHARSET_RE.test(pushToken)) {
    return {
      status: 400,
      body: { ok: false, error: 'Valid deviceId and push token (16-512 safe chars) are required.' },
    };
  }

  const nowMs = Date.now();
  try {
    await ensureTelemetryPushSchema(env.DB);
    // Clear any prior user's binding for this exact FCM token so signing into a new account
    // on the same device never leaks the previous user's private price alerts.
    await env.DB.prepare('DELETE FROM push_device_tokens WHERE push_token = ? AND user_id != ?')
      .bind(pushToken, userId)
      .run();
    await env.DB.prepare(
      `INSERT INTO push_device_tokens
         (user_id, device_id, platform, push_token, app_version, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, device_id) DO UPDATE SET
         platform = excluded.platform,
         push_token = excluded.push_token,
         app_version = excluded.app_version,
         updated_at_ms = excluded.updated_at_ms`,
    )
      .bind(userId, deviceId, platform, pushToken, appVersion, nowMs, nowMs)
      .run();
    // Enforce strict per-user device cap (newest 12 devices) to prevent D1 row/write exhaustion
    await env.DB.prepare(
      `DELETE FROM push_device_tokens
        WHERE user_id = ?
          AND id NOT IN (
            SELECT id FROM push_device_tokens
             WHERE user_id = ?
             ORDER BY updated_at_ms DESC
             LIMIT ?
          )`,
    )
      .bind(userId, userId, PUSH_MAX_DEVICES_PER_USER)
      .run();
  } catch (err) {
    if (isD1QuotaError(err)) {
      return {
        status: 503,
        body: { ok: false, error: 'Push registry temporarily deferred (D1 daily write limit). Retry shortly.' },
      };
    }
    throw err;
  }

  return {
    status: 200,
    body: {
      ok: true,
      deviceId,
      platform,
      registeredAtMs: nowMs,
    },
  };
}

export async function unregisterPushDeviceToken(
  env: WorkerEnv,
  userId: string,
  deviceIdRaw: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const deviceId = sanitizeTelemetryString(deviceIdRaw, 96);
  if (!deviceId) {
    return { status: 400, body: { ok: false, error: 'deviceId is required.' } };
  }
  try {
    await env.DB.prepare('DELETE FROM push_device_tokens WHERE user_id = ? AND device_id = ?')
      .bind(userId, deviceId)
      .run();
  } catch {
    // Table may not be initialized yet if no token was ever registered
  }
  return { status: 200, body: { ok: true, deleted: true, deviceId } };
}

export async function pruneExpiredTelemetryEvents(
  db: D1DatabaseLike,
  nowMs = Date.now(),
): Promise<{ deletedCount: number; prunedStalePushTokens?: number }> {
  const cutoffMs = nowMs - TELEMETRY_RETENTION_DAYS * 86_400_000;
  const pushCutoffMs = nowMs - PUSH_TOKEN_STALE_DAYS * 86_400_000;
  let deletedCount = 0;
  let prunedStalePushTokens = 0;
  try {
    const res = await db
      .prepare('DELETE FROM client_telemetry_events WHERE created_at_ms < ?')
      .bind(cutoffMs)
      .run();
    deletedCount = Number(res.meta?.changes ?? 0);
  } catch {
    deletedCount = 0;
  }
  try {
    const pushRes = await db
      .prepare('DELETE FROM push_device_tokens WHERE updated_at_ms < ?')
      .bind(pushCutoffMs)
      .run();
    prunedStalePushTokens = Number(pushRes.meta?.changes ?? 0);
  } catch {
    prunedStalePushTokens = 0;
  }
  return { deletedCount, prunedStalePushTokens };
}
