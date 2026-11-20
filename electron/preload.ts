import { contextBridge, ipcRenderer } from 'electron';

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
    disconnect: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('fyers:disconnect'),
  }),
  samco: Object.freeze({
    getConfig: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('samco:get-config'),
    saveConfig: (payload: Record<string, unknown>): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('samco:save-config', payload),
    testConnection: (payload?: Record<string, unknown>): Promise<Record<string, unknown>> =>
      ipcRenderer.invoke('samco:test-connection', payload),
    disconnect: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('samco:disconnect'),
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
    }) => ipcRenderer.invoke('candles:get', params),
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
  }),
  timesales: Object.freeze({
    get: (params: {
      instrumentId?: string;
      symbol: string;
      limit?: number;
      seedRecent?: boolean;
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
  stream: Object.freeze({
    subscribe: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      exclusiveView?: boolean;
      autoBackfill?: boolean;
    }): Promise<Record<string, unknown>> => ipcRenderer.invoke('stream:subscribe', params),
    unsubscribe: (params: {
      instrumentId: string;
      timeframe?: string;
    }): Promise<Record<string, unknown>> => ipcRenderer.invoke('stream:unsubscribe', params),
    getStatus: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('stream:status'),
    onEvent: (
      callback: (event: {
        type: string;
        seq: number;
        timestampMs: number;
        payload: Record<string, unknown>;
      }) => void,
    ): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: {
          type: string;
          seq: number;
          timestampMs: number;
          payload: Record<string, unknown>;
        },
      ) => {
        callback(payload);
      };
      ipcRenderer.on('stream:event', listener);
      return () => {
        ipcRenderer.removeListener('stream:event', listener);
      };
    },
    dispatchStreamEvent: (event: {
      type: string;
      seq?: number;
      timestampMs?: number;
      payload: Record<string, unknown>;
    }) => {
      ipcRenderer.emit('stream:event', {} as Electron.IpcRendererEvent, {
        type: event.type,
        seq: event.seq ?? 0,
        timestampMs: event.timestampMs ?? Date.now(),
        payload: event.payload,
      });
    },
  }),
  settings: Object.freeze({
    get: (key: string) => ipcRenderer.invoke('settings:get', key),
    set: (key: string, value: Record<string, unknown>) =>
      ipcRenderer.invoke('settings:set', { key, value }),
  }),
  auth: Object.freeze({
    getSession: () => ipcRenderer.invoke('auth:get-session'),
    login: (params: { email: string; password: string; rememberMe?: boolean }) =>
      ipcRenderer.invoke('auth:login', params),
    register: (params: {
      fullName: string;
      email: string;
      password: string;
      confirmPassword: string;
      acceptTerms: boolean;
      rememberMe?: boolean;
    }) => ipcRenderer.invoke('auth:register', params),
    logout: () => ipcRenderer.invoke('auth:logout'),
    importLegacyWorkspace: (importValues: boolean) =>
      ipcRenderer.invoke('auth:import-legacy-workspace', { importValues }),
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
  }),
});

contextBridge.exposeInMainWorld('insiderview', insiderviewBridge);
