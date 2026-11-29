import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { ScannerHeaderSummary } from '../components/scanner/ScannerHeaderSummary';
import { ScannerLibraryPanel } from '../components/scanner/ScannerLibraryPanel';
import { ScannerChartPanel } from '../components/scanner/ScannerChartPanel';
import { ScannerLiveEventFeed } from '../components/scanner/ScannerLiveEventFeed';
import { ScannerConfigModal } from '../components/scanner/ScannerConfigModal';
import { ScannerWorkspace } from '../components/scanner/ScannerWorkspace';
import { backendClient } from '../services/backend-client';
import {
  useAppStore,
  DEFAULT_SCANNER_PREFERENCES,
  cloneScannerPreferences,
} from '../store/useAppStore';
import type { ScannerConfig, ScannerRuntimeStatus, UnifiedAlertEvent } from '../types/scanner';

// Mock CandlestickChartWorkspace to prevent canvas dependencies in unit tests
vi.mock('../components/chart/CandlestickChartWorkspace', () => ({
  CandlestickChartWorkspace: () => <div data-testid="mocked-candlestick-chart">Candlestick Chart Component</div>,
}));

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

describe('ISTS-6.5 — Dedicated Scanner Workspace & Top-Level Navigation', () => {
  beforeEach(() => {
    installMemoryLocalStorage();
    window.localStorage.removeItem('insiderview_scanner_prefs');
    window.localStorage.removeItem('insiderview_chart_tabs');
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'chart',
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        scanners: [],
        scannerStatuses: {},
        selectedScannerId: null,
        isScannerConfigModalOpen: false,
        scannerConfigToEdit: null,
        inspectedAlertEvent: null,
        scannerPreferences: cloneScannerPreferences(DEFAULT_SCANNER_PREFERENCES),
      });
    });
    vi.clearAllMocks();
  });

  it('renders top-level workspace switcher in TopToolbar with Chart and Scanner options', () => {
    render(<TopToolbar />);
    const chartTab = screen.getByTestId('workspace-nav-chart');
    const scannerTab = screen.getByTestId('workspace-nav-scanner');

    expect(chartTab).toBeInTheDocument();
    expect(scannerTab).toBeInTheDocument();
    expect(chartTab).toHaveTextContent('Chart');
    expect(scannerTab).toHaveTextContent('Scanner');

    // Default active workspace is chart
    expect(chartTab).toHaveClass('active');
    expect(scannerTab).not.toHaveClass('active');

    // Switch to scanner
    fireEvent.click(scannerTab);
    expect(useAppStore.getState().activeWorkspace).toBe('scanner');
  });

  it('renders ScannerHeaderSummary with operational telemetry metrics', () => {
    const mockScanners: ScannerConfig[] = [
      {
        schema_version: 1,
        scanner_id: 'sc-1',
        name: 'Scanner 1',
        provider: 'BINANCE',
        product_type: 'SPOT',
        instruments: ['BTCUSDT'],
        conditions: [],
        evaluation_config: { cooldown_ms: 1000, notify_on_trigger: true, max_alerts_per_minute: 60 },
        enabled: true,
      },
    ];

    const mockStatuses: Record<string, ScannerRuntimeStatus> = {
      'sc-1': {
        scanner_id: 'sc-1',
        name: 'Scanner 1',
        state: 'RUNNING',
        provider: 'BINANCE',
        product_type: 'SPOT',
        instruments: ['BTCUSDT', 'ETHUSDT'],
        active_leases: [],
        evaluation_count: 100,
        trigger_count: 5,
      },
    };

    render(
      <ScannerHeaderSummary
        scanners={mockScanners}
        statuses={mockStatuses}
        totalEventsCount={42}
        lastEventTimestampMs={Date.now() - 15000}
        deliveryHealth="HEALTHY"
      />
    );

    expect(screen.getByTestId('scanner-header-summary')).toBeInTheDocument();
    expect(screen.getByText('Total Scanners:')).toBeInTheDocument();
    expect(screen.getByText('Running:')).toBeInTheDocument();
    expect(screen.getByText('Monitored Instruments:')).toBeInTheDocument();
    expect(screen.getByText('Recent Events:')).toBeInTheDocument();
    expect(screen.getByText('FEED HEALTHY')).toBeInTheDocument();
  });

  it('renders ScannerLibraryPanel and triggers create scanner modal', () => {
    const onStart = vi.fn();
    const onStop = vi.fn();
    const onEdit = vi.fn();
    const onDuplicate = vi.fn();
    const onDelete = vi.fn();
    const onCreate = vi.fn();

    const mockScanner: ScannerConfig = {
      schema_version: 1,
      scanner_id: 'sc-test-1',
      name: 'BTC Whale Detector',
      provider: 'BINANCE',
      product_type: 'SPOT',
      instruments: ['BTCUSDT'],
      conditions: [{ type: 'BIG_TRADE', operator: 'GREATER_THAN_OR_EQUAL', parameters: { minimum_quantity: 10 } }],
      evaluation_config: { cooldown_ms: 5000, notify_on_trigger: true, max_alerts_per_minute: 60 },
      enabled: true,
    };

    const mockStatuses: Record<string, ScannerRuntimeStatus> = {
      'sc-test-1': {
        scanner_id: 'sc-test-1',
        name: 'BTC Whale Detector',
        state: 'RUNNING',
        provider: 'BINANCE',
        product_type: 'SPOT',
        instruments: ['BTCUSDT'],
        active_leases: ['BINANCE:SPOT:BTCUSDT:TRADES'],
        evaluation_count: 150,
        trigger_count: 3,
      },
    };

    render(
      <ScannerLibraryPanel
        scanners={[mockScanner]}
        statuses={mockStatuses}
        selectedScannerId="sc-test-1"
        onSelectScanner={vi.fn()}
        onStartScanner={onStart}
        onStopScanner={onStop}
        onEditScanner={onEdit}
        onDuplicateScanner={onDuplicate}
        onDeleteScanner={onDelete}
        onCreateScanner={onCreate}
        onRefresh={vi.fn()}
      />
    );

    expect(screen.getByTestId('scanner-library-panel')).toBeInTheDocument();
    expect(screen.getByText('BTC Whale Detector')).toBeInTheDocument();
    expect(screen.getByText('RUNNING')).toBeInTheDocument();

    // Click "New Scanner" button calls onCreate
    const createBtn = screen.getByTestId('create-scanner-btn');
    fireEvent.click(createBtn);
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('renders ScannerChartPanel with active scanner identity attribution HUD', () => {
    const statuses: Record<string, ScannerRuntimeStatus> = {
      'sc-btc-whale': {
        scanner_id: 'sc-btc-whale',
        name: 'BTC Whale Radar',
        state: 'RUNNING',
        provider: 'BINANCE',
        product_type: 'SPOT',
        instruments: ['BTCUSDT'],
        active_leases: [],
        evaluation_count: 200,
        trigger_count: 5,
      },
    };

    const mockScanners: ScannerConfig[] = [
      {
        schema_version: 1,
        scanner_id: 'sc-btc-whale',
        name: 'BTC Whale Radar',
        provider: 'BINANCE',
        product_type: 'SPOT',
        instruments: ['BTCUSDT'],
        conditions: [],
        evaluation_config: { cooldown_ms: 1000, notify_on_trigger: true, max_alerts_per_minute: 60 },
        enabled: true,
      },
    ];

    render(
      <ScannerChartPanel
        statuses={statuses}
        scanners={mockScanners}
        inspectedEvent={null}
        onClearInspectedEvent={vi.fn()}
        onInspectScanner={vi.fn()}
        onOpenChartWorkspace={vi.fn()}
      />
    );

    expect(screen.getByTestId('scanner-chart-panel')).toBeInTheDocument();
    expect(screen.getByTestId('mocked-candlestick-chart')).toBeInTheDocument();

    // Verify Active Scanners attribution identity chip
    const activeScannersHud = screen.getByTestId('active-scanners-identity-bar');
    expect(activeScannersHud).toBeInTheDocument();
    expect(activeScannersHud).toHaveTextContent('BTC Whale Radar');
  });

  it('renders ScannerLiveEventFeed with alert cards, inspect, ack, dismiss actions', () => {
    const onOpenChart = vi.fn();
    const onInspect = vi.fn();
    const onAck = vi.fn();
    const onDismiss = vi.fn();

    const mockAlert: UnifiedAlertEvent = {
      id: 'alt-evt-100',
      sourceEventId: 'src-100',
      sourceType: 'BIG_TRADE',
      scannerId: 'sc-whale-1',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      symbol: 'BTCUSDT',
      timestampMs: Date.now() - 5000,
      ingestedAtMs: Date.now() - 4990,
      category: 'VOLUME',
      severity: 'WARNING',
      title: 'Institutional Trade Detected',
      message: '15.5 BTC market buy @ $96,500.00',
      triggerPrice: 96500.0,
      executedQuantity: 15.5,
      aggressorSide: 'BUY',
      provenance: 'BINANCE_TRADES',
      lifecycleState: 'DELIVERED',
      dataQualityState: 'HEALTHY',
      fingerprint: 'fp-100',
      suppressionCount: 0,
      chartContext: {
        symbol: 'BTCUSDT',
        instrument_id: 'BINANCE:SPOT:BTCUSDT',
        timestamp_ms: Date.now() - 5000,
        target_price: 96500.0,
      },
    };

    render(
      <ScannerLiveEventFeed
        alerts={[mockAlert]}
        scanners={[]}
        onOpenChart={onOpenChart}
        onInspectEvent={onInspect}
        onInspectScanner={vi.fn()}
        onAcknowledgeAlert={onAck}
        onDismissAlert={onDismiss}
        onClearAll={vi.fn()}
      />
    );

    expect(screen.getByTestId('scanner-live-event-feed')).toBeInTheDocument();
    expect(screen.getByText('Institutional Trade Detected')).toBeInTheDocument();
    expect(screen.getByText('15.5 BTC market buy @ $96,500.00')).toBeInTheDocument();

    // Click "View Chart"
    const viewChartBtn = screen.getByTestId('event-view-chart-alt-evt-100');
    fireEvent.click(viewChartBtn);
    expect(onOpenChart).toHaveBeenCalledWith(mockAlert);

    // Click "Inspect"
    const inspectBtn = screen.getByTestId('event-inspect-alt-evt-100');
    fireEvent.click(inspectBtn);
    expect(onInspect).toHaveBeenCalledWith(mockAlert);

    // Click "Ack"
    const ackBtn = screen.getByTestId('event-ack-alt-evt-100');
    fireEvent.click(ackBtn);
    expect(onAck).toHaveBeenCalledWith('alt-evt-100');
  });

  it('enforces Exness quote-only guard in ScannerConfigModal', () => {
    const onSave = vi.fn().mockResolvedValue({ success: true });
    const onClose = vi.fn();

    render(
      <ScannerConfigModal
        isOpen={true}
        onClose={onClose}
        onSave={onSave}
      />
    );

    expect(screen.getByTestId('scanner-config-modal')).toBeInTheDocument();

    // Select EXNESS provider
    const providerSelect = screen.getByTestId('scanner-provider-select');
    fireEvent.change(providerSelect, { target: { value: 'EXNESS' } });

    // Exness Forex warning banner should be displayed
    expect(screen.getByTestId('exness-quote-warning')).toBeInTheDocument();
    expect(screen.getByText(/Exness Forex Strict Quote-Only Contract/i)).toBeInTheDocument();

    // Validate config button with empty name
    const validateBtn = screen.getByTestId('validate-scanner-config-btn');
    fireEvent.click(validateBtn);
    expect(screen.getByTestId('validation-error-banner')).toBeInTheDocument();
    expect(screen.getByText(/Scanner name is required/i)).toBeInTheDocument();
  });

  it('renders NIFTY 50, BANK NIFTY, BTCUSD, ETHUSD, and EURUSD live banner cards at top of blank Scanner page', () => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        tickerSnapshots: {
          'FYERS:INDEX:NIFTY50': {
            instrumentId: 'FYERS:INDEX:NIFTY50',
            lastPrice: 25642.5,
            changeAbs: 120.2,
            changePercent: 0.47,
            volume: 0,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
          'FYERS:INDEX:BANKNIFTY': {
            instrumentId: 'FYERS:INDEX:BANKNIFTY',
            lastPrice: 57980.15,
            changeAbs: -115.4,
            changePercent: -0.2,
            volume: 0,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
          'BINANCE:SPOT:BTCUSDT': {
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            lastPrice: 96420.5,
            changeAbs: 1420.0,
            changePercent: 1.49,
            volume: 12000,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
          'BINANCE:SPOT:ETHUSDT': {
            instrumentId: 'BINANCE:SPOT:ETHUSDT',
            lastPrice: 3625.8,
            changeAbs: -22.5,
            changePercent: -0.62,
            volume: 85000,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
          'EXNESS:FOREX:EURUSD': {
            instrumentId: 'EXNESS:FOREX:EURUSD',
            lastPrice: 1.05432,
            changeAbs: 0.00125,
            changePercent: 0.12,
            volume: 0,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
        },
      });
    });

    render(<ScannerWorkspace />);
    const banner = screen.getByTestId('scanner-top-banner');
    expect(banner).toBeInTheDocument();
    expect(screen.getByTestId('scanner-split-body')).toBeInTheDocument();
    expect(screen.getByTestId('scanner-title-item-smart-strike-picker')).toHaveTextContent('Smart Strike Picker');
    expect(screen.getByTestId('smart-strike-picker')).toBeInTheDocument();

    expect(screen.getByTestId('scanner-banner-card-nifty50')).toHaveTextContent('NIFTY 50');
    expect(screen.getByTestId('scanner-banner-price-nifty50')).toHaveTextContent('₹25,642.50');
    expect(screen.getByTestId('scanner-banner-pct-nifty50')).toHaveTextContent('+0.47%');

    expect(screen.getByTestId('scanner-banner-card-banknifty')).toHaveTextContent('BANK NIFTY');
    expect(screen.getByTestId('scanner-banner-price-banknifty')).toHaveTextContent('₹57,980.15');
    expect(screen.getByTestId('scanner-banner-pct-banknifty')).toHaveTextContent('-0.20%');

    expect(screen.getByTestId('scanner-banner-card-btcusd')).toHaveTextContent('BTCUSD');
    expect(screen.getByTestId('scanner-banner-price-btcusd')).toHaveTextContent('$96,420.50');
    expect(screen.getByTestId('scanner-banner-pct-btcusd')).toHaveTextContent('+1.49%');

    expect(screen.getByTestId('scanner-banner-card-ethusd')).toHaveTextContent('ETHUSD');
    expect(screen.getByTestId('scanner-banner-price-ethusd')).toHaveTextContent('$3,625.80');
    expect(screen.getByTestId('scanner-banner-pct-ethusd')).toHaveTextContent('-0.62%');

    expect(screen.getByTestId('scanner-banner-card-eurusd')).toHaveTextContent('EURUSD');
    expect(screen.getByTestId('scanner-banner-price-eurusd')).toHaveTextContent('1.05432');
    expect(screen.getByTestId('scanner-banner-pct-eurusd')).toHaveTextContent('+0.12%');

    fireEvent.click(screen.getByTestId('scanner-banner-card-eurusd'));
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
    expect(useAppStore.getState().selectedSymbol).toBe('EURUSD');
  });

  it('proactively hydrates live prices for the 5 banner instruments on mount even when RightMarketDock is unmounted', async () => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        tickerSnapshots: {},
      });
    });

    vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (params) => {
      const sym = String(params.symbol || '').toUpperCase();
      const priceMap: Record<string, [number, number]> = {
        'NIFTY 50': [25500, 25650],
        BANKNIFTY: [57900, 58100],
        BTCUSD: [95000, 96500],
        ETHUSD: [3600, 3650],
        EURUSD: [1.051, 1.0545],
      };
      const [prevClose, close] = priceMap[sym] ?? [100, 102];
      return {
        instrumentId: params.instrumentId || sym,
        symbol: sym,
        timeframe: params.timeframe,
        count: 2,
        candles: [
          {
            instrumentId: params.instrumentId || sym,
            symbol: sym,
            timeframe: params.timeframe,
            openTimeMs: 1795800000000,
            open: prevClose,
            high: prevClose,
            low: prevClose,
            close: prevClose,
            volume: 100,
            isComplete: true,
            source: 'TEST',
            ingestedAt: '2026-11-28T00:00:00Z',
          },
          {
            instrumentId: params.instrumentId || sym,
            symbol: sym,
            timeframe: params.timeframe,
            openTimeMs: 1795803600000,
            open: prevClose,
            high: close,
            low: prevClose,
            close,
            volume: 200,
            isComplete: true,
            source: 'TEST',
            ingestedAt: '2026-11-28T01:00:00Z',
          },
        ],
        gaps: [],
      };
    });

    render(<ScannerWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('scanner-banner-price-nifty50')).toHaveTextContent('₹25,650.00');
      expect(screen.getByTestId('scanner-banner-price-banknifty')).toHaveTextContent('₹58,100.00');
      expect(screen.getByTestId('scanner-banner-price-btcusd')).toHaveTextContent('$96,500.00');
      expect(screen.getByTestId('scanner-banner-price-ethusd')).toHaveTextContent('$3,650.00');
      expect(screen.getByTestId('scanner-banner-price-eurusd')).toHaveTextContent('1.05450');
    });
  });

  it('falls back to NSE OptionChain spotPrice for BANK NIFTY when historical candles are empty', async () => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        tickerSnapshots: {},
      });
    });

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:BANKNIFTY',
      symbol: 'BANKNIFTY',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params) => ({
      underlying: params.underlying || 'BANKNIFTY',
      provider: 'NSE',
      availableExpiries: ['2026-12-03'],
      selectedExpiry: '2026-12-03',
      dte: 5,
      spotPrice: params.underlying === 'NIFTY' ? 25607.2 : 63040.9,
      spotChange24hPct: params.underlying === 'NIFTY' ? -1.07 : -0.78,
      pcrRatio: 0.95,
      maxPainStrike: 63000,
      totalCallOi: 1000,
      totalPutOi: 950,
      netGexUsd: 0,
      gammaFlipStrike: 63000,
      coverageStatus: 'FULL',
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
      strikes: [],
    }));

    render(<ScannerWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('scanner-banner-price-nifty50')).toHaveTextContent('₹25,607.20');
      expect(screen.getByTestId('scanner-banner-pct-nifty50')).toHaveTextContent('-1.07%');
      expect(screen.getByTestId('scanner-banner-price-banknifty')).toHaveTextContent('₹63,040.90');
      expect(screen.getByTestId('scanner-banner-pct-banknifty')).toHaveTextContent('-0.78%');
    });
  });

  it('ranks optimal option strikes in SmartStrikePicker across Bullish/Bearish/Budget filters and opens strike chart', async () => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        tickerSnapshots: {},
      });
    });

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      underlying: 'NIFTY',
      provider: 'NSE',
      availableExpiries: ['2026-12-03', '2026-12-10'],
      selectedExpiry: '2026-12-03',
      dte: 5,
      spotPrice: 25600,
      spotChange24hPct: 0.42,
      pcrRatio: 1.15,
      maxPainStrike: 25600,
      callGammaWallStrike: 25800,
      putGammaWallStrike: 25500,
      totalCallOi: 500000,
      totalPutOi: 575000,
      contractMultiplier: 75,
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
      strikes: [
        {
          strike: 25550,
          isAtm: false,
          distanceFromSpotPct: -0.2,
          call: {
            symbol: 'NIFTY26DEC25550CE',
            strike: 25550,
            side: 'CALL',
            expiry: '2026-12-03',
            expiryDateFormatted: '03 Dec',
            dte: 5,
            ltp: 195,
            bid: 194.5,
            ask: 195.2,
            iv: 13.4,
            delta: 0.58,
            theta: -8.5,
            oi: 240000,
            oiChange: 45000,
            volume: 320000,
            isItm: true,
          },
          put: {
            symbol: 'NIFTY26DEC25550PE',
            strike: 25550,
            side: 'PUT',
            expiry: '2026-12-03',
            expiryDateFormatted: '03 Dec',
            dte: 5,
            ltp: 140,
            bid: 139.5,
            ask: 140.2,
            iv: 13.8,
            delta: -0.42,
            theta: -7.2,
            oi: 180000,
            oiChange: 22000,
            volume: 150000,
            isItm: false,
          },
        },
        {
          strike: 25800,
          isAtm: false,
          distanceFromSpotPct: 0.78,
          call: {
            symbol: 'NIFTY26DEC25800CE',
            strike: 25800,
            side: 'CALL',
            expiry: '2026-12-03',
            expiryDateFormatted: '03 Dec',
            dte: 5,
            ltp: 72,
            bid: 68,
            ask: 76,
            iv: 14.9,
            delta: 0.28,
            theta: -6.8,
            oi: 410000,
            oiChange: 10000,
            volume: 65000,
            isItm: false,
          },
          put: {
            symbol: 'NIFTY26DEC25800PE',
            strike: 25800,
            side: 'PUT',
            expiry: '2026-12-03',
            expiryDateFormatted: '03 Dec',
            dte: 5,
            ltp: 280,
            bid: 279,
            ask: 281,
            iv: 14.2,
            delta: -0.72,
            theta: -6.1,
            oi: 90000,
            oiChange: 5000,
            volume: 42000,
            isItm: true,
          },
        },
      ],
    });

    render(<ScannerWorkspace />);

    // Bullish Scalp picks tight-spread Δ 0.58 25550 CE as #1 BEST PICK (no Entry/SL/TP clutter)
    const bestCard = await screen.findByTestId('ssp-best-pick-card');
    expect(bestCard).toHaveTextContent('25550 CE');
    expect(bestCard).toHaveTextContent('₹14,625.00'); // 195 * 75 lot size
    expect(screen.queryByText(/ENTRY \(LTP\)/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/STOP LOSS/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/SL \/ TARGET/i)).not.toBeInTheDocument();

    // Switch to Bearish (Buy PE)
    fireEvent.click(screen.getByTestId('ssp-bias-BEARISH_BUY'));
    await waitFor(() => {
      expect(screen.getByTestId('ssp-best-pick-card')).toHaveTextContent('25550 PE');
    });

    // Click Open Chart on best pick opens OPTION:<symbol> chart tab
    fireEvent.click(screen.getByTestId('ssp-best-open-chart-btn'));
    const store = useAppStore.getState();
    expect(store.activeWorkspace).toBe('chart');
    expect(store.selectedSymbol).toBe('NIFTY26DEC25550PE');
    expect(store.selectedInstrumentId).toBe('OPTION:NIFTY26DEC25550PE');
  });

  it('supports NSE/Crypto switching and searching any F&O stock via Search button in SmartStrikePicker', async () => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        tickerSnapshots: {},
      });
    });

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    vi.spyOn(backendClient, 'fetchSupportedOptionsUnderlyings').mockResolvedValue({
      provider: 'NSE',
      supportedUnderlyings: ['NIFTY', 'BANKNIFTY', 'RELIANCE', 'TCS'],
      allSupported: { NSE: ['NIFTY', 'BANKNIFTY', 'RELIANCE', 'TCS'], DERIBIT: ['BTC', 'ETH'] },
      timestampMs: Date.now(),
    });

    const chainSpy = vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params) => {
      const und = (params.underlying || 'NIFTY').toUpperCase();
      const isCrypto = params.provider === 'DERIBIT';
      const baseSpot = und === 'RELIANCE' ? 1295 : und === 'BTC' ? 96200 : 25600;
      const strikeVal = und === 'RELIANCE' ? 1300 : und === 'BTC' ? 96000 : 25600;
      return {
        underlying: und,
        provider: params.provider || 'NSE',
        availableExpiries: ['2026-12-24'],
        selectedExpiry: '2026-12-24',
        dte: 12,
        spotPrice: baseSpot,
        spotChange24hPct: 1.1,
        pcrRatio: 1.05,
        totalCallOi: 200000,
        totalPutOi: 210000,
        contractMultiplier: isCrypto ? 1 : 500,
        source: isCrypto ? 'DERIBIT_PUBLIC' : 'NSE_PUBLIC_LIVE',
        dataProvenance: 'EXCHANGE_REAL',
        updatedAtMs: Date.now(),
        strikes: [
          {
            strike: strikeVal,
            isAtm: true,
            distanceFromSpotPct: 0.1,
            call: {
              symbol: `${und}26DEC${strikeVal}CE`,
              strike: strikeVal,
              side: 'CALL',
              expiry: '2026-12-24',
              expiryDateFormatted: '24 Dec',
              dte: 12,
              ltp: isCrypto ? 1850 : 34.5,
              bid: isCrypto ? 1845 : 34.3,
              ask: isCrypto ? 1855 : 34.7,
              iv: 24.5,
              delta: 0.52,
              theta: -1.4,
              oi: 120000,
              oiChange: 15000,
              volume: 95000,
              isItm: false,
            },
            put: {
              symbol: `${und}26DEC${strikeVal}PE`,
              strike: strikeVal,
              side: 'PUT',
              expiry: '2026-12-24',
              expiryDateFormatted: '24 Dec',
              dte: 12,
              ltp: isCrypto ? 1720 : 31.0,
              bid: isCrypto ? 1715 : 30.8,
              ask: isCrypto ? 1725 : 31.2,
              iv: 25.0,
              delta: -0.48,
              theta: -1.2,
              oi: 110000,
              oiChange: 10000,
              volume: 82000,
              isItm: false,
            },
          },
        ],
      };
    });

    render(<ScannerWorkspace />);
    await screen.findByTestId('ssp-best-pick-card');

    // Search RELIANCE and click Search button
    const searchInput = screen.getByTestId('ssp-search-input');
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: 'RELIANCE' } });
    fireEvent.click(screen.getByTestId('ssp-search-btn'));

    await waitFor(() => {
      expect(chainSpy).toHaveBeenCalledWith(
        expect.objectContaining({ underlying: 'RELIANCE', provider: 'NSE' }),
      );
      expect(screen.getByTestId('ssp-active-underlying-badge')).toHaveTextContent('RELIANCE (NSE)');
      expect(screen.getByTestId('ssp-best-pick-card')).toHaveTextContent('1300 CE');
    });

    // Switch Market to Crypto -> defaults to BTC via DERIBIT
    fireEvent.click(screen.getByTestId('ssp-market-CRYPTO'));
    await waitFor(() => {
      expect(chainSpy).toHaveBeenCalledWith(
        expect.objectContaining({ underlying: 'BTC', provider: 'DERIBIT' }),
      );
      expect(screen.getByTestId('ssp-active-underlying-badge')).toHaveTextContent('BTC (Crypto)');
      expect(screen.getByTestId('ssp-best-pick-card')).toHaveTextContent('96000 CE');
    });
  });

  it('renders NSE Top 10 Gainers & Losers panel and cross-launches SmartStrikePicker on Strikes click', async () => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        tickerSnapshots: {},
      });
    });

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    const moversSpy = vi.spyOn(backendClient, 'fetchNseTopMovers').mockResolvedValue({
      universe: 'NIFTY',
      limit: 10,
      status: 'LIVE',
      source: 'NSE_PUBLIC_LIVE',
      updatedAtMs: Date.now(),
      gainers: [
        {
          symbol: 'RELIANCE',
          series: 'EQ',
          ltp: 1310.0,
          prevPrice: 1270.0,
          openPrice: 1275.0,
          highPrice: 1315.0,
          lowPrice: 1272.0,
          changeAbs: 40.0,
          perChange: 3.15,
          tradeQuantity: '200 L',
          turnover: '2620 Cr',
        },
      ],
      losers: [
        {
          symbol: 'INFY',
          series: 'EQ',
          ltp: 1750.0,
          prevPrice: 1800.0,
          openPrice: 1795.0,
          highPrice: 1798.0,
          lowPrice: 1745.0,
          changeAbs: -50.0,
          perChange: -2.78,
          tradeQuantity: '45 L',
          turnover: '790 Cr',
        },
      ],
    });

    const chainSpy = vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      underlying: 'RELIANCE',
      provider: 'NSE',
      availableExpiries: ['2026-12-24'],
      selectedExpiry: '2026-12-24',
      dte: 12,
      spotPrice: 1310,
      spotChange24hPct: 3.15,
      pcrRatio: 1.2,
      totalCallOi: 100000,
      totalPutOi: 120000,
      contractMultiplier: 500,
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
      strikes: [],
    });

    render(<ScannerWorkspace />);
    fireEvent.click(screen.getByTestId('scanner-title-item-nse-movers'));

    await waitFor(() => {
      expect(moversSpy).toHaveBeenCalledWith({ universe: 'NIFTY', limit: 10 });
      expect(screen.getByTestId('nse-gainers-row-RELIANCE')).toHaveTextContent('+3.15%');
      expect(screen.getByTestId('nse-losers-row-INFY')).toHaveTextContent('-2.78%');
    });

    // Clicking Strikes on a Gainer cross-launches SmartStrikePicker for that stock with Bullish CE
    fireEvent.click(screen.getByTestId('nse-gainers-strikes-RELIANCE'));
    await waitFor(() => {
      expect(screen.getByTestId('smart-strike-picker')).toBeInTheDocument();
      expect(chainSpy).toHaveBeenCalledWith(
        expect.objectContaining({ underlying: 'RELIANCE', provider: 'NSE' }),
      );
    });
  });

  it('scans NSE & BTC option chains for OI Support/Resistance and GEX Call/Put Walls', async () => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        tickerSnapshots: {},
      });
    });

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      underlying: 'NIFTY',
      provider: 'NSE',
      availableExpiries: [],
      selectedExpiry: '',
      dte: 0,
      spotPrice: 25600,
      spotChange24hPct: 0,
      pcrRatio: 1,
      totalCallOi: 0,
      totalPutOi: 0,
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
      strikes: [],
    });

    const wallSpy = vi.spyOn(backendClient, 'fetchOptionWallScan').mockResolvedValue({
      market: 'ALL',
      wallFilter: 'ALL',
      thresholdPct: 1.0,
      summary: {
        scannedCount: 2,
        matchedCount: 2,
        atOiSupport: 1,
        atOiResistance: 0,
        atGexPutWall: 0,
        atGexCallWall: 1,
      },
      results: [
        {
          underlying: 'NIFTY',
          market: 'NSE',
          provider: 'NSE',
          spotPrice: 25605,
          spotChange24hPct: 0.4,
          selectedExpiry: '2026-12-03',
          dte: 4,
          pcrRatio: 1.12,
          maxPainStrike: 25600,
          oiSupportStrike: 25600,
          oiResistanceStrike: 25900,
          gexPutWallStrike: 25550,
          gexCallWallStrike: 25800,
          netGexUsd: 1200000,
          nearestWallType: 'OI_SUPPORT',
          nearestWallLabel: 'OI Support',
          nearestWallStrike: 25600,
          nearestDistancePct: 0.02,
          proximityStatus: 'AT_WALL',
          matchedWalls: [
            {
              type: 'OI_SUPPORT',
              label: 'OI Support',
              strike: 25600,
              distancePct: 0.02,
              signedDistancePct: -0.02,
            },
          ],
          allWalls: [],
          dataProvenance: 'EXCHANGE_REAL',
        },
        {
          underlying: 'BTC',
          market: 'CRYPTO',
          provider: 'DERIBIT',
          spotPrice: 96100,
          spotChange24hPct: -0.5,
          selectedExpiry: '2026-12-25',
          dte: 26,
          pcrRatio: 0.91,
          maxPainStrike: 95000,
          oiSupportStrike: 90000,
          oiResistanceStrike: 100000,
          gexPutWallStrike: 92000,
          gexCallWallStrike: 96500,
          netGexUsd: 4500000,
          nearestWallType: 'GEX_CALL_WALL',
          nearestWallLabel: 'GEX Call Wall',
          nearestWallStrike: 96500,
          nearestDistancePct: 0.42,
          proximityStatus: 'NEAR_WALL',
          matchedWalls: [
            {
              type: 'GEX_CALL_WALL',
              label: 'GEX Call Wall',
              strike: 96500,
              distancePct: 0.42,
              signedDistancePct: 0.42,
            },
          ],
          allWalls: [],
          dataProvenance: 'EXCHANGE_REAL',
        },
      ],
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);
    fireEvent.click(screen.getByTestId('scanner-title-item-option-walls'));

    await waitFor(() => {
      expect(wallSpy).toHaveBeenCalledWith({
        market: 'ALL',
        thresholdPct: 1.0,
        wallFilter: 'ALL',
      });
      expect(screen.getByTestId('ows-row-NIFTY')).toHaveTextContent('OI Support (25600)');
      expect(screen.getByTestId('ows-row-BTC')).toHaveTextContent('GEX Call Wall (96500)');
    });

    // Cross-launch SmartStrikePicker from GEX Call Wall BTC row -> CRYPTO BTC
    fireEvent.click(screen.getByTestId('ows-strikes-BTC'));
    await waitFor(() => {
      expect(screen.getByTestId('smart-strike-picker')).toBeInTheDocument();
      expect(screen.getByTestId('ssp-active-underlying-badge')).toHaveTextContent('BTC (Crypto)');
    });
  });

  it('persists Scanner active tool, filters, and active Scanner tab across unmount and app restart', async () => {
    vi.spyOn(backendClient, 'fetchOptionWallScan').mockResolvedValue({
      market: 'CRYPTO',
      thresholdPct: 2.0,
      wallFilter: 'GEX_CALL_WALL',
      summary: {
        scannedCount: 0,
        matchedCount: 0,
        atOiSupport: 0,
        atOiResistance: 0,
        atGexPutWall: 0,
        atGexCallWall: 0,
      },
      results: [],
      updatedAtMs: Date.now(),
    });
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params) => ({
      underlying: (params.underlying || 'NIFTY').toUpperCase(),
      provider: params.provider || 'NSE',
      availableExpiries: ['2026-12-01', '2026-12-08'],
      selectedExpiry: params.expiry || '2026-12-08',
      dte: 5,
      spotPrice: 2950,
      spotChange24hPct: 0.25,
      pcrRatio: 0.9,
      maxPainStrike: 2940,
      totalCallOi: 100000,
      totalPutOi: 90000,
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      strikes: [],
      updatedAtMs: Date.now(),
    }));

    // Navigate to Scanner tab via store (writes insiderview_chart_tabs)
    act(() => {
      useAppStore.getState().setActiveWorkspace('scanner');
    });

    const { unmount } = render(<ScannerWorkspace />);

    // Wait for initial NIFTY chain load to finish before clicking Search
    await waitFor(() => {
      expect(screen.getByTestId('ssp-search-btn')).not.toBeDisabled();
    });

    // Configure Smart Strike Picker state and verify persistence into localStorage
    const searchInput = screen.getByTestId('ssp-search-input');
    fireEvent.change(searchInput, { target: { value: 'RELIANCE' } });
    fireEvent.click(screen.getByTestId('ssp-search-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('ssp-active-underlying-badge')).toHaveTextContent('RELIANCE (NSE)');
    });
    fireEvent.click(screen.getByTestId('ssp-bias-BEARISH_BUY'));
    fireEvent.click(screen.getByTestId('ssp-style-SWING'));
    fireEvent.change(screen.getByTestId('ssp-budget-input'), { target: { value: '15000' } });

    // Switch to OI & GEX Wall Scanner & configure filters
    fireEvent.click(screen.getByTestId('scanner-title-item-option-walls'));
    fireEvent.click(screen.getByTestId('ows-market-CRYPTO'));
    fireEvent.click(screen.getByTestId('ows-filter-GEX_CALL_WALL'));
    fireEvent.click(screen.getByTestId('ows-tolerance-2'));
    fireEvent.click(screen.getByTestId('ows-only-matched-toggle'));

    await waitFor(() => {
      const savedPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
      expect(savedPrefs.activeTool).toBe('option-walls');
      expect(savedPrefs.optionWalls).toEqual({
        market: 'CRYPTO',
        wallFilter: 'GEX_CALL_WALL',
        thresholdPct: 2.0,
        onlyMatched: true,
      });
      expect(savedPrefs.strikePicker.underlying).toBe('RELIANCE');
      expect(savedPrefs.strikePicker.bias).toBe('BEARISH_BUY');
      expect(savedPrefs.strikePicker.style).toBe('SWING');
      expect(savedPrefs.strikePicker.maxCapital).toBe('15000');
    });

    unmount();

    // Simulate full Electron/browser restart via vi.resetModules() keeping localStorage intact
    vi.resetModules();
    const freshStoreMod = await import('../store/useAppStore');
    const freshState = freshStoreMod.useAppStore.getState();

    expect(freshState.activeWorkspace).toBe('scanner');
    expect(freshState.chartTabs.some((t) => t.id === freshState.activeTabId && t.tabType === 'scanner')).toBe(
      true,
    );
    expect(freshState.scannerPreferences.activeTool).toBe('option-walls');
    expect(freshState.scannerPreferences.optionWalls).toEqual({
      market: 'CRYPTO',
      wallFilter: 'GEX_CALL_WALL',
      thresholdPct: 2.0,
      onlyMatched: true,
    });
    expect(freshState.scannerPreferences.strikePicker.underlying).toBe('RELIANCE');
    expect(freshState.scannerPreferences.strikePicker.bias).toBe('BEARISH_BUY');
    expect(freshState.scannerPreferences.strikePicker.style).toBe('SWING');
    expect(freshState.scannerPreferences.strikePicker.maxCapital).toBe('15000');
  });

  it('restores Scanner workspace & preferences when authenticating from SQLite profile even without localStorage tabs', async () => {
    window.localStorage?.removeItem('insiderview_chart_tabs');
    window.localStorage?.removeItem('insiderview_scanner_prefs');

    act(() => {
      useAppStore.getState().setAuthenticatedSession({
        authenticated: true,
        user: {
          id: 'u-scan-1',
          fullName: 'Trader',
          email: 'trader@example.com',
          termsAcceptedAt: new Date().toISOString(),
          termsVersion: '1.0',
          isActive: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          lastLoginAt: new Date().toISOString(),
          version: 1,
        },
        workspace: {
          workspace_profile: {
            value: {
              activeWorkspace: 'scanner',
              scannerPreferences: {
                activeTool: 'nse-movers',
                strikePicker: {
                  market: 'CRYPTO',
                  underlying: 'BTC',
                  selectedExpiry: '2026-12-25',
                  bias: 'NEUTRAL_SELL',
                  style: 'SAFE_ITM',
                  maxCapital: '2500',
                },
                nseMovers: {
                  universe: 'FOSec',
                },
                optionWalls: {
                  market: 'NSE',
                  wallFilter: 'OI_SUPPORT',
                  thresholdPct: 0.5,
                  onlyMatched: true,
                },
              },
            },
          },
        },
      });
    });

    const state = useAppStore.getState();
    expect(state.activeWorkspace).toBe('scanner');
    expect(state.chartTabs.some((t) => t.id === state.activeTabId && t.tabType === 'scanner')).toBe(true);
    expect(state.scannerPreferences.activeTool).toBe('nse-movers');
    expect(state.scannerPreferences.nseMovers.universe).toBe('FOSec');
    expect(state.scannerPreferences.strikePicker.underlying).toBe('BTC');
    expect(state.scannerPreferences.strikePicker.bias).toBe('NEUTRAL_SELL');
    expect(state.scannerPreferences.optionWalls.market).toBe('NSE');
    expect(state.scannerPreferences.optionWalls.onlyMatched).toBe(true);
  });

  it('renders FII / DII Money Flow & F&O Positioning with interactive multi-line SVG chart and persisted controls', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      underlying: 'NIFTY',
      provider: 'NSE',
      availableExpiries: [],
      selectedExpiry: '',
      dte: 0,
      spotPrice: 25600,
      spotChange24hPct: 0,
      pcrRatio: 1,
      totalCallOi: 0,
      totalPutOi: 0,
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      strikes: [],
      updatedAtMs: Date.now(),
    });

    const fiiDiiSpy = vi.spyOn(backendClient, 'fetchFiiDiiFlow').mockResolvedValue({
      days: 15,
      latestCashDate: '2026-11-27',
      latestFnoDate: '2026-11-27',
      latestCash: {
        date: '2026-11-27',
        label: '27 Nov',
        fiiBuyCr: 14259.45,
        fiiSellCr: 12625.12,
        fiiNetCr: 1634.33,
        diiBuyCr: 17263.65,
        diiSellCr: 17820.07,
        diiNetCr: -556.42,
        combinedNetCr: 1077.91,
      },
      latestParticipants: [
        {
          participant: 'FII',
          futIdxLong: 36644,
          futIdxShort: 129516,
          futIdxNet: -92872,
          futIdxLongPct: 22.05,
          futStkLong: 3397359,
          futStkShort: 2555574,
          futStkNet: 841785,
          optIdxCallLong: 738171,
          optIdxCallShort: 902148,
          optIdxCallNet: -163977,
          optIdxPutLong: 840936,
          optIdxPutShort: 526515,
          optIdxPutNet: 314421,
          totalLong: 5363170,
          totalShort: 4468459,
          totalNet: 894711,
        },
        {
          participant: 'DII',
          futIdxLong: 54691,
          futIdxShort: 43696,
          futIdxNet: 10995,
          futIdxLongPct: 55.59,
          futStkLong: 306446,
          futStkShort: 4280765,
          futStkNet: -3974319,
          optIdxCallLong: 8720,
          optIdxCallShort: 2133,
          optIdxCallNet: 6587,
          optIdxPutLong: 48252,
          optIdxPutShort: 2423,
          optIdxPutNet: 45829,
          totalLong: 462988,
          totalShort: 4606773,
          totalNet: -4143785,
        },
      ],
      summary: {
        cashSessionCount: 2,
        fnoSessionCount: 2,
        fiiIdxFutLongPct: 22.05,
        fiiIdxFutBias: 'BEARISH',
        fiiIdxFutNet: -92872,
        fiiIdxFutNetChange: 2128,
        diiIdxFutNet: 10995,
        clientIdxFutLongPct: 69.25,
        fii5dCashNetCr: 1134.33,
        dii5dCashNetCr: 443.58,
      },
      history: [
        {
          date: '2026-11-26',
          label: '26 Nov',
          cash: {
            date: '2026-11-26',
            label: '26 Nov',
            fiiBuyCr: 12000,
            fiiSellCr: 12500,
            fiiNetCr: -500,
            diiBuyCr: 11000,
            diiSellCr: 10000,
            diiNetCr: 1000,
            combinedNetCr: 500,
          },
          fno: {
            fiiFutIdxLong: 35000,
            fiiFutIdxShort: 130000,
            fiiFutIdxNet: -95000,
            fiiFutIdxLongPct: 21.21,
            fiiFutStkNet: 800000,
            fiiOptCallNet: -120000,
            fiiOptPutNet: 250000,
            diiFutIdxNet: 9000,
            diiFutIdxLongPct: 54.0,
            clientFutIdxNet: 88000,
            clientFutIdxLongPct: 68.0,
            proFutIdxNet: -2000,
          },
        },
        {
          date: '2026-11-27',
          label: '27 Nov',
          cash: {
            date: '2026-11-27',
            label: '27 Nov',
            fiiBuyCr: 14259.45,
            fiiSellCr: 12625.12,
            fiiNetCr: 1634.33,
            diiBuyCr: 17263.65,
            diiSellCr: 17820.07,
            diiNetCr: -556.42,
            combinedNetCr: 1077.91,
          },
          fno: {
            fiiFutIdxLong: 36644,
            fiiFutIdxShort: 129516,
            fiiFutIdxNet: -92872,
            fiiFutIdxLongPct: 22.05,
            fiiFutStkNet: 841785,
            fiiOptCallNet: -163977,
            fiiOptPutNet: 314421,
            diiFutIdxNet: 10995,
            diiFutIdxLongPct: 55.59,
            clientFutIdxNet: 89418,
            clientFutIdxLongPct: 69.25,
            proFutIdxNet: -7541,
          },
        },
      ],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);
    fireEvent.click(screen.getByTestId('scanner-title-item-fii-dii'));

    await waitFor(() => {
      expect(fiiDiiSpy).toHaveBeenCalledWith({ days: 15, refresh: false });
      expect(screen.getByTestId('fii-dii-flow-panel')).toBeInTheDocument();
      expect(screen.getByTestId('fii-dii-card-fii-cash')).toHaveTextContent('+₹1,634.33 Cr');
      expect(screen.getByTestId('fii-dii-card-dii-cash')).toHaveTextContent('-₹556.42 Cr');
      expect(screen.getByTestId('fii-dii-card-fno-bias')).toHaveTextContent('22.05%');
      expect(screen.getByTestId('fii-dii-line-chart')).toBeInTheDocument();
      expect(screen.getByTestId('fii-dii-series-fiiFutIdxNet')).toBeInTheDocument();
      expect(screen.getByTestId('fii-dii-participant-FII')).toHaveTextContent('-92,872');
    });

    // Switch Line Chart mode to Cash Net (₹ Cr) and lookback to 30D — should persist in store & localStorage
    fireEvent.click(screen.getByTestId('fii-dii-mode-CASH_NET'));
    fireEvent.click(screen.getByTestId('fii-dii-days-30'));

    await waitFor(() => {
      expect(screen.getByTestId('fii-dii-series-fiiNetCr')).toBeInTheDocument();
      expect(screen.getByTestId('fii-dii-series-diiNetCr')).toBeInTheDocument();
      expect(fiiDiiSpy).toHaveBeenCalledWith({ days: 30, refresh: false });
      const savedPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
      expect(savedPrefs.activeTool).toBe('fii-dii');
      expect(savedPrefs.fiiDii).toEqual({ days: 30, chartMode: 'CASH_NET' });
    });
  });

  it('renders NSE Sector Rotation & Money Flow with 4-quadrant SVG, persistence, and constituent drilldown', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params) => ({
      underlying: (params.underlying || 'TATASTEEL').toUpperCase(),
      provider: params.provider || 'NSE',
      availableExpiries: ['2026-12-24'],
      selectedExpiry: '2026-12-24',
      dte: 10,
      spotPrice: 155,
      spotChange24hPct: 2.1,
      pcrRatio: 1.0,
      totalCallOi: 100000,
      totalPutOi: 100000,
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      strikes: [],
      updatedAtMs: Date.now(),
    }));

    const srSpy = vi.spyOn(backendClient, 'fetchSectorRotation').mockResolvedValue({
      timeframe: '1D',
      benchmark: {
        index: 'NIFTY 50',
        last: 25607.2,
        pct1d: -1.07,
        pct1w: -0.75,
        pct1m: 12.56,
        pct1y: -2.32,
        advances: 10,
        declines: 40,
      },
      summary: {
        totalSectors: 2,
        inflowCount: 1,
        outflowCount: 1,
        topInflowSector: 'METAL',
        topOutflowSector: 'IT',
      },
      sectors: [
        {
          index: 'NIFTY METAL',
          shortName: 'METAL',
          last: 11878,
          pct1d: 1.4,
          pct1w: -3.2,
          pct1m: 0.6,
          pct1y: 15.62,
          activePct: 1.4,
          rs1d: 2.47,
          rs1w: -2.45,
          rs1m: -11.96,
          activeRs: 2.47,
          trendRs: -2.45,
          momentumRs: 2.47,
          advances: 14,
          declines: 1,
          unchanged: 0,
          breadthPct: 93.3,
          dist52wHighPct: -4.9,
          pe: 18.2,
          pb: 2.1,
          quadrant: 'IMPROVING_INFLOW',
          flowDirection: 'INFLOW',
          flowScore: 44.9,
          keyStocks: ['TATASTEEL', 'HINDALCO'],
        },
        {
          index: 'NIFTY IT',
          shortName: 'IT',
          last: 32758.1,
          pct1d: -1.88,
          pct1w: 4.58,
          pct1m: 1.77,
          pct1y: -12.52,
          activePct: -1.88,
          rs1d: -0.81,
          rs1w: 5.33,
          rs1m: -10.79,
          activeRs: -0.81,
          trendRs: 5.33,
          momentumRs: -0.81,
          advances: 2,
          declines: 8,
          unchanged: 0,
          breadthPct: 20.0,
          dist52wHighPct: -18.1,
          pe: 26.5,
          pb: 6.8,
          quadrant: 'WEAKENING_OUTFLOW',
          flowDirection: 'OUTFLOW',
          flowScore: -24.1,
          keyStocks: ['TCS', 'INFY'],
        },
      ],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);
    fireEvent.click(screen.getByTestId('scanner-title-item-sector-rotation'));

    await waitFor(() => {
      expect(srSpy).toHaveBeenCalledWith({ timeframe: '1D', refresh: false });
      expect(screen.getByTestId('sector-rotation-panel')).toBeInTheDocument();
      expect(screen.getByTestId('sector-rotation-quadrant-chart')).toBeInTheDocument();
      expect(screen.getByTestId('sr-inflow-summary-card')).toHaveTextContent('METAL');
      expect(screen.getByTestId('sr-outflow-summary-card')).toHaveTextContent('IT');
      expect(screen.getByTestId('sr-row-METAL')).toHaveTextContent('Improving (Fresh Inflow)');
      expect(screen.getByTestId('sr-row-IT')).toHaveTextContent('Weakening (Rotating Out)');
    });

    // Switch timeframe to 1W and filter to INFLOW -> persists in localStorage
    fireEvent.click(screen.getByTestId('sr-tf-1W'));
    fireEvent.click(screen.getByTestId('sr-filter-INFLOW'));

    await waitFor(() => {
      expect(srSpy).toHaveBeenCalledWith({ timeframe: '1W', refresh: false });
      expect(screen.queryByTestId('sr-row-IT')).not.toBeInTheDocument();
      const savedPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
      expect(savedPrefs.activeTool).toBe('sector-rotation');
      expect(savedPrefs.sectorRotation).toEqual({ timeframe: '1W', flowFilter: 'INFLOW' });
    });

    // Clicking Strikes on constituent TATASTEEL cross-launches SmartStrikePicker
    fireEvent.click(screen.getByTestId('sr-stock-strikes-TATASTEEL'));
    await waitFor(() => {
      expect(screen.getByTestId('smart-strike-picker')).toBeInTheDocument();
      expect(screen.getByTestId('ssp-active-underlying-badge')).toHaveTextContent('TATASTEEL (NSE)');
    });
  });

  it('renders F&O Buildup & Delivery Accumulation scanners with filters, persistence, and SmartStrikePicker launch', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params) => ({
      underlying: (params.underlying || 'RELIANCE').toUpperCase(),
      provider: params.provider || 'NSE',
      availableExpiries: ['2026-12-24'],
      selectedExpiry: '2026-12-24',
      dte: 10,
      spotPrice: 1320,
      spotChange24hPct: 1.9,
      pcrRatio: 1.2,
      totalCallOi: 250000,
      totalPutOi: 300000,
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      strikes: [],
      updatedAtMs: Date.now(),
    }));

    const foSpy = vi.spyOn(backendClient, 'fetchFoBuildupScan').mockResolvedValue({
      horizon: '1D',
      bucketFilter: 'ALL',
      scope: 'ALL',
      tradeDate: '2026-11-27',
      baseDate: null,
      summary: {
        totalCount: 2,
        longBuildupCount: 1,
        shortCoveringCount: 1,
        shortBuildupCount: 0,
        longUnwindingCount: 0,
      },
      items: [
        {
          symbol: 'RELIANCE',
          instrumentType: 'STOCK',
          spotPrice: 1318,
          futClose: 1320,
          priceChgPct: 1.93,
          totalFutOi: 550000,
          futOiChg: 50000,
          oiChgPct: 10.0,
          futTurnoverCr: 158.4,
          pcrOi: 1.2,
          buildupType: 'LONG_BUILDUP',
          convictionScore: 36.6,
        },
      ],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    const delivSpy = vi.spyOn(backendClient, 'fetchDeliveryScan').mockResolvedValue({
      universe: 'FO',
      minDelivPct: 50,
      minVolRatio: 1.0,
      signalFilter: 'ALL',
      tradeDate: '2026-11-27',
      baselineDays: 1,
      summary: {
        scannedCount: 180,
        matchedCount: 1,
        strongAccumulationCount: 1,
        highDeliveryCount: 0,
        distributionCount: 0,
        avgDelivPct: 68.0,
      },
      items: [
        {
          symbol: 'TCS',
          isFo: true,
          closePrice: 3980,
          priceChgPct: 1.2,
          delivPct: 68.0,
          avg5dDelivPct: 45.0,
          delivDeltaPct: 23.0,
          tradedQty: 10000000,
          delivQty: 6800000,
          volRatio: 2.0,
          delivValueCr: 2706.4,
          turnoverCr: 3980.0,
          signal: 'STRONG_ACCUMULATION',
          accumulationScore: 86.5,
        },
      ],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);

    // 1. Open F&O Buildup scanner
    fireEvent.click(screen.getByTestId('scanner-title-item-fo-buildup'));
    await waitFor(() => {
      expect(foSpy).toHaveBeenCalledWith({
        horizon: '1D',
        bucketFilter: 'ALL',
        scope: 'ALL',
        refresh: false,
      });
      expect(screen.getByTestId('fo-buildup-panel')).toBeInTheDocument();
      expect(screen.getByTestId('fb-row-RELIANCE')).toHaveTextContent('Long Buildup');
    });

    fireEvent.click(screen.getByTestId('fb-horizon-5D'));
    fireEvent.click(screen.getByTestId('fb-bucket-LONG_BUILDUP'));
    await waitFor(() => {
      expect(foSpy).toHaveBeenCalledWith({
        horizon: '5D',
        bucketFilter: 'LONG_BUILDUP',
        scope: 'ALL',
        refresh: false,
      });
    });

    // 2. Open Delivery % + Vol scanner
    fireEvent.click(screen.getByTestId('scanner-title-item-delivery-scanner'));
    await waitFor(() => {
      expect(delivSpy).toHaveBeenCalledWith({
        universe: 'FO',
        minDelivPct: 50,
        minVolRatio: 1.0,
        signalFilter: 'ALL',
        refresh: false,
      });
      expect(screen.getByTestId('delivery-scanner-panel')).toBeInTheDocument();
      expect(screen.getByTestId('dl-row-TCS')).toHaveTextContent('68.0%');
      expect(screen.getByTestId('dl-row-TCS')).toHaveTextContent('2.00x');
    });

    fireEvent.click(screen.getByTestId('dl-min-deliv-65'));
    fireEvent.click(screen.getByTestId('dl-min-vol-1.5'));
    await waitFor(() => {
      const savedPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
      expect(savedPrefs.activeTool).toBe('delivery-scanner');
      expect(savedPrefs.foBuildup).toEqual({
        horizon: '5D',
        bucketFilter: 'LONG_BUILDUP',
        scope: 'ALL',
      });
      expect(savedPrefs.delivery).toEqual({
        universe: 'FO',
        minDelivPct: 65,
        minVolRatio: 1.5,
        signalFilter: 'ALL',
      });
    });

    // Cross-launch SmartStrikePicker from Delivery row
    fireEvent.click(screen.getByTestId('dl-strikes-TCS'));
    await waitFor(() => {
      expect(screen.getByTestId('smart-strike-picker')).toBeInTheDocument();
      expect(screen.getByTestId('ssp-active-underlying-badge')).toHaveTextContent('TCS (NSE)');
    });
  });

  it('renders F&O Ban (MWPL %) & Live OI Spurts scanner with ban block badge and persisted controls', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params) => ({
      underlying: (params.underlying || 'DATAPATTNS').toUpperCase(),
      provider: params.provider || 'NSE',
      availableExpiries: ['2026-12-24'],
      selectedExpiry: '2026-12-24',
      dte: 10,
      spotPrice: 4336,
      spotChange24hPct: 2.5,
      pcrRatio: 1.0,
      totalCallOi: 100000,
      totalPutOi: 100000,
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      strikes: [],
      updatedAtMs: Date.now(),
    }));

    const fbanSpy = vi.spyOn(backendClient, 'fetchFoBanMwpl').mockResolvedValue({
      viewFilter: 'ALL_WATCHLIST',
      sortBy: 'MWPL_PCT',
      banTradeDate: '30-NOV-2026',
      mwplDate: '27-NOV-2026',
      bannedSymbols: ['APLAPOLLO'],
      summary: {
        totalScripts: 205,
        bannedCount: 1,
        possibleEntrantCount: 1,
        nearBanExitCount: 0,
        oiSpurtsCount: 20,
        topSpurtSymbol: 'DATAPATTNS',
        topSpurtPct: 61.2,
      },
      items: [
        {
          symbol: 'APLAPOLLO',
          scripName: 'APL APOLLO TUBES LTD',
          mwplLimit: 22910401,
          futEqOi: 22389743,
          mwplPct: 97.73,
          limitNextDay: 'No Fresh Positions',
          isBanned: true,
          nearBanExit: false,
          possibleEntrant: false,
          banStatus: 'BANNED',
          liveOiSpurtPct: null,
          liveOiChgLots: null,
          spotPrice: 0,
        },
        {
          symbol: 'DATAPATTNS',
          scripName: 'DATA PATTERNS INDIA LTD',
          mwplLimit: 10000000,
          futEqOi: 8400000,
          mwplPct: 84.0,
          limitNextDay: '1600000',
          isBanned: false,
          nearBanExit: false,
          possibleEntrant: true,
          banStatus: 'BAN_WATCH',
          liveOiSpurtPct: 61.2,
          liveOiChgLots: 3223,
          spotPrice: 4336,
        },
      ],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);
    fireEvent.click(screen.getByTestId('scanner-title-item-fo-ban'));

    await waitFor(() => {
      expect(fbanSpy).toHaveBeenCalledWith({
        viewFilter: 'ALL_WATCHLIST',
        sortBy: 'MWPL_PCT',
        refresh: false,
      });
      expect(screen.getByTestId('fo-ban-mwpl-panel')).toBeInTheDocument();
      expect(screen.getByTestId('fban-card-banned')).toHaveTextContent('APLAPOLLO');
      expect(screen.getByTestId('fban-row-APLAPOLLO')).toHaveTextContent('97.73%');
      expect(screen.getByTestId('fban-locked-APLAPOLLO')).toHaveTextContent('Blocked');
      expect(screen.getByTestId('fban-row-DATAPATTNS')).toHaveTextContent('+61.20%');
    });

    fireEvent.click(screen.getByTestId('fban-filter-OI_SPURTS'));
    fireEvent.click(screen.getByTestId('fban-sort-OI_SPURT'));
    await waitFor(() => {
      const savedPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
      expect(savedPrefs.activeTool).toBe('fo-ban');
      expect(savedPrefs.foBan).toEqual({
        viewFilter: 'OI_SPURTS',
        sortBy: 'OI_SPURT',
      });
    });

    // Non-banned script launches SmartStrikePicker cleanly
    fireEvent.click(screen.getByTestId('fban-strikes-DATAPATTNS'));
    await waitFor(() => {
      expect(screen.getByTestId('smart-strike-picker')).toBeInTheDocument();
      expect(screen.getByTestId('ssp-active-underlying-badge')).toHaveTextContent('DATAPATTNS (NSE)');
    });
  });

  it('renders Corporate Results & Event Calendar scanner with F&O filter, persistence, and SmartStrikePicker launch', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchOptionChain').mockImplementation(async (params) => ({
      underlying: (params.underlying || 'TECHM').toUpperCase(),
      provider: params.provider || 'NSE',
      availableExpiries: ['2026-12-24'],
      selectedExpiry: '2026-12-24',
      dte: 10,
      spotPrice: 1750,
      spotChange24hPct: 0.9,
      pcrRatio: 1.0,
      totalCallOi: 100000,
      totalPutOi: 100000,
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      strikes: [],
      updatedAtMs: Date.now(),
    }));

    const ecSpy = vi.spyOn(backendClient, 'fetchEventCalendar').mockResolvedValue({
      windowDays: 30,
      universe: 'ALL',
      categoryFilter: 'ALL',
      summary: {
        totalCount: 2,
        foCount: 2,
        criticalCount: 1,
        resultsCount: 1,
        corpActionCount: 1,
      },
      items: [
        {
          id: 'ca-TECHM-1',
          symbol: 'TECHM',
          company: 'Tech Mahindra Limited',
          isFo: true,
          eventDate: '2026-11-30',
          dateLabel: '30 Nov 2026',
          daysRemaining: 1,
          sourceType: 'CORPORATE_ACTION',
          category: 'BONUS_SPLIT',
          title: 'Bonus 1:1',
          details: 'Ex-Date: 30 Nov 2026 · Record: 30-Nov-2026',
          urgency: 'CRITICAL',
        },
        {
          id: 'bm-TCS-2',
          symbol: 'TCS',
          company: 'Tata Consultancy Services Limited',
          isFo: true,
          eventDate: '2026-12-02',
          dateLabel: '02 Dec 2026',
          daysRemaining: 3,
          sourceType: 'BOARD_MEETING',
          category: 'RESULTS',
          title: 'Financial Results',
          details: 'To consider Q3 Financial Results',
          urgency: 'THIS_WEEK',
        },
      ],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);
    fireEvent.click(screen.getByTestId('scanner-title-item-event-calendar'));

    await waitFor(() => {
      expect(ecSpy).toHaveBeenCalledWith({
        windowDays: 30,
        universe: 'ALL',
        categoryFilter: 'ALL',
        refresh: false,
      });
      expect(screen.getByTestId('event-calendar-panel')).toBeInTheDocument();
      expect(screen.getByTestId('ec-row-TECHM')).toHaveTextContent('Bonus 1:1');
      expect(screen.getByTestId('ec-row-TECHM')).toHaveTextContent('Tomorrow');
      expect(screen.getByTestId('ec-row-TCS')).toHaveTextContent('Financial Results');
    });

    fireEvent.click(screen.getByTestId('ec-window-7'));
    fireEvent.click(screen.getByTestId('ec-universe-FO'));
    fireEvent.click(screen.getByTestId('ec-cat-BONUS_SPLIT'));

    await waitFor(() => {
      const savedPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
      expect(savedPrefs.activeTool).toBe('event-calendar');
      expect(savedPrefs.eventCalendar).toEqual({
        windowDays: 7,
        universe: 'FO',
        categoryFilter: 'BONUS_SPLIT',
      });
    });

    // Launch SmartStrikePicker from TECHM event row
    fireEvent.click(screen.getByTestId('ec-strikes-TECHM'));
    await waitFor(() => {
      expect(screen.getByTestId('smart-strike-picker')).toBeInTheDocument();
      expect(screen.getByTestId('ssp-active-underlying-badge')).toHaveTextContent('TECHM (NSE)');
    });
  });

  it('displays INDIA VIX card in top banner with regime, expected daily move, and opens INDIAVIX chart on click', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:INDIAVIX',
      symbol: 'INDIAVIX',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchSectorRotation').mockResolvedValue({
      timeframe: '1D',
      indiaVix: { last: 16.68, pct1d: -0.95 },
      benchmark: {
        index: 'NIFTY 50',
        last: 25607.2,
        pct1d: -1.07,
        pct1w: -0.75,
        pct1m: 12.56,
        pct1y: -2.32,
        advances: 10,
        declines: 40,
      },
      summary: {
        totalSectors: 0,
        inflowCount: 0,
        outflowCount: 0,
        topInflowSector: null,
        topOutflowSector: null,
      },
      sectors: [],
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
    });

    render(<ScannerWorkspace />);

    await waitFor(() => {
      const vixCard = screen.getByTestId('scanner-banner-card-indiavix');
      expect(vixCard).toHaveTextContent('INDIA VIX');
      expect(vixCard).toHaveTextContent('NORMAL · ±1.05%/D');
      expect(screen.getByTestId('scanner-banner-price-indiavix')).toHaveTextContent('16.68');
      expect(screen.getByTestId('scanner-banner-pct-indiavix')).toHaveTextContent('-0.95%');
    });

    fireEvent.click(screen.getByTestId('scanner-banner-card-indiavix'));
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
    expect(useAppStore.getState().selectedSymbol).toBe('INDIAVIX');
  });

  it('renders Option Strategy Payoff Builder with Iron Condor, Short Strangle, SVG curves, POP%, and editable legs', async () => {
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });

    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      underlying: 'NIFTY',
      provider: 'NSE',
      availableExpiries: ['2026-12-03', '2026-12-10'],
      selectedExpiry: '2026-12-03',
      dte: 6,
      spotPrice: 25600,
      spotChange24hPct: 0.25,
      pcrRatio: 1.05,
      contractMultiplier: 75,
      totalCallOi: 400000,
      totalPutOi: 420000,
      source: 'NSE_PUBLIC_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      updatedAtMs: Date.now(),
      strikes: [25400, 25500, 25600, 25700, 25800].map((k) => ({
        strike: k,
        isAtm: k === 25600,
        distanceFromSpotPct: ((k - 25600) / 25600) * 100,
        call: {
          symbol: `NIFTY26DEC${k}CE`,
          strike: k,
          side: 'CALL',
          expiry: '2026-12-03',
          expiryDateFormatted: '03 Dec',
          dte: 6,
          ltp: k === 25400 ? 255 : k === 25500 ? 185 : k === 25600 ? 128 : k === 25700 ? 78 : 42,
          bid: 40,
          ask: 44,
          iv: 14.5,
          delta: 0.5,
          theta: -12,
          oi: 120000,
          oiChange: 5000,
          volume: 85000,
          isItm: k < 25600,
        },
        put: {
          symbol: `NIFTY26DEC${k}PE`,
          strike: k,
          side: 'PUT',
          expiry: '2026-12-03',
          expiryDateFormatted: '03 Dec',
          dte: 6,
          ltp: k === 25400 ? 40 : k === 25500 ? 74 : k === 25600 ? 122 : k === 25700 ? 180 : 250,
          bid: 39,
          ask: 41,
          iv: 15.0,
          delta: -0.5,
          theta: -11,
          oi: 130000,
          oiChange: 6000,
          volume: 78000,
          isItm: k > 25600,
        },
      })),
    });

    render(<ScannerWorkspace />);
    fireEvent.click(screen.getByTestId('scanner-title-item-strategy-payoff'));

    await waitFor(() => {
      expect(screen.getByTestId('strategy-payoff-panel')).toBeInTheDocument();
      expect(screen.getByTestId('strategy-payoff-chart')).toBeInTheDocument();
      expect(screen.getByTestId('payoff-target-curve')).toBeInTheDocument();
      expect(screen.getByTestId('payoff-leg-row-0')).toBeInTheDocument();
      expect(screen.getByTestId('payoff-leg-row-3')).toBeInTheDocument(); // Default Iron Condor = 4 legs
    });

    // Switch to Short Strangle -> 2 legs, unlimited risk warning, persisted in store & localStorage
    fireEvent.click(screen.getByTestId('payoff-tpl-SHORT_STRANGLE'));
    await waitFor(() => {
      expect(screen.queryByTestId('payoff-leg-row-2')).not.toBeInTheDocument();
      expect(screen.getByTestId('payoff-kpi-max-loss')).toHaveTextContent('Unlimited');
      const savedPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
      expect(savedPrefs.activeTool).toBe('strategy-payoff');
      expect(savedPrefs.strategyPayoff.template).toBe('SHORT_STRANGLE');
    });

    // Add a custom protective leg -> auto-switches to CUSTOM template & persists customLegs
    fireEvent.click(screen.getByTestId('payoff-add-leg-btn'));
    expect(screen.getByTestId('payoff-leg-row-2')).toBeInTheDocument();
    const afterAddPrefs = JSON.parse(window.localStorage.getItem('insiderview_scanner_prefs') || '{}');
    expect(afterAddPrefs.strategyPayoff.template).toBe('CUSTOM');
    expect(afterAddPrefs.strategyPayoff.customLegs).toHaveLength(3);

    // Clear all legs -> start custom strategy from scratch, add leg, edit Entry Price, Save & Reload preset
    fireEvent.click(screen.getByTestId('payoff-clear-legs-btn'));
    expect(screen.queryByTestId('payoff-leg-row-0')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('payoff-add-leg-btn'));
    expect(screen.getByTestId('payoff-leg-row-0')).toBeInTheDocument();

    const premInput = screen.getByTestId('payoff-leg-premium-0') as HTMLInputElement;
    fireEvent.change(premInput, { target: { value: '250' } });
    expect(premInput.value).toBe('250');

    // Sync to live LTP restores chain price, then set back to 250 for saving
    fireEvent.click(screen.getByTestId('payoff-leg-sync-ltp-0'));
    expect(Number((screen.getByTestId('payoff-leg-premium-0') as HTMLInputElement).value)).not.toBe(250);
    fireEvent.change(screen.getByTestId('payoff-leg-premium-0'), { target: { value: '250' } });

    fireEvent.change(screen.getByTestId('payoff-save-name-input'), {
      target: { value: 'My Jade Lizard' },
    });
    fireEvent.click(screen.getByTestId('payoff-save-strategy-btn'));
    expect(screen.getByTestId('payoff-load-saved-0')).toHaveTextContent('My Jade Lizard (NIFTY · 1L)');

    // Switch back to Short Straddle (2 legs), then reload saved custom strategy -> restores 1 leg @ 250
    fireEvent.click(screen.getByTestId('payoff-tpl-SHORT_STRADDLE'));
    expect(screen.getByTestId('payoff-leg-row-1')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('payoff-load-saved-0'));
    expect(screen.getByTestId('payoff-leg-row-0')).toBeInTheDocument();
    expect(screen.queryByTestId('payoff-leg-row-1')).not.toBeInTheDocument();
    expect((screen.getByTestId('payoff-leg-premium-0') as HTMLInputElement).value).toBe('250');

    // Delete saved custom preset
    fireEvent.click(screen.getByTestId('payoff-delete-saved-0'));
    expect(screen.queryByTestId('payoff-load-saved-0')).not.toBeInTheDocument();
  });
});
