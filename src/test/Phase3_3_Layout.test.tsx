import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine';
import { backendClient } from '../services/backend-client';
import {
  DEFAULT_WATCHLISTS,
  DEFAULT_WORKSPACE_LAYOUT,
  WATCHLIST_COLLAPSED_WIDTH,
  WATCHLIST_MAX_WIDTH,
  WATCHLIST_MIN_WIDTH,
  useAppStore,
} from '../store/useAppStore';
import type { CanonicalCandle, Instrument } from '../types/market';

const CATALOG: Instrument[] = [
  {
    id: 'COINDCX:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether (Spot)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'COINDCX',
    productType: 'SPOT',
    providerSymbol: 'BTCUSDT',
    providerPair: 'B-BTC_USDT',
    pipSize: 0.01,
    pricePrecision: 2,
    quantityPrecision: 5,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
  {
    id: 'COINDCX:FUTURES:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'BTC / USDT Perpetual Futures',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'COINDCX',
    productType: 'FUTURES',
    providerSymbol: 'B-BTC_USDT',
    providerPair: 'B-BTC_USDT',
    marginCurrency: 'USDT',
    pipSize: 0.1,
    pricePrecision: 1,
    quantityPrecision: 3,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
  {
    id: 'COINDCX:SPOT:ETHUSDT',
    symbol: 'ETHUSDT',
    displayName: 'Ethereum / Tether (Spot)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'ETH',
    quoteCurrency: 'USDT',
    dataProvider: 'COINDCX',
    productType: 'SPOT',
    providerSymbol: 'ETHUSDT',
    providerPair: 'B-ETH_USDT',
    pipSize: 0.01,
    pricePrecision: 2,
    quantityPrecision: 4,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
];

const SPOT_BAR: CanonicalCandle = {
  instrumentId: 'COINDCX:SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  provider: 'COINDCX',
  productType: 'SPOT',
  timeframe: '1m',
  openTimeMs: 1794318000000,
  open: 72000,
  high: 72400,
  low: 71900,
  close: 72360,
  volume: 14.25,
  isComplete: false,
  source: 'COINDCX_SPOT_LIVE_WS',
  ingestedAt: '2026-11-10T17:00:00Z',
};

describe('Phase 3.3 — UI Layout Revision (Resizable & Collapsible Watchlist + Left Dock)', () => {
  let settingsSetSpy: ReturnType<typeof vi.fn>;
  let settingsGetSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    backendClient.invalidateCache();
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1440 });
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 900 });

    useAppStore.setState({
      connectionState: 'CONNECTED',
      instruments: CATALOG,
      selectedInstrumentId: 'COINDCX:SPOT:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
      categoryFilter: 'ALL',
      searchQuery: '',
      isRefreshingCatalog: false,
      activeTimeframe: '1m',
      activeChartType: 'candlestick',
      candles: [],
      dataGaps: [],
      candleCoverage: null,
      candleLoadError: null,
      isLoadingCandles: false,
      crosshairData: null,
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
      workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
      watchlists: DEFAULT_WATCHLISTS.map((w) => ({ ...w, symbols: [...w.symbols] })),
      activeWatchlistId: 'default',
      tickerSnapshots: {},
      streamState: 'DISCONNECTED',
      streamChannel: null,
      streamError: null,
      liveUpdatesCount: 0,
      latestLiveCandle: null,
    });

    settingsGetSpy = vi.fn().mockImplementation(async (key: string) => ({
      key,
      exists: false,
      value: null,
      updatedAt: null,
    }));
    settingsSetSpy = vi.fn().mockImplementation(async (key: string, value: Record<string, unknown>) => ({
      key,
      value,
      category: 'chart',
      updatedAt: '2026-11-10T17:00:00Z',
    }));

    window.insiderview = {
      system: {
        getStatus: vi.fn().mockResolvedValue({
          state: 'CONNECTED',
          port: 55100,
          uptimeSeconds: 10,
          database: {
            connected: true,
            path: 'market.sqlite3',
            journalMode: 'wal',
            foreignKeys: true,
            schemaVersion: '2',
            instrumentCount: 2,
          },
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        }),
        getDiagnostics: vi.fn().mockResolvedValue({ status: 'healthy' }),
        onStatusChanged: () => () => {},
      },
      instruments: {
        list: vi.fn().mockResolvedValue({ count: CATALOG.length, instruments: CATALOG }),
      },
      candles: {
        get: vi.fn().mockResolvedValue({
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1m',
          count: 1,
          candles: [SPOT_BAR],
          gaps: [],
        }),
      },
      settings: {
        get: settingsGetSpy,
        set: settingsSetSpy,
      },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        isMaximized: vi.fn(),
        close: vi.fn(),
      },
    };
  });

  it('supports Watchlist drag resize with min/max bounds, collapse/expand preserving width, and layout persistence', async () => {
    render(<App />);

    const shell = await screen.findByTestId('right-watchlist-shell');
    const watchlist = screen.getByTestId('right-watchlist');
    const resizer = screen.getByTestId('watchlist-resizer');
    const watchlistTabBtn = screen.getByTestId('right-dock-tab-watchlist');

    expect(shell.style.width).toBe('310px');
    expect(watchlist.getAttribute('data-collapsed')).toBe('false');

    // Drag Watchlist divider left by 90px -> width becomes 400px
    fireEvent.mouseDown(resizer, { clientX: 1130 });
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 1040 }));
    });
    expect(screen.getByTestId('right-watchlist-shell').style.width).toBe('400px');

    // Drag beyond maximum limit -> clamped cleanly
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 200 }));
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: 200 }));
    });
    expect(Number.parseInt(shell.style.width, 10)).toBeLessThanOrEqual(WATCHLIST_MAX_WIDTH);

    // Drag back to an explicit width (380px)
    fireEvent.mouseDown(resizer, { clientX: 1000 });
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 1000 - (380 - useAppStore.getState().workspaceLayout.watchlistWidth) }));
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: 1000 }));
    });
    expect(useAppStore.getState().workspaceLayout.watchlistWidth).toBe(380);
    expect(settingsSetSpy).toHaveBeenCalledWith(
      'workspace_layout',
      expect.objectContaining({ watchlistWidth: 380, watchlistCollapsed: false }),
    );

    // Drag right past minimum -> clamped to WATCHLIST_MIN_WIDTH (220px), then set back to 380px
    fireEvent.mouseDown(resizer, { clientX: 1060 });
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 1430 }));
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: 1430 }));
    });
    expect(useAppStore.getState().workspaceLayout.watchlistWidth).toBe(WATCHLIST_MIN_WIDTH);

    act(() => {
      useAppStore.getState().setWatchlistWidth(380);
    });

    // Clicking the currently active vertical tab collapses the right dock to slim rail (40px)
    fireEvent.click(watchlistTabBtn);
    expect(screen.getByTestId('right-watchlist').getAttribute('data-collapsed')).toBe('true');
    expect(screen.getByTestId('right-watchlist-shell').style.width).toBe(
      `${WATCHLIST_COLLAPSED_WIDTH}px`,
    );
    expect(screen.queryByTestId('watchlist-resizer')).not.toBeInTheDocument();

    // Clicking a dock tab while collapsed expands the dock and restores preserved 380px width
    fireEvent.click(screen.getByTestId('right-dock-tab-watchlist'));
    expect(screen.getByTestId('right-watchlist').getAttribute('data-collapsed')).toBe('false');
    expect(screen.getByTestId('right-watchlist-shell').style.width).toBe('380px');
    expect(screen.getByTestId('watchlist-resizer')).toBeInTheDocument();

    // Add Spot BTCUSDT, Futures BTCUSDT & Spot ETHUSDT; verify metrics, NO up/down arrows, and pointer drag-and-drop reordering
    act(() => {
      const wlId = useAppStore.getState().activeWatchlistId;
      useAppStore.getState().addSymbolToWatchlist(wlId, 'COINDCX:SPOT:BTCUSDT');
      useAppStore.getState().addSymbolToWatchlist(wlId, 'COINDCX:FUTURES:BTCUSDT');
      useAppStore.getState().addSymbolToWatchlist(wlId, 'COINDCX:SPOT:ETHUSDT');
    });
    await waitFor(() => {
      expect(screen.getByTestId('watchlist-metrics-BTCUSDT').textContent).toContain('72360.00');
      expect(screen.getByTestId('watchlist-metrics-BTCUSDT').textContent).toContain('+0.50%');
      expect(screen.getByTestId('watchlist-metrics-FUTURES-BTCUSDT').textContent).toContain('--');
    });

    // Up/down arrow controls completely removed
    expect(screen.queryByTitle('Move up')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Move down')).not.toBeInTheDocument();

    const wlIdBeforeDrag = useAppStore.getState().activeWatchlistId;
    expect(useAppStore.getState().selectedInstrumentId).toBe('COINDCX:SPOT:BTCUSDT');

    // Drag 3rd instrument (ETHUSDT at y=110) up to 1st slot (y=5)
    const ethRow = screen.getByTestId('watchlist-row-COINDCX:SPOT:ETHUSDT');
    fireEvent.mouseDown(ethRow, { button: 0, clientX: 1200, clientY: 110 });
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 1200, clientY: 5 }));
    });
    expect(screen.getByTestId('watchlist-drop-indicator')).toHaveAttribute('data-slot-index', '0');
    expect(ethRow.getAttribute('data-dragging')).toBe('true');
    act(() => {
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: 1200, clientY: 5 }));
    });

    expect(
      useAppStore.getState().watchlists.find((w) => w.id === wlIdBeforeDrag)?.symbols,
    ).toEqual([
      'COINDCX:SPOT:ETHUSDT',
      'COINDCX:SPOT:BTCUSDT',
      'COINDCX:FUTURES:BTCUSDT',
    ]);
    // Dragging never accidentally selects the dragged symbol in chart
    expect(useAppStore.getState().selectedInstrumentId).toBe('COINDCX:SPOT:BTCUSDT');

    // Drag 1st instrument (ETHUSDT at y=22) down to last slot (y=132)
    fireEvent.mouseDown(screen.getByTestId('watchlist-row-COINDCX:SPOT:ETHUSDT'), {
      button: 0,
      clientX: 1200,
      clientY: 22,
    });
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 1200, clientY: 132 }));
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: 1200, clientY: 132 }));
    });
    expect(
      useAppStore.getState().watchlists.find((w) => w.id === wlIdBeforeDrag)?.symbols,
    ).toEqual([
      'COINDCX:SPOT:BTCUSDT',
      'COINDCX:FUTURES:BTCUSDT',
      'COINDCX:SPOT:ETHUSDT',
    ]);

    // Flush click-suppression timer then verify normal single-click still opens ETHUSDT in chart
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    fireEvent.click(screen.getByTestId('watchlist-item-ETHUSDT'));
    expect(useAppStore.getState().selectedInstrumentId).toBe('COINDCX:SPOT:ETHUSDT');
  });

  it('removes LeftMarketPanel from left side, houses Order Book / Indicators / Time & Sales in Right Dock, and restores persisted workspace layout', async () => {
    settingsGetSpy.mockImplementation(async (key: string) => {
      if (key === 'workspace_layout') {
        return {
          key: 'workspace_layout',
          exists: true,
          value: {
            watchlistWidth: 365,
            watchlistCollapsed: false,
            leftPanelWidth: 250,
            leftPanelCollapsed: false,
          },
          updatedAt: '2026-11-10T17:00:00Z',
        };
      }
      return { key, exists: false, value: null, updatedAt: null };
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('right-watchlist-shell').style.width).toBe('365px');
    });

    // Strictly NO market panels on the left — only Drawing Toolbar
    expect(screen.queryByTestId('left-market-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('left-drawing-toolbar')).toBeInTheDocument();

    // Order Book and Time & Sales tabs are present on unified Right Dock, custom_orderbook remains removed
    expect(screen.getByTestId('right-dock-tab-orderbook')).toBeInTheDocument();
    expect(screen.getByTestId('right-dock-tab-timesales')).toBeInTheDocument();
    expect(screen.queryByTestId('right-dock-tab-custom_orderbook')).not.toBeInTheDocument();

    // Alerts tab inside unified Right Dock
    fireEvent.click(screen.getByTestId('right-dock-tab-alerts'));
    expect(screen.getByTestId('alerts-panel')).toBeInTheDocument();

    // Indicators tab is removed from right dock (accessible via TopToolbar Indicators modal)
    expect(screen.queryByTestId('right-dock-tab-indicators')).not.toBeInTheDocument();

    // Return to Watchlist tab and verify watchlist is active and symbol search is accessible
    fireEvent.click(screen.getByTestId('right-dock-tab-watchlist'));
    expect(screen.getByTestId('watchlist-visible-count')).toBeInTheDocument();
    expect(screen.getByTestId('watchlist-add-instrument-btn')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('watchlist-add-instrument-btn'));
    expect(screen.getByTestId('symbol-search-dropdown')).toBeInTheDocument();
    expect(screen.getByTestId('header-add-watchlist-COINDCX:SPOT:ETHUSDT')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('header-add-watchlist-COINDCX:SPOT:ETHUSDT'));
    expect(screen.getByTestId('watchlist-item-ETHUSDT')).toBeInTheDocument();
  });

  it('defines high-contrast Light Mode watchlist symbol, tag, and price pill colors', () => {
    const globalsCss = readFileSync(resolve(__dirname, '../styles/globals.css'), 'utf8');
    expect(globalsCss).toContain(".app-shell[data-theme='light'] .wl-symbol");
    expect(globalsCss).toContain(".app-shell[data-theme='light'] .wl-last.up .wl-last-pill");
    expect(globalsCss).toContain(".app-shell[data-theme='light'] .wl-last.down .wl-last-pill");
    expect(globalsCss).toContain(".app-shell[data-theme='light'] .wl-tag.offline");
    expect(globalsCss).toContain(".app-shell[data-theme='light'] .wl-order-actions");
    // Ensure .wl-symbol and neutral .wl-last-pill use theme variables rather than hardcoded dark-only light text
    expect(globalsCss).not.toMatch(/\.wl-symbol\s*\{[^}]*color:\s*#e5e7eb/i);
    expect(globalsCss).not.toMatch(/\.wl-last-pill\s*\{[^}]*color:\s*#e5e7eb/i);
  });

  it('keeps LeftDrawingBar icon-only without injected text labels or oversized submenu arrows in studio style', () => {
    const auraCss = readFileSync(resolve(__dirname, '../styles/aura.css'), 'utf8');
    expect(auraCss).not.toContain('.left-toolbar .tool-icon-btn::after');
    expect(auraCss).not.toMatch(/\.app-shell\[data-ui-style='studio'\]\s*\.left-toolbar\s*\{[^}]*width:\s*168px/i);
    expect(auraCss).not.toMatch(/\.app-shell\[data-ui-style='studio'\]\s*\.left-toolbar\s*\.tool-icon-btn\s+svg\b/);
    expect(auraCss).toContain(".app-shell[data-ui-style='studio'] .left-toolbar .tool-icon-btn > svg");
    expect(auraCss).toContain(".app-shell[data-ui-style='studio'] .left-toolbar .tool-corner-arrow svg");
    expect(auraCss).toContain('--border-strong: rgba(59, 130, 246, 0.50);');
    expect(auraCss).toContain('border-color: #3b82f6;');
    expect(auraCss).not.toContain('border-color: #00e676;');
  });
});
