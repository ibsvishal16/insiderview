import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  clearIndicatorComputeCache,
  computeCprPivots,
  computeIndicatorSeries,
  computeOrbLevels,
  computePrevHighLowLevels,
  resolveEffectiveSessionTimezone,
} from '../chart-engine';
import { IndicatorSettingsModal } from '../components/chart/IndicatorSettingsModal';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import {
  Tier1LevelsOverlay,
  type Tier1LevelsOverlayHandle,
} from '../components/chart/Tier1LevelsOverlay';
import { Tier1LevelsSettingsModal } from '../components/chart/Tier1LevelsSettingsModal';
import { backendClient } from '../services/backend-client';
import {
  sanitizeCprPivotsSettings,
  sanitizeOrbSettings,
  sanitizePrevHighLowSettings,
  sanitizeUserWorkspacePreferences,
} from '../store/sanitizers';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_CPR_PIVOTS_SETTINGS,
  DEFAULT_ORB_SETTINGS,
  DEFAULT_PREV_HLC_SETTINGS,
  type CanonicalCandle,
  type IndicatorConfig,
} from '../types/market';

const MS_PER_MIN = 60_000;

function makeCandle(
  openTimeMs: number,
  o: number,
  h: number,
  l: number,
  c: number,
  timeframe = '15m',
): CanonicalCandle {
  return {
    symbol: 'BTCUSDT',
    timeframe,
    openTimeMs,
    open: o,
    high: h,
    low: l,
    close: c,
    volume: 1000,
    isComplete: true,
    source: 'test',
    ingestedAt: new Date(openTimeMs).toISOString(),
  };
}

function makeTrendingCandles(count: number, startMs = Date.UTC(2026, 3, 1, 0, 0)): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  let price = 100;
  for (let i = 0; i < count; i += 1) {
    // Uptrend for first 70% then pullback to trigger PSAR flip & oscillator swings
    const delta = i < Math.floor(count * 0.7) ? 1.4 + Math.sin(i * 0.6) * 0.9 : -1.8 + Math.cos(i * 0.5) * 0.7;
    const open = price;
    const close = Math.max(20, open + delta);
    const high = Math.max(open, close) + 1.1;
    const low = Math.max(10, Math.min(open, close) - 0.9);
    out.push(makeCandle(startMs + i * 15 * MS_PER_MIN, open, high, low, close, '15m'));
    price = close;
  }
  return out;
}

function makeMockCtx(): CanvasRenderingContext2D {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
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
    measureText: vi.fn().mockReturnValue({ width: 72 }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'middle',
  } as unknown as CanvasRenderingContext2D;
}

describe('Tier 1 Indicators (Math Engines, Overlays, Movable Dropdown Settings, Double-Click & Persistence)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearIndicatorComputeCache();
    useAppStore.getState().closeIndicatorSettingsModal();
    useAppStore.setState({
      indicators: [],
      isIndicatorsModalOpen: false,
      cprPivotsSettings: sanitizeCprPivotsSettings(DEFAULT_CPR_PIVOTS_SETTINGS),
      prevHighLowSettings: sanitizePrevHighLowSettings(DEFAULT_PREV_HLC_SETTINGS),
      orbSettings: sanitizeOrbSettings(DEFAULT_ORB_SETTINGS),
      tier1LevelsSettingsTarget: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('computes all 6 Tier 1 series & oscillator indicators accurately with per-line style customization', () => {
    const candles = makeTrendingCandles(240);

    // 1. Multi-EMA Ribbon (9/20/50/200)
    const ribbonCfg: IndicatorConfig = {
      id: 'ema_ribbon-1',
      typeId: 'ema_ribbon',
      name: 'EMA Ribbon (9/20/50/200)',
      enabled: true,
      color: '#22D3EE',
      params: { ema1: 9, ema2: 20, ema3: 50, ema4: 200 },
      lineStyles: {
        ema1: { enabled: true, color: '#00FFAA', lineWidth: 3, lineStyle: 'dashed' },
        ema4: { enabled: false },
      },
    };
    const ribbon = computeIndicatorSeries(candles, ribbonCfg);
    expect(ribbon).not.toBeNull();
    expect(ribbon!.pane).toBe('overlay');
    expect(ribbon!.lines.map((l) => l.key)).toEqual(['ema1', 'ema2', 'ema3']);
    expect(ribbon!.lines[0].color).toBe('#00FFAA');
    expect(ribbon!.lines[0].lineWidth).toBe(3);
    expect(ribbon!.lines[0].lineStyle).toBe('dashed');
    expect(ribbon!.lines[0].data.length).toBeGreaterThan(200);

    // 2. Ichimoku Cloud (Tenkan, Kijun, forward Span A/B, backward Chikou)
    const ichiCfg: IndicatorConfig = {
      id: 'ichimoku-1',
      typeId: 'ichimoku',
      name: 'Ichimoku Cloud',
      enabled: true,
      color: '#2962FF',
      params: { conversionPeriods: 9, basePeriods: 26, laggingSpan2Periods: 52, displacement: 26 },
    };
    const ichi = computeIndicatorSeries(candles, ichiCfg);
    expect(ichi).not.toBeNull();
    expect(ichi!.pane).toBe('overlay');
    expect(ichi!.lines.map((l) => l.key)).toEqual(['tenkan', 'kijun', 'spanA', 'spanB', 'chikou']);
    const lastCandleSec = Math.floor(candles[candles.length - 1].openTimeMs / 1000);
    const spanALast = ichi!.lines.find((l) => l.key === 'spanA')!.data.slice(-1)[0];
    const chikouLast = ichi!.lines.find((l) => l.key === 'chikou')!.data.slice(-1)[0];
    expect(Number(spanALast.time)).toBeGreaterThan(lastCandleSec);
    expect(Number(chikouLast.time)).toBeLessThan(lastCandleSec);

    // 3. Parabolic SAR (flips trend across uptrend -> downtrend reversal)
    const psarCfg: IndicatorConfig = {
      id: 'psar-1',
      typeId: 'psar',
      name: 'Parabolic SAR',
      enabled: true,
      color: '#EAB308',
      lineStyle: 'dotted',
      params: { start: 0.02, increment: 0.02, maximum: 0.2 },
    };
    const psar = computeIndicatorSeries(candles, psarCfg);
    expect(psar).not.toBeNull();
    expect(psar!.pane).toBe('overlay');
    expect(psar!.lines[0].lineStyle).toBe('dotted');
    expect(psar!.lines[0].data.length).toBe(candles.length - 1);

    // 4. ADX + DI (oscillator pane with ADX, +DI, -DI, threshold 25)
    const adxCfg: IndicatorConfig = {
      id: 'adx-1',
      typeId: 'adx',
      name: 'ADX + DI (14)',
      enabled: true,
      color: '#F59E0B',
      params: { diLength: 14, adxSmoothing: 14, trendLevel: 25 },
    };
    const adx = computeIndicatorSeries(candles, adxCfg);
    expect(adx).not.toBeNull();
    expect(adx!.pane).toBe('oscillator');
    expect(adx!.lines.map((l) => l.key)).toEqual(['main', 'plusDi', 'minusDi', 'guide']);
    expect(adx!.lines.find((l) => l.key === 'guide')!.data[0].value).toBe(25);
    for (const pt of adx!.lines[0].data) {
      expect(pt.value).toBeGreaterThanOrEqual(0);
      expect(pt.value).toBeLessThanOrEqual(100);
    }

    // 5. Stochastic (%K / %D + 80/20 guides)
    const stochCfg: IndicatorConfig = {
      id: 'stoch-1',
      typeId: 'stoch',
      name: 'Stochastic (14, 3, 3)',
      enabled: true,
      color: '#2962FF',
      params: { kPeriod: 14, smoothK: 3, dPeriod: 3, overbought: 80, oversold: 20 },
    };
    const stoch = computeIndicatorSeries(candles, stochCfg);
    expect(stoch).not.toBeNull();
    expect(stoch!.pane).toBe('oscillator');
    expect(stoch!.lines.map((l) => l.key)).toEqual(['main', 'd', 'ob', 'os']);
    for (const pt of stoch!.lines[0].data) {
      expect(pt.value).toBeGreaterThanOrEqual(0);
      expect(pt.value).toBeLessThanOrEqual(100);
    }

    // 6. Stochastic RSI (%K / %D + 80/20 guides)
    const stochRsiCfg: IndicatorConfig = {
      id: 'stoch_rsi-1',
      typeId: 'stoch_rsi',
      name: 'Stochastic RSI (14, 14, 3, 3)',
      enabled: true,
      color: '#06B6D4',
      params: { rsiPeriod: 14, stochPeriod: 14, smoothK: 3, smoothD: 3, overbought: 80, oversold: 20 },
    };
    const stochRsi = computeIndicatorSeries(candles, stochRsiCfg);
    expect(stochRsi).not.toBeNull();
    expect(stochRsi!.pane).toBe('oscillator');
    expect(stochRsi!.lines.map((l) => l.key)).toEqual(['main', 'd', 'ob', 'os']);
    for (const pt of stochRsi!.lines[0].data) {
      expect(pt.value).toBeGreaterThanOrEqual(0);
      expect(pt.value).toBeLessThanOrEqual(100);
    }
  });

  it('computes CPR (Standard, Camarilla, Fibonacci, Virgin CPR, Custom Coords), Prev Day/Week/Month H/L/C, and ORB accurately', () => {
    // Build 3 daily candles across distinct UTC days with gap up on Day 2 so Day 1's CPR is Virgin!
    const day0 = Date.UTC(2026, 2, 20, 0, 0); // March (previous month & week)
    const day1 = Date.UTC(2026, 3, 1, 0, 0); // April 1 (prev-prev day)
    const day2 = Date.UTC(2026, 3, 2, 0, 0); // April 2 (prev day: H=240, L=210, C=230 -> never touches day1 CPR ~110)
    const day3 = Date.UTC(2026, 3, 3, 0, 0); // April 3 (today)

    const dailyCandles: CanonicalCandle[] = [
      makeCandle(day0, 80, 95, 70, 90, '1D'),
      makeCandle(day1, 100, 120, 100, 110, '1D'), // PP = 110, BC = 110, TC = 110
      makeCandle(day2, 215, 240, 210, 230, '1D'), // PP = (240+210+230)/3 = 226.6667, BC=225, TC=228.3333
      makeCandle(day3, 231, 236, 229, 234, '1D'),
    ];

    const cprSettings = sanitizeCprPivotsSettings({
      ...DEFAULT_CPR_PIVOTS_SETTINGS,
      enabled: true,
      sessionTimezone: 'utc',
      pivotMethod: 'cpr_standard',
      showVirginCpr: true,
    });
    const cprStd = computeCprPivots({
      dailyCandles,
      chartCandles: [dailyCandles[3]],
      settings: cprSettings,
    });
    expect(cprStd).not.toBeNull();
    expect(cprStd!.pivot).toBeCloseTo(226.6667, 3);
    expect(cprStd!.bc).toBeCloseTo(225, 3);
    expect(cprStd!.tc).toBeCloseTo(228.3333, 3);
    expect(cprStd!.virginCpr).not.toBeNull();
    expect(cprStd!.virginCpr!.pivot).toBeCloseTo(110, 3);
    expect(cprStd!.levels.find((l) => l.key === 'r1')!.price).toBeCloseTo(2 * cprStd!.pivot - 210, 3);
    expect(cprStd!.levels.find((l) => l.key === 's1')!.price).toBeCloseTo(2 * cprStd!.pivot - 240, 3);

    // Camarilla pivots
    const cprCam = computeCprPivots({
      dailyCandles,
      chartCandles: [dailyCandles[3]],
      settings: { ...cprSettings, pivotMethod: 'camarilla', showS3R3: true },
    });
    expect(cprCam!.levels.some((l) => l.label === 'Cam R4')).toBe(true);
    expect(cprCam!.levels.find((l) => l.key === 'r4')!.price).toBeCloseTo(230 + (30 * 1.1) / 2, 3);

    // Fibonacci pivots + Custom coordinate override
    const cprCustom = computeCprPivots({
      dailyCandles,
      chartCandles: [dailyCandles[3]],
      settings: {
        ...cprSettings,
        pivotMethod: 'fibonacci',
        coordinateMode: 'custom',
        customPrevHigh: 300,
        customPrevLow: 200,
        customPrevClose: 250,
      },
    });
    expect(cprCustom!.pivot).toBeCloseTo(250, 4);
    expect(cprCustom!.levels.find((l) => l.key === 'r1')!.price).toBeCloseTo(288.2, 3);

    // Prev Day / Week / Month H/L/C
    const prevSettings = sanitizePrevHighLowSettings({
      ...DEFAULT_PREV_HLC_SETTINGS,
      enabled: true,
      sessionTimezone: 'utc',
    });
    const prevRes = computePrevHighLowLevels({
      dailyCandles,
      chartCandles: [dailyCandles[3]],
      settings: prevSettings,
      livePrice: 235,
    });
    expect(prevRes).not.toBeNull();
    expect(prevRes!.pdh).toBe(240);
    expect(prevRes!.pdl).toBe(210);
    expect(prevRes!.pdc).toBe(230);
    expect(prevRes!.pwh).toBe(95);
    expect(prevRes!.pwl).toBe(70);
    expect(prevRes!.pmh).toBe(95);
    expect(prevRes!.pml).toBe(70);

    // Replay mode never leaks future dailyCandles
    const prevReplay = computePrevHighLowLevels({
      dailyCandles,
      chartCandles: [
        makeCandle(day0, 80, 95, 70, 90, '1D'),
        makeCandle(day1, 100, 120, 100, 110, '1D'),
      ],
      settings: prevSettings,
      isReplayActive: true,
    });
    expect(prevReplay!.pdh).toBe(95);

    // Session auto-detection (NSE -> IST, Crypto -> UTC, Forex -> NY)
    expect(resolveEffectiveSessionTimezone('auto', { provider: 'FYERS', symbol: 'NIFTY50' })).toBe('ist');
    expect(resolveEffectiveSessionTimezone('auto', { provider: 'BINANCE', symbol: 'BTCUSDT' })).toBe('utc');
    expect(resolveEffectiveSessionTimezone('auto', { provider: 'EXNESS', symbol: 'XAUUSD' })).toBe('ny');

    // Opening Range Breakout (15m ORB on 5m candles starting at 00:00 UTC)
    const orbStart = Date.UTC(2026, 3, 5, 0, 0);
    const orbCandles: CanonicalCandle[] = [
      makeCandle(orbStart, 100, 106, 98, 104, '5m'), // 00:00-00:05 (inside 15m ORB)
      makeCandle(orbStart + 5 * MS_PER_MIN, 104, 110, 101, 108, '5m'), // 00:05-00:10 (ORH=110)
      makeCandle(orbStart + 10 * MS_PER_MIN, 108, 109, 95, 102, '5m'), // 00:10-00:15 (ORL=95)
      makeCandle(orbStart + 15 * MS_PER_MIN, 102, 122, 101, 120, '5m'), // 00:15 breakout above ORH!
    ];
    const orbSettings = sanitizeOrbSettings({
      ...DEFAULT_ORB_SETTINGS,
      enabled: true,
      durationMinutes: 15,
      sessionTimezone: 'utc',
      targetMultiplier1: 1,
      targetMultiplier2: 2,
    });
    const orb = computeOrbLevels({
      chartCandles: orbCandles,
      settings: orbSettings,
      livePrice: 120,
    });
    expect(orb).not.toBeNull();
    expect(orb!.orh).toBe(110);
    expect(orb!.orl).toBe(95);
    expect(orb!.orm).toBe(102.5);
    expect(orb!.rangeSize).toBe(15);
    expect(orb!.targetUp1).toBe(125);
    expect(orb!.targetUp2).toBe(140);
    expect(orb!.targetDown1).toBe(80);
    expect(orb!.breakoutState).toBe('above');
  });

  it('supports double-click canvas hit-testing, legend double-click, and timeframe hiding in Tier1LevelsOverlay', async () => {
    const day1 = Date.UTC(2026, 3, 1, 0, 0);
    const day2 = Date.UTC(2026, 3, 2, 0, 0);
    const dailyCandles: CanonicalCandle[] = [
      makeCandle(day1, 100, 150, 90, 135, '1D'), // PP = 125, PDH = 150, PDL = 90, PDC = 135
      makeCandle(day2, 125, 130, 110, 128, '1D'),
    ];
    const intradayCandles: CanonicalCandle[] = [
      makeCandle(day2, 134, 142, 132, 138, '5m'), // ORH = 142, ORL = 132, ORM = 137
      makeCandle(day2 + 15 * MS_PER_MIN, 138, 140, 133, 136, '5m'),
    ];

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(makeMockCtx());
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({ candles: dailyCandles } as never);

    // Linear price -> Y: 160 -> y=40, 80 -> y=360 (4 px per unit)
    const priceToY = (p: number) => 360 - (p - 80) * 4;
    const controllerRef = {
      current: {
        priceToCoordinate: priceToY,
        timeToCoordinate: () => 80,
      },
    } as never;

    const portalHost = document.createElement('div');
    document.body.appendChild(portalHost);
    const onOpenSettings = vi.fn();
    const onToggleCprOff = vi.fn();
    const overlayRef = React.createRef<Tier1LevelsOverlayHandle>();

    const cprSettings = sanitizeCprPivotsSettings({
      ...DEFAULT_CPR_PIVOTS_SETTINGS,
      enabled: true,
      sessionTimezone: 'utc',
      pivotMethod: 'cpr_only',
    });
    const prevSettings = sanitizePrevHighLowSettings({
      ...DEFAULT_PREV_HLC_SETTINGS,
      enabled: true,
      sessionTimezone: 'utc',
    });
    const orbSettings = sanitizeOrbSettings({
      ...DEFAULT_ORB_SETTINGS,
      enabled: true,
      sessionTimezone: 'utc',
      durationMinutes: 15,
    });

    const { rerender } = render(
      <Tier1LevelsOverlay
        ref={overlayRef}
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 460 }}
        candles={intradayCandles}
        instrument={null}
        selectedSymbol="BTCUSDT"
        activeTimeframe="5m"
        effectivePrecision={2}
        cprSettings={cprSettings}
        prevHlcSettings={prevSettings}
        orbSettings={orbSettings}
        appTheme="dark"
        onOpenSettings={onOpenSettings}
        onToggleCprOff={onToggleCprOff}
        hudPortalContainer={portalHost}
      />,
    );

    // Wait for daily hydration & canvas draw
    await waitFor(() => {
      // PP = 125 -> y = 180
      expect(overlayRef.current?.hitTestPoint(300, priceToY(125))).toBe('cpr');
    });
    // PDL = 90 -> y = 320 (well separated from CPR & ORB targets)
    expect(overlayRef.current?.hitTestPoint(300, priceToY(90))).toBe('prev_hlc');
    // ORH = 142 -> y = 112
    expect(overlayRef.current?.hitTestPoint(300, priceToY(142))).toBe('orb');
    // Empty chart region far from all lines
    expect(overlayRef.current?.hitTestPoint(300, 10)).toBeNull();

    // Legend row double-click opens settings for each respective Tier 1 overlay
    fireEvent.doubleClick(screen.getByTestId('cpr-pivots-legend-row'));
    expect(onOpenSettings).toHaveBeenLastCalledWith('cpr');
    fireEvent.doubleClick(screen.getByTestId('prev-hlc-legend-row'));
    expect(onOpenSettings).toHaveBeenLastCalledWith('prev_hlc');
    fireEvent.doubleClick(screen.getByTestId('orb-legend-row'));
    expect(onOpenSettings).toHaveBeenLastCalledWith('orb');

    // Double-clicking Eye button does NOT open settings
    const callsBefore = onOpenSettings.mock.calls.length;
    fireEvent.doubleClick(screen.getByTestId('cpr-legend-toggle-hide'));
    expect(onOpenSettings).toHaveBeenCalledTimes(callsBefore);

    // Trash button removes cleanly
    fireEvent.click(screen.getByTestId('cpr-legend-remove-btn'));
    expect(onToggleCprOff).toHaveBeenCalledTimes(1);

    // Timeframe visibility hiding shows badge & stops canvas hits
    rerender(
      <Tier1LevelsOverlay
        ref={overlayRef}
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 460 }}
        candles={intradayCandles}
        instrument={null}
        selectedSymbol="BTCUSDT"
        activeTimeframe="5m"
        effectivePrecision={2}
        cprSettings={{
          ...cprSettings,
          visibility: { ...cprSettings.visibility, minutes: { enabled: false, min: 1, max: 59 } },
        }}
        prevHlcSettings={{ ...prevSettings, enabled: false }}
        orbSettings={{ ...orbSettings, enabled: false }}
        appTheme="dark"
        onOpenSettings={onOpenSettings}
        onToggleCprOff={onToggleCprOff}
        hudPortalContainer={portalHost}
      />,
    );
    expect(screen.getByTestId('cpr-tf-hidden-badge').textContent).toContain('Hidden on 5m');
    expect(overlayRef.current?.hitTestPoint(300, priceToY(125))).toBeNull();

    portalHost.remove();
  });

  it('renders a movable Tier1LevelsSettingsModal with portaled dropdowns, coordinates, visibility & reset', () => {
    useAppStore.setState({
      cprPivotsSettings: sanitizeCprPivotsSettings({ ...DEFAULT_CPR_PIVOTS_SETTINGS, enabled: true }),
      orbSettings: sanitizeOrbSettings({ ...DEFAULT_ORB_SETTINGS, enabled: true }),
      tier1LevelsSettingsTarget: 'cpr',
    });

    const Harness: React.FC = () => {
      const target = useAppStore((s) => s.tier1LevelsSettingsTarget);
      const cpr = useAppStore((s) => s.cprPivotsSettings);
      const prev = useAppStore((s) => s.prevHighLowSettings);
      const orb = useAppStore((s) => s.orbSettings);
      return (
        <Tier1LevelsSettingsModal
          target={target}
          cprSettings={cpr}
          prevHlcSettings={prev}
          orbSettings={orb}
          activeTimeframe="15m"
          effectivePrecision={2}
          onUpdateCpr={useAppStore.getState().updateCprPivotsSettings}
          onResetCpr={useAppStore.getState().resetCprPivotsSettings}
          onUpdatePrevHlc={useAppStore.getState().updatePrevHighLowSettings}
          onResetPrevHlc={useAppStore.getState().resetPrevHighLowSettings}
          onUpdateOrb={useAppStore.getState().updateOrbSettings}
          onResetOrb={useAppStore.getState().resetOrbSettings}
          onClose={useAppStore.getState().closeTier1LevelsSettingsModal}
        />
      );
    };

    render(<Harness />);

    // 1. Movable header drag verification
    const header = screen.getByTestId('tier1-levels-settings-header');
    const card = screen.getByTestId('tier1-levels-settings-card');
    expect(header.style.cursor).toBe('grab');
    expect(card.style.transform).toBe('translate3d(0px, 0px, 0)');
    fireEvent.mouseDown(header, { button: 0, clientX: 200, clientY: 120 });
    fireEvent.mouseMove(window, { clientX: 275, clientY: 185 });
    fireEvent.mouseUp(window);
    expect(card.style.transform).toBe('translate3d(75px, 65px, 0)');

    // 2. Inputs dropdown (Pivot Type -> Camarilla, Period -> Weekly)
    fireEvent.click(screen.getByTestId('tier1-cpr-method-dropdown'));
    fireEvent.click(screen.getByTestId('tier1-cpr-method-dropdown-opt-camarilla'));
    expect(useAppStore.getState().cprPivotsSettings.pivotMethod).toBe('camarilla');

    fireEvent.click(screen.getByTestId('tier1-cpr-period-dropdown'));
    fireEvent.click(screen.getByTestId('tier1-cpr-period-dropdown-opt-weekly'));
    expect(useAppStore.getState().cprPivotsSettings.period).toBe('weekly');

    // 3. Style tab dropdowns (Thickness & Line Style)
    fireEvent.click(screen.getByTestId('tier1-tab-style'));
    fireEvent.click(screen.getByTestId('tier1-cpr-pivotLine-width-dropdown'));
    fireEvent.click(screen.getByTestId('tier1-cpr-pivotLine-width-dropdown-opt-3'));
    fireEvent.click(screen.getByTestId('tier1-cpr-pivotLine-style-dropdown'));
    fireEvent.click(screen.getByTestId('tier1-cpr-pivotLine-style-dropdown-opt-dashed'));
    expect(useAppStore.getState().cprPivotsSettings.pivotLine.lineWidth).toBe(3);
    expect(useAppStore.getState().cprPivotsSettings.pivotLine.lineStyle).toBe('dashed');

    // 4. Coordinates tab custom override & back to auto via dropdown
    fireEvent.click(screen.getByTestId('tier1-tab-coordinates'));
    fireEvent.change(screen.getByTestId('tier1-cpr-coord-customPrevHigh'), { target: { value: '51000' } });
    expect(useAppStore.getState().cprPivotsSettings.coordinateMode).toBe('custom');
    expect(useAppStore.getState().cprPivotsSettings.customPrevHigh).toBe(51000);
    fireEvent.click(screen.getByTestId('tier1-cpr-coord-mode-dropdown'));
    fireEvent.click(screen.getByTestId('tier1-cpr-coord-mode-dropdown-opt-auto'));
    expect(useAppStore.getState().cprPivotsSettings.coordinateMode).toBe('auto');

    // 5. Visibility tab preset dropdown hides on 15m
    fireEvent.click(screen.getByTestId('tier1-tab-visibility'));
    expect(screen.getByTestId('tier1-tf-status-banner').textContent).toContain('Visible on current 15m');
    fireEvent.click(screen.getByTestId('tier1-vis-preset-dropdown'));
    fireEvent.click(screen.getByTestId('tier1-vis-preset-dropdown-opt-daily_plus'));
    expect(screen.getByTestId('tier1-tf-status-banner').textContent).toContain('Hidden on current 15m');

    // 6. Reset defaults restores Standard Daily CPR
    fireEvent.click(screen.getByTestId('tier1-levels-settings-reset'));
    expect(useAppStore.getState().cprPivotsSettings.pivotMethod).toBe('cpr_standard');
    expect(useAppStore.getState().cprPivotsSettings.period).toBe('daily');
  });

  it('supports Tier 1 series customization in IndicatorSettingsModal and preserves Tier 1 indicators & lineStyles in sanitizer', () => {
    useAppStore.getState().addIndicator('adx');
    useAppStore.getState().addIndicator('stoch');
    useAppStore.getState().addIndicator('ichimoku');
    const adxId = useAppStore.getState().indicators.find((i) => i.typeId === 'adx')!.id;
    useAppStore.getState().openIndicatorSettingsModal(adxId);

    render(<IndicatorSettingsModal />);

    // Options tab: change DI Length & Trend Threshold
    fireEvent.change(screen.getByTestId('indicator-param-diLength'), { target: { value: '21' } });
    fireEvent.change(screen.getByTestId('indicator-param-trendLevel'), { target: { value: '30' } });

    // Appearance tab: customize +DI line style & disable -DI
    fireEvent.click(screen.getByTestId('indicator-tab-appearance'));
    fireEvent.change(screen.getByTestId('indicator-subline-width-plusDi'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('indicator-subline-style-plusDi'), { target: { value: 'dashed' } });
    fireEvent.click(screen.getByTestId('indicator-subline-enable-minusDi'));

    // Save changes via Apply / OK button
    fireEvent.click(screen.getByTestId('indicator-settings-apply-btn'));

    const savedIndicators = useAppStore.getState().indicators;
    const savedAdx = savedIndicators.find((i) => i.id === adxId)!;
    expect(savedAdx.params.diLength).toBe(21);
    expect(savedAdx.params.trendLevel).toBe(30);
    expect(savedAdx.lineStyles?.plusDi?.lineWidth).toBe(3);
    expect(savedAdx.lineStyles?.plusDi?.lineStyle).toBe('dashed');
    expect(savedAdx.lineStyles?.minusDi?.enabled).toBe(false);

    // Persistence / Cloud Sync sanitizer MUST keep adx, stoch, ichimoku AND their lineStyles!
    const sanitized = sanitizeUserWorkspacePreferences({
      indicators: savedIndicators,
      cprPivotsSettings: { enabled: true, pivotMethod: 'camarilla' },
      prevHighLowSettings: { enabled: true },
      orbSettings: { enabled: true, durationMinutes: 30 },
    });
    expect(sanitized.indicators.map((i) => i.typeId)).toEqual(['adx', 'stoch', 'ichimoku']);
    expect(sanitized.indicators[0].lineStyles?.plusDi?.lineStyle).toBe('dashed');
    expect(sanitized.indicators[0].lineStyles?.minusDi?.enabled).toBe(false);
    expect(sanitized.cprPivotsSettings?.pivotMethod).toBe('camarilla');
    expect(sanitized.prevHighLowSettings?.enabled).toBe(true);
    expect(sanitized.orbSettings?.durationMinutes).toBe(30);
  });

  it('lists all 8 Tier 1 indicators under proper Overlays/Oscillators tabs in IndicatorsModal and clears all cleanly', () => {
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(<IndicatorsModal />);

    // Overlays sub-tab should include CPR, Prev H/L, ORB, Multi-EMA Ribbon, Ichimoku, Parabolic SAR
    fireEvent.click(screen.getByTestId('indicators-subtab-overlays'));
    for (const id of ['cpr_pivots', 'prev_hlc', 'orb', 'ema_ribbon', 'ichimoku', 'psar']) {
      expect(screen.getByTestId(`script-row-${id}`)).toBeTruthy();
    }

    // Oscillators sub-tab should include ADX + DI, Stochastic, Stochastic RSI
    fireEvent.click(screen.getByTestId('indicators-subtab-oscillators'));
    for (const id of ['adx', 'stoch', 'stoch_rsi']) {
      expect(screen.getByTestId(`script-row-${id}`)).toBeTruthy();
    }

    // Activate several Tier 1 indicators via click
    fireEvent.click(screen.getByTestId('indicators-subtab-all'));
    fireEvent.click(screen.getByTestId('script-row-cpr_pivots'));
    fireEvent.click(screen.getByTestId('script-row-prev_hlc'));
    fireEvent.click(screen.getByTestId('script-row-orb'));
    fireEvent.click(screen.getByTestId('script-row-psar'));

    expect(useAppStore.getState().cprPivotsSettings.enabled).toBe(true);
    expect(useAppStore.getState().prevHighLowSettings.enabled).toBe(true);
    expect(useAppStore.getState().orbSettings.enabled).toBe(true);
    expect(useAppStore.getState().indicators.some((i) => i.typeId === 'psar')).toBe(true);
    expect(useAppStore.getState().indicators.find((i) => i.typeId === 'psar')?.lineStyle).toBe('dotted');

    // clearAllIndicators disables everything cleanly
    useAppStore.getState().clearAllIndicators();
    expect(useAppStore.getState().cprPivotsSettings.enabled).toBe(false);
    expect(useAppStore.getState().prevHighLowSettings.enabled).toBe(false);
    expect(useAppStore.getState().orbSettings.enabled).toBe(false);
    expect(useAppStore.getState().indicators).toHaveLength(0);
    expect(useAppStore.getState().tier1LevelsSettingsTarget).toBeNull();
  });

  it('maintains exact O(1) incremental checkpoint parity on live ticks and bar rollover across all 6 Tier 1 series', () => {
    const base = makeTrendingCandles(240);
    const configs: IndicatorConfig[] = [
      { id: 'inc-ribbon', typeId: 'ema_ribbon', name: 'EMA Ribbon', enabled: true, color: '#22D3EE', params: { ema1: 9, ema2: 20, ema3: 50, ema4: 200 } },
      { id: 'inc-ichi', typeId: 'ichimoku', name: 'Ichimoku', enabled: true, color: '#2962FF', params: { conversionPeriods: 9, basePeriods: 26, laggingSpan2Periods: 52, displacement: 26 } },
      { id: 'inc-psar', typeId: 'psar', name: 'PSAR', enabled: true, color: '#22D3EE', lineStyle: 'dotted', params: { start: 0.02, increment: 0.02, maximum: 0.2 } },
      { id: 'inc-adx', typeId: 'adx', name: 'ADX', enabled: true, color: '#F59E0B', params: { diLength: 14, adxSmoothing: 14, trendLevel: 25 } },
      { id: 'inc-stoch', typeId: 'stoch', name: 'Stoch', enabled: true, color: '#2962FF', params: { kPeriod: 14, smoothK: 3, dPeriod: 3, overbought: 80, oversold: 20 } },
      { id: 'inc-srsi', typeId: 'stoch_rsi', name: 'Stoch RSI', enabled: true, color: '#06B6D4', params: { rsiPeriod: 14, stochPeriod: 14, smoothK: 3, smoothD: 3, overbought: 80, oversold: 20 } },
    ];

    // 1. Prime cache on base (240 bars)
    for (const cfg of configs) {
      expect(computeIndicatorSeries(base, cfg)).not.toBeNull();
    }

    // 2. Live tick update on bar 239 (same length, modified high/low/close)
    const ticked = base.slice();
    const last = ticked[ticked.length - 1];
    ticked[ticked.length - 1] = {
      ...last,
      high: last.high + 3.5,
      low: last.low - 1.2,
      close: last.close + 2.8,
    };

    // 3. Bar rollover (append bar 240)
    const rolled = [
      ...ticked,
      makeCandle(
        last.openTimeMs + 15 * MS_PER_MIN,
        last.close + 2.8,
        last.close + 6.4,
        last.close + 0.9,
        last.close + 5.1,
        '15m',
      ),
    ];

    for (const cfg of configs) {
      // Run incremental tick then incremental rollover
      const incTick = computeIndicatorSeries(ticked, cfg)!;
      const incRoll = computeIndicatorSeries(rolled, cfg)!;

      // Clear cache and run fresh full recomputes for exact gold-standard comparison
      clearIndicatorComputeCache();
      const fullTick = computeIndicatorSeries(ticked, cfg)!;
      clearIndicatorComputeCache();
      const fullRoll = computeIndicatorSeries(rolled, cfg)!;

      expect(incTick.lines.length, `${cfg.typeId} tick line count`).toBe(fullTick.lines.length);
      for (let li = 0; li < fullTick.lines.length; li += 1) {
        const a = incTick.lines[li].data;
        const b = fullTick.lines[li].data;
        expect(a.length, `${cfg.typeId}:${fullTick.lines[li].key} tick len`).toBe(b.length);
        expect(a[a.length - 1].time).toBe(b[b.length - 1].time);
        expect(a[a.length - 1].value).toBeCloseTo(b[b.length - 1].value, 8);
      }

      expect(incRoll.lines.length, `${cfg.typeId} rollover line count`).toBe(fullRoll.lines.length);
      for (let li = 0; li < fullRoll.lines.length; li += 1) {
        const a = incRoll.lines[li].data;
        const b = fullRoll.lines[li].data;
        expect(a.length, `${cfg.typeId}:${fullRoll.lines[li].key} roll len`).toBe(b.length);
        expect(a[a.length - 1].time).toBe(b[b.length - 1].time);
        expect(a[a.length - 1].value).toBeCloseTo(b[b.length - 1].value, 8);
      }

      // Re-prime cache for next indicator cleanly
      clearIndicatorComputeCache();
    }
  });

  it('promotes primary line when first sub-line is disabled and handles malformed NaN candles gracefully', () => {
    const candles = makeTrendingCandles(120);
    // Inject a malformed bar in the middle
    candles[40] = { ...candles[40], high: Number.NaN, low: Number.NaN };

    const ribbon = computeIndicatorSeries(candles, {
      id: 'ribbon-primary-test',
      typeId: 'ema_ribbon',
      name: 'EMA Ribbon',
      enabled: true,
      color: '#22D3EE',
      params: { ema1: 9, ema2: 20, ema3: 50, ema4: 0 },
      lineStyles: { ema1: { enabled: false } },
    })!;
    expect(ribbon.lines.some((l) => l.isPrimary)).toBe(true);
    expect(ribbon.lines[0].key).toBe('ema2');
    expect(ribbon.lines[0].isPrimary).toBe(true);

    const psar = computeIndicatorSeries(candles, {
      id: 'psar-nan-test',
      typeId: 'psar',
      name: 'PSAR',
      enabled: true,
      color: '#22D3EE',
      params: { start: 0.02, increment: 0.02, maximum: 0.2 },
    })!;
    expect(psar.lines[0].data.length).toBeGreaterThan(100);
    expect(psar.lines[0].data.every((p) => Number.isFinite(p.value))).toBe(true);

    const adx = computeIndicatorSeries(candles, {
      id: 'adx-nan-test',
      typeId: 'adx',
      name: 'ADX',
      enabled: true,
      color: '#F59E0B',
      params: { diLength: 14, adxSmoothing: 14, trendLevel: 25 },
      lineStyles: { adx: { enabled: false } },
    })!;
    expect(adx.lines.some((l) => l.isPrimary && l.key !== 'guide')).toBe(true);
    expect(adx.lines.every((l) => l.data.every((p) => Number.isFinite(p.value)))).toBe(true);
  });

  it('prioritizes lines over background ORB box in hitTestPoint, dedupes live-tick onLevelsComputed, and preserves NY 1D dates + inverted coords', async () => {
    const day1 = Date.UTC(2026, 3, 1, 0, 0);
    const day2 = Date.UTC(2026, 3, 2, 0, 0);
    const dailyCandles: CanonicalCandle[] = [
      makeCandle(day1, 100, 150, 90, 135, '1D'), // PP = 125
      makeCandle(day2, 125, 130, 110, 128, '1D'),
    ];
    // NY timezone (UTC-5) must keep midnight-UTC 1D bars on their canonical April 1 / April 2 dates
    const cprNy = computeCprPivots({
      dailyCandles,
      chartCandles: [dailyCandles[1]],
      settings: sanitizeCprPivotsSettings({
        ...DEFAULT_CPR_PIVOTS_SETTINGS,
        enabled: true,
        sessionTimezone: 'ny',
      }),
    });
    expect(cprNy).not.toBeNull();
    expect(cprNy!.periodKey).toBe('2026-04-02');
    expect(cprNy!.pivot).toBeCloseTo(125, 4);

    // Inverted custom ORB coordinates auto-normalize high/low so targets never collapse
    const invOrb = computeOrbLevels({
      chartCandles: [makeCandle(day2, 125, 140, 110, 130, '5m')],
      settings: sanitizeOrbSettings({
        ...DEFAULT_ORB_SETTINGS,
        enabled: true,
        coordinateMode: 'custom',
        customOrh: 100,
        customOrl: 120,
      }),
    });
    expect(invOrb!.orh).toBe(120);
    expect(invOrb!.orl).toBe(100);
    expect(invOrb!.rangeSize).toBe(20);
    expect(invOrb!.targetUp1).toBe(140);

    // Overlay test: CPR PP (125) sits directly INSIDE the ORB shaded box (105..145)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(makeMockCtx());
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({ candles: dailyCandles } as never);
    const priceToY = (p: number) => 360 - (p - 80) * 4;
    const controllerRef = {
      current: {
        priceToCoordinate: priceToY,
        timeToCoordinate: (sec: number) => (sec === Math.floor(day2 / 1000) ? 100 : 380),
      },
    } as never;

    const intraday = [
      makeCandle(day2, 120, 145, 105, 128, '5m'), // ORB box covers 105..145 across x=100..380
    ];
    const onLevelsComputed = vi.fn();
    const overlayRef = React.createRef<Tier1LevelsOverlayHandle>();
    const cprCfg = sanitizeCprPivotsSettings({ ...DEFAULT_CPR_PIVOTS_SETTINGS, enabled: true, sessionTimezone: 'utc', pivotMethod: 'cpr_only' });
    const prevCfg = sanitizePrevHighLowSettings({ ...DEFAULT_PREV_HLC_SETTINGS, enabled: false });
    const orbCfg = sanitizeOrbSettings({
      ...DEFAULT_ORB_SETTINGS,
      enabled: true,
      sessionTimezone: 'utc',
      midLine: { ...DEFAULT_ORB_SETTINGS.midLine, enabled: false },
    });

    const { rerender } = render(
      <Tier1LevelsOverlay
        ref={overlayRef}
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 460 }}
        candles={intraday}
        instrument={null}
        selectedSymbol="BTCUSDT"
        activeTimeframe="5m"
        effectivePrecision={2}
        livePrice={128}
        cprSettings={cprCfg}
        prevHlcSettings={prevCfg}
        orbSettings={orbCfg}
        appTheme="dark"
        onLevelsComputed={onLevelsComputed}
      />,
    );

    await waitFor(() => {
      // Double-clicking directly on CPR PP (125) INSIDE ORB box (x=200) MUST hit 'cpr', NOT 'orb'!
      expect(overlayRef.current?.hitTestPoint(200, priceToY(125), true)).toBe('cpr');
    });
    expect(overlayRef.current?.hitTestPoint(200, priceToY(125), false)).toBe('cpr');
    // Clicking empty space inside ORB box (price 115, x=200) hits 'orb' ONLY when includeBoxes=true
    expect(overlayRef.current?.hitTestPoint(200, priceToY(115), false)).toBeNull();
    expect(overlayRef.current?.hitTestPoint(200, priceToY(115), true)).toBe('orb');

    // Live-tick price fluctuation within same levels MUST NOT re-invoke onLevelsComputed!
    const callsAfterSettle = onLevelsComputed.mock.calls.length;
    rerender(
      <Tier1LevelsOverlay
        ref={overlayRef}
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 460 }}
        candles={intraday}
        instrument={null}
        selectedSymbol="BTCUSDT"
        activeTimeframe="5m"
        effectivePrecision={2}
        livePrice={129.5}
        cprSettings={cprCfg}
        prevHlcSettings={prevCfg}
        orbSettings={orbCfg}
        appTheme="dark"
        onLevelsComputed={onLevelsComputed}
      />,
    );
    expect(onLevelsComputed.mock.calls.length).toBe(callsAfterSettle);
  });

  it('closes portaled dropdown on 1st Escape before modal on 2nd Escape, prefills Prev H/L custom coords, and persists Tier 1 in templates + dynamic names', () => {
    const onClose = vi.fn();
    useAppStore.setState({
      prevHighLowSettings: sanitizePrevHighLowSettings({ ...DEFAULT_PREV_HLC_SETTINGS, enabled: true }),
      tier1LevelsSettingsTarget: 'prev_hlc',
    });

    const Harness: React.FC = () => {
      const prev = useAppStore((s) => s.prevHighLowSettings);
      return (
        <Tier1LevelsSettingsModal
          target="prev_hlc"
          cprSettings={useAppStore((s) => s.cprPivotsSettings)}
          prevHlcSettings={prev}
          orbSettings={useAppStore((s) => s.orbSettings)}
          computedLevels={{
            cpr: null,
            orb: null,
            prevHlc: {
              referencePrice: 50000,
              autoPdh: 51200,
              autoPdl: 48900,
              autoPdc: 50100,
              autoPwh: 52500,
              autoPwl: 47200,
              autoPmh: 54000,
              autoPml: 45000,
              pdh: 51200,
              pdl: 48900,
              pdc: 50100,
              pwh: 52500,
              pwl: 47200,
              pmh: 54000,
              pml: 45000,
              daySessionStartSec: 1,
              weekSessionStartSec: 1,
              monthSessionStartSec: 1,
            },
          }}
          onUpdateCpr={useAppStore.getState().updateCprPivotsSettings}
          onResetCpr={useAppStore.getState().resetCprPivotsSettings}
          onUpdatePrevHlc={useAppStore.getState().updatePrevHighLowSettings}
          onResetPrevHlc={useAppStore.getState().resetPrevHighLowSettings}
          onUpdateOrb={useAppStore.getState().updateOrbSettings}
          onResetOrb={useAppStore.getState().resetOrbSettings}
          onClose={onClose}
        />
      );
    };

    render(<Harness />);

    // Open dropdown, press Escape -> closes ONLY dropdown, NOT modal!
    fireEvent.click(screen.getByTestId('tier1-prev-tz-dropdown'));
    expect(screen.getByTestId('tier1-prev-tz-dropdown-menu')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('tier1-prev-tz-dropdown-menu')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Switching Prev H/L Coordinate Mode Auto -> Custom prefills auto prices
    fireEvent.click(screen.getByTestId('tier1-tab-coordinates'));
    fireEvent.click(screen.getByTestId('tier1-prev-coord-mode-dropdown'));
    fireEvent.click(screen.getByTestId('tier1-prev-coord-mode-dropdown-opt-custom'));
    expect(useAppStore.getState().prevHighLowSettings.customPdh).toBe(51200);
    expect(useAppStore.getState().prevHighLowSettings.customPdl).toBe(48900);

    // Second Escape (no dropdown open) closes the modal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Dynamic display name updates & Indicator Template save/restore for Tier 1 overlays + lineStyles
    useAppStore.getState().addIndicator('ema_ribbon');
    const rib = useAppStore.getState().indicators.find((i) => i.typeId === 'ema_ribbon')!;
    expect(rib.name).toBe('EMA Ribbon (9/20/50/200)');
    useAppStore.getState().updateIndicator(rib.id, {
      params: { ema1: 8, ema2: 21, ema3: 55, ema4: 100 },
      lineStyles: { ema1: { enabled: true, color: '#FF00AA', lineWidth: 3, lineStyle: 'dashed' } },
    });
    expect(useAppStore.getState().indicators.find((i) => i.id === rib.id)!.name).toBe('EMA Ribbon (8/21/55/100)');

    useAppStore.getState().updateCprPivotsSettings({ enabled: true });
    useAppStore.getState().updateOrbSettings({ enabled: true });
    const tpl = useAppStore.getState().saveIndicatorTemplate('Tier1 Scalping Setup');
    expect(tpl).not.toBeNull();

    // Clear all, then apply template -> restores CPR, Prev H/L, ORB, and EMA Ribbon with lineStyles!
    useAppStore.getState().clearAllIndicators();
    expect(useAppStore.getState().cprPivotsSettings.enabled).toBe(false);
    expect(useAppStore.getState().orbSettings.enabled).toBe(false);
    expect(useAppStore.getState().indicators).toHaveLength(0);

    useAppStore.getState().applyIndicatorTemplate(tpl!.id);
    expect(useAppStore.getState().cprPivotsSettings.enabled).toBe(true);
    expect(useAppStore.getState().prevHighLowSettings.enabled).toBe(true);
    expect(useAppStore.getState().orbSettings.enabled).toBe(true);
    const restoredRib = useAppStore.getState().indicators.find((i) => i.typeId === 'ema_ribbon')!;
    expect(restoredRib.lineStyles?.ema1?.color).toBe('#FF00AA');
    expect(restoredRib.lineStyles?.ema1?.lineStyle).toBe('dashed');
  });
});
