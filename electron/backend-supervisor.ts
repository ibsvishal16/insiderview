import { spawn, ChildProcess, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { app, safeStorage, shell } from 'electron';
import { runBrowserOAuthFlow } from './brokers/oauth-loopback';
import { logDesktopEvent } from './logger';
import {
  LargeOrderEvent,
  LargeOrderQueryFilter,
  StorageEngine,
  StoredCandle,
  StoredDepthSnapshot,
  TimeSalesTick,
} from './storage';
import {
  BinanceRestAdapter,
  CoinDcxRestAdapter,
  ExnessRestAdapter,
  FyersRestAdapter,
  LiveEventBatcher,
  LiveQuotesService,
  MarketFeedManager,
  NseScannerService,
  OptionChainService,
  computeNextFyersTokenExpiryIso,
  normalizeFyersAppId,
} from './feeds';
import { OrderflowEngine } from './orderflow';
import {
  ForexBootstrapSyncService,
  type ForexBootstrapSyncStatus,
} from './feeds/forex-bootstrap-sync';
import {
  archiveCloudHotBufferToLocalDb,
  type CloudArchiveRunSummary,
  type CloudArchiveSeriesTarget,
} from './feeds/cloudflare-hot-buffer-sync';

export type BackendConnectionState = 'STARTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR';

export interface V2EndpointsInfo {
  enabled: boolean;
  apiBaseUrl: string | null;
}

function parseBoolEnvFlag(raw: string | undefined): boolean | null {
  if (raw === undefined) return null;
  const clean = raw.trim().replace(/^["']|["']$/g, '').toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(clean)) return true;
  if (['0', 'false', 'no', 'off'].includes(clean)) return false;
  return null;
}

export function readRootDotEnvMap(projectRoot: string): Record<string, string> {
  const envPath = path.join(projectRoot, '.env');
  const parsed: Record<string, string> = {};
  try {
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
        parsed[key] = val;
      }
    }
  } catch {
    // Ignore unreadable .env file safely
  }
  return parsed;
}

/**
 * Resolve writable SQLite path for platform_v2:
 * - In packaged builds (installed under read-only Program Files), always use Electron userData/AppData.
 * - In local workspace mode, allow explicit override or default to workspace platform_v2/data/platform_v2.db.
 */
export function resolveV2DatabasePath(
  projectRoot: string,
  isPackaged = app.isPackaged,
  userDataDir?: string,
): string {
  const explicit = process.env.PLATFORM_V2_DB_PATH?.trim();
  if (explicit) return explicit;
  if (isPackaged) {
    const baseDir = userDataDir || app.getPath('userData');
    return path.join(baseDir, 'platform_v2', 'platform_v2.db');
  }
  return path.join(projectRoot, 'platform_v2', 'data', 'platform_v2.db');
}

/**
 * Resolve USE_PLATFORM_V2 explicitly from process.env or root `.env` file,
 * defaulting to `true` when unset so Electron Main & Vite stay synchronized.
 */
export function resolveUsePlatformV2FromEnv(projectRoot: string): boolean {
  const fromProc =
    parseBoolEnvFlag(process.env.USE_PLATFORM_V2) ??
    parseBoolEnvFlag(process.env.VITE_USE_PLATFORM_V2);
  if (fromProc !== null) {
    return fromProc;
  }

  const parsed = readRootDotEnvMap(projectRoot);
  const fromFile =
    parseBoolEnvFlag(parsed.USE_PLATFORM_V2) ??
    parseBoolEnvFlag(parsed.VITE_USE_PLATFORM_V2);
  if (fromFile !== null) {
    return fromFile;
  }

  return true;
}

export interface BackendHealthStatus {
  state: BackendConnectionState;
  port: number | null;
  uptimeSeconds: number | null;
  database: {
    connected: boolean;
    path: string;
    journalMode: string;
    foreignKeys: boolean;
    schemaVersion: string;
    instrumentCount: number;
    totalSizeBytes?: number;
    sqliteSizeBytes?: number;
    duckdbSizeBytes?: number;
    parquetSizeBytes?: number;
    parquetFilesCount?: number;
  } | null;
  lastCheckedAt: string;
  errorMessage: string | null;
}

/**
 * Supervises the local Python 3.12 FastAPI sidecar process.
 *
 * Security Boundary:
 * - Allocates an ephemeral loopback port on 127.0.0.1.
 * - Generates a 256-bit cryptographically secure session token.
 * - Never exposes the session token outside this supervisor class.
 * - Executes authenticated loopback requests on behalf of validated IPC handlers.
 */
export class BackendSupervisor {
  private child: ChildProcess | null = null;
  private port: number | null = null;
  private readonly sessionToken: string;
  private state: BackendConnectionState = 'STARTING';
  private activeUserSessionToken: string | null = null;
  private activeLocalUserId: string | null = null;
  private lastHealth: BackendHealthStatus['database'] = null;
  private lastUptime: number | null = null;
  private cachedExnessCreds: { apiKey: string; apiSecret: string; accountId?: string | null } | null | undefined = undefined;
  private cachedFyersCreds: { secretKey: string; pin: string; totpKey: string; accessToken: string } | null | undefined = undefined;
  private lastError: string | null = null;
  private isShuttingDown = false;
  private startPromise: Promise<BackendHealthStatus> | null = null;
  private stopPromise: Promise<void> | null = null;
  private lastStderrTail = '';
  private consecutiveHealthFailures = 0;
  private healthMonitorTimer: NodeJS.Timeout | null = null;
  private unexpectedRestartTimer: NodeJS.Timeout | null = null;
  private unexpectedRestartAttempts = 0;
  private readonly rendererLeaseOwners: Set<string> = new Set();
  private readonly projectRoot: string;
  private readonly usePlatformV2: boolean;
  private storage: StorageEngine | null = null;
  private liveBatcher: LiveEventBatcher | null = null;
  private feedManager: MarketFeedManager | null = null;
  private forexBootstrapSync: ForexBootstrapSyncService | null = null;
  private forexSyncStartedAfterAuth = false;
  private forexSyncDeferTimer: NodeJS.Timeout | null = null;

  private scheduleDeferredBackgroundSync(): void {
    if (this.forexSyncStartedAfterAuth || this.isShuttingDown) return;
    if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
    this.forexSyncStartedAfterAuth = true;
    if (this.forexSyncDeferTimer) clearTimeout(this.forexSyncDeferTimer);
    this.forexSyncDeferTimer = setTimeout(() => {
      this.forexSyncDeferTimer = null;
      if (this.isShuttingDown || !this.activeLocalUserId) return;
      this.forexBootstrapSync?.start();
    }, 5_000);
    this.forexSyncDeferTimer.unref?.();
  }
  private orderflowEngine: OrderflowEngine | null = null;
  private optionChainService: OptionChainService | null = null;
  private liveQuotesService: LiveQuotesService | null = null;
  private nseScannerService: NseScannerService | null = null;
  private startedAtMs: number | null = null;
  private exnessSyncState: 'IDLE' | 'PENDING' | 'SUCCESS' | 'FAILED' = 'IDLE';
  private exnessSyncPromise: Promise<void> | null = null;
  private exnessSyncRetryCount = 0;
  private readonly maxExnessSyncRetries = 3;
  private fyersSyncState: 'IDLE' | 'PENDING' | 'SUCCESS' | 'FAILED' = 'IDLE';
  private pendingFyersOAuthState: string | null = null;
  private fyersSyncPromise: Promise<void> | null = null;
  private fyersSyncRetryCount = 0;
  private readonly maxFyersSyncRetries = 3;
  private teamSeedPromise: Promise<void> | null = null;
  private teamSeedChecked = false;
  private readonly onStateChange?: (status: BackendHealthStatus) => void;
  private readonly onStreamEvent?: (event: {
    type: string;
    seq: number;
    timestampMs: number;
    payload: Record<string, unknown>;
  }) => void;
  private readonly onStreamBatch?: (
    events: Array<{
      type: string;
      seq: number;
      timestampMs: number;
      payload: Record<string, unknown>;
    }>,
  ) => void;

  constructor(
    projectRoot: string,
    onStateChange?: (status: BackendHealthStatus) => void,
    onStreamEvent?: (event: {
      type: string;
      seq: number;
      timestampMs: number;
      payload: Record<string, unknown>;
    }) => void,
    onStreamBatch?: (
      events: Array<{
        type: string;
        seq: number;
        timestampMs: number;
        payload: Record<string, unknown>;
      }>,
    ) => void,
  ) {
    this.projectRoot = projectRoot;
    this.usePlatformV2 = resolveUsePlatformV2FromEnv(projectRoot);
    this.sessionToken = crypto.randomBytes(32).toString('hex');
    this.onStateChange = onStateChange;
    this.onStreamEvent = onStreamEvent;
    this.onStreamBatch = onStreamBatch;
  }

  public isPlatformV2Enabled(): boolean {
    return this.usePlatformV2;
  }

  public getV2Endpoints(): V2EndpointsInfo {
    const canServe = this.usePlatformV2 && this.port !== null && !this.isShuttingDown;
    return {
      enabled: this.usePlatformV2,
      apiBaseUrl: canServe ? `http://127.0.0.1:${this.port}` : null,
    };
  }

  public getStatus(): BackendHealthStatus {
    if (!this.port && this.startedAtMs !== null && this.state === 'CONNECTED') {
      this.lastUptime = Math.max(0, Math.floor((Date.now() - this.startedAtMs) / 1000));
    }
    let dbStatus = this.lastHealth;
    if (dbStatus && this.storage?.isStarted()) {
      const sizes = this.storage.getDatabaseSizeSummary(5_000);
      dbStatus = {
        ...dbStatus,
        totalSizeBytes: sizes.totalBytes,
        sqliteSizeBytes: sizes.sqliteBytes,
        duckdbSizeBytes: sizes.duckdbBytes,
        parquetSizeBytes: sizes.parquetBytes,
        parquetFilesCount: sizes.parquetFilesCount,
      };
      this.lastHealth = dbStatus;
    }
    return {
      state: this.state,
      port: this.port,
      uptimeSeconds: this.lastUptime,
      database: dbStatus,
      lastCheckedAt: new Date().toISOString(),
      errorMessage: this.lastError,
    };
  }

  private setState(newState: BackendConnectionState, errorMessage: string | null = null): void {
    this.state = newState;
    this.lastError = errorMessage;
    if (this.onStateChange) {
      this.onStateChange(this.getStatus());
    }
  }

  private async allocateFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const address = srv.address();
        if (address && typeof address === 'object') {
          const allocatedPort = address.port;
          srv.close(() => resolve(allocatedPort));
        } else {
          srv.close(() => reject(new Error('Failed to allocate dynamic loopback port')));
        }
      });
    });
  }

  private resolvePythonExecutable(): { executable: string; cwd: string; argsPrefix: string[] } {
    const exeName = process.platform === 'win32' ? 'insiderview-backend.exe' : 'insiderview-backend';
    const backendDir = path.join(this.projectRoot, 'backend');
    const venvPython =
      process.platform === 'win32'
        ? path.join(backendDir, '.venv', 'Scripts', 'python.exe')
        : path.join(backendDir, '.venv', 'bin', 'python');

    // In development / workspace mode, always prefer the active virtualenv python
    // so code changes and hot updates are loaded immediately without needing a rebuild.
    if (!app.isPackaged && fs.existsSync(venvPython)) {
      if (!this.port || this.usePlatformV2) {
        return {
          executable: venvPython,
          cwd: this.projectRoot,
          argsPrefix: ['-m', 'platform_v2.server'],
        };
      }
      return {
        executable: venvPython,
        cwd: backendDir,
        argsPrefix: [path.join(backendDir, 'main.py')],
      };
    }

    const v2ExeName = process.platform === 'win32' ? 'insiderview-v2-backend.exe' : 'insiderview-v2-backend';
    const packagedCandidates = this.usePlatformV2
      ? [
          process.resourcesPath ? path.join(process.resourcesPath, 'platform_v2', v2ExeName) : '',
          path.join(this.projectRoot, 'platform_v2', 'dist', 'insiderview-v2-backend', v2ExeName),
        ].filter(Boolean)
      : [
          process.resourcesPath ? path.join(process.resourcesPath, 'backend', exeName) : '',
          path.join(this.projectRoot, 'backend', 'dist', 'insiderview-backend', exeName),
        ].filter(Boolean);

    for (const candidate of packagedCandidates) {
      if (fs.existsSync(candidate)) {
        return {
          executable: candidate,
          cwd: path.dirname(candidate),
          argsPrefix: [],
        };
      }
    }

    if (fs.existsSync(venvPython)) {
      if (!this.port || this.usePlatformV2) {
        return {
          executable: venvPython,
          cwd: fs.existsSync(path.join(this.projectRoot, 'platform_v2'))
            ? this.projectRoot
            : process.resourcesPath || this.projectRoot,
          argsPrefix: ['-m', 'platform_v2.server'],
        };
      }
      return {
        executable: venvPython,
        cwd: backendDir,
        argsPrefix: [path.join(backendDir, 'main.py')],
      };
    }
    throw new Error(
      `Backend executable not found in packaged resources or venv (${venvPython}). Build the backend or run from workspace.`,
    );
  }

  private attachChildPipeDrains(proc: ChildProcess): void {
    // Drain stdout/stderr continuously so the 64 KB Windows OS pipe buffer never fills and blocks Python I/O.
    proc.stdout?.on('data', () => {
      // Drained intentionally; structured logs already persist to rotating backend.jsonl.
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) {
        const combined = this.lastStderrTail ? `${this.lastStderrTail}\n${text}` : text;
        this.lastStderrTail = combined.slice(-500);
      }
    });
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs = 10000,
  ): Promise<Response> {
    return fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  public async start(): Promise<BackendHealthStatus> {
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = this.performStart().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  public async restart(): Promise<BackendHealthStatus> {
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = (async () => {
      await this.stop();
      return this.performStart();
    })().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private resolveStorageDir(): string {
    try {
      if (app && typeof app.isPackaged === 'boolean' && app.isPackaged) {
        return path.join(app.getPath('userData'), 'storage');
      }
    } catch {
      // Fallback in Vitest / Node environments without Electron app
    }
    return path.join(this.projectRoot, 'data', 'storage');
  }

  public getStorageEngine(): StorageEngine | null {
    return this.storage;
  }

  public getFeedManager(): MarketFeedManager | null {
    return this.feedManager;
  }

  public getOrderflowEngine(): OrderflowEngine | null {
    return this.orderflowEngine;
  }

  private async performStart(): Promise<BackendHealthStatus> {
    this.isShuttingDown = false;
    this.lastStderrTail = '';
    this.consecutiveHealthFailures = 0;
    this.port = null;
    this.startedAtMs = Date.now();

    if (!this.storage) {
      this.storage = new StorageEngine({ baseDir: this.resolveStorageDir() });
    }
    await this.storage.start();
    if (this.liveBatcher) {
      this.liveBatcher.stop();
    }
    this.liveBatcher = new LiveEventBatcher({
      ...(this.onStreamBatch
        ? {
            batchSink: (events) => {
              this.onStreamBatch?.(events);
            },
            packOrderBookBinary: true,
          }
        : {
            sink: (evt) => {
              this.onStreamEvent?.(evt);
            },
          }),
      flushIntervalMs: 33,
      maxTradesPerFlush: 40,
    });
    this.feedManager = new MarketFeedManager({
      storage: this.storage,
      liveBatcher: this.liveBatcher,
      adapters: [
        new BinanceRestAdapter(),
        new CoinDcxRestAdapter(),
        new ExnessRestAdapter({
          getCredentials: () => {
            const creds = this.readExnessSecureCredentials();
            const saved = this.storage?.isStarted()
              ? (this.storage.appStore.getSetting('provider_exness_config').value as Record<string, unknown> | null)
              : null;
            const restBaseUrl =
              typeof saved?.restBaseUrl === 'string' && saved.restBaseUrl.trim()
                ? saved.restBaseUrl.trim()
                : undefined;
            if (!restBaseUrl || !creds?.apiKey || !creds?.apiSecret) {
              return null;
            }
            return {
              restBaseUrl,
              apiKey: creds.apiKey,
              apiSecret: creds.apiSecret,
              accountId: creds.accountId ?? undefined,
              symbolSuffix: typeof saved?.symbolSuffix === 'string' ? saved.symbolSuffix : '',
            };
          },
        }),
        new FyersRestAdapter({
          centralCloudWorkerUrl: 'https://insiderview-cloud-sync.insiderview-app.workers.dev',
          getCredentials: () => {
            const creds = this.readFyersSecureCredentials();
            const saved = this.storage?.isStarted()
              ? (this.storage.appStore.getSetting('provider_fyers_config').value as Record<string, unknown> | null)
              : null;
            const appId = normalizeFyersAppId(typeof saved?.appId === 'string' ? saved.appId : '');
            if (!appId) return null;
            const accessToken = creds?.accessToken?.trim() ?? '';
            const hasTotp = Boolean(saved?.fyersId && creds?.secretKey && creds?.pin && creds?.totpKey);
            if (!accessToken && !hasTotp) return null;
            return {
              appId,
              accessToken: accessToken || undefined,
              fyersId: typeof saved?.fyersId === 'string' ? saved.fyersId.trim() : undefined,
              secretKey: creds?.secretKey || undefined,
              pin: creds?.pin || undefined,
              totpKey: creds?.totpKey || undefined,
              redirectUri: typeof saved?.redirectUri === 'string' ? saved.redirectUri.trim() : undefined,
            };
          },
          getTotpCooldownUntilMs: () => {
            const saved = this.storage?.isStarted()
              ? (this.storage.appStore.getSetting('provider_fyers_config').value as Record<string, unknown> | null)
              : null;
            const until = typeof saved?.totpCooldownUntilMs === 'number' ? saved.totpCooldownUntilMs : 0;
            return Number.isFinite(until) ? until : 0;
          },
          onTotpRateLimit: (untilMs, message) => {
            if (this.storage?.isStarted()) {
              const prev =
                (this.storage.appStore.getSetting('provider_fyers_config').value as Record<string, unknown> | null) ?? {};
              this.storage.appStore.saveSetting(
                'provider_fyers_config',
                { ...prev, totpCooldownUntilMs: untilMs, lastError: message },
                'providers',
              );
            }
            logDesktopEvent('fyers_totp_rate_limited', message, 'WARN');
          },
          onTokenRefreshed: (newToken, expiresAtIso) => {
            const existing = this.readFyersSecureCredentials();
            if (safeStorage.isEncryptionAvailable()) {
              this.saveFyersSecureCredentials({
                secretKey: existing?.secretKey ?? '',
                pin: existing?.pin ?? '',
                totpKey: existing?.totpKey ?? '',
                accessToken: newToken,
              });
            }
            if (this.storage?.isStarted()) {
              const prev =
                (this.storage.appStore.getSetting('provider_fyers_config').value as Record<string, unknown> | null) ?? {};
              this.storage.appStore.saveSetting(
                'provider_fyers_config',
                { ...prev, tokenExpiresAt: expiresAtIso, totpCooldownUntilMs: null, lastError: null },
                'providers',
              );
            }
          },
        }),
      ],
    });
    this.feedManager.start();
    const exnessAdapterForSync = this.feedManager.getExnessAdapter();
    if (exnessAdapterForSync && this.storage) {
      this.forexBootstrapSync?.stop();
      this.forexBootstrapSync = new ForexBootstrapSyncService({
        storage: this.storage,
        exnessAdapter: exnessAdapterForSync,
        ohlcLookbackDays: 730,
        bidAskLookbackDays: 30,
      });
      // Defer 730-day Forex backfill until AFTER the user signs in so the login screen stays 100% responsive
      this.forexSyncStartedAfterAuth = false;
    }
    // Non-blocking startup FYERS token refresh if TOTP credentials exist and token is missing or expired
    void (async () => {
      try {
        await this.ensureTeamSeedApplied();
        const creds = this.readFyersSecureCredentials();
        const saved = this.storage?.isStarted()
          ? (this.storage.appStore.getSetting('provider_fyers_config').value as Record<string, unknown> | null)
          : null;
        const appId = normalizeFyersAppId(typeof saved?.appId === 'string' ? saved.appId : '');
        const fyersId = typeof saved?.fyersId === 'string' ? saved.fyersId.trim() : '';
        const expMs = typeof saved?.tokenExpiresAt === 'string' ? Date.parse(saved.tokenExpiresAt) : Number.NaN;
        let tokenExpired = !creds?.accessToken || (Number.isFinite(expMs) && Date.now() >= expMs - 60_000);
        const fyersAdapter = this.feedManager?.getFyersAdapter();
        if (!tokenExpired && !Number.isFinite(expMs) && appId && creds?.accessToken && fyersAdapter) {
          const check = await fyersAdapter.verifyCredentials({ appId, accessToken: creds.accessToken });
          if (!check.success) {
            tokenExpired = true;
          } else if (this.storage?.isStarted()) {
            this.storage.appStore.saveSetting(
              'provider_fyers_config',
              { ...(saved || {}), appId, tokenExpiresAt: computeNextFyersTokenExpiryIso(), lastError: null },
              'providers',
            );
          }
        }
        const savedCooldownMs =
          typeof saved?.totpCooldownUntilMs === 'number' && Number.isFinite(saved.totpCooldownUntilMs)
            ? saved.totpCooldownUntilMs
            : 0;
        if (appId && fyersId && creds?.secretKey && creds?.pin && creds?.totpKey && tokenExpired) {
          if (savedCooldownMs > Date.now()) {
            const minsLeft = Math.max(1, Math.ceil((savedCooldownMs - Date.now()) / 60_000));
            logDesktopEvent(
              'fyers_startup_totp_skipped_cooldown',
              `Skipped startup FYERS TOTP auto-refresh (${minsLeft}m cooldown remaining to prevent extending FYERS 429 block)`,
              'INFO',
            );
          } else if (fyersAdapter) {
            const res = await fyersAdapter.generateAccessTokenWithTotp({
              appId,
              secretKey: creds.secretKey,
              fyersId,
              pin: creds.pin,
              totpKey: creds.totpKey,
              redirectUri: typeof saved?.redirectUri === 'string' ? saved.redirectUri : undefined,
              source: 'auto',
            });
            if (res.success && res.accessToken && safeStorage.isEncryptionAvailable()) {
              this.saveFyersSecureCredentials({ ...creds, accessToken: res.accessToken });
              if (this.storage?.isStarted()) {
                this.storage.appStore.saveSetting(
                  'provider_fyers_config',
                  { ...(saved || {}), appId, tokenExpiresAt: computeNextFyersTokenExpiryIso(), totpCooldownUntilMs: null, lastError: null },
                  'providers',
                );
              }
              logDesktopEvent('fyers_startup_totp_refreshed', 'Auto-refreshed FYERS v3 daily token on startup', 'INFO');
            } else if (!res.success && this.storage?.isStarted()) {
              this.storage.appStore.saveSetting(
                'provider_fyers_config',
                {
                  ...(saved || {}),
                  appId,
                  ...(res.rateLimitedUntilMs ? { totpCooldownUntilMs: res.rateLimitedUntilMs } : {}),
                  lastError: res.message || 'FYERS startup auto-refresh failed',
                },
                'providers',
              );
              logDesktopEvent('fyers_startup_totp_failed', res.message || 'FYERS startup TOTP refresh failed', 'WARN');
            }
          }
        }
      } catch {
        // Non-fatal background startup refresh
      }
    })();
    this.orderflowEngine = new OrderflowEngine(this.storage, {
      fetchSubCandles: async (req) => {
        if (!this.feedManager) return [];
        const res = await this.feedManager.getCandles({
          instrumentId: req.instrumentId,
          symbol: req.symbol,
          timeframe: req.timeframe,
          limit: req.limit,
          startTimeMs: req.startTimeMs,
          endTimeMs: req.endTimeMs,
          autoBackfill: true,
        });
        return res.candles;
      },
      fetchSwissEcnTicks: async (req) => {
        const exness = this.feedManager?.getExnessAdapter();
        if (!exness) return [];
        return exness.fetchSwissEcnHistoricalTicks({
          instrumentId: req.instrumentId,
          symbol: req.symbol,
          startTimeMs: req.startTimeMs,
          endTimeMs: req.endTimeMs,
          maxHours: req.maxHours,
        });
      },
      onFootprintTickSizeResolved: (instrumentId, timeframe, tickSize) => {
        this.feedManager?.setFootprintSeriesTickSize(instrumentId, timeframe, tickSize);
      },
    });

    const sqStats = this.storage.appStore.stats();
    this.lastHealth = {
      connected: sqStats.connected,
      path: sqStats.path,
      journalMode: sqStats.journalMode,
      foreignKeys: sqStats.foreignKeys,
      schemaVersion: '1',
      instrumentCount: sqStats.instrumentCount,
      totalSizeBytes: 0,
      sqliteSizeBytes: 0,
      duckdbSizeBytes: 0,
      parquetSizeBytes: 0,
      parquetFilesCount: 0,
    };
    this.lastUptime = 0;

    this.setState('CONNECTED', null);
    logDesktopEvent(
      'storage_engine_started',
      'Started Insiderview Desktop with 3-tier local storage + HTTP REST MarketFeedManager',
      'INFO',
      { storageDir: this.storage.baseDir, instrumentCount: sqStats.instrumentCount },
    );

    // Non-blocking deferred disk size scan + exchange catalog refresh (never block startup / login screen)
    const deferTimer = setTimeout(() => {
      if (this.isShuttingDown || !this.storage?.isStarted()) return;
      try {
        const sizeSummary = this.storage.getDatabaseSizeSummary(0);
        if (this.lastHealth) {
          this.lastHealth = {
            ...this.lastHealth,
            totalSizeBytes: sizeSummary.totalBytes,
            sqliteSizeBytes: sizeSummary.sqliteBytes,
            duckdbSizeBytes: sizeSummary.duckdbBytes,
            parquetSizeBytes: sizeSummary.parquetBytes,
            parquetFilesCount: sizeSummary.parquetFilesCount,
          };
        }
      } catch {
        // Non-fatal
      }
      void this.feedManager
        ?.refreshInstruments()
        .then((res) => {
          if (this.lastHealth && res && res.count > 0) {
            this.lastHealth = { ...this.lastHealth, instrumentCount: res.count };
          }
        })
        .catch(() => {
          // Offline startup remains fully operational with seeded SQLite catalog
        });
    }, process.env.VITEST || process.env.NODE_ENV === 'test' ? 10 : 2500);
    deferTimer.unref?.();

    return this.getStatus();
  }

  private async waitForHealthy(timeoutMs: number): Promise<void> {
    const startTime = Date.now();
    while (Date.now() - startTime < timeoutMs) {
      if (!this.child || this.child.exitCode !== null) {
        throw new Error('Backend process terminated before passing health check');
      }
      try {
        await this.checkHealth(true);
        if (this.state === 'CONNECTED') {
          return;
        }
      } catch {
        // Retry until timeout
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Timed out waiting for backend health check after ${timeoutMs}ms`);
  }

  public async checkHealth(suppressAutoRecover = false): Promise<BackendHealthStatus> {
    if (this.isShuttingDown) {
      return this.getStatus();
    }
    if (!this.port && this.storage?.isStarted()) {
      const sqStats = this.storage.appStore.stats();
      const sizeSummary = this.storage.getDatabaseSizeSummary(2_000);
      this.consecutiveHealthFailures = 0;
      this.lastUptime = this.startedAtMs
        ? Math.max(0, Math.floor((Date.now() - this.startedAtMs) / 1000))
        : 0;
      this.lastHealth = {
        connected: sqStats.connected,
        path: sqStats.path,
        journalMode: sqStats.journalMode,
        foreignKeys: sqStats.foreignKeys,
        schemaVersion: '1',
        instrumentCount: sqStats.instrumentCount,
        totalSizeBytes: sizeSummary.totalBytes,
        sqliteSizeBytes: sizeSummary.sqliteBytes,
        duckdbSizeBytes: sizeSummary.duckdbBytes,
        parquetSizeBytes: sizeSummary.parquetBytes,
        parquetFilesCount: sizeSummary.parquetFilesCount,
      };
      this.setState('CONNECTED', null);
      return this.getStatus();
    }
    if (!this.port || !this.child || this.child.exitCode !== null) {
      if (!suppressAutoRecover && this.state !== 'STARTING') {
        try {
          return await this.restart();
        } catch {
          // Fall through to report status
        }
      }
      this.setState('DISCONNECTED', 'Backend is not running');
      return this.getStatus();
    }

    try {
      if (!this.port || this.usePlatformV2) {
        const resp = await this.fetchWithTimeout(`http://127.0.0.1:${this.port}/api/v2/health`, {
          method: 'GET',
        });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status} on /api/v2/health`);
        }
        const v2Health = (await resp.json()) as {
          status: string;
          database_path?: string;
          active_subscriptions?: number;
        };
        if (v2Health.status !== 'ok') {
          throw new Error(`platform_v2 health status is ${v2Health.status}`);
        }
        this.consecutiveHealthFailures = 0;
        this.lastUptime = this.startedAtMs
          ? Math.max(0, Math.floor((Date.now() - this.startedAtMs) / 1000))
          : 0;
        this.lastHealth = {
          connected: true,
          path: v2Health.database_path ?? 'platform_v2/data/platform_v2.db',
          journalMode: 'wal',
          foreignKeys: true,
          schemaVersion: 'v2',
          instrumentCount: Number(v2Health.active_subscriptions ?? 0),
        };
        this.setState('CONNECTED', null);
        return this.getStatus();
      }

      const data = await this.authenticatedGet<{
        status: string;
        uptimeSeconds: number;
        database: NonNullable<BackendHealthStatus['database']>;
      }>('/api/v1/health');

      this.consecutiveHealthFailures = 0;
      this.lastUptime = data.uptimeSeconds;
      this.lastHealth = data.database;
      const shouldSyncExness =
        this.exnessSyncState === 'IDLE' ||
        (this.exnessSyncState === 'FAILED' && this.exnessSyncRetryCount < this.maxExnessSyncRetries);
      this.setState('CONNECTED', null);
      if (shouldSyncExness) {
        this.syncExnessSecureCredentials().catch(() => {});
      }
      const shouldSyncFyers =
        this.fyersSyncState === 'IDLE' ||
        (this.fyersSyncState === 'FAILED' && this.fyersSyncRetryCount < this.maxFyersSyncRetries);
      if (shouldSyncFyers) {
        this.syncFyersSecureCredentials().catch(() => {});
      }
      return this.getStatus();
    } catch (err) {
      this.consecutiveHealthFailures += 1;
      const msg = err instanceof Error ? err.message : String(err);
      if (
        !suppressAutoRecover &&
        this.state !== 'STARTING' &&
        this.consecutiveHealthFailures >= 2
      ) {
        logDesktopEvent('backend_health_auto_recover', `Restarting unresponsive backend after ${this.consecutiveHealthFailures} health failures: ${msg}`, 'WARN');
        try {
          return await this.restart();
        } catch {
          // Fall through to report error
        }
      }
      if (this.state === 'CONNECTED') {
        this.setState('ERROR', msg);
      }
      throw err;
    }
  }

  public async listInstruments(params?: {
    category?: string;
    provider?: string;
    productType?: string;
    search?: string;
  }): Promise<{
    count: number;
    instruments: Array<{
      id: string;
      symbol: string;
      displayName: string;
      assetCategory: 'FOREX' | 'CRYPTO';
      baseCurrency: string;
      quoteCurrency: string;
      dataProvider: string;
      productType: 'SPOT' | 'FUTURES' | 'FOREX';
      providerSymbol: string;
      providerPair: string;
      marginCurrency: string | null;
      pipSize: number;
      pricePrecision: number;
      quantityPrecision: number;
      isActive: boolean;
      feedStatus: string;
      lastDiscoveredAt: string | null;
    }>;
  }> {
    if (!this.port) {
      if (this.feedManager) {
        const res = this.feedManager.listInstruments(params);
        return {
          count: res.count,
          instruments: res.instruments as Array<{
            id: string;
            symbol: string;
            displayName: string;
            assetCategory: 'FOREX' | 'CRYPTO';
            baseCurrency: string;
            quoteCurrency: string;
            dataProvider: string;
            productType: 'SPOT' | 'FUTURES' | 'FOREX';
            providerSymbol: string;
            providerPair: string;
            marginCurrency: string | null;
            pipSize: number;
            pricePrecision: number;
            quantityPrecision: number;
            isActive: boolean;
            feedStatus: string;
            lastDiscoveredAt: string | null;
          }>,
        };
      }
      return { count: 0, instruments: [] };
    }
    if (this.usePlatformV2 && this.port) {
      const resp = await this.fetchWithTimeout(`http://127.0.0.1:${this.port}/api/v2/instruments`, {
        method: 'GET',
      });
      if (!resp.ok) {
        return { count: 0, instruments: [] };
      }
      const data = (await resp.json()) as {
        count: number;
        instruments: Array<{
          canonical_instrument_id: string;
          exchange: string;
          broker: string;
          symbol: string;
          name: string;
          is_active: boolean;
          metadata?: {
            asset_class?: string;
            base_currency?: string;
            quote_currency?: string;
            pip_size?: number;
            price_precision?: number;
          };
        }>;
      };
      const mapped = (data.instruments ?? []).map((item) => {
        const ac = item.metadata?.asset_class === 'CRYPTO' ? 'CRYPTO' : 'FOREX';
        return {
          id: item.canonical_instrument_id,
          symbol: item.symbol,
          displayName: item.name || item.canonical_instrument_id,
          assetCategory: ac as 'FOREX' | 'CRYPTO',
          baseCurrency: item.metadata?.base_currency ?? item.symbol,
          quoteCurrency: item.metadata?.quote_currency ?? 'USD',
          dataProvider: item.broker,
          productType: (ac === 'FOREX' ? 'FOREX' : 'SPOT') as 'SPOT' | 'FUTURES' | 'FOREX',
          providerSymbol: item.symbol,
          providerPair: item.canonical_instrument_id,
          marginCurrency: null,
          pipSize: item.metadata?.pip_size ?? 0.0001,
          pricePrecision: item.metadata?.price_precision ?? 5,
          quantityPrecision: 2,
          isActive: item.is_active,
          feedStatus: 'LIVE',
          lastDiscoveredAt: null,
        };
      });
      return { count: mapped.length, instruments: mapped };
    }

    const query = new URLSearchParams();
    if (params?.category && params.category !== 'ALL') {
      if (params.category === 'SPOT' || params.category === 'FUTURES') {
        query.set('productType', params.category);
      } else {
        query.set('category', params.category);
      }
    }
    if (params?.provider) {
      query.set('provider', params.provider);
    }
    if (params?.productType) {
      query.set('productType', params.productType);
    }
    if (params?.search && params.search.trim()) {
      query.set('search', params.search.trim());
    }
    const qs = query.toString();
    const endpoint = qs ? `/api/v1/instruments?${qs}` : '/api/v1/instruments';
    return this.authenticatedGet(endpoint);
  }

  public async refreshInstruments(): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.feedManager) {
        const res = await this.feedManager.refreshInstruments();
        if (this.lastHealth) {
          this.lastHealth = { ...this.lastHealth, instrumentCount: res.count };
        }
        return res;
      }
      return { refreshed: false, count: 0, providers: [] };
    }
    const endpointPath = '/api/v1/instruments/refresh';
    const url = `http://127.0.0.1:${this.port}${endpointPath}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.sessionToken}`,
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      throw new Error(`Backend HTTP ${response.status} on POST ${endpointPath}`);
    }
    const result = (await response.json()) as Record<string, unknown>;
    await this.checkHealth();
    return result;
  }

  public async getProvidersStatus(): Promise<Record<string, unknown>> {
    if (!this.port) {
      const exnessConfigured = Boolean(this.readExnessSecureCredentials()?.apiKey);
      const fyersCreds = this.readFyersSecureCredentials();
      const fyersConfigured = Boolean(fyersCreds?.secretKey || fyersCreds?.accessToken);
      if (this.feedManager) {
        return this.feedManager.getProvidersStatus({
          vaults: {
            exness: { configured: exnessConfigured },
            fyers: { configured: fyersConfigured },
          },
        });
      }
      return {
        mode: 'local_standalone',
        providers: [],
        vaults: {
          exness: { configured: exnessConfigured },
          fyers: { configured: fyersConfigured },
        },
      };
    }
    return this.authenticatedGet('/api/v1/providers/status');
  }

  public getExnessCredentialFilePath(): string {
    let userDataPath: string;
    try {
      userDataPath = app.getPath('userData');
    } catch {
      logDesktopEvent(
        'exness_storage_path_unavailable',
        'Failed to obtain Electron app userData path; secure storage cannot initialize.',
        'ERROR',
      );
      throw new Error('Secure storage path unavailable: Electron userData directory could not be resolved.');
    }
    if (!userDataPath || typeof userDataPath !== 'string' || userDataPath.trim() === '') {
      throw new Error('Secure storage path unavailable: Electron userData path is empty.');
    }
    return path.join(userDataPath, 'secure_exness_credentials.bin');
  }

  private restrictWindowsFileToCurrentUser(filePath: string): void {
    if (process.platform !== 'win32') return;
    const identity = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const userSid = identity.match(/\bS-1-\d+(?:-\d+)+\b/)?.[0];
    if (!userSid) throw new Error('Could not resolve current Windows user SID for credential file ACL.');
    execFileSync('icacls.exe', [filePath, '/inheritance:r', '/grant:r', `*${userSid}:(F)`], {
      stdio: 'ignore',
      windowsHide: true,
    });
  }

  public saveExnessSecureCredentials(creds: {
    apiKey?: string;
    apiSecret?: string;
    accountId?: string | null;
  }): { success: boolean; error?: string } {
    if (!safeStorage.isEncryptionAvailable()) {
      logDesktopEvent(
        'exness_security_storage_failed',
        'safeStorage DPAPI encryption is unavailable on this system. Persistent credential storage disabled.',
        'WARN',
      );
      return {
        success: false,
        error: 'DPAPI encryption is unavailable on this system. Persistent Exness credentials cannot be saved.',
      };
    }

    if (
      !creds ||
      typeof creds.apiKey !== 'string' ||
      !creds.apiKey.trim() ||
      typeof creds.apiSecret !== 'string' ||
      !creds.apiSecret.trim()
    ) {
      return {
        success: false,
        error: 'Invalid credential payload: apiKey and apiSecret must be non-empty strings.',
      };
    }

    let filePath: string;
    try {
      filePath = this.getExnessCredentialFilePath();
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Secure credential storage path unavailable.',
      };
    }

    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const payload = JSON.stringify({
        accountId: creds.accountId?.trim() || null,
        apiKey: creds.apiKey.trim(),
        apiSecret: creds.apiSecret.trim(),
        savedAt: new Date().toISOString(),
      });
      const encrypted = safeStorage.encryptString(payload);

      // Write ciphertext atomically to a temporary file first
      fs.writeFileSync(tmpPath, encrypted, { mode: 0o600 });

      // Apply an ACL for the actual process identity (environment USERNAME can be stale
      // when the app is launched under a service, sandbox, or delegated account).
      if (process.platform === 'win32') {
        try {
          this.restrictWindowsFileToCurrentUser(tmpPath);
        } catch {
          // DPAPI still protects the file contents if ACL hardening is unavailable.
        }
      }

      // Atomic rename to final path
      fs.renameSync(tmpPath, filePath);
      this.cachedExnessCreds = {
        apiKey: creds.apiKey.trim(),
        apiSecret: creds.apiSecret.trim(),
        accountId: creds.accountId?.trim() || null,
      };
      return { success: true };
    } catch {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.rmSync(tmpPath, { force: true });
        }
      } catch {
        // Ignore cleanup error
      }
      logDesktopEvent(
        'exness_security_storage_error',
        'Failed to encrypt and persist Exness credentials atomically',
        'ERROR',
      );
      return {
        success: false,
        error: 'Failed to securely encrypt and write Exness credentials.',
      };
    }
  }

  public readExnessSecureCredentials(): {
    apiKey: string;
    apiSecret: string;
    accountId?: string | null;
  } | null {
    if (this.cachedExnessCreds !== undefined) {
      return this.cachedExnessCreds;
    }
    let filePath: string;
    try {
      filePath = this.getExnessCredentialFilePath();
    } catch {
      return null;
    }

    try {
      if (!fs.existsSync(filePath)) {
        this.cachedExnessCreds = null;
        return null;
      }
      if (!safeStorage.isEncryptionAvailable()) {
        logDesktopEvent(
          'exness_decrypt_unavailable',
          'safeStorage encryption is unavailable on this host; failing closed',
          'WARN',
        );
        return null;
      }
      const buf = fs.readFileSync(filePath);
      const decrypted = safeStorage.decryptString(buf).trim();
      if (!decrypted) {
        logDesktopEvent('exness_decrypt_empty', 'Decrypted credential buffer is empty', 'WARN');
        return null;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(decrypted);
      } catch {
        logDesktopEvent('exness_decrypt_invalid_json', 'Decrypted payload is not valid JSON', 'WARN');
        return null;
      }

      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        logDesktopEvent('exness_decrypt_invalid_structure', 'Decrypted JSON is not an object', 'WARN');
        return null;
      }

      const rec = parsed as Record<string, unknown>;
      if (
        typeof rec.apiKey !== 'string' ||
        !rec.apiKey.trim() ||
        typeof rec.apiSecret !== 'string' ||
        !rec.apiSecret.trim()
      ) {
        logDesktopEvent('exness_decrypt_missing_keys', 'Decrypted credentials lack valid apiKey or apiSecret', 'WARN');
        return null;
      }

      this.cachedExnessCreds = {
        apiKey: rec.apiKey.trim(),
        apiSecret: rec.apiSecret.trim(),
        accountId: typeof rec.accountId === 'string' && rec.accountId.trim() ? rec.accountId.trim() : null,
      };
      return this.cachedExnessCreds;
    } catch {
      // Do NOT delete the DPAPI file on transient Windows file locks / AV scans
      logDesktopEvent(
        'exness_decrypt_corrupted',
        'Failed to read/decrypt stored Exness credentials (preserving file on disk)',
        'WARN',
      );
      return null;
    }
  }

  public clearExnessSecureCredentials(): { success: boolean; error?: string } {
    this.cachedExnessCreds = null;
    let filePath: string;
    try {
      filePath = this.getExnessCredentialFilePath();
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Path unavailable' };
    }

    try {
      if (fs.existsSync(filePath)) {
        fs.rmSync(filePath, { force: true });
      }
      return { success: true };
    } catch (err) {
      logDesktopEvent('exness_file_deletion_failed', 'Failed to delete secure credentials file', 'ERROR');
      return { success: false, error: 'Failed to delete secure credential file from disk.' };
    }
  }

  public getExnessSyncState(): 'IDLE' | 'PENDING' | 'SUCCESS' | 'FAILED' {
    return this.exnessSyncState;
  }

  private buildLocalExnessConfigView(): Record<string, unknown> {
    const creds = this.readExnessSecureCredentials();
    const saved = this.storage?.isStarted()
      ? (this.storage.appStore.getSetting('provider_exness_config').value as Record<string, unknown> | null)
      : null;
    const maskSecret = (val?: string | null) => {
      const s = (val ?? '').trim();
      if (!s) return '';
      return s.length > 6 ? `****${s.slice(-4)}` : '****';
    };
    const hasApiKey = Boolean(creds?.apiKey);
    const hasApiSecret = Boolean(creds?.apiSecret);
    const isAuthenticated = hasApiKey && hasApiSecret;
    const isEnabled = Boolean(saved?.enabled ?? isAuthenticated);
    const hasCustomGateway = typeof saved?.restBaseUrl === 'string' && saved.restBaseUrl.trim().length > 0;
    return {
      enabled: isEnabled,
      configured: isAuthenticated,
      environment: saved?.environment === 'demo' ? 'demo' : 'real',
      accountId: typeof saved?.accountId === 'string' && saved.accountId.trim() ? saved.accountId.trim() : (creds?.accountId ?? ''),
      hasApiKey,
      maskedApiKey: maskSecret(creds?.apiKey),
      hasApiSecret,
      maskedApiSecret: maskSecret(creds?.apiSecret),
      restBaseUrl: typeof saved?.restBaseUrl === 'string' ? saved.restBaseUrl : '',
      wsUrl: typeof saved?.wsUrl === 'string' ? saved.wsUrl : '',
      symbolSuffix: typeof saved?.symbolSuffix === 'string' ? saved.symbolSuffix : '',
      isReady: isEnabled && (isAuthenticated || hasCustomGateway),
      status: {
        auth: {
          state: isAuthenticated ? 'AUTHENTICATED' : isEnabled ? 'PUBLIC_REST' : 'DISCONNECTED',
        },
        transport: 'HTTP_REST',
        instruments: 31,
      },
    };
  }

  public async getExnessConfig(): Promise<Record<string, unknown>> {
    if (!this.port) {
      return this.buildLocalExnessConfigView();
    }
    return this.authenticatedGet('/api/v1/providers/exness/config');
  }

  public async saveExnessConfig(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const rawApiKey =
      typeof payload.apiKey === 'string'
        ? payload.apiKey.trim()
        : typeof payload.api_key === 'string'
          ? payload.api_key.trim()
          : undefined;
    const rawApiSecret =
      typeof payload.apiSecret === 'string'
        ? payload.apiSecret.trim()
        : typeof payload.api_secret === 'string'
          ? payload.api_secret.trim()
          : undefined;
    const rawAccountId =
      typeof payload.accountId === 'string'
        ? payload.accountId.trim()
        : typeof payload.account_id === 'string'
          ? payload.account_id.trim()
          : undefined;

    const hasNewKey = Boolean(rawApiKey && !rawApiKey.startsWith('*'));
    const hasNewSecret = Boolean(rawApiSecret && !rawApiSecret.startsWith('*'));
    const existing = this.readExnessSecureCredentials();
    const accountIdChanged = rawAccountId !== undefined && rawAccountId !== (existing?.accountId ?? '');

    if (hasNewKey || hasNewSecret || (accountIdChanged && existing?.apiKey && existing?.apiSecret)) {
      if (!safeStorage.isEncryptionAvailable()) {
        logDesktopEvent(
          'exness_save_failed_closed',
          'Attempted to save Exness credentials while safeStorage encryption is unavailable',
          'WARN',
        );
        throw new Error('DPAPI encryption is unavailable on this system. Persistent Exness credentials cannot be saved.');
      }

      const credsToPersist = {
        accountId: rawAccountId !== undefined ? rawAccountId : existing?.accountId,
        apiKey: hasNewKey ? rawApiKey! : existing?.apiKey,
        apiSecret: hasNewSecret ? rawApiSecret! : existing?.apiSecret,
      };

      if (credsToPersist.apiKey && credsToPersist.apiSecret) {
        const saveRes = this.saveExnessSecureCredentials(credsToPersist);
        if (!saveRes.success) {
          throw new Error(saveRes.error || 'Failed to securely store Exness credentials.');
        }
      }
    }

    const sanitizedPayload = { ...payload };
    for (const key of ['apiKey', 'api_key', 'apiSecret', 'api_secret']) {
      delete sanitizedPayload[key];
    }

    if (!this.port) {
      if (this.storage?.isStarted()) {
        const prev =
          (this.storage.appStore.getSetting('provider_exness_config').value as Record<string, unknown> | null) ?? {};
        this.storage.appStore.saveSetting('provider_exness_config', { ...prev, ...sanitizedPayload, enabled: true }, 'providers');
      }
      this.exnessSyncState = 'SUCCESS';
      this.exnessSyncRetryCount = 0;
      return this.buildLocalExnessConfigView();
    }

    const configResult = await this.authenticatedPost<Record<string, unknown>>('/api/v1/providers/exness/config', sanitizedPayload);

    // SEC-02A: Immediately inject active runtime credentials into backend memory
    const existingCreds = this.readExnessSecureCredentials();
    if (existingCreds?.apiKey && existingCreds?.apiSecret) {
      try {
        await this.authenticatedPost('/api/v1/providers/exness/runtime-credentials', {
          apiKey: existingCreds.apiKey,
          apiSecret: existingCreds.apiSecret,
          accountId: existingCreds.accountId || rawAccountId,
        });
        this.exnessSyncState = 'SUCCESS';
        this.exnessSyncRetryCount = 0;
        logDesktopEvent('exness_runtime_synced_on_save', 'Injected decrypted runtime credentials into backend on save', 'INFO');
      } catch (err) {
        logDesktopEvent('exness_runtime_sync_error_on_save', `Failed injecting runtime credentials on save: ${err}`, 'WARN');
      }
    }

    return configResult;
  }

  public async testExnessConnection(payload?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const creds = this.readExnessSecureCredentials();
    if (!this.port) {
      const saved = this.storage?.isStarted()
        ? (this.storage.appStore.getSetting('provider_exness_config').value as Record<string, unknown> | null)
        : null;
      const savedRestBaseUrl =
        typeof saved?.restBaseUrl === 'string' ? saved.restBaseUrl.trim() : '';
      const requestedRestBaseUrl =
        typeof payload?.restBaseUrl === 'string' ? payload.restBaseUrl.trim() : savedRestBaseUrl;
      if (requestedRestBaseUrl) {
        let parsedUrl: URL | null = null;
        try {
          parsedUrl = new URL(requestedRestBaseUrl);
        } catch {
          parsedUrl = null;
        }
        const isDevLoopback =
          app?.isPackaged !== true &&
          parsedUrl !== null &&
          parsedUrl.protocol === 'http:' &&
          (parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost');
        const isHttps = parsedUrl !== null && parsedUrl.protocol === 'https:';
        if (!parsedUrl || (!isHttps && !isDevLoopback) || parsedUrl.username || parsedUrl.password) {
          return {
            success: false,
            state: 'ERROR',
            mode: 'local_standalone',
            message: 'Exness gateway URL must use HTTPS (or local 127.0.0.1 in development).',
          };
        }
      }
      // Prevent credential exfiltration: never inject saved DPAPI secrets when testing a different gateway URL
      const allowSavedCreds =
        !requestedRestBaseUrl || requestedRestBaseUrl === savedRestBaseUrl;
      const pick = (candidate: unknown, fallback?: string | null) => {
        const s = typeof candidate === 'string' ? candidate.trim() : '';
        if (s && !s.startsWith('****')) return s;
        return allowSavedCreds ? (fallback ?? '').trim() : '';
      };
      const effectiveCreds = {
        apiKey: pick(payload?.apiKey ?? payload?.api_key, creds?.apiKey),
        apiSecret: pick(payload?.apiSecret ?? payload?.api_secret, creds?.apiSecret),
        accountId: pick(payload?.accountId ?? payload?.account_id, creds?.accountId),
        restBaseUrl: requestedRestBaseUrl,
        symbolSuffix:
          typeof payload?.symbolSuffix === 'string'
            ? payload.symbolSuffix.trim()
            : typeof saved?.symbolSuffix === 'string'
              ? saved.symbolSuffix.trim()
              : '',
      };
      const exnessAdapter = this.feedManager?.getExnessAdapter();
      if (exnessAdapter) {
        return await exnessAdapter.testGatewayConnection(effectiveCreds);
      }
      const ok = Boolean(effectiveCreds.apiKey && effectiveCreds.apiSecret);
      return {
        success: ok,
        state: ok ? 'AUTHENTICATED' : 'UNCONFIGURED',
        mode: 'local_standalone',
        message: ok
          ? 'Exness credentials validated for local vault.'
          : 'Enter your Exness API Key & Secret, or continue using the built-in live feed for all 31 scripts.',
      };
    }
    const effectivePayload: Record<string, unknown> = { ...(payload || {}) };
    if (creds?.apiKey && (!effectivePayload.apiKey || String(effectivePayload.apiKey).startsWith('****'))) {
      effectivePayload.apiKey = creds.apiKey;
    }
    if (creds?.apiSecret && (!effectivePayload.apiSecret || String(effectivePayload.apiSecret).startsWith('****'))) {
      effectivePayload.apiSecret = creds.apiSecret;
    }
    if (creds?.accountId && !effectivePayload.accountId) {
      effectivePayload.accountId = creds.accountId;
    }
    const testResult = await this.authenticatedPost<Record<string, unknown>>('/api/v1/providers/exness/test', effectivePayload);
    if (testResult && testResult.success && creds?.apiKey && creds?.apiSecret) {
      try {
        await this.authenticatedPost('/api/v1/providers/exness/runtime-credentials', {
          apiKey: creds.apiKey,
          apiSecret: creds.apiSecret,
          accountId: creds.accountId,
        });
        this.exnessSyncState = 'SUCCESS';
        this.exnessSyncRetryCount = 0;
      } catch {
        // non-blocking
      }
    }
    return testResult;
  }

  public async disconnectExness(): Promise<Record<string, unknown>> {
    if (!this.port) {
      const deleteRes = this.clearExnessSecureCredentials();
      if (!deleteRes.success) {
        throw new Error(`Credential file cleanup failed: ${deleteRes.error}`);
      }
      if (this.storage?.isStarted()) {
        this.storage.appStore.saveSetting('provider_exness_config', { enabled: false }, 'providers');
      }
      this.exnessSyncState = 'IDLE';
      this.exnessSyncRetryCount = 0;
      return this.buildLocalExnessConfigView();
    }
    // 1. Request backend provider shutdown and runtime credential clearing first
    let backendResult: Record<string, unknown>;
    try {
      backendResult = await this.authenticatedPost('/api/v1/providers/exness/disconnect', {});
    } catch (err) {
      logDesktopEvent(
        'exness_disconnect_backend_failed',
        'Backend disconnect request failed; preserving encrypted credentials',
        'ERROR',
      );
      throw new Error(`Failed to disconnect Exness provider in backend: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (!backendResult) {
      throw new Error('Backend did not acknowledge Exness disconnection.');
    }

    // 2. Only after backend confirmation, delete encrypted credential file
    const deleteRes = this.clearExnessSecureCredentials();
    if (!deleteRes.success) {
      logDesktopEvent('exness_disconnect_file_failed', deleteRes.error || 'Failed to remove credential file', 'ERROR');
      throw new Error(`Exness was disconnected in backend, but credential file cleanup failed: ${deleteRes.error}`);
    }

    this.exnessSyncState = 'IDLE';
    this.exnessSyncRetryCount = 0;
    return backendResult;
  }

  private getTeamSeedMarkerPath(): string | null {
    try {
      const userDataPath = app.getPath('userData');
      if (!userDataPath) return null;
      return path.join(userDataPath, 'team-seed-applied.json');
    } catch {
      return null;
    }
  }

  private findTeamSeedFilePath(): string | null {
    const candidates: string[] = [];
    try {
      const userDataPath = app.getPath('userData');
      if (userDataPath) candidates.push(path.join(userDataPath, 'team-keys-seed.json'));
    } catch {
      // Ignore
    }
    try {
      const exePath = app.getPath('exe');
      if (exePath) candidates.push(path.join(path.dirname(exePath), 'team-keys-seed.json'));
    } catch {
      // Ignore
    }
    if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
      candidates.push(path.join(process.resourcesPath, 'team-seed', 'team-keys-seed.json'));
    }
    candidates.push(path.join(this.projectRoot, 'build', 'team-seed', 'team-keys-seed.json'));
    candidates.push(path.join(this.projectRoot, 'team-keys-seed.json'));

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // Ignore inaccessible paths
      }
    }
    return null;
  }

  public async ensureTeamSeedApplied(): Promise<void> {
    if (this.teamSeedChecked) return;
    if (this.teamSeedPromise) return this.teamSeedPromise;

    this.teamSeedPromise = (async () => {
      try {
        const markerPath = this.getTeamSeedMarkerPath();
        let marker: { exnessSeeded?: boolean; fyersSeeded?: boolean } = {};
        if (markerPath && fs.existsSync(markerPath)) {
          try {
            marker = JSON.parse(fs.readFileSync(markerPath, 'utf-8')) as typeof marker;
          } catch {
            marker = {};
          }
        }
        if (marker.exnessSeeded && marker.fyersSeeded) {
          this.teamSeedChecked = true;
          return;
        }

        const seedPath = this.findTeamSeedFilePath();
        if (!seedPath) {
          this.teamSeedChecked = true;
          return;
        }

        const raw = JSON.parse(fs.readFileSync(seedPath, 'utf-8')) as {
          exness?: Record<string, unknown>;
          fyers?: Record<string, unknown>;
        };

        let changed = false;
        const exnessCreds = this.readExnessSecureCredentials();
        const seedExnessKey = typeof raw.exness?.apiKey === 'string' ? raw.exness.apiKey.trim() : '';
        const seedExnessSecret = typeof raw.exness?.apiSecret === 'string' ? raw.exness.apiSecret.trim() : '';
        if (!marker.exnessSeeded && !exnessCreds?.apiKey && seedExnessKey && seedExnessSecret) {
          try {
            await this.saveExnessConfig(raw.exness!);
            marker.exnessSeeded = true;
            changed = true;
            logDesktopEvent('team_seed_exness_applied', 'Applied pre-configured Exness team credentials', 'INFO');
          } catch (err) {
            logDesktopEvent('team_seed_exness_failed', `Failed applying Exness team seed: ${String(err)}`, 'WARN');
          }
        } else if (exnessCreds?.apiKey) {
          marker.exnessSeeded = true;
          changed = true;
        }

        const fyersCreds = this.readFyersSecureCredentials();
        const seedFyersAppId = typeof raw.fyers?.appId === 'string' ? raw.fyers.appId.trim() : '';
        const seedFyersSecret = typeof raw.fyers?.secretKey === 'string' ? raw.fyers.secretKey.trim() : '';
        if (
          !marker.fyersSeeded &&
          !fyersCreds?.secretKey &&
          !fyersCreds?.accessToken &&
          (seedFyersAppId || seedFyersSecret)
        ) {
          try {
            await this.saveFyersConfig(raw.fyers!);
            marker.fyersSeeded = true;
            changed = true;
            logDesktopEvent('team_seed_fyers_applied', 'Applied pre-configured FYERS team credentials', 'INFO');
          } catch (err) {
            logDesktopEvent('team_seed_fyers_failed', `Failed applying FYERS team seed: ${String(err)}`, 'WARN');
          }
        } else if (fyersCreds?.secretKey || fyersCreds?.accessToken) {
          marker.fyersSeeded = true;
          changed = true;
        }

        if (changed && markerPath) {
          try {
            fs.mkdirSync(path.dirname(markerPath), { recursive: true });
            fs.writeFileSync(
              markerPath,
              JSON.stringify({ ...marker, appliedAt: new Date().toISOString() }, null, 2),
              'utf-8',
            );
          } catch {
            // Non-fatal marker write error
          }
        }
        this.teamSeedChecked = true;
      } catch (err) {
        logDesktopEvent('team_seed_read_failed', `Failed checking team-keys-seed.json: ${String(err)}`, 'WARN');
      } finally {
        this.teamSeedPromise = null;
      }
    })();

    return this.teamSeedPromise;
  }

  public async syncExnessSecureCredentials(): Promise<void> {
    await this.ensureTeamSeedApplied();
    // Avoid duplicate concurrent synchronization (single-flight mutex guard)
    if (this.exnessSyncState === 'PENDING' && this.exnessSyncPromise) {
      return this.exnessSyncPromise;
    }

    if (this.exnessSyncState === 'SUCCESS') {
      return;
    }

    this.exnessSyncState = 'PENDING';
    this.exnessSyncPromise = this.executeExnessSync();

    try {
      await this.exnessSyncPromise;
      this.exnessSyncState = 'SUCCESS';
      this.exnessSyncRetryCount = 0;
    } catch (err) {
      this.exnessSyncState = 'FAILED';
      this.exnessSyncRetryCount += 1;
      logDesktopEvent(
        'exness_sync_failed',
        `Exness credential synchronization failed (attempt ${this.exnessSyncRetryCount}/${this.maxExnessSyncRetries})`,
        'WARN',
      );
      throw err;
    } finally {
      this.exnessSyncPromise = null;
    }
  }

  private async executeExnessSync(): Promise<void> {
    if (!this.port) return;
    // Step A: Check if secure encrypted file already exists
    const existingCreds = this.readExnessSecureCredentials();
    if (existingCreds && existingCreds.apiKey && existingCreds.apiSecret) {
      await this.authenticatedPost('/api/v1/providers/exness/runtime-credentials', {
        apiKey: existingCreds.apiKey,
        apiSecret: existingCreds.apiSecret,
        accountId: existingCreds.accountId,
      });
      logDesktopEvent('exness_runtime_synced', 'Injected decrypted runtime credentials into backend', 'INFO');
      return;
    }

    // Step B: Check for legacy plaintext credentials in SQLite settings (Migration)
    const legacyCheck = (await this.authenticatedGet('/api/v1/providers/exness/legacy-migration')) as {
      has_legacy?: boolean;
      apiKey?: string;
      api_key?: string;
      apiSecret?: string;
      api_secret?: string;
      accountId?: string;
      account_id?: string;
    };

    if (!legacyCheck?.has_legacy) {
      return;
    }

    const legacyKey = legacyCheck.apiKey || legacyCheck.api_key;
    const legacySecret = legacyCheck.apiSecret || legacyCheck.api_secret;
    const legacyAccount = legacyCheck.accountId || legacyCheck.account_id;

    if (!legacyKey || !legacySecret) {
      return;
    }

    // 1. Must have encryption available; never purge SQLite if DPAPI unavailable
    if (!safeStorage.isEncryptionAvailable()) {
      logDesktopEvent(
        'exness_migration_blocked',
        'safeStorage is unavailable; preserving legacy SQLite credentials to prevent data loss',
        'WARN',
      );
      throw new Error('Migration blocked: safeStorage DPAPI is unavailable. Plaintext credentials retained in SQLite.');
    }

    // 2. Encrypt and write to safeStorage file
    const saveRes = this.saveExnessSecureCredentials({
      apiKey: legacyKey,
      apiSecret: legacySecret,
      accountId: legacyAccount,
    });
    if (!saveRes.success) {
      throw new Error(`Migration failed at encryption step: ${saveRes.error}`);
    }

    // 3. Read back and decrypt the saved file
    const verified = this.readExnessSecureCredentials();
    if (!verified) {
      throw new Error('Migration failed: Saved credential file could not be read back or decrypted.');
    }

    // 4. Verify restored credentials match source values exactly
    if (
      verified.apiKey !== legacyKey ||
      verified.apiSecret !== legacySecret ||
      (legacyAccount && verified.accountId !== legacyAccount)
    ) {
      this.clearExnessSecureCredentials();
      throw new Error('Migration failed: Decrypted credentials do not match source credentials.');
    }

    // 5. Only after verified backup, purge plaintext credentials from SQLite
    const purgeRes = (await this.authenticatedPost('/api/v1/providers/exness/purge-plaintext-from-db', {})) as {
      purged?: boolean;
    };
    if (!purgeRes?.purged) {
      throw new Error('Migration failed: SQLite plaintext purge was not acknowledged by backend.');
    }

    // 6. Inject verified credentials into backend runtime memory
    await this.authenticatedPost('/api/v1/providers/exness/runtime-credentials', {
      apiKey: verified.apiKey,
      apiSecret: verified.apiSecret,
      accountId: verified.accountId,
    });

    logDesktopEvent('exness_legacy_migrated_verified', 'Verified migration of legacy SQLite credentials to safeStorage DPAPI complete', 'INFO');
  }

  public getFyersCredentialFilePath(): string {
    let userDataPath: string;
    try {
      userDataPath = app.getPath('userData');
    } catch {
      throw new Error('Secure storage path unavailable: Electron userData directory could not be resolved.');
    }
    if (!userDataPath || !userDataPath.trim()) {
      throw new Error('Secure storage path unavailable: Electron userData path is empty.');
    }
    return path.join(userDataPath, 'secure_fyers_credentials.bin');
  }

  public saveFyersSecureCredentials(credentials: {
    secretKey: string;
    pin: string;
    totpKey: string;
    accessToken: string;
  }): { success: boolean; error?: string } {
    if (!safeStorage.isEncryptionAvailable()) {
      return { success: false, error: 'DPAPI encryption is unavailable; FYERS credentials were not saved.' };
    }
    let filePath: string;
    try {
      filePath = this.getFyersCredentialFilePath();
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Secure storage path unavailable.' };
    }
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const encrypted = safeStorage.encryptString(JSON.stringify({
        secretKey: credentials.secretKey.trim(),
        pin: credentials.pin.trim(),
        totpKey: credentials.totpKey.trim(),
        accessToken: credentials.accessToken.trim(),
        savedAt: new Date().toISOString(),
      }));
      fs.writeFileSync(tmpPath, encrypted, { mode: 0o600 });
      if (process.platform === 'win32') {
        try {
          this.restrictWindowsFileToCurrentUser(tmpPath);
        } catch {
          // DPAPI protects the content even when ACL hardening is unavailable.
        }
      }
      fs.renameSync(tmpPath, filePath);
      this.cachedFyersCreds = {
        secretKey: credentials.secretKey.trim(),
        pin: credentials.pin.trim(),
        totpKey: credentials.totpKey.trim(),
        accessToken: credentials.accessToken.trim(),
      };
      return { success: true };
    } catch {
      try { if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true }); } catch { /* Best-effort temp cleanup. */ }
      logDesktopEvent('fyers_secure_storage_failed', 'Failed to encrypt and persist FYERS credentials', 'ERROR');
      return { success: false, error: 'Failed to securely encrypt and write FYERS credentials.' };
    }
  }

  public readFyersSecureCredentials(): {
    secretKey: string;
    pin: string;
    totpKey: string;
    accessToken: string;
  } | null {
    if (this.cachedFyersCreds !== undefined) {
      return this.cachedFyersCreds;
    }
    let filePath: string;
    try { filePath = this.getFyersCredentialFilePath(); } catch { return null; }
    try {
      if (!fs.existsSync(filePath)) {
        this.cachedFyersCreds = null;
        return null;
      }
      if (!safeStorage.isEncryptionAvailable()) return null;
      const decrypted = safeStorage.decryptString(fs.readFileSync(filePath));
      const parsed: unknown = JSON.parse(decrypted);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('Invalid credential payload');
      const rec = parsed as Record<string, unknown>;
      const result = {
        secretKey: typeof rec.secretKey === 'string' ? rec.secretKey : '',
        pin: typeof rec.pin === 'string' ? rec.pin : '',
        totpKey: typeof rec.totpKey === 'string' ? rec.totpKey : '',
        accessToken: typeof rec.accessToken === 'string' ? rec.accessToken : '',
      };
      if (!result.secretKey && !result.accessToken && !result.pin && !result.totpKey) return null;
      this.cachedFyersCreds = result;
      return result;
    } catch {
      // Do NOT wipe encrypted credentials on transient Windows file lock / AV scan
      logDesktopEvent('fyers_secure_storage_corrupt', 'Failed to read/decrypt stored FYERS credentials (preserving file)', 'WARN');
      return null;
    }
  }

  public clearFyersSecureCredentials(): { success: boolean; error?: string } {
    this.cachedFyersCreds = null;
    try {
      const filePath = this.getFyersCredentialFilePath();
      if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
      return { success: true };
    } catch {
      logDesktopEvent('fyers_secure_storage_delete_failed', 'Failed to delete encrypted FYERS credentials', 'ERROR');
      return { success: false, error: 'Failed to delete the encrypted FYERS credential file.' };
    }
  }

  public async syncFyersSecureCredentials(): Promise<void> {
    await this.ensureTeamSeedApplied();
    if (this.fyersSyncState === 'PENDING' && this.fyersSyncPromise) return this.fyersSyncPromise;
    if (this.fyersSyncState === 'SUCCESS') return;
    this.fyersSyncState = 'PENDING';
    this.fyersSyncPromise = this.executeFyersSync();
    try {
      await this.fyersSyncPromise;
      this.fyersSyncState = 'SUCCESS';
      this.fyersSyncRetryCount = 0;
    } catch (err) {
      this.fyersSyncState = 'FAILED';
      this.fyersSyncRetryCount += 1;
      logDesktopEvent('fyers_secure_sync_failed', `FYERS credential sync failed (attempt ${this.fyersSyncRetryCount}/${this.maxFyersSyncRetries})`, 'WARN');
      throw err;
    } finally {
      this.fyersSyncPromise = null;
    }
  }

  private async executeFyersSync(): Promise<void> {
    if (!this.port) return;
    let secureCredentials = this.readFyersSecureCredentials();
    const legacy = (await this.authenticatedGet('/api/v1/providers/fyers/legacy-migration')) as Record<string, unknown>;
    if (!secureCredentials && !legacy?.has_legacy) return;

    if (secureCredentials && legacy?.has_legacy) {
      const legacyValues = {
        secretKey: String(legacy.secret_key ?? '').trim(),
        pin: String(legacy.pin ?? '').trim(),
        totpKey: String(legacy.totp_key ?? '').trim(),
        accessToken: String(legacy.access_token ?? '').trim(),
      };
      const hasConflict = Object.entries(legacyValues).some(([key, value]) =>
        value && secureCredentials![key as keyof typeof secureCredentials] !== value,
      );
      if (hasConflict) {
        throw new Error('FYERS migration stopped because encrypted and legacy credentials differ; plaintext data was preserved.');
      }
    }

    if (!secureCredentials) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('Migration blocked: safeStorage DPAPI is unavailable. Plaintext FYERS credentials retained in SQLite.');
      }
      const legacyCredentials = {
        secretKey: String(legacy.secret_key ?? '').trim(),
        pin: String(legacy.pin ?? '').trim(),
        totpKey: String(legacy.totp_key ?? '').trim(),
        accessToken: String(legacy.access_token ?? '').trim(),
      };
      const saved = this.saveFyersSecureCredentials(legacyCredentials);
      if (!saved.success) throw new Error(`FYERS migration failed: ${saved.error}`);
      secureCredentials = this.readFyersSecureCredentials();
      if (
        !secureCredentials ||
        secureCredentials.secretKey !== legacyCredentials.secretKey ||
        secureCredentials.pin !== legacyCredentials.pin ||
        secureCredentials.totpKey !== legacyCredentials.totpKey ||
        secureCredentials.accessToken !== legacyCredentials.accessToken
      ) {
        this.clearFyersSecureCredentials();
        throw new Error('FYERS migration failed: encrypted credential verification did not match the SQLite source.');
      }
    }

    // Always purge a legacy row after a verified encrypted copy exists, including retries
    // after a previous attempt saved the vault but failed before SQLite cleanup.
    if (legacy?.has_legacy) {
      const purge = (await this.authenticatedPost('/api/v1/providers/fyers/purge-plaintext-from-db', {})) as { purged?: boolean };
      if (!purge?.purged) throw new Error('FYERS migration failed: SQLite plaintext purge was not acknowledged.');
    }
    await this.authenticatedPost('/api/v1/providers/fyers/runtime-credentials', secureCredentials);
  }

  private buildLocalFyersConfigView(): Record<string, unknown> {
    const creds = this.readFyersSecureCredentials();
    const saved = this.storage?.isStarted()
      ? (this.storage.appStore.getSetting('provider_fyers_config').value as Record<string, unknown> | null)
      : null;
    const appId = typeof saved?.appId === 'string' ? saved.appId.trim() : '';
    const fyersId = typeof saved?.fyersId === 'string' ? saved.fyersId.trim() : '';
    const accessToken = creds?.accessToken?.trim() ?? '';
    const maskValue = (v: string) =>
      v.length > 6 ? `${v.slice(0, 3)}****${v.slice(-3)}` : v ? '****' : '';

    const lastErr = typeof saved?.lastError === 'string' && saved.lastError.trim() ? saved.lastError.trim() : null;
    const savedCooldownMs =
      typeof saved?.totpCooldownUntilMs === 'number' && Number.isFinite(saved.totpCooldownUntilMs)
        ? saved.totpCooldownUntilMs
        : 0;
    const adapterCooldown = this.feedManager?.getFyersAdapter()?.getTotpCooldownState(fyersId);
    const effectiveCooldownUntilMs = Math.max(savedCooldownMs, adapterCooldown?.untilMs ?? 0);
    const cooldownRemainingSec =
      effectiveCooldownUntilMs > Date.now()
        ? Math.max(1, Math.ceil((effectiveCooldownUntilMs - Date.now()) / 1000))
        : 0;
    return {
      enabled: Boolean(saved?.enabled ?? (appId || accessToken)),
      configured: Boolean(appId && (creds?.secretKey || accessToken)),
      appId,
      appIdMasked: maskValue(appId),
      fyersId,
      hasSecretKey: Boolean(creds?.secretKey),
      hasPin: Boolean(creds?.pin),
      hasTotpKey: Boolean(creds?.totpKey),
      hasSession: Boolean(appId && accessToken && !lastErr),
      tokenMasked: accessToken ? maskValue(accessToken) : null,
      tokenExpiresAt: typeof saved?.tokenExpiresAt === 'string' ? saved.tokenExpiresAt : null,
      redirectUri: typeof saved?.redirectUri === 'string' ? saved.redirectUri : 'https://trade.fyers.in/api-login/redirect-uri/index.html',
      lastError: lastErr,
      hasAccessToken: Boolean(accessToken),
      cooldownRemainingSec,
    };
  }

  public async getFyersConfig(): Promise<Record<string, unknown>> {
    if (!this.port) {
      return this.buildLocalFyersConfigView();
    }
    return this.authenticatedGet('/api/v1/providers/fyers/config');
  }

  private async syncActiveFyersSessionToVault(): Promise<void> {
    if (!this.port || this.port <= 0 || !safeStorage.isEncryptionAvailable()) return;
    try {
      const session = await this.authenticatedGet<Record<string, unknown>>('/api/v1/providers/fyers/runtime-session');
      const token = typeof session?.accessToken === 'string' ? session.accessToken.trim() : '';
      if (!token) return;
      const existing = this.readFyersSecureCredentials();
      const updated = {
        secretKey: existing?.secretKey ?? '',
        pin: existing?.pin ?? '',
        totpKey: existing?.totpKey ?? '',
        accessToken: token,
      };
      if (existing?.accessToken !== token) {
        this.saveFyersSecureCredentials(updated);
      }
    } catch {
      // Non-critical session cache sync
    }
  }

  public async saveFyersConfig(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const existing = this.readFyersSecureCredentials();
    const readValue = (...keys: string[]): string | null => {
      for (const key of keys) {
        const value = payload[key];
        if (typeof value === 'string' && value.trim() && !value.trim().startsWith('*')) return value.trim();
      }
      return null;
    };
    const credentials = {
      secretKey: readValue('secretKey', 'secret_key') ?? existing?.secretKey ?? '',
      pin: readValue('pin') ?? existing?.pin ?? '',
      totpKey: readValue('totpKey', 'totp_key') ?? existing?.totpKey ?? '',
      accessToken: readValue('accessToken', 'access_token') ?? existing?.accessToken ?? '',
    };
    const hasCredentialInput = Object.values(credentials).some(Boolean);
    if (hasCredentialInput) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('DPAPI encryption is unavailable. FYERS credentials cannot be saved securely.');
      }
      const saved = this.saveFyersSecureCredentials(credentials);
      if (!saved.success) throw new Error(saved.error || 'Failed to store FYERS credentials securely.');
      const verified = this.readFyersSecureCredentials();
      if (!verified || Object.keys(credentials).some((key) => verified[key as keyof typeof verified] !== credentials[key as keyof typeof credentials])) {
        this.clearFyersSecureCredentials();
        throw new Error('Failed to verify encrypted FYERS credentials after saving.');
      }
    }

    const configPayload = { ...payload };
    for (const key of ['secretKey', 'secret_key', 'pin', 'totpKey', 'totp_key', 'accessToken', 'access_token']) {
      delete configPayload[key];
    }
    if (!this.port) {
      let lastError: string | null = null;
      const prevSaved = this.storage?.isStarted()
        ? ((this.storage.appStore.getSetting('provider_fyers_config').value as Record<string, unknown> | null) ?? {})
        : {};
      const rawAppId =
        typeof configPayload.appId === 'string' && configPayload.appId.trim() && !configPayload.appId.includes('*')
          ? configPayload.appId.trim()
          : typeof configPayload.app_id === 'string' && configPayload.app_id.trim() && !configPayload.app_id.includes('*')
            ? configPayload.app_id.trim()
            : typeof prevSaved.appId === 'string'
              ? prevSaved.appId.trim()
              : '';
      const appIdVal = normalizeFyersAppId(rawAppId);
      const fyersIdVal =
        typeof configPayload.fyersId === 'string' && configPayload.fyersId.trim()
          ? configPayload.fyersId.trim().toUpperCase()
          : typeof configPayload.fyers_id === 'string' && configPayload.fyers_id.trim()
            ? configPayload.fyers_id.trim().toUpperCase()
            : typeof prevSaved.fyersId === 'string'
              ? prevSaved.fyersId.trim().toUpperCase()
              : '';
      const redirectUriVal =
        typeof configPayload.redirectUri === 'string' && configPayload.redirectUri.trim()
          ? configPayload.redirectUri.trim()
          : typeof prevSaved.redirectUri === 'string'
            ? prevSaved.redirectUri.trim()
            : undefined;
      let tokenExpiresAt: string | null =
        typeof prevSaved.tokenExpiresAt === 'string' ? prevSaved.tokenExpiresAt : null;
      let totpCooldownUntilMs: number | null =
        typeof prevSaved.totpCooldownUntilMs === 'number' && prevSaved.totpCooldownUntilMs > Date.now()
          ? prevSaved.totpCooldownUntilMs
          : null;

      // Verify existing access token or generate a fresh v3 token automatically via TOTP
      const fyersAdapter = this.feedManager?.getFyersAdapter();
      const hasFullTotp = Boolean(
        appIdVal && fyersIdVal && credentials.secretKey && credentials.pin && credentials.totpKey,
      );
      const userProvidedManualToken = Boolean(readValue('accessToken', 'access_token'));
      if (fyersAdapter && appIdVal) {
        let tokenValid = false;
        if (credentials.accessToken) {
          const check = await fyersAdapter.verifyCredentials({
            appId: appIdVal,
            accessToken: credentials.accessToken,
          });
          tokenValid = check.success;
          if (tokenValid) {
            totpCooldownUntilMs = null;
            fyersAdapter.clearTotpCooldown();
            if (userProvidedManualToken) {
              tokenExpiresAt = computeNextFyersTokenExpiryIso();
            }
          } else if (!tokenValid && !hasFullTotp) {
            lastError = check.message;
          }
        }
        if (!tokenValid && hasFullTotp) {
          const totpRes = await fyersAdapter.generateAccessTokenWithTotp({
            appId: appIdVal,
            secretKey: credentials.secretKey,
            fyersId: fyersIdVal,
            pin: credentials.pin,
            totpKey: credentials.totpKey,
            redirectUri: redirectUriVal,
            source: 'manual',
          });
          if (totpRes.success && totpRes.accessToken) {
            credentials.accessToken = totpRes.accessToken;
            tokenExpiresAt = computeNextFyersTokenExpiryIso();
            totpCooldownUntilMs = null;
            if (safeStorage.isEncryptionAvailable()) {
              this.saveFyersSecureCredentials(credentials);
            }
            lastError = null;
          } else {
            lastError = totpRes.message;
            if (totpRes.rateLimitedUntilMs) {
              totpCooldownUntilMs = totpRes.rateLimitedUntilMs;
            }
          }
        }
      }

      if (this.storage?.isStarted()) {
        this.storage.appStore.saveSetting(
          'provider_fyers_config',
          {
            ...prevSaved,
            ...configPayload,
            appId: appIdVal,
            fyersId: fyersIdVal,
            ...(redirectUriVal ? { redirectUri: redirectUriVal } : {}),
            tokenExpiresAt,
            totpCooldownUntilMs,
            lastError,
            enabled: true,
          },
          'providers',
        );
      }
      this.fyersSyncState = lastError ? 'FAILED' : 'SUCCESS';
      this.fyersSyncRetryCount = 0;
      return this.buildLocalFyersConfigView();
    }
    if (hasCredentialInput) {
      await this.authenticatedPost('/api/v1/providers/fyers/runtime-credentials', credentials);
      this.fyersSyncState = 'SUCCESS';
      this.fyersSyncRetryCount = 0;
    }
    const result = await this.authenticatedPost<Record<string, unknown>>('/api/v1/providers/fyers/config', configPayload);
    await this.syncActiveFyersSessionToVault();
    return result;
  }

  public async testFyersConnection(payload?: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.port) {
      const creds = this.readFyersSecureCredentials();
      const saved = this.storage?.isStarted()
        ? (this.storage.appStore.getSetting('provider_fyers_config').value as Record<string, unknown> | null)
        : null;
      const pickStr = (payloadKeys: string[], fallback?: string | null): string => {
        for (const k of payloadKeys) {
          const v = payload?.[k];
          if (typeof v === 'string' && v.trim() && !v.trim().startsWith('*')) return v.trim();
        }
        return (fallback ?? '').trim();
      };
      const appId = normalizeFyersAppId(pickStr(['appId', 'app_id'], typeof saved?.appId === 'string' ? saved.appId : ''));
      const fyersId = pickStr(['fyersId', 'fyers_id'], typeof saved?.fyersId === 'string' ? saved.fyersId : '').toUpperCase();
      const secretKey = pickStr(['secretKey', 'secret_key'], creds?.secretKey);
      const pin = pickStr(['pin'], creds?.pin);
      const totpKey = pickStr(['totpKey', 'totp_key'], creds?.totpKey);
      const redirectUri = pickStr(['redirectUri', 'redirect_uri'], typeof saved?.redirectUri === 'string' ? saved.redirectUri : '');
      let accessToken = pickStr(['accessToken', 'access_token'], creds?.accessToken);

      const fyersAdapter = this.feedManager?.getFyersAdapter();
      if (!fyersAdapter) {
        return {
          success: false,
          authenticated: false,
          mode: 'fyers_public_fallback',
          message: 'FYERS market adapter is not initialized yet.',
        };
      }

      // If no manual accessToken, generate one live via FYERS API v3 automated TOTP login
      if (!accessToken && appId && fyersId && secretKey && pin && totpKey) {
        const totpRes = await fyersAdapter.generateAccessTokenWithTotp({
          appId,
          secretKey,
          fyersId,
          pin,
          totpKey,
          redirectUri: redirectUri || undefined,
          source: 'manual',
        });
        if (!totpRes.success || !totpRes.accessToken) {
          if (totpRes.rateLimitedUntilMs && this.storage?.isStarted()) {
            this.storage.appStore.saveSetting(
              'provider_fyers_config',
              {
                ...(saved || {}),
                appId,
                fyersId,
                totpCooldownUntilMs: totpRes.rateLimitedUntilMs,
                lastError: totpRes.message,
              },
              'providers',
            );
          }
          return {
            success: false,
            authenticated: false,
            mode: 'fyers_totp_failed',
            message: totpRes.message,
            error: totpRes.error,
          };
        }
        accessToken = totpRes.accessToken;
        // Persist generated token & credentials immediately so live feeds & future restarts stay connected
        if (safeStorage.isEncryptionAvailable()) {
          this.saveFyersSecureCredentials({
            secretKey,
            pin,
            totpKey,
            accessToken,
          });
        }
        if (this.storage?.isStarted()) {
          this.storage.appStore.saveSetting(
            'provider_fyers_config',
            {
              ...(saved || {}),
              appId,
              fyersId,
              ...(redirectUri ? { redirectUri } : {}),
              tokenExpiresAt: computeNextFyersTokenExpiryIso(),
              totpCooldownUntilMs: null,
              lastError: null,
              enabled: true,
            },
            'providers',
          );
        }
      }

      if (appId && accessToken) {
        const verified = await fyersAdapter.verifyCredentials({ appId, accessToken });
        if (verified.success) {
          fyersAdapter.clearTotpCooldown();
          if (this.storage?.isStarted()) {
            this.storage.appStore.saveSetting(
              'provider_fyers_config',
              {
                ...(saved || {}),
                appId,
                ...(fyersId ? { fyersId } : {}),
                ...(redirectUri ? { redirectUri } : {}),
                tokenExpiresAt: computeNextFyersTokenExpiryIso(),
                totpCooldownUntilMs: null,
                lastError: null,
                enabled: true,
              },
              'providers',
            );
          }
          return {
            ...verified,
            mode: 'fyers_rest_v3',
          };
        }
        if (!fyersId || !secretKey || !pin || !totpKey) {
          return {
            ...verified,
            mode: 'fyers_rest_v3',
          };
        }
        // Stored token expired — regenerate fresh token via TOTP and re-verify
        const refreshed = await fyersAdapter.generateAccessTokenWithTotp({
          appId,
          secretKey,
          fyersId,
          pin,
          totpKey,
          redirectUri: redirectUri || undefined,
          source: 'manual',
        });
        if (refreshed.success && refreshed.accessToken) {
          accessToken = refreshed.accessToken;
          if (safeStorage.isEncryptionAvailable()) {
            this.saveFyersSecureCredentials({ secretKey, pin, totpKey, accessToken });
          }
          if (this.storage?.isStarted()) {
            this.storage.appStore.saveSetting(
              'provider_fyers_config',
              {
                ...(saved || {}),
                appId,
                fyersId,
                ...(redirectUri ? { redirectUri } : {}),
                tokenExpiresAt: computeNextFyersTokenExpiryIso(),
                totpCooldownUntilMs: null,
                lastError: null,
                enabled: true,
              },
              'providers',
            );
          }
          const reVerified = await fyersAdapter.verifyCredentials({ appId, accessToken });
          return { ...reVerified, mode: 'fyers_rest_v3' };
        }
        if (refreshed.rateLimitedUntilMs && this.storage?.isStarted()) {
          this.storage.appStore.saveSetting(
            'provider_fyers_config',
            {
              ...(saved || {}),
              appId,
              fyersId,
              totpCooldownUntilMs: refreshed.rateLimitedUntilMs,
              lastError: refreshed.message,
            },
            'providers',
          );
        }
        return {
          success: false,
          authenticated: false,
          mode: 'fyers_totp_failed',
          message: refreshed.message,
          error: refreshed.error,
        };
      }
      return {
        success: false,
        authenticated: false,
        mode: 'fyers_public_fallback',
        message:
          'Enter App ID + FYERS ID + Secret Key + PIN + TOTP 2FA Key (for Auto-TOTP) OR App ID + Direct Access Token.',
      };
    }
    const cleanedPayload = { ...(payload || {}) };
    for (const key of ['secretKey', 'secret_key', 'pin', 'totpKey', 'totp_key', 'accessToken', 'access_token']) {
      const value = cleanedPayload[key];
      if (typeof value === 'string' && (!value.trim() || value.trim().startsWith('*'))) delete cleanedPayload[key];
    }
    const result = await this.authenticatedPost<Record<string, unknown>>('/api/v1/providers/fyers/test', cleanedPayload);
    if (result?.success) {
      await this.syncActiveFyersSessionToVault();
    }
    return result;
  }

  public async searchFyersOptions(params?: {
    search?: string;
    underlying?: string;
    limit?: number;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      const fyersAdapter = this.feedManager?.getFyersAdapter();
      if (!fyersAdapter) {
        return { totalMatches: 0, count: 0, totalCatalog: 0, instruments: [] };
      }
      return await fyersAdapter.searchOptions(params);
    }
    const query = new URLSearchParams();
    if (params?.search) {
      query.set('search', params.search);
    }
    if (params?.underlying) {
      query.set('underlying', params.underlying);
    }
    if (typeof params?.limit === 'number' && Number.isFinite(params.limit)) {
      query.set('limit', String(Math.max(1, Math.min(250, Math.floor(params.limit)))));
    }
    const qs = query.toString();
    return this.authenticatedGet<Record<string, unknown>>(
      `/api/v1/fyers/options/search${qs ? `?${qs}` : ''}`,
    );
  }

  private async exchangeFyersAuthCode(params: {
    authCode: string;
    appId: string;
    secretKey: string;
    fyersId: string;
    pin: string;
    totpKey: string;
    redirectUri: string;
    saved: Record<string, unknown> | null;
  }): Promise<Record<string, unknown>> {
    const { authCode, appId, secretKey, fyersId, pin, totpKey, redirectUri, saved } = params;
    try {
      const appIdHash = crypto
        .createHash('sha256')
        .update(`${appId}:${secretKey}`, 'utf8')
        .digest('hex');
      const resp = await fetch('https://api-t1.fyers.in/api/v3/validate-authcode', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({
          grant_type: 'authorization_code',
          appIdHash,
          code: authCode,
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        s?: string;
        access_token?: string;
        message?: string;
      };
      const accessToken = typeof json.access_token === 'string' ? json.access_token.trim() : '';
      if (!resp.ok || !accessToken) {
        const msg =
          json.message ||
          `FYERS token exchange failed (HTTP ${resp.status}). Verify App Secret Key & make sure auth_code is fresh (codes expire in ~2 min).`;
        return {
          success: false,
          authenticated: false,
          mode: 'fyers_browser_oauth_v3',
          message: msg,
          error: msg,
        };
      }

      if (safeStorage.isEncryptionAvailable()) {
        this.saveFyersSecureCredentials({
          secretKey,
          pin,
          totpKey,
          accessToken,
        });
      }
      const fyersAdapter = this.feedManager?.getFyersAdapter();
      fyersAdapter?.clearTotpCooldown();
      this.pendingFyersOAuthState = null;

      const tokenExpiresAt = computeNextFyersTokenExpiryIso();
      if (this.storage?.isStarted()) {
        this.storage.appStore.saveSetting(
          'provider_fyers_config',
          {
            ...(saved || {}),
            appId,
            ...(fyersId ? { fyersId } : {}),
            redirectUri,
            tokenExpiresAt,
            totpCooldownUntilMs: null,
            lastError: null,
            enabled: true,
          },
          'providers',
        );
      }

      if (fyersAdapter) {
        const verified = await fyersAdapter.verifyCredentials({ appId, accessToken });
        logDesktopEvent('fyers_browser_oauth_connected', verified.message, 'INFO');
        return {
          ...verified,
          tokenExpiresAt,
          mode: 'fyers_browser_oauth_v3',
        };
      }

      return {
        success: true,
        authenticated: true,
        tokenExpiresAt,
        mode: 'fyers_browser_oauth_v3',
        message: 'FYERS API v3 connected via official Browser Login.',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        authenticated: false,
        mode: 'fyers_browser_oauth_v3',
        message: `FYERS token exchange failed: ${msg}`,
        error: msg,
      };
    }
  }

  public async startFyersBrowserLogin(payload?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const creds = this.readFyersSecureCredentials();
    const saved = this.storage?.isStarted()
      ? (this.storage.appStore.getSetting('provider_fyers_config').value as Record<string, unknown> | null)
      : null;
    const pickStr = (payloadKeys: string[], fallback?: string | null): string => {
      for (const k of payloadKeys) {
        const v = payload?.[k];
        if (typeof v === 'string' && v.trim() && !v.trim().startsWith('*')) return v.trim();
      }
      return (fallback ?? '').trim();
    };
    const appId = normalizeFyersAppId(
      pickStr(['appId', 'app_id'], typeof saved?.appId === 'string' ? saved.appId : ''),
    );
    const fyersId = pickStr(['fyersId', 'fyers_id'], typeof saved?.fyersId === 'string' ? saved.fyersId : '').toUpperCase();
    const secretKey = pickStr(['secretKey', 'secret_key'], creds?.secretKey);
    const pin = pickStr(['pin'], creds?.pin);
    const totpKey = pickStr(['totpKey', 'totp_key'], creds?.totpKey);
    const redirectUri =
      pickStr(['redirectUri', 'redirect_uri'], typeof saved?.redirectUri === 'string' ? saved.redirectUri : '') ||
      'https://trade.fyers.in/api-login/redirect-uri/index.html';

    if (!appId || !secretKey) {
      return {
        success: false,
        authenticated: false,
        message: 'App ID and App Secret Key are required for FYERS Browser Login.',
        error: 'MISSING_APP_CREDENTIALS',
      };
    }

    // RFC 8252 Native App OAuth: always use the user's real external browser (Chrome/Edge)
    // so Cloudflare Turnstile & FYERS SSO run natively without embedded WebView blocks.
    let isLoopbackRedirect = false;
    try {
      const parsedRedirect = new URL(redirectUri);
      isLoopbackRedirect =
        parsedRedirect.protocol === 'http:' &&
        (parsedRedirect.hostname === '127.0.0.1' || parsedRedirect.hostname === 'localhost');
    } catch {
      isLoopbackRedirect = false;
    }

    if (isLoopbackRedirect) {
      try {
        const callbackPayload = await runBrowserOAuthFlow({
          broker: 'FYERS',
          preferredRedirectUri: redirectUri,
          buildAuthUrl: (resolvedRedirect, state) => {
            const u = new URL('https://api-t1.fyers.in/api/v3/generate-authcode');
            u.searchParams.set('client_id', appId);
            u.searchParams.set('redirect_uri', resolvedRedirect);
            u.searchParams.set('response_type', 'code');
            u.searchParams.set('state', state);
            return u.toString();
          },
        });
        if (callbackPayload.error) {
          return {
            success: false,
            authenticated: false,
            mode: 'fyers_browser_oauth_v3',
            message: `FYERS Browser Login failed: ${callbackPayload.error}`,
            error: callbackPayload.error,
          };
        }
        if (!callbackPayload.authCode) {
          return {
            success: false,
            authenticated: false,
            mode: 'fyers_browser_oauth_v3',
            message: 'FYERS callback did not include an auth_code.',
            error: 'MISSING_AUTH_CODE',
          };
        }
        return await this.exchangeFyersAuthCode({
          authCode: callbackPayload.authCode,
          appId,
          secretKey,
          fyersId,
          pin,
          totpKey,
          redirectUri,
          saved,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          success: false,
          authenticated: false,
          mode: 'fyers_browser_oauth_v3',
          message: msg,
          error: msg,
        };
      }
    }

    // External Redirect URI (e.g. https://trade.fyers.in/api-login/redirect-uri/index.html):
    // Open official FYERS login page in Chrome/Edge and let the user paste the redirected URL or auth_code.
    const stateNonce = crypto.randomBytes(16).toString('hex');
    this.pendingFyersOAuthState = stateNonce;
    const authUrl = new URL('https://api-t1.fyers.in/api/v3/generate-authcode');
    authUrl.searchParams.set('client_id', appId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('state', stateNonce);

    try {
      await shell.openExternal(authUrl.toString(), { activate: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        authenticated: false,
        mode: 'fyers_browser_oauth_v3',
        message: `Could not open system browser: ${msg}`,
        error: msg,
      };
    }

    return {
      success: true,
      authenticated: false,
      pendingAuthCode: true,
      authUrl: authUrl.toString(),
      mode: 'fyers_browser_oauth_v3',
      message:
        'Official FYERS login aapke system browser (Chrome/Edge) me open ho gaya hai. Login complete hone ke baad browser address bar ka Redirect URL (ya auth_code) copy karke niche paste karein.',
    };
  }

  public async completeFyersAuthCode(payload?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const creds = this.readFyersSecureCredentials();
    const saved = this.storage?.isStarted()
      ? (this.storage.appStore.getSetting('provider_fyers_config').value as Record<string, unknown> | null)
      : null;
    const pickStr = (payloadKeys: string[], fallback?: string | null): string => {
      for (const k of payloadKeys) {
        const v = payload?.[k];
        if (typeof v === 'string' && v.trim() && !v.trim().startsWith('*')) return v.trim();
      }
      return (fallback ?? '').trim();
    };
    const rawInput = pickStr(['authCodeOrUrl', 'authCode', 'auth_code', 'redirectUrl', 'url']);
    const appId = normalizeFyersAppId(
      pickStr(['appId', 'app_id'], typeof saved?.appId === 'string' ? saved.appId : ''),
    );
    const fyersId = pickStr(['fyersId', 'fyers_id'], typeof saved?.fyersId === 'string' ? saved.fyersId : '').toUpperCase();
    const secretKey = pickStr(['secretKey', 'secret_key'], creds?.secretKey);
    const pin = pickStr(['pin'], creds?.pin);
    const totpKey = pickStr(['totpKey', 'totp_key'], creds?.totpKey);
    const redirectUri =
      pickStr(['redirectUri', 'redirect_uri'], typeof saved?.redirectUri === 'string' ? saved.redirectUri : '') ||
      'https://trade.fyers.in/api-login/redirect-uri/index.html';

    if (!appId || !secretKey) {
      return {
        success: false,
        authenticated: false,
        message: 'App ID and App Secret Key are required to complete FYERS login.',
        error: 'MISSING_APP_CREDENTIALS',
      };
    }
    if (!rawInput) {
      return {
        success: false,
        authenticated: false,
        message: 'Browser Redirect URL ya auth_code paste karein.',
        error: 'MISSING_AUTH_CODE',
      };
    }

    if (rawInput.includes('/generate-authcode') && !rawInput.includes('auth_code=')) {
      return {
        success: false,
        authenticated: false,
        message:
          'Yeh FYERS Login URL hai (auth_code nahi). Is URL ko pehle browser (ya Mobile Hotspot/4G) me open karke login karein — login ke baad redirect hone par address bar me jo naya URL aayega (jisme auth_code=... hoga) woh yahan paste karein.',
        error: 'LOGIN_URL_PASTED_INSTEAD_OF_REDIRECT',
      };
    }

    let authCode = rawInput.trim();
    if (authCode.includes('://') || authCode.includes('auth_code=')) {
      try {
        const candidateUrl = authCode.includes('://') ? authCode : `https://redirect.local/?${authCode.replace(/^\?/, '')}`;
        const parsed = new URL(candidateUrl);
        const extracted = parsed.searchParams.get('auth_code')?.trim();
        const returnedState = parsed.searchParams.get('state')?.trim();
        if (this.pendingFyersOAuthState && returnedState && returnedState !== this.pendingFyersOAuthState) {
          return {
            success: false,
            authenticated: false,
            message: 'OAuth state mismatch — please click "Login via FYERS Browser" again and paste the fresh redirect URL.',
            error: 'OAUTH_STATE_MISMATCH',
          };
        }
        if (extracted) {
          authCode = extracted;
        }
      } catch {
        const match = rawInput.match(/[?&]auth_code=([^&#\s]+)/i);
        if (match?.[1]) {
          authCode = decodeURIComponent(match[1]);
        }
      }
    }

    if (!authCode || authCode.length < 16 || authCode.startsWith('http')) {
      return {
        success: false,
        authenticated: false,
        message: 'Valid auth_code nahi mila. Login complete hone ke baad browser address bar se pura Redirect URL (jisme auth_code=... ho) copy karke paste karein.',
        error: 'INVALID_AUTH_CODE',
      };
    }

    return await this.exchangeFyersAuthCode({
      authCode,
      appId,
      secretKey,
      fyersId,
      pin,
      totpKey,
      redirectUri,
      saved,
    });
  }

  public async disconnectFyers(): Promise<Record<string, unknown>> {
    if (!this.port) {
      const deleted = this.clearFyersSecureCredentials();
      if (!deleted.success) throw new Error(`Encrypted credentials could not be removed: ${deleted.error}`);
      this.feedManager?.getFyersAdapter()?.clearTotpCooldown();
      this.feedManager?.getFyersAdapter()?.clearRuntimeCaches();
      this.optionChainService?.clearCache();
      if (this.storage?.isStarted()) {
        this.storage.appStore.saveSetting('provider_fyers_config', { enabled: false }, 'providers');
      }
      this.fyersSyncState = 'IDLE';
      this.fyersSyncRetryCount = 0;
      return this.buildLocalFyersConfigView();
    }
    const result = await this.authenticatedPost<Record<string, unknown>>('/api/v1/providers/fyers/disconnect', {});
    const deleted = this.clearFyersSecureCredentials();
    if (!deleted.success) throw new Error(`FYERS disconnected in backend, but encrypted credentials could not be removed: ${deleted.error}`);
    this.fyersSyncState = 'IDLE';
    this.fyersSyncRetryCount = 0;
    return result;
  }

  public async getCandles(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
    autoBackfill?: boolean;
    forceRefresh?: boolean;
    staleWhileRevalidate?: boolean;
    priority?: 'high' | 'low';
    ownerId?: string;
  }): Promise<{
    instrumentId: string;
    symbol: string;
    timeframe: string;
    count: number;
    candles: Array<{
      instrumentId?: string;
      symbol: string;
      provider?: string;
      productType?: string;
      timeframe: string;
      openTimeMs: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
      isComplete: boolean;
      source: string;
      ingestedAt: string;
    }>;
    gaps: Array<{
      id: number;
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      gapStartMs: number;
      gapEndMs: number;
      detectedAt: string;
      resolved: boolean;
      notes: string | null;
    }>;
    hasMoreBefore?: boolean;
    coverage?: Record<string, unknown>;
    error?: string;
    perf?: {
      path: 'SWR_CACHE' | 'CACHE_HIT' | 'COLD_NETWORK';
      cacheMs: number;
      reconcileMs: number;
      networkMs: number;
      totalMs: number;
    };
  }> {
    if (!this.port || this.usePlatformV2) {
      if (this.feedManager && this.storage?.isStarted()) {
        const res = await this.feedManager.getCandles(params);
        return {
          instrumentId: res.instrumentId,
          symbol: res.symbol,
          timeframe: res.timeframe,
          count: res.count,
          candles: res.candles.map((c) => ({
            instrumentId: c.instrumentId,
            symbol: c.symbol,
            provider: c.provider,
            productType: c.productType,
            timeframe: c.timeframe,
            openTimeMs: c.openTimeMs,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume: c.volume,
            ...(typeof c.buyVolume === 'number' ? { buyVolume: c.buyVolume } : {}),
            ...(typeof c.sellVolume === 'number' ? { sellVolume: c.sellVolume } : {}),
            ...(typeof c.tradeCount === 'number' ? { tradeCount: c.tradeCount } : {}),
            isComplete: c.isComplete,
            source: res.source,
            ingestedAt: new Date(c.updatedAtMs).toISOString(),
          })),
          gaps: [],
          hasMoreBefore: res.hasMoreBefore,
          ...(res.error ? { error: res.error } : {}),
          ...(res.perf ? { perf: res.perf } : {}),
        };
      }
      if (this.storage?.isStarted()) {
        const res = await this.storage.getCandles({
          instrumentId: params.instrumentId || params.symbol,
          symbol: params.symbol,
          timeframe: params.timeframe,
          limit: params.limit,
          startTimeMs: params.startTimeMs,
          endTimeMs: params.endTimeMs,
        });
        return {
          instrumentId: params.instrumentId || params.symbol,
          symbol: params.symbol,
          timeframe: params.timeframe,
          count: res.candles.length,
          candles: res.candles.map((c) => ({
            instrumentId: c.instrumentId,
            symbol: c.symbol,
            provider: c.provider,
            productType: c.productType,
            timeframe: c.timeframe,
            openTimeMs: c.openTimeMs,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume: c.volume,
            ...(typeof c.buyVolume === 'number' ? { buyVolume: c.buyVolume } : {}),
            ...(typeof c.sellVolume === 'number' ? { sellVolume: c.sellVolume } : {}),
            ...(typeof c.tradeCount === 'number' ? { tradeCount: c.tradeCount } : {}),
            isComplete: c.isComplete,
            source: res.source,
            ingestedAt: new Date(c.updatedAtMs).toISOString(),
          })),
          gaps: [],
        };
      }
      return {
        instrumentId: params.instrumentId || params.symbol,
        symbol: params.symbol,
        timeframe: params.timeframe,
        count: 0,
        candles: [],
        gaps: [],
      };
    }
    const query = new URLSearchParams({
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: String(params.limit ?? 500),
      autoBackfill: String(params.autoBackfill ?? true),
    });
    if (params.instrumentId) {
      query.set('instrumentId', params.instrumentId);
    }
    if (typeof params.startTimeMs === 'number' && params.startTimeMs > 0) {
      query.set('startTimeMs', String(params.startTimeMs));
    }
    if (typeof params.endTimeMs === 'number' && params.endTimeMs > 0) {
      query.set('endTimeMs', String(params.endTimeMs));
    }
    if (params.forceRefresh) {
      query.set('forceRefresh', 'true');
    }
    if (params.staleWhileRevalidate === false) {
      query.set('staleWhileRevalidate', 'false');
    }
    const resp = await this.authenticatedGet<{
      instrumentId: string;
      symbol: string;
      provider?: string;
      timeframe: string;
      count: number;
      candles: Array<{
        instrumentId?: string;
        symbol: string;
        provider?: string;
        productType?: string;
        timeframe: string;
        openTimeMs: number;
        open: number;
        high: number;
        low: number;
        close: number;
        volume: number;
        isComplete: boolean;
        source: string;
        ingestedAt: string;
      }>;
      gaps: Array<{
        id: number;
        instrumentId?: string;
        symbol: string;
        timeframe: string;
        gapStartMs: number;
        gapEndMs: number;
        detectedAt: string;
        resolved: boolean;
        notes: string | null;
      }>;
      hasMoreBefore?: boolean;
    coverage?: Record<string, unknown>;
    }>(`/api/v1/candles?${query.toString()}`);
    if (
      (params.instrumentId?.startsWith('FYERS:') || resp?.provider === 'FYERS') &&
      resp?.count > 0
    ) {
      void this.syncActiveFyersSessionToVault();
    }
    return resp;
  }

  public cancelPendingCandleLoads(ownerId: string): void {
    const cleanOwnerId = typeof ownerId === 'string' ? ownerId.trim() : '';
    if (!cleanOwnerId) return;
    this.feedManager?.cancelPendingCandleLoads(cleanOwnerId);
  }

  public async getFootprint(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.orderflowEngine && this.storage?.isStarted()) {
        return this.orderflowEngine.computeFootprint(params);
      }
      return {
        instrumentId: params.instrumentId || params.symbol,
        symbol: params.symbol,
        timeframe: params.timeframe,
        count: 0,
        candles: [],
        clusters: [],
        hasData: false,
        availability: { hasCapturedFootprint: false, capturedCandleCount: 0, capturedClusterCount: 0, recordedGaps: [] },
      };
    }
    const query = new URLSearchParams({
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: String(params.limit ?? 50),
    });
    if (params.instrumentId) {
      query.set('instrumentId', params.instrumentId);
    }
    if (typeof params.startTimeMs === 'number' && params.startTimeMs > 0) {
      query.set('startTimeMs', String(params.startTimeMs));
    }
    if (typeof params.endTimeMs === 'number' && params.endTimeMs > 0) {
      query.set('endTimeMs', String(params.endTimeMs));
    }
    return this.authenticatedGet(`/api/v1/footprint?${query.toString()}`);
  }

  public async getDeltaProfile(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    startTimeMs?: number;
    endTimeMs?: number;
    ticksPerRow?: number;
    limit?: number;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.orderflowEngine && this.storage?.isStarted()) {
        return this.orderflowEngine.computeDeltaProfile(params);
      }
      return {
        instrumentId: params.instrumentId || params.symbol,
        symbol: params.symbol,
        timeframe: params.timeframe,
        count: 0,
        rows: [],
        hasData: false,
      };
    }
    const query = new URLSearchParams({
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: String(params.limit ?? 500),
    });
    if (params.instrumentId) {
      query.set('instrumentId', params.instrumentId);
    }
    if (typeof params.startTimeMs === 'number' && params.startTimeMs > 0) {
      query.set('startTimeMs', String(params.startTimeMs));
    }
    if (typeof params.endTimeMs === 'number' && params.endTimeMs > 0) {
      query.set('endTimeMs', String(params.endTimeMs));
    }
    if (typeof params.ticksPerRow === 'number' && params.ticksPerRow > 0) {
      query.set('ticksPerRow', String(params.ticksPerRow));
    }
    return this.authenticatedGet(`/api/v1/delta-profile?${query.toString()}`);
  }

  public async getInnerFootprint(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.orderflowEngine && this.storage?.isStarted()) {
        return this.orderflowEngine.computeInnerFootprint(params);
      }
      return {
        instrumentId: params.instrumentId || params.symbol,
        symbol: params.symbol,
        timeframe: params.timeframe,
        count: 0,
        bars: [],
        candles: [],
        hasData: false,
        availability: { hasCapturedFootprint: false, capturedCandleCount: 0, capturedClusterCount: 0, recordedGaps: [] },
      };
    }
    const query = new URLSearchParams({
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: String(params.limit ?? 30),
    });
    if (params.instrumentId) {
      query.set('instrumentId', params.instrumentId);
    }
    if (typeof params.startTimeMs === 'number' && params.startTimeMs > 0) {
      query.set('startTimeMs', String(params.startTimeMs));
    }
    if (typeof params.endTimeMs === 'number' && params.endTimeMs > 0) {
      query.set('endTimeMs', String(params.endTimeMs));
    }
    return this.authenticatedGet(`/api/v1/footprint/inner?${query.toString()}`);
  }

  public async getLatestFootprint(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.orderflowEngine && this.storage?.isStarted()) {
        return this.orderflowEngine.getLatestFootprint(params);
      }
      return { instrumentId: params.instrumentId || params.symbol, symbol: params.symbol, timeframe: params.timeframe, available: false, candle: null };
    }
    const query = new URLSearchParams({
      symbol: params.symbol,
      timeframe: params.timeframe,
    });
    if (params.instrumentId) {
      query.set('instrumentId', params.instrumentId);
    }
    return this.authenticatedGet(`/api/v1/footprint/latest?${query.toString()}`);
  }

  public async getFootprintAvailability(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.orderflowEngine && this.storage?.isStarted()) {
        return this.orderflowEngine.getFootprintAvailability(params);
      }
      return {
        instrumentId: params.instrumentId || params.symbol,
        symbol: params.symbol,
        timeframe: params.timeframe,
        hasCapturedFootprint: false,
        capturedCandleCount: 0,
        capturedClusterCount: 0,
        recordedGaps: [],
      };
    }
    const query = new URLSearchParams({
      symbol: params.symbol,
      timeframe: params.timeframe,
    });
    if (params.instrumentId) {
      query.set('instrumentId', params.instrumentId);
    }
    if (typeof params.startTimeMs === 'number' && params.startTimeMs > 0) {
      query.set('startTimeMs', String(params.startTimeMs));
    }
    if (typeof params.endTimeMs === 'number' && params.endTimeMs > 0) {
      query.set('endTimeMs', String(params.endTimeMs));
    }
    return this.authenticatedGet(`/api/v1/footprint/availability?${query.toString()}`);
  }

  public async getVolumeProfile(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    limit?: number;
    rows?: number;
    valueAreaPercent?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.orderflowEngine && this.storage?.isStarted()) {
        return this.orderflowEngine.computeVolumeProfile(params);
      }
      return { instrumentId: params.instrumentId || params.symbol, symbol: params.symbol, timeframe: params.timeframe, rows: [], pocPrice: 0, vahPrice: 0, valPrice: 0, hasData: false };
    }
    const query = new URLSearchParams({
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: String(params.limit ?? 300),
      rows: String(params.rows ?? 70),
      valueAreaPercent: String(params.valueAreaPercent ?? 70),
    });
    if (params.instrumentId) {
      query.set('instrumentId', params.instrumentId);
    }
    if (typeof params.startTimeMs === 'number' && params.startTimeMs > 0) {
      query.set('startTimeMs', String(params.startTimeMs));
    }
    if (typeof params.endTimeMs === 'number' && params.endTimeMs > 0) {
      query.set('endTimeMs', String(params.endTimeMs));
    }
    return this.authenticatedGet(`/api/v1/volume-profile?${query.toString()}`);
  }

  public getLiveBatcherStats(): Record<string, unknown> | null {
    return this.liveBatcher ? this.liveBatcher.stats() : null;
  }

  public async compactAndArchiveStorage(options?: { pruneOlderThanDays?: number }): Promise<{
    exportedFiles: number;
    prunedRows: number;
    evictedQuotaFiles?: number;
    totalBytesAfter: number;
  }> {
    if (!this.storage?.isStarted()) {
      return { exportedFiles: 0, prunedRows: 0, evictedQuotaFiles: 0, totalBytesAfter: 0 };
    }
    return this.storage.compactAndArchiveStorage(options);
  }

  /**
   * Pulls the rolling 48-hour (2-day) OHLC hot buffer from the configured Cloudflare Worker
   * and permanently archives every candle into Desktop's Tier 3 DuckDB/Parquet database,
   * allowing Cloudflare D1 to safely purge bars older than 48h and remain within Free Tier!
   */
  public async archiveCloudHotBuffer(params: {
    workerUrl: string;
    targets: CloudArchiveSeriesTarget[];
  }): Promise<CloudArchiveRunSummary> {
    if (!this.storage?.isStarted()) {
      return {
        ok: false,
        totalFetched: 0,
        totalArchived: 0,
        seriesResults: [],
        errors: ['Local DuckDB storage engine is not started.'],
      };
    }
    const marketStore = this.storage.marketStore;
    return archiveCloudHotBufferToLocalDb({
      workerUrl: params.workerUrl,
      targets: params.targets,
      sink: {
        upsertCandlesBatch: (rows) => marketStore.upsertCandlesBatch(rows),
        getLatestCandleOpenTimeMs: async (instrumentId, timeframe) => {
          const latest = await marketStore.queryCandles({
            instrumentId,
            timeframe,
            limit: 1,
          });
          return latest.length > 0 ? latest[latest.length - 1].openTimeMs : null;
        },
        getCandlesInRange: (instrumentId, timeframe, startTimeMs, endTimeMs) =>
          marketStore.queryCandles({
            instrumentId,
            timeframe,
            startTimeMs,
            endTimeMs,
            limit: 5_000,
          }),
      },
    });
  }

  public async getStorageInventory(limit = 200) {
    if (!this.storage?.isStarted()) return null;
    return this.storage.getStorageInventoryReport(limit);
  }

  public async setStorageQuotaGb(quotaGb: number) {
    if (!this.storage?.isStarted()) {
      const fixedBytes = 30 * 1024 * 1024 * 1024;
      return {
        quotaGb: 30,
        quotaBytes: fixedBytes,
        enforcement: {
          enforced: false,
          quotaBytes: fixedBytes,
          evictedFiles: 0,
          bytesFreed: 0,
          totalBytesBefore: 0,
          totalBytesAfter: 0,
        },
      };
    }
    return this.storage.setStorageQuotaGb(quotaGb);
  }

  public async purgeInstrumentCache(instrumentId: string) {
    if (!this.storage?.isStarted()) {
      return {
        instrumentId: instrumentId.trim().toUpperCase(),
        deletedCandleRows: 0,
        deletedTickRows: 0,
        deletedLargeOrderRows: 0,
        deletedFootprintRows: 0,
        deletedParquetFiles: 0,
        bytesFreed: 0,
      };
    }
    const res = await this.storage.purgeInstrumentCache(instrumentId);
    this.orderflowEngine?.clearPersistedClusterKeys(res.instrumentId);
    return res;
  }

  public createVerifiedWorkspaceBackup() {
    if (!this.storage?.isStarted()) {
      return {
        success: false,
        backupPath: null,
        sizeBytes: 0,
        backupCount: 0,
        createdAtMs: Date.now(),
        error: 'Storage engine not started',
      };
    }
    return this.storage.createVerifiedWorkspaceBackup(5);
  }

  public async clearFootprintClusters(instrumentId?: string): Promise<{ deletedRows: number }> {
    if (!this.storage?.isStarted()) {
      return { deletedRows: 0 };
    }
    const deletedRows = await this.storage.clearFootprintClusters(instrumentId);
    this.orderflowEngine?.clearPersistedClusterKeys(instrumentId);
    return { deletedRows };
  }

  public async forceReconnectFeeds(): Promise<{ polledCount: number }> {
    if (!this.feedManager) return { polledCount: 0 };
    const polledCount = await this.feedManager.handleNetworkResume('manual_ws_reconnect');
    return { polledCount };
  }

  public async getDiagnostics(): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.storage?.isStarted()) {
        const telemetry = await this.storage.getTelemetry();
        return {
          mode: 'local_3tier_storage',
          ...telemetry,
          liveBatcher: this.liveBatcher?.stats() ?? null,
          feeds: this.feedManager?.getProvidersStatus() ?? null,
        };
      }
      return { mode: 'standalone_frontend', count: 0, instruments: [] };
    }
    if (this.usePlatformV2 && this.port) {
      const [hResp, mResp] = await Promise.all([
        this.fetchWithTimeout(`http://127.0.0.1:${this.port}/api/v2/health`, { method: 'GET' }),
        this.fetchWithTimeout(`http://127.0.0.1:${this.port}/api/v2/metrics`, { method: 'GET' }),
      ]);
      const health = hResp.ok ? await hResp.json() : {};
      const metrics = mResp.ok ? await mResp.json() : {};
      return { mode: 'platform_v2', health, metrics };
    }
    return this.authenticatedGet('/api/v1/diagnostics');
  }

  public async getStreamStatus(): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.feedManager) {
        return this.feedManager.getStreamStatus();
      }
      return {
        state: 'LOCAL_STORAGE',
        connected: true,
        subscriptions: this.rendererLeaseOwners.size,
        activeViewTimeframes: {},
        tradeStats: {},
      };
    }
    return this.authenticatedGet('/api/v1/stream/status');
  }

  public async getStreamLeases(): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.feedManager) {
        return this.feedManager.getStreamLeases();
      }
      return { leases: Array.from(this.rendererLeaseOwners).map((ownerId) => ({ ownerId })) };
    }
    return this.authenticatedGet('/api/v1/stream/leases');
  }

  public async subscribeStream(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    exclusiveView?: boolean;
    autoBackfill?: boolean;
    ownerId?: string;
    streamType?: string;
    reason?: string;
  }): Promise<Record<string, unknown>> {
    if (params.ownerId) {
      this.rendererLeaseOwners.add(params.ownerId);
    }
    if (!this.port) {
      if (this.feedManager) {
        return this.feedManager.subscribe(params);
      }
      return { status: 'OK', mode: 'local_storage', instrumentId: params.instrumentId || params.symbol, timeframe: params.timeframe };
    }
    const res = await this.authenticatedPost<Record<string, unknown>>('/api/v1/stream/subscribe', params);
    if (params.instrumentId?.startsWith('FYERS:') || res?.provider === 'FYERS') {
      void this.syncActiveFyersSessionToVault();
    }
    return res;
  }

  public async unsubscribeStream(params: {
    instrumentId: string;
    timeframe?: string;
    ownerId?: string;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.feedManager) {
        return this.feedManager.unsubscribe(params);
      }
      return { status: 'OK', instrumentId: params.instrumentId };
    }
    return this.authenticatedPost('/api/v1/stream/unsubscribe', params);
  }

  public async releaseOwnerLeases(params: {
    ownerId: string;
    instrumentId?: string;
    timeframe?: string;
  }): Promise<Record<string, unknown>> {
    if (!params.instrumentId && !params.timeframe) {
      this.rendererLeaseOwners.delete(params.ownerId);
    }
    if (!this.port) {
      if (this.feedManager) {
        return this.feedManager.releaseOwnerLeases(params);
      }
      return { status: 'OK', ownerId: params.ownerId };
    }
    return this.authenticatedPost('/api/v1/stream/release-owner', params);
  }

  public async releaseAllRendererLeases(): Promise<void> {
    const owners = Array.from(this.rendererLeaseOwners);
    this.rendererLeaseOwners.clear();
    if (!this.port) {
      this.liveBatcher?.clearPending();
      this.feedManager?.releaseAllLeases();
      return;
    }
    await Promise.allSettled(
      owners.map((ownerId) =>
        this.authenticatedPost('/api/v1/stream/release-owner', { ownerId }),
      ),
    );
  }

  public async handleConnectionResume(
    reason = 'power_resume',
  ): Promise<{ ok: boolean; polledLeases: number }> {
    if (this.feedManager && this.storage?.isStarted()) {
      const polledLeases = await this.feedManager.handleNetworkResume(reason);
      this.forexBootstrapSync?.triggerDeltaCatchUp();
      return { ok: true, polledLeases };
    }
    return { ok: false, polledLeases: 0 };
  }

  /**
   * Soft memory-pressure mitigation triggered by RuntimeHealthWatchdog before OOM:
   * flushes pending buffers, runs passive WAL checkpoints, and trims hot caches cleanly.
   */
  public async handleMemoryPressure(): Promise<void> {
    if (!this.storage?.isStarted()) return;
    try {
      await this.storage.flushWriteBuffer();
    } catch {
      // Non-fatal
    }
    try {
      this.storage.appStore.checkpointPassive();
      await this.storage.marketStore.checkpoint();
    } catch {
      // Non-fatal
    }
    try {
      this.storage.resetHotCache();
    } catch {
      // Non-fatal
    }
  }

  public async getOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
    aggregationStep?: number;
    forceRefresh?: boolean;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.feedManager) {
        return (await this.feedManager.getOrderBook(params)) as unknown as Record<string, unknown>;
      }
      return {
        instrumentId: params.instrumentId || params.symbol,
        symbol: params.symbol,
        status: 'UNAVAILABLE',
        bids: [],
        asks: [],
        bestBid: null,
        bestAsk: null,
        spread: null,
        spreadPct: null,
        midpoint: null,
        totalBidQty: 0,
        totalAskQty: 0,
        timestampMs: Date.now(),
        metrics: { snapshotCount: 0, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
      };
    }
    const query = new URLSearchParams({
      symbol: params.symbol,
      depth: String(params.depth ?? 50),
      aggregationStep: String(params.aggregationStep ?? 0),
      forceRefresh: String(Boolean(params.forceRefresh)),
    });
    if (params.instrumentId) {
      query.set('instrumentId', params.instrumentId);
    }
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/orderbook?${query.toString()}`);
  }

  public async getOrderBookHistory(params: {
    instrumentId: string;
    startTimeMs?: number;
    endTimeMs?: number;
    limit?: number;
  }): Promise<StoredDepthSnapshot[]> {
    if (!this.storage?.isStarted()) return [];
    return this.storage.getDepthSnapshots(params);
  }

  public async resyncOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
    aggregationStep?: number;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.feedManager) {
        return (await this.feedManager.resyncOrderBook(params)) as unknown as Record<string, unknown>;
      }
      return {
        status: 'UNAVAILABLE',
        instrumentId: params.instrumentId || params.symbol,
        symbol: params.symbol,
        bids: [],
        asks: [],
        bestBid: null,
        bestAsk: null,
        spread: null,
        spreadPct: null,
        midpoint: null,
        totalBidQty: 0,
        totalAskQty: 0,
        metrics: { snapshotCount: 0, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
      };
    }
    return this.authenticatedPost<Record<string, unknown>>('/api/v1/orderbook/resync', params);
  }

  public async getTimeSales(params: {
    instrumentId?: string;
    symbol: string;
    limit?: number;
    seedRecent?: boolean;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.feedManager && this.storage?.isStarted()) {
        return this.feedManager.getTimeSales(params);
      }
      if (this.storage?.isStarted()) {
        const targetInstId = params.instrumentId || params.symbol;
        const res = await this.storage.getTimeSales({
          instrumentId: targetInstId,
          limit: params.limit ?? 100,
          startTimeMs: params.startTimeMs,
          endTimeMs: params.endTimeMs,
        });
        const receiveNowMs = Date.now();
        const inferredProvider =
          res.ticks[0]?.provider ??
          (targetInstId.includes(':') ? targetInstId.split(':')[0] : 'LOCAL');
        const upperId = targetInstId.toUpperCase();
        const inferredProductType = upperId.includes(':FUTURES:') || inferredProvider.toUpperCase().includes('FUTURES')
          ? 'FUTURES'
          : upperId.includes(':OPTIONS:')
            ? 'OPTIONS'
            : upperId.includes(':STOCK:')
              ? 'STOCK'
              : 'SPOT';
        const trades = res.ticks
          .filter((t) => t && Number.isFinite(Number(t.price)) && Number.isFinite(Number(t.qty)))
          .map((t) => ({
            tradeId: t.tradeId,
            hasExplicitTradeId: true,
            instrumentId: t.instrumentId || targetInstId,
            symbol: t.symbol || params.symbol,
            provider: t.provider || inferredProvider,
            productType: inferredProductType,
            price: Number(t.price),
            quantity: Number(t.qty),
            timestampMs: Number(t.timestampMs) || receiveNowMs,
            receiveTimestampMs: receiveNowMs,
            aggressorSide: t.side === 'BUY' || t.side === 'SELL' ? t.side : 'UNCLASSIFIED',
            isOutOfOrder: false,
            isDelayed: false,
            source: res.source,
          }));
        return {
          instrumentId: targetInstId,
          symbol: params.symbol,
          provider: inferredProvider,
          productType: inferredProductType,
          available: true,
          reason: null,
          count: trades.length,
          source: res.source,
          trades,
        };
      }
      return {
        instrumentId: params.instrumentId || params.symbol,
        symbol: params.symbol,
        provider: 'LOCAL',
        productType: 'SPOT',
        available: false,
        reason: 'Storage not started',
        count: 0,
        trades: [],
      };
    }
    const query = new URLSearchParams({
      symbol: params.symbol,
      limit: String(params.limit ?? 100),
      seedRecent: String(params.seedRecent !== false),
    });
    if (params.instrumentId) {
      query.set('instrumentId', params.instrumentId);
    }
    if (params.startTimeMs) query.set('startTimeMs', String(params.startTimeMs));
    if (params.endTimeMs) query.set('endTimeMs', String(params.endTimeMs));
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/timesales?${query.toString()}`);
  }

  private getOrCreateOptionChainService(): OptionChainService {
    if (!this.optionChainService) {
      this.optionChainService = new OptionChainService({
        centralCloudWorkerUrl: 'https://insiderview-cloud-sync.insiderview-app.workers.dev',
        getFyersCredentials: () => {
          const creds = this.readFyersSecureCredentials();
          const saved = this.storage?.isStarted()
            ? (this.storage.appStore.getSetting('provider_fyers_config').value as Record<string, unknown> | null)
            : null;
          const appId = normalizeFyersAppId(typeof saved?.appId === 'string' ? saved.appId : '');
          const accessToken = creds?.accessToken?.trim() ?? '';
          if (!appId || !accessToken) return null;
          return {
            appId,
            accessToken,
            fyersId: typeof saved?.fyersId === 'string' ? saved.fyersId.trim() : undefined,
            secretKey: creds?.secretKey ?? undefined,
          };
        },
      });
    }
    return this.optionChainService;
  }

  private getOrCreateLiveQuotesService(): LiveQuotesService {
    if (!this.liveQuotesService) {
      this.liveQuotesService = new LiveQuotesService({
        getFyersCredentials: () => {
          const creds = this.readFyersSecureCredentials();
          const saved = this.storage?.isStarted()
            ? (this.storage.appStore.getSetting('provider_fyers_config').value as Record<string, unknown> | null)
            : null;
          const appId = normalizeFyersAppId(typeof saved?.appId === 'string' ? saved.appId : '');
          const accessToken = creds?.accessToken?.trim() ?? '';
          if (!appId || !accessToken) return null;
          return {
            appId,
            accessToken,
            fyersId: typeof saved?.fyersId === 'string' ? saved.fyersId.trim() : undefined,
            secretKey: creds?.secretKey ?? undefined,
          };
        },
      });
    }
    return this.liveQuotesService;
  }

  public async getLiveQuotes(params?: { symbols?: string[] }): Promise<Record<string, unknown>> {
    const quotes = await this.getOrCreateLiveQuotesService().getBatchQuotes(params?.symbols);
    return {
      quotes,
      updatedAtMs: Date.now(),
    };
  }

  public async getOptionChain(params: {
    underlying?: string;
    provider?: string;
    expiry?: string;
    spot_price?: number;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      const snapshot = await this.getOrCreateOptionChainService().getOptionChain(params);
      return snapshot as unknown as Record<string, unknown>;
    }
    const query = new URLSearchParams({
      underlying: params.underlying || 'BTC',
      provider: params.provider || 'BINANCE',
    });
    if (params.expiry) {
      query.set('expiry', params.expiry);
    }
    if (typeof params.spot_price === 'number' && Number.isFinite(params.spot_price)) {
      query.set('spot_price', String(params.spot_price));
    }
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/options/chain?${query.toString()}`);
  }

  private getOrCreateNseScannerService(): NseScannerService {
    if (!this.nseScannerService) {
      this.nseScannerService = new NseScannerService();
    }
    return this.nseScannerService;
  }

  public async getNseMovers(params: {
    universe?: string;
    limit?: number;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      return await this.getOrCreateNseScannerService().getNseMovers(params);
    }
    const query = new URLSearchParams({
      universe: params.universe || 'NIFTY',
      limit: String(params.limit ?? 10),
    });
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/scanner/nse-movers?${query.toString()}`);
  }

  public async getOptionWallScan(params: {
    market?: string;
    thresholdPct?: number;
    wallFilter?: string;
    forceRefresh?: boolean;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      return {
        market: params.market || 'ALL',
        thresholdPct: params.thresholdPct ?? 1.0,
        wallFilter: params.wallFilter || 'ALL',
        status: 'EMPTY',
        updatedAt: new Date().toISOString(),
        summary: {
          totalScanned: 0,
          callWallNearCount: 0,
          putWallNearCount: 0,
          gexFlipNearCount: 0,
          gammaSqueezeCount: 0,
        },
        items: [],
        walls: [],
      };
    }
    const query = new URLSearchParams({
      market: params.market || 'ALL',
      thresholdPct: String(params.thresholdPct ?? 1.0),
      wallFilter: params.wallFilter || 'ALL',
    });
    if (params.forceRefresh) {
      query.set('forceRefresh', 'true');
    }
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/scanner/option-walls?${query.toString()}`);
  }

  public async getFiiDiiFlow(params: {
    days?: number;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      return await this.getOrCreateNseScannerService().getFiiDiiFlow(params);
    }
    const query = new URLSearchParams({
      days: String(params.days ?? 15),
      refresh: params.refresh ? 'true' : 'false',
    });
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/scanner/fii-dii?${query.toString()}`);
  }

  public async getSectorRotation(params: {
    timeframe?: string;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      return await this.getOrCreateNseScannerService().getSectorRotation(params);
    }
    const query = new URLSearchParams({
      timeframe: (params.timeframe || '1D').toUpperCase(),
      refresh: params.refresh ? 'true' : 'false',
    });
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/scanner/sector-rotation?${query.toString()}`);
  }

  public async getFoBuildupScan(params: {
    horizon?: string;
    bucketFilter?: string;
    scope?: string;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      return await this.getOrCreateNseScannerService().getFoBuildupScan(params);
    }
    const query = new URLSearchParams({
      horizon: (params.horizon || '1D').toUpperCase(),
      bucketFilter: (params.bucketFilter || 'ALL').toUpperCase(),
      scope: (params.scope || 'ALL').toUpperCase(),
      refresh: params.refresh ? 'true' : 'false',
    });
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/scanner/fo-buildup?${query.toString()}`);
  }

  public async getDeliveryScan(params: {
    universe?: string;
    minDelivPct?: number;
    minVolRatio?: number;
    signalFilter?: string;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      return await this.getOrCreateNseScannerService().getDeliveryScan(params);
    }
    const query = new URLSearchParams({
      universe: (params.universe || 'FO').toUpperCase(),
      minDelivPct: String(params.minDelivPct ?? 50),
      minVolRatio: String(params.minVolRatio ?? 1.0),
      signalFilter: (params.signalFilter || 'ALL').toUpperCase(),
      refresh: params.refresh ? 'true' : 'false',
    });
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/scanner/delivery?${query.toString()}`);
  }

  public async getFoBanMwplScan(params: {
    viewFilter?: string;
    sortBy?: string;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      return await this.getOrCreateNseScannerService().getFoBanMwplScan(params);
    }
    const query = new URLSearchParams({
      viewFilter: (params.viewFilter || 'ALL_WATCHLIST').toUpperCase(),
      sortBy: (params.sortBy || 'MWPL_PCT').toUpperCase(),
      refresh: params.refresh ? 'true' : 'false',
    });
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/scanner/fo-ban?${query.toString()}`);
  }

  public async getEventCalendar(params: {
    windowDays?: number;
    universe?: string;
    categoryFilter?: string;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      return await this.getOrCreateNseScannerService().getEventCalendar(params);
    }
    const query = new URLSearchParams({
      windowDays: String(params.windowDays ?? 30),
      universe: (params.universe || 'ALL').toUpperCase(),
      categoryFilter: (params.categoryFilter || 'ALL').toUpperCase(),
      refresh: params.refresh ? 'true' : 'false',
    });
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/scanner/events?${query.toString()}`);
  }

  public async getOrderflowScan(params: {
    market?: string;
    signalFilter?: string;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      return await this.getOrCreateNseScannerService().getOrderflowScan(params);
    }
    const query = new URLSearchParams({
      market: String(params.market || 'CRYPTO').toUpperCase() === 'NSE' ? 'NSE' : 'CRYPTO',
      signalFilter: (params.signalFilter || 'ALL').toUpperCase(),
      refresh: params.refresh ? 'true' : 'false',
    });
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/scanner/orderflow?${query.toString()}`);
  }

  public async listPythonScripts(): Promise<Record<string, unknown>> {
    if (!this.port) {
      const saved = this.storage?.isStarted()
        ? (this.storage.appStore.getSetting('saved_python_scripts').value as { items?: unknown[] } | null)
        : null;
      const scripts = Array.isArray(saved?.items) ? saved.items : [];
      return { ok: true, templates: [], scripts, count: scripts.length };
    }
    return this.authenticatedGet<Record<string, unknown>>('/api/v1/scripts');
  }

  public async savePythonScript(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.storage?.isStarted()) {
        const saved = this.storage.appStore.getSetting('saved_python_scripts').value as { items?: Array<Record<string, unknown>> } | null;
        const current = Array.isArray(saved?.items) ? saved.items.slice() : [];
        const id = typeof payload.id === 'string' && payload.id ? payload.id : `script-${Date.now()}`;
        const entry = { ...payload, id, updatedAt: new Date().toISOString() };
        const idx = current.findIndex((s) => s.id === id);
        if (idx >= 0) current[idx] = entry;
        else current.push(entry);
        this.storage.appStore.saveSetting('saved_python_scripts', { items: current }, 'scripts');
        return { ok: true, status: 'OK', script: entry, scripts: current };
      }
      return { ok: true, status: 'OK', script: payload, scripts: [] };
    }
    return this.authenticatedPost<Record<string, unknown>>('/api/v1/scripts', payload);
  }

  public async deletePythonScript(scriptId: string): Promise<Record<string, unknown>> {
    if (!this.port) {
      let current: Array<Record<string, unknown>> = [];
      if (this.storage?.isStarted()) {
        const saved = this.storage.appStore.getSetting('saved_python_scripts').value as { items?: Array<Record<string, unknown>> } | null;
        current = (Array.isArray(saved?.items) ? saved.items : []).filter(
          (s) => s.id !== scriptId,
        );
        this.storage.appStore.saveSetting('saved_python_scripts', { items: current }, 'scripts');
      }
      return { ok: true, status: 'OK', deletedId: scriptId, deleted: scriptId, scripts: current };
    }
    return this.authenticatedDelete<Record<string, unknown>>(`/api/v1/scripts/${encodeURIComponent(scriptId)}`);
  }

  public async runPythonScript(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.port) {
      const candles = Array.isArray(payload.candles) ? payload.candles : [];
      return {
        ok: false,
        status: 'UNAVAILABLE',
        output: '',
        error: 'Python runtime sidecar is disabled in zero-server local mode.',
        symbol: typeof payload.symbol === 'string' ? payload.symbol : 'BTCUSDT',
        timeframe: typeof payload.timeframe === 'string' ? payload.timeframe : '1h',
        candleCount: candles.length,
        plots: [],
        markers: [],
        logs: [],
        backtest: null,
      };
    }
    return this.authenticatedPost<Record<string, unknown>>('/api/v1/scripts/run', payload);
  }

  private maskSecretKey(raw: string): string {
    const clean = raw.trim();
    if (!clean) return '';
    if (clean.length <= 8) return '****';
    return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
  }

  private getAiApiKeyFilePath(): string {
    return path.join(app.getPath('userData'), 'secure_ai_api_key.bin');
  }

  private readAiSecureApiKey(legacyCfg?: Record<string, unknown> | null): string {
    try {
      const filePath = this.getAiApiKeyFilePath();
      if (fs.existsSync(filePath) && safeStorage.isEncryptionAvailable()) {
        const buf = fs.readFileSync(filePath);
        const decrypted = safeStorage.decryptString(buf).trim();
        if (decrypted) return decrypted;
      }
    } catch {
      // Preserve encrypted file on transient Windows read/lock failures
    }

    // Transparent migration of any legacy plaintext apiKey stored in SQLite ai_config
    const legacyKey = typeof legacyCfg?.apiKey === 'string' ? legacyCfg.apiKey.trim() : '';
    if (legacyKey && safeStorage.isEncryptionAvailable()) {
      const migrated = this.saveAiSecureApiKey(legacyKey);
      if (migrated && this.storage?.isStarted()) {
        const { apiKey: _dropped, ...safeMeta } = legacyCfg ?? {};
        this.storage.appStore.saveSetting('ai_config', safeMeta, 'ai');
      }
      return legacyKey;
    }
    return legacyKey;
  }

  private saveAiSecureApiKey(rawKey: string): boolean {
    const clean = rawKey.trim();
    let filePath: string;
    try {
      filePath = this.getAiApiKeyFilePath();
    } catch {
      return false;
    }
    if (!clean) {
      try {
        if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
      } catch {
        // Ignore cleanup failure
      }
      return true;
    }
    if (!safeStorage.isEncryptionAvailable()) {
      logDesktopEvent(
        'ai_key_secure_storage_unavailable',
        'OS DPAPI encryption unavailable; refusing plaintext persistence of Gemini API key',
        'WARN',
      );
      return false;
    }
    const tmpPath = `${filePath}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const encrypted = safeStorage.encryptString(clean);
      fs.writeFileSync(tmpPath, encrypted, { mode: 0o600 });
      fs.renameSync(tmpPath, filePath);
      return true;
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
      logDesktopEvent('ai_key_persist_failed', `Failed to save encrypted AI API key: ${String(err)}`, 'WARN');
      return false;
    }
  }

  public async getAiConfig(): Promise<Record<string, unknown>> {
    if (!this.port) {
      const supportedModels = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'];
      const cfg = this.storage?.isStarted()
        ? (this.storage.appStore.getSetting('ai_config').value as Record<string, unknown> | null)
        : null;
      const rawKey = this.readAiSecureApiKey(cfg);
      const hasApiKey = Boolean(rawKey);
      const model =
        typeof cfg?.model === 'string' && cfg.model.trim() ? cfg.model.trim() : 'gemini-2.5-flash';
      const defaultMode =
        cfg?.defaultMode === 'api' && hasApiKey ? 'api' : 'normal';
      return {
        ok: true,
        provider: hasApiKey ? 'GEMINI_API' : 'LOCAL',
        configured: hasApiKey,
        hasApiKey,
        maskedKey: hasApiKey ? this.maskSecretKey(rawKey) : '',
        model,
        defaultMode,
        supportedModels,
      };
    }
    return this.authenticatedGet<Record<string, unknown>>('/api/v1/ai/config');
  }

  public async saveAiConfig(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.port) {
      const supportedModels = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'];
      const prev = this.storage?.isStarted()
        ? ((this.storage.appStore.getSetting('ai_config').value as Record<string, unknown> | null) ?? {})
        : {};
      const clearApiKey = Boolean(payload.clearApiKey);
      const incomingKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
      const existingKey = this.readAiSecureApiKey(prev);
      const nextKey = clearApiKey ? '' : incomingKey || existingKey;
      const nextModel =
        typeof payload.model === 'string' && payload.model.trim()
          ? payload.model.trim()
          : typeof prev.model === 'string' && prev.model.trim()
            ? prev.model.trim()
            : 'gemini-2.5-flash';
      if (clearApiKey || incomingKey) {
        const persisted = this.saveAiSecureApiKey(nextKey);
        if (!persisted && nextKey) {
          return {
            ok: false,
            status: 'ERROR',
            error: 'OS secure credential storage (DPAPI) is unavailable; refusing to store API key in plaintext.',
            hasApiKey: Boolean(existingKey),
            maskedKey: existingKey ? this.maskSecretKey(existingKey) : '',
            model: nextModel,
            defaultMode: existingKey && prev.defaultMode === 'api' ? 'api' : 'normal',
            supportedModels,
          };
        }
      }
      const hasApiKey = Boolean(nextKey);
      const nextDefaultMode =
        !clearApiKey && payload.defaultMode === 'api' && hasApiKey ? 'api' : 'normal';

      // Store only non-secret metadata in SQLite; the API key stays DPAPI-encrypted on disk.
      const storedMeta = {
        model: nextModel,
        defaultMode: nextDefaultMode,
      };
      if (this.storage?.isStarted()) {
        this.storage.appStore.saveSetting('ai_config', storedMeta, 'ai');
      }
      return {
        ok: true,
        status: 'OK',
        hasApiKey,
        maskedKey: hasApiKey ? this.maskSecretKey(nextKey) : '',
        model: nextModel,
        defaultMode: nextDefaultMode,
        supportedModels,
      };
    }
    return this.authenticatedPost<Record<string, unknown>>('/api/v1/ai/config', payload);
  }

  public async sendAiChat(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.port) {
      const message = typeof payload.message === 'string' ? payload.message.trim() : '';
      const requestedMode = typeof payload.mode === 'string' ? payload.mode : 'normal';
      const savedCfg = this.storage?.isStarted()
        ? (this.storage.appStore.getSetting('ai_config').value as Record<string, unknown> | null)
        : null;
      const savedKey = this.readAiSecureApiKey(savedCfg);
      const overrideKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
      const apiKey = overrideKey || savedKey;
      const model =
        typeof payload.model === 'string' && payload.model.trim()
          ? payload.model.trim()
          : typeof savedCfg?.model === 'string' && savedCfg.model.trim()
            ? savedCfg.model.trim()
            : 'gemini-2.5-flash';
      const chartCtx =
        payload.chartContext && typeof payload.chartContext === 'object'
          ? (payload.chartContext as Record<string, unknown>)
          : {};

      // Direct pure-TS Gemini REST API call when user selects API mode with a valid API key
      if ((requestedMode === 'api' || requestedMode === 'auto') && apiKey) {
        try {
          const liveSnapshot =
            typeof chartCtx.liveSnapshotText === 'string' && chartCtx.liveSnapshotText.trim()
              ? `\nLive Market Telemetry:\n${chartCtx.liveSnapshotText.trim()}`
              : '';
          const positionsSummary =
            typeof chartCtx.positionsSummary === 'string' && chartCtx.positionsSummary.trim()
              ? `\nOpen Positions: ${chartCtx.positionsSummary.trim()}`
              : '';
          const journalSummary =
            typeof chartCtx.journalSummary === 'string' && chartCtx.journalSummary.trim()
              ? `\nTrader Journal Stats:\n${chartCtx.journalSummary.trim()}`
              : '';
          const systemPrompt = [
            'You are Insiderview Gemini AI Assistant inside Insiderview Desktop (Intraday, Swing & Positional Trading, Orderflow, Options, Macro COT/News & Journal terminal).',
            'Key Insiderview Features: Big Trade Bubbles (Auto/Scalp/Day/Swing modes, Sweep Merge & ATR Price-Bin Clustering, Split Buy/Sell Delta Pie + hover breakdown, Trapped/Absorption Ring, Key-Level Dimming & Swing Institutional Rays), Advanced Periodic Volume Profile (PVP: 15m-3M, 1x-12x multiplier, UTC/NY/IST boundary), Higher Timeframe (HTF) Candles Overlay (Single/Custom/Auto with live countdown), Unified Period Separators Matrix (Day/Week/Month/Year breaks & Prev High/Low), Dedicated Indicator Templates menu (2-way Cloud Synced), Forex Factory-Style full-tab Economic Calendar + bottom-chart hover News Icons (Actual/Forecast/Previous & live countdown), Institutional CFTC COT Report Dashboard + On-Chart COT Sub-Pane Overlay (with auto USD-base pair inversion), Price-Axis + Quick Alert/Line/Order Action, Smooth Multi-Timeframe Sub-Bar (SUB) Bar Replay, TradingView-style Long/Short Position Sizer with hover labels & 1-Click SL/TP orders, Footprint Clusters/Imbalances/Delta Divergence, Volume/Delta/Market Profile & VWAP, ETH/RTH, Compare Overlay, Multi-Window Color Linking, MTF Indicators, Bottom-bar Paper Trading (Dual USD/INR) + Full-tab Trading Journal, Dynamic Trendline/Indicator/Telegram Alerts, Local Zero-Server Python Studio, Mobile App parity with Save-to-Gallery, and Cross-System Cloud Sync (including Favorite & Custom Timeframes). Note: Historical Orderbook Heatmap is not implemented yet (planned for future server storage).',
            `Active Chart: Symbol=${String(chartCtx.symbol ?? 'BTCUSDT')}, Timeframe=${String(chartCtx.timeframe ?? '15m')}, ChartType=${String(chartCtx.chartType ?? 'candlestick')}, Candles=${String(chartCtx.candleCount ?? 0)}, ActiveOverlays/Indicators=${Array.isArray(chartCtx.activeIndicators) && chartCtx.activeIndicators.length > 0 ? chartCtx.activeIndicators.join(', ') : 'None'}.${liveSnapshot}${positionsSummary}${journalSummary}`,
            'Answer concisely and practically in the user language (Hinglish/English) grounded strictly in the telemetry/chart image provided. If asked for indicator/strategy code, wrap clean Python in ```python ... ```.',
          ].join(' ');
          const historyRaw = Array.isArray(payload.history) ? payload.history : [];
          const contents: Array<{
            role: string;
            parts: Array<{ text?: string; inline_data?: { mime_type: string; data: string } }>;
          }> = [];
          for (const h of historyRaw.slice(-6)) {
            if (h && typeof h === 'object') {
              const role = (h as { role?: string }).role === 'assistant' ? 'model' : 'user';
              const txt = String((h as { text?: string }).text ?? '').trim();
              if (txt) contents.push({ role, parts: [{ text: txt }] });
            }
          }
          const userParts: Array<{ text?: string; inline_data?: { mime_type: string; data: string } }> = [
            { text: `${systemPrompt}\n\n${message}` },
          ];
          const imageBase64 = typeof payload.imageBase64 === 'string' ? payload.imageBase64.trim() : '';
          const imageMimeType =
            typeof payload.imageMimeType === 'string' && payload.imageMimeType.startsWith('image/')
              ? payload.imageMimeType
              : 'image/jpeg';
          if (imageBase64 && imageBase64.length <= 4_500_000) {
            userParts.push({
              inline_data: {
                mime_type: imageMimeType,
                data: imageBase64,
              },
            });
          }
          contents.push({ role: 'user', parts: userParts });

          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
          const resp = await this.fetchWithTimeout(
            url,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey,
              },
              body: JSON.stringify({ contents }),
            },
            25_000,
          );
          if (resp.ok) {
            const json = (await resp.json()) as {
              candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
            };
            const text =
              json.candidates?.[0]?.content?.parts
                ?.map((p) => p.text ?? '')
                .join('\n')
                .trim() || 'No response generated by Gemini API.';
            const codeMatch = /```(?:python)?\s*([\s\S]*?)```/i.exec(text);
            const suggestedCode = codeMatch ? codeMatch[1].trim() : null;
            const suggestedMode =
              suggestedCode && suggestedCode.includes('backtest(') ? 'backtest' : 'indicator';
            return {
              ok: true,
              reply: text,
              modeUsed: 'api',
              suggestedCode,
              suggestedMode,
            };
          }
          const errBody = (await resp.text().catch(() => '')).replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]');
          return {
            ok: false,
            reply: `Gemini API HTTP ${resp.status}. Please check your API key or model in API Settings.`,
            modeUsed: 'api',
            suggestedCode: null,
            suggestedMode: 'indicator',
            error: errBody.slice(0, 240) || `HTTP ${resp.status}`,
          };
        } catch (err) {
          const rawErr = err instanceof Error ? err.message : String(err);
          return {
            ok: false,
            reply: 'Unable to reach Gemini API right now. You can switch to Normal (No Key) mode or retry.',
            modeUsed: 'api',
            suggestedCode: null,
            suggestedMode: 'indicator',
            error: rawErr.replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]'),
          };
        }
      }

      // Built-in Offline Normal Mode Assistant (zero API key, zero Python sidecar required)
      const lower = message.toLowerCase();
      if (lower.includes('delta') && lower.includes('code')) {
        return {
          ok: true,
          modeUsed: 'normal',
          suggestedMode: 'indicator',
          suggestedCode:
            'bar_delta = delta\ndelta_ema = ta.ema(bar_delta, 14)\nplot(bar_delta, name="Delta Bars", plot_type="bar", up_color="#089981", down_color="#F23645", overlay=False)\nplot(delta_ema, name="Delta EMA 14", color="#FACC15", width=2, overlay=False)\n',
          reply:
            'Yeh raha **Delta Bars + 14 EMA** indicator template. Aap isse seedha Python Studio mein load ya copy kar sakte hain.',
        };
      }
      if (lower.includes('ema') && (lower.includes('cross') || lower.includes('strategy'))) {
        return {
          ok: true,
          modeUsed: 'normal',
          suggestedMode: 'backtest',
          suggestedCode:
            'fast = ta.ema(close, 9)\nslow = ta.ema(close, 21)\nplot(fast, name="EMA 9", color="#22D3EE", width=2, overlay=True)\nplot(slow, name="EMA 21", color="#F59E0B", width=2, overlay=True)\nbacktest(long_entry=ta.crossover(fast, slow), long_exit=ta.crossunder(fast, slow), stop_loss_pct=1.5, take_profit_pct=3.5)\n',
          reply:
            'Yeh raha **EMA 9/21 Crossover Strategy** template (1.5% SL, 3.5% TP ke saath).',
        };
      }
      if (lower.includes('footprint') || lower.includes('imbalance')) {
        return {
          ok: true,
          modeUsed: 'normal',
          suggestedMode: 'indicator',
          suggestedCode: null,
          reply:
            '**Footprint & Imbalance Guide:**\n• Top toolbar se chart type **Footprint** select karein aur zoom in karein taaki Bid × Ask clusters clear dikhein.\n• **Stacked Buy Imbalances (3+ levels)** support/demand zone aur **Stacked Sell Imbalances** supply/resistance zone dikhate hain.\n• **Delta Divergence** (naya high par negative delta) absorption / reversal signal deta hai.',
        };
      }
      if (lower.includes('bubble') || lower.includes('trapped') || lower.includes('sweep')) {
        return {
          ok: true,
          modeUsed: 'normal',
          suggestedMode: 'indicator',
          suggestedCode: null,
          reply:
            '**Big Trade Bubbles (`Chart Overlay` → Big Trade Bubbles):**\n• **Modes:** `Auto`, `Scalp`, `Day` (500ms–2s sweep merge + Rolling P95), aur `Swing` (ATR price-bin clustering + P99 + Untested Institutional Rays).\n• **Buyer/Seller Split:** Bubble par hover karne par exact Buy vs Sell volume, Net Delta % aur trade count dikhta hai; dashed ring trapped/absorbed prints highlight karti hai.',
        };
      }
      if (lower.includes('cot') || lower.includes('cftc') || lower.includes('institutional bias')) {
        return {
          ok: true,
          modeUsed: 'normal',
          suggestedMode: 'indicator',
          suggestedCode: null,
          reply:
            '**Institutional COT Report (`Right Dock` → COT Icon | `Chart Overlay` → COT Sub-Pane):**\n• Weekly CFTC positioning (Managed Money, Leveraged Funds, Commercials), Net Position, Weekly Change, COT Index (0–100%), aur automatic Forex Pair Bias (USD-base pairs par auto-inverted curve ke saath).',
        };
      }
      if (lower.includes('calendar') || lower.includes('economic news') || lower.includes('forex factory')) {
        return {
          ok: true,
          modeUsed: 'normal',
          suggestedMode: 'indicator',
          suggestedCode: null,
          reply:
            '**Forex Factory Economic Calendar & Bottom-Chart News Icons:**\n• Right Dock ke **Calendar** icon se dedicated tab mein live countdown timers, Impact/Currency/Date filters aur Actual/Forecast/Previous values dekhein.\n• Chart ke bottom par compact news icons par hover karte hi full event details show hoti hain.',
        };
      }
      if (lower.includes('heatmap')) {
        return {
          ok: true,
          modeUsed: 'normal',
          suggestedMode: 'indicator',
          suggestedCode: null,
          reply:
            '**Orderbook Heatmap Note:** Historical Orderbook Heatmap abhi implemented nahi hai (future server/storage expansion ke liye planned hai). Orderflow execution aur institutional prints ke liye abhi **Footprint**, **Big Trade Bubbles (Day/Swing)**, **Advanced Periodic Volume Profile**, aur **Delta Profile** use karein.',
        };
      }
      return {
        ok: true,
        modeUsed: 'normal',
        suggestedMode: 'indicator',
        suggestedCode: null,
        reply: `**Normal Offline Mode (${String(chartCtx.symbol ?? 'BTCUSDT')} · ${String(chartCtx.timeframe ?? '15m')}):**\nAap mujhse Big Trade Bubbles, COT Report, Economic Calendar, HTF Candles, Period Separators, Periodic Volume Profile, Templates, Price-Axis +, Sub-Bar Replay, Footprint, ya EMA/Delta Python templates pooch sakte hain — ya **API Settings** mein Gemini API Key save karke live AI chart vision use karein.`,
      };
    }
    return this.authenticatedPost<Record<string, unknown>>('/api/v1/ai/chat', payload);
  }

  public confirmAlertDelivery(_alertId: string, _seq = 0): boolean {
    return false;
  }

  private startMainHealthMonitor(): void {
    this.stopMainHealthMonitor();
    this.healthMonitorTimer = setInterval(() => {
      if (this.isShuttingDown || this.state === 'STARTING') return;
      void this.checkHealth().catch(() => {});
    }, 15_000);
    if (typeof (this.healthMonitorTimer as { unref?: () => void }).unref === 'function') {
      (this.healthMonitorTimer as { unref: () => void }).unref();
    }
  }

  private stopMainHealthMonitor(): void {
    if (this.healthMonitorTimer) {
      clearInterval(this.healthMonitorTimer);
      this.healthMonitorTimer = null;
    }
    if (this.unexpectedRestartTimer) {
      clearTimeout(this.unexpectedRestartTimer);
      this.unexpectedRestartTimer = null;
    }
  }

  private scheduleUnexpectedCrashRecovery(): void {
    if (this.isShuttingDown || this.unexpectedRestartTimer) return;
    if (this.unexpectedRestartAttempts >= 3) {
      logDesktopEvent('backend_crash_recovery_exhausted', 'Exhausted unexpected backend crash recovery attempts', 'ERROR');
      return;
    }
    this.unexpectedRestartAttempts += 1;
    const backoffMs = Math.min(8000, 750 * 2 ** (this.unexpectedRestartAttempts - 1));
    this.unexpectedRestartTimer = setTimeout(() => {
      this.unexpectedRestartTimer = null;
      if (this.isShuttingDown || this.child) return;
      void this.restart().catch(() => {});
    }, backoffMs);
    if (typeof (this.unexpectedRestartTimer as { unref?: () => void }).unref === 'function') {
      (this.unexpectedRestartTimer as { unref: () => void }).unref();
    }
  }

  public async getLargeOrders(filter?: LargeOrderQueryFilter): Promise<Record<string, unknown>> {
    if (this.storage?.isStarted()) {
      const normalizedFilter: LargeOrderQueryFilter | undefined =
        filter && filter.instrumentId && this.feedManager
          ? {
              ...filter,
              instrumentId: this.feedManager.resolveCanonicalInstrumentId(filter.instrumentId, filter.instrumentId),
            }
          : filter;
      const res = await this.storage.getLargeOrders(normalizedFilter);
      return { count: res.events.length, source: res.source, events: res.events };
    }
    return { count: 0, events: [] };
  }

  public ingestMarketCandles(candles: readonly StoredCandle[]): void {
    this.storage?.ingestCandles(candles);
  }

  public ingestMarketTimeSales(
    ticks: readonly TimeSalesTick[],
    autoDetectLargeOrderThreshold?: number,
  ): void {
    this.storage?.ingestTimeSales(ticks, { autoDetectLargeOrderThreshold });
  }

  public ingestMarketLargeOrders(events: readonly LargeOrderEvent[]): void {
    this.storage?.ingestLargeOrders(events);
  }

  public async getSetting(key: string): Promise<{
    key: string;
    exists: boolean;
    value: Record<string, unknown> | null;
    updatedAt: string | null;
  }> {
    if (!this.port) {
      if (this.storage?.isStarted()) {
        const res = this.storage.appStore.getSetting(key);
        return {
          key: res.key,
          exists: res.exists,
          value: res.value,
          updatedAt: res.updatedAt,
        };
      }
      return { key, exists: false, value: null, updatedAt: null };
    }
    return this.authenticatedGet(`/api/v1/settings/${encodeURIComponent(key)}`);
  }

  public async saveSetting(
    key: string,
    value: Record<string, unknown>,
    category = 'chart',
  ): Promise<{
    key: string;
    value: Record<string, unknown>;
    category: string;
    updatedAt: string;
  }> {
    if (!this.port) {
      if (this.storage?.isStarted()) {
        const res = this.storage.appStore.saveSetting(key, value, category);
        return { key: res.key, value, category: res.category, updatedAt: res.updatedAt };
      }
      throw new Error('Storage engine is not initialized');
    }
    const endpointPath = `/api/v1/settings/${encodeURIComponent(key)}`;
    const url = `http://127.0.0.1:${this.port}${endpointPath}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.sessionToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.activeUserSessionToken) {
      headers['X-User-Session'] = this.activeUserSessionToken;
    }
    const response = await fetch(url, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ value, category }),
    });
    if (!response.ok) {
      throw new Error(`Backend HTTP ${response.status} on PUT ${endpointPath}`);
    }
    return (await response.json()) as {
      key: string;
      value: Record<string, unknown>;
      category: string;
      updatedAt: string;
    };
  }

  private getRememberFilePath(): string {
    try {
      return path.join(app.getPath('userData'), 'auth_remembered_session.bin');
    } catch {
      return path.join(this.projectRoot, '.insiderview_remembered_session.bin');
    }
  }

  private persistRememberedToken(rawToken: string): void {
    const filePath = this.getRememberFilePath();
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      if (safeStorage.isEncryptionAvailable()) {
        const encrypted = safeStorage.encryptString(rawToken);
        fs.writeFileSync(filePath, encrypted, { mode: 0o600 });
      } else {
        // Requirement: Never fall back to plaintext credentials. Fail safely.
        logDesktopEvent('auth_secure_storage_unavailable', 'OS secure credential storage unavailable; refusing plaintext persistence', 'WARN');
      }
    } catch (err) {
      logDesktopEvent('auth_remember_persist_failed', `Failed to persist remembered session: ${String(err)}`, 'WARN');
    }
  }

  private readRememberedToken(): string | null {
    const filePath = this.getRememberFilePath();
    try {
      if (!fs.existsSync(filePath)) {
        return null;
      }
      const buf = fs.readFileSync(filePath);
      const strVal = buf.toString('utf-8');
      if (strVal.startsWith('RAW_B64:')) {
        // Reject and purge any legacy or unencrypted token immediately
        this.clearRememberedToken();
        logDesktopEvent('auth_insecure_token_purged', 'Purged insecure plaintext token file', 'WARN');
        return null;
      }
      if (safeStorage.isEncryptionAvailable()) {
        const decoded = safeStorage.decryptString(buf).trim();
        return decoded || null;
      }
      return null;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      // Do not wipe a valid remembered session file on transient Windows file/AV lock errors
      if (code === 'EBUSY' || code === 'EACCES' || code === 'EPERM' || code === 'EMFILE' || code === 'ENFILE') {
        logDesktopEvent(
          'auth_remember_read_transient',
          `Transient file error (${code}) reading remembered session; preserving token file`,
          'WARN',
        );
        return null;
      }
      this.clearRememberedToken();
      return null;
    }
  }

  private clearRememberedToken(): void {
    const filePath = this.getRememberFilePath();
    try {
      if (fs.existsSync(filePath)) {
        fs.rmSync(filePath, { force: true });
      }
    } catch {
      // Ignore cleanup failure
    }
  }

  private stripTokenFromAuthPayload(payload: Record<string, unknown>): Record<string, unknown> {
    const { userSessionToken: _omitted, ...safePayload } = payload;
    return safePayload;
  }

  private async extractErrorMessage(response: Response): Promise<string> {
    try {
      const json = (await response.json()) as { detail?: unknown; message?: unknown };
      if (typeof json?.detail === 'string' && json.detail.trim()) {
        return json.detail;
      }
      if (typeof json?.message === 'string' && json.message.trim()) {
        return json.message;
      }
    } catch {
      // Ignore non-JSON error body
    }
    return `Authentication request failed (HTTP ${response.status})`;
  }

  private async submitAuthRequest(
    endpointPath: '/api/v1/auth/register' | '/api/v1/auth/login',
    params: Record<string, unknown>,
    rememberMe?: boolean,
  ): Promise<Record<string, unknown>> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.port || !this.child || this.child.exitCode !== null) {
        try {
          await this.restart();
        } catch {
          return { ok: false, error: 'Local security backend is unavailable. Please retry.' };
        }
      }
      if (!this.port) {
        return { ok: false, error: 'Backend service is still starting.' };
      }
      try {
        const response = await this.fetchWithTimeout(`http://127.0.0.1:${this.port}${endpointPath}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.sessionToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(params),
        });
        if (!response.ok) {
          return {
            ok: false,
            statusCode: response.status,
            error: await this.extractErrorMessage(response),
          };
        }
        const data = (await response.json()) as Record<string, unknown>;
        const rawToken = typeof data.userSessionToken === 'string' ? data.userSessionToken : null;
        this.activeUserSessionToken = rawToken;
        if (rawToken && rememberMe) {
          this.persistRememberedToken(rawToken);
        } else {
          this.clearRememberedToken();
        }
        return {
          ok: true,
          ...this.stripTokenFromAuthPayload(data),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt === 0) {
          logDesktopEvent('auth_request_retry', `Auth request to ${endpointPath} failed (${msg}); recovering backend sidecar.`, 'WARN');
          try {
            await this.restart();
            continue;
          } catch {
            // Fall through to return clean message
          }
        }
        return {
          ok: false,
          error: 'Local security backend was interrupted. Please click Sign In again.',
        };
      }
    }
    return { ok: false, error: 'Unable to reach local security backend.' };
  }

  private async authenticateOrProvisionCloudEmailAccount(params: {
    mode: 'login' | 'register';
    email: string;
    password: string;
    displayName?: string;
    serverUrl?: string;
    allowAutoProvisionOnMissing?: boolean;
    timeoutMs?: number;
  }): Promise<{
    cloudToken: string;
    cloudRefreshToken?: string | null;
    cloudUser: { id: string; email: string; displayName: string };
  } | null> {
    if (!params.serverUrl || !params.serverUrl.trim()) return null;
    const parsedUrl = this.resolveSafeCloudAuthOrigin(params.serverUrl);
    if (!parsedUrl) return null;

    const cleanEmail = String(params.email || '').trim().toLowerCase();
    const cleanPassword = String(params.password || '');
    const cleanName = String(params.displayName || '').trim() || cleanEmail.split('@')[0] || 'Trader';
    if (!cleanEmail || !cleanPassword) return null;

    const postJson = async (
      pathSuffix: string,
      payload: Record<string, unknown>,
      timeoutMs: number,
    ): Promise<{
      status: number;
      ok: boolean;
      token?: string;
      refreshToken?: string | null;
      user?: { id: string; email: string; displayName: string };
    } | null> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(`${parsedUrl.origin}${pathSuffix}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const body = (await res.json().catch(() => null)) as {
          ok?: boolean;
          token?: string;
          refreshToken?: string | null;
          user?: { id?: string; email?: string; displayName?: string };
        } | null;
        return {
          status: res.status,
          ok: Boolean(res.ok && body?.ok),
          token: typeof body?.token === 'string' ? body.token : undefined,
          refreshToken: typeof body?.refreshToken === 'string' && body.refreshToken.length > 16 ? body.refreshToken : null,
          user:
            body?.user?.email && body?.user?.id
              ? {
                  id: String(body.user.id),
                  email: String(body.user.email).trim().toLowerCase(),
                  displayName: String(body.user.displayName || cleanName),
                }
              : undefined,
        };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    };

    const budgetMs = Math.max(1_000, Math.min(params.timeoutMs ?? 3_500, 8_000));

    if (params.mode === 'register') {
      const reg = await postJson(
        '/api/auth/register',
        { email: cleanEmail, password: cleanPassword, displayName: cleanName },
        budgetMs,
      );
      if (reg?.ok && reg.token && reg.user) {
        return { cloudToken: reg.token, cloudRefreshToken: reg.refreshToken ?? null, cloudUser: reg.user };
      }
      // If account already exists on Cloudflare with same password, sign in seamlessly
      if (reg?.status === 409) {
        const login = await postJson(
          '/api/auth/login',
          { email: cleanEmail, password: cleanPassword },
          budgetMs,
        );
        if (login?.ok && login.token && login.user) {
          return { cloudToken: login.token, cloudRefreshToken: login.refreshToken ?? null, cloudUser: login.user };
        }
      }
      return null;
    }

    // mode === 'login'
    const login = await postJson(
      '/api/auth/login',
      { email: cleanEmail, password: cleanPassword },
      budgetMs,
    );
    if (login?.ok && login.token && login.user) {
      return { cloudToken: login.token, cloudRefreshToken: login.refreshToken ?? null, cloudUser: login.user };
    }
    // If local SQLite already verified credentials and Cloudflare doesn't have this account yet,
    // seamlessly provision the cloud account so Desktop + Web + Mobile stay unified.
    if (params.allowAutoProvisionOnMissing && login?.status === 401) {
      const reg = await postJson(
        '/api/auth/register',
        { email: cleanEmail, password: cleanPassword, displayName: cleanName },
        budgetMs,
      );
      if (reg?.ok && reg.token && reg.user) {
        return { cloudToken: reg.token, cloudRefreshToken: reg.refreshToken ?? null, cloudUser: reg.user };
      }
    }
    return null;
  }

  public async registerUserAccount(params: {
    fullName: string;
    email: string;
    password: string;
    confirmPassword: string;
    acceptTerms: boolean;
    rememberMe?: boolean;
    serverUrl?: string;
  }): Promise<Record<string, unknown>> {
    if (!this.port && this.storage?.isStarted()) {
      const result = await this.storage.appStore.registerUserAsync(params);
      if (result.authenticated && typeof result.userSessionToken === 'string') {
        const rawToken = result.userSessionToken;
        this.activeUserSessionToken = rawToken;
        this.activeLocalUserId = String((result.user as { id?: string } | undefined)?.id || '');
        if (params.rememberMe !== false) {
          this.persistRememberedToken(rawToken);
        } else {
          this.clearRememberedToken();
        }
        this.scheduleDeferredBackgroundSync();
        const stripped = this.stripTokenFromAuthPayload(result);
        const cloud = await this.authenticateOrProvisionCloudEmailAccount({
          mode: 'register',
          email: params.email,
          password: params.password,
          displayName: params.fullName,
          serverUrl: params.serverUrl,
          timeoutMs: 3_500,
        });
        if (cloud) {
          return {
            ...stripped,
            cloudSyncActive: true,
            cloudToken: cloud.cloudToken,
            cloudRefreshToken: cloud.cloudRefreshToken ?? null,
            cloudUser: cloud.cloudUser,
          };
        }
        return stripped;
      }
      return result;
    }
    return this.submitAuthRequest('/api/v1/auth/register', params, params.rememberMe);
  }

  public async loginUserAccount(params: {
    email: string;
    password: string;
    rememberMe?: boolean;
    serverUrl?: string;
  }): Promise<Record<string, unknown>> {
    if (!this.port && this.storage?.isStarted()) {
      const result = await this.storage.appStore.loginUserAsync(params);
      if (result.authenticated && typeof result.userSessionToken === 'string') {
        const rawToken = result.userSessionToken;
        this.activeUserSessionToken = rawToken;
        this.activeLocalUserId = String((result.user as { id?: string } | undefined)?.id || '');
        if (params.rememberMe !== false) {
          this.persistRememberedToken(rawToken);
        } else {
          this.clearRememberedToken();
        }
        this.scheduleDeferredBackgroundSync();
        const stripped = this.stripTokenFromAuthPayload(result);
        const localUser = result.user as { fullName?: string; email?: string } | undefined;
        const cloud = await this.authenticateOrProvisionCloudEmailAccount({
          mode: 'login',
          email: localUser?.email || params.email,
          password: params.password,
          displayName: localUser?.fullName,
          serverUrl: params.serverUrl,
          allowAutoProvisionOnMissing: true,
          timeoutMs: 3_000,
        });
        if (cloud) {
          return {
            ...stripped,
            cloudSyncActive: true,
            cloudToken: cloud.cloudToken,
            cloudRefreshToken: cloud.cloudRefreshToken ?? null,
            cloudUser: cloud.cloudUser,
          };
        }
        return stripped;
      }

      // Local SQLite rejected credentials (e.g. brand-new PC or password was reset on Web/Mobile).
      // Fall back to Cloudflare Cloud Auth and sync verified credentials into local SQLite cleanly!
      if (params.serverUrl && String(params.password || '').length >= 8) {
        const cloud = await this.authenticateOrProvisionCloudEmailAccount({
          mode: 'login',
          email: params.email,
          password: params.password,
          serverUrl: params.serverUrl,
          allowAutoProvisionOnMissing: false,
          timeoutMs: 5_000,
        });
        if (cloud) {
          const syncedLocal = await this.storage.appStore.resetPasswordForVerifiedEmailAsync({
            email: cloud.cloudUser.email,
            newPassword: params.password,
            fullName: cloud.cloudUser.displayName,
            rememberMe: params.rememberMe !== false,
          });
          if (syncedLocal.authenticated && typeof syncedLocal.userSessionToken === 'string') {
            const rawToken = syncedLocal.userSessionToken;
            this.activeUserSessionToken = rawToken;
            this.activeLocalUserId = String((syncedLocal.user as { id?: string } | undefined)?.id || '');
            if (params.rememberMe !== false) {
              this.persistRememberedToken(rawToken);
            } else {
              this.clearRememberedToken();
            }
            this.scheduleDeferredBackgroundSync();
            return {
              ...this.stripTokenFromAuthPayload(syncedLocal),
              cloudSyncActive: true,
              cloudToken: cloud.cloudToken,
              cloudRefreshToken: cloud.cloudRefreshToken ?? null,
              cloudUser: cloud.cloudUser,
            };
          }
        }
      }

      return result;
    }
    return this.submitAuthRequest('/api/v1/auth/login', params, params.rememberMe);
  }

  /**
   * Verifies a Cloudflare Cloud Auth JWT directly against the Worker's `/api/auth/me`
   * from Electron Main Process (never trusting unverified renderer claims), then creates/links
   * the matching local SQLite user session for per-user workspace isolation & offline continuity.
   */
  public async loginWithCloudToken(params: {
    cloudToken: string;
    serverUrl?: string;
    provider?: 'GOOGLE' | 'EMAIL_OTP' | 'CLOUD_SYNC';
    rememberMe?: boolean;
  }): Promise<Record<string, unknown>> {
    const cleanToken = String(params?.cloudToken || '').trim();
    if (!cleanToken || cleanToken.length < 20) {
      return { ok: false, authenticated: false, error: 'Invalid cloud authentication token.' };
    }

    const rawServerUrl = String(
      params?.serverUrl || 'https://insiderview-cloud-sync.insiderview-app.workers.dev',
    )
      .trim()
      .replace(/\/+$/, '');

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawServerUrl);
    } catch {
      return { ok: false, authenticated: false, error: 'Invalid Cloud Auth server URL.' };
    }
    const isLocalLoopback =
      parsedUrl.protocol === 'http:' &&
      (parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost');
    if (parsedUrl.protocol !== 'https:' && !isLocalLoopback) {
      return { ok: false, authenticated: false, error: 'Cloud Auth server must use HTTPS.' };
    }

    let verifiedUser: { id: string; email: string; displayName: string } | null = null;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        const res = await fetch(`${parsedUrl.origin}/api/auth/me`, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${cleanToken}`,
          },
          signal: controller.signal,
        });
        const body = (await res.json().catch(() => null)) as {
          ok?: boolean;
          user?: { id?: string; email?: string; displayName?: string };
          error?: string;
        } | null;
        if (!res.ok || !body?.ok || !body.user?.email) {
          return {
            ok: false,
            authenticated: false,
            error: body?.error || 'Could not verify Cloudflare authentication token.',
          };
        }
        verifiedUser = {
          id: String(body.user.id || ''),
          email: String(body.user.email).trim().toLowerCase(),
          displayName: String(body.user.displayName || body.user.email.split('@')[0] || 'Trader'),
        };
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      return {
        ok: false,
        authenticated: false,
        error:
          err instanceof Error
            ? `Cloud verification failed: ${err.message}`
            : 'Unable to reach Cloudflare Auth Worker to verify session.',
      };
    }

    if (!this.storage?.isStarted()) {
      return { ok: false, authenticated: false, error: 'Local storage engine is not initialized yet.' };
    }

    const provider =
      params?.provider === 'GOOGLE' || params?.provider === 'EMAIL_OTP'
        ? params.provider
        : 'CLOUD_SYNC';
    const rememberMe = params?.rememberMe !== false;

    const result = this.storage.appStore.upsertCloudVerifiedUserSession({
      email: verifiedUser.email,
      fullName: verifiedUser.displayName,
      provider,
      rememberMe,
    });
    if (result.authenticated && typeof result.userSessionToken === 'string') {
      const rawToken = result.userSessionToken;
      this.activeUserSessionToken = rawToken;
      this.activeLocalUserId = String((result.user as { id?: string } | undefined)?.id || '');
      if (rememberMe) {
        this.persistRememberedToken(rawToken);
      } else {
        this.clearRememberedToken();
      }
      this.scheduleDeferredBackgroundSync();
      return this.stripTokenFromAuthPayload(result);
    }
    return result;
  }

  private resolveSafeCloudAuthOrigin(rawServerUrl?: string): URL | null {
    const clean = String(
      rawServerUrl || 'https://insiderview-cloud-sync.insiderview-app.workers.dev',
    )
      .trim()
      .replace(/\/+$/, '');
    try {
      const parsed = new URL(clean);
      const isLocalLoopback =
        parsed.protocol === 'http:' &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
      if (parsed.protocol !== 'https:' && !isLocalLoopback) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  /**
   * Single-hop Zero-Trust Email OTP verification: Electron Main directly calls Cloudflare
   * `/api/auth/otp/verify` and immediately establishes the local SQLite session (saving an
   * entire redundant `/api/auth/me` TLS round-trip!).
   */
  public async verifyEmailOtpAndLogin(params: {
    email: string;
    code: string;
    serverUrl?: string;
    rememberMe?: boolean;
  }): Promise<Record<string, unknown>> {
    const parsedUrl = this.resolveSafeCloudAuthOrigin(params?.serverUrl);
    if (!parsedUrl) {
      return { ok: false, authenticated: false, error: 'Invalid Cloud Auth server URL.' };
    }
    const cleanEmail = String(params?.email || '').trim().toLowerCase();
    const cleanCode = String(params?.code || '').replace(/\D/g, '').slice(0, 6);
    if (!cleanEmail || cleanCode.length !== 6) {
      return { ok: false, authenticated: false, error: 'Please enter a valid email and 6-digit code.' };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetch(`${parsedUrl.origin}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ email: cleanEmail, code: cleanCode }),
        signal: controller.signal,
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        token?: string;
        refreshToken?: string | null;
        user?: { id: string; email: string; displayName: string };
        error?: string;
      } | null;
      if (!res.ok || !body?.ok || !body.token || !body.user?.email) {
        return {
          ok: false,
          authenticated: false,
          error: body?.error || `Verification failed (HTTP ${res.status}).`,
        };
      }
      if (!this.storage?.isStarted()) {
        return { ok: false, authenticated: false, error: 'Local storage engine is not initialized yet.' };
      }
      const rememberMe = params?.rememberMe !== false;
      const result = this.storage.appStore.upsertCloudVerifiedUserSession({
        email: body.user.email,
        fullName: body.user.displayName || body.user.email.split('@')[0] || 'Trader',
        provider: 'EMAIL_OTP',
        rememberMe,
      });
      if (result.authenticated && typeof result.userSessionToken === 'string') {
        const rawToken = result.userSessionToken;
        this.activeUserSessionToken = rawToken;
        this.activeLocalUserId = String((result.user as { id?: string } | undefined)?.id || '');
        if (rememberMe) {
          this.persistRememberedToken(rawToken);
        } else {
          this.clearRememberedToken();
        }
        this.scheduleDeferredBackgroundSync();
        return {
          ...this.stripTokenFromAuthPayload(result),
          cloudToken: body.token,
          cloudRefreshToken: typeof body.refreshToken === 'string' ? body.refreshToken : null,
          cloudUser: body.user,
        };
      }
      return result;
    } catch (err) {
      return {
        ok: false,
        authenticated: false,
        error: err instanceof Error ? err.message : 'Unable to reach Cloudflare Auth Worker.',
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Single-hop Zero-Trust Google OAuth poll: Electron Main polls Cloudflare `/api/auth/google/poll`
   * directly and unlocks local SQLite session immediately upon completion with ZERO extra round-trip.
   */
  public async pollGoogleOAuthAndLogin(params: {
    state: string;
    serverUrl?: string;
    rememberMe?: boolean;
  }): Promise<Record<string, unknown>> {
    const parsedUrl = this.resolveSafeCloudAuthOrigin(params?.serverUrl);
    if (!parsedUrl) {
      return { ok: false, status: 'error', error: 'Invalid Cloud Auth server URL.' };
    }
    const cleanState = String(params?.state || '').trim();
    if (cleanState.length < 16 || cleanState.length > 1024) {
      return { ok: false, status: 'error', error: 'Invalid OAuth state.' };
    }
    if (!this.storage?.isStarted()) {
      return { ok: true, status: 'pending' };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(
        `${parsedUrl.origin}/api/auth/google/poll?state=${encodeURIComponent(cleanState)}`,
        { method: 'GET', headers: { Accept: 'application/json' }, signal: controller.signal },
      );
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: string;
        token?: string;
        refreshToken?: string | null;
        user?: { id: string; email: string; displayName: string };
        error?: string;
      } | null;

      if (body?.status === 'pending') {
        return { ok: true, status: 'pending' };
      }
      if (body?.status !== 'completed' || !body.token || !body.user?.email) {
        return {
          ok: false,
          status: body?.status === 'expired' ? 'expired' : 'error',
          error: body?.error || 'Google Sign-In did not complete.',
        };
      }
      if (!this.storage?.isStarted()) {
        return { ok: false, status: 'error', error: 'Local storage engine is not initialized yet.' };
      }
      const rememberMe = params?.rememberMe !== false;
      const result = this.storage.appStore.upsertCloudVerifiedUserSession({
        email: body.user.email,
        fullName: body.user.displayName || body.user.email.split('@')[0] || 'Trader',
        provider: 'GOOGLE',
        rememberMe,
      });
      if (result.authenticated && typeof result.userSessionToken === 'string') {
        const rawToken = result.userSessionToken;
        this.activeUserSessionToken = rawToken;
        this.activeLocalUserId = String((result.user as { id?: string } | undefined)?.id || '');
        if (rememberMe) {
          this.persistRememberedToken(rawToken);
        } else {
          this.clearRememberedToken();
        }
        this.scheduleDeferredBackgroundSync();
        return {
          ok: true,
          status: 'completed',
          cloudToken: body.token,
          cloudRefreshToken: typeof body.refreshToken === 'string' ? body.refreshToken : null,
          cloudUser: body.user,
          session: this.stripTokenFromAuthPayload(result),
        };
      }
      return { ok: false, status: 'error', error: 'Could not establish local session.' };
    } catch (err) {
      return {
        ok: false,
        status: 'error',
        error: err instanceof Error ? err.message : 'Unable to reach Cloudflare Auth Worker.',
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Single-hop Zero-Trust Password Reset via 6-Digit Email OTP:
   * 1. Electron Main calls Cloudflare `POST /api/auth/password/reset` (verifies OTP + updates D1 PBKDF2 password).
   * 2. Immediately updates local SQLite scrypt password, revokes old sessions, and signs user in cleanly!
   */
  public async resetPasswordWithEmailOtp(params: {
    email: string;
    code: string;
    newPassword: string;
    serverUrl?: string;
    rememberMe?: boolean;
  }): Promise<Record<string, unknown>> {
    const parsedUrl = this.resolveSafeCloudAuthOrigin(params?.serverUrl);
    if (!parsedUrl) {
      return { ok: false, authenticated: false, error: 'Invalid Cloud Auth server URL.' };
    }
    const cleanEmail = String(params?.email || '').trim().toLowerCase();
    const cleanCode = String(params?.code || '').replace(/\D/g, '').slice(0, 6);
    const newPassword = String(params?.newPassword || '');
    if (!cleanEmail || cleanCode.length !== 6) {
      return { ok: false, authenticated: false, error: 'Please enter a valid email and 6-digit reset code.' };
    }
    if (
      newPassword.length < 8 ||
      newPassword.length > 128 ||
      !/[A-Z]/.test(newPassword) ||
      !/[a-z]/.test(newPassword) ||
      !/[0-9]/.test(newPassword) ||
      !/[^A-Za-z0-9]/.test(newPassword)
    ) {
      return {
        ok: false,
        authenticated: false,
        error: 'New password must be 8+ characters with uppercase, lowercase, number, and symbol.',
      };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetch(`${parsedUrl.origin}/api/auth/password/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ email: cleanEmail, code: cleanCode, newPassword }),
        signal: controller.signal,
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        token?: string;
        refreshToken?: string | null;
        user?: { id: string; email: string; displayName: string };
        error?: string;
      } | null;
      if (!res.ok || !body?.ok || !body.token || !body.user?.email) {
        return {
          ok: false,
          authenticated: false,
          error: body?.error || `Password reset failed (HTTP ${res.status}).`,
        };
      }
      if (!this.storage?.isStarted()) {
        return { ok: false, authenticated: false, error: 'Local storage engine is not initialized yet.' };
      }
      const rememberMe = params?.rememberMe !== false;
      const result = await this.storage.appStore.resetPasswordForVerifiedEmailAsync({
        email: body.user.email,
        newPassword,
        fullName: body.user.displayName,
        rememberMe,
      });
      if (result.authenticated && typeof result.userSessionToken === 'string') {
        const rawToken = result.userSessionToken;
        this.activeUserSessionToken = rawToken;
        this.activeLocalUserId = String((result.user as { id?: string } | undefined)?.id || '');
        if (rememberMe) {
          this.persistRememberedToken(rawToken);
        } else {
          this.clearRememberedToken();
        }
        this.scheduleDeferredBackgroundSync();
        return {
          ...this.stripTokenFromAuthPayload(result),
          cloudToken: body.token,
          cloudRefreshToken: typeof body.refreshToken === 'string' ? body.refreshToken : null,
          cloudUser: body.user,
        };
      }
      return result;
    } catch (err) {
      return {
        ok: false,
        authenticated: false,
        error: err instanceof Error ? err.message : 'Unable to reach Cloudflare Auth Worker.',
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  public async getCurrentUserSession(): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (!this.storage?.isStarted()) {
        return {
          authenticated: false,
          cloudSyncActive: false,
          authProvider: 'LOCAL_SQLITE',
          hasRegisteredUsers: false,
        };
      }
      const hasRegisteredUsers = this.storage.appStore.hasAnyRegisteredUsers();
      const token = this.activeUserSessionToken ?? this.readRememberedToken();
      if (!token) {
        this.activeLocalUserId = null;
        return {
          authenticated: false,
          cloudSyncActive: false,
          authProvider: 'LOCAL_SQLITE',
          hasRegisteredUsers,
        };
      }
      const verified = this.storage.appStore.validateUserSession(token);
      if (!verified) {
        this.activeUserSessionToken = null;
        this.activeLocalUserId = null;
        this.clearRememberedToken();
        return {
          authenticated: false,
          cloudSyncActive: false,
          authProvider: 'LOCAL_SQLITE',
          hasRegisteredUsers,
        };
      }
      this.activeUserSessionToken = token;
      this.activeLocalUserId = verified.userId;
      this.scheduleDeferredBackgroundSync();
      return {
        ...verified.payload,
        hasRegisteredUsers,
      };
    }
    const token = this.activeUserSessionToken ?? this.readRememberedToken();
    if (!token) {
      return { authenticated: false, cloudSyncActive: false, authProvider: 'LOCAL_SQLITE' };
    }
    const url = `http://127.0.0.1:${this.port}/api/v1/auth/session`;
    try {
      const response = await this.fetchWithTimeout(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.sessionToken}`,
          'X-User-Session': token,
          Accept: 'application/json',
        },
      });
      if (!response.ok) {
        this.activeUserSessionToken = null;
        this.clearRememberedToken();
        return { authenticated: false, cloudSyncActive: false, authProvider: 'LOCAL_SQLITE' };
      }
      this.activeUserSessionToken = token;
      const data = (await response.json()) as Record<string, unknown>;
      return {
        ok: true,
        ...this.stripTokenFromAuthPayload(data),
      };
    } catch {
      return { authenticated: false, cloudSyncActive: false, authProvider: 'LOCAL_SQLITE' };
    }
  }

  public async logoutUserAccount(): Promise<Record<string, unknown>> {
    const token = this.activeUserSessionToken ?? this.readRememberedToken();
    this.activeUserSessionToken = null;
    this.activeLocalUserId = null;
    this.clearRememberedToken();
    if (!this.port) {
      const revoked =
        Boolean(token) && this.storage?.isStarted()
          ? this.storage.appStore.revokeUserSession(token!)
          : false;
      return { status: 'LOGGED_OUT', revoked };
    }
    if (!token) {
      return { status: 'LOGGED_OUT', revoked: false };
    }
    const url = `http://127.0.0.1:${this.port}/api/v1/auth/logout`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.sessionToken}`,
        'X-User-Session': token,
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      return { status: 'LOGGED_OUT', revoked: false };
    }
    return (await response.json()) as Record<string, unknown>;
  }

  public async importLegacyWorkspaceForUser(importValues: boolean): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.storage?.isStarted() && this.activeLocalUserId) {
        return this.storage.appStore.importLegacyWorkspaceKeysForUser(
          this.activeLocalUserId,
          importValues,
        );
      }
      return { ok: true, imported: false, importedKeys: [] };
    }
    if (!this.activeUserSessionToken) {
      throw new Error('Active user session required');
    }
    return this.authenticatedPost('/api/v1/auth/import-legacy-workspace', { importValues });
  }

  public async getUserWorkspace(): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.storage?.isStarted()) {
        const workspace = this.activeLocalUserId
          ? this.storage.appStore.getWorkspaceKeysForUser(this.activeLocalUserId)
          : this.storage.appStore.getAllWorkspaceKeys();
        return { userId: this.activeLocalUserId, workspace, settings: workspace };
      }
      return { workspace: {}, settings: {} };
    }
    if (!this.activeUserSessionToken) {
      throw new Error('Active user session required');
    }
    return this.authenticatedGet('/api/v1/user/workspace');
  }

  public async saveUserWorkspaceKey(params: {
    key: string;
    value: Record<string, unknown>;
    category?: string;
    expectedVersion?: number;
  }): Promise<Record<string, unknown>> {
    if (!this.port) {
      if (this.storage?.isStarted()) {
        if (this.activeLocalUserId) {
          return this.storage.appStore.saveWorkspaceKeyForUser(
            this.activeLocalUserId,
            params.key,
            params.value,
            params.category,
          );
        }
        return this.storage.appStore.saveWorkspaceKey(params.key, params.value, params.category);
      }
      return { ok: true, key: params.key };
    }
    if (!this.activeUserSessionToken) {
      throw new Error('Active user session required');
    }
    const endpointPath = `/api/v1/user/workspace/${encodeURIComponent(params.key)}`;
    const url = `http://127.0.0.1:${this.port}${endpointPath}`;
    const payloadBody = JSON.stringify({
      value: params.value,
      category: params.category ?? 'workspace',
      expectedVersion: params.expectedVersion,
    });

    const maxAttempts = 3;
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await fetch(url, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${this.sessionToken}`,
            'X-User-Session': this.activeUserSessionToken,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: payloadBody,
        });
        if (response.ok) {
          return (await response.json()) as Record<string, unknown>;
        }
        const errMsg = await this.extractErrorMessage(response);
        if ((response.status === 503 || response.status === 500) && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, attempt * 60));
          continue;
        }
        throw new Error(errMsg);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < maxAttempts && !lastError.message.includes('Active user session required')) {
          await new Promise((r) => setTimeout(r, attempt * 60));
          continue;
        }
        throw lastError;
      }
    }
    throw lastError ?? new Error('Failed to save user workspace key');
  }

  private async authenticatedGet<T>(endpointPath: string, timeoutMs?: number): Promise<T> {
    if (!this.port) {
      throw new Error('Backend port is not initialized');
    }
    const url = `http://127.0.0.1:${this.port}${endpointPath}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.sessionToken}`,
      Accept: 'application/json',
    };
    if (this.activeUserSessionToken) {
      headers['X-User-Session'] = this.activeUserSessionToken;
    }
    const defaultTimeout = endpointPath.includes('/footprint') || endpointPath.includes('/candles')
      ? 75000
      : 15000;
    const response = await this.fetchWithTimeout(
      url,
      {
        method: 'GET',
        headers,
      },
      timeoutMs ?? defaultTimeout,
    );
    if (!response.ok) {
      throw new Error(`Backend HTTP ${response.status} on ${endpointPath}`);
    }
    return (await response.json()) as T;
  }

  private async authenticatedPost<T>(
    endpointPath: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    if (!this.port) {
      throw new Error('Backend port is not initialized');
    }
    const url = `http://127.0.0.1:${this.port}${endpointPath}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.sessionToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.activeUserSessionToken) {
      headers['X-User-Session'] = this.activeUserSessionToken;
    }
    const timeoutMs =
      endpointPath.includes('/scripts/run')
        ? 75000
        : endpointPath.includes('/ai/chat')
          ? 35000
          : 15000;
    const response = await this.fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      },
      timeoutMs,
    );
    if (!response.ok) {
      throw new Error(`Backend HTTP ${response.status} on POST ${endpointPath}`);
    }
    return (await response.json()) as T;
  }

  private async authenticatedDelete<T>(endpointPath: string): Promise<T> {
    if (!this.port) {
      throw new Error('Backend port is not initialized');
    }
    const url = `http://127.0.0.1:${this.port}${endpointPath}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.sessionToken}`,
      Accept: 'application/json',
    };
    if (this.activeUserSessionToken) {
      headers['X-User-Session'] = this.activeUserSessionToken;
    }
    const response = await this.fetchWithTimeout(url, {
      method: 'DELETE',
      headers,
    });
    if (!response.ok) {
      throw new Error(`Backend HTTP ${response.status} on DELETE ${endpointPath}`);
    }
    return (await response.json()) as T;
  }

  public async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = this.performStop().finally(() => {
      this.stopPromise = null;
    });
    return this.stopPromise;
  }

  public getForexSyncStatus(): ForexBootstrapSyncStatus | null {
    return this.forexBootstrapSync ? this.forexBootstrapSync.getStatus() : null;
  }

  public pauseForexSync(): ForexBootstrapSyncStatus | null {
    return this.forexBootstrapSync ? this.forexBootstrapSync.pause() : null;
  }

  public resumeForexSync(): ForexBootstrapSyncStatus | null {
    return this.forexBootstrapSync ? this.forexBootstrapSync.resume() : null;
  }

  public prioritizeForexSync(symbol: string): ForexBootstrapSyncStatus | null {
    if (!this.forexBootstrapSync) return null;
    this.forexBootstrapSync.prioritizeSymbol(symbol);
    return this.forexBootstrapSync.getStatus();
  }

  private async performStop(): Promise<void> {
    this.isShuttingDown = true;
    this.stopMainHealthMonitor();
    if (this.forexSyncDeferTimer) {
      clearTimeout(this.forexSyncDeferTimer);
      this.forexSyncDeferTimer = null;
    }
    this.forexBootstrapSync?.stop();
    this.exnessSyncState = 'IDLE';
    this.exnessSyncPromise = null;
    this.exnessSyncRetryCount = 0;
    this.fyersSyncState = 'IDLE';
    this.fyersSyncPromise = null;
    this.fyersSyncRetryCount = 0;
    const proc = this.child;

    const teardownLocalSubsystems = async (): Promise<void> => {
      try {
        this.feedManager?.stop();
      } catch {
        // Non-fatal
      }
      try {
        this.liveBatcher?.stop();
      } catch {
        // Non-fatal
      }
      this.liveBatcher = null;
      if (this.storage?.isStarted()) {
        try {
          await this.storage.stop();
        } catch {
          // Non-fatal
        }
      }
    };

    if (!proc || proc.exitCode !== null || !proc.pid) {
      this.child = null;
      this.port = null;
      await teardownLocalSubsystems();
      this.setState('DISCONNECTED', null);
      return;
    }

    const pid = proc.pid;
    logDesktopEvent('backend_shutdown_initiated', `Stopping Python backend PID ${pid}`, 'INFO', { pid });

    const waitForExit = (timeoutMs: number): Promise<boolean> =>
      new Promise((resolve) => {
        if (proc.exitCode !== null || proc.signalCode !== null) {
          resolve(true);
          return;
        }
        const onExit = () => {
          clearTimeout(timeout);
          resolve(true);
        };
        const timeout = setTimeout(() => {
          proc.removeListener('exit', onExit);
          resolve(proc.exitCode !== null || proc.signalCode !== null);
        }, timeoutMs);
        proc.once('exit', onExit);
      });

    try {
      // 1. First attempt: Authenticated graceful HTTP shutdown request
      let gracefulSent = false;
      if (this.port) {
        try {
          const url = this.usePlatformV2
            ? `http://127.0.0.1:${this.port}/api/v2/shutdown`
            : `http://127.0.0.1:${this.port}/api/v1/system/shutdown`;
          const resp = await fetch(url, {
            method: 'POST',
            headers: this.usePlatformV2
              ? { 'Content-Type': 'application/json' }
              : {
                  Authorization: `Bearer ${this.sessionToken}`,
                  'Content-Type': 'application/json',
                },
            signal: AbortSignal.timeout(800),
          });
          if (resp.ok) {
            gracefulSent = true;
            logDesktopEvent(
              'backend_graceful_shutdown_sent',
              `Graceful shutdown HTTP request acknowledged by Python backend PID ${pid}`,
              'INFO',
              { pid },
            );
          }
        } catch {
          // Backend HTTP may already be unavailable or timing out; proceed to wait / process signals
        }
      }

      // On Unix or if HTTP failed, dispatch SIGTERM
      if (!gracefulSent && process.platform !== 'win32') {
        try {
          proc.kill('SIGTERM');
        } catch {
          // Process may already have exited
        }
      }

      // 2. Allow bounded graceful exit period (up to 1800ms)
      let exited = await waitForExit(1800);
      const shutdownMode: 'GRACEFUL' | 'FORCED' = exited ? 'GRACEFUL' : 'FORCED';

      // 3. Controlled escalation: If not exited within graceful budget, terminate process tree
      if (!exited) {
        logDesktopEvent(
          'backend_forced_escalation',
          `Python backend PID ${pid} did not exit within graceful timeout; escalating to forced termination`,
          'WARN',
          { pid },
        );
        try {
          if (process.platform === 'win32') {
            await promisify(execFile)('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
              timeout: 1500,
              windowsHide: true,
            });
          } else {
            proc.kill('SIGKILL');
          }
        } catch {
          // Verify process exit below; never assume termination succeeded
        }
        exited = await waitForExit(1500);
      }

      if (!exited) {
        const message = `Python backend PID ${pid} survived forced shutdown.`;
        this.setState('ERROR', message);
        logDesktopEvent('backend_shutdown_incomplete', message, 'ERROR', { pid });
        throw new Error(message);
      }

      if (this.child === proc) {
        this.child = null;
      }
      this.port = null;
      this.setState('DISCONNECTED', null);
      logDesktopEvent(
        'backend_shutdown_complete',
        `Python backend PID ${pid} terminated (${shutdownMode})`,
        'INFO',
        {
          pid,
          mode: shutdownMode,
          clean: shutdownMode === 'GRACEFUL',
        },
      );
    } finally {
      await teardownLocalSubsystems();
    }
  }
}
