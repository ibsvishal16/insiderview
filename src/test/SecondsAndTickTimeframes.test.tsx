import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { useAppStore } from '../store/useAppStore';
import { sanitizeUserWorkspacePreferences } from '../store/sanitizers';
import {
  TIMEFRAME_UNIT_OPTIONS,
  isSecondsTimeframe,
  isTickTimeframe,
  parseTimeframeInput,
  sortTimeframesAscending,
} from '../utils/timeframe';
import {
  resolveMobileBaseFetchPlan,
  timeframeToMobileMs,
} from '../mobile/mobileTimeframeAlign';
import {
  fetchMobileOhlcCandles,
  type MobileSymbolEntry,
} from '../mobile/mobileMarketFeed';
import { TickAggregatorEngine } from '../chart-engine/tick-aggregator';
import { hasUnexpectedCandleTimeGap } from '../mobile/webHistoryCache';
import { isBinanceWsNativeTimeframe } from '../../electron/feeds/binance-ws-stream';
import { expandMinuteCandlesToSeconds } from '../../electron/feeds/timeframe-utils';

const BTC_FUTURES: MobileSymbolEntry = {
  id: 'BINANCE_FUTURES:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'BTC/USDT Perp',
  provider: 'BINANCE_FUTURES',
  productType: 'FUTURES',
  category: 'CRYPTO',
  pricePrecision: 2,
  pipSize: 0.1,
};

const EURUSD_FX: MobileSymbolEntry = {
  id: 'EXNESS:FOREX:EURUSD',
  symbol: 'EURUSD',
  displayName: 'EUR / USD',
  provider: 'EXNESS_API',
  productType: 'FOREX',
  category: 'FOREX',
  pricePrecision: 5,
  pipSize: 0.0001,
};

describe('Seconds & Tick Timeframes (Chart Interval Popover + Data Pipeline)', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        activeTimeframe: '1m',
        favoriteTimeframes: ['1m', '15m', '1h', '4h', '1D'],
        customTimeframes: [],
      });
    });
  });

  it('renders TradingView-style Chart interval sections with all Seconds and Ticks pills', () => {
    render(<TopToolbar />);
    fireEvent.click(screen.getByTestId('timeframe-dropdown-btn'));

    expect(screen.getByText('Chart interval')).toBeInTheDocument();
    expect(screen.getByTestId('tf-search-add-input')).toBeInTheDocument();

    for (const secTf of ['1s', '5s', '10s', '15s', '30s', '45s']) {
      expect(screen.getByTestId(`tf-option-${secTf}`)).toBeInTheDocument();
    }
    for (const minTf of ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m']) {
      expect(screen.getByTestId(`tf-option-${minTf}`)).toBeInTheDocument();
    }
    for (const hrTf of ['1h', '2h', '3h', '4h', '6h', '12h']) {
      expect(screen.getByTestId(`tf-option-${hrTf}`)).toBeInTheDocument();
    }
    for (const dayTf of ['1D', '1W', '1M', '3M', '6M', '12M']) {
      expect(screen.getByTestId(`tf-option-${dayTf}`)).toBeInTheDocument();
    }
    for (const tickTf of ['1T', '10T', '100T', '1000T']) {
      expect(screen.getByTestId(`tf-option-${tickTf}`)).toBeInTheDocument();
    }

    // Switching to 15s and 100T updates store activeTimeframe
    fireEvent.click(screen.getByTestId('tf-option-15s'));
    expect(useAppStore.getState().activeTimeframe).toBe('15s');

    fireEvent.click(screen.getByTestId('timeframe-dropdown-btn'));
    fireEvent.click(screen.getByTestId('tf-option-100T'));
    expect(useAppStore.getState().activeTimeframe).toBe('100T');
  });

  it('supports Search or add input and Custom Interval builder for Seconds and Ticks', () => {
    render(<TopToolbar />);
    fireEvent.click(screen.getByTestId('timeframe-dropdown-btn'));

    // Search or add: type custom 250T -> submits and switches immediately
    const searchInput = screen.getByTestId('tf-search-add-input');
    fireEvent.change(searchInput, { target: { value: '250T' } });
    expect(screen.getByTestId('tf-search-add-submit')).toHaveTextContent('Add 250T (250 Ticks)');
    fireEvent.submit(searchInput.closest('form')!);
    expect(useAppStore.getState().activeTimeframe).toBe('250T');
    expect(useAppStore.getState().customTimeframes).toContain('250T');

    // Custom Interval builder: Seconds unit ('7s') & Ticks unit ('500T')
    fireEvent.click(screen.getByTestId('timeframe-dropdown-btn'));
    expect(TIMEFRAME_UNIT_OPTIONS.some((u) => u.unit === 's')).toBe(true);
    expect(TIMEFRAME_UNIT_OPTIONS.some((u) => u.unit === 'T')).toBe(true);

    fireEvent.change(screen.getByTestId('custom-tf-number'), { target: { value: '7' } });
    fireEvent.change(screen.getByTestId('custom-tf-unit'), { target: { value: 's' } });
    fireEvent.click(screen.getByTestId('custom-tf-submit'));
    expect(useAppStore.getState().activeTimeframe).toBe('7s');
    expect(useAppStore.getState().customTimeframes).toContain('7s');

    fireEvent.change(screen.getByTestId('custom-tf-number'), { target: { value: '500' } });
    fireEvent.change(screen.getByTestId('custom-tf-unit'), { target: { value: 'T' } });
    fireEvent.click(screen.getByTestId('custom-tf-submit'));
    expect(useAppStore.getState().activeTimeframe).toBe('500T');
    expect(useAppStore.getState().customTimeframes).toContain('500T');
  });

  it('persists Seconds and Ticks cleanly in workspace sanitizer and sorts Ticks after time-based units', () => {
    const cleaned = sanitizeUserWorkspacePreferences({
      activeTimeframe: '5s',
      favoriteTimeframes: ['100T', '1s', '15m', '45s', '1T', '1D', '7s', '250T'],
      customTimeframes: ['7s', '250T'],
    });
    expect(cleaned.activeTimeframe).toBe('5s');
    expect(cleaned.customTimeframes).toEqual(['7s', '250T']);
    expect(cleaned.favoriteTimeframes).toEqual(['1s', '7s', '45s', '15m', '1D', '1T', '100T', '250T']);

    const cleanedTick = sanitizeUserWorkspacePreferences({
      activeTimeframe: '1000T',
      favoriteTimeframes: ['10T', '1000T'],
      customTimeframes: [],
    });
    expect(cleanedTick.activeTimeframe).toBe('1000T');
    expect(cleanedTick.favoriteTimeframes).toEqual(['10T', '1000T']);

    expect(sortTimeframesAscending(['100T', '1m', '5s', '1T', '1s', '1h'])).toEqual([
      '1s',
      '5s',
      '1m',
      '1h',
      '1T',
      '100T',
    ]);
    expect(isSecondsTimeframe('45s')).toBe(true);
    expect(isTickTimeframe('10T')).toBe(true);
    expect(parseTimeframeInput('100t')?.canonical).toBe('100T');
  });

  it('resolves Seconds duration/resample plans and routes Binance Futures 1s safely via Spot Vision REST', async () => {
    expect(timeframeToMobileMs('1s')).toBe(1_000);
    expect(timeframeToMobileMs('5s')).toBe(5_000);
    expect(timeframeToMobileMs('15s')).toBe(15_000);
    expect(timeframeToMobileMs('30s')).toBe(30_000);
    expect(timeframeToMobileMs('45s')).toBe(45_000);

    expect(resolveMobileBaseFetchPlan('1s')).toEqual({ baseTf: '1s', needsResample: false, multiplier: 1 });
    expect(resolveMobileBaseFetchPlan('5s')).toEqual({ baseTf: '1s', needsResample: true, multiplier: 5 });
    expect(resolveMobileBaseFetchPlan('45s')).toEqual({ baseTf: '1s', needsResample: true, multiplier: 45 });

    // Electron Binance WS native check: 1s is native ONLY on SPOT, never on FUTURES
    expect(isBinanceWsNativeTimeframe('1s', 'SPOT')).toBe(true);
    expect(isBinanceWsNativeTimeframe('1s', 'FUTURES')).toBe(false);
    expect(isBinanceWsNativeTimeframe('5s', 'SPOT')).toBe(false);

    // Mock 10 native 1s klines from Binance Vision and verify Futures 5s resamples to 2 clean 5s bars
    const baseMs = Date.UTC(2026, 11, 28, 12, 0, 0);
    const mockRows = Array.from({ length: 10 }, (_, idx) => [
      baseMs + idx * 1_000,
      String(50000 + idx),
      String(50005 + idx),
      String(49995 + idx),
      String(50001 + idx),
      '1.5',
      baseMs + idx * 1_000 + 999,
      '75000',
      10,
      '0.9',
      '45000',
      '0',
    ]);
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toContain('data-api.binance.vision/api/v3/klines');
      expect(url).toContain('interval=1s');
      return {
        ok: true,
        status: 200,
        json: async () => mockRows,
      } as unknown as Response;
    });

    const res5s = await fetchMobileOhlcCandles(BTC_FUTURES, '5s', '', 10, fetchMock);
    expect(res5s.candles).toHaveLength(2);
    expect(res5s.candles[0].openTimeMs).toBe(baseMs);
    expect(res5s.candles[0].open).toBe(50000);
    expect(res5s.candles[0].close).toBe(50005);
    expect(res5s.candles[1].openTimeMs).toBe(baseMs + 5_000);
    expect(res5s.candles[1].open).toBe(50005);
    expect(res5s.candles[1].close).toBe(50010);

    // Forex 1s graceful seed fallback from 1m bars when Worker lacks native 1s history
    const fxFetchMock = vi.fn(async (url: string) => {
      if (url.includes('timeframe=1s')) {
        return { ok: false, status: 400, json: async () => ({ ok: false }) } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          candles: [
            { openTimeMs: baseMs - 60_000, open: 1.0800, high: 1.0810, low: 1.0795, close: 1.0806, volume: 120, isComplete: true },
            { openTimeMs: baseMs, open: 1.0806, high: 1.0814, low: 1.0802, close: 1.0811, volume: 90, isComplete: true },
          ],
        }),
      } as unknown as Response;
    });
    const fx1s = await fetchMobileOhlcCandles(EURUSD_FX, '1s', 'https://mock.worker.dev', 60, fxFetchMock);
    expect(fx1s.candles.length).toBe(60);
    expect(fx1s.candles[fx1s.candles.length - 1].close).toBeCloseTo(1.0811, 5);
  });

  it('seeds 1T and 10T tick bars directly from real trade ticks with monotonic timestamps', () => {
    const engine = new TickAggregatorEngine();
    const baseMs = Date.UTC(2026, 11, 28, 12, 0, 0);
    const trades = Array.from({ length: 25 }, (_, i) => ({
      price: 50000 + i * 0.5,
      quantity: 0.25,
      timestampMs: baseMs + i * 50,
      side: (i % 2 === 0 ? 'BUY' : 'SELL') as 'BUY' | 'SELL',
    }));

    engine.seedFromTrades('BINANCE_SPOT:BTCUSDT', '10T', trades, {
      symbol: 'BTCUSDT',
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
    });
    const bars10T = engine.getCandles('BINANCE_SPOT:BTCUSDT', '10T');
    // 25 trades -> 2 completed 10T bars + 1 forming 5/10T bar = 3 bars
    expect(bars10T).toHaveLength(3);
    expect(bars10T[0].isComplete).toBe(true);
    expect(bars10T[1].isComplete).toBe(true);
    expect(bars10T[2].isComplete).toBe(false);
    expect(bars10T[0].openTimeMs).toBeLessThan(bars10T[1].openTimeMs);
    expect(bars10T[1].openTimeMs).toBeLessThan(bars10T[2].openTimeMs);
    expect(bars10T[0].volume).toBeCloseTo(2.5, 4);

    engine.seedFromTrades('BINANCE_SPOT:BTCUSDT', '1T', trades.slice(0, 5), {
      symbol: 'BTCUSDT',
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
    });
    const bars1T = engine.getCandles('BINANCE_SPOT:BTCUSDT', '1T');
    expect(bars1T).toHaveLength(5);
    expect(bars1T.every((b) => b.isComplete)).toBe(true);
  });

  it('prevents 1T future-timestamp drift, detects stale tick series, and catches sub-minute web cache gaps', () => {
    const engine = new TickAggregatorEngine();
    // 100 trades all inside a 3-second burst just before now
    const nowMs = Date.now();
    const startMs = nowMs - 3_000;
    const burstTrades = Array.from({ length: 100 }, (_, i) => ({
      price: 48000 + i * 0.1,
      quantity: 0.1,
      timestampMs: startMs + i * 25,
      side: (i % 2 === 0 ? 'BUY' : 'SELL') as 'BUY' | 'SELL',
    }));

    engine.seedFromTrades('BINANCE_SPOT:BTCUSDT', '1T', burstTrades, {
      symbol: 'BTCUSDT',
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
    });
    const bars = engine.getCandles('BINANCE_SPOT:BTCUSDT', '1T');
    expect(bars).toHaveLength(100);
    // Strictly increasing timestamps AND rightmost bar NEVER drifts into the future!
    for (let i = 1; i < bars.length; i += 1) {
      expect(bars[i].openTimeMs).toBeGreaterThan(bars[i - 1].openTimeMs);
    }
    expect(bars[bars.length - 1].openTimeMs).toBeLessThanOrEqual(nowMs);
    expect(engine.isSeriesStale('BINANCE_SPOT:BTCUSDT', '1T', 30_000)).toBe(false);
    expect(engine.isSeriesStale('BINANCE_SPOT:UNKNOWN', '100T', 30_000)).toBe(true);

    // Sub-minute gap detection catches 25s hole on 1s and 30s hole on 5s (previously allowed up to 61s!)
    const t0 = Date.UTC(2026, 11, 28, 12, 0, 0);
    expect(hasUnexpectedCandleTimeGap(t0, t0 + 25_000, '1s', 'BINANCE_SPOT:BTCUSDT')).toBe(true);
    expect(hasUnexpectedCandleTimeGap(t0, t0 + 3_000, '1s', 'BINANCE_SPOT:BTCUSDT')).toBe(false);
    expect(hasUnexpectedCandleTimeGap(t0, t0 + 30_000, '5s', 'BINANCE_SPOT:BTCUSDT')).toBe(true);
    // Tick charts allow variable inter-bar wall-clock spans
    expect(hasUnexpectedCandleTimeGap(t0, t0 + 600_000, '100T', 'BINANCE_SPOT:BTCUSDT')).toBe(false);
  });

  it('guards against mismatched Worker 1h fallback on 1s requests and expands Electron 1m bars to Ns cleanly', async () => {
    const baseMs = Date.UTC(2026, 11, 28, 12, 0, 0);
    // Simulate older Cloudflare Worker mistakenly returning 1h candles when asked for EURUSD 1s
    const buggyWorkerFetch = vi.fn(async (url: string) => {
      if (url.includes('timeframe=1s')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            candles: [
              { openTimeMs: baseMs - 3_600_000, open: 1.08, high: 1.085, low: 1.079, close: 1.082, volume: 500, isComplete: true },
              { openTimeMs: baseMs, open: 1.082, high: 1.086, low: 1.081, close: 1.084, volume: 450, isComplete: true },
            ],
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          candles: [
            { openTimeMs: baseMs - 60_000, open: 1.082, high: 1.084, low: 1.0815, close: 1.083, volume: 60, isComplete: true },
            { openTimeMs: baseMs, open: 1.083, high: 1.0845, low: 1.0825, close: 1.084, volume: 60, isComplete: true },
          ],
        }),
      } as unknown as Response;
    });

    const fxRes = await fetchMobileOhlcCandles(EURUSD_FX, '1s', 'https://old-worker.example.dev', 60, buggyWorkerFetch);
    expect(fxRes.candles).toHaveLength(60);
    // Verify 1s spacing (1000ms), NOT mismatched 1h spacing (3,600,000ms)
    expect(fxRes.candles[1].openTimeMs - fxRes.candles[0].openTimeMs).toBe(1_000);

    // Electron deterministic 1m -> 5s seed expansion for Forex/NSE/CoinDCX
    const electron1m = [
      {
        instrumentId: 'FYERS:NSE:NIFTY',
        symbol: 'NIFTY',
        provider: 'FYERS',
        productType: 'INDEX',
        timeframe: '1m',
        openTimeMs: baseMs - 60_000,
        open: 24500,
        high: 24520,
        low: 24490,
        close: 24515,
        volume: 600,
        isComplete: true,
        source: 'fyers_rest',
        updatedAtMs: baseMs,
      },
      {
        instrumentId: 'FYERS:NSE:NIFTY',
        symbol: 'NIFTY',
        provider: 'FYERS',
        productType: 'INDEX',
        timeframe: '1m',
        openTimeMs: baseMs,
        open: 24515,
        high: 24530,
        low: 24510,
        close: 24525,
        volume: 600,
        isComplete: true,
        source: 'fyers_rest',
        updatedAtMs: baseMs + 60_000,
      },
    ];
    const expanded5s = expandMinuteCandlesToSeconds(electron1m, '5s', 24);
    expect(expanded5s).toHaveLength(24);
    expect(expanded5s[1].openTimeMs - expanded5s[0].openTimeMs).toBe(5_000);
    expect(expanded5s[expanded5s.length - 1].close).toBeCloseTo(24525, 2);
  });
});
