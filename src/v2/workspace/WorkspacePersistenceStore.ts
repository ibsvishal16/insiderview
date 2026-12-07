/**
 * Debounced Frontend Workspace, Drawings & Price Alerts Store:
 * - Optimistic local state updates for open tabs, timezone, one-click safety config, watchlist, and chart drawings
 * - 500ms debounced auto-save to `/api/v2/workspace` and `/api/v2/drawings/{instrument_id}/{timeframe}`
 * - Deterministic `flush()` and `dispose()` lifecycle hooks for Electron window teardown
 */

import { FetchLike } from '../backtest/BacktestClient';
import {
  ChartDrawing,
  InstrumentMetadata,
  OneClickTradingConfig,
  PriceAlertCreateRequest,
  PriceAlertRecord,
  WorkspaceLayout,
  WorkspaceTab,
} from '../types/workspace';

export interface WorkspaceStoreOptions {
  baseUrl?: string;
  fetchFn?: FetchLike;
  debounceMs?: number;
  workspaceId?: string;
}

export function drawingScopeKey(instrumentId: string, timeframe: string): string {
  return `${instrumentId.trim().toUpperCase()}::${timeframe.trim()}`;
}

export function createDefaultWorkspaceLayout(workspaceId = 'default'): WorkspaceLayout {
  return {
    workspace_id: workspaceId,
    version: 1,
    tabs: [
      {
        tab_id: 'tab-1',
        instrument_id: 'EXNESS:CADJPY',
        timeframe: '1m',
        chart_type: 'candles',
        is_active: true,
      },
    ],
    active_timezone: 'UTC',
    one_click_trading: {
      enabled: false,
      require_confirmation: true,
      default_lot_size: 0.1,
    },
    watchlist: [],
    updated_at_ms: 0,
  };
}

export function parseWsAlert(raw: Record<string, unknown>): PriceAlertRecord {
  return {
    alert_id: String(raw.alert_id ?? ''),
    canonical_instrument_id: String(raw.canonical_instrument_id ?? raw.instrument_id ?? '').toUpperCase(),
    condition: raw.condition as PriceAlertRecord['condition'],
    target_price: Number(raw.target_price ?? 0),
    status: raw.status as PriceAlertRecord['status'],
    note: String(raw.note ?? ''),
    last_price: raw.last_price != null ? Number(raw.last_price) : null,
    triggered_price: raw.triggered_price != null ? Number(raw.triggered_price) : null,
    created_at_ms: Number(raw.created_at_ms ?? 0),
    triggered_at_ms: raw.triggered_at_ms != null ? Number(raw.triggered_at_ms) : null,
    updated_at_ms: Number(raw.updated_at_ms ?? Date.now()),
  };
}

export class WorkspacePersistenceStore {
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly debounceMs: number;

  public layout: WorkspaceLayout;
  public readonly drawingsByKey = new Map<string, ChartDrawing[]>();
  public readonly alerts = new Map<string, PriceAlertRecord>();
  public readonly stats = {
    workspaceSavesCount: 0,
    drawingSavesCount: 0,
    triggeredAlertsReceived: 0,
    saveErrorsCount: 0,
  };

  private workspaceSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private workspaceDirty = false;
  private readonly drawingSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly dirtyDrawingKeys = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly alertTriggeredListeners = new Set<(alert: PriceAlertRecord) => void>();
  private disposed = false;

  constructor(options?: WorkspaceStoreOptions) {
    this.baseUrl = (options?.baseUrl ?? '').replace(/\/+$/, '');
    this.fetchFn =
      options?.fetchFn ??
      ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
    this.debounceMs = Math.max(0, options?.debounceMs ?? 500);
    this.layout = createDefaultWorkspaceLayout(options?.workspaceId ?? 'default');
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public onAlertTriggered(listener: (alert: PriceAlertRecord) => void): () => void {
    this.alertTriggeredListeners.add(listener);
    return () => this.alertTriggeredListeners.delete(listener);
  }

  public getActiveTab(): WorkspaceTab | null {
    return this.layout.tabs.find((t) => t.is_active) ?? this.layout.tabs[0] ?? null;
  }

  public async loadWorkspace(): Promise<WorkspaceLayout> {
    const resp = await this.fetchFn(
      `${this.baseUrl}/api/v2/workspace?workspace_id=${encodeURIComponent(this.layout.workspace_id)}`,
      { method: 'GET' },
    );
    if (!resp.ok) {
      throw new Error(`Failed to load workspace (${resp.status})`);
    }
    const body = (await resp.json()) as { workspace: WorkspaceLayout };
    this.layout = body.workspace;
    this.notify();
    return this.layout;
  }

  public async loadDrawings(instrumentId: string, timeframe: string): Promise<ChartDrawing[]> {
    const cleanInst = instrumentId.trim().toUpperCase();
    const url = `${this.baseUrl}/api/v2/drawings/${encodeURIComponent(cleanInst)}/${encodeURIComponent(timeframe)}`;
    const resp = await this.fetchFn(url, { method: 'GET' });
    if (!resp.ok) {
      throw new Error(`Failed to load drawings (${resp.status})`);
    }
    const body = (await resp.json()) as { drawings: ChartDrawing[] };
    const key = drawingScopeKey(cleanInst, timeframe);
    this.drawingsByKey.set(key, body.drawings ?? []);
    this.notify();
    return this.drawingsByKey.get(key)!;
  }

  public async loadAlerts(instrumentId?: string): Promise<PriceAlertRecord[]> {
    const qs = instrumentId ? `?instrument_id=${encodeURIComponent(instrumentId.trim().toUpperCase())}` : '';
    const resp = await this.fetchFn(`${this.baseUrl}/api/v2/alerts${qs}`, { method: 'GET' });
    if (!resp.ok) {
      throw new Error(`Failed to load alerts (${resp.status})`);
    }
    const body = (await resp.json()) as { alerts: PriceAlertRecord[] };
    for (const a of body.alerts ?? []) {
      this.alerts.set(a.alert_id, a);
    }
    this.notify();
    return body.alerts ?? [];
  }

  public async fetchInstrumentMetadata(instrumentId: string): Promise<InstrumentMetadata> {
    const cleanInst = instrumentId.trim().toUpperCase();
    const resp = await this.fetchFn(
      `${this.baseUrl}/api/v2/instruments/${encodeURIComponent(cleanInst)}/metadata`,
      { method: 'GET' },
    );
    if (!resp.ok) {
      throw new Error(`Failed to load metadata for ${cleanInst} (${resp.status})`);
    }
    const body = (await resp.json()) as { metadata: InstrumentMetadata };
    return body.metadata;
  }

  public async createAlert(req: PriceAlertCreateRequest): Promise<PriceAlertRecord> {
    const resp = await this.fetchFn(`${this.baseUrl}/api/v2/alerts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    if (!resp.ok) {
      throw new Error(`Failed to create alert (${resp.status})`);
    }
    const body = (await resp.json()) as { alert: PriceAlertRecord };
    this.alerts.set(body.alert.alert_id, body.alert);
    this.notify();
    return body.alert;
  }

  public async cancelAlert(alertId: string): Promise<PriceAlertRecord> {
    const resp = await this.fetchFn(`${this.baseUrl}/api/v2/alerts/${encodeURIComponent(alertId)}`, {
      method: 'DELETE',
    });
    if (!resp.ok) {
      throw new Error(`Failed to cancel alert (${resp.status})`);
    }
    const body = (await resp.json()) as { alert: PriceAlertRecord };
    this.alerts.set(body.alert.alert_id, body.alert);
    this.notify();
    return body.alert;
  }

  // --- Optimistic updates with 500ms debounced auto-save ---

  public updateWorkspace(updater: (prev: WorkspaceLayout) => WorkspaceLayout): WorkspaceLayout {
    const next = updater(this.layout);
    this.layout = {
      ...next,
      version: Math.max(1, next.version),
      updated_at_ms: Date.now(),
    };
    this.notify();
    this.scheduleWorkspaceSave();
    return this.layout;
  }

  public setActiveTimezone(activeTimezone: string): WorkspaceLayout {
    return this.updateWorkspace((prev) => ({
      ...prev,
      active_timezone: activeTimezone,
    }));
  }

  public setOneClickConfig(config: Partial<OneClickTradingConfig>): WorkspaceLayout {
    return this.updateWorkspace((prev) => ({
      ...prev,
      one_click_trading: {
        ...prev.one_click_trading,
        ...config,
      },
    }));
  }

  public activateOrAddTab(tab: WorkspaceTab): WorkspaceLayout {
    const cleanInst = tab.instrument_id.trim().toUpperCase();
    return this.updateWorkspace((prev) => {
      const exists = prev.tabs.some((t) => t.tab_id === tab.tab_id);
      const nextTabs = exists
        ? prev.tabs.map((t) =>
            t.tab_id === tab.tab_id
              ? { ...tab, instrument_id: cleanInst, is_active: true }
              : { ...t, is_active: false },
          )
        : [
            ...prev.tabs.map((t) => ({ ...t, is_active: false })),
            { ...tab, instrument_id: cleanInst, is_active: true },
          ];
      return { ...prev, tabs: nextTabs };
    });
  }

  public setDrawings(
    instrumentId: string,
    timeframe: string,
    drawings: ChartDrawing[],
  ): ChartDrawing[] {
    const cleanInst = instrumentId.trim().toUpperCase();
    const key = drawingScopeKey(cleanInst, timeframe);
    const stamped = drawings.map((d) => ({
      ...d,
      instrument_id: cleanInst,
      timeframe,
      updated_at_ms: d.updated_at_ms > 0 ? d.updated_at_ms : Date.now(),
    }));
    this.drawingsByKey.set(key, stamped);
    this.notify();
    this.scheduleDrawingSave(key);
    return stamped;
  }

  public async flush(): Promise<void> {
    if (this.workspaceSaveTimer !== null) {
      clearTimeout(this.workspaceSaveTimer);
      this.workspaceSaveTimer = null;
    }
    if (this.workspaceDirty) {
      await this.persistWorkspaceNow();
    }

    const keys = Array.from(this.dirtyDrawingKeys);
    for (const key of keys) {
      const t = this.drawingSaveTimers.get(key);
      if (t !== undefined) {
        clearTimeout(t);
        this.drawingSaveTimers.delete(key);
      }
      await this.persistDrawingsNow(key);
    }
  }

  public async dispose(options?: { flush?: boolean }): Promise<void> {
    this.disposed = true;

    if (options?.flush) {
      await this.flush();
    } else {
      if (this.workspaceSaveTimer !== null) {
        clearTimeout(this.workspaceSaveTimer);
        this.workspaceSaveTimer = null;
      }
      this.workspaceDirty = false;
      for (const timer of this.drawingSaveTimers.values()) {
        clearTimeout(timer);
      }
      this.drawingSaveTimers.clear();
      this.dirtyDrawingKeys.clear();
    }
  }

  private scheduleWorkspaceSave(): void {
    if (this.disposed) return;
    this.workspaceDirty = true;
    if (this.workspaceSaveTimer !== null) {
      clearTimeout(this.workspaceSaveTimer);
    }
    this.workspaceSaveTimer = setTimeout(() => {
      this.workspaceSaveTimer = null;
      void this.persistWorkspaceNow();
    }, this.debounceMs);
  }

  private scheduleDrawingSave(key: string): void {
    if (this.disposed) return;
    this.dirtyDrawingKeys.add(key);
    const existing = this.drawingSaveTimers.get(key);
    if (existing !== undefined) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      this.drawingSaveTimers.delete(key);
      void this.persistDrawingsNow(key);
    }, this.debounceMs);
    this.drawingSaveTimers.set(key, timer);
  }

  private async persistWorkspaceNow(): Promise<void> {
    this.workspaceDirty = false;
    try {
      const resp = await this.fetchFn(`${this.baseUrl}/api/v2/workspace`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.layout),
      });
      if (!resp.ok) {
        this.stats.saveErrorsCount += 1;
        return;
      }
      const body = (await resp.json()) as { workspace?: WorkspaceLayout };
      if (body.workspace && !this.workspaceDirty) {
        this.layout = body.workspace;
      }
      this.stats.workspaceSavesCount += 1;
    } catch {
      this.stats.saveErrorsCount += 1;
    }
  }

  private async persistDrawingsNow(key: string): Promise<void> {
    this.dirtyDrawingKeys.delete(key);
    const [instrumentId, timeframe] = key.split('::', 2);
    const drawings = this.drawingsByKey.get(key) ?? [];
    try {
      const url = `${this.baseUrl}/api/v2/drawings/${encodeURIComponent(instrumentId)}/${encodeURIComponent(timeframe)}`;
      const resp = await this.fetchFn(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: this.layout.version,
          drawings,
        }),
      });
      if (!resp.ok) {
        this.stats.saveErrorsCount += 1;
        return;
      }
      this.stats.drawingSavesCount += 1;
    } catch {
      this.stats.saveErrorsCount += 1;
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
