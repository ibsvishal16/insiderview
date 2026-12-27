import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { BottomTradingLeftTabs } from '../components/layout/BottomTradingDockControls';
import { OptionChainModal } from '../components/options/OptionChainModal';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import type { OptionChainSnapshot } from '../types/market';

const mockOptionsSnapshot: OptionChainSnapshot = {
  underlying: 'BTC',
  provider: 'DERIBIT',
  exchange: 'DERIBIT',
  spotPrice: 95000,
  spotChange24hPct: 1.8,
  status: 'LIVE',
  statusReason: null,
  coverageStatus: 'FULL',
  availableExpiries: ['261127'],
  selectedExpiry: '261127',
  dte: 9,
  totalCallOi: 1450.5,
  totalPutOi: 1120.2,
  pcrRatio: 0.77,
  maxPainStrike: 95000,
  contractMultiplier: 1.0,
  updatedAtMs: Date.now(),
  source: 'DERIBIT_PUBLIC_API',
  dataProvenance: 'EXCHANGE_REAL',
  isStale: false,
  strikes: [
    {
      strike: 95000,
      isAtm: true,
      distanceFromSpotPct: 0,
      call: {
        symbol: 'BTC-261127-95000-C',
        strike: 95000,
        side: 'CALL',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 9,
        ltp: 2500,
        bid: 2490,
        ask: 2510,
        iv: 55,
        delta: 0.5,
        oi: 500,
        oiChange: 10,
        volume: 100,
        isItm: false,
      },
      put: {
        symbol: 'BTC-261127-95000-P',
        strike: 95000,
        side: 'PUT',
        expiry: '261127',
        expiryDateFormatted: '27 Nov 2026',
        dte: 9,
        ltp: 2400,
        bid: 2390,
        ask: 2410,
        iv: 54,
        delta: -0.5,
        oi: 450,
        oiChange: -5,
        volume: 80,
        isItm: false,
      },
    },
  ],
};

describe('Dedicated Options Terminal Workspace', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'chart',
        selectedSymbol: 'BTCUSDT',
        isOptionChainOpen: false,
        optionChainUnderlying: 'BTC',
        optionChainProvider: 'DERIBIT',
      });
    });
    vi.clearAllMocks();
  });

  it('launches Option Chain and Scanner from Bottom Bar while keeping TopToolbar clean on Chart', () => {
    render(
      <>
        <TopToolbar />
        <BottomTradingLeftTabs />
      </>,
    );
    expect(screen.queryByTestId('workspace-dropdown-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workspace-nav-options')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workspace-nav-scanner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workspace-nav-chart')).not.toBeInTheDocument();

    const optionsTab = screen.getByTestId('bottom-panel-options-pill');
    const scannerTab = screen.getByTestId('bottom-panel-scanner-pill');
    expect(optionsTab).toHaveTextContent('Option Chain');
    expect(scannerTab).toHaveTextContent('Scanner');
    expect(optionsTab).not.toHaveClass('active');
    expect(scannerTab).not.toHaveClass('active');

    // Switch to options terminal workspace (full upper tab)
    fireEvent.click(optionsTab);
    expect(useAppStore.getState().activeWorkspace).toBe('options');
    expect(optionsTab).toHaveClass('active');

    // Switch to scanner workspace from Bottom Bar — opens dedicated upper tab (same as Option Chain)
    const tabsBeforeScanner = useAppStore.getState().chartTabs.length;
    fireEvent.click(scannerTab);
    expect(useAppStore.getState().activeWorkspace).toBe('scanner');
    expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(false);
    expect(scannerTab).toHaveClass('active');
    expect(useAppStore.getState().chartTabs.length).toBe(tabsBeforeScanner + 1);
    const activeScannerTab = useAppStore
      .getState()
      .chartTabs.find((t) => t.id === useAppStore.getState().activeTabId);
    expect(activeScannerTab?.tabType).toBe('scanner');
    expect(activeScannerTab?.title).toBe('Scanner');

    // Clicking Back to Chart in TopToolbar returns cleanly from scanner tab back to the chart tab
    fireEvent.click(screen.getByTestId('workspace-nav-chart'));
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
    expect(
      useAppStore.getState().chartTabs.find((t) => t.id === useAppStore.getState().activeTabId)?.tabType,
    ).not.toBe('scanner');

    // Clicking Scanner again reuses the existing Scanner upper tab without duplicating
    fireEvent.click(scannerTab);
    expect(useAppStore.getState().activeWorkspace).toBe('scanner');
    expect(useAppStore.getState().chartTabs.filter((t) => t.tabType === 'scanner')).toHaveLength(1);
  });

  it('renders embedded dedicated terminal layout when embedded=true and exits to chart on close', async () => {
    vi.spyOn(backendClient, 'fetchSupportedOptionsUnderlyings').mockResolvedValue({
      provider: 'DERIBIT',
      supportedUnderlyings: ['BTC', 'ETH'],
      allSupported: { DERIBIT: ['BTC', 'ETH'] },
      timestampMs: Date.now(),
    });
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(mockOptionsSnapshot);

    act(() => {
      useAppStore.setState({ activeWorkspace: 'options' });
    });

    render(<OptionChainModal embedded={true} />);
    const embeddedWorkspace = screen.getByTestId('option-chain-workspace-embedded');
    expect(embeddedWorkspace).toBeInTheDocument();

    // Closing embedded terminal when in options workspace returns to chart workspace
    const closeBtn = screen.getByTestId('opt-close-btn');
    fireEvent.click(closeBtn);
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
  });

  it('renders Tab button in top right (replacing fullscreen) and opens Option Chain as top tab', async () => {
    vi.spyOn(backendClient, 'fetchSupportedOptionsUnderlyings').mockResolvedValue({
      provider: 'DERIBIT',
      supportedUnderlyings: ['BTC'],
      allSupported: { DERIBIT: ['BTC'] },
      timestampMs: Date.now(),
    });
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(mockOptionsSnapshot);

    act(() => {
      useAppStore.setState({ activeWorkspace: 'options', optionChainUnderlying: 'BTC' });
    });

    render(<OptionChainModal embedded={true} />);

    // In embedded options workspace, fullscreen button is replaced with Tab button
    expect(screen.queryByTestId('opt-fullscreen-btn')).not.toBeInTheDocument();
    const tabBtn = screen.getByTestId('opt-new-tab-btn');
    expect(tabBtn).toBeInTheDocument();

    // Clicking Tab button opens option chain as top tab and switches to chart workspace
    fireEvent.click(tabBtn);
    const store = useAppStore.getState();
    expect(store.activeWorkspace).toBe('chart');
    const createdTab = store.chartTabs.find((t) => t.id === store.activeTabId);
    expect(createdTab?.tabType).toBe('option-chain');
    expect(createdTab?.optionChainUnderlying).toBe('BTC');
  });

  it('renders EXCHANGE CLOSING status pill for NSE off-hours closing snapshot and expands embedded layout cleanly', async () => {
    vi.spyOn(backendClient, 'fetchSupportedOptionsUnderlyings').mockResolvedValue({
      provider: 'NSE',
      supportedUnderlyings: ['NIFTY', 'SBIN'],
      allSupported: { NSE: ['NIFTY', 'SBIN'] },
      timestampMs: Date.now(),
    });
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      ...mockOptionsSnapshot,
      underlying: 'SBIN',
      provider: 'NSE',
      exchange: 'NSE',
      spotPrice: 1123.9,
      status: 'DELAYED',
      statusReason: 'NSE closing/off-hours session snapshot (NSE regular market hours: 09:15-15:30 IST). Showing official exchange OI, IV & closing premiums.',
      dataProvenance: 'EXCHANGE_REAL',
      isStale: false,
    });

    act(() => {
      useAppStore.setState({
        activeWorkspace: 'options',
        optionChainUnderlying: 'SBIN',
        optionChainProvider: 'NSE',
      });
    });

    render(<OptionChainModal embedded={true} />);
    const embeddedWorkspace = screen.getByTestId('option-chain-workspace-embedded');
    expect(embeddedWorkspace.style.minHeight).toBe('0');
    expect(embeddedWorkspace.style.width).toBe('100%');

    const pill = await screen.findByTestId('option-chain-status-pill');
    expect(pill.textContent).toBe('STATUS: EXCHANGE CLOSING');
  });
});
