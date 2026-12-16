import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  COINDCX_OPTION_UNDERLYINGS,
  MobileOptionChainScreen,
  NSE_OPTION_UNDERLYINGS,
  clearMobileOptionChainCache,
  formatCompactOi,
  formatOptionPremium,
  normalizeMobileOptionUnderlying,
  resolveMobileOptionContext,
  sliceStrikesAroundAtm,
  type MobileOptionChainSnapshot,
} from '../MobileOptionChainScreen';
import type { MobilePalette } from '../MobileScreens';
import type { MobileSymbolEntry } from '../mobileMarketFeed';
import {
  MobileInstitutionalScannerPanels,
  clearMobileInstitutionalScannerCache,
} from '../MobileInstitutionalScannerPanels';

const DARK_PALETTE: MobilePalette = {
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
  legendBg: 'rgba(11, 15, 25, 0.78)',
};

function makeSnapshot(provider: 'NSE' | 'COINDCX', underlying: string): MobileOptionChainSnapshot {
  const isNse = provider === 'NSE';
  const spot = isNse ? 25930 : 46800;
  const step = isNse ? 50 : 500;
  const strikes = Array.from({ length: 25 }, (_, i) => {
    const strike = (isNse ? 25300 : 41000) + i * step;
    const isAtm = i === 12;
    return {
      strike,
      isAtm,
      distanceFromSpotPct: ((strike - spot) / spot) * 100,
      call: {
        symbol: `${underlying}-${strike}-CE`,
        strike,
        side: 'CALL' as const,
        expiry: isNse ? '15-Dec-2026' : '15DEC26',
        expiryDateFormatted: '15 Dec',
        dte: 1,
        ltp: isNse ? 125.5 : 850.25,
        bid: isNse ? 125 : 845,
        ask: isNse ? 126 : 855,
        iv: 14.5,
        delta: 0.52,
        theta: -18.2,
        gamma: 0.0012,
        vega: 9.4,
        oi: isNse ? 2450000 : 420,
        oiChange: isNse ? 150000 : 0,
        oiChangePct: 6.5,
        volume: isNse ? 820000 : 120,
        isItm: strike < spot,
      },
      put: {
        symbol: `${underlying}-${strike}-PE`,
        strike,
        side: 'PUT' as const,
        expiry: isNse ? '15-Dec-2026' : '15DEC26',
        expiryDateFormatted: '15 Dec',
        dte: 1,
        ltp: isNse ? 118.25 : 790.5,
        bid: isNse ? 117.5 : 785,
        ask: isNse ? 119 : 795,
        iv: 15.1,
        delta: -0.48,
        theta: -17.5,
        gamma: 0.0011,
        vega: 9.2,
        oi: isNse ? 1950000 : 390,
        oiChange: isNse ? -80000 : 0,
        oiChangePct: -3.9,
        volume: isNse ? 740000 : 95,
        isItm: strike > spot,
      },
    };
  });
  return {
    underlying,
    provider,
    exchange: provider,
    spotPrice: spot,
    spotChange24hPct: 0.45,
    status: 'LIVE',
    statusReason: null,
    availableExpiries: isNse ? ['15-Dec-2026', '22-Dec-2026'] : ['15DEC26', '22DEC26'],
    availableExpiriesMeta: isNse
      ? [
          { code: '15-Dec-2026', formatted: '15 Dec', dte: 1 },
          { code: '22-Dec-2026', formatted: '22 Dec', dte: 8 },
        ]
      : [
          { code: '15DEC26', formatted: '15 Dec', dte: 1 },
          { code: '22DEC26', formatted: '22 Dec', dte: 8 },
        ],
    selectedExpiry: isNse ? '15-Dec-2026' : '15DEC26',
    dte: 1,
    strikes,
    totalCallOi: isNse ? 25000000 : 8400,
    totalPutOi: isNse ? 28000000 : 9100,
    pcrRatio: 1.12,
    maxPainStrike: isNse ? 25900 : 47000,
    callGammaWallStrike: isNse ? 26000 : 47500,
    putGammaWallStrike: isNse ? 25800 : 46500,
    contractMultiplier: isNse ? 75 : 1,
    quoteCurrency: isNse ? 'INR' : 'USD',
    updatedAtMs: Date.now(),
    source: isNse ? 'NSE_INDIA_V3_LIVE' : 'COINDCX_RT_DERIBIT_CHAIN',
  };
}

describe('MobileOptionChainScreen (NSE & CoinDCX only)', () => {
  beforeEach(() => {
    clearMobileOptionChainCache();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('resolves active chart symbol cleanly to NSE or CoinDCX option context', () => {
    const nifty: MobileSymbolEntry = {
      id: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY50',
      displayName: 'NIFTY 50',
      category: 'INDIAN',
      provider: 'FYERS',
      productType: 'INDEX',
      providerPair: 'NSE:NIFTY50-INDEX',
      pricePrecision: 2,
      pipSize: 0.05,
    };
    const btcCdx: MobileSymbolEntry = {
      id: 'COINDCX:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      displayName: 'BTC/USDT Perp',
      category: 'CRYPTO',
      provider: 'COINDCX_FUTURES',
      productType: 'FUTURES',
      providerPair: 'B-BTC_USDT',
      pricePrecision: 2,
      pipSize: 0.01,
    };
    const forex: MobileSymbolEntry = {
      id: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      displayName: 'EUR/USD',
      category: 'FOREX',
      provider: 'EXNESS_API',
      productType: 'FOREX',
      providerPair: 'EURUSD',
      pricePrecision: 5,
      pipSize: 0.0001,
    };

    expect(resolveMobileOptionContext(nifty)).toEqual({ provider: 'NSE', underlying: 'NIFTY' });
    expect(resolveMobileOptionContext(btcCdx)).toEqual({ provider: 'COINDCX', underlying: 'BTC' });
    expect(resolveMobileOptionContext(forex)).toEqual({ provider: 'NSE', underlying: 'NIFTY' });
    expect(normalizeMobileOptionUnderlying('B-ETH_USDT', 'COINDCX')).toBe('ETH');
    expect(normalizeMobileOptionUnderlying('NSE:BANKNIFTY-INDEX', 'NSE')).toBe('BANKNIFTY');
    expect(NSE_OPTION_UNDERLYINGS).toContain('NIFTY');
    expect(COINDCX_OPTION_UNDERLYINGS).toEqual(['BTC', 'ETH', 'SOL', 'XRP', 'DOGE']);
  });

  it('slices strikes around ATM for 60 FPS mobile rendering and formats OI/premium cleanly', () => {
    const rows = makeSnapshot('NSE', 'NIFTY').strikes;
    expect(sliceStrikesAroundAtm(rows, 25930, 10)).toHaveLength(21);
    expect(sliceStrikesAroundAtm(rows, 25930, 'all')).toHaveLength(25);
    expect(formatCompactOi(2_450_000, true)).toBe('24.5L');
    expect(formatCompactOi(12_500_000, true)).toBe('1.25Cr');
    expect(formatCompactOi(1_500, false)).toBe('1.5K');
    expect(formatOptionPremium(125.5, true)).toBe('125.50');
    expect(formatOptionPremium(0.0452, false)).toBe('0.0452');
  });

  it('renders only NSE & CoinDCX providers, switches live chains, toggles Greeks, and sets strike alerts', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const isCoinDcx = url.includes('provider=COINDCX');
      const payload = isCoinDcx ? makeSnapshot('COINDCX', 'BTC') : makeSnapshot('NSE', 'NIFTY');
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const onOpenChart = vi.fn();
    const onCreateAlert = vi.fn();

    render(
      <MobileOptionChainScreen
        palette={DARK_PALETTE}
        workerBaseUrl="https://insiderview-cloud-sync.insiderview-app.workers.dev"
        isOnline={true}
        hapticsEnabled={false}
        onOpenUnderlyingChart={onOpenChart}
        onCreateStrikeAlert={onCreateAlert}
      />,
    );

    // Only NSE and CoinDCX tabs exist
    expect(screen.getByTestId('mobile-options-provider-NSE')).toBeTruthy();
    expect(screen.getByTestId('mobile-options-provider-COINDCX')).toBeTruthy();
    expect(screen.queryByTestId('mobile-options-provider-DERIBIT')).toBeNull();
    expect(screen.queryByTestId('mobile-options-provider-BINANCE')).toBeNull();

    // NSE NIFTY chain loads cleanly with analytics + ATM divider
    await waitFor(() => {
      expect(screen.getByTestId('mobile-options-analytics')).toBeTruthy();
    });
    expect(screen.getByTestId('mobile-options-spot-divider')).toBeTruthy();
    expect(screen.getByTestId('mobile-options-spot-price').textContent).toContain('25,930.00');

    // Switch to Greeks & IV view
    fireEvent.click(screen.getByTestId('mobile-options-view-greeks'));
    expect(screen.getByText('CE Δ · IV')).toBeTruthy();

    // Tap ATM strike row -> open Strike Detail modal -> create 1-tap Strike Alert
    const atmStrike = 25300 + 12 * 50;
    fireEvent.click(screen.getByTestId(`mobile-options-row-${atmStrike}`));
    expect(screen.getByTestId('mobile-options-strike-modal')).toBeTruthy();
    fireEvent.click(screen.getByTestId('strike-sheet-alert-btn'));
    expect(onCreateAlert).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'NSE', underlying: 'NIFTY', strike: atmStrike }),
    );

    // Switch to CoinDCX -> loads BTC chain
    fireEvent.click(screen.getByTestId('mobile-options-provider-COINDCX'));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-options-spot-price').textContent).toContain('$46,800.00');
    });

    // Open Chart button delegates cleanly
    fireEvent.click(screen.getByTestId('mobile-options-open-chart-btn'));
    expect(onOpenChart).toHaveBeenCalledWith('COINDCX', 'BTC');

    // Dhan-style 3-view swipe panes: Puts -> Back -> Calls + Bottom Highlight Filter bar
    fireEvent.click(screen.getByTestId('mobile-options-pane-puts'));
    expect(screen.getByTestId('mobile-options-showing-puts')).toBeTruthy();
    expect(screen.getByTestId('mobile-options-expanded-puts')).toBeTruthy();
    expect(screen.getByText(/Delta/)).toBeTruthy();
    expect(screen.getByText(/Vega/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('mobile-options-pane-center'));
    fireEvent.click(screen.getByTestId('mobile-options-pane-calls'));
    expect(screen.getByTestId('mobile-options-showing-calls')).toBeTruthy();
    expect(screen.getByTestId('mobile-options-expanded-calls')).toBeTruthy();

    // Bottom highlight filters work cleanly
    expect(screen.getByTestId('mobile-options-highlight-bar')).toBeTruthy();
    fireEvent.click(screen.getByTestId('mobile-options-filter-high-oi'));
    fireEvent.click(screen.getByTestId('mobile-options-filter-active-only'));
  });

  it('shows offline message cleanly and makes zero fetches when internet is off', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MobileOptionChainScreen
        palette={DARK_PALETTE}
        workerBaseUrl="https://insiderview-cloud-sync.insiderview-app.workers.dev"
        isOnline={false}
        hapticsEnabled={false}
        onOpenUnderlyingChart={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('mobile-options-empty')).toBeTruthy();
    });
    expect(screen.getByTestId('mobile-options-status-badge').textContent).toBe('OFFLINE');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Delivery Scanner sends STRONG_ACCUMULATION (never ACCUMULATION) and survives null/NaN fields cleanly', async () => {
    clearMobileInstitutionalScannerCache();
    const seenUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      seenUrls.push(url);
      return new Response(
        JSON.stringify({
          universe: 'FO',
          minDelivPct: 40,
          tradeDate: '2026-12-15',
          dataProvenance: 'UNAVAILABLE',
          statusReason: 'Using last NSE Bhavcopy snapshot.',
          summary: {
            scannedCount: 185,
            matchedCount: 1,
            strongAccumulationCount: 1,
            highDeliveryCount: 0,
            distributionCount: 0,
            avgDelivPct: Number.NaN,
          },
          items: [
            {
              symbol: 'RELIANCE',
              closePrice: 2945.5,
              priceChgPct: 1.85,
              delivPct: 68.4,
              avg5dDelivPct: Number.NaN,
              delivDeltaPct: 12.1,
              tradedQty: 1_200_000,
              delivQty: 820_800,
              volRatio: 1.92,
              delivValueCr: 241.7,
              turnoverCr: 353.4,
              signal: 'STRONG_ACCUMULATION',
              accumulationScore: 88,
            },
            {
              symbol: 'TCS',
              closePrice: 4120.0,
              priceChgPct: 1.12,
              delivPct: 72.1,
              avg5dDelivPct: 58.2,
              delivDeltaPct: 13.9,
              tradedQty: 800_000,
              delivQty: 576_800,
              volRatio: 1.65,
              delivValueCr: 237.6,
              turnoverCr: 329.6,
              signal: 'STRONG_ACCUMULATION',
              accumulationScore: 91,
            },
            {
              symbol: 'HDFCBANK',
              closePrice: 1742.0,
              priceChgPct: 0.75,
              delivPct: 64.5,
              avg5dDelivPct: 55.0,
              delivDeltaPct: 9.5,
              tradedQty: 2_000_000,
              delivQty: 1_290_000,
              volRatio: 1.44,
              delivValueCr: 224.7,
              turnoverCr: 348.4,
              signal: 'HIGH_DELIVERY',
              accumulationScore: 81,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MobileInstitutionalScannerPanels
        mode="delivery"
        palette={DARK_PALETTE}
        serverUrl="https://edge.test"
        symbols={[]}
        favorites={[]}
        onToggleFavorite={() => {}}
        onSelectSymbol={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('RELIANCE')).toBeTruthy();
      expect(screen.getByText('TCS')).toBeTruthy();
      expect(screen.getByText('HDFCBANK')).toBeTruthy();
    });
    expect(screen.getByTestId('mobile-scanner-inline-status').textContent).toContain(
      'Using last NSE Bhavcopy snapshot.',
    );

    // 1. Delivery % Dropdown switches 40 -> 60% and queries backend with minDelivPct=60
    fireEvent.change(screen.getByTestId('mobile-delivery-minpct-select'), { target: { value: '60' } });
    await waitFor(() => {
      expect(seenUrls.some((u) => u.includes('minDelivPct=60'))).toBe(true);
    });

    // 2. Sector Dropdown filters cleanly to IT (shows TCS only, hides RELIANCE & HDFCBANK)
    fireEvent.change(screen.getByTestId('mobile-delivery-sector-select'), { target: { value: 'IT' } });
    expect(screen.getByText('TCS')).toBeTruthy();
    expect(screen.queryByText('RELIANCE')).toBeNull();
    expect(screen.queryByText('HDFCBANK')).toBeNull();

    // Switch Sector to Bank -> shows HDFCBANK only
    fireEvent.change(screen.getByTestId('mobile-delivery-sector-select'), { target: { value: 'BANK' } });
    expect(screen.getByText('HDFCBANK')).toBeTruthy();
    expect(screen.queryByText('TCS')).toBeNull();

    // Switch back to All Sectors -> shows all stocks again
    fireEvent.change(screen.getByTestId('mobile-delivery-sector-select'), { target: { value: 'ALL' } });
    expect(screen.getByText('RELIANCE')).toBeTruthy();

    fireEvent.click(screen.getByTestId('mobile-delivery-filter-strong_accumulation'));
    await waitFor(() => {
      expect(seenUrls.some((u) => u.includes('signalFilter=STRONG_ACCUMULATION'))).toBe(true);
    });
    expect(seenUrls.some((u) => u.includes('signalFilter=ACCUMULATION'))).toBe(false);
  });
});
