import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { OptionChainModal } from '../components/options/OptionChainModal';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { TopToolbar } from '../components/layout/TopToolbar';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import type { OptionChainSnapshot } from '../types/market';

const mockOptionChainData: OptionChainSnapshot = {
  underlying: 'BTC',
  provider: 'DERIBIT',
  exchange: 'DERIBIT',
  spotPrice: 95000,
  spotChange24hPct: 1.8,
  status: 'LIVE',
  statusReason: null,
  coverageStatus: 'FULL',
  availableExpiries: ['261120', '261127', '261225'],
  availableExpiriesMeta: [
    { code: '261120', formatted: '20 Nov 2026', dte: 2 },
    { code: '261127', formatted: '27 Nov 2026', dte: 9 },
    { code: '261225', formatted: '25 Dec 2026', dte: 37 },
  ],
  selectedExpiry: '261127',
  dte: 9,
  totalCallOi: 1450.5,
  totalPutOi: 1120.2,
  pcrRatio: 0.77,
  maxPainStrike: 94000,
  callGammaWallStrike: 95000,
  putGammaWallStrike: 92000,
  gammaFlipStrike: 93500,
  netGexUsd: 12.5,
  contractMultiplier: 1.0,
  updatedAtMs: Date.now(),
  source: 'DERIBIT_PUBLIC_API',
  dataProvenance: 'EXCHANGE_REAL',
  isStale: false,
  strikes: [
    {
      strike: 92000,
      isAtm: false,
      distanceFromSpotPct: -3.15,
      call: {
        symbol: 'BTC-261127-92000-C',
        strike: 92000,
        side: 'CALL',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 9,
        ltp: 4200,
        bid: 4180,
        ask: 4220,
        iv: 52.0,
        delta: 0.82,
        oi: 320,
        oiChange: 15,
        volume: 85.4,
        isItm: true,
      },
      put: {
        symbol: 'BTC-261127-92000-P',
        strike: 92000,
        side: 'PUT',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 9,
        ltp: 320,
        bid: 310,
        ask: 330,
        iv: 55.0,
        delta: -0.18,
        oi: 150,
        oiChange: 8,
        volume: 45.1,
        isItm: false,
      },
    },
    {
      strike: 95000,
      isAtm: true,
      distanceFromSpotPct: 0.0,
      call: {
        symbol: 'BTC-261127-95000-C',
        strike: 95000,
        side: 'CALL',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 9,
        ltp: 1950,
        bid: 1940,
        ask: 1960,
        iv: 49.0,
        delta: 0.51,
        oi: 750,
        oiChange: 42,
        volume: 240.8,
        isItm: false,
      },
      put: {
        symbol: 'BTC-261127-95000-P',
        strike: 95000,
        side: 'PUT',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 9,
        ltp: 1880,
        bid: 1870,
        ask: 1890,
        iv: 50.0,
        delta: -0.49,
        oi: 690,
        oiChange: 35,
        volume: 215.3,
        isItm: false,
      },
    },
    {
      strike: 98000,
      isAtm: false,
      distanceFromSpotPct: 3.15,
      call: {
        symbol: 'BTC-261127-98000-C',
        strike: 98000,
        side: 'CALL',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 9,
        ltp: 510,
        bid: 500,
        ask: 520,
        iv: 53.0,
        delta: 0.22,
        oi: 380,
        oiChange: -5,
        volume: 62.1,
        isItm: false,
      },
      put: {
        symbol: 'BTC-261127-98000-P',
        strike: 98000,
        side: 'PUT',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 9,
        ltp: 3850,
        bid: 3820,
        ask: 3880,
        iv: 54.0,
        delta: -0.78,
        oi: 280,
        oiChange: -12,
        volume: 91.2,
        isItm: true,
      },
    },
  ],
};

describe('Dedicated Option Chain (Binance & CoinDCX)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(mockOptionChainData);

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: false,
        optionChainUnderlying: 'BTC',
        optionChainExpiry: '261127',
        optionChainProvider: 'BINANCE',
        instruments: [
          {
            id: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            displayName: 'BTC/USDT',
            assetCategory: 'CRYPTO',
            baseCurrency: 'BTC',
            quoteCurrency: 'USDT',
            dataProvider: 'BINANCE',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'CONNECTED',
          },
        ],
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
      });
    });
  });

  it('opens Option Chain modal from RightMarketDock button', async () => {
    render(<RightMarketDock />);
    const optionBtn = screen.getByTestId('right-dock-tab-optionchain');
    expect(optionBtn).toBeDefined();

    act(() => {
      fireEvent.click(optionBtn);
    });

    expect(useAppStore.getState().isOptionChainOpen).toBe(true);
    expect(useAppStore.getState().optionChainUnderlying).toBe('BTC');
  });

  it('verifies Option Chain is absent from TopToolbar and exclusively launched from RightMarketDock', async () => {
    render(<TopToolbar />);
    expect(screen.queryByTestId('toolbar-option-chain-btn')).toBeNull();
  });

  it('renders strikes table, metrics ribbon (PCR, Max Pain), and ATM strike', async () => {
    act(() => {
      useAppStore.setState({ isOptionChainOpen: true });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByTestId('option-chain-modal')).toBeDefined();
    });

    expect(screen.getByTestId('option-chain-synthetic-disclosure').textContent).toContain(
      'Live exchange feed',
    );

    // Check underlying spot price and PCR metrics
    expect(screen.getByText('$95,000.00')).toBeDefined();
    expect(screen.getByText('0.77')).toBeDefined(); // PCR
    expect(screen.getByText('$94,000')).toBeDefined(); // Max Pain
    expect(screen.getByText(/1,450.5/i)).toBeDefined(); // Call OI
    expect(screen.getByText(/1,120.2/i)).toBeDefined(); // Put OI

    // Check ATM Strike
    expect(screen.getByText('95,000')).toBeDefined();
    expect(screen.getByText('ATM')).toBeDefined();

    // Check Call & Put LTPs
    expect(screen.getByText('$1,950.00')).toBeDefined();
    expect(screen.getByText('$1,880.00')).toBeDefined();

    // Check OI % Change column headers and values
    expect(screen.getAllByText('OI Chg %').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('+5.93%')).toBeDefined();
    expect(screen.getByText('+5.34%')).toBeDefined();

    // Check Visual OI Profile Wall Badges (Resistance & Support)
    expect(screen.getAllByText('RES').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('SUP').length).toBeGreaterThanOrEqual(1);

    // Check OI Buildup Tags (LB / SB / SC / LU)
    expect(screen.getAllByText(/LB|SB|SC|LU/).length).toBeGreaterThanOrEqual(2);
  });

  it('switches underlying asset to ETH and updates data', async () => {
    act(() => {
      useAppStore.setState({ isOptionChainOpen: true });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByTestId('option-chain-modal')).toBeDefined();
    });

    const ethBtn = screen.getByRole('button', { name: 'ETH' });
    await act(async () => {
      fireEvent.click(ethBtn);
    });

    expect(useAppStore.getState().optionChainUnderlying).toBe('ETH');
  });

  it('switches provider between Binance and CoinDCX', async () => {
    act(() => {
      useAppStore.setState({ isOptionChainOpen: true });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByTestId('option-chain-modal')).toBeDefined();
    });

    const coindcxBtn = screen.getByRole('button', { name: 'CoinDCX' });
    await act(async () => {
      fireEvent.click(coindcxBtn);
    });

    expect(useAppStore.getState().optionChainProvider).toBe('COINDCX');
  });

  it('searches any crypto script (e.g. ADA, DOGE) using the search input', async () => {
    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        instruments: [
          {
            id: 'COINDCX:FUTURES:ADAUSDT',
            symbol: 'ADAUSDT',
            displayName: 'ADA / USDT',
            assetCategory: 'CRYPTO',
            baseCurrency: 'ADA',
            quoteCurrency: 'USDT',
            dataProvider: 'COINDCX',
            pipSize: 0.0001,
            pricePrecision: 4,
            isActive: true,
            feedStatus: 'CONNECTED',
          },
        ],
      });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByTestId('opt-symbol-search-input')).toBeDefined();
    });

    const searchInput = screen.getByTestId('opt-symbol-search-input');
    await act(async () => {
      fireEvent.change(searchInput, { target: { value: 'ADA' } });
    });

    // Dropdown shows ADA script
    expect(screen.getByText('SELECT CRYPTO SCRIPT (1)')).toBeDefined();
    const adaItem = screen.getByTestId('opt-search-result-ada');

    await act(async () => {
      fireEvent.mouseDown(adaItem);
    });

    expect(useAppStore.getState().optionChainUnderlying).toBe('ADA');
    expect(useAppStore.getState().optionChainProvider).toBe('COINDCX');
  });

  it('places a paper trading limit order when clicking a Call or Put LTP button', async () => {
    const placePaperOrderSpy = vi.spyOn(useAppStore.getState(), 'placePaperOrder');

    act(() => {
      useAppStore.setState({ isOptionChainOpen: true });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getAllByText('$1,950.00').length).toBeGreaterThanOrEqual(1);
    });

    const callLtpBtn = screen.getByRole('button', { name: '$1,950.00' });
    await act(async () => {
      fireEvent.click(callLtpBtn);
    });

    expect(placePaperOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        side: 'BUY',
        type: 'LIMIT',
        price: 1950,
      })
    );
  });

  it('closes modal when clicking close button', async () => {
    act(() => {
      useAppStore.setState({ isOptionChainOpen: true });
    });

    render(<OptionChainModal />);

    const closeBtn = screen.getByTitle('Close (Esc)');
    await act(async () => {
      fireEvent.click(closeBtn);
    });

    expect(useAppStore.getState().isOptionChainOpen).toBe(false);
  });

  it('adapts properly to light theme', async () => {
    act(() => {
      useAppStore.setState({ isOptionChainOpen: true, appTheme: 'light' });
    });

    render(<OptionChainModal />);
    const modal = screen.getByTestId('option-chain-modal');
    expect(modal).toBeDefined();
  });

  it('provides direct Buy and Sell action buttons on strike price and orders via ticket panel', async () => {
    const placePaperOrderSpy = vi.spyOn(useAppStore.getState(), 'placePaperOrder');
    act(() => {
      useAppStore.setState({ isOptionChainOpen: true, appTheme: 'dark' });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByTestId('opt-strike-buy-95000')).toBeDefined();
      expect(screen.getByTestId('opt-strike-sell-95000')).toBeDefined();
    });

    const strikeBuyBtn = screen.getByTestId('opt-strike-buy-95000');
    await act(async () => {
      fireEvent.click(strikeBuyBtn);
    });

    expect(placePaperOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        side: 'BUY',
        type: 'LIMIT',
      })
    );

    // Verify CoinDCX-style order panel submit button
    const submitOrderBtn = screen.getByTestId('opt-order-ticket-submit');
    expect(submitOrderBtn).toBeDefined();
  });

  it('renders CoinDCX and Delta style multiple expiry tabs ribbon and switches expiry on tab click', async () => {
    act(() => {
      useAppStore.setState({ isOptionChainOpen: true, optionChainExpiry: '261127' });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByTestId('option-chain-expiry-bar')).toBeDefined();
      expect(screen.getByTestId('opt-expiry-tab-261120')).toBeDefined();
      expect(screen.getByTestId('opt-expiry-tab-261127')).toBeDefined();
      expect(screen.getByTestId('opt-expiry-tab-261225')).toBeDefined();
    });

    // Click 20 Nov (1D/2D expiry tab)
    const expiry20Tab = screen.getByTestId('opt-expiry-tab-261120');
    await act(async () => {
      fireEvent.click(expiry20Tab);
    });

    expect(useAppStore.getState().optionChainExpiry).toBe('261120');
  });

  it('verifies Full 5 Greeks toggle (Delta, Gamma, Theta, Vega, IV) in table headers and order ticket', async () => {
    await act(async () => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'BTC',
        optionChainProvider: 'COINDCX',
        optionChainExpiry: '261127',
      });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByText('BTC-261127-95000-C')).toBeDefined();
    });

    // Check that Full 5 Greeks headers exist in the table
    const table = screen.getByTestId('option-chain-table');
    expect(table.textContent).toContain('Delta');
    expect(table.textContent).toContain('Gamma');
    expect(table.textContent).toContain('Theta');
    expect(table.textContent).toContain('Vega');
    expect(table.textContent).toContain('IV');

    // Check Greeks in Order Ticket details metric box
    expect(screen.getByText(/Delta \(Δ\):/i)).toBeDefined();
    expect(screen.getByText(/Gamma \(Γ\):/i)).toBeDefined();
    expect(screen.getByText(/Theta \(Θ\):/i)).toBeDefined();
    expect(screen.getByText(/Vega \(V\):/i)).toBeDefined();

    // Toggle Greeks checkbox off
    const greeksCheckbox = screen.getByRole('checkbox', { name: /Greeks/i });
    await act(async () => {
      fireEvent.click(greeksCheckbox);
    });

    // Subheaders for Greeks should no longer be rendered
    expect(screen.queryByTitle(/Delta rate of change/i)).toBeNull();
    expect(screen.queryByTitle(/Daily time decay loss/i)).toBeNull();
  });

  it('verifies CoinDCX style [ Chain | OI Chart ] tab switcher, rendering SVG bar chart, PCR trend and Max Pain indicator', async () => {
    await act(async () => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'BTC',
        optionChainProvider: 'COINDCX',
        optionChainExpiry: '261127',
      });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByTestId('option-chain-table-container')).toBeDefined();
    });

    // Check that [ Chain | OI Chart ] tab switcher exists
    const chainTab = screen.getByTestId('opt-tab-chain');
    const chartTab = screen.getByTestId('opt-tab-chart');
    expect(chainTab).toBeDefined();
    expect(chartTab).toBeDefined();

    // Click on OI Chart Tab
    await act(async () => {
      fireEvent.click(chartTab);
    });

    // Check that OI Chart view is now active
    await waitFor(() => {
      expect(screen.getByTestId('option-chain-chart-container')).toBeDefined();
    });

    // Verify SVG bar chart is rendered
    expect(screen.getByTestId('option-chain-oi-svg')).toBeDefined();

    // Check PCR and Max Pain indicators
    expect(screen.getByText(/Put-Call Ratio \(PCR\)/i)).toBeDefined();
    expect(screen.getAllByText(/Max Pain Strike/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/OI Distribution \(Calls vs Puts\)/i)).toBeDefined();

    // Switch metric to OI Change
    const chgMetricBtn = screen.getByTestId('opt-chart-metric-chg');
    await act(async () => {
      fireEvent.click(chgMetricBtn);
    });
    expect(screen.getByTestId('option-chain-oi-svg')).toBeDefined();

    // Switch back to Chain table view
    await act(async () => {
      fireEvent.click(chainTab);
    });
    expect(screen.getByTestId('option-chain-table-container')).toBeDefined();
  });

  it('rejects unsupported instruments and returns UNAVAILABLE without synthetic fabrication', async () => {
    vi.mocked(backendClient.fetchOptionChain).mockRestore();

    const eurusdData = await backendClient.fetchOptionChain({
      underlying: 'EURUSD',
      provider: 'EXNESS_API',
      spotPrice: 1.055,
    });

    expect(eurusdData.status).toBe('UNAVAILABLE');
    expect(eurusdData.dataProvenance).toBe('UNAVAILABLE');
    expect(eurusdData.strikes.length).toBe(0);
    expect(eurusdData.totalCallOi).toBe(0);
    expect(eurusdData.totalPutOi).toBe(0);
    expect(eurusdData.statusReason).toContain('unavailable');
  });

  it('toggles OI Support & Resistance layer in RightMarketDock Layers menu', async () => {
    render(<RightMarketDock />);

    // Open Layers popover
    const layersBtn = screen.getByTestId('chart-layers-dropdown-btn');
    fireEvent.click(layersBtn);

    const oiToggle = screen.getByTestId('layer-toggle-oi-levels');
    expect(oiToggle).toBeDefined();
    expect(oiToggle.textContent).toContain('OI Support & Resistance');
    expect(oiToggle.textContent).toContain('OFF');

    // Click to toggle ON
    act(() => {
      fireEvent.click(oiToggle);
    });
    expect(useAppStore.getState().chartSettings.showOiLevels).toBe(true);
    expect(oiToggle.textContent).toContain('ON');

    // Click to toggle OFF
    act(() => {
      fireEvent.click(oiToggle);
    });
    expect(useAppStore.getState().chartSettings.showOiLevels).toBe(false);
    expect(oiToggle.textContent).toContain('OFF');
  });

  it('renders horizontal OI Support and Resistance lines and badges on CandlestickChartWorkspace when layer is ON', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockImplementation((price: number) => {
      return price >= 94000 ? 150 : 450;
    });

    act(() => {
      useAppStore.setState({
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-oi-levels-overlay')).toBeDefined();
    });

    expect(screen.getByTestId('chart-oi-resistance-level')).toBeDefined();
    expect(screen.getByTestId('chart-oi-support-level')).toBeDefined();
    expect(screen.getByTestId('chart-oi-maxpain-level')).toBeDefined();
  });

  it('toggles Gamma Exposure (GEX) layer in RightMarketDock Layers menu', async () => {
    render(<RightMarketDock />);

    // Open Layers popover
    const layersBtn = screen.getByTestId('chart-layers-dropdown-btn');
    fireEvent.click(layersBtn);

    const gexToggle = screen.getByTestId('layer-toggle-gex-levels');
    expect(gexToggle).toBeDefined();
    expect(gexToggle.textContent).toContain('Gamma Exposure (GEX)');
    expect(gexToggle.textContent).toContain('OFF');

    // Click to toggle ON
    act(() => {
      fireEvent.click(gexToggle);
    });
    expect(useAppStore.getState().chartSettings.showGexLevels).toBe(true);
    expect(gexToggle.textContent).toContain('ON');

    // Click to toggle OFF
    act(() => {
      fireEvent.click(gexToggle);
    });
    expect(useAppStore.getState().chartSettings.showGexLevels).toBe(false);
    expect(gexToggle.textContent).toContain('OFF');
  });

  it('renders horizontal GEX levels (Gamma Flip, Call Wall, Put Wall) on CandlestickChartWorkspace when layer is ON', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockImplementation((price: number) => {
      return price >= 94000 ? 150 : 450;
    });

    act(() => {
      useAppStore.setState({
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showGexLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-gex-levels-overlay')).toBeDefined();
    });

    expect(screen.getByTestId('chart-gex-gamma-flip-level')).toBeDefined();
    expect(screen.getByTestId('chart-gex-call-wall-level')).toBeDefined();
    expect(screen.getByTestId('chart-gex-put-wall-level')).toBeDefined();
  });

  it('displays unavailable banner and hides all levels for Exness Forex instrument (e.g. EURUSD, XAUUSD)', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      underlying: 'EURUSD',
      provider: 'EXNESS_API',
      spotPrice: 1.055,
      spotChange24hPct: 0.1,
      status: 'UNAVAILABLE',
      statusReason: 'Options chain unavailable for Exness Forex/CFD instruments.',
      coverageStatus: 'UNAVAILABLE',
      availableExpiries: [],
      availableExpiriesMeta: [],
      selectedExpiry: '',
      dte: 0,
      strikes: [],
      totalCallOi: 0,
      totalPutOi: 0,
      pcrRatio: 0,
      maxPainStrike: 0,
      updatedAtMs: Date.now(),
      source: 'NONE',
      dataProvenance: 'UNAVAILABLE',
      isStale: false,
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'EURUSD',
        selectedInstrumentId: 'EXNESS:FOREX:EURUSD',
        instruments: [
          ...useAppStore.getState().instruments,
          {
            id: 'EXNESS:FOREX:EURUSD',
            symbol: 'EURUSD',
            displayName: 'EUR / USD',
            dataProvider: 'EXNESS_API',
            productType: 'FOREX',
            assetCategory: 'FOREX',
            pricePrecision: 5,
            pipSize: 0.0001,
            baseCurrency: 'EUR',
            quoteCurrency: 'USD',
            providerSymbol: 'EURUSD',
            isActive: true,
            feedStatus: 'DISCOVERED_ACTIVE',
          } as any,
        ],
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
          showGexLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('options-chain-unavailable-banner')).toBeDefined();
    });

    // Zero fake levels must be rendered on Exness Forex
    expect(screen.queryByTestId('chart-oi-resistance-level')).toBeNull();
    expect(screen.queryByTestId('chart-oi-support-level')).toBeNull();
    expect(screen.queryByTestId('chart-gex-gamma-flip-level')).toBeNull();
    expect(screen.queryByTestId('chart-gex-call-wall-level')).toBeNull();
    expect(screen.queryByTestId('chart-gex-put-wall-level')).toBeNull();
  });

  it('hides all levels and displays stale banner when options chain is stale', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      ...mockOptionChainData,
      status: 'STALE',
      isStale: true,
    });

    act(() => {
      useAppStore.setState({
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
          showGexLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('options-chain-stale-banner')).toBeDefined();
    });

    expect(screen.queryByTestId('chart-oi-resistance-level')).toBeNull();
    expect(screen.queryByTestId('chart-oi-support-level')).toBeNull();
    expect(screen.queryByTestId('chart-gex-gamma-flip-level')).toBeNull();
  });

  it('toggles Large Order 3D Balls layer in RightMarketDock Layers menu', async () => {
    render(<RightMarketDock />);

    // Open Layers popover
    const layersBtn = screen.getByTestId('chart-layers-dropdown-btn');
    fireEvent.click(layersBtn);

    const ballToggle = screen.getByTestId('layer-toggle-large-order-bubbles');
    expect(ballToggle).toBeDefined();
    expect(ballToggle.textContent).toContain('Large Order 3D Balls');
    expect(ballToggle.textContent).toContain('OFF');

    // Click to toggle ON
    act(() => {
      fireEvent.click(ballToggle);
    });
    expect(useAppStore.getState().chartSettings.showLargeOrderBubbles).toBe(true);
    expect(ballToggle.textContent).toContain('ON');

    // Click to toggle OFF
    act(() => {
      fireEvent.click(ballToggle);
    });
    expect(useAppStore.getState().chartSettings.showLargeOrderBubbles).toBe(false);
    expect(ballToggle.textContent).toContain('OFF');
  });

  it('renders realistic 3D balls on CandlestickChartWorkspace for large Time & Sales trades', async () => {
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 2,
      trades: [
        {
          tradeId: 't-large-buy',
          hasExplicitTradeId: true,
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          timestampMs: Date.now() - 5000,
          receiveTimestampMs: Date.now() - 4950,
          price: 64500,
          quantity: 12.5,
          aggressorSide: 'BUY',
          isOutOfOrder: false,
          isDelayed: false,
          source: 'WS',
        },
        {
          tradeId: 't-large-sell',
          hasExplicitTradeId: true,
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          timestampMs: Date.now() - 2000,
          receiveTimestampMs: Date.now() - 1950,
          price: 64200,
          quantity: 8.4,
          aggressorSide: 'SELL',
          isOutOfOrder: false,
          isDelayed: false,
          source: 'WS',
        },
      ],
    });

    act(() => {
      useAppStore.setState({
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showLargeOrderBubbles: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-large-order-bubbles-overlay')).toBeDefined();
    });

    expect(screen.getByTestId('chart-3d-ball-buy')).toBeDefined();
    expect(screen.getByTestId('chart-3d-ball-sell')).toBeDefined();

    // Verify persistence: When a subsequent poll returns empty/fewer trades, previously rendered 3D balls persist
    vi.mocked(backendClient.fetchTimeSales).mockResolvedValueOnce({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 0,
      trades: [],
    });

    // Advance timers or wait
    await waitFor(() => {
      expect(screen.getByTestId('chart-3d-ball-buy')).toBeDefined();
      expect(screen.getByTestId('chart-3d-ball-sell')).toBeDefined();
    });
  });

  it('renders DELAYED status pill and 8h delay notice for Deribit OI', async () => {
    vi.mocked(backendClient.fetchOptionChain).mockResolvedValueOnce({
      ...mockOptionChainData,
      status: 'DELAYED',
      oiStatus: 'DELAYED',
      oiDelayHours: 8,
      provider: 'DERIBIT',
      exchange: 'DERIBIT',
    });

    act(() => {
      useAppStore.setState({ isOptionChainOpen: true });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByTestId('option-chain-status-pill').textContent).toBe('STATUS: DELAYED (OI 8H)');
    });

    expect(screen.getByTestId('option-chain-synthetic-disclosure').textContent).toContain(
      'Open Interest delayed 8h per exchange policy',
    );
    expect(screen.getByTestId('option-chain-status-pill').textContent).not.toContain('LIVE');
  });

  it('renders Delayed badge and explicit (DELAYED 8H) labels on chart overlays without fallback flip', async () => {
    vi.mocked(backendClient.fetchOptionChain).mockResolvedValue({
      ...mockOptionChainData,
      status: 'DELAYED',
      oiStatus: 'DELAYED',
      oiDelayHours: 8,
      provider: 'DERIBIT',
      exchange: 'DERIBIT',
      gammaFlipStrike: null,
      estimatedGammaFlipStrike: null,
    });

    act(() => {
      useAppStore.setState({
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
          showGexLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('options-chain-delayed-badge')).toBeDefined();
    });

    expect(screen.getByTestId('options-chain-delayed-badge').textContent).toContain('DERIBIT · OI DELAYED (8H) · GEX MODELLED');
    expect(screen.getByTestId('chart-oi-resistance-level').textContent).toContain('OI RESISTANCE (DELAYED 8H)');
    expect(screen.getByTestId('chart-oi-support-level').textContent).toContain('OI SUPPORT (DELAYED 8H)');
    expect(screen.queryByTestId('chart-gex-gamma-flip-level')).toBeNull();
  });
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mockEthOptionChain: OptionChainSnapshot = {
  underlying: 'ETH',
  provider: 'BINANCE',
  exchange: 'DERIBIT',
  spotPrice: 3200,
  spotChange24hPct: 2.1,
  status: 'LIVE',
  statusReason: null,
  coverageStatus: 'FULL',
  availableExpiries: ['261127'],
  availableExpiriesMeta: [{ code: '261127', formatted: '27 Nov 2026', dte: 9 }],
  selectedExpiry: '261127',
  dte: 9,
  totalCallOi: 1500,
  totalPutOi: 1200,
  pcrRatio: 0.8,
  maxPainStrike: 3100,
  callGammaWallStrike: 3300,
  putGammaWallStrike: 3000,
  gammaFlipStrike: 3150,
  netGexUsd: 8.5,
  contractMultiplier: 1.0,
  updatedAtMs: Date.now(),
  source: 'DERIBIT_PUBLIC_API',
  dataProvenance: 'EXCHANGE_REAL',
  isStale: false,
  strikes: [
    {
      strike: 3000,
      isAtm: true,
      distanceFromSpotPct: -6.25,
      call: {
        symbol: 'ETH-261127-3000-C',
        strike: 3000,
        side: 'CALL',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 9,
        ltp: 250,
        bid: 245,
        ask: 255,
        iv: 58.0,
        delta: 0.75,
        oi: 500,
        oiChange: 10,
        volume: 100,
        isItm: true,
      },
      put: {
        symbol: 'ETH-261127-3000-P',
        strike: 3000,
        side: 'PUT',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 9,
        ltp: 50,
        bid: 48,
        ask: 52,
        iv: 60.0,
        delta: -0.25,
        oi: 1200,
        oiChange: 50,
        volume: 200,
        isItm: false,
      },
    },
    {
      strike: 3300,
      isAtm: false,
      distanceFromSpotPct: 3.125,
      call: {
        symbol: 'ETH-261127-3300-C',
        strike: 3300,
        side: 'CALL',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 9,
        ltp: 60,
        bid: 58,
        ask: 62,
        iv: 55.0,
        delta: 0.35,
        oi: 1500,
        oiChange: 40,
        volume: 300,
        isItm: false,
      },
      put: {
        symbol: 'ETH-261127-3300-P',
        strike: 3300,
        side: 'PUT',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 9,
        ltp: 160,
        bid: 155,
        ask: 165,
        iv: 57.0,
        delta: -0.65,
        oi: 300,
        oiChange: 5,
        volume: 80,
        isItm: true,
      },
    },
  ],
};

describe('OI-04: OI Symbol Switch & Response Identity Remediation (DEF-OI-01, DEF-OI-02, DEF-OI-03)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useAppStore.setState({
        isOptionChainOpen: false,
        optionChainUnderlying: 'BTC',
        optionChainExpiry: '261127',
        optionChainProvider: 'BINANCE',
        instruments: [
          {
            id: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            displayName: 'BTC/USDT',
            assetCategory: 'CRYPTO',
            baseCurrency: 'BTC',
            quoteCurrency: 'USDT',
            dataProvider: 'BINANCE',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'CONNECTED',
          },
          {
            id: 'BINANCE:SPOT:ETHUSDT',
            symbol: 'ETHUSDT',
            displayName: 'ETH/USDT',
            assetCategory: 'CRYPTO',
            baseCurrency: 'ETH',
            quoteCurrency: 'USDT',
            dataProvider: 'BINANCE',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'CONNECTED',
          },
        ],
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
      });
    });
  });

  // 1. DEF-OI-01: Immediate State Reset
  it('DEF-OI-01: BTC OI loaded -> switch to ETH -> BTC levels disappear immediately (immediate reset)', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(200);
    const ethDeferred = createDeferred<OptionChainSnapshot>();

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params: any) => {
      if (params.underlying === 'ETH') {
        return ethDeferred.promise;
      }
      return mockOptionChainData;
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-oi-resistance-level')).toBeDefined();
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'ETHUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:ETHUSDT',
      });
    });

    // DEF-OI-01: BTC levels disappear immediately while ETH request is still in-flight
    expect(screen.queryByTestId('chart-oi-resistance-level')).toBeNull();
    expect(screen.queryByTestId('chart-oi-support-level')).toBeNull();

    // Now resolve ETH request
    await act(async () => {
      ethDeferred.resolve(mockEthOptionChain);
    });

    await waitFor(() => {
      expect(screen.getByTestId('chart-oi-resistance-level')).toBeDefined();
    });
  });

  // 2. DEF-OI-01: Loading state isolation
  it('DEF-OI-01: ETH in-flight loading state has no BTC badges, lines, or status', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(200);
    const ethDeferred = createDeferred<OptionChainSnapshot>();

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params: any) => {
      if (params.underlying === 'ETH') {
        return ethDeferred.promise;
      }
      return mockOptionChainData;
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-oi-resistance-level')).toBeDefined();
    });

    // Switch to ETH
    act(() => {
      useAppStore.setState({
        selectedSymbol: 'ETHUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:ETHUSDT',
      });
    });

    // During loading state: NO badges, NO lines, NO stale levels
    expect(screen.queryByTestId('chart-oi-resistance-level')).toBeNull();
    expect(screen.queryByTestId('chart-oi-support-level')).toBeNull();
    expect(screen.queryByTestId('chart-oi-maxpain-level')).toBeNull();
    expect(screen.queryByTestId('options-chain-delayed-badge')).toBeNull();

    await act(async () => {
      ethDeferred.resolve(mockEthOptionChain);
    });
  });

  // 3. DEF-OI-03: Race condition & Sequence protection
  it('DEF-OI-03: BTC late response cannot overwrite ETH (sequence protection)', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(200);
    const btcDeferred = createDeferred<OptionChainSnapshot>();
    const ethDeferred = createDeferred<OptionChainSnapshot>();

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params: any) => {
      if (params.underlying === 'BTC') return btcDeferred.promise;
      if (params.underlying === 'ETH') return ethDeferred.promise;
      return mockOptionChainData;
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    // Switch to ETH before BTC resolves
    act(() => {
      useAppStore.setState({
        selectedSymbol: 'ETHUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:ETHUSDT',
      });
    });

    // ETH resolves first
    await act(async () => {
      ethDeferred.resolve(mockEthOptionChain);
    });

    await waitFor(() => {
      expect(screen.getByTestId('chart-oi-resistance-level')).toBeDefined();
      expect(screen.getByTestId('chart-oi-resistance-level').textContent).toContain('3,300');
    });

    // Now late BTC resolves
    await act(async () => {
      btcDeferred.resolve(mockOptionChainData);
    });

    // DEF-OI-03: The chart MUST NOT be overwritten with BTC data (strike 95000)
    expect(screen.getByTestId('chart-oi-resistance-level').textContent).toContain('3,300');
    expect(screen.queryByText(/95,000/)).toBeNull();
  });

  // 4. DEF-OI-01: Failure isolation
  it('DEF-OI-01: ETH request fails -> BTC levels remain hidden; sets UNAVAILABLE', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(200);

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params: any) => {
      if (params.underlying === 'ETH') {
        throw new Error('Network timeout');
      }
      return mockOptionChainData;
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-oi-resistance-level')).toBeDefined();
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'ETHUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:ETHUSDT',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('options-chain-unavailable-banner')).toBeDefined();
    });

    // Old BTC levels must remain hidden, never resurrected
    expect(screen.queryByTestId('chart-oi-resistance-level')).toBeNull();
    expect(screen.queryByTestId('chart-oi-support-level')).toBeNull();
  });

  // 5. DEF-OI-02: Underlying mismatch rejection
  it('DEF-OI-02: Response underlying mismatch -> sets INVALID status, renders options-chain-invalid-banner, 0 lines', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(200);

    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      ...mockOptionChainData,
      underlying: 'ETH', // Mismatch! Chart is on BTC
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('options-chain-invalid-banner')).toBeDefined();
    });

    // 0 lines rendered
    expect(screen.queryByTestId('chart-oi-resistance-level')).toBeNull();
    expect(screen.queryByTestId('chart-oi-support-level')).toBeNull();
    expect(screen.queryByTestId('chart-oi-maxpain-level')).toBeNull();
  });

  // 6. DEF-OI-02: Provider mismatch rejection
  it('DEF-OI-02: Response provider mismatch -> sets INVALID status, 0 lines', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(200);

    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      ...mockOptionChainData,
      provider: 'EXNESS_API', // Mismatch! Chart provider is BINANCE
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('options-chain-invalid-banner')).toBeDefined();
    });

    expect(screen.queryByTestId('chart-oi-resistance-level')).toBeNull();
    expect(screen.queryByTestId('chart-oi-support-level')).toBeNull();
  });

  // 7. DEF-OI-03: Rapid symbol toggling BTC -> ETH -> BTC
  it('DEF-OI-03: Rapid switching BTC -> ETH -> BTC -> only latest BTC response commits', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(200);
    const btc1Deferred = createDeferred<OptionChainSnapshot>();
    const ethDeferred = createDeferred<OptionChainSnapshot>();
    const btc2Deferred = createDeferred<OptionChainSnapshot>();
    let callCount = 0;

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return btc1Deferred.promise;
      if (callCount === 2) return ethDeferred.promise;
      return btc2Deferred.promise;
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    // Rapid switch to ETH
    act(() => {
      useAppStore.setState({
        selectedSymbol: 'ETHUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:ETHUSDT',
      });
    });

    // Rapid switch back to BTC
    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      });
    });

    // Resolve in mixed order: btc1, eth, btc2
    await act(async () => {
      btc1Deferred.resolve(mockOptionChainData);
      ethDeferred.resolve(mockEthOptionChain);
      btc2Deferred.resolve({
        ...mockOptionChainData,
        strikes: [
          ...mockOptionChainData.strikes,
          {
            strike: 99000,
            isAtm: false,
            distanceFromSpotPct: 4.2,
            call: {
              symbol: 'BTC-261127-99000-C',
              strike: 99000,
              side: 'CALL',
              expiry: '261127',
              expiryDateFormatted: '27 Nov 2026',
              dte: 9,
              ltp: 200,
              bid: 190,
              ask: 210,
              iv: 50,
              delta: 0.1,
              oi: 2500, // Higher Call OI wall at 99000
              oiChange: 10,
              volume: 50,
              isItm: false,
            },
            put: {
              symbol: 'BTC-261127-99000-P',
              strike: 99000,
              side: 'PUT',
              expiry: '261127',
              expiryDateFormatted: '27 Nov 2026',
              dte: 9,
              ltp: 4000,
              bid: 3950,
              ask: 4050,
              iv: 52,
              delta: -0.9,
              oi: 50,
              oiChange: 0,
              volume: 10,
              isItm: true,
            },
          },
        ],
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('chart-oi-resistance-level')).toBeDefined();
    });

    // Verify it committed btc2 (strike 99000) and not eth (3300) or btc1 (95000)
    expect(screen.getByTestId('chart-oi-resistance-level').textContent).toContain('99,000');
  });

  // 8. DEF-OI-03: Component unmount safety
  it('DEF-OI-03: Component unmount -> no state commit after unmount', async () => {
    const deferred = createDeferred<OptionChainSnapshot>();
    vi.spyOn(backendClient, 'fetchOptionChain').mockReturnValue(deferred.promise);

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
        },
      });
    });

    const { unmount } = render(<CandlestickChartWorkspace />);

    // Unmount while request in-flight
    unmount();

    // Resolve after unmount - should not throw or cause warning
    await act(async () => {
      deferred.resolve(mockOptionChainData);
    });
  });

  // 9. DEF-OI-01 & DEF-OI-02: Unsupported instrument isolation
  it('DEF-OI-01 & DEF-OI-02: Unsupported instrument (XAUUSD) displays UNAVAILABLE banner, no levels', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      underlying: 'XAUUSD',
      provider: 'EXNESS_API',
      spotPrice: 2650.0,
      spotChange24hPct: 0.2,
      status: 'UNAVAILABLE',
      statusReason: 'Options chain unavailable for Exness Gold CFD.',
      coverageStatus: 'UNAVAILABLE',
      availableExpiries: [],
      availableExpiriesMeta: [],
      selectedExpiry: '',
      dte: 0,
      strikes: [],
      totalCallOi: 0,
      totalPutOi: 0,
      pcrRatio: 0,
      maxPainStrike: 0,
      updatedAtMs: Date.now(),
      source: 'NONE',
      dataProvenance: 'UNAVAILABLE',
      isStale: false,
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'XAUUSD',
        selectedInstrumentId: 'EXNESS:CFD:XAUUSD',
        instruments: [
          ...useAppStore.getState().instruments,
          {
            id: 'EXNESS:CFD:XAUUSD',
            symbol: 'XAUUSD',
            displayName: 'Gold / USD',
            dataProvider: 'EXNESS_API',
            productType: 'CFD',
            assetCategory: 'COMMODITIES',
            pricePrecision: 2,
            pipSize: 0.01,
            baseCurrency: 'XAU',
            quoteCurrency: 'USD',
            isActive: true,
            feedStatus: 'CONNECTED',
          } as any,
        ],
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
          showGexLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('options-chain-unavailable-banner')).toBeDefined();
    });

    expect(screen.queryByTestId('chart-oi-resistance-level')).toBeNull();
    expect(screen.queryByTestId('chart-oi-support-level')).toBeNull();
    expect(screen.queryByTestId('chart-gex-gamma-flip-level')).toBeNull();
  });

  // 10. DEF-OI-02: Badge integrity
  it('DEF-OI-02: OI badges strictly correspond to active chart symbol/provider', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(200);

    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      ...mockOptionChainData,
      status: 'DELAYED',
      oiStatus: 'DELAYED',
      oiDelayHours: 8,
      provider: 'DERIBIT',
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
          showGexLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('options-chain-delayed-badge')).toBeDefined();
    });

    expect(screen.getByTestId('options-chain-delayed-badge').textContent).toContain('DERIBIT · OI DELAYED (8H)');
  });

  // 11. DEF-OI-03: Modal late response drop
  it('DEF-OI-03: Modal BTC request starts, switch to ETH tab, ETH completes, BTC completes late -> BTC late response is ignored', async () => {
    const btcDeferred = createDeferred<OptionChainSnapshot>();
    const ethDeferred = createDeferred<OptionChainSnapshot>();

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params: any) => {
      if (params.underlying === 'BTC') return btcDeferred.promise;
      if (params.underlying === 'ETH') return ethDeferred.promise;
      return mockOptionChainData;
    });

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'BTC',
      });
    });

    render(<OptionChainModal />);

    // Switch to ETH tab
    const ethBtn = screen.getByRole('button', { name: 'ETH' });
    await act(async () => {
      fireEvent.click(ethBtn);
    });

    // ETH completes first
    await act(async () => {
      ethDeferred.resolve(mockEthOptionChain);
    });

    await waitFor(() => {
      expect(screen.getByText('$3,200.00')).toBeDefined();
    });

    // Late BTC completes
    await act(async () => {
      btcDeferred.resolve(mockOptionChainData);
    });

    // Modal STILL displays ETH data ($3,200.00) and did not revert to BTC ($95,000.00)
    expect(screen.getByText('$3,200.00')).toBeDefined();
    expect(screen.queryByText('$95,000.00')).toBeNull();
  });

  // 12. DEF-OI-03: Active ETH tab retains ETH data
  it('DEF-OI-03: Active ETH tab retains ETH data and does not revert to BTC', async () => {
    const btcDeferred = createDeferred<OptionChainSnapshot>();
    const ethDeferred = createDeferred<OptionChainSnapshot>();

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params: any) => {
      if (params.underlying === 'BTC') return btcDeferred.promise;
      if (params.underlying === 'ETH') return ethDeferred.promise;
      return mockOptionChainData;
    });

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'BTC',
      });
    });

    render(<OptionChainModal />);

    const ethBtn = screen.getByRole('button', { name: 'ETH' });
    await act(async () => {
      fireEvent.click(ethBtn);
    });

    await act(async () => {
      ethDeferred.resolve(mockEthOptionChain);
    });

    await waitFor(() => {
      expect(screen.getByText('ETH-261127-3300-C')).toBeDefined();
    });

    await act(async () => {
      btcDeferred.resolve(mockOptionChainData);
    });

    // ETH strike is retained; BTC strike is not rendered
    expect(screen.getByText('ETH-261127-3300-C')).toBeDefined();
    expect(screen.queryByText('BTC-261127-95000-C')).toBeNull();
  });

  // 13. DEF-OI-01: Modal STATUS: LOADING
  it('DEF-OI-01: Modal displays STATUS: LOADING when loading && !data', async () => {
    const deferred = createDeferred<OptionChainSnapshot>();
    vi.spyOn(backendClient, 'fetchOptionChain').mockReturnValue(deferred.promise);

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'BTC',
      });
    });

    render(<OptionChainModal />);

    // In-flight with null data displays STATUS: LOADING
    expect(screen.getByTestId('option-chain-status-pill').textContent).toContain('STATUS: LOADING');

    await act(async () => {
      deferred.resolve(mockOptionChainData);
    });

    await waitFor(() => {
      expect(screen.getByTestId('option-chain-status-pill').textContent).not.toContain('STATUS: LOADING');
    });
  });

  // 14. DEF-OI-02: Modal underlying mismatch rejected
  it('DEF-OI-02: Modal underlying mismatch is rejected', async () => {
    // Modal requested ETH, but backend returned BTC
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      ...mockOptionChainData,
      underlying: 'BTC',
    });

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'ETH',
      });
    });

    render(<OptionChainModal />);

    await new Promise((r) => setTimeout(r, 60));

    // Mismatched BTC data should NOT be committed for ETH modal
    expect(screen.queryByText('$95,000.00')).toBeNull();
  });

  // 15. DEF-OI-03: Modal rapid tab switching
  it('DEF-OI-03: Rapid tab switching (BTC -> ETH -> BTC) commits only latest request in modal', async () => {
    const btc1Deferred = createDeferred<OptionChainSnapshot>();
    const ethDeferred = createDeferred<OptionChainSnapshot>();
    const btc2Deferred = createDeferred<OptionChainSnapshot>();
    let callCount = 0;

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return btc1Deferred.promise;
      if (callCount === 2) return ethDeferred.promise;
      return btc2Deferred.promise;
    });

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'BTC',
      });
    });

    render(<OptionChainModal />);

    // Click ETH tab
    const ethBtn = screen.getByRole('button', { name: 'ETH' });
    await act(async () => {
      fireEvent.click(ethBtn);
    });

    // Click BTC tab
    const btcBtn = screen.getByRole('button', { name: 'BTC' });
    await act(async () => {
      fireEvent.click(btcBtn);
    });

    // Resolve out of order
    await act(async () => {
      btc1Deferred.resolve(mockOptionChainData);
      ethDeferred.resolve(mockEthOptionChain);
      btc2Deferred.resolve({
        ...mockOptionChainData,
        spotPrice: 96500,
      });
    });

    await waitFor(() => {
      expect(screen.getByText('$96,500.00')).toBeDefined();
    });

    expect(screen.queryByText('$3,200.00')).toBeNull();
  });

  // 16. DEF-OI-03: Modal unmount safety
  it('DEF-OI-03: Modal unmount protects against stale responses', async () => {
    const deferred = createDeferred<OptionChainSnapshot>();
    vi.spyOn(backendClient, 'fetchOptionChain').mockReturnValue(deferred.promise);

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'BTC',
      });
    });

    const { unmount } = render(<OptionChainModal />);

    unmount();

    // Resolving after unmount should not throw
    await act(async () => {
      deferred.resolve(mockOptionChainData);
    });
  });

  // 17. DEF-OI-03: Modal provider switch race protection
  it('DEF-OI-03: Provider switch updates option chain without race condition', async () => {
    const binanceDeferred = createDeferred<OptionChainSnapshot>();
    const coindcxDeferred = createDeferred<OptionChainSnapshot>();

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params: any) => {
      if (params.provider === 'BINANCE') return binanceDeferred.promise;
      if (params.provider === 'COINDCX') return coindcxDeferred.promise;
      return mockOptionChainData;
    });

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'BTC',
        optionChainProvider: 'BINANCE',
      });
    });

    render(<OptionChainModal />);

    // Switch provider to CoinDCX
    const coindcxBtn = screen.getByRole('button', { name: 'CoinDCX' });
    await act(async () => {
      fireEvent.click(coindcxBtn);
    });

    // CoinDCX resolves
    await act(async () => {
      coindcxDeferred.resolve({
        ...mockOptionChainData,
        provider: 'COINDCX',
        spotPrice: 94500,
      });
    });

    await waitFor(() => {
      expect(screen.getByText('$94,500.00')).toBeDefined();
    });

    // Binance resolves late
    await act(async () => {
      binanceDeferred.resolve(mockOptionChainData);
    });

    // CoinDCX data stays
    expect(screen.getByText('$94,500.00')).toBeDefined();
  });

  // 18. DEF-OI-01: Modal clears data immediately upon tab switch
  it('DEF-OI-01: Modal clears previous underlying data immediately upon tab click', async () => {
    const ethDeferred = createDeferred<OptionChainSnapshot>();

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params: any) => {
      if (params.underlying === 'ETH') return ethDeferred.promise;
      return mockOptionChainData;
    });

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'BTC',
      });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByText('$95,000.00')).toBeDefined();
    });

    // Switch to ETH
    const ethBtn = screen.getByRole('button', { name: 'ETH' });
    await act(async () => {
      fireEvent.click(ethBtn);
    });

    // DEF-OI-01: Immediately upon tab click, old BTC data is cleared, showing loading pill
    expect(screen.getByTestId('option-chain-status-pill').textContent).toContain('STATUS: LOADING');
    expect(screen.queryByText('$95,000.00')).toBeNull();

    await act(async () => {
      ethDeferred.resolve(mockEthOptionChain);
    });

    await waitFor(() => {
      expect(screen.getByText('$3,200.00')).toBeDefined();
    });
  });
});

const mockSolOptionChain: OptionChainSnapshot = {
  underlying: 'SOL',
  provider: 'BINANCE',
  exchange: 'DERIBIT',
  spotPrice: 74.5,
  spotChange24hPct: 3.2,
  status: 'DELAYED',
  oiStatus: 'DELAYED',
  oiDelayHours: 8,
  statusReason: 'Deribit Open Interest is delayed by 8 hours per exchange public API policy.',
  coverageStatus: 'FULL',
  availableExpiries: ['261127'],
  availableExpiriesMeta: [{ code: '261127', formatted: '27 Nov 2026', dte: 7 }],
  selectedExpiry: '261127',
  dte: 7,
  totalCallOi: 3500.0,
  totalPutOi: 3070.0,
  pcrRatio: 0.88,
  maxPainStrike: 75.0,
  callGammaWallStrike: 80.0,
  putGammaWallStrike: 70.0,
  gammaFlipStrike: 74.0,
  netGexUsd: 1450.0,
  contractMultiplier: 1.0,
  updatedAtMs: Date.now(),
  source: 'DERIBIT_PUBLIC_API',
  dataProvenance: 'EXCHANGE_REAL',
  isStale: false,
  strikes: [
    {
      strike: 70.0,
      isAtm: false,
      distanceFromSpotPct: -6.04,
      call: {
        symbol: 'SOL_USDC-261127-70-C',
        strike: 70.0,
        side: 'CALL',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 7,
        ltp: 6.8,
        bid: 6.6,
        ask: 7.0,
        iv: 65.0,
        delta: 0.72,
        oi: 850,
        oiChange: 20,
        volume: 320,
        isItm: true,
      },
      put: {
        symbol: 'SOL_USDC-261127-70-P',
        strike: 70.0,
        side: 'PUT',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 7,
        ltp: 2.2,
        bid: 2.1,
        ask: 2.3,
        iv: 68.0,
        delta: -0.28,
        oi: 1200,
        oiChange: 45,
        volume: 410,
        isItm: false,
      },
    },
    {
      strike: 75.0,
      isAtm: true,
      distanceFromSpotPct: 0.67,
      call: {
        symbol: 'SOL_USDC-261127-75-C',
        strike: 75.0,
        side: 'CALL',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 7,
        ltp: 3.5,
        bid: 3.4,
        ask: 3.6,
        iv: 62.0,
        delta: 0.51,
        oi: 1500,
        oiChange: 80,
        volume: 680,
        isItm: false,
      },
      put: {
        symbol: 'SOL_USDC-261127-75-P',
        strike: 75.0,
        side: 'PUT',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 7,
        ltp: 3.8,
        bid: 3.7,
        ask: 3.9,
        iv: 64.0,
        delta: -0.49,
        oi: 1100,
        oiChange: 35,
        volume: 530,
        isItm: true,
      },
    },
  ],
};

const mockXautOptionChain: OptionChainSnapshot = {
  underlying: 'XAUT',
  provider: 'COINDCX',
  exchange: 'DELTA_INDIA',
  spotPrice: 3570.0,
  spotChange24hPct: 0.8,
  status: 'LIVE',
  oiStatus: 'LIVE',
  coverageStatus: 'FULL',
  availableExpiries: ['261127'],
  availableExpiriesMeta: [{ code: '261127', formatted: '27 Nov 2026', dte: 7 }],
  selectedExpiry: '261127',
  dte: 7,
  totalCallOi: 8900.0,
  totalPutOi: 7200.0,
  pcrRatio: 0.81,
  maxPainStrike: 3550.0,
  callGammaWallStrike: 3600.0,
  putGammaWallStrike: 3500.0,
  gammaFlipStrike: 3560.0,
  netGexUsd: 420.0,
  contractMultiplier: 0.001,
  updatedAtMs: Date.now(),
  source: 'DELTA_INDIA_API',
  dataProvenance: 'EXCHANGE_REAL',
  isStale: false,
  strikes: [
    {
      strike: 3550.0,
      isAtm: true,
      distanceFromSpotPct: -0.56,
      call: {
        symbol: 'C-XAUT-3550-261127',
        strike: 3550.0,
        side: 'CALL',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 7,
        ltp: 45.0,
        bid: 44.0,
        ask: 46.0,
        iv: 18.0,
        delta: 0.55,
        oi: 2500,
        oiChange: 15,
        volume: 120,
        isItm: true,
      },
      put: {
        symbol: 'P-XAUT-3550-261127',
        strike: 3550.0,
        side: 'PUT',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 7,
        ltp: 35.0,
        bid: 34.0,
        ask: 36.0,
        iv: 19.0,
        delta: -0.45,
        oi: 1800,
        oiChange: 10,
        volume: 95,
        isItm: false,
      },
    },
  ],
};

describe('OI-05: Full Options Chain Coverage & Dynamic Discovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useAppStore.setState({
        isOptionChainOpen: false,
        optionChainUnderlying: 'BTC',
        optionChainExpiry: '261127',
        optionChainProvider: 'BINANCE',
        instruments: [
          {
            id: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            displayName: 'BTC / USDT',
            assetCategory: 'CRYPTO',
            baseCurrency: 'BTC',
            quoteCurrency: 'USDT',
            dataProvider: 'BINANCE',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'CONNECTED',
          },
          {
            id: 'BINANCE:SPOT:SOLUSDT',
            symbol: 'SOLUSDT',
            displayName: 'SOL / USDT',
            assetCategory: 'CRYPTO',
            baseCurrency: 'SOL',
            quoteCurrency: 'USDT',
            dataProvider: 'BINANCE',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'CONNECTED',
          },
          {
            id: 'COINDCX:SPOT:XAUT',
            symbol: 'XAUT',
            displayName: 'Tether Gold',
            assetCategory: 'CRYPTO',
            baseCurrency: 'XAUT',
            quoteCurrency: 'USDT',
            dataProvider: 'COINDCX',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'CONNECTED',
          },
        ],
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
      });
    });
  });

  // 1. Dynamic underlying discovery
  it('discovers supported underlyings dynamically from backendClient', async () => {
    const binanceData = await backendClient.fetchSupportedOptionsUnderlyings('BINANCE');
    expect(binanceData.supportedUnderlyings).toContain('BTC');
    expect(binanceData.supportedUnderlyings).toContain('ETH');
    expect(binanceData.supportedUnderlyings).toContain('SOL');
    expect(binanceData.supportedUnderlyings).toContain('XRP');
    expect(binanceData.supportedUnderlyings).toContain('AVAX');

    const coindcxData = await backendClient.fetchSupportedOptionsUnderlyings('COINDCX');
    expect(coindcxData.supportedUnderlyings).toContain('BTC');
    expect(coindcxData.supportedUnderlyings).toContain('ETH');
    expect(coindcxData.supportedUnderlyings).toContain('XAUT');
  });

  // 2. SOL options chain rendering
  it('renders genuine SOL options chain on modal with correct symbol contracts and strikes', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(mockSolOptionChain);

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'SOL',
        optionChainProvider: 'BINANCE',
      });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByText('$74.500')).toBeDefined();
      expect(screen.getByText('75.00')).toBeDefined();
      expect(screen.getByText('ATM')).toBeDefined();
      expect(screen.getByText('SOL_USDC-261127-75-C')).toBeDefined();
      expect(screen.getAllByText('$3.500').length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText('$3.800').length).toBeGreaterThanOrEqual(1);
    });
  });

  // 3. Dynamic underlying unit in distribution footer
  it('displays dynamic underlying unit (SOL) in PCR distribution footer instead of hardcoded BTC', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(mockSolOptionChain);

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'SOL',
        optionChainProvider: 'BINANCE',
      });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByText(/3,500 SOL/i)).toBeDefined();
      expect(screen.getByText(/3,070 SOL/i)).toBeDefined();
    });
  });

  // 4. Gold options (XAUT) from Delta India / CoinDCX
  it('renders genuine XAUT gold options chain from CoinDCX/Delta India with 0.001 multiplier', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(mockXautOptionChain);

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'XAUT',
        optionChainProvider: 'COINDCX',
      });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByText('$3,570.00')).toBeDefined();
    });

    expect(screen.getByText('3,550')).toBeDefined();
    expect(screen.getByText('C-XAUT-3550-261127')).toBeDefined();
  });

  // 5. Chart workspace horizontal levels for SOL
  it('renders horizontal OI and GEX levels for SOL chart on CandlestickChartWorkspace', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(200);
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(mockSolOptionChain);

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'SOLUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:SOLUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
          showGexLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-oi-levels-overlay')).toBeDefined();
    });

    expect(screen.getByTestId('chart-oi-resistance-level')).toBeDefined();
    expect(screen.getByTestId('chart-oi-support-level')).toBeDefined();
    expect(screen.getByTestId('chart-gex-gamma-flip-level')).toBeDefined();
  });

  // 6. Unsupported crypto rejection (DOGE)
  it('rejects unsupported crypto (DOGE) and shows UNAVAILABLE without synthetic fabrication', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      underlying: 'DOGE',
      provider: 'BINANCE',
      spotPrice: 0.22,
      spotChange24hPct: 0.1,
      status: 'UNAVAILABLE',
      statusReason: 'Options chain is not supported for DOGE from Binance/Deribit.',
      coverageStatus: 'UNAVAILABLE',
      availableExpiries: [],
      availableExpiriesMeta: [],
      selectedExpiry: '',
      dte: 0,
      strikes: [],
      totalCallOi: 0,
      totalPutOi: 0,
      pcrRatio: 0,
      maxPainStrike: 0,
      updatedAtMs: Date.now(),
      source: 'NONE',
      dataProvenance: 'UNAVAILABLE',
      isStale: false,
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'DOGEUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:DOGEUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
          showGexLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('options-chain-unavailable-banner')).toBeDefined();
    });

    expect(screen.queryByTestId('chart-oi-resistance-level')).toBeNull();
    expect(screen.queryByTestId('chart-oi-support-level')).toBeNull();
  });

  // 7. Dynamic tab buttons rendering for Binance vs CoinDCX
  it('renders dynamic tabs for Binance (BTC, ETH, SOL, XRP, AVAX) and CoinDCX (BTC, ETH, XAUT)', async () => {
    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainProvider: 'BINANCE',
      });
    });

    const { rerender } = render(<OptionChainModal />);

    expect(screen.getByTestId('opt-und-sol')).toBeDefined();
    expect(screen.getByTestId('opt-und-xrp')).toBeDefined();
    expect(screen.getByTestId('opt-und-avax')).toBeDefined();

    act(() => {
      useAppStore.setState({
        optionChainProvider: 'COINDCX',
      });
    });

    rerender(<OptionChainModal />);

    expect(screen.getByTestId('opt-und-xaut')).toBeDefined();
  });

  // 8. Cross-symbol data isolation during rapid switching BTC -> SOL -> ETH
  it('preserves OI-04 sequence protection during rapid switching BTC -> SOL -> ETH', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(200);
    const btcDeferred = createDeferred<OptionChainSnapshot>();
    const solDeferred = createDeferred<OptionChainSnapshot>();
    const ethDeferred = createDeferred<OptionChainSnapshot>();

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params: any) => {
      if (params.underlying === 'BTC') return btcDeferred.promise;
      if (params.underlying === 'SOL') return solDeferred.promise;
      if (params.underlying === 'ETH') return ethDeferred.promise;
      return mockOptionChainData;
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    // Rapid switch: BTC -> SOL -> ETH
    act(() => {
      useAppStore.setState({
        selectedSymbol: 'SOLUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:SOLUSDT',
      });
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'ETHUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:ETHUSDT',
      });
    });

    // Resolve in out-of-order sequence: solDeferred first, then btcDeferred, then ethDeferred
    await act(async () => {
      solDeferred.resolve(mockSolOptionChain);
      btcDeferred.resolve(mockOptionChainData);
      ethDeferred.resolve(mockEthOptionChain);
    });

    await waitFor(() => {
      expect(screen.getByTestId('chart-oi-resistance-level')).toBeDefined();
    });

    // Active chart is ETH -> levels must be ETH (strike 3,300) and NOT SOL (80) or BTC (95,000)
    expect(screen.getByTestId('chart-oi-resistance-level').textContent).toContain('3,300');
    expect(screen.queryByText(/95,000/)).toBeNull();
  });

  // 9. Provider mismatch on newly supported underlying (SOL from EXNESS_API)
  it('rejects provider mismatch on newly supported underlyings (SOL from EXNESS_API)', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(200);

    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      ...mockSolOptionChain,
      provider: 'EXNESS_API', // Mismatch! Configured chart provider is BINANCE
    });

    act(() => {
      useAppStore.setState({
        selectedSymbol: 'SOLUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:SOLUSDT',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('options-chain-invalid-banner')).toBeDefined();
    });

    expect(screen.queryByTestId('chart-oi-resistance-level')).toBeNull();
    expect(screen.queryByTestId('chart-oi-support-level')).toBeNull();
  });

  // 10. Top right corner: Fullscreen toggle option
  it('toggles Fullscreen mode from the top right corner button and exits on Escape', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(mockOptionChainData);

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'BTC',
        optionChainProvider: 'BINANCE',
      });
    });

    const { container } = render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByTestId('opt-fullscreen-btn')).toBeDefined();
    });

    const fsBtn = screen.getByTestId('opt-fullscreen-btn');
    expect(fsBtn.getAttribute('title')).toBe('Fullscreen');

    const modalContainer = container.querySelector('.option-chain-container') as HTMLElement;
    expect(modalContainer.classList.contains('option-chain-fullscreen')).toBe(false);

    // Click to enter fullscreen
    fireEvent.click(fsBtn);
    expect(fsBtn.getAttribute('title')).toBe('Exit Fullscreen');
    expect(modalContainer.classList.contains('option-chain-fullscreen')).toBe(true);

    // Press Escape to exit fullscreen
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(fsBtn.getAttribute('title')).toBe('Fullscreen');
    expect(modalContainer.classList.contains('option-chain-fullscreen')).toBe(false);
  });

  // 11. Top right corner: Open in New Tab / Window option
  it('opens Option Chain in a new window/tab with query parameters', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(mockOptionChainData);
    const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'BTC',
        optionChainProvider: 'BINANCE',
      });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByTestId('opt-new-tab-btn')).toBeDefined();
    });

    const newTabBtn = screen.getByTestId('opt-new-tab-btn');
    expect(newTabBtn.getAttribute('title')).toBe('Open in New Tab / Window');

    fireEvent.click(newTabBtn);

    expect(windowOpenSpy).toHaveBeenCalledTimes(1);
    const openedUrl = windowOpenSpy.mock.calls[0][0] as string;
    expect(openedUrl).toContain('view=option-chain');
    expect(openedUrl).toContain('underlying=BTC');
    expect(openedUrl).toContain('provider=BINANCE');
    expect(openedUrl).toContain('fullscreen=1');

    windowOpenSpy.mockRestore();
  });

  // 12. Empty state card with one-click switch buttons for unsupported coins
  it('renders informative empty state with one-click switch buttons when viewing unsupported coin', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      ...mockOptionChainData,
      underlying: 'AAVE',
      provider: 'UNSUPPORTED',
      status: 'UNAVAILABLE',
      statusReason: 'Options chain is not supported for AAVE from BINANCE.',
      strikes: [],
    });

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'AAVE',
        optionChainProvider: 'BINANCE',
      });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByTestId('option-chain-empty-state')).toBeDefined();
    });

    expect(screen.getByText(/No Exchange Options Market for AAVE/i)).toBeDefined();
    expect(screen.getByTestId('opt-empty-switch-btc')).toBeDefined();
    expect(screen.getByTestId('opt-empty-switch-eth')).toBeDefined();
    expect(screen.getByTestId('opt-empty-switch-sol')).toBeDefined();

    // Clicking switch to BTC changes underlying
    fireEvent.click(screen.getByTestId('opt-empty-switch-btc'));
    expect(useAppStore.getState().optionChainUnderlying).toBe('BTC');
  });
});
