import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type { WorkerEnv } from '../../cloudflare/worker/src/types';
import {
  DEFAULT_CHART_SETTINGS,
  buildCftcSocrataQueryPaths,
  classifyCotFlowRegime,
  computeCotMarketSummary,
  computeCotPairBiasMatrix,
  computeCotSeries,
  formatCotContracts,
  mergeCftcRawDatasets,
  resolveCotMarketForSymbol,
  resolveCotPairBiasForSymbol,
  sanitizeChartSettings,
  snapCotTimeToCandleSec,
  type CandlestickChartController,
  type CotReportFeedResponse,
  type CotWeeklyPoint,
} from '../chart-engine';
import type { CanonicalCandle } from '../types/market';
import { CotSubPaneOverlay } from '../components/chart/CotSubPaneOverlay';
import { CotReportPanel } from '../components/layout/CotReportPanel';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';

const SAMPLE_LEGACY_ROWS = [
  {
    cftc_contract_market_code: '088691',
    report_date_as_yyyy_mm_dd: '2026-12-09T00:00:00.000',
    open_interest_all: '350000',
    noncomm_positions_long_all: '200000',
    noncomm_positions_short_all: '55000',
    comm_positions_long_all: '52000',
    comm_positions_short_all: '225000',
    nonrept_positions_long_all: '30000',
    nonrept_positions_short_all: '15000',
  },
  {
    cftc_contract_market_code: '088691',
    report_date_as_yyyy_mm_dd: '2026-12-16T00:00:00.000',
    open_interest_all: '365321',
    noncomm_positions_long_all: '217323',
    noncomm_positions_short_all: '48766',
    comm_positions_long_all: '50879',
    comm_positions_short_all: '241254',
    nonrept_positions_long_all: '32000',
    nonrept_positions_short_all: '14000',
  },
  {
    cftc_contract_market_code: '099741',
    report_date_as_yyyy_mm_dd: '2026-12-09T00:00:00.000',
    open_interest_all: '720000',
    noncomm_positions_long_all: '240000',
    noncomm_positions_short_all: '190000',
    comm_positions_long_all: '350000',
    comm_positions_short_all: '410000',
    nonrept_positions_long_all: '50000',
    nonrept_positions_short_all: '40000',
  },
  {
    cftc_contract_market_code: '099741',
    report_date_as_yyyy_mm_dd: '2026-12-16T00:00:00.000',
    open_interest_all: '740000',
    noncomm_positions_long_all: '255000',
    noncomm_positions_short_all: '180000',
    comm_positions_long_all: '345000',
    comm_positions_short_all: '420000',
    nonrept_positions_long_all: '52000',
    nonrept_positions_short_all: '38000',
  },
  {
    cftc_contract_market_code: '097741',
    report_date_as_yyyy_mm_dd: '2026-12-09T00:00:00.000',
    open_interest_all: '310000',
    noncomm_positions_long_all: '85000',
    noncomm_positions_short_all: '140000',
    comm_positions_long_all: '190000',
    comm_positions_short_all: '120000',
    nonrept_positions_long_all: '25000',
    nonrept_positions_short_all: '30000',
  },
  {
    cftc_contract_market_code: '097741',
    report_date_as_yyyy_mm_dd: '2026-12-16T00:00:00.000',
    open_interest_all: '330000',
    noncomm_positions_long_all: '72000',
    noncomm_positions_short_all: '175000',
    comm_positions_long_all: '215000',
    comm_positions_short_all: '105000',
    nonrept_positions_long_all: '24000',
    nonrept_positions_short_all: '31000',
  },
];

const SAMPLE_DISAGG_ROWS = [
  {
    cftc_contract_market_code: '088691',
    report_date_as_yyyy_mm_dd: '2026-12-09T00:00:00.000',
    open_interest_all: '350000',
    m_money_positions_long_all: '120000',
    m_money_positions_short_all: '30000',
    prod_merc_positions_long: '14000',
    prod_merc_positions_short: '15000',
    swap_positions_long_all: '20000',
    swap__positions_short_all: '200000',
  },
  {
    cftc_contract_market_code: '088691',
    report_date_as_yyyy_mm_dd: '2026-12-16T00:00:00.000',
    open_interest_all: '365321',
    m_money_positions_long_all: '131231',
    m_money_positions_short_all: '24321',
    prod_merc_positions_long: '13314',
    prod_merc_positions_short: '13466',
    swap_positions_long_all: '21714',
    swap__positions_short_all: '211937',
  },
];

const SAMPLE_TFF_ROWS = [
  {
    cftc_contract_market_code: '099741',
    report_date_as_yyyy_mm_dd: '2026-12-09T00:00:00.000',
    open_interest_all: '720000',
    lev_money_positions_long: '115895',
    lev_money_positions_short: '192333',
    asset_mgr_positions_long: '487143',
    asset_mgr_positions_short: '241096',
    dealer_positions_long_all: '38100',
    dealer_positions_short_all: '234339',
  },
  {
    cftc_contract_market_code: '099741',
    report_date_as_yyyy_mm_dd: '2026-12-16T00:00:00.000',
    open_interest_all: '740000',
    lev_money_positions_long: '109554',
    lev_money_positions_short: '188778',
    asset_mgr_positions_long: '484796',
    asset_mgr_positions_short: '242977',
    dealer_positions_long_all: '54656',
    dealer_positions_short_all: '245112',
  },
];

describe('CFTC Commitments of Traders (COT) Report & Chart Sub-Pane', () => {
  beforeEach(() => {
    useAppStore.setState({
      selectedSymbol: 'XAUUSD',
      selectedInstrumentId: 'EXNESS:XAUUSD',
      activeWorkspace: 'chart',
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    });
  });

  it('sanitizes COT ChartSettings cleanly and resolves active chart symbols to official CFTC contracts', () => {
    expect(DEFAULT_CHART_SETTINGS.showCotSubPane).toBe(false);
    expect(DEFAULT_CHART_SETTINGS.cotReportMode).toBe('legacy');
    expect(DEFAULT_CHART_SETTINGS.cotDisplayMetric).toBe('net');
    expect(DEFAULT_CHART_SETTINGS.cotLookbackWeeks).toBe(52);

    const sanitized = sanitizeChartSettings({
      showCotSubPane: true,
      cotReportMode: 'institutional',
      cotDisplayMetric: 'cot_index',
      cotLookbackWeeks: 156,
      cotSubPaneHeight: 999, // clamped to 280
    });
    expect(sanitized.showCotSubPane).toBe(true);
    expect(sanitized.cotReportMode).toBe('institutional');
    expect(sanitized.cotDisplayMetric).toBe('cot_index');
    expect(sanitized.cotLookbackWeeks).toBe(156);
    expect(sanitized.cotSubPaneHeight).toBe(280);

    expect(resolveCotMarketForSymbol('XAUUSD')?.marketId).toBe('GOLD');
    expect(resolveCotMarketForSymbol('USOIL')?.marketId).toBe('WTI');
    expect(resolveCotMarketForSymbol('EURUSD')?.marketId).toBe('EUR');
    expect(resolveCotMarketForSymbol('BTCUSDT')?.marketId).toBe('BTC');
    expect(resolveCotMarketForSymbol('USTEC')?.marketId).toBe('NASDAQ');
    const usdJpy = resolveCotMarketForSymbol('USDJPY');
    expect(usdJpy?.marketId).toBe('JPY');
    expect(usdJpy?.inverted).toBe(true);
    expect(formatCotContracts(168557, true)).toBe('+168.6K');
  });

  it('merges Legacy, Disaggregated (swap__positions_short_all), and TFF rows and computes COT Index, Flow Regime, USDJPY Auto-Inversion & EURJPY Cross Bias accurately', () => {
    const merged = mergeCftcRawDatasets(SAMPLE_LEGACY_ROWS, SAMPLE_DISAGG_ROWS, SAMPLE_TFF_ROWS);
    expect(merged.source).toBe('CFTC_LIVE');
    expect(merged.latestReportDate).toBe('2026-12-16');
    expect(merged.markets.length).toBe(3);

    const gold = merged.markets.find((m) => m.market.id === 'GOLD')!;
    const goldLegacy = computeCotMarketSummary(gold, 'legacy', 52)!;
    expect(goldLegacy.primaryNet).toBe(217323 - 48766); // +168,557
    expect(goldLegacy.primaryWowDelta).toBe((217323 - 48766) - (200000 - 55000));
    expect(goldLegacy.cotIndex).toBe(100); // New high across the 2 weeks
    expect(goldLegacy.bias).toBe('EXTREME_BULLISH');
    expect(goldLegacy.flowRegime).toBe('FRESH_ACCUMULATION');

    expect(classifyCotFlowRegime(5000, 0, -5000)).toBe('SHORT_COVERING');
    expect(classifyCotFlowRegime(-5000, -5000, 0)).toBe('LONG_LIQUIDATION');

    const goldDisagg = computeCotMarketSummary(gold, 'institutional', 52)!;
    expect(goldDisagg.primaryNet).toBe(131231 - 24321); // Managed Money Net
    expect(goldDisagg.tertiaryNet).toBe(21714 - 211937); // Swap Dealers Net (double underscore field!)

    const eur = merged.markets.find((m) => m.market.id === 'EUR')!;
    const eurTff = computeCotMarketSummary(eur, 'institutional', 52)!;
    expect(eurTff.primaryNet).toBe(109554 - 188778); // Leveraged Funds Net (-79,224)
    expect(eurTff.secondaryNet).toBe(484796 - 242977); // Asset Managers Net (+241,819)
    expect(eurTff.alignment).toBe('DIVERGENT'); // Lev Funds Short vs Asset Mgrs Long

    // Pair-Level Institutional Bias Matrix: USDJPY auto-inverts JPY Shorts into BULLISH USDJPY; EURJPY captures EUR vs JPY spread!
    const allLegacySummaries = merged.markets
      .map((m) => computeCotMarketSummary(m, 'legacy', 52)!)
      .filter(Boolean);
    const matrix = computeCotPairBiasMatrix(allLegacySummaries);
    const usdJpy = matrix.find((p) => p.pair === 'USDJPY')!;
    const eurJpy = matrix.find((p) => p.pair === 'EURJPY')!;
    const xauUsd = matrix.find((p) => p.pair === 'XAUUSD')!;

    expect(usdJpy.inverted).toBe(true);
    expect(usdJpy.direction).toBe('BULLISH');
    expect(usdJpy.score).toBeGreaterThan(50);
    expect(usdJpy.flowRegime).toBe('FRESH_ACCUMULATION');

    expect(eurJpy.direction).toBe('BULLISH');
    expect(eurJpy.score).toBeGreaterThan(50);
    expect(eurJpy.legSummary).toContain('EUR');
    expect(eurJpy.legSummary).toContain('JPY');

    expect(xauUsd.direction).toBe('BULLISH');
    expect(xauUsd.playbook).toBe('BUY_PULLBACK_CROWDED'); // COT Index 100% -> warns wait pullback!

    // Dynamic symbol lookup works directly for USDJPY too
    const resolvedUsdJpy = resolveCotPairBiasForSymbol('EXNESS:USDJPY', allLegacySummaries);
    expect(resolvedUsdJpy?.pair).toBe('USDJPY');
    expect(resolvedUsdJpy?.direction).toBe('BULLISH');
  });

  it('serves official CFTC COT data via Cloudflare Worker /api/scanner/cot-report with single-flight isolate caching', async () => {
    const fakeEnv = { DB: {} } as unknown as WorkerEnv;
    const mockFetch = vi.fn().mockImplementation((input: string | URL | Request) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.includes('6dca-aqww')) {
        return Promise.resolve(new Response(JSON.stringify(SAMPLE_LEGACY_ROWS), { status: 200 }));
      }
      if (urlStr.includes('72hh-3qpy')) {
        return Promise.resolve(new Response(JSON.stringify(SAMPLE_DISAGG_ROWS), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify(SAMPLE_TFF_ROWS), { status: 200 }));
    });

    const req = new Request('https://worker.test/api/scanner/cot-report', { method: 'GET' });
    const res = await handleWorkerRequest(req, fakeEnv, mockFetch);
    expect(res.status).toBe(200);
    const body = (await res.json()) as CotReportFeedResponse & { ok: boolean };
    expect(body.ok).toBe(true);
    expect(body.source).toBe('CFTC_LIVE');
    expect(body.latestReportDate).toBe('2026-12-16');
    expect(body.markets.length).toBe(3);

    // 2nd call hits isolate cache (zero extra upstream calls); ?refresh=true bypasses cache
    const callsAfterFirst = mockFetch.mock.calls.length;
    await handleWorkerRequest(req, fakeEnv, mockFetch);
    expect(mockFetch.mock.calls.length).toBe(callsAfterFirst);

    const refreshReq = new Request('https://worker.test/api/scanner/cot-report?refresh=true', { method: 'GET' });
    await handleWorkerRequest(refreshReq, fakeEnv, mockFetch);
    expect(mockFetch.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it('opens dedicated COT top tab from RightMarketDock and renders full-tab CotReportPanel with Legacy/TFF toggle, filters, and chart pane toggle', async () => {
    const sampleFeed = mergeCftcRawDatasets(SAMPLE_LEGACY_ROWS, SAMPLE_DISAGG_ROWS, SAMPLE_TFF_ROWS);
    const spy = vi.spyOn(backendClient, 'fetchCotReport').mockResolvedValue(sampleFeed);

    try {
      render(<RightMarketDock />);
      fireEvent.click(screen.getByTestId('right-dock-tab-cot'));
      expect(useAppStore.getState().activeWorkspace).toBe('cot');
      expect(useAppStore.getState().chartTabs.some((t) => t.tabType === 'cot')).toBe(true);

      render(<CotReportPanel />);
      await waitFor(() => {
        expect(screen.getByTestId('cot-source-badge').textContent).toContain('2026-12-16');
      });

      // Default view renders Top Institutional Setups + Pair-Level Institutional Bias Matrix
      expect(screen.getByTestId('cot-top-setups-strip')).toBeDefined();
      expect(screen.getByTestId('cot-bias-matrix-table')).toBeDefined();
      expect(screen.getByTestId('cot-pair-row-XAUUSD')).toBeDefined();
      expect(screen.getByTestId('cot-pair-row-USDJPY')).toBeDefined();
      expect(screen.getByTestId('cot-pair-row-EURJPY')).toBeDefined();
      expect(screen.getByTestId('cot-history-svg')).toBeDefined();

      // Switch to Raw CFTC Contracts view and verify category filter
      fireEvent.click(screen.getByTestId('cot-view-contracts'));
      expect(screen.getByTestId('cot-row-GOLD')).toBeDefined();
      expect(screen.getByTestId('cot-row-EUR')).toBeDefined();

      // Switch to TFF / Disagg mode and COT Index metric
      fireEvent.click(screen.getByTestId('cot-mode-institutional'));
      expect(useAppStore.getState().chartSettings.cotReportMode).toBe('institutional');
      fireEvent.click(screen.getByTestId('cot-metric-index'));
      expect(useAppStore.getState().chartSettings.cotDisplayMetric).toBe('cot_index');

      // Filter to Forex only -> hides GOLD, keeps EUR
      fireEvent.click(screen.getByTestId('cot-cat-forex'));
      expect(screen.queryByTestId('cot-row-GOLD')).toBeNull();
      expect(screen.getByTestId('cot-row-EUR')).toBeDefined();

      // Toggle Chart Sub-Pane ON from the dashboard
      fireEvent.click(screen.getByTestId('cot-chart-pane-toggle'));
      expect(useAppStore.getState().chartSettings.showCotSubPane).toBe(true);
    } finally {
      spy.mockRestore();
      useAppStore.getState().setActiveWorkspace('chart');
    }
  });

  it('renders synchronized CotSubPaneOverlay below chart and switches Legacy/TFF & Net/Index inline', async () => {
    const sampleFeed = mergeCftcRawDatasets(SAMPLE_LEGACY_ROWS, SAMPLE_DISAGG_ROWS, SAMPLE_TFF_ROWS);
    const spy = vi.spyOn(backendClient, 'fetchCotReport').mockResolvedValue(sampleFeed);
    const updateMock = vi.fn();
    const fakeCtrl = {
      timeToCoordinate: (sec: number) => {
        const d1 = Date.UTC(2026, 11, 9) / 1000;
        const d2 = Date.UTC(2026, 11, 16) / 1000;
        if (sec === d1) return 240;
        if (sec === d2) return 760;
        return null;
      },
    } as unknown as CandlestickChartController;

    try {
      render(
        <CotSubPaneOverlay
          chartSettings={{ ...DEFAULT_CHART_SETTINGS, showCotSubPane: true }}
          updateChartSettings={updateMock}
          effectiveInstrumentId="EXNESS:XAUUSD"
          selectedSymbol="XAUUSD"
          appTheme="dark"
          plotBounds={{ left: 0, top: 0, width: 920, height: 500 }}
          controllerRef={{ current: fakeCtrl }}
          svgTick={1}
        />,
      );

      await waitFor(() => {
        expect(screen.getByTestId('cot-subpane-svg')).toBeDefined();
      });

      // Live Auto Pair-Bias Pill shows active symbol's Institutional Bias & Playbook!
      const pill = screen.getByTestId('cot-subpane-bias-pill');
      expect(pill.textContent).toContain('XAUUSD BULLISH');
      expect(pill.textContent).toContain('Wait Pullback');

      act(() => {
        fireEvent.click(screen.getByTestId('cot-subpane-mode-btn'));
        fireEvent.click(screen.getByTestId('cot-subpane-metric-btn'));
      });
      expect(updateMock).toHaveBeenCalledWith({ cotReportMode: 'institutional' });
      expect(updateMock).toHaveBeenCalledWith({ cotDisplayMetric: 'cot_index' });

      act(() => {
        fireEvent.click(screen.getByTestId('cot-subpane-close-btn'));
      });
      expect(updateMock).toHaveBeenCalledWith({ showCotSubPane: false });
    } finally {
      spy.mockRestore();
    }
  });

  it('matches O(N) monotonic deque COT Index exactly against brute-force, uses DESC Socrata queries, snaps Weekly/Dukascopy 22:00Z candles, prevents Replay look-ahead, and aligns USDJPY curves', async () => {
    // 1. Verify Socrata query ordering is DESC (newest weeks never truncated by $limit)
    const paths = buildCftcSocrataQueryPaths();
    expect(paths.legacyPath).toContain('report_date_as_yyyy_mm_dd%20DESC');
    expect(paths.disaggPath).toContain('report_date_as_yyyy_mm_dd%20DESC');
    expect(paths.tffPath).toContain('report_date_as_yyyy_mm_dd%20DESC');

    // 2. Verify O(N) monotonic deque COT Index matches O(N*W) brute-force across 180 weeks
    const synthWeeks: CotWeeklyPoint[] = Array.from({ length: 180 }, (_, i) => {
      const ncNet = Math.round(Math.sin(i * 0.23) * 100000 + Math.cos(i * 0.07) * 40000);
      const cNet = -ncNet;
      return {
        date: new Date(Date.UTC(2023, 0, 3) + i * 7 * 86_400_000).toISOString().slice(0, 10),
        timeMs: Date.UTC(2023, 0, 3) + i * 7 * 86_400_000,
        openInterest: 300000,
        nonCommLong: Math.max(0, ncNet) + 50000,
        nonCommShort: Math.max(0, -ncNet) + 50000,
        nonCommNet: ncNet,
        commLong: Math.max(0, cNet) + 50000,
        commShort: Math.max(0, -cNet) + 50000,
        commNet: cNet,
        nonReptLong: 10000,
        nonReptShort: 10000,
        nonReptNet: 0,
      };
    });
    for (const win of [26, 52, 156] as const) {
      const fast = computeCotSeries(synthWeeks, 'legacy', win);
      for (let i = 0; i < synthWeeks.length; i++) {
        const slice = synthWeeks.slice(Math.max(0, i - win + 1), i + 1);
        const minP = Math.min(...slice.map((w) => w.nonCommNet));
        const maxP = Math.max(...slice.map((w) => w.nonCommNet));
        const expected = maxP > minP ? Math.round((((synthWeeks[i].nonCommNet - minP) / (maxP - minP)) * 100) * 10) / 10 : 50;
        expect(fast[i].primaryIndex).toBe(expected);
      }
    }

    // 3. Verify snapCotTimeToCandleSec snaps Tuesday CFTC dates onto Monday Weekly bars & Dukascopy 22:00Z Daily bars
    const tueDec16 = Date.UTC(2026, 11, 16, 0, 0, 0);
    const dukaDaily = [
      { openTimeMs: Date.UTC(2026, 11, 14, 22, 0, 0) },
      { openTimeMs: Date.UTC(2026, 11, 15, 22, 0, 0) },
      { openTimeMs: Date.UTC(2026, 11, 16, 22, 0, 0) },
    ];
    expect(snapCotTimeToCandleSec(tueDec16, dukaDaily)).toBe(Date.UTC(2026, 11, 15, 22, 0, 0) / 1000);

    const weeklyMon = [
      { openTimeMs: Date.UTC(2026, 11, 8, 0, 0, 0) },
      { openTimeMs: Date.UTC(2026, 11, 15, 0, 0, 0) },
      { openTimeMs: Date.UTC(2026, 11, 22, 0, 0, 0) },
    ];
    expect(snapCotTimeToCandleSec(tueDec16, weeklyMon)).toBe(Date.UTC(2026, 11, 15, 0, 0, 0) / 1000);
    expect(snapCotTimeToCandleSec(Date.UTC(2025, 0, 7), weeklyMon)).toBeNull();

    // 4. Verify Replay Mode excludes future COT weeks & USDJPY renders Pair-Aligned inverted curve!
    const replayLegacyRows = [
      {
        cftc_contract_market_code: '097741',
        report_date_as_yyyy_mm_dd: '2026-12-02T00:00:00.000',
        open_interest_all: '295000',
        noncomm_positions_long_all: '98000',
        noncomm_positions_short_all: '128000',
        comm_positions_long_all: '175000',
        comm_positions_short_all: '130000',
        nonrept_positions_long_all: '24000',
        nonrept_positions_short_all: '28000',
      },
      ...SAMPLE_LEGACY_ROWS,
    ];
    const sampleFeed = mergeCftcRawDatasets(replayLegacyRows, SAMPLE_DISAGG_ROWS, SAMPLE_TFF_ROWS);
    const spy = vi.spyOn(backendClient, 'fetchCotReport').mockResolvedValue(sampleFeed);
    const makeBar = (ms: number): CanonicalCandle => ({
      symbol: 'USDJPY',
      timeframe: '1D',
      openTimeMs: ms,
      open: 154,
      high: 155,
      low: 153,
      close: 154.5,
      volume: 100,
      isComplete: true,
      source: 'TEST',
      ingestedAt: new Date(ms).toISOString(),
    });
    const fakeCtrl = {
      timeToCoordinate: (sec: number) => (sec > 0 ? 400 : null),
    } as unknown as CandlestickChartController;

    try {
      // Bar Replay ending Dec 10, 2026 -> MUST NOT leak Dec 16, 2026 report!
      const replayBars = [
        makeBar(Date.UTC(2026, 11, 8, 22, 0, 0)),
        makeBar(Date.UTC(2026, 11, 10, 22, 0, 0)),
      ];
      const { unmount } = render(
        <CotSubPaneOverlay
          candles={replayBars}
          isReplayActive={true}
          chartSettings={{ ...DEFAULT_CHART_SETTINGS, showCotSubPane: true }}
          updateChartSettings={vi.fn()}
          effectiveInstrumentId="EXNESS:USDJPY"
          selectedSymbol="USDJPY"
          appTheme="dark"
          plotBounds={{ left: 0, top: 0, width: 920, height: 500 }}
          controllerRef={{ current: fakeCtrl }}
          svgTick={1}
        />,
      );

      await waitFor(() => {
        expect(screen.getByTestId('cot-subpane-overlay').textContent).toContain('2026-12-09');
      });
      expect(screen.getByTestId('cot-subpane-overlay').textContent).not.toContain('2026-12-16');
      expect(screen.getByTestId('cot-subpane-inverted-badge')).toBeDefined();
      expect(screen.getByTestId('cot-subpane-bias-pill').textContent).toContain('USDJPY BULLISH');
      // Inverted JPY net for Dec 9 (-(85K - 140K) = +55.0K) matches USDJPY bullish direction!
      expect(screen.getByTestId('cot-subpane-overlay').textContent).toContain('+55.0K');
      unmount();
    } finally {
      spy.mockRestore();
    }
  });
});
