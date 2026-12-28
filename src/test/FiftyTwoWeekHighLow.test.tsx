import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  computeFiftyTwoWeekHighLow,
  isFiftyTwoWeekVisibleOnTimeframe,
} from '../chart-engine/fifty-two-week-hl';
import {
  FiftyTwoWeekHighLowOverlay,
  type FiftyTwoWeekHighLowHandle,
} from '../components/chart/FiftyTwoWeekHighLowOverlay';
import { FiftyTwoWeekSettingsModal } from '../components/chart/FiftyTwoWeekSettingsModal';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { backendClient } from '../services/backend-client';
import { sanitizeFiftyTwoWeekHighLowSettings } from '../store/sanitizers';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_FIFTY_TWO_WEEK_HL_SETTINGS,
  type CanonicalCandle,
  type FiftyTwoWeekHighLowSettings,
} from '../types/market';

const MS_PER_DAY = 86_400_000;

function makeCandle(dayOffsetFromStart: number, baseMs: number, o: number, h: number, l: number, c: number): CanonicalCandle {
  const ts = baseMs + dayOffsetFromStart * MS_PER_DAY;
  return {
    symbol: 'BTCUSDT',
    timeframe: '1D',
    openTimeMs: ts,
    open: o,
    high: h,
    low: l,
    close: c,
    volume: 1000,
    isComplete: true,
    source: 'test',
    ingestedAt: new Date(ts).toISOString(),
  };
}

function makeMockCtx(): CanvasRenderingContext2D {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    arc: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    setLineDash: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn().mockReturnValue({ width: 92 }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'middle',
  } as unknown as CanvasRenderingContext2D;
}

describe('52-Week High / Low Indicator (Engine, Movable Settings, Coordinates, TF Visibility & Double-Click)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      fiftyTwoWeekSettings: sanitizeFiftyTwoWeekHighLowSettings(DEFAULT_FIFTY_TWO_WEEK_HL_SETTINGS),
      isFiftyTwoWeekSettingsOpen: false,
      isIndicatorsModalOpen: false,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('computes exact 52-week High/Low from 1D history + live intraday breakouts while excluding candles older than 52W', () => {
    const startMs = Date.UTC(2025, 0, 1);
    // Day 0 is ~420 days before day 420 -> outside 52W (364d) window!
    const dailyCandles: CanonicalCandle[] = [
      makeCandle(0, startMs, 100, 99999, 10, 500), // Old spike outside 52W window — MUST be ignored
      makeCandle(100, startMs, 100, 150, 90, 120), // Inside 52W window
      makeCandle(200, startMs, 120, 210, 115, 195), // 52W High = 210
      makeCandle(300, startMs, 140, 160, 75, 130), // 52W Low = 75
      makeCandle(420, startMs, 130, 170, 125, 165), // Latest daily candle
    ];
    const intradayCandles: CanonicalCandle[] = [
      makeCandle(420, startMs, 165, 175, 160, 172),
    ];

    const settings: FiftyTwoWeekHighLowSettings = sanitizeFiftyTwoWeekHighLowSettings({
      ...DEFAULT_FIFTY_TWO_WEEK_HL_SETTINGS,
      enabled: true,
      lookbackWeeks: 52,
      source: 'hl',
    });

    const result = computeFiftyTwoWeekHighLow({
      dailyCandles,
      chartCandles: intradayCandles,
      settings,
      livePrice: 172,
    });

    expect(result).not.toBeNull();
    expect(result!.autoHighPrice).toBe(210);
    expect(result!.autoLowPrice).toBe(75);
    expect(result!.highPrice).toBe(210);
    expect(result!.lowPrice).toBe(75);
    expect(result!.midPrice).toBe(142.5);
    expect(result!.usedDailyHistory).toBe(true);

    // Live breakout above 210 updates 52W High dynamically
    const breakout = computeFiftyTwoWeekHighLow({
      dailyCandles,
      chartCandles: intradayCandles,
      settings,
      livePrice: 225,
    });
    expect(breakout!.autoHighPrice).toBe(225);
    expect(breakout!.highPrice).toBe(225);

    // Replay mode ignores future dailyCandles (zero lookahead bias)
    const replayRes = computeFiftyTwoWeekHighLow({
      dailyCandles,
      chartCandles: [makeCandle(100, startMs, 100, 150, 90, 120)],
      settings,
      livePrice: 250,
      isReplayActive: true,
    });
    expect(replayRes!.highPrice).toBe(150);
    expect(replayRes!.lowPrice).toBe(90);
    expect(replayRes!.usedDailyHistory).toBe(false);

    // Custom coordinates override auto values cleanly
    const customRes = computeFiftyTwoWeekHighLow({
      dailyCandles,
      chartCandles: intradayCandles,
      settings: {
        ...settings,
        coordinateMode: 'custom',
        customHighPrice: 250,
        customLowPrice: 80,
      },
    });
    expect(customRes!.autoHighPrice).toBe(210);
    expect(customRes!.highPrice).toBe(250);
    expect(customRes!.lowPrice).toBe(80);
    expect(customRes!.midPrice).toBe(165);
  });

  it('evaluates timeframe visibility rules accurately across minutes, hours, days, weeks and months', () => {
    const vis = {
      seconds: { enabled: false, min: 1, max: 59 },
      minutes: { enabled: true, min: 5, max: 30 },
      hours: { enabled: true, min: 1, max: 4 },
      days: { enabled: true, min: 1, max: 1 },
      weeks: { enabled: false, min: 1, max: 52 },
      months: { enabled: false, min: 1, max: 12 },
    };

    expect(isFiftyTwoWeekVisibleOnTimeframe(vis, '1m')).toBe(false);
    expect(isFiftyTwoWeekVisibleOnTimeframe(vis, '5m')).toBe(true);
    expect(isFiftyTwoWeekVisibleOnTimeframe(vis, '15m')).toBe(true);
    expect(isFiftyTwoWeekVisibleOnTimeframe(vis, '1h')).toBe(true);
    expect(isFiftyTwoWeekVisibleOnTimeframe(vis, '4h')).toBe(true);
    expect(isFiftyTwoWeekVisibleOnTimeframe(vis, '1D')).toBe(true);
    expect(isFiftyTwoWeekVisibleOnTimeframe(vis, '1W')).toBe(false);
    expect(isFiftyTwoWeekVisibleOnTimeframe(vis, '1M')).toBe(false);
  });

  it('renders a movable settings box with Inputs, Style, Coordinates, and Timeframe Visibility customization', () => {
    const startMs = Date.UTC(2026, 0, 1);
    const candles = [
      makeCandle(0, startMs, 100, 140, 80, 110),
      makeCandle(10, startMs, 110, 180, 95, 160),
      makeCandle(20, startMs, 160, 170, 120, 150),
    ];

    useAppStore.setState({
      fiftyTwoWeekSettings: sanitizeFiftyTwoWeekHighLowSettings({
        ...DEFAULT_FIFTY_TWO_WEEK_HL_SETTINGS,
        enabled: true,
      }),
    });

    const Harness: React.FC = () => {
      const settings = useAppStore((s) => s.fiftyTwoWeekSettings);
      const update = useAppStore((s) => s.updateFiftyTwoWeekSettings);
      const reset = useAppStore((s) => s.resetFiftyTwoWeekSettings);
      return (
        <FiftyTwoWeekSettingsModal
          open={true}
          settings={settings}
          candles={candles}
          activeTimeframe="15m"
          effectivePrecision={2}
          onUpdate={update}
          onReset={reset}
          onClose={vi.fn()}
        />
      );
    };

    render(<Harness />);

    // 1. Movable header drag verification
    const header = screen.getByTestId('fifty-two-week-settings-header');
    const card = screen.getByTestId('fifty-two-week-settings-card');
    expect(header.style.cursor).toBe('grab');
    expect(card.style.transform).toBe('translate3d(0px, 0px, 0)');
    fireEvent.mouseDown(header, { button: 0, clientX: 220, clientY: 140 });
    fireEvent.mouseMove(window, { clientX: 310, clientY: 195 });
    fireEvent.mouseUp(window);
    expect(card.style.transform).toBe('translate3d(90px, 55px, 0)');

    // 2. Inputs tab — lookback dropdown, source dropdown & line span dropdown
    fireEvent.click(screen.getByTestId('fifty-two-week-lookback-dropdown'));
    fireEvent.click(screen.getByTestId('fifty-two-week-lookback-dropdown-opt-26'));
    expect(useAppStore.getState().fiftyTwoWeekSettings.lookbackWeeks).toBe(26);

    fireEvent.click(screen.getByTestId('fifty-two-week-source-dropdown'));
    fireEvent.click(screen.getByTestId('fifty-two-week-source-dropdown-opt-close'));
    expect(useAppStore.getState().fiftyTwoWeekSettings.source).toBe('close');

    fireEvent.click(screen.getByTestId('fifty-two-week-extend-dropdown'));
    fireEvent.click(screen.getByTestId('fifty-two-week-extend-dropdown-opt-from_level'));
    expect(useAppStore.getState().fiftyTwoWeekSettings.extendMode).toBe('from_level');

    fireEvent.click(screen.getByTestId('fifty-two-week-label-pos-dropdown'));
    fireEvent.click(screen.getByTestId('fifty-two-week-label-pos-dropdown-opt-left'));
    expect(useAppStore.getState().fiftyTwoWeekSettings.labelPosition).toBe('left');

    // 3. Style tab — thickness dropdown, line style dropdown, label & midpoint enable
    fireEvent.click(screen.getByTestId('fifty-two-week-tab-style'));
    fireEvent.click(screen.getByTestId('fifty-two-week-highLine-width-dropdown'));
    fireEvent.click(screen.getByTestId('fifty-two-week-highLine-width-dropdown-opt-3'));
    fireEvent.click(screen.getByTestId('fifty-two-week-highLine-style-dropdown'));
    fireEvent.click(screen.getByTestId('fifty-two-week-highLine-style-dropdown-opt-solid'));
    fireEvent.change(screen.getByTestId('fifty-two-week-highLine-label'), {
      target: { value: 'Yearly High' },
    });
    fireEvent.click(screen.getByTestId('fifty-two-week-midLine-enabled'));
    const afterStyle = useAppStore.getState().fiftyTwoWeekSettings;
    expect(afterStyle.highLine.lineWidth).toBe(3);
    expect(afterStyle.highLine.lineStyle).toBe('solid');
    expect(afterStyle.highLine.labelText).toBe('Yearly High');
    expect(afterStyle.midLine.enabled).toBe(true);

    // 4. Coordinates tab — manual price & bar override + snap back to auto via dropdown
    fireEvent.click(screen.getByTestId('fifty-two-week-tab-coordinates'));
    fireEvent.change(screen.getByTestId('fifty-two-week-coord-high-price'), {
      target: { value: '199.5' },
    });
    expect(useAppStore.getState().fiftyTwoWeekSettings.coordinateMode).toBe('custom');
    expect(useAppStore.getState().fiftyTwoWeekSettings.customHighPrice).toBe(199.5);
    fireEvent.click(screen.getByTestId('fifty-two-week-coord-mode-dropdown'));
    fireEvent.click(screen.getByTestId('fifty-two-week-coord-mode-dropdown-opt-auto'));
    expect(useAppStore.getState().fiftyTwoWeekSettings.coordinateMode).toBe('auto');
    expect(useAppStore.getState().fiftyTwoWeekSettings.customHighPrice).toBeNull();

    // 5. Visibility tab — switch to Daily+ preset via dropdown hides line on 15m chart
    fireEvent.click(screen.getByTestId('fifty-two-week-tab-visibility'));
    expect(screen.getByTestId('fifty-two-week-tf-status-banner').textContent).toContain('Visible on current 15m');
    fireEvent.click(screen.getByTestId('fifty-two-week-vis-preset-dropdown'));
    fireEvent.click(screen.getByTestId('fifty-two-week-vis-preset-dropdown-opt-daily_plus'));
    expect(screen.getByTestId('fifty-two-week-tf-status-banner').textContent).toContain('Hidden on current 15m');
    expect(useAppStore.getState().fiftyTwoWeekSettings.visibility.minutes.enabled).toBe(false);
    expect(useAppStore.getState().fiftyTwoWeekSettings.visibility.days.enabled).toBe(true);
  });

  it('supports double-click line hit-testing, legend double-click, and timeframe hiding on canvas overlay', async () => {
    const startMs = Date.UTC(2026, 0, 1);
    const candles = [
      makeCandle(0, startMs, 100, 150, 80, 120),
      makeCandle(30, startMs, 120, 200, 100, 160),
    ];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(makeMockCtx());
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({ candles } as never);

    // Price 200 -> y = 80, Price 80 -> y = 380
    const controllerRef = {
      current: {
        priceToCoordinate: (p: number) => 380 - ((p - 80) / 120) * 300,
        timeToCoordinate: () => 120,
      },
    } as never;

    const portalHost = document.createElement('div');
    document.body.appendChild(portalHost);
    const onOpenSettings = vi.fn();
    const onToggleOff = vi.fn();
    const overlayRef = React.createRef<FiftyTwoWeekHighLowHandle>();

    const settings = sanitizeFiftyTwoWeekHighLowSettings({
      ...DEFAULT_FIFTY_TWO_WEEK_HL_SETTINGS,
      enabled: true,
    });

    const { rerender } = render(
      <FiftyTwoWeekHighLowOverlay
        ref={overlayRef}
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 460 }}
        candles={candles}
        instrument={null}
        selectedSymbol="BTCUSDT"
        activeTimeframe="15m"
        effectivePrecision={2}
        settings={settings}
        appTheme="dark"
        onOpenSettings={onOpenSettings}
        onToggleOff={onToggleOff}
        hudPortalContainer={portalHost}
      />,
    );

    // Double-click hit test on 52W High line (y=80) & 52W Low line (y=380), miss at empty center (y=230)
    await waitFor(() => {
      expect(overlayRef.current?.hitTestPoint(300, 80)).toBe('high');
    });
    expect(overlayRef.current?.hitTestPoint(300, 380)).toBe('low');
    expect(overlayRef.current?.hitTestPoint(300, 230)).toBeNull();

    // Legend row double-click opens settings, button double-click does NOT bubble
    fireEvent.doubleClick(screen.getByTestId('fifty-two-week-legend-row'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    fireEvent.doubleClick(screen.getByTestId('fifty-two-week-legend-toggle-hide'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    // Remove button removes cleanly
    fireEvent.click(screen.getByTestId('fifty-two-week-legend-remove-btn'));
    expect(onToggleOff).toHaveBeenCalledTimes(1);

    // When visibility disables minutes, overlay hides on 15m and shows badge
    rerender(
      <FiftyTwoWeekHighLowOverlay
        ref={overlayRef}
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 460 }}
        candles={candles}
        instrument={null}
        selectedSymbol="BTCUSDT"
        activeTimeframe="15m"
        effectivePrecision={2}
        settings={{
          ...settings,
          visibility: {
            ...settings.visibility,
            minutes: { enabled: false, min: 1, max: 59 },
          },
        }}
        appTheme="dark"
        onOpenSettings={onOpenSettings}
        onToggleOff={onToggleOff}
        hudPortalContainer={portalHost}
      />,
    );

    expect(screen.getByTestId('fifty-two-week-tf-hidden-badge').textContent).toContain('Hidden on 15m');
    expect(overlayRef.current?.hitTestPoint(300, 80)).toBeNull();

    portalHost.remove();
  });

  it('is searchable & toggleable from IndicatorsModal and cleared cleanly by clearAllIndicators', () => {
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(<IndicatorsModal />);

    const searchInput = screen.getByTestId('indicators-search-input');
    fireEvent.change(searchInput, { target: { value: '52-Week' } });

    const row = screen.getByText(/52-Week High \/ Low/i);
    fireEvent.click(row);
    expect(useAppStore.getState().fiftyTwoWeekSettings.enabled).toBe(true);

    useAppStore.getState().clearAllIndicators();
    expect(useAppStore.getState().fiftyTwoWeekSettings.enabled).toBe(false);
    expect(useAppStore.getState().isFiftyTwoWeekSettingsOpen).toBe(false);
  });
});
