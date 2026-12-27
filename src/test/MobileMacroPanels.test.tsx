import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MobileMacroPanels, clearMobileMacroCaches } from '../mobile/MobileMacroPanels';
import { MobileMenuScreen, MobileScannerScreen, type MobilePalette } from '../mobile/MobileScreens';
import { MOBILE_DEFAULT_SYMBOLS } from '../mobile/mobileMarketFeed';
import type { CloudSyncState } from '../services/cloudSyncClient';

const TEST_PALETTE: MobilePalette = {
  bg: '#11151E',
  surface: '#141924',
  surfaceAlt: '#191F2D',
  inputBg: '#141924',
  border: '#202636',
  borderStrong: '#2A3245',
  text: '#B8BCC7',
  textStrong: '#E8EBF2',
  muted: '#838B9E',
  accent: '#2962FF',
  accentSoft: 'rgba(41, 98, 255, 0.22)',
  accentText: '#5B9CF6',
  green: '#10B093',
  red: '#EC4854',
  legendBg: 'rgba(17, 21, 30, 0.90)',
  dangerText: '#FCA5A5',
  warningText: '#F59E0B',
  infoIcon: '#38BDF8',
};

const MOCK_CLOUD_STATE: CloudSyncState = {
  serverUrl: 'https://test-worker.insiderview.dev',
  user: null,
  token: null,
  refreshToken: null,
  deviceId: 'test-device',
  autoSyncEnabled: true,
  lastSyncedAtMs: null,
  lastSyncError: null,
  syncing: false,
  tombstones: {},
};

function makeCotWeeks(baseNet: number, prevNet: number) {
  const now = Date.now();
  return [
    {
      date: '2026-12-08',
      timeMs: now - 14 * 86_400_000,
      openInterest: 480_000,
      nonCommLong: 240_000,
      nonCommShort: 90_000,
      nonCommNet: prevNet - 5_000,
      commLong: 120_000,
      commShort: 270_000,
      commNet: -(prevNet - 5_000),
      nonReptLong: 25_000,
      nonReptShort: 20_000,
      nonReptNet: 5_000,
      instModel: 'disaggregated' as const,
      fundLong: 210_000,
      fundShort: 60_000,
      fundNet: prevNet - 4_000,
      assetOrProdLong: 80_000,
      assetOrProdShort: 210_000,
      assetOrProdNet: -130_000,
      dealerOrSwapLong: 40_000,
      dealerOrSwapShort: 60_000,
      dealerOrSwapNet: -20_000,
    },
    {
      date: '2026-12-15',
      timeMs: now - 7 * 86_400_000,
      openInterest: 495_000,
      nonCommLong: 250_000,
      nonCommShort: 85_000,
      nonCommNet: prevNet,
      commLong: 118_000,
      commShort: 283_000,
      commNet: -prevNet,
      nonReptLong: 26_000,
      nonReptShort: 21_000,
      nonReptNet: 5_000,
      instModel: 'disaggregated' as const,
      fundLong: 220_000,
      fundShort: 58_000,
      fundNet: prevNet,
      assetOrProdLong: 78_000,
      assetOrProdShort: 220_000,
      assetOrProdNet: -142_000,
      dealerOrSwapLong: 42_000,
      dealerOrSwapShort: 62_000,
      dealerOrSwapNet: -20_000,
    },
    {
      date: '2026-12-22',
      timeMs: now - 2 * 86_400_000,
      openInterest: 512_000,
      nonCommLong: 275_000,
      nonCommShort: 75_000,
      nonCommNet: baseNet,
      commLong: 110_000,
      commShort: 310_000,
      commNet: -baseNet,
      nonReptLong: 28_000,
      nonReptShort: 22_000,
      nonReptNet: 6_000,
      instModel: 'disaggregated' as const,
      fundLong: 245_000,
      fundShort: 55_000,
      fundNet: baseNet,
      assetOrProdLong: 75_000,
      assetOrProdShort: 245_000,
      assetOrProdNet: -170_000,
      dealerOrSwapLong: 44_000,
      dealerOrSwapShort: 64_000,
      dealerOrSwapNet: -20_000,
    },
  ];
}

describe('Mobile Economic Calendar & CFTC COT Report Panels', () => {
  beforeEach(() => {
    clearMobileMacroCaches();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders live Economic Calendar events, upcoming high-impact countdown banner, and filters by currency & impact', async () => {
    const now = Date.now();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        source: 'LIVE_FEED',
        items: [
          {
            id: 'ev-us-cpi',
            title: 'US Core CPI m/m',
            shortTitle: 'Core CPI',
            currency: 'USD',
            impact: 'high',
            timeMs: now + 2 * 3_600_000,
            forecast: '0.3%',
            previous: '0.2%',
            source: 'LIVE_FEED',
          },
          {
            id: 'ev-in-rbi',
            title: 'RBI Repo Rate Decision',
            shortTitle: 'RBI MPC',
            currency: 'INR',
            impact: 'high',
            timeMs: now + 5 * 3_600_000,
            actual: '6.50%',
            forecast: '6.50%',
            previous: '6.50%',
            source: 'LIVE_FEED',
          },
          {
            id: 'ev-eu-low',
            title: 'Eurozone Trade Balance',
            shortTitle: 'Trade Bal',
            currency: 'EUR',
            impact: 'low',
            timeMs: now + 3 * 3_600_000,
            forecast: '12.5B',
            previous: '11.8B',
            source: 'LIVE_FEED',
          },
        ],
      }),
    } as Response);

    render(
      <MobileMacroPanels
        mode="calendar"
        palette={TEST_PALETTE}
        serverUrl="https://test-worker.insiderview.dev"
        symbols={MOBILE_DEFAULT_SYMBOLS}
        onSelectSymbol={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('mobile-cal-next-banner')).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://test-worker.insiderview.dev/api/scanner/economic-news',
      expect.any(Object),
    );
    expect(screen.getAllByText('US Core CPI m/m').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('RBI Repo Rate Decision')).toBeInTheDocument();
    // Low-impact EUR event hidden under default High+Med filter
    expect(screen.queryByText('Eurozone Trade Balance')).not.toBeInTheDocument();

    // Filter strictly to INR
    fireEvent.click(screen.getByTestId('mobile-cal-ccy-INR'));
    expect(screen.getByText('RBI Repo Rate Decision')).toBeInTheDocument();
    expect(screen.getAllByText('6.50%').length).toBeGreaterThanOrEqual(1);

    // Switch back to ALL + All Impact -> Low impact EUR event becomes visible
    fireEvent.click(screen.getByTestId('mobile-cal-ccy-ALL'));
    fireEvent.click(screen.getByTestId('mobile-cal-impact-all'));
    expect(screen.getByText('Eurozone Trade Balance')).toBeInTheDocument();
  });

  it('renders CFTC COT institutional positioning, Pair Bias playbook, and opens resolved chart symbol on tap', async () => {
    const onSelectSymbol = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        source: 'CFTC_LIVE',
        latestReportDate: '2026-12-22',
        updatedAtMs: Date.now(),
        markets: [
          {
            market: {
              id: 'GOLD',
              cftcCode: '088691',
              name: 'Gold Futures (COMEX)',
              shortLabel: 'GOLD',
              defaultChartSymbol: 'XAUUSD',
              exchange: 'COMEX',
              category: 'COMMODITIES',
              instModel: 'disaggregated',
            },
            weeks: makeCotWeeks(190_000, 162_000),
          },
          {
            market: {
              id: 'BTC',
              cftcCode: '133741',
              name: 'Bitcoin Futures (CME)',
              shortLabel: 'BTC',
              defaultChartSymbol: 'BTCUSDT',
              exchange: 'CME',
              category: 'CRYPTO',
              instModel: 'tff',
            },
            weeks: makeCotWeeks(18_500, 14_200),
          },
        ],
      }),
    } as Response);

    render(
      <MobileMacroPanels
        mode="cot"
        palette={TEST_PALETTE}
        serverUrl="https://test-worker.insiderview.dev"
        symbols={MOBILE_DEFAULT_SYMBOLS}
        onSelectSymbol={onSelectSymbol}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('mobile-cot-card-GOLD')).toBeInTheDocument();
    });
    expect(screen.getByText('Report: 2026-12-22')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-cot-card-BTC')).toBeInTheDocument();

    // Tap "Chart" on GOLD -> resolves cleanly to EXNESS:FOREX:XAUUSD
    fireEvent.click(screen.getByTestId('mobile-cot-chart-GOLD'));
    expect(onSelectSymbol).toHaveBeenCalledWith('EXNESS:FOREX:XAUUSD');

    // Filter to CRYPTO -> GOLD hidden, BTC visible
    fireEvent.click(screen.getByTestId('mobile-cot-cat-CRYPTO'));
    expect(screen.queryByTestId('mobile-cot-card-GOLD')).not.toBeInTheDocument();
    expect(screen.getByTestId('mobile-cot-card-BTC')).toBeInTheDocument();

    // Switch back to ALL + Pair Bias view -> shows XAUUSD & BTCUSDT playbooks
    fireEvent.click(screen.getByTestId('mobile-cot-cat-ALL'));
    fireEvent.click(screen.getByTestId('mobile-cot-view-pairs'));
    expect(screen.getByTestId('mobile-cot-pair-XAUUSD')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-cot-pair-BTCUSDT')).toBeInTheDocument();
  });

  it('wires Calendar & COT tabs inside MobileScannerScreen and Macro shortcuts inside MobileMenuScreen', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, items: [], markets: [], latestReportDate: null, source: 'UNAVAILABLE' }),
    } as Response);

    const { unmount } = render(
      <MobileScannerScreen
        palette={TEST_PALETTE}
        symbols={MOBILE_DEFAULT_SYMBOLS}
        quotes={{}}
        favorites={[]}
        serverUrl="https://test-worker.insiderview.dev"
        initialTab="calendar"
        onToggleFavorite={vi.fn()}
        onSelectSymbol={vi.fn()}
      />,
    );

    expect(screen.getByTestId('scanner-tab-calendar')).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => {
      expect(screen.getByTestId('mobile-economic-calendar-panel')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('scanner-tab-cot'));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-cot-report-panel')).toBeInTheDocument();
    });
    unmount();

    const onOpenScannerTab = vi.fn();
    render(
      <MobileMenuScreen
        palette={TEST_PALETTE}
        cloudState={MOCK_CLOUD_STATE}
        theme="dark"
        onChangeTheme={vi.fn()}
        hapticsEnabled={false}
        onToggleHaptics={vi.fn()}
        drawingsCount={0}
        indicatorsCount={0}
        alertsCount={0}
        favoritesCount={0}
        onSignOut={vi.fn()}
        onOpenScannerTab={onOpenScannerTab}
      />,
    );

    fireEvent.click(screen.getByTestId('mobile-menu-open-calendar'));
    expect(onOpenScannerTab).toHaveBeenCalledWith('calendar');

    fireEvent.click(screen.getByTestId('mobile-menu-open-cot'));
    expect(onOpenScannerTab).toHaveBeenCalledWith('cot');
  });
});
