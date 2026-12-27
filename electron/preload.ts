import { contextBridge, ipcRenderer } from 'electron';

type PreloadStreamEvent = {
  type: string;
  seq: number;
  timestampMs: number;
  payload: Record<string, unknown>;
};

const streamSubscribers = new Set<(event: PreloadStreamEvent) => void>();
let streamIpcBound = false;

function unpackStreamLevels(packed: unknown): Array<{ price: number; quantity: number; total: number }> {
  if (!packed || typeof (packed as ArrayLike<number>).length !== 'number') return [];
  const arr = packed as ArrayLike<number>;
  const count = Math.floor(arr.length / 3);
  const out = new Array<{ price: number; quantity: number; total: number }>(count);
  for (let i = 0; i < count; i += 1) {
    const base = i * 3;
    out[i] = {
      price: Number(arr[base] ?? 0),
      quantity: Number(arr[base + 1] ?? 0),
      total: Number(arr[base + 2] ?? 0),
    };
  }
  return out;
}

function unpackStreamPayloadOnce(evt: PreloadStreamEvent): PreloadStreamEvent {
  if (
    evt.type === 'live_orderbook_update' &&
    evt.payload &&
    (evt.payload.bidsPacked || evt.payload.asksPacked)
  ) {
    const { bidsPacked, asksPacked, ...rest } = evt.payload;
    return {
      ...evt,
      payload: {
        ...rest,
        bids: unpackStreamLevels(bidsPacked),
        asks: unpackStreamLevels(asksPacked),
      },
    };
  }
  return evt;
}

function fanOutStreamEvent(evt: PreloadStreamEvent): void {
  if (streamSubscribers.size === 0) return;
  const unpacked = unpackStreamPayloadOnce(evt);
  for (const sub of streamSubscribers) {
    try {
      sub(unpacked);
    } catch {
      // Isolate individual renderer listener exceptions
    }
  }
}

const sharedStreamEventListener = (_event: Electron.IpcRendererEvent, payload: PreloadStreamEvent) => {
  fanOutStreamEvent(payload);
};

const sharedStreamBatchListener = (_event: Electron.IpcRendererEvent, batch: PreloadStreamEvent[]) => {
  if (!Array.isArray(batch) || streamSubscribers.size === 0) return;
  for (let i = 0; i < batch.length; i += 1) {
    fanOutStreamEvent(batch[i]);
  }
};

export interface BackendStatusDTO {
  state: 'STARTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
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

export interface InstrumentDTO {
  id: string;
  symbol: string;
  displayName: string;
  assetCategory: 'FOREX' | 'CRYPTO';
  baseCurrency: string;
  quoteCurrency: string;
  dataProvider: string;
  productType?: 'SPOT' | 'FUTURES' | 'FOREX';
  providerSymbol?: string;
  providerPair?: string;
  marginCurrency?: string | null;
  pipSize: number;
  pricePrecision: number;
  quantityPrecision?: number;
  isActive: boolean;
  feedStatus: string;
  lastDiscoveredAt?: string | null;
}

/**
 * Narrowly-scoped ContextBridge API.
 * - Never exposes raw ipcRenderer.
 * - Never exposes the backend session token.
 * - Whitelists only explicitly approved operations.
 */
const insiderviewBridge = Object.freeze({
  system: Object.freeze({
    getStatus: (): Promise<BackendStatusDTO> => ipcRenderer.invoke('system:get-status'),
    getDiagnostics: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('system:get-diagnostics'),
    getHealthTelemetry: (): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('system:health-telemetry'),
    compactAndArchive: (options?: { pruneOlderThanDays?: number }): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('storage:compact-and-archive', options),
    archiveCloudHotBuffer: (params: {
      workerUrl: string;
      targets: Array<{
        instrumentId: string;
        provider: string;
        symbol: string;
        productType: string;
        timeframe: string;
      }>;
    }): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('market:archive-cloud-hot-buffer', params),
    clearFootprintClusters: (instrumentId?: string): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('storage:clear-footprint-clusters', instrumentId),
    forceReconnectFeeds: (): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('feeds:force-reconnect'),
    getAboutInfo: (): Promise<{
      appName: string;
      version: string;
      setupType: string;
      commit: string;
      date: string;
      electron: string;
      electronBuildId?: string;
      chromium: string;
      node: string;
      v8: string;
      chartEngine: string;
      duckdb: string;
      os: string;
    }> => ipcRenderer.invoke('system:get-about-info'),
    onStatusChanged: (callback: (status: BackendStatusDTO) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: BackendStatusDTO) => {
        callback(payload);
      };
      ipcRenderer.on('system:status-changed', listener);
      return () => {
        ipcRenderer.removeListener('system:status-changed', listener);
      };
    },
  }),
  instruments: Object.freeze({
    list: (filter?: {
      category?: string;
      provider?: string;
      productType?: string;
      search?: string;
    }): Promise<{
      count: number;
      instruments: InstrumentDTO[];
    }> => ipcRenderer.invoke('instruments:list', filter),
    refresh: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('instruments:refresh'),
    providerStatus: (): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('instruments:provider-status'),
  }),
  exness: Object.freeze({
    getConfig: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('exness:get-config'),
    saveConfig: (payload: Record<string, unknown>): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('exness:save-config', payload),
    testConnection: (payload?: Record<string, unknown>): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('exness:test-connection', payload),
    disconnect: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('exness:disconnect'),
  }),
  fyers: Object.freeze({
    getConfig: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('fyers:get-config'),
    saveConfig: (payload: Record<string, unknown>): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('fyers:save-config', payload),
    testConnection: (payload?: Record<string, unknown>): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('fyers:test-connection', payload),
    browserLogin: (payload?: Record<string, unknown>): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('fyers:browser-login', payload),
    completeAuthCode: (payload?: Record<string, unknown>): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('fyers:complete-auth-code', payload),
    disconnect: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('fyers:disconnect'),
    searchOptions: (params?: {
      search?: string;
      underlying?: string;
      limit?: number;
    }): Promise<Record<string, unknown>> => ipcRenderer.invoke('fyers:search-options', params),
  }),
  tradingBroker: Object.freeze({
    listAccounts: (): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('trading-broker:list-accounts'),
    saveCredentials: (
      broker: 'FYERS' | 'EXNESS' | 'COINDCX',
      payload: Record<string, unknown>,
    ): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('trading-broker:save-credentials', { broker, payload }),
    startOAuthLogin: (
      broker: 'FYERS' | 'EXNESS' | 'COINDCX',
      opts?: {
        appId?: string;
        appSecret?: string;
        redirectUri?: string;
        partnerLoginUrl?: string;
      },
    ): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('trading-broker:start-oauth-login', { broker, ...(opts || {}) }),
    verifyConnection: (broker: 'FYERS' | 'EXNESS' | 'COINDCX'): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('trading-broker:verify-connection', { broker }),
    disconnectAccount: (
      broker: 'FYERS' | 'EXNESS' | 'COINDCX',
      wipeSecrets = false,
    ): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('trading-broker:disconnect-account', { broker, wipeSecrets }),
    placeOrder: (params: {
      broker: 'FYERS' | 'EXNESS' | 'COINDCX';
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
    }): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('trading-broker:place-order', params),
    getOpenOrders: (broker: 'FYERS' | 'EXNESS' | 'COINDCX'): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('trading-broker:get-open-orders', { broker }),
    getPositions: (broker: 'FYERS' | 'EXNESS' | 'COINDCX'): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('trading-broker:get-positions', { broker }),
    modifyOrder: (params: {
      broker: 'FYERS' | 'EXNESS' | 'COINDCX';
      brokerOrderId: string;
      qty?: number;
      price?: number;
      stopPrice?: number;
      stopLoss?: number | null;
      takeProfit?: number | null;
      orderType?: 'MARKET' | 'LIMIT' | 'STOP';
      marketType?: 'SPOT' | 'FUTURES';
    }): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('trading-broker:modify-order', params),
    refreshSession: (broker: 'FYERS' | 'EXNESS' | 'COINDCX'): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('trading-broker:refresh-session', { broker }),
    cancelOrder: (
      broker: 'FYERS' | 'EXNESS' | 'COINDCX',
      brokerOrderId: string,
    ): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('trading-broker:cancel-order', { broker, brokerOrderId }),
    onAuthUpdated: (callback: (result: Record<string, unknown>) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: Record<string, unknown>) => {
        callback(payload);
      };
      ipcRenderer.on('trading-broker:auth-updated', listener);
      return () => {
        ipcRenderer.removeListener('trading-broker:auth-updated', listener);
      };
    },
  }),
  candles: Object.freeze({
    get: (params: {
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
    }) => ipcRenderer.invoke('candles:get', params),
    cancel: (ownerId: string) => ipcRenderer.invoke('candles:cancel', { ownerId }),
  }),
  footprint: Object.freeze({
    get: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      limit?: number;
      startTimeMs?: number;
      endTimeMs?: number;
    }) => ipcRenderer.invoke('footprint:get', params),
    getInner: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      limit?: number;
      startTimeMs?: number;
      endTimeMs?: number;
    }) => ipcRenderer.invoke('footprint:get-inner', params),
    latest: (params: { instrumentId?: string; symbol: string; timeframe: string }) =>
      ipcRenderer.invoke('footprint:latest', params),
    availability: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      startTimeMs?: number;
      endTimeMs?: number;
    }) => ipcRenderer.invoke('footprint:availability', params),
  }),
  volumeProfile: Object.freeze({
    get: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      limit?: number;
      rows?: number;
      valueAreaPercent?: number;
      startTimeMs?: number;
      endTimeMs?: number;
    }) => ipcRenderer.invoke('volume-profile:get', params),
  }),
  deltaProfile: Object.freeze({
    get: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      startTimeMs?: number;
      endTimeMs?: number;
      ticksPerRow?: number;
      limit?: number;
    }) => ipcRenderer.invoke('delta-profile:get', params),
  }),
  orderbook: Object.freeze({
    get: (params: {
      instrumentId?: string;
      symbol: string;
      depth?: number;
      aggregationStep?: number;
      forceRefresh?: boolean;
    }) => ipcRenderer.invoke('orderbook:get', params),
    resync: (params: {
      instrumentId?: string;
      symbol: string;
      depth?: number;
      aggregationStep?: number;
    }) => ipcRenderer.invoke('orderbook:resync', params),
    history: (params: {
      instrumentId: string;
      startTimeMs?: number;
      endTimeMs?: number;
      sampleIntervalMs?: number;
      limit?: number;
    }) => ipcRenderer.invoke('orderbook:history', params),
    wideBook: (params: {
      instrumentId?: string;
      symbol?: string;
      dataProvider?: string;
      forceRefresh?: boolean;
    }) => ipcRenderer.invoke('orderbook:wide-book', params),
  }),
  timesales: Object.freeze({
    get: (params: {
      instrumentId?: string;
      symbol: string;
      limit?: number;
      seedRecent?: boolean;
      startTimeMs?: number;
      endTimeMs?: number;
    }) => ipcRenderer.invoke('timesales:get', params),
  }),
  options: Object.freeze({
    chain: (params: {
      underlying?: string;
      provider?: string;
      expiry?: string;
      spotPrice?: number;
      spot_price?: number;
    }) => ipcRenderer.invoke('options:chain', params),
  }),
  quotes: Object.freeze({
    batch: (params?: { symbols?: string[] }) => ipcRenderer.invoke('quotes:batch', params),
  }),
  scanner: Object.freeze({
    nseMovers: (params?: {
      universe?: string;
      limit?: number;
    }) => ipcRenderer.invoke('scanner:nse-movers', params),
    optionWalls: (params?: {
      market?: string;
      thresholdPct?: number;
      wallFilter?: string;
      forceRefresh?: boolean;
    }) => ipcRenderer.invoke('scanner:option-walls', params),
    fiiDii: (params?: {
      days?: number;
      refresh?: boolean;
    }) => ipcRenderer.invoke('scanner:fii-dii', params),
    sectorRotation: (params?: {
      timeframe?: string;
      refresh?: boolean;
    }) => ipcRenderer.invoke('scanner:sector-rotation', params),
    foBuildup: (params?: {
      horizon?: string;
      bucketFilter?: string;
      scope?: string;
      refresh?: boolean;
    }) => ipcRenderer.invoke('scanner:fo-buildup', params),
    delivery: (params?: {
      universe?: string;
      minDelivPct?: number;
      minVolRatio?: number;
      signalFilter?: string;
      refresh?: boolean;
    }) => ipcRenderer.invoke('scanner:delivery', params),
    foBan: (params?: {
      viewFilter?: string;
      sortBy?: string;
      refresh?: boolean;
    }) => ipcRenderer.invoke('scanner:fo-ban', params),
    events: (params?: {
      windowDays?: number;
      universe?: string;
      categoryFilter?: string;
      refresh?: boolean;
    }) => ipcRenderer.invoke('scanner:events', params),
    economicNews: (params?: {
      refresh?: boolean;
    }) => ipcRenderer.invoke('scanner:economic-news', params),
    cotReport: (params?: {
      refresh?: boolean;
    }) => ipcRenderer.invoke('scanner:cot-report', params),
    orderflow: (params?: {
      market?: string;
      signalFilter?: string;
      refresh?: boolean;
    }) => ipcRenderer.invoke('scanner:orderflow', params),
  }),
  scripts: Object.freeze({
    list: () => ipcRenderer.invoke('scripts:list'),
    save: (payload: Record<string, unknown>) => ipcRenderer.invoke('scripts:save', payload),
    remove: (scriptId: string) => ipcRenderer.invoke('scripts:delete', scriptId),
    run: (payload: Record<string, unknown>) => ipcRenderer.invoke('scripts:run', payload),
  }),
  ai: Object.freeze({
    getConfig: () => ipcRenderer.invoke('ai:get-config'),
    listModels: (payload?: { apiKey?: string }) => ipcRenderer.invoke('ai:list-models', payload),
    saveConfig: (payload: Record<string, unknown>) => ipcRenderer.invoke('ai:save-config', payload),
    chat: (payload: Record<string, unknown>) => ipcRenderer.invoke('ai:chat', payload),
  }),
  stream: Object.freeze({
    subscribe: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      exclusiveView?: boolean;
      autoBackfill?: boolean;
      ownerId?: string;
      streamType?: string;
      reason?: string;
    }): Promise<Record<string, unknown>> => ipcRenderer.invoke('stream:subscribe', params),
    unsubscribe: (params: {
      instrumentId: string;
      timeframe?: string;
      ownerId?: string;
    }): Promise<Record<string, unknown>> => ipcRenderer.invoke('stream:unsubscribe', params),
    releaseOwner: (params: {
      ownerId: string;
      instrumentId?: string;
      timeframe?: string;
    }): Promise<Record<string, unknown>> => ipcRenderer.invoke('stream:release-owner', params),
    getLeases: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('stream:leases'),
    getStatus: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('stream:status'),
    notifyNetworkOnline: (params?: {
      reason?: string;
    }): Promise<{ ok: boolean; polledLeases: number }> =>
      ipcRenderer.invoke('stream:notify-network-online', params),
    confirmAlertDelivery: (params: {
      alertId: string;
      seq?: number;
    }): Promise<{ acknowledged: boolean }> => ipcRenderer.invoke('stream:confirm-alert-delivery', params),
    onEvent: (
      callback: (event: {
        type: string;
        seq: number;
        timestampMs: number;
        payload: Record<string, unknown>;
      }) => void,
    ): (() => void) => {
      streamSubscribers.add(callback);
      if (!streamIpcBound) {
        ipcRenderer.on('stream:event', sharedStreamEventListener);
        ipcRenderer.on('stream:batch', sharedStreamBatchListener);
        streamIpcBound = true;
      }
      return () => {
        streamSubscribers.delete(callback);
        if (streamSubscribers.size === 0 && streamIpcBound) {
          ipcRenderer.removeListener('stream:event', sharedStreamEventListener);
          ipcRenderer.removeListener('stream:batch', sharedStreamBatchListener);
          streamIpcBound = false;
        }
      };
    },
  }),
  settings: Object.freeze({
    get: (key: string) => ipcRenderer.invoke('settings:get', key),
    set: (key: string, value: Record<string, unknown>) =>
      ipcRenderer.invoke('settings:set', { key, value }),
  }),
  auth: Object.freeze({
    getSession: () => ipcRenderer.invoke('auth:get-session'),
    login: (params: { email: string; password: string; rememberMe?: boolean; serverUrl?: string }) =>
      ipcRenderer.invoke('auth:login', params),
    register: (params: {
      fullName: string;
      email: string;
      password: string;
      confirmPassword: string;
      acceptTerms: boolean;
      rememberMe?: boolean;
      serverUrl?: string;
    }) => ipcRenderer.invoke('auth:register', params),
    logout: () => ipcRenderer.invoke('auth:logout'),
    loginWithCloudToken: (params: {
      cloudToken: string;
      serverUrl?: string;
      provider?: 'GOOGLE' | 'EMAIL_OTP' | 'CLOUD_SYNC';
      rememberMe?: boolean;
    }) => ipcRenderer.invoke('auth:login-cloud-session', params),
    verifyEmailOtpAndLogin: (params: {
      email: string;
      code: string;
      serverUrl?: string;
      rememberMe?: boolean;
    }) => ipcRenderer.invoke('auth:verify-otp-and-login', params),
    pollGoogleOAuthAndLogin: (params: {
      state: string;
      serverUrl?: string;
      rememberMe?: boolean;
    }) => ipcRenderer.invoke('auth:poll-google-and-login', params),
    resetPasswordWithEmailOtp: (params: {
      email: string;
      code: string;
      newPassword: string;
      serverUrl?: string;
      rememberMe?: boolean;
    }) => ipcRenderer.invoke('auth:reset-password-otp', params),
    openExternalOAuth: (url: string): Promise<boolean> =>
      ipcRenderer.invoke('auth:open-external-oauth', url),
    importLegacyWorkspace: (importValues: boolean) =>
      ipcRenderer.invoke('auth:import-legacy-workspace', { importValues }),
    cloudFetch: (params: {
      url: string;
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      timeoutMs?: number;
    }) => ipcRenderer.invoke('auth:cloud-fetch', params),
  }),
  workspace: Object.freeze({
    getAll: () => ipcRenderer.invoke('workspace:get'),
    saveKey: (params: {
      key: string;
      value: Record<string, unknown>;
      category?: string;
      expectedVersion?: number;
    }) => ipcRenderer.invoke('workspace:save', params),
  }),
  windowControls: Object.freeze({
    minimize: (): Promise<void> => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: (): Promise<boolean> => ipcRenderer.invoke('window:maximize-toggle'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:is-maximized'),
    close: (): Promise<void> => ipcRenderer.invoke('window:close'),
    popoutTab: (params: Record<string, unknown>): Promise<boolean> => ipcRenderer.invoke('window:popout-tab', params),
    setAlwaysOnTop: (enabled: boolean): Promise<boolean> => ipcRenderer.invoke('window:set-always-on-top', enabled),
    isAlwaysOnTop: (): Promise<boolean> => ipcRenderer.invoke('window:is-always-on-top'),
    broadcastLinkEvent: (payload: Record<string, unknown>): Promise<boolean> =>
      ipcRenderer.invoke('window:broadcast-link-event', payload),
    onLinkEvent: (callback: (payload: Record<string, unknown>) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: Record<string, unknown>) => {
        callback(payload);
      };
      ipcRenderer.on('window:link-event', handler);
      return () => ipcRenderer.removeListener('window:link-event', handler);
    },
  }),
  updater: Object.freeze({
    getInfo: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('updater:get-info'),
    check: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('updater:check'),
    setGithubConfig: (params: {
      repoInput?: string | null;
      token?: string | null;
      clearToken?: boolean;
      autoCheckGithub?: boolean;
    }): Promise<Record<string, unknown>> => ipcRenderer.invoke('updater:set-github-config', params),
    checkGithub: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('updater:check-github'),
    downloadGithub: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('updater:download-github'),
    openReleaseUrl: (url: string): Promise<boolean> => ipcRenderer.invoke('updater:open-release-url', url),
    onStateChanged: (callback: (state: Record<string, unknown>) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: Record<string, unknown>) => {
        callback(state);
      };
      ipcRenderer.on('updater:state-changed', handler);
      return () => ipcRenderer.removeListener('updater:state-changed', handler);
    },
    selectFolder: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('updater:select-folder'),
    selectInstaller: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('updater:select-installer'),
    install: (): Promise<{ started: boolean; fileName: string; version: string | null }> =>
      ipcRenderer.invoke('updater:install'),
  }),
  storage: Object.freeze({
    getTelemetry: (): Promise<Record<string, unknown> | null> =>
      ipcRenderer.invoke('storage:telemetry'),
    getInventory: (params?: { limit?: number }): Promise<Record<string, unknown> | null> =>
      ipcRenderer.invoke('storage:get-inventory', params),
    setQuota: (params: { quotaGb: number }): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('storage:set-quota', params),
    purgeSymbol: (params: { instrumentId: string }): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('storage:purge-symbol', params),
    backupWorkspace: (): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('storage:backup-workspace'),
    compactAndArchive: (options?: { pruneOlderThanDays?: number }): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('storage:compact-and-archive', options),
    archiveCloudHotBuffer: (params: {
      workerUrl: string;
      targets: Array<{
        instrumentId: string;
        provider: string;
        symbol: string;
        productType: string;
        timeframe: string;
      }>;
    }): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('market:archive-cloud-hot-buffer', params),
    getLargeOrders: (filter?: {
      instrumentId?: string;
      limit?: number;
      startTimeMs?: number;
      endTimeMs?: number;
      side?: 'BUY' | 'SELL';
      minNotionalValue?: number;
    }): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('storage:large-orders', filter),
    archiveParquet: (options?: {
      pruneBeforeMs?: number;
    }): Promise<{ exportedFiles: string[]; prunedRows: number }> =>
      ipcRenderer.invoke('storage:archive-parquet', options),
    ingestCandles: (candles: Array<Record<string, unknown>>): Promise<{ ingested: number }> =>
      ipcRenderer.invoke('storage:ingest-candles', candles),
    ingestTimeSales: (params: {
      ticks: Array<Record<string, unknown>>;
      largeOrderThreshold?: number;
    }): Promise<{ ingested: number }> =>
      ipcRenderer.invoke('storage:ingest-timesales', params),
  }),
  forexSync: Object.freeze({
    getStatus: (): Promise<Record<string, unknown> | null> =>
      ipcRenderer.invoke('forex-sync:status'),
    pause: (): Promise<Record<string, unknown> | null> =>
      ipcRenderer.invoke('forex-sync:pause'),
    resume: (): Promise<Record<string, unknown> | null> =>
      ipcRenderer.invoke('forex-sync:resume'),
    prioritize: (symbol: string): Promise<Record<string, unknown> | null> =>
      ipcRenderer.invoke('forex-sync:prioritize', { symbol }),
  }),
});

contextBridge.exposeInMainWorld('insiderview', insiderviewBridge);
