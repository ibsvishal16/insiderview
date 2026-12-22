import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  WorkerEnv,
} from '../../cloudflare/worker/src/types';
import {
  loadCachedWebCandles,
  mergeAndDedupeCandles,
  saveCachedWebCandles,
} from '../mobile/webHistoryCache';
import { MOBILE_DEFAULT_SYMBOLS, fetchMobileOhlcCandles } from '../mobile/mobileMarketFeed';
import type { CanonicalCandle } from '../types/market';

function createInMemoryD1(): D1DatabaseLike {
  const db = new DatabaseSync(':memory:');
  for (const file of ['0001_init.sql', '0002_ohlc_hot_buffer.sql']) {
    const sql = fs.readFileSync(path.resolve(process.cwd(), 'cloudflare/worker/migrations', file), 'utf8');
    db.exec(sql);
  }
  const wrapStmt = (sql: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return wrapStmt(sql, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const row = db.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      return colName ? ((row[colName] as T) ?? null) : (row as T);
    },
    async all<T = Record<string, unknown>>() {
      const rows = db.prepare(sql).all(...(bound as never[])) as T[];
      return { results: rows, success: true };
    },
    async run() {
      db.prepare(sql).run(...(bound as never[]));
      return { success: true };
    },
  });
  return {
    prepare: (sql) => wrapStmt(sql),
    async batch<T = unknown>(stmts: D1PreparedStatementLike[]): Promise<T[]> {
      const out: T[] = [];
      for (const s of stmts) out.push((await s.run()) as T);
      return out;
    },
  };
}

function makeBar(ts: number, close: number): CanonicalCandle {
  return {
    instrumentId: 'BINANCE_SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'BINANCE_SPOT',
    productType: 'SPOT',
    timeframe: '15m',
    openTimeMs: ts,
    open: close - 5,
    high: close + 10,
    low: close - 10,
    close,
    volume: 100,
    isComplete: true,
    source: 'cloudflare_edge',
    ingestedAt: new Date(ts).toISOString(),
  };
}

describe('Web Terminal Historical Pagination, IndexedDB Cache & Responsive Desktop/Mobile UI', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('routes endTimeMs historical pagination through Cloudflare Worker without touching D1 48h buffer (Crypto & Forex)', async () => {
    const d1 = createInMemoryD1();
    const env: WorkerEnv = {
      DB: d1,
      JWT_SECRET: 'test-jwt-secret-key-for-history-pagination',
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
    };

    const capturedUrls: string[] = [];
    const upstreamFetch = async (input: string): Promise<Response> => {
      capturedUrls.push(input);
      if (input.includes('binance')) {
        const endMs = Number(new URL(input).searchParams.get('endTime') || Date.now());
        const rows = [
          [endMs - 1_800_000, '47000', '47100', '46900', '47050', '12.5', endMs - 900_001],
          [endMs - 900_000, '47050', '47200', '47000', '47180', '18.2', endMs - 1],
        ];
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (input.includes('dukascopy')) {
        const tsParam = Number(new URL(input).searchParams.get('timestamp') || Date.now());
        // Wednesday timestamps so weekend filter keeps them
        const wedMs = Date.UTC(2025, 5, 4, 10, 0, 0);
        const rows = [
          [wedMs - 3_600_000, 2320.1, 2325.4, 2318.2, 2324.8, 150],
          [Math.min(wedMs, tsParam), 2324.8, 2328.0, 2323.0, 2326.5, 190],
        ];
        return new Response(`cb(${JSON.stringify(rows)})`, { status: 200 });
      }
      return new Response('[]', { status: 200 });
    };

    const targetEndMs = Date.UTC(2025, 5, 4, 12, 0, 0);
    const btcEntry = MOBILE_DEFAULT_SYMBOLS[0];
    const btcHist = await fetchMobileOhlcCandles(
      btcEntry,
      '15m',
      'https://sync.test',
      500,
      async (url, init) =>
        handleWorkerRequest(
          new Request(url, { method: init?.method, headers: init?.headers, body: init?.body }),
          env,
          upstreamFetch,
        ),
      targetEndMs,
    );
    expect(btcHist.source).toBe('cloudflare_proxy');
    expect(btcHist.candles).toHaveLength(2);
    expect(capturedUrls[0]).toContain(`endTime=${targetEndMs}`);

    // Verify 48h D1 hot buffer stayed completely untouched (0 rows written!)
    const rowCount = await d1.prepare('SELECT COUNT(*) AS cnt FROM ohlc_hot_buffer').first<{ cnt: number }>('cnt');
    expect(rowCount).toBe(0);

    // Forex/Gold Dukascopy historical pagination
    const goldEntry = MOBILE_DEFAULT_SYMBOLS.find((s) => s.symbol === 'XAUUSD')!;
    const goldRes = await handleWorkerRequest(
      new Request(
        `https://sync.test/api/market/candles?provider=${goldEntry.provider}&symbol=${goldEntry.symbol}&timeframe=1h&limit=500&endTimeMs=${targetEndMs}`,
      ),
      env,
      upstreamFetch,
    );
    expect(goldRes.status).toBe(200);
    expect(goldRes.headers.get('X-OHLC-Cache')).toBe('HISTORY_EDGE');
    const goldJson = (await goldRes.json()) as { ok: boolean; window: string; candles: unknown[] };
    expect(goldJson.ok).toBe(true);
    expect(goldJson.window).toBe('history');
    expect(goldJson.candles.length).toBeGreaterThanOrEqual(2);
    expect(capturedUrls.some((u) => u.includes('dukascopy') && u.includes(`timestamp=${targetEndMs}`))).toBe(true);
  });

  it('merges prepended older history with exact prependedCount and persists cleanly in web cache', async () => {
    const t0 = 1_700_000_000_000;
    const step = 900_000;
    const existing = Array.from({ length: 50 }, (_, i) => makeBar(t0 + (40 + i) * step, 50_000 + i));
    const olderWithOverlap = Array.from({ length: 50 }, (_, i) => makeBar(t0 + i * step, 49_000 + i));

    const { merged, prependedCount } = mergeAndDedupeCandles(olderWithOverlap, existing);
    expect(prependedCount).toBe(40);
    expect(merged).toHaveLength(90);
    expect(merged[0].openTimeMs).toBe(t0);
    expect(merged[merged.length - 1].openTimeMs).toBe(t0 + 89 * step);

    await saveCachedWebCandles('BINANCE_SPOT:BTCUSDT', '15m', merged);
    const loaded = await loadCachedWebCandles('BINANCE_SPOT:BTCUSDT', '15m');
    expect(loaded).toHaveLength(90);
    expect(loaded[0].openTimeMs).toBe(t0);
  });

  it('renders full Insiderview Desktop Pro layout on wide browser screens and compact Mobile UI on phones', async () => {
    // Stub ResizeObserver & canvas/chart controller fetch for jsdom render check
    class MockResizeObserver {
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
    const nowAligned = Math.floor(Date.now() / 900_000) * 900_000;
    const mockCandles = [
      { openTimeMs: nowAligned - 1_800_000, open: 90000, high: 90500, low: 89800, close: 90150, volume: 110 },
      { openTimeMs: nowAligned - 900_000, open: 90150, high: 90600, low: 90050, close: 90250, volume: 140 },
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/market/candles')) {
        return new Response(JSON.stringify({ ok: true, candles: mockCandles }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, candles: [], quotes: {} }), { status: 200 });
    });

    const { MobileApp } = await import('../mobile/MobileApp');
    const { sharedCloudSyncClient } = await import('../services/cloudSyncClient');
    sharedCloudSyncClient.logout();

    // 0. Unauthenticated mobile user MUST see the full-screen Mobile Login Screen (never direct charts!)
    Object.defineProperty(window, 'innerWidth', { value: 390, writable: true, configurable: true });
    const unauthRender = render(<MobileApp />);
    expect(screen.getByTestId('mobile-auth-screen')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-auth-google-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('web-mobile-header')).not.toBeInTheDocument();
    unauthRender.unmount();

    // Sign in with a valid unexpired JWT to unlock workspace
    const validPayload = btoa(JSON.stringify({ sub: 'u_mob', exp: Math.floor(Date.now() / 1000) + 3600 }));
    sharedCloudSyncClient.adoptSession(`eyJhbGciOiJIUzI1NiJ9.${validPayload}.sig`, {
      id: 'u_mob',
      email: 'mobile@insiderview.app',
      displayName: 'Mobile Trader',
    });

    // 1. Desktop Web (>= 960px)
    Object.defineProperty(window, 'innerWidth', { value: 1440, writable: true, configurable: true });
    const desktopRender = render(<MobileApp />);
    expect(screen.getByTestId('web-desktop-shell')).toBeInTheDocument();
    expect(screen.getByTestId('web-left-drawing-rail')).toBeInTheDocument();
    expect(screen.getByTestId('web-right-dock')).toBeInTheDocument();
    expect(screen.getByTestId('web-load-history-btn')).toBeInTheDocument();
    expect(screen.getByTestId('web-desktop-status-bar')).toBeInTheDocument();

    // Toggle right dock collapse
    fireEvent.click(screen.getByTestId('web-toggle-dock-btn'));
    expect(screen.queryByTestId('web-right-dock')).not.toBeInTheDocument();

    // Toggle theme cleanly
    fireEvent.click(screen.getByTestId('web-theme-toggle-btn'));
    desktopRender.unmount();

    // 2. Mobile Phone (< 960px) when authenticated + 1-tap Sign Out returns to Login Screen
    Object.defineProperty(window, 'innerWidth', { value: 390, writable: true, configurable: true });
    let mobileRender: ReturnType<typeof render>;
    await act(async () => {
      mobileRender = render(<MobileApp />);
    });
    const mobileHeader = screen.getByTestId('web-mobile-header');
    const bottomToolsStrip = screen.getByTestId('mobile-chart-tools-strip');
    expect(mobileHeader).toBeInTheDocument();
    expect(bottomToolsStrip).toBeInTheDocument();
    // Top header must NOT have Indicators or Timeframe (both shifted cleanly to bottom bar!)
    expect(screen.queryByTestId('mobile-indicators-btn')).not.toBeInTheDocument();
    expect(mobileHeader.contains(screen.getByTestId('mobile-timeframe-btn'))).toBe(false);
    expect(bottomToolsStrip.contains(screen.getByTestId('mobile-timeframe-btn'))).toBe(true);
    expect(screen.getByTestId('mobile-chart-type-btn')).toBeInTheDocument();
    // Manual Sync button removed from Mobile — background Auto-Sync always ON
    expect(screen.queryByTestId('mobile-nav-sync')).not.toBeInTheDocument();
    // Verify Bottom Timeframe dropdown includes 8h, 12h & 12M
    fireEvent.click(screen.getByTestId('mobile-timeframe-btn'));
    expect(screen.getByTestId('mobile-tf-opt-8h')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-tf-opt-12h')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-tf-opt-12M')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-tf-opt-8h'));
    expect(screen.getByTestId('mobile-timeframe-btn').textContent).toContain('8h');
    // Verify Bottom Indicators button uses SlidersHorizontal icon (icon-only, no "Indicators" text) & opens menu
    const bottomIndBtn = screen.getByTestId('mobile-nav-indicators');
    expect(bottomToolsStrip.contains(bottomIndBtn)).toBe(true);
    expect(bottomIndBtn.textContent).not.toContain('Indicators');
    expect(bottomIndBtn.querySelector('svg.lucide-sliders-horizontal')).not.toBeNull();
    fireEvent.click(bottomIndBtn);
    expect(screen.getByTestId('mobile-indicators-menu')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-vp-opt-vrvp')).toBeInTheDocument();
    fireEvent.click(bottomIndBtn);

    // Verify Quick Buy / Sell bar is positioned at chart top-left
    const quickTradeBar = await screen.findByTestId('mobile-quick-trade-bar');
    const topLeftStack = quickTradeBar.parentElement as HTMLElement;
    expect(topLeftStack.style.top).toBe('8px');
    expect(topLeftStack.style.left).toBe('10px');
    expect(screen.getByTestId('mobile-quick-sell-btn')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-quick-buy-btn')).toBeInTheDocument();

    // Verify drawing setting bar is hidden initially (no drawing clicked)
    expect(screen.queryByTestId('mobile-selected-drawing-bar')).not.toBeInTheDocument();

    // Double-click chart canvas opens Candle Color Settings modal (Desktop parity)
    fireEvent.doubleClick(screen.getByTestId('mobile-chart-host'), { clientX: 120, clientY: 160 });
    expect(screen.getByTestId('mobile-candle-settings-modal')).toBeInTheDocument();
    const bullInput = screen.getByTestId('mobile-candle-bull-color') as HTMLInputElement;
    fireEvent.change(bullInput, { target: { value: '#22c55e' } });
    expect(bullInput.value.toLowerCase()).toBe('#22c55e');
    fireEvent.click(screen.getByLabelText('Close Candle Settings'));
    expect(screen.queryByTestId('mobile-candle-settings-modal')).not.toBeInTheDocument();

    // Verify Chart Type icon dropdown opens and switches chart type
    fireEvent.click(screen.getByTestId('mobile-chart-type-btn'));
    expect(screen.getByTestId('mobile-ct-opt-heikin-ashi')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-ct-opt-heikin-ashi'));
    expect(screen.getByTestId('mobile-nav-draw')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-nav-alerts')).toBeInTheDocument();
    // VP button removed from bottom chart strip (Volume Profile is accessed from Indicators menu)
    expect(screen.queryByTestId('mobile-nav-vp')).not.toBeInTheDocument();
    expect(screen.getByTestId('mobile-tv-tabbar')).toBeInTheDocument();
    expect(screen.queryByTestId('web-left-drawing-rail')).not.toBeInTheDocument();

    // Verify 3-way instrument ID canonical matching across Desktop, Web & Mobile
    const { isSameInstrumentId } = await import('../services/cloudSyncClient');
    expect(isSameInstrumentId('BINANCE_SPOT:BTCUSDT', 'BINANCE:SPOT:BTCUSDT')).toBe(true);
    expect(isSameInstrumentId('COINDCX_SPOT:ETHUSDT', 'COINDCX:SPOT:ETHUSDT')).toBe(true);
    expect(isSameInstrumentId('BINANCE_FUTURES:BTCUSDT', 'BINANCE:SPOT:BTCUSDT')).toBe(false);

    // Navigate across all 5 TradingView Mobile Pro tabs (Watchlist -> Scanner -> Trade -> Menu -> Chart)
    fireEvent.click(screen.getByTestId('mobile-tab-watchlist'));
    expect(screen.getByTestId('mobile-screen-watchlist')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-wl-row-BINANCE_SPOT:ETHUSDT'));
    expect(screen.getByTestId('web-mobile-header')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-symbol-btn').textContent).toContain('ETHUSDT');

    fireEvent.click(screen.getByTestId('mobile-tab-scanner'));
    expect(screen.getByTestId('mobile-screen-scanner')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mobile-tab-trade'));
    expect(screen.getByTestId('mobile-screen-trade')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mobile-tab-menu'));
    expect(screen.getByTestId('mobile-screen-menu')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-autosync-status').textContent).toContain('Auto-Sync');
    fireEvent.click(screen.getByTestId('mobile-theme-midnight'));

    // Return to Chart & toggle Landscape Fullscreen mode
    fireEvent.click(screen.getByTestId('mobile-tab-chart'));
    fireEvent.click(screen.getByTestId('mobile-header-fullscreen-btn'));
    expect(screen.getByTestId('mobile-fullscreen-controls')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-fullscreen-symbol-btn')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-fullscreen-drawing-rail')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-tv-tabbar')).not.toBeInTheDocument();

    // Selecting a drawing tool from the Fullscreen vertical rail + opening Draw sheet both work in Fullscreen
    fireEvent.click(screen.getByTestId('mobile-fs-tool-trendline'));
    expect(screen.getByText(/Tap chart to place Trend Line/i)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-fullscreen-draw-btn'));
    expect(screen.getByTestId('mobile-sheet-draw')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-fs-tool-cursor'));

    // Fullscreen Symbol Search box opens searchable catalog cleanly
    fireEvent.click(screen.getByTestId('mobile-fullscreen-symbol-btn'));
    expect(screen.getByPlaceholderText(/Search .*scripts/i)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Close Symbol Search'));

    fireEvent.click(screen.getByTestId('mobile-exit-fullscreen-btn'));
    expect(screen.getByTestId('mobile-tv-tabbar')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-fullscreen-drawing-rail')).not.toBeInTheDocument();

    // Header should no longer expose an accidental red Logout button right next to Fullscreen
    expect(screen.queryByTestId('mobile-header-logout-btn')).not.toBeInTheDocument();

    // Sign out safely from the Menu tab
    fireEvent.click(screen.getByTestId('mobile-tab-menu'));
    fireEvent.click(screen.getByTestId('mobile-menu-logout-btn'));
    expect(screen.getByTestId('mobile-auth-screen')).toBeInTheDocument();
    mobileRender!.unmount();
    sharedCloudSyncClient.logout();
  }, 15_000);

  it('supports continuous sub-pixel drawing drag and full drawing style settings (color, width, dashed)', async () => {
    const { MobileDrawingOverlay } = await import('../mobile/MobileDrawingOverlay');
    const { MobileDrawingSettingsModal } = await import('../mobile/MobileSettingsModals');

    const coordinateToPoint = vi.fn((x: number, y: number, _clamp?: boolean, _precise?: boolean) => ({
      timeSec: Math.round(1_700_000_000 + x * 10),
      price: 50_000 - y * 5,
    }));
    const mockCtrl = {
      subscribeAfterPaint: () => () => {},
      subscribeVisibleRangeChange: () => () => {},
      getPlotAreaBounds: () => ({ left: 0, top: 0, width: 320, height: 320 }),
      coordinateToPoint,
      pointToCoordinate: (t: number, p: number) => ({
        x: (t - 1_700_000_000) / 10,
        y: (50_000 - p) / 5,
      }),
      priceToCoordinate: (p: number) => (50_000 - p) / 5,
      timeToCoordinate: (t: number) => (t - 1_700_000_000) / 10,
      setScrollEnabled: vi.fn(),
    };

    const onUpdateDrawing = vi.fn();
    let drawing = {
      id: 'drw_smooth_1',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      tool: 'trendline' as const,
      points: [
        { timeSec: 1_700_001_000, price: 49_500 },
        { timeSec: 1_700_002_000, price: 49_300 },
      ],
      color: '#38BDF8',
      lineWidth: 2 as const,
      lineStyle: 'solid' as const,
      createdAtMs: 1_700_000_000_000,
    };

    const onSelectDrawing = vi.fn();
    const overlayView = render(
      <MobileDrawingOverlay
        controller={mockCtrl as never}
        instrumentId="BINANCE_SPOT:BTCUSDT"
        drawings={[drawing]}
        activeTool="cursor"
        pricePrecision={2}
        selectedDrawingId={drawing.id}
        onAddDrawing={vi.fn()}
        onUpdateDrawing={(next) => {
          drawing = { ...next, lineWidth: next.lineWidth ?? 2, lineStyle: next.lineStyle ?? 'solid' } as typeof drawing;
          onUpdateDrawing(next);
        }}
        onSelectDrawing={onSelectDrawing}
      />,
    );

    const handle0 = screen.getByTestId(`drawing-handle-${drawing.id}-0`);
    const downEv = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, clientY: 50 });
    Object.defineProperty(downEv, 'pointerId', { value: 7 });
    fireEvent(handle0, downEv);

    const moveEv = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 145, clientY: 70 });
    Object.defineProperty(moveEv, 'pointerId', { value: 7 });
    fireEvent(window, moveEv);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    const upEv = new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 145, clientY: 70 });
    Object.defineProperty(upEv, 'pointerId', { value: 7 });
    fireEvent(window, upEv);
    expect(coordinateToPoint).toHaveBeenCalledWith(145, 120, true, true);
    expect(onUpdateDrawing).toHaveBeenCalledTimes(1);
    overlayView.unmount();

    // Verify committing a new drawing does NOT auto-select / auto-open setting box (only clicking a drawing opens it)
    const onAddNew = vi.fn();
    const onSelectAfterAdd = vi.fn();
    const drawModeView = render(
      <MobileDrawingOverlay
        controller={mockCtrl as never}
        instrumentId="BINANCE_SPOT:BTCUSDT"
        drawings={[]}
        activeTool="hline"
        pricePrecision={2}
        selectedDrawingId={null}
        onAddDrawing={onAddNew}
        onSelectDrawing={onSelectAfterAdd}
      />,
    );
    const svgOverlay = screen.getByTestId('mobile-drawing-overlay');
    fireEvent(svgOverlay, new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 120, clientY: 90 }));
    expect(onAddNew).toHaveBeenCalledTimes(1);
    expect(onSelectAfterAdd).toHaveBeenCalledWith(null);
    drawModeView.unmount();

    const palette = {
      bg: '#0B0F19',
      surface: '#131722',
      surfaceAlt: '#1A2030',
      inputBg: '#0B0F19',
      border: '#1E2536',
      borderStrong: '#2A3245',
      text: '#E5E7EB',
      textStrong: '#F8FAFC',
      muted: '#94A3B8',
      accent: '#2962FF',
      accentSoft: 'rgba(41, 98, 255, 0.18)',
      accentText: '#93C5FD',
      green: '#26A69A',
      red: '#EF5350',
    };
    const onSettingsUpdate = vi.fn();
    const onBackdropClose = vi.fn();
    const settingsView = render(
      <MobileDrawingSettingsModal
        open={true}
        drawing={drawing}
        palette={palette}
        onUpdate={onSettingsUpdate}
        onDelete={vi.fn()}
        onClose={vi.fn()}
        onBackdropClose={onBackdropClose}
      />,
    );
    const modalEl = screen.getByTestId('mobile-drawing-settings-modal');
    expect(modalEl).toBeInTheDocument();
    // Clicking Line selector opens thickness dropdown (1px - 4px)
    expect(screen.queryByTestId('mobile-drawing-settings-width-dropdown')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-drawing-line-width-trigger'));
    expect(screen.getByTestId('mobile-drawing-settings-width-dropdown')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-drawing-style-dashed').textContent?.trim()).toBe('');
    fireEvent.change(screen.getByTestId('mobile-drawing-color-input'), { target: { value: '#f59e0b' } });
    fireEvent.click(screen.getByTestId('mobile-drawing-width-4'));
    expect(screen.queryByTestId('mobile-drawing-settings-width-dropdown')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-drawing-style-dashed'));
    expect(onSettingsUpdate).toHaveBeenCalledWith(expect.objectContaining({ color: '#f59e0b' }));
    expect(onSettingsUpdate).toHaveBeenCalledWith(expect.objectContaining({ lineWidth: 4 }));
    expect(onSettingsUpdate).toHaveBeenCalledWith(expect.objectContaining({ lineStyle: 'dashed' }));
    // Tapping chart backdrop closes both settings modal and drawing selection
    fireEvent(modalEl, new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    expect(onBackdropClose).toHaveBeenCalledTimes(1);
    settingsView.unmount();
  });

  it('shows icon-only drawing settings ONLY when a drawing is clicked and hides immediately on chart click', async () => {
    class MockResizeObserver {
      private cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element) {
        this.cb(
          [{ target, contentRect: { width: 390, height: 520 } as DOMRectReadOnly } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
      }
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    const nowAligned = Math.floor(Date.now() / 900_000) * 900_000;
    const mockCandles = [
      { openTimeMs: nowAligned - 1_800_000, open: 90000, high: 90500, low: 89800, close: 90150, volume: 110 },
      { openTimeMs: nowAligned - 900_000, open: 90150, high: 90600, low: 90050, close: 90250, volume: 140 },
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/market/candles')) {
        return new Response(JSON.stringify({ ok: true, candles: mockCandles }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, candles: [], quotes: {} }), { status: 200 });
    });

    const seededDrawing = {
      id: 'drw_hray_test_1',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      tool: 'hray',
      points: [{ timeSec: Math.floor((nowAligned - 900_000) / 1000), price: 90400 }],
      color: '#38BDF8',
      lineWidth: 2,
      lineStyle: 'solid',
      createdAtMs: nowAligned,
      updatedAtMs: nowAligned,
    };
    const storeMap = new Map<string, string>();
    const mockStorage: Storage = {
      get length() {
        return storeMap.size;
      },
      clear: () => storeMap.clear(),
      getItem: (k: string) => storeMap.get(k) ?? null,
      key: (i: number) => Array.from(storeMap.keys())[i] ?? null,
      removeItem: (k: string) => {
        storeMap.delete(k);
      },
      setItem: (k: string, v: string) => {
        storeMap.set(k, String(v));
      },
    };
    vi.stubGlobal('localStorage', mockStorage);
    mockStorage.setItem(
      'insiderview_mobile_workspace_v1',
      JSON.stringify({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timeframe: '15m',
        drawings: [seededDrawing],
      }),
    );

    const { MobileApp } = await import('../mobile/MobileApp');
    const { sharedCloudSyncClient } = await import('../services/cloudSyncClient');
    const validPayload = btoa(JSON.stringify({ sub: 'u_drw', exp: Math.floor(Date.now() / 1000) + 3600 }));
    sharedCloudSyncClient.adoptSession(`eyJhbGciOiJIUzI1NiJ9.${validPayload}.sig`, {
      id: 'u_drw',
      email: 'drw@insiderview.app',
      displayName: 'Drawing Trader',
    });

    Object.defineProperty(window, 'innerWidth', { value: 390, writable: true, configurable: true });
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<MobileApp />);
    });

    // Wait for candles + top-left quick buy/sell bar to hydrate
    await screen.findByTestId('mobile-quick-trade-bar');

    // Setting bar MUST NOT be shown initially before clicking a drawing
    expect(screen.queryByTestId('mobile-selected-drawing-bar')).not.toBeInTheDocument();

    // Find the rendered hline hit target inside MobileDrawingOverlay and click it
    const overlay = screen.getByTestId('mobile-drawing-overlay');
    const hitLine = overlay.querySelector('line[stroke="transparent"]');
    expect(hitLine).not.toBeNull();
    fireEvent(hitLine!, new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 140, clientY: 160 }));

    // Setting bar appears and MUST BE 100% ICON-ONLY (no text labels like "Settings" or "Done")
    const settingBar = screen.getByTestId('mobile-selected-drawing-bar');
    expect(settingBar).toBeInTheDocument();
    expect(settingBar.textContent?.trim()).toBe('');
    expect(screen.getByTestId('mobile-drawing-quick-color-btn')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-drawing-quick-width-btn')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-drawing-quick-style-btn')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-drawing-settings-btn')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-drawing-alert-btn')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-drawing-lock-btn')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-drawing-delete-btn')).toBeInTheDocument();

    // Tapping the Line icon opens the thickness dropdown (1px - 4px) and lets user choose thickness directly
    expect(screen.queryByTestId('mobile-drawing-width-dropdown')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-drawing-quick-width-btn'));
    expect(screen.getByTestId('mobile-drawing-width-dropdown')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-drawing-quick-width-opt-4'));
    expect(screen.queryByTestId('mobile-drawing-width-dropdown')).not.toBeInTheDocument();
    expect(screen.getByTestId('mobile-drawing-quick-width-btn').getAttribute('title')).toContain('4px');

    // Tapping the Template icon opens TradingView-style Templates dropdown to save & 1-click apply
    expect(screen.getByTestId('mobile-drawing-template-btn')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-drawing-template-btn'));
    expect(screen.getByTestId('mobile-drawing-template-dropdown')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-drawing-tpl-save-toggle'));
    fireEvent.change(screen.getByTestId('mobile-drawing-tpl-save-input'), { target: { value: 'knl' } });
    fireEvent.click(screen.getByTestId('mobile-drawing-tpl-save-confirm'));
    const savedMobileTplBtn = screen.getByRole('menuitem', { name: 'knl' });
    expect(savedMobileTplBtn).toBeInTheDocument();
    // Reset to default (2px), then 1-click apply "knl" to restore 4px!
    fireEvent.click(screen.getByTestId('mobile-drawing-tpl-apply-default'));
    expect(screen.getByTestId('mobile-drawing-quick-width-btn').getAttribute('title')).toContain('2px');
    fireEvent.click(screen.getByTestId('mobile-drawing-template-btn'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'knl' }));
    expect(screen.getByTestId('mobile-drawing-quick-width-btn').getAttribute('title')).toContain('4px');

    // Open Horizontal Ray Alert modal via Bell icon & verify smart default Crossing Up (90400 > 90250)
    fireEvent.click(screen.getByTestId('mobile-drawing-alert-btn'));
    expect(screen.getByTestId('mobile-drawing-alert-modal')).toBeInTheDocument();
    const condSelect = screen.getByTestId('mobile-drawing-alert-condition') as HTMLSelectElement;
    expect(condSelect.value).toBe('crossing_up');
    fireEvent.change(screen.getByTestId('mobile-drawing-alert-message'), { target: { value: 'Ray Breakout' } });
    fireEvent.click(screen.getByTestId('mobile-drawing-alert-mode-every_time'));
    fireEvent.click(screen.getByTestId('mobile-drawing-alert-save-btn'));

    // Modal closes and amber Bell badge appears directly on the Horizontal Ray on chart!
    expect(screen.queryByTestId('mobile-drawing-alert-modal')).not.toBeInTheDocument();
    expect(screen.getByTestId('drawing-alert-badge-drw_hray_test_1')).toBeInTheDocument();

    // Clicking empty chart immediately hides the setting bar!
    const chartHost = screen.getByTestId('mobile-chart-host');
    fireEvent(chartHost, new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 80, clientY: 80 }));
    expect(screen.queryByTestId('mobile-selected-drawing-bar')).not.toBeInTheDocument();

    // Verify Desktop-style live candle countdown badge includes live seconds & pins flush to right corner
    const countdownBadge = screen.queryByTestId('mobile-candle-countdown');
    if (countdownBadge) {
      expect(countdownBadge.textContent || '').toMatch(/\d{2}:\d{2}/);
      expect(countdownBadge.style.right).toBe('0px');
    }

    // Verify jump-to-current-price arrow is hidden when at latest candle
    expect(screen.queryByTestId('mobile-jump-to-latest-btn')).not.toBeInTheDocument();

    // Going offline MUST show "No internet connection" banner AND pause/hide candle closure countdown!
    expect(screen.queryByTestId('mobile-offline-banner')).not.toBeInTheDocument();
    await act(async () => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByTestId('mobile-offline-banner')).toHaveTextContent(/No internet connection/i);
    expect(screen.queryByTestId('mobile-candle-countdown')).not.toBeInTheDocument();
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.queryByTestId('mobile-offline-banner')).not.toBeInTheDocument();

    // Clean up
    view!.unmount();
    mockStorage.removeItem('insiderview_mobile_workspace_v1');
    vi.unstubAllGlobals();
    sharedCloudSyncClient.logout();
  });
});
