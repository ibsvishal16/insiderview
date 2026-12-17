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
  ChartType,
  IndicatorConfig,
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

export interface CloudSyncLocalSnapshot {
  drawings: ChartDrawingObject[];
  indicators: IndicatorConfig[];
  alerts: PriceAlertItem[];
  watchlists: UserWatchlistCollection[];
  preferences: CloudWorkspacePreferences;
  paperAccounts?: CloudSyncedPaperAccountsSnapshot;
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
}

const NATIVE_ACCESS_TOKEN_KEY = 'cloud_access_token';
const NATIVE_REFRESH_TOKEN_KEY = 'cloud_refresh_token';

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

/**
 * Canonicalizes provider/product instrument IDs across Desktop, Web and Mobile
 * (e.g. `BINANCE_SPOT:BTCUSDT` <-> `BINANCE:SPOT:BTCUSDT`, `COINDCX_SPOT:ETHUSDT` <-> `COINDCX:SPOT:ETHUSDT`)
 * so drawings, alerts, and watchlists stay 100% synced across all three platforms.
 */
export function normalizeInstrumentIdForSync(rawId: string): string {
  const s = String(rawId || '').trim().toUpperCase();
  if (!s) return s;
  if (s.startsWith('BINANCE_SPOT:')) return `BINANCE:SPOT:${s.slice('BINANCE_SPOT:'.length)}`;
  if (s.startsWith('BINANCE_FUTURES:')) return `BINANCE:FUTURES:${s.slice('BINANCE_FUTURES:'.length)}`;
  if (s.startsWith('COINDCX_SPOT:')) return `COINDCX:SPOT:${s.slice('COINDCX_SPOT:'.length)}`;
  if (s.startsWith('COINDCX_FUTURES:')) return `COINDCX:FUTURES:${s.slice('COINDCX_FUTURES:'.length)}`;
  if (s.startsWith('SWISSQUOTE:FOREX:')) return `EXNESS:FOREX:${s.slice('SWISSQUOTE:FOREX:'.length)}`;
  return s;
}

export function isSameInstrumentId(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return normalizeInstrumentIdForSync(a) === normalizeInstrumentIdForSync(b);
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

  for (const d of snapshot.drawings) {
    if (!d?.id) continue;
    entities.push({
      entityType: 'drawing',
      entityKey: d.id,
      payload: d as unknown as Record<string, unknown>,
      deleted: false,
      updatedAtMs: getItemUpdatedMs(d, nowMs),
      deviceId,
    });
  }

  for (const ind of snapshot.indicators) {
    if (!ind?.id) continue;
    entities.push({
      entityType: 'indicator',
      entityKey: ind.id,
      payload: ind as unknown as Record<string, unknown>,
      deleted: false,
      updatedAtMs: getItemUpdatedMs(ind, nowMs),
      deviceId,
    });
  }

  for (const al of snapshot.alerts) {
    if (!al?.id) continue;
    // Never upload sensitive credentials if attached to payload
    const sanitized = { ...(al as unknown as Record<string, unknown>) };
    delete sanitized.telegramBotToken;
    delete sanitized.apiSecret;
    entities.push({
      entityType: 'alert',
      entityKey: al.id,
      payload: sanitized,
      deleted: false,
      updatedAtMs: getItemUpdatedMs(al, nowMs),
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
    entities.push({
      entityType: 'watchlist',
      entityKey: wl.id,
      payload: wl as unknown as Record<string, unknown>,
      deleted: false,
      updatedAtMs: explicitTs ?? nowMs,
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

  // Include tombstones for recently deleted items
  for (const [compoundKey, deletedAtMs] of Object.entries(tombstones)) {
    const sep = compoundKey.indexOf('::');
    if (sep <= 0) continue;
    const entityType = compoundKey.slice(0, sep) as SyncEntityType;
    const entityKey = compoundKey.slice(sep + 2);
    if (!entityKey || !Number.isFinite(deletedAtMs)) continue;
    entities.push({
      entityType,
      entityKey,
      payload: {},
      deleted: true,
      updatedAtMs: deletedAtMs,
      deviceId,
    });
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
    }
  }

  return {
    drawings: Array.from(drawingMap.values()).map((v) => v.item),
    indicators: Array.from(indicatorMap.values()).map((v) => v.item),
    alerts: Array.from(alertMap.values()).map((v) => v.item),
    watchlists: Array.from(watchlistMap.values()).map((v) => v.item),
    preferences,
    ...(paperAccounts ? { paperAccounts } : {}),
  };
}

export class CloudSyncClient {
  private state: CloudSyncState;
  private persistMode: 'local' | 'session' = 'local';
  private nativeVaultHydrated: boolean;
  private readonly fetchFn: (input: string, init?: RequestInit) => Promise<Response>;
  private readonly listeners = new Set<(state: CloudSyncState) => void>();

  constructor(options?: {
    initialState?: Partial<CloudSyncState>;
    fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
  }) {
    const loaded = loadCloudSyncState();
    this.state = { ...loaded, ...(options?.initialState ?? {}) };
    this.nativeVaultHydrated = !getNativeKeystoreBridge();
    try {
      const sessionStore = getStorageBackend('session');
      if (sessionStore?.getItem(STORAGE_KEY)) {
        this.persistMode = 'session';
      }
    } catch {
      this.persistMode = 'local';
    }
    this.fetchFn = options?.fetchFn ?? ((input, init) => fetch(input, init));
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
    this.state.serverUrl = normalizeCloudServerUrl(url);
    this.state.lastSyncError = null;
    this.emit(true);
  }

  public setAutoSyncEnabled(enabled: boolean): void {
    this.state.autoSyncEnabled = Boolean(enabled);
    this.emit(true);
  }

  public recordLocalDeletion(entityType: SyncEntityType, entityKey: string, deletedAtMs = Date.now()): void {
    if (!entityKey) return;
    this.state.tombstones[`${entityType}::${entityKey}`] = deletedAtMs;
    this.emit(true);
  }

  public recordLocalDeletions(
    entries: Array<{ entityType: SyncEntityType; entityKey: string; deletedAtMs?: number }>,
  ): void {
    let changed = false;
    const now = Date.now();
    for (const ent of entries) {
      if (!ent?.entityKey) continue;
      this.state.tombstones[`${ent.entityType}::${ent.entityKey}`] = ent.deletedAtMs ?? now;
      changed = true;
    }
    if (changed) {
      this.emit(true);
    }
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
    const prevEmail = this.state.user?.email?.trim().toLowerCase() || '';
    const nextEmail = user.email.trim().toLowerCase();
    const accountChanged = Boolean(prevEmail && prevEmail !== nextEmail);
    if (accountChanged) {
      this.state.tombstones = {};
      this.state.lastSyncedAtMs = null;
      this.state.refreshToken = null;
    }
    this.state.token = token;
    if (refreshToken !== undefined) {
      this.state.refreshToken = refreshToken || null;
    } else {
      // Never retain an unrelated previous refresh token when adoptSession omits refreshToken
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
    const res = await this.fetchFn(`${this.state.serverUrl}/api/auth/register`, {
      method: 'POST',
      headers: this.buildAuthHeaders(),
      body: JSON.stringify({ email, password, displayName }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      token?: string;
      refreshToken?: string | null;
      user?: CloudSyncUser;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.token || !data.user) {
      throw new Error(data.error || `Registration failed (HTTP ${res.status})`);
    }
    this.applyAuthenticatedCloudUser(data.token, data.user, data.refreshToken ?? null);
    return this.state.user!;
  }

  public async login(email: string, password: string): Promise<CloudSyncUser> {
    const res = await this.fetchFn(`${this.state.serverUrl}/api/auth/login`, {
      method: 'POST',
      headers: this.buildAuthHeaders(),
      body: JSON.stringify({ email, password }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      token?: string;
      refreshToken?: string | null;
      user?: CloudSyncUser;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.token || !data.user) {
      throw new Error(data.error || `Login failed (HTTP ${res.status})`);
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
    const res = await this.fetchFn(`${this.state.serverUrl}/api/auth/providers`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    const data = (await res.json()) as {
      ok?: boolean;
      google?: { enabled: boolean; clientId: string | null; callbackUrl: string };
      emailOtp?: {
        enabled: boolean;
        provider: 'resend' | 'dev_preview' | 'unconfigured';
        codeLength: number;
        ttlMinutes: number;
      };
      error?: string;
    };
    if (!res.ok || !data.ok || !data.google || !data.emailOtp) {
      throw new Error(data.error || `Auth provider discovery failed (HTTP ${res.status})`);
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
    const res = await this.fetchFn(`${this.state.serverUrl}/api/auth/otp/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, purpose }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      email?: string;
      expiresInSec?: number;
      cooldownSec?: number;
      delivery?: 'resend' | 'dev_preview';
      devPreviewCode?: string;
      code?: string;
      retryAfterSec?: number;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      const err = new Error(data.error || `Failed to send verification code (HTTP ${res.status})`) as Error & {
        code?: string;
        retryAfterSec?: number;
      };
      err.code = data.code;
      err.retryAfterSec = data.retryAfterSec;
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
    const res = await this.fetchFn(`${this.state.serverUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: this.buildAuthHeaders(),
      body: JSON.stringify({ email, code, displayName }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      token?: string;
      refreshToken?: string | null;
      user?: CloudSyncUser;
      isNewUser?: boolean;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.token || !data.user) {
      throw new Error(data.error || `Verification failed (HTTP ${res.status})`);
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
    const res = await this.fetchFn(`${this.state.serverUrl}/api/auth/password/reset`, {
      method: 'POST',
      headers: this.buildAuthHeaders(),
      body: JSON.stringify({ email, code, newPassword }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      token?: string;
      refreshToken?: string | null;
      user?: CloudSyncUser;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.token || !data.user) {
      throw new Error(data.error || `Password reset failed (HTTP ${res.status})`);
    }
    this.adoptSession(data.token, data.user, data.refreshToken ?? null);
    return { token: data.token, user: data.user };
  }

  public async initGoogleOAuth(
    clientType: 'desktop' | 'web' | 'mobile',
    returnOrigin?: string,
  ): Promise<{ state: string; authUrl: string; expiresAtMs: number }> {
    const res = await this.fetchFn(`${this.state.serverUrl}/api/auth/google/init`, {
      method: 'POST',
      headers: this.buildAuthHeaders(),
      body: JSON.stringify({ clientType, returnOrigin }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      state?: string;
      authUrl?: string;
      expiresAtMs?: number;
      code?: string;
      callbackUrl?: string;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.state || !data.authUrl) {
      const err = new Error(data.error || `Google Sign-In init failed (HTTP ${res.status})`) as Error & {
        code?: string;
        callbackUrl?: string;
      };
      err.code = data.code;
      err.callbackUrl = data.callbackUrl;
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
    const res = await this.fetchFn(
      `${this.state.serverUrl}/api/auth/google/poll?state=${encodeURIComponent(state)}`,
      { method: 'GET', headers: this.buildAuthHeaders({ json: false, accept: true }) },
    );
    const data = (await res.json()) as {
      ok?: boolean;
      status?: string;
      token?: string;
      refreshToken?: string | null;
      user?: CloudSyncUser;
      error?: string;
    };
    if (data.status === 'pending') {
      return { status: 'pending' };
    }
    if (data.status === 'completed' && data.token && data.user) {
      this.adoptSession(data.token, data.user, data.refreshToken ?? null);
      return { status: 'completed', token: data.token, user: data.user };
    }
    return {
      status: data.status === 'expired' ? 'expired' : 'error',
      error: data.error || 'Google Sign-In did not complete.',
    };
  }

  private inFlightSyncPromise: Promise<CloudSyncResult> | null = null;
  private inFlightRefreshPromise: Promise<string | null> | null = null;

  /**
   * Rotates the stored 30-day refresh token for a fresh 1-hour short-lived Access JWT.
   * Single-flight deduplicated so concurrent 401s never trigger false reuse-detection!
   */
  public async refreshSession(): Promise<string | null> {
    const refreshToken = this.state.refreshToken;
    if (!refreshToken) return null;
    if (this.inFlightRefreshPromise) return this.inFlightRefreshPromise;

    const task = (async (): Promise<string | null> => {
      try {
        const res = await this.fetchFn(`${this.state.serverUrl}/api/auth/refresh`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Device-Id': this.state.deviceId,
          },
          body: JSON.stringify({ refreshToken }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          token?: string;
          refreshToken?: string | null;
          user?: CloudSyncUser;
        };
        if (!res.ok || !data.ok || !data.token) {
          if (res.status === 401) {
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
        this.inFlightRefreshPromise = null;
      }
    })();

    this.inFlightRefreshPromise = task;
    return task;
  }

  /**
   * Ensures the current Access JWT has at least 5 minutes left before expiry,
   * proactively rotating via the refresh token when nearing expiry.
   * Returns `null` if the token is already expired and rotation failed (never returns a dead JWT).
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
    if (expMs !== null && expMs - now < 5 * 60 * 1000 && this.state.refreshToken) {
      const rotated = await this.refreshSession();
      if (rotated) return rotated;
    }
    if (expMs !== null && expMs <= now + 5_000) {
      return null;
    }
    return this.state.token;
  }

  public logout(options?: { preserveTombstones?: boolean; skipRemoteRevoke?: boolean }): void {
    const prevToken = this.state.token;
    const prevRefresh = this.state.refreshToken ?? null;
    const serverUrl = this.state.serverUrl;
    const deviceId = this.state.deviceId;

    this.state.token = null;
    this.state.refreshToken = null;
    this.state.user = null;
    this.state.lastSyncedAtMs = null;
    this.state.lastSyncError = null;
    this.state.syncing = false;
    if (!options?.preserveTombstones) {
      this.state.tombstones = {};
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
      await this.fetchFn(`${params.serverUrl}/api/auth/logout`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ refreshToken: params.refreshToken }),
      });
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
    if (this.inFlightSyncPromise) {
      return this.inFlightSyncPromise;
    }
    const getSnap =
      typeof localSnapshotOrGetter === 'function'
        ? localSnapshotOrGetter
        : () => localSnapshotOrGetter;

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

        const pullSinceMs =
          opts?.deltaOnly && this.state.lastSyncedAtMs && this.state.lastSyncedAtMs > 5_000
            ? Math.max(0, this.state.lastSyncedAtMs - 5_000)
            : 0;

        const pullRemote = async (): Promise<{ remoteEntities: CloudSyncEntityRecord[]; serverTimeMs: number }> => {
          let pullRes = await this.fetchFn(`${this.state.serverUrl}/api/sync/pull?sinceMs=${pullSinceMs}`, {
            method: 'GET',
            headers: buildHeaders(currentToken),
          });
          if (pullRes.status === 401 && this.state.refreshToken) {
            const rotated = await this.refreshSession();
            if (rotated) {
              currentToken = rotated;
              pullRes = await this.fetchFn(`${this.state.serverUrl}/api/sync/pull?sinceMs=${pullSinceMs}`, {
                method: 'GET',
                headers: buildHeaders(currentToken),
              });
            }
          }
          const pullJson = (await pullRes.json()) as {
            ok?: boolean;
            serverTimeMs?: number;
            entities?: CloudSyncEntityRecord[];
            error?: string;
          };
          if (pullRes.status === 401) {
            this.logout({ preserveTombstones: true, skipRemoteRevoke: true });
            throw new Error('Cloud session expired. Please sign in again.');
          }
          if (!pullRes.ok || !pullJson.ok) {
            throw new Error(pullJson.error || `Pull failed (HTTP ${pullRes.status})`);
          }
          return {
            remoteEntities: Array.isArray(pullJson.entities) ? pullJson.entities : [],
            serverTimeMs: pullJson.serverTimeMs ?? Date.now(),
          };
        };

        const pushEntities = async (entities: CloudSyncEntityRecord[]): Promise<number> => {
          let count = 0;
          for (let i = 0; i < entities.length; i += 400) {
            const chunk = entities.slice(i, i + 400);
            let pushRes = await this.fetchFn(`${this.state.serverUrl}/api/sync/push`, {
              method: 'POST',
              headers: buildHeaders(currentToken),
              body: JSON.stringify({ deviceId: this.state.deviceId, entities: chunk }),
            });
            if (pushRes.status === 401 && this.state.refreshToken) {
              const rotated = await this.refreshSession();
              if (rotated) {
                currentToken = rotated;
                pushRes = await this.fetchFn(`${this.state.serverUrl}/api/sync/push`, {
                  method: 'POST',
                  headers: buildHeaders(currentToken),
                  body: JSON.stringify({ deviceId: this.state.deviceId, entities: chunk }),
                });
              }
            }
            const pushJson = (await pushRes.json()) as { ok?: boolean; accepted?: number; error?: string };
            if (pushRes.status === 401) {
              this.logout({ preserveTombstones: true, skipRemoteRevoke: true });
              throw new Error('Cloud session expired. Please sign in again.');
            }
            if (!pushRes.ok || !pushJson.ok) {
              throw new Error(pushJson.error || `Push failed (HTTP ${pushRes.status})`);
            }
            count += pushJson.accepted ?? chunk.length;
          }
          return count;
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

          const remoteKeyMap = new Map<string, number>();
          for (const rec of remoteEntities) {
            remoteKeyMap.set(`${rec.entityType}::${rec.entityKey}`, rec.updatedAtMs);
          }
          const latestSnapAfterPull = getSnap();
          const candidateLocal = buildSyncEntitiesFromSnapshot(
            latestSnapAfterPull,
            this.state.tombstones,
            this.state.deviceId,
          );
          // Only push local items that are missing on remote OR strictly newer than remote
          const toPush = candidateLocal.filter((ent) => {
            const remoteTs = remoteKeyMap.get(`${ent.entityType}::${ent.entityKey}`);
            if (remoteTs === undefined) return true;
            return ent.updatedAtMs > remoteTs;
          });
          if (toPush.length > 0 && !opts?.skipPushIfClean) {
            pushedCount = await pushEntities(toPush);
          }
        } else {
          // 1. Push local entities & tombstones if dirty (LWW server guard protects newer remote edits)
          if (!opts?.skipPushIfClean) {
            const localEntities = buildSyncEntitiesFromSnapshot(
              getSnap(),
              this.state.tombstones,
              this.state.deviceId,
            );
            pushedCount = await pushEntities(localEntities);
          }

          // 2. Pull remote state and merge against *live* snapshot so in-flight local edits are never overwritten
          const pulled = await pullRemote();
          remoteEntities = pulled.remoteEntities;
          serverTimeMs = pulled.serverTimeMs;
        }

        const merged = mergeRemoteEntitiesIntoSnapshot(
          getSnap(),
          remoteEntities,
          this.state.tombstones,
        );

        // Prune tombstones older than 30 days
        const cutoff = Date.now() - 30 * 86_400_000;
        for (const [k, ts] of Object.entries(this.state.tombstones)) {
          if (ts < cutoff) delete this.state.tombstones[k];
        }

        const syncedAtMs = serverTimeMs;
        this.state.lastSyncedAtMs = syncedAtMs;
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
        this.inFlightSyncPromise = null;
      }
    })();

    this.inFlightSyncPromise = task;
    return task;
  }
}

export const sharedCloudSyncClient = new CloudSyncClient();
