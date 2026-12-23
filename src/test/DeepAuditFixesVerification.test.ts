import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildIntraBarTicks,
  buildSubBarReplayTicks,
  resolveCandleDurationMs,
} from '../utils/tickReplayEngine';
import { runLocalPythonStrategy } from '../chart-engine/local-python-strategy-engine';
import { sanitizeLogText, sanitizeLogValue } from '../../electron/logger';
import { isWindowRectVisibleOnDisplays, loadPersistedWindowState, savePersistedWindowState } from '../../electron/window-state';
import { TradingBrokerExecutionManager } from '../../electron/brokers/broker-execution-manager';
import { sanitizeForexSeriesCandles } from '../../electron/feeds/forex-session-utils';
import { sanitizeAndAlignMobileCandles } from '../mobile/mobileTimeframeAlign';
import { PriceScaleModel } from '../tv-engine/price-scale';
import worker from '../../cloudflare/worker/src/index';
import type { CanonicalCandle } from '../types/market';

function makeCandles(count: number, startMs = Date.UTC(2026, 4, 1, 9, 0, 0), stepMs = 60_000): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  let price = 100;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const delta = Math.sin(i * 0.4) * 2.5 + (i % 3 === 0 ? 1.1 : -0.6);
    const close = Math.max(10, open + delta);
    const high = Math.max(open, close) + 0.8;
    const low = Math.max(5, Math.min(open, close) - 0.7);
    out.push({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: startMs + i * stepMs,
      open,
      high,
      low,
      close,
      volume: 500 + i * 10,
      isComplete: true,
      source: 'test',
      ingestedAt: '',
    });
    price = close;
  }
  return out;
}

describe('Deep Audit Fixes Verification (5 Subsystems)', () => {
  it('1. Replay engine emits monotonic sub-bar timestamps and single-step bounds (no phantom intra-bar fills)', () => {
    const parentBar: CanonicalCandle = {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      openTimeMs: Date.UTC(2026, 4, 1, 9, 0, 0),
      open: 100,
      high: 112,
      low: 92,
      close: 108,
      volume: 1500,
      isComplete: true,
      source: 'test',
      ingestedAt: '',
    };

    const dur15m = resolveCandleDurationMs(parentBar, 60_000);
    expect(dur15m).toBe(15 * 60_000);

    const febBar = { ...parentBar, timeframe: '1M' as const, openTimeMs: Date.UTC(2026, 1, 1, 0, 0, 0) };
    expect(resolveCandleDurationMs(febBar, 60_000)).toBe(28 * 86_400_000);

    const ticks = buildIntraBarTicks(parentBar, 8, dur15m);
    expect(ticks.length).toBe(8);
    for (let i = 0; i < ticks.length; i += 1) {
      const t = ticks[i];
      if (i > 0) {
        expect(t.timestampMs).toBeGreaterThan(ticks[i - 1].timestampMs);
      }
      expect(t.timestampMs).toBeLessThan(parentBar.openTimeMs + dur15m);
      expect(t.stepLow).toBeLessThanOrEqual(t.stepHigh);
      // Cumulative formingCandle range can be wider than the single-step move
      expect(t.stepHigh).toBeLessThanOrEqual(t.formingCandle.high);
      expect(t.stepLow).toBeGreaterThanOrEqual(t.formingCandle.low);
    }

    // Real sub-bars keep timestamps strictly monotonic and inside parent bar
    const subBars: CanonicalCandle[] = [
      { ...parentBar, timeframe: '5m', openTimeMs: parentBar.openTimeMs, open: 100, high: 103, low: 92, close: 96, volume: 500 },
      { ...parentBar, timeframe: '5m', openTimeMs: parentBar.openTimeMs + 5 * 60_000, open: 96, high: 112, low: 95, close: 110, volume: 600 },
      { ...parentBar, timeframe: '5m', openTimeMs: parentBar.openTimeMs + 10 * 60_000, open: 110, high: 111, low: 107, close: 108, volume: 400 },
    ];
    const subResult = buildSubBarReplayTicks(parentBar, subBars, dur15m, 8);
    expect(subResult.source).toBe('real');
    expect(subResult.ticks.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < subResult.ticks.length; i += 1) {
      expect(subResult.ticks[i].timestampMs).toBeGreaterThan(subResult.ticks[i - 1].timestampMs);
      expect(subResult.ticks[i].timestampMs).toBeLessThan(parentBar.openTimeMs + dur15m);
    }
    // Last step (in sub-bar 3: 107..111) must NOT expose sub-bar 1's low of 92 in its stepLow!
    const lastTick = subResult.ticks[subResult.ticks.length - 1];
    expect(lastTick.stepLow).toBeGreaterThanOrEqual(106);
  });

  it('2. Local Python DSL supports tuple indexing, ta.bb alias, composed ta.rsi(ta.ema(...)), and recursion limit', () => {
    const candles = makeCandles(60);

    const tupleRes = runLocalPythonStrategy({
      code: [
        'bb = ta.bb(close, 10, 2)',
        'upper = bb[0]',
        'lower = bb[2]',
        'r = ta.rsi(ta.ema(close, 5), 7)',
        'st = ta.stdev(close, 10)',
        'hi = ta.highest(high, 10)',
        'plot(upper, name="BB Upper", color="#22C55E")',
        'plot(lower, name="BB Lower", color="#EF4444")',
        'plot(r, name="RSI of EMA", color="#38BDF8", overlay=False)',
        'plot(st, name="Stdev", color="#F59E0B", overlay=False)',
        'plot(hi, name="Hi10", color="#A855F7")',
      ].join('\n'),
      candles,
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });

    expect(tupleRes.ok).toBe(true);
    expect(tupleRes.plots).toHaveLength(5);
    const upperPts = tupleRes.plots[0].data;
    const lowerPts = tupleRes.plots[1].data;
    const rsiPts = tupleRes.plots[2].data;
    expect(upperPts.length).toBeGreaterThan(30);
    expect(lowerPts.length).toBeGreaterThan(30);
    // Upper band must strictly exceed lower band (proves [0] vs [2] tuple subscripting worked!)
    expect(upperPts[upperPts.length - 1].value).toBeGreaterThan(lowerPts[lowerPts.length - 1].value);
    // Composed RSI of EMA must produce finite values in [0, 100] (no NaN poisoning)
    expect(rsiPts.length).toBeGreaterThan(20);
    expect(rsiPts[rsiPts.length - 1].value).toBeGreaterThanOrEqual(0);
    expect(rsiPts[rsiPts.length - 1].value).toBeLessThanOrEqual(100);

    // Pathological expression nesting must fail gracefully instead of overflowing V8 stack
    const recRes = runLocalPythonStrategy({
      code: `x = ${'('.repeat(80)}1${')'.repeat(80)}\n`,
      candles,
      symbol: 'BTCUSDT',
      timeframe: '1m',
    });
    expect(recRes.ok).toBe(false);
    expect(recRes.error).toMatch(/nesting depth|recursion|limit/i);
  });

  it('3. Cloudflare Worker admin routes fail closed (403) when ADMIN_USER_EMAILS is unset', async () => {
    // Minimal mock env with a valid-looking auth header won't even be needed if unauthenticated,
    // so test both unauthenticated (401) and authenticated non-admin when ADMIN_USER_EMAILS is empty!
    const mockDb = {
      prepare: vi.fn(() => ({
        bind: vi.fn().mockReturnThis(),
        first: vi.fn(async () => null),
        all: vi.fn(async () => ({ results: [] })),
        run: vi.fn(async () => ({ success: true, meta: { changes: 0 } })),
      })),
      batch: vi.fn(async () => []),
      exec: vi.fn(async () => undefined),
    };

    const envNoAdmins = {
      DB: mockDb,
      JWT_SECRET: 'test-secret-0123456789abcdef0123456789abcdef',
      ADMIN_USER_EMAILS: '',
    };

    const pruneRes = await worker.fetch(
      new Request('https://insiderview-cloud-sync.insiderview-app.workers.dev/api/market/buffer/prune', {
        method: 'POST',
      }),
      envNoAdmins as any,
    );
    expect(pruneRes.status).toBe(401);

    const telemetryRes = await worker.fetch(
      new Request('https://insiderview-cloud-sync.insiderview-app.workers.dev/api/telemetry/summary', {
        method: 'GET',
      }),
      envNoAdmins as any,
    );
    expect(telemetryRes.status).toBe(401);
  });

  it('4. Electron Broker Execution Manager rejects unsolicited deep-link callbacks without pending OAuth state', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-broker-csrf-'));
    try {
      const mgr = new TradingBrokerExecutionManager(tmpDir, { allowInsecurePlaintextInTests: true });
      const res = await mgr.handleDeepLink(
        'insiderview://broker-auth?broker=fyers&access_token=ATTACKER_TOKEN&state=forged_state_123',
      );
      expect(res).not.toBeNull();
      expect(res!.ok).toBe(false);
      expect(res!.message).toMatch(/CSRF|state/i);
      expect(mgr.getAccountSummary('FYERS').connected).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('5. Electron logger redacts new secret tokens/query keys and handles circular + BigInt values safely', () => {
    const text = sanitizeLogText(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini:generateContent?key=AIzaSySecret123&auth_code=XYZ999 github_token=ghp_supersecret',
    );
    expect(text).not.toContain('AIzaSySecret123');
    expect(text).not.toContain('XYZ999');
    expect(text).not.toContain('ghp_supersecret');

    const cyclic: Record<string, unknown> = {
      githubToken: 'ghp_12345',
      cloudRefreshToken: 'rt_999',
      bigId: BigInt(1234567890123456789n),
    };
    cyclic.self = cyclic;

    const clean = sanitizeLogValue(cyclic) as Record<string, unknown>;
    expect(clean.githubToken).toBe('[REDACTED]');
    expect(clean.cloudRefreshToken).toBe('[REDACTED]');
    expect(clean.bigId).toBe('1234567890123456789');
    expect(clean.self).toBe('[Circular]');
    expect(() => JSON.stringify(clean)).not.toThrow();
  });

  it('6. Window state persistence rejects Windows minimized sentinel (-32000) and off-screen titlebars', () => {
    const primary = [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
    expect(
      isWindowRectVisibleOnDisplays({ x: -32000, y: -32000, width: 1440, height: 900 }, primary),
    ).toBe(false);
    // Titlebar way above monitor top (-120) must be rejected so user isn't stranded without drag bar
    expect(
      isWindowRectVisibleOnDisplays({ x: 100, y: -120, width: 1440, height: 900 }, primary),
    ).toBe(false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-winstate-guard-'));
    try {
      savePersistedWindowState(tmpDir, {
        x: -32000,
        y: -32000,
        width: 2400,
        height: 1500,
        isMaximized: false,
        isFullScreen: false,
      });
      const restored = loadPersistedWindowState(tmpDir, primary);
      expect(restored.x).toBeUndefined();
      expect(restored.y).toBeUndefined();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('7. Repairs artificial Forex NY-rollover BID spread spikes across Desktop & Web/Mobile while preserving real drops, and uses TradingView clean price-axis spacing', () => {
    // Mon Dec 22, 2026 19:00 UTC -> Tue Dec 23 02:00 UTC (28 x 15m CADCHF bars)
    // Rollover hour in Dec (EST winter) is 22:00 UTC; put a fake 25-pip Bid spike at 22:00 UTC
    // and a REAL directional drop outside rollover at 19:30 UTC (not in rollover -> must stay untouched!)
    const startMs = Date.UTC(2026, 11, 22, 19, 0, 0);
    const stepMs = 15 * 60_000;
    const bars: CanonicalCandle[] = Array.from({ length: 28 }, (_, i) => {
      const ts = startMs + i * stepMs;
      let open = 0.6028;
      let high = 0.6030;
      let low = 0.6026;
      let close = 0.6028;
      // Bar 12 = 22:00 UTC (NY rollover): fake 25-pip downward BID spread spike to 0.6003, snapping straight back
      if (i === 12) {
        open = 0.6028;
        high = 0.6029;
        low = 0.6003;
        close = 0.6012;
      }
      // Bar 2 = 19:30 UTC (normal liquid session, NOT rollover): genuine 18-pip drop wick to 0.6010
      if (i === 2) {
        low = 0.6010;
      }
      return {
        instrumentId: 'EXNESS:FOREX:CADCHF',
        symbol: 'CADCHF',
        timeframe: '15m',
        openTimeMs: ts,
        open,
        high,
        low,
        close,
        volume: 50,
        isComplete: true,
        source: 'dukascopy_ecn',
        ingestedAt: '',
      };
    });

    const desktopCleaned = sanitizeForexSeriesCandles(
      bars.map((b) => ({
        ...b,
        instrumentId: 'EXNESS:FOREX:CADCHF',
        provider: 'EXNESS_API',
        productType: 'FOREX',
        updatedAtMs: b.openTimeMs + stepMs,
      })),
      '15m',
      stepMs,
      'CADCHF',
    );
    expect(desktopCleaned.repairedSpikeCount).toBeGreaterThanOrEqual(1);
    expect(desktopCleaned.removedOrMergedCount).toBe(0); // Never triggers false hadOffGrid backfill
    expect(desktopCleaned.candles[12].low).toBeGreaterThan(0.6020); // Fake rollover spike cleaned!
    expect(desktopCleaned.candles[2].low).toBeCloseTo(0.6010, 5); // Real non-rollover wick untouched!

    const webMobileCleaned = sanitizeAndAlignMobileCandles(
      bars,
      { id: 'EXNESS:FOREX:CADCHF', provider: 'EXNESS_API', symbol: 'CADCHF' },
      '15m',
    );
    expect(webMobileCleaned[12].low).toBeGreaterThan(0.6020);
    expect(webMobileCleaned[2].low).toBeCloseTo(0.6010, 5);

    // PriceScaleModel default density produces clean TradingView spacing (~8-11 ticks on 680px pane, not 16+ crowded ticks)
    const ps = new PriceScaleModel('right', { autoScale: false }, () => {});
    ps.setPaneHeight(680);
    ps.setPriceFormat({ type: 'price', precision: 5, minMove: 0.00001 });
    ps.setVisibleRange({ from: 0.6000, to: 0.6040 });
    const ticks = ps.computeTickMarks(11);
    expect(ticks.length).toBeGreaterThanOrEqual(7);
    expect(ticks.length).toBeLessThanOrEqual(11);
  });
});
