import { app, BrowserWindow, dialog, IpcMainInvokeEvent, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BackendSupervisor } from './backend-supervisor';
import { ShutdownOrchestrator } from './shutdown-orchestrator';
import type { RuntimeHealthWatchdog } from './watchdog';
import { OfflineUpdaterService } from './updater';
import { getTradingBrokerManager } from './brokers/broker-execution-manager';
import type { TradingBrokerId } from './brokers/trading-vault';
import { logDesktopEvent } from './logger';
import {
  closeTrackedOAuthBrowserWindow,
  focusDesktopWindow,
  openOAuthBrowserWindow,
} from './oauth-browser';
import { applySecurityPolicy, getPinnedWorkerOrigins } from './security';
import {
  fetchElectronEconomicNews,
  type ElectronEconomicNewsEvent,
} from './economic-news-feed';
import {
  fetchElectronCotReport,
  type ElectronCotReportResponse,
} from './cot-report-feed';

export class IpcSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IpcSecurityError';
  }
}

/**
 * Validates that an incoming IPC invocation originates strictly from
 * the expected main application window's top-level frame.
 * Rejects requests from subframes, detached frames, destroyed windows,
 * or unexpected webContents.
 */
export function validateIpcSender(
  event: IpcMainInvokeEvent,
  expectedWindow: BrowserWindow | Set<BrowserWindow>,
  channel?: string,
): void {
  const channelName = channel || 'unknown';

  if (expectedWindow instanceof Set) {
    if (expectedWindow.size === 0) {
      logDesktopEvent(
        'ipc_security_rejected',
        `IPC call rejected on channel '${channelName}': No active windows`,
        'WARN',
      );
      throw new IpcSecurityError('IPC request rejected: Target window unavailable.');
    }
    const senderWin = (typeof BrowserWindow.fromWebContents === 'function'
      ? BrowserWindow.fromWebContents(event.sender)
      : null) ?? ([...expectedWindow].find((w) => !w.isDestroyed() && w.webContents === event.sender) ?? null);
    if (!senderWin || !expectedWindow.has(senderWin) || senderWin.isDestroyed()) {
      logDesktopEvent(
        'ipc_security_rejected',
        `IPC call rejected on channel '${channelName}': Unauthorized webContents sender`,
        'WARN',
      );
      throw new IpcSecurityError('IPC request rejected: Unauthorized sender.');
    }
  } else {
    if (!expectedWindow || expectedWindow.isDestroyed()) {
      logDesktopEvent(
        'ipc_security_rejected',
        `IPC call rejected on channel '${channelName}': Target window unavailable or destroyed`,
        'WARN',
      );
      throw new IpcSecurityError('IPC request rejected: Target window unavailable.');
    }

    const expectedWebContents = expectedWindow.webContents;
    if (!expectedWebContents || expectedWebContents.isDestroyed()) {
      logDesktopEvent(
        'ipc_security_rejected',
        `IPC call rejected on channel '${channelName}': Target webContents destroyed`,
        'WARN',
      );
      throw new IpcSecurityError('IPC request rejected: Target window unavailable.');
    }

    // 1. Validate that event.sender is the expected main BrowserWindow webContents
    if (!event || event.sender !== expectedWebContents) {
      logDesktopEvent(
        'ipc_security_rejected',
        `IPC call rejected on channel '${channelName}': Unauthorized webContents sender`,
        'WARN',
      );
      throw new IpcSecurityError('IPC request rejected: Unauthorized sender.');
    }
  }

  // 2. Validate that event.senderFrame exists
  if (!event.senderFrame) {
    logDesktopEvent(
      'ipc_security_rejected',
      `IPC call rejected on channel '${channelName}': Missing sender frame`,
      'WARN',
    );
    throw new IpcSecurityError('IPC request rejected: Missing sender frame.');
  }

  // 3. Validate that event.senderFrame is exactly event.sender.mainFrame (rejects subframes/iframes)
  if (event.senderFrame !== event.sender.mainFrame) {
    logDesktopEvent(
      'ipc_security_rejected',
      `IPC call rejected on channel '${channelName}': Invocation from non-main frame or subframe`,
      'WARN',
    );
    throw new IpcSecurityError('IPC request rejected: Invocation from subframe is forbidden.');
  }
}

const TIMEFRAME_PATTERN = /^([1-9][0-9]{0,5})([smhDWMT])$/;
const TIMEFRAME_MAX_BY_UNIT: Record<string, number> = {
  T: 100_000,
  s: 300,
  m: 1440,
  h: 168,
  D: 365,
  W: 52,
  M: 60,
};

function sanitizeTimeframeParam(raw: unknown, fallback = '1h'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  const match = TIMEFRAME_PATTERN.exec(trimmed);
  if (!match) return fallback;
  const count = Number(match[1]);
  const unit = match[2];
  if (!Number.isInteger(count) || count < 1 || count > TIMEFRAME_MAX_BY_UNIT[unit]) {
    return fallback;
  }
  return trimmed;
}

const TRUSTED_CLOUD_HOSTS = new Set<string>([
  'app.insiderview.in',
  'insiderview.in',
  'insiderview-web.pages.dev',
  'insiderview.pages.dev',
]);

const ALLOWED_ORDER_PRODUCT_TYPES = new Set<'INTRADAY' | 'CNC' | 'MARGIN' | 'BO' | 'CO'>([
  'INTRADAY',
  'CNC',
  'MARGIN',
  'BO',
  'CO',
]);

function isTrustedCloudHostname(hostname: string, parsedOrigin: string): boolean {
  if (getPinnedWorkerOrigins().includes(parsedOrigin)) {
    return true;
  }
  const lower = hostname.toLowerCase();
  if (TRUSTED_CLOUD_HOSTS.has(lower)) {
    return true;
  }
  return (
    lower.endsWith('.insiderview.in') ||
    lower.endsWith('.insiderview-web.pages.dev') ||
    lower.endsWith('.insiderview.pages.dev')
  );
}

const CLOUD_FETCH_ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE']);
const CLOUD_FETCH_ALLOWED_HEADERS = new Set([
  'content-type',
  'accept',
  'authorization',
  'x-device-id',
  'x-client-platform',
  'x-integrity-token',
  'x-integrity-nonce',
]);

function validateTrustedCloudUrl(
  rawUrl: unknown,
  options: { required: boolean; label: string },
): string | undefined {
  if (rawUrl === undefined || rawUrl === null || (typeof rawUrl === 'string' && rawUrl.trim() === '')) {
    if (options.required) {
      throw new IpcSecurityError(`Invalid ${options.label}: URL is required.`);
    }
    return undefined;
  }
  if (typeof rawUrl !== 'string') {
    throw new IpcSecurityError(`Invalid ${options.label}: must be a string URL.`);
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 512) {
    throw new IpcSecurityError(`Invalid ${options.label}: URL exceeds maximum length.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new IpcSecurityError(`Invalid ${options.label}: malformed URL.`);
  }
  if (parsed.username || parsed.password) {
    throw new IpcSecurityError(`Invalid ${options.label}: embedded credentials are forbidden.`);
  }
  const isDevLoopback =
    app?.isPackaged !== true &&
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  const isTrustedHttps =
    parsed.protocol === 'https:' && isTrustedCloudHostname(parsed.hostname, parsed.origin);

  if (!isTrustedHttps && !isDevLoopback) {
    throw new IpcSecurityError(
      `Blocked untrusted ${options.label} '${parsed.origin}': only pinned HTTPS InsiderView/Worker origins are allowed.`,
    );
  }
  return parsed.origin;
}

const RESTRICTED_SETTINGS_EXACT_KEYS = new Set<string>([
  'ai_config',
  'saved_python_scripts',
]);
const RESTRICTED_SETTINGS_PREFIXES = [
  'provider_',
  'storage_',
  'auth_',
  'broker_',
  'secret_',
];

function assertSafePublicSettingKey(rawKey: unknown): string {
  const safeKey =
    typeof rawKey === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(rawKey)
      ? rawKey
      : 'chart_settings';
  const lower = safeKey.toLowerCase();
  if (
    RESTRICTED_SETTINGS_EXACT_KEYS.has(lower) ||
    RESTRICTED_SETTINGS_PREFIXES.some((prefix) => lower.startsWith(prefix))
  ) {
    throw new IpcSecurityError(
      `Direct settings access to protected key '${safeKey}' is forbidden; use its dedicated IPC channel.`,
    );
  }
  return safeKey;
}

/**
 * Registers strictly validated IPC handlers.
 * The permanent backend session token never leaves the Main Process.
 */
export function registerIpcHandlers(
  mainWindow: BrowserWindow,
  supervisor: BackendSupervisor,
  orchestrator?: ShutdownOrchestrator,
  watchdog?: RuntimeHealthWatchdog,
  sharedWindows?: Set<BrowserWindow>,
): void {
  const appWindows = sharedWindows ?? new Set<BrowserWindow>();
  appWindows.add(mainWindow);

  function handleSecure<T>(
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: any[]) => Promise<T> | T,
  ): void {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: any[]) => {
      validateIpcSender(event, appWindows, channel);
      if (orchestrator && orchestrator.isShuttingDown() && channel !== 'window:close') {
        logDesktopEvent(
          'ipc_rejected_during_shutdown',
          `IPC call on channel '${channel}' rejected: Application is shutting down`,
          'WARN',
          { channel, correlationId: orchestrator.getCorrelationId() },
        );
        throw new IpcSecurityError('IPC request rejected: Application is shutting down.');
      }
      return handler(event, ...args);
    });
  }
  handleSecure('system:get-status', async () => {
    try {
      return await supervisor.checkHealth();
    } catch {
      return supervisor.getStatus();
    }
  });

  handleSecure('system:get-diagnostics', async () => {
    return await supervisor.getDiagnostics();
  });

  handleSecure(
    'market:archive-cloud-hot-buffer',
    async (
      _event,
      params: {
        workerUrl: string;
        targets: Array<{
          instrumentId: string;
          provider: string;
          symbol: string;
          productType: string;
          timeframe: string;
        }>;
      },
    ) => {
      const safeUrl = validateTrustedCloudUrl(params?.workerUrl, {
        required: true,
        label: 'workerUrl',
      })!;
      const rawTargets = Array.isArray(params?.targets) ? params.targets.slice(0, 25) : [];
      const safeTargets = rawTargets
        .filter((t) => t && typeof t.symbol === 'string' && typeof t.provider === 'string')
        .map((t) => ({
          instrumentId: String(t.instrumentId || `${t.provider}:${t.symbol}`).slice(0, 120),
          provider: String(t.provider).trim().toUpperCase().slice(0, 40),
          symbol: String(t.symbol).trim().toUpperCase().slice(0, 40),
          productType: String(t.productType || 'SPOT').trim().toUpperCase().slice(0, 24),
          timeframe: sanitizeTimeframeParam(t.timeframe, '15m'),
        }));
      return supervisor.archiveCloudHotBuffer({
        workerUrl: safeUrl,
        targets: safeTargets,
      });
    },
  );

  handleSecure('system:get-about-info', async () => {
    const appPath = app.getAppPath();
    let commit = (process.env.INSIDERVIEW_BUILD_COMMIT || '').trim();
    let buildDateIso = (process.env.INSIDERVIEW_BUILD_DATE || '').trim();
    let duckdbVersion = '2.0.1-r.1';
    let pkgVersion = app.getVersion() || '0.2.0-beta.4';

    // Read package.json metadata cleanly without spawning child processes
    try {
      const pkgPath = path.join(appPath, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
          version?: string;
          dependencies?: Record<string, string>;
        };
        if (pkg.version) pkgVersion = pkg.version;
        if (pkg.dependencies?.['@duckdb/node-api']) {
          duckdbVersion = pkg.dependencies['@duckdb/node-api'].replace(/^[^0-9]*/, '');
        }
        if (!buildDateIso) {
          buildDateIso = fs.statSync(pkgPath).mtime.toISOString();
        }
      }
    } catch {
      // Keep safe defaults
    }

    // Resolve git HEAD commit hash + commit timestamp directly from .git (zero shell spawn)
    if (!commit) {
      try {
        const gitDir = path.join(appPath, '.git');
        const headPath = path.join(gitDir, 'HEAD');
        if (fs.existsSync(headPath)) {
          const headText = fs.readFileSync(headPath, 'utf8').trim();
          if (headText.startsWith('ref:')) {
            const refRel = headText.slice(4).trim();
            const refPath = path.join(gitDir, refRel);
            if (fs.existsSync(refPath)) {
              commit = fs.readFileSync(refPath, 'utf8').trim();
              buildDateIso = fs.statSync(refPath).mtime.toISOString();
            } else {
              const packedRefsPath = path.join(gitDir, 'packed-refs');
              if (fs.existsSync(packedRefsPath)) {
                const line = fs
                  .readFileSync(packedRefsPath, 'utf8')
                  .split(/\r?\n/)
                  .find((l) => l.endsWith(` ${refRel}`));
                if (line) commit = line.split(' ')[0].trim();
              }
            }
          } else if (/^[0-9a-f]{7,40}$/i.test(headText)) {
            commit = headText;
            buildDateIso = fs.statSync(headPath).mtime.toISOString();
          }
        }
      } catch {
        // Non-git packaged install
      }
    }

    if (!buildDateIso) {
      try {
        buildDateIso = fs.statSync(process.execPath).mtime.toISOString();
      } catch {
        buildDateIso = new Date().toISOString();
      }
    }

    const versions = process.versions as Record<string, string | undefined>;
    return {
      appName: 'Insiderview Desktop',
      version: pkgVersion,
      setupType: app.isPackaged ? 'user setup' : 'dev setup',
      commit: commit || 'release-build',
      date: buildDateIso,
      electron: versions.electron || 'unknown',
      electronBuildId: versions.electron_build_id || undefined,
      chromium: versions.chrome || 'unknown',
      node: versions.node || 'unknown',
      v8: versions.v8 || 'unknown',
      chartEngine: pkgVersion,
      duckdb: duckdbVersion,
      os: `${os.type()} ${os.arch()} ${os.release()}`,
    };
  });

  handleSecure(
    'instruments:list',
    async (
      _event,
      filter?: { category?: string; provider?: string; productType?: string; search?: string },
    ) => {
      const ALLOWED_CATEGORIES = ['ALL', 'FOREX', 'CRYPTO', 'SPOT', 'FUTURES', 'STOCK', 'INDEX', 'OPTIONS'];
      const ALLOWED_PROVIDERS = [
        'BINANCE',
        'BINANCE_SPOT',
        'BINANCE_FUTURES',
        'COINDCX',
        'COINDCX_SPOT',
        'COINDCX_FUTURES',
        'EXNESS',
        'EXNESS_API',
        'FYERS',
      ];
      const ALLOWED_PRODUCTS = ['SPOT', 'FUTURES', 'FOREX', 'STOCK', 'INDEX', 'OPTIONS'];

      let safeCategory: string | undefined = undefined;
      if (typeof filter?.category === 'string' && filter.category.trim().length > 0) {
        const cleanCat = filter.category.trim().toUpperCase();
        if (!ALLOWED_CATEGORIES.includes(cleanCat)) {
          return { count: 0, instruments: [] };
        }
        safeCategory = cleanCat;
      }

      let safeProvider: string | undefined = undefined;
      if (typeof filter?.provider === 'string' && filter.provider.trim().length > 0) {
        const cleanProv = filter.provider.trim().toUpperCase();
        if (!ALLOWED_PROVIDERS.includes(cleanProv)) {
          return { count: 0, instruments: [] };
        }
        safeProvider = cleanProv;
      }

      let safeProductType: string | undefined = undefined;
      if (typeof filter?.productType === 'string' && filter.productType.trim().length > 0) {
        const cleanProd = filter.productType.trim().toUpperCase();
        if (!ALLOWED_PRODUCTS.includes(cleanProd)) {
          return { count: 0, instruments: [] };
        }
        safeProductType = cleanProd;
      }

      if (safeProvider === 'BINANCE' && safeProductType === 'FUTURES') {
        return { count: 0, instruments: [] };
      }

      const safeSearch =
        typeof filter?.search === 'string' ? filter.search.slice(0, 40) : undefined;
      return await supervisor.listInstruments({
        category: safeCategory,
        provider: safeProvider,
        productType: safeProductType,
        search: safeSearch,
      });
    },
  );

  handleSecure('instruments:refresh', async () => {
    return await supervisor.refreshInstruments();
  });

  handleSecure('instruments:provider-status', async () => {
    return await supervisor.getProvidersStatus();
  });

  handleSecure(
    'quotes:batch',
    async (_event, params?: { symbols?: string[] }) => {
      const safeSymbols = Array.isArray(params?.symbols)
        ? params.symbols
            .filter((s): s is string => typeof s === 'string')
            .map((s) => s.replace(/[^A-Za-z0-9_: /.-]/g, '').slice(0, 48))
            .filter(Boolean)
            .slice(0, 24)
        : undefined;
      return await supervisor.getLiveQuotes({ symbols: safeSymbols });
    },
  );

  handleSecure(
    'stream:confirm-alert-delivery',
    async (_event, params: { alertId?: string; seq?: number }) => {
      const alertId = typeof params?.alertId === 'string' ? params.alertId.trim().slice(0, 128) : '';
      const seq = typeof params?.seq === 'number' && Number.isFinite(params.seq) ? Math.max(0, Math.floor(params.seq)) : 0;
      if (!alertId) {
        return { acknowledged: false };
      }
      return { acknowledged: supervisor.confirmAlertDelivery(alertId, seq) };
    },
  );

  handleSecure('exness:get-config', async () => {
    return await supervisor.getExnessConfig();
  });

  handleSecure('exness:save-config', async (_event, payload: Record<string, unknown>) => {
    return await supervisor.saveExnessConfig(payload);
  });

  handleSecure('exness:test-connection', async (_event, payload?: Record<string, unknown>) => {
    return await supervisor.testExnessConnection(payload);
  });

  handleSecure('exness:disconnect', async () => {
    return await supervisor.disconnectExness();
  });

  handleSecure('fyers:get-config', async () => {
    return await supervisor.getFyersConfig();
  });

  handleSecure('fyers:save-config', async (_event, payload: Record<string, unknown>) => {
    return await supervisor.saveFyersConfig(payload);
  });

  handleSecure('fyers:test-connection', async (_event, payload?: Record<string, unknown>) => {
    return await supervisor.testFyersConnection(payload);
  });

  handleSecure('fyers:browser-login', async (_event, payload?: Record<string, unknown>) => {
    return await supervisor.startFyersBrowserLogin(payload);
  });

  handleSecure('fyers:complete-auth-code', async (_event, payload?: Record<string, unknown>) => {
    return await supervisor.completeFyersAuthCode(payload);
  });

  handleSecure('fyers:disconnect', async () => {
    return await supervisor.disconnectFyers();
  });

  handleSecure(
    'fyers:search-options',
    async (
      _event,
      params?: {
        search?: string;
        underlying?: string;
        limit?: number;
      },
    ) => {
      const safeSearch =
        typeof params?.search === 'string'
          ? params.search.replace(/[^A-Za-z0-9 &._:-]/g, '').slice(0, 80)
          : '';
      const safeUnderlying =
        typeof params?.underlying === 'string'
          ? params.underlying.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24)
          : '';
      const safeLimit =
        typeof params?.limit === 'number' && Number.isFinite(params.limit)
          ? Math.max(1, Math.min(250, Math.floor(params.limit)))
          : 100;
      return await supervisor.searchFyersOptions({
        search: safeSearch,
        underlying: safeUnderlying,
        limit: safeLimit,
      });
    },
  );

  handleSecure('stream:status', async () => {
    return await supervisor.getStreamStatus();
  });

  handleSecure('stream:leases', async () => {
    return await supervisor.getStreamLeases();
  });

  handleSecure(
    'stream:notify-network-online',
    async (_event, params?: { reason?: string }) => {
      const safeReason =
        typeof params?.reason === 'string' && params.reason.trim()
          ? params.reason.trim().slice(0, 48)
          : 'renderer_online';
      return await supervisor.handleConnectionResume(safeReason);
    },
  );

  handleSecure(
    'stream:subscribe',
    async (
      _event,
      params: {
        instrumentId?: string;
        symbol: string;
        timeframe: string;
        exclusiveView?: boolean;
        autoBackfill?: boolean;
        ownerId?: string;
        streamType?: string;
        reason?: string;
      },
    ) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_.&\s-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeTimeframe = sanitizeTimeframeParam(params?.timeframe, '1h');
      const safeOwnerId =
        typeof params?.ownerId === 'string'
          ? params.ownerId.replace(/[^A-Za-z0-9:_.&-]/g, '').slice(0, 96)
          : undefined;
      const safeStreamType =
        typeof params?.streamType === 'string'
          ? params.streamType.replace(/[^A-Za-z0-9_]/g, '').toUpperCase().slice(0, 24)
          : undefined;
      const safeReason =
        typeof params?.reason === 'string'
          ? params.reason.replace(/[^A-Za-z0-9:_.\s-]/g, '').slice(0, 64)
          : undefined;
      return await supervisor.subscribeStream({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        timeframe: safeTimeframe,
        exclusiveView: typeof params?.exclusiveView === 'boolean' ? params.exclusiveView : true,
        autoBackfill: typeof params?.autoBackfill === 'boolean' ? params.autoBackfill : true,
        ownerId: safeOwnerId || undefined,
        streamType: safeStreamType || undefined,
        reason: safeReason || undefined,
      });
    },
  );

  handleSecure(
    'stream:unsubscribe',
    async (_event, params: { instrumentId: string; timeframe?: string; ownerId?: string }) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : 'BINANCE:SPOT:BTCUSDT';
      const safeTimeframe =
        typeof params?.timeframe === 'string' ? params.timeframe.slice(0, 8) : undefined;
      const safeOwnerId =
        typeof params?.ownerId === 'string'
          ? params.ownerId.replace(/[^A-Za-z0-9:_.&-]/g, '').slice(0, 96)
          : undefined;
      return await supervisor.unsubscribeStream({
        instrumentId: safeInstrumentId,
        timeframe: safeTimeframe,
        ownerId: safeOwnerId || undefined,
      });
    },
  );

  handleSecure(
    'stream:release-owner',
    async (_event, params: { ownerId: string; instrumentId?: string; timeframe?: string }) => {
      const safeOwnerId =
        typeof params?.ownerId === 'string'
          ? params.ownerId.replace(/[^A-Za-z0-9:_.&-]/g, '').slice(0, 96)
          : '';
      if (!safeOwnerId) {
        return { status: 'NO_OWNER', releasedKeys: [] };
      }
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeTimeframe =
        typeof params?.timeframe === 'string' ? params.timeframe.slice(0, 8) : undefined;
      return await supervisor.releaseOwnerLeases({
        ownerId: safeOwnerId,
        instrumentId: safeInstrumentId,
        timeframe: safeTimeframe,
      });
    },
  );

  handleSecure(
    'candles:get',
    async (
      _event,
      params: {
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
      },
    ) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_.&\s-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeTimeframe = sanitizeTimeframeParam(params?.timeframe, '1h');
      const safeLimit =
        typeof params?.limit === 'number' && Number.isFinite(params.limit)
          ? Math.max(1, Math.min(50_000, Math.floor(params.limit)))
          : 500;
      const safeOwnerId =
        typeof params?.ownerId === 'string'
          ? params.ownerId.replace(/[^A-Za-z0-9:._-]/g, '').slice(0, 64)
          : undefined;
      const safePriority = params?.priority === 'low' ? 'low' : undefined;

      return await supervisor.getCandles({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        timeframe: safeTimeframe,
        limit: safeLimit,
        startTimeMs: typeof params?.startTimeMs === 'number' ? params.startTimeMs : undefined,
        endTimeMs: typeof params?.endTimeMs === 'number' ? params.endTimeMs : undefined,
        autoBackfill: typeof params?.autoBackfill === 'boolean' ? params.autoBackfill : true,
        forceRefresh: Boolean(params?.forceRefresh),
        ...(typeof params?.staleWhileRevalidate === 'boolean'
          ? { staleWhileRevalidate: params.staleWhileRevalidate }
          : {}),
        ...(safePriority ? { priority: safePriority } : {}),
        ...(safeOwnerId ? { ownerId: safeOwnerId } : {}),
      });
    },
  );

  handleSecure(
    'candles:cancel',
    async (_event, params: { ownerId?: string }) => {
      const safeOwnerId =
        typeof params?.ownerId === 'string'
          ? params.ownerId.replace(/[^A-Za-z0-9:._-]/g, '').slice(0, 64)
          : '';
      if (safeOwnerId) {
        supervisor.cancelPendingCandleLoads(safeOwnerId);
      }
      return { ok: true };
    },
  );

  handleSecure(
    'footprint:get',
    async (
      _event,
      params: {
        instrumentId?: string;
        symbol: string;
        timeframe: string;
        limit?: number;
        startTimeMs?: number;
        endTimeMs?: number;
      },
    ) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_.&\s-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeTimeframe = sanitizeTimeframeParam(params?.timeframe, '1m');
      const safeLimit =
        typeof params?.limit === 'number' && Number.isFinite(params.limit)
          ? Math.max(1, Math.min(3_000, Math.floor(params.limit)))
          : 50;
      return await supervisor.getFootprint({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        timeframe: safeTimeframe,
        limit: safeLimit,
        startTimeMs: typeof params?.startTimeMs === 'number' ? params.startTimeMs : undefined,
        endTimeMs: typeof params?.endTimeMs === 'number' ? params.endTimeMs : undefined,
      });
    },
  );

  handleSecure(
    'delta-profile:get',
    async (
      _event,
      params: {
        instrumentId?: string;
        symbol: string;
        timeframe: string;
        limit?: number;
        startTimeMs?: number;
        endTimeMs?: number;
        ticksPerRow?: number;
      },
    ) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_.&\s-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeTimeframe = sanitizeTimeframeParam(params?.timeframe, '1m');
      const safeLimit =
        typeof params?.limit === 'number' && Number.isFinite(params.limit)
          ? Math.max(1, Math.min(2000, Math.floor(params.limit)))
          : 500;
      const safeTicksPerRow =
        typeof params?.ticksPerRow === 'number' && Number.isFinite(params.ticksPerRow)
          ? Math.max(1, Math.min(100, Math.floor(params.ticksPerRow)))
          : 1;
      return await supervisor.getDeltaProfile({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        timeframe: safeTimeframe,
        limit: safeLimit,
        startTimeMs: typeof params?.startTimeMs === 'number' ? params.startTimeMs : undefined,
        endTimeMs: typeof params?.endTimeMs === 'number' ? params.endTimeMs : undefined,
        ticksPerRow: safeTicksPerRow,
      });
    },
  );

  handleSecure(
    'footprint:get-inner',
    async (
      _event,
      params: {
        instrumentId?: string;
        symbol: string;
        timeframe: string;
        limit?: number;
        startTimeMs?: number;
        endTimeMs?: number;
      },
    ) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_.&\s-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeTimeframe = sanitizeTimeframeParam(params?.timeframe, '15m');
      const safeLimit =
        typeof params?.limit === 'number' && Number.isFinite(params.limit)
          ? Math.max(1, Math.min(200, Math.floor(params.limit)))
          : 30;
      return await supervisor.getInnerFootprint({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        timeframe: safeTimeframe,
        limit: safeLimit,
        startTimeMs: typeof params?.startTimeMs === 'number' ? params.startTimeMs : undefined,
        endTimeMs: typeof params?.endTimeMs === 'number' ? params.endTimeMs : undefined,
      });
    },
  );

  handleSecure(
    'footprint:latest',
    async (_event, params: { instrumentId?: string; symbol: string; timeframe: string }) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_.&\s-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeTimeframe = sanitizeTimeframeParam(params?.timeframe, '1m');
      return await supervisor.getLatestFootprint({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        timeframe: safeTimeframe,
      });
    },
  );

  handleSecure('forex-sync:status', async () => {
    return supervisor.getForexSyncStatus();
  });

  handleSecure('forex-sync:pause', async () => {
    return supervisor.pauseForexSync();
  });

  handleSecure('forex-sync:resume', async () => {
    return supervisor.resumeForexSync();
  });

  handleSecure('forex-sync:prioritize', async (_event, params: { symbol?: string }) => {
    const safeSym =
      typeof params?.symbol === 'string'
        ? params.symbol.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
        : '';
    return supervisor.prioritizeForexSync(safeSym);
  });

  handleSecure(
    'footprint:availability',
    async (
      _event,
      params: {
        instrumentId?: string;
        symbol: string;
        timeframe: string;
        startTimeMs?: number;
        endTimeMs?: number;
      },
    ) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_.&\s-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeTimeframe = sanitizeTimeframeParam(params?.timeframe, '1m');
      return await supervisor.getFootprintAvailability({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        timeframe: safeTimeframe,
        startTimeMs: typeof params?.startTimeMs === 'number' ? params.startTimeMs : undefined,
        endTimeMs: typeof params?.endTimeMs === 'number' ? params.endTimeMs : undefined,
      });
    },
  );

  handleSecure(
    'volume-profile:get',
    async (
      _event,
      params: {
        instrumentId?: string;
        symbol: string;
        timeframe: string;
        limit?: number;
        rows?: number;
        valueAreaPercent?: number;
        startTimeMs?: number;
        endTimeMs?: number;
      },
    ) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_.&\s-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeTimeframe = sanitizeTimeframeParam(params?.timeframe, '15m');
      const safeLimit =
        typeof params?.limit === 'number' && Number.isFinite(params.limit)
          ? Math.max(10, Math.min(2000, Math.floor(params.limit)))
          : 300;
      const safeRows =
        typeof params?.rows === 'number' && Number.isFinite(params.rows)
          ? Math.max(10, Math.min(200, Math.floor(params.rows)))
          : 70;
      const safeVaPct =
        typeof params?.valueAreaPercent === 'number' && Number.isFinite(params.valueAreaPercent)
          ? Math.max(10, Math.min(99, params.valueAreaPercent))
          : 70;
      return await supervisor.getVolumeProfile({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        timeframe: safeTimeframe,
        limit: safeLimit,
        rows: safeRows,
        valueAreaPercent: safeVaPct,
        startTimeMs: typeof params?.startTimeMs === 'number' ? params.startTimeMs : undefined,
        endTimeMs: typeof params?.endTimeMs === 'number' ? params.endTimeMs : undefined,
      });
    },
  );

  handleSecure(
    'orderbook:get',
    async (
      _event,
      params: {
        instrumentId?: string;
        symbol: string;
        depth?: number;
        aggregationStep?: number;
        forceRefresh?: boolean;
      },
    ) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_.&\s-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeDepth =
        typeof params?.depth === 'number' && Number.isFinite(params.depth)
          ? Math.max(1, Math.min(5_000, Math.floor(params.depth)))
          : 50;
      const safeAgg =
        typeof params?.aggregationStep === 'number' && Number.isFinite(params.aggregationStep) && params.aggregationStep >= 0
          ? params.aggregationStep
          : 0;
      return await supervisor.getOrderBook({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        depth: safeDepth,
        aggregationStep: safeAgg,
        forceRefresh: Boolean(params?.forceRefresh),
      });
    },
  );

  handleSecure(
    'orderbook:resync',
    async (
      _event,
      params: {
        instrumentId?: string;
        symbol: string;
        depth?: number;
        aggregationStep?: number;
      },
    ) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_.&\s-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeDepth =
        typeof params?.depth === 'number' && Number.isFinite(params.depth)
          ? Math.max(1, Math.min(5_000, Math.floor(params.depth)))
          : 50;
      const safeAgg =
        typeof params?.aggregationStep === 'number' && Number.isFinite(params.aggregationStep) && params.aggregationStep >= 0
          ? params.aggregationStep
          : 0;
      return await supervisor.resyncOrderBook({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        depth: safeDepth,
        aggregationStep: safeAgg,
      });
    },
  );

  handleSecure(
    'orderbook:history',
    async (
      _event,
      params: {
        instrumentId?: string;
        startTimeMs?: number;
        endTimeMs?: number;
        sampleIntervalMs?: number;
        limit?: number;
      },
    ) => {
      const safeInstrumentId = typeof params?.instrumentId === 'string'
        ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
        : '';
      if (!safeInstrumentId) return [];
      const safeLimit = typeof params?.limit === 'number' && Number.isFinite(params.limit)
        ? Math.max(1, Math.min(20_000, Math.floor(params.limit)))
        : 2_000;
      const safeStart = typeof params?.startTimeMs === 'number' && Number.isFinite(params.startTimeMs)
        ? Math.max(0, Math.trunc(params.startTimeMs))
        : undefined;
      const safeEnd = typeof params?.endTimeMs === 'number' && Number.isFinite(params.endTimeMs)
        ? Math.max(0, Math.trunc(params.endTimeMs))
        : undefined;
      const safeSampleIntervalMs =
        typeof params?.sampleIntervalMs === 'number' &&
        Number.isFinite(params.sampleIntervalMs) &&
        params.sampleIntervalMs >= 1_000
          ? Math.min(3_600_000, Math.trunc(params.sampleIntervalMs))
          : undefined;
      return supervisor.getOrderBookHistory({
        instrumentId: safeInstrumentId,
        startTimeMs: safeStart,
        endTimeMs: safeEnd,
        sampleIntervalMs: safeSampleIntervalMs,
        limit: safeLimit,
      });
    },
  );

  handleSecure(
    'orderbook:wide-book',
    async (
      _event,
      params: {
        instrumentId?: string;
        symbol?: string;
        dataProvider?: string;
        forceRefresh?: boolean;
      },
    ) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_.&\s-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeProvider =
        typeof params?.dataProvider === 'string'
          ? params.dataProvider.replace(/[^A-Za-z0-9_-]/g, '').toUpperCase().slice(0, 32)
          : undefined;
      return await supervisor.getMultiVenueWideBook({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        dataProvider: safeProvider,
        forceRefresh: Boolean(params?.forceRefresh),
      });
    },
  );

  handleSecure(
    'timesales:get',
    async (
      _event,
      params: {
        instrumentId?: string;
        symbol: string;
        limit?: number;
        seedRecent?: boolean;
        startTimeMs?: number;
        endTimeMs?: number;
      },
    ) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_.&\s-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeLimit =
        typeof params?.limit === 'number' && Number.isFinite(params.limit)
          ? Math.max(1, Math.min(100_000, Math.floor(params.limit)))
          : 100;
      const safeStart =
        typeof params?.startTimeMs === 'number' && Number.isFinite(params.startTimeMs) && params.startTimeMs > 0
          ? Math.trunc(params.startTimeMs)
          : undefined;
      const safeEnd =
        typeof params?.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0
          ? Math.trunc(params.endTimeMs)
          : undefined;
      return await supervisor.getTimeSales({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        limit: safeLimit,
        seedRecent: params?.seedRecent !== false,
        startTimeMs: safeStart,
        endTimeMs: safeEnd,
      });
    },
  );

  handleSecure(
    'options:chain',
    async (
      _event,
      params: {
        underlying?: string;
        provider?: string;
        expiry?: string;
        spotPrice?: number;
        spot_price?: number;
      },
    ) => {
      const safeUnderlying = (params?.underlying || 'BTC').replace(/[^A-Za-z0-9 &:_-]/g, '').slice(0, 36);
      const safeProvider = (params?.provider || 'BINANCE').replace(/[^A-Za-z0-9_]/g, '').slice(0, 24);
      const safeExpiry = params?.expiry ? params.expiry.replace(/[^A-Za-z0-9 -]/g, '').slice(0, 24) : undefined;
      const spot = params?.spotPrice ?? params?.spot_price;
      return await supervisor.getOptionChain({
        underlying: safeUnderlying,
        provider: safeProvider,
        expiry: safeExpiry,
        spot_price: typeof spot === 'number' && Number.isFinite(spot) ? spot : undefined,
      });
    },
  );

  handleSecure(
    'scanner:nse-movers',
    async (
      _event,
      params?: {
        universe?: string;
        limit?: number;
      },
    ) => {
      const safeUniverse = (params?.universe || 'NIFTY').replace(/[^A-Za-z0-9_]/g, '').slice(0, 24) || 'NIFTY';
      const safeLimit =
        typeof params?.limit === 'number' && Number.isFinite(params.limit)
          ? Math.max(1, Math.min(20, Math.floor(params.limit)))
          : 10;
      return await supervisor.getNseMovers({
        universe: safeUniverse,
        limit: safeLimit,
      });
    },
  );

  handleSecure(
    'scanner:option-walls',
    async (
      _event,
      params?: {
        market?: string;
        thresholdPct?: number;
        wallFilter?: string;
        forceRefresh?: boolean;
      },
    ) => {
      const safeMarket = (params?.market || 'ALL').replace(/[^A-Za-z_]/g, '').toUpperCase().slice(0, 16) || 'ALL';
      const safeFilter = (params?.wallFilter || 'ALL').replace(/[^A-Za-z_]/g, '').toUpperCase().slice(0, 24) || 'ALL';
      const safeThreshold =
        typeof params?.thresholdPct === 'number' && Number.isFinite(params.thresholdPct)
          ? Math.max(0.1, Math.min(15.0, params.thresholdPct))
          : 1.0;
      const safeForceRefresh = Boolean(params?.forceRefresh);
      return await supervisor.getOptionWallScan({
        market: safeMarket,
        thresholdPct: safeThreshold,
        wallFilter: safeFilter,
        ...(safeForceRefresh ? { forceRefresh: true } : {}),
      });
    },
  );

  handleSecure(
    'scanner:fii-dii',
    async (
      _event,
      params?: {
        days?: number;
        refresh?: boolean;
      },
    ) => {
      const safeDays =
        typeof params?.days === 'number' && Number.isFinite(params.days)
          ? Math.max(5, Math.min(60, Math.round(params.days)))
          : 15;
      const safeRefresh = Boolean(params?.refresh);
      return await supervisor.getFiiDiiFlow({
        days: safeDays,
        refresh: safeRefresh,
      });
    },
  );

  handleSecure(
    'scanner:sector-rotation',
    async (
      _event,
      params?: {
        timeframe?: string;
        refresh?: boolean;
      },
    ) => {
      const tfRaw = String(params?.timeframe || '1D').toUpperCase();
      const safeTf = tfRaw === '1W' || tfRaw === '1M' ? tfRaw : '1D';
      return await supervisor.getSectorRotation({
        timeframe: safeTf,
        refresh: Boolean(params?.refresh),
      });
    },
  );

  handleSecure(
    'scanner:fo-buildup',
    async (
      _event,
      params?: {
        horizon?: string;
        bucketFilter?: string;
        scope?: string;
        refresh?: boolean;
      },
    ) => {
      const safeHz = String(params?.horizon || '1D').toUpperCase() === '5D' ? '5D' : '1D';
      const safeBucket =
        (params?.bucketFilter || 'ALL').replace(/[^A-Za-z_]/g, '').toUpperCase().slice(0, 24) || 'ALL';
      const safeScope =
        (params?.scope || 'ALL').replace(/[^A-Za-z_]/g, '').toUpperCase().slice(0, 16) || 'ALL';
      return await supervisor.getFoBuildupScan({
        horizon: safeHz,
        bucketFilter: safeBucket,
        scope: safeScope,
        refresh: Boolean(params?.refresh),
      });
    },
  );

  handleSecure(
    'scanner:delivery',
    async (
      _event,
      params?: {
        universe?: string;
        minDelivPct?: number;
        minVolRatio?: number;
        signalFilter?: string;
        refresh?: boolean;
      },
    ) => {
      const safeUniv = String(params?.universe || 'FO').toUpperCase() === 'ALL' ? 'ALL' : 'FO';
      const safeDeliv =
        typeof params?.minDelivPct === 'number' && Number.isFinite(params.minDelivPct)
          ? Math.max(10, Math.min(99, params.minDelivPct))
          : 50;
      const safeVol =
        typeof params?.minVolRatio === 'number' && Number.isFinite(params.minVolRatio)
          ? Math.max(0.1, Math.min(20, params.minVolRatio))
          : 1.0;
      const safeSignal =
        (params?.signalFilter || 'ALL').replace(/[^A-Za-z_]/g, '').toUpperCase().slice(0, 32) || 'ALL';
      return await supervisor.getDeliveryScan({
        universe: safeUniv,
        minDelivPct: safeDeliv,
        minVolRatio: safeVol,
        signalFilter: safeSignal,
        refresh: Boolean(params?.refresh),
      });
    },
  );

  handleSecure(
    'scanner:fo-ban',
    async (
      _event,
      params?: {
        viewFilter?: string;
        sortBy?: string;
        refresh?: boolean;
      },
    ) => {
      const safeFilter =
        (params?.viewFilter || 'ALL_WATCHLIST').replace(/[^A-Za-z_]/g, '').toUpperCase().slice(0, 24) ||
        'ALL_WATCHLIST';
      const safeSort = String(params?.sortBy || 'MWPL_PCT').toUpperCase() === 'OI_SPURT' ? 'OI_SPURT' : 'MWPL_PCT';
      return await supervisor.getFoBanMwplScan({
        viewFilter: safeFilter,
        sortBy: safeSort,
        refresh: Boolean(params?.refresh),
      });
    },
  );

  handleSecure(
    'scanner:events',
    async (
      _event,
      params?: {
        windowDays?: number;
        universe?: string;
        categoryFilter?: string;
        refresh?: boolean;
      },
    ) => {
      const safeWin =
        typeof params?.windowDays === 'number' && Number.isFinite(params.windowDays)
          ? Math.max(1, Math.min(60, Math.round(params.windowDays)))
          : 30;
      const safeUniv = String(params?.universe || 'ALL').toUpperCase() === 'FO' ? 'FO' : 'ALL';
      const safeCat =
        (params?.categoryFilter || 'ALL').replace(/[^A-Za-z_]/g, '').toUpperCase().slice(0, 24) || 'ALL';
      return await supervisor.getEventCalendar({
        windowDays: safeWin,
        universe: safeUniv,
        categoryFilter: safeCat,
        refresh: Boolean(params?.refresh),
      });
    },
  );

  let economicNewsCache: {
    items: ElectronEconomicNewsEvent[];
    source: 'LIVE_FEED' | 'UNAVAILABLE';
    updatedAtMs: number;
  } | null = null;
  let economicNewsInflight: Promise<{
    items: ElectronEconomicNewsEvent[];
    source: 'LIVE_FEED' | 'UNAVAILABLE';
    updatedAtMs: number;
  }> | null = null;

  handleSecure(
    'scanner:economic-news',
    async (_event, params?: { refresh?: boolean }) => {
      const now = Date.now();
      const cacheTtlMs =
        economicNewsCache && economicNewsCache.items.length > 0 ? 15 * 60_000 : 20_000;
      if (
        !params?.refresh &&
        economicNewsCache &&
        now - economicNewsCache.updatedAtMs < cacheTtlMs
      ) {
        return economicNewsCache;
      }
      if (!params?.refresh && economicNewsInflight) {
        return economicNewsInflight;
      }

      const req = (async () => {
        const collected = await fetchElectronEconomicNews();
        const next = {
          items: collected,
          source: collected.length > 0 ? ('LIVE_FEED' as const) : ('UNAVAILABLE' as const),
          updatedAtMs: Date.now(),
        };
        economicNewsCache = next;
        return next;
      })();

      economicNewsInflight = req;
      try {
        return await req;
      } finally {
        if (economicNewsInflight === req) {
          economicNewsInflight = null;
        }
      }
    },
  );

  let cotReportCache: ElectronCotReportResponse | null = null;
  let cotReportInflight: Promise<ElectronCotReportResponse> | null = null;

  handleSecure(
    'scanner:cot-report',
    async (_event, params?: { refresh?: boolean }) => {
      const now = Date.now();
      const cacheTtlMs =
        cotReportCache && cotReportCache.markets.length > 0 ? 60 * 60_000 : 20_000;
      if (
        !params?.refresh &&
        cotReportCache &&
        now - cotReportCache.updatedAtMs < cacheTtlMs
      ) {
        return cotReportCache;
      }
      if (!params?.refresh && cotReportInflight) {
        return cotReportInflight;
      }

      const req = (async () => {
        const next = await fetchElectronCotReport();
        cotReportCache = next;
        return next;
      })();

      cotReportInflight = req;
      try {
        return await req;
      } finally {
        if (cotReportInflight === req) {
          cotReportInflight = null;
        }
      }
    },
  );

  handleSecure(
    'scanner:orderflow',
    async (
      _event,
      params?: {
        market?: string;
        signalFilter?: string;
        refresh?: boolean;
      },
    ) => {
      const safeMarket = String(params?.market || 'CRYPTO').toUpperCase() === 'NSE' ? 'NSE' : 'CRYPTO';
      const safeFilter =
        (params?.signalFilter || 'ALL').replace(/[^A-Za-z_]/g, '').toUpperCase().slice(0, 32) || 'ALL';
      return await supervisor.getOrderflowScan({
        market: safeMarket,
        signalFilter: safeFilter,
        refresh: Boolean(params?.refresh),
      });
    },
  );

  handleSecure('scripts:list', async () => {
    return await supervisor.listPythonScripts();
  });

  handleSecure('scripts:save', async (_event, payload: Record<string, unknown>) => {
    return await supervisor.savePythonScript(payload && typeof payload === 'object' ? payload : {});
  });

  handleSecure('scripts:delete', async (_event, scriptId: string) => {
    const safeId = typeof scriptId === 'string' ? scriptId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) : '';
    return await supervisor.deletePythonScript(safeId);
  });

  handleSecure('scripts:run', async (_event, payload: Record<string, unknown>) => {
    return await supervisor.runPythonScript(payload && typeof payload === 'object' ? payload : {});
  });

  handleSecure('ai:get-config', async () => {
    return await supervisor.getAiConfig();
  });

  handleSecure('ai:list-models', async (_event, payload?: Record<string, unknown>) => {
    return await supervisor.listAiModels(payload && typeof payload === 'object' ? payload : undefined);
  });

  handleSecure('ai:save-config', async (_event, payload: Record<string, unknown>) => {
    return await supervisor.saveAiConfig(payload && typeof payload === 'object' ? payload : {});
  });

  handleSecure('ai:chat', async (_event, payload: Record<string, unknown>) => {
    return await supervisor.sendAiChat(payload && typeof payload === 'object' ? payload : {});
  });

  handleSecure('settings:get', async (_event, key: string) => {
    const safeKey = assertSafePublicSettingKey(key);
    return await supervisor.getSetting(safeKey);
  });

  handleSecure(
    'settings:set',
    async (_event, params: { key: string; value: Record<string, unknown> }) => {
      const safeKey = assertSafePublicSettingKey(params?.key);
      const safeValue =
        params?.value && typeof params.value === 'object' && !Array.isArray(params.value)
          ? params.value
          : {};
      return await supervisor.saveSetting(safeKey, safeValue, 'chart');
    },
  );

  handleSecure('auth:get-session', async () => {
    return await supervisor.getCurrentUserSession();
  });

  handleSecure(
    'auth:login',
    async (
      _event,
      params: { email: string; password: string; rememberMe?: boolean; serverUrl?: string },
    ) => {
      const safeEmail = typeof params?.email === 'string' ? params.email.trim().slice(0, 160) : '';
      const safePassword =
        typeof params?.password === 'string' ? params.password.slice(0, 128) : '';
      const safeRemember =
        params?.rememberMe === undefined ? true : Boolean(params?.rememberMe);
      const safeServerUrl = validateTrustedCloudUrl(params?.serverUrl, {
        required: false,
        label: 'serverUrl',
      });
      return await supervisor.loginUserAccount({
        email: safeEmail,
        password: safePassword,
        rememberMe: safeRemember,
        serverUrl: safeServerUrl,
      });
    },
  );

  handleSecure(
    'auth:register',
    async (
      _event,
      params: {
        fullName: string;
        email: string;
        password: string;
        confirmPassword: string;
        acceptTerms: boolean;
        rememberMe?: boolean;
        serverUrl?: string;
      },
    ) => {
      const safeName =
        typeof params?.fullName === 'string' ? params.fullName.trim().slice(0, 100) : '';
      const safeEmail = typeof params?.email === 'string' ? params.email.trim().slice(0, 160) : '';
      const safePassword =
        typeof params?.password === 'string' ? params.password.slice(0, 128) : '';
      const safeConfirm =
        typeof params?.confirmPassword === 'string' ? params.confirmPassword.slice(0, 128) : '';
      const safeServerUrl = validateTrustedCloudUrl(params?.serverUrl, {
        required: false,
        label: 'serverUrl',
      });
      return await supervisor.registerUserAccount({
        fullName: safeName,
        email: safeEmail,
        password: safePassword,
        confirmPassword: safeConfirm,
        acceptTerms: Boolean(params?.acceptTerms),
        rememberMe: params?.rememberMe === undefined ? true : Boolean(params?.rememberMe),
        serverUrl: safeServerUrl,
      });
    },
  );

  handleSecure('auth:logout', async () => {
    return await supervisor.logoutUserAccount();
  });

  handleSecure(
    'auth:login-cloud-session',
    async (
      _event,
      params: {
        cloudToken: string;
        serverUrl?: string;
        provider?: 'GOOGLE' | 'EMAIL_OTP' | 'CLOUD_SYNC';
        rememberMe?: boolean;
      },
    ) => {
      const safeToken =
        typeof params?.cloudToken === 'string' ? params.cloudToken.trim().slice(0, 2048) : '';
      const safeUrl = validateTrustedCloudUrl(params?.serverUrl, {
        required: false,
        label: 'serverUrl',
      });
      const safeProvider =
        params?.provider === 'GOOGLE' || params?.provider === 'EMAIL_OTP'
          ? params.provider
          : 'CLOUD_SYNC';
      return await supervisor.loginWithCloudToken({
        cloudToken: safeToken,
        serverUrl: safeUrl,
        provider: safeProvider,
        rememberMe: params?.rememberMe === undefined ? true : Boolean(params.rememberMe),
      });
    },
  );

  handleSecure(
    'auth:verify-otp-and-login',
    async (
      _event,
      params: { email: string; code: string; serverUrl?: string; rememberMe?: boolean },
    ) => {
      const safeEmail = typeof params?.email === 'string' ? params.email.trim().slice(0, 160) : '';
      const safeCode = typeof params?.code === 'string' ? params.code.replace(/\D/g, '').slice(0, 6) : '';
      const safeUrl = validateTrustedCloudUrl(params?.serverUrl, {
        required: false,
        label: 'serverUrl',
      });
      return await supervisor.verifyEmailOtpAndLogin({
        email: safeEmail,
        code: safeCode,
        serverUrl: safeUrl,
        rememberMe: params?.rememberMe === undefined ? true : Boolean(params.rememberMe),
      });
    },
  );

  handleSecure(
    'auth:poll-google-and-login',
    async (
      _event,
      params: { state: string; serverUrl?: string; rememberMe?: boolean },
    ) => {
      const safeState = typeof params?.state === 'string' ? params.state.trim().slice(0, 1024) : '';
      const safeUrl = validateTrustedCloudUrl(params?.serverUrl, {
        required: false,
        label: 'serverUrl',
      });
      const result = await supervisor.pollGoogleOAuthAndLogin({
        state: safeState,
        serverUrl: safeUrl,
        rememberMe: params?.rememberMe === undefined ? true : Boolean(params.rememberMe),
      });
      if ((result as { status?: string } | null)?.status === 'completed') {
        void closeTrackedOAuthBrowserWindow();
        focusDesktopWindow(mainWindow);
      }
      return result;
    },
  );

  handleSecure(
    'auth:reset-password-otp',
    async (
      _event,
      params: {
        email: string;
        code: string;
        newPassword: string;
        serverUrl?: string;
        rememberMe?: boolean;
      },
    ) => {
      const safeEmail = typeof params?.email === 'string' ? params.email.trim().slice(0, 160) : '';
      const safeCode = typeof params?.code === 'string' ? params.code.replace(/\D/g, '').slice(0, 6) : '';
      const safePassword = typeof params?.newPassword === 'string' ? params.newPassword.slice(0, 128) : '';
      const safeUrl = validateTrustedCloudUrl(params?.serverUrl, {
        required: false,
        label: 'serverUrl',
      });
      return await supervisor.resetPasswordWithEmailOtp({
        email: safeEmail,
        code: safeCode,
        newPassword: safePassword,
        serverUrl: safeUrl,
        rememberMe: params?.rememberMe === undefined ? true : Boolean(params.rememberMe),
      });
    },
  );

  handleSecure('auth:open-external-oauth', async (_event, url: string) => {
    try {
      return await openOAuthBrowserWindow(String(url || '').trim());
    } catch {
      // Reject non-HTTPS / untrusted hosts safely
    }
    return false;
  });

  handleSecure(
    'auth:import-legacy-workspace',
    async (_event, params: { importValues?: boolean }) => {
      return await supervisor.importLegacyWorkspaceForUser(
        typeof params?.importValues === 'boolean' ? params.importValues : true,
      );
    },
  );

  handleSecure(
    'auth:cloud-fetch',
    async (
      _event,
      params: {
        url: string;
        method?: string;
        headers?: Record<string, string>;
        body?: string;
        timeoutMs?: number;
      },
    ) => {
      const rawUrl = typeof params?.url === 'string' ? params.url.trim() : '';
      if (!rawUrl || rawUrl.length > 2048) {
        throw new IpcSecurityError('Invalid cloudUrl: URL is required and must be <= 2048 chars.');
      }
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        throw new IpcSecurityError('Invalid cloudUrl: malformed URL.');
      }
      if (parsed.username || parsed.password) {
        throw new IpcSecurityError('Invalid cloudUrl: embedded credentials are forbidden.');
      }
      validateTrustedCloudUrl(parsed.origin, { required: true, label: 'cloudUrl' });
      if (!parsed.pathname.startsWith('/api/')) {
        throw new IpcSecurityError(
          `Blocked cloudFetch path '${parsed.pathname}': only /api/* endpoints are allowed.`,
        );
      }

      const method = String(params?.method || 'GET').trim().toUpperCase();
      if (!CLOUD_FETCH_ALLOWED_METHODS.has(method)) {
        throw new IpcSecurityError(`Unsupported HTTP method '${method}' for auth:cloud-fetch.`);
      }

      const cleanHeaders: Record<string, string> = {};
      if (params?.headers && typeof params.headers === 'object') {
        for (const [k, v] of Object.entries(params.headers)) {
          const lower = k.trim().toLowerCase();
          if (!CLOUD_FETCH_ALLOWED_HEADERS.has(lower)) continue;
          if (typeof v === 'string' && v.length <= 8192) {
            cleanHeaders[lower] = v;
          }
        }
      }
      if (!cleanHeaders['accept']) {
        cleanHeaders['accept'] = 'application/json';
      }
      if (!cleanHeaders['x-client-platform']) {
        cleanHeaders['x-client-platform'] = 'desktop';
      }

      const hasBody = method !== 'GET' && typeof params?.body === 'string';
      if (hasBody && (params.body as string).length > 4 * 1024 * 1024) {
        throw new IpcSecurityError('Cloud request payload exceeds 4 MiB limit.');
      }

      const rawTimeout = Number(params?.timeoutMs);
      const timeoutMs = Number.isFinite(rawTimeout)
        ? Math.min(30_000, Math.max(1_000, Math.round(rawTimeout)))
        : 15_000;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(parsed.toString(), {
          method,
          headers: cleanHeaders,
          redirect: 'error',
          ...(hasBody ? { body: params.body } : {}),
          signal: controller.signal,
        });
        const responseHeaders: Record<string, string> = {};
        res.headers.forEach((value, key) => {
          responseHeaders[key.toLowerCase()] = value;
        });
        const bodyText = await res.text();
        return {
          ok: true as const,
          status: res.status,
          statusText: res.statusText,
          headers: responseHeaders,
          bodyText,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const timedOut = controller.signal.aborted || /abort|timed?\s*out/i.test(message);
        return {
          ok: false as const,
          timedOut,
          error: timedOut
            ? `Cloud request timed out after ${Math.round(timeoutMs / 1_000)}s`
            : message || 'Network request failed in Electron main process.',
        };
      } finally {
        clearTimeout(timer);
      }
    },
  );

  handleSecure('workspace:get', async () => {
    return await supervisor.getUserWorkspace();
  });

  handleSecure(
    'workspace:save',
    async (
      _event,
      params: {
        key: string;
        value: Record<string, unknown>;
        category?: string;
        expectedVersion?: number;
      },
    ) => {
      const safeKey =
        typeof params?.key === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(params.key)
          ? params.key
          : 'workspace_profile';
      const safeValue =
        params?.value && typeof params.value === 'object' && !Array.isArray(params.value)
          ? params.value
          : {};
      const safeCategory =
        typeof params?.category === 'string' ? params.category.slice(0, 32) : 'workspace';
      const safeExpectedVersion =
        typeof params?.expectedVersion === 'number' && Number.isFinite(params.expectedVersion)
          ? Math.floor(params.expectedVersion)
          : undefined;
      return await supervisor.saveUserWorkspaceKey({
        key: safeKey,
        value: safeValue,
        category: safeCategory,
        expectedVersion: safeExpectedVersion,
      });
    },
  );

  handleSecure('window:minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (!win.isDestroyed()) {
      win.minimize();
    }
  });

  handleSecure('window:maximize-toggle', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (!win.isDestroyed()) {
      if (win.isMaximized()) {
        win.unmaximize();
      } else {
        win.maximize();
      }
      return win.isMaximized();
    }
    return false;
  });

  handleSecure('window:is-maximized', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    return !win.isDestroyed() ? win.isMaximized() : false;
  });

  handleSecure('window:close', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (win === mainWindow) {
      if (orchestrator) {
        await orchestrator.requestShutdown({ reason: 'RENDERER_IPC' });
      } else if (!mainWindow.isDestroyed()) {
        mainWindow.close();
      }
    } else {
      if (!win.isDestroyed()) {
        win.close();
      }
    }
  });

  handleSecure('window:popout-tab', async (_event, params?: {
    symbol?: string;
    instrumentId?: string;
    exchange?: string;
    timeframe?: string;
    chartType?: string;
    category?: string;
    tabType?: string;
    panelMode?: 'chart' | 'dom' | 'tape';
    linkGroup?: string;
    alwaysOnTop?: boolean;
    optionChainUnderlying?: string;
    optionChainProvider?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  }) => {
    const panelMode =
      params?.panelMode === 'dom' || params?.panelMode === 'tape' ? params.panelMode : 'chart';
    const query = new URLSearchParams();
    if (params?.instrumentId) {
      query.set('instrumentId', params.instrumentId);
    } else if (params?.symbol) {
      query.set('instrumentId', params.symbol);
    }
    if (params?.symbol) query.set('symbol', params.symbol);
    if (params?.exchange) query.set('exchange', params.exchange);
    if (params?.timeframe) query.set('timeframe', params.timeframe);
    if (params?.chartType) query.set('chartType', params.chartType);
    if (params?.category) query.set('category', params.category);
    if (panelMode !== 'chart') query.set('panel', panelMode);
    if (params?.linkGroup) query.set('linkGroup', params.linkGroup);
    if (params?.tabType === 'option-chain') {
      query.set('view', 'option-chain');
      if (params.optionChainUnderlying) query.set('underlying', params.optionChainUnderlying);
      if (params.optionChainProvider) query.set('provider', params.optionChainProvider);
    } else if (params?.tabType === 'scanner') {
      query.set('view', 'scanner');
    } else if (params?.tabType === 'journal') {
      query.set('view', 'journal');
    } else if (params?.tabType === 'calendar') {
      query.set('view', 'calendar');
    } else if (params?.tabType === 'cot') {
      query.set('view', 'cot');
    }
    query.set('popout', '1');

    const queryString = query.toString();
    const isDev = !app.isPackaged && process.env.INSIDERVIEW_DEV === '1';

    // Preserve negative coordinates for monitors positioned left/above the primary display
    const posX = typeof params?.x === 'number' && Number.isFinite(params.x) ? Math.round(params.x - 160) : undefined;
    const posY = typeof params?.y === 'number' && Number.isFinite(params.y) ? Math.round(params.y - 40) : undefined;

    const defaultW = panelMode === 'dom' ? 390 : panelMode === 'tape' ? 430 : 1280;
    const defaultH = panelMode === 'dom' ? 820 : panelMode === 'tape' ? 720 : 800;
    const minW = panelMode === 'chart' ? 800 : 320;
    const minH = panelMode === 'chart' ? 600 : 380;
    const clampedW =
      typeof params?.width === 'number' && Number.isFinite(params.width)
        ? Math.max(minW, Math.min(3840, Math.round(params.width)))
        : defaultW;
    const clampedH =
      typeof params?.height === 'number' && Number.isFinite(params.height)
        ? Math.max(minH, Math.min(2160, Math.round(params.height)))
        : defaultH;
    const titlePrefix =
      panelMode === 'dom' ? 'Smart DOM' : panelMode === 'tape' ? 'Smart Tape' : 'Insiderview';

    const popoutIconPath = [
      process.resourcesPath ? path.join(process.resourcesPath, 'insiderview-icon.ico') : '',
      process.resourcesPath ? path.join(process.resourcesPath, 'icon.ico') : '',
      path.resolve(__dirname, '..', 'build', 'icon.ico'),
      path.resolve(process.cwd(), 'build', 'icon.ico'),
    ].find((p) => Boolean(p) && fs.existsSync(p));

    const popoutWin = new BrowserWindow({
      x: posX,
      y: posY,
      width: clampedW,
      height: clampedH,
      minWidth: minW,
      minHeight: minH,
      frame: false,
      alwaysOnTop: Boolean(params?.alwaysOnTop),
      backgroundColor: '#131722',
      title: params?.symbol ? `${params.symbol} · ${titlePrefix}` : titlePrefix,
      ...(popoutIconPath ? { icon: popoutIconPath } : {}),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        // Keep detached multi-monitor DOM/Tape/Chart live at full speed even when unfocused
        backgroundThrottling: false,
      },
    });

    appWindows.add(popoutWin);
    applySecurityPolicy(popoutWin, isDev);

    popoutWin.on('closed', () => {
      appWindows.delete(popoutWin);
    });

    if (isDev) {
      const targetUrl = `http://127.0.0.1:5173/?${queryString}`;
      await popoutWin.loadURL(targetUrl);
    } else {
      const indexHtml = path.join(app.getAppPath(), 'dist', 'index.html');
      await popoutWin.loadFile(indexHtml, { search: queryString });
    }

    return true;
  });

  handleSecure('window:set-always-on-top', (event, enabled: boolean) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return false;
    const next = Boolean(enabled);
    win.setAlwaysOnTop(next, 'floating');
    return win.isAlwaysOnTop();
  });

  handleSecure('window:is-always-on-top', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return false;
    return win.isAlwaysOnTop();
  });

  handleSecure('window:broadcast-link-event', (event, payload: Record<string, unknown>) => {
    if (!payload || typeof payload !== 'object') return false;
    const ALLOWED_GROUPS = new Set(['RED', 'BLUE', 'GREEN', 'AMBER']);
    const type = payload.type;
    const linkGroup = payload.linkGroup;
    const senderWindowId = payload.senderWindowId;
    const instrumentId = payload.instrumentId;
    const symbol = payload.symbol;
    const timestampMs = payload.timestampMs;
    const eventId = payload.eventId;
    const timeframe = payload.timeframe;

    if (
      type !== 'SYMBOL_CHANGE' ||
      typeof linkGroup !== 'string' ||
      !ALLOWED_GROUPS.has(linkGroup) ||
      typeof senderWindowId !== 'string' ||
      senderWindowId.length === 0 ||
      senderWindowId.length > 128 ||
      typeof instrumentId !== 'string' ||
      instrumentId.length === 0 ||
      instrumentId.length > 128 ||
      typeof symbol !== 'string' ||
      symbol.length === 0 ||
      symbol.length > 128 ||
      typeof timestampMs !== 'number' ||
      !Number.isFinite(timestampMs)
    ) {
      return false;
    }

    // Reconstruct a strictly validated clean object before relaying across windows
    const sanitizedPayload: Record<string, unknown> = {
      type: 'SYMBOL_CHANGE',
      senderWindowId,
      linkGroup,
      instrumentId,
      symbol,
      timestampMs,
    };
    if (typeof eventId === 'string' && eventId.length > 0 && eventId.length <= 128) {
      sanitizedPayload.eventId = eventId;
    }
    if (typeof timeframe === 'string' && timeframe.length > 0 && timeframe.length <= 32) {
      sanitizedPayload.timeframe = timeframe;
    }

    const senderWin = BrowserWindow.fromWebContents(event.sender);
    for (const win of appWindows) {
      if (!win || win === senderWin || win.isDestroyed() || win.webContents.isDestroyed()) {
        continue;
      }
      try {
        win.webContents.send('window:link-event', sanitizedPayload);
      } catch {
        // Ignore closing window
      }
    }
    return true;
  });

  const updater = new OfflineUpdaterService({
    userDataPath: typeof app.getPath === 'function' ? app.getPath('userData') : process.cwd(),
    currentVersion: typeof app.getVersion === 'function' ? app.getVersion() : '0.1.0',
    appName: typeof app.getName === 'function' ? app.getName() : 'Insiderview Desktop',
    isPackaged: Boolean((app as { isPackaged?: boolean }).isPackaged),
    enforceOfficialRepo: Boolean((app as { isPackaged?: boolean }).isPackaged),
  });

  const broadcastUpdaterState = (snapshot: ReturnType<OfflineUpdaterService['getState']>) => {
    try {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('updater:state-changed', snapshot);
      }
    } catch {
      // Ignore if window already closed during shutdown
    }
  };

  // Automatic background GitHub Releases check (startup + every 30 minutes)
  let githubPollTimer: ReturnType<typeof setInterval> | null = null;
  const runAutoGithubCheck = async () => {
    const cur = updater.getState();
    if (!cur.githubRepo || cur.autoCheckGithub === false) return;
    if (cur.status === 'downloading' || cur.status === 'installing' || cur.status === 'checking') {
      return;
    }
    const next = await updater.checkGithubUpdates();
    broadcastUpdaterState(next);
  };
  const startupCheckTimer = setTimeout(() => {
    void runAutoGithubCheck();
  }, 8000);
  if (typeof (startupCheckTimer as { unref?: () => void }).unref === 'function') {
    (startupCheckTimer as { unref: () => void }).unref();
  }
  githubPollTimer = setInterval(() => {
    void runAutoGithubCheck();
  }, 30 * 60 * 1000);
  if (typeof (githubPollTimer as { unref?: () => void }).unref === 'function') {
    (githubPollTimer as { unref: () => void }).unref();
  }
  mainWindow?.on?.('closed', () => {
    clearTimeout(startupCheckTimer);
    if (githubPollTimer) clearInterval(githubPollTimer);
  });

  handleSecure('updater:get-info', () => {
    return updater.getState();
  });

  handleSecure('updater:check', async () => {
    const next = await updater.checkFolderUpdates();
    broadcastUpdaterState(next);
    return next;
  });

  handleSecure('updater:set-github-config', async (_event, params: {
    repoInput?: string | null;
    token?: string | null;
    clearToken?: boolean;
    autoCheckGithub?: boolean;
  }) => {
    const next = await updater.setGithubConfig(params || {});
    broadcastUpdaterState(next);
    return next;
  });

  handleSecure('updater:check-github', async () => {
    const next = await updater.checkGithubUpdates();
    broadcastUpdaterState(next);
    return next;
  });

  handleSecure('updater:download-github', async () => {
    const next = await updater.downloadGithubUpdate({
      onProgress: (snap) => broadcastUpdaterState(snap),
    });
    broadcastUpdaterState(next);
    return next;
  });

  handleSecure('updater:open-release-url', async (_event, url: string) => {
    try {
      const parsed = new URL(String(url || '').trim());
      if (parsed.protocol === 'https:' && parsed.hostname === 'github.com') {
        await shell.openExternal(parsed.toString());
        return true;
      }
    } catch {
      // Invalid URL rejected safely
    }
    return false;
  });

  handleSecure('updater:select-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (!dialog?.showOpenDialog) {
      return updater.getState();
    }
    const result = await dialog.showOpenDialog(win, {
      title: 'Select Local or Shared Update Folder',
      buttonLabel: 'Use Update Folder',
      properties: ['openDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return updater.getState();
    }
    return await updater.setFolderAndCheck(result.filePaths[0]);
  });

  handleSecure('updater:select-installer', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (!dialog?.showOpenDialog) {
      return updater.getState();
    }
    const result = await dialog.showOpenDialog(win, {
      title: 'Select Insiderview Desktop Setup (.exe)',
      buttonLabel: 'Verify Installer',
      properties: ['openFile'],
      filters: [{ name: 'Windows Installer (.exe)', extensions: ['exe'] }],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return updater.getState();
    }
    return await updater.selectManualInstaller(result.filePaths[0]);
  });

  handleSecure('updater:install', async () => {
    return await updater.launchPendingInstallerAndShutdown({
      beforeSpawnStopBackend: async () => {
        await Promise.allSettled([
          supervisor.stop(),
          watchdog ? watchdog.stop() : Promise.resolve(),
        ]);
      },
      triggerAppExit: async () => {
        if (orchestrator) {
          await orchestrator.requestShutdown({
            reason: 'MENU_EXIT',
            skipRendererNotify: true,
          });
        } else if (typeof app.quit === 'function') {
          app.quit();
        }
      },
    });
  });

  handleSecure('storage:telemetry', async () => {
    const engine = supervisor.getStorageEngine();
    if (!engine) return null;
    return await engine.getTelemetry();
  });

  handleSecure('system:health-telemetry', async () => {
    const runtime = watchdog ? watchdog.getSnapshot() : null;
    const engine = supervisor.getStorageEngine();
    const storage = engine ? await engine.getTelemetry().catch(() => null) : null;
    return {
      watchdog: runtime,
      runtime,
      storage,
      liveBatcher: supervisor.getLiveBatcherStats(),
      timestampMs: Date.now(),
    };
  });

  handleSecure('storage:compact-and-archive', async (_event, options?: { pruneOlderThanDays?: number }) => {
    const days =
      typeof options?.pruneOlderThanDays === 'number' && Number.isFinite(options.pruneOlderThanDays)
        ? Math.max(1, Math.min(365, Math.floor(options.pruneOlderThanDays)))
        : 14;
    return await supervisor.compactAndArchiveStorage({ pruneOlderThanDays: days });
  });

  handleSecure('storage:get-inventory', async (_event, params?: { limit?: number }) => {
    const safeLimit =
      typeof params?.limit === 'number' && Number.isFinite(params.limit)
        ? Math.max(1, Math.min(500, Math.floor(params.limit)))
        : 200;
    return await supervisor.getStorageInventory(safeLimit);
  });

  handleSecure('storage:set-quota', async (_event, params: { quotaGb: number }) => {
    if (typeof params?.quotaGb !== 'number' || !Number.isFinite(params.quotaGb) || params.quotaGb <= 0) {
      throw new Error('Valid positive numeric quotaGb is required');
    }
    const clampedQuotaGb = Math.max(1, Math.min(500, Math.round(params.quotaGb)));
    return await supervisor.setStorageQuotaGb(clampedQuotaGb);
  });

  handleSecure('storage:purge-symbol', async (_event, params: { instrumentId: string }) => {
    const rawInst = typeof params?.instrumentId === 'string' ? params.instrumentId.trim() : '';
    const safeInst = rawInst.replace(/[^A-Za-z0-9:_.&-]/g, '').slice(0, 120).toUpperCase();
    if (
      !safeInst ||
      safeInst === '.' ||
      safeInst === '..' ||
      safeInst.includes('..') ||
      !/[A-Z0-9]/.test(safeInst)
    ) {
      throw new Error('Valid instrumentId is required to purge symbol cache');
    }
    return await supervisor.purgeInstrumentCache(safeInst);
  });

  handleSecure('storage:backup-workspace', async () => {
    return supervisor.createVerifiedWorkspaceBackup();
  });

  handleSecure('storage:clear-footprint-clusters', async (_event, instrumentId?: string) => {
    const safeInst =
      typeof instrumentId === 'string' && instrumentId.trim()
        ? instrumentId.trim().replace(/[^A-Za-z0-9:_.&-]/g, '').slice(0, 120).toUpperCase() || undefined
        : undefined;
    return await supervisor.clearFootprintClusters(safeInst);
  });

  handleSecure('feeds:force-reconnect', async () => {
    return await supervisor.forceReconnectFeeds();
  });

  handleSecure(
    'storage:large-orders',
    async (
      _event,
      filter?: {
        instrumentId?: string;
        limit?: number;
        startTimeMs?: number;
        endTimeMs?: number;
        side?: 'BUY' | 'SELL';
        minNotionalValue?: number;
      },
    ) => {
      const safeInstrumentId =
        typeof filter?.instrumentId === 'string' && filter.instrumentId.trim().length > 0
          ? filter.instrumentId.replace(/[^A-Za-z0-9:_.&-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeLimit =
        typeof filter?.limit === 'number' && Number.isFinite(filter.limit)
          ? Math.max(1, Math.min(2_500, Math.floor(filter.limit)))
          : 200;
      const safeStartTimeMs =
        typeof filter?.startTimeMs === 'number' && Number.isFinite(filter.startTimeMs) && filter.startTimeMs > 0
          ? Math.trunc(filter.startTimeMs)
          : undefined;
      const safeEndTimeMs =
        typeof filter?.endTimeMs === 'number' && Number.isFinite(filter.endTimeMs) && filter.endTimeMs > 0
          ? Math.trunc(filter.endTimeMs)
          : undefined;
      const safeMinNotional =
        typeof filter?.minNotionalValue === 'number' &&
        Number.isFinite(filter.minNotionalValue) &&
        filter.minNotionalValue > 0
          ? Math.min(1_000_000_000_000, filter.minNotionalValue)
          : undefined;
      const safeSide = filter?.side === 'BUY' || filter?.side === 'SELL' ? filter.side : undefined;
      return await supervisor.getLargeOrders({
        instrumentId: safeInstrumentId,
        limit: safeLimit,
        startTimeMs: safeStartTimeMs,
        endTimeMs: safeEndTimeMs,
        side: safeSide,
        minNotionalValue: safeMinNotional,
      });
    },
  );

  handleSecure(
    'storage:archive-parquet',
    async (_event, options?: { pruneBeforeMs?: number }) => {
      const engine = supervisor.getStorageEngine();
      if (!engine) return { exportedFiles: [], prunedRows: 0 };
      const safeBeforeMs =
        typeof options?.pruneBeforeMs === 'number' &&
        Number.isFinite(options.pruneBeforeMs) &&
        options.pruneBeforeMs > 0
          ? Math.trunc(options.pruneBeforeMs)
          : undefined;
      return await engine.archiveToParquet(safeBeforeMs ? { pruneBeforeMs: safeBeforeMs } : undefined);
    },
  );

  handleSecure(
    'storage:ingest-candles',
    async (_event, candles: Array<Record<string, unknown>>) => {
      if (!Array.isArray(candles)) return { ingested: 0 };
      const clean: Array<{
        instrumentId: string;
        symbol: string;
        provider: string;
        productType: string;
        timeframe: string;
        openTimeMs: number;
        open: number;
        high: number;
        low: number;
        close: number;
        volume: number;
        isComplete: boolean;
        source: string;
        updatedAtMs: number;
      }> = [];
      const nowMs = Date.now();
      for (const c of candles.slice(0, 5000)) {
        if (!c || typeof c !== 'object') continue;
        const instrumentId = String(c.instrumentId ?? c.symbol ?? '').trim().toUpperCase().slice(0, 120);
        const symbol = String(c.symbol ?? c.instrumentId ?? '').trim().toUpperCase().slice(0, 64);
        if (!instrumentId || !symbol) continue;

        const openTimeMs = Number(c.openTimeMs);
        const open = Number(c.open);
        const high = Number(c.high);
        const low = Number(c.low);
        const close = Number(c.close);
        const volume = c.volume === undefined || c.volume === null ? 0 : Number(c.volume);
        if (
          !Number.isFinite(openTimeMs) || openTimeMs <= 0 ||
          !Number.isFinite(open) || open <= 0 ||
          !Number.isFinite(high) || high <= 0 ||
          !Number.isFinite(low) || low <= 0 ||
          !Number.isFinite(close) || close <= 0 ||
          high < Math.max(open, close, low) ||
          low > Math.min(open, close, high) ||
          !Number.isFinite(volume) || volume < 0
        ) {
          continue;
        }
        const rawUpdatedAt = Number(c.updatedAtMs);
        const updatedAtMs =
          Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0 ? Math.trunc(rawUpdatedAt) : nowMs;
        clean.push({
          instrumentId,
          symbol,
          provider: String(c.provider ?? 'LOCAL').trim().toUpperCase().slice(0, 40) || 'LOCAL',
          productType: String(c.productType ?? 'SPOT').trim().toUpperCase().slice(0, 24) || 'SPOT',
          timeframe: sanitizeTimeframeParam(c.timeframe ?? '1m', '1m'),
          openTimeMs: Math.trunc(openTimeMs),
          open,
          high,
          low,
          close,
          volume,
          isComplete: Boolean(c.isComplete ?? true),
          source: String(c.source ?? 'local').trim().slice(0, 64) || 'local',
          updatedAtMs,
        });
      }
      if (clean.length > 0) {
        supervisor.ingestMarketCandles(clean);
      }
      return { ingested: clean.length };
    },
  );

  handleSecure(
    'storage:ingest-timesales',
    async (
      _event,
      params: { ticks: Array<Record<string, unknown>>; largeOrderThreshold?: number },
    ) => {
      const ticks = Array.isArray(params?.ticks) ? params.ticks.slice(0, 5000) : [];
      const feedMgr = supervisor.getFeedManager();
      const clean: Array<{
        tradeId: string;
        instrumentId: string;
        symbol: string;
        provider: string;
        timestampMs: number;
        price: number;
        qty: number;
        quoteValue: number;
        side: 'BUY' | 'SELL';
        isBuyerMaker: boolean;
      }> = [];
      const nowMs = Date.now();
      for (const t of ticks) {
        if (!t || typeof t !== 'object') continue;
        const price = Number(t.price);
        const qty = Number(t.qty);
        const timestampMs =
          t.timestampMs === undefined || t.timestampMs === null ? nowMs : Number(t.timestampMs);
        if (
          !Number.isFinite(price) || price <= 0 ||
          !Number.isFinite(qty) || qty < 0 ||
          !Number.isFinite(timestampMs) || timestampMs <= 0
        ) {
          continue;
        }
        const rawInst = String(t.instrumentId ?? t.symbol ?? '').trim().toUpperCase().slice(0, 120);
        const rawSym = String(t.symbol ?? t.instrumentId ?? '').trim().toUpperCase().slice(0, 64);
        if (!rawInst || !rawSym) continue;
        const canonicalInst = feedMgr
          ? feedMgr.resolveCanonicalInstrumentId(rawInst, rawSym)
          : rawInst;
        const rawQuote = Number(t.quoteValue);
        const safeQuote =
          Number.isFinite(rawQuote) && rawQuote > 0 ? rawQuote : price * qty;
        clean.push({
          tradeId: String(t.tradeId ?? `${nowMs}-${Math.random()}`).slice(0, 120),
          instrumentId: canonicalInst,
          symbol: rawSym,
          provider: String(t.provider ?? 'LOCAL').trim().toUpperCase().slice(0, 40) || 'LOCAL',
          timestampMs: Math.trunc(timestampMs),
          price,
          qty,
          quoteValue: safeQuote,
          side: (t.side === 'SELL' ? 'SELL' : 'BUY') as 'BUY' | 'SELL',
          isBuyerMaker: Boolean(t.isBuyerMaker),
        });
      }
      const safeThreshold =
        typeof params?.largeOrderThreshold === 'number' &&
        Number.isFinite(params.largeOrderThreshold) &&
        params.largeOrderThreshold > 0
          ? params.largeOrderThreshold
          : undefined;
      if (clean.length > 0) {
        supervisor.ingestMarketTimeSales(clean, safeThreshold);
      }
      return { ingested: clean.length };
    },
  );

  // =========================================================================
  // Isolated Trading Execution Broker IPC (100% separate from Chart Data APIs)
  // =========================================================================
  const parseTradingBroker = (raw: unknown): TradingBrokerId => {
    const up = String(raw || '').toUpperCase();
    if (up === 'FYERS' || up === 'COINDCX' || up === 'EXNESS') return up;
    throw new Error(`Unsupported trading broker: ${String(raw)}`);
  };

  handleSecure('trading-broker:list-accounts', async () => {
    return getTradingBrokerManager().listAccounts();
  });

  handleSecure(
    'trading-broker:save-credentials',
    async (_event, params: { broker: string; payload: Record<string, unknown> }) => {
      const broker = parseTradingBroker(params?.broker);
      return getTradingBrokerManager().saveCredentials(broker, params?.payload || {});
    },
  );

  handleSecure(
    'trading-broker:start-oauth-login',
    async (
      _event,
      params: {
        broker: string;
        appId?: string;
        appSecret?: string;
        redirectUri?: string;
        partnerLoginUrl?: string;
      },
    ) => {
      const broker = parseTradingBroker(params?.broker);
      return getTradingBrokerManager().startOAuthLogin(broker, {
        ...(params?.appId !== undefined ? { appId: params.appId } : {}),
        ...(params?.appSecret !== undefined ? { appSecret: params.appSecret } : {}),
        ...(params?.redirectUri !== undefined ? { redirectUri: params.redirectUri } : {}),
        ...(params?.partnerLoginUrl !== undefined ? { partnerLoginUrl: params.partnerLoginUrl } : {}),
      });
    },
  );

  handleSecure('trading-broker:verify-connection', async (_event, params: { broker: string }) => {
    const broker = parseTradingBroker(params?.broker);
    return getTradingBrokerManager().verifyConnection(broker);
  });

  handleSecure(
    'trading-broker:disconnect-account',
    async (_event, params: { broker: string; wipeSecrets?: boolean }) => {
      const broker = parseTradingBroker(params?.broker);
      return getTradingBrokerManager().disconnectAccount(broker, Boolean(params?.wipeSecrets));
    },
  );

  handleSecure(
    'trading-broker:place-order',
    async (
      _event,
      params: {
        broker: string;
        symbol: string;
        instrumentId?: string;
        side: 'BUY' | 'SELL';
        orderType: 'MARKET' | 'LIMIT' | 'STOP';
        qty: number;
        price?: number;
        stopLoss?: number | null;
        takeProfit?: number | null;
        productType?: string;
        marketType?: 'SPOT' | 'FUTURES';
        leverage?: number;
        marginCurrency?: 'INR' | 'USDT';
        clientOrderId?: string;
        allowDuplicateTap?: boolean;
      },
    ) => {
      const broker = parseTradingBroker(params?.broker);
      const symbol = typeof params?.symbol === 'string' ? params.symbol.trim().slice(0, 64) : '';
      if (!symbol) {
        throw new Error('Order symbol is required.');
      }
      const qty = Number(params?.qty);
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error('Order quantity must be a finite number greater than 0.');
      }
      const orderType: 'MARKET' | 'LIMIT' | 'STOP' =
        params?.orderType === 'LIMIT' || params?.orderType === 'STOP' ? params.orderType : 'MARKET';
      let safePrice: number | undefined;
      if (params?.price !== undefined && params?.price !== null) {
        if (typeof params.price !== 'number' || !Number.isFinite(params.price) || params.price <= 0) {
          throw new Error('Order price must be a finite number greater than 0.');
        }
        safePrice = params.price;
      } else if (orderType === 'LIMIT' || orderType === 'STOP') {
        throw new Error(`${orderType} order requires a finite price greater than 0.`);
      }

      let safeStopLoss: number | null = null;
      if (params?.stopLoss !== undefined && params?.stopLoss !== null) {
        if (typeof params.stopLoss !== 'number' || !Number.isFinite(params.stopLoss) || params.stopLoss <= 0) {
          throw new Error('Order stopLoss must be a finite number greater than 0.');
        }
        safeStopLoss = params.stopLoss;
      }

      let safeTakeProfit: number | null = null;
      if (params?.takeProfit !== undefined && params?.takeProfit !== null) {
        if (typeof params.takeProfit !== 'number' || !Number.isFinite(params.takeProfit) || params.takeProfit <= 0) {
          throw new Error('Order takeProfit must be a finite number greater than 0.');
        }
        safeTakeProfit = params.takeProfit;
      }

      let safeProductType: 'INTRADAY' | 'CNC' | 'MARGIN' | 'BO' | 'CO' | undefined;
      if (
        params?.productType !== undefined &&
        params?.productType !== null &&
        String(params.productType).trim() !== ''
      ) {
        const upProd = String(params.productType).trim().toUpperCase() as
          | 'INTRADAY'
          | 'CNC'
          | 'MARGIN'
          | 'BO'
          | 'CO';
        if (!ALLOWED_ORDER_PRODUCT_TYPES.has(upProd)) {
          throw new Error(`Unsupported productType: ${String(params.productType)}`);
        }
        safeProductType = upProd;
      }

      const safeMarketType: 'SPOT' | 'FUTURES' | undefined =
        params?.marketType === 'FUTURES' ? 'FUTURES' : params?.marketType === 'SPOT' ? 'SPOT' : undefined;
      const safeLeverage =
        params?.leverage !== undefined && Number.isFinite(Number(params.leverage))
          ? Math.min(100, Math.max(1, Math.round(Number(params.leverage))))
          : undefined;
      const safeMarginCurrency: 'INR' | 'USDT' | undefined =
        params?.marginCurrency === 'INR' ? 'INR' : params?.marginCurrency === 'USDT' ? 'USDT' : undefined;

      const safeClientOrderId =
        typeof params?.clientOrderId === 'string' && params.clientOrderId.trim().length > 0
          ? params.clientOrderId.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36)
          : undefined;

      return getTradingBrokerManager().placeOrder({
        broker,
        symbol,
        instrumentId: params?.instrumentId ? String(params.instrumentId).trim().slice(0, 120) : undefined,
        side: params?.side === 'SELL' ? 'SELL' : 'BUY',
        orderType,
        qty,
        price: safePrice,
        stopLoss: safeStopLoss,
        takeProfit: safeTakeProfit,
        ...(safeProductType ? { productType: safeProductType } : {}),
        ...(safeMarketType ? { marketType: safeMarketType } : {}),
        ...(safeLeverage !== undefined ? { leverage: safeLeverage } : {}),
        ...(safeMarginCurrency ? { marginCurrency: safeMarginCurrency } : {}),
        ...(safeClientOrderId ? { clientOrderId: safeClientOrderId } : {}),
        ...(params?.allowDuplicateTap === true ? { allowDuplicateTap: true } : {}),
      });
    },
  );

  handleSecure(
    'trading-broker:get-open-orders',
    async (_event, params: { broker: string }) => {
      const broker = parseTradingBroker(params?.broker);
      return getTradingBrokerManager().fetchOpenOrders(broker);
    },
  );

  handleSecure(
    'trading-broker:get-positions',
    async (_event, params: { broker: string }) => {
      const broker = parseTradingBroker(params?.broker);
      return getTradingBrokerManager().fetchPositions(broker);
    },
  );

  handleSecure(
    'trading-broker:modify-order',
    async (
      _event,
      params: {
        broker: string;
        brokerOrderId: string;
        qty?: number;
        price?: number;
        stopPrice?: number;
        stopLoss?: number | null;
        takeProfit?: number | null;
        orderType?: 'MARKET' | 'LIMIT' | 'STOP';
        marketType?: 'SPOT' | 'FUTURES';
      },
    ) => {
      const broker = parseTradingBroker(params?.broker);
      const brokerOrderId = typeof params?.brokerOrderId === 'string' ? params.brokerOrderId.trim().slice(0, 96) : '';
      if (!brokerOrderId) throw new Error('brokerOrderId is required.');
      const parseOptionalPositive = (val: unknown, label: string): number | undefined => {
        if (val === undefined || val === null) return undefined;
        const n = Number(val);
        if (!Number.isFinite(n) || n <= 0) throw new Error(`${label} must be a finite number greater than 0.`);
        return n;
      };
      return getTradingBrokerManager().modifyOrder({
        broker,
        brokerOrderId,
        qty: parseOptionalPositive(params?.qty, 'qty'),
        price: parseOptionalPositive(params?.price, 'price'),
        stopPrice: parseOptionalPositive(params?.stopPrice, 'stopPrice'),
        stopLoss: params?.stopLoss === null ? null : parseOptionalPositive(params?.stopLoss, 'stopLoss'),
        takeProfit: params?.takeProfit === null ? null : parseOptionalPositive(params?.takeProfit, 'takeProfit'),
        orderType:
          params?.orderType === 'MARKET' || params?.orderType === 'LIMIT' || params?.orderType === 'STOP'
            ? params.orderType
            : undefined,
        marketType: params?.marketType === 'FUTURES' ? 'FUTURES' : params?.marketType === 'SPOT' ? 'SPOT' : undefined,
      });
    },
  );

  handleSecure(
    'trading-broker:refresh-session',
    async (_event, params: { broker: string }) => {
      const broker = parseTradingBroker(params?.broker);
      return getTradingBrokerManager().refreshSession(broker);
    },
  );

  handleSecure(
    'trading-broker:cancel-order',
    async (_event, params: { broker: string; brokerOrderId: string }) => {
      const broker = parseTradingBroker(params?.broker);
      return getTradingBrokerManager().cancelOrder(broker, String(params?.brokerOrderId || ''));
    },
  );
}
