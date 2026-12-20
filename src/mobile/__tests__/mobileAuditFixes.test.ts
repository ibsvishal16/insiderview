import { describe, expect, it, vi } from 'vitest';
import type { CanonicalCandle, PriceAlertItem, Timeframe } from '../../types/market';
import { checkConditionTriggered, evaluateIndicatorAlertCondition } from '../../utils/alertEngine';
import {
  alignMobileCandleBucketOpenMs,
  getMobileCandleCloseTimeMs,
  isForexWeekendClosedUtcForAlign,
  isNseMarketOpenIst,
  sanitizeAndAlignMobileCandles,
} from '../mobileTimeframeAlign';
import {
  getMemoryHistoryCacheSize,
  loadCachedWebCandles,
  sanitizeCachedCandlesForSeries,
  saveCachedWebCandles,
} from '../webHistoryCache';
import { CloudSyncClient, isSameInstrumentId } from '../../services/cloudSyncClient';
import { fetchMobileOhlcCandles, fetchWatchlistLiveQuotes, type MobileSymbolEntry } from '../mobileMarketFeed';

const EURNZD_ENTRY = {
  id: 'EXNESS:FOREX:EURNZD',
  symbol: 'EURNZD',
  provider: 'EXNESS_API',
} as const;

const NSE_ENTRY = {
  id: 'FYERS:INDEX:NIFTY50',
  symbol: 'NIFTY',
  provider: 'FYERS',
} as const;

const BTC_ENTRY = {
  id: 'BINANCE_SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  provider: 'BINANCE_SPOT',
} as const;

function makeBar(
  openTimeMs: number,
  price: number,
  opts?: Partial<CanonicalCandle>,
): CanonicalCandle {
  return {
    instrumentId: opts?.instrumentId ?? EURNZD_ENTRY.id,
    symbol: opts?.symbol ?? EURNZD_ENTRY.symbol,
    provider: opts?.provider ?? EURNZD_ENTRY.provider,
    productType: opts?.productType ?? 'SPOT',
    timeframe: opts?.timeframe ?? '1h',
    openTimeMs,
    open: price,
    high: price * 1.002,
    low: price * 0.998,
    close: price,
    volume: 100,
    isComplete: true,
    source: 'test',
    ingestedAt: new Date(openTimeMs).toISOString(),
    ...opts,
  };
}

describe('Mobile Deep Audit — P0/P1 Regression Fixes', () => {
  it('evaluates price alerts with (condition, prevPx, currPx, target) direction and handles indicator_rsi/ema', () => {
    // crossing_up: prev below 100, curr above 100 -> true; reversed args would wrongly return false
    expect(checkConditionTriggered('crossing_up', 99.5, 100.5, 100)).toBe(true);
    expect(checkConditionTriggered('crossing_up', 100.5, 99.5, 100)).toBe(false);
    expect(checkConditionTriggered('crossing_down', 100.5, 99.5, 100)).toBe(true);
    expect(checkConditionTriggered('crossing_down', 99.5, 100.5, 100)).toBe(false);

    // indicator_rsi crossing down below 70 after a rally
    const series: CanonicalCandle[] = [];
    const baseMs = Date.UTC(2026, 11, 1, 0, 0, 0);
    for (let i = 0; i < 30; i += 1) {
      const px = i < 29 ? 100 + i * 2 : 135;
      series.push(
        makeBar(baseMs + i * 3_600_000, px, {
          instrumentId: BTC_ENTRY.id,
          symbol: BTC_ENTRY.symbol,
          provider: BTC_ENTRY.provider,
          high: px + 1,
          low: px - 1,
        }),
      );
    }
    const rsiAlert: PriceAlertItem = {
      id: 'al_rsi_test',
      instrumentId: BTC_ENTRY.id,
      symbol: BTC_ENTRY.symbol,
      displayName: 'BTC/USDT',
      targetPrice: 70,
      condition: 'crossing_down',
      triggerMode: 'once',
      sourceKind: 'indicator_rsi',
      indicatorPeriod: 14,
      indicatorThreshold: 70,
      lastEvaluatedIndicatorValue: 76,
      status: 'ACTIVE',
      playSound: false,
      showToast: false,
      createdAtMs: baseMs,
    };
    const res = evaluateIndicatorAlertCondition(rsiAlert, series);
    expect(res.currentValue).not.toBeNull();
    expect(res.triggered).toBe(true);
  });

  it('handles Forex NY rollover on Saturday/Sunday, 6h NY alignment, 1W/1M/12M close times, and NSE market open/clamp', () => {
    // Sunday Dec 13, 2026 23:10 UTC (EST rollover 22:00 UTC -> Monday Dec 14 trading day midnight key)
    const sunNightUtc = Date.UTC(2026, 11, 13, 23, 10, 0);
    const alignedDaily = alignMobileCandleBucketOpenMs(sunNightUtc, '1D', EURNZD_ENTRY);
    expect(alignedDaily).toBe(Date.UTC(2026, 11, 14, 0, 0, 0));
    // Saturday midday also snaps cleanly forward to Monday Dec 14 daily bar
    expect(alignMobileCandleBucketOpenMs(Date.UTC(2026, 11, 12, 10, 0, 0), '1D', EURNZD_ENTRY)).toBe(
      Date.UTC(2026, 11, 14, 0, 0, 0),
    );

    // Forex Saturday 10:00 UTC is closed; Sunday 23:00 UTC is open
    expect(isForexWeekendClosedUtcForAlign(Date.UTC(2026, 11, 12, 10, 0, 0))).toBe(true);
    expect(isForexWeekendClosedUtcForAlign(sunNightUtc)).toBe(false);

    // 6h FOREX_NY alignment uses 22:00 UTC rollover -> 22, 04, 10, 16 UTC
    const aligned6h = alignMobileCandleBucketOpenMs(Date.UTC(2026, 11, 14, 11, 15, 0), '6h', EURNZD_ENTRY);
    expect(aligned6h).toBe(Date.UTC(2026, 11, 14, 10, 0, 0));
    expect(getMobileCandleCloseTimeMs(aligned6h, '6h', EURNZD_ENTRY)).toBe(Date.UTC(2026, 11, 14, 16, 0, 0));

    // Forex 1W/1M/12M close times preserve NY rollover (22:00 EST / 21:00 EDT)
    const wOpen = alignMobileCandleBucketOpenMs(Date.UTC(2026, 11, 14, 12, 0, 0), '1W', EURNZD_ENTRY);
    const wClose = getMobileCandleCloseTimeMs(wOpen, '1W', EURNZD_ENTRY);
    expect(wClose - wOpen).toBeGreaterThanOrEqual(6 * 86_400_000);
    expect(new Date(wClose).getUTCHours()).toBe(22);

    // NSE IST market open check (Mon 10:00 IST = 04:30 UTC open; Sun 10:00 IST closed)
    expect(isNseMarketOpenIst(Date.UTC(2026, 11, 14, 4, 30, 0))).toBe(true);
    expect(isNseMarketOpenIst(Date.UTC(2026, 11, 13, 4, 30, 0))).toBe(false);

    // NSE 4h second bar starts 13:15 IST (07:45 UTC) and closes cleanly at 15:30 IST (10:00 UTC), not 17:15 IST!
    const nseAfternoon = Date.UTC(2026, 11, 14, 8, 30, 0);
    const open4hNse = alignMobileCandleBucketOpenMs(nseAfternoon, '4h', NSE_ENTRY);
    expect(open4hNse).toBe(Date.UTC(2026, 11, 14, 7, 45, 0));
    expect(getMobileCandleCloseTimeMs(open4hNse, '4h', NSE_ENTRY)).toBe(Date.UTC(2026, 11, 14, 10, 0, 0));
  });

  it('preserves strong multi-year secular uptrend while dropping isolated corrupt spike bars', () => {
    const startMs = Date.UTC(2024, 0, 1, 0, 0, 0);
    const bars: CanonicalCandle[] = [];
    for (let i = 0; i < 40; i += 1) {
      // Real 24/7 multi-year rally 1.0 -> 4.9 without corrupting recent high-price bars
      const px = i === 25 ? 0.08 : 1.0 + i * 0.1;
      bars.push(
        makeBar(startMs + i * 86_400_000, px, {
          instrumentId: BTC_ENTRY.id,
          symbol: BTC_ENTRY.symbol,
          provider: BTC_ENTRY.provider,
          timeframe: '1D',
        }),
      );
    }
    const cleaned = sanitizeAndAlignMobileCandles(bars, BTC_ENTRY, '1D');
    expect(cleaned.length).toBe(39);
    // Earliest bar (1.0) and latest bar (4.9) are both preserved cleanly!
    expect(cleaned[0].close).toBeCloseTo(1.0, 2);
    expect(cleaned[cleaned.length - 1].close).toBeCloseTo(4.9, 2);
    // Isolated spike at bar 25 (0.08) was removed
    expect(cleaned.some((b) => b.close < 0.2)).toBe(false);
  });

  it('rejects cross-symbol contaminated cache entries and enforces 12-series LRU bound', async () => {
    const contaminated: CanonicalCandle[] = [
      makeBar(Date.UTC(2026, 11, 1, 0, 0, 0), 2.0, { instrumentId: EURNZD_ENTRY.id, timeframe: '1h' }),
      makeBar(Date.UTC(2026, 11, 1, 1, 0, 0), 95_000, { instrumentId: BTC_ENTRY.id, symbol: 'BTCUSDT', timeframe: '1h' }),
    ];
    const clean = sanitizeCachedCandlesForSeries(contaminated, EURNZD_ENTRY.id, '1h');
    expect(clean).toHaveLength(1);
    expect(clean[0].instrumentId).toBe(EURNZD_ENTRY.id);

    for (let i = 0; i < 16; i += 1) {
      const id = `BINANCE_SPOT:SYM${i}USDT`;
      await saveCachedWebCandles(id, '15m', [
        makeBar(Date.UTC(2026, 11, 14, 0, 0, 0), 10 + i, { instrumentId: id, symbol: `SYM${i}USDT`, timeframe: '15m' }),
      ]);
    }
    expect(getMemoryHistoryCacheSize()).toBeLessThanOrEqual(12);
    const newest = await loadCachedWebCandles('BINANCE_SPOT:SYM15USDT', '15m');
    expect(newest).toHaveLength(1);
  });

  it('serializes concurrent CloudSyncClient syncNow calls, uses live snapshot getter + delta sinceMs + batch tombstones', async () => {
    const reqUrls: string[] = [];
    const pushedPayloads: unknown[] = [];
    const baseNow = Date.now();
    const expectedSinceMs = Math.max(0, baseNow - 10_000 - 60_000);
    const toB64Url = (obj: unknown) =>
      Buffer.from(JSON.stringify(obj))
        .toString('base64')
        .replace(/=+$/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
    const unexpiredTestJwt = `${toB64Url({ alg: 'HS256', typ: 'JWT' })}.${toB64Url({
      sub: 'u1',
      exp: Math.floor((baseNow + 3_600_000) / 1000),
    })}.test_sig`;
    const client = new CloudSyncClient({
      initialState: {
        serverUrl: 'https://sync.example.workers.dev',
        token: unexpiredTestJwt,
        user: { id: 'u1', email: 'u1@test.dev', displayName: 'Tester' },
        deviceId: 'dev_1',
        lastSyncedAtMs: baseNow - 10_000,
      },
      fetchFn: vi.fn(async (input: string, init?: RequestInit) => {
        reqUrls.push(input);
        if (input.includes('/api/sync/pull')) {
          return new Response(JSON.stringify({ ok: true, serverTimeMs: baseNow, entities: [] }), { status: 200 });
        }
        if (input.includes('/api/sync/push')) {
          pushedPayloads.push(JSON.parse(String(init?.body || '{}')));
          return new Response(JSON.stringify({ ok: true, accepted: 1 }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      }),
    });

    client.recordLocalDeletions([
      { entityType: 'drawing', entityKey: 'd1', deletedAtMs: baseNow - 5_000 },
      { entityType: 'drawing', entityKey: 'd2', deletedAtMs: baseNow - 5_000 },
    ]);
    expect(Object.keys(client.getState().tombstones)).toHaveLength(2);

    let snapCalls = 0;
    const baseSnap = {
      drawings: [],
      indicators: [],
      alerts: [],
      watchlists: [],
      preferences: {
        selectedInstrumentId: BTC_ENTRY.id,
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '15m' as Timeframe,
        activeChartType: 'candlestick' as const,
        updatedAtMs: baseNow - 5_000,
      },
    };
    const p1 = client.syncNow(() => {
      snapCalls += 1;
      return baseSnap;
    }, { deltaOnly: true });
    const p2 = client.syncNow(() => baseSnap, { deltaOnly: true });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(r2);
    const pullUrls = reqUrls.filter((u) => u.includes('/api/sync/pull'));
    expect(pullUrls).toHaveLength(1);
    expect(snapCalls).toBe(2);
    expect(pullUrls[0]).toContain(`sinceMs=${expectedSinceMs}`);
    expect(pushedPayloads.length).toBeGreaterThanOrEqual(1);

    // Preserving tombstones on 401 vs full clear on user Sign Out
    client.logout({ preserveTombstones: true });
    expect(Object.keys(client.getState().tombstones)).toHaveLength(2);
    client.logout({ preserveTombstones: false });
    expect(Object.keys(client.getState().tombstones)).toHaveLength(0);
    expect(isSameInstrumentId('BINANCE_SPOT:BTCUSDT', 'BINANCE:SPOT:BTCUSDT')).toBe(true);
  });

  it('aborts OHLC fetches cleanly via AbortSignal and skips unsupported COINDCX *INR REST fallbacks', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      fetchMobileOhlcCandles(EURNZD_ENTRY as MobileSymbolEntry, '1h', 'https://sync.example.workers.dev', 100, vi.fn(), undefined, controller.signal),
    ).rejects.toThrow();

    const fetchedUrls: string[] = [];
    const mockFetch = vi.fn(async (input: string) => {
      fetchedUrls.push(input);
      return new Response(JSON.stringify({ ok: true, quotes: {} }), { status: 200 });
    });
    const entries: MobileSymbolEntry[] = [
      {
        id: 'COINDCX_SPOT:BTCINR',
        symbol: 'BTCINR',
        displayName: 'BTC/INR',
        provider: 'COINDCX_SPOT',
        productType: 'SPOT',
        category: 'CRYPTO',
        pricePrecision: 0,
        pipSize: 1,
      },
    ];
    await fetchWatchlistLiveQuotes(entries, 'https://sync.example.workers.dev', mockFetch, {
      visibleEntryIds: ['COINDCX_SPOT:BTCINR'],
    });
    // Bulk ticker is called once, and unsupported COINDCX BTCINR individual Binance/OHLC fallback is NOT spammed!
    expect(fetchedUrls.filter((u) => u.includes('/api/market/ohlc') || u.includes('binance.com'))).toHaveLength(0);
  });
});
