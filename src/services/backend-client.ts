import { DEFAULT_CHART_SETTINGS, sanitizeChartSettings } from '../chart-engine/chart-settings';
import type { ChartDrawingObject } from '../chart-engine/drawing-tools';
import {
  DEFAULT_WORKSPACE_LAYOUT,
  sanitizeChartTemplates,
  sanitizeDrawingTemplates,
  sanitizeDrawingToolDefaults,
  sanitizeUserDrawings,
  sanitizeWorkspaceLayout,
  useAppStore,
} from '../store/useAppStore';
import type {
  AuthSessionResponse,
  BackendStatus,
  CandleCoverageMetadata,
  CanonicalCandle,
  ChartSettings,
  ChartSettingsTemplate,
  DataGap,
  FyersConfigPayload,
  FyersConfigView,
  FyersConnectionTestResult,
  ExnessConfigPayload,
  ExnessConfigView,
  ExnessConnectionTestResult,
  SamcoConfigPayload,
  SamcoConfigView,
  SamcoConnectionTestResult,
  FootprintAvailability,
  FootprintLatestResponse,
  FootprintQueryResponse,
  Instrument,
  OptionChainSnapshot,
  OrderBookSnapshotView,
  Timeframe,
  TimeSalesResponse,
  UserWorkspacePreferences,
  WorkspaceLayoutSettings,
} from '../types/market';

/**
 * Frontend REST & IPC Client Service with Bounded In-Memory Tier-1 Cache.
 *
 * Security Boundary:
 * All requests traverse the narrowly scoped `window.insiderview` contextBridge API
 * so the permanent backend session token never enters the Chromium renderer process.
 */
export class BackendCommunicationClient {
  private readonly seriesCache = new Map<
    string,
    {
      candles: CanonicalCandle[];
      gaps: DataGap[];
      hasMoreBefore?: boolean;
      coverage?: CandleCoverageMetadata;
      cachedAtMs: number;
    }
  >();
  private readonly maxCachedSeries = 32;
  private readonly inFlightWorkspaceSaves = new Map<string, Promise<boolean>>();
  private readonly pendingWorkspaceSaves = new Map<
    string,
    {
      category: string;
      buildPayload: () => Record<string, unknown> | null;
      resolvers: Array<(ok: boolean) => void>;
    }
  >();
  private pendingDebounceCanceller: (() => void) | null = null;
  private logicalRangeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingLogicalRange: {
    seriesKey: string;
    range: { from: number; to: number };
  } | null = null;

  public setPendingDebounceCanceller(canceller: (() => void) | null): void {
    this.pendingDebounceCanceller = canceller;
  }

  public scheduleSaveChartLogicalRange(
    seriesKey: string,
    range: { from: number; to: number },
  ): void {
    if (!Number.isFinite(range.from) || !Number.isFinite(range.to)) {
      return;
    }
    const cleanRange = {
      from: Number(range.from.toFixed(2)),
      to: Number(range.to.toFixed(2)),
    };
    this.pendingLogicalRange = {
      seriesKey,
      range: cleanRange,
    };
    useAppStore.getState().setChartVisibleLogicalRange(cleanRange, seriesKey);

    if (this.logicalRangeDebounceTimer) {
      clearTimeout(this.logicalRangeDebounceTimer);
    }
    this.logicalRangeDebounceTimer = setTimeout(() => {
      this.logicalRangeDebounceTimer = null;
      void this.flushPendingLogicalRange();
    }, 1000);
  }

  public async flushPendingLogicalRange(): Promise<boolean> {
    if (this.logicalRangeDebounceTimer) {
      clearTimeout(this.logicalRangeDebounceTimer);
      this.logicalRangeDebounceTimer = null;
    }
    if (!this.pendingLogicalRange) {
      return true;
    }
    this.pendingLogicalRange = null;
    return this.saveUserWorkspaceProfile();
  }

  public cancelPendingLogicalRange(): void {
    if (this.logicalRangeDebounceTimer) {
      clearTimeout(this.logicalRangeDebounceTimer);
      this.logicalRangeDebounceTimer = null;
    }
    this.pendingLogicalRange = null;
  }

  private async executeWorkspaceSaveCall(
    key: string,
    category: string,
    buildPayload: () => Record<string, unknown> | null,
  ): Promise<boolean> {
    const state = useAppStore.getState();
    if (
      !state.currentUser ||
      state.authState !== 'AUTHENTICATED' ||
      !window.insiderview?.workspace?.saveKey
    ) {
      return false;
    }
    const payload = buildPayload();
    if (!payload) {
      return false;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const latest = useAppStore.getState();
      if (!latest.currentUser || latest.authState !== 'AUTHENTICATED') {
        return false;
      }
      try {
        const resp = await window.insiderview.workspace.saveKey({
          key,
          value: payload,
          category,
        });
        return Boolean(resp?.ok !== false);
      } catch {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 90));
        }
      }
    }
    return false;
  }

  private async saveWorkspaceKeySerialized(
    key: string,
    category: string,
    buildPayload: () => Record<string, unknown> | null,
  ): Promise<boolean> {
    const inFlight = this.inFlightWorkspaceSaves.get(key);
    if (inFlight) {
      return new Promise<boolean>((resolve) => {
        const existing = this.pendingWorkspaceSaves.get(key);
        if (existing) {
          existing.category = category;
          existing.buildPayload = buildPayload;
          existing.resolvers.push(resolve);
        } else {
          this.pendingWorkspaceSaves.set(key, {
            category,
            buildPayload,
            resolvers: [resolve],
          });
        }
      });
    }

    const runFlight = async (): Promise<boolean> => {
      let result = false;
      try {
        result = await this.executeWorkspaceSaveCall(key, category, buildPayload);
      } finally {
        const pending = this.pendingWorkspaceSaves.get(key);
        if (pending) {
          this.pendingWorkspaceSaves.delete(key);
          const followUp = this.executeWorkspaceSaveCall(
            key,
            pending.category,
            pending.buildPayload,
          )
            .then((nextOk) => {
              pending.resolvers.forEach((r) => r(nextOk));
              return nextOk;
            })
            .catch(() => {
              pending.resolvers.forEach((r) => r(false));
              return false;
            })
            .finally(() => {
              this.inFlightWorkspaceSaves.delete(key);
            });
          this.inFlightWorkspaceSaves.set(key, followUp);
        } else {
          this.inFlightWorkspaceSaves.delete(key);
        }
      }
      return result;
    };

    const task = runFlight();
    this.inFlightWorkspaceSaves.set(key, task);
    return task;
  }

  private getCacheKey(instrumentIdOrSymbol: string, timeframe: string): string {
    return `${instrumentIdOrSymbol.toUpperCase()}:${timeframe}`;
  }

  public invalidateCache(instrumentIdOrSymbol?: string): void {
    if (!instrumentIdOrSymbol) {
      this.seriesCache.clear();
      return;
    }
    const target = instrumentIdOrSymbol.toUpperCase();
    for (const key of this.seriesCache.keys()) {
      if (key.startsWith(`${target}:`) || key.includes(`:${target}:`)) {
        this.seriesCache.delete(key);
      }
    }
  }

  public async getHealthStatus(): Promise<BackendStatus> {
    if (!window.insiderview) {
      throw new Error('Electron contextBridge is not available');
    }
    return window.insiderview.system.getStatus();
  }

  public async getDiagnostics(): Promise<Record<string, unknown>> {
    if (!window.insiderview) {
      throw new Error('Electron contextBridge is not available');
    }
    return window.insiderview.system.getDiagnostics();
  }

  public async fetchInstruments(filter?: {
    category?: string;
    provider?: string;
    productType?: string;
    search?: string;
  }): Promise<{ count: number; instruments: Instrument[] }> {
    if (!window.insiderview) {
      throw new Error('Electron contextBridge is not available');
    }
    return window.insiderview.instruments.list(filter);
  }

  public async refreshInstruments(): Promise<Record<string, unknown>> {
    if (!window.insiderview?.instruments?.refresh) {
      throw new Error('Electron contextBridge refresh is not available');
    }
    return window.insiderview.instruments.refresh();
  }

  public async getProviderStatus(): Promise<Record<string, unknown>> {
    if (!window.insiderview?.instruments?.providerStatus) {
      throw new Error('Electron contextBridge providerStatus is not available');
    }
    return window.insiderview.instruments.providerStatus();
  }

  public async fetchCandles(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
    autoBackfill?: boolean;
    forceRefresh?: boolean;
    bypassCache?: boolean;
  }): Promise<{
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    count: number;
    candles: CanonicalCandle[];
    gaps: DataGap[];
    hasMoreBefore?: boolean;
    coverage?: CandleCoverageMetadata;
    error?: string;
  }> {
    const isRangeQuery =
      params.startTimeMs !== undefined || params.endTimeMs !== undefined;
    const identityKey = (params.instrumentId || params.symbol).trim().toUpperCase();
    const key = this.getCacheKey(identityKey, params.timeframe);
    if (!isRangeQuery && !params.bypassCache && this.seriesCache.has(key)) {
      const entry = this.seriesCache.get(key)!;
      // True LRU: refresh key position to most-recently-used on cache hit
      this.seriesCache.delete(key);
      this.seriesCache.set(key, entry);
      return {
        instrumentId: identityKey,
        symbol: params.symbol.toUpperCase(),
        timeframe: params.timeframe,
        count: entry.candles.length,
        candles: entry.candles,
        gaps: entry.gaps,
        hasMoreBefore: entry.hasMoreBefore,
        coverage: entry.coverage,
      };
    }

    if (!window.insiderview?.candles) {
      return {
        instrumentId: identityKey,
        symbol: params.symbol.toUpperCase(),
        timeframe: params.timeframe,
        count: 0,
        candles: [],
        gaps: [],
        hasMoreBefore: false,
      };
    }

    const reqPayload: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      limit: number;
      startTimeMs?: number;
      endTimeMs?: number;
      autoBackfill?: boolean;
      forceRefresh?: boolean;
    } = {
      symbol: params.symbol,
      timeframe: params.timeframe,
      limit: params.limit ?? 350,
    };
    if (params.instrumentId) {
      reqPayload.instrumentId = params.instrumentId;
    }
    if (params.startTimeMs !== undefined) {
      reqPayload.startTimeMs = params.startTimeMs;
    }
    if (params.endTimeMs !== undefined) {
      reqPayload.endTimeMs = params.endTimeMs;
    }
    if (params.autoBackfill !== undefined) {
      reqPayload.autoBackfill = params.autoBackfill;
    }
    if (params.forceRefresh !== undefined) {
      reqPayload.forceRefresh = params.forceRefresh;
    }

    const resp = await window.insiderview.candles.get(reqPayload);

    if (!isRangeQuery) {
      if (this.seriesCache.size >= this.maxCachedSeries) {
        const oldestKey = this.seriesCache.keys().next().value;
        if (oldestKey) {
          this.seriesCache.delete(oldestKey);
        }
      }

      this.seriesCache.set(key, {
        candles: resp.candles,
        gaps: resp.gaps,
        hasMoreBefore: resp.hasMoreBefore,
        coverage: resp.coverage,
        cachedAtMs: Date.now(),
      });
    }

    return resp;
  }

  public async loadChartSettings(): Promise<ChartSettings> {
    if (!window.insiderview?.settings) {
      return { ...DEFAULT_CHART_SETTINGS };
    }
    try {
      const resp = await window.insiderview.settings.get('chart_settings');
      if (resp && resp.value && typeof resp.value === 'object') {
        return sanitizeChartSettings(
          resp.value as Partial<Record<keyof ChartSettings, unknown>>,
          DEFAULT_CHART_SETTINGS,
        );
      }
    } catch {
      // Fallback to default settings if backend is unreachable
    }
    return { ...DEFAULT_CHART_SETTINGS };
  }

  public async saveChartSettings(settings?: ChartSettings): Promise<boolean> {
    const sanitized = sanitizeChartSettings(
      settings ?? useAppStore.getState().chartSettings,
      DEFAULT_CHART_SETTINGS,
    );
    const state = useAppStore.getState();
    if (
      state.authState === 'AUTHENTICATED' &&
      state.currentUser &&
      window.insiderview?.workspace?.saveKey
    ) {
      return this.saveWorkspaceKeySerialized('chart_settings', 'chart', () => {
        const latest = useAppStore.getState();
        return sanitizeChartSettings(
          latest.chartSettings,
          DEFAULT_CHART_SETTINGS,
        ) as unknown as Record<string, unknown>;
      });
    }
    if (!window.insiderview?.settings) {
      return false;
    }
    try {
      const resp = await window.insiderview.settings.set(
        'chart_settings',
        sanitized as unknown as Record<string, unknown>,
      );
      return Boolean(resp?.key === 'chart_settings');
    } catch {
      return false;
    }
  }

  public async loadWorkspaceLayout(): Promise<WorkspaceLayoutSettings> {
    if (window.insiderview?.settings) {
      try {
        const resp = await window.insiderview.settings.get('workspace_layout');
        if (
          resp &&
          resp.key === 'workspace_layout' &&
          resp.value &&
          typeof resp.value === 'object'
        ) {
          return sanitizeWorkspaceLayout(
            resp.value as Partial<Record<keyof WorkspaceLayoutSettings, unknown>>,
            DEFAULT_WORKSPACE_LAYOUT,
          );
        }
      } catch {
        // Fallback cleanly to default workspace layout
      }
    }
    return { ...DEFAULT_WORKSPACE_LAYOUT };
  }

  public async saveWorkspaceLayout(layout?: WorkspaceLayoutSettings): Promise<boolean> {
    const sanitized = sanitizeWorkspaceLayout(
      layout ?? useAppStore.getState().workspaceLayout,
      DEFAULT_WORKSPACE_LAYOUT,
    );
    const state = useAppStore.getState();
    if (
      state.authState === 'AUTHENTICATED' &&
      state.currentUser &&
      window.insiderview?.workspace?.saveKey
    ) {
      return this.saveWorkspaceKeySerialized('workspace_layout', 'workspace', () => {
        const latest = useAppStore.getState();
        return sanitizeWorkspaceLayout(
          latest.workspaceLayout,
          DEFAULT_WORKSPACE_LAYOUT,
        ) as unknown as Record<string, unknown>;
      });
    }
    if (!window.insiderview?.settings) {
      return false;
    }
    try {
      const resp = await window.insiderview.settings.set(
        'workspace_layout',
        sanitized as unknown as Record<string, unknown>,
      );
      return Boolean(resp?.key === 'workspace_layout');
    } catch {
      return false;
    }
  }

  public async getAuthSession(): Promise<AuthSessionResponse> {
    if (!window.insiderview?.auth) {
      return { authenticated: false, cloudSyncActive: false, authProvider: 'LOCAL_SQLITE' };
    }
    return window.insiderview.auth.getSession();
  }

  public async loginUser(params: {
    email: string;
    password: string;
    rememberMe?: boolean;
  }): Promise<AuthSessionResponse> {
    if (!window.insiderview?.auth) {
      return { authenticated: false, error: 'Authentication bridge unavailable.' };
    }
    this.invalidateCache();
    return window.insiderview.auth.login(params);
  }

  public async registerUser(params: {
    fullName: string;
    email: string;
    password: string;
    confirmPassword: string;
    acceptTerms: boolean;
    rememberMe?: boolean;
  }): Promise<AuthSessionResponse> {
    if (!window.insiderview?.auth) {
      return { authenticated: false, error: 'Authentication bridge unavailable.' };
    }
    this.invalidateCache();
    return window.insiderview.auth.register(params);
  }

  public async logoutUser(): Promise<void> {
    this.invalidateCache();
    if (window.insiderview?.auth) {
      await window.insiderview.auth.logout();
    }
  }

  public async importLegacyWorkspace(importValues: boolean): Promise<{
    imported: boolean;
    importedKeys: string[];
    workspace: Record<string, { value: Record<string, unknown> }>;
  }> {
    if (!window.insiderview?.auth) {
      return { imported: false, importedKeys: [], workspace: {} };
    }
    return window.insiderview.auth.importLegacyWorkspace(importValues);
  }

  public buildCurrentWorkspaceProfile(): UserWorkspacePreferences {
    const s = useAppStore.getState();
    return {
      theme: s.appTheme,
      watchlists: s.watchlists,
      activeWatchlistId: s.activeWatchlistId,
      watchlistViewPrefs: s.watchlistViewPrefs,
      selectedExchange: s.selectedExchange,
      categoryFilter: s.categoryFilter,
      selectedInstrumentId: s.selectedInstrumentId,
      selectedSymbol: s.selectedSymbol,
      rightDockTab: s.rightDockTab,
      activeChartType: s.activeChartType,
      favoriteChartTypes: s.favoriteChartTypes,
      activeTimeframe: s.activeTimeframe,
      favoriteTimeframes: s.favoriteTimeframes,
      customTimeframes: s.customTimeframes,
      favoriteDrawingTools: s.favoriteDrawingTools,
      activeDrawingTool: s.activeDrawingTool,
      magnetEnabled: s.magnetEnabled,
      drawingsLocked: s.drawingsLocked,
      drawingsHidden: s.drawingsHidden,
      indicators: s.indicators,
      footprintSettings: s.footprintSettings,
      chartVisibleLogicalRange: s.chartVisibleLogicalRange,
      savedLogicalRanges: s.savedLogicalRanges,
    };
  }

  public async saveUserWorkspaceProfile(): Promise<boolean> {
    return this.saveWorkspaceKeySerialized('workspace_profile', 'workspace', () =>
      this.buildCurrentWorkspaceProfile() as unknown as Record<string, unknown>,
    );
  }

  public async saveUserDrawings(drawings?: ChartDrawingObject[]): Promise<boolean> {
    return this.saveWorkspaceKeySerialized('chart_drawings', 'chart', () => {
      const latest = useAppStore.getState();
      const list = sanitizeUserDrawings(drawings ?? latest.drawings);
      const toolDefaults = sanitizeDrawingToolDefaults(latest.drawingToolDefaults);
      const templates = sanitizeDrawingTemplates(latest.drawingTemplates);
      return { drawings: list, toolDefaults, templates } as unknown as Record<string, unknown>;
    });
  }

  public async saveChartTemplates(templates?: ChartSettingsTemplate[]): Promise<boolean> {
    return this.saveWorkspaceKeySerialized('chart_templates', 'chart', () => {
      const list = sanitizeChartTemplates(templates ?? useAppStore.getState().chartTemplates);
      return { templates: list } as unknown as Record<string, unknown>;
    });
  }

  public async flushAllWorkspaceState(): Promise<boolean> {
    this.pendingDebounceCanceller?.();
    await this.flushPendingLogicalRange();
    const state = useAppStore.getState();
    if (
      !state.currentUser ||
      state.authState !== 'AUTHENTICATED' ||
      !window.insiderview?.workspace?.saveKey
    ) {
      return false;
    }
    const results = await Promise.all([
      this.saveUserWorkspaceProfile(),
      this.saveWorkspaceLayout(state.workspaceLayout),
      this.saveChartSettings(state.chartSettings),
      this.saveUserDrawings(state.drawings),
      this.saveChartTemplates(state.chartTemplates),
    ]);
    return results.every(Boolean);
  }

  public getCacheSize(): number {
    return this.seriesCache.size;
  }

  public getCachedKeys(): string[] {
    return Array.from(this.seriesCache.keys());
  }

  public upsertCachedCandle(
    instrumentIdOrSymbol: string,
    timeframe: string,
    candle: CanonicalCandle,
  ): void {
    const key = this.getCacheKey(instrumentIdOrSymbol, timeframe);
    const entry = this.seriesCache.get(key);
    if (!entry) {
      return;
    }
    const openMs = candle.openTimeMs;
    const updated = [...entry.candles];
    let matched = false;
    for (let i = updated.length - 1; i >= 0; i--) {
      if (updated[i].openTimeMs === openMs) {
        updated[i] = candle;
        matched = true;
        break;
      }
      if (updated[i].openTimeMs < openMs && i === updated.length - 1) {
        updated.push(candle);
        matched = true;
        break;
      }
    }
    if (!matched) {
      updated.push(candle);
      updated.sort((a, b) => a.openTimeMs - b.openTimeMs);
    }
    if (updated.length > 2000) {
      updated.splice(0, updated.length - 2000);
    }
    this.seriesCache.delete(key);
    this.seriesCache.set(key, {
      ...entry,
      candles: updated,
      cachedAtMs: Date.now(),
    });
  }

  public async subscribeStream(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    exclusiveView?: boolean;
    autoBackfill?: boolean;
  }): Promise<Record<string, unknown>> {
    if (!window.insiderview?.stream) {
      return { status: 'UNAVAILABLE', streamState: 'DISCONNECTED' };
    }
    return window.insiderview.stream.subscribe(params);
  }

  public async unsubscribeStream(params: {
    instrumentId: string;
    timeframe?: Timeframe;
  }): Promise<Record<string, unknown>> {
    if (!window.insiderview?.stream) {
      return { status: 'UNAVAILABLE' };
    }
    return window.insiderview.stream.unsubscribe(params);
  }

  public async fetchFootprintClusters(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<FootprintQueryResponse> {
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.footprint) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        timeframe: params.timeframe,
        tickSize: 0.01,
        count: 0,
        candles: [],
        hasData: false,
        historicalFootprintAvailable: false,
        aggressorMethod: 'UNAVAILABLE',
        provenance: 'BRIDGE_UNAVAILABLE',
        limitation: 'Electron footprint bridge is unavailable.',
        availability: {
          instrumentId: fallbackId,
          timeframe: params.timeframe,
          hasCapturedFootprint: false,
          capturedCandleCount: 0,
          capturedClusterCount: 0,
          earliestCandleMs: null,
          latestCandleMs: null,
          retentionDays: 10,
          retentionCutoffMs: 0,
          historicalFootprintAvailable: false,
          historicalLimitation: 'Footprint requires live executed CoinDCX trades.',
          requestedRangeHasMissingHistory: true,
          recordedGaps: [],
        },
      };
    }
    return window.insiderview.footprint.get(params);
  }

  public async fetchInnerFootprintClusters(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<FootprintQueryResponse> {
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.footprint?.getInner) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        timeframe: params.timeframe,
        tickSize: 0.01,
        count: 0,
        candles: [],
        hasData: false,
        historicalFootprintAvailable: false,
        aggressorMethod: 'ESTIMATED_OHLCV_1M',
        provenance: 'BRIDGE_UNAVAILABLE',
        limitation: 'Electron inner-footprint bridge is unavailable.',
        availability: {
          instrumentId: fallbackId,
          timeframe: params.timeframe,
          hasCapturedFootprint: false,
          capturedCandleCount: 0,
          capturedClusterCount: 0,
          earliestCandleMs: null,
          latestCandleMs: null,
          retentionDays: 10,
          retentionCutoffMs: 0,
          historicalFootprintAvailable: false,
          historicalLimitation: 'Estimated from 1-minute OHLCV candles.',
          requestedRangeHasMissingHistory: true,
          recordedGaps: [],
        },
      };
    }
    return window.insiderview.footprint.getInner(params);
  }

  public async fetchVolumeProfile(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    limit?: number;
    rows?: number;
    valueAreaPercent?: number;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<Record<string, unknown>> {
    if (!window.insiderview?.volumeProfile?.get) {
      return {
        instrumentId: (params.instrumentId || params.symbol).trim().toUpperCase(),
        symbol: params.symbol.toUpperCase(),
        hasData: false,
        rows: [],
      };
    }
    return window.insiderview.volumeProfile.get(params);
  }

  public async fetchLatestFootprint(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
  }): Promise<FootprintLatestResponse> {
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.footprint) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        timeframe: params.timeframe,
        available: false,
        candle: null,
        provenance: 'BRIDGE_UNAVAILABLE',
        historicalFootprintAvailable: false,
        limitation: 'Electron footprint bridge is unavailable.',
      };
    }
    return window.insiderview.footprint.latest(params);
  }

  public async fetchFootprintAvailability(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: Timeframe;
    startTimeMs?: number;
    endTimeMs?: number;
  }): Promise<FootprintAvailability> {
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.footprint) {
      return {
        instrumentId: fallbackId,
        timeframe: params.timeframe,
        hasCapturedFootprint: false,
        capturedCandleCount: 0,
        capturedClusterCount: 0,
        earliestCandleMs: null,
        latestCandleMs: null,
        retentionDays: 10,
        retentionCutoffMs: 0,
        historicalFootprintAvailable: false,
        historicalLimitation: 'Electron footprint bridge is unavailable.',
        requestedRangeHasMissingHistory: true,
        recordedGaps: [],
      };
    }
    return window.insiderview.footprint.availability(params);
  }

  public async fetchDeltaProfile(params: {
    instrumentId?: string;
    symbol: string;
    timeframe: string;
    startTimeMs?: number;
    endTimeMs?: number;
    ticksPerRow?: number;
    limit?: number;
  }): Promise<Record<string, unknown>> {
    if (!window.insiderview?.deltaProfile) {
      return {
        instrumentId: params.instrumentId,
        symbol: params.symbol,
        timeframe: params.timeframe,
        hasData: false,
        dataCoverageStatus: 'UNAVAILABLE',
        limitation: 'Electron delta-profile bridge is unavailable.',
        rows: [],
      };
    }
    return window.insiderview.deltaProfile.get(params);
  }

  public async fetchOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
    aggregationStep?: number;
    forceRefresh?: boolean;
  }): Promise<OrderBookSnapshotView> {
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.orderbook) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        tickSize: 0.01,
        status: 'UNAVAILABLE',
        statusReason: 'Order-book IPC bridge is unavailable.',
        sequence: null,
        exchangeTimestampMs: null,
        updatedAtMs: null,
        requestedDepth: params.depth ?? 50,
        supportedMaxDepth: 0,
        aggregationStep: params.aggregationStep ?? 0,
        rawBidCount: 0,
        rawAskCount: 0,
        bestBid: null,
        bestAsk: null,
        spread: null,
        spreadPct: null,
        midpoint: null,
        totalBidQty: 0,
        totalAskQty: 0,
        bids: [],
        asks: [],
        metrics: { snapshotCount: 0, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
      };
    }
    return window.insiderview.orderbook.get(params);
  }

  public async resyncOrderBook(params: {
    instrumentId?: string;
    symbol: string;
    depth?: number;
    aggregationStep?: number;
  }): Promise<OrderBookSnapshotView> {
    if (!window.insiderview?.orderbook) {
      return this.fetchOrderBook(params);
    }
    return window.insiderview.orderbook.resync(params);
  }

  public async fetchTimeSales(params: {
    instrumentId?: string;
    symbol: string;
    limit?: number;
    seedRecent?: boolean;
  }): Promise<TimeSalesResponse> {
    const fallbackId = (params.instrumentId || params.symbol).trim().toUpperCase();
    if (!window.insiderview?.timesales) {
      return {
        instrumentId: fallbackId,
        symbol: params.symbol.toUpperCase(),
        provider: 'UNAVAILABLE',
        productType: 'SPOT',
        available: false,
        reason: 'Time & Sales IPC bridge is unavailable.',
        count: 0,
        trades: [],
      };
    }
    return window.insiderview.timesales.get(params);
  }

  public async fetchOptionChain(params: {
    underlying?: string;
    provider?: string;
    expiry?: string;
    spotPrice?: number;
    spot_price?: number;
  }): Promise<OptionChainSnapshot> {
    const underlying = (params.underlying || 'BTC').toUpperCase().replace('USDT', '').replace('USD', '');
    const provider = (params.provider || 'BINANCE').toUpperCase();
    const passedSpot = params.spotPrice ?? params.spot_price;

    if (window.insiderview?.options?.chain) {
      try {
        return await window.insiderview.options.chain({
          ...params,
          underlying,
          provider,
        });
      } catch (err) {
        console.warn('Option chain IPC failed, falling back to local matrix:', err);
      }
    }

    const port = useAppStore.getState().backendStatus?.port || 64359;
    try {
      const query = new URLSearchParams({ underlying, provider });
      if (params.expiry) query.set('expiry', params.expiry);
      if (typeof passedSpot === 'number' && Number.isFinite(passedSpot)) {
        query.set('spot_price', String(passedSpot));
      }
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/options/chain?${query.toString()}`);
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // IPC and HTTP both failed or unavailable
    }

    const spot = typeof passedSpot === 'number' && passedSpot > 0 ? passedSpot : 0;
    return {
      underlying,
      provider,
      spotPrice: spot,
      spotChange24hPct: 0,
      status: 'UNAVAILABLE',
      statusReason: 'Options chain unavailable for this underlying from the configured provider.',
      coverageStatus: 'UNAVAILABLE',
      availableExpiries: [],
      availableExpiriesMeta: [],
      selectedExpiry: '',
      dte: 0,
      strikes: [],
      totalCallOi: 0,
      totalPutOi: 0,
      pcrRatio: 0,
      maxPainStrike: null,
      updatedAtMs: Date.now(),
      source: 'NONE',
      dataProvenance: 'UNAVAILABLE',
      isStale: false,
    };
  }

  public async fetchSupportedOptionsUnderlyings(provider?: string): Promise<{
    provider?: string;
    supportedUnderlyings: string[];
    allSupported: Record<string, string[]>;
    timestampMs: number;
  }> {
    const prov = (provider || 'BINANCE').toUpperCase();
    const port = useAppStore.getState().backendStatus?.port || 64359;
    try {
      const query = new URLSearchParams({ provider: prov });
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/options/underlyings?${query.toString()}`);
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // IPC or HTTP fallback
    }

    const deribitUnderlyings = ['BTC', 'ETH', 'SOL', 'XRP', 'AVAX', 'TRX', 'HYPE'];
    const deltaUnderlyings = ['BTC', 'ETH', 'XAUT'];
    const allSupported: Record<string, string[]> = {
      DERIBIT: deribitUnderlyings,
      BINANCE: deribitUnderlyings,
      COINDCX: deltaUnderlyings,
      DELTA: deltaUnderlyings,
      DELTA_INDIA: deltaUnderlyings,
      EXNESS: [],
      EXNESS_API: [],
    };

    return {
      provider: prov,
      supportedUnderlyings: allSupported[prov] || (prov.includes('COINDCX') || prov.includes('DELTA') ? deltaUnderlyings : deribitUnderlyings),
      allSupported,
      timestampMs: Date.now(),
    };
  }

  public async getExnessConfig(): Promise<ExnessConfigView | null> {
    if (!window.insiderview?.exness?.getConfig) {
      return null;
    }
    return window.insiderview.exness.getConfig();
  }

  public async saveExnessConfig(payload: Partial<ExnessConfigPayload>): Promise<ExnessConfigView | null> {
    if (!window.insiderview?.exness?.saveConfig) {
      return null;
    }
    return window.insiderview.exness.saveConfig(payload);
  }

  public async testExnessConnection(
    payload?: Partial<ExnessConfigPayload>,
  ): Promise<ExnessConnectionTestResult> {
    if (!window.insiderview?.exness?.testConnection) {
      return {
        success: false,
        state: 'UNAVAILABLE',
        message: 'Exness contextBridge is not available',
        error: 'Bridge unavailable',
      };
    }
    return window.insiderview.exness.testConnection(payload);
  }

  public async disconnectExness(): Promise<ExnessConfigView | null> {
    if (!window.insiderview?.exness?.disconnect) {
      return null;
    }
    return window.insiderview.exness.disconnect();
  }

  public async getFyersConfig(): Promise<FyersConfigView | null> {
    if (!window.insiderview?.fyers?.getConfig) {
      return null;
    }
    return window.insiderview.fyers.getConfig();
  }

  public async saveFyersConfig(payload: Partial<FyersConfigPayload>): Promise<FyersConfigView | null> {
    if (!window.insiderview?.fyers?.saveConfig) {
      return null;
    }
    return window.insiderview.fyers.saveConfig(payload);
  }

  public async testFyersConnection(
    payload?: Partial<FyersConfigPayload>,
  ): Promise<FyersConnectionTestResult> {
    if (!window.insiderview?.fyers?.testConnection) {
      return {
        success: false,
        message: 'FYERS contextBridge is not available',
        error: 'Bridge unavailable',
      };
    }
    return window.insiderview.fyers.testConnection(payload);
  }

  public async disconnectFyers(): Promise<FyersConfigView | null> {
    if (!window.insiderview?.fyers?.disconnect) {
      return null;
    }
    return window.insiderview.fyers.disconnect();
  }

  public async getSamcoConfig(): Promise<SamcoConfigView | null> {
    if (!window.insiderview?.samco?.getConfig) {
      return null;
    }
    return (await window.insiderview.samco.getConfig()) as unknown as SamcoConfigView;
  }

  public async saveSamcoConfig(payload: Partial<SamcoConfigPayload>): Promise<SamcoConfigView | null> {
    if (!window.insiderview?.samco?.saveConfig) {
      return null;
    }
    return (await window.insiderview.samco.saveConfig(payload)) as unknown as SamcoConfigView;
  }

  public async testSamcoConnection(
    payload?: Partial<SamcoConfigPayload>,
  ): Promise<SamcoConnectionTestResult> {
    if (!window.insiderview?.samco?.testConnection) {
      return {
        success: false,
        ok: false,
        status: 'ERROR',
        message: 'SAMCO contextBridge is not available',
        error: 'Bridge unavailable',
      };
    }
    return (await window.insiderview.samco.testConnection(payload)) as unknown as SamcoConnectionTestResult;
  }

  public async disconnectSamco(): Promise<SamcoConfigView | null> {
    if (!window.insiderview?.samco?.disconnect) {
      return null;
    }
    return (await window.insiderview.samco.disconnect()) as unknown as SamcoConfigView;
  }
}

export const backendClient = new BackendCommunicationClient();
