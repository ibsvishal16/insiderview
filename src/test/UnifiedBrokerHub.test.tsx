import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  UNIFIED_BROKER_CATALOG,
  getBrokerStatusBadge,
  inferActiveSymbolBrokerCategory,
} from '../services/trading/brokerCatalog';
import { BrokerConnectPanel } from '../components/layout/BrokerConnectPanel';
import { TradingBrokerLoginModal } from '../components/layout/TradingBrokerLoginModal';
import { MobileBrokerHubModal } from '../mobile/MobileBrokerHubModal';
import { MobileBrokerConnectModal } from '../mobile/MobileBrokerConnectModal';
import { useAppStore } from '../store/useAppStore';
import { validateExecutionBridgeUrl } from '../../electron/brokers/broker-execution-manager';

const DESKTOP_COLORS = {
  bg: '#0c0f16',
  headerBg: '#121722',
  border: '#232a3b',
  borderSubtle: '#181d29',
  text: '#e8ebf2',
  textMuted: '#7d8393',
  textSecondary: '#b8bcc7',
  inputBg: '#090c12',
  inputBorder: '#232a3b',
  cardBg: '#121722',
};

const MOBILE_PALETTE = {
  bg: '#0B0F19',
  surface: '#111827',
  surfaceAlt: '#1E293B',
  border: '#1F2937',
  borderStrong: '#334155',
  text: '#E2E8F0',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#2962FF',
  accentSoft: 'rgba(41,98,255,0.18)',
  accentText: '#60A5FA',
  green: '#10B981',
  red: '#F23645',
  inputBg: '#0F172A',
  legendBg: 'rgba(11,15,25,0.9)',
  canvasBg: '#0B0F19',
  gridColor: '#1E293B',
  crosshair: '#64748B',
};

describe('Unified 13-Broker Hub (Desktop, Web & Mobile) + Security Hardening', () => {
  beforeEach(() => {
    try {
      window.localStorage?.clear?.();
    } catch {
      // Ignore in Node environments without localStorage file
    }
    useAppStore.setState({
      connectedTradingAccount: 'PAPER',
      tradingBrokerLoginModalBroker: null,
      unifiedBrokerModalId: null,
      selectedSymbol: 'NIFTY50',
      selectedInstrumentId: 'FYERS:INDEX:NIFTY50',
      appTheme: 'dark',
    });
  });

  it('registers all 13 requested brokers with accurate symbol category inference', () => {
    const ids = UNIFIED_BROKER_CATALOG.map((b) => b.id);
    expect(ids).toHaveLength(13);
    expect(ids).toEqual(
      expect.arrayContaining([
        'angelone',
        'dhan',
        'zerodha',
        'motilal',
        'groww',
        'sahi',
        'coindcx',
        'delta',
        'mt5',
        'samco',
        'fivepaisa',
        'upstox',
        'fyers',
      ]),
    );

    expect(inferActiveSymbolBrokerCategory('NIFTY50', 'FYERS')).toBe('indian');
    expect(inferActiveSymbolBrokerCategory('BTCUSDT', 'BINANCE')).toBe('crypto');
    expect(inferActiveSymbolBrokerCategory('XAUUSD', 'EXNESS')).toBe('forex');

    const coinDcx = UNIFIED_BROKER_CATALOG.find((b) => b.id === 'coindcx')!;
    expect(getBrokerStatusBadge(coinDcx, 'mobile', { allowCoinDcxRealTrading: true })).toBe('LIVE');
    expect(getBrokerStatusBadge(coinDcx, 'mobile', { allowCoinDcxRealTrading: false })).toBe('SOON');
  });

  it('renders Desktop/Web Vela + HeatCharting Hub with search, filters, drill-down modal, Terms & Fees, and Esc close', () => {
    render(
      <>
        <BrokerConnectPanel colors={DESKTOP_COLORS} />
        <TradingBrokerLoginModal />
      </>,
    );

    expect(screen.getByTestId('broker-connect-panel')).toBeInTheDocument();
    expect(screen.getByTestId('broker-card-paper')).toBeInTheDocument();
    for (const broker of UNIFIED_BROKER_CATALOG) {
      expect(screen.getByTestId(`broker-card-${broker.id}`)).toBeInTheDocument();
    }

    // Category filter pills (no "For <symbol>" pill)
    expect(screen.queryByTestId('broker-filter-for_symbol')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('broker-filter-indian'));
    expect(screen.getByTestId('broker-card-zerodha')).toBeInTheDocument();
    expect(screen.queryByTestId('broker-card-coindcx')).not.toBeInTheDocument();
    expect(screen.queryByTestId('broker-card-mt5')).not.toBeInTheDocument();

    // Reset to All and search "delta"
    fireEvent.click(screen.getByTestId('broker-filter-all'));
    fireEvent.change(screen.getByTestId('broker-hub-search-input'), { target: { value: 'delta' } });
    expect(screen.getByTestId('broker-card-delta')).toBeInTheDocument();
    expect(screen.queryByTestId('broker-card-dhan')).not.toBeInTheDocument();

    // Clicking Delta Exchange opens its live HMAC-SHA256 connect form (India / Global)
    fireEvent.click(screen.getByTestId('broker-connect-delta-btn'));
    expect(screen.getByTestId('trading-broker-login-modal')).toBeInTheDocument();
    expect(screen.getByTestId('delta-connect-form')).toBeInTheDocument();
    expect(screen.getByTestId('delta-api-key-input')).toBeInTheDocument();
    expect(useAppStore.getState().connectedTradingAccount).toBe('PAPER');

    // Switch to Terms & Fees tab & expand "Where do I find my key?"
    fireEvent.click(screen.getByTestId('broker-modal-tab-terms'));
    expect(screen.getByTestId('broker-modal-terms-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('broker-modal-tab-connect'));
    fireEvent.click(screen.getByTestId('broker-where-to-find-key-btn'));
    expect(screen.getByTestId('broker-where-to-find-key-content')).toBeInTheDocument();
    expect(screen.getByTestId('broker-modal-legal-consent')).toBeInTheDocument();

    // Escape closes modal cleanly
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('trading-broker-login-modal')).not.toBeInTheDocument();

    // Footer compare table & request form
    fireEvent.click(screen.getByTestId('broker-hub-compare-btn'));
    expect(screen.getByTestId('broker-hub-compare-table')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('broker-hub-request-btn'));
    expect(screen.getByTestId('broker-hub-request-form')).toBeInTheDocument();

    // Clear search and open Cloud Indian DATA broker (Dhan)
    fireEvent.change(screen.getByTestId('broker-hub-search-input'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('broker-connect-dhan-btn'));
    expect(screen.getByTestId('trading-broker-login-modal')).toBeInTheDocument();
    expect(screen.getByTestId('desktop-cloud-broker-field-clientId')).toBeInTheDocument();
    expect(screen.getByTestId('desktop-cloud-broker-field-accessToken')).toBeInTheDocument();

    // Back arrow returns to the centered Broker Hub window, and Close [X] closes the floating modal
    fireEvent.click(screen.getByTestId('broker-modal-back-btn'));
    expect(screen.queryByTestId('trading-broker-login-modal')).not.toBeInTheDocument();
    const backdrop = screen.getByTestId('broker-hub-modal-backdrop');
    expect(backdrop).toHaveAttribute('role', 'dialog');
    expect(backdrop).toHaveAttribute('aria-modal', 'true');
    expect(backdrop.style.position).toBe('fixed');

    useAppStore.setState({ isPaperBottomPanelOpen: true, bottomTradingMode: 'connect' });
    fireEvent.click(screen.getByTestId('broker-hub-close-btn'));
    expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(false);
  });

  it('renders Mobile 13-Broker Hub, enforces Play Store CoinDCX kill-switch, and shows Vela tabs on MobileBrokerConnectModal', () => {
    const onSelectIndianBroker = vi.fn();
    const onOpenCoinDcxConnect = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <MobileBrokerHubModal
        open
        palette={MOBILE_PALETTE}
        activeSymbol="BTCUSDT"
        activeProvider="BINANCE"
        brokerConnections={[]}
        allowCoinDcxRealTrading={false}
        coinDcxLiveStatus={null}
        hapticsEnabled={false}
        onSelectIndianBroker={onSelectIndianBroker}
        onOpenCoinDcxConnect={onOpenCoinDcxConnect}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId('mobile-broker-hub-modal')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-broker-hub-paper-banner')).toBeInTheDocument();
    for (const broker of UNIFIED_BROKER_CATALOG) {
      expect(screen.getByTestId(`mobile-hub-broker-card-${broker.id}`)).toBeInTheDocument();
    }

    // Play Store build: CoinDCX shows SOON and opens Play-safe preview instead of real trading modal
    expect(screen.getByTestId('mobile-hub-badge-coindcx')).toHaveTextContent('SOON');
    fireEvent.click(screen.getByTestId('mobile-hub-broker-card-coindcx'));
    expect(onOpenCoinDcxConnect).not.toHaveBeenCalled();
    expect(screen.getByTestId('mobile-broker-hub-preview')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-broker-hub-preview-back'));

    // Direct APK build: CoinDCX shows LIVE and launches CoinDCX real connect
    rerender(
      <MobileBrokerHubModal
        open
        palette={MOBILE_PALETTE}
        activeSymbol="BTCUSDT"
        activeProvider="BINANCE"
        brokerConnections={[]}
        allowCoinDcxRealTrading={true}
        coinDcxLiveStatus={null}
        hapticsEnabled={false}
        onSelectIndianBroker={onSelectIndianBroker}
        onOpenCoinDcxConnect={onOpenCoinDcxConnect}
        onClose={onClose}
      />,
    );
    expect(screen.getByTestId('mobile-hub-badge-coindcx')).toHaveTextContent('LIVE');
    fireEvent.click(screen.getByTestId('mobile-hub-broker-card-coindcx'));
    expect(onOpenCoinDcxConnect).toHaveBeenCalledTimes(1);

    // Selecting Zerodha routes to Indian broker connect sheet
    fireEvent.click(screen.getByTestId('mobile-hub-broker-card-zerodha'));
    expect(onSelectIndianBroker).toHaveBeenCalledWith('zerodha');

    // MobileBrokerConnectModal exposes Connect | Terms & Fees tabs + Where do I find my key?
    render(
      <MobileBrokerConnectModal
        open
        brokerId="zerodha"
        palette={MOBILE_PALETTE}
        workerUrl="https://edge.test"
        authToken="jwt_tok"
        connection={null}
        hapticsEnabled={false}
        onUpdated={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('mobile-broker-tab-connect')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-broker-where-key-btn')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-broker-tab-terms'));
    expect(screen.getByTestId('mobile-broker-terms-panel')).toBeInTheDocument();
  });

  it('enforces HTTPS / SSRF protection on MT5 / Exness execution bridge URLs', () => {
    expect(validateExecutionBridgeUrl('https://bridge.mybroker.com').ok).toBe(true);
    expect(validateExecutionBridgeUrl('http://127.0.0.1:8787').ok).toBe(true);
    expect(validateExecutionBridgeUrl('http://localhost:8787').ok).toBe(true);

    // Block remote plaintext HTTP, private LAN, cloud metadata, and embedded credentials
    expect(validateExecutionBridgeUrl('http://remote-bridge.example.com').ok).toBe(false);
    expect(validateExecutionBridgeUrl('https://169.254.169.254/latest/meta-data').ok).toBe(false);
    expect(validateExecutionBridgeUrl('https://192.168.1.50:8443').ok).toBe(false);
    expect(validateExecutionBridgeUrl('https://10.0.0.5/orders').ok).toBe(false);
    expect(validateExecutionBridgeUrl('https://user:pass@bridge.mybroker.com').ok).toBe(false);
  });
});
