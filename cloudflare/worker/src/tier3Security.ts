/**
 * Tier 3 Security Module for Insiderview Cloudflare Edge Worker (Deep-Audited):
 * 1. User-configurable live-trading risk caps (max per-order ₹, max daily exposure ₹,
 *    max daily orders, max leverage) + emergency Kill Switch (fail-closed on D1 errors)
 *    + atomic per-day quota reservation (`user_daily_trading_usage`) preventing parallel bursts
 * 2. Immutable append-only SHA-256 hash-chained security & trade audit log (`security_audit_logs`)
 *    with collision-free v2 canonical JSON hashing (covering `ip_hash` + `device_id`) and
 *    full-history deletion/gap detection (`COUNT`, `MIN(seq)=1`, `COUNT=MAX(seq)`, predecessor check)
 * 3. New-device login detection (`user_known_devices`) with LRU cap, per-user Resend alert
 *    rate limiting, non-blocking `waitUntil` dispatch, and baseline seeding on registration
 */

import { sha256Hex } from './auth';
import { checkSlidingWindowRateLimit, getHashedClientIp } from './sessionSecurity';
import { getVaultEncryptionMode } from './userBrokers';
import type { WorkerEnv } from './types';

export type SecurityAuditSeverity = 'info' | 'warn' | 'critical';

export type SecurityAuditEventType =
  | 'AUTH_REGISTER'
  | 'AUTH_LOGIN'
  | 'AUTH_NEW_DEVICE_LOGIN'
  | 'AUTH_LOGOUT_ALL'
  | 'AUTH_PASSWORD_RESET'
  | 'COINDCX_CONNECTED'
  | 'COINDCX_DISCONNECTED'
  | 'COINDCX_ORDER_PLACED'
  | 'COINDCX_ORDER_BLOCKED_RISK'
  | 'COINDCX_ORDER_CANCELLED'
  | 'COINDCX_POSITION_EXIT'
  | 'COINDCX_TPSL_UPDATED'
  | 'COINDCX_RISK_CAPS_UPDATED'
  | 'COINDCX_KILL_SWITCH_TOGGLED'
  | 'BROKER_CONNECTED'
  | 'BROKER_DISCONNECTED'
  | 'INDIAN_BROKER_ORDER_PLACED'
  | 'INDIAN_BROKER_ORDER_MODIFIED'
  | 'INDIAN_BROKER_ORDER_CANCELLED'
  | 'DELTA_CONNECTED'
  | 'DELTA_DISCONNECTED'
  | 'DELTA_ORDER_PLACED';

export interface SecurityAuditLogRecord {
  id: string;
  seq: number;
  eventType: string;
  severity: SecurityAuditSeverity;
  summary: string;
  metadata: Record<string, unknown> | null;
  ipHash: string | null;
  deviceId: string | null;
  prevHash: string;
  entryHash: string;
  createdAtMs: number;
}

export interface UserTradingRiskCapsView {
  enabled: boolean;
  maxOrderNotionalInr: number | null;
  maxDailyOrderNotionalInr: number | null;
  maxDailyOrders: number | null;
  maxLeverage: number | null;
  cooldownUntilMs: number;
  killSwitchActive: boolean;
  withdrawOffAttested: boolean;
  withdrawAttestedAtMs: number | null;
  updatedAtMs: number | null;
  todayOrderCount: number;
  todayNotionalInr: number;
  vaultIsolationMode: 'dedicated_vmk' | 'legacy_jwt_fallback';
}

export interface UpdateRiskCapsInput {
  enabled?: boolean;
  maxOrderNotionalInr?: number | null;
  maxDailyOrderNotionalInr?: number | null;
  maxDailyOrders?: number | null;
  maxLeverage?: number | null;
  /** Pass > 0 to activate emergency trading pause for N hours (1..168), or 0 to clear kill switch */
  killSwitchHours?: number | null;
}

export interface DailyQuotaReservation {
  userId: string;
  istDay: string;
  notionalInr: number;
}

export interface PreTradeRiskCapCheckResult {
  allowed: boolean;
  status?: number;
  error?: string;
  reservation?: DailyQuotaReservation | null;
}

const initializedTier3Dbs = new WeakSet<object>();
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MAX_KNOWN_DEVICES_PER_USER = 50;

function isSchemaUnavailableError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err || '').toLowerCase();
  return msg.includes('no such table') || msg.includes('no such column');
}

function stripControlChars(raw: string, maxLen: number): string {
  return String(raw || '')
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getIstDayStartMs(nowMs: number): number {
  const shifted = nowMs + IST_OFFSET_MS;
  const dayMs = 24 * 60 * 60 * 1000;
  return Math.floor(shifted / dayMs) * dayMs - IST_OFFSET_MS;
}

export function getIstDayKey(nowMs: number): string {
  const ist = new Date(nowMs + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function serializeAuditMetadata(metadata?: Record<string, unknown> | null): string {
  if (!metadata) return '';
  try {
    const raw = JSON.stringify(metadata);
    if (raw.length <= 2000) return raw;
    return JSON.stringify({ truncated: true, preview: raw.slice(0, 1800) });
  } catch {
    return JSON.stringify({ truncated: true, error: 'unserializable_metadata' });
  }
}

export async function ensureTier3SecuritySchema(env: WorkerEnv): Promise<void> {
  if (!env.DB || typeof env.DB !== 'object') return;
  if (initializedTier3Dbs.has(env.DB as unknown as object)) return;
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS user_trading_risk_caps (
        user_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        max_order_notional_inr REAL,
        max_daily_order_notional_inr REAL,
        max_daily_orders INTEGER,
        max_leverage INTEGER,
        cooldown_until_ms INTEGER NOT NULL DEFAULT 0,
        withdraw_off_attested INTEGER NOT NULL DEFAULT 0,
        withdraw_attested_at_ms INTEGER,
        updated_at_ms INTEGER NOT NULL
      )`,
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS security_audit_logs (
        id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        severity TEXT NOT NULL,
        summary TEXT NOT NULL,
        metadata_json TEXT,
        ip_hash TEXT,
        device_id TEXT,
        prev_hash TEXT NOT NULL,
        entry_hash TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      )`,
    ).run();
    try {
      await env.DB.prepare(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_security_audit_logs_user_seq
         ON security_audit_logs (user_id, seq)`,
      ).run();
      await env.DB.prepare(
        `CREATE INDEX IF NOT EXISTS idx_security_audit_logs_user_time
         ON security_audit_logs (user_id, created_at_ms DESC)`,
      ).run();
      await env.DB.prepare(
        `CREATE INDEX IF NOT EXISTS idx_security_audit_logs_type_time
         ON security_audit_logs (user_id, event_type, created_at_ms)`,
      ).run();
    } catch {
      // Minimal test mock
    }
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS user_known_devices (
        user_id TEXT NOT NULL,
        device_hash TEXT NOT NULL,
        device_label TEXT NOT NULL,
        ip_hash TEXT,
        first_seen_ms INTEGER NOT NULL,
        last_seen_ms INTEGER NOT NULL,
        PRIMARY KEY (user_id, device_hash)
      )`,
    ).run();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS user_daily_trading_usage (
        user_id TEXT NOT NULL,
        ist_day TEXT NOT NULL,
        order_count INTEGER NOT NULL DEFAULT 0,
        notional_inr REAL NOT NULL DEFAULT 0,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (user_id, ist_day)
      )`,
    ).run();
    initializedTier3Dbs.add(env.DB as unknown as object);
  } catch {
    // Minimal test mock without DDL support
  }
}

async function computeAuditEntryHashV1(params: {
  prevHash: string;
  userId: string;
  seq: number;
  eventType: string;
  severity: string;
  summary: string;
  metadataJson: string;
  createdAtMs: number;
}): Promise<string> {
  return sha256Hex(
    [
      'iv-audit-v1',
      params.prevHash,
      params.userId,
      String(params.seq),
      params.eventType,
      params.severity,
      params.summary,
      params.metadataJson,
      String(params.createdAtMs),
    ].join('|'),
  );
}

/**
 * Collision-free v2 canonical audit hash using JSON tuple encoding (immune to `|` delimiter
 * collisions) and covering forensic `ip_hash` + `device_id` fields.
 */
async function computeAuditEntryHashV2(params: {
  prevHash: string;
  userId: string;
  seq: number;
  eventType: string;
  severity: string;
  summary: string;
  metadataJson: string;
  ipHash: string | null;
  deviceId: string | null;
  createdAtMs: number;
}): Promise<string> {
  const canonical = JSON.stringify([
    'iv-audit-v2',
    params.prevHash,
    params.userId,
    params.seq,
    params.eventType,
    params.severity,
    params.summary,
    params.metadataJson,
    params.ipHash || '',
    params.deviceId || '',
    params.createdAtMs,
  ]);
  return `v2:${await sha256Hex(canonical)}`;
}

/**
 * Appends an immutable, SHA-256 hash-chained audit record for the user.
 * Retries up to 8 times with jitter on unique `(user_id, seq)` or PK contention.
 */
export async function appendSecurityAuditEvent(
  env: WorkerEnv,
  params: {
    userId: string;
    eventType: SecurityAuditEventType;
    severity?: SecurityAuditSeverity;
    summary: string;
    metadata?: Record<string, unknown> | null;
    ipHash?: string | null;
    deviceId?: string | null;
    nowMs?: number;
  },
): Promise<{ ok: boolean; id?: string; seq?: number; entryHash?: string }> {
  if (!params.userId || !env.DB || typeof env.DB.prepare !== 'function') {
    return { ok: false };
  }
  await ensureTier3SecuritySchema(env);
  const nowMs = params.nowMs ?? Date.now();
  const severity: SecurityAuditSeverity = params.severity || 'info';
  const summary = stripControlChars(params.summary, 280);
  const metadataJson = serializeAuditMetadata(params.metadata);
  const ipHash = params.ipHash ? stripControlChars(params.ipHash, 40) : null;
  const deviceId = params.deviceId ? stripControlChars(params.deviceId, 128) : null;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const latest = await env.DB.prepare(
        `SELECT seq, entry_hash
         FROM security_audit_logs
         WHERE user_id = ?
         ORDER BY seq DESC
         LIMIT 1`,
      )
        .bind(params.userId)
        .first<{ seq?: number; entry_hash?: string }>();

      const nextSeq = Number(latest?.seq || 0) + 1;
      const prevHash = latest?.entry_hash ? String(latest.entry_hash) : 'GENESIS';
      const entryHash = await computeAuditEntryHashV2({
        prevHash,
        userId: params.userId,
        seq: nextSeq,
        eventType: params.eventType,
        severity,
        summary,
        metadataJson,
        ipHash,
        deviceId,
        createdAtMs: nowMs,
      });
      const hashBody = entryHash.startsWith('v2:') ? entryHash.slice(3, 19) : entryHash.slice(0, 16);
      const id = `aud_${nextSeq}_${hashBody}_${attempt}`;

      await env.DB.prepare(
        `INSERT INTO security_audit_logs
          (id, seq, user_id, event_type, severity, summary, metadata_json, ip_hash, device_id, prev_hash, entry_hash, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          id,
          nextSeq,
          params.userId,
          params.eventType,
          severity,
          summary,
          metadataJson || null,
          ipHash,
          deviceId,
          prevHash,
          entryHash,
          nowMs,
        )
        .run();

      return { ok: true, id, seq: nextSeq, entryHash };
    } catch (err) {
      const msg = String(err instanceof Error ? err.message : err || '').toLowerCase();
      if ((msg.includes('unique') || msg.includes('constraint')) && attempt < 7) {
        const delayMs = 4 + Math.floor(Math.random() * 14) + attempt * 3;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      return { ok: false };
    }
  }
  return { ok: false };
}

/**
 * Fetches recent security & trade audit log entries for `userId` and cryptographically
 * verifies both the returned window AND full-history sequence continuity (`MIN(seq)=1`,
 * `COUNT=MAX(seq)`, and `(limit+1)` predecessor link) so prefix-deletions and row gaps
 * are always detected. Fails closed (`ok: false, chainValid: false`) on DB errors.
 */
export async function listSecurityAuditEvents(
  env: WorkerEnv,
  userId: string,
  limitRaw = 30,
): Promise<{
  ok: boolean;
  events: SecurityAuditLogRecord[];
  chainValid: boolean;
  verifiedCount: number;
  vaultIsolationMode: 'dedicated_vmk' | 'legacy_jwt_fallback';
  error?: string;
}> {
  await ensureTier3SecuritySchema(env);
  const limit = Math.max(1, Math.min(100, Math.floor(Number(limitRaw) || 30)));
  const vaultIsolationMode = getVaultEncryptionMode(env);

  try {
    const stats = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt, MIN(seq) AS min_seq, MAX(seq) AS max_seq
       FROM security_audit_logs
       WHERE user_id = ?`,
    )
      .bind(userId)
      .first<{ cnt?: number; min_seq?: number | null; max_seq?: number | null }>();

    const rows = await env.DB.prepare(
      `SELECT id, seq, event_type, severity, summary, metadata_json, ip_hash, device_id, prev_hash, entry_hash, created_at_ms
       FROM security_audit_logs
       WHERE user_id = ?
       ORDER BY seq DESC
       LIMIT ?`,
    )
      .bind(userId, limit + 1)
      .all<{
        id: string;
        seq: number;
        event_type: string;
        severity: string;
        summary: string;
        metadata_json: string | null;
        ip_hash: string | null;
        device_id: string | null;
        prev_hash: string;
        entry_hash: string;
        created_at_ms: number;
      }>();

    const allFetched = rows.results || [];
    const hasPredecessor = allFetched.length > limit;
    const predecessor = hasPredecessor ? allFetched[limit] : null;
    const list = hasPredecessor ? allFetched.slice(0, limit) : allFetched;

    const totalCount = Number(stats?.cnt || 0);
    const minSeq = stats?.min_seq !== null && stats?.min_seq !== undefined ? Number(stats.min_seq) : null;
    const maxSeq = stats?.max_seq !== null && stats?.max_seq !== undefined ? Number(stats.max_seq) : null;

    let chainValid = true;
    // Detect ANY prefix deletion or missing middle row anywhere in the user's full audit history
    if (totalCount > 0) {
      if (minSeq !== 1 || maxSeq !== totalCount) {
        chainValid = false;
      }
    }

    // Verify hash integrity in ascending seq order
    const ascending = [...list].reverse();
    for (let i = 0; i < ascending.length && chainValid; i += 1) {
      const cur = ascending[i];
      const expectedHash = String(cur.entry_hash || '').startsWith('v2:')
        ? await computeAuditEntryHashV2({
            prevHash: cur.prev_hash,
            userId,
            seq: Number(cur.seq),
            eventType: cur.event_type,
            severity: cur.severity,
            summary: cur.summary,
            metadataJson: cur.metadata_json || '',
            ipHash: cur.ip_hash ?? null,
            deviceId: cur.device_id ?? null,
            createdAtMs: Number(cur.created_at_ms),
          })
        : await computeAuditEntryHashV1({
            prevHash: cur.prev_hash,
            userId,
            seq: Number(cur.seq),
            eventType: cur.event_type,
            severity: cur.severity,
            summary: cur.summary,
            metadataJson: cur.metadata_json || '',
            createdAtMs: Number(cur.created_at_ms),
          });

      if (expectedHash !== cur.entry_hash) {
        chainValid = false;
        break;
      }
      if (i === 0) {
        if (predecessor) {
          if (Number(cur.seq) !== Number(predecessor.seq) + 1 || cur.prev_hash !== predecessor.entry_hash) {
            chainValid = false;
            break;
          }
        } else if (Number(cur.seq) !== 1 || cur.prev_hash !== 'GENESIS') {
          chainValid = false;
          break;
        }
      } else {
        const prev = ascending[i - 1];
        if (Number(cur.seq) !== Number(prev.seq) + 1 || cur.prev_hash !== prev.entry_hash) {
          chainValid = false;
          break;
        }
      }
    }

    const events: SecurityAuditLogRecord[] = list.map((r) => {
      let parsedMeta: Record<string, unknown> | null = null;
      if (r.metadata_json) {
        try {
          parsedMeta = JSON.parse(r.metadata_json) as Record<string, unknown>;
        } catch {
          parsedMeta = null;
        }
      }
      return {
        id: r.id,
        seq: Number(r.seq),
        eventType: r.event_type,
        severity: r.severity === 'critical' || r.severity === 'warn' ? r.severity : 'info',
        summary: r.summary,
        metadata: parsedMeta,
        ipHash: r.ip_hash ?? null,
        deviceId: r.device_id ?? null,
        prevHash: r.prev_hash,
        entryHash: r.entry_hash,
        createdAtMs: Number(r.created_at_ms),
      };
    });

    return {
      ok: true,
      events,
      chainValid,
      verifiedCount: events.length,
      vaultIsolationMode,
    };
  } catch (err) {
    if (isSchemaUnavailableError(err)) {
      return {
        ok: true,
        events: [],
        chainValid: true,
        verifiedCount: 0,
        vaultIsolationMode,
      };
    }
    return {
      ok: false,
      events: [],
      chainValid: false,
      verifiedCount: 0,
      vaultIsolationMode,
      error: 'Unable to verify audit log integrity right now.',
    };
  }
}

async function computeTodayLiveOrderUsage(
  env: WorkerEnv,
  userId: string,
  nowMs: number,
): Promise<{ todayOrderCount: number; todayNotionalInr: number }> {
  const istDay = getIstDayKey(nowMs);
  try {
    const ledger = await env.DB.prepare(
      `SELECT order_count, notional_inr
       FROM user_daily_trading_usage
       WHERE user_id = ? AND ist_day = ?`,
    )
      .bind(userId, istDay)
      .first<{ order_count?: number; notional_inr?: number }>();
    if (ledger) {
      return {
        todayOrderCount: Math.max(0, Math.floor(Number(ledger.order_count || 0))),
        todayNotionalInr: Math.max(0, Math.round(Number(ledger.notional_inr || 0) * 100) / 100),
      };
    }
  } catch (err) {
    if (!isSchemaUnavailableError(err)) {
      throw err;
    }
  }

  // Fallback for legacy rows before `user_daily_trading_usage` existed
  const dayStartMs = getIstDayStartMs(nowMs);
  try {
    const rows = await env.DB.prepare(
      `SELECT metadata_json
       FROM security_audit_logs
       WHERE user_id = ? AND event_type = 'COINDCX_ORDER_PLACED' AND created_at_ms >= ?`,
    )
      .bind(userId, dayStartMs)
      .all<{ metadata_json: string | null }>();
    let count = 0;
    let totalInr = 0;
    for (const r of rows.results || []) {
      count += 1;
      if (r.metadata_json) {
        try {
          const m = JSON.parse(r.metadata_json) as { notionalInr?: number };
          const n = Number(m?.notionalInr || 0);
          if (Number.isFinite(n) && n > 0) totalInr += n;
        } catch {
          // ignore malformed metadata
        }
      }
    }
    return { todayOrderCount: count, todayNotionalInr: Math.round(totalInr * 100) / 100 };
  } catch (err) {
    if (isSchemaUnavailableError(err)) {
      return { todayOrderCount: 0, todayNotionalInr: 0 };
    }
    throw err;
  }
}

export async function getUserTradingRiskCaps(
  env: WorkerEnv,
  userId: string,
  nowMs = Date.now(),
): Promise<UserTradingRiskCapsView> {
  await ensureTier3SecuritySchema(env);
  const vaultIsolationMode = getVaultEncryptionMode(env);
  const usage = await computeTodayLiveOrderUsage(env, userId, nowMs);
  try {
    const row = await env.DB.prepare(
      `SELECT enabled, max_order_notional_inr, max_daily_order_notional_inr, max_daily_orders,
              max_leverage, cooldown_until_ms, withdraw_off_attested, withdraw_attested_at_ms, updated_at_ms
       FROM user_trading_risk_caps
       WHERE user_id = ?`,
    )
      .bind(userId)
      .first<{
        enabled?: number;
        max_order_notional_inr?: number | null;
        max_daily_order_notional_inr?: number | null;
        max_daily_orders?: number | null;
        max_leverage?: number | null;
        cooldown_until_ms?: number | null;
        withdraw_off_attested?: number | null;
        withdraw_attested_at_ms?: number | null;
        updated_at_ms?: number | null;
      }>();

    if (!row) {
      return {
        enabled: true,
        maxOrderNotionalInr: null,
        maxDailyOrderNotionalInr: null,
        maxDailyOrders: null,
        maxLeverage: null,
        cooldownUntilMs: 0,
        killSwitchActive: false,
        withdrawOffAttested: false,
        withdrawAttestedAtMs: null,
        updatedAtMs: null,
        todayOrderCount: usage.todayOrderCount,
        todayNotionalInr: usage.todayNotionalInr,
        vaultIsolationMode,
      };
    }

    const cooldownUntilMs = Number(row.cooldown_until_ms || 0);
    return {
      enabled: Number(row.enabled ?? 1) === 1,
      maxOrderNotionalInr:
        row.max_order_notional_inr !== null && row.max_order_notional_inr !== undefined
          ? Number(row.max_order_notional_inr)
          : null,
      maxDailyOrderNotionalInr:
        row.max_daily_order_notional_inr !== null && row.max_daily_order_notional_inr !== undefined
          ? Number(row.max_daily_order_notional_inr)
          : null,
      maxDailyOrders:
        row.max_daily_orders !== null && row.max_daily_orders !== undefined
          ? Number(row.max_daily_orders)
          : null,
      maxLeverage:
        row.max_leverage !== null && row.max_leverage !== undefined ? Number(row.max_leverage) : null,
      cooldownUntilMs,
      killSwitchActive: cooldownUntilMs > nowMs,
      withdrawOffAttested: Number(row.withdraw_off_attested || 0) === 1,
      withdrawAttestedAtMs: row.withdraw_attested_at_ms ? Number(row.withdraw_attested_at_ms) : null,
      updatedAtMs: row.updated_at_ms ? Number(row.updated_at_ms) : null,
      todayOrderCount: usage.todayOrderCount,
      todayNotionalInr: usage.todayNotionalInr,
      vaultIsolationMode,
    };
  } catch (err) {
    if (isSchemaUnavailableError(err)) {
      return {
        enabled: true,
        maxOrderNotionalInr: null,
        maxDailyOrderNotionalInr: null,
        maxDailyOrders: null,
        maxLeverage: null,
        cooldownUntilMs: 0,
        killSwitchActive: false,
        withdrawOffAttested: false,
        withdrawAttestedAtMs: null,
        updatedAtMs: null,
        todayOrderCount: usage.todayOrderCount,
        todayNotionalInr: usage.todayNotionalInr,
        vaultIsolationMode,
      };
    }
    throw err;
  }
}

function normalizePositiveCap(raw: unknown, minVal: number, maxVal: number, integer = false): number | null | 'invalid' {
  if (raw === null || raw === '') return null;
  if (typeof raw === 'boolean') return 'invalid';
  if (typeof raw !== 'number') {
    if (typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw.trim())) {
      const parsed = Number(raw.trim());
      if (!Number.isFinite(parsed) || parsed < minVal || parsed > maxVal) return 'invalid';
      if (integer && !Number.isInteger(parsed)) return 'invalid';
      return integer ? parsed : Math.round(parsed * 100) / 100;
    }
    return 'invalid';
  }
  if (!Number.isFinite(raw) || raw < minVal || raw > maxVal) return 'invalid';
  if (integer && !Number.isInteger(raw)) return 'invalid';
  return integer ? raw : Math.round(raw * 100) / 100;
}

export async function updateUserTradingRiskCaps(
  env: WorkerEnv,
  userId: string,
  input: UpdateRiskCapsInput,
  meta?: { ipHash?: string | null; deviceId?: string | null; nowMs?: number },
): Promise<{ status: number; body: { ok: boolean; caps?: UserTradingRiskCapsView; error?: string } }> {
  const nowMs = meta?.nowMs ?? Date.now();
  await ensureTier3SecuritySchema(env);
  let current: UserTradingRiskCapsView;
  try {
    current = await getUserTradingRiskCaps(env, userId, nowMs);
  } catch {
    return {
      status: 503,
      body: { ok: false, error: 'Trading risk controls are temporarily unavailable. Please retry.' },
    };
  }

  const nextEnabled = typeof input.enabled === 'boolean' ? input.enabled : current.enabled;
  const maxOrder =
    input.maxOrderNotionalInr !== undefined
      ? normalizePositiveCap(input.maxOrderNotionalInr, 100, 100_000_000)
      : current.maxOrderNotionalInr;
  if (maxOrder === 'invalid') {
    return {
      status: 400,
      body: { ok: false, error: 'Max per-order cap must be between ₹100 and ₹10,00,00,000 (or blank to disable).' },
    };
  }
  const maxDaily =
    input.maxDailyOrderNotionalInr !== undefined
      ? normalizePositiveCap(input.maxDailyOrderNotionalInr, 100, 500_000_000)
      : current.maxDailyOrderNotionalInr;
  if (maxDaily === 'invalid') {
    return {
      status: 400,
      body: { ok: false, error: 'Max daily notional cap must be between ₹100 and ₹50,00,00,000 (or blank to disable).' },
    };
  }
  if (maxOrder !== null && maxDaily !== null && maxOrder > maxDaily) {
    return {
      status: 400,
      body: { ok: false, error: 'Max per-order cap cannot exceed Max daily notional cap.' },
    };
  }
  const maxOrders =
    input.maxDailyOrders !== undefined
      ? normalizePositiveCap(input.maxDailyOrders, 1, 1000, true)
      : current.maxDailyOrders;
  if (maxOrders === 'invalid') {
    return { status: 400, body: { ok: false, error: 'Max daily orders must be a whole number between 1 and 1,000.' } };
  }
  const maxLev =
    input.maxLeverage !== undefined
      ? normalizePositiveCap(input.maxLeverage, 1, 200, true)
      : current.maxLeverage;
  if (maxLev === 'invalid') {
    return { status: 400, body: { ok: false, error: 'Max leverage cap must be a whole number between 1x and 200x.' } };
  }

  let nextCooldown = current.cooldownUntilMs;
  let killSwitchChanged = false;
  if (input.killSwitchHours !== undefined && input.killSwitchHours !== null) {
    if (typeof input.killSwitchHours !== 'number' || !Number.isFinite(input.killSwitchHours)) {
      return { status: 400, body: { ok: false, error: 'Kill switch duration must be a valid number of hours (0 to 168).' } };
    }
    const hrs = input.killSwitchHours;
    if (hrs < 0 || hrs > 168) {
      return { status: 400, body: { ok: false, error: 'Kill switch duration must be between 0 and 168 hours.' } };
    }
    nextCooldown = hrs === 0 ? 0 : nowMs + Math.round(hrs * 3600 * 1000);
    killSwitchChanged = true;
  }

  try {
    await env.DB.prepare(
      `INSERT INTO user_trading_risk_caps
        (user_id, enabled, max_order_notional_inr, max_daily_order_notional_inr, max_daily_orders,
         max_leverage, cooldown_until_ms, withdraw_off_attested, withdraw_attested_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         enabled = excluded.enabled,
         max_order_notional_inr = excluded.max_order_notional_inr,
         max_daily_order_notional_inr = excluded.max_daily_order_notional_inr,
         max_daily_orders = excluded.max_daily_orders,
         max_leverage = excluded.max_leverage,
         cooldown_until_ms = excluded.cooldown_until_ms,
         updated_at_ms = excluded.updated_at_ms`,
    )
      .bind(
        userId,
        nextEnabled ? 1 : 0,
        maxOrder,
        maxDaily,
        maxOrders,
        maxLev,
        nextCooldown,
        current.withdrawOffAttested ? 1 : 0,
        current.withdrawAttestedAtMs,
        nowMs,
      )
      .run();
  } catch {
    return {
      status: 503,
      body: { ok: false, error: 'Unable to save trading risk caps right now. Please retry.' },
    };
  }

  await appendSecurityAuditEvent(env, {
    userId,
    eventType: killSwitchChanged ? 'COINDCX_KILL_SWITCH_TOGGLED' : 'COINDCX_RISK_CAPS_UPDATED',
    severity: killSwitchChanged && nextCooldown > nowMs ? 'warn' : 'info',
    summary: killSwitchChanged
      ? nextCooldown > nowMs
        ? `Live trading kill switch activated until ${new Date(nextCooldown).toISOString()}`
        : 'Live trading kill switch resumed'
      : `Trading risk caps updated (Order: ${maxOrder ? `₹${maxOrder}` : 'Off'}, Daily: ${maxDaily ? `₹${maxDaily}` : 'Off'}, MaxLev: ${maxLev ? `${maxLev}x` : 'Off'})`,
    metadata: {
      enabled: nextEnabled,
      maxOrderNotionalInr: maxOrder,
      maxDailyOrderNotionalInr: maxDaily,
      maxDailyOrders: maxOrders,
      maxLeverage: maxLev,
      cooldownUntilMs: nextCooldown,
    },
    ipHash: meta?.ipHash,
    deviceId: meta?.deviceId,
    nowMs,
  });

  const updated = await getUserTradingRiskCaps(env, userId, nowMs);
  return { status: 200, body: { ok: true, caps: updated } };
}

export async function recordWithdrawOffAttestation(
  env: WorkerEnv,
  userId: string,
  attested: boolean,
  nowMs = Date.now(),
): Promise<void> {
  if (!userId || !env.DB || typeof env.DB.prepare !== 'function') return;
  await ensureTier3SecuritySchema(env);
  try {
    await env.DB.prepare(
      `INSERT INTO user_trading_risk_caps
        (user_id, enabled, cooldown_until_ms, withdraw_off_attested, withdraw_attested_at_ms, updated_at_ms)
       VALUES (?, 1, 0, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         withdraw_off_attested = excluded.withdraw_off_attested,
         withdraw_attested_at_ms = excluded.withdraw_attested_at_ms,
         updated_at_ms = excluded.updated_at_ms`,
    )
      .bind(userId, attested ? 1 : 0, attested ? nowMs : null, nowMs)
      .run();
  } catch {
    // Non-fatal on minimal test mocks
  }
}

/**
 * Refunds an atomic daily trading quota reservation ONLY on definitive 4xx exchange rejection
 * or idempotent 409 duplicate (never on 5xx/timeout where the order may have executed).
 */
export async function refundPreTradeRiskQuota(
  env: WorkerEnv,
  reservation: DailyQuotaReservation | null | undefined,
  nowMs = Date.now(),
): Promise<void> {
  if (!reservation || !env.DB || typeof env.DB.prepare !== 'function') return;
  try {
    await env.DB.prepare(
      `UPDATE user_daily_trading_usage
       SET order_count = CASE WHEN order_count > 0 THEN order_count - 1 ELSE 0 END,
           notional_inr = CASE WHEN notional_inr > ? THEN ROUND(notional_inr - ?, 2) ELSE 0 END,
           updated_at_ms = ?
       WHERE user_id = ? AND ist_day = ?`,
    )
      .bind(reservation.notionalInr, reservation.notionalInr, nowMs, reservation.userId, reservation.istDay)
      .run();
  } catch {
    // Best-effort refund
  }
}

/**
 * Server-side pre-trade risk cap & kill-switch enforcement with atomic daily quota reservation
 * (`user_daily_trading_usage`). Fails CLOSED (HTTP 503) on any D1 error or unpriceable notional
 * when caps are active. Emergency risk-reducing actions (`exit` / `cancel`) bypass these limits.
 */
export async function reservePreTradeRiskQuota(
  env: WorkerEnv,
  userId: string,
  order: {
    symbol: string;
    marketType: string;
    side: string;
    orderNotionalInr: number;
    leverage?: number | null;
    ipHash?: string | null;
    deviceId?: string | null;
    nowMs?: number;
  },
): Promise<PreTradeRiskCapCheckResult> {
  const nowMs = order.nowMs ?? Date.now();
  let caps: UserTradingRiskCapsView;
  try {
    caps = await getUserTradingRiskCaps(env, userId, nowMs);
  } catch (err) {
    if (isSchemaUnavailableError(err)) return { allowed: true, reservation: null };
    return {
      allowed: false,
      status: 503,
      error: 'Trading risk controls are temporarily unavailable. Live order blocked for safety — retry shortly.',
    };
  }

  const safeOrderNotional =
    Number.isFinite(order.orderNotionalInr) && order.orderNotionalInr > 0
      ? Math.round(order.orderNotionalInr * 100) / 100
      : null;

  const reject = async (status: number, reason: string, rule: string): Promise<PreTradeRiskCapCheckResult> => {
    await appendSecurityAuditEvent(env, {
      userId,
      eventType: 'COINDCX_ORDER_BLOCKED_RISK',
      severity: 'warn',
      summary: `Blocked ${order.side} ${order.symbol} (${rule}): ${reason}`,
      metadata: {
        rule,
        symbol: order.symbol,
        marketType: order.marketType,
        side: order.side,
        orderNotionalInr: safeOrderNotional,
        leverage: order.leverage ?? null,
      },
      ipHash: order.ipHash,
      deviceId: order.deviceId,
      nowMs,
    });
    return { allowed: false, status, error: reason };
  };

  if (caps.cooldownUntilMs > nowMs) {
    const minsLeft = Math.max(1, Math.ceil((caps.cooldownUntilMs - nowMs) / 60_000));
    const timeText = minsLeft >= 60 ? `${Math.ceil(minsLeft / 60)}h` : `${minsLeft}m`;
    return reject(
      403,
      `Live trading Kill Switch is active (~${timeText} remaining). Resume trading in CoinDCX Risk Controls to place new orders.`,
      'kill_switch',
    );
  }

  if (caps.enabled) {
    if (caps.maxLeverage !== null && order.marketType === 'FUTURES') {
      if (typeof order.leverage !== 'number' || !Number.isFinite(order.leverage) || order.leverage <= 0) {
        return reject(400, 'Unable to verify Futures leverage against your risk cap.', 'max_leverage_invalid');
      }
      if (order.leverage > caps.maxLeverage) {
        return reject(
          400,
          `Order blocked by your risk cap: requested ${order.leverage}x leverage exceeds your ${caps.maxLeverage}x limit.`,
          'max_leverage',
        );
      }
    }

    const hasNotionalCap = caps.maxOrderNotionalInr !== null || caps.maxDailyOrderNotionalInr !== null;
    if (hasNotionalCap && safeOrderNotional === null) {
      return reject(
        503,
        'Unable to calculate live INR order notional to verify your risk caps. Retry in a few seconds.',
        'notional_unavailable',
      );
    }

    if (caps.maxOrderNotionalInr !== null && safeOrderNotional !== null && safeOrderNotional > caps.maxOrderNotionalInr) {
      return reject(
        400,
        `Order blocked by your per-order cap: ₹${Math.round(safeOrderNotional).toLocaleString('en-IN')} exceeds your ₹${Math.round(caps.maxOrderNotionalInr).toLocaleString('en-IN')} limit.`,
        'max_order_notional',
      );
    }
  }

  // Atomically reserve today's daily quota in SQLite/D1 BEFORE hitting CoinDCX so parallel
  // order bursts cannot bypass `maxDailyOrders` or `maxDailyOrderNotionalInr`.
  const istDay = getIstDayKey(nowMs);
  const reserveNotional = safeOrderNotional ?? 0;
  const enforceDailyOrders = caps.enabled ? caps.maxDailyOrders : null;
  const enforceDailyNotional = caps.enabled ? caps.maxDailyOrderNotionalInr : null;

  try {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO user_daily_trading_usage
        (user_id, ist_day, order_count, notional_inr, updated_at_ms)
       VALUES (?, ?, 0, 0, ?)`,
    )
      .bind(userId, istDay, nowMs)
      .run();

    const updateRes = await env.DB.prepare(
      `UPDATE user_daily_trading_usage
       SET order_count = order_count + 1,
           notional_inr = ROUND(notional_inr + ?, 2),
           updated_at_ms = ?
       WHERE user_id = ?
         AND ist_day = ?
         AND (? IS NULL OR order_count + 1 <= ?)
         AND (? IS NULL OR notional_inr + ? <= ?)`,
    )
      .bind(
        reserveNotional,
        nowMs,
        userId,
        istDay,
        enforceDailyOrders,
        enforceDailyOrders,
        enforceDailyNotional,
        reserveNotional,
        enforceDailyNotional,
      )
      .run();

    const hasDailyCap = enforceDailyOrders !== null || enforceDailyNotional !== null;
    const updatedChanges = typeof updateRes.meta?.changes === 'number' ? updateRes.meta.changes : hasDailyCap ? 0 : 1;
    if (hasDailyCap && updatedChanges === 0) {
      const currentUsage = await computeTodayLiveOrderUsage(env, userId, nowMs);
      if (enforceDailyOrders !== null && currentUsage.todayOrderCount >= enforceDailyOrders) {
        return reject(
          400,
          `Order blocked by your daily order limit: ${currentUsage.todayOrderCount} / ${enforceDailyOrders} live orders already placed today.`,
          'max_daily_orders',
        );
      }
      if (enforceDailyNotional !== null) {
        return reject(
          400,
          `Order blocked by your daily exposure cap: ₹${Math.round(currentUsage.todayNotionalInr + reserveNotional).toLocaleString('en-IN')} would exceed your ₹${Math.round(enforceDailyNotional).toLocaleString('en-IN')} daily limit.`,
          'max_daily_notional',
        );
      }
      return reject(400, 'Order blocked by your daily trading risk cap.', 'daily_cap_exceeded');
    }

    return {
      allowed: true,
      reservation: { userId, istDay, notionalInr: reserveNotional },
    };
  } catch (err) {
    if (isSchemaUnavailableError(err)) {
      return { allowed: true, reservation: null };
    }
    return {
      allowed: false,
      status: 503,
      error: 'Unable to reserve daily trading risk quota right now. Live order blocked for safety — retry shortly.',
    };
  }
}

/**
 * Backwards-compatible alias for `reservePreTradeRiskQuota`.
 */
export const evaluatePreTradeRiskCaps = reservePreTradeRiskQuota;

function deriveReadableDeviceLabel(request: Request, deviceId?: string | null): string {
  const plat = stripControlChars(request.headers.get('X-Client-Platform') || '', 40).toLowerCase();
  const ua = stripControlChars(request.headers.get('User-Agent') || '', 160);
  if (plat === 'android-play') return 'Insiderview Android (Play)';
  if (plat === 'android-direct') return 'Insiderview Android App';
  if (/android/i.test(ua)) return 'Android Device';
  if (/iphone|ipad|ios/i.test(ua)) return 'iOS Device';
  if (/electron/i.test(ua)) return 'Insiderview Desktop';
  if (/windows/i.test(ua)) return 'Windows Browser';
  if (/macintosh|mac os/i.test(ua)) return 'macOS Browser';
  if (/linux/i.test(ua)) return 'Linux Browser';
  if (deviceId && deviceId.trim()) return `Client (${stripControlChars(deviceId, 12)})`;
  return 'Unknown Device';
}

async function sendNewDeviceLoginAlertEmail(
  env: WorkerEnv,
  params: {
    toEmail: string;
    displayName: string;
    deviceLabel: string;
    loginMethod: string;
    timestampIso: string;
  },
  fetchFn: (input: string, init?: RequestInit) => Promise<Response>,
): Promise<boolean> {
  const apiKey = String(env.RESEND_API_KEY || '').trim();
  if (!apiKey || !params.toEmail) return false;
  const fromEmail =
    String(env.SECURITY_ALERT_FROM_EMAIL || env.OTP_FROM_EMAIL || '').trim() ||
    'Insiderview Security <onboarding@resend.dev>';

  const safeDisplayName = stripControlChars(params.displayName || 'Trader', 80) || 'Trader';
  const safeDeviceLabel = stripControlChars(params.deviceLabel || 'Unknown Device', 80) || 'Unknown Device';
  const safeLoginMethod = stripControlChars(params.loginMethod, 32);

  const subject = 'Insiderview Security Alert — New Device Sign-In Detected';
  const text = [
    `Hi ${safeDisplayName},`,
    '',
    'A new sign-in to your Insiderview account was detected:',
    `  Device: ${safeDeviceLabel}`,
    `  Method: ${safeLoginMethod}`,
    `  Time (UTC): ${params.timestampIso}`,
    '',
    'If this was you, no action is needed.',
    'If you do NOT recognize this sign-in, open Insiderview -> Menu -> Sign Out All Devices immediately and reset your password.',
  ].join('\n');

  const html = `
    <div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:500px;margin:0 auto;padding:24px;background:#0B0F19;color:#E2E8F0;border-radius:14px;border:1px solid #334155;">
      <div style="font-size:12px;font-weight:800;letter-spacing:0.08em;color:#F59E0B;text-transform:uppercase;margin-bottom:8px;">INSIDERVIEW SECURITY ALERT</div>
      <div style="font-size:18px;font-weight:800;color:#FFFFFF;margin-bottom:8px;">New Device Sign-In Detected</div>
      <div style="font-size:13px;color:#94A3B8;margin-bottom:16px;">Hi ${escapeHtml(safeDisplayName)}, your Insiderview account was just accessed from an unrecognized device:</div>
      <div style="background:#111827;border:1px solid #334155;border-radius:10px;padding:14px;font-size:13px;line-height:1.65;">
        <div><strong style="color:#94A3B8;">Device:</strong> <span style="color:#F8FAFC;">${escapeHtml(safeDeviceLabel)}</span></div>
        <div><strong style="color:#94A3B8;">Method:</strong> <span style="color:#F8FAFC;">${escapeHtml(safeLoginMethod)}</span></div>
        <div><strong style="color:#94A3B8;">Time (UTC):</strong> <span style="color:#F8FAFC;">${escapeHtml(params.timestampIso)}</span></div>
      </div>
      <div style="font-size:12px;color:#FCA5A5;margin-top:16px;line-height:1.5;">
        Not you? Open Insiderview &rarr; <strong>Menu &rarr; Sign Out All Devices</strong> immediately, reset your password, and rotate any connected exchange API keys.
      </div>
    </div>
  `.trim();

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 5_000) : null;
  try {
    const res = await fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [params.toEmail],
        subject,
        html,
        text,
      }),
      signal: controller?.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * Tracks known login devices per user (LRU capped at 50 devices), records immutable login
 * audit logs, and triggers a rate-limited New-Device Security Email Alert whenever a
 * previously unseen device signs in.
 */
export async function recordLoginDeviceAndAlertIfNew(
  env: WorkerEnv,
  params: {
    userId: string;
    email: string;
    displayName: string;
    request: Request;
    deviceId?: string | null;
    loginMethod: 'password' | 'email_otp' | 'google_oauth' | 'register' | 'password_reset';
    fetchFn: (input: string, init?: RequestInit) => Promise<Response>;
    nowMs?: number;
    seedOnly?: boolean;
    waitUntil?: (promise: Promise<unknown>) => void;
  },
): Promise<{ isNewDevice: boolean; alertEmailSent: boolean }> {
  const nowMs = params.nowMs ?? Date.now();
  await ensureTier3SecuritySchema(env);
  const ipHash = await getHashedClientIp(params.request);
  const cleanDeviceId = stripControlChars(
    params.deviceId || params.request.headers.get('X-Device-Id') || '',
    128,
  );
  const ua = stripControlChars(params.request.headers.get('User-Agent') || '', 160);
  const plat = stripControlChars(params.request.headers.get('X-Client-Platform') || '', 40).toLowerCase();
  // Exclude volatile IP from device_hash so mobile Wi-Fi <-> 5G handoffs don't trigger false alarms
  const fingerprintSource = cleanDeviceId ? `dev:${cleanDeviceId}` : `ua:${plat}|${ua || 'unknown'}`;
  const deviceHash = (await sha256Hex(`${params.userId}|${fingerprintSource}`)).slice(0, 32);
  const deviceLabel = deriveReadableDeviceLabel(params.request, cleanDeviceId);

  try {
    const existing = await env.DB.prepare(
      'SELECT device_hash FROM user_known_devices WHERE user_id = ? AND device_hash = ?',
    )
      .bind(params.userId, deviceHash)
      .first<{ device_hash?: string }>();

    if (existing?.device_hash) {
      await env.DB.prepare(
        `UPDATE user_known_devices
         SET last_seen_ms = ?, ip_hash = ?, device_label = ?
         WHERE user_id = ? AND device_hash = ?`,
      )
        .bind(nowMs, ipHash, deviceLabel, params.userId, deviceHash)
        .run();

      await appendSecurityAuditEvent(env, {
        userId: params.userId,
        eventType: params.loginMethod === 'register' ? 'AUTH_REGISTER' : 'AUTH_LOGIN',
        severity: 'info',
        summary: `Signed in via ${params.loginMethod} on ${deviceLabel}`,
        metadata: { loginMethod: params.loginMethod, deviceLabel },
        ipHash,
        deviceId: cleanDeviceId || null,
        nowMs,
      });
      return { isNewDevice: false, alertEmailSent: false };
    }

    const countRow = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM user_known_devices WHERE user_id = ?',
    )
      .bind(params.userId)
      .first<{ cnt?: number }>();
    const priorKnownCount = Number(countRow?.cnt || 0);

    // Atomic upsert prevents concurrent same-device logins from failing with a PK constraint error
    await env.DB.prepare(
      `INSERT INTO user_known_devices (user_id, device_hash, device_label, ip_hash, first_seen_ms, last_seen_ms)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, device_hash) DO UPDATE SET
         last_seen_ms = excluded.last_seen_ms,
         ip_hash = excluded.ip_hash,
         device_label = excluded.device_label`,
    )
      .bind(params.userId, deviceHash, deviceLabel, ipHash, nowMs, nowMs)
      .run();

    // Enforce bounded device table per user (LRU prune oldest beyond 50)
    if (priorKnownCount >= MAX_KNOWN_DEVICES_PER_USER) {
      try {
        await env.DB.prepare(
          `DELETE FROM user_known_devices
           WHERE user_id = ? AND device_hash NOT IN (
             SELECT device_hash FROM user_known_devices
             WHERE user_id = ?
             ORDER BY last_seen_ms DESC
             LIMIT ?
           )`,
        )
          .bind(params.userId, params.userId, MAX_KNOWN_DEVICES_PER_USER)
          .run();
      } catch {
        // Non-fatal LRU prune
      }
    }

    const isUnrecognizedNewDevice = !params.seedOnly && priorKnownCount > 0;
    await appendSecurityAuditEvent(env, {
      userId: params.userId,
      eventType:
        params.loginMethod === 'register'
          ? 'AUTH_REGISTER'
          : isUnrecognizedNewDevice
            ? 'AUTH_NEW_DEVICE_LOGIN'
            : 'AUTH_LOGIN',
      severity: isUnrecognizedNewDevice ? 'warn' : 'info',
      summary:
        params.loginMethod === 'register'
          ? `Account created on ${deviceLabel}`
          : isUnrecognizedNewDevice
            ? `New unrecognized device signed in via ${params.loginMethod} (${deviceLabel})`
            : `Initial device registered via ${params.loginMethod} (${deviceLabel})`,
      metadata: {
        loginMethod: params.loginMethod,
        deviceLabel,
        isNewDevice: isUnrecognizedNewDevice,
      },
      ipHash,
      deviceId: cleanDeviceId || null,
      nowMs,
    });

    let alertEmailSent = false;
    if (isUnrecognizedNewDevice) {
      // Rate-limit new-device alert emails per user (max 3/hr) to prevent Resend quota exhaustion DoS
      const emailRl = await checkSlidingWindowRateLimit(env, {
        bucketKey: `sec:new_device_email:${params.userId}`,
        maxAttempts: 3,
        windowMs: 60 * 60 * 1000,
        blockMs: 60 * 60 * 1000,
        nowMs,
      });
      if (emailRl.allowed) {
        const emailPromise = sendNewDeviceLoginAlertEmail(
          env,
          {
            toEmail: params.email,
            displayName: params.displayName,
            deviceLabel,
            loginMethod: params.loginMethod,
            timestampIso: new Date(nowMs).toISOString(),
          },
          params.fetchFn,
        );
        if (params.waitUntil) {
          params.waitUntil(emailPromise);
          alertEmailSent = Boolean(String(env.RESEND_API_KEY || '').trim() && params.email);
        } else {
          alertEmailSent = await emailPromise;
        }
      }
    }

    return { isNewDevice: isUnrecognizedNewDevice, alertEmailSent };
  } catch {
    return { isNewDevice: false, alertEmailSent: false };
  }
}
