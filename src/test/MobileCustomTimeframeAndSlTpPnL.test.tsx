import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CandlestickChartController } from '../chart-engine';
import { DEFAULT_CHART_SETTINGS } from '../store/useAppStore';
import {
  MOBILE_CUSTOM_TF_STORAGE_KEY,
  MOBILE_CUSTOM_UNIT_OPTIONS,
  alignMobileCandleBucketOpenMs,
  formatMobileCandleCountdown,
  loadSavedMobileCustomTimeframes,
  parseMobileCustomTimeframeInput,
  persistMobileCustomTimeframes,
  resampleMobileCandles,
  resolveMobileBaseFetchPlan,
  timeframeToMobileMs,
} from '../mobile/mobileTimeframeAlign';
import {
  alignCandleBucketOpenMs,
  fetchMobileOhlcCandles,
  type MobileSymbolEntry,
} from '../mobile/mobileMarketFeed';
import { captureMobileChartWithLevelsSnapshot } from '../mobile/mobileChartSnapshot';
import { shareMobileChartSnapshot } from '../mobile/mobileNativeBridge';
import {
  MobileOrderLinesOverlay,
  estimatePositionTargetPnl,
  formatProjectedPnlBadge,
  getMobileSymbolOrderSizing,
} from '../mobile/MobileOrderLinesOverlay';
import { MobileApp } from '../mobile/MobileApp';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import type { MobilePaperPosition } from '../mobile/MobileScreens';
import type { CanonicalCandle } from '../types/market';

const BTC_SYMBOL: MobileSymbolEntry = {
  id: 'BINANCE:SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'Bitcoin / USDT',
  provider: 'BINANCE_SPOT',
  productType: 'SPOT',
  category: 'CRYPTO',
  pricePrecision: 2,
  pipSize: 0.01,
};

const EURUSD_SYMBOL: MobileSymbolEntry = {
  id: 'EXNESS:FOREX:EURUSD',
  symbol: 'EURUSD',
  displayName: 'Euro / US Dollar',
  provider: 'EXNESS_API',
  productType: 'FOREX',
  category: 'FOREX',
  pricePrecision: 5,
  pipSize: 0.0001,
};

const NSE_OPTION_SYMBOL: MobileSymbolEntry = {
  id: 'NSE_OPT:NIFTY:29DEC2026:24500:CE',
  symbol: 'NIFTY 29 DEC 24500 CE',
  displayName: 'NIFTY 29 DEC 24500 CALL (Lot 75)',
  provider: 'NSE',
  productType: 'OPTIONS',
  category: 'INDIAN',
  pricePrecision: 2,
  pipSize: 0.05,
  optionMeta: {
    provider: 'NSE',
    underlying: 'NIFTY',
    expiry: '29DEC2026',
    strike: 24500,
    side: 'CALL',
    lotSize: 75,
    ltp: 150,
    iv: 14,
  },
};

const COINDCX_FUT_SYMBOL: MobileSymbolEntry = {
  id: 'COINDCX_FUTURES:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'BTC/USDT Perp (CoinDCX)',
  provider: 'COINDCX_FUTURES',
  productType: 'FUTURES',
  category: 'CRYPTO',
  pricePrecision: 2,
  pipSize: 0.1,
};

describe('Mobile Custom Timeframes & Running Trade SL/TP Projected P&L', () => {
  let memStore: Map<string, string>;
  let mockStorage: Storage;

  beforeEach(() => {
    vi.restoreAllMocks();
    memStore = new Map<string, string>();
    mockStorage = {
      get length() {
        return memStore.size;
      },
      clear: () => memStore.clear(),
      getItem: (k: string) => (memStore.has(k) ? memStore.get(k)! : null),
      key: (idx: number) => Array.from(memStore.keys())[idx] ?? null,
      removeItem: (k: string) => {
        memStore.delete(k);
      },
      setItem: (k: string, v: string) => {
        memStore.set(k, String(v));
      },
    };
    Object.defineProperty(window, 'localStorage', { value: mockStorage, configurable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: mockStorage, configurable: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // =========================================================================
  // PART 1: MOBILE CUSTOM TIMEFRAMES, RESAMPLING & UI PERSISTENCE
  // =========================================================================
  describe('Part 1: Mobile Custom Timeframe Builder, Persistence & Resampling', () => {
    it('validates custom timeframe inputs cleanly and rejects 0m, negative, and seconds/tick intervals', () => {
      expect(parseMobileCustomTimeframeInput('10', 'm')).toEqual({
        ok: true,
        parsed: { canonical: '10m', count: 10, unit: 'm', label: '10 Minutes' },
      });
      expect(parseMobileCustomTimeframeInput('45m', 'h')).toEqual({
        ok: true,
        parsed: { canonical: '45m', count: 45, unit: 'm', label: '45 Minutes' },
      });
      expect(parseMobileCustomTimeframeInput('3', 'h')).toEqual({
        ok: true,
        parsed: { canonical: '3h', count: 3, unit: 'h', label: '3 Hours' },
      });
      expect(parseMobileCustomTimeframeInput('2', 'D')).toEqual({
        ok: true,
        parsed: { canonical: '2D', count: 2, unit: 'D', label: '2 Days' },
      });
      expect(parseMobileCustomTimeframeInput('2', 'W')).toEqual({
        ok: true,
        parsed: { canonical: '2W', count: 2, unit: 'W', label: '2 Weeks' },
      });

      // Invalid / unsupported inputs rejected cleanly with helper message
      const zeroRes = parseMobileCustomTimeframeInput('0', 'm');
      expect(zeroRes.ok).toBe(false);
      const secRes = parseMobileCustomTimeframeInput('10s', 'm');
      expect(secRes.ok).toBe(false);
      if (!secRes.ok) expect(secRes.error.toLowerCase()).toContain('seconds');
      const tickRes = parseMobileCustomTimeframeInput('250T', 'm');
      expect(tickRes.ok).toBe(false);
      const negRes = parseMobileCustomTimeframeInput('-5', 'm');
      expect(negRes.ok).toBe(false);

      // Persistence round-trip via shared localStorage key
      persistMobileCustomTimeframes(['3h', '10m', '45m']);
      expect(loadSavedMobileCustomTimeframes()).toEqual(['10m', '45m', '3h']);
      expect(JSON.parse(localStorage.getItem(MOBILE_CUSTOM_TF_STORAGE_KEY) || '[]')).toEqual(['10m', '45m', '3h']);
    });

    it('resolves optimal base intervals and resamples Crypto 10m, NSE 45m (09:15 IST), and Forex 3h (NY 17:00 rollover)', () => {
      expect(timeframeToMobileMs('10m')).toBe(600_000);
      expect(timeframeToMobileMs('45m')).toBe(2_700_000);
      expect(timeframeToMobileMs('3h')).toBe(10_800_000);
      expect(timeframeToMobileMs('2D')).toBe(172_800_000);

      expect(resolveMobileBaseFetchPlan('10m')).toEqual({ baseTf: '5m', needsResample: true, multiplier: 2 });
      expect(resolveMobileBaseFetchPlan('45m')).toEqual({ baseTf: '15m', needsResample: true, multiplier: 3 });
      expect(resolveMobileBaseFetchPlan('7m')).toEqual({ baseTf: '1m', needsResample: true, multiplier: 7 });
      expect(resolveMobileBaseFetchPlan('3h')).toEqual({ baseTf: '1h', needsResample: true, multiplier: 3 });
      expect(resolveMobileBaseFetchPlan('2D')).toEqual({ baseTf: '1D', needsResample: true, multiplier: 2 });
      expect(resolveMobileBaseFetchPlan('15m')).toEqual({ baseTf: '15m', needsResample: false, multiplier: 1 });

      // 1. Forex 3h in Winter EST (NY 17:00 rollover = 22:00 UTC -> buckets at 22:00, 01:00, 04:00, 07:00 UTC!)
      const estBase = Date.UTC(2026, 11, 14, 22, 0, 0); // Mon 17:00 EST -> Tue trading day start
      expect(alignMobileCandleBucketOpenMs(Date.UTC(2026, 11, 15, 0, 30, 0), '3h', EURUSD_SYMBOL)).toBe(estBase);
      expect(alignMobileCandleBucketOpenMs(Date.UTC(2026, 11, 15, 3, 15, 0), '3h', EURUSD_SYMBOL)).toBe(
        Date.UTC(2026, 11, 15, 1, 0, 0),
      );
      // Summer EDT (July -> NY 17:00 rollover = 21:00 UTC -> 3h buckets at 21:00, 00:00, 03:00 UTC)
      expect(alignMobileCandleBucketOpenMs(Date.UTC(2026, 6, 14, 23, 30, 0), '3h', EURUSD_SYMBOL)).toBe(
        Date.UTC(2026, 6, 14, 21, 0, 0),
      );

      const fx1hBars: CanonicalCandle[] = [0, 1, 2, 3, 4, 5].map((h) => ({
        instrumentId: EURUSD_SYMBOL.id,
        symbol: 'EURUSD',
        timeframe: '1h',
        openTimeMs: estBase + h * 3_600_000,
        open: 1.08 + h * 0.001,
        high: 1.082 + h * 0.001,
        low: 1.079 + h * 0.001,
        close: 1.081 + h * 0.001,
        volume: 100,
        isComplete: true,
        source: 'TEST',
        ingestedAt: new Date(estBase + h * 3_600_000).toISOString(),
      }));
      const fx3h = resampleMobileCandles(fx1hBars, '3h', EURUSD_SYMBOL, estBase + 10 * 3_600_000);
      expect(fx3h).toHaveLength(2);
      expect(fx3h[0].openTimeMs).toBe(estBase); // 22:00 UTC
      expect(fx3h[1].openTimeMs).toBe(estBase + 3 * 3_600_000); // 01:00 UTC
      expect(fx3h[0].open).toBeCloseTo(1.08, 5);
      expect(fx3h[0].high).toBeCloseTo(1.084, 5);
      expect(fx3h[0].low).toBeCloseTo(1.079, 5);
      expect(fx3h[0].close).toBeCloseTo(1.083, 5);
      expect(fx3h[0].volume).toBe(300);

      // 2. NSE 45m anchors strictly to 09:15 IST (03:45 UTC): 09:15..10:00, 10:00..10:45
      const nseOpenUtc = Date.UTC(2026, 11, 14, 3, 45, 0); // 09:15 IST
      expect(
        alignMobileCandleBucketOpenMs(Date.UTC(2026, 11, 14, 4, 20, 0), '45m', {
          provider: 'FYERS',
          symbol: 'NIFTY 50',
        }),
      ).toBe(nseOpenUtc);
      expect(
        alignMobileCandleBucketOpenMs(Date.UTC(2026, 11, 14, 4, 35, 0), '45m', {
          provider: 'FYERS',
          symbol: 'NIFTY 50',
        }),
      ).toBe(nseOpenUtc + 45 * 60_000);

      // 3. Countdown accuracy for custom 10m Crypto candle
      const bar10mOpen = Date.UTC(2026, 11, 14, 10, 0, 0);
      expect(formatMobileCandleCountdown('10m', bar10mOpen, BTC_SYMBOL, bar10mOpen + 3 * 60_000 + 15_000)).toBe(
        '06:45',
      );
    });

    it('fetches base interval via Worker proxy for custom timeframes and resamples cleanly with AbortSignal support', async () => {
      const requestedUrls: string[] = [];
      const baseStart = Date.UTC(2026, 11, 14, 10, 0, 0);
      const mockFetch = vi.fn(async (url: string) => {
        requestedUrls.push(url);
        const bars = Array.from({ length: 6 }, (_, i) => ({
          openTimeMs: baseStart + i * 5 * 60_000,
          open: 90_000 + i * 10,
          high: 90_050 + i * 10,
          low: 89_980 + i * 10,
          close: 90_010 + i * 10,
          volume: 50,
          isComplete: true,
        }));
        return new Response(JSON.stringify({ ok: true, candles: bars }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      const res = await fetchMobileOhlcCandles(
        BTC_SYMBOL,
        '10m',
        'https://worker.example.com',
        50,
        mockFetch,
      );
      expect(requestedUrls[0]).toContain('timeframe=5m');
      expect(res.candles).toHaveLength(3);
      expect(res.candles[0].timeframe).toBe('10m');
      expect(res.candles[0].openTimeMs).toBe(baseStart);
      expect(res.candles[1].openTimeMs).toBe(baseStart + 10 * 60_000);
      expect(res.candles[0].volume).toBe(100);
    });

    it('allows adding, rejecting invalid, persisting, selecting, and removing custom timeframes in MobileApp UI', async () => {
      // Adopt authenticated session so MobileApp opens directly into the chart workspace
      const validPayload = btoa(JSON.stringify({ sub: 'u_tf_test', exp: Math.floor(Date.now() / 1000) + 3600 }));
      sharedCloudSyncClient.adoptSession(`eyJhbGciOiJIUzI1NiJ9.${validPayload}.sig`, {
        id: 'u_tf_test',
        email: 'tf@insiderview.app',
        displayName: 'TF Tester',
      });

      // Render at mobile phone width (390px)
      Object.defineProperty(window, 'innerWidth', { value: 390, writable: true, configurable: true });
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ ok: true, candles: [] }), { status: 200 }),
      );

      await act(async () => {
        render(<MobileApp />);
      });

      const tfBtn = screen.getByTestId('mobile-timeframe-btn');
      fireEvent.click(tfBtn);
      expect(screen.getByTestId('mobile-custom-tf-section')).toBeTruthy();

      const input = screen.getByTestId('mobile-custom-tf-input') as HTMLInputElement;
      const unitSelect = screen.getByTestId('mobile-custom-tf-unit') as HTMLSelectElement;
      const addBtn = screen.getByTestId('mobile-custom-tf-add-btn');

      // 1. Reject invalid 0m & 10s with clear helper text
      fireEvent.change(input, { target: { value: '0' } });
      fireEvent.click(addBtn);
      expect(screen.getByTestId('mobile-custom-tf-error')).toBeTruthy();

      fireEvent.change(input, { target: { value: '10s' } });
      fireEvent.click(addBtn);
      expect(screen.getByTestId('mobile-custom-tf-error').textContent?.toLowerCase()).toContain('seconds');

      // 2. Add valid custom 10m -> selects immediately & persists
      fireEvent.change(input, { target: { value: '10' } });
      fireEvent.change(unitSelect, { target: { value: 'm' } });
      fireEvent.click(addBtn);
      expect(screen.getByTestId('mobile-timeframe-btn').textContent).toContain('10m');
      expect(JSON.parse(localStorage.getItem(MOBILE_CUSTOM_TF_STORAGE_KEY) || '[]')).toContain('10m');

      // 3. Re-open menu, add 3h, verify both chips exist, then remove 10m chip cleanly
      fireEvent.click(screen.getByTestId('mobile-timeframe-btn'));
      expect(screen.getByTestId('mobile-custom-tf-chip-10m')).toBeTruthy();

      fireEvent.change(screen.getByTestId('mobile-custom-tf-input'), { target: { value: '3' } });
      fireEvent.change(screen.getByTestId('mobile-custom-tf-unit'), { target: { value: 'h' } });
      fireEvent.click(screen.getByTestId('mobile-custom-tf-add-btn'));
      expect(screen.getByTestId('mobile-timeframe-btn').textContent).toContain('3h');

      fireEvent.click(screen.getByTestId('mobile-timeframe-btn'));
      expect(screen.getByTestId('mobile-custom-tf-chip-3h')).toBeTruthy();
      fireEvent.click(screen.getByTestId('mobile-custom-tf-remove-10m'));
      expect(screen.queryByTestId('mobile-custom-tf-chip-10m')).toBeNull();
      expect(JSON.parse(localStorage.getItem(MOBILE_CUSTOM_TF_STORAGE_KEY) || '[]')).toEqual(['3h']);
    });
  });

  // =========================================================================
  // PART 2: RUNNING TRADE SL / TP PROJECTED P&L ON MOBILE CHART
  // =========================================================================
  describe('Part 2: Running Trade SL / TP Projected Profit & Loss on Mobile Chart', () => {
    it('computes exact projected P&L across Crypto USD, Forex Lots USD, NSE Options INR, CoinDCX INR, trailing SL, and breakeven', () => {
      // 1. Crypto LONG: entry 90,000, qty 0.5 BTC -> SL 89,000 = -$500, TP 92,500 = +$1,250, Trailing SL 90,600 = +$300, Breakeven 90,000 = $0.00
      const btcLong: MobilePaperPosition = {
        id: 'pos-btc-long',
        accountId: 'binance_usd',
        currency: 'USD',
        instrumentId: BTC_SYMBOL.id,
        symbol: 'BTCUSDT',
        side: 'LONG',
        qty: 0.5,
        entryPrice: 90_000,
        slPrice: 89_000,
        tpPrice: 92_500,
        pricePrecision: 2,
        openedAtMs: Date.now(),
      };
      expect(estimatePositionTargetPnl({ position: btcLong, targetPrice: 89_000, quotes: {} }).projectedPnl).toBe(-500);
      expect(estimatePositionTargetPnl({ position: btcLong, targetPrice: 92_500, quotes: {} }).projectedPnl).toBe(1250);
      expect(estimatePositionTargetPnl({ position: btcLong, targetPrice: 90_600, quotes: {} }).projectedPnl).toBe(300);
      const beRes = estimatePositionTargetPnl({ position: btcLong, targetPrice: 90_000, quotes: {} });
      expect(beRes.projectedPnl).toBe(0);
      expect(formatProjectedPnlBadge(beRes.projectedPnl, beRes.currency)).toBe('$0.00');

      // 2. Forex SHORT EURUSD: 0.10 Lot (= 10,000 units), entry 1.10000 -> SL 1.10500 = -$50, TP 1.09000 = +$100, Trailing SL 1.09800 = +$20
      const fxShort: MobilePaperPosition = {
        id: 'pos-fx-short',
        accountId: 'exness_usd',
        currency: 'USD',
        instrumentId: EURUSD_SYMBOL.id,
        symbol: 'EURUSD',
        side: 'SHORT',
        qty: 0.1,
        entryPrice: 1.1,
        slPrice: 1.105,
        tpPrice: 1.09,
        pricePrecision: 5,
        openedAtMs: Date.now(),
      };
      expect(estimatePositionTargetPnl({ position: fxShort, targetPrice: 1.105, quotes: {} }).projectedPnl).toBe(-50);
      expect(estimatePositionTargetPnl({ position: fxShort, targetPrice: 1.09, quotes: {} }).projectedPnl).toBe(100);
      expect(estimatePositionTargetPnl({ position: fxShort, targetPrice: 1.098, quotes: {} }).projectedPnl).toBe(20);

      // 3. NSE Option LONG: 2 Lots x 75 = 150 units, entry ₹150 -> SL ₹140 = -₹1,500, TP ₹180 = +₹4,500
      const nseOptLong: MobilePaperPosition = {
        id: 'pos-nse-opt',
        accountId: 'nse_inr',
        currency: 'INR',
        instrumentId: NSE_OPTION_SYMBOL.id,
        symbol: NSE_OPTION_SYMBOL.symbol,
        side: 'LONG',
        qty: 150,
        lots: 2,
        lotSize: 75,
        entryPrice: 150,
        slPrice: 140,
        tpPrice: 180,
        pricePrecision: 2,
        openedAtMs: Date.now(),
        optionMeta: NSE_OPTION_SYMBOL.optionMeta,
      };
      const nseSl = estimatePositionTargetPnl({ position: nseOptLong, targetPrice: 140, quotes: {} });
      const nseTp = estimatePositionTargetPnl({ position: nseOptLong, targetPrice: 180, quotes: {} });
      expect(nseSl).toMatchObject({ projectedPnl: -1500, currency: 'INR' });
      expect(nseTp).toMatchObject({ projectedPnl: 4500, currency: 'INR' });
      expect(formatProjectedPnlBadge(nseSl.projectedPnl, nseSl.currency)).toBe('-₹1,500.00');
      expect(formatProjectedPnlBadge(nseTp.projectedPnl, nseTp.currency)).toBe('+₹4,500.00');

      // 4. CoinDCX Futures INR wallet: USD-quoted delta converted cleanly to INR via live USDINR FX
      const cdxPos: MobilePaperPosition = {
        id: 'pos-cdx-inr',
        accountId: 'coindcx_usd',
        currency: 'INR',
        instrumentId: COINDCX_FUT_SYMBOL.id,
        symbol: 'BTCUSDT',
        side: 'LONG',
        qty: 0.1,
        entryPrice: 90_000,
        slPrice: 89_000,
        tpPrice: 92_000,
        pricePrecision: 2,
        openedAtMs: Date.now(),
      };
      const cdxTp = estimatePositionTargetPnl({
        position: cdxPos,
        targetPrice: 92_000,
        quotes: { 'EXNESS:FOREX:USDINR': { price: 85, changePct: 0 } },
      });
      // +$200 USD * 85 INR/USD = +₹17,000.00
      expect(cdxTp.currency).toBe('INR');
      expect(cdxTp.projectedPnl).toBeCloseTo(17_000, 1);
    });

    it('renders projected P&L on running position SL/TP chart pills, flips trailing SL to green profit, and updates live at 60 FPS during drag without localStorage writes', () => {
      const controller = {
        getPlotAreaBounds: () => ({ left: 0, top: 0, width: 340, height: 400 }),
        priceToCoordinate: (price: number) => 400 - (price - 80) * 40, // 80 -> y=400, 90 -> y=0 (10px = 0.25 price)
        coordinateToPrice: (y: number) => 80 + (400 - y) / 40,
        setScrollEnabled: vi.fn(),
        subscribeAfterPaint: () => () => {},
        subscribeVisibleRangeChange: () => () => {},
        hasAfterPaintSupport: () => true,
        getViewportSyncSignature: () => 'sig-1',
      } as unknown as CandlestickChartController;

      const oilSymbol: MobileSymbolEntry = {
        id: 'BINANCE:SPOT:SOLUSDT',
        symbol: 'SOLUSDT',
        displayName: 'SOL / USDT',
        provider: 'BINANCE_SPOT',
        productType: 'SPOT',
        category: 'CRYPTO',
        pricePrecision: 2,
        pipSize: 0.01,
      };
      const sizing = getMobileSymbolOrderSizing(oilSymbol, 84);
      const runningPos: MobilePaperPosition = {
        id: 'pos-sol-run',
        accountId: 'binance_usd',
        currency: 'USD',
        instrumentId: oilSymbol.id,
        symbol: 'SOLUSDT',
        side: 'LONG',
        qty: 100,
        entryPrice: 83.0,
        slPrice: 82.0, // -$100.00
        tpPrice: 86.0, // +$300.00 (3.0R)
        pricePrecision: 2,
        openedAtMs: Date.now(),
      };

      const onUpdatePositionSlTp = vi.fn();
      const setItemSpy = vi.spyOn(mockStorage, 'setItem');
      const origRaf = window.requestAnimationFrame;
      const origCaf = window.cancelAnimationFrame;
      window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        cb(performance.now());
        return 1;
      }) as typeof window.requestAnimationFrame;
      window.cancelAnimationFrame = vi.fn();

      try {
        render(
          <MobileOrderLinesOverlay
            controller={controller}
            activeSymbol={oilSymbol}
            livePrice={84.5}
            orderQty={100}
            sizing={sizing}
            quotes={{ [oilSymbol.id]: { price: 84.5, changePct: 1.2 } }}
            hapticsEnabled={false}
            draftPlan={null}
            onUpdateDraftPlan={vi.fn()}
            onConfirmDraftPlan={vi.fn()}
            pendingOrders={[]}
            onUpdatePendingOrder={vi.fn()}
            onCancelPendingOrder={vi.fn()}
            openPositions={[runningPos]}
            onUpdatePositionSlTp={onUpdatePositionSlTp}
            onClosePosition={vi.fn()}
          />,
        );

        // Resting SL & TP pills display exact projected P&L + R:R
        const slPnlEl = screen.getByTestId('mobile-open-pos-sl-pnl-pos-sol-run');
        const tpPnlEl = screen.getByTestId('mobile-open-pos-tp-pnl-pos-sol-run');
        expect(slPnlEl.textContent).toBe('(-$100.00)');
        expect(slPnlEl.getAttribute('data-pnl-sign')).toBe('loss');
        expect(tpPnlEl.textContent).toBe('(+$300.00)');
        expect(tpPnlEl.getAttribute('data-pnl-sign')).toBe('profit');
        expect(screen.getByTestId('mobile-open-pos-tp-pos-sol-run').textContent).toContain('3.0R');

        // Drag SL UPWARD past entry 83.00 to 84.00 (y = 400 - (84-80)*40 = 240) -> Trailing SL locked in +$100.00 PROFIT!
        const slLine = screen.getByTestId('mobile-open-pos-sl-pos-sol-run');
        const dragPill = slLine.querySelector('div[style*="cursor: ns-resize"]') as HTMLElement;
        expect(dragPill).toBeTruthy();

        fireEvent.pointerDown(dragPill, { pointerId: 3, clientY: 320 });
        act(() => {
          const moveEv = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientY: 240 });
          Object.defineProperty(moveEv, 'pointerId', { value: 3 });
          window.dispatchEvent(moveEv);
        });

        // Live drag updates projected P&L & floating HUD immediately with ZERO parent commit or localStorage thrashing!
        expect(screen.getByTestId('mobile-open-pos-sl-pnl-pos-sol-run').textContent).toBe('(+$100.00)');
        expect(screen.getByTestId('mobile-open-pos-sl-pnl-pos-sol-run').getAttribute('data-pnl-sign')).toBe('profit');
        const dragHud = screen.getByTestId('mobile-drag-pnl-hud');
        expect(dragHud.textContent).toContain('SL · 84.00');
        expect(dragHud.textContent).toContain('+$100.00');
        expect(onUpdatePositionSlTp).not.toHaveBeenCalled();
        expect(setItemSpy).not.toHaveBeenCalled();

        // Release commits once
        act(() => {
          const upEv = new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientY: 240 });
          Object.defineProperty(upEv, 'pointerId', { value: 3 });
          window.dispatchEvent(upEv);
        });
        expect(onUpdatePositionSlTp).toHaveBeenCalledTimes(1);
        expect(onUpdatePositionSlTp).toHaveBeenCalledWith('pos-sol-run', { slPrice: 84 });
        expect(screen.queryByTestId('mobile-drag-pnl-hud')).toBeNull();
      } finally {
        window.requestAnimationFrame = origRaf;
        window.cancelAnimationFrame = origCaf;
      }
    });

    it('re-projects running position SL/TP lines cleanly in LOG and PERCENT price scale modes', () => {
      const container = document.createElement('div');
      Object.defineProperty(container, 'clientWidth', { value: 380, configurable: true });
      Object.defineProperty(container, 'clientHeight', { value: 420, configurable: true });
      document.body.appendChild(container);

      const controller = new CandlestickChartController({
        container,
        settings: { ...DEFAULT_CHART_SETTINGS, scaleMarginTop: 0, scaleMarginBottom: 0 },
      });
      const t0 = Date.UTC(2026, 11, 14, 10, 0, 0);
      controller.setCandles([
        {
          instrumentId: BTC_SYMBOL.id,
          symbol: 'BTCUSDT',
          timeframe: '1h',
          openTimeMs: t0,
          open: 100,
          high: 120,
          low: 100,
          close: 115,
          volume: 10,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '',
        },
        {
          instrumentId: BTC_SYMBOL.id,
          symbol: 'BTCUSDT',
          timeframe: '1h',
          openTimeMs: t0 + 3_600_000,
          open: 115,
          high: 1_000,
          low: 110,
          close: 950,
          volume: 20,
          isComplete: true,
          source: 'TEST',
          ingestedAt: '',
        },
      ]);

      const origRaf = window.requestAnimationFrame;
      window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        cb(performance.now());
        return 1;
      }) as typeof window.requestAnimationFrame;

      try {
        const pos: MobilePaperPosition = {
          id: 'pos-log-scale',
          accountId: 'binance_usd',
          currency: 'USD',
          instrumentId: BTC_SYMBOL.id,
          symbol: 'BTCUSDT',
          side: 'LONG',
          qty: 1,
          entryPrice: 300,
          slPrice: 200,
          tpPrice: 500,
          pricePrecision: 2,
          openedAtMs: t0,
        };

        const { unmount } = render(
          <MobileOrderLinesOverlay
            controller={controller}
            activeSymbol={BTC_SYMBOL}
            livePrice={400}
            orderQty={1}
            sizing={getMobileSymbolOrderSizing(BTC_SYMBOL, 400)}
            quotes={{}}
            hapticsEnabled={false}
            draftPlan={null}
            onUpdateDraftPlan={vi.fn()}
            onConfirmDraftPlan={vi.fn()}
            pendingOrders={[]}
            onUpdatePendingOrder={vi.fn()}
            onCancelPendingOrder={vi.fn()}
            openPositions={[pos]}
            onUpdatePositionSlTp={vi.fn()}
            onClosePosition={vi.fn()}
          />,
        );

        const tpLine = screen.getByTestId('mobile-open-pos-tp-pos-log-scale');
        const linearTransform = tpLine.style.transform;

        act(() => {
          controller.applySettings({ priceScaleMode: 'logarithmic', logScale: true });
        });
        const logTransform = tpLine.style.transform;
        expect(logTransform).not.toBe(linearTransform);

        act(() => {
          controller.applySettings({ priceScaleMode: 'percentage', logScale: false });
        });
        const pctTransform = tpLine.style.transform;
        expect(pctTransform).not.toBe(logTransform);

        unmount();
      } finally {
        window.requestAnimationFrame = origRaf;
        controller.dispose();
        container.remove();
      }
    });
  });

  // =========================================================================
  // PART 3: ANDROID KEYBOARD STABILITY, MONTH (M) CUSTOM TF & CHART SHARE
  // =========================================================================
  describe('Part 3: Android Custom TF Keyboard Focus, Month (M) Support & Chart Share with Levels', () => {
    it('supports Month (M) custom timeframes end-to-end (parser, unit options, base fetch plan & quarterly resampling)', () => {
      expect(MOBILE_CUSTOM_UNIT_OPTIONS.some((u) => u.unit === 'M')).toBe(true);

      expect(parseMobileCustomTimeframeInput('3', 'M')).toEqual({
        ok: true,
        parsed: { canonical: '3M', count: 3, unit: 'M', label: '3 Months' },
      });
      expect(parseMobileCustomTimeframeInput('6M', 'm')).toEqual({
        ok: true,
        parsed: { canonical: '6M', count: 6, unit: 'M', label: '6 Months' },
      });
      expect(parseMobileCustomTimeframeInput('2mo', 'm')).toEqual({
        ok: true,
        parsed: { canonical: '2M', count: 2, unit: 'M', label: '2 Months' },
      });
      expect(parseMobileCustomTimeframeInput('0', 'M').ok).toBe(false);
      expect(parseMobileCustomTimeframeInput('61', 'M').ok).toBe(false);

      expect(resolveMobileBaseFetchPlan('3M')).toEqual({ baseTf: '1M', needsResample: true, multiplier: 3 });
      expect(resolveMobileBaseFetchPlan('6M')).toEqual({ baseTf: '1M', needsResample: true, multiplier: 6 });

      // Calendar alignment for multi-month buckets (Feb 15 -> Jan 1 for 3M; May 20 -> Apr 1 for 3M)
      expect(alignCandleBucketOpenMs(Date.UTC(2026, 1, 15), '3M')).toBe(Date.UTC(2026, 0, 1));
      expect(alignCandleBucketOpenMs(Date.UTC(2026, 4, 20), '3M')).toBe(Date.UTC(2026, 3, 1));
      expect(alignMobileCandleBucketOpenMs(Date.UTC(2026, 4, 20), '3M', BTC_SYMBOL)).toBe(Date.UTC(2026, 3, 1));

      // Resample 6 continuous monthly bars (Jan..Jun 2026) -> 2 quarterly 3M bars
      const monthlyBars: CanonicalCandle[] = [0, 1, 2, 3, 4, 5].map((m) => ({
        instrumentId: BTC_SYMBOL.id,
        symbol: 'BTCUSDT',
        timeframe: '1M',
        openTimeMs: Date.UTC(2026, m, 1),
        open: 100 + m * 10,
        high: 115 + m * 10,
        low: 95 + m * 10,
        close: 110 + m * 10,
        volume: 50,
        isComplete: true,
        source: 'TEST',
        ingestedAt: '',
      }));

      const quarterly = resampleMobileCandles(monthlyBars, '3M', BTC_SYMBOL);
      expect(quarterly).toHaveLength(2);
      expect(quarterly[0].openTimeMs).toBe(Date.UTC(2026, 0, 1));
      expect(quarterly[0].open).toBe(100);
      expect(quarterly[0].high).toBe(135);
      expect(quarterly[0].low).toBe(95);
      expect(quarterly[0].close).toBe(130);
      expect(quarterly[0].volume).toBe(150);
      expect(quarterly[1].openTimeMs).toBe(Date.UTC(2026, 3, 1));
      expect(quarterly[1].open).toBe(130);
      expect(quarterly[1].close).toBe(160);
    });

    it('keeps mobile custom timeframe input mounted & focused when Android soft keyboard shrinks visualViewport', async () => {
      const origWidth = window.innerWidth;
      const origHeight = window.innerHeight;
      const origVisualViewport = window.visualViewport;
      const origFetch = globalThis.fetch;

      const vvListeners = new Set<EventListener>();
      const fakeVv = {
        width: 390,
        height: 844,
        offsetLeft: 0,
        offsetTop: 0,
        pageLeft: 0,
        pageTop: 0,
        scale: 1,
        addEventListener: (_type: string, fn: EventListener) => {
          vvListeners.add(fn);
        },
        removeEventListener: (_type: string, fn: EventListener) => {
          vvListeners.delete(fn);
        },
      };

      Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true });
      Object.defineProperty(window, 'visualViewport', { value: fakeVv, configurable: true });

      vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
        serverUrl: 'https://insiderview-cloud-sync.insiderview-app.workers.dev',
        token: 'mock.valid.jwt',
        refreshToken: 'mock-refresh',
        user: { id: 'u1', email: 'trader@insiderview.in', displayName: 'Trader' },
        deviceId: 'dev-test-1',
        autoSyncEnabled: true,
        syncing: false,
        lastSyncedAtMs: Date.now(),
        lastSyncError: null,
        tombstones: {},
      } as unknown as ReturnType<typeof sharedCloudSyncClient.getState>);
      vi.spyOn(sharedCloudSyncClient, 'subscribe').mockReturnValue(() => {});
      vi.spyOn(sharedCloudSyncClient, 'hydrateFromNativeSecureVault').mockResolvedValue(false);
      vi.spyOn(sharedCloudSyncClient, 'ensureFreshAccessToken').mockResolvedValue('mock.valid.jwt');
      vi.spyOn(sharedCloudSyncClient, 'syncNow').mockResolvedValue({
        ok: true,
        pushedCount: 0,
        pulledCount: 0,
        syncedAtMs: Date.now(),
        merged: null,
      } as unknown as Awaited<ReturnType<typeof sharedCloudSyncClient.syncNow>>);
      globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, candles: [], symbols: [] }) })) as unknown as typeof fetch;

      try {
        const { unmount } = render(<MobileApp />);

        // Open mobile bottom timeframe selector
        fireEvent.click(screen.getByTestId('mobile-timeframe-btn'));
        const input = screen.getByTestId('mobile-custom-tf-input') as HTMLInputElement;
        const unitSel = screen.getByTestId('mobile-custom-tf-unit') as HTMLSelectElement;

        // Verify Month ('M') is available in the unit dropdown
        const optionValues = Array.from(unitSel.options).map((o) => o.value);
        expect(optionValues).toContain('M');

        // Focus input and simulate Android adjustResize keyboard opening (-320px viewport drop)
        act(() => {
          input.focus();
          fireEvent.focusIn(input);
          fakeVv.height = 524;
          Object.defineProperty(window, 'innerHeight', { value: 524, configurable: true });
          for (const fn of vvListeners) fn(new Event('resize'));
          window.dispatchEvent(new Event('resize'));
        });

        // Bottom tabbar hides for keyboard, BUT timeframe menu + input MUST remain mounted and focused!
        expect(screen.queryByTestId('mobile-tv-tabbar')).toBeNull();
        expect(screen.getByTestId('mobile-timeframe-menu')).toBeTruthy();
        const sameInput = screen.getByTestId('mobile-custom-tf-input') as HTMLInputElement;
        expect(sameInput).toBe(input);
        expect(document.activeElement).toBe(input);

        // Add '3M' while keyboard is open
        fireEvent.change(unitSel, { target: { value: 'M' } });
        fireEvent.change(input, { target: { value: '3' } });
        fireEvent.click(screen.getByTestId('mobile-custom-tf-add-btn'));

        // Keyboard closes -> bottom bar restores -> selected timeframe is now 3M
        act(() => {
          fakeVv.height = 844;
          Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true });
          for (const fn of vvListeners) fn(new Event('resize'));
        });
        expect(screen.getByTestId('mobile-timeframe-btn').textContent).toContain('3M');

        // Verify top-of-chart Share button is rendered on Mobile Chart header
        expect(screen.getByTestId('mobile-header-share-btn')).toBeTruthy();

        unmount();
      } finally {
        Object.defineProperty(window, 'innerWidth', { value: origWidth, configurable: true });
        Object.defineProperty(window, 'innerHeight', { value: origHeight, configurable: true });
        Object.defineProperty(window, 'visualViewport', { value: origVisualViewport, configurable: true });
        globalThis.fetch = origFetch;
      }
    });

    it('captures chart snapshot with drawings, open position SL/TP, pending order & alert levels, and routes to Android native share', async () => {
      const fakeCtx = {
        scale: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        quadraticCurveTo: vi.fn(),
        closePath: vi.fn(),
        stroke: vi.fn(),
        fill: vi.fn(),
        fillText: vi.fn(),
        measureText: vi.fn(() => ({ width: 52 })),
        save: vi.fn(),
        restore: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        drawImage: vi.fn(),
        setLineDash: vi.fn(),
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        globalAlpha: 1,
      };
      const origCreateEl = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
        const el = origCreateEl(tagName);
        if (tagName.toLowerCase() === 'canvas') {
          Object.defineProperty(el, 'getContext', {
            value: () => fakeCtx,
            configurable: true,
          });
          Object.defineProperty(el, 'toDataURL', {
            value: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            configurable: true,
          });
        }
        return el;
      }) as typeof document.createElement);

      const mockController = {
        getPlotAreaBounds: () => ({ left: 0, top: 0, width: 340, height: 420 }),
        priceToCoordinate: (p: number) => 420 - ((p - 90) / 30) * 420,
        timeToCoordinate: () => 120,
      } as unknown as CandlestickChartController;

      const t0 = Date.UTC(2026, 11, 20, 10, 0, 0);
      const snap = await captureMobileChartWithLevelsSnapshot({
        chartMainEl: null,
        chartHostEl: null,
        controller: mockController,
        activeSymbol: BTC_SYMBOL,
        timeframe: '15m',
        latestBar: {
          instrumentId: BTC_SYMBOL.id,
          symbol: 'BTCUSDT',
          timeframe: '15m',
          openTimeMs: t0,
          open: 100,
          high: 112,
          low: 96,
          close: 105,
          volume: 420,
          isComplete: false,
          source: 'TEST',
          ingestedAt: '',
        },
        livePrice: 105,
        barDeltaPct: 1.85,
        indicatorLabels: ['EMA 20', 'VWAP'],
        drawings: [
          {
            id: 'd-hline',
            instrumentId: BTC_SYMBOL.id,
            tool: 'hline',
            points: [{ timeSec: Math.floor(t0 / 1000), price: 110 }],
            color: '#38BDF8',
            text: 'Resistance 110',
            createdAtMs: t0,
          },
          {
            id: 'd-fib',
            instrumentId: BTC_SYMBOL.id,
            tool: 'fibRetracement',
            points: [
              { timeSec: Math.floor((t0 - 3600_000) / 1000), price: 96 },
              { timeSec: Math.floor(t0 / 1000), price: 112 },
            ],
            color: '#A855F7',
            createdAtMs: t0,
          },
        ],
        openPositions: [
          {
            id: 'pos-share-1',
            accountId: 'binance_usd',
            currency: 'USD',
            instrumentId: BTC_SYMBOL.id,
            symbol: 'BTCUSDT',
            side: 'LONG',
            qty: 2,
            entryPrice: 102,
            slPrice: 97,
            tpPrice: 114,
            pricePrecision: 2,
            openedAtMs: t0,
          },
        ],
        pendingOrders: [
          {
            id: 'ord-share-1',
            accountId: 'binance_usd',
            currency: 'USD',
            instrumentId: BTC_SYMBOL.id,
            symbol: 'BTCUSDT',
            side: 'LONG',
            orderType: 'BUY_LIMIT',
            qty: 1,
            limitPrice: 98,
            pricePrecision: 2,
            createdAtMs: t0,
          },
        ],
        alerts: [
          {
            id: 'al-share-1',
            instrumentId: BTC_SYMBOL.id,
            price: 111,
            status: 'ACTIVE',
            note: 'Breakout',
          },
        ],
        palette: {
          bg: '#0B0F19',
          surface: '#111827',
          border: '#1F2937',
          text: '#E2E8F0',
          textStrong: '#F8FAFC',
          muted: '#94A3B8',
          green: '#10B981',
          red: '#F43F5E',
          accent: '#2563EB',
          isLight: false,
        },
        nowMs: t0,
      });

      expect(snap.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
      expect(snap.fileName).toContain('Insiderview_BTCUSDT_15m_');
      expect(snap.drawingsRenderedCount).toBe(2);
      // 2 drawings + 3 position lines (entry, SL, TP) + 1 pending order + 1 active alert = 7 levels
      expect(snap.levelsRenderedCount).toBe(7);

      // Verify native Android APK share bridge routing (works under FLAG_SECURE)
      const shareChartImageMock = vi.fn().mockResolvedValue({ ok: true, method: 'android_native_share' });
      const win = window as unknown as { Capacitor?: unknown };
      const prevCap = win.Capacitor;
      win.Capacitor = {
        isNativePlatform: () => true,
        Plugins: {
          InsiderviewNative: {
            shareChartImage: shareChartImageMock,
          },
        },
      };
      try {
        const shareRes = await shareMobileChartSnapshot({
          dataUrl: snap.dataUrl,
          fileName: snap.fileName,
          title: snap.title,
          text: snap.caption,
        });
        expect(shareRes).toEqual({ ok: true, method: 'android_native_share' });
        expect(shareChartImageMock).toHaveBeenCalledTimes(1);
        expect(shareChartImageMock).toHaveBeenCalledWith({
          base64Png: snap.dataUrl,
          fileName: snap.fileName,
          title: snap.title,
          text: snap.caption,
        });
      } finally {
        win.Capacitor = prevCap;
      }
    });
  });
});
