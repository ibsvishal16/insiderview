import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { computeIndicatorSeries } from '../chart-engine/indicators';
import {
  computeCompareOverlaySeries,
  computeMansfieldRsSeries,
} from '../chart-engine/compareAndRs';
import { computePositionSizing } from '../utils/positionSizer';
import {
  dispatchAlertNotifications,
  evaluateIndicatorAlertCondition,
  interpolateTrendlinePriceAtTime,
} from '../utils/alertEngine';
import {
  buildSanitizedDiagnosticReport,
  scrubSensitiveDiagnosticData,
} from '../utils/diagnosticsExport';
import { computeStructuralLevels } from '../utils/structuralLevelsEngine';
import { computeSmcAnalysis } from '../utils/smcEngine';
import { CompareSymbolModal } from '../components/chart/CompareSymbolModal';
import { CreateAlertDialog } from '../components/alerts/CreateAlertDialog';
import { DrawingQuickToolbar } from '../components/chart/DrawingQuickToolbar';
import { StatusBar } from '../components/layout/StatusBar';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_COMPARE_OVERLAY_CONFIG,
  DEFAULT_KEY_LEVELS_SETTINGS,
  DEFAULT_MANSFIELD_RS_CONFIG,
  DEFAULT_SMC_SETTINGS,
  DEFAULT_TELEGRAM_ALERT_CONFIG,
  type CanonicalCandle,
  type IndicatorConfig,
  type PriceAlertItem,
} from '../types/market';
import type { ChartDrawingObject } from '../chart-engine';

function makeCandles(
  count: number,
  startMs: number,
  stepMs: number,
  priceFn: (i: number) => number,
  symbol = 'BTCUSDT',
  timeframe = '15m',
): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < count; i += 1) {
    const close = priceFn(i);
    const open = i === 0 ? close : priceFn(i - 1);
    out.push({
      symbol,
      timeframe,
      openTimeMs: startMs + i * stepMs,
      open,
      high: Math.max(open, close) + 1.5,
      low: Math.max(0.1, Math.min(open, close) - 1.2),
      close,
      volume: 120 + (i % 17) * 5,
      buyVolume: 70,
      sellVolume: 50,
      isComplete: true,
      source: 'TEST',
      ingestedAt: '',
    });
  }
  return out;
}

describe('Phase 3 Audit + Compare/Mansfield RS + Upgraded Alerts + Phase C Release Gate', () => {
  beforeEach(() => {
    useAppStore.setState({
      indicators: [],
      alerts: [],
      activeTriggeredAlertToast: null,
      isCreateAlertModalOpen: false,
      createAlertTarget: null,
      isCompareModalOpen: false,
      compareOverlayConfig: { ...DEFAULT_COMPARE_OVERLAY_CONFIG },
      mansfieldRsConfig: { ...DEFAULT_MANSFIELD_RS_CONFIG },
      telegramAlertConfig: { ...DEFAULT_TELEGRAM_ALERT_CONFIG },
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      activeTimeframe: '15m',
      candles: [],
      latestLiveCandle: null,
    });
  });

  describe('1. Phase 3 Deep Audit Hardening (MTF visibility & Asset Lot-Step Sizing)', () => {
    it('computes 1h MTF EMA on a 15m chart even when indicator visibility disables hours', () => {
      const startMs = Date.UTC(2026, 6, 1, 0, 0, 0);
      const candles15m = makeCandles(48, startMs, 15 * 60_000, (i) => 100 + i * 0.4);
      const cfg: IndicatorConfig = {
        id: 'ema-vis-mtf',
        typeId: 'ema',
        name: 'EMA (5)',
        enabled: true,
        mtfTimeframe: '1h',
        color: '#2962FF',
        params: { period: 5 },
        visibility: {
          seconds: false,
          minutes: { enabled: true, min: 1, max: 59 },
          hours: { enabled: false, min: 1, max: 24 },
          days: { enabled: false, min: 1, max: 366 },
          weeks: { enabled: false, min: 1, max: 52 },
          months: { enabled: false, min: 1, max: 12 },
        },
      };
      const series = computeIndicatorSeries(candles15m, cfg, { timeframe: '15m' });
      expect(series).not.toBeNull();
      expect(series!.label).toBe('EMA (5) [1h]');
      expect(series!.lines[0].data.length).toBeGreaterThan(20);
    });

    it('enforces integer and F&O lot-size qtyStep rounding cleanly', () => {
      // NSE Equity: 1% risk of 100,000 = 1,000; stop distance = 13 -> raw 76.92 -> floored integer 76
      const eq = computePositionSizing({
        side: 'BUY',
        entryPrice: 500,
        stopPrice: 487,
        targetPrice: 539,
        accountEquity: 100_000,
        riskFraction: 0.01,
        qtyStep: 1,
      });
      expect(eq.valid).toBe(true);
      expect(eq.recommendedQty).toBe(76);

      // NIFTY F&O lotSize = 75: raw 180 -> 2 lots = 150
      const fno = computePositionSizing({
        side: 'SELL',
        entryPrice: 24_000,
        stopPrice: 24_050,
        targetPrice: 23_850,
        accountEquity: 900_000,
        riskFraction: 0.01, // 9,000 / 50 = 180 -> 150
        qtyStep: 75,
        currentMarketPrice: 23_900, // entry above live on SELL -> LIMIT
      });
      expect(fno.valid).toBe(true);
      expect(fno.recommendedQty).toBe(150);
      expect(fno.orderType).toBe('LIMIT');
    });
  });

  describe('2. Compare Symbol Overlay & Mansfield Relative Strength (RS Line)', () => {
    it('computes exact rebased/percent compare overlay and positive Mansfield RS for outperforming leader', () => {
      const startMs = Date.UTC(2026, 6, 1, 0, 0, 0);
      // Primary stock rises +50% smoothly; Benchmark rises +10% smoothly -> Leader!
      const primary = makeCandles(80, startMs, 86_400_000, (i) => 100 * (1 + 0.006 * i), 'RELIANCE', '1D');
      const bench = makeCandles(80, startMs, 86_400_000, (i) => 20_000 * (1 + 0.001 * i), 'NIFTY', '1D');

      const cmpRebased = computeCompareOverlaySeries(primary, bench, 'rebased');
      expect(cmpRebased).not.toBeNull();
      expect(cmpRebased!.points[0].value).toBeCloseTo(primary[0].close, 4);
      expect(cmpRebased!.latestOutperformancePct).toBeGreaterThan(20);

      const cmpPct = computeCompareOverlaySeries(primary, bench, 'percent');
      expect(cmpPct).not.toBeNull();
      expect(cmpPct!.points[0].value).toBeCloseTo(0, 4);
      expect(cmpPct!.latestBenchmarkReturnPct).toBeGreaterThan(5);

      const rs = computeMansfieldRsSeries(primary, bench, 52, 10);
      expect(rs).not.toBeNull();
      expect(rs!.effectiveMaPeriod).toBe(52);
      expect(rs!.latestRsValue).toBeGreaterThan(0);
      expect(rs!.rsLine.length).toBe(80 - 52 + 1);
      expect(rs!.signalLine.length).toBeGreaterThan(10);
    });

    it('configures Compare Symbol and Mansfield RS interactively via CompareSymbolModal', () => {
      useAppStore.getState().setCompareModalOpen(true);
      render(<CompareSymbolModal />);

      fireEvent.click(screen.getByTestId('compare-quick-NIFTY'));
      fireEvent.click(screen.getByTestId('compare-overlay-toggle'));
      fireEvent.change(screen.getByTestId('compare-mode-select'), { target: { value: 'percent' } });
      fireEvent.click(screen.getByTestId('mansfield-rs-toggle'));
      fireEvent.change(screen.getByTestId('mansfield-rs-ma-period'), { target: { value: '30' } });

      const st = useAppStore.getState();
      expect(st.compareOverlayConfig.enabled).toBe(true);
      expect(st.compareOverlayConfig.benchmarkSymbol).toBe('NIFTY');
      expect(st.compareOverlayConfig.mode).toBe('percent');
      expect(st.mansfieldRsConfig.enabled).toBe(true);
      expect(st.mansfieldRsConfig.benchmarkSymbol).toBe('NIFTY');
      expect(st.mansfieldRsConfig.maPeriod).toBe(30);
    });

    it('renders Compare Symbol and Mansfield RS inside CandlestickChartController even when activeIndicators is empty', async () => {
      const { CandlestickChartController } = await import('../chart-engine/CandlestickChartController');
      const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
      const primary = makeCandles(80, startMs, 86_400_000, (i) => 60_000 + i * 300, 'BTCUSD', '1D');
      const bench = makeCandles(80, startMs, 86_400_000, (i) => 2_500 + i * 20, 'ETHUSDT', '1D');

      const addedSeries: Array<{ options: Record<string, unknown>; paneIndex: number; data: unknown[] }> = [];
      const fakeChart = {
        addSeries: (_type: unknown, options: Record<string, unknown>, paneIndex = 0) => {
          const record = { options, paneIndex, data: [] as unknown[] };
          addedSeries.push(record);
          return {
            setData: (d: unknown[]) => {
              record.data = d;
            },
            update: () => {},
            applyOptions: () => {},
            data: () => record.data,
          };
        },
        removeSeries: () => {},
        panes: () => [{}, {}],
        timeScale: () => ({ getVisibleLogicalRange: () => null }),
      };

      // Instantiate controller skeleton without mounting canvas DOM
      const ctrl = Object.create(CandlestickChartController.prototype) as Record<string, unknown>;
      ctrl.isDisposed = false;
      ctrl.chart = fakeChart;
      ctrl.activeIndicators = [];
      ctrl.activePythonOverlays = [];
      ctrl.activePythonMarkers = [];
      ctrl.indicatorSeriesMap = new Map();
      ctrl.oscillatorPaneOwners = new Map();
      ctrl.configuredOscillatorPanes = new Set();
      ctrl.manualOscillatorPriceRanges = new Map();
      ctrl.activeChartType = 'candlestick';
      ctrl.validCandles = primary;
      ctrl.indicatorDatasetGen = 1;
      ctrl.getActiveTimeframe = () => '1D';
      ctrl.syncCandlestickMarkers = () => {};
      ctrl.applyOscillatorPaneLayout = () => {};

      (ctrl.setCompareAndRsData as (b: CanonicalCandle[], c: unknown, m: unknown) => void)(
        bench,
        { ...DEFAULT_COMPARE_OVERLAY_CONFIG, enabled: true, benchmarkSymbol: 'ETHUSDT', mode: 'rebased' },
        { ...DEFAULT_MANSFIELD_RS_CONFIG, enabled: true, benchmarkSymbol: 'ETHUSDT', maPeriod: 20, signalPeriod: 5 },
      );

      const seriesMap = ctrl.indicatorSeriesMap as Map<string, unknown>;
      expect(seriesMap.has('__compare__:main')).toBe(true);
      expect(seriesMap.has('__mansfield_rs__:main')).toBe(true);
      expect(seriesMap.has('__mansfield_rs__:hist')).toBe(true);
      expect(addedSeries.some((s) => s.paneIndex === 0 && s.data.length === 80)).toBe(true);
      expect(addedSeries.some((s) => s.paneIndex === 1 && s.data.length > 50)).toBe(true);
    });
  });

  describe('3. Trendline, Indicator & Telegram Alerts', () => {
    it('interpolates sloped trendline price dynamically and triggers alert on breakout', () => {
      const anchor = { timeSec1: 1000, price1: 100, timeSec2: 2000, price2: 110 };
      expect(interpolateTrendlinePriceAtTime(anchor, 2500)).toBeCloseTo(115, 5);

      useAppStore.getState().addPriceAlert({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        displayName: 'BTCUSDT Trendline',
        targetPrice: 110,
        condition: 'crossing_up',
        triggerMode: 'once',
        sourceKind: 'drawing_trendline',
        trendlineAnchor: anchor,
        status: 'ACTIVE',
        playSound: false,
        showToast: true,
      });

      // Seed below projected trendline at t=2500 (trendline = 115)
      useAppStore.getState().evaluatePriceAlerts('BINANCE:SPOT:BTCUSDT', 112, 2500);
      expect(useAppStore.getState().alerts[0].status).toBe('ACTIVE');

      // Break above 115 at t=2500 -> TRIGGERED!
      useAppStore.getState().evaluatePriceAlerts('BINANCE:SPOT:BTCUSDT', 116, 2500);
      expect(useAppStore.getState().alerts[0].status).toBe('TRIGGERED');
      expect(useAppStore.getState().alerts[0].targetPrice).toBeCloseTo(115, 4);
    });

    it('launches sloped trendline alert directly from DrawingQuickToolbar', () => {
      const trendlineDrawing: ChartDrawingObject = {
        id: 'tl-1',
        tool: 'trendline',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        points: [
          { timeSec: 1000, price: 50_000 },
          { timeSec: 2000, price: 51_000 },
        ],
        color: '#2962FF',
        createdAtMs: Date.now(),
      };
      render(
        <DrawingQuickToolbar
          drawing={trendlineDrawing}
          globalLocked={false}
          onUpdate={() => {}}
          onOpenSettings={() => {}}
          onDelete={() => {}}
          onClose={() => {}}
        />,
      );
      fireEvent.click(screen.getByTestId('drawing-quick-alert'));
      const target = useAppStore.getState().createAlertTarget;
      expect(target?.sourceKind).toBe('drawing_trendline');
      expect(target?.trendlineAnchor?.price1).toBe(50_000);
      expect(target?.trendlineAnchor?.price2).toBe(51_000);
    });

    it('evaluates RSI indicator alerts and dispatches Telegram webhook safely', async () => {
      const startMs = Date.UTC(2026, 6, 1, 0, 0, 0);
      // Strong upward rally pushes RSI(14) well above 70
      const rallyCandles = makeCandles(40, startMs, 15 * 60_000, (i) => 100 + i * 2.5);
      const alert: PriceAlertItem = {
        id: 'ind-rsi-1',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        displayName: 'BTCUSDT RSI(14) > 70',
        targetPrice: 70,
        condition: 'greater_than',
        triggerMode: 'once',
        sourceKind: 'indicator_rsi',
        indicatorPeriod: 14,
        indicatorThreshold: 70,
        sendTelegram: true,
        status: 'ACTIVE',
        playSound: false,
        showToast: true,
        createdAtMs: Date.now(),
      };
      const evalRes = evaluateIndicatorAlertCondition(alert, rallyCandles);
      expect(evalRes.triggered).toBe(true);
      expect(evalRes.currentValue).toBeGreaterThan(70);

      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', fetchMock);
      try {
        const delivery = await dispatchAlertNotifications(
          alert,
          rallyCandles[rallyCandles.length - 1].close,
          { enabled: true, botToken: 'test-token', chatId: '987654321' },
          evalRes.detail,
        );
        expect(delivery.telegramOk).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('creates indicator alert and saves Telegram config inside CreateAlertDialog', () => {
      useAppStore.getState().openCreateAlertModal({
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        price: 50_000,
      });
      render(<CreateAlertDialog />);
      fireEvent.change(screen.getByTestId('alert-source-select'), {
        target: { value: 'indicator_rsi' },
      });
      fireEvent.change(screen.getByTestId('alert-indicator-threshold-input'), {
        target: { value: '75' },
      });
      fireEvent.click(screen.getByTestId('alert-tab-notifications'));
      fireEvent.click(screen.getByTestId('alert-telegram-toggle'));
      fireEvent.change(screen.getByTestId('alert-telegram-token-input'), {
        target: { value: 'bot-secret-123' },
      });
      fireEvent.change(screen.getByTestId('alert-telegram-chatid-input'), {
        target: { value: '11223344' },
      });
      fireEvent.click(screen.getByTestId('alert-modal-submit'));

      const st = useAppStore.getState();
      expect(st.telegramAlertConfig.enabled).toBe(true);
      expect(st.telegramAlertConfig.chatId).toBe('11223344');
      expect(st.alerts).toHaveLength(1);
      expect(st.alerts[0].sourceKind).toBe('indicator_rsi');
      expect(st.alerts[0].indicatorThreshold).toBe(75);
      expect(st.alerts[0].sendTelegram).toBe(true);
    });
  });

  describe('4. Phase C — Sanitized Diagnostics Export & Performance Regression Guard', () => {
    it('strictly scrubs sensitive tokens/keys from exported diagnostic JSON', () => {
      const scrubbed = scrubSensitiveDiagnosticData({
        nested: {
          botToken: '123456:ABC',
          apiKey: 'secret-key',
          chatId: '99999',
          safeMetric: 60,
        },
      });
      expect(scrubbed.nested.botToken).toBe('[REDACTED]');
      expect(scrubbed.nested.apiKey).toBe('[REDACTED]');
      expect(scrubbed.nested.chatId).toBe('[REDACTED]');
      expect(scrubbed.nested.safeMetric).toBe(60);

      const report = buildSanitizedDiagnosticReport({
        connectionState: 'CONNECTED',
        streamState: 'CONNECTED',
        streamChannel: 'binance:btcusdt',
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        activeTimeframe: '15m',
        activeChartType: 'candlestick',
        candleCount: 1500,
        indicatorCount: 3,
        activeAlertCount: 2,
        compareEnabled: true,
        mansfieldRsEnabled: true,
        liveFps: 60,
        liveFrameMs: 16.6,
        gpuTelemetry: { backend: 'WEBGL2', apiSecret: 'MUST_BE_SCRUBBED' },
        workerTelemetry: { workerActive: true },
        wsTransportStatus: null,
        healthTelemetry: null,
      });
      expect(report.schemaVersion).toBe('1.0');
      expect((report.performance.gpu as Record<string, unknown>).apiSecret).toBe('[REDACTED]');
      expect(report.performance.liveFps).toBe(60);
    });

    it('renders Live FPS row and 1-Click Export Diagnostics button inside StatusBar System popover', () => {
      render(<StatusBar />);
      fireEvent.click(screen.getByTestId('statusbar-diagnostics-btn'));
      expect(screen.getByTestId('diag-live-fps')).toBeInTheDocument();
      const exportBtn = screen.getByTestId('diag-export-report-btn');
      expect(exportBtn).toBeInTheDocument();
      fireEvent.click(exportBtn);
      expect(screen.getByText(/Exported insiderview-diagnostics-/i)).toBeInTheDocument();
    });

    it('enforces hard institutional performance latency budgets on 2,000-candle datasets', () => {
      const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
      const candles = makeCandles(
        2000,
        startMs,
        15 * 60_000,
        (i) => 50_000 + Math.sin(i / 18) * 1200 + i * 0.8,
      );
      const bench = makeCandles(
        2000,
        startMs,
        15 * 60_000,
        (i) => 3_000 + Math.cos(i / 20) * 80 + i * 0.04,
        'ETHUSDT',
      );

      // 1. MTF 15m -> 1h EMA(20) over 2,000 bars
      const t0 = performance.now();
      const mtfEma = computeIndicatorSeries(
        candles,
        {
          id: 'perf-mtf',
          typeId: 'ema',
          name: 'EMA (20)',
          enabled: true,
          mtfTimeframe: '1h',
          color: '#2962FF',
          params: { period: 20 },
        },
        { timeframe: '15m' },
      );
      const mtfMs = performance.now() - t0;
      expect(mtfEma).not.toBeNull();
      expect(mtfMs).toBeLessThan(120);

      // 2. Compare Symbol + Mansfield RS(52) over 2,000 bars
      const t1 = performance.now();
      const cmp = computeCompareOverlaySeries(candles, bench, 'rebased');
      const rs = computeMansfieldRsSeries(candles, bench, 52, 10);
      const compareRsMs = performance.now() - t1;
      expect(cmp).not.toBeNull();
      expect(rs).not.toBeNull();
      expect(compareRsMs).toBeLessThan(100);

      // 3. Key Structural Levels + Smart Money Concepts over 2,000 bars
      const t2 = performance.now();
      const levels = computeStructuralLevels({
        candles,
        settings: { ...DEFAULT_KEY_LEVELS_SETTINGS, enabled: true },
      });
      const smc = computeSmcAnalysis({
        candles,
        settings: { ...DEFAULT_SMC_SETTINGS, enabled: true },
      });
      const structSmcMs = performance.now() - t2;
      expect(levels.levels.length).toBeGreaterThan(0);
      expect(smc.structures.length + smc.fvgs.length).toBeGreaterThan(0);
      expect(structSmcMs).toBeLessThan(200);
    });
  });
});
