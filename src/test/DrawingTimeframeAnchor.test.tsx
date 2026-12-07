import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import { getDefaultDrawingStyleForTool } from '../chart-engine/drawing-tools';
import { backendClient } from '../services/backend-client';
import {
  DEFAULT_INDICATORS,
  DEFAULT_WORKSPACE_LAYOUT,
  sanitizeUserDrawings,
  useAppStore,
} from '../store/useAppStore';
import type { CanonicalCandle, Instrument } from '../types/market';

const ETH_INSTRUMENT: Instrument = {
  id: 'BINANCE:SPOT:ETHUSDT',
  symbol: 'ETHUSDT',
  displayName: 'Ethereum / Tether (Spot)',
  assetCategory: 'CRYPTO',
  baseCurrency: 'ETH',
  quoteCurrency: 'USDT',
  dataProvider: 'BINANCE',
  productType: 'SPOT',
  providerSymbol: 'ETHUSDT',
  providerPair: 'B-ETH_USDT',
  pipSize: 0.01,
  pricePrecision: 2,
  quantityPrecision: 5,
  isActive: true,
  feedStatus: 'DISCOVERED_ACTIVE',
};

function makeDailyCandles(startMs: number, count: number): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  let price = 1850;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.25) * 28;
    const open = price;
    const close = Number((1860 + wave + (i % 7) * 4).toFixed(2));
    out.push({
      instrumentId: ETH_INSTRUMENT.id,
      symbol: ETH_INSTRUMENT.symbol,
      timeframe: '1D',
      openTimeMs: startMs + i * 86_400_000,
      open,
      high: Math.max(open, close) + 18,
      low: Math.min(open, close) - 16,
      close,
      volume: 1000 + i * 10,
      isComplete: true,
      source: 'BINANCE_SPOT_REST',
      ingestedAt: new Date(startMs).toISOString(),
    });
    price = close;
  }
  return out;
}

function aggregateDailyToWeekly(daily: CanonicalCandle[]): CanonicalCandle[] {
  const buckets = new Map<number, CanonicalCandle[]>();
  for (const c of daily) {
    const d = new Date(c.openTimeMs);
    const dayFromMon = (d.getUTCDay() + 6) % 7;
    const monMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dayFromMon);
    const arr = buckets.get(monMs) ?? [];
    arr.push(c);
    buckets.set(monMs, arr);
  }
  return Array.from(buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([monMs, group]) => ({
      instrumentId: ETH_INSTRUMENT.id,
      symbol: ETH_INSTRUMENT.symbol,
      timeframe: '1W',
      openTimeMs: monMs,
      open: group[0].open,
      high: Math.max(...group.map((g) => g.high)),
      low: Math.min(...group.map((g) => g.low)),
      close: group[group.length - 1].close,
      volume: group.reduce((sum, g) => sum + g.volume, 0),
      isComplete: true,
      source: 'LOCAL_AGGREGATION',
      ingestedAt: group[group.length - 1].ingestedAt,
    }));
}

function aggregateDailyToMonthly(daily: CanonicalCandle[]): CanonicalCandle[] {
  const buckets = new Map<number, CanonicalCandle[]>();
  for (const c of daily) {
    const d = new Date(c.openTimeMs);
    const monthMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const arr = buckets.get(monthMs) ?? [];
    arr.push(c);
    buckets.set(monthMs, arr);
  }
  return Array.from(buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([monthMs, group]) => ({
      instrumentId: ETH_INSTRUMENT.id,
      symbol: ETH_INSTRUMENT.symbol,
      timeframe: '1M',
      openTimeMs: monthMs,
      open: group[0].open,
      high: Math.max(...group.map((g) => g.high)),
      low: Math.min(...group.map((g) => g.low)),
      close: group[group.length - 1].close,
      volume: group.reduce((sum, g) => sum + g.volume, 0),
      isComplete: true,
      source: 'LOCAL_AGGREGATION',
      ingestedAt: group[group.length - 1].ingestedAt,
    }));
}

// 480 daily candles starting 2025-07-20 through 2026-11-11
const DAILY_CANDLES = makeDailyCandles(Date.UTC(2025, 6, 20), 480);
const WEEKLY_CANDLES = aggregateDailyToWeekly(DAILY_CANDLES);
const MONTHLY_CANDLES = aggregateDailyToMonthly(DAILY_CANDLES);

function createSizedContainer(width = 960, height = 520): HTMLDivElement {
  const container = document.createElement('div');
  Object.defineProperty(container, 'clientWidth', { value: width, configurable: true });
  Object.defineProperty(container, 'clientHeight', { value: height, configurable: true });
  return container;
}

describe('Drawing Rectangle Timeframe Anchor Stability', () => {
  beforeEach(() => {
    backendClient.invalidateCache();
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    useAppStore.setState({
      connectionState: 'CONNECTED',
      instruments: [ETH_INSTRUMENT],
      selectedInstrumentId: ETH_INSTRUMENT.id,
      selectedSymbol: ETH_INSTRUMENT.symbol,
      activeTimeframe: '1D',
      activeChartType: 'candlestick',
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
      indicators: [...DEFAULT_INDICATORS],
      workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
      drawings: [],
      drawingToolDefaults: {},
      drawingTemplates: [],
      selectedDrawingId: null,
      activeDrawingTool: 'crosshair',
      drawingsLocked: false,
      drawingsHidden: false,
      candles: DAILY_CANDLES,
      candleCoverage: null,
      dataGaps: [],
    });
  });

  it('preserves mid-week 1D demand-zone rectangle X coordinates on 1W without collapsing to left chart edge (x=0)', async () => {
    const controller = new CandlestickChartController({
      container: createSizedContainer(),
      pricePrecision: 2,
      pipSize: 0.01,
    });

    // Anchor A: Thu 2026-10-15 (mid-week, not Monday) -> Mon 2026-10-19 (exact 1W bar)
    // Before the fix, Thu fell between Weekly Mondays, fractional logicalToCoordinate returned 0,
    // stretching the rectangle horizontally backward from Mon Oct 19 all the way to x = 0!
    const thuSec = Math.floor(Date.UTC(2026, 9, 15) / 1000);
    const monOct12Sec = Math.floor(Date.UTC(2026, 9, 12) / 1000);
    const monOct19Sec = Math.floor(Date.UTC(2026, 9, 19) / 1000);
    const zoneLow = 1845;
    const zoneHigh = 1895;

    controller.setCandles(DAILY_CANDLES, { pricePrecision: 2, pipSize: 0.01 });
    await new Promise((r) => setTimeout(r, 40));

    const p0Daily = controller.pointToCoordinate(thuSec, zoneLow);
    const p1Daily = controller.pointToCoordinate(monOct19Sec, zoneHigh);
    expect(p0Daily).not.toBeNull();
    expect(p1Daily).not.toBeNull();
    expect(p1Daily!.x).toBeGreaterThan(p0Daily!.x);

    // Switch controller dataset to Weekly (1W)
    controller.setCandles(WEEKLY_CANDLES, { pricePrecision: 2, pipSize: 0.01 });
    await new Promise((r) => setTimeout(r, 40));

    const pMon12 = controller.pointToCoordinate(monOct12Sec, zoneLow)!;
    const p0Weekly = controller.pointToCoordinate(thuSec, zoneLow)!;
    const p1Weekly = controller.pointToCoordinate(monOct19Sec, zoneHigh)!;
    expect(pMon12).not.toBeNull();
    expect(p0Weekly).not.toBeNull();
    expect(p1Weekly).not.toBeNull();

    // Must NOT collapse to x = 0 or extend left of Mon Oct 12!
    expect(p0Weekly.x).toBeGreaterThan(pMon12.x);
    expect(p0Weekly.x).toBeLessThan(p1Weekly.x);
    // Thursday is 3/7 of the way from Monday Oct 12 to Monday Oct 19
    const expectedWeeklyX0 = pMon12.x + (3 / 7) * (p1Weekly.x - pMon12.x);
    expect(Math.abs(p0Weekly.x - expectedWeeklyX0)).toBeLessThan(0.5);

    // Switch back to 1D -> exact same pixel relationship
    controller.setCandles(DAILY_CANDLES, { pricePrecision: 2, pipSize: 0.01 });
    await new Promise((r) => setTimeout(r, 40));
    const p0DailyAfter = controller.pointToCoordinate(thuSec, zoneLow)!;
    const p1DailyAfter = controller.pointToCoordinate(monOct19Sec, zoneHigh)!;
    expect(p1DailyAfter.x - p0DailyAfter.x).toBeCloseTo(p1Daily!.x - p0Daily!.x, 1);

    controller.destroy();
  });

  it('accurately projects Sunday/future right-margin anchors across 1D -> 1W -> 1M -> 1D and preserves historical negative offsets', async () => {
    const controller = new CandlestickChartController({
      container: createSizedContainer(),
      pricePrecision: 2,
      pipSize: 0.01,
    });

    // Sunday 2026-08-16 + Future Friday 2026-11-20 (9 days past last 1D bar 2026-11-11)
    const sunAug16Sec = Math.floor(Date.UTC(2026, 7, 16) / 1000);
    const futureFriNov20Sec = Math.floor(Date.UTC(2026, 10, 20) / 1000);
    const monAug10Sec = Math.floor(Date.UTC(2026, 7, 10) / 1000);
    const monAug17Sec = Math.floor(Date.UTC(2026, 7, 17) / 1000);
    const monNov09Sec = Math.floor(Date.UTC(2026, 10, 9) / 1000);

    // 1W projection
    controller.setCandles(WEEKLY_CANDLES, { pricePrecision: 2, pipSize: 0.01 });
    await new Promise((r) => setTimeout(r, 40));

    const xMonAug10 = controller.pointToCoordinate(monAug10Sec, 1870)!.x;
    const xMonAug17 = controller.pointToCoordinate(monAug17Sec, 1870)!.x;
    const xSunAug16 = controller.pointToCoordinate(sunAug16Sec, 1870)!.x;
    const xMonNov09 = controller.pointToCoordinate(monNov09Sec, 1940)!.x;
    const xFutureNov20 = controller.pointToCoordinate(futureFriNov20Sec, 1940)!.x;

    // Aug 16 is 6/7 between Aug 10 and Aug 17
    expect(xSunAug16).toBeGreaterThan(xMonAug10);
    expect(xSunAug16).toBeLessThan(xMonAug17);
    expect(Math.abs(xSunAug16 - (xMonAug10 + (6 / 7) * (xMonAug17 - xMonAug10)))).toBeLessThan(0.5);

    // Nov 20 is 11/7 weekly bars right of Nov 09 (latest 1W bar)
    const barSpacingW = controller.getBarSpacing();
    expect(xFutureNov20).toBeGreaterThan(xMonNov09);
    expect(Math.abs(xFutureNov20 - (xMonNov09 + (11 / 7) * barSpacingW))).toBeLessThan(1.0);

    // 1M projection (August has 31 days; November has 30 days)
    controller.setCandles(MONTHLY_CANDLES, { pricePrecision: 2, pipSize: 0.01 });
    await new Promise((r) => setTimeout(r, 40));

    const aug1Sec = Math.floor(Date.UTC(2026, 7, 1) / 1000);
    const sep1Sec = Math.floor(Date.UTC(2026, 8, 1) / 1000);
    const nov1Sec = Math.floor(Date.UTC(2026, 10, 1) / 1000);
    const xAug1M = controller.pointToCoordinate(aug1Sec, 1870)!.x;
    const xSep1M = controller.pointToCoordinate(sep1Sec, 1870)!.x;
    const xSunAug16M = controller.pointToCoordinate(sunAug16Sec, 1870)!.x;
    const xNov1M = controller.pointToCoordinate(nov1Sec, 1940)!.x;
    const xFutureNov20M = controller.pointToCoordinate(futureFriNov20Sec, 1940)!.x;

    expect(Math.abs(xSunAug16M - (xAug1M + (15 / 31) * (xSep1M - xAug1M)))).toBeLessThan(0.5);
    const barSpacingM = controller.getBarSpacing();
    expect(Math.abs(xFutureNov20M - (xNov1M + (19 / 30) * barSpacingM))).toBeLessThan(1.0);

    // Historical timestamp before earliest loaded 1W candle stays strictly left of bar 0 (never collapses to 0)
    const firstWeeklySec = Math.floor(WEEKLY_CANDLES[0].openTimeMs / 1000);
    controller.setCandles(WEEKLY_CANDLES.slice(-30), { pricePrecision: 2, pipSize: 0.01 });
    await new Promise((r) => setTimeout(r, 40));
    const sliceFirstSec = Math.floor(WEEKLY_CANDLES[WEEKLY_CANDLES.length - 30].openTimeMs / 1000);
    const xSliceFirst = controller.pointToCoordinate(sliceFirstSec, 1870)!.x;
    const xHist = controller.pointToCoordinate(firstWeeklySec, 1870)!.x;
    expect(xHist).toBeLessThan(xSliceFirst);

    controller.destroy();
  });

  it('handles datasets with missing-bar gaps and preserves trendlines/hlines without distortion', async () => {
    const controller = new CandlestickChartController({
      container: createSizedContainer(),
      pricePrecision: 2,
      pipSize: 0.01,
    });

    // Remove two middle weeks to simulate a historical gap on 1W
    const gappedWeekly = WEEKLY_CANDLES.filter((_, idx) => idx !== 45 && idx !== 46);
    controller.setCandles(gappedWeekly, { pricePrecision: 2, pipSize: 0.01 });
    await new Promise((r) => setTimeout(r, 40));

    const leftGapSec = Math.floor(gappedWeekly[44].openTimeMs / 1000);
    const rightGapSec = Math.floor(gappedWeekly[45].openTimeMs / 1000);
    const midGapSec = Math.floor((leftGapSec + rightGapSec) / 2);

    const xLeft = controller.pointToCoordinate(leftGapSec, 1860)!.x;
    const xRight = controller.pointToCoordinate(rightGapSec, 1880)!.x;
    const ptMid = controller.pointToCoordinate(midGapSec, 1870)!;
    const ptTrendRight = controller.pointToCoordinate(rightGapSec, 1880)!;
    const ptHline = controller.pointToCoordinate(midGapSec, 1900)!;

    expect(ptMid.x).toBeGreaterThan(xLeft);
    expect(ptMid.x).toBeLessThan(xRight);
    expect(Math.abs(ptMid.x - (xLeft + xRight) / 2)).toBeLessThan(0.5);
    expect(ptHline.y).toBeCloseTo(controller.priceToCoordinate(1900)!, 2);
    expect(ptTrendRight.x).toBeCloseTo(xRight, 2);

    controller.destroy();
  });

  it('renders rectangle in CandlestickChartWorkspace across 1D -> 1W -> 1M -> 1D and reload without mutating UTC anchors or shifting to x=0', async () => {
    const p0Anchor = { timeSec: Math.floor(Date.UTC(2026, 9, 15) / 1000), price: 1842.5 };
    const p1Anchor = { timeSec: Math.floor(Date.UTC(2026, 9, 19) / 1000), price: 1898.25 };
    const defaults = getDefaultDrawingStyleForTool('rectangle');
    const savedDrawing = {
      ...defaults,
      id: 'drw-demand-eth-1',
      instrumentId: ETH_INSTRUMENT.id,
      tool: 'rectangle' as const,
      points: [p0Anchor, p1Anchor],
      createdAtMs: Date.UTC(2026, 9, 20),
    };

    window.insiderview = {
      system: {
        getStatus: vi.fn().mockResolvedValue({
          state: 'CONNECTED',
          port: 55100,
          uptimeSeconds: 10,
          database: {
            connected: true,
            path: 'market.sqlite3',
            journalMode: 'wal',
            foreignKeys: true,
            schemaVersion: '4',
            instrumentCount: 1,
          },
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        }),
        getDiagnostics: vi.fn().mockResolvedValue({ status: 'healthy' }),
        onStatusChanged: () => () => {},
      },
      instruments: {
        list: vi.fn().mockResolvedValue({ count: 1, instruments: [ETH_INSTRUMENT] }),
      },
      candles: {
        get: vi.fn().mockImplementation(async (params: { timeframe?: string }) => {
          const tf = params?.timeframe ?? '1D';
          const list =
            tf === '1W' ? WEEKLY_CANDLES : tf === '1M' ? MONTHLY_CANDLES : DAILY_CANDLES;
          return {
            instrumentId: ETH_INSTRUMENT.id,
            symbol: ETH_INSTRUMENT.symbol,
            timeframe: tf,
            count: list.length,
            candles: list,
            gaps: [],
            coverage: {
              instrumentId: ETH_INSTRUMENT.id,
              symbol: ETH_INSTRUMENT.symbol,
              provider: 'BINANCE',
              productType: 'SPOT',
              timeframe: tf,
              isAggregated: tf !== '1D',
              sourceTimeframe: '1D',
              retrievedCount: list.length,
              persistedCount: list.length,
              completeCandlesCount: list.length,
              incompleteBucketsCount: 0,
              gapsDetected: 0,
              gaps: [],
              volumeUnit: 'ETH',
            },
          };
        }),
      },
      auth: {
        getSession: vi.fn().mockResolvedValue({
          ok: true,
          authenticated: true,
          rememberMe: true,
          user: {
            id: 'user-anchor',
            fullName: 'Anchor Trader',
            email: 'anchor@insiderview.local',
            termsAcceptedAt: '2026-11-10T18:00:00Z',
            termsVersion: '1.0',
            isActive: true,
            createdAt: '2026-11-10T18:00:00Z',
            updatedAt: '2026-11-10T18:00:00Z',
            lastLoginAt: '2026-11-10T18:00:00Z',
            version: 1,
          },
          workspace: {
            workspace_profile: {
              value: {
                selectedInstrumentId: ETH_INSTRUMENT.id,
                selectedSymbol: ETH_INSTRUMENT.symbol,
                activeTimeframe: '1D',
              },
              version: 1,
              updatedAt: '2026-11-10T18:00:00Z',
            },
            chart_drawings: {
              value: {
                drawings: [savedDrawing],
                toolDefaults: {},
                templates: [],
              },
              version: 1,
              updatedAt: '2026-11-10T18:00:00Z',
            },
          },
        }),
        login: vi.fn(),
        register: vi.fn(),
        logout: vi.fn().mockResolvedValue({ ok: true }),
        importLegacyWorkspace: vi.fn(),
      },
      workspace: {
        getAll: vi.fn().mockResolvedValue({
          userId: 'user-anchor',
          settings: {
            workspace_profile: {
              value: {
                selectedInstrumentId: ETH_INSTRUMENT.id,
                selectedSymbol: ETH_INSTRUMENT.symbol,
                activeTimeframe: '1D',
              },
              version: 1,
              updatedAt: '2026-11-10T18:00:00Z',
            },
            chart_drawings: {
              value: {
                drawings: [savedDrawing],
                toolDefaults: {},
                templates: [],
              },
              version: 1,
              updatedAt: '2026-11-10T18:00:00Z',
            },
          },
        }),
        saveKey: vi.fn().mockResolvedValue({ ok: true, key: 'chart_drawings', updatedAt: 'now' }),
      },
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        isMaximized: vi.fn(),
        close: vi.fn(),
      },
    };

    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    }, { timeout: 4000 });

    await waitFor(() => {
      expect(useAppStore.getState().candles.length).toBeGreaterThan(0);
    });

    await waitFor(() => {
      expect(screen.getByTestId('drawing-shape-drw-demand-eth-1')).toBeInTheDocument();
    });
    await new Promise((r) => setTimeout(r, 80));

    const getRectBounds = () => {
      const g = document.querySelector('[data-testid="drawing-shape-drw-demand-eth-1"]');
      const rectEl = g?.querySelector('rect');
      return {
        x: Number(rectEl?.getAttribute('x') ?? NaN),
        y: Number(rectEl?.getAttribute('y') ?? NaN),
        width: Number(rectEl?.getAttribute('width') ?? NaN),
        height: Number(rectEl?.getAttribute('height') ?? NaN),
      };
    };

    const dailyInitial = getRectBounds();
    expect(dailyInitial.x).toBeGreaterThan(20);
    expect(dailyInitial.width).toBeGreaterThan(4);

    // Switch to 1W
    await act(async () => {
      useAppStore.getState().setActiveTimeframe('1W');
    });
    await waitFor(() => {
      expect(useAppStore.getState().candles[0]?.timeframe).toBe('1W');
    });
    await new Promise((r) => setTimeout(r, 80));

    const weeklyBounds = getRectBounds();
    expect(weeklyBounds.x).toBeGreaterThan(20); // Did NOT collapse backward to x = 0!
    expect(weeklyBounds.width).toBeGreaterThanOrEqual(2.5);
    expect(weeklyBounds.width).toBeLessThan(dailyInitial.width + 15);
    expect(useAppStore.getState().drawings[0].points).toEqual([p0Anchor, p1Anchor]);

    // Switch to 1M
    await act(async () => {
      useAppStore.getState().setActiveTimeframe('1M');
    });
    await waitFor(() => {
      expect(useAppStore.getState().candles[0]?.timeframe).toBe('1M');
    });
    await new Promise((r) => setTimeout(r, 80));

    const monthlyBounds = getRectBounds();
    expect(monthlyBounds.x).toBeGreaterThan(20);
    expect(useAppStore.getState().drawings[0].points).toEqual([p0Anchor, p1Anchor]);

    // Switch back to 1D
    await act(async () => {
      useAppStore.getState().setActiveTimeframe('1D');
    });
    await waitFor(() => {
      expect(useAppStore.getState().candles[0]?.timeframe).toBe('1D');
    });
    await new Promise((r) => setTimeout(r, 80));

    const dailyReturned = getRectBounds();
    expect(dailyReturned.x).toBeGreaterThan(20);
    expect(dailyReturned.width).toBeGreaterThan(weeklyBounds.width);
    expect(weeklyBounds.width).toBeGreaterThan(monthlyBounds.width);
    expect(useAppStore.getState().drawings[0].points).toEqual([p0Anchor, p1Anchor]);

    // Simulate persistence reload (including legacy ms normalization guard)
    const persisted = sanitizeUserDrawings([
      ...JSON.parse(JSON.stringify(useAppStore.getState().drawings)),
      {
        ...defaults,
        id: 'drw-legacy-ms',
        instrumentId: ETH_INSTRUMENT.id,
        tool: 'rectangle',
        points: [
          { timeSec: p0Anchor.timeSec * 1000, price: p0Anchor.price },
          { timeSec: p1Anchor.timeSec * 1000, price: p1Anchor.price },
        ],
        createdAtMs: Date.UTC(2026, 9, 20),
      },
    ]);
    expect(persisted[0].points).toEqual([p0Anchor, p1Anchor]);
    expect(persisted[1].points).toEqual([p0Anchor, p1Anchor]);

    unmount();
  });
});
