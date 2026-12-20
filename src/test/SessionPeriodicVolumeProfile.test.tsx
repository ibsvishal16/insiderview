import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { FRVPSettingsModal } from '../components/chart/FRVPSettingsModal';
import { MultiSessionVolumeProfileOverlay } from '../components/chart/MultiSessionVolumeProfileOverlay';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, Instrument } from '../types/market';

const SAMPLE_INSTRUMENT: Instrument = {
  id: 'BINANCE:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'Bitcoin / Tether US',
  assetCategory: 'CRYPTO',
  baseCurrency: 'BTC',
  quoteCurrency: 'USDT',
  dataProvider: 'BINANCE',
  pipSize: 0.01,
  pricePrecision: 2,
  isActive: true,
  feedStatus: 'ONLINE_ACTIVE',
};

// 3 days of candles (12 candles across 3 distinct UTC days)
const MULTI_DAY_CANDLES: CanonicalCandle[] = [
  // Day 1: 2026-11-10
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1794268800000,
    open: 65000,
    high: 65500,
    low: 64800,
    close: 65200,
    volume: 120,
    isComplete: true,
    source: 'TEST',
    ingestedAt: '2026-11-10T00:00:00Z',
  },
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1794272400000,
    open: 65200,
    high: 65800,
    low: 65100,
    close: 65700,
    volume: 150,
    isComplete: true,
    source: 'TEST',
    ingestedAt: '2026-11-10T01:00:00Z',
  },
  // Day 2: 2026-11-11
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1794355200000,
    open: 65700,
    high: 66200,
    low: 65500,
    close: 66000,
    volume: 200,
    isComplete: true,
    source: 'TEST',
    ingestedAt: '2026-11-11T00:00:00Z',
  },
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1794358800000,
    open: 66000,
    high: 66500,
    low: 65900,
    close: 66300,
    volume: 180,
    isComplete: true,
    source: 'TEST',
    ingestedAt: '2026-11-11T01:00:00Z',
  },
  // Day 3: 2026-11-12
  {
    symbol: 'BTCUSDT',
    timeframe: '1h',
    openTimeMs: 1794441600000,
    open: 66300,
    high: 67000,
    low: 66200,
    close: 66800,
    volume: 250,
    isComplete: true,
    source: 'TEST',
    ingestedAt: '2026-11-12T00:00:00Z',
  },
];

describe('Session Volume Profile (and Removed Periodic Volume Profile)', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        instruments: [SAMPLE_INSTRUMENT],
        selectedInstrumentId: 'BINANCE:BTCUSDT',
        candles: MULTI_DAY_CANDLES,
        activeTimeframe: '1h',
        svpSettings: {
          ...useAppStore.getState().svpSettings,
          enabled: false,
        },
        isFRVPSettingsModalOpen: false,
        isIndicatorsModalOpen: false,
      });
    });
  });

  it('toggles Session Volume Profile from RightMarketDock Layers menu and keeps removed PVP absent', () => {
    render(<RightMarketDock />);

    // Open Layers popover and expand Volume Profile section
    const layersBtn = screen.getByTestId('chart-layers-dropdown-btn');
    fireEvent.click(layersBtn);
    fireEvent.click(screen.getByTestId('layers-section-volumeProfile'));

    // SVP Toggle
    const svpToggle = screen.getByTestId('layer-toggle-svp');
    expect(svpToggle).toBeInTheDocument();
    expect(svpToggle).toHaveTextContent('Session Volume Profile');
    expect(svpToggle.querySelector('.layer-status-badge')).toBeNull(); // no ON/OFF text badge

    fireEvent.click(svpToggle);
    expect(useAppStore.getState().svpSettings.enabled).toBe(true);

    fireEvent.click(svpToggle);
    expect(useAppStore.getState().svpSettings.enabled).toBe(false);

    // PVP Toggle must be absent
    expect(screen.queryByTestId('layer-toggle-pvp')).toBeNull();
  });

  it('opens Session Volume Profile settings modal from RightMarketDock gear icon', () => {
    render(
      <>
        <RightMarketDock />
        <FRVPSettingsModal />
      </>
    );

    const layersBtn = screen.getByTestId('chart-layers-dropdown-btn');
    fireEvent.click(layersBtn);
    fireEvent.click(screen.getByTestId('layers-section-volumeProfile'));

    // Open SVP Settings
    const svpGear = screen.getByTestId('layer-svp-settings-btn');
    fireEvent.click(svpGear);

    const modal = screen.getByTestId('frvp-settings-modal');
    expect(modal).toBeInTheDocument();
    expect(within(modal).getByText('Session Volume Profile')).toBeInTheDocument();
  });

  it('toggles SVP from IndicatorsModal Profiles tab while keeping removed PVP absent', () => {
    act(() => {
      useAppStore.setState({ isIndicatorsModalOpen: true });
    });

    render(<IndicatorsModal />);

    // Click Profiles tab
    const profilesPill = screen.getByTestId('indicators-pill-profiles');
    fireEvent.click(profilesPill);

    const svpItem = screen.getByTestId('script-row-session_volume_profile');
    expect(svpItem).toHaveTextContent('Session volume profile');
    fireEvent.click(svpItem);
    expect(useAppStore.getState().svpSettings.enabled).toBe(true);

    expect(screen.queryByTestId('script-row-periodic_volume_profile')).toBeNull();
  });

  it('renders MultiSessionVolumeProfileOverlay on lower timeframe and supports double-click to open settings', () => {
    act(() => {
      useAppStore.setState({
        svpSettings: {
          ...useAppStore.getState().svpSettings,
          enabled: true,
        },
      });
    });

    const mockController = {
      priceToCoordinate: (p: number) => 500 - (p - 65000) * 0.1,
      timeToCoordinate: (t: number) => (t - 1794268800) * 0.001,
      getBarSpacing: () => 10,
      subscribeVisibleRangeChange: () => () => {},
    } as any;
    const controllerRef = { current: mockController };

    render(
      <>
        <MultiSessionVolumeProfileOverlay
          controllerRef={controllerRef}
          plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
          candles={MULTI_DAY_CANDLES}
          instrument={SAMPLE_INSTRUMENT}
          mode="session"
          settings={useAppStore.getState().svpSettings}
          appTheme="dark"
          timeframe="1h"
        />
        <FRVPSettingsModal />
      </>
    );

    const overlay = screen.getByTestId('session-volume-profile-overlay');
    expect(overlay).toBeInTheDocument();

    // Double-click opens settings modal
    fireEvent.doubleClick(overlay);
    const modal = screen.getByTestId('frvp-settings-modal');
    expect(modal).toBeInTheDocument();
    expect(within(modal).getByText('Session Volume Profile')).toBeInTheDocument();
  });

  it('hides SVP on daily and higher timeframe (>= 1D)', () => {
    let boundsCount = -1;
    const mockController = {
      priceToCoordinate: (p: number) => 500 - (p - 65000) * 0.1,
      timeToCoordinate: (t: number) => (t - 1794268800) * 0.001,
      getBarSpacing: () => 10,
      subscribeVisibleRangeChange: () => () => {},
    } as any;
    const controllerRef = { current: mockController };

    render(
      <MultiSessionVolumeProfileOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        candles={MULTI_DAY_CANDLES}
        instrument={SAMPLE_INSTRUMENT}
        mode="session"
        settings={{ ...useAppStore.getState().svpSettings, enabled: true }}
        appTheme="dark"
        timeframe="1D"
        onBoundsCalculated={(bounds) => {
          boundsCount = bounds.length;
        }}
      />
    );

    // On 1D timeframe, session profile should not calculate any session bounds
    expect(boundsCount).toBe(0);
  });

  it('allows moving the settings modal via mouse drag on header', () => {
    act(() => {
      useAppStore.getState().openFRVPSettingsModal('svp');
    });

    render(<FRVPSettingsModal />);

    const modal = screen.getByTestId('frvp-settings-modal');
    expect(modal).toBeInTheDocument();

    const header = screen.getByTestId('frvp-modal-header');
    expect(header).toBeInTheDocument();

    // Drag header with mouse
    fireEvent.mouseDown(header, { clientX: 200, clientY: 200 });
    fireEvent.mouseMove(window, { clientX: 350, clientY: 280 });
    fireEvent.mouseUp(window);

    const card = modal.querySelector('.frvp-modal-card') as HTMLElement;
    expect(card.style.position).toBe('fixed');
    expect(card.style.left).toBeDefined();
    expect(card.style.top).toBeDefined();
  });
});
