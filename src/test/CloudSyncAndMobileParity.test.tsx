// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  WorkerEnv,
} from '../../cloudflare/worker/src/types';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import {
  attachHtfCountdowns,
  buildOfficialMacroSchedule,
  dedupePeriodicBreaksForRender,
  getHtfBucketInfo,
  resolveRelevantCurrenciesForSymbol,
} from '../chart-engine';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import {
  CloudSyncClient,
  extractSyncableChartOverlays,
  hasChartOverlaySettingsDelta,
  mergeIndicatorTemplatesLww,
  type CloudSyncLocalSnapshot,
} from '../services/cloudSyncClient';
import {
  applyMergedCloudSnapshotToDesktopStore,
  buildDesktopSyncSnapshot,
} from '../components/settings/CloudSyncModal';
import { useAppStore } from '../store/useAppStore';
import { MobileChartExtrasOverlay } from '../mobile/MobileChartExtrasOverlay';
import {
  MobileOverlaysPanel,
  MobileTemplatesPanel,
} from '../mobile/app/MobileOverlaysAndTemplatesPanel';
import { MOBILE_DEFAULT_SYMBOLS } from '../mobile/mobileMarketFeed';
import type { CanonicalCandle, ChartSettings, IndicatorTemplate } from '../types/market';

function createInMemoryD1(): D1DatabaseLike {
  const db = new DatabaseSync(':memory:');
  const migrationSql = fs.readFileSync(
    path.resolve(process.cwd(), 'cloudflare/worker/migrations/0001_init.sql'),
    'utf8',
  );
  db.exec(migrationSql);

  const wrapStmt = (sql: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return wrapStmt(sql, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const stmt = db.prepare(sql);
      const row = stmt.get(...(bound as never[])) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName) return (row[colName] as T) ?? null;
      return row as T;
    },
    async all<T = Record<string, unknown>>() {
      const stmt = db.prepare(sql);
      const rows = stmt.all(...(bound as never[])) as T[];
      return { results: rows, success: true };
    },
    async run() {
      const stmt = db.prepare(sql);
      stmt.run(...(bound as never[]));
      return { success: true };
    },
  });

  return {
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
}

function createWorkerFetchBridge(env: WorkerEnv) {
  return async (input: string, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, {
      method: init?.method,
      headers: init?.headers,
      body: init?.body,
    });
    return handleWorkerRequest(req, env);
  };
}

function makeSampleTemplate(overrides: Partial<IndicatorTemplate> = {}): IndicatorTemplate {
  const now = new Date('2026-06-15T10:00:00.000Z').toISOString();
  return {
    id: overrides.id ?? 'ind-tpl-1',
    name: overrides.name ?? 'Swing Orderflow',
    favorite: overrides.favorite ?? false,
    indicators: overrides.indicators ?? [
      {
        id: 'ind_ema_20',
        typeId: 'ema',
        name: 'EMA 20',
        enabled: true,
        params: { period: 20 },
        color: '#38BDF8',
      },
    ],
    overlays: overrides.overlays ?? {
      volumeProfileEnabled: true,
      svpEnabled: false,
      pvpEnabled: false,
      vdpEnabled: false,
      marketProfileEnabled: false,
      volumeBubblesEnabled: false,
      htfCandlesEnabled: true,
      economicNewsEnabled: true,
      periodSeparatorsEnabled: true,
      tradingSessionsEnabled: false,
      showVolume: true,
      htfCandlesMode: 'single',
      htfCandlesCustomTimeframes: '4h',
      periodSeparatorAutoMode: true,
    },
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  };
}

const TEST_PALETTE = {
  bg: '#0B0F19',
  surface: '#111827',
  surfaceAlt: '#1E293B',
  inputBg: '#0F172A',
  border: '#1F2937',
  borderStrong: '#334155',
  text: '#CBD5E1',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#2962FF',
  accentSoft: 'rgba(41,98,255,0.16)',
  accentText: '#60A5FA',
  green: '#089981',
  red: '#F23645',
  legendBg: 'rgba(11,15,25,0.86)',
  dangerText: '#FCA5A5',
  warningText: '#FCD34D',
  infoIcon: '#38BDF8',
};

describe('Cloud Sync Two-Way Indicator Templates & Overlays + Mobile Parity', () => {
  beforeEach(() => {
    try {
      window.localStorage?.clear?.();
    } catch {
      // ignore in non-DOM runtimes
    }
  });

  it('syncs indicatorTemplates (create, merge, favorite, delete tombstone) and chartOverlays end-to-end across Desktop and Mobile via real Worker + D1', async () => {
    const env: WorkerEnv = {
      DB: createInMemoryD1(),
      JWT_SECRET: 'cloud-sync-templates-overlays-test-secret-256bit',
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
    };
    const workerFetch = createWorkerFetchBridge(env);

    const desktopClient = new CloudSyncClient({
      initialState: { serverUrl: 'https://sync.test', deviceId: 'dev_desktop_1' },
      fetchFn: workerFetch,
    });
    const mobileClient = new CloudSyncClient({
      initialState: { serverUrl: 'https://sync.test', deviceId: 'dev_mobile_1' },
      fetchFn: workerFetch,
    });

    await desktopClient.register('parity@insiderview.app', 'StrongPass#2026', 'Parity Trader');
    await mobileClient.login('parity@insiderview.app', 'StrongPass#2026');

    const t1 = Date.now() - 120_000;
    const deskTpl = makeSampleTemplate({
      id: 'tpl_desk_swing',
      name: 'Desktop Swing Pro',
      createdAt: new Date(t1).toISOString(),
      updatedAt: new Date(t1).toISOString(),
    });

    const deskSnap1: CloudSyncLocalSnapshot = {
      drawings: [],
      indicators: [],
      alerts: [],
      watchlists: [],
      preferences: {
        selectedInstrumentId: 'BINANCE_SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '15m',
        activeChartType: 'candlestick',
        updatedAtMs: t1,
      },
      indicatorTemplates: {
        templates: [deskTpl],
        deletedIds: {},
        updatedAtMs: t1,
      },
      chartOverlays: {
        overlays: extractSyncableChartOverlays({
          ...DEFAULT_CHART_SETTINGS,
          showPeriodSeparators: true,
          showPrevDayHighLow: true,
          showHtfCandles: true,
          htfCandlesMode: 'single',
          htfCandlesCustomTimeframes: '1D',
          eventsShowEconomic: true,
        }),
        updatedAtMs: t1,
      },
    };

    const deskPush = await desktopClient.syncNow(deskSnap1);
    expect(deskPush.pushedCount).toBeGreaterThanOrEqual(2);

    // 1. Mobile pulls empty local state -> receives Desktop template + overlays
    const mobileEmpty: CloudSyncLocalSnapshot = {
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
    const mobPull1 = await mobileClient.syncNow(mobileEmpty);
    expect(mobPull1.merged.indicatorTemplates?.templates).toHaveLength(1);
    expect(mobPull1.merged.indicatorTemplates?.templates[0].name).toBe('Desktop Swing Pro');
    expect(mobPull1.merged.chartOverlays?.overlays.showHtfCandles).toBe(true);
    expect(mobPull1.merged.chartOverlays?.overlays.htfCandlesCustomTimeframes).toBe('1D');
    expect(mobPull1.merged.chartOverlays?.overlays.eventsShowEconomic).toBe(true);
    expect(mobPull1.merged.chartOverlays?.overlays.showPrevDayHighLow).toBe(true);

    // 2. Mobile creates a second template, deletes Desktop's first template (tombstone), and switches HTF to 4h
    const t2 = t1 + 60_000;
    const mobTpl = makeSampleTemplate({
      id: 'tpl_mobile_scalp',
      name: 'Mobile Scalp',
      favorite: true,
      updatedAt: new Date(t2).toISOString(),
    });
    const mobSnap2: CloudSyncLocalSnapshot = {
      ...mobPull1.merged,
      indicatorTemplates: {
        templates: [mobTpl],
        deletedIds: { tpl_desk_swing: t2 },
        updatedAtMs: t2,
      },
      chartOverlays: {
        overlays: {
          ...(mobPull1.merged.chartOverlays?.overlays ?? {}),
          htfCandlesCustomTimeframes: '4h',
          eventsShowEconomic: false,
        },
        updatedAtMs: t2,
      },
    };
    await mobileClient.syncNow(mobSnap2);

    // 3. Desktop syncs back -> receives Mobile Scalp, drops tombstoned Desktop Swing Pro, gets HTF 4h + News OFF
    const deskPull2 = await desktopClient.syncNow(deskSnap1);
    expect(deskPull2.merged.indicatorTemplates?.templates.map((t) => t.id)).toEqual(['tpl_mobile_scalp']);
    expect(deskPull2.merged.indicatorTemplates?.templates[0].favorite).toBe(true);
    expect(deskPull2.merged.chartOverlays?.overlays.htfCandlesCustomTimeframes).toBe('4h');
    expect(deskPull2.merged.chartOverlays?.overlays.eventsShowEconomic).toBe(false);
  });

  it('merges concurrent local + remote templates deterministically and detects overlay deltas cleanly', () => {
    const a = makeSampleTemplate({ id: 'a', name: 'A', updatedAt: '2026-06-15T10:00:00.000Z' });
    const b = makeSampleTemplate({ id: 'b', name: 'B', favorite: true, updatedAt: '2026-06-15T11:00:00.000Z' });
    const merged = mergeIndicatorTemplatesLww([a], [b], {}, {}, Date.parse('2026-06-16T00:00:00.000Z'));
    expect(merged.templates.map((t) => t.id)).toEqual(['b', 'a']);

    expect(
      hasChartOverlaySettingsDelta(DEFAULT_CHART_SETTINGS, {
        ...DEFAULT_CHART_SETTINGS,
        showHtfCandles: !DEFAULT_CHART_SETTINGS.showHtfCandles,
      }),
    ).toBe(true);
    expect(
      hasChartOverlaySettingsDelta(DEFAULT_CHART_SETTINGS, {
        ...DEFAULT_CHART_SETTINGS,
        scaleTextSize: 15,
      }),
    ).toBe(false);
  });

  it('roundtrips Desktop store indicatorTemplates and chartOverlays through buildDesktopSyncSnapshot and applyMergedCloudSnapshotToDesktopStore', () => {
    useAppStore.setState({
      indicatorTemplates: [],
      indicatorTemplatesUpdatedAtMs: 0,
      indicatorTemplateDeletedIds: {},
      chartOverlaysUpdatedAtMs: 0,
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    });

    const saved = useAppStore.getState().saveIndicatorTemplate('Desk Cloud Test');
    expect(saved).not.toBeNull();
    useAppStore.getState().updateChartSettings({
      showHtfCandles: true,
      htfCandlesCustomTimeframes: '1W',
      eventsShowEconomic: true,
    });

    const snap = buildDesktopSyncSnapshot();
    expect(snap.indicatorTemplates?.templates.some((t) => t.name === 'Desk Cloud Test')).toBe(true);
    expect(snap.chartOverlays?.overlays.htfCandlesCustomTimeframes).toBe('1W');
    expect(snap.chartOverlays?.overlays.eventsShowEconomic).toBe(true);

    // Apply newer remote snapshot from Mobile
    const futureTs = Date.now() + 30_000;
    const remoteTpl = makeSampleTemplate({
      id: 'tpl_from_mobile',
      name: 'From Mobile',
      updatedAt: new Date(futureTs).toISOString(),
    });
    const mutated = applyMergedCloudSnapshotToDesktopStore({
      ...snap,
      indicatorTemplates: {
        templates: [remoteTpl],
        deletedIds: {},
        updatedAtMs: futureTs,
      },
      chartOverlays: {
        overlays: {
          showHtfCandles: true,
          htfCandlesCustomTimeframes: '1h',
          showPeriodSeparators: true,
          showPrevDayHighLow: true,
        },
        updatedAtMs: futureTs,
      },
    });
    expect(mutated).toBe(true);
    const st = useAppStore.getState();
    expect(st.indicatorTemplates.map((t) => t.name)).toEqual(['From Mobile']);
    expect(st.chartSettings.htfCandlesCustomTimeframes).toBe('1h');
    expect(st.chartSettings.showPrevDayHighLow).toBe(true);
  });

  it('renders MobileChartExtrasOverlay with Period Separators, HTF Candles, and Economic News Markers + interactive detail cards', () => {
    // Anchor candles across two UTC days covering an official FOMC date (2026-06-17 18:00 UTC)
    const startMs = Date.UTC(2026, 5, 16, 0, 0, 0);
    const candles: CanonicalCandle[] = [];
    for (let i = 0; i < 48; i += 1) {
      const openTimeMs = startMs + i * 3_600_000;
      const base = 65000 + i * 40;
      candles.push({
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE_SPOT:BTCUSDT',
        timeframe: '1h',
        openTimeMs,
        open: base,
        high: base + 120,
        low: base - 80,
        close: base + 55,
        volume: 100 + i * 5,
        isComplete: i < 47,
        source: 'LIVE_WS',
        ingestedAt: new Date(openTimeMs).toISOString(),
      });
    }

    const firstSec = Math.floor(candles[0].openTimeMs / 1000);
    const lastSec = Math.floor(candles[candles.length - 1].openTimeMs / 1000);
    const spanSec = Math.max(1, lastSec - firstSec);

    const mockController = {
      getPlotAreaBounds: () => ({ left: 0, top: 0, width: 380, height: 320 }),
      getVisibleLogicalRange: () => ({ from: 0, to: candles.length - 1 }),
      timeToCoordinate: (sec: number) => ((sec - firstSec) / spanSec) * 340 + 16,
      priceToCoordinate: (price: number) => 280 - ((price - 64800) / 2600) * 240,
      subscribeAfterPaint: () => () => {},
      hasAfterPaintSupport: () => true,
      subscribeVisibleRangeChange: () => () => {},
    } as unknown as CandlestickChartController;

    const settings: ChartSettings = {
      ...DEFAULT_CHART_SETTINGS,
      showPeriodSeparators: true,
      periodSeparatorAutoMode: false,
      showDayVertical: true,
      showDayHorizontal: true,
      showPrevDayHighLow: true,
      showHtfCandles: true,
      htfCandlesMode: 'single',
      htfCandlesCustomTimeframes: '4h',
      htfCandlesCount: 2,
      eventsShowEconomic: true,
      economicNewsImpactFilter: 'high',
      economicNewsCurrencyScope: 'all_major',
      economicNewsShowPast: true,
      eventsMarkersVisible: true,
    };

    render(
      <MobileChartExtrasOverlay
        controller={mockController}
        candles={candles}
        timeframe="1h"
        activeSymbol={MOBILE_DEFAULT_SYMBOLS[0]}
        chartSettings={settings}
        cloudWorkerUrl="https://sync.test"
        isLight={true}
        isOnline={false}
      />,
    );

    expect(screen.getByTestId('mobile-chart-extras-overlay')).toBeTruthy();
    expect(screen.getByTestId('mobile-htf-candles-group')).toBeTruthy();
    expect(screen.getByTestId('mobile-htf-col-4h')).toBeTruthy();
    expect(screen.getByTestId('mobile-economic-news-strip')).toBeTruthy();

    // Tap first Economic News marker -> opens detail card cleanly
    const newsBtns = screen.getAllByTestId(/^mobile-news-marker-/);
    expect(newsBtns.length).toBeGreaterThan(0);
    fireEvent.click(newsBtns[0]);
    expect(screen.getByTestId('mobile-news-detail-card')).toBeTruthy();
  });

  it('supports MobileOverlaysPanel toggles and MobileTemplatesPanel save/apply/favorite/delete with zero Quick Presets', () => {
    const onUpdateSettings = vi.fn();
    render(
      <MobileOverlaysPanel
        chartSettings={{ ...DEFAULT_CHART_SETTINGS }}
        onUpdateChartSettings={onUpdateSettings}
        P={TEST_PALETTE}
        isLight={false}
      />,
    );

    expect(screen.queryByTestId('mobile-sep-preset-intraday')).toBeNull();
    expect(screen.queryByTestId('mobile-sep-preset-auto')).toBeNull();

    fireEvent.click(screen.getByTestId('mobile-sep-v-do'));
    expect(onUpdateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        showPeriodSeparators: true,
        periodSeparatorAutoMode: false,
      }),
    );

    fireEvent.click(screen.getByTestId('mobile-sep-break-day'));
    expect(onUpdateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        showDayBreak: true,
        periodSeparatorAutoMode: false,
      }),
    );

    fireEvent.click(screen.getByTestId('mobile-htf-tf-1D'));
    expect(onUpdateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        showHtfCandles: true,
        htfCandlesMode: 'single',
        htfCandlesCustomTimeframes: '1D',
      }),
    );

    fireEvent.click(screen.getByTestId('mobile-toggle-economic-news'));
    expect(onUpdateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        eventsShowEconomic: true,
      }),
    );

    // Templates panel: Save, Apply, Favorite, Delete, and zero Quick Presets
    const onSave = vi.fn();
    const onApply = vi.fn();
    const onFav = vi.fn();
    const onDel = vi.fn();
    const tpl = makeSampleTemplate({ id: 'tpl_x', name: 'My Clean Setup' });

    const { container } = render(
      <MobileTemplatesPanel
        templates={[tpl]}
        activeTemplateId={null}
        cloudSynced={true}
        onSaveTemplate={onSave}
        onApplyTemplate={onApply}
        onToggleFavorite={onFav}
        onDeleteTemplate={onDel}
        P={TEST_PALETTE}
        isLight={true}
      />,
    );

    expect(container.textContent).not.toMatch(/Quick Presets/i);
    expect(container.textContent).toMatch(/Cloud Synced/i);

    act(() => {
      fireEvent.change(screen.getByTestId('mobile-template-name-input'), {
        target: { value: 'London Open' },
      });
    });
    fireEvent.click(screen.getByTestId('mobile-template-save-btn'));
    expect(onSave).toHaveBeenCalledWith('London Open');

    fireEvent.click(screen.getByTestId('mobile-template-apply-tpl_x'));
    expect(onApply).toHaveBeenCalledWith('tpl_x');

    fireEvent.click(screen.getByTestId('mobile-template-fav-tpl_x'));
    expect(onFav).toHaveBeenCalledWith('tpl_x');

    fireEvent.click(screen.getByTestId('mobile-template-del-tpl_x'));
    expect(onDel).toHaveBeenCalledWith('tpl_x');
  });

  it('verifies Audits 1-6 fixes: NSE IST 09:15 HTF buckets, countdown attach, break X dedupe, EU/UK DST ECB/BOE & regional index currencies', () => {
    // 1. NSE IST 1h & 30m align to 09:15 IST (03:45 UTC) rather than :00 UTC (:30 IST)
    const nse0930IstUtcMs = Date.UTC(2026, 5, 15, 4, 0, 0); // 09:30 IST
    const nse0915IstUtcMs = Date.UTC(2026, 5, 15, 3, 45, 0); // 09:15 IST
    const h1 = getHtfBucketInfo(nse0930IstUtcMs, '1h', 'INDIA_IST');
    expect(h1.bucketStartMs).toBe(nse0915IstUtcMs);
    const m30 = getHtfBucketInfo(nse0930IstUtcMs, '30m', 'INDIA_IST');
    expect(m30.bucketStartMs).toBe(nse0915IstUtcMs);

    // 2. attachHtfCountdowns updates countdown string without recomputing candles
    const updated = attachHtfCountdowns(
      [
        {
          timeframe: '1h',
          label: '1H',
          candles: [
            {
              timeframe: '1h',
              bucketKey: '1h:1',
              openTimeMs: Date.UTC(2026, 5, 15, 10, 0, 0),
              open: 100,
              high: 110,
              low: 95,
              close: 105,
              volume: 50,
              isBullish: true,
              isCurrent: true,
              changePct: 5,
              source: 'resampled',
            },
          ],
          countdownText: null,
        },
      ],
      {
        marketContext: 'CRYPTO_UTC',
        showTimer: true,
        isReplayActive: false,
        nowMs: Date.UTC(2026, 5, 15, 10, 45, 0),
      },
    );
    expect(updated[0].countdownText).toBe('00:15:00');

    // 3. dedupePeriodicBreaksForRender collapses coincident X keeping highest tier and drops separator collisions
    const deduped = dedupePeriodicBreaksForRender(
      [
        { id: 'd1', timeSec: 100, timeMs: 100000, x: 50.5, kind: 'day', color: '#f00', strokeWidth: 1, dashArray: '' },
        { id: 'w1', timeSec: 100, timeMs: 100000, x: 50.5, kind: 'week', color: '#0f0', strokeWidth: 1, dashArray: '' },
        { id: 'd2', timeSec: 200, timeMs: 200000, x: 120.5, kind: 'day', color: '#f00', strokeWidth: 1, dashArray: '' },
      ],
      [120.5],
    );
    expect(deduped).toHaveLength(1);
    expect(deduped[0].kind).toBe('week');

    // 4. EU/UK DST accuracy for ECB (winter = 13:15 UTC, summer = 12:15 UTC) + regional index currency detection
    const winterEcb = buildOfficialMacroSchedule(Date.UTC(2026, 1, 1), Date.UTC(2026, 1, 10)).find(
      (e) => e.shortTitle === 'ECB Rate',
    );
    expect(winterEcb).toBeDefined();
    expect(new Date(winterEcb!.timeMs).getUTCHours()).toBe(13);
    expect(new Date(winterEcb!.timeMs).getUTCMinutes()).toBe(15);

    const summerEcb = buildOfficialMacroSchedule(Date.UTC(2026, 5, 1), Date.UTC(2026, 5, 20)).find(
      (e) => e.shortTitle === 'ECB Rate',
    );
    expect(summerEcb).toBeDefined();
    expect(new Date(summerEcb!.timeMs).getUTCHours()).toBe(12);

    expect(resolveRelevantCurrenciesForSymbol('DE40').has('EUR')).toBe(true);
    expect(resolveRelevantCurrenciesForSymbol('UK100').has('GBP')).toBe(true);
    expect(resolveRelevantCurrenciesForSymbol('JP225').has('JPY')).toBe(true);
  });

  it('syncs favoriteTimeframes (including empty []) and customTimeframes across Desktop systems & Mobile without cross-overwriting', async () => {
    const env: WorkerEnv = {
      DB: createInMemoryD1(),
      JWT_SECRET: 'test-jwt-secret-key-for-timeframes-123456',
      JWT_ISSUER: 'insiderview-cloud',
      ALLOWED_ORIGINS: '*',
    };
    const workerFetch = createWorkerFetchBridge(env);

    const systemA = new CloudSyncClient({
      initialState: { serverUrl: 'https://sync.test', deviceId: 'tf_sys_a' },
      fetchFn: workerFetch,
    });
    const systemB = new CloudSyncClient({
      initialState: { serverUrl: 'https://sync.test', deviceId: 'tf_sys_b' },
      fetchFn: workerFetch,
    });
    const mobile = new CloudSyncClient({
      initialState: { serverUrl: 'https://sync.test', deviceId: 'tf_mob_1' },
      fetchFn: workerFetch,
    });

    await systemA.register('tf@insiderview.app', 'StrongPass123!', 'Trader');
    await systemB.login('tf@insiderview.app', 'StrongPass123!');
    await mobile.login('tf@insiderview.app', 'StrongPass123!');

    // 1. System A unstars ALL favorite timeframes (favoriteTimeframes = []) and removes custom 23h
    useAppStore.setState({
      favoriteTimeframes: ['15m', '23h'],
      favoriteTimeframesUpdatedAtMs: 0,
      customTimeframes: ['23h'],
      customTimeframesUpdatedAtMs: 0,
    });
    useAppStore.getState().removeCustomTimeframe('23h');
    useAppStore.getState().toggleFavoriteTimeframe('15m');
    expect(useAppStore.getState().favoriteTimeframes).toEqual([]);
    expect(useAppStore.getState().customTimeframes).toEqual([]);

    const snapA = buildDesktopSyncSnapshot();
    expect(snapA.timeframePrefs?.favoriteTimeframes).toEqual([]);
    expect(snapA.timeframePrefs?.customTimeframes).toEqual([]);
    await systemA.syncNow(() => snapA);

    // 2. System B starts with default favorite timeframes (updatedAtMs = 0) and pulls from cloud -> cleared to []
    useAppStore.setState({
      favoriteTimeframes: ['1m', '15m', '1h', '4h', '1D'],
      favoriteTimeframesUpdatedAtMs: 0,
      customTimeframes: ['23h'],
      customTimeframesUpdatedAtMs: 0,
    });
    const pullB = await systemB.syncNow(() => buildDesktopSyncSnapshot());
    const mutatedB = applyMergedCloudSnapshotToDesktopStore(pullB.merged);
    expect(mutatedB).toBe(true);
    expect(useAppStore.getState().favoriteTimeframes).toEqual([]);
    expect(useAppStore.getState().customTimeframes).toEqual([]);

    // 3. Mobile adds custom timeframe '3h' (does NOT touch favoriteTimeframes)
    const mobileTs = Date.now() + 5_000;
    const mobileSnap: CloudSyncLocalSnapshot = {
      drawings: [],
      indicators: [],
      alerts: [],
      watchlists: [],
      preferences: {
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '15m',
        activeChartType: 'candlestick',
        updatedAtMs: 1,
      },
      timeframePrefs: {
        customTimeframes: ['3h'],
        customTimeframesUpdatedAtMs: mobileTs,
      },
    };
    await mobile.syncNow(() => mobileSnap);

    // 4. System B pulls again -> gets customTimeframes ['3h'] while favoriteTimeframes stays cleanly []!
    const pullB2 = await systemB.syncNow(() => buildDesktopSyncSnapshot());
    applyMergedCloudSnapshotToDesktopStore(pullB2.merged);
    expect(useAppStore.getState().customTimeframes).toEqual(['3h']);
    expect(useAppStore.getState().favoriteTimeframes).toEqual([]);
  });
});
