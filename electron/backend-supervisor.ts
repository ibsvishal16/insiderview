import { spawn, ChildProcess, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { app, safeStorage } from 'electron';
import { logDesktopEvent } from './logger';

export type BackendConnectionState = 'STARTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR';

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
  private lastHealth: BackendHealthStatus['database'] = null;
  private lastUptime: number | null = null;
  private lastError: string | null = null;
  private isShuttingDown = false;
  private startPromise: Promise<BackendHealthStatus> | null = null;
  private stopPromise: Promise<void> | null = null;
  private lastStderrTail = '';
  private consecutiveHealthFailures = 0;
  private localWs: WebSocket | null = null;
  private localWsReconnectTimer: NodeJS.Timeout | null = null;
  private readonly projectRoot: string;
  private exnessSyncState: 'IDLE' | 'PENDING' | 'SUCCESS' | 'FAILED' = 'IDLE';
  private exnessSyncPromise: Promise<void> | null = null;
  private exnessSyncRetryCount = 0;
  private readonly maxExnessSyncRetries = 3;
  private fyersSyncState: 'IDLE' | 'PENDING' | 'SUCCESS' | 'FAILED' = 'IDLE';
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

  constructor(
    projectRoot: string,
    onStateChange?: (status: BackendHealthStatus) => void,
    onStreamEvent?: (event: {
      type: string;
      seq: number;
      timestampMs: number;
      payload: Record<string, unknown>;
    }) => void,
  ) {
    this.projectRoot = projectRoot;
    this.sessionToken = crypto.randomBytes(32).toString('hex');
    this.onStateChange = onStateChange;
    this.onStreamEvent = onStreamEvent;
  }

  public getStatus(): BackendHealthStatus {
    return {
      state: this.state,
      port: this.port,
      uptimeSeconds: this.lastUptime,
      database: this.lastHealth,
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
      return {
        executable: venvPython,
        cwd: backendDir,
        argsPrefix: [path.join(backendDir, 'main.py')],
      };
    }

    const packagedCandidates = [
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

  private async performStart(): Promise<BackendHealthStatus> {
    this.isShuttingDown = false;
    this.lastStderrTail = '';
    this.consecutiveHealthFailures = 0;
    this.setState('STARTING');

    try {
      this.port = await this.allocateFreePort();
      if (this.isShuttingDown) {
        this.setState('DISCONNECTED', null);
        return this.getStatus();
      }
      const { executable, cwd, argsPrefix } = this.resolvePythonExecutable();
      if (this.isShuttingDown) {
        this.setState('DISCONNECTED', null);
        return this.getStatus();
      }

      const args = [
        ...argsPrefix,
        '--host',
        '127.0.0.1',
        '--port',
        String(this.port),
        '--parent-pid',
        String(process.pid),
      ];

      logDesktopEvent('backend_spawn_initiated', 'Spawning Python 3.12 FastAPI sidecar', 'INFO', {
        executable,
        port: this.port,
        parentPid: process.pid,
      });

      const childEnv: Record<string, string | undefined> = {};
      const inheritedRuntimeKeys = [
        'PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA',
        'PROGRAMDATA', 'USERPROFILE', 'HOME', 'OS', 'PROCESSOR_ARCHITECTURE',
        'NUMBER_OF_PROCESSORS',
      ];
      for (const key of inheritedRuntimeKeys) {
        if (process.env[key] !== undefined) childEnv[key] = process.env[key];
      }
      Object.assign(childEnv, {
        INSIDERVIEW_SESSION_TOKEN: this.sessionToken,
        INSIDERVIEW_AUTO_DISCOVER: process.env.INSIDERVIEW_AUTO_DISCOVER === '0' ? '0' : '1',
        INSIDERVIEW_CANDLE_RETENTION_DAYS: process.env.INSIDERVIEW_CANDLE_RETENTION_DAYS,
        PYTHONUNBUFFERED: '1',
      });

      // SEC-01 Remediation: Credentials and provider endpoints MUST originate strictly from
      // trusted environment configuration or the user's encrypted local database.
      // Under NO circumstances should hardcoded vendor credentials or private API keys be used as fallbacks.
      if (process.env.INSIDERVIEW_EXNESS_ENABLED !== undefined) {
        childEnv.INSIDERVIEW_EXNESS_ENABLED = process.env.INSIDERVIEW_EXNESS_ENABLED;
      }
      if (process.env.INSIDERVIEW_EXNESS_ACCOUNT_ID) {
        childEnv.INSIDERVIEW_EXNESS_ACCOUNT_ID = process.env.INSIDERVIEW_EXNESS_ACCOUNT_ID;
      }
      if (process.env.INSIDERVIEW_EXNESS_API_KEY) {
        childEnv.INSIDERVIEW_EXNESS_API_KEY = process.env.INSIDERVIEW_EXNESS_API_KEY;
      }
      if (process.env.INSIDERVIEW_EXNESS_API_SECRET) {
        childEnv.INSIDERVIEW_EXNESS_API_SECRET = process.env.INSIDERVIEW_EXNESS_API_SECRET;
      }
      if (process.env.INSIDERVIEW_EXNESS_REST_BASE_URL) {
        childEnv.INSIDERVIEW_EXNESS_REST_BASE_URL = process.env.INSIDERVIEW_EXNESS_REST_BASE_URL;
      }
      if (process.env.INSIDERVIEW_EXNESS_WS_URL) {
        childEnv.INSIDERVIEW_EXNESS_WS_URL = process.env.INSIDERVIEW_EXNESS_WS_URL;
      }

      this.child = spawn(executable, args, {
        cwd,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.attachChildPipeDrains(this.child);

      this.child.on('exit', (code, signal) => {
        logDesktopEvent('backend_process_exited', 'Python backend process exited', this.isShuttingDown ? 'INFO' : 'ERROR', {
          code,
          signal,
          expectedShutdown: this.isShuttingDown,
        });
        this.child = null;
        if (!this.isShuttingDown) {
          this.setState('DISCONNECTED', `Backend process exited unexpectedly (code=${code})`);
        }
      });

      this.child.on('error', (err) => {
        logDesktopEvent('backend_process_error', `Backend child process error: ${err.message}`, 'ERROR');
        this.setState('ERROR', err.message);
      });

      await this.waitForHealthy(75000);
      if (this.isShuttingDown) {
        this.setState('DISCONNECTED', null);
        return this.getStatus();
      }
      this.connectLocalWebSocket();
      return this.getStatus();
    } catch (err) {
      if (this.child && this.child.exitCode === null) {
        try {
          await this.performStop();
        } catch {
          // Ignore secondary cleanup error during startup failure
        }
      }
      this.child = null;
      this.port = null;
      if (this.isShuttingDown) {
        this.setState('DISCONNECTED', null);
        return this.getStatus();
      }
      const baseMsg = err instanceof Error ? err.message : String(err);
      const message = this.lastStderrTail ? `${baseMsg} (${this.lastStderrTail})` : baseMsg;
      logDesktopEvent('backend_startup_failed', `Failed to start backend: ${message}`, 'ERROR');
      this.setState('ERROR', message);
      throw err;
    }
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
      if (!this.localWs || this.localWs.readyState !== WebSocket.OPEN) {
        this.connectLocalWebSocket();
      }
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
      throw new Error('Backend port is not initialized');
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
    let filePath: string;
    try {
      filePath = this.getExnessCredentialFilePath();
    } catch {
      return null;
    }

    try {
      if (!fs.existsSync(filePath)) {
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
        logDesktopEvent('exness_decrypt_empty', 'Decrypted credential buffer is empty; purging file', 'WARN');
        this.clearExnessSecureCredentials();
        return null;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(decrypted);
      } catch {
        logDesktopEvent('exness_decrypt_invalid_json', 'Decrypted payload is not valid JSON; purging corrupted file', 'WARN');
        this.clearExnessSecureCredentials();
        return null;
      }

      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        logDesktopEvent('exness_decrypt_invalid_structure', 'Decrypted JSON is not an object; purging corrupted file', 'WARN');
        this.clearExnessSecureCredentials();
        return null;
      }

      const rec = parsed as Record<string, unknown>;
      if (
        typeof rec.apiKey !== 'string' ||
        !rec.apiKey.trim() ||
        typeof rec.apiSecret !== 'string' ||
        !rec.apiSecret.trim()
      ) {
        logDesktopEvent('exness_decrypt_missing_keys', 'Decrypted credentials lack valid apiKey or apiSecret; purging', 'WARN');
        this.clearExnessSecureCredentials();
        return null;
      }

      return {
        apiKey: rec.apiKey.trim(),
        apiSecret: rec.apiSecret.trim(),
        accountId: typeof rec.accountId === 'string' && rec.accountId.trim() ? rec.accountId.trim() : null,
      };
    } catch (err) {
      logDesktopEvent(
        'exness_decrypt_corrupted',
        'Failed to decrypt stored Exness credentials; purging corrupted file',
        'WARN',
      );
      this.clearExnessSecureCredentials();
      return null;
    }
  }

  public clearExnessSecureCredentials(): { success: boolean; error?: string } {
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

  public async getExnessConfig(): Promise<Record<string, unknown>> {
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

    const hasNewKey = rawApiKey && !rawApiKey.startsWith('****');
    const hasNewSecret = rawApiSecret && !rawApiSecret.startsWith('****');

    if (hasNewKey || hasNewSecret) {
      if (!safeStorage.isEncryptionAvailable()) {
        logDesktopEvent(
          'exness_save_failed_closed',
          'Attempted to save Exness credentials while safeStorage encryption is unavailable',
          'WARN',
        );
        return {
          success: false,
          error: 'DPAPI encryption is unavailable on this system. Persistent Exness credentials cannot be saved.',
        };
      }

      const existing = this.readExnessSecureCredentials();
      const credsToPersist = {
        accountId: rawAccountId || existing?.accountId,
        apiKey: hasNewKey ? rawApiKey : existing?.apiKey,
        apiSecret: hasNewSecret ? rawApiSecret : existing?.apiSecret,
      };

      if (credsToPersist.apiKey && credsToPersist.apiSecret) {
        const saveRes = this.saveExnessSecureCredentials(credsToPersist);
        if (!saveRes.success) {
          return {
            success: false,
            error: saveRes.error || 'Failed to securely store Exness credentials.',
          };
        }
      }
    }

    const configResult = await this.authenticatedPost<Record<string, unknown>>('/api/v1/providers/exness/config', payload);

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
    let filePath: string;
    try { filePath = this.getFyersCredentialFilePath(); } catch { return null; }
    try {
      if (!fs.existsSync(filePath) || !safeStorage.isEncryptionAvailable()) return null;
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
      if (!result.secretKey && !result.accessToken) throw new Error('No valid FYERS credentials');
      return result;
    } catch {
      logDesktopEvent('fyers_secure_storage_corrupt', 'Failed to decrypt stored FYERS credentials', 'WARN');
      this.clearFyersSecureCredentials();
      return null;
    }
  }

  public clearFyersSecureCredentials(): { success: boolean; error?: string } {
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

  public async getFyersConfig(): Promise<Record<string, unknown>> {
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

  public async disconnectFyers(): Promise<Record<string, unknown>> {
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
    coverage?: Record<string, unknown>;
  }> {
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

  public async getFootprint(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<Record<string, unknown>> {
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

  public async getDiagnostics(): Promise<Record<string, unknown>> {
    return this.authenticatedGet('/api/v1/diagnostics');
  }

  public async getStreamStatus(): Promise<Record<string, unknown>> {
    return this.authenticatedGet('/api/v1/stream/status');
  }

  public async subscribeStream(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    exclusiveView?: boolean;
    autoBackfill?: boolean;
  }): Promise<Record<string, unknown>> {
    const res = await this.authenticatedPost<Record<string, unknown>>('/api/v1/stream/subscribe', params);
    if (params.instrumentId?.startsWith('FYERS:') || res?.provider === 'FYERS') {
      void this.syncActiveFyersSessionToVault();
    }
    return res;
  }

  public async unsubscribeStream(params: {
    instrumentId: string;
    timeframe?: string;
  }): Promise<Record<string, unknown>> {
    return this.authenticatedPost('/api/v1/stream/unsubscribe', params);
  }

  public async getOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
    aggregationStep?: number;
    forceRefresh?: boolean;
  }): Promise<Record<string, unknown>> {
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

  public async resyncOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
    aggregationStep?: number;
  }): Promise<Record<string, unknown>> {
    return this.authenticatedPost<Record<string, unknown>>('/api/v1/orderbook/resync', params);
  }

  public async getHeatmap(params: {
    instrumentId?: string;
    symbol: string;
    startTimeMs?: number;
    endTimeMs?: number;
    priceStep?: number;
    limit?: number;
  }): Promise<Record<string, unknown>> {
    const query = new URLSearchParams({
      symbol: params.symbol,
      limit: String(params.limit ?? 600),
    });
    if (params.instrumentId) {
      query.set('instrumentId', params.instrumentId);
    }
    if (typeof params.startTimeMs === 'number' && Number.isFinite(params.startTimeMs)) {
      query.set('startTimeMs', String(params.startTimeMs));
    }
    if (typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs)) {
      query.set('endTimeMs', String(params.endTimeMs));
    }
    if (typeof params.priceStep === 'number' && Number.isFinite(params.priceStep) && params.priceStep > 0) {
      query.set('priceStep', String(params.priceStep));
    }
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/heatmap?${query.toString()}`);
  }

  public async getTimeSales(params: {
    instrumentId?: string;
    symbol: string;
    limit?: number;
    seedRecent?: boolean;
  }): Promise<Record<string, unknown>> {
    const query = new URLSearchParams({
      symbol: params.symbol,
      limit: String(params.limit ?? 100),
      seedRecent: String(params.seedRecent !== false),
    });
    if (params.instrumentId) {
      query.set('instrumentId', params.instrumentId);
    }
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/timesales?${query.toString()}`);
  }

  public async getOptionChain(params: {
    underlying?: string;
    provider?: string;
    expiry?: string;
    spot_price?: number;
  }): Promise<Record<string, unknown>> {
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

  public async getNseMovers(params: {
    universe?: string;
    limit?: number;
  }): Promise<Record<string, unknown>> {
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
  }): Promise<Record<string, unknown>> {
    const query = new URLSearchParams({
      market: params.market || 'ALL',
      thresholdPct: String(params.thresholdPct ?? 1.0),
      wallFilter: params.wallFilter || 'ALL',
    });
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/scanner/option-walls?${query.toString()}`);
  }

  public async getFiiDiiFlow(params: {
    days?: number;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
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
    const query = new URLSearchParams({
      market: String(params.market || 'CRYPTO').toUpperCase() === 'NSE' ? 'NSE' : 'CRYPTO',
      signalFilter: (params.signalFilter || 'ALL').toUpperCase(),
      refresh: params.refresh ? 'true' : 'false',
    });
    return this.authenticatedGet<Record<string, unknown>>(`/api/v1/scanner/orderflow?${query.toString()}`);
  }

  public async listPythonScripts(): Promise<Record<string, unknown>> {
    return this.authenticatedGet<Record<string, unknown>>('/api/v1/scripts');
  }

  public async savePythonScript(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.authenticatedPost<Record<string, unknown>>('/api/v1/scripts', payload);
  }

  public async deletePythonScript(scriptId: string): Promise<Record<string, unknown>> {
    return this.authenticatedDelete<Record<string, unknown>>(`/api/v1/scripts/${encodeURIComponent(scriptId)}`);
  }

  public async runPythonScript(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.authenticatedPost<Record<string, unknown>>('/api/v1/scripts/run', payload);
  }

  public async getAiConfig(): Promise<Record<string, unknown>> {
    return this.authenticatedGet<Record<string, unknown>>('/api/v1/ai/config');
  }

  public async saveAiConfig(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.authenticatedPost<Record<string, unknown>>('/api/v1/ai/config', payload);
  }

  public async sendAiChat(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.authenticatedPost<Record<string, unknown>>('/api/v1/ai/chat', payload);
  }

  private connectLocalWebSocket(): void {
    if (this.isShuttingDown || !this.port || typeof WebSocket === 'undefined') {
      return;
    }
    this.closeLocalWebSocket();
    try {
      const wsUrl = `ws://127.0.0.1:${this.port}/ws`;
      const ws = new WebSocket(wsUrl, [`insiderview-auth.${this.sessionToken}`]);
      this.localWs = ws;

      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as {
            type?: string;
            seq?: number;
            timestampMs?: number;
            payload?: Record<string, unknown>;
          };
          if (parsed && typeof parsed.type === 'string' && this.onStreamEvent) {
            this.onStreamEvent({
              type: parsed.type,
              seq: typeof parsed.seq === 'number' ? parsed.seq : 0,
              timestampMs: typeof parsed.timestampMs === 'number' ? parsed.timestampMs : Date.now(),
              payload: parsed.payload ?? {},
            });
          }
        } catch {
          // Ignore malformed WS message
        }
      };

      ws.onclose = () => {
        if (this.localWs === ws) {
          this.localWs = null;
        }
        if (!this.isShuttingDown && this.state === 'CONNECTED') {
          this.localWsReconnectTimer = setTimeout(() => {
            this.connectLocalWebSocket();
          }, 1500);
        }
      };

      ws.onerror = () => {
        // Error handled by onclose reconnect
      };
    } catch (err) {
      logDesktopEvent(
        'local_ws_connect_error',
        `Failed to connect local WebSocket bridge: ${String(err)}`,
        'WARN',
      );
    }
  }

  private closeLocalWebSocket(): void {
    if (this.localWsReconnectTimer) {
      clearTimeout(this.localWsReconnectTimer);
      this.localWsReconnectTimer = null;
    }
    if (this.localWs) {
      try {
        this.localWs.onclose = null;
        this.localWs.close();
      } catch {
        // Ignore close errors
      }
      this.localWs = null;
    }
  }

  public async getSetting(key: string): Promise<{
    key: string;
    exists: boolean;
    value: Record<string, unknown> | null;
    updatedAt: string | null;
  }> {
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
      throw new Error('Backend port is not initialized');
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
    } catch {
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

  public async registerUserAccount(params: {
    fullName: string;
    email: string;
    password: string;
    confirmPassword: string;
    acceptTerms: boolean;
    rememberMe?: boolean;
  }): Promise<Record<string, unknown>> {
    return this.submitAuthRequest('/api/v1/auth/register', params, params.rememberMe);
  }

  public async loginUserAccount(params: {
    email: string;
    password: string;
    rememberMe?: boolean;
  }): Promise<Record<string, unknown>> {
    return this.submitAuthRequest('/api/v1/auth/login', params, params.rememberMe);
  }

  public async getCurrentUserSession(): Promise<Record<string, unknown>> {
    if (!this.port) {
      return { authenticated: false, cloudSyncActive: false, authProvider: 'LOCAL_SQLITE' };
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
    this.clearRememberedToken();
    if (!this.port || !token) {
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
    if (!this.port || !this.activeUserSessionToken) {
      throw new Error('Active user session required');
    }
    return this.authenticatedPost('/api/v1/auth/import-legacy-workspace', { importValues });
  }

  public async getUserWorkspace(): Promise<Record<string, unknown>> {
    if (!this.port || !this.activeUserSessionToken) {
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
    if (!this.port || !this.activeUserSessionToken) {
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

  private async performStop(): Promise<void> {
    this.isShuttingDown = true;
    this.exnessSyncState = 'IDLE';
    this.exnessSyncPromise = null;
    this.exnessSyncRetryCount = 0;
    this.fyersSyncState = 'IDLE';
    this.fyersSyncPromise = null;
    this.fyersSyncRetryCount = 0;
    this.closeLocalWebSocket();
    const proc = this.child;

    if (!proc || proc.exitCode !== null || !proc.pid) {
      this.child = null;
      this.port = null;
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

    // 1. First attempt: Authenticated graceful HTTP shutdown request
    let gracefulSent = false;
    if (this.port) {
      try {
        const url = `http://127.0.0.1:${this.port}/api/v1/system/shutdown`;
        const resp = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.sessionToken}`,
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.timeout(1500),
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

    // 2. Allow bounded graceful exit period (up to 3000ms)
    let exited = await waitForExit(3000);
    let shutdownMode: 'GRACEFUL' | 'FORCED' = exited ? 'GRACEFUL' : 'FORCED';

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
          execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            timeout: 3000,
          });
        } else {
          proc.kill('SIGKILL');
        }
      } catch {
        // Verify process exit below; never assume termination succeeded
      }
      exited = await waitForExit(3000);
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
  }
}
