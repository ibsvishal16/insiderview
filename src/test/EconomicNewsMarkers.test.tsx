import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CHART_SETTINGS,
  buildEconomicNewsMarkers,
  buildOfficialMacroSchedule,
  filterEconomicNewsEvents,
  findNextUpcomingEconomicEvent,
  formatEconomicCountdown,
  mergeEconomicNewsEvents,
  parseForexFactoryFeedItems,
  resolveRelevantCurrenciesForSymbol,
  sanitizeChartSettings,
  type CandlestickChartController,
  type EconomicNewsEvent,
} from '../chart-engine';
import { EconomicNewsOverlay } from '../components/chart/EconomicNewsOverlay';
import { RightMarketDock } from '../components/layout/RightMarketDock';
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
    useAppStore.setState({
      selectedSymbol: 'XAUUSD',
      selectedInstrumentId: 'EXNESS:XAUUSD',
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    });
  });

  it('has default eventsShowEconomic = false and sanitizes all Economic News settings cleanly', () => {
    expect(DEFAULT_CHART_SETTINGS.eventsShowEconomic).toBe(false);
    expect(DEFAULT_CHART_SETTINGS.economicNewsImpactFilter).toBe('high');
    expect(DEFAULT_CHART_SETTINGS.economicNewsCurrencyScope).toBe('auto');

    const sanitized = sanitizeChartSettings({
      eventsShowEconomic: true,
      economicNewsHidden: true,
      economicNewsImpactFilter: 'high_medium',
      economicNewsCurrencyScope: 'all_major',
      economicNewsShowVerticalLines: false,
      economicNewsShowCountdown: false,
      economicNewsShowPast: false,
    });

    expect(sanitized.eventsShowEconomic).toBe(true);
    expect(sanitized.economicNewsHidden).toBe(true);
    expect(sanitized.economicNewsImpactFilter).toBe('high_medium');
    expect(sanitized.economicNewsCurrencyScope).toBe('all_major');
    expect(sanitized.economicNewsShowVerticalLines).toBe(false);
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

  it('renders EconomicNewsOverlay markers on chart timeline and opens hover card on mouseEnter', () => {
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

    fireEvent.mouseEnter(flags[0]);
    const card = screen.getByTestId('economic-news-hover-card');
    expect(card.textContent).toContain('USD');
    fireEvent.mouseLeave(flags[0]);
    expect(screen.queryByTestId('economic-news-hover-card')).toBeNull();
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
    expect(toggleBtn.textContent).toContain('ON');

    fireEvent.click(screen.getByTestId('layer-economic-news-settings-btn'));
    expect(screen.getByTestId('economic-news-settings-modal')).toBeDefined();
    expect(screen.getByTestId('econ-upcoming-list')).toBeDefined();

    act(() => {
      fireEvent.click(screen.getByTestId('econ-impact-high_medium'));
      fireEvent.click(screen.getByTestId('econ-scope-all_major'));
      fireEvent.click(screen.getByTestId('econ-toggle-lines'));
      fireEvent.click(screen.getByTestId('econ-toggle-countdown'));
    });

    const s = useAppStore.getState().chartSettings;
    expect(s.economicNewsImpactFilter).toBe('high_medium');
    expect(s.economicNewsCurrencyScope).toBe('all_major');
    expect(s.economicNewsShowVerticalLines).toBe(false);
    expect(s.economicNewsShowCountdown).toBe(false);

    act(() => {
      fireEvent.click(screen.getByTestId('econ-reset-btn'));
    });
    const reset = useAppStore.getState().chartSettings;
    expect(reset.economicNewsImpactFilter).toBe('high');
    expect(reset.economicNewsCurrencyScope).toBe('auto');
    expect(reset.economicNewsShowVerticalLines).toBe(true);
    expect(reset.economicNewsShowCountdown).toBe(true);
  });
});
