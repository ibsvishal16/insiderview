import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StatusBar } from '../components/layout/StatusBar';
import { TitleBar } from '../components/layout/TitleBar';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { ChartBuySellWidget } from '../components/chart/ChartBuySellWidget';
import {
  isPlatformV2Enabled,
  resolveWebBrowserV2Endpoints,
  setStoredWebAccessToken,
  v2Bridge,
} from '../services/v2-bridge';
import { useAppStore } from '../store/useAppStore';

// Mock electron for resolveUsePlatformV2FromEnv / BackendSupervisor tests
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: vi.fn(() => os.tmpdir()),
  },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => false),
    encryptString: vi.fn(),
    decryptString: vi.fn(),
  },
}));

const supervisorModulePath = '../../electron/backend-supervisor';

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(async () => {
  cleanup();
  await v2Bridge.dispose();
  vi.unstubAllEnvs();
});

describe('Electron .env loading and BackendSupervisor dual-mode routing', () => {
  it('loads USE_PLATFORM_V2 from root .env, defaults to true, and supports clean false fallback', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-env-test-'));
    try {
      const mod = await import(/* @vite-ignore */ supervisorModulePath);
      const { resolveUsePlatformV2FromEnv, BackendSupervisor } = mod;

      const origProcUse = process.env.USE_PLATFORM_V2;
      const origViteUse = process.env.VITE_USE_PLATFORM_V2;
      delete process.env.USE_PLATFORM_V2;
      delete process.env.VITE_USE_PLATFORM_V2;

      try {
        // 1. Default when unset & no .env -> true
        expect(resolveUsePlatformV2FromEnv(tmpRoot)).toBe(true);

        // 2. Explicit .env USE_PLATFORM_V2=false -> false (legacy backend fallback)
        fs.writeFileSync(path.join(tmpRoot, '.env'), 'VITE_USE_PLATFORM_V2=false\nUSE_PLATFORM_V2=false\n');
        expect(resolveUsePlatformV2FromEnv(tmpRoot)).toBe(false);
        const legacySup = new BackendSupervisor(tmpRoot);
        expect(legacySup.isPlatformV2Enabled()).toBe(false);
        expect(legacySup.getV2Endpoints().enabled).toBe(false);

        // 3. Explicit .env USE_PLATFORM_V2=true -> true (platform_v2 sidecar)
        fs.writeFileSync(path.join(tmpRoot, '.env'), 'VITE_USE_PLATFORM_V2=true\nUSE_PLATFORM_V2=true\n');
        expect(resolveUsePlatformV2FromEnv(tmpRoot)).toBe(true);
        const v2Sup = new BackendSupervisor(tmpRoot);
        expect(v2Sup.isPlatformV2Enabled()).toBe(true);

        // 4. Packaged AppData safeguard places SQLite inside userData instead of Program Files install root
        const packagedDb = mod.resolveV2DatabasePath(
          'C:\\Program Files\\Insiderview Desktop',
          true,
          'C:\\Users\\demo\\AppData\\Roaming\\Insiderview Desktop',
        );
        expect(packagedDb).toBe(
          path.join('C:\\Users\\demo\\AppData\\Roaming\\Insiderview Desktop', 'platform_v2', 'platform_v2.db'),
        );
      } finally {
        if (origProcUse !== undefined) process.env.USE_PLATFORM_V2 = origProcUse;
        if (origViteUse !== undefined) process.env.VITE_USE_PLATFORM_V2 = origViteUse;
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('Renderer VITE_USE_PLATFORM_V2 flag, V2 wiring & legacy fallback', () => {
  it('falls back cleanly to legacy backendClient / local paper trading when VITE_USE_PLATFORM_V2=false', () => {
    vi.stubEnv('VITE_USE_PLATFORM_V2', 'false');
    expect(isPlatformV2Enabled()).toBe(false);
    expect(v2Bridge.isActive()).toBe(false);

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-18T10:00:00Z')); // Fri open Forex session
    try {
      useAppStore.setState({
        selectedSymbol: 'EURUSD',
        selectedInstrumentId: 'EXNESS:FOREX:EURUSD',
        paperOrders: [],
        paperPositions: [],
        isPaperBuySellWidgetOpen: true,
        streamState: 'CONNECTED',
        connectionState: 'CONNECTED',
        v2FeedStatus: { status: 'STALE FEED', tone: 'amber', updatedAtMs: 1 },
        candles: [
          {
            symbol: 'EURUSD',
            instrumentId: 'EXNESS:FOREX:EURUSD',
            timeframe: '1m',
            openTimeMs: 1700000000000,
            open: 1.085,
            high: 1.086,
            low: 1.084,
            close: 1.0855,
            volume: 100,
            isComplete: true,
            source: 'rest',
            ingestedAt: new Date().toISOString(),
          },
        ],
      });

      render(
        <>
          <StatusBar />
          <ChartBuySellWidget />
        </>,
      );

      // StatusBar ignores v2FeedStatus and shows compact live stream badge + System diagnostics button
      expect(screen.getByTestId('live-stream-status')).toHaveTextContent(/LIVE/i);
      expect(screen.getByTestId('statusbar-diagnostics-btn')).toHaveTextContent('System');

      // Legacy BUY still executes cleanly synchronously without v2Bridge
      fireEvent.click(screen.getByTestId('chart-widget-buy-btn'));
      expect(useAppStore.getState().paperPositions.length).toBeGreaterThanOrEqual(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('wires StatusBar live V2 badge and RightMarketDock Forex Liquidity vs Crypto Exchange Book', async () => {
    vi.stubEnv('VITE_USE_PLATFORM_V2', 'true');
    expect(isPlatformV2Enabled()).toBe(true);

    // Mock fetch so v2Bridge.connect() transitions to active cleanly in REST-only mode
    const origFetch = globalThis.fetch;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v2/clock')) {
        return new Response(JSON.stringify({ utc_ms: Date.now() }), { status: 200 });
      }
      if (url.includes('/api/v2/alerts')) {
        return new Response(JSON.stringify({ alerts: [] }), { status: 200 });
      }
      if (url.includes('/api/v2/drawings/')) {
        return new Response(JSON.stringify({ drawings: [] }), { status: 200 });
      }
      if (url.includes('/metadata')) {
        return new Response('{}', { status: 404 });
      }
      return new Response(
        JSON.stringify({
          workspace: {
            workspace_id: 'default',
            version: 1,
            tabs: [
              {
                tab_id: 'tab-fx',
                instrument_id: 'EXNESS:CADJPY',
                timeframe: '1m',
                chart_type: 'candles',
                is_active: true,
              },
            ],
            active_timezone: 'UTC',
            one_click_trading: { enabled: false, require_confirmation: false, default_lot_size: 0.1 },
            watchlist: ['EXNESS:CADJPY', 'BINANCE:BTCUSDT'],
            updated_at_ms: 1,
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    try {
      await v2Bridge.connect({
        apiBaseUrl: 'http://127.0.0.1:18082',
      });
      expect(v2Bridge.isActive()).toBe(true);

      const fxPanelVm = v2Bridge.adaptRightPanel('EXNESS:CADJPY');
      expect(fxPanelVm.mode).toBe('FOREX_LIQUIDITY');

      useAppStore.setState({
        selectedSymbol: 'CADJPY',
        selectedInstrumentId: 'EXNESS:CADJPY',
        connectionState: 'CONNECTED',
        v2FeedStatus: { status: 'LIVE REST', tone: 'green', updatedAtMs: Date.now() },
        v2RightPanel: fxPanelVm,
        rightDockTab: 'watchlist',
        workspaceLayout: {
          ...useAppStore.getState().workspaceLayout,
          watchlistCollapsed: false,
        },
      });

      const { rerender } = render(
        <>
          <StatusBar />
          <RightMarketDock />
        </>,
      );

      await waitFor(() => {
        expect(screen.getByTestId('live-stream-status')).toHaveTextContent('LIVE REST');
        expect(screen.getByTestId('right-dock-tab-watchlist')).toBeInTheDocument();
      });

      // Switch to BINANCE:BTCUSDT -> RightPanel VM flips away from Forex Liquidity to Crypto Exchange OrderBook
      const cryptoVm = await v2Bridge.switchChart('BINANCE:BTCUSDT', '1h');
      expect(cryptoVm?.mode).not.toBe('FOREX_LIQUIDITY');
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:BTCUSDT',
        v2RightPanel: cryptoVm,
        rightDockTab: 'watchlist',
      });
      rerender(
        <>
          <StatusBar />
          <RightMarketDock />
        </>,
      );
      expect(screen.queryByTestId('v2-forex-liquidity-panel')).not.toBeInTheDocument();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('Web Browser Mode & Cloud Token Gate', () => {
  it('resolves HTTPS & HTTP endpoints dynamically and hides desktop chrome when window.insiderview is absent', () => {
    expect(
      resolveWebBrowserV2Endpoints({
        origin: 'https://terminal.example.com',
        protocol: 'https:',
        host: 'terminal.example.com',
      }),
    ).toEqual({
      apiBaseUrl: 'https://terminal.example.com',
    });

    expect(
      resolveWebBrowserV2Endpoints({
        origin: 'http://127.0.0.1:8000',
        protocol: 'http:',
        host: '127.0.0.1:8000',
      }),
    ).toEqual({
      apiBaseUrl: 'http://127.0.0.1:8000',
    });

    const origBridge = window.insiderview;
    try {
      // Desktop mode -> window controls visible
      (window as { insiderview?: unknown }).insiderview = { windowControls: {} };
      const { rerender } = render(<TitleBar />);
      expect(screen.getByTestId('titlebar-controls')).toBeInTheDocument();

      // Web browser mode (!window.insiderview) -> desktop chrome hidden
      delete (window as { insiderview?: unknown }).insiderview;
      rerender(<TitleBar />);
      expect(screen.queryByTestId('titlebar-controls')).not.toBeInTheDocument();
    } finally {
      setStoredWebAccessToken(null);
      if (origBridge !== undefined) {
        (window as { insiderview?: unknown }).insiderview = origBridge;
      } else {
        delete (window as { insiderview?: unknown }).insiderview;
      }
    }
  });
});
