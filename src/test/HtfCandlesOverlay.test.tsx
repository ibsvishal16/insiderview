import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CHART_SETTINGS,
  buildHtfCandleGroups,
  buildMergedHtfCandles,
  resampleCandlesToHtf,
  resolveEffectiveHtfTimeframes,
  sanitizeChartSettings,
  type CandlestickChartController,
} from '../chart-engine';
import { HtfCandlesOverlay } from '../components/chart/HtfCandlesOverlay';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

const makeCandle = (
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  timeframe = '15m',
  volume = 100,
): CanonicalCandle => ({
  symbol: 'BTCUSDT',
  timeframe,
  openTimeMs,
  open,
  high,
  low,
  close,
  volume,
  isComplete: true,
  source: 'TEST',
  ingestedAt: new Date(openTimeMs).toISOString(),
});

describe('HTF Candles Overlay Engine, Settings & UI', () => {
  beforeEach(() => {
    useAppStore.setState({
      activeTimeframe: '15m',
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    });
  });

  it('has safe default chart settings with showHtfCandles = false and clamps/sanitizes all HTF fields', () => {
    expect(DEFAULT_CHART_SETTINGS.showHtfCandles).toBe(false);
    expect(DEFAULT_CHART_SETTINGS.htfCandlesMode).toBe('single');
    expect(DEFAULT_CHART_SETTINGS.htfCandlesCustomTimeframes).toBe('4h');
    expect(DEFAULT_CHART_SETTINGS.htfCandlesCount).toBe(2);

    const sanitized = sanitizeChartSettings({
      showHtfCandles: true,
      htfCandlesHidden: true,
      htfCandlesMode: 'custom',
      htfCandlesCustomTimeframes: '1W, 4h, invalid, 4h, 1D, 1M',
      htfCandlesCount: 9, // clamped to 3
      htfCandlesOpacity: 0.1, // clamped to 0.3
      htfCandlesRightOffset: 500, // clamped to 120
      htfCandlesShowTimer: false,
      htfCandlesShowLevelsOnHover: false,
      htfCandlesShowOpenLine: true,
    });

    expect(sanitized.showHtfCandles).toBe(true);
    expect(sanitized.htfCandlesHidden).toBe(true);
    expect(sanitized.htfCandlesMode).toBe('custom');
    // Sorted ascending, deduplicated, capped at 3
    expect(sanitized.htfCandlesCustomTimeframes).toBe('4h,1D,1W');
    expect(sanitized.htfCandlesCount).toBe(3);
    expect(sanitized.htfCandlesOpacity).toBe(0.3);
    expect(sanitized.htfCandlesRightOffset).toBe(120);
    expect(sanitized.htfCandlesShowTimer).toBe(false);
    expect(sanitized.htfCandlesShowLevelsOnHover).toBe(false);
    expect(sanitized.htfCandlesShowOpenLine).toBe(true);
  });

  it('resolves exact chosen timeframes in Single and Custom modes, and higher timeframes in Auto mode', () => {
    // Single mode shows EXACTLY the single timeframe chosen in Settings
    expect(resolveEffectiveHtfTimeframes('15m', 'single', '1D')).toEqual(['1D']);
    expect(resolveEffectiveHtfTimeframes('1D', 'single', '4h')).toEqual(['4h']);
    expect(resolveEffectiveHtfTimeframes('1h', 'single', '30m')).toEqual(['30m']);

    // Custom (Multi) mode shows EXACTLY the chosen 1–3 timeframes without silently dropping them
    expect(resolveEffectiveHtfTimeframes('1h', 'custom', '15m,1h,4h')).toEqual(['15m', '1h', '4h']);
    expect(resolveEffectiveHtfTimeframes('1h', 'custom', '4h,1D,1W')).toEqual(['4h', '1D', '1W']);

    // Auto mode smartly selects strictly higher timeframes
    expect(resolveEffectiveHtfTimeframes('1m', 'auto')).toEqual(['15m', '1h', '4h']);
    expect(resolveEffectiveHtfTimeframes('5m', 'auto')).toEqual(['1h', '4h', '1D']);
    expect(resolveEffectiveHtfTimeframes('15m', 'auto')).toEqual(['1h', '4h', '1D']);
    expect(resolveEffectiveHtfTimeframes('1h', 'auto')).toEqual(['4h', '1D', '1W']);
    expect(resolveEffectiveHtfTimeframes('4h', 'auto')).toEqual(['1D', '1W', '1M']);
    expect(resolveEffectiveHtfTimeframes('1D', 'auto')).toEqual(['1W', '1M']);
    expect(resolveEffectiveHtfTimeframes('1W', 'auto')).toEqual(['1M']);
    expect(resolveEffectiveHtfTimeframes('1M', 'auto')).toEqual([]);
  });

  it('resamples intraday candles into exact HTF buckets respecting UTC and Forex NY 17:00 rollover', () => {
    // 8 x 15m candles = 2 full 1h candles (10:00 UTC and 11:00 UTC)
    const baseMs = Date.UTC(2026, 11, 22, 10, 0, 0);
    const candles: CanonicalCandle[] = [];
    for (let i = 0; i < 8; i++) {
      candles.push(
        makeCandle(
          baseMs + i * 15 * 60_000,
          100 + i * 2,
          105 + i * 2,
          98 + i * 2,
          101 + i * 2,
          '15m',
          50,
        ),
      );
    }

    const res1h = resampleCandlesToHtf(candles, '1h', 2, 'CRYPTO_UTC');
    expect(res1h.length).toBe(2);
    expect(res1h[0].open).toBe(100);
    expect(res1h[0].high).toBe(111); // i=3: 105 + 6
    expect(res1h[0].low).toBe(98); // i=0
    expect(res1h[0].close).toBe(107); // i=3: 101 + 6
    expect(res1h[0].isCurrent).toBe(false);
    expect(res1h[0].volume).toBe(200);

    expect(res1h[1].open).toBe(108); // i=4
    expect(res1h[1].high).toBe(119); // i=7: 105 + 14
    expect(res1h[1].low).toBe(106); // i=4
    expect(res1h[1].close).toBe(115); // i=7: 101 + 14
    expect(res1h[1].isCurrent).toBe(true);

    // Forex NY 17:00 EST rollover: Fri 21:00 UTC (old day) -> Sun 22:00 UTC (new Mon day) -> Mon 01:00 UTC (same Mon day!)
    const fxCandles = [
      makeCandle(Date.UTC(2026, 11, 18, 21, 0, 0), 2610, 2615, 2605, 2612, '1h'),
      makeCandle(Date.UTC(2026, 11, 20, 22, 0, 0), 2630, 2640, 2628, 2636, '1h'),
      makeCandle(Date.UTC(2026, 11, 21, 1, 0, 0), 2636, 2652, 2634, 2648, '1h'),
    ];
    const fxDaily = resampleCandlesToHtf(fxCandles, '1D', 2, 'FOREX_NY');
    expect(fxDaily.length).toBe(2);
    expect(fxDaily[1].open).toBe(2630); // Sun 22:00 UTC opened Monday!
    expect(fxDaily[1].high).toBe(2652);
    expect(fxDaily[1].close).toBe(2648);
  });

  it('merges authentic backend HTF extremes with live intraday ticks, while isolating Bar Replay from future backend data', () => {
    const dayStartMs = Date.UTC(2026, 11, 22, 0, 0, 0);
    // Authentic backend 1D bar had an early morning low of 88,000 and open of 90,000
    const backendDaily: CanonicalCandle[] = [
      makeCandle(dayStartMs - 86_400_000, 89000, 91000, 87500, 90000, '1D', 10000),
      makeCandle(dayStartMs, 90000, 92000, 88000, 91500, '1D', 8000),
    ];
    // Active 15m buffer only covers the last 30 minutes (afternoon push to 93,200)
    const live15m: CanonicalCandle[] = [
      makeCandle(dayStartMs + 16 * 3_600_000, 91400, 92500, 91200, 92400, '15m', 250),
      makeCandle(dayStartMs + 16 * 3_600_000 + 900_000, 92400, 93200, 92300, 93100, '15m', 300),
    ];

    const mergedLive = buildMergedHtfCandles({
      activeCandles: live15m,
      backendHtfCandles: backendDaily,
      htf: '1D',
      count: 2,
      marketMode: 'CRYPTO_UTC',
      isReplayActive: false,
    });
    expect(mergedLive.length).toBe(2);
    expect(mergedLive[0].open).toBe(89000); // Authentic prev day preserved
    expect(mergedLive[1].open).toBe(90000); // Authentic today open preserved!
    expect(mergedLive[1].low).toBe(88000); // Authentic early-day low preserved!
    expect(mergedLive[1].high).toBe(93200); // Live afternoon high merged!
    expect(mergedLive[1].close).toBe(93100); // Live close synced!

    // During Bar Replay: MUST ignore backendDaily completely (zero lookahead!)
    const replayOnly = buildMergedHtfCandles({
      activeCandles: live15m,
      backendHtfCandles: backendDaily,
      htf: '1D',
      count: 2,
      marketMode: 'CRYPTO_UTC',
      isReplayActive: true,
    });
    expect(replayOnly.length).toBe(1);
    expect(replayOnly[0].open).toBe(91400);
    expect(replayOnly[0].low).toBe(91200);
    expect(replayOnly[0].source).toBe('resampled');
  });

  it('renders HtfCandlesOverlay groups on chart and projects H/O/L guides + OHLC tooltip on hover', () => {
    const baseMs = Date.UTC(2026, 11, 22, 8, 0, 0);
    const candles: CanonicalCandle[] = [];
    for (let i = 0; i < 20; i++) {
      candles.push(
        makeCandle(
          baseMs + i * 15 * 60_000,
          50000 + i * 50,
          50120 + i * 50,
          49920 + i * 50,
          50060 + i * 50,
          '15m',
        ),
      );
    }

    const fakeCtrl = {
      priceToCoordinate: (price: number) => 500 - ((price - 49800) / 2000) * 400,
    } as unknown as CandlestickChartController;
    const ctrlRef = { current: fakeCtrl };

    const groups = buildHtfCandleGroups({
      activeCandles: candles,
      chartTimeframe: '15m',
      mode: 'auto',
      customTimeframesCsv: '1h,4h,1D',
      count: 2,
      nowMs: baseMs + 20 * 15 * 60_000,
    });
    expect(groups.map((g) => g.timeframe)).toEqual(['1h', '4h', '1D']);

    render(
      <HtfCandlesOverlay
        candles={candles}
        activeTimeframe="15m"
        chartSettings={{ ...DEFAULT_CHART_SETTINGS, showHtfCandles: true, htfCandlesMode: 'auto' }}
        effectiveInstrumentId="BINANCE_FUTURES:BTCUSDT"
        selectedSymbol="BTCUSDT"
        marketContext={{ symbol: 'BTCUSDT', provider: 'BINANCE_FUTURES' }}
        connectionState="DISCONNECTED"
        providerConfigVersion={1}
        isReplayActive={false}
        effectivePrecision={2}
        appTheme="dark"
        plotBounds={{ left: 0, top: 0, width: 1000, height: 600 }}
        controllerRef={ctrlRef}
        svgTick={1}
      />,
    );

    expect(screen.getByTestId('htf-candles-overlay')).toBeDefined();
    expect(screen.getByTestId('htf-group-1h')).toBeDefined();
    expect(screen.getByTestId('htf-group-4h')).toBeDefined();
    expect(screen.getByTestId('htf-group-1D')).toBeDefined();

    // Hover live 4H candle -> shows H/O/L guides & OHLC tooltip
    const live4h = screen.getByTestId('htf-candle-4h-live');
    fireEvent.mouseEnter(live4h);
    expect(screen.getByTestId('htf-hover-guides')).toBeDefined();
    expect(screen.getByTestId('htf-hover-tooltip').textContent).toContain('4H LIVE');

    fireEvent.mouseLeave(live4h);
    expect(screen.queryByTestId('htf-hover-tooltip')).toBeNull();
  });

  it('toggles HTF Candles from RightMarketDock Chart Overlays and configures settings via modal', () => {
    render(<RightMarketDock />);

    fireEvent.click(screen.getByTestId('chart-layers-dropdown-btn'));
    const htfToggle = screen.getByTestId('layer-toggle-htf-candles');
    expect(htfToggle.textContent).toContain('OFF');

    act(() => {
      fireEvent.click(htfToggle);
    });
    expect(useAppStore.getState().chartSettings.showHtfCandles).toBe(true);
    expect(htfToggle.textContent).toContain('ON');

    // Open settings modal: Single TF pills are immediately visible!
    fireEvent.click(screen.getByTestId('layer-htf-candles-settings-btn'));
    expect(screen.getByTestId('htf-candles-settings-modal')).toBeDefined();

    // Clicking 1D immediately switches the overlay to show ONLY 1D candles
    act(() => {
      fireEvent.click(screen.getByTestId('htf-tf-pill-1D'));
    });
    expect(useAppStore.getState().chartSettings.htfCandlesMode).toBe('single');
    expect(useAppStore.getState().chartSettings.htfCandlesCustomTimeframes).toBe('1D');

    // Switch to Multi (1–3) mode and add 1W alongside 1D
    act(() => {
      fireEvent.click(screen.getByTestId('htf-mode-custom'));
    });
    act(() => {
      fireEvent.click(screen.getByTestId('htf-tf-pill-1W'));
      fireEvent.click(screen.getByTestId('htf-count-3'));
      fireEvent.click(screen.getByTestId('htf-toggle-open-line'));
      fireEvent.change(screen.getByTestId('htf-opacity-slider'), { target: { value: '75' } });
    });

    const s = useAppStore.getState().chartSettings;
    expect(s.htfCandlesMode).toBe('custom');
    expect(s.htfCandlesCustomTimeframes).toBe('1D,1W');
    expect(s.htfCandlesCount).toBe(3);
    expect(s.htfCandlesShowOpenLine).toBe(true);
    expect(s.htfCandlesOpacity).toBe(0.75);

    // Reset restores defaults (single 4h)
    act(() => {
      fireEvent.click(screen.getByTestId('htf-reset-btn'));
    });
    const reset = useAppStore.getState().chartSettings;
    expect(reset.htfCandlesMode).toBe('single');
    expect(reset.htfCandlesCustomTimeframes).toBe('4h');
    expect(reset.htfCandlesCount).toBe(2);
    expect(reset.htfCandlesOpacity).toBe(0.9);
  });
});
