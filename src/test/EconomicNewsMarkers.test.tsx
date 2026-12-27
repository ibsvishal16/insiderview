import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type { WorkerEnv } from '../../cloudflare/worker/src/types';
import {
  DEFAULT_CHART_SETTINGS,
  buildEconomicNewsMarkers,
  buildOfficialMacroSchedule,
  compareEconomicActualVsForecast,
  filterEconomicNewsEvents,
  findNextUpcomingEconomicEvent,
  formatEconomicCountdown,
  formatEconomicCountdownHms,
  formatTradingViewEconomicMetric,
  mergeEconomicNewsEvents,
  mergeLiveEconomicCalendarFeeds,
  parseForexFactoryFeedItems,
  parseTradingViewEconomicEvents,
  resolveRelevantCurrenciesForSymbol,
  sanitizeChartSettings,
  type CandlestickChartController,
  type EconomicNewsEvent,
} from '../chart-engine';
import { EconomicNewsOverlay } from '../components/chart/EconomicNewsOverlay';
import {
  EconomicCalendarPanel,
  resetEconomicCalendarSessionState,
} from '../components/layout/EconomicCalendarPanel';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

const makeCandle = (openTimeMs: number, close = 50000): CanonicalCandle => ({
  symbol: 'XAUUSD',
  timeframe: '1h',
  openTimeMs,
  open: close - 5,
  high: close + 10,
  low: close - 10,
  close,
  volume: 100,
  isComplete: true,
  source: 'TEST',
  ingestedAt: new Date(openTimeMs).toISOString(),
});

describe('High-Impact Economic News & Event Markers', () => {
  beforeEach(() => {
    resetEconomicCalendarSessionState();
    useAppStore.setState({
      selectedSymbol: 'XAUUSD',
      selectedInstrumentId: 'EXNESS:XAUUSD',
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    });
  });

  it('has default eventsShowEconomic = false, vertical lines = false, and sanitizes all Economic News settings cleanly', () => {
    expect(DEFAULT_CHART_SETTINGS.eventsShowEconomic).toBe(false);
    expect(DEFAULT_CHART_SETTINGS.economicNewsShowVerticalLines).toBe(false);
    expect(DEFAULT_CHART_SETTINGS.economicNewsImpactFilter).toBe('high');
    expect(DEFAULT_CHART_SETTINGS.economicNewsCurrencyScope).toBe('auto');

    const sanitized = sanitizeChartSettings({
      eventsShowEconomic: true,
      economicNewsHidden: true,
      economicNewsImpactFilter: 'all',
      economicNewsCurrencyScope: 'all_major',
      economicNewsShowVerticalLines: true,
      economicNewsShowCountdown: false,
      economicNewsShowPast: false,
    });

    expect(sanitized.eventsShowEconomic).toBe(true);
    expect(sanitized.economicNewsHidden).toBe(true);
    expect(sanitized.economicNewsImpactFilter).toBe('all');
    expect(sanitized.economicNewsCurrencyScope).toBe('all_major');
    expect(sanitized.economicNewsShowVerticalLines).toBe(true);
    expect(sanitized.economicNewsShowCountdown).toBe(false);
    expect(sanitized.economicNewsShowPast).toBe(false);
  });

  it('parses Forex Factory feed JSON cleanly, skips holidays, and preserves forecast/previous', () => {
    const parsed = parseForexFactoryFeedItems([
      {
        title: 'Federal Funds Rate',
        country: 'USD',
        date: '2026-12-09T14:00:00-05:00',
        impact: 'High',
        forecast: '4.25%',
        previous: '4.50%',
      },
      {
        title: 'Bank Holiday',
        country: 'JPY',
        date: '2026-12-10T00:00:00-05:00',
        impact: 'Holiday',
      },
      {
        title: 'Core Retail Sales m/m',
        country: 'USD',
        date: '2026-12-15T08:30:00-05:00',
        impact: 'Medium',
        forecast: '0.4%',
        previous: '0.2%',
      },
    ]);

    expect(parsed.length).toBe(2);
    expect(parsed[0].shortTitle).toBe('FOMC');
    expect(parsed[0].impact).toBe('high');
    expect(parsed[0].forecast).toBe('4.25%');
    expect(parsed[0].previous).toBe('4.50%');
    expect(parsed[0].source).toBe('LIVE_FEED');
    expect(parsed[1].impact).toBe('medium');
  });

  it('resolves symbol-aware currencies for Crypto, Gold, Forex Crosses, and NSE India', () => {
    expect(Array.from(resolveRelevantCurrenciesForSymbol('BTCUSDT', 'BINANCE:BTCUSDT', 'BINANCE'))).toEqual(['USD']);
    expect(Array.from(resolveRelevantCurrenciesForSymbol('XAUUSD', 'EXNESS:XAUUSD', 'EXNESS_API'))).toEqual(['USD']);

    const eurJpy = resolveRelevantCurrenciesForSymbol('EURJPY', 'EXNESS:EURJPY', 'EXNESS_API');
    expect(eurJpy.has('EUR')).toBe(true);
    expect(eurJpy.has('JPY')).toBe(true);
    expect(eurJpy.has('USD')).toBe(true);

    const nifty = resolveRelevantCurrenciesForSymbol('NIFTY50-INDEX', 'FYERS:NSE:NIFTY50-INDEX', 'FYERS');
    expect(nifty.has('INR')).toBe(true);
    expect(nifty.has('USD')).toBe(true);
  });

  it('builds official published macro schedule without fabricating forecasts and deduplicates against live feed', () => {
    const fromMs = Date.UTC(2026, 11, 1, 0, 0, 0);
    const toMs = Date.UTC(2026, 11, 31, 23, 59, 0);
    const sched = buildOfficialMacroSchedule(fromMs, toMs);

    // December 2026 contains FOMC (Dec 9), RBI MPC (Dec 4), NFP (Dec 4), CPI, ECB, BOE
    const fomc = sched.find((e) => e.shortTitle === 'FOMC');
    const rbi = sched.find((e) => e.shortTitle === 'RBI MPC');
    const nfp = sched.find((e) => e.shortTitle === 'NFP');
    expect(fomc).toBeDefined();
    expect(rbi).toBeDefined();
    expect(nfp).toBeDefined();
    expect(fomc?.forecast).toBeUndefined();
    expect(fomc?.previous).toBeUndefined();
    expect(fomc?.source).toBe('SCHEDULED');

    // Merge with a LIVE_FEED FOMC event on Dec 9 -> live feed wins without duplicating
    const liveFomc: EconomicNewsEvent = {
      id: 'ff-live-fomc',
      title: 'FOMC Federal Funds Rate',
      shortTitle: 'FOMC',
      currency: 'USD',
      impact: 'high',
      timeMs: Date.UTC(2026, 11, 9, 19, 0, 0),
      forecast: '4.00%',
      previous: '4.25%',
      source: 'LIVE_FEED',
    };
    const merged = mergeEconomicNewsEvents([liveFomc], sched);
    const allFomc = merged.filter((e) => e.shortTitle === 'FOMC');
    expect(allFomc.length).toBe(1);
    expect(allFomc[0].source).toBe('LIVE_FEED');
    expect(allFomc[0].forecast).toBe('4.00%');
  });

  it('clusters simultaneous/adjacent timeline markers cleanly and computes imminent countdowns', () => {
    const t0 = Date.UTC(2026, 11, 4, 13, 30, 0);
    const events: EconomicNewsEvent[] = [
      {
        id: 'ev-1',
        title: 'Non-Farm Employment Change',
        shortTitle: 'NFP',
        currency: 'USD',
        impact: 'high',
        timeMs: t0,
        source: 'LIVE_FEED',
      },
      {
        id: 'ev-2',
        title: 'Average Hourly Earnings m/m',
        shortTitle: 'Earnings',
        currency: 'USD',
        impact: 'medium',
        timeMs: t0,
        source: 'LIVE_FEED',
      },
      {
        id: 'ev-3',
        title: 'US CPI y/y',
        shortTitle: 'CPI',
        currency: 'USD',
        impact: 'high',
        timeMs: t0 + 5 * 86_400_000,
        source: 'SCHEDULED',
      },
    ];

    const clusters = buildEconomicNewsMarkers({
      events,
      plotWidth: 1000,
      timeToCoordinate: (sec) => (sec === Math.floor(t0 / 1000) ? 300 : 700),
      nowMs: t0 - 20 * 60_000,
    });

    expect(clusters.length).toBe(2);
    expect(clusters[0].events.length).toBe(2);
    expect(clusters[0].maxImpact).toBe('high');
    expect(clusters[1].events.length).toBe(1);

    const upcoming = findNextUpcomingEconomicEvent(events, t0 - 20 * 60_000);
    expect(upcoming?.event.shortTitle).toBe('NFP');
    expect(upcoming?.isImminent).toBe(true);
    expect(formatEconomicCountdown(14 * 60_000 + 5000)).toBe('14m 05s');

    const highOnly = filterEconomicNewsEvents(events, {
      symbol: 'XAUUSD',
      impactFilter: 'high',
      currencyScope: 'auto',
      showPast: true,
      nowMs: t0,
    });
    expect(highOnly.length).toBe(2);
  });

  it('renders bottom-only circular news icons without static vertical lines by default, and shows hover card + hover guide on mouseEnter', () => {
    // Candles covering Dec 1 – Dec 15, 2026 (includes scheduled NFP Dec 4 & FOMC Dec 9!)
    const startMs = Date.UTC(2026, 11, 1, 0, 0, 0);
    const endMs = Date.UTC(2026, 11, 15, 0, 0, 0);
    const candles = [makeCandle(startMs, 2650), makeCandle(endMs, 2700)];
    const fakeCtrl = {
      timeToCoordinate: (sec: number) => {
        const ratio = (sec * 1000 - startMs) / (endMs - startMs);
        return ratio >= 0 && ratio <= 1 ? ratio * 1000 : null;
      },
    } as unknown as CandlestickChartController;
    const ctrlRef = { current: fakeCtrl };

    render(
      <EconomicNewsOverlay
        candles={candles}
        chartSettings={{ ...DEFAULT_CHART_SETTINGS, eventsShowEconomic: true }}
        effectiveInstrumentId="EXNESS:XAUUSD"
        selectedSymbol="XAUUSD"
        provider="EXNESS_API"
        isReplayActive={false}
        appTheme="dark"
        plotBounds={{ left: 0, top: 0, width: 1000, height: 600 }}
        controllerRef={ctrlRef}
        svgTick={1}
      />,
    );

    expect(screen.getByTestId('economic-news-overlay')).toBeDefined();
    const flags = screen.getAllByTestId('economic-news-flag-btn');
    expect(flags.length).toBeGreaterThanOrEqual(2);
    // No static vertical lines cluttering the chart by default
    expect(screen.queryAllByTestId('economic-news-vline').length).toBe(0);

    // Hovering a bottom icon shows the hover card AND subtle hover vertical guide
    fireEvent.mouseEnter(flags[0]);
    const card = screen.getByTestId('economic-news-hover-card');
    expect(card.textContent).toContain('USD');
    expect(card.textContent).toContain('Act:');
    expect(card.textContent).toContain('Fcst:');
    expect(screen.getAllByTestId('economic-news-vline').length).toBe(1);

    fireEvent.mouseLeave(flags[0]);
    expect(screen.queryByTestId('economic-news-hover-card')).toBeNull();
    expect(screen.queryAllByTestId('economic-news-vline').length).toBe(0);
  });

  it('toggles Economic News from RightMarketDock Chart Overlays and configures filters in modal', () => {
    render(<RightMarketDock />);

    fireEvent.click(screen.getByTestId('chart-layers-dropdown-btn'));
    const toggleBtn = screen.getByTestId('layer-toggle-economic-news');
    expect(toggleBtn.textContent).toContain('OFF');

    act(() => {
      fireEvent.click(toggleBtn);
    });
    expect(useAppStore.getState().chartSettings.eventsShowEconomic).toBe(true);
    expect(useAppStore.getState().chartSettings.eventsMarkersVisible).toBe(true);
    expect(toggleBtn.textContent).toContain('ON');

    fireEvent.click(screen.getByTestId('layer-economic-news-settings-btn'));
    expect(screen.getByTestId('economic-news-settings-modal')).toBeDefined();
    expect(screen.getByTestId('econ-upcoming-list')).toBeDefined();

    act(() => {
      fireEvent.click(screen.getByTestId('econ-impact-all'));
      fireEvent.click(screen.getByTestId('econ-scope-all_major'));
      fireEvent.click(screen.getByTestId('econ-toggle-lines'));
      fireEvent.click(screen.getByTestId('econ-toggle-countdown'));
    });

    const s = useAppStore.getState().chartSettings;
    expect(s.economicNewsImpactFilter).toBe('all');
    expect(s.economicNewsCurrencyScope).toBe('all_major');
    expect(s.economicNewsShowVerticalLines).toBe(true);
    expect(s.economicNewsShowCountdown).toBe(false);

    act(() => {
      fireEvent.click(screen.getByTestId('econ-reset-btn'));
    });
    const reset = useAppStore.getState().chartSettings;
    expect(reset.economicNewsImpactFilter).toBe('high');
    expect(reset.economicNewsCurrencyScope).toBe('auto');
    expect(reset.economicNewsShowVerticalLines).toBe(false);
    expect(reset.economicNewsShowCountdown).toBe(true);
  });

  it('opens Economic Calendar in a dedicated top tab from RightMarketDock and renders exact Forex Factory table columns, timer, High/Med/Low/Holiday filters, Detail & Graph', async () => {
    // Pin mid-week timestamp (Wed 14:00 UTC) so +2h/+4h/+24h events stay inside "This Week" across all timezones (even Saturday night UTC!)
    const pinnedMidWeek = new Date('2026-12-23T14:00:00Z');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(pinnedMidWeek);
    const now = Date.now();
    const mockNews: EconomicNewsEvent[] = [
      {
        id: 'ff-high-1',
        title: 'Core PCE Price Index m/m',
        shortTitle: 'Core PCE',
        currency: 'USD',
        impact: 'high',
        timeMs: now + 2 * 3_600_000,
        forecast: '0.2%',
        previous: '0.3%',
        source: 'LIVE_FEED',
      },
      {
        id: 'ff-med-1',
        title: 'Existing Home Sales',
        shortTitle: 'Home Sales',
        currency: 'USD',
        impact: 'medium',
        timeMs: now - 30 * 60_000,
        actual: '4.15M',
        forecast: '4.00M',
        previous: '3.96M',
        source: 'LIVE_FEED',
      },
      {
        id: 'ff-low-1',
        title: 'Natural Gas Storage',
        shortTitle: 'Nat Gas',
        currency: 'USD',
        impact: 'low',
        timeMs: now + 4 * 3_600_000,
        forecast: '-120B',
        previous: '-90B',
        source: 'LIVE_FEED',
      },
      {
        id: 'ff-hol-1',
        title: 'German Bank Holiday',
        shortTitle: 'German Bank Holiday',
        currency: 'EUR',
        impact: 'holiday',
        isAllDay: true,
        timeMs: now + 24 * 3_600_000,
        source: 'LIVE_FEED',
      },
    ];

    const fetchSpy = vi.spyOn(backendClient, 'fetchEconomicNews').mockResolvedValue({
      items: mockNews,
      source: 'LIVE_FEED',
      updatedAtMs: now,
    });

    try {
      expect(compareEconomicActualVsForecast('4.15M', '4.00M', 'Existing Home Sales')).toBe('better');
      expect(compareEconomicActualVsForecast('245K', '215K', 'Unemployment Claims')).toBe('worse');
      expect(formatEconomicCountdownHms(2 * 3_600_000 + 5_000)).toBe('02:00:05');

      // Clicking the Calendar icon on RightMarketDock opens a dedicated top tab (`tabType: 'calendar'`)
      render(<RightMarketDock />);
      fireEvent.click(screen.getByTestId('right-dock-tab-calendar'));
      const storeAfter = useAppStore.getState();
      expect(storeAfter.activeWorkspace).toBe('calendar');
      const calTab = storeAfter.chartTabs.find((t) => t.tabType === 'calendar');
      expect(calTab?.title).toBe('Economic Calendar');

      // Render full-tab Forex Factory EconomicCalendarPanel
      render(<EconomicCalendarPanel />);
      expect(screen.getByTestId('economic-calendar-panel')).toBeDefined();

      await waitFor(() => {
        expect(screen.getByTestId('ecal-source-badge').textContent).toContain('ForexFactory Live');
      });

      // Exact Forex Factory table column headers
      const table = screen.getByTestId('ecal-ff-table');
      expect(table.textContent).toContain('Date');
      expect(table.textContent).toContain('Currency');
      expect(table.textContent).toContain('Impact');
      expect(table.textContent).toContain('Alerts');
      expect(table.textContent).toContain('Detail');
      expect(table.textContent).toContain('Actual');
      expect(table.textContent).toContain('Forecast');
      expect(table.textContent).toContain('Previous');
      expect(table.textContent).toContain('Graph');
      expect(screen.getByTestId('ecal-header-clock').textContent).toMatch(/\d{1,2}:\d{2}(am|pm)/);

      // Live timer card + per-news live countdown timer right next to upcoming news item!
      expect(screen.getByTestId('ecal-next-timer-card')).toBeDefined();
      expect(screen.getByTestId('ecal-live-countdown').textContent).toMatch(/\d{2}:\d{2}:\d{2}/);
      expect(screen.getByTestId('ecal-row-timer-ff-high-1').textContent).toMatch(/\d{2}:\d{2}:\d{2}/);
      expect(screen.getByText('4.15M')).toBeDefined();
      expect(screen.getByText('4.00M')).toBeDefined();

      // Open green-bordered Date Range Dual-Calendar panel & test Next Week preset + Cancel
      fireEvent.click(screen.getByTestId('ecal-week-title'));
      expect(screen.getByTestId('ecal-date-picker-panel')).toBeDefined();
      expect(screen.getByTestId('ecal-date-range-input')).toBeDefined();
      fireEvent.click(screen.getByTestId('ecal-date-preset-this_month'));
      fireEvent.click(screen.getByTestId('ecal-cancel-date-btn'));
      expect(screen.queryByTestId('ecal-date-picker-panel')).toBeNull();

      // Open green-bordered Filter panel: Expected Impact + Event Types + Currencies
      fireEvent.click(screen.getByTestId('ecal-filter-funnel-btn'));
      expect(screen.getByTestId('ecal-filter-drawer')).toBeDefined();
      // Uncheck Inflation -> hides Core PCE Price Index m/m after Apply Filter
      fireEvent.click(screen.getByTestId('ecal-type-inflation'));
      fireEvent.click(screen.getByTestId('ecal-apply-filter-btn'));
      expect(screen.queryByText('Core PCE Price Index m/m')).toBeNull();

      // Re-open Filter panel and click Remove Filter -> restores all impacts/types/currencies
      fireEvent.click(screen.getByTestId('ecal-filter-funnel-btn'));
      fireEvent.click(screen.getByTestId('ecal-remove-filter-btn'));
      expect(screen.getAllByText('Core PCE Price Index m/m').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText('Natural Gas Storage')).toBeDefined();

      // Expand Detail folder & Graph icon inline
      fireEvent.click(screen.getByTestId('ecal-graph-btn-ff-med-1'));
      expect(screen.getByTestId('ecal-inline-graph')).toBeDefined();
      fireEvent.click(screen.getByTestId('ecal-detail-btn-ff-med-1'));
      expect(screen.getByTestId('ecal-event-detail-row')).toBeDefined();

      // Quick bar: turning off Medium hides Existing Home Sales
      fireEvent.click(screen.getByTestId('ecal-filter-medium'));
      expect(screen.queryByText('Existing Home Sales')).toBeNull();

      // Chart icons toggle turns bottom icons ON without static vertical lines
      fireEvent.click(screen.getByTestId('ecal-chart-icons-toggle'));
      const cs = useAppStore.getState().chartSettings;
      expect(cs.eventsShowEconomic).toBe(true);
      expect(cs.eventsMarkersVisible).toBe(true);
      expect(cs.economicNewsShowVerticalLines).toBe(false);
    } finally {
      vi.useRealTimers();
      fetchSpy.mockRestore();
      useAppStore.getState().setActiveWorkspace('chart');
    }
  });

  it('parses TradingView historical+live calendar events with formatted Actual/Forecast/Previous and merges cleanly with FairEconomy & official schedule', () => {
    expect(formatTradingViewEconomicMetric(4.25, '%', null)).toBe('4.25%');
    expect(formatTradingViewEconomicMetric(1.191, null, 'Millions')).toBe('1.191M');
    expect(formatTradingViewEconomicMetric(215, null, 'K')).toBe('215K');
    expect(formatTradingViewEconomicMetric(-45.2, '$', 'Billions')).toBe('-$45.2B');

    const tvParsed = parseTradingViewEconomicEvents({
      status: 'ok',
      result: [
        {
          title: 'Interest Rate',
          country: 'US',
          currency: 'USD',
          date: '2026-12-09T19:00:00.000Z',
          importance: 1,
          actual: 4.25,
          forecast: 4.25,
          previous: 4,
          unit: '%',
        },
        {
          title: 'Core Inflation Rate YoY',
          country: 'US',
          date: '2026-12-10T13:30:00.000Z',
          importance: 1,
          actual: 2.9,
          forecast: 2.9,
          previous: 2.6,
          unit: '%',
        },
        {
          title: 'Housing Starts',
          country: 'US',
          currency: 'USD',
          date: '2026-12-17T13:30:00.000Z',
          importance: 0,
          actual: 1.191,
          forecast: 1.254,
          previous: 1.282,
          scale: 'Millions',
        },
        {
          title: 'Core PCE Price Index MoM',
          country: 'US',
          currency: 'USD',
          date: '2026-12-23T13:30:00.000Z',
          importance: 0,
          actual: 0.2,
          previous: 0.3,
          unit: '%',
        },
      ],
    });

    expect(tvParsed.length).toBe(4);
    expect(tvParsed[0].shortTitle).toBe('FOMC');
    expect(tvParsed[0].actual).toBe('4.25%');
    expect(tvParsed[0].forecast).toBe('4.25%');
    expect(tvParsed[0].previous).toBe('4%');
    expect(tvParsed[1].currency).toBe('USD');
    expect(tvParsed[1].shortTitle).toBe('Core CPI');
    expect(tvParsed[2].actual).toBe('1.191M');
    expect(tvParsed[2].impact).toBe('medium');

    const ffParsed = parseForexFactoryFeedItems(
      [
        {
          title: 'Core PCE Price Index m/m',
          country: 'USD',
          date: '2026-12-23T08:30:00-05:00',
          impact: 'High',
          forecast: '0.2%',
          previous: '0.3%',
        },
        {
          title: 'German Bank Holiday',
          country: 'EUR',
          date: '2026-12-25T00:00:00-05:00',
          impact: 'Holiday',
        },
      ],
      { includeHolidays: true },
    );

    const liveMerged = mergeLiveEconomicCalendarFeeds(tvParsed, ffParsed);
    // Core PCE from FF merged into TV's Core PCE (no duplicate!), adding forecast & upgrading impact to high
    const pceRows = liveMerged.filter((e) => e.title.toUpperCase().includes('CORE PCE'));
    expect(pceRows.length).toBe(1);
    expect(pceRows[0].actual).toBe('0.2%');
    expect(pceRows[0].forecast).toBe('0.2%');
    expect(pceRows[0].previous).toBe('0.3%');
    expect(pceRows[0].impact).toBe('high');
    // Bank Holiday preserved from FF
    expect(liveMerged.some((e) => e.impact === 'holiday' && e.currency === 'EUR')).toBe(true);

    // Merging with official schedule replaces blank scheduled FOMC & CPI with TV live entries
    const sched = buildOfficialMacroSchedule(
      Date.UTC(2026, 11, 1, 0, 0, 0),
      Date.UTC(2026, 11, 31, 23, 59, 0),
    );
    const fullMerged = mergeEconomicNewsEvents(liveMerged, sched);
    const decFomc = fullMerged.filter((e) => e.shortTitle === 'FOMC' && e.currency === 'USD');
    expect(decFomc.length).toBe(1);
    expect(decFomc[0].actual).toBe('4.25%');
    const decCpi = fullMerged.filter(
      (e) => e.currency === 'USD' && (e.shortTitle === 'CPI' || e.shortTitle === 'Core CPI'),
    );
    expect(decCpi.length).toBe(1);
    expect(decCpi[0].actual).toBe('2.9%');
  });

  it('serves merged TradingView + ForexFactory calendar items (real Actual/Forecast/Previous + Bank Holidays) via Cloudflare Worker /api/scanner/economic-news while chart filters exclude holidays', async () => {
    const fakeEnv = { DB: {} } as unknown as WorkerEnv;
    const mockFetch = vi.fn().mockImplementation((input: string | URL | Request) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.includes('economic-calendar.tradingview.com')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              status: 'ok',
              result: [
                {
                  title: 'Interest Rate',
                  country: 'US',
                  currency: 'USD',
                  date: '2026-12-09T19:00:00.000Z',
                  importance: 1,
                  actual: 4.25,
                  forecast: 4.25,
                  previous: 4,
                  unit: '%',
                },
                {
                  title: 'Core PCE Price Index MoM',
                  country: 'US',
                  currency: 'USD',
                  date: '2026-12-23T13:30:00.000Z',
                  importance: 1,
                  actual: 0.2,
                  forecast: 0.2,
                  previous: 0.3,
                  unit: '%',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              title: 'Core PCE Price Index m/m',
              country: 'USD',
              date: '2026-12-23T08:30:00-05:00',
              impact: 'High',
              forecast: '0.2%',
              previous: '0.3%',
            },
            {
              title: 'Bank Holiday',
              country: 'EUR',
              date: '2026-12-25T00:00:00-05:00',
              impact: 'Holiday',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });

    const req = new Request('https://worker.test/api/scanner/economic-news', { method: 'GET' });
    const res = await handleWorkerRequest(req, fakeEnv, mockFetch);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; source: string; items: EconomicNewsEvent[] };
    expect(body.ok).toBe(true);
    expect(body.source).toBe('LIVE_FEED');
    // 2 TradingView events (Interest Rate + Core PCE deduplicated with FF) + 1 EUR Bank Holiday = 3 total
    expect(body.items.length).toBe(3);
    expect(body.items[0].shortTitle).toBe('FOMC');
    expect(body.items[0].actual).toBe('4.25%');
    expect(body.items[1].title).toBe('Core PCE Price Index MoM');
    expect(body.items[1].actual).toBe('0.2%');
    expect(body.items[1].forecast).toBe('0.2%');
    expect(body.items[1].previous).toBe('0.3%');
    expect(body.items[2].impact).toBe('holiday');
    expect(body.items[2].isAllDay).toBe(true);

    // Chart marker filter excludes Bank Holidays automatically
    const chartEvents = filterEconomicNewsEvents(body.items, {
      symbol: 'EURUSD',
      impactFilter: 'all',
      currencyScope: 'all_major',
      showPast: true,
    });
    expect(chartEvents.length).toBe(2);
    expect(chartEvents[0].actual).toBe('4.25%');
    expect(chartEvents[1].actual).toBe('0.2%');

    // Second request with same fetchFn hits isolate cache (zero extra upstream calls); ?refresh=true bypasses it
    const callsAfterFirst = mockFetch.mock.calls.length;
    const cachedRes = await handleWorkerRequest(req, fakeEnv, mockFetch);
    expect(cachedRes.status).toBe(200);
    expect(mockFetch.mock.calls.length).toBe(callsAfterFirst);

    const refreshReq = new Request('https://worker.test/api/scanner/economic-news?refresh=true', {
      method: 'GET',
    });
    const refreshRes = await handleWorkerRequest(refreshReq, fakeEnv, mockFetch);
    expect(refreshRes.status).toBe(200);
    expect(mockFetch.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it('persists Forex Factory filters across remount, opens Settings modal directly inside EconomicCalendarPanel, triggers armed release alerts, and prioritizes High-Impact events with data in chart clusters', async () => {
    const now = Date.now();
    // 1. Cluster sorting puts High Impact + real Actual/Forecast/Previous ahead of Low Impact without data
    const sortedClusters = buildEconomicNewsMarkers({
      events: [
        {
          id: 'low-nodata',
          title: 'Minor Speech',
          shortTitle: 'Speech',
          currency: 'USD',
          impact: 'low',
          timeMs: now - 3_600_000,
          source: 'LIVE_FEED',
        },
        {
          id: 'high-withdata',
          title: 'Inflation Rate YoY',
          shortTitle: 'CPI',
          currency: 'USD',
          impact: 'high',
          timeMs: now - 3_500_000,
          actual: '2.9%',
          forecast: '2.8%',
          previous: '2.6%',
          source: 'LIVE_FEED',
        },
      ],
      plotWidth: 1000,
      timeToCoordinate: () => 500,
      nowMs: now,
    });
    expect(sortedClusters.length).toBe(1);
    expect(sortedClusters[0].events[0].id).toBe('high-withdata');
    expect(sortedClusters[0].events[0].actual).toBe('2.9%');

    // 2. Armed alert fires live release banner & Settings gear opens modal without needing RightMarketDock
    const imminentEvent: EconomicNewsEvent = {
      id: 'ff-imminent-alert',
      title: 'US Core CPI y/y',
      shortTitle: 'Core CPI',
      currency: 'USD',
      impact: 'high',
      timeMs: now + 20_000, // 20 seconds away -> triggers armed alert banner
      forecast: '2.9%',
      previous: '2.8%',
      source: 'LIVE_FEED',
    };
    const fetchSpy = vi.spyOn(backendClient, 'fetchEconomicNews').mockResolvedValue({
      items: [imminentEvent],
      source: 'LIVE_FEED',
      updatedAtMs: now,
    });

    try {
      const { unmount } = render(<EconomicCalendarPanel />);
      await waitFor(() => {
        expect(screen.getAllByText('US Core CPI y/y').length).toBeGreaterThanOrEqual(1);
      });

      // Arm bell alert -> immediate banner fires for imminent release
      fireEvent.click(screen.getByTestId('ecal-alert-btn-ff-imminent-alert'));
      await waitFor(() => {
        expect(screen.getByTestId('ecal-triggered-alert-banner').textContent).toContain('US Core CPI y/y');
      });

      // Open Settings modal directly via gear button inside Calendar tab
      fireEvent.click(screen.getByTestId('ecal-settings-btn'));
      await waitFor(() => {
        expect(screen.getByTestId('economic-news-settings-modal')).toBeDefined();
      });

      // Toggle High off, unmount, remount -> filter preference persists from localStorage
      fireEvent.click(screen.getByTestId('ecal-filter-high'));
      expect(screen.queryByTestId('ecal-event-row-high')).toBeNull();
      unmount();

      render(<EconomicCalendarPanel />);
      await waitFor(() => {
        expect(screen.getByTestId('ecal-source-badge').textContent).toContain('ForexFactory Live');
      });
      expect(screen.queryByTestId('ecal-event-row-high')).toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
