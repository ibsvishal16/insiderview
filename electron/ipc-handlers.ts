import { app, BrowserWindow, dialog, IpcMainInvokeEvent, ipcMain, shell } from 'electron';
import path from 'node:path';
import { BackendSupervisor } from './backend-supervisor';
import { ShutdownOrchestrator } from './shutdown-orchestrator';
import type { RuntimeHealthWatchdog } from './watchdog';
import { OfflineUpdaterService } from './updater';
import { getTradingBrokerManager } from './brokers/broker-execution-manager';
import type { TradingBrokerId } from './brokers/trading-vault';
import { logDesktopEvent } from './logger';
import { applySecurityPolicy } from './security';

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

/**
 * Registers strictly validated IPC handlers.
 * The permanent backend session token never leaves the Main Process.
 */
export function registerIpcHandlers(
  mainWindow: BrowserWindow,
  supervisor: BackendSupervisor,
  orchestrator?: ShutdownOrchestrator,
  watchdog?: RuntimeHealthWatchdog,
): void {
  const appWindows = new Set<BrowserWindow>([mainWindow]);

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

  handleSecure('system:get-v2-endpoints', async () => {
    return supervisor.getV2Endpoints();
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
        'DERIBIT',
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

      return await supervisor.getCandles({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        timeframe: safeTimeframe,
        limit: safeLimit,
        startTimeMs: typeof params?.startTimeMs === 'number' ? params.startTimeMs : undefined,
        endTimeMs: typeof params?.endTimeMs === 'number' ? params.endTimeMs : undefined,
        autoBackfill: typeof params?.autoBackfill === 'boolean' ? params.autoBackfill : true,
        forceRefresh: Boolean(params?.forceRefresh),
      });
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
          ? params.instrumentId.replace(/[^A-Za-z0-9:_-]/g, '').slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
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
          ? Math.max(1, Math.min(500, Math.floor(params.depth)))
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
          ? Math.max(1, Math.min(500, Math.floor(params.depth)))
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
    'timesales:get',
    async (
      _event,
      params: {
        instrumentId?: string;
        symbol: string;
        limit?: number;
        seedRecent?: boolean;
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
          ? Math.max(1, Math.min(300, Math.floor(params.limit)))
          : 100;
      return await supervisor.getTimeSales({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        limit: safeLimit,
        seedRecent: params?.seedRecent !== false,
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

  handleSecure('ai:save-config', async (_event, payload: Record<string, unknown>) => {
    return await supervisor.saveAiConfig(payload && typeof payload === 'object' ? payload : {});
  });

  handleSecure('ai:chat', async (_event, payload: Record<string, unknown>) => {
    return await supervisor.sendAiChat(payload && typeof payload === 'object' ? payload : {});
  });

  handleSecure('settings:get', async (_event, key: string) => {
    const safeKey =
      typeof key === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(key)
        ? key
        : 'chart_settings';
    return await supervisor.getSetting(safeKey);
  });

  handleSecure(
    'settings:set',
    async (_event, params: { key: string; value: Record<string, unknown> }) => {
      const safeKey =
        typeof params?.key === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(params.key)
          ? params.key
          : 'chart_settings';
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
      params: { email: string; password: string; rememberMe?: boolean },
    ) => {
      const safeEmail = typeof params?.email === 'string' ? params.email.trim().slice(0, 160) : '';
      const safePassword =
        typeof params?.password === 'string' ? params.password.slice(0, 128) : '';
      const safeRemember =
        params?.rememberMe === undefined ? true : Boolean(params?.rememberMe);
      return await supervisor.loginUserAccount({
        email: safeEmail,
        password: safePassword,
        rememberMe: safeRemember,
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
      },
    ) => {
      const safeName =
        typeof params?.fullName === 'string' ? params.fullName.trim().slice(0, 100) : '';
      const safeEmail = typeof params?.email === 'string' ? params.email.trim().slice(0, 160) : '';
      const safePassword =
        typeof params?.password === 'string' ? params.password.slice(0, 128) : '';
      const safeConfirm =
        typeof params?.confirmPassword === 'string' ? params.confirmPassword.slice(0, 128) : '';
      return await supervisor.registerUserAccount({
        fullName: safeName,
        email: safeEmail,
        password: safePassword,
        confirmPassword: safeConfirm,
        acceptTerms: Boolean(params?.acceptTerms),
        rememberMe: params?.rememberMe === undefined ? true : Boolean(params?.rememberMe),
      });
    },
  );

  handleSecure('auth:logout', async () => {
    return await supervisor.logoutUserAccount();
  });

  handleSecure(
    'auth:import-legacy-workspace',
    async (_event, params: { importValues?: boolean }) => {
      return await supervisor.importLegacyWorkspaceForUser(
        typeof params?.importValues === 'boolean' ? params.importValues : true,
      );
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
    optionChainUnderlying?: string;
    optionChainProvider?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  }) => {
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
    if (params?.tabType === 'option-chain') {
      query.set('view', 'option-chain');
      if (params.optionChainUnderlying) query.set('underlying', params.optionChainUnderlying);
      if (params.optionChainProvider) query.set('provider', params.optionChainProvider);
    }
    query.set('popout', '1');

    const queryString = query.toString();
    const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

    const posX = typeof params?.x === 'number' && Number.isFinite(params.x) ? Math.max(0, Math.round(params.x - 200)) : undefined;
    const posY = typeof params?.y === 'number' && Number.isFinite(params.y) ? Math.max(0, Math.round(params.y - 40)) : undefined;

    const popoutWin = new BrowserWindow({
      x: posX,
      y: posY,
      width: params?.width || 1280,
      height: params?.height || 800,
      minWidth: 800,
      minHeight: 600,
      frame: false,
      backgroundColor: '#131722',
      title: params?.symbol ? `${params.symbol} · Insiderview` : 'Insiderview Desktop',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        backgroundThrottling: true,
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

  const updater = new OfflineUpdaterService({
    userDataPath: typeof app.getPath === 'function' ? app.getPath('userData') : process.cwd(),
    currentVersion: typeof app.getVersion === 'function' ? app.getVersion() : '0.1.0',
    appName: typeof app.getName === 'function' ? app.getName() : 'Insiderview Desktop',
    isPackaged: Boolean((app as { isPackaged?: boolean }).isPackaged),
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
        await supervisor.stop();
      },
      triggerAppExit: async () => {
        if (orchestrator) {
          await orchestrator.requestShutdown({ reason: 'MENU_EXIT' });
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
    return await supervisor.setStorageQuotaGb(30);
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
      return await supervisor.getLargeOrders(filter);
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
      const clean = candles.slice(0, 5000).map((c) => ({
        instrumentId: String(c.instrumentId ?? c.symbol ?? '').toUpperCase(),
        symbol: String(c.symbol ?? c.instrumentId ?? '').toUpperCase(),
        provider: String(c.provider ?? 'LOCAL'),
        productType: String(c.productType ?? 'SPOT'),
        timeframe: String(c.timeframe ?? '1m'),
        openTimeMs: Number(c.openTimeMs ?? 0),
        open: Number(c.open ?? 0),
        high: Number(c.high ?? 0),
        low: Number(c.low ?? 0),
        close: Number(c.close ?? 0),
        volume: Number(c.volume ?? 0),
        isComplete: Boolean(c.isComplete ?? true),
        source: String(c.source ?? 'local'),
        updatedAtMs: Number(c.updatedAtMs ?? Date.now()),
      }));
      supervisor.ingestMarketCandles(clean);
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
      const clean = ticks.map((t) => {
        const price = Number(t.price ?? 0);
        const qty = Number(t.qty ?? 0);
        return {
          tradeId: String(t.tradeId ?? `${Date.now()}-${Math.random()}`),
          instrumentId: String(t.instrumentId ?? t.symbol ?? '').toUpperCase(),
          symbol: String(t.symbol ?? t.instrumentId ?? '').toUpperCase(),
          provider: String(t.provider ?? 'LOCAL'),
          timestampMs: Number(t.timestampMs ?? Date.now()),
          price,
          qty,
          quoteValue: Number(t.quoteValue ?? price * qty),
          side: (t.side === 'SELL' ? 'SELL' : 'BUY') as 'BUY' | 'SELL',
          isBuyerMaker: Boolean(t.isBuyerMaker),
        };
      });
      supervisor.ingestMarketTimeSales(clean, params?.largeOrderThreshold);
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
      },
    ) => {
      const broker = parseTradingBroker(params?.broker);
      return getTradingBrokerManager().placeOrder({
        broker,
        symbol: String(params?.symbol || ''),
        instrumentId: params?.instrumentId ? String(params.instrumentId) : undefined,
        side: params?.side === 'SELL' ? 'SELL' : 'BUY',
        orderType:
          params?.orderType === 'LIMIT' || params?.orderType === 'STOP' ? params.orderType : 'MARKET',
        qty: Number(params?.qty || 0),
        price: typeof params?.price === 'number' ? params.price : undefined,
        stopLoss: typeof params?.stopLoss === 'number' ? params.stopLoss : null,
        takeProfit: typeof params?.takeProfit === 'number' ? params.takeProfit : null,
      });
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
