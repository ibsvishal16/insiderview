import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { FRVPSettingsModal } from '../components/chart/FRVPSettingsModal';
import {
  formatPeriodicHeaderTag,
  formatPeriodicPeriodLabel,
  getPeriodicKey,
  isVolumeProfileVisibleOnTimeframe,
  MultiSessionVolumeProfileOverlay,
} from '../components/chart/MultiSessionVolumeProfileOverlay';
import { getMobileVpSessionBucketKey } from '../mobile/MobileVolumeProfileOverlay';
import { normalizeVolumeProfilePocColor } from '../store/sanitizers';
import { DEFAULT_PVP_SETTINGS, DEFAULT_VOLUME_PROFILE_VISIBILITY } from '../types/market';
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

describe('Session & Advanced Periodic Volume Profile', () => {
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
        pvpSettings: {
          ...DEFAULT_PVP_SETTINGS,
          enabled: false,
        },
        isFRVPSettingsModalOpen: false,
        isIndicatorsModalOpen: false,
      });
    });
  });

  it('toggles both Session and Periodic Volume Profile from RightMarketDock Layers menu', () => {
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

    // PVP Toggle
    const pvpToggle = screen.getByTestId('layer-toggle-pvp');
    expect(pvpToggle).toBeInTheDocument();
    expect(pvpToggle).toHaveTextContent('Periodic Volume Profile');

    fireEvent.click(pvpToggle);
    expect(useAppStore.getState().pvpSettings.enabled).toBe(true);

    fireEvent.click(pvpToggle);
    expect(useAppStore.getState().pvpSettings.enabled).toBe(false);
  });

  it('opens Session and Periodic Volume Profile settings modals from RightMarketDock gear icons', () => {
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

    let modal = screen.getByTestId('frvp-settings-modal');
    expect(modal).toBeInTheDocument();
    expect(within(modal).getByText('Session Volume Profile')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('frvp-modal-close-btn'));

    // Open PVP Settings
    const pvpGear = screen.getByTestId('layer-pvp-settings-btn');
    fireEvent.click(pvpGear);

    modal = screen.getByTestId('frvp-settings-modal');
    expect(modal).toBeInTheDocument();
    expect(within(modal).getByText('Periodic Volume Profile')).toBeInTheDocument();
    expect(screen.getByTestId('pvp-periodic-inputs-section')).toBeInTheDocument();
  });

  it('toggles SVP and Advanced PVP from IndicatorsModal Profiles tab and opens PVP settings', () => {
    act(() => {
      useAppStore.setState({ isIndicatorsModalOpen: true });
    });

    render(
      <>
        <IndicatorsModal />
        <FRVPSettingsModal />
      </>
    );

    // Click Profiles tab
    const profilesPill = screen.getByTestId('indicators-pill-profiles');
    fireEvent.click(profilesPill);

    const svpItem = screen.getByTestId('script-row-session_volume_profile');
    expect(svpItem).toHaveTextContent('Session volume profile');
    fireEvent.click(svpItem);
    expect(useAppStore.getState().svpSettings.enabled).toBe(true);

    const pvpItem = screen.getByTestId('script-row-periodic_volume_profile');
    expect(pvpItem).toHaveTextContent('Periodic volume profile');
    fireEvent.click(pvpItem);
    expect(useAppStore.getState().pvpSettings.enabled).toBe(true);
  });

  it('applies advanced PVP settings (period, multiplier, boundary, maxPeriods, separators, extendPocRight)', () => {
    act(() => {
      useAppStore.getState().openFRVPSettingsModal('pvp');
    });

    render(<FRVPSettingsModal />);

    expect(screen.getByTestId('pvp-resolved-period-badge')).toHaveTextContent('Every 1W');

    fireEvent.change(screen.getByTestId('pvp-input-period'), { target: { value: '1D' } });
    fireEvent.change(screen.getByTestId('pvp-input-period-multiplier'), { target: { value: '2' } });
    expect(screen.getByTestId('pvp-resolved-period-badge')).toHaveTextContent('Every 2D');

    fireEvent.change(screen.getByTestId('pvp-input-boundary'), { target: { value: 'ny_close' } });
    fireEvent.change(screen.getByTestId('pvp-input-max-periods'), { target: { value: '10' } });
    fireEvent.click(screen.getByTestId('pvp-input-extend-poc-right'));

    fireEvent.click(screen.getByTestId('frvp-ok-btn'));

    const updated = useAppStore.getState().pvpSettings;
    expect(updated.period).toBe('1D');
    expect(updated.periodMultiplier).toBe(2);
    expect(updated.periodBoundary).toBe('ny_close');
    expect(updated.maxPeriods).toBe(10);
    expect(updated.extendPocRight).toBe(true);
    expect(formatPeriodicPeriodLabel(updated)).toBe('2D');
  });

  it('renders Periodic Volume Profile overlay, respects timeframe gate, and opens PVP settings on double-click', () => {
    act(() => {
      useAppStore.setState({
        pvpSettings: {
          ...DEFAULT_PVP_SETTINGS,
          enabled: true,
          period: '1D',
          periodMultiplier: 1,
        },
      });
    });

    let boundsCount = -1;
    const mockController = {
      priceToCoordinate: (p: number) => 500 - (p - 65000) * 0.1,
      timeToCoordinate: (t: number) => (t - 1794268800) * 0.001,
      getBarSpacing: () => 10,
      subscribeVisibleRangeChange: () => () => {},
    } as any;
    const controllerRef = { current: mockController };

    const { rerender } = render(
      <>
        <MultiSessionVolumeProfileOverlay
          controllerRef={controllerRef}
          plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
          candles={MULTI_DAY_CANDLES}
          instrument={SAMPLE_INSTRUMENT}
          mode="periodic"
          settings={useAppStore.getState().pvpSettings}
          appTheme="dark"
          timeframe="1h"
          onBoundsCalculated={(bounds) => {
            boundsCount = bounds.length;
          }}
        />
        <FRVPSettingsModal />
      </>
    );

    const overlay = screen.getByTestId('periodic-volume-profile-overlay');
    expect(overlay).toBeInTheDocument();
    expect(boundsCount).toBe(3);

    fireEvent.doubleClick(overlay);
    const modal = screen.getByTestId('frvp-settings-modal');
    expect(modal).toBeInTheDocument();
    expect(within(modal).getByText('Periodic Volume Profile')).toBeInTheDocument();

    // Timeframe hierarchy gate: when chart TF (1D) >= period (1D), bounds must be 0
    rerender(
      <>
        <MultiSessionVolumeProfileOverlay
          controllerRef={controllerRef}
          plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
          candles={MULTI_DAY_CANDLES}
          instrument={SAMPLE_INSTRUMENT}
          mode="periodic"
          settings={useAppStore.getState().pvpSettings}
          appTheme="dark"
          timeframe="1D"
          onBoundsCalculated={(bounds) => {
            boundsCount = bounds.length;
          }}
        />
        <FRVPSettingsModal />
      </>
    );
    expect(boundsCount).toBe(0);

    // Quarterly (3M) grouping produces distinct quarter keys across Q1 vs Q2
    expect(getPeriodicKey(Date.UTC(2026, 0, 15), '3M')).not.toBe(getPeriodicKey(Date.UTC(2026, 3, 15), '3M'));
    expect(getPeriodicKey(Date.UTC(2026, 0, 15), '3M')).toBe(getPeriodicKey(Date.UTC(2026, 2, 20), '3M'));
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

  it('enforces DST-proof Forex NY month/week boundaries, header tags, and mobile week alignment', () => {
    // Winter EST (Nov 2026): NY rollover is 22:00 UTC
    // Nov 30 21:30 UTC is STILL Nov 30 trading session; Nov 30 22:00 UTC opens Dec 1 trading session
    const nov30BeforeEstRollover = Date.UTC(2026, 10, 30, 21, 30, 0);
    const nov30AtEstRollover = Date.UTC(2026, 10, 30, 22, 0, 0);
    const dec1Morning = Date.UTC(2026, 11, 1, 9, 0, 0);

    expect(getPeriodicKey(nov30BeforeEstRollover, '1M', true, false, 1, 'ny_close')).not.toBe(
      getPeriodicKey(nov30AtEstRollover, '1M', true, false, 1, 'ny_close'),
    );
    expect(getPeriodicKey(nov30AtEstRollover, '1M', true, false, 1, 'ny_close')).toBe(
      getPeriodicKey(dec1Morning, '1M', true, false, 1, 'ny_close'),
    );
    expect(formatPeriodicHeaderTag(nov30AtEstRollover, '1M', 'FOREX_NY')).toBe("Dec '26");

    // Forex weekly rollover: Sun Dec 20 2026 22:00 UTC opens Monday Dec 21 trading week
    const friClose = Date.UTC(2026, 11, 18, 20, 0, 0);
    const sunWeekOpen = Date.UTC(2026, 11, 20, 22, 0, 0);
    const monMorning = Date.UTC(2026, 11, 21, 8, 0, 0);
    expect(getPeriodicKey(sunWeekOpen, '1W', true, false, 1, 'ny_close')).toBe(
      getPeriodicKey(monMorning, '1W', true, false, 1, 'ny_close'),
    );
    expect(getPeriodicKey(sunWeekOpen, '1W', true, false, 1, 'ny_close')).not.toBe(
      getPeriodicKey(friClose, '1W', true, false, 1, 'ny_close'),
    );
    expect(formatPeriodicHeaderTag(sunWeekOpen, '1W', 'FOREX_NY')).toContain('21 Dec');

    // Mobile PVP week bucket matches Forex NY Monday rollover too
    expect(getMobileVpSessionBucketKey(sunWeekOpen, 'week', 'forex_ny')).toBe(
      getMobileVpSessionBucketKey(monMorning, 'week', 'forex_ny'),
    );
    expect(getMobileVpSessionBucketKey(sunWeekOpen, 'week', 'forex_ny')).not.toBe(
      getMobileVpSessionBucketKey(friClose, 'week', 'forex_ny'),
    );
  });

  it('enforces Visibility tab timeframe filters, preserves enabled on Reset Defaults, and shows TF warning', () => {
    const restrictedVis = {
      ...DEFAULT_VOLUME_PROFILE_VISIBILITY,
      minutes: { enabled: false, min: 1, max: 59 },
      hours: { enabled: true, min: 1, max: 4 },
    };
    expect(isVolumeProfileVisibleOnTimeframe('15m', restrictedVis)).toBe(false);
    expect(isVolumeProfileVisibleOnTimeframe('1h', restrictedVis)).toBe(true);
    expect(isVolumeProfileVisibleOnTimeframe('12h', restrictedVis)).toBe(false);

    // Reset Defaults must NOT disable an already-enabled Periodic Volume Profile
    act(() => {
      useAppStore.setState({
        activeTimeframe: '1W',
        pvpSettings: {
          ...DEFAULT_PVP_SETTINGS,
          enabled: true,
          period: '1D',
          periodMultiplier: 2,
        },
      });
      useAppStore.getState().openFRVPSettingsModal('pvp');
    });

    render(<FRVPSettingsModal />);
    expect(screen.getByTestId('pvp-timeframe-gate-warning')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('frvp-template-menu-btn'));
    fireEvent.click(screen.getByTestId('frvp-reset-defaults-btn'));
    fireEvent.click(screen.getByTestId('frvp-ok-btn'));

    const afterReset = useAppStore.getState().pvpSettings;
    expect(afterReset.enabled).toBe(true);
    expect(afterReset.period).toBe('1W');
    expect(afterReset.periodMultiplier).toBe(1);
  });

  it('clears selectedVolumeProfileId when disabling PVP and sanitizes invalid PVP payloads', () => {
    act(() => {
      useAppStore.setState({
        pvpSettings: { ...DEFAULT_PVP_SETTINGS, enabled: true },
        selectedVolumeProfileId: 'pvp',
      });
      useAppStore.getState().togglePVP();
    });
    expect(useAppStore.getState().pvpSettings.enabled).toBe(false);
    expect(useAppStore.getState().selectedVolumeProfileId).toBeNull();

    const sanitized = normalizeVolumeProfilePocColor(
      {
        ...DEFAULT_PVP_SETTINGS,
        period: 'INVALID' as any,
        periodMultiplier: 999,
        periodBoundary: 'mars' as any,
        maxPeriods: -50,
        rowSize: 5000,
      },
      DEFAULT_PVP_SETTINGS,
    );
    expect(sanitized.period).toBe('1W');
    expect(sanitized.periodMultiplier).toBe(12);
    expect(sanitized.periodBoundary).toBe('auto');
    expect(sanitized.maxPeriods).toBe(0);
    expect(sanitized.rowSize).toBe(300);
  });
});
