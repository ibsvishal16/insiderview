import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ObjectTreePanel } from '../components/layout/ObjectTreePanel';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { MobileOptionStrikeSheet } from '../mobile/MobileOptionStrikeSheet';
import { MobileDrawingSettingsModal } from '../mobile/MobileSettingsModals';
import {
  DEFAULT_GLOBAL_USD_BALANCE,
  DEFAULT_NSE_INR_BALANCE,
  PAPER_ACCOUNT_META,
  createDefaultPaperWallets,
  getPaperAccountCurrency,
  normalizePaperWalletsRecord,
} from '../services/trading/DualPaperAccounts';
import { useAppStore } from '../store/useAppStore';
import type { ChartDrawingObject } from '../chart-engine/drawing-tools';
import type { MobilePalette } from '../mobile/MobileScreens';

const TEST_PALETTE: MobilePalette = {
  bg: '#0B0F19',
  surface: '#111827',
  surfaceAlt: '#161F33',
  border: '#1F2937',
  borderStrong: '#334155',
  text: '#E2E8F0',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#2962FF',
  accentSoft: 'rgba(41,98,255,0.18)',
  accentText: '#60A5FA',
  inputBg: '#0F172A',
  legendBg: 'rgba(11,15,25,0.85)',
  green: '#10B981',
  red: '#EF4444',
};

function makeDrawing(id: string, instrumentId: string, tool: ChartDrawingObject['tool'], price: number): ChartDrawingObject {
  return {
    id,
    instrumentId,
    tool,
    points: [
      { timeSec: 1_760_000_000, price },
      { timeSec: 1_760_003_600, price: price + 50 },
    ],
    color: '#38BDF8',
    lineWidth: 2,
    lineStyle: 'solid',
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
  };
}

function installMemoryStorage() {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
  Object.defineProperty(window, 'localStorage', { value: storage, writable: true, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, writable: true, configurable: true });
  return storage;
}

describe('Object Tree (Desktop + Web + Mobile), CoinDCX INR, Mobile Buy/Sell Hide & Draggable Tool Settings', () => {
  beforeEach(() => {
    installMemoryStorage();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage?.clear?.();
  });

  it('switches CoinDCX paper wallet, metadata, legacy migration, and Option Strike Sheet from USD ($) to INR (₹)', () => {
    expect(PAPER_ACCOUNT_META.coindcx_usd.currency).toBe('INR');
    expect(PAPER_ACCOUNT_META.coindcx_usd.shortLabel).toBe('CoinDCX (₹)');
    expect(PAPER_ACCOUNT_META.coindcx_usd.defaultBalance).toBe(DEFAULT_NSE_INR_BALANCE);
    expect(getPaperAccountCurrency('coindcx_usd')).toBe('INR');
    expect(getPaperAccountCurrency('nse_inr')).toBe('INR');
    expect(getPaperAccountCurrency('exness_usd')).toBe('USD');
    expect(getPaperAccountCurrency('binance_usd')).toBe('USD');

    const wallets = createDefaultPaperWallets();
    expect(wallets.coindcx_usd.currency).toBe('INR');
    expect(wallets.coindcx_usd.balance).toBe(DEFAULT_NSE_INR_BALANCE);

    // Untouched legacy $100,000 CoinDCX USD wallet cleanly upgrades to ₹5,00,000 INR
    const migrated = normalizePaperWalletsRecord({
      coindcx_usd: {
        id: 'coindcx_usd',
        currency: 'USD',
        initialBalance: DEFAULT_GLOBAL_USD_BALANCE,
        balance: DEFAULT_GLOBAL_USD_BALANCE,
        updatedAtMs: 123,
      },
    });
    expect(migrated.coindcx_usd.currency).toBe('INR');
    expect(migrated.coindcx_usd.balance).toBe(DEFAULT_NSE_INR_BALANCE);

    // Custom traded CoinDCX balance is preserved while switching currency to INR
    const preserved = normalizePaperWalletsRecord({
      coindcx_usd: {
        id: 'coindcx_usd',
        currency: 'USD',
        initialBalance: DEFAULT_GLOBAL_USD_BALANCE,
        balance: 245_000,
        updatedAtMs: 456,
      },
    });
    expect(preserved.coindcx_usd.currency).toBe('INR');
    expect(preserved.coindcx_usd.balance).toBe(245_000);

    // CoinDCX Option Strike Sheet displays margin & buy cost in ₹ (INR), not $
    const { container } = render(
      <MobileOptionStrikeSheet
        palette={TEST_PALETTE}
        provider="COINDCX"
        underlying="BTC"
        spotPrice={95000}
        isLiveMarket
        row={{
          strike: 95000,
          isAtm: true,
          distanceFromSpotPct: 0,
          call: {
            symbol: 'BTC-95000-C',
            strike: 95000,
            side: 'CALL',
            expiry: '18DEC2026',
            dte: 3,
            ltp: 1250,
            bid: 1245,
            ask: 1255,
            iv: 52,
            delta: 0.51,
            theta: -45,
            gamma: 0.0001,
            vega: 120,
            oi: 500,
            oiChange: 25,
            oiChangePct: 5,
            volume: 300,
            isItm: false,
          },
          put: {
            symbol: 'BTC-95000-P',
            strike: 95000,
            side: 'PUT',
            expiry: '18DEC2026',
            dte: 3,
            ltp: 1180,
            bid: 1175,
            ask: 1185,
            iv: 53,
            delta: -0.49,
            theta: -43,
            gamma: 0.0001,
            vega: 120,
            oi: 480,
            oiChange: 15,
            oiChangePct: 3,
            volume: 280,
            isItm: false,
          },
        }}
        initialSide="CALL"
        hapticsEnabled={false}
        onClose={vi.fn()}
        onOpenStrikeChart={vi.fn()}
        onOpenUnderlyingChart={vi.fn()}
        onPlacePaperOrder={vi.fn()}
        onCreateStrikeAlert={vi.fn()}
        onToggleFavorite={vi.fn()}
      />,
    );
    // CoinDCX USD-quoted option ($1,250) displays quote in $ and FX-converted INR buy margin ($1,250 * 84.5 = ₹1,05,625.00)
    expect(container.textContent).toContain('$1250.00');
    expect(container.textContent).toContain('₹1,05,625.00');
  });

  it('renders Desktop Object Tree inside RightMarketDock and lists, locks, toggles visibility, and deletes drawings across charts', () => {
    const d1 = makeDrawing('drw_btc_1', 'BINANCE:SPOT:BTCUSDT', 'trendline', 90000);
    const d2 = makeDrawing('drw_eth_2', 'BINANCE:SPOT:ETHUSDT', 'hline', 3200);
    act(() => {
      useAppStore.getState().setRightDockTab('objects');
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        drawings: [d1, d2],
        selectedDrawingId: null,
      });
    });

    const { unmount } = render(<RightMarketDock />);
    expect(screen.getByTestId('right-dock-tab-objects')).toBeInTheDocument();
    expect(screen.getByTestId('desktop-object-tree-panel')).toBeInTheDocument();
    expect(screen.getByTestId('desktop-object-tree-drawing-drw_btc_1')).toBeInTheDocument();
    expect(screen.queryByTestId('desktop-object-tree-drawing-drw_eth_2')).not.toBeInTheDocument();

    // Switch to All Charts -> both drawings appear
    fireEvent.click(screen.getByTestId('object-tree-scope-all'));
    expect(screen.getByTestId('desktop-object-tree-drawing-drw_btc_1')).toBeInTheDocument();
    expect(screen.getByTestId('desktop-object-tree-drawing-drw_eth_2')).toBeInTheDocument();

    // Toggle lock & visibility on drw_btc_1
    fireEvent.click(screen.getByTestId('desktop-object-tree-lock-drw_btc_1'));
    expect(useAppStore.getState().drawings.find((d) => d.id === 'drw_btc_1')?.locked).toBe(true);

    fireEvent.click(screen.getByTestId('desktop-object-tree-visible-drw_btc_1'));
    expect(useAppStore.getState().drawings.find((d) => d.id === 'drw_btc_1')?.visible).toBe(false);

    // Delete single drawing drw_eth_2 from Object Tree
    fireEvent.click(screen.getByTestId('desktop-object-tree-delete-drw_eth_2'));
    expect(useAppStore.getState().drawings.map((d) => d.id)).toEqual(['drw_btc_1']);

    // Clear remaining drawings from Object Tree
    fireEvent.click(screen.getByTestId('object-tree-clear-all'));
    expect(useAppStore.getState().drawings).toHaveLength(0);
    unmount();

    // Standalone ObjectTreePanel smoke test
    const solo = render(<ObjectTreePanel />);
    expect(screen.getByTestId('object-tree-empty-drawings')).toBeInTheDocument();
    solo.unmount();
  });

  it('makes MobileDrawingSettingsModal movable via touch/pointer drag on its top drag handle', () => {
    const drawing = makeDrawing('drw_modal_1', 'BINANCE_SPOT:BTCUSDT', 'trendline', 91000);
    render(
      <MobileDrawingSettingsModal
        open
        drawing={drawing}
        palette={TEST_PALETTE}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const handle = screen.getByTestId('mobile-drawing-settings-drag-handle');
    const sheet = screen.getByTestId('mobile-drawing-settings-sheet');
    expect(sheet.style.transform).toContain('translate3d(0px, 0px, 0)');

    fireEvent.touchStart(handle, { touches: [{ clientX: 200, clientY: 500 }] });
    fireEvent.touchMove(handle, { touches: [{ clientX: 240, clientY: 420 }] });
    fireEvent.touchEnd(handle);

    expect(sheet.style.transform).toContain('translate3d(40px, -80px, 0)');
  });

  it('supports Object Tree on Mobile & Web, Bottom Buy/Sell Hide + Restore, and Touch-Movable Drawing Bar in MobileApp', async () => {
    const nowAligned = Math.floor(Date.now() / 900_000) * 900_000;
    const mockCandles = [
      { openTimeMs: nowAligned - 1_800_000, open: 810, high: 830, low: 800, close: 815, volume: 120 },
      { openTimeMs: nowAligned - 900_000, open: 815, high: 840, low: 810, close: 825, volume: 150 },
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/market/candles')) {
        return new Response(JSON.stringify({ ok: true, candles: mockCandles }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, candles: [], quotes: {} }), { status: 200 });
    });

    const optInstrumentId = 'NSE_OPT:BANKNIFTY:29DEC2026:64300:PE';
    const seededWorkspace = {
      instrumentId: optInstrumentId,
      timeframe: '15m',
      chartType: 'candlestick',
      theme: 'dark',
      drawings: [
        makeDrawing('mob_drw_1', optInstrumentId, 'hray', 820),
        makeDrawing('mob_drw_other', 'BINANCE_SPOT:BTCUSDT', 'trendline', 94000),
      ],
      indicators: [],
      alerts: [],
      paperEquity: DEFAULT_NSE_INR_BALANCE,
      paperWallets: createDefaultPaperWallets(),
      activePaperAccountId: 'nse_inr',
      paperAccountsUpdatedAtMs: 1,
      paperPositions: [],
      closedTrades: [],
      customOptionSymbols: [
        {
          id: optInstrumentId,
          symbol: 'BANKNIFTY 29 DEC 64300 PE',
          displayName: 'BANKNIFTY 29 DEC 64300 PUT (Lot 30)',
          provider: 'NSE',
          productType: 'OPTIONS',
          category: 'INDIAN',
          pricePrecision: 2,
          pipSize: 0.05,
          optionMeta: {
            provider: 'NSE',
            underlying: 'BANKNIFTY',
            expiry: '29DEC2026',
            expiryFormatted: '29 DEC 2026',
            strike: 64300,
            side: 'PUT',
            lotSize: 30,
            ltp: 825,
            iv: 18,
          },
        },
      ],
      favorites: [],
      favoritesUpdatedAtMs: 0,
      showMobileVolumeProfile: false,
      vpConfig: { vrvp: false, svp: false, pvp: false, vdp: false, developingLevels: false, tpo: false },
      showMobileQuickTrade: true,
      showMobileBottomTradeBar: true,
      hapticsEnabled: false,
    };
    localStorage.setItem('insiderview_mobile_workspace_v1', JSON.stringify(seededWorkspace));

    const { MobileApp } = await import('../mobile/MobileApp');
    const { sharedCloudSyncClient } = await import('../services/cloudSyncClient');
    const validPayload = btoa(JSON.stringify({ sub: 'u_ux', exp: Math.floor(Date.now() / 1000) + 3600 }));
    sharedCloudSyncClient.adoptSession(`eyJhbGciOiJIUzI1NiJ9.${validPayload}.sig`, {
      id: 'u_ux',
      email: 'ux@insiderview.app',
      displayName: 'UX Tester',
    });

    // 1. Mobile portrait viewport
    Object.defineProperty(window, 'innerWidth', { value: 390, writable: true, configurable: true });
    let mobileView!: ReturnType<typeof render>;
    await act(async () => {
      mobileView = render(<MobileApp />);
    });

    // Bottom Option Buy/Sell bar is REMOVED; Top Quick Buy/Sell bar is ALWAYS FIXED (no hide button!)
    expect(screen.queryByTestId('mobile-dhan-option-trade-bar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-dhan-hide-trade-bar-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-quick-trade-hide-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-nav-vp')).not.toBeInTheDocument();

    // Chart Type button is now in the bottom tools strip alongside Timeframe, Indicators, Draw, Objects, Alerts
    const toolsStrip = screen.getByTestId('mobile-chart-tools-strip');
    expect(toolsStrip.querySelector('[data-testid="mobile-chart-type-btn"]')).toBeTruthy();

    // Top Quick Buy/Sell bar displays symbol-aware lot size (NSE BANKNIFTY Option = 1L / 30 qty) & MT5 Limit button
    const quickBar = screen.getByTestId('mobile-quick-trade-bar');
    expect(quickBar.textContent).toContain('1L (30)');
    expect(screen.getByTestId('mobile-quick-lot-unit').textContent).toContain('NSE (₹)');
    fireEvent.click(screen.getByTestId('mobile-quick-lot-plus'));
    expect(quickBar.textContent).toContain('2L (60)');

    // Collapsing top Buy/Sell bar right on the chart hides full bar & shows compact B/S expand pill, then restores in 1 tap!
    fireEvent.click(screen.getByTestId('mobile-quick-trade-collapse-btn'));
    expect(screen.queryByTestId('mobile-quick-trade-bar')).not.toBeInTheDocument();
    expect(screen.getByTestId('mobile-quick-trade-expand-btn')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-quick-trade-expand-btn'));
    expect(screen.getByTestId('mobile-quick-trade-bar')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-quick-trade-expand-btn')).not.toBeInTheDocument();

    // Tapping MT5 LIMIT SL·TP plots Entry + SL + TP lines BEFORE placing the order!
    fireEvent.click(screen.getByTestId('mobile-order-line-btn'));
    expect(screen.getByTestId('mobile-order-lines-overlay')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-order-line-draft-entry')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-order-line-draft-sl')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-order-line-draft-tp')).toBeInTheDocument();

    // Confirming places the Limit order cleanly & closes draft planner
    fireEvent.click(screen.getByTestId('mobile-order-line-confirm-btn'));
    expect(screen.queryByTestId('mobile-order-line-draft-entry')).not.toBeInTheDocument();

    // Open Mobile Object Tree bottom sheet from bottom chart tools strip
    fireEvent.click(screen.getByTestId('mobile-nav-objects'));
    expect(screen.getByTestId('mobile-sheet-objects')).toBeInTheDocument();
    expect(screen.getByTestId('object-tree-drawing-mob_drw_1')).toBeInTheDocument();

    // Switch to All Charts -> sees drawing from BTCUSDT too, and deletes it!
    fireEvent.click(screen.getByTestId('mobile-object-tree-scope-all'));
    expect(screen.getByTestId('object-tree-drawing-mob_drw_other')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('object-tree-delete-mob_drw_other'));
    expect(screen.queryByTestId('object-tree-drawing-mob_drw_other')).not.toBeInTheDocument();

    // Select mob_drw_1 from Object Tree -> closes sheet and opens floating touch-movable drawing bar!
    fireEvent.click(screen.getByTestId('object-tree-drawing-mob_drw_1'));
    const floatingBar = screen.getByTestId('mobile-selected-drawing-bar');
    const barHandle = screen.getByTestId('mobile-drawing-bar-drag-handle');
    fireEvent.touchStart(barHandle, { touches: [{ clientX: 100, clientY: 200 }] });
    fireEvent.touchMove(barHandle, { touches: [{ clientX: 165, clientY: 260 }] });
    fireEvent.touchEnd(barHandle);
    expect(floatingBar.style.left).toBe('81px');
    expect(floatingBar.style.top).toBe('180px');

    mobileView.unmount();

    // 2. Desktop Web viewport -> Objects tab lists and deletes remaining drawing
    Object.defineProperty(window, 'innerWidth', { value: 1440, writable: true, configurable: true });
    let webView!: ReturnType<typeof render>;
    await act(async () => {
      webView = render(<MobileApp />);
    });
    const objectsBtn = screen.getByRole('button', { name: /objects/i });
    fireEvent.click(objectsBtn);
    expect(screen.getByTestId('object-tree-panel-body')).toBeInTheDocument();
    expect(screen.getByTestId('object-tree-drawing-mob_drw_1')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('object-tree-delete-mob_drw_1'));
    expect(screen.queryByTestId('object-tree-drawing-mob_drw_1')).not.toBeInTheDocument();
    webView.unmount();
  });
});
