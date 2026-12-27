/**
 * Shared Two-Way Cloud Sync Client (`CloudSyncClient`) for Insiderview Desktop, Web PWA & Mobile APK.
 *
 * Talks to the Cloudflare Worker + D1 backend (`cloudflare/worker/`):
 *  - Email + Password Register / Login (JWT Bearer token)
 *  - Conflict-free Per-Entity Last-Write-Wins (LWW) merge across:
 *      drawings | indicators | alerts | watchlists | workspace preferences
 *  - Automatic secret scrubbing (never uploads Telegram bot tokens or broker credentials)
 *  - Tombstone delete tracking so deleting a drawing/alert on Mobile cleanly deletes it on Desktop (and vice-versa)
 */

import type { ChartDrawingObject } from '../chart-engine/drawing-tools';
import type {
  ChartSettings,
  ChartType,
  IndicatorConfig,
  IndicatorTemplate,
  InstitutionalVolumeBubbleSettings,
  OrderflowMarkersSettings,
  PriceAlertItem,
  Timeframe,
  UserWatchlistCollection,
} from '../types/market';
import {
  getPaperAccountCurrency,
  normalizePaperAccountId,
  normalizePaperWalletsRecord,
  type CloudSyncedPaperAccountsSnapshot,
} from './trading/DualPaperAccounts';
import {
  isSecondsTimeframe,
  isTickTimeframe,
  isValidCanonicalTimeframe,
  sortTimeframesAscending,
} from '../utils/timeframe';

export type SyncEntityType = 'drawing' | 'indicator' | 'alert' | 'watchlist' | 'preference';

export interface CloudSyncEntityRecord {
  entityType: SyncEntityType;
  entityKey: string;
  payload: Record<string, unknown>;
  deleted: boolean;
  updatedAtMs: number;
  deviceId?: string;
}

export interface CloudSyncUser {
  id: string;
  email: string;
  displayName: string;
}

export interface CloudWorkspacePreferences {
  selectedInstrumentId: string;
  selectedSymbol: string;
  activeTimeframe: Timeframe;
  activeChartType: ChartType;
  updatedAtMs: number;
}

export interface CloudSyncedIndicatorTemplatesSnapshot {
  templates: IndicatorTemplate[];
  deletedIds?: Record<string, number>;
  updatedAtMs: number;
}

export interface CloudSyncedChartOverlaysSnapshot {
  overlays: Partial<ChartSettings>;
  volumeBubbles?: Partial<InstitutionalVolumeBubbleSettings>;
  orderflowMarkers?: Partial<OrderflowMarkersSettings>;
  updatedAtMs: number;
}

export interface CloudSyncedTimeframePrefsSnapshot {
  favoriteTimeframes?: Timeframe[];
  favoriteTimeframesUpdatedAtMs?: number;
  customTimeframes?: string[];
  customTimeframesUpdatedAtMs?: number;
}

export const SYNCABLE_CHART_OVERLAY_KEYS: ReadonlyArray<keyof ChartSettings> = [
  'showPeriodSeparators',
  'periodSeparatorAutoMode',
  'periodSeparatorAlignment',
  'periodSeparatorOpacity',
  'showMonthVertical',
  'showMonthHorizontal',
  'showWeekVertical',
  'showWeekHorizontal',
  'showDayVertical',
  'showDayHorizontal',
  'showYearVertical',
  'showYearHorizontal',
  'showDayOpen',
  'showWeekOpen',
  'showMonthOpen',
  'showPrevDayHighLow',
  'showPrevWeekHighLow',
  'showPrevMonthHighLow',
  'showPrevYearHighLow',
  'showDayBreak',
  'showWeekBreak',
  'showMonthBreak',
  'showYearBreak',
  'daySeparatorColor',
  'weekSeparatorColor',
  'monthSeparatorColor',
  'yearSeparatorColor',
  'daySeparatorWidth',
  'weekSeparatorWidth',
  'monthSeparatorWidth',
  'daySeparatorStyle',
  'weekSeparatorStyle',
  'monthSeparatorStyle',
  'dayBreakColor',
  'weekBreakColor',
  'monthBreakColor',
  'dayBreakWidth',
  'weekBreakWidth',
  'monthBreakWidth',
  'dayBreakStyle',
  'weekBreakStyle',
  'monthBreakStyle',
  'showHtfCandles',
  'htfCandlesHidden',
  'htfCandlesMode',
  'htfCandlesCustomTimeframes',
  'htfCandlesCount',
  'htfCandlesShowTimer',
  'htfCandlesShowLevelsOnHover',
  'htfCandlesShowOpenLine',
  'htfCandlesOpacity',
  'htfCandlesRightOffset',
  'eventsShowEconomic',
  'economicNewsHidden',
  'economicNewsImpactFilter',
  'economicNewsCurrencyScope',
  'economicNewsShowVerticalLines',
  'economicNewsShowCountdown',
  'economicNewsShowPast',
  'eventsMarkersVisible',
  'eventsLabelsVisible',
  'eventsColor',
  'showTradingSessions',
];

export function extractSyncableChartOverlays(
  settings: Partial<ChartSettings> | null | undefined,
): Partial<ChartSettings> {
  if (!settings || typeof settings !== 'object') return {};
  const out: Record<string, unknown> = {};
  const src = settings as Record<string, unknown>;
  for (const key of SYNCABLE_CHART_OVERLAY_KEYS) {
    if (src[key] !== undefined) {
      out[key] = src[key];
    }
  }
  return out as Partial<ChartSettings>;
}

export function hasChartOverlaySettingsDelta(
  prev: Partial<ChartSettings> | null | undefined,
  next: Partial<ChartSettings> | null | undefined,
): boolean {
  if (!prev || !next) return false;
  const a = prev as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  for (const key of SYNCABLE_CHART_OVERLAY_KEYS) {
    if (a[key] !== b[key]) return true;
  }
  return false;
}

function parseTemplateTimestampMs(tpl: Partial<IndicatorTemplate> | null | undefined): number {
  if (!tpl) return 1;
  const updated = typeof tpl.updatedAt === 'string' ? Date.parse(tpl.updatedAt) : NaN;
  if (Number.isFinite(updated) && updated > 0) return updated;
  const created = typeof tpl.createdAt === 'string' ? Date.parse(tpl.createdAt) : NaN;
  if (Number.isFinite(created) && created > 0) return created;
  return 1;
}

export function mergeIndicatorTemplatesLww(
  localTemplates: readonly IndicatorTemplate[],
  remoteTemplates: readonly IndicatorTemplate[],
  localDeleted: Record<string, number> = {},
  remoteDeleted: Record<string, number> = {},
  nowMs = Date.now(),
): { templates: IndicatorTemplate[]; deletedIds: Record<string, number> } {
  const cutoff = nowMs - 90 * 86_400_000;
  const mergedDeleted: Record<string, number> = {};
  for (const [id, ts] of [...Object.entries(localDeleted), ...Object.entries(remoteDeleted)]) {
    if (!id || typeof ts !== 'number' || !Number.isFinite(ts) || ts < cutoff) continue;
    mergedDeleted[id] = Math.max(mergedDeleted[id] ?? 0, ts);
  }

  const byId = new Map<string, { item: IndicatorTemplate; ts: number }>();
  for (const tpl of localTemplates) {
    if (!tpl?.id || !tpl.name) continue;
    const ts = parseTemplateTimestampMs(tpl);
    const delTs = mergedDeleted[tpl.id] ?? 0;
    if (delTs > ts) continue;
    if (delTs > 0 && ts >= delTs) delete mergedDeleted[tpl.id];
    const cur = byId.get(tpl.id);
    if (!cur || ts >= cur.ts) {
      byId.set(tpl.id, { item: tpl, ts });
    }
  }
  for (const tpl of remoteTemplates) {
    if (!tpl?.id || !tpl.name) continue;
    const ts = parseTemplateTimestampMs(tpl);
    const delTs = mergedDeleted[tpl.id] ?? 0;
    if (delTs > ts) continue;
    if (delTs > 0 && ts >= delTs) delete mergedDeleted[tpl.id];
    const cur = byId.get(tpl.id);
    // Remote wins on tie for deterministic convergence across devices
    if (!cur || ts >= cur.ts) {
      byId.set(tpl.id, { item: tpl, ts });
    }
  }

  const templates = Array.from(byId.values())
    .sort((a, b) => {
      const favDiff = Number(Boolean(b.item.favorite)) - Number(Boolean(a.item.favorite));
      if (favDiff !== 0) return favDiff;
      return b.ts - a.ts;
    })
    .slice(0, 30)
    .map((entry) => entry.item);

  return { templates, deletedIds: mergedDeleted };
}

export interface CloudSyncLocalSnapshot {
  drawings: ChartDrawingObject[];
  indicators: IndicatorConfig[];
  alerts: PriceAlertItem[];
  watchlists: UserWatchlistCollection[];
  preferences: CloudWorkspacePreferences;
  paperAccounts?: CloudSyncedPaperAccountsSnapshot;
  indicatorTemplates?: CloudSyncedIndicatorTemplatesSnapshot;
  chartOverlays?: CloudSyncedChartOverlaysSnapshot;
  timeframePrefs?: CloudSyncedTimeframePrefsSnapshot;
}

export interface CloudSyncPushChunkCheckpoint {
  committedCount: number;
  totalCount: number;
  committedChunks: number;
  totalChunks: number;
  failedChunkIndex: number;
  acknowledgedEntityKeys: string[];
  acknowledgedEntityTimestamps?: Record<string, number>;
  checkpointedAtMs: number;
}

export class CloudSyncRateLimitError extends Error {
  public readonly status = 429;
  public readonly code = 'RATE_LIMITED';
  public readonly retryAfterSec: number;
  public readonly retryAtMs: number;

  constructor(message: string, retryAfterMs: number) {
    super(message);
    this.name = 'CloudSyncRateLimitError';
    this.retryAfterSec = Math.max(1, Math.ceil(retryAfterMs / 1_000));
    this.retryAtMs = Date.now() + Math.max(1_000, retryAfterMs);
  }
}

export class CloudSyncPartialPushError extends Error {
  public readonly checkpoint: CloudSyncPushChunkCheckpoint;
  public readonly status?: number;
  public readonly retryAfterSec?: number;

  constructor(
    message: string,
    checkpoint: CloudSyncPushChunkCheckpoint,
    cause?: unknown,
  ) {
    super(message);
    this.name = 'CloudSyncPartialPushError';
    this.checkpoint = checkpoint;
    if (cause instanceof CloudSyncRateLimitError) {
      this.status = 429;
      this.retryAfterSec = cause.retryAfterSec;
    }
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

export interface CloudSyncState {
  serverUrl: string;
  token: string | null;
  refreshToken?: string | null;
  user: CloudSyncUser | null;
  deviceId: string;
  autoSyncEnabled: boolean;
  lastSyncedAtMs: number | null;
  lastSyncError: string | null;
  syncing: boolean;
  /** Tracks local tombstones (`entityType::entityKey` -> deletedAtMs) so deletes propagate to other devices. */
  tombstones: Record<string, number>;
  /** Tracks committed partial push chunks so mid-batch retries don't lose committed progress. */
  lastPushCheckpoint?: CloudSyncPushChunkCheckpoint | null;
}

const CLOUD_SYNC_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_SYNC_429_COOLDOWN_MS = 15_000;
const MAX_SYNC_429_COOLDOWN_MS = 120_000;

async function parseJsonResponseSafe<T extends Record<string, unknown>>(
  res: Response,
): Promise<{ data: T | null; rawText: string }> {
  if (typeof res.text === 'function') {
    const rawText = await res.text().catch(() => '');
    const trimmed = rawText.trim();
    if (!trimmed) return { data: null, rawText: '' };
    const ct = res.headers?.get?.('content-type') || '';
    if (ct && !/json/i.test(ct) && !trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      return { data: null, rawText };
    }
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { data: parsed as T, rawText };
      }
      return { data: null, rawText };
    } catch {
      return { data: null, rawText };
    }
  }
  if (typeof res.json === 'function') {
    try {
      const parsed = (await res.json()) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { data: parsed as T, rawText: '' };
      }
    } catch {
      return { data: null, rawText: '' };
    }
  }
  return { data: null, rawText: '' };
}

function parseRetryAfterMs(
  res: Response,
  data?: { retryAfterSec?: number } | null,
): number {
  const fromBody =
    data && typeof data.retryAfterSec === 'number' && Number.isFinite(data.retryAfterSec)
      ? data.retryAfterSec
      : null;
  if (fromBody !== null && fromBody > 0) {
    return Math.min(MAX_SYNC_429_COOLDOWN_MS, Math.max(1_000, Math.ceil(fromBody * 1_000)));
  }
  const headerVal = res.headers?.get?.('Retry-After');
  if (headerVal) {
    const trimmed = headerVal.trim();
    const sec = Number(trimmed);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(MAX_SYNC_429_COOLDOWN_MS, Math.max(1_000, Math.ceil(sec * 1_000)));
    }
    const dateMs = Date.parse(trimmed);
    if (Number.isFinite(dateMs)) {
      const delta = dateMs - Date.now();
      if (delta > 0) {
        return Math.min(MAX_SYNC_429_COOLDOWN_MS, Math.max(1_000, delta));
      }
    }
  }
  return DEFAULT_SYNC_429_COOLDOWN_MS;
}

function buildHttpErrorMessage(
  prefix: string,
  status: number,
  data: { error?: string } | null,
  rawText: string,
): string {
  if (data?.error && typeof data.error === 'string' && data.error.trim()) {
    return data.error.trim();
  }
  const snippet = !data && rawText
    ? rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
    : '';
  return snippet ? `${prefix} (HTTP ${status}): ${snippet}` : `${prefix} (HTTP ${status})`;
}

function isRevokedSession403(
  status: number,
  data: { code?: string; error?: string } | null,
): boolean {
  if (status !== 403 || !data) return false;
  const code = typeof data.code === 'string' ? data.code : '';
  const error = typeof data.error === 'string' ? data.error : '';
  return (
    /(revoked|expired|invalid_session|invalid_token|session_revoked|reuse_detected|token_revoked)/i.test(
      code,
    ) || /(session\s+(?:revoked|expired|signed out)|refresh token.*revoked|token.*revoked)/i.test(error)
  );
}

const NATIVE_ACCESS_TOKEN_KEY = 'cloud_access_token';
const NATIVE_REFRESH_TOKEN_KEY = 'cloud_refresh_token';

function isOpaqueFetchNetworkError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err || '').trim();
  return /^(failed to fetch|fetch failed|load failed|networkerror|network request failed)/i.test(msg);
}

function describeTargetOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return rawUrl;
  }
}

type DesktopCloudFetchBridge = (params: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}) => Promise<
  | {
      ok: true;
      status: number;
      statusText: string;
      headers: Record<string, string>;
      bodyText: string;
    }
  | {
      ok: false;
      timedOut?: boolean;
      error: string;
    }
>;

function getDesktopCloudFetchBridge(): DesktopCloudFetchBridge | null {
  try {
    if (typeof window === 'undefined') return null;
    const iv = (
      window as unknown as {
        insiderview?: {
          __isWebRuntime?: boolean;
          auth?: { cloudFetch?: DesktopCloudFetchBridge };
        };
      }
    ).insiderview;
    if (!iv || iv.__isWebRuntime === true) return null;
    return typeof iv.auth?.cloudFetch === 'function' ? iv.auth.cloudFetch : null;
  } catch {
    return null;
  }
}

function normalizeRequestHeadersRecord(headersInit?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  if (typeof Headers !== 'undefined' && headersInit instanceof Headers) {
    headersInit.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headersInit)) {
    for (const [key, value] of headersInit) {
      out[key] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(headersInit)) {
    if (typeof value === 'string') {
      out[key] = value;
    }
  }
  return out;
}

function resolveDevCloudProxyUrl(input: string): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const metaEnv = (import.meta as unknown as { env?: { DEV?: boolean; MODE?: string } })?.env;
    if (!metaEnv?.DEV || metaEnv?.MODE === 'test') return null;
    const origin = window.location?.origin || '';
    if (!/^http:\/\/(127\.0\.0\.1|localhost):(5173|5174)$/i.test(origin)) return null;
    const target = new URL(input);
    const defaultTarget = new URL(DEFAULT_CLOUD_SYNC_URL);
    if (target.origin !== defaultTarget.origin) return null;
    return `${origin}/__cloud_proxy${target.pathname}${target.search}`;
  } catch {
    return null;
  }
}

async function performDefaultCloudFetch(
  input: string,
  init?: RequestInit,
  timeoutMs = CLOUD_SYNC_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const bridge = getDesktopCloudFetchBridge();
  if (bridge && /^https?:\/\//i.test(input)) {
    const extSignal = init?.signal;
    if (extSignal?.aborted) {
      throw new Error('Cloud request aborted');
    }
    const headers = normalizeRequestHeadersRecord(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : undefined;
    let onAbort: (() => void) | null = null;
    const result = await new Promise<Awaited<ReturnType<DesktopCloudFetchBridge>>>((resolve, reject) => {
      if (extSignal && typeof extSignal.addEventListener === 'function') {
        onAbort = () => reject(new Error('Cloud request aborted'));
        extSignal.addEventListener('abort', onAbort, { once: true });
      }
      bridge({
        url: input,
        method: init?.method || 'GET',
        headers,
        body,
        timeoutMs,
      }).then(resolve, reject);
    }).finally(() => {
      if (extSignal && onAbort && typeof extSignal.removeEventListener === 'function') {
        extSignal.removeEventListener('abort', onAbort);
      }
    });

    if (!result.ok) {
      if (result.timedOut) {
        throw new Error(result.error);
      }
      throw new Error(
        `Cannot reach Cloud Auth server (${describeTargetOrigin(input)}): ${result.error}`,
      );
    }
    const isNullBodyStatus =
      result.status === 204 || result.status === 205 || result.status === 304;
    return new Response(isNullBodyStatus ? null : result.bodyText, {
      status: result.status,
      statusText: result.statusText,
      headers: result.headers,
    });
  }
  const devProxyUrl = resolveDevCloudProxyUrl(input);
  if (devProxyUrl) {
    try {
      return await fetch(devProxyUrl, init);
    } catch {
      // Fall through to direct fetch if Vite dev proxy is unavailable
    }
  }
  return fetch(input, init);
}

interface NativeKeystoreBridge {
  setSecureSecret?: (opts: { key: string; value: string | null }) => Promise<{ ok: boolean }>;
  getSecureSecret?: (opts: { key: string }) => Promise<{ ok: boolean; value: string | null }>;
  deleteSecureSecret?: (opts: { key: string }) => Promise<{ ok: boolean }>;
}

function getNativeKeystoreBridge(): NativeKeystoreBridge | null {
  try {
    if (typeof window === 'undefined') return null;
    const cap = (
      window as Window & {
        Capacitor?: {
          isNativePlatform?: () => boolean;
          Plugins?: { InsiderviewNative?: NativeKeystoreBridge };
        };
      }
    ).Capacitor;
    if (!cap?.isNativePlatform?.()) return null;
    const plugin = cap.Plugins?.InsiderviewNative;
    if (
      plugin &&
      typeof plugin.setSecureSecret === 'function' &&
      typeof plugin.getSecureSecret === 'function'
    ) {
      return plugin;
    }
    return null;
  } catch {
    return null;
  }
}

export function decodeJwtExpiryMs(token: string | null | undefined): number | null {
  try {
    const parts = String(token || '').trim().split('.');
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '==='.slice((b64.length + 3) % 4);
    const jsonStr = typeof atob === 'function' ? atob(padded) : Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonStr) as { exp?: number };
    return typeof parsed?.exp === 'number' && Number.isFinite(parsed.exp) ? parsed.exp * 1000 : null;
  } catch {
    return null;
  }
}

export interface CloudSyncResult {
  pushedCount: number;
  pulledCount: number;
  syncedAtMs: number;
  merged: CloudSyncLocalSnapshot;
}

const STORAGE_KEY = 'insiderview_cloud_sync_v1';
const LEGACY_LOCAL_CLOUD_SYNC_URL = 'http://127.0.0.1:8787';
export const DEFAULT_CLOUD_SYNC_URL = 'https://insiderview-cloud-sync.insiderview-app.workers.dev';

function normalizeCoinDcxTail(tail: string): string {
  const clean = tail.trim().toUpperCase();
  // Convert CoinDCX pair format `B-BTC_USDT` -> `BTCUSDT`
  if (/^B-[A-Z0-9]+_[A-Z0-9]+$/.test(clean)) {
    return clean.slice(2).replace(/_/g, '');
  }
  return clean;
}

function normalizeFyersIndexTail(tail: string): string {
  const clean = tail
    .trim()
    .toUpperCase()
    .replace(/-INDEX$/i, '')
    .replace(/\s+/g, '');
  if (clean === 'NIFTY' || clean === 'NIFTY50') return 'NIFTY50';
  if (clean === 'NIFTYBANK' || clean === 'BANKNIFTY') return 'BANKNIFTY';
  return clean;
}

/**
 * Canonicalizes provider/product instrument IDs across Desktop, Web and Mobile
 * (e.g. `BINANCE_SPOT:BTCUSDT` <-> `BINANCE:SPOT:BTCUSDT`, `COINDCX_SPOT:ETHUSDT` <-> `COINDCX:SPOT:ETHUSDT`,
 * `FYERS:INDEX:NIFTY 50` <-> `NSE:NIFTY50-INDEX`, `EXNESS_API:XAUUSD` <-> `EXNESS:FOREX:XAUUSD`)
 * so drawings, alerts, and watchlists stay 100% synced across all three platforms.
 */
export function normalizeInstrumentIdForSync(rawId: string): string {
  const s = String(rawId || '').trim().toUpperCase();
  if (!s) return s;
  if (s.startsWith('BINANCE_SPOT:')) return `BINANCE:SPOT:${s.slice('BINANCE_SPOT:'.length)}`;
  if (s.startsWith('BINANCE_FUTURES:')) return `BINANCE:FUTURES:${s.slice('BINANCE_FUTURES:'.length)}`;
  if (s.startsWith('BINANCE:') && s.split(':').length === 2) {
    return `BINANCE:SPOT:${s.slice('BINANCE:'.length)}`;
  }
  if (s.startsWith('COINDCX_SPOT:')) {
    return `COINDCX:SPOT:${normalizeCoinDcxTail(s.slice('COINDCX_SPOT:'.length))}`;
  }
  if (s.startsWith('COINDCX_FUTURES:')) {
    return `COINDCX:FUTURES:${normalizeCoinDcxTail(s.slice('COINDCX_FUTURES:'.length))}`;
  }
  if (s.startsWith('COINDCX:SPOT:')) {
    return `COINDCX:SPOT:${normalizeCoinDcxTail(s.slice('COINDCX:SPOT:'.length))}`;
  }
  if (s.startsWith('COINDCX:FUTURES:')) {
    return `COINDCX:FUTURES:${normalizeCoinDcxTail(s.slice('COINDCX:FUTURES:'.length))}`;
  }
  if (s.startsWith('COINDCX:') && s.split(':').length === 2) {
    return `COINDCX:SPOT:${normalizeCoinDcxTail(s.slice('COINDCX:'.length))}`;
  }
  if (s.startsWith('SWISSQUOTE:FOREX:')) return `EXNESS:FOREX:${s.slice('SWISSQUOTE:FOREX:'.length)}`;
  if (s.startsWith('DUKASCOPY:FOREX:')) return `EXNESS:FOREX:${s.slice('DUKASCOPY:FOREX:'.length)}`;
  if (s.startsWith('EXNESS_API:')) return `EXNESS:FOREX:${s.slice('EXNESS_API:'.length)}`;
  if (s.startsWith('EXNESS:') && s.split(':').length === 2) {
    return `EXNESS:FOREX:${s.slice('EXNESS:'.length)}`;
  }
  if (s.startsWith('FYERS:EQUITY:')) {
    return `FYERS:STOCK:${s.slice('FYERS:EQUITY:'.length).replace(/-EQ$/i, '')}`;
  }
  if (s.startsWith('FYERS:STOCK:')) {
    return `FYERS:STOCK:${s.slice('FYERS:STOCK:'.length).replace(/-EQ$/i, '')}`;
  }
  if (s.startsWith('FYERS:INDEX:')) {
    return `FYERS:INDEX:${normalizeFyersIndexTail(s.slice('FYERS:INDEX:'.length))}`;
  }
  if (s.startsWith('FYERS:NSE:') || s.startsWith('NSE:')) {
    const rest = s.startsWith('FYERS:NSE:') ? s.slice('FYERS:NSE:'.length) : s.slice('NSE:'.length);
    if (rest.endsWith('-INDEX')) {
      return `FYERS:INDEX:${normalizeFyersIndexTail(rest)}`;
    }
    if (rest.endsWith('-EQ')) {
      return `FYERS:STOCK:${rest.slice(0, -3)}`;
    }
  }
  return s;
}

export function isSameInstrumentId(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const na = normalizeInstrumentIdForSync(a);
  const nb = normalizeInstrumentIdForSync(b);
  if (na === nb) return true;
  // Match legacy 2-part FYERS ID (`FYERS:RELIANCE` or `FYERS:NIFTY50`) against `FYERS:STOCK:*` / `FYERS:INDEX:*`
  const partsA = na.split(':');
  const partsB = nb.split(':');
  if (partsA[0] === 'FYERS' && partsB[0] === 'FYERS') {
    if (partsA.length === 2 && partsB.length === 3 && (partsB[1] === 'STOCK' || partsB[1] === 'INDEX')) {
      return (
        partsA[1] === partsB[2] ||
        (partsB[1] === 'INDEX' && normalizeFyersIndexTail(partsA[1]) === partsB[2])
      );
    }
    if (partsB.length === 2 && partsA.length === 3 && (partsA[1] === 'STOCK' || partsA[1] === 'INDEX')) {
      return (
        partsB[1] === partsA[2] ||
        (partsA[1] === 'INDEX' && normalizeFyersIndexTail(partsB[1]) === partsA[2])
      );
    }
  }
  return false;
}

/**
 * Matches a persisted/synced drawing's `instrumentId` against the active chart instrument.
 * Supports exact/canonical provider IDs (`isSameInstrumentId`) as well as Desktop's symbol-only
 * fallback IDs (`SYM:BTCUSDT` or bare `BTCUSDT`) without leaking Spot drawings onto Futures
 * when both explicitly declare different products/exchanges.
 */
export function matchesInstrumentDrawing(
  drawingInstrumentId: string | null | undefined,
  activeInstrumentId: string | null | undefined,
  activeSymbol?: string | null,
): boolean {
  const rawD = String(drawingInstrumentId || '').trim();
  const rawA = String(activeInstrumentId || '').trim();
  if (!rawD || !rawA) return false;
  if (isSameInstrumentId(rawD, rawA)) return true;

  const normD = rawD.toUpperCase();
  const activeTail = normalizeInstrumentIdForSync(rawA).split(':').pop() || '';
  const symCandidates = new Set<string>();
  if (activeTail) {
    symCandidates.add(activeTail);
    symCandidates.add(activeTail.replace(/\s+/g, ''));
  }
  if (activeSymbol) {
    const cleanSym = String(activeSymbol).trim().toUpperCase();
    if (cleanSym) {
      symCandidates.add(cleanSym);
      symCandidates.add(cleanSym.replace(/\s+/g, ''));
      if (rawA.toUpperCase().includes('FYERS') || rawA.toUpperCase().startsWith('NSE:')) {
        symCandidates.add(normalizeFyersIndexTail(cleanSym));
      }
    }
  }

  // Fallback symbol-only IDs created when instrument metadata wasn't hydrated yet (`SYM:BTCUSDT` or `BTCUSDT`)
  if (normD.startsWith('SYM:')) {
    const symTail = normD.slice(4).trim();
    return (
      symCandidates.has(symTail) ||
      symCandidates.has(symTail.replace(/\s+/g, '')) ||
      symCandidates.has(normalizeFyersIndexTail(symTail))
    );
  }
  if (!normD.includes(':')) {
    return (
      symCandidates.has(normD) ||
      symCandidates.has(normD.replace(/\s+/g, '')) ||
      symCandidates.has(normalizeFyersIndexTail(normD))
    );
  }
  return false;
}

function createDeviceId(): string {
  const win = typeof window !== 'undefined' ? (window as { insiderview?: { __isWebRuntime?: boolean } }) : undefined;
  const isElectron = Boolean(win?.insiderview && !win.insiderview.__isWebRuntime);
  const prefix = isElectron ? 'desktop' : 'web';
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${rand}`;
}

function getStorageBackend(mode: 'local' | 'session'): Storage | null {
  try {
    if (mode === 'session') {
      return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
    }
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function normalizeCloudServerUrl(raw: string): string {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_CLOUD_SYNC_URL;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function loadCloudSyncState(): CloudSyncState {
  const fallback: CloudSyncState = {
    serverUrl: DEFAULT_CLOUD_SYNC_URL,
    token: null,
    refreshToken: null,
    user: null,
    deviceId: createDeviceId(),
    autoSyncEnabled: true,
    lastSyncedAtMs: null,
    lastSyncError: null,
    syncing: false,
    tombstones: {},
  };
  try {
    const sessionStore = getStorageBackend('session');
    const localStore = getStorageBackend('local');
    const raw = sessionStore?.getItem(STORAGE_KEY) || localStore?.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<CloudSyncState>;
    const rawServerUrl = normalizeCloudServerUrl(parsed.serverUrl || DEFAULT_CLOUD_SYNC_URL);
    const hasToken = typeof parsed.token === 'string' && parsed.token.length > 10;
    const hasRefresh = typeof parsed.refreshToken === 'string' && parsed.refreshToken.length > 16;
    const resolvedServerUrl =
      !hasToken && rawServerUrl === LEGACY_LOCAL_CLOUD_SYNC_URL
        ? DEFAULT_CLOUD_SYNC_URL
        : rawServerUrl;
    return {
      serverUrl: resolvedServerUrl,
      token: hasToken ? parsed.token! : null,
      refreshToken: hasRefresh ? parsed.refreshToken! : null,
      user:
        parsed.user && typeof parsed.user.email === 'string' && typeof parsed.user.id === 'string'
          ? {
              id: parsed.user.id,
              email: parsed.user.email,
              displayName: parsed.user.displayName || parsed.user.email.split('@')[0] || 'Trader',
            }
          : null,
      deviceId: typeof parsed.deviceId === 'string' && parsed.deviceId.trim() ? parsed.deviceId : fallback.deviceId,
      autoSyncEnabled: parsed.autoSyncEnabled !== false,
      lastSyncedAtMs: typeof parsed.lastSyncedAtMs === 'number' ? parsed.lastSyncedAtMs : null,
      lastSyncError: null,
      syncing: false,
      tombstones: parsed.tombstones && typeof parsed.tombstones === 'object' ? parsed.tombstones : {},
      lastPushCheckpoint:
        parsed.lastPushCheckpoint && typeof parsed.lastPushCheckpoint === 'object'
          ? parsed.lastPushCheckpoint
          : null,
    };
  } catch {
    return fallback;
  }
}

export function saveCloudSyncState(
  state: CloudSyncState,
  persistMode: 'local' | 'session' = 'local',
  opts?: { allowVaultDelete?: boolean; skipVaultWrite?: boolean },
): void {
  const nativeVault = getNativeKeystoreBridge();
  const allowVaultDelete = opts?.allowVaultDelete !== false;
  // On native Android Capacitor builds, NEVER store bearer JWT or refreshToken in plaintext localStorage!
  // - When persistMode === 'local': encrypt & commit both secrets in hardware-backed Android Keystore.
  // - When persistMode === 'session' ("Keep me signed in" unchecked): NEVER persist secrets in Keystore!
  // - Never delete Keystore secrets before boot hydration finishes unless explicitly requested (e.g. logout).
  if (nativeVault && !opts?.skipVaultWrite) {
    if (persistMode === 'session') {
      if (allowVaultDelete) {
        void nativeVault.deleteSecureSecret?.({ key: NATIVE_ACCESS_TOKEN_KEY }).catch(() => {});
        void nativeVault.deleteSecureSecret?.({ key: NATIVE_REFRESH_TOKEN_KEY }).catch(() => {});
      }
    } else {
      if (state.token) {
        void nativeVault.setSecureSecret?.({ key: NATIVE_ACCESS_TOKEN_KEY, value: state.token }).catch(() => {});
      } else if (allowVaultDelete) {
        void nativeVault.deleteSecureSecret?.({ key: NATIVE_ACCESS_TOKEN_KEY }).catch(() => {});
      }
      if (state.refreshToken) {
        void nativeVault.setSecureSecret?.({ key: NATIVE_REFRESH_TOKEN_KEY, value: state.refreshToken }).catch(() => {});
      } else if (allowVaultDelete) {
        void nativeVault.deleteSecureSecret?.({ key: NATIVE_REFRESH_TOKEN_KEY }).catch(() => {});
      }
    }
  }

  const serialized = JSON.stringify({
    serverUrl: state.serverUrl,
    token: nativeVault && persistMode === 'local' ? null : state.token,
    refreshToken: nativeVault && persistMode === 'local' ? null : (state.refreshToken ?? null),
    user: state.user,
    deviceId: state.deviceId,
    autoSyncEnabled: state.autoSyncEnabled,
    lastSyncedAtMs: state.lastSyncedAtMs,
    tombstones: state.tombstones,
    lastPushCheckpoint: state.lastPushCheckpoint ?? null,
  });
  try {
    const target = getStorageBackend(persistMode);
    const other = getStorageBackend(persistMode === 'local' ? 'session' : 'local');
    target?.setItem(STORAGE_KEY, serialized);
    if (persistMode === 'session' && other) {
      // Keep non-sensitive serverUrl/deviceId only in localStorage, never leak session-only token there
      other.setItem(
        STORAGE_KEY,
        JSON.stringify({
          serverUrl: state.serverUrl,
          token: null,
          refreshToken: null,
          user: null,
          deviceId: state.deviceId,
          autoSyncEnabled: state.autoSyncEnabled,
          lastSyncedAtMs: null,
          tombstones: {},
        }),
      );
    } else if (persistMode === 'local' && other) {
      other.removeItem(STORAGE_KEY);
    }
  } catch {
    // Non-fatal storage quota fallback
  }
}

function getExplicitUpdatedMs(item: unknown): number | null {
  if (!item || typeof item !== 'object') return null;
  const rec = item as Record<string, unknown>;
  const ts = Number(rec.updatedAtMs ?? rec.createdAtMs ?? 0);
  return Number.isFinite(ts) && ts > 0 ? ts : null;
}

function getItemUpdatedMs(item: unknown, fallbackMs: number): number {
  return getExplicitUpdatedMs(item) ?? fallbackMs;
}

/**
 * Strips sensitive fields (if any ever appear) and converts a local workspace snapshot
 * into normalized LWW sync records ready for `POST /api/sync/push`.
 */
export function buildSyncEntitiesFromSnapshot(
  snapshot: CloudSyncLocalSnapshot,
  tombstones: Record<string, number>,
  deviceId: string,
  nowMs = Date.now(),
): CloudSyncEntityRecord[] {
  const entities: CloudSyncEntityRecord[] = [];
  const liveEntityTs = new Map<string, number>();

  for (const d of snapshot.drawings) {
    if (!d?.id) continue;
    const ts = getItemUpdatedMs(d, nowMs);
    liveEntityTs.set(`drawing::${d.id}`, ts);
    entities.push({
      entityType: 'drawing',
      entityKey: d.id,
      payload: d as unknown as Record<string, unknown>,
      deleted: false,
      updatedAtMs: ts,
      deviceId,
    });
  }

  for (const ind of snapshot.indicators) {
    if (!ind?.id) continue;
    const ts = getItemUpdatedMs(ind, nowMs);
    liveEntityTs.set(`indicator::${ind.id}`, ts);
    entities.push({
      entityType: 'indicator',
      entityKey: ind.id,
      payload: ind as unknown as Record<string, unknown>,
      deleted: false,
      updatedAtMs: ts,
      deviceId,
    });
  }

  for (const al of snapshot.alerts) {
    if (!al?.id) continue;
    // Never upload sensitive credentials if attached to payload
    const sanitized = { ...(al as unknown as Record<string, unknown>) };
    delete sanitized.telegramBotToken;
    delete sanitized.apiSecret;
    const ts = getItemUpdatedMs(al, nowMs);
    liveEntityTs.set(`alert::${al.id}`, ts);
    entities.push({
      entityType: 'alert',
      entityKey: al.id,
      payload: sanitized,
      deleted: false,
      updatedAtMs: ts,
      deviceId,
    });
  }

  for (const wl of snapshot.watchlists) {
    if (!wl?.id) continue;
    const explicitTs = getExplicitUpdatedMs(wl);
    const isUntouchedEmptyDefault =
      wl.id === 'default' && (!Array.isArray(wl.symbols) || wl.symbols.length === 0) && explicitTs === null;
    if (isUntouchedEmptyDefault) {
      // Never stamp a fresh browser's empty default watchlist with nowMs and overwrite populated cloud watchlists!
      continue;
    }
    const ts = explicitTs ?? nowMs;
    liveEntityTs.set(`watchlist::${wl.id}`, ts);
    entities.push({
      entityType: 'watchlist',
      entityKey: wl.id,
      payload: wl as unknown as Record<string, unknown>,
      deleted: false,
      updatedAtMs: ts,
      deviceId,
    });
  }

  const prefUpdatedAt = Number(snapshot.preferences.updatedAtMs ?? 0);
  if (Number.isFinite(prefUpdatedAt) && prefUpdatedAt > 1) {
    entities.push({
      entityType: 'preference',
      entityKey: 'workspace',
      payload: snapshot.preferences as unknown as Record<string, unknown>,
      deleted: false,
      updatedAtMs: prefUpdatedAt,
      deviceId,
    });
  }

  const paperUpdatedAt = Number(snapshot.paperAccounts?.updatedAtMs ?? 0);
  if (snapshot.paperAccounts && Number.isFinite(paperUpdatedAt) && paperUpdatedAt > 1) {
    entities.push({
      entityType: 'preference',
      entityKey: 'paper_accounts_v1',
      payload: snapshot.paperAccounts as unknown as Record<string, unknown>,
      deleted: false,
      updatedAtMs: paperUpdatedAt,
      deviceId,
    });
  }

  const indTemplatesUpdatedAt = Number(snapshot.indicatorTemplates?.updatedAtMs ?? 0);
  if (
    snapshot.indicatorTemplates &&
    Number.isFinite(indTemplatesUpdatedAt) &&
    indTemplatesUpdatedAt > 1
  ) {
    entities.push({
      entityType: 'preference',
      entityKey: 'indicator_templates_v1',
      payload: {
        templates: Array.isArray(snapshot.indicatorTemplates.templates)
          ? snapshot.indicatorTemplates.templates.slice(0, 30)
          : [],
        deletedIds: snapshot.indicatorTemplates.deletedIds ?? {},
        updatedAtMs: indTemplatesUpdatedAt,
      },
      deleted: false,
      updatedAtMs: indTemplatesUpdatedAt,
      deviceId,
    });
  }

  const overlaysUpdatedAt = Number(snapshot.chartOverlays?.updatedAtMs ?? 0);
  if (
    snapshot.chartOverlays &&
    Number.isFinite(overlaysUpdatedAt) &&
    overlaysUpdatedAt > 1
  ) {
    entities.push({
      entityType: 'preference',
      entityKey: 'chart_overlays_v1',
      payload: {
        overlays: extractSyncableChartOverlays(snapshot.chartOverlays.overlays),
        ...(snapshot.chartOverlays.volumeBubbles
          ? { volumeBubbles: { ...snapshot.chartOverlays.volumeBubbles } }
          : {}),
        ...(snapshot.chartOverlays.orderflowMarkers
          ? { orderflowMarkers: { ...snapshot.chartOverlays.orderflowMarkers } }
          : {}),
        updatedAtMs: overlaysUpdatedAt,
      },
      deleted: false,
      updatedAtMs: overlaysUpdatedAt,
      deviceId,
    });
  }

  const favTfUpdatedAt = Number(snapshot.timeframePrefs?.favoriteTimeframesUpdatedAtMs ?? 0);
  if (
    snapshot.timeframePrefs &&
    Array.isArray(snapshot.timeframePrefs.favoriteTimeframes) &&
    Number.isFinite(favTfUpdatedAt) &&
    favTfUpdatedAt > 1
  ) {
    const cleanFavs = sortTimeframesAscending(
      Array.from(
        new Set(
          snapshot.timeframePrefs.favoriteTimeframes.filter(
            (t): t is Timeframe =>
              isValidCanonicalTimeframe(t) && !isSecondsTimeframe(t) && !isTickTimeframe(t),
          ),
        ),
      ),
    );
    entities.push({
      entityType: 'preference',
      entityKey: 'favorite_timeframes_v1',
      payload: {
        items: cleanFavs,
        updatedAtMs: favTfUpdatedAt,
      },
      deleted: false,
      updatedAtMs: favTfUpdatedAt,
      deviceId,
    });
  }

  const customTfUpdatedAt = Number(snapshot.timeframePrefs?.customTimeframesUpdatedAtMs ?? 0);
  if (
    snapshot.timeframePrefs &&
    Array.isArray(snapshot.timeframePrefs.customTimeframes) &&
    Number.isFinite(customTfUpdatedAt) &&
    customTfUpdatedAt > 1
  ) {
    const cleanCustom = sortTimeframesAscending(
      Array.from(
        new Set(
          snapshot.timeframePrefs.customTimeframes.filter(
            (t): t is string =>
              isValidCanonicalTimeframe(t) && !isSecondsTimeframe(t) && !isTickTimeframe(t),
          ),
        ),
      ).slice(0, 12),
    );
    entities.push({
      entityType: 'preference',
      entityKey: 'custom_timeframes_v1',
      payload: {
        items: cleanCustom,
        updatedAtMs: customTfUpdatedAt,
      },
      deleted: false,
      updatedAtMs: customTfUpdatedAt,
      deviceId,
    });
  }

  // Include tombstones for recently deleted items, skipping any tombstone superseded by a live item
  const supersededLiveKeys = new Set<string>();
  for (const [compoundKey, deletedAtMs] of Object.entries(tombstones)) {
    const sep = compoundKey.indexOf('::');
    if (sep <= 0) continue;
    const entityType = compoundKey.slice(0, sep) as SyncEntityType;
    const entityKey = compoundKey.slice(sep + 2);
    if (!entityKey || !Number.isFinite(deletedAtMs)) continue;
    const liveTs = liveEntityTs.get(compoundKey);
    if (liveTs !== undefined) {
      if (liveTs >= deletedAtMs) {
        // Live entity (e.g. restored via Undo or re-created) supersedes obsolete tombstone
        continue;
      }
      supersededLiveKeys.add(compoundKey);
    }
    entities.push({
      entityType,
      entityKey,
      payload: {},
      deleted: true,
      updatedAtMs: deletedAtMs,
      deviceId,
    });
  }

  if (supersededLiveKeys.size > 0) {
    return entities.filter(
      (e) => e.deleted || !supersededLiveKeys.has(`${e.entityType}::${e.entityKey}`),
    );
  }

  return entities;
}

/**
 * Deterministically merges remote Cloudflare D1 entities into the local snapshot using
 * per-entity Last-Write-Wins (`updatedAtMs`) + tombstone deletions.
 */
export function mergeRemoteEntitiesIntoSnapshot(
  local: CloudSyncLocalSnapshot,
  remoteEntities: readonly CloudSyncEntityRecord[],
  tombstones: Record<string, number>,
): CloudSyncLocalSnapshot {
  const drawingMap = new Map<string, { item: ChartDrawingObject; ts: number }>();
  for (const d of local.drawings) {
    if (d?.id) drawingMap.set(d.id, { item: d, ts: getItemUpdatedMs(d, 1) });
  }

  const indicatorMap = new Map<string, { item: IndicatorConfig; ts: number }>();
  for (const ind of local.indicators) {
    if (ind?.id) indicatorMap.set(ind.id, { item: ind, ts: getItemUpdatedMs(ind, 1) });
  }

  const alertMap = new Map<string, { item: PriceAlertItem; ts: number }>();
  for (const al of local.alerts) {
    if (al?.id) alertMap.set(al.id, { item: al, ts: getItemUpdatedMs(al, 1) });
  }

  const watchlistMap = new Map<string, { item: UserWatchlistCollection; ts: number }>();
  for (const wl of local.watchlists) {
    if (wl?.id) watchlistMap.set(wl.id, { item: wl, ts: getItemUpdatedMs(wl, 1) });
  }

  let preferences = { ...local.preferences };
  let paperAccounts = local.paperAccounts ? { ...local.paperAccounts } : undefined;
  let indicatorTemplates = local.indicatorTemplates
    ? {
        templates: [...local.indicatorTemplates.templates],
        deletedIds: { ...(local.indicatorTemplates.deletedIds ?? {}) },
        updatedAtMs: local.indicatorTemplates.updatedAtMs,
      }
    : undefined;
  let chartOverlays = local.chartOverlays
    ? {
        overlays: { ...local.chartOverlays.overlays },
        ...(local.chartOverlays.volumeBubbles
          ? { volumeBubbles: { ...local.chartOverlays.volumeBubbles } }
          : {}),
        ...(local.chartOverlays.orderflowMarkers
          ? { orderflowMarkers: { ...local.chartOverlays.orderflowMarkers } }
          : {}),
        updatedAtMs: local.chartOverlays.updatedAtMs,
      }
    : undefined;
  let timeframePrefs: CloudSyncedTimeframePrefsSnapshot | undefined = local.timeframePrefs
    ? {
        ...(Array.isArray(local.timeframePrefs.favoriteTimeframes)
          ? { favoriteTimeframes: [...local.timeframePrefs.favoriteTimeframes] }
          : {}),
        ...(typeof local.timeframePrefs.favoriteTimeframesUpdatedAtMs === 'number'
          ? { favoriteTimeframesUpdatedAtMs: local.timeframePrefs.favoriteTimeframesUpdatedAtMs }
          : {}),
        ...(Array.isArray(local.timeframePrefs.customTimeframes)
          ? { customTimeframes: [...local.timeframePrefs.customTimeframes] }
          : {}),
        ...(typeof local.timeframePrefs.customTimeframesUpdatedAtMs === 'number'
          ? { customTimeframesUpdatedAtMs: local.timeframePrefs.customTimeframesUpdatedAtMs }
          : {}),
      }
    : undefined;

  for (const rec of remoteEntities) {
    const compoundKey = `${rec.entityType}::${rec.entityKey}`;
    const localTombTs = tombstones[compoundKey] ?? 0;

    if (rec.deleted) {
      if (rec.updatedAtMs >= localTombTs) {
        tombstones[compoundKey] = rec.updatedAtMs;
      }
      if (rec.entityType === 'drawing') {
        const cur = drawingMap.get(rec.entityKey);
        if (cur && rec.updatedAtMs >= cur.ts) drawingMap.delete(rec.entityKey);
      } else if (rec.entityType === 'indicator') {
        const cur = indicatorMap.get(rec.entityKey);
        if (cur && rec.updatedAtMs >= cur.ts) indicatorMap.delete(rec.entityKey);
      } else if (rec.entityType === 'alert') {
        const cur = alertMap.get(rec.entityKey);
        if (cur && rec.updatedAtMs >= cur.ts) alertMap.delete(rec.entityKey);
      } else if (rec.entityType === 'watchlist') {
        const cur = watchlistMap.get(rec.entityKey);
        if (cur && rec.updatedAtMs >= cur.ts) watchlistMap.delete(rec.entityKey);
      }
      continue;
    }

    // Remote non-deleted item: ignore if local tombstone is strictly newer
    if (localTombTs > rec.updatedAtMs) continue;
    if (localTombTs > 0 && rec.updatedAtMs >= localTombTs) {
      // Remote item was resurrected / edited after local tombstone — clear obsolete local tombstone
      delete tombstones[compoundKey];
    }

    if (rec.entityType === 'drawing') {
      const cur = drawingMap.get(rec.entityKey);
      if (!cur || rec.updatedAtMs >= cur.ts) {
        const item = { ...(rec.payload as unknown as ChartDrawingObject), id: rec.entityKey };
        drawingMap.set(rec.entityKey, { item, ts: rec.updatedAtMs });
      }
    } else if (rec.entityType === 'indicator') {
      const cur = indicatorMap.get(rec.entityKey);
      if (!cur || rec.updatedAtMs >= cur.ts) {
        const item = { ...(rec.payload as unknown as IndicatorConfig), id: rec.entityKey };
        indicatorMap.set(rec.entityKey, { item, ts: rec.updatedAtMs });
      }
    } else if (rec.entityType === 'alert') {
      const cur = alertMap.get(rec.entityKey);
      if (!cur || rec.updatedAtMs >= cur.ts) {
        const item = { ...(rec.payload as unknown as PriceAlertItem), id: rec.entityKey };
        alertMap.set(rec.entityKey, { item, ts: rec.updatedAtMs });
      }
    } else if (rec.entityType === 'watchlist') {
      const cur = watchlistMap.get(rec.entityKey);
      if (!cur || rec.updatedAtMs >= cur.ts) {
        const item = { ...(rec.payload as unknown as UserWatchlistCollection), id: rec.entityKey };
        watchlistMap.set(rec.entityKey, { item, ts: rec.updatedAtMs });
      }
    } else if (rec.entityType === 'preference' && rec.entityKey === 'workspace') {
      if (rec.updatedAtMs >= (preferences.updatedAtMs || 0)) {
        const p = rec.payload as Partial<CloudWorkspacePreferences>;
        preferences = {
          selectedInstrumentId: p.selectedInstrumentId || preferences.selectedInstrumentId,
          selectedSymbol: p.selectedSymbol || preferences.selectedSymbol,
          activeTimeframe: (p.activeTimeframe as Timeframe) || preferences.activeTimeframe,
          activeChartType: (p.activeChartType as ChartType) || preferences.activeChartType,
          updatedAtMs: rec.updatedAtMs,
        };
      }
    } else if (rec.entityType === 'preference' && rec.entityKey === 'paper_accounts_v1') {
      const localPaperTs = Number(paperAccounts?.updatedAtMs ?? 0);
      if (rec.updatedAtMs >= localPaperTs) {
        const remotePaper = rec.payload as unknown as Partial<CloudSyncedPaperAccountsSnapshot> | null;
        if (remotePaper && remotePaper.accounts && typeof remotePaper.accounts === 'object') {
          const normalizedAccounts = normalizePaperWalletsRecord(remotePaper.accounts);
          paperAccounts = {
            activeAccountId: normalizePaperAccountId(remotePaper.activeAccountId),
            accounts: normalizedAccounts,
            positions: Array.isArray(remotePaper.positions)
              ? remotePaper.positions.map((p) => {
                  const acctId = normalizePaperAccountId(p.accountId, {
                    instrumentId: p.instrumentId,
                    symbol: p.symbol,
                    currency: p.currency,
                  });
                  return {
                    ...p,
                    accountId: acctId,
                    currency: getPaperAccountCurrency(acctId),
                  };
                })
              : [],
            closedTrades: Array.isArray(remotePaper.closedTrades)
              ? remotePaper.closedTrades.map((t) => {
                  const acctId = normalizePaperAccountId(t.accountId, {
                    instrumentId: t.instrumentId,
                    symbol: t.symbol,
                    currency: t.currency,
                  });
                  return {
                    ...t,
                    accountId: acctId,
                    currency: getPaperAccountCurrency(acctId),
                  };
                })
              : [],
            updatedAtMs: rec.updatedAtMs,
          };
        }
      }
    } else if (rec.entityType === 'preference' && rec.entityKey === 'indicator_templates_v1') {
      const remoteObj = rec.payload as Partial<CloudSyncedIndicatorTemplatesSnapshot> | null;
      const remoteList = Array.isArray(remoteObj?.templates)
        ? (remoteObj.templates as IndicatorTemplate[])
        : [];
      const remoteDel =
        remoteObj?.deletedIds && typeof remoteObj.deletedIds === 'object'
          ? (remoteObj.deletedIds as Record<string, number>)
          : {};
      const mergedTpls = mergeIndicatorTemplatesLww(
        indicatorTemplates?.templates ?? [],
        remoteList,
        indicatorTemplates?.deletedIds ?? {},
        remoteDel,
      );
      indicatorTemplates = {
        templates: mergedTpls.templates,
        deletedIds: mergedTpls.deletedIds,
        updatedAtMs: Math.max(indicatorTemplates?.updatedAtMs ?? 0, rec.updatedAtMs),
      };
    } else if (rec.entityType === 'preference' && rec.entityKey === 'chart_overlays_v1') {
      const localOverlayTs = Number(chartOverlays?.updatedAtMs ?? 0);
      if (rec.updatedAtMs >= localOverlayTs) {
        const remoteObj = rec.payload as Partial<CloudSyncedChartOverlaysSnapshot> | null;
        const remoteOverlays = extractSyncableChartOverlays(remoteObj?.overlays);
        const remoteBubbles =
          remoteObj?.volumeBubbles && typeof remoteObj.volumeBubbles === 'object'
            ? { ...remoteObj.volumeBubbles }
            : chartOverlays?.volumeBubbles;
        const remoteOfm =
          remoteObj?.orderflowMarkers && typeof remoteObj.orderflowMarkers === 'object'
            ? { ...remoteObj.orderflowMarkers }
            : chartOverlays?.orderflowMarkers;
        if (Object.keys(remoteOverlays).length > 0 || remoteBubbles || remoteOfm) {
          chartOverlays = {
            overlays: {
              ...(chartOverlays?.overlays ?? {}),
              ...remoteOverlays,
            },
            ...(remoteBubbles ? { volumeBubbles: remoteBubbles } : {}),
            ...(remoteOfm ? { orderflowMarkers: remoteOfm } : {}),
            updatedAtMs: rec.updatedAtMs,
          };
        }
      }
    } else if (rec.entityType === 'preference' && rec.entityKey === 'favorite_timeframes_v1') {
      const localFavTs = Number(timeframePrefs?.favoriteTimeframesUpdatedAtMs ?? 0);
      if (rec.updatedAtMs >= localFavTs) {
        const remoteObj = rec.payload as { items?: unknown } | null;
        if (Array.isArray(remoteObj?.items)) {
          const cleanFavs = sortTimeframesAscending(
            Array.from(
              new Set(
                remoteObj.items.filter(
                  (t): t is Timeframe =>
                    isValidCanonicalTimeframe(t) && !isSecondsTimeframe(t) && !isTickTimeframe(t),
                ),
              ),
            ),
          );
          timeframePrefs = {
            ...(timeframePrefs ?? {}),
            favoriteTimeframes: cleanFavs,
            favoriteTimeframesUpdatedAtMs: rec.updatedAtMs,
          };
        }
      }
    } else if (rec.entityType === 'preference' && rec.entityKey === 'custom_timeframes_v1') {
      const localCustomTs = Number(timeframePrefs?.customTimeframesUpdatedAtMs ?? 0);
      if (rec.updatedAtMs >= localCustomTs) {
        const remoteObj = rec.payload as { items?: unknown } | null;
        if (Array.isArray(remoteObj?.items)) {
          const cleanCustom = sortTimeframesAscending(
            Array.from(
              new Set(
                remoteObj.items.filter(
                  (t): t is string =>
                    isValidCanonicalTimeframe(t) && !isSecondsTimeframe(t) && !isTickTimeframe(t),
                ),
              ),
            ).slice(0, 12),
          );
          timeframePrefs = {
            ...(timeframePrefs ?? {}),
            customTimeframes: cleanCustom,
            customTimeframesUpdatedAtMs: rec.updatedAtMs,
          };
        }
      }
    }
  }

  return {
    drawings: Array.from(drawingMap.values()).map((v) => v.item),
    indicators: Array.from(indicatorMap.values()).map((v) => v.item),
    alerts: Array.from(alertMap.values()).map((v) => v.item),
    watchlists: Array.from(watchlistMap.values()).map((v) => v.item),
    preferences,
    ...(paperAccounts ? { paperAccounts } : {}),
    ...(indicatorTemplates ? { indicatorTemplates } : {}),
    ...(chartOverlays ? { chartOverlays } : {}),
    ...(timeframePrefs ? { timeframePrefs } : {}),
  };
}

const CLOCK_SKEW_DEADBAND_MS = 2_000;
const MIN_VALID_SERVER_EPOCH_MS = 1_600_000_000_000; // Sep 2020
const MAX_CLOCK_SKEW_OFFSET_MS = 315_360_000_000; // 10 years

export class CloudSyncClient {
  private state: CloudSyncState;
  private persistMode: 'local' | 'session' = 'local';
  private nativeVaultHydrated: boolean;
  private lastAccountEmail: string | null = null;
  private serverClockOffsetMs = 0;
  private readonly syncedEntityLedger = new Map<
    string,
    { ts: number; deleted: boolean; payloadSig: string }
  >();
  private readonly fetchFn: (input: string, init?: RequestInit) => Promise<Response>;
  private readonly listeners = new Set<(state: CloudSyncState) => void>();

  constructor(options?: {
    initialState?: Partial<CloudSyncState>;
    fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
  }) {
    const loaded = loadCloudSyncState();
    this.state = { ...loaded, ...(options?.initialState ?? {}) };
    this.lastAccountEmail = this.state.user?.email?.trim().toLowerCase() || null;
    this.nativeVaultHydrated = !getNativeKeystoreBridge();
    try {
      const sessionStore = getStorageBackend('session');
      if (sessionStore?.getItem(STORAGE_KEY)) {
        this.persistMode = 'session';
      }
    } catch {
      this.persistMode = 'local';
    }
    this.fetchFn = options?.fetchFn ?? ((input, init) => performDefaultCloudFetch(input, init));
  }

  public async prewarmHealth(): Promise<void> {
    if (!this.state.serverUrl.startsWith('https://')) return;
    await this.fetchWithTimeout(`${this.state.serverUrl}/api/health`, { method: 'GET' }, 5_000).catch(
      () => {},
    );
  }

  public setRememberSession(remember: boolean): void {
    this.persistMode = remember ? 'local' : 'session';
    this.emit(true);
  }

  public getState(): CloudSyncState {
    return { ...this.state };
  }

  public subscribe(listener: (state: CloudSyncState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(
    persist = true,
    persistOpts?: { allowVaultDelete?: boolean; skipVaultWrite?: boolean },
  ): void {
    if (persist) {
      saveCloudSyncState(this.state, this.persistMode, {
        allowVaultDelete: persistOpts?.allowVaultDelete ?? this.nativeVaultHydrated,
        skipVaultWrite: persistOpts?.skipVaultWrite,
      });
    }
    const snap = this.getState();
    for (const cb of this.listeners) {
      try {
        cb(snap);
      } catch {
        // Non-fatal subscriber error
      }
    }
  }

  public setServerUrl(url: string): void {
    const nextUrl = normalizeCloudServerUrl(url);
    if (nextUrl !== this.state.serverUrl) {
      this.rateLimitedUntilMs = 0;
      this.serverClockOffsetMs = 0;
      this.state.lastPushCheckpoint = null;
      this.syncedEntityLedger.clear();
    }
    this.state.serverUrl = nextUrl;
    this.state.lastSyncError = null;
    this.emit(true);
  }

  public getServerClockOffsetMs(): number {
    return this.serverClockOffsetMs;
  }

  public getClockCorrectedNowMs(): number {
    return Date.now() + this.serverClockOffsetMs;
  }

  private updateServerClockOffset(serverTimeMs: number, rttMs = 0): void {
    if (!Number.isFinite(serverTimeMs) || serverTimeMs < MIN_VALID_SERVER_EPOCH_MS) return;
    const halfRtt = Number.isFinite(rttMs) ? Math.min(30_000, Math.max(0, rttMs / 2)) : 0;
    const rawOffset = Math.round(serverTimeMs + halfRtt - Date.now());
    if (Math.abs(rawOffset) > MAX_CLOCK_SKEW_OFFSET_MS) return;
    this.serverClockOffsetMs = Math.abs(rawOffset) < CLOCK_SKEW_DEADBAND_MS ? 0 : rawOffset;
  }

  private applyClockOffsetToUnsyncedEntities(
    entities: CloudSyncEntityRecord[],
  ): CloudSyncEntityRecord[] {
    const offset = this.serverClockOffsetMs;
    if (offset === 0) return entities;
    const correctedNow = this.getClockCorrectedNowMs();
    return entities.map((ent) => {
      const key = `${ent.entityType}::${ent.entityKey}`;
      const ledger = this.syncedEntityLedger.get(key);
      // Already acknowledged/pulled at this exact server timestamp: never double-shift
      if (ledger && ledger.ts === ent.updatedAtMs) {
        return ent;
      }
      // Adjust locally stamped entity timestamps into server time domain
      const shiftedTs = ent.updatedAtMs + offset;
      const safeTs = Math.max(1, Math.min(correctedNow + 5_000, shiftedTs));
      return { ...ent, updatedAtMs: safeTs };
    });
  }

  public setAutoSyncEnabled(enabled: boolean): void {
    this.state.autoSyncEnabled = Boolean(enabled);
    this.emit(true);
  }

  public hasActiveSession(): boolean {
    return Boolean(this.state.token || this.state.refreshToken || this.state.user);
  }

  public getTombstoneTimestamp(entityType: SyncEntityType, entityKey: string): number {
    if (!entityKey) return 0;
    return this.state.tombstones[`${entityType}::${entityKey}`] ?? 0;
  }

  public recordLocalDeletion(
    entityType: SyncEntityType,
    entityKey: string,
    deletedAtMs = this.getClockCorrectedNowMs(),
  ): void {
    if (!entityKey) return;
    const key = `${entityType}::${entityKey}`;
    const prevTs = this.state.tombstones[key] ?? 0;
    this.state.tombstones[key] = Math.max(prevTs, deletedAtMs);
    this.emit(true);
  }

  public recordLocalDeletions(
    entries: Array<{ entityType: SyncEntityType; entityKey: string; deletedAtMs?: number }>,
  ): void {
    let changed = false;
    const now = this.getClockCorrectedNowMs();
    for (const ent of entries) {
      if (!ent?.entityKey) continue;
      const key = `${ent.entityType}::${ent.entityKey}`;
      const ts = ent.deletedAtMs ?? now;
      const prevTs = this.state.tombstones[key] ?? 0;
      this.state.tombstones[key] = Math.max(prevTs, ts);
      changed = true;
    }
    if (changed) {
      this.emit(true);
    }
  }

  public clearLocalDeletion(entityType: SyncEntityType, entityKey: string): boolean {
    if (!entityKey) return false;
    const key = `${entityType}::${entityKey}`;
    if (key in this.state.tombstones) {
      delete this.state.tombstones[key];
      this.emit(true);
      return true;
    }
    return false;
  }

  public clearLocalDeletions(
    entries: Array<{ entityType: SyncEntityType; entityKey: string }>,
  ): boolean {
    let changed = false;
    for (const ent of entries) {
      if (!ent?.entityKey) continue;
      const key = `${ent.entityType}::${ent.entityKey}`;
      if (key in this.state.tombstones) {
        delete this.state.tombstones[key];
        changed = true;
      }
    }
    if (changed) {
      this.emit(true);
    }
    return changed;
  }

  public hasPendingTombstones(): boolean {
    for (const [compoundKey, deletedAtMs] of Object.entries(this.state.tombstones)) {
      if (!Number.isFinite(deletedAtMs)) continue;
      const acked = this.syncedEntityLedger.get(compoundKey);
      if (!acked || !acked.deleted || deletedAtMs > acked.ts) {
        return true;
      }
    }
    return false;
  }

  public async checkHealth(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const t0 = performance.now();
    try {
      const res = await this.fetchFn(`${this.state.serverUrl}/api/health`, { method: 'GET' });
      const data = (await res.json()) as { ok?: boolean };
      return {
        ok: Boolean(res.ok && data?.ok),
        latencyMs: Math.round(performance.now() - t0),
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - t0),
        error: err instanceof Error ? err.message : 'Unable to reach Cloud Sync Worker',
      };
    }
  }

  private applyAuthenticatedCloudUser(
    token: string,
    user: CloudSyncUser,
    refreshToken?: string | null,
  ): void {
    const prevEmail = this.state.user?.email?.trim().toLowerCase() || this.lastAccountEmail || '';
    const nextEmail = user.email.trim().toLowerCase();
    const accountChanged = Boolean(prevEmail && prevEmail !== nextEmail);
    if (accountChanged) {
      this.state.tombstones = {};
      this.state.lastSyncedAtMs = null;
      this.state.refreshToken = null;
      this.state.lastPushCheckpoint = null;
      this.syncedEntityLedger.clear();
    }
    this.lastAccountEmail = nextEmail;
    const sameExistingToken = Boolean(!accountChanged && token && this.state.token === token);
    this.rateLimitedUntilMs = 0;
    this.state.token = token;
    if (refreshToken !== undefined) {
      this.state.refreshToken = refreshToken || null;
    } else if (!sameExistingToken) {
      // Never retain an unrelated previous refresh token when adoptSession switches to a new token without one
      this.state.refreshToken = null;
    }
    this.state.user = {
      id: user.id,
      email: nextEmail,
      displayName: user.displayName || nextEmail.split('@')[0] || 'Trader',
    };
    this.state.lastSyncError = null;
    this.nativeVaultHydrated = true;
    this.emit(true, { allowVaultDelete: true });
  }

  /**
   * Hydrates auth tokens from hardware-backed Android Keystore on native boot and
   * automatically migrates/scrubs any legacy plaintext token left in `localStorage`.
   */
  public async hydrateFromNativeSecureVault(): Promise<boolean> {
    const nativeVault = getNativeKeystoreBridge();
    if (!nativeVault) {
      this.nativeVaultHydrated = true;
      return false;
    }
    try {
      // If persistMode === 'session' or user metadata is absent (rememberMe=false after restart),
      // never resurrect persistent Keystore secrets — scrub any leftover vault keys cleanly.
      if (this.persistMode === 'session' || !this.state.user) {
        await Promise.all([
          nativeVault.deleteSecureSecret?.({ key: NATIVE_ACCESS_TOKEN_KEY }).catch(() => {}),
          nativeVault.deleteSecureSecret?.({ key: NATIVE_REFRESH_TOKEN_KEY }).catch(() => {}),
        ]);
        this.nativeVaultHydrated = true;
        return false;
      }

      const [vaultAccessRes, vaultRefreshRes] = await Promise.all([
        nativeVault.getSecureSecret?.({ key: NATIVE_ACCESS_TOKEN_KEY }),
        nativeVault.getSecureSecret?.({ key: NATIVE_REFRESH_TOKEN_KEY }),
      ]);
      const vaultAccess =
        vaultAccessRes?.ok && typeof vaultAccessRes.value === 'string' && vaultAccessRes.value.length > 10
          ? vaultAccessRes.value
          : null;
      const vaultRefresh =
        vaultRefreshRes?.ok && typeof vaultRefreshRes.value === 'string' && vaultRefreshRes.value.length > 16
          ? vaultRefreshRes.value
          : null;

      // Legacy migration: if a pre-Tier-1 build left plaintext token in localStorage, move it to Keystore
      // and ONLY scrub localStorage after confirming native Keystore committed cleanly!
      if (!vaultAccess && this.state.token) {
        const accessSaved = await nativeVault.setSecureSecret?.({
          key: NATIVE_ACCESS_TOKEN_KEY,
          value: this.state.token,
        });
        let refreshSavedOk = true;
        if (this.state.refreshToken) {
          const refreshSaved = await nativeVault.setSecureSecret?.({
            key: NATIVE_REFRESH_TOKEN_KEY,
            value: this.state.refreshToken,
          });
          refreshSavedOk = Boolean(refreshSaved?.ok);
        }
        this.nativeVaultHydrated = true;
        if (accessSaved?.ok && refreshSavedOk) {
          // Scrub plaintext tokens from localStorage without re-writing Keystore a second time
          saveCloudSyncState(this.state, this.persistMode, { skipVaultWrite: true });
        }
        return true;
      }

      this.nativeVaultHydrated = true;
      if (vaultAccess || vaultRefresh) {
        const hadLegacyPlaintext = Boolean(this.state.token || this.state.refreshToken);
        const changed = vaultAccess !== this.state.token || vaultRefresh !== (this.state.refreshToken ?? null);
        this.state.token = vaultAccess ?? this.state.token;
        this.state.refreshToken = vaultRefresh ?? this.state.refreshToken ?? null;
        if (hadLegacyPlaintext) {
          // Scrub legacy plaintext localStorage without re-encrypting identical Keystore secrets
          saveCloudSyncState(this.state, this.persistMode, { skipVaultWrite: true });
        }
        if (changed) {
          this.emit(false);
        }
        return true;
      }
      return false;
    } catch {
      this.nativeVaultHydrated = true;
      return false;
    }
  }

  private buildAuthHeaders(opts?: { json?: boolean; accept?: boolean; authToken?: string | null }): Record<string, string> {
    const headers: Record<string, string> = {};
    if (opts?.json !== false) headers['Content-Type'] = 'application/json';
    if (opts?.accept) headers.Accept = 'application/json';
    if (this.state.deviceId) headers['X-Device-Id'] = this.state.deviceId;
    if (opts?.authToken) headers.Authorization = `Bearer ${opts.authToken}`;
    return headers;
  }

  public async register(email: string, password: string, displayName?: string): Promise<CloudSyncUser> {
    const res = await this.fetchWithTimeout(`${this.state.serverUrl}/api/auth/register`, {
      method: 'POST',
      headers: this.buildAuthHeaders(),
      body: JSON.stringify({ email, password, displayName }),
    });
    const { data, rawText } = await parseJsonResponseSafe<{
      ok?: boolean;
      token?: string;
      refreshToken?: string | null;
      user?: CloudSyncUser;
      error?: string;
    }>(res);
    if (!res.ok || !data?.ok || !data?.token || !data?.user) {
      throw new Error(buildHttpErrorMessage('Registration failed', res.status, data, rawText));
    }
    this.applyAuthenticatedCloudUser(data.token, data.user, data.refreshToken ?? null);
    return this.state.user!;
  }

  public async login(email: string, password: string): Promise<CloudSyncUser> {
    const res = await this.fetchWithTimeout(`${this.state.serverUrl}/api/auth/login`, {
      method: 'POST',
      headers: this.buildAuthHeaders(),
      body: JSON.stringify({ email, password }),
    });
    const { data, rawText } = await parseJsonResponseSafe<{
      ok?: boolean;
      token?: string;
      refreshToken?: string | null;
      user?: CloudSyncUser;
      error?: string;
    }>(res);
    if (!res.ok || !data?.ok || !data?.token || !data?.user) {
      throw new Error(buildHttpErrorMessage('Login failed', res.status, data, rawText));
    }
    this.applyAuthenticatedCloudUser(data.token, data.user, data.refreshToken ?? null);
    return this.state.user!;
  }

  public adoptSession(token: string, user: CloudSyncUser, refreshToken?: string | null): void {
    this.applyAuthenticatedCloudUser(token, user, refreshToken);
  }

  public async getAuthProviders(): Promise<{
    google: { enabled: boolean; clientId: string | null; callbackUrl: string };
    emailOtp: {
      enabled: boolean;
      provider: 'resend' | 'dev_preview' | 'unconfigured';
      codeLength: number;
      ttlMinutes: number;
    };
  }> {
    const res = await this.fetchWithTimeout(`${this.state.serverUrl}/api/auth/providers`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    const { data, rawText } = await parseJsonResponseSafe<{
      ok?: boolean;
      google?: { enabled: boolean; clientId: string | null; callbackUrl: string };
      emailOtp?: {
        enabled: boolean;
        provider: 'resend' | 'dev_preview' | 'unconfigured';
        codeLength: number;
        ttlMinutes: number;
      };
      error?: string;
    }>(res);
    if (!res.ok || !data?.ok || !data?.google || !data?.emailOtp) {
      throw new Error(
        buildHttpErrorMessage('Auth provider discovery failed', res.status, data, rawText),
      );
    }
    return { google: data.google, emailOtp: data.emailOtp };
  }

  public async requestEmailOtp(
    email: string,
    purpose: 'login' | 'register' | 'reset' = 'login',
  ): Promise<{
    ok: true;
    email: string;
    expiresInSec: number;
    cooldownSec: number;
    delivery: 'resend' | 'dev_preview';
    devPreviewCode?: string;
  }> {
    const res = await this.fetchWithTimeout(`${this.state.serverUrl}/api/auth/otp/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, purpose }),
    });
    const { data, rawText } = await parseJsonResponseSafe<{
      ok?: boolean;
      email?: string;
      expiresInSec?: number;
      cooldownSec?: number;
      delivery?: 'resend' | 'dev_preview';
      devPreviewCode?: string;
      code?: string;
      retryAfterSec?: number;
      error?: string;
    }>(res);
    if (!res.ok || !data?.ok) {
      const err = new Error(
        buildHttpErrorMessage('Failed to send verification code', res.status, data, rawText),
      ) as Error & {
        code?: string;
        retryAfterSec?: number;
      };
      err.code = data?.code;
      err.retryAfterSec = data?.retryAfterSec;
      throw err;
    }
    return {
      ok: true,
      email: data.email || email,
      expiresInSec: data.expiresInSec ?? 600,
      cooldownSec: data.cooldownSec ?? 30,
      delivery: data.delivery ?? 'resend',
      devPreviewCode: data.devPreviewCode,
    };
  }

  public async verifyEmailOtp(
    email: string,
    code: string,
    displayName?: string,
  ): Promise<{ token: string; user: CloudSyncUser; isNewUser: boolean }> {
    const res = await this.fetchWithTimeout(`${this.state.serverUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: this.buildAuthHeaders(),
      body: JSON.stringify({ email, code, displayName }),
    });
    const { data, rawText } = await parseJsonResponseSafe<{
      ok?: boolean;
      token?: string;
      refreshToken?: string | null;
      user?: CloudSyncUser;
      isNewUser?: boolean;
      error?: string;
    }>(res);
    if (!res.ok || !data?.ok || !data?.token || !data?.user) {
      throw new Error(buildHttpErrorMessage('Verification failed', res.status, data, rawText));
    }
    this.adoptSession(data.token, data.user, data.refreshToken ?? null);
    return {
      token: data.token,
      user: data.user,
      isNewUser: Boolean(data.isNewUser),
    };
  }

  public async resetPasswordWithOtp(
    email: string,
    code: string,
    newPassword: string,
  ): Promise<{ token: string; user: CloudSyncUser }> {
    const res = await this.fetchWithTimeout(`${this.state.serverUrl}/api/auth/password/reset`, {
      method: 'POST',
      headers: this.buildAuthHeaders(),
      body: JSON.stringify({ email, code, newPassword }),
    });
    const { data, rawText } = await parseJsonResponseSafe<{
      ok?: boolean;
      token?: string;
      refreshToken?: string | null;
      user?: CloudSyncUser;
      error?: string;
    }>(res);
    if (!res.ok || !data?.ok || !data?.token || !data?.user) {
      throw new Error(buildHttpErrorMessage('Password reset failed', res.status, data, rawText));
    }
    this.adoptSession(data.token, data.user, data.refreshToken ?? null);
    return { token: data.token, user: data.user };
  }

  public async initGoogleOAuth(
    clientType: 'desktop' | 'web' | 'mobile',
    returnOrigin?: string,
  ): Promise<{ state: string; authUrl: string; expiresAtMs: number }> {
    const res = await this.fetchWithTimeout(`${this.state.serverUrl}/api/auth/google/init`, {
      method: 'POST',
      headers: this.buildAuthHeaders(),
      body: JSON.stringify({ clientType, returnOrigin }),
    });
    const { data, rawText } = await parseJsonResponseSafe<{
      ok?: boolean;
      state?: string;
      authUrl?: string;
      expiresAtMs?: number;
      code?: string;
      callbackUrl?: string;
      error?: string;
    }>(res);
    if (!res.ok || !data?.ok || !data?.state || !data?.authUrl) {
      const err = new Error(
        buildHttpErrorMessage('Google Sign-In init failed', res.status, data, rawText),
      ) as Error & {
        code?: string;
        callbackUrl?: string;
      };
      err.code = data?.code;
      err.callbackUrl = data?.callbackUrl;
      throw err;
    }
    return {
      state: data.state,
      authUrl: data.authUrl,
      expiresAtMs: data.expiresAtMs ?? Date.now() + 300_000,
    };
  }

  public async pollGoogleOAuth(state: string): Promise<
    | { status: 'pending' }
    | { status: 'completed'; token: string; user: CloudSyncUser }
    | { status: 'error' | 'expired'; error: string }
  > {
    const res = await this.fetchWithTimeout(
      `${this.state.serverUrl}/api/auth/google/poll?state=${encodeURIComponent(state)}`,
      { method: 'GET', headers: this.buildAuthHeaders({ json: false, accept: true }) },
    );
    const { data, rawText } = await parseJsonResponseSafe<{
      ok?: boolean;
      status?: string;
      token?: string;
      refreshToken?: string | null;
      user?: CloudSyncUser;
      error?: string;
    }>(res);
    if (!res.ok && !data) {
      return {
        status: 'error',
        error: buildHttpErrorMessage('Google Sign-In status check failed', res.status, data, rawText),
      };
    }
    if (data?.status === 'pending') {
      return { status: 'pending' };
    }
    if (data?.status === 'completed' && data.token && data.user) {
      this.adoptSession(data.token, data.user, data.refreshToken ?? null);
      return { status: 'completed', token: data.token, user: data.user };
    }
    return {
      status: data?.status === 'expired' ? 'expired' : 'error',
      error: data?.error || buildHttpErrorMessage('Google Sign-In did not complete', res.status, data, rawText),
    };
  }

  private inFlightSyncPromise: Promise<CloudSyncResult> | null = null;
  private inFlightSyncIsReadOnly = false;
  private deltaSyncStreak = 0;
  private inFlightRefreshPromise: Promise<string | null> | null = null;
  private rateLimitedUntilMs = 0;

  private async fetchWithTimeout(
    url: string,
    init: RequestInit = {},
    timeoutMs = CLOUD_SYNC_REQUEST_TIMEOUT_MS,
  ): Promise<Response> {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const externalSignal = init.signal;
    if (externalSignal?.aborted) {
      throw new Error('Cloud request aborted');
    }
    let onExternalAbort: (() => void) | null = null;
    if (controller && externalSignal) {
      onExternalAbort = () => controller.abort();
      if (typeof externalSignal.addEventListener === 'function') {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (controller) {
      timer = setTimeout(() => {
        controller.abort();
      }, timeoutMs);
      if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
        (timer as unknown as { unref: () => void }).unref();
      }
    }
    try {
      return await this.fetchFn(url, {
        ...init,
        signal: controller ? controller.signal : externalSignal,
      });
    } catch (err) {
      if (controller?.signal.aborted && !externalSignal?.aborted) {
        throw new Error(`Cloud request timed out after ${Math.round(timeoutMs / 1_000)}s`);
      }
      if (isOpaqueFetchNetworkError(err)) {
        throw new Error(
          `Cannot reach Cloud Auth server (${describeTargetOrigin(url)}). Check your internet connection or firewall/CORS settings.`,
        );
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      if (externalSignal && onExternalAbort && typeof externalSignal.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  /**
   * Rotates the stored 30-day refresh token for a fresh 1-hour short-lived Access JWT.
   * Single-flight deduplicated so concurrent 401s never trigger false reuse-detection!
   */
  public async refreshSession(): Promise<string | null> {
    const refreshToken = this.state.refreshToken;
    if (!refreshToken) return null;
    if (this.inFlightRefreshPromise) return this.inFlightRefreshPromise;

    let taskRef: Promise<string | null> | null = null;
    const task = (async (): Promise<string | null> => {
      try {
        const res = await this.fetchWithTimeout(`${this.state.serverUrl}/api/auth/refresh`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Device-Id': this.state.deviceId,
          },
          body: JSON.stringify({ refreshToken }),
        });
        const { data } = await parseJsonResponseSafe<{
          ok?: boolean;
          token?: string;
          refreshToken?: string | null;
          user?: CloudSyncUser;
          code?: string;
          error?: string;
          retryAfterSec?: number;
        }>(res);
        if (res.status === 429) {
          const retryMs = parseRetryAfterMs(res, data);
          this.rateLimitedUntilMs = Date.now() + retryMs;
          return null;
        }
        if (!res.ok || !data?.ok || !data?.token) {
          if (res.status === 401 || res.status === 403) {
            this.logout({ preserveTombstones: true, skipRemoteRevoke: true });
          }
          return null;
        }
        // Durable commit to native Keystore BEFORE returning so process kill right after refresh
        // never replays the consumed refresh token!
        const nativeVault = getNativeKeystoreBridge();
        if (nativeVault && this.persistMode === 'local') {
          await Promise.all([
            nativeVault.setSecureSecret?.({ key: NATIVE_ACCESS_TOKEN_KEY, value: data.token }).catch(() => {}),
            data.refreshToken
              ? nativeVault.setSecureSecret?.({ key: NATIVE_REFRESH_TOKEN_KEY, value: data.refreshToken }).catch(() => {})
              : nativeVault.deleteSecureSecret?.({ key: NATIVE_REFRESH_TOKEN_KEY }).catch(() => {}),
          ]);
        }
        const nextUser = data.user || this.state.user;
        if (nextUser) {
          this.state.token = data.token;
          this.state.refreshToken = data.refreshToken ?? null;
          this.state.user = {
            id: nextUser.id,
            email: nextUser.email.trim().toLowerCase(),
            displayName: nextUser.displayName || nextUser.email.split('@')[0] || 'Trader',
          };
          this.state.lastSyncError = null;
          this.nativeVaultHydrated = true;
          this.emit(true, { skipVaultWrite: Boolean(nativeVault && this.persistMode === 'local') });
        } else {
          this.state.token = data.token;
          this.state.refreshToken = data.refreshToken ?? null;
          this.emit(true, { skipVaultWrite: Boolean(nativeVault && this.persistMode === 'local') });
        }
        return data.token;
      } catch {
        return null;
      } finally {
        if (this.inFlightRefreshPromise === taskRef) {
          this.inFlightRefreshPromise = null;
        }
      }
    })();

    taskRef = task;
    this.inFlightRefreshPromise = task;
    return task;
  }

  /**
   * Ensures the current Access JWT has at least 5 minutes left before expiry,
   * proactively rotating via the refresh token when nearing expiry.
   * Returns `null` if the token is unverified/expired and rotation failed (never returns a dead JWT).
   */
  public async ensureFreshAccessToken(): Promise<string | null> {
    if (!this.state.token) {
      if (this.state.refreshToken) {
        return this.refreshSession();
      }
      return null;
    }
    const expMs = decodeJwtExpiryMs(this.state.token);
    const now = Date.now();
    if (expMs === null) {
      if (this.state.refreshToken) {
        const rotated = await this.refreshSession();
        if (rotated) return rotated;
      }
      return null;
    }
    if (expMs - now < 5 * 60 * 1000 && this.state.refreshToken) {
      const rotated = await this.refreshSession();
      if (rotated) return rotated;
    }
    if (expMs <= now + 5_000) {
      return null;
    }
    return this.state.token;
  }

  public logout(options?: { preserveTombstones?: boolean; skipRemoteRevoke?: boolean }): void {
    const prevToken = this.state.token;
    const prevRefresh = this.state.refreshToken ?? null;
    const serverUrl = this.state.serverUrl;
    const deviceId = this.state.deviceId;

    this.rateLimitedUntilMs = 0;
    this.state.token = null;
    this.state.refreshToken = null;
    this.state.user = null;
    this.state.lastSyncedAtMs = null;
    this.state.lastSyncError = null;
    this.state.syncing = false;
    this.state.lastPushCheckpoint = null;
    this.syncedEntityLedger.clear();
    if (!options?.preserveTombstones) {
      this.state.tombstones = {};
      this.lastAccountEmail = null;
    }
    try {
      getStorageBackend('session')?.removeItem(STORAGE_KEY);
    } catch {
      // Non-fatal
    }
    this.persistMode = 'local';
    this.nativeVaultHydrated = true;
    this.emit(true, { allowVaultDelete: true });

    // Best-effort instant server-side jti & refresh token revocation (also works when 1h JWT expired via refreshToken!)
    if (!options?.skipRemoteRevoke && (prevToken || prevRefresh) && serverUrl) {
      void this.revokeRemoteSession({
        serverUrl,
        token: prevToken,
        refreshToken: prevRefresh,
        deviceId,
      });
    }
  }

  public async revokeRemoteSession(params: {
    serverUrl: string;
    token: string | null;
    refreshToken: string | null;
    deviceId: string;
  }): Promise<void> {
    if ((!params.token && !params.refreshToken) || !params.serverUrl) return;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Device-Id': params.deviceId,
    };
    if (params.token) {
      headers.Authorization = `Bearer ${params.token}`;
    }
    try {
      await this.fetchWithTimeout(
        `${params.serverUrl}/api/auth/logout`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ refreshToken: params.refreshToken }),
        },
        5_000,
      );
    } catch {
      // Best-effort remote revocation
    }
  }

  /**
   * Immediately revokes EVERY active JWT & refresh token for this account across all devices
   * (`POST /api/auth/logout-all`) and signs out this device locally.
   */
  public async logoutAllDevices(): Promise<{ ok: boolean; error?: string }> {
    let token = await this.ensureFreshAccessToken();
    const serverUrl = this.state.serverUrl;
    const deviceId = this.state.deviceId;
    if (!token) {
      this.logout({ skipRemoteRevoke: true });
      return {
        ok: false,
        error: 'Could not verify session with server (offline or expired). Sign in again and retry Sign Out All Devices to revoke remote sessions.',
      };
    }
    const postLogoutAll = (bearer: string) =>
      this.fetchFn(`${serverUrl}/api/auth/logout-all`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearer}`,
          'X-Device-Id': deviceId,
        },
        body: '{}',
      });
    try {
      let res = await postLogoutAll(token);
      if (res.status === 401 && this.state.refreshToken) {
        const refreshed = await this.refreshSession();
        if (refreshed) {
          token = refreshed;
          res = await postLogoutAll(token);
        }
      }
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      this.logout({ skipRemoteRevoke: true });
      if (!res.ok || !data.ok) {
        return { ok: false, error: data.error || `Logout all failed (HTTP ${res.status})` };
      }
      return { ok: true };
    } catch (err) {
      this.logout({ skipRemoteRevoke: true });
      return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
    }
  }

  public async syncNow(
    localSnapshotOrGetter: CloudSyncLocalSnapshot | (() => CloudSyncLocalSnapshot),
    opts?: { deltaOnly?: boolean; skipPushIfClean?: boolean },
  ): Promise<CloudSyncResult> {
    if (!this.state.token && !this.state.refreshToken) {
      throw new Error('Please sign in to Cloud Sync first.');
    }
    const nowMs = Date.now();
    if (this.rateLimitedUntilMs > nowMs) {
      const remainingMs = this.rateLimitedUntilMs - nowMs;
      throw new CloudSyncRateLimitError(
        `Cloud sync rate-limited (HTTP 429). Retry in ${Math.max(1, Math.ceil(remainingMs / 1_000))}s.`,
        remainingMs,
      );
    }
    if (this.inFlightSyncPromise) {
      // If a read-only background pull is in flight and the user just made a dirty edit,
      // wait for the pull to finish and immediately flush the dirty write instead of dropping it!
      if (this.inFlightSyncIsReadOnly && !opts?.skipPushIfClean) {
        await this.inFlightSyncPromise.catch(() => undefined);
        return this.syncNow(localSnapshotOrGetter, opts);
      }
      return this.inFlightSyncPromise;
    }
    const getSnap =
      typeof localSnapshotOrGetter === 'function'
        ? localSnapshotOrGetter
        : () => localSnapshotOrGetter;

    const isReadOnlySync = Boolean(opts?.skipPushIfClean && !this.hasPendingTombstones());
    let taskRef: Promise<CloudSyncResult> | null = null;
    const task = (async (): Promise<CloudSyncResult> => {
      this.state.syncing = true;
      this.state.lastSyncError = null;
      this.emit(false);

      try {
        const activeToken = await this.ensureFreshAccessToken();
        if (!activeToken) {
          throw new Error('Cloud session expired. Please sign in again.');
        }
        const buildHeaders = (tok: string): Record<string, string> => ({
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tok}`,
          'X-Device-Id': this.state.deviceId,
        });
        let currentToken = activeToken;

        // Widen delta pull overlap to 60s to tolerate Windows/Android clock drift, and run a periodic
        // full reconciliation every 10th delta pull so long-offline device edits are never missed!
        const forcePeriodicFullPull = Boolean(opts?.deltaOnly) && this.deltaSyncStreak >= 9;
        const useDeltaSince =
          Boolean(opts?.deltaOnly) &&
          !forcePeriodicFullPull &&
          Boolean(this.state.lastSyncedAtMs && this.state.lastSyncedAtMs > 60_000);
        const pullSinceMs = useDeltaSince
          ? Math.max(0, (this.state.lastSyncedAtMs as number) - 60_000)
          : 0;

        const pullRemote = async (): Promise<{ remoteEntities: CloudSyncEntityRecord[]; serverTimeMs: number }> => {
          const reqStartMs = Date.now();
          let pullRes = await this.fetchWithTimeout(`${this.state.serverUrl}/api/sync/pull?sinceMs=${pullSinceMs}`, {
            method: 'GET',
            headers: buildHeaders(currentToken),
          });
          let pullRefreshAttempted = false;
          if (pullRes.status === 401 && this.state.refreshToken) {
            pullRefreshAttempted = true;
            const rotated = await this.refreshSession();
            if (rotated) {
              currentToken = rotated;
              pullRes = await this.fetchWithTimeout(`${this.state.serverUrl}/api/sync/pull?sinceMs=${pullSinceMs}`, {
                method: 'GET',
                headers: buildHeaders(currentToken),
              });
            } else if (this.state.refreshToken) {
              // Refresh failed due to transient network/5xx/429 (not 401/403 revocation) — preserve session!
              throw new Error('Temporary session refresh failure. Please retry in a moment.');
            }
          }
          const rttMs = Math.max(0, Date.now() - reqStartMs);
          const { data: pullJson, rawText } = await parseJsonResponseSafe<{
            ok?: boolean;
            serverTimeMs?: number;
            entities?: CloudSyncEntityRecord[];
            code?: string;
            retryAfterSec?: number;
            error?: string;
          }>(pullRes);
          if (pullRes.status === 429) {
            const retryMs = parseRetryAfterMs(pullRes, pullJson);
            this.rateLimitedUntilMs = Date.now() + retryMs;
            const errMsg =
              pullJson?.error ||
              `Pull rate-limited (HTTP 429). Retry in ${Math.max(1, Math.ceil(retryMs / 1_000))}s.`;
            throw new CloudSyncRateLimitError(errMsg, retryMs);
          }
          if (pullRes.status === 401 || isRevokedSession403(pullRes.status, pullJson)) {
            if (!pullRefreshAttempted || !this.state.refreshToken) {
              this.logout({ preserveTombstones: true, skipRemoteRevoke: true });
            }
            throw new Error('Cloud session expired. Please sign in again.');
          }
          if (!pullRes.ok || !pullJson?.ok) {
            throw new Error(buildHttpErrorMessage('Pull failed', pullRes.status, pullJson, rawText));
          }
          if (typeof pullJson.serverTimeMs === 'number') {
            this.updateServerClockOffset(pullJson.serverTimeMs, rttMs);
          }
          return {
            remoteEntities: Array.isArray(pullJson.entities) ? pullJson.entities : [],
            serverTimeMs: pullJson.serverTimeMs ?? this.getClockCorrectedNowMs(),
          };
        };

        const buildEntityPayloadSig = (ent: CloudSyncEntityRecord): string => {
          if (ent.deleted) return 'DEL';
          try {
            return JSON.stringify(ent.payload ?? {});
          } catch {
            return String(ent.updatedAtMs);
          }
        };

        const recordRemoteInLedger = (entities: readonly CloudSyncEntityRecord[]): void => {
          for (const rec of entities) {
            const key = `${rec.entityType}::${rec.entityKey}`;
            const existing = this.syncedEntityLedger.get(key);
            if (
              !existing ||
              rec.updatedAtMs > existing.ts ||
              (rec.updatedAtMs === existing.ts && Number(rec.deleted) >= Number(existing.deleted))
            ) {
              this.syncedEntityLedger.set(key, {
                ts: rec.updatedAtMs,
                deleted: Boolean(rec.deleted),
                payloadSig: buildEntityPayloadSig(rec),
              });
            }
          }
        };

        const pushEntities = async (entities: CloudSyncEntityRecord[]): Promise<number> => {
          const priorAckMap = this.state.lastPushCheckpoint?.acknowledgedEntityTimestamps ?? {};
          const ackedTimestamps: Record<string, number> = { ...priorAckMap };
          const pendingToPush = entities.filter((ent) => {
            const key = `${ent.entityType}::${ent.entityKey}`;
            const checkpointTs = priorAckMap[key];
            if (checkpointTs !== undefined && ent.updatedAtMs <= checkpointTs) {
              return false;
            }
            const ledgerEntry = this.syncedEntityLedger.get(key);
            if (ledgerEntry) {
              const sig = buildEntityPayloadSig(ent);
              if (
                ledgerEntry.ts >= ent.updatedAtMs &&
                ledgerEntry.deleted === Boolean(ent.deleted) &&
                ledgerEntry.payloadSig === sig
              ) {
                return false;
              }
            }
            return true;
          });
          if (pendingToPush.length === 0) {
            return 0;
          }

          const totalChunks = Math.ceil(pendingToPush.length / 400);
          let committedCount = 0;
          let committedChunks = 0;
          const acknowledgedEntityKeys: string[] = [];

          for (let i = 0, chunkIdx = 0; i < pendingToPush.length; i += 400, chunkIdx += 1) {
            const chunk = pendingToPush.slice(i, i + 400);
            try {
              let pushRes = await this.fetchWithTimeout(`${this.state.serverUrl}/api/sync/push`, {
                method: 'POST',
                headers: buildHeaders(currentToken),
                body: JSON.stringify({ deviceId: this.state.deviceId, entities: chunk }),
              });
              let pushRefreshAttempted = false;
              if (pushRes.status === 401 && this.state.refreshToken) {
                pushRefreshAttempted = true;
                const rotated = await this.refreshSession();
                if (rotated) {
                  currentToken = rotated;
                  pushRes = await this.fetchWithTimeout(`${this.state.serverUrl}/api/sync/push`, {
                    method: 'POST',
                    headers: buildHeaders(currentToken),
                    body: JSON.stringify({ deviceId: this.state.deviceId, entities: chunk }),
                  });
                } else if (this.state.refreshToken) {
                  // Transient refresh error (network/5xx/429) — do not destroy valid refreshToken
                  throw new Error('Temporary session refresh failure. Please retry in a moment.');
                }
              }
              const { data: pushJson, rawText } = await parseJsonResponseSafe<{
                ok?: boolean;
                accepted?: number;
                deferred?: boolean;
                code?: string;
                retryAfterSec?: number;
                error?: string;
              }>(pushRes);
              if (pushRes.status === 429) {
                const retryMs = parseRetryAfterMs(pushRes, pushJson);
                this.rateLimitedUntilMs = Date.now() + retryMs;
                const errMsg =
                  pushJson?.error ||
                  `Push rate-limited (HTTP 429). Retry in ${Math.max(1, Math.ceil(retryMs / 1_000))}s.`;
                throw new CloudSyncRateLimitError(errMsg, retryMs);
              }
              if (pushRes.status === 401 || isRevokedSession403(pushRes.status, pushJson)) {
                if (!pushRefreshAttempted || !this.state.refreshToken) {
                  this.logout({ preserveTombstones: true, skipRemoteRevoke: true });
                }
                throw new Error('Cloud session expired. Please sign in again.');
              }
              if (!pushRes.ok || !pushJson?.ok) {
                throw new Error(buildHttpErrorMessage('Push failed', pushRes.status, pushJson, rawText));
              }

              // HTTP 202 deferred (D1 daily write limit): DO NOT acknowledge entities in ledger
              // so edits remain dirty and retry cleanly on the next sync!
              if (pushRes.status === 202 || pushJson.deferred) {
                continue;
              }

              for (const ent of chunk) {
                const k = `${ent.entityType}::${ent.entityKey}`;
                acknowledgedEntityKeys.push(k);
                ackedTimestamps[k] = Math.max(ackedTimestamps[k] ?? 0, ent.updatedAtMs);
                this.syncedEntityLedger.set(k, {
                  ts: ent.updatedAtMs,
                  deleted: Boolean(ent.deleted),
                  payloadSig: buildEntityPayloadSig(ent),
                });
              }
              committedCount += pushJson.accepted ?? chunk.length;
              committedChunks += 1;

              // Persist incremental chunk progress so crashes/subsequent failures never lose committed chunks
              if (committedChunks < totalChunks) {
                this.state.lastPushCheckpoint = {
                  committedCount,
                  totalCount: pendingToPush.length,
                  committedChunks,
                  totalChunks,
                  failedChunkIndex: -1,
                  acknowledgedEntityKeys: [...acknowledgedEntityKeys],
                  acknowledgedEntityTimestamps: { ...ackedTimestamps },
                  checkpointedAtMs: Date.now(),
                };
                this.emit(true);
              }
            } catch (chunkErr) {
              // Preserve checkpoint if any earlier chunk landed before failing (and session wasn't logged out)
              if (committedChunks > 0 && (this.state.token || this.state.refreshToken)) {
                const checkpoint: CloudSyncPushChunkCheckpoint = {
                  committedCount,
                  totalCount: pendingToPush.length,
                  committedChunks,
                  totalChunks,
                  failedChunkIndex: chunkIdx,
                  acknowledgedEntityKeys: [...acknowledgedEntityKeys],
                  acknowledgedEntityTimestamps: { ...ackedTimestamps },
                  checkpointedAtMs: Date.now(),
                };
                this.state.lastPushCheckpoint = checkpoint;
                this.emit(true);
                const baseMsg = chunkErr instanceof Error ? chunkErr.message : String(chunkErr);
                throw new CloudSyncPartialPushError(
                  `Push failed at chunk ${chunkIdx + 1}/${totalChunks} (${committedChunks} chunk(s) / ${committedCount} entities committed): ${baseMsg}`,
                  checkpoint,
                  chunkErr,
                );
              }
              throw chunkErr;
            }
          }
          return committedCount;
        };

        const isInitialSessionSync = this.state.lastSyncedAtMs === null;
        let pushedCount = 0;
        let remoteEntities: CloudSyncEntityRecord[] = [];
        let serverTimeMs = Date.now();

        if (isInitialSessionSync) {
          // Pull FIRST on a fresh device/browser login so empty local defaults NEVER overwrite existing cloud data!
          const pulled = await pullRemote();
          remoteEntities = pulled.remoteEntities;
          serverTimeMs = pulled.serverTimeMs;
          recordRemoteInLedger(remoteEntities);

          const remoteKeyMap = new Map<string, { ts: number; deleted: boolean }>();
          for (const rec of remoteEntities) {
            const cKey = `${rec.entityType}::${rec.entityKey}`;
            remoteKeyMap.set(cKey, { ts: rec.updatedAtMs, deleted: Boolean(rec.deleted) });
            // Seed local tombstone map BEFORE building push candidates so stale local items never
            // resurrect an entity that was already deleted on another device!
            if (rec.deleted) {
              const curTomb = this.state.tombstones[cKey] ?? 0;
              if (rec.updatedAtMs >= curTomb) {
                this.state.tombstones[cKey] = rec.updatedAtMs;
              }
            }
          }
          const latestSnapAfterPull = getSnap();
          const candidateLocal = this.applyClockOffsetToUnsyncedEntities(
            buildSyncEntitiesFromSnapshot(
              latestSnapAfterPull,
              this.state.tombstones,
              this.state.deviceId,
              this.getClockCorrectedNowMs(),
            ),
          );
          // Only push local items that are missing on remote OR strictly newer than remote
          const toPush = candidateLocal.filter((ent) => {
            const cKey = `${ent.entityType}::${ent.entityKey}`;
            const remoteMeta = remoteKeyMap.get(cKey);
            if (!remoteMeta) return true;
            // Never let a non-deleted local item overwrite a remote deletion unless strictly newer
            if (remoteMeta.deleted && !ent.deleted) {
              return ent.updatedAtMs > remoteMeta.ts;
            }
            return ent.updatedAtMs > remoteMeta.ts;
          });
          if (toPush.length > 0 && (!opts?.skipPushIfClean || this.hasPendingTombstones())) {
            pushedCount = await pushEntities(toPush);
          }
        } else {
          // 1. Push local entities & tombstones if dirty or if any explicit tombstone hasn't been acknowledged yet
          if (!opts?.skipPushIfClean || this.hasPendingTombstones()) {
            const localEntities = this.applyClockOffsetToUnsyncedEntities(
              buildSyncEntitiesFromSnapshot(
                getSnap(),
                this.state.tombstones,
                this.state.deviceId,
                this.getClockCorrectedNowMs(),
              ),
            );
            pushedCount = await pushEntities(localEntities);
          }

          // 2. Pull remote state and merge against *live* snapshot so in-flight local edits are never overwritten
          const pulled = await pullRemote();
          remoteEntities = pulled.remoteEntities;
          serverTimeMs = pulled.serverTimeMs;
          recordRemoteInLedger(remoteEntities);
        }

        const merged = mergeRemoteEntitiesIntoSnapshot(
          getSnap(),
          remoteEntities,
          this.state.tombstones,
        );

        // Prune tombstones older than 30 days (in server-corrected time)
        const cutoff = this.getClockCorrectedNowMs() - 30 * 86_400_000;
        for (const [k, ts] of Object.entries(this.state.tombstones)) {
          if (ts < cutoff) delete this.state.tombstones[k];
        }

        const syncedAtMs = serverTimeMs;
        this.deltaSyncStreak = pullSinceMs > 0 ? this.deltaSyncStreak + 1 : 0;
        this.state.lastSyncedAtMs = syncedAtMs;
        this.state.lastPushCheckpoint = null;
        this.state.lastSyncError = null;
        this.state.syncing = false;
        this.emit(true);

        return {
          pushedCount,
          pulledCount: remoteEntities.length,
          syncedAtMs,
          merged,
        };
      } catch (err) {
        this.state.lastSyncError = err instanceof Error ? err.message : 'Cloud sync failed';
        this.state.syncing = false;
        this.emit(false);
        throw err;
      } finally {
        if (this.inFlightSyncPromise === taskRef) {
          this.inFlightSyncPromise = null;
          this.inFlightSyncIsReadOnly = false;
        }
      }
    })();

    taskRef = task;
    this.inFlightSyncPromise = task;
    this.inFlightSyncIsReadOnly = isReadOnlySync;
    return task;
  }
}

export const sharedCloudSyncClient = new CloudSyncClient();
