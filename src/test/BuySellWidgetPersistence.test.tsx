import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import type { AuthSessionResponse, Instrument } from '../types/market';

const mockInstrument: Instrument = {
  id: 'EXNESS:FOREX:USDCAD',
  symbol: 'USDCAD',
  displayName: 'U.S. Dollar / Canadian Dollar',
  assetCategory: 'FOREX',
  baseCurrency: 'USD',
  quoteCurrency: 'CAD',
  dataProvider: 'EXNESS_API',
  productType: 'FOREX',
  pricePrecision: 5,
  pipSize: 0.0001,
  isActive: true,
  feedStatus: 'ACTIVE',
};

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => {
      store.clear();
    },
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: mockStorage,
  });
}

describe('Chart Buy/Sell Widget Visibility Persistence', () => {
  beforeEach(() => {
    cleanup();
    installMemoryLocalStorage();
    delete (window as unknown as Record<string, unknown>).insiderview;
    vi.resetModules();
  });

  it('persists hiding the Buy/Sell widget across chart/app refresh and toggles back cleanly', async () => {
    const storeMod1 = await import('../store/useAppStore');
    const widgetMod1 = await import('../components/chart/ChartBuySellWidget');
    const ChartBuySellWidget1 = widgetMod1.ChartBuySellWidget;

    act(() => {
      storeMod1.useAppStore.setState({
        instruments: [mockInstrument],
        selectedInstrumentId: mockInstrument.id,
        selectedSymbol: mockInstrument.symbol,
      });
    });

    expect(storeMod1.useAppStore.getState().isPaperBuySellWidgetOpen).toBe(true);
    expect(storeMod1.useAppStore.getState().workspaceLayout.paperBuySellWidgetOpen).toBe(true);

    render(<ChartBuySellWidget1 />);
    expect(screen.getByTestId('chart-buy-sell-widget')).toBeInTheDocument();

    // User clicks Hide / Minimize eye-slash button directly on chart Buy/Sell widget
    fireEvent.click(screen.getByTestId('chart-widget-minimize-btn'));

    // Widget must start hidden and show Buy/Sell restore pill (no duplicate Trade label)
    expect(screen.queryByTestId('chart-buy-sell-widget')).not.toBeInTheDocument();
    expect(screen.getByTestId('paper-widget-toggle-btn')).toBeInTheDocument();
    expect(screen.getByTestId('paper-widget-toggle-btn')).toHaveTextContent('Buy/Sell');
    expect(storeMod1.useAppStore.getState().isPaperBuySellWidgetOpen).toBe(false);
    expect(storeMod1.useAppStore.getState().workspaceLayout.paperBuySellWidgetOpen).toBe(false);

    // Simulate full chart refresh / app restart via fresh module initialization with persisted localStorage
    cleanup();
    vi.resetModules();

    const storeMod2 = await import('../store/useAppStore');
    const widgetMod2 = await import('../components/chart/ChartBuySellWidget');
    const ChartBuySellWidget2 = widgetMod2.ChartBuySellWidget;

    expect(storeMod2.useAppStore.getState().isPaperBuySellWidgetOpen).toBe(false);
    expect(storeMod2.useAppStore.getState().workspaceLayout.paperBuySellWidgetOpen).toBe(false);

    render(<ChartBuySellWidget2 />);
    // Widget must start hidden and show Buy/Sell restore pill (no duplicate Trade label)
    expect(screen.queryByTestId('chart-buy-sell-widget')).not.toBeInTheDocument();
    expect(screen.getByTestId('paper-widget-toggle-btn')).toBeInTheDocument();
    expect(screen.getByTestId('paper-widget-toggle-btn')).toHaveTextContent('Buy/Sell');

    // User clicks Trade button to show Buy/Sell buttons again -> persists across refresh
    fireEvent.click(screen.getByTestId('paper-widget-toggle-btn'));
    expect(screen.getByTestId('chart-buy-sell-widget')).toBeInTheDocument();

    cleanup();
    vi.resetModules();

    const storeMod3 = await import('../store/useAppStore');
    expect(storeMod3.useAppStore.getState().isPaperBuySellWidgetOpen).toBe(true);
    expect(storeMod3.useAppStore.getState().workspaceLayout.paperBuySellWidgetOpen).toBe(true);
  }, 15_000);

  it('persists hidden Buy/Sell state in server workspace_layout and restores cleanly per user after restart', async () => {
    const storeMod = await import('../store/useAppStore');
    const clientMod = await import('../services/backend-client');

    const savedByKey: Record<string, Record<string, unknown>> = {};
    window.insiderview = {
      workspace: {
        saveKey: vi.fn().mockImplementation(async (params: { key: string; value: Record<string, unknown> }) => {
          savedByKey[params.key] = params.value;
          return { ok: true, key: params.key, value: params.value, version: 1 };
        }),
      },
    } as unknown as typeof window.insiderview;

    const userA: NonNullable<AuthSessionResponse['user']> = {
      id: 'user-buysell-a',
      fullName: 'Trader A',
      email: 'a@desk.io',
      termsAcceptedAt: '2026-11-26T10:00:00Z',
      termsVersion: '1.0',
      isActive: true,
      createdAt: '2026-11-26T10:00:00Z',
      updatedAt: '2026-11-26T10:00:00Z',
      lastLoginAt: '2026-11-26T10:00:00Z',
      version: 1,
    };

    act(() => {
      storeMod.useAppStore.getState().setAuthenticatedSession({
        ok: true,
        authenticated: true,
        user: userA,
        workspace: {},
      });
      storeMod.useAppStore.getState().togglePaperBuySellWidget();
    });

    const flushed = await clientMod.backendClient.flushAllWorkspaceState();
    expect(flushed).toBe(true);
    expect(savedByKey.workspace_layout).toBeDefined();
    expect(savedByKey.workspace_layout.paperBuySellWidgetOpen).toBe(false);

    // Clear localStorage too (simulating cold machine restart hydrated only from SQLite workspace)
    window.localStorage.clear();
    vi.resetModules();

    const freshStoreMod = await import('../store/useAppStore');
    act(() => {
      freshStoreMod.useAppStore.getState().setAuthenticatedSession({
        ok: true,
        authenticated: true,
        user: userA,
        workspace: {
          workspace_layout: { value: savedByKey.workspace_layout },
        },
      });
    });

    expect(freshStoreMod.useAppStore.getState().isPaperBuySellWidgetOpen).toBe(false);
    expect(freshStoreMod.useAppStore.getState().workspaceLayout.paperBuySellWidgetOpen).toBe(false);

    // Switching to another user must NOT leak Trader A's hidden widget preference
    act(() => {
      freshStoreMod.useAppStore.getState().clearAuthSessionAndResetWorkspace();
      freshStoreMod.useAppStore.getState().setAuthenticatedSession({
        ok: true,
        authenticated: true,
        user: { ...userA, id: 'user-buysell-b', email: 'b@desk.io', fullName: 'Trader B' },
        workspace: {},
      });
    });

    expect(freshStoreMod.useAppStore.getState().isPaperBuySellWidgetOpen).toBe(true);
    expect(freshStoreMod.useAppStore.getState().workspaceLayout.paperBuySellWidgetOpen).toBe(true);
  });

  it('persists Chart Settings tradingShowBuySellButtons=false across refresh and preserves hidden state if legacy layout omits field', async () => {
    const storeMod1 = await import('../store/useAppStore');
    const clientMod1 = await import('../services/backend-client');

    window.insiderview = {
      settings: {
        get: vi.fn().mockResolvedValue({
          key: 'workspace_layout',
          exists: true,
          value: {
            watchlistWidth: 320,
            watchlistCollapsed: false,
            leftPanelWidth: 236,
            leftPanelCollapsed: false,
          },
          updatedAt: '2026-11-26T10:00:00Z',
        }),
        set: vi.fn().mockResolvedValue({ key: 'workspace_layout', value: {} }),
      },
    } as unknown as typeof window.insiderview;

    act(() => {
      storeMod1.useAppStore.getState().setPaperBuySellWidgetOpen(false);
      storeMod1.useAppStore.getState().updateChartSettings({ tradingShowBuySellButtons: false });
    });

    const loadedLayout = await clientMod1.backendClient.loadWorkspaceLayout();
    expect(loadedLayout.paperBuySellWidgetOpen).toBe(false);

    vi.resetModules();
    const storeMod2 = await import('../store/useAppStore');
    expect(storeMod2.useAppStore.getState().isPaperBuySellWidgetOpen).toBe(false);
    expect(storeMod2.useAppStore.getState().chartSettings.tradingShowBuySellButtons).toBe(false);

    act(() => {
      storeMod2.useAppStore.getState().clearAuthSessionAndResetWorkspace();
    });
    expect(storeMod2.useAppStore.getState().isPaperBuySellWidgetOpen).toBe(true);
    expect(storeMod2.useAppStore.getState().chartSettings.tradingShowBuySellButtons).toBe(true);
  });
});
