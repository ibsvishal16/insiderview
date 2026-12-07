import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  isWindowRectVisibleOnDisplays,
  loadPersistedWindowState,
  savePersistedWindowState,
} from '../../electron/window-state';
import { SqliteAppStore } from '../../electron/storage/sqlite-app-store';
import { backendClient } from '../services/backend-client';
import {
  clearUiSessionSnapshot,
  loadInitialUiSessionSnapshot,
  persistUiSessionSnapshot,
  sanitizeUserWorkspacePreferences,
  useAppStore,
} from '../store/useAppStore';
import type { AuthSessionResponse, ChartTabItem } from '../types/market';

describe('Full Software Persistence (Window Bounds, Workspace Profile, Panels, Overlays & Tabs)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-winstate-'));
    const mem = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
        setItem: (k: string, v: string) => {
          mem.set(k, String(v));
        },
        removeItem: (k: string) => {
          mem.delete(k);
        },
        clear: () => {
          mem.clear();
        },
      },
    });
    clearUiSessionSnapshot();
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it('persists and restores Electron BrowserWindow bounds and drops off-screen coordinates if a monitor is unplugged', () => {
    const primaryDisplay = [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
    const dualDisplays = [
      { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
      { workArea: { x: 1920, y: 0, width: 1920, height: 1040 } },
    ];

    savePersistedWindowState(tmpDir, {
      x: 2050,
      y: 80,
      width: 1600,
      height: 920,
      isMaximized: true,
      isFullScreen: false,
    });

    // With dual displays attached: exact x/y, size, and maximized flag restore
    const restoredDual = loadPersistedWindowState(tmpDir, dualDisplays);
    expect(restoredDual).toEqual({
      x: 2050,
      y: 80,
      width: 1600,
      height: 920,
      isMaximized: true,
      isFullScreen: false,
    });

    // With 2nd display unplugged: width/height/maximized restore, but off-screen x/y is dropped safely
    const restoredSingle = loadPersistedWindowState(tmpDir, primaryDisplay);
    expect(restoredSingle.x).toBeUndefined();
    expect(restoredSingle.y).toBeUndefined();
    expect(restoredSingle.width).toBe(1600);
    expect(restoredSingle.height).toBe(920);
    expect(restoredSingle.isMaximized).toBe(true);

    expect(
      isWindowRectVisibleOnDisplays({ x: 3000, y: 0, width: 1200, height: 800 }, primaryDisplay),
    ).toBe(false);
  });

  it('round-trips full workspace state (tabs, multi-chart layout, panels, overlays, profiles, option chain) across restart hydration', () => {
    const customTabs: ChartTabItem[] = [
      {
        id: 'tab-btc',
        title: 'BTCUSDT · 15m',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '15m',
        chartType: 'footprint',
      },
      {
        id: 'tab-eth',
        title: 'ETHUSDT · 1h',
        instrumentId: 'BINANCE:SPOT:ETHUSDT',
        symbol: 'ETHUSDT',
        timeframe: '1h',
        chartType: 'range-bars',
      },
    ];

    useAppStore.setState({
      appTheme: 'midnight',
      uiStyle: 'bento',
      activeWorkspace: 'options',
      chartTabs: customTabs,
      activeTabId: 'tab-eth',
      multiChartLayout: '4x',
      workspaceLayout: {
        watchlistWidth: 360,
        watchlistCollapsed: true,
        leftPanelWidth: 260,
        leftPanelCollapsed: false,
        multiChartLayout: '4x',
        paperBuySellWidgetOpen: false,
      },
      rightDockTab: 'orderbook',
      showFavoriteBar: false,
      isCandleVisible: false,
      drawModeLocked: true,
      isZenMode: true,
      isMarketProfileActive: true,
      isPaperBottomPanelOpen: true,
      bottomTradingMode: 'journal',
      paperBottomPanelHeight: 380,
      paperDefaultQty: 2.5,
      isOrderBookEnabled: false,
      isTimeSalesEnabled: false,
      optionChainUnderlying: 'NIFTY',
      optionChainExpiry: '2026-12-31',
      optionChainProvider: 'FYERS',
      oneClickRequireConfirmation: true,
      v2TimezoneSelection: { mode: 'Asia/Kolkata', label: 'IST' } as any,
    });

    // 1. Build profile as saved to SQLite on close
    const savedProfile = backendClient.buildCurrentWorkspaceProfile();
    const sanitized = sanitizeUserWorkspacePreferences(savedProfile as unknown as Record<string, unknown>);

    expect(sanitized.multiChartLayout).toBe('4x');
    expect(sanitized.activeWorkspace).toBe('options');
    expect(sanitized.chartTabs).toHaveLength(2);
    expect(sanitized.activeTabId).toBe('tab-eth');
    expect(sanitized.isPaperBottomPanelOpen).toBe(true);
    expect(sanitized.bottomTradingMode).toBe('journal');
    expect(sanitized.paperBottomPanelHeight).toBe(380);
    expect(sanitized.paperDefaultQty).toBe(2.5);
    expect(sanitized.isMarketProfileActive).toBe(true);
    expect(sanitized.isOrderBookEnabled).toBe(false);
    expect(sanitized.isTimeSalesEnabled).toBe(false);
    expect(sanitized.showFavoriteBar).toBe(false);
    expect(sanitized.isCandleVisible).toBe(false);
    expect(sanitized.isZenMode).toBe(true);
    expect(sanitized.optionChainUnderlying).toBe('NIFTY');
    expect(sanitized.optionChainProvider).toBe('FYERS');

    // 2. Simulate full app reset & restart hydration via setAuthenticatedSession
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    expect(useAppStore.getState().multiChartLayout).toBe('1x');
    expect(useAppStore.getState().activeWorkspace).toBe('chart');

    const mockSession: AuthSessionResponse = {
      authenticated: true,
      user: {
        id: 'user-persist-1',
        fullName: 'Trader',
        email: 'trader@insiderview.app',
        termsAcceptedAt: new Date().toISOString(),
        termsVersion: '1.0',
        isActive: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastLoginAt: null,
        version: 1,
      },
      workspace: {
        workspace_profile: { value: savedProfile as unknown as Record<string, unknown> },
        workspace_layout: {
          value: {
            watchlistWidth: 360,
            watchlistCollapsed: true,
            leftPanelWidth: 260,
            leftPanelCollapsed: false,
            multiChartLayout: '4x',
            paperBuySellWidgetOpen: false,
          },
        },
      },
    };

    useAppStore.getState().setAuthenticatedSession(mockSession);
    const restored = useAppStore.getState();

    expect(restored.appTheme).toBe('midnight');
    expect(restored.uiStyle).toBe('bento');
    expect(restored.activeWorkspace).toBe('options');
    expect(restored.multiChartLayout).toBe('4x');
    expect(restored.chartTabs).toHaveLength(2);
    expect(restored.activeTabId).toBe('tab-eth');
    expect(restored.isPaperBottomPanelOpen).toBe(true);
    expect(restored.bottomTradingMode).toBe('journal');
    expect(restored.paperBottomPanelHeight).toBe(380);
    expect(restored.paperDefaultQty).toBe(2.5);
    expect(restored.isMarketProfileActive).toBe(true);
    expect(restored.isOrderBookEnabled).toBe(false);
    expect(restored.isTimeSalesEnabled).toBe(false);
    expect(restored.showFavoriteBar).toBe(false);
    expect(restored.isCandleVisible).toBe(false);
    expect(restored.isZenMode).toBe(true);
    expect(restored.optionChainUnderlying).toBe('NIFTY');
    expect(restored.optionChainProvider).toBe('FYERS');
    expect(restored.oneClickRequireConfirmation).toBe(true);
  });

  it('persists UI session snapshot to localStorage and clears it cleanly on logout', () => {
    useAppStore.setState({
      multiChartLayout: '2h',
      isPaperBottomPanelOpen: true,
      paperBottomPanelHeight: 340,
    });
    persistUiSessionSnapshot(useAppStore.getState());

    const loaded = loadInitialUiSessionSnapshot();
    expect(loaded?.multiChartLayout).toBe('2h');
    expect(loaded?.isPaperBottomPanelOpen).toBe(true);
    expect(loaded?.paperBottomPanelHeight).toBe(340);

    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    expect(loadInitialUiSessionSnapshot()).toBeNull();
  });

  it('restores Renko chartType from SqliteAppStore workspace keys across standalone Electron restart', () => {
    const dbPath = path.join(tmpDir, 'app_state.sqlite3');
    const store1 = new SqliteAppStore(dbPath);
    store1.open();
    try {
      useAppStore.getState().setActiveChartType('renko');
      const savedProfile = backendClient.buildCurrentWorkspaceProfile();
      store1.saveWorkspaceKey('workspace_profile', savedProfile as unknown as Record<string, unknown>, 'workspace');
    } finally {
      store1.close();
    }

    // Simulate fresh restart: reset Zustand to defaults and reopen SQLite DB
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    expect(useAppStore.getState().activeChartType).toBe('candlestick');

    const store2 = new SqliteAppStore(dbPath);
    store2.open();
    try {
      const workspace = store2.getAllWorkspaceKeys();
      expect((workspace.workspace_profile?.value as { activeChartType?: string })?.activeChartType).toBe('renko');
      useAppStore.getState().setAuthenticatedSession({
        authenticated: true,
        user: {
          id: 'local',
          fullName: 'Local Workspace',
          email: 'local@insiderview.desktop',
          termsAcceptedAt: new Date().toISOString(),
          termsVersion: '1.0',
          isActive: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          lastLoginAt: null,
          version: 1,
        },
        workspace,
      });
      expect(useAppStore.getState().activeChartType).toBe('renko');
    } finally {
      store2.close();
    }
  });
});
