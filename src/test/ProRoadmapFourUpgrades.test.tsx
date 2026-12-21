import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OptionChainPayoffBuilderView } from '../components/options/OptionChainPayoffBuilderView';
import { PythonStudioModal } from '../components/scripts/PythonStudioModal';
import { runLocalPythonStrategy } from '../chart-engine/local-python-strategy-engine';
import {
  MobileOrderflowOverlay,
  buildMobileFootprintBar,
} from '../mobile/MobileOrderflowOverlay';
import { getCanvasRenderedBubbles } from '../components/chart/bubble-layout';
import { useAppStore } from '../store/useAppStore';
import {
  fetchCloudFootprintArchive,
  fetchCloudWhaleArchive,
  pushCloudFootprintArchive,
  pushCloudWhaleArchive,
} from '../services/cloudTickArchiveClient';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import { signJwt } from '../../cloudflare/worker/src/auth';
import {
  pruneExpiredTickArchive,
  TICK_ARCHIVE_RETENTION_MS,
} from '../../cloudflare/worker/src/tickArchive';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  WorkerEnv,
} from '../../cloudflare/worker/src/types';
import type {
  CanonicalCandle,
  FootprintCandle,
  OptionChainSnapshot,
  OptionStrikeRow,
} from '../types/market';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';

function makeOptionChain(opts: {
  provider: 'NSE' | 'COINDCX';
  underlying: string;
  spot: number;
  step: number;
  lotSize: number;
  quoteCurrency: 'INR' | 'USD';
}): OptionChainSnapshot {
  const strikes: OptionStrikeRow[] = [];
  for (let i = -3; i <= 3; i += 1) {
    const strike = opts.spot + i * opts.step;
    const callIntrinsic = Math.max(0, opts.spot - strike);
    const putIntrinsic = Math.max(0, strike - opts.spot);
    const timeVal = Math.max(opts.step * 0.12, opts.step * 0.45 * Math.exp(-Math.abs(i) * 0.35));
    const callPrice = Number((callIntrinsic + timeVal).toFixed(2));
    const putPrice = Number((putIntrinsic + timeVal).toFixed(2));
    strikes.push({
      strike,
      isAtm: i === 0,
      distanceFromSpotPct: ((strike - opts.spot) / opts.spot) * 100,
      call: {
        symbol: `${opts.underlying}-${strike}-CE`,
        strike,
        side: 'CALL',
        expiry: '2026-12-31',
        expiryDateFormatted: '31 Dec 2026',
        dte: 7,
        ltp: callPrice,
        bid: callPrice * 0.99,
        ask: callPrice * 1.01,
        iv: 18 + Math.abs(i) * 1.2,
        oi: 12000 + (3 - Math.abs(i)) * 4000,
        oiChange: 450,
        volume: 3200,
        delta: Math.max(0.05, Math.min(0.95, 0.5 - i * 0.14)),
        gamma: 0.0004,
        theta: -12.5,
        vega: 14.2,
        isItm: i < 0,
      },
      put: {
        symbol: `${opts.underlying}-${strike}-PE`,
        strike,
        side: 'PUT',
        expiry: '2026-12-31',
        expiryDateFormatted: '31 Dec 2026',
        dte: 7,
        ltp: putPrice,
        bid: putPrice * 0.99,
        ask: putPrice * 1.01,
        iv: 19 + Math.abs(i) * 1.3,
        oi: 13000 + (3 - Math.abs(i)) * 4500,
        oiChange: 520,
        volume: 3500,
        delta: Math.min(-0.05, Math.max(-0.95, -0.5 - i * 0.14)),
        gamma: 0.0004,
        theta: -11.8,
        vega: 14.0,
        isItm: i > 0,
      },
    });
  }

  return {
    underlying: opts.underlying,
    provider: opts.provider,
    exchange: opts.provider,
    spotPrice: opts.spot,
    spotChange24hPct: 0.65,
    status: 'LIVE',
    availableExpiries: ['2026-12-31'],
    selectedExpiry: '2026-12-31',
    dte: 7,
    strikes,
    totalCallOi: 120000,
    totalPutOi: 135000,
    pcrRatio: 1.12,
    contractMultiplier: opts.lotSize,
    quoteCurrency: opts.quoteCurrency,
    updatedAtMs: Date.now(),
    source: 'TEST_FIXTURE',
    dataProvenance: 'EXCHANGE_REAL',
  };
}

function makeTrendCandles(count = 140, basePrice = 92000, stepMs = 300_000): CanonicalCandle[] {
  const startMs = Date.now() - count * stepMs;
  const candles: CanonicalCandle[] = [];
  let prev = basePrice;
  for (let i = 0; i < count; i += 1) {
    // Oscillating multi-swing series so EMA cross generates multiple winning & losing trades
    const wave = Math.sin(i / 6.5) * 950 + Math.cos(i / 14) * 550;
    const open = prev;
    const close = Number((basePrice + wave + i * 18).toFixed(2));
    const high = Math.max(open, close) + 120;
    const low = Math.min(open, close) - 110;
    const volume = i % 15 === 0 ? 420 : 28 + (i % 7) * 6;
    candles.push({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '5m',
      openTimeMs: startMs + i * stepMs,
      open,
      high,
      low,
      close,
      volume,
      isComplete: true,
      source: 'BINANCE_SPOT',
      ingestedAt: new Date(startMs + i * stepMs).toISOString(),
    });
    prev = close;
  }
  return candles;
}

function createMockMobileController(
  candles: readonly CanonicalCandle[],
  barSpacingPx: number,
): CandlestickChartController {
  const minPrice = Math.min(...candles.map((c) => c.low));
  const maxPrice = Math.max(...candles.map((c) => c.high));
  const span = Math.max(1, maxPrice - minPrice);
  const plotW = 360;
  const plotH = 260;

  return {
    getPlotAreaBounds: () => ({ left: 0, top: 0, width: plotW, height: plotH }),
    getVisibleLogicalRange: () => ({ from: Math.max(0, candles.length - 12), to: candles.length - 1 }),
    timeToCoordinate: (timeSec: number) => {
      const idx = candles.findIndex((c) => Math.floor(c.openTimeMs / 1000) === timeSec);
      if (idx < 0) return null;
      const offsetFromEnd = candles.length - 1 - idx;
      return plotW - 30 - offsetFromEnd * barSpacingPx;
    },
    priceToCoordinate: (price: number) => {
      const norm = (price - minPrice) / span;
      return plotH - 20 - norm * (plotH - 40);
    },
    subscribeAfterPaint: () => () => {},
    subscribeVisibleRangeChange: () => () => {},
    hasAfterPaintSupport: () => true,
  } as unknown as CandlestickChartController;
}

function createInMemoryTickArchiveD1(): { db: D1DatabaseLike; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  const migDir = path.resolve(process.cwd(), 'cloudflare/worker/migrations');
  const sqlFiles = fs
    .readdirSync(migDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of sqlFiles) {
    sqlite.exec(fs.readFileSync(path.join(migDir, file), 'utf8'));
  }

  const wrapStmt = (sql: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return wrapStmt(sql, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const row = sqlite.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName) return (row[colName] as T) ?? null;
      return row as T;
    },
    async all<T = Record<string, unknown>>() {
      const rows = sqlite.prepare(sql).all(...(bound as never[])) as T[];
      return { results: rows, success: true };
    },
    async run() {
      const info = sqlite.prepare(sql).run(...(bound as never[])) as { changes?: number | bigint };
      return { success: true, meta: { changes: Number(info?.changes ?? 0) } };
    },
  });

  const db: D1DatabaseLike = {
    prepare(sql: string) {
      return wrapStmt(sql);
    },
    async batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]> {
      const out: T[] = [];
      for (const s of statements) {
        out.push((await s.run()) as T);
      }
      return out;
    },
  };

  return { db, sqlite };
}

describe('Pro Roadmap 4 Upgrades: Option Payoff, Python Pro, Mobile Orderflow & 30d Cloud Tick Archive', () => {
  beforeEach(() => {
    useAppStore.setState({
      isReplayActive: true,
      paperPositions: [],
      paperOrders: [],
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. Option Chain Payoff Builder renders NSE (₹) & CoinDCX ($) multi-leg payoff graphs, switches templates, adds legs, and executes basket paper orders', () => {
    const nseChain = makeOptionChain({
      provider: 'NSE',
      underlying: 'NIFTY',
      spot: 25000,
      step: 100,
      lotSize: 75,
      quoteCurrency: 'INR',
    });

    const { rerender } = render(
      <OptionChainPayoffBuilderView
        data={nseChain}
        underlying="NIFTY"
        currencySymbol="₹"
        isDark={true}
      />,
    );

    expect(screen.getByTestId('option-chain-payoff-view')).toBeTruthy();
    expect(screen.getByTestId('opt-payoff-svg')).toBeTruthy();
    expect(screen.getByTestId('opt-payoff-max-profit').textContent).toContain('₹');
    expect(screen.getByTestId('opt-payoff-greeks').textContent).toContain('Θ');

    // Switch to Short Straddle (2 legs) and add 1 extra custom leg
    fireEvent.click(screen.getByTestId('opt-payoff-tpl-short_straddle'));
    fireEvent.click(screen.getByTestId('opt-payoff-add-leg-btn'));

    // Execute multi-leg basket into Paper Trading
    fireEvent.click(screen.getByTestId('opt-payoff-execute-paper-btn'));
    const notice = screen.getByTestId('opt-payoff-basket-notice').textContent || '';
    expect(notice).toMatch(/Executed 3\/3 strategy legs/i);
    expect(useAppStore.getState().paperPositions.length).toBeGreaterThanOrEqual(3);

    // Rerender with CoinDCX BTC Options ($) and verify USD currency & payoff SVG update cleanly
    const coindcxChain = makeOptionChain({
      provider: 'COINDCX',
      underlying: 'BTC',
      spot: 95000,
      step: 1000,
      lotSize: 1,
      quoteCurrency: 'USD',
    });
    rerender(
      <OptionChainPayoffBuilderView
        data={coindcxChain}
        underlying="BTC"
        currencySymbol="$"
        isDark={true}
      />,
    );
    expect(screen.getByTestId('opt-payoff-max-profit').textContent).toContain('$');
    expect(screen.getByTestId('opt-payoff-svg')).toBeTruthy();
  });

  it('2. Python Strategy Tester Pro computes Sortino, Calmar, Fees & Streaks and renders Equity Curve + Underwater Drawdown SVGs with Cost Presets', async () => {
    const candles = makeTrendCandles(150, 92000, 300_000);
    const engineRes = runLocalPythonStrategy({
      mode: 'backtest',
      code: [
        'fast = ta.ema(close, 5)',
        'slow = ta.ema(close, 15)',
        'long_entry = ta.crossover(fast, slow)',
        'long_exit = ta.crossunder(fast, slow)',
        'short_entry = ta.crossunder(fast, slow)',
        'short_exit = ta.crossover(fast, slow)',
        'backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit)',
      ].join('\n'),
      candles,
      initialCapital: 100000,
      feeBps: 5,
      slippageBps: 2,
    });

    expect(engineRes.ok).toBe(true);
    expect(engineRes.backtest).toBeTruthy();
    const metrics = engineRes.backtest!.metrics;
    expect(metrics.totalTrades).toBeGreaterThan(0);
    expect(Number.isFinite(metrics.sortinoRatio ?? NaN)).toBe(true);
    expect(Number.isFinite(metrics.calmarRatio ?? NaN)).toBe(true);
    expect((metrics.totalFeesPaid ?? 0)).toBeGreaterThan(0);
    expect((metrics.maxConsecutiveWins ?? 0) + (metrics.maxConsecutiveLosses ?? 0)).toBeGreaterThan(0);

    useAppStore.setState({
      candles,
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE_SPOT:BTCUSDT',
      activeTimeframe: '5m',
      pythonStudioInitialMode: 'backtest',
    });

    render(<PythonStudioModal embedded={true} />);

    // Apply NSE F&O cost preset (3 bps fee / 1 bps slippage)
    const presetSelect = screen.getByTestId('py-cost-preset-select') as HTMLSelectElement;
    fireEvent.change(presetSelect, { target: { value: 'nse_fno' } });

    // Run backtest
    fireEvent.click(screen.getByTestId('py-run-script-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('py-pro-metrics-bar')).toBeTruthy();
    });
    expect(screen.getByTestId('py-equity-svg')).toBeTruthy();
    expect(screen.getByTestId('py-drawdown-svg')).toBeTruthy();
    expect(screen.getByTestId('py-export-csv-btn')).toBeTruthy();
    expect(screen.getByTestId('py-pro-metrics-bar').textContent).toContain('Sortino');
    expect(screen.getByTestId('py-pro-metrics-bar').textContent).toContain('Calmar');
  });

  it('3. Mobile Orderflow Parity renders HiDPI Volume Bubbles (with Cloud Whales) and Auto-LOD Footprint (Ladder & Compact) while skipping Forex OTC', async () => {
    const candles = makeTrendCandles(30, 95000, 300_000);
    const lastCandle = candles[candles.length - 1];

    // Pure helper verifies Exact vs Estimated Mobile Footprint bars
    const estFp = buildMobileFootprintBar(lastCandle, null);
    expect(estFp).not.toBeNull();
    expect(estFp!.isEstimated).toBe(true);
    expect(estFp!.levels.length).toBeGreaterThan(0);

    const exactFpBar: FootprintCandle = {
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      timeframe: '5m',
      candleOpenMs: lastCandle.openTimeMs,
      tickSize: 10,
      captureStartMs: lastCandle.openTimeMs,
      lastTradeMs: lastCandle.openTimeMs + 60_000,
      totalBidVolume: 42,
      totalAskVolume: 98,
      totalUnclassifiedVolume: 0,
      candleDelta: 56,
      totalVolume: 140,
      tradeCount: 185,
      unclassifiedTradeCount: 0,
      provenance: 'CLOUD_TICK_ARCHIVE_30D',
      aggressorClassification: 'EXCHANGE_MAKER_FLAG',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      isEstimated: false,
      updatedAtMs: Date.now(),
      levels: [
        { priceLevel: lastCandle.low + 10, bidVolume: 20, askVolume: 18, unclassifiedVolume: 0, delta: -2, totalVolume: 38, tradeCount: 40, unclassifiedTradeCount: 0 },
        { priceLevel: lastCandle.close, bidVolume: 22, askVolume: 80, unclassifiedVolume: 0, delta: 58, totalVolume: 102, tradeCount: 145, unclassifiedTradeCount: 0 },
      ],
    };
    const exactFp = buildMobileFootprintBar(lastCandle, exactFpBar);
    expect(exactFp!.isEstimated).toBe(false);
    expect(exactFp!.pocPrice).toBe(lastCandle.close);

    // Zoomed-in Mobile chart (barSpacing = 44px -> detailed Bid×Ask ladder + Volume Bubbles)
    const zoomedInCtrl = createMockMobileController(candles, 44);
    const cloudWhales = [
      {
        eventId: 'wh_mobile_1',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_SPOT',
        timestampMs: lastCandle.openTimeMs + 10_000,
        price: lastCandle.close,
        qty: 18.5,
        notionalValue: 18.5 * lastCandle.close,
        side: 'BUY' as const,
      },
    ];

    const { rerender } = render(
      <MobileOrderflowOverlay
        controller={zoomedInCtrl}
        candles={candles}
        instrumentId="BINANCE_SPOT:BTCUSDT"
        symbol="BTCUSDT"
        provider="BINANCE_SPOT"
        timeframe="5m"
        showVolumeBubbles={true}
        showFootprint={true}
        initialCloudWhales={cloudWhales}
        initialCloudFootprint={[exactFpBar]}
      />,
    );

    const fpCanvas = screen.getByTestId('mobile-footprint-canvas') as HTMLCanvasElement;
    const bubCanvas = screen.getByTestId('mobile-volume-bubbles-canvas') as HTMLCanvasElement;
    await waitFor(() => {
      expect(fpCanvas.dataset.footprintLod).toBe('ladder');
      expect(Number(fpCanvas.dataset.footprintBars)).toBeGreaterThan(0);
      expect(getCanvasRenderedBubbles(bubCanvas).length).toBeGreaterThan(0);
    });
    // Regression check: canvases must lock 1:1 to plotAreaBounds (never stretched width:100% over right price scale)
    const expectedBounds = zoomedInCtrl.getPlotAreaBounds();
    expect(bubCanvas.dataset.plotAligned).toBe('true');
    expect(fpCanvas.dataset.plotAligned).toBe('true');
    expect(bubCanvas.style.left).toBe(`${Math.round(expectedBounds.left)}px`);
    expect(bubCanvas.style.top).toBe(`${Math.round(expectedBounds.top)}px`);
    expect(bubCanvas.style.width).toBe(`${Math.round(expectedBounds.width)}px`);
    expect(bubCanvas.style.height).toBe(`${Math.round(expectedBounds.height)}px`);
    expect(fpCanvas.style.width).toBe(`${Math.round(expectedBounds.width)}px`);
    expect(fpCanvas.style.height).toBe(`${Math.round(expectedBounds.height)}px`);

    const renderedBubbles = getCanvasRenderedBubbles(bubCanvas);
    for (const b of renderedBubbles) {
      expect(Number.isFinite(b.x)).toBe(true);
      expect(Number.isFinite(b.y)).toBe(true);
      expect(Number.isFinite(b.radius)).toBe(true);
      // Radius >= 9 ensures mobile volume bubbles always display readable labels (never blank circles)
      expect(b.radius).toBeGreaterThanOrEqual(9);
    }
    // Whale bubble X must align directly onto its containing candle's timeToCoordinate(openTimeSec)
    const expectedLastCandleX = zoomedInCtrl.timeToCoordinate(Math.floor(lastCandle.openTimeMs / 1000));
    const whaleBubble = renderedBubbles.find((b) => Math.abs(b.qty - 18.5) < 0.01);
    expect(whaleBubble).toBeDefined();
    expect(expectedLastCandleX).not.toBeNull();
    expect(Math.abs((whaleBubble?.x ?? 0) - (expectedLastCandleX ?? 0))).toBeLessThanOrEqual(1);
    expect(screen.getByTestId('mobile-orderflow-badge').textContent).toContain('Footprint (EXACT)');

    // Left Price Scale offset check: bounds.left > 0 must shift both overlay canvases cleanly
    const leftScaleCtrl = {
      ...zoomedInCtrl,
      getPlotAreaBounds: () => ({ left: 54, top: 6, width: 310, height: 540 }),
    } as unknown as CandlestickChartController;
    rerender(
      <MobileOrderflowOverlay
        controller={leftScaleCtrl}
        candles={candles}
        instrumentId="BINANCE_SPOT:BTCUSDT"
        symbol="BTCUSDT"
        provider="BINANCE_SPOT"
        timeframe="5m"
        showVolumeBubbles={true}
        showFootprint={true}
        initialCloudWhales={cloudWhales}
        initialCloudFootprint={[exactFpBar]}
      />,
    );
    await waitFor(() => {
      expect(bubCanvas.style.left).toBe('54px');
      expect(bubCanvas.style.top).toBe('6px');
      expect(bubCanvas.style.width).toBe('310px');
      expect(bubCanvas.style.height).toBe('540px');
      expect(fpCanvas.style.left).toBe('54px');
      expect(fpCanvas.style.width).toBe('310px');
    });

    // Zoomed-out Mobile chart (barSpacing = 12px -> compact POC + Delta micro-bars LOD)
    const zoomedOutCtrl = createMockMobileController(candles, 12);
    rerender(
      <MobileOrderflowOverlay
        controller={zoomedOutCtrl}
        candles={candles}
        instrumentId="BINANCE_SPOT:BTCUSDT"
        symbol="BTCUSDT"
        provider="BINANCE_SPOT"
        timeframe="5m"
        showVolumeBubbles={true}
        showFootprint={true}
        initialCloudWhales={cloudWhales}
        initialCloudFootprint={[exactFpBar]}
      />,
    );
    await waitFor(() => {
      expect(fpCanvas.dataset.footprintLod).toBe('compact');
    });

    // Forex OTC cleanly disables Orderflow overlay & shows N/A badge
    rerender(
      <MobileOrderflowOverlay
        controller={zoomedInCtrl}
        candles={candles}
        instrumentId="EXNESS:EURUSD"
        symbol="EURUSD"
        provider="EXNESS"
        timeframe="5m"
        showVolumeBubbles={true}
        showFootprint={true}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId('mobile-orderflow-badge').textContent).toContain('Forex OTC');
      expect(getCanvasRenderedBubbles(bubCanvas).length).toBe(0);
    });
  });

  it('4. Cloud 30-Day Tick Archive persists Whale Prints & Footprint Bars in D1, enforces auth on writes, enforces Bar Replay endTimeMs cutoff, and prunes >30d rows', async () => {
    const { db, sqlite } = createInMemoryTickArchiveD1();
    const jwtSecret = 'test-super-secret-key-for-cloud-tick-archive-256bit';
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: jwtSecret,
      ALLOWED_ORIGINS: '*',
    };
    const token = await signJwt(
      { sub: 'user_archive_1', email: 'trader@insiderview.app', name: 'Trader', iss: 'insiderview-cloud' },
      jwtSecret,
      3600,
    );

    const workerFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const req = new Request(url, {
        method: init?.method || 'GET',
        headers: init?.headers,
        body: init?.body,
      });
      return handleWorkerRequest(req, env);
    };

    const nowMs = Date.now();
    const pastTs = nowMs - 2 * 3_600_000;
    const recentTs = nowMs - 15 * 60_000;

    // Unauthenticated POST must fail with 401
    const unauthRes = await workerFetch('https://sync.test/api/archive/whales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [] }),
    });
    expect(unauthRes.status).toBe(401);

    // Authenticated POST via client helper pushes 2 whales (past + recent)
    const whalePush = await pushCloudWhaleArchive(
      [
        {
          eventId: 'wh_past',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: pastTs,
          price: 94200,
          qty: 12.5,
          notionalValue: 1_177_500,
          side: 'BUY',
        },
        {
          eventId: 'wh_future_for_replay',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: recentTs,
          price: 95100,
          qty: 9.2,
          notionalValue: 874_920,
          side: 'SELL',
        },
      ],
      { serverUrl: 'https://sync.test', token, fetchFn: workerFetch, allowInTest: true },
    );
    expect(whalePush).toEqual({ ok: true, accepted: 2 });

    // Bar Replay strict cutoff: querying up to (pastTs + 60s) must NEVER leak recentTs!
    const replayWhales = await fetchCloudWhaleArchive({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      endTimeMs: pastTs + 60_000,
      serverUrl: 'https://sync.test',
      fetchFn: workerFetch,
      allowInTest: true,
    });
    expect(replayWhales).toHaveLength(1);
    expect(replayWhales[0].eventId).toBe('wh_past');

    // Public GET returns both when no replay cutoff is applied
    const allWhales = await fetchCloudWhaleArchive({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      serverUrl: 'https://sync.test',
      fetchFn: workerFetch,
      allowInTest: true,
    });
    expect(allWhales).toHaveLength(2);

    // Authenticated POST Footprint bars + strict Bar Replay cutoff
    const bar1Ms = Math.floor(pastTs / 300_000) * 300_000;
    const bar2Ms = Math.floor(recentTs / 300_000) * 300_000;
    const fpPush = await pushCloudFootprintArchive(
      [
        {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timeframe: '5m',
          candleOpenMs: bar1Ms,
          tickSize: 10,
          captureStartMs: bar1Ms,
          lastTradeMs: bar1Ms + 290_000,
          totalBidVolume: 30,
          totalAskVolume: 85,
          totalUnclassifiedVolume: 0,
          candleDelta: 55,
          totalVolume: 115,
          tradeCount: 210,
          unclassifiedTradeCount: 0,
          provenance: 'LIVE_EXCHANGE_TRADE_STREAM',
          aggressorClassification: 'EXCHANGE_MAKER_FLAG',
          completenessStatus: 'COMPLETE',
          isComplete: true,
          hasMissingData: false,
          isEstimated: false,
          updatedAtMs: nowMs,
          levels: [
            { priceLevel: 94200, bidVolume: 30, askVolume: 85, unclassifiedVolume: 0, delta: 55, totalVolume: 115, tradeCount: 210, unclassifiedTradeCount: 0 },
          ],
        },
        {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timeframe: '5m',
          candleOpenMs: bar2Ms,
          tickSize: 10,
          captureStartMs: bar2Ms,
          lastTradeMs: bar2Ms + 290_000,
          totalBidVolume: 70,
          totalAskVolume: 20,
          totalUnclassifiedVolume: 0,
          candleDelta: -50,
          totalVolume: 90,
          tradeCount: 160,
          unclassifiedTradeCount: 0,
          provenance: 'LIVE_EXCHANGE_TRADE_STREAM',
          aggressorClassification: 'EXCHANGE_MAKER_FLAG',
          completenessStatus: 'COMPLETE',
          isComplete: true,
          hasMissingData: false,
          isEstimated: false,
          updatedAtMs: nowMs,
          levels: [
            { priceLevel: 95100, bidVolume: 70, askVolume: 20, unclassifiedVolume: 0, delta: -50, totalVolume: 90, tradeCount: 160, unclassifiedTradeCount: 0 },
          ],
        },
      ],
      { serverUrl: 'https://sync.test', token, fetchFn: workerFetch, allowInTest: true },
    );
    expect(fpPush).toEqual({ ok: true, accepted: 2 });

    const replayFp = await fetchCloudFootprintArchive({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      timeframe: '5m',
      endTimeMs: bar1Ms,
      serverUrl: 'https://sync.test',
      fetchFn: workerFetch,
      allowInTest: true,
    });
    expect(replayFp.candles).toHaveLength(1);
    expect(replayFp.candles[0].candleOpenMs).toBe(bar1Ms);
    expect(replayFp.candles[0].levels[0].askVolume).toBe(85);

    // Confirm packed storage: 2 events on same UTC day stored in <= 2 rows, and 30-day TTL prune removes expired rows
    const pruneReport = await pruneExpiredTickArchive(db, nowMs + TICK_ARCHIVE_RETENTION_MS + 86_400_000);
    expect(pruneReport.deletedWhaleRows).toBeGreaterThanOrEqual(1);
    expect(pruneReport.deletedFootprintRows).toBeGreaterThanOrEqual(1);
    const remainingWhaleRows = sqlite.prepare('SELECT COUNT(*) AS cnt FROM cloud_whale_archive').get() as { cnt: number };
    const remainingFpRows = sqlite.prepare('SELECT COUNT(*) AS cnt FROM cloud_footprint_archive').get() as { cnt: number };
    expect(remainingWhaleRows.cnt).toBe(0);
    expect(remainingFpRows.cnt).toBe(0);
  });
});
