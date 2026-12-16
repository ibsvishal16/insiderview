import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  DEFAULT_GLOBAL_USD_BALANCE,
  DEFAULT_NSE_INR_BALANCE,
  buildMobileOptionInstrumentId,
  buildOptionMarketDepth,
  calculateIndianBrokerMargin,
  createDefaultPaperWallets,
  formatIndianOptionContractTitle,
  formatPaperCurrency,
  getIndianLotSize,
  parseMobileOptionInstrumentId,
  resolvePaperAccountIdForInstrument,
} from '../services/trading/DualPaperAccounts';
import {
  MobileOptionChainScreen,
  clearMobileOptionChainCache,
  resolveMobileOptionContext,
} from '../mobile/MobileOptionChainScreen';
import {
  buildMobileOptionSymbolEntry,
  fetchMobileOhlcCandles,
} from '../mobile/mobileMarketFeed';
import { MobileTradeAlertsScreen, type MobilePalette } from '../mobile/MobileScreens';
import { useAppStore } from '../store/useAppStore';
import {
  applyMergedCloudSnapshotToDesktopStore,
  buildDesktopSyncSnapshot,
} from '../components/settings/CloudSyncModal';

const TEST_PALETTE: MobilePalette = {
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
  legendBg: 'rgba(11, 15, 25, 0.85)',
};

const MOCK_BANKNIFTY_CHAIN = {
  ok: true,
  underlying: 'BANKNIFTY',
  provider: 'NSE',
  exchange: 'NSE',
  spotPrice: 64150.5,
  spotChange24hPct: 0.48,
  status: 'LIVE',
  statusReason: null,
  availableExpiries: ['29DEC2026'],
  availableExpiriesMeta: [{ code: '29DEC2026', formatted: '29 Dec 2026', dte: 14 }],
  selectedExpiry: '29DEC2026',
  dte: 14,
  totalCallOi: 2_850_000,
  totalPutOi: 2_610_000,
  pcrRatio: 0.92,
  maxPainStrike: 64000,
  contractMultiplier: 30,
  quoteCurrency: 'INR',
  updatedAtMs: Date.now(),
  strikes: [
    {
      strike: 64300,
      isAtm: true,
      distanceFromSpotPct: 0.23,
      call: {
        symbol: 'BANKNIFTY 29DEC2026 64300 CE',
        strike: 64300,
        side: 'CALL',
        expiry: '29DEC2026',
        expiryDateFormatted: '29 Dec 2026',
        dte: 14,
        ltp: 540.25,
        bid: 539.5,
        ask: 541.0,
        iv: 14.8,
        delta: 0.48,
        theta: -13.4,
        gamma: 0.0004,
        vega: 18.6,
        oi: 1_240_000,
        oiChange: 85_000,
        oiChangePct: 7.3,
        volume: 610_000,
        isItm: false,
      },
      put: {
        symbol: 'BANKNIFTY 29DEC2026 64300 PE',
        strike: 64300,
        side: 'PUT',
        expiry: '29DEC2026',
        expiryDateFormatted: '29 Dec 2026',
        dte: 14,
        ltp: 815.2,
        bid: 814.5,
        ask: 816.2,
        iv: 15.6,
        delta: -0.52,
        theta: -14.2,
        gamma: 0.0004,
        vega: 18.9,
        oi: 1_450_000,
        oiChange: 120_000,
        oiChangePct: 9.0,
        volume: 740_000,
        isItm: true,
      },
    },
  ],
};

describe('DualPaperAccounts Engine & Indian Option Utilities', () => {
  it('routes every broker instrument strictly to its own wallet (NSE, Exness, CoinDCX, Binance)', () => {
    expect(resolvePaperAccountIdForInstrument({ instrumentId: 'NSE_OPT:BANKNIFTY:29DEC2026:64300:PE' })).toBe('nse_inr');
    expect(resolvePaperAccountIdForInstrument({ instrumentId: 'FYERS:STOCK:RELIANCE', provider: 'FYERS' })).toBe('nse_inr');
    expect(resolvePaperAccountIdForInstrument({ symbol: 'NIFTY 26000 CE' })).toBe('nse_inr');
    expect(resolvePaperAccountIdForInstrument({ instrumentId: 'EXNESS:FOREX:XAUUSD', provider: 'EXNESS_API' })).toBe('exness_usd');
    expect(resolvePaperAccountIdForInstrument({ instrumentId: 'COINDCX_SPOT:BTCUSDT', provider: 'COINDCX_SPOT' })).toBe('coindcx_usd');
    expect(resolvePaperAccountIdForInstrument({ instrumentId: 'COINDCX_OPT:BTC:18DEC2026:95000:CE' })).toBe('coindcx_usd');
    expect(resolvePaperAccountIdForInstrument({ instrumentId: 'BINANCE_SPOT:BTCUSDT', provider: 'BINANCE_SPOT' })).toBe('binance_usd');
    expect(resolvePaperAccountIdForInstrument({ instrumentId: 'BINANCE_FUTURES:SOLUSDT', provider: 'BINANCE_FUTURES' })).toBe('binance_usd');
  });

  it('computes accurate Indian lot sizes, Option Buy vs Sell INR margin, and 5-level Market Depth', () => {
    expect(getIndianLotSize('NIFTY')).toBe(75);
    expect(getIndianLotSize('BANKNIFTY')).toBe(30);
    expect(getIndianLotSize('FINNIFTY')).toBe(65);
    expect(getIndianLotSize('MIDCPNIFTY')).toBe(120);

    const buyMargin = calculateIndianBrokerMargin({
      side: 'LONG',
      price: 815.2,
      lots: 1,
      lotSize: 30,
      isOption: true,
      strike: 64300,
    });
    const sellMargin = calculateIndianBrokerMargin({
      side: 'SHORT',
      price: 815.2,
      lots: 1,
      lotSize: 30,
      isOption: true,
      strike: 64300,
    });
    expect(buyMargin).toBeCloseTo(815.2 * 30, 2);
    expect(sellMargin).toBeGreaterThan(buyMargin);

    const depth = buildOptionMarketDepth({
      ltp: 815.2,
      bid: 814.5,
      ask: 816.2,
      oi: 1_450_000,
      volume: 740_000,
      lotSize: 30,
      iv: 15.6,
      strike: 64300,
    });
    expect(depth.bids).toHaveLength(5);
    expect(depth.asks).toHaveLength(5);
    expect(depth.bidPct + depth.askPct).toBeCloseTo(100, 1);
    expect(depth.isEstimatedDepth).toBe(true);
    expect(depth.high).toBeGreaterThanOrEqual(depth.low);
  });

  it('round-trips mobile option instrument IDs and formats titles & currencies', () => {
    const id = buildMobileOptionInstrumentId({
      underlying: 'BANKNIFTY',
      expiry: '29DEC2026',
      strike: 64300,
      side: 'PUT',
    });
    expect(id).toBe('NSE_OPT:BANKNIFTY:29DEC2026:64300:PE');
    const parsed = parseMobileOptionInstrumentId(id);
    expect(parsed).toEqual({
      provider: 'NSE',
      underlying: 'BANKNIFTY',
      expiry: '29DEC2026',
      strike: 64300,
      side: 'PUT',
    });

    const cdxId = buildMobileOptionInstrumentId({
      provider: 'COINDCX',
      underlying: 'BTC',
      expiry: '18DEC2026',
      strike: 95000,
      side: 'CALL',
    });
    expect(cdxId).toBe('COINDCX_OPT:BTC:18DEC2026:95000:CE');
    expect(parseMobileOptionInstrumentId(cdxId)).toEqual({
      provider: 'COINDCX',
      underlying: 'BTC',
      expiry: '18DEC2026',
      strike: 95000,
      side: 'CALL',
    });
    expect(resolvePaperAccountIdForInstrument({ instrumentId: cdxId })).toBe('coindcx_usd');

    const cdxEntry = buildMobileOptionSymbolEntry({
      provider: 'COINDCX',
      underlying: 'ETH',
      expiry: '18DEC2026',
      expiryFormatted: '18 Dec 2026',
      strike: 3400,
      side: 'PUT',
      lotSize: 1,
      ltp: 145.5,
      iv: 62,
    });
    expect(cdxEntry.id).toBe('COINDCX_OPT:ETH:18DEC2026:3400:PE');
    expect(cdxEntry.productType).toBe('OPTIONS');
    expect(cdxEntry.category).toBe('CRYPTO');
    expect(resolveMobileOptionContext(cdxEntry)).toEqual({
      provider: 'COINDCX',
      underlying: 'ETH',
    });
    expect(
      formatIndianOptionContractTitle({
        underlying: 'BANKNIFTY',
        expiry: '29DEC2026',
        expiryFormatted: '29 Dec 2026',
        strike: 64300,
        side: 'PUT',
      }),
    ).toBe('BANKNIFTY 29 DEC 64300 PUT');
    expect(formatPaperCurrency(500_000, 'INR')).toContain('₹5,00,000.00');
    expect(formatPaperCurrency(100_000, 'USD')).toContain('$100,000.00');
  });
});

describe('MobileOptionChainScreen Smooth-Scroll Full Greeks & Dhan Strike Sheet', () => {
  beforeEach(() => {
    clearMobileOptionChainCache();
    vi.restoreAllMocks();
  });

  it('switches to Calls Greeks / Puts Greeks in 1 click and opens Dhan Strike Sheet with Depth, Chart & INR Buy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => MOCK_BANKNIFTY_CHAIN,
      }),
    );

    const onOpenOptionStrikeChart = vi.fn();
    const onPlaceOptionPaperOrder = vi.fn();

    render(
      <MobileOptionChainScreen
        palette={TEST_PALETTE}
        workerBaseUrl="https://worker.example.dev"
        activeSymbol={{
          id: 'FYERS:INDEX:BANKNIFTY',
          symbol: 'BANKNIFTY',
          displayName: 'NIFTY BANK',
          provider: 'FYERS',
          productType: 'INDEX',
          category: 'INDIAN',
          pricePrecision: 2,
          pipSize: 0.05,
        }}
        activeSpotPrice={64150.5}
        isOnline={true}
        hapticsEnabled={false}
        onOpenUnderlyingChart={vi.fn()}
        onOpenOptionStrikeChart={onOpenOptionStrikeChart}
        onPlaceOptionPaperOrder={onPlaceOptionPaperOrder}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('mobile-options-row-64300')).toBeTruthy();
    });

    // 1-click Calls Greeks view displays IV, Delta, Theta, Gamma, Vega directly
    fireEvent.click(screen.getByTestId('mobile-options-pane-calls'));
    expect(screen.getByText('Delta Δ')).toBeTruthy();
    expect(screen.getByText('Theta Θ')).toBeTruthy();
    expect(screen.getByText('Gamma Γ')).toBeTruthy();
    expect(screen.getByText('Vega ν')).toBeTruthy();
    expect(screen.getByText('0.480')).toBeTruthy();
    expect(screen.getByText('-13.40')).toBeTruthy();
    expect(screen.getByText('0.00040')).toBeTruthy();
    expect(screen.getByText('18.60')).toBeTruthy();

    // 1-click Puts Greeks view displays Put Greeks and opens Strike Sheet on PUT side
    fireEvent.click(screen.getByTestId('mobile-options-pane-puts'));
    expect(screen.getByText('-0.520')).toBeTruthy();
    expect(screen.getByText('-14.20')).toBeTruthy();

    fireEvent.click(screen.getByTestId('mobile-options-row-64300'));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-options-strike-modal')).toBeTruthy();
    });

    // Verify Dhan Strike Sheet renders contract title, OHLC, Markets Depth & lot stepper
    expect(screen.getByTestId('strike-sheet-title').textContent).toBe('BANKNIFTY 29 DEC 64300 PUT');
    expect(screen.getByTestId('strike-sheet-depth')).toBeTruthy();
    expect(screen.getByTestId('strike-sheet-greeks')).toBeTruthy();

    // Increase to 2 lots (60 qty) and click Buy
    fireEvent.click(screen.getByLabelText('Increase Lots'));
    expect(screen.getByText(/60 qty/i)).toBeTruthy();

    fireEvent.click(screen.getByTestId('strike-sheet-buy-btn'));
    expect(onPlaceOptionPaperOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'NSE',
        underlying: 'BANKNIFTY',
        side: 'LONG',
        lots: 2,
        lotSize: 30,
      }),
    );

    // Re-open Strike Sheet and click Strike Chart to open dedicated strike candlestick chart
    fireEvent.click(screen.getByTestId('mobile-options-row-64300'));
    await waitFor(() => {
      expect(screen.getByTestId('strike-sheet-open-chart-btn')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('strike-sheet-open-chart-btn'));
    expect(onOpenOptionStrikeChart).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'NSE',
        underlying: 'BANKNIFTY',
        lotSize: 30,
      }),
    );
  });

  it('derives dedicated CoinDCX Option Strike candles instead of opening underlying spot chart', async () => {
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/api/market/candles')) {
        const now = Date.now();
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            candles: Array.from({ length: 12 }, (_, idx) => ({
              openTimeMs: now - (12 - idx) * 15 * 60_000,
              open: 94000 + idx * 100,
              high: 94150 + idx * 100,
              low: 93900 + idx * 100,
              close: 94080 + idx * 100,
              volume: 42,
            })),
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          strikes: [
            {
              strike: 95000,
              call: { ltp: 1420.5, iv: 58.2 },
              put: { ltp: 1980.0, iv: 59.1 },
            },
          ],
        }),
      };
    });

    const cdxStrikeEntry = buildMobileOptionSymbolEntry({
      provider: 'COINDCX',
      underlying: 'BTC',
      expiry: '18DEC2026',
      expiryFormatted: '18 Dec 2026',
      strike: 95000,
      side: 'CALL',
      lotSize: 1,
      ltp: 1420.5,
      iv: 58.2,
    });

    const result = await fetchMobileOhlcCandles(
      cdxStrikeEntry,
      '15m',
      'https://worker.example.dev',
      12,
      mockFetch as unknown as typeof fetch,
    );

    expect(result.candles.length).toBeGreaterThan(0);
    expect(result.candles[0].instrumentId).toBe('COINDCX_OPT:BTC:18DEC2026:95000:CE');
    expect(result.candles[0].productType).toBe('OPTIONS');
    expect(result.candles[0].source).toBe('coindcx_option_derived');
    const lastClose = result.candles[result.candles.length - 1].close;
    expect(lastClose).toBeCloseTo(1420.5, 0);
  });
});

describe('MobileTradeAlertsScreen 4-Broker Tabs & Quick Order Panel Removal', () => {
  it('renders NSE, Exness, CoinDCX, and Binance broker wallets without Quick Order BTCUSDT box', () => {
    const onSelectPaperAccount = vi.fn();
    render(
      <MobileTradeAlertsScreen
        palette={TEST_PALETTE}
        activeSymbol={{
          id: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          displayName: 'Bitcoin / USDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          category: 'CRYPTO',
          pricePrecision: 2,
          pipSize: 0.01,
        }}
        livePrice={95000}
        activePaperAccountId="coindcx_usd"
        onSelectPaperAccount={onSelectPaperAccount}
        paperWallets={createDefaultPaperWallets(100_000, 500_000, 1)}
        paperEquity={500_000}
        openUnrealizedPnl={0}
        positions={[
          {
            id: 'p_cdx',
            accountId: 'coindcx_usd',
            currency: 'INR',
            instrumentId: 'COINDCX_OPT:BTC:18DEC2026:95000:CE',
            symbol: 'BTC 18 DEC 95000 C',
            side: 'LONG',
            qty: 1,
            entryPrice: 1200,
            openedAtMs: Date.now(),
          },
          {
            id: 'p_bin',
            accountId: 'binance_usd',
            currency: 'USD',
            instrumentId: 'BINANCE_SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            side: 'LONG',
            qty: 0.1,
            entryPrice: 94000,
            openedAtMs: Date.now(),
          },
        ]}
        closedTrades={[]}
        quotes={{}}
        onClosePosition={vi.fn()}
        onResetPaperAccount={vi.fn()}
        onOpenChartSymbol={vi.fn()}
        alertsCount={0}
        renderAlertsBody={() => null}
      />,
    );

    expect(screen.getByTestId('mobile-paper-acct-nse_inr')).toBeTruthy();
    expect(screen.getByTestId('mobile-paper-acct-exness_usd')).toBeTruthy();
    expect(screen.getByTestId('mobile-paper-acct-coindcx_usd')).toBeTruthy();
    expect(screen.getByTestId('mobile-paper-acct-coindcx_usd').textContent).toContain('CoinDCX (₹)');
    expect(screen.getByTestId('mobile-paper-acct-binance_usd')).toBeTruthy();

    // Quick Order BTCUSDT panel must be removed
    expect(screen.queryByText(/Quick Order/i)).toBeNull();
    expect(screen.queryByTestId('mobile-trade-buy-btn')).toBeNull();

    // Only CoinDCX position shows under CoinDCX tab (Binance position stays isolated)
    expect(screen.getByText('BTC 18 DEC 95000 C')).toBeTruthy();
    expect(screen.queryByText('BTCUSDT')).toBeNull();

    fireEvent.click(screen.getByTestId('mobile-paper-acct-binance_usd'));
    expect(onSelectPaperAccount).toHaveBeenCalledWith('binance_usd');
  });
});

describe('Desktop 4-Broker Paper Accounts Isolation & Cloud Sync Round-Trip', () => {
  beforeEach(() => {
    useAppStore.getState().resetPaperAccount(DEFAULT_GLOBAL_USD_BALANCE, 'exness_usd');
    useAppStore.getState().resetPaperAccount(DEFAULT_NSE_INR_BALANCE, 'coindcx_usd');
    useAppStore.getState().resetPaperAccount(DEFAULT_GLOBAL_USD_BALANCE, 'binance_usd');
    useAppStore.getState().resetPaperAccount(DEFAULT_NSE_INR_BALANCE, 'nse_inr');
    useAppStore.getState().switchPaperAccount('exness_usd');
  });

  it('isolates NSE, Exness, CoinDCX, and Binance wallets and syncs all four via CloudSyncModal snapshot helpers', () => {
    const store = useAppStore.getState();
    store.setPaperAccountBalance(750_000, 'nse_inr');
    store.setPaperAccountBalance(125_000, 'exness_usd');
    store.setPaperAccountBalance(385_000, 'coindcx_usd');
    store.setPaperAccountBalance(150_000, 'binance_usd');

    store.switchPaperAccount('nse_inr');
    expect(useAppStore.getState().paperAccount.currency).toBe('INR');
    expect(useAppStore.getState().paperAccount.balance).toBe(750_000);

    store.switchPaperAccount('coindcx_usd');
    expect(useAppStore.getState().paperAccount.currency).toBe('INR');
    expect(useAppStore.getState().paperAccount.balance).toBe(385_000);

    store.switchPaperAccount('binance_usd');
    expect(useAppStore.getState().paperAccount.balance).toBe(150_000);

    store.switchPaperAccount('exness_usd');
    expect(useAppStore.getState().paperAccount.balance).toBe(125_000);

    // Resetting NSE account leaves Exness, CoinDCX, and Binance untouched
    store.resetPaperAccount(DEFAULT_NSE_INR_BALANCE, 'nse_inr');
    expect(useAppStore.getState().paperAccountsById.nse_inr.balance).toBe(DEFAULT_NSE_INR_BALANCE);
    expect(useAppStore.getState().paperAccountsById.exness_usd.balance).toBe(125_000);
    expect(useAppStore.getState().paperAccountsById.coindcx_usd.balance).toBe(385_000);
    expect(useAppStore.getState().paperAccountsById.binance_usd.balance).toBe(150_000);

    // Verify Cloud Sync snapshot contains all 4 wallets & applies newer remote updates cleanly
    const snap = buildDesktopSyncSnapshot();
    expect(snap.paperAccounts?.accounts.nse_inr.balance).toBe(DEFAULT_NSE_INR_BALANCE);
    expect(snap.paperAccounts?.accounts.exness_usd.balance).toBe(125_000);
    expect(snap.paperAccounts?.accounts.coindcx_usd.balance).toBe(385_000);
    expect(snap.paperAccounts?.accounts.coindcx_usd.currency).toBe('INR');
    expect(snap.paperAccounts?.accounts.binance_usd.balance).toBe(150_000);

    const newerMs = (snap.paperAccounts?.updatedAtMs || Date.now()) + 5_000;
    const remoteWallets = createDefaultPaperWallets(140_000, 620_000, newerMs);
    remoteWallets.coindcx_usd.balance = 492_500;
    remoteWallets.binance_usd.balance = 177_000;
    const didMutate = applyMergedCloudSnapshotToDesktopStore({
      ...snap,
      paperAccounts: {
        activeAccountId: 'nse_inr',
        accounts: remoteWallets,
        positions: [
          {
            id: 'pos_mobile_bn_1',
            accountId: 'nse_inr',
            currency: 'INR',
            instrumentId: 'NSE_OPT:BANKNIFTY:29DEC2026:64300:PE',
            symbol: 'BANKNIFTY 29 DEC 64300 PE',
            side: 'LONG',
            qty: 30,
            lots: 1,
            lotSize: 30,
            entryPrice: 815.2,
            openedAtMs: newerMs,
          },
          {
            id: 'pos_mobile_cdx_1',
            accountId: 'coindcx_usd',
            currency: 'INR',
            instrumentId: 'COINDCX_OPT:BTC:18DEC2026:95000:CE',
            symbol: 'BTC 18 DEC 95000 C',
            side: 'LONG',
            qty: 1,
            lots: 1,
            lotSize: 1,
            entryPrice: 1420,
            openedAtMs: newerMs,
          },
        ],
        closedTrades: [],
        updatedAtMs: newerMs,
      },
    });

    expect(didMutate).toBe(true);
    const updated = useAppStore.getState();
    expect(updated.paperAccountsById.nse_inr.balance).toBe(620_000);
    expect(updated.paperAccountsById.exness_usd.balance).toBe(140_000);
    expect(updated.paperAccountsById.coindcx_usd.balance).toBe(492_500);
    expect(updated.paperAccountsById.coindcx_usd.currency).toBe('INR');
    expect(updated.paperAccountsById.binance_usd.balance).toBe(177_000);
    expect(updated.paperPositions).toHaveLength(2);
    expect(updated.paperPositions[0].accountId).toBe('nse_inr');
    expect(updated.paperPositions[1].accountId).toBe('coindcx_usd');
    expect(updated.paperPositions[1].currency).toBe('INR');
  });
});
