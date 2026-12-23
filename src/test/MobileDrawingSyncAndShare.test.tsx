import { render, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import type { ChartDrawingObject } from '../chart-engine/drawing-tools';
import {
  CloudSyncClient,
  isSameInstrumentId,
  matchesInstrumentDrawing,
  normalizeInstrumentIdForSync,
} from '../services/cloudSyncClient';
import { MobileDrawingOverlay } from '../mobile/MobileDrawingOverlay';
import { captureMobileChartWithLevelsSnapshot } from '../mobile/mobileChartSnapshot';
import { saveMobileChartToGallery } from '../mobile/mobileNativeBridge';
import type { MobileSymbolEntry } from '../mobile/mobileMarketFeed';
import type { CanonicalCandle } from '../types/market';

const BTC_SPOT_MOBILE: MobileSymbolEntry = {
  id: 'BINANCE_SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'Bitcoin / USDT (Spot)',
  provider: 'BINANCE_SPOT',
  productType: 'SPOT',
  category: 'CRYPTO',
  pricePrecision: 2,
  pipSize: 0.01,
};

function makeJwtWithExp(expSec: number): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = btoa(JSON.stringify({ sub: 'u-1', email: 'trader@example.com', exp: expSec }));
  return `${header}.${payload}.sig`;
}

function createMockController(): CandlestickChartController {
  return {
    getPlotAreaBounds: () => ({ left: 0, top: 0, width: 360, height: 420 }),
    priceToCoordinate: (price: number) => 420 - ((price - 90) / 30) * 420,
    timeToCoordinate: (timeSec: number) => 40 + ((timeSec - 1_700_000_000) / 3600) * 40,
    pointToCoordinate: (timeSec: number, price: number) => ({
      x: 40 + ((timeSec - 1_700_000_000) / 3600) * 40,
      y: 420 - ((price - 90) / 30) * 420,
    }),
    coordinateToPoint: () => ({ timeSec: 1_700_003_600, price: 105 }),
    getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
    getViewportSyncSignature: () => 'candlestick:2|0:0:360:420',
    subscribeAfterPaint: () => () => {},
    hasAfterPaintSupport: () => true,
    subscribeVisibleRangeChange: () => () => {},
    setScrollEnabled: () => {},
    formatChartAxisTimestamp: () => '20 Dec 10:00',
  } as unknown as CandlestickChartController;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Desktop-to-Mobile Drawing Sync & Mobile Chart Share (Drawings + Buy/Sell Levels)', () => {
  it('canonicalizes and matches instrument IDs across Desktop, Web and Mobile without Spot/Futures bleed', () => {
    expect(normalizeInstrumentIdForSync('BINANCE_SPOT:BTCUSDT')).toBe('BINANCE:SPOT:BTCUSDT');
    expect(normalizeInstrumentIdForSync('BINANCE:BTCUSDT')).toBe('BINANCE:SPOT:BTCUSDT');
    expect(normalizeInstrumentIdForSync('COINDCX_FUTURES:BTCUSDT')).toBe('COINDCX:FUTURES:BTCUSDT');
    expect(normalizeInstrumentIdForSync('COINDCX:FUTURES:B-BTC_USDT')).toBe('COINDCX:FUTURES:BTCUSDT');
    expect(normalizeInstrumentIdForSync('EXNESS_API:XAUUSD')).toBe('EXNESS:FOREX:XAUUSD');
    expect(normalizeInstrumentIdForSync('DUKASCOPY:FOREX:EURUSD')).toBe('EXNESS:FOREX:EURUSD');
    expect(normalizeInstrumentIdForSync('NSE:NIFTY50-INDEX')).toBe('FYERS:INDEX:NIFTY50');
    expect(normalizeInstrumentIdForSync('FYERS:INDEX:NIFTY 50')).toBe('FYERS:INDEX:NIFTY50');
    expect(normalizeInstrumentIdForSync('NSE:RELIANCE-EQ')).toBe('FYERS:STOCK:RELIANCE');
    expect(normalizeInstrumentIdForSync('FYERS:NSE:RELIANCE-EQ')).toBe('FYERS:STOCK:RELIANCE');

    expect(isSameInstrumentId('FYERS:NIFTY50', 'FYERS:INDEX:NIFTY50')).toBe(true);
    expect(isSameInstrumentId('FYERS:RELIANCE', 'FYERS:STOCK:RELIANCE')).toBe(true);
    expect(isSameInstrumentId('BINANCE:SPOT:BTCUSDT', 'BINANCE_FUTURES:BTCUSDT')).toBe(false);
    expect(isSameInstrumentId('COINDCX:SPOT:BTCUSDT', 'COINDCX_FUTURES:BTCUSDT')).toBe(false);

    // Fallback SYM: and bare symbol drawings created on Desktop match active Mobile chart
    expect(matchesInstrumentDrawing('SYM:BTCUSDT', 'BINANCE_SPOT:BTCUSDT', 'BTCUSDT')).toBe(true);
    expect(matchesInstrumentDrawing('BTCUSDT', 'BINANCE_SPOT:BTCUSDT', 'BTCUSDT')).toBe(true);
    expect(matchesInstrumentDrawing('NSE:NIFTY50-INDEX', 'FYERS:INDEX:NIFTY50', 'NIFTY50')).toBe(true);
    // Explicit Futures drawing never leaks onto Spot chart
    expect(matchesInstrumentDrawing('BINANCE:FUTURES:BTCUSDT', 'BINANCE_SPOT:BTCUSDT', 'BTCUSDT')).toBe(false);
  });

  it('preserves refreshToken on same-token adoptSession and pulls older Desktop drawings on full reconciliation sync', async () => {
    const validJwt = makeJwtWithExp(Math.floor(Date.now() / 1000) + 3600);
    const oldDesktopDrawing: ChartDrawingObject = {
      id: 'drw-desktop-old',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      tool: 'hline',
      points: [{ timeSec: 1_700_000_000, price: 108.5 }],
      color: '#38BDF8',
      text: 'Desktop Resistance',
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_000_000,
    };

    const pullUrls: string[] = [];
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes('/api/sync/pull')) {
        pullUrls.push(input);
        const url = new URL(input);
        const sinceMs = Number(url.searchParams.get('sinceMs') || '0');
        const entities =
          oldDesktopDrawing.updatedAtMs! >= sinceMs
            ? [
                {
                  entityType: 'drawing',
                  entityKey: oldDesktopDrawing.id,
                  payload: oldDesktopDrawing,
                  deleted: false,
                  updatedAtMs: oldDesktopDrawing.updatedAtMs!,
                },
              ]
            : [];
        return new Response(
          JSON.stringify({ ok: true, serverTimeMs: 1_700_050_000_000, sinceMs, entities }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true, accepted: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const client = new CloudSyncClient({
      initialState: {
        serverUrl: 'https://sync.test.example',
        token: validJwt,
        refreshToken: 'refresh-token-long-valid-30d-abcdef123456',
        user: { id: 'u-1', email: 'trader@example.com', displayName: 'Trader' },
        lastSyncedAtMs: 1_700_040_000_000,
      },
      fetchFn: fetchMock,
    });

    // Re-adopting the same token without passing refreshToken must NOT wipe the 30-day refresh token!
    client.adoptSession(validJwt, { id: 'u-1', email: 'trader@example.com', displayName: 'Trader' });
    expect(client.getState().refreshToken).toBe('refresh-token-long-valid-30d-abcdef123456');

    const emptySnap = {
      drawings: [],
      indicators: [],
      alerts: [],
      watchlists: [],
      preferences: {
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '15m' as const,
        activeChartType: 'candlestick' as const,
        updatedAtMs: 0,
      },
    };

    // Delta-only pull would ask sinceMs = lastSyncedAtMs - 5000 and miss the older Desktop drawing
    const deltaRes = await client.syncNow(() => emptySnap, { deltaOnly: true, skipPushIfClean: true });
    expect(deltaRes.merged.drawings).toHaveLength(0);

    // Full reconciliation pull (`deltaOnly: false`) asks sinceMs=0 and recovers the Desktop drawing!
    const fullRes = await client.syncNow(() => emptySnap, { deltaOnly: false, skipPushIfClean: true });
    expect(pullUrls[pullUrls.length - 1]).toContain('sinceMs=0');
    expect(fullRes.merged.drawings).toHaveLength(1);
    expect(fullRes.merged.drawings[0].id).toBe('drw-desktop-old');
  });

  it('renders Desktop-synced drawings in MobileDrawingOverlay across canonical and SYM: instrument IDs (including async arrival)', () => {
    const controller = createMockController();
    const { container, rerender } = render(
      <MobileDrawingOverlay
        controller={controller}
        instrumentId="BINANCE_SPOT:BTCUSDT"
        symbol="BTCUSDT"
        drawings={[]}
        candles={[]}
        timeframe="15m"
        activeTool="cursor"
        pricePrecision={2}
        onAddDrawing={() => {}}
      />,
    );

    const svgBefore = container.querySelector('svg[data-testid="mobile-drawing-overlay"]');
    expect(svgBefore).toBeTruthy();
    expect(svgBefore?.querySelectorAll('line').length).toBe(0);

    const syncedDesktopDrawings: ChartDrawingObject[] = [
      {
        id: 'desk-hline-1',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        tool: 'hline',
        points: [{ timeSec: 1_700_000_000, price: 108 }],
        color: '#38BDF8',
        createdAtMs: 1_700_000_000_000,
      },
      {
        id: 'desk-trend-2',
        instrumentId: 'SYM:BTCUSDT',
        tool: 'trendline',
        points: [
          { timeSec: 1_700_000_000, price: 98 },
          { timeSec: 1_700_007_200, price: 112 },
        ],
        color: '#22C55E',
        createdAtMs: 1_700_000_001_000,
      },
      {
        id: 'other-futures-3',
        instrumentId: 'BINANCE:FUTURES:BTCUSDT',
        tool: 'hline',
        points: [{ timeSec: 1_700_000_000, price: 95 }],
        color: '#EF4444',
        createdAtMs: 1_700_000_002_000,
      },
    ];

    rerender(
      <MobileDrawingOverlay
        controller={controller}
        instrumentId="BINANCE_SPOT:BTCUSDT"
        symbol="BTCUSDT"
        drawings={syncedDesktopDrawings}
        candles={[]}
        timeframe="15m"
        activeTool="cursor"
        pricePrecision={2}
        onAddDrawing={() => {}}
      />,
    );

    const svgAfter = container.querySelector('svg[data-testid="mobile-drawing-overlay"]');
    // Both matching Desktop drawings (hline + trendline) render SVG lines, plus right price-axis badge for 108.00;
    // Futures drawing (95.00) must NOT bleed onto Spot chart!
    expect(svgAfter?.querySelectorAll('line').length).toBeGreaterThanOrEqual(4);
    expect(svgAfter?.textContent).toContain('108.00');
    expect(svgAfter?.textContent).not.toContain('95.00');
  });

  it('composites BOTH all chart drawings AND Buy/Sell levels onto Mobile shared snapshot even when DOM SVG overlay is mounted', async () => {
    const drawnTexts: string[] = [];
    const fillRectCalls: Array<[number, number, number, number]> = [];
    const strokeCalls: number[] = [];

    const fakeCtx = {
      scale: vi.fn(),
      fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
        fillRectCalls.push([x, y, w, h]);
      }),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      arc: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(() => {
        strokeCalls.push(1);
      }),
      fill: vi.fn(),
      clip: vi.fn(),
      rect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      drawImage: vi.fn(),
      measureText: vi.fn((t: string) => ({ width: String(t).length * 6.2 })),
      fillText: vi.fn((t: string) => {
        drawnTexts.push(String(t));
      }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      globalAlpha: 1,
    };

    const origCreateEl = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateEl(tagName);
      if (tagName.toLowerCase() === 'canvas') {
        Object.defineProperty(el, 'getContext', { value: () => fakeCtx, configurable: true });
        Object.defineProperty(el, 'toDataURL', {
          value: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          configurable: true,
        });
      }
      return el;
    }) as typeof document.createElement);

    // Mount a realistic chartMainEl containing an SVG overlay (simulating Android WebView DOM!)
    const chartMainEl = origCreateEl('main');
    const mountedSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    mountedSvg.setAttribute('data-testid', 'mobile-drawing-overlay');
    chartMainEl.appendChild(mountedSvg);

    const controller = createMockController();
    const baseSec = 1_700_000_000;
    const candles: CanonicalCandle[] = [
      {
        instrumentId: BTC_SPOT_MOBILE.id,
        symbol: 'BTCUSDT',
        timeframe: '15m',
        openTimeMs: baseSec * 1000,
        open: 98,
        high: 104,
        low: 96,
        close: 102,
        volume: 250,
        isComplete: true,
        source: 'TEST',
        ingestedAt: '',
      },
      {
        instrumentId: BTC_SPOT_MOBILE.id,
        symbol: 'BTCUSDT',
        timeframe: '15m',
        openTimeMs: (baseSec + 3600) * 1000,
        open: 102,
        high: 112,
        low: 100,
        close: 106,
        volume: 420,
        isComplete: false,
        source: 'TEST',
        ingestedAt: '',
      },
    ];

    const drawings: ChartDrawingObject[] = [
      {
        id: 'd-hline',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        tool: 'hline',
        points: [{ timeSec: baseSec, price: 111 }],
        color: '#38BDF8',
        text: 'Key Resistance',
        createdAtMs: baseSec * 1000,
      },
      {
        id: 'd-trend',
        instrumentId: 'SYM:BTCUSDT',
        tool: 'trendline',
        points: [
          { timeSec: baseSec, price: 96 },
          { timeSec: baseSec + 3600, price: 109 },
        ],
        color: '#22C55E',
        text: 'Breakout TL',
        createdAtMs: baseSec * 1000,
      },
      {
        id: 'd-rect',
        instrumentId: BTC_SPOT_MOBILE.id,
        tool: 'rectangle',
        points: [
          { timeSec: baseSec, price: 113 },
          { timeSec: baseSec + 3600, price: 116 },
        ],
        color: '#F59E0B',
        text: 'Supply Zone',
        createdAtMs: baseSec * 1000,
      },
      {
        id: 'd-long-rr',
        instrumentId: BTC_SPOT_MOBILE.id,
        tool: 'longPosition',
        points: [
          { timeSec: baseSec, price: 104 },
          { timeSec: baseSec + 3600, price: 112 },
          { timeSec: baseSec + 3600, price: 100 },
        ],
        color: '#E5E7EB',
        createdAtMs: baseSec * 1000,
      },
      {
        id: 'd-fib',
        instrumentId: BTC_SPOT_MOBILE.id,
        tool: 'fibRetracement',
        points: [
          { timeSec: baseSec, price: 95 },
          { timeSec: baseSec + 3600, price: 115 },
        ],
        color: '#A855F7',
        createdAtMs: baseSec * 1000,
      },
      {
        id: 'd-vline',
        instrumentId: BTC_SPOT_MOBILE.id,
        tool: 'vline',
        points: [{ timeSec: baseSec + 3600, price: 105 }],
        color: '#60A5FA',
        createdAtMs: baseSec * 1000,
      },
      {
        id: 'd-avwap',
        instrumentId: BTC_SPOT_MOBILE.id,
        tool: 'avwap',
        points: [{ timeSec: baseSec, price: 100 }],
        color: '#F472B6',
        createdAtMs: baseSec * 1000,
      },
    ];

    const snap = await captureMobileChartWithLevelsSnapshot({
      chartMainEl,
      chartHostEl: null,
      controller,
      activeSymbol: BTC_SPOT_MOBILE,
      timeframe: '15m',
      latestBar: candles[1],
      candles,
      livePrice: 106,
      barDeltaPct: 2.15,
      indicatorLabels: ['EMA 20'],
      drawings,
      openPositions: [
        {
          id: 'pos-buy-1',
          accountId: 'binance_usd',
          currency: 'USD',
          instrumentId: BTC_SPOT_MOBILE.id,
          symbol: 'BTCUSDT',
          side: 'LONG',
          qty: 2,
          entryPrice: 103,
          slPrice: 98,
          tpPrice: 115,
          pricePrecision: 2,
          openedAtMs: baseSec * 1000,
        },
        {
          id: 'pos-sell-1',
          accountId: 'binance_usd',
          currency: 'USD',
          instrumentId: BTC_SPOT_MOBILE.id,
          symbol: 'BTCUSDT',
          side: 'SHORT',
          qty: 1,
          entryPrice: 109,
          slPrice: 114,
          tpPrice: 99,
          pricePrecision: 2,
          openedAtMs: baseSec * 1000,
        },
      ],
      pendingOrders: [
        {
          id: 'ord-buy-limit',
          accountId: 'binance_usd',
          currency: 'USD',
          instrumentId: BTC_SPOT_MOBILE.id,
          symbol: 'BTCUSDT',
          side: 'LONG',
          orderType: 'BUY_LIMIT',
          qty: 1.5,
          limitPrice: 99.5,
          pricePrecision: 2,
          createdAtMs: baseSec * 1000,
        },
        {
          id: 'ord-sell-stop',
          accountId: 'binance_usd',
          currency: 'USD',
          instrumentId: BTC_SPOT_MOBILE.id,
          symbol: 'BTCUSDT',
          side: 'SHORT',
          orderType: 'SELL_STOP',
          qty: 1,
          limitPrice: 97.5,
          pricePrecision: 2,
          createdAtMs: baseSec * 1000,
        },
      ],
      draftPlan: {
        instrumentId: BTC_SPOT_MOBILE.id,
        side: 'LONG',
        orderMode: 'LIMIT',
        entryPrice: 101,
        slPrice: 96.5,
        tpPrice: 110,
      },
      alerts: [
        {
          id: 'al-1',
          instrumentId: BTC_SPOT_MOBILE.id,
          targetPrice: 114.5,
          status: 'ACTIVE',
          message: 'Breakout Alert',
        },
      ],
      palette: {
        bg: '#0B0F19',
        surface: '#111827',
        border: '#1E293B',
        text: '#E2E8F0',
        textStrong: '#F8FAFC',
        muted: '#94A3B8',
        green: '#10B981',
        red: '#EF4444',
        accent: '#3B82F6',
        isLight: false,
      },
    });

    // ALL 7 drawings + ALL 12 trading/alert levels must be drawn directly on Canvas 2D!
    expect(snap.drawingsRenderedCount).toBe(7);
    expect(snap.tradingLevelsRenderedCount).toBe(12); // 2*3 open pos + 2 pending + 3 draft + 1 alert
    expect(snap.levelsRenderedCount).toBe(19);
    expect(strokeCalls.length).toBeGreaterThan(20);
    expect(fillRectCalls.length).toBeGreaterThanOrEqual(5);

    // Drawings text & badges rendered on canvas
    expect(drawnTexts.some((t) => t.includes('Key Resistance'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('Breakout TL'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('Supply Zone'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('LONG 2.00R'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('61.8%'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('20 Dec 10:00'))).toBe(true);

    // Buy & Sell levels + SL/TP + Draft + Alert rendered on canvas
    expect(drawnTexts.some((t) => t.startsWith('BUY 2 ·'))).toBe(true);
    expect(drawnTexts.some((t) => t.startsWith('SELL 1 ·'))).toBe(true);
    expect(drawnTexts.some((t) => t.startsWith('SL ·'))).toBe(true);
    expect(drawnTexts.some((t) => t.startsWith('TP ·'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('BUY LIMIT 1.5'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('SELL STOP 1'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('BUY LIMIT · 2.00R'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('ALERT · Breakout Alert'))).toBe(true);

    // Respect drawingsHidden (passing drawings: []) while still exporting Buy/Sell levels
    drawnTexts.length = 0;
    const hiddenDrawingsSnap = await captureMobileChartWithLevelsSnapshot({
      chartMainEl,
      chartHostEl: null,
      controller,
      activeSymbol: BTC_SPOT_MOBILE,
      timeframe: '15m',
      latestBar: candles[1],
      candles,
      livePrice: 106,
      barDeltaPct: 2.15,
      drawings: [],
      openPositions: [
        {
          id: 'pos-buy-1',
          accountId: 'binance_usd',
          currency: 'USD',
          instrumentId: BTC_SPOT_MOBILE.id,
          symbol: 'BTCUSDT',
          side: 'LONG',
          qty: 2,
          entryPrice: 103,
          slPrice: 98,
          tpPrice: 115,
          pricePrecision: 2,
          openedAtMs: baseSec * 1000,
        },
      ],
      palette: {
        bg: '#0B0F19',
        surface: '#111827',
        border: '#1E293B',
        text: '#E2E8F0',
        textStrong: '#F8FAFC',
        muted: '#94A3B8',
        green: '#10B981',
        red: '#EF4444',
        accent: '#3B82F6',
        isLight: false,
      },
    });
    expect(hiddenDrawingsSnap.drawingsRenderedCount).toBe(0);
    expect(hiddenDrawingsSnap.tradingLevelsRenderedCount).toBe(3);
    expect(drawnTexts.some((t) => t.startsWith('BUY 2 ·'))).toBe(true);
    expect(drawnTexts.some((t) => t.includes('Key Resistance'))).toBe(false);
  });

  it('saves chart snapshot directly to Android Gallery via InsiderviewNative.saveChartImageToGallery and falls back to PNG download on Web', async () => {
    const sampleDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const nativeSaveSpy = vi.fn(async () => ({
      ok: true,
      method: 'android_gallery',
      fileName: 'XAUUSD_1D.png',
      album: 'Pictures/Insiderview',
    }));

    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        InsiderviewNative: {
          saveChartImageToGallery: nativeSaveSpy,
        },
      },
    };

    try {
      const nativeRes = await saveMobileChartToGallery({
        dataUrl: sampleDataUrl,
        fileName: 'XAUUSD_1D.png',
      });
      expect(nativeRes.ok).toBe(true);
      expect(nativeRes.method).toBe('android_gallery');
      expect(nativeRes.album).toBe('Pictures/Insiderview');
      expect(nativeSaveSpy).toHaveBeenCalledWith({
        base64Png: sampleDataUrl,
        fileName: 'XAUUSD_1D.png',
      });
    } finally {
      delete (window as unknown as { Capacitor?: unknown }).Capacitor;
    }

    // Web fallback downloads PNG cleanly
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const webRes = await saveMobileChartToGallery({
      dataUrl: sampleDataUrl,
      fileName: 'USOIL_1D.png',
    });
    expect(webRes.ok).toBe(true);
    expect(webRes.method).toBe('download');
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });
});
