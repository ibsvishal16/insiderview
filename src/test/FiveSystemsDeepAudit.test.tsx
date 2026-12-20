import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../store/useAppStore';
import {
  checkBackgroundAlertHit,
  parseProviderAndSymbolForAlert,
} from '../../cloudflare/worker/src/pushNotifications';
import { getSessionKey } from '../components/chart/MultiSessionVolumeProfileOverlay';
import { getMobileVpSessionBucketKey } from '../mobile/MobileVolumeProfileOverlay';
import { DeltaProfileCanvasOverlay } from '../components/chart/DeltaProfileCanvasOverlay';
import { CloudSyncClient, type CloudSyncLocalSnapshot } from '../services/cloudSyncClient';
import { backendClient } from '../services/backend-client';
import { DEFAULT_VDP_SETTINGS, type CanonicalCandle, type Instrument } from '../types/market';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';

function makeValidJwt(expOffsetSec = 3600): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const payload = btoa(
    JSON.stringify({
      sub: 'user_audit_1',
      email: 'audit@insiderview.app',
      exp: Math.floor(Date.now() / 1000) + expOffsetSec,
      iat: Math.floor(Date.now() / 1000),
    }),
  )
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `${header}.${payload}.sig`;
}

function makeEmptySnapshot(): CloudSyncLocalSnapshot {
  return {
    drawings: [],
    indicators: [],
    alerts: [],
    watchlists: [],
    preferences: {
      selectedInstrumentId: 'BINANCE_SPOT:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
      activeTimeframe: '15m',
      activeChartType: 'candlestick',
      updatedAtMs: 1,
    },
  };
}

describe('All 5 Systems Deep Audit — Alerts, Multi-Chart, Scanner, Volume Profile & Cloud Sync', () => {
  beforeEach(() => {
    useAppStore.setState({
      isReplayActive: false,
      alerts: [],
      activeTriggeredAlertToast: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. Alerts Engine: blocks Bar Replay alerts, eliminates NIFTY/BANKNIFTY substring false-fires, enforces repeat cooldown, and routes MCX in Worker Push', () => {
    const store = useAppStore.getState();

    // Add an alert on NIFTY @ 25,000
    store.addPriceAlert({
      id: 'audit-nifty-alert',
      symbol: 'NIFTY',
      instrumentId: 'FYERS:INDEX:NIFTY',
      displayName: 'NIFTY @ 25000',
      targetPrice: 25000,
      condition: 'crossing_up',
      triggerMode: 'once',
      playSound: false,
      showToast: true,
      status: 'ACTIVE',
      lastEvaluatedPrice: 24900,
    });

    // BANKNIFTY at 53,000 must NEVER false-fire the NIFTY alert!
    useAppStore.getState().evaluatePriceAlerts('FYERS:INDEX:BANKNIFTY', 53000);
    expect(useAppStore.getState().alerts[0].status).toBe('ACTIVE');

    // During Bar Replay, even an exact NIFTY crossing must NOT fire live alerts!
    useAppStore.setState({ isReplayActive: true });
    useAppStore.getState().evaluatePriceAlerts('FYERS:INDEX:NIFTY', 25100);
    expect(useAppStore.getState().alerts[0].status).toBe('ACTIVE');

    // Outside Replay, exact NIFTY crossing fires immediately and stamps updatedAtMs for Cloud Sync!
    useAppStore.setState({ isReplayActive: false });
    useAppStore.getState().evaluatePriceAlerts('FYERS:INDEX:NIFTY', 25100);
    expect(useAppStore.getState().alerts[0].status).toBe('TRIGGERED');
    expect(useAppStore.getState().alerts[0].updatedAtMs).toBeGreaterThan(0);

    // Repeat (`every_time`) cooldown prevents rapid intra-minute tick spam
    store.addPriceAlert({
      id: 'audit-repeat-btc',
      symbol: 'BTCUSDT',
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      displayName: 'BTC @ 95000',
      targetPrice: 95000,
      condition: 'crossing',
      triggerMode: 'every_time',
      playSound: false,
      showToast: true,
      status: 'ACTIVE',
      lastEvaluatedPrice: 94950,
    });

    useAppStore.getState().evaluatePriceAlerts('BINANCE_SPOT:BTCUSDT', 95050);
    const firstTriggerAt = useAppStore.getState().alerts.find((a) => a.id === 'audit-repeat-btc')?.triggeredAtMs;
    expect(firstTriggerAt).toBeDefined();

    // Immediate flip back across 95000 within 60s cooldown must NOT re-trigger
    useAppStore.setState({ activeTriggeredAlertToast: null });
    useAppStore.getState().evaluatePriceAlerts('BINANCE_SPOT:BTCUSDT', 94950);
    expect(useAppStore.getState().activeTriggeredAlertToast).toBeNull();

    // Worker Push parser handles MCX cleanly and greater_than does not require crossing
    expect(parseProviderAndSymbolForAlert('MCX:FUTURES:CRUDEOIL', 'CRUDEOIL')).toEqual({
      provider: 'FYERS',
      symbol: 'CRUDEOIL',
    });
    expect(checkBackgroundAlertHit('greater_than', 105, 100, 102)).toBe(true);
    expect(checkBackgroundAlertHit('crossing_up', 105, 100, 102)).toBe(false);
    expect(checkBackgroundAlertHit('crossing_up', 105, 100, 99)).toBe(true);
  });

  it('2. Volume Profile Session Boundaries: Desktop SVP & Mobile VP/TPO honor Forex NY 17:00 rollover and NSE/MCX IST +5:30', () => {
    // 2026-07-08 (EDT = UTC-4, NY 17:00 = 21:00 UTC):
    // 20:30 UTC is BEFORE NY rollover (belongs to July 8 NY session)
    // 21:30 UTC is AFTER NY rollover (belongs to July 9 NY session!)
    const beforeNyRollover = Date.UTC(2026, 6, 8, 20, 30, 0);
    const afterNyRollover = Date.UTC(2026, 6, 8, 21, 30, 0);
    const nextDayMorningUtc = Date.UTC(2026, 6, 9, 10, 0, 0);

    // Desktop SVP Forex NY grouping
    expect(getSessionKey(beforeNyRollover, { isForexNy: true })).not.toBe(
      getSessionKey(afterNyRollover, { isForexNy: true }),
    );
    expect(getSessionKey(afterNyRollover, { isForexNy: true })).toBe(
      getSessionKey(nextDayMorningUtc, { isForexNy: true }),
    );

    // Mobile VP/TPO Forex NY grouping matches identically
    expect(getMobileVpSessionBucketKey(beforeNyRollover, 'day', 'forex_ny')).not.toBe(
      getMobileVpSessionBucketKey(afterNyRollover, 'day', 'forex_ny'),
    );
    expect(getMobileVpSessionBucketKey(afterNyRollover, 'day', 'forex_ny')).toBe(
      getMobileVpSessionBucketKey(nextDayMorningUtc, 'day', 'forex_ny'),
    );

    // NSE / MCX IST (+5:30) boundary: 18:00 UTC = 23:30 IST (same IST day), 19:00 UTC = 00:30 IST (next IST day!)
    const istLateNight = Date.UTC(2026, 6, 8, 18, 0, 0);
    const istNextDay = Date.UTC(2026, 6, 8, 19, 0, 0);
    expect(getSessionKey(istLateNight, { isIndianMarket: true })).not.toBe(
      getSessionKey(istNextDay, { isIndianMarket: true }),
    );
    expect(getMobileVpSessionBucketKey(istLateNight, 'day', 'ist')).not.toBe(
      getMobileVpSessionBucketKey(istNextDay, 'day', 'ist'),
    );
  });

  it('3. Delta Profile Bar Replay Integrity: passes replayCutoffMs as endTimeMs to fetchFootprintClusters so future volume never leaks', async () => {
    const fetchFpSpy = vi.spyOn(backendClient, 'fetchFootprintClusters').mockResolvedValue({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      timeframe: '5m',
      tickSize: 10,
      count: 0,
      candles: [],
      hasData: false,
      historicalFootprintAvailable: false,
      aggressorMethod: 'EXCHANGE_MAKER_FLAG',
      provenance: 'MOCK',
      limitation: '',
      availability: {
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timeframe: '5m',
        hasCapturedFootprint: false,
        capturedCandleCount: 0,
        capturedClusterCount: 0,
        earliestCandleMs: null,
        latestCandleMs: null,
        retentionDays: 30,
        retentionCutoffMs: 0,
        historicalFootprintAvailable: false,
        historicalLimitation: '',
        requestedRangeHasMissingHistory: false,
        recordedGaps: [],
      },
    });

    const baseMs = Date.UTC(2026, 11, 15, 10, 0, 0);
    const candles: CanonicalCandle[] = Array.from({ length: 5 }, (_, i) => ({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '5m',
      openTimeMs: baseMs + i * 300_000,
      open: 95000,
      high: 95200,
      low: 94900,
      close: 95100,
      volume: 100,
      isComplete: true,
      source: 'BINANCE_SPOT',
      ingestedAt: new Date(baseMs + i * 300_000).toISOString(),
    }));

    const inst: Instrument = {
      id: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      displayName: 'BTC/USDT',
      assetCategory: 'CRYPTO',
      productType: 'SPOT',
      dataProvider: 'BINANCE_SPOT',
      baseCurrency: 'BTC',
      quoteCurrency: 'USDT',
      pricePrecision: 2,
      pipSize: 0.01,
      isActive: true,
      feedStatus: 'LIVE',
    };

    const controllerRef = { current: null as CandlestickChartController | null };
    const fpMapRef = { current: new Map() };

    useAppStore.setState({ isReplayActive: true });
    render(
      <DeltaProfileCanvasOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 600, height: 320 }}
        candles={candles}
        footprintCandlesMapRef={fpMapRef}
        instrument={inst}
        settings={{ ...DEFAULT_VDP_SETTINGS, enabled: true }}
        appTheme="dark"
        timeframe="5m"
      />,
    );

    await waitFor(() => {
      expect(fetchFpSpy).toHaveBeenCalled();
    });
    const callArg = fetchFpSpy.mock.calls[0][0];
    expect(callArg.endTimeMs).toBeDefined();
    expect(callArg.endTimeMs!).toBeLessThanOrEqual(candles[candles.length - 1].openTimeMs + 300_000);
  });

  it('4. Cloud Sync Hardening: flushes mid-sync dirty user edits, protects remote tombstones on initial login, and uses 60s clock-skew delta overlap + periodic full sync', async () => {
    const serverTime = Date.now();
    const pullSinceHistory: number[] = [];
    const pushedPayloads: Array<Array<{ entityKey: string; deleted: boolean }>> = [];
    const releaseRef: { fn: (() => void) | null } = { fn: null };

    const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.includes('/api/sync/pull')) {
        const u = new URL(url);
        pullSinceHistory.push(Number(u.searchParams.get('sinceMs') || '0'));
        if (pullSinceHistory.length === 1 && releaseRef.fn === null) {
          await new Promise<void>((resolve) => {
            releaseRef.fn = resolve;
          });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            serverTimeMs: serverTime,
            sinceMs: 0,
            entities: [
              {
                entityType: 'drawing',
                entityKey: 'deleted_on_phone',
                payload: {},
                deleted: true,
                updatedAtMs: serverTime - 5_000,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/sync/push')) {
        const body = JSON.parse(String(init?.body || '{}')) as {
          entities: Array<{ entityKey: string; deleted: boolean }>;
        };
        pushedPayloads.push(body.entities);
        return new Response(
          JSON.stringify({ ok: true, accepted: body.entities.length, serverTimeMs: serverTime }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const client = new CloudSyncClient({
      initialState: {
        serverUrl: 'https://sync.test',
        token: makeValidJwt(3600),
        refreshToken: 'ref_tok',
        user: { id: 'u1', email: 'audit@insiderview.app', displayName: 'Audit' },
        deviceId: 'dev_desktop',
        lastSyncedAtMs: null,
        tombstones: {},
      },
      fetchFn: mockFetch,
    });

    // Local snapshot contains a stale copy of `deleted_on_phone` (older than remote tombstone!)
    let snap: CloudSyncLocalSnapshot = {
      ...makeEmptySnapshot(),
      drawings: [
        {
          id: 'deleted_on_phone',
          tool: 'hline',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          points: [{ timeSec: 1700000000, price: 90000 }],
          color: '#2962FF',
          lineWidth: 2,
          lineStyle: 'solid',
          createdAtMs: serverTime - 20_000,
          updatedAtMs: serverTime - 10_000,
        },
      ],
    };

    // Start read-only initial sync (pauses on first pull)
    const p1 = client.syncNow(() => snap, { deltaOnly: true, skipPushIfClean: true });

    // Wait a microtask so pull is in flight
    await Promise.resolve();
    await Promise.resolve();

    // User draws a brand-new trendline WHILE the read-only pull is still in flight!
    snap = {
      ...snap,
      drawings: [
        ...snap.drawings,
        {
          id: 'new_mid_sync_line',
          tool: 'hline',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          points: [{ timeSec: 1700000100, price: 95000 }],
          color: '#10B981',
          lineWidth: 2,
          lineStyle: 'solid',
          createdAtMs: serverTime,
          updatedAtMs: serverTime,
        },
      ],
    };

    // Trigger dirty write sync mid-flight
    const p2 = client.syncNow(() => snap, { deltaOnly: true, skipPushIfClean: false });

    // Release first pull
    releaseRef.fn?.();
    const [res1, res2] = await Promise.all([p1, p2]);

    // 1. Remote tombstone removed `deleted_on_phone` and it was NEVER resurrected in any push!
    expect(res1.merged.drawings.some((d) => d.id === 'deleted_on_phone')).toBe(false);
    const pushedKeys = pushedPayloads.flat().filter((e) => !e.deleted).map((e) => e.entityKey);
    expect(pushedKeys).not.toContain('deleted_on_phone');

    // 2. Dirty mid-sync drawing WAS flushed by follow-up sync (never dropped!)
    expect(pushedKeys).toContain('new_mid_sync_line');
    expect(res2.pushedCount).toBeGreaterThan(0);

    // 3. Second pull used 60s clock-skew overlap (`serverTime - 60_000`), not 5s!
    expect(pullSinceHistory[1]).toBe(serverTime - 60_000);

    // 4. After 9 consecutive delta pulls, the 10th automatically performs a full `sinceMs=0` reconciliation!
    for (let i = 0; i < 9; i += 1) {
      await client.syncNow(() => snap, { deltaOnly: true, skipPushIfClean: true });
    }
    expect(pullSinceHistory[pullSinceHistory.length - 1]).toBe(0);
  });
});
