import { BrowserWindow, IpcMainInvokeEvent, ipcMain } from 'electron';
import { BackendSupervisor } from './backend-supervisor';
import { logDesktopEvent } from './logger';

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
  expectedWindow: BrowserWindow,
  channel?: string,
): void {
  const channelName = channel || 'unknown';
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

const TIMEFRAME_PATTERN = /^([1-9][0-9]{0,2})([smhDWM])$/;
const TIMEFRAME_MAX_BY_UNIT: Record<string, number> = {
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
): void {
  function handleSecure<T>(
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: any[]) => Promise<T> | T,
  ): void {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: any[]) => {
      validateIpcSender(event, mainWindow, channel);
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
    'instruments:list',
    async (
      _event,
      filter?: { category?: string; provider?: string; productType?: string; search?: string },
    ) => {
      const safeCategory =
        typeof filter?.category === 'string' &&
        ['ALL', 'FOREX', 'CRYPTO', 'SPOT', 'FUTURES'].includes(filter.category)
          ? filter.category
          : undefined;
      const safeProvider =
        typeof filter?.provider === 'string' &&
        ['COINDCX', 'EXNESS_API'].includes(filter.provider)
          ? filter.provider
          : undefined;
      const safeProductType =
        typeof filter?.productType === 'string' &&
        ['SPOT', 'FUTURES', 'FOREX'].includes(filter.productType)
          ? filter.productType
          : undefined;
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

  handleSecure('fyers:disconnect', async () => {
    return await supervisor.disconnectFyers();
  });

  handleSecure('samco:get-config', async () => {
    return await supervisor.getSamcoConfig();
  });

  handleSecure('samco:save-config', async (_event, payload: Record<string, unknown>) => {
    return await supervisor.saveSamcoConfig(payload);
  });

  handleSecure('samco:test-connection', async (_event, payload?: Record<string, unknown>) => {
    return await supervisor.testSamcoConnection(payload);
  });

  handleSecure('samco:disconnect', async () => {
    return await supervisor.disconnectSamco();
  });

  handleSecure('stream:status', async () => {
    return await supervisor.getStreamStatus();
  });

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
      },
    ) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeTimeframe = sanitizeTimeframeParam(params?.timeframe, '1h');
      return await supervisor.subscribeStream({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        timeframe: safeTimeframe,
        exclusiveView: typeof params?.exclusiveView === 'boolean' ? params.exclusiveView : true,
        autoBackfill: typeof params?.autoBackfill === 'boolean' ? params.autoBackfill : true,
      });
    },
  );

  handleSecure(
    'stream:unsubscribe',
    async (_event, params: { instrumentId: string; timeframe?: string }) => {
      const safeInstrumentId =
        typeof params?.instrumentId === 'string'
          ? params.instrumentId.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : 'COINDCX:SPOT:BTCUSDT';
      const safeTimeframe =
        typeof params?.timeframe === 'string' ? params.timeframe.slice(0, 8) : undefined;
      return await supervisor.unsubscribeStream({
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
          ? params.instrumentId.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeTimeframe = sanitizeTimeframeParam(params?.timeframe, '1h');
      const safeLimit =
        typeof params?.limit === 'number' && Number.isFinite(params.limit)
          ? Math.max(1, Math.min(5000, Math.floor(params.limit)))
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
          ? params.instrumentId.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeTimeframe = sanitizeTimeframeParam(params?.timeframe, '1m');
      const safeLimit =
        typeof params?.limit === 'number' && Number.isFinite(params.limit)
          ? Math.max(1, Math.min(500, Math.floor(params.limit)))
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
          ? params.instrumentId.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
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
          ? params.instrumentId.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : 'BTCUSDT';
      const safeTimeframe = sanitizeTimeframeParam(params?.timeframe, '1m');
      return await supervisor.getLatestFootprint({
        instrumentId: safeInstrumentId,
        symbol: safeSymbol,
        timeframe: safeTimeframe,
      });
    },
  );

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
          ? params.instrumentId.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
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
          ? params.instrumentId.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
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
          ? params.instrumentId.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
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
          ? params.instrumentId.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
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
          ? params.instrumentId.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
          : undefined;
      const safeSymbol =
        typeof params?.symbol === 'string'
          ? params.symbol.replace(/[^A-Za-z0-9:_-]/g, '').toUpperCase().slice(0, 64)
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
      const safeUnderlying = (params?.underlying || 'BTC').replace(/[^A-Za-z0-9]/g, '').slice(0, 16);
      const safeProvider = (params?.provider || 'BINANCE').replace(/[^A-Za-z0-9_]/g, '').slice(0, 24);
      const safeExpiry = params?.expiry ? params.expiry.replace(/[^A-Za-z0-9]/g, '').slice(0, 24) : undefined;
      const spot = params?.spotPrice ?? params?.spot_price;
      return await supervisor.getOptionChain({
        underlying: safeUnderlying,
        provider: safeProvider,
        expiry: safeExpiry,
        spot_price: typeof spot === 'number' && Number.isFinite(spot) ? spot : undefined,
      });
    },
  );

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

  handleSecure('window:minimize', () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.minimize();
    }
  });

  handleSecure('window:maximize-toggle', () => {
    if (!mainWindow.isDestroyed()) {
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
      } else {
        mainWindow.maximize();
      }
      return mainWindow.isMaximized();
    }
    return false;
  });

  handleSecure('window:is-maximized', () => {
    return !mainWindow.isDestroyed() ? mainWindow.isMaximized() : false;
  });

  handleSecure('window:close', () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  });
}
