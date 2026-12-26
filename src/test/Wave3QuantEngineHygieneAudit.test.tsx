import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  evaluatePropFirmChallenges,
  getPhase2ProfitTargetPct,
  runMonteCarloStressTest,
  type PropFirmChallengeRule,
} from '../services/quant-prop-montecarlo';
import { computeMetricsFromTradeSubset } from '../services/quant-agent-engine';
import { WebGL2RectBatchRenderer } from '../tv-engine/webgl2-rect-renderer';
import { ColumnarSeriesStore } from '../tv-engine/columnar-store';
import { PriceScaleModel } from '../tv-engine/price-scale';
import { PriceScaleMode } from '../tv-engine/types';
import { computeAtasOrderflowTrio } from '../chart-engine/atas-orderflow-trio';
import {
  computePeriodicVdtTripleProfiles,
  computeVdtTripleProfile,
} from '../chart-engine/vdt-triple-profile';
import { LocalL2BookSynchronizer } from '../chart-engine/l2-orderbook-engine';
import { computeMarketProfile } from '../chart-engine/market-profile';
import { buildRenkoBricksKernel } from '../workers/orderflow-kernels';
import { OrderflowWorkerClient } from '../workers/orderflowWorkerClient';
import { multiWindowLinkBus } from '../utils/multiWindowLinkBus';
import { escapeCsvCell } from '../components/journal/TradingJournalPanel';
import { hasValidScreenDropCoords } from '../components/layout/TitleBar';
import { LegacyImportBanner } from '../components/layout/LegacyImportBanner';
import { AboutModal } from '../components/help/AboutModal';
import { CloudSyncClient } from '../services/cloudSyncClient';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';
import { APP_VERSION } from '../utils/appVersion';
import {
  DEFAULT_MARKET_PROFILE_SETTINGS,
  DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
  DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS,
  type CanonicalCandle,
  type FootprintCandle,
  type PythonBacktestTrade,
} from '../types/market';

function makeTrade(idx: number, pnlPct: number, dayOffset: number): PythonBacktestTrade {
  const startSec = Math.floor(Date.UTC(2026, 0, 1) / 1000) + dayOffset * 86_400;
  return {
    id: idx + 1,
    side: idx % 2 === 0 ? 'LONG' : 'SHORT',
    entryTimeSec: startSec,
    exitTimeSec: startSec + 14_400,
    entryPrice: 100,
    exitPrice: 100 * (1 + pnlPct / 100),
    qty: 10,
    pnl: pnlPct * 1000,
    pnlPct,
    exitReason: pnlPct >= 0 ? 'Take Profit' : 'Stop Loss',
    barsHeld: 4,
  };
}

function makeCandle(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 1000,
  stepMs = 900_000,
): CanonicalCandle {
  const openTimeMs = Date.UTC(2026, 4, 1, 9, 0, 0) + idx * stepMs;
  return {
    symbol: 'BTCUSDT',
    instrumentId: 'BINANCE_SPOT:BTCUSDT',
    timeframe: '15m',
    openTimeMs,
    open,
    high,
    low,
    close,
    volume,
    buyVolume: volume * 0.6,
    sellVolume: volume * 0.4,
    isComplete: true,
    source: 'rest',
    ingestedAt: new Date(openTimeMs).toISOString(),
  };
}

describe('Wave 3 Audit: Quant Math, Engine Hardening, UI Hygiene & Docs', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    multiWindowLinkBus.dispose();
  });

  describe('1. Quant Prop Firm 2-Step Verification, Bootstrap Monte Carlo & Time-Span Sharpe', () => {
    const baseRule: PropFirmChallengeRule = {
      id: 'test-rule',
      firm: 'TestFirm',
      badgeColor: '#38BDF8',
      planName: '$100K Eval',
      accountSizeUsd: 100_000,
      feeLabel: '$500',
      feeUsd: 500,
      stepsLabel: '1-Step',
      profitTargetPct: 10,
      phase2ProfitTargetPct: 5,
      dailyLossLimitPct: 5,
      maxDrawdownPct: 10,
      trailingDrawdown: false,
      minTradingDays: 3,
      maxDays: 180,
      profitSplitPct: 80,
    };

    it('requires both Phase 1 (+10%) and Phase 2 (+5%) to pass a 2-Step challenge', () => {
      // 11 winning trades of +1% compounded ≈ +11.57%: enough for 1-Step (+10%), NOT enough for Phase 1 + Phase 2
      const phase1OnlyTrades = Array.from({ length: 11 }, (_, i) => makeTrade(i, 1.0, i));
      const oneStepRule: PropFirmChallengeRule = { ...baseRule, id: 'r1', stepsLabel: '1-Step' };
      const twoStepRule: PropFirmChallengeRule = { ...baseRule, id: 'r2', stepsLabel: '2-Step' };

      expect(getPhase2ProfitTargetPct(oneStepRule)).toBe(0);
      expect(getPhase2ProfitTargetPct(twoStepRule)).toBe(5);

      const summary = evaluatePropFirmChallenges(phase1OnlyTrades, [oneStepRule, twoStepRule]);
      const r1 = summary.results.find((r) => r.rule.id === 'r1')!;
      const r2 = summary.results.find((r) => r.rule.id === 'r2')!;
      expect(r1.status).toBe('PASS');
      expect(r2.status).not.toBe('PASS');

      // Adding 6 more +1% trades allows Phase 2 (+5%) to pass with strictly more elapsed days
      const bothPhasesTrades = Array.from({ length: 18 }, (_, i) => makeTrade(i, 1.0, i));
      const summary2 = evaluatePropFirmChallenges(bothPhasesTrades, [oneStepRule, twoStepRule]);
      const r1Full = summary2.results.find((r) => r.rule.id === 'r1')!;
      const r2Full = summary2.results.find((r) => r.rule.id === 'r2')!;
      expect(r1Full.status).toBe('PASS');
      expect(r2Full.status).toBe('PASS');
      expect(r2Full.passedInDays!).toBeGreaterThan(r1Full.passedInDays!);
    });

    it('runs bootstrap-with-replacement Monte Carlo with empirical funded payout odds (no hardcoded 0.85)', () => {
      // Strong +1.5% wins / -0.5% small losses => empirical funded survival should be >90% (not capped at 0.85 * passRate)
      const strongTrades = Array.from({ length: 30 }, (_, i) =>
        makeTrade(i, i % 5 === 0 ? -0.5 : 1.5, i),
      );
      const oneStepRule: PropFirmChallengeRule = { ...baseRule, id: 'mc-1', stepsLabel: '1-Step' };
      const twoStepRule: PropFirmChallengeRule = { ...baseRule, id: 'mc-2', stepsLabel: '2-Step' };

      const s1 = runMonteCarloStressTest(strongTrades, oneStepRule, { iterations: 500, seed: 101 });
      const s2 = runMonteCarloStressTest(strongTrades, twoStepRule, { iterations: 500, seed: 101 });

      expect(s1.passRatePct).toBeGreaterThanOrEqual(95);
      // Empirical funded payout rate exceeds the old hardcoded 85% ceiling!
      expect(s1.payoutOddsPct).toBeGreaterThan(85);
      expect(s1.payoutOddsPct).toBeLessThanOrEqual(s1.passRatePct);
      expect(s2.medianDaysToPass!).toBeGreaterThan(s1.medianDaysToPass!);

      // Empty trades never throw or return NaN
      const emptyStress = runMonteCarloStressTest([], twoStepRule, { iterations: 100, seed: 7 });
      expect(emptyStress.passRatePct).toBe(0);
      expect(emptyStress.payoutOddsPct).toBe(0);
      expect(Number.isFinite(emptyStress.expectedValueUsd)).toBe(true);
    });

    it('scales Sharpe ratio using actual trade time span instead of flat sqrt(min(n, 50))', () => {
      // Same 20 trades (alternating +1.5%, -0.5% => positive mean & finite std)
      const returns = Array.from({ length: 20 }, (_, i) => (i % 3 === 0 ? -0.5 : 1.5));
      const fastTrades = returns.map((r, i) => makeTrade(i, r, i)); // 20 trades over 19 days (~252/yr cap)
      const slowTrades = returns.map((r, i) => makeTrade(i, r, i * 30)); // 20 trades over ~570 days (~12/yr floor)

      const fastMetrics = computeMetricsFromTradeSubset(fastTrades, 100_000);
      const slowMetrics = computeMetricsFromTradeSubset(slowTrades, 100_000);

      expect(fastMetrics.sharpeRatio).toBeGreaterThan(slowMetrics.sharpeRatio);
      expect(slowMetrics.sharpeRatio).toBeGreaterThan(0);

      // Single trade cannot produce a meaningful std -> Sharpe 0
      const single = computeMetricsFromTradeSubset([makeTrade(0, 2.0, 0)], 100_000);
      expect(single.sharpeRatio).toBe(0);
    });
  });

  describe('2. tv-engine, chart-engine & Web Worker Hardening', () => {
    it('WebGL2RectBatchRenderer checks gl.isContextLost(), fires onRestored repaint, and cleans up partial buffers', () => {
      let contextLost = false;
      let failInstanceVbo = false;
      let createBufferCalls = 0;
      const deleteVertexArray = vi.fn();
      const deleteBuffer = vi.fn();
      const deleteProgram = vi.fn();

      const fakeGl: Record<string, unknown> = {
        VERTEX_SHADER: 1,
        FRAGMENT_SHADER: 2,
        COMPILE_STATUS: 3,
        LINK_STATUS: 4,
        ARRAY_BUFFER: 5,
        STATIC_DRAW: 6,
        STREAM_DRAW: 7,
        FLOAT: 8,
        RENDERER: 9,
        drawArraysInstanced: vi.fn(),
        isContextLost: () => contextLost,
        getExtension: () => null,
        getParameter: () => 'Mock GPU',
        createShader: () => ({}),
        shaderSource: vi.fn(),
        compileShader: vi.fn(),
        getShaderParameter: () => true,
        deleteShader: vi.fn(),
        createProgram: () => ({}),
        attachShader: vi.fn(),
        linkProgram: vi.fn(),
        getProgramParameter: () => true,
        deleteProgram,
        createVertexArray: () => ({ id: 'vao' }),
        deleteVertexArray,
        createBuffer: () => {
          createBufferCalls += 1;
          if (failInstanceVbo && createBufferCalls % 2 === 0) return null;
          return { id: `buf-${createBufferCalls}` };
        },
        deleteBuffer,
        bindVertexArray: vi.fn(),
        bindBuffer: vi.fn(),
        bufferData: vi.fn(),
        enableVertexAttribArray: vi.fn(),
        vertexAttribPointer: vi.fn(),
        vertexAttribDivisor: vi.fn(),
        getUniformLocation: () => ({}),
      };

      const canvas = document.createElement('canvas');
      vi.spyOn(canvas, 'getContext').mockReturnValue(fakeGl as unknown as WebGL2RenderingContext);

      const onRestored = vi.fn();
      const renderer = new WebGL2RectBatchRenderer(canvas, onRestored);
      expect(renderer.isAvailable()).toBe(true);

      // Hardware context loss immediately makes isAvailable() false even before event fires
      contextLost = true;
      expect(renderer.isAvailable()).toBe(false);

      // Context restore re-inits pipeline and invokes chart repaint callback
      contextLost = false;
      canvas.dispatchEvent(new Event('webglcontextrestored'));
      expect(onRestored).toHaveBeenCalledTimes(1);
      expect(renderer.isAvailable()).toBe(true);
      renderer.dispose();

      // Partial allocation failure cleans up already-allocated VAO & quadVbo without leaking
      failInstanceVbo = true;
      createBufferCalls = 0;
      const failedRenderer = new WebGL2RectBatchRenderer(canvas);
      expect(failedRenderer.isAvailable()).toBe(false);
      expect(deleteVertexArray).toHaveBeenCalled();
      expect(deleteBuffer).toHaveBeenCalled();
      expect(deleteProgram).toHaveBeenCalled();
      failedRenderer.dispose();
    });

    it('ColumnarSeriesStore preserves widthScale in getItemAt and PriceScaleModel guards near-zero IndexedTo100 baseValue', () => {
      const store = new ColumnarSeriesStore('Candlestick');
      store.setData([
        { time: 1700000000, open: 100, high: 105, low: 98, close: 103, widthScale: 0.55 },
      ]);
      const item = store.getItemAt(0);
      expect(item && 'widthScale' in item ? item.widthScale : undefined).toBe(0.55);

      const ps = new PriceScaleModel('right', { mode: PriceScaleMode.IndexedTo100 }, () => {});
      ps.setBaseValue(1e-18);
      const formatted = ps.formatPrice(100);
      expect(formatted).toBe('10000.00');
      expect(formatted).not.toContain('Infinity');
      expect(formatted).not.toContain('NaN');
    });

    it('atas-orderflow-trio survives NaN OHLC candles without ATR poisoning', () => {
      const candles: CanonicalCandle[] = Array.from({ length: 30 }, (_, i) =>
        makeCandle(i, 100 + i, 104 + i, 98 + i, 102 + i, 1500 + i * 50),
      );
      // Poison bar #5 with NaN OHLC
      candles[5] = { ...candles[5], open: Number.NaN, high: Number.NaN, low: Number.NaN, close: Number.NaN };

      const res = computeAtasOrderflowTrio({
        candles,
        settings: {
          ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
          hvnProfileEnabled: true,
          imbalanceLevelsEnabled: true,
          heavyAbsorptionEnabled: true,
        },
      });
      for (const z of res.hvnZones) {
        expect(Number.isFinite(z.priceLow)).toBe(true);
        expect(Number.isFinite(z.priceHigh)).toBe(true);
      }
      for (const lvl of res.imbalanceLevels) {
        expect(Number.isFinite(lvl.price)).toBe(true);
      }
      for (const c of res.absorptionCircles) {
        expect(Number.isFinite(c.price)).toBe(true);
      }
    });

    it('vdt-triple-profile clamps invalid precision and invalidates bucket cache when footprintMap hydrates', () => {
      const candles = Array.from({ length: 12 }, (_, i) =>
        makeCandle(i, 50000 + i * 20, 50050 + i * 20, 49970 + i * 20, 50030 + i * 20, 500 + i * 20),
      );

      // Extreme/NaN precisions must not throw RangeError
      expect(() =>
        computeVdtTripleProfile({
          candles,
          settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true },
          pricePrecision: -4,
        }),
      ).not.toThrow();
      expect(() =>
        computeVdtTripleProfile({
          candles,
          settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true },
          pricePrecision: 999,
        }),
      ).not.toThrow();

      // Shared bucket cache must recompute when async footprintMap arrives
      const bucketCache = new Map<string, ReturnType<typeof computeVdtTripleProfile>>();
      const firstPass = computePeriodicVdtTripleProfiles({
        candles,
        footprintMap: null,
        settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, periodicPeriod: '1D' },
        bucketCache,
        cacheKeyPrefix: 'BTCUSDT|15m',
      });
      expect(firstPass.buckets.length).toBeGreaterThan(0);
      const firstTotalDelta = firstPass.latestResult!.rows.reduce((acc, r) => acc + r.delta, 0);

      const fpMap = new Map<number, FootprintCandle>();
      for (const c of candles) {
        fpMap.set(c.openTimeMs, {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timeframe: '15m',
          candleOpenMs: c.openTimeMs,
          tickSize: 10,
          captureStartMs: c.openTimeMs,
          lastTradeMs: c.openTimeMs + 60_000,
          totalBidVolume: 9800,
          totalAskVolume: 200,
          totalUnclassifiedVolume: 0,
          candleDelta: -9600,
          totalVolume: 10_000,
          tradeCount: 150,
          unclassifiedTradeCount: 0,
          provenance: 'live_trades',
          aggressorClassification: 'EXCHANGE_SIDE',
          completenessStatus: 'COMPLETE',
          isComplete: true,
          hasMissingData: false,
          updatedAtMs: c.openTimeMs + 60_000,
          levels: [
            {
              priceLevel: c.close,
              bidVolume: 9800,
              askVolume: 200,
              unclassifiedVolume: 0,
              totalVolume: 10_000,
              delta: -9600,
              tradeCount: 150,
              unclassifiedTradeCount: 0,
            },
          ],
        });
      }

      const secondPass = computePeriodicVdtTripleProfiles({
        candles,
        footprintMap: fpMap,
        settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, periodicPeriod: '1D' },
        bucketCache,
        cacheKeyPrefix: 'BTCUSDT|15m',
      });
      const secondTotalDelta = secondPass.latestResult!.rows.reduce((acc, r) => acc + r.delta, 0);
      // Footprint injected massive negative delta (-9600/bar) so cache MUST have invalidated & recomputed
      expect(secondTotalDelta).toBeLessThan(0);
      expect(secondTotalDelta).not.toBe(firstTotalDelta);
    });

    it('LocalL2BookSynchronizer caps Binance side maps to <= 2500 levels while preserving best top-of-book prices', () => {
      const engine = new LocalL2BookSynchronizer({
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        exchange: 'BINANCE',
        provider: 'BINANCE_SPOT',
        depthCapability: 'FULL_1000',
        tickSize: 1,
      });
      const bids: Array<[string, string]> = [];
      const asks: Array<[string, string]> = [];
      for (let i = 0; i < 3200; i += 1) {
        bids.push([String(50000 - i), '1.5']);
        asks.push([String(50001 + i), '1.5']);
      }
      const snap = engine.seedBinanceSnapshot({ lastUpdateId: 100, bids, asks }, { tickSize: 1 });
      expect(snap.bestBidIdx).toBe(50000);
      expect(snap.bestAskIdx).toBe(50001);
      // Verify internal map sizes stay bounded <= 2500 after snapshot + WS diff updates
      const extraBids: Array<[string, string]> = [];
      for (let i = 0; i < 800; i += 1) {
        extraBids.push([String(40000 - i), '2.0']);
      }
      engine.applyBinanceDiff({
        E: Date.now(),
        U: 101,
        u: 101,
        b: extraBids,
        a: [],
      });
      const internal = engine as unknown as { bids: Map<number, unknown>; asks: Map<number, unknown> };
      expect(internal.bids.size).toBeLessThanOrEqual(2500);
      expect(internal.asks.size).toBeLessThanOrEqual(2500);
      expect(engine.getLevelQty('BID', 50000)).toBe(1.5);
    });

    it('computeMarketProfile filters NaN candles and handles 8-decimal PEPE micro-prices cleanly', () => {
      const pepeCandles = Array.from({ length: 12 }, (_, i) =>
        makeCandle(
          i,
          0.0000084 + i * 0.00000002,
          0.00000848 + i * 0.00000002,
          0.00000836 + i * 0.00000002,
          0.00000844 + i * 0.00000002,
          50_000,
        ),
      );
      pepeCandles.splice(4, 0, {
        ...pepeCandles[0],
        open: Number.NaN,
        high: Number.POSITIVE_INFINITY,
        low: Number.NaN,
        close: Number.NaN,
      });

      const res = computeMarketProfile(pepeCandles, DEFAULT_MARKET_PROFILE_SETTINGS, 8, 0.00000001);
      expect(res).not.toBeNull();
      expect(res!.sessions.length).toBeGreaterThan(0);
      expect(res!.sessions[0].rows.length).toBeGreaterThan(0);
      expect(res!.sessions[0].rows.length).toBeLessThanOrEqual(512);
      expect(Number.isFinite(res!.sessions[0].tpoPocPrice)).toBe(true);
    });

    it('buildRenkoBricksKernel skips leading NaN closes/volumes & OrderflowWorkerClient forwards laneKey', async () => {
      const bricks = buildRenkoBricksKernel({
        brickSize: 10,
        candles: [
          { timeSec: 1000, open: Number.NaN, high: Number.NaN, low: Number.NaN, close: Number.NaN, volume: Number.NaN },
          { timeSec: 1060, open: 100, high: 102, low: 98, close: 100, volume: Number.NaN },
          { timeSec: 1120, open: 100, high: 126, low: 99, close: 125, volume: 400 },
        ],
      });
      expect(bricks.length).toBe(2);
      expect(bricks.every((b) => Number.isFinite(b.close) && Number.isFinite(b.volume))).toBe(true);

      // Verify OrderflowWorkerClient forwards laneKey to worker.postMessage
      const posted: unknown[] = [];
      const client = new OrderflowWorkerClient();
      const fakeWorker = {
        postMessage: (msg: { id: number; laneKey?: string }) => {
          posted.push(msg);
          const pendingMap = (
            client as unknown as {
              pending: Map<number, { resolve: (v: unknown) => void; timer: ReturnType<typeof setTimeout> }>;
            }
          ).pending;
          const job = pendingMap.get(msg.id);
          if (job) {
            clearTimeout(job.timer);
            pendingMap.delete(msg.id);
            job.resolve([]);
          }
        },
        terminate: vi.fn(),
      };
      (client as unknown as { worker: unknown }).worker = fakeWorker;

      await client.buildRenkoBricks(
        { candles: [{ timeSec: 1, open: 100, high: 102, low: 98, close: 100, volume: 10 }], brickSize: 5 },
        'pane-chart-2',
      );
      expect(posted.length).toBe(1);
      expect((posted[0] as { laneKey?: string }).laneKey).toBe('pane-chart-2');
      client.dispose();
    });

    it('multiWindowLinkBus validates incoming schema and blocks malformed link payloads', () => {
      const received: unknown[] = [];
      const unsub = multiWindowLinkBus.subscribe((ev) => received.push(ev));

      // Malformed payloads must be rejected
      multiWindowLinkBus.dispatchIncoming({
        type: 'SYMBOL_CHANGE',
        senderWindowId: 'other-win',
        linkGroup: 'NONE' as unknown as 'RED',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timestampMs: Date.now(),
      });
      multiWindowLinkBus.dispatchIncoming({
        type: 'SYMBOL_CHANGE',
        senderWindowId: 'other-win',
        linkGroup: 'RED',
        instrumentId: '',
        symbol: 'BTCUSDT',
        timestampMs: Number.NaN,
      });
      expect(received).toHaveLength(0);

      // Valid payload delivered once (and deduped on repeat)
      const valid = {
        type: 'SYMBOL_CHANGE' as const,
        eventId: 'ev-valid-1',
        senderWindowId: 'other-win',
        linkGroup: 'BLUE' as const,
        instrumentId: 'BINANCE_SPOT:ETHUSDT',
        symbol: 'ETHUSDT',
        timestampMs: Date.now(),
      };
      multiWindowLinkBus.dispatchIncoming(valid);
      multiWindowLinkBus.dispatchIncoming(valid);
      expect(received).toHaveLength(1);
      unsub();
    });
  });

  describe('3. CSV Formula-Injection, Multi-Monitor, LegacyImport, AboutModal, Sync Clock Skew & User Manual', () => {
    it('escapeCsvCell neutralizes spreadsheet formula triggers while keeping clean numbers intact', () => {
      expect(escapeCsvCell('=CMD|\' /C calc\'!A0')).toBe(`"'=CMD|' /C calc'!A0"`);
      expect(escapeCsvCell('+2+5')).toBe(`"'+2+5"`);
      expect(escapeCsvCell('@SUM(A1:A5)')).toBe(`"'@SUM(A1:A5)"`);
      expect(escapeCsvCell('-1+1')).toBe(`"'-1+1"`);
      expect(escapeCsvCell('\t=1+1')).toBe(`"'\t=1+1"`);
      expect(escapeCsvCell('  =HYPERLINK("http://evil")')).toBe(`"'  =HYPERLINK(""http://evil"")"`);

      // Valid numeric PnL values remain unprefixed
      expect(escapeCsvCell(-125.5)).toBe('"-125.5"');
      expect(escapeCsvCell('-42.75')).toBe('"-42.75"');
      expect(escapeCsvCell('Normal breakout note')).toBe('"Normal breakout note"');
    });

    it('hasValidScreenDropCoords accepts negative multi-monitor coordinates and rejects (0, 0)', () => {
      expect(hasValidScreenDropCoords(-1440, 320)).toBe(true);
      expect(hasValidScreenDropCoords(500, -640)).toBe(true);
      expect(hasValidScreenDropCoords(0, 0)).toBe(false);
      expect(hasValidScreenDropCoords(Number.NaN, 100)).toBe(false);
    });

    it('LegacyImportBanner catches import errors and surfaces a visible alert', async () => {
      vi.spyOn(backendClient, 'importLegacyWorkspace').mockRejectedValue(
        new Error('Local workspace DB locked'),
      );
      useAppStore.setState({ legacyImportAvailable: true });

      render(<LegacyImportBanner />);
      fireEvent.click(screen.getByTestId('import-legacy-btn'));

      const alert = await screen.findByTestId('legacy-import-error');
      expect(alert).toHaveTextContent('Local workspace DB locked');
      expect(useAppStore.getState().legacyImportAvailable).toBe(true);
    });

    it('AboutModal uses APP_VERSION (beta.59) instead of stale beta.4 fallback', () => {
      const prevUpdater = useAppStore.getState().updaterState;
      useAppStore.setState({
        isAboutModalOpen: true,
        updaterState: prevUpdater ? { ...prevUpdater, currentVersion: '' } : null,
      });
      render(<AboutModal />);
      const details = screen.getByTestId('about-modal-details');
      expect(details).toHaveTextContent(`Version: ${APP_VERSION}`);
      expect(details).toHaveTextContent(`@insiderview/chart-engine: ${APP_VERSION}`);
      expect(details).not.toHaveTextContent(/0\.2\.0-beta\.4\b/);
    });

    it('CloudSyncClient tracks server clock offset and corrects skewed local entity timestamps', async () => {
      const tenMinutesMs = 10 * 60 * 1000;
      const skewedServerNow = Date.now() - tenMinutesMs; // local client clock is 10 min FAST!
      const pushedBodies: Array<{ entities: Array<{ entityKey: string; updatedAtMs: number }> }> = [];

      const mockFetch = vi.fn(async (input: string, init?: RequestInit) => {
        if (input.includes('/api/sync/pull')) {
          return new Response(
            JSON.stringify({ ok: true, serverTimeMs: skewedServerNow, entities: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (input.includes('/api/sync/push')) {
          pushedBodies.push(JSON.parse(String(init?.body || '{}')));
          return new Response(JSON.stringify({ ok: true, accepted: 1 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

      const jwtHeader = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
      const jwtPayload = btoa(JSON.stringify({ sub: 'u1', exp: Math.floor(Date.now() / 1000) + 7200 }));
      const validJwt = `${jwtHeader}.${jwtPayload}.sig`;

      const client = new CloudSyncClient({
        initialState: {
          serverUrl: 'https://sync.example.com',
          token: validJwt,
          user: { id: 'u1', email: 'trader@example.com', displayName: 'Trader' },
          lastSyncedAtMs: null,
          tombstones: {},
        },
        fetchFn: mockFetch,
      });

      const localNow = Date.now();
      await client.syncNow({
        drawings: [
          {
            id: 'draw-skew-1',
            type: 'trendline',
            symbol: 'BTCUSDT',
            points: [],
            color: '#fff',
            lineWidth: 2,
            updatedAtMs: localNow,
          } as unknown as never,
        ],
        indicators: [],
        alerts: [],
        watchlists: [],
        preferences: {
          selectedInstrumentId: 'BINANCE_SPOT:BTCUSDT',
          selectedSymbol: 'BTCUSDT',
          activeTimeframe: '15m',
          activeChartType: 'candlestick',
          updatedAtMs: 0,
        },
      });

      // Detected negative ~10 min offset because local clock was ahead of server
      expect(client.getServerClockOffsetMs()).toBeLessThan(-tenMinutesMs + 15_000);
      expect(pushedBodies.length).toBe(1);
      const pushedDrawing = pushedBodies[0].entities.find((e) => e.entityKey === 'draw-skew-1');
      expect(pushedDrawing).toBeDefined();
      // Pushed timestamp was brought back into server time (within 10s of skewedServerNow, NOT 10min in the future)
      expect(Math.abs(pushedDrawing!.updatedAtMs - skewedServerNow)).toBeLessThan(15_000);
    });

    it('docs/USER_MANUAL.md is updated to v0.2.0-beta.59 with Unified 13-Broker Hub, Quant 2.0, ATAS, VDT & SEBI/DPDP sections', () => {
      const manualPath = path.resolve(process.cwd(), 'docs/USER_MANUAL.md');
      const content = fs.readFileSync(manualPath, 'utf8');
      expect(content).toContain('v0.2.0-beta.59');
      expect(content).toContain('Unified 13-Broker Hub');
      expect(content).toContain('V·D·T Triple Profile');
      expect(content).toContain('ATAS Institutional Orderflow Trio');
      expect(content).toContain('Quant 2.0 Backtest Loop');
      expect(content).toContain('Insider Pulse');
      expect(content).toContain('/api/auth/account/export');
      expect(content).toContain('SEBI');
    });
  });
});
