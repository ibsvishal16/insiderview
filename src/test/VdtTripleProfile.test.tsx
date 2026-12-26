import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  computePeriodicVdtTripleProfiles,
  computeVdtTripleProfile,
  formatVdtCompactVolume,
  formatVdtDuration,
} from '../chart-engine/vdt-triple-profile';
import { VdtTripleProfileCanvasOverlay } from '../components/chart/VdtTripleProfileCanvasOverlay';
import { VdtTripleProfileSettingsModal } from '../components/chart/VdtTripleProfileSettingsModal';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import {
  ALLOWED_DRAWING_TOOLS,
  sanitizeUserDrawings,
  sanitizeUserWorkspacePreferences,
  sanitizeVdtTripleProfileSettings,
} from '../store/sanitizers';
import { getTimeframeDurationMinutes } from '../utils/periodicVolumeProfile';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS,
  type CanonicalCandle,
  type FootprintCandle,
} from '../types/market';

function makeBar(
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  buyVolume: number,
  sellVolume: number,
): CanonicalCandle {
  return {
    symbol: 'NQ1!',
    timeframe: '15m',
    openTimeMs,
    open,
    high,
    low,
    close,
    volume: buyVolume + sellVolume,
    buyVolume,
    sellVolume,
    isComplete: true,
    source: 'test',
    ingestedAt: new Date(openTimeMs).toISOString(),
  };
}

/**
 * Reconstructs the exact institutional NQ1! Volume · Delta · Time scenario:
 * 1. Multi-hour accumulation base at 21,482-21,490 (High Volume + Positive Delta + High Time)
 * 2. Fast vertical rally through LVN air pocket (21,492-21,532)
 * 3. Upper distribution cluster at 21,538-21,548 (Moderate Volume + Negative Delta)
 * 4. Sharp pullback to mid-range VWAP / LVN at 21,517 (Neutral BIAS `—`, CONTEXT `BUYERS AT L2`)
 */
function buildNqVdtScenario(finalClose = 21517): CanonicalCandle[] {
  const t0 = Date.UTC(2026, 11, 26, 10, 0, 0);
  const step = 10 * 60_000; // 10m bars
  const bars: CanonicalCandle[] = [];
  let idx = 0;

  // 12 bars (2 hours) tight base accumulation at 21,482-21,490 with strong aggressive buying
  for (let i = 0; i < 12; i += 1) {
    const o = 21484 + (i % 3);
    const c = 21486 + ((i + 1) % 3);
    bars.push(makeBar(t0 + idx++ * step, o, 21490, 21482, c, 920, 280));
  }

  // 2 fast impulsive breakout bars shooting through LVN (21,492-21,534)
  bars.push(makeBar(t0 + idx++ * step, 21489, 21516, 21488, 21514, 180, 90));
  bars.push(makeBar(t0 + idx++ * step, 21514, 21539, 21513, 21538, 190, 100));

  // 4 bars upper consolidation & negative-delta distribution (21,538-21,552)
  for (let i = 0; i < 4; i += 1) {
    bars.push(makeBar(t0 + idx++ * step, 21544, 21552, 21538, 21540, 210, 620));
  }

  // Sharp pullback into LVN air pocket (or retest of buyer base depending on finalClose)
  bars.push(
    makeBar(
      t0 + idx++ * step,
      21540,
      21541,
      Math.min(finalClose, 21515),
      finalClose,
      110,
      360,
    ),
  );
  return bars;
}

describe('V·D·T Triple Profile (Volume · Delta · Time) Engine, Canvas Overlay & UI Integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      vdtProfileSettings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS },
      isVdtProfileSettingsOpen: false,
      isIndicatorsModalOpen: false,
      selectedSymbol: 'NQ1!',
      activeTimeframe: '15m',
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('conserves Volume & Delta exactly, detects BUYERS AT L2 Triple-Confluence Base + "Hours Here" bracket, and sets Neutral BIAS (—) inside mid LVN', () => {
    const candles = buildNqVdtScenario(21517);
    const res = computeVdtTripleProfile({
      candles,
      settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, rowCount: 36 },
      pricePrecision: 2,
      timeframeMinutes: 10,
    });

    expect(res).not.toBeNull();
    expect(res!.rows).toHaveLength(36);

    // Exact Volume & Net Delta conservation across all rows
    const expectedVol = candles.reduce((s, c) => s + c.volume, 0);
    const expectedDelta = candles.reduce((s, c) => s + ((c.buyVolume ?? 0) - (c.sellVolume ?? 0)), 0);
    const rowVolSum = res!.rows.reduce((s, r) => s + r.volume, 0);
    const rowDeltaSum = res!.rows.reduce((s, r) => s + r.delta, 0);
    expect(rowVolSum).toBeCloseTo(expectedVol, 2);
    expect(rowDeltaSum).toBeCloseTo(expectedDelta, 2);

    // Primary Triple-Confluence zone must anchor on the 21,482-21,490 buyer base
    expect(res!.zones.length).toBeGreaterThanOrEqual(1);
    const primary = res!.hud.primaryZone!;
    expect(primary).not.toBeNull();
    expect(primary.side).toBe('BUYERS');
    expect(primary.pocPrice).toBeGreaterThanOrEqual(21480);
    expect(primary.pocPrice).toBeLessThanOrEqual(21492);
    expect(primary.hoursSpent).toBeGreaterThanOrEqual(1.8);
    expect(primary.durationLabel).toMatch(/h Here$/);

    // Top HUD matches institutional playbook: Buyers at L2, Neutral BIAS (—) while price is mid-LVN at 21,517
    expect(res!.hud.contextLabel).toBe('BUYERS AT L2');
    expect(res!.hud.biasLabel).toBe('—');
    expect(res!.hud.setupLabel).toBe('VOLUME · DELTA · TIME');
    expect(res!.hud.provenance).toBe('CANDLE_DELTA');
    expect(res!.vwapPoints.length).toBe(candles.length);

    // When price actually retests the buyer base (~21,486), BIAS flips to LONG
    const retestRes = computeVdtTripleProfile({
      candles: buildNqVdtScenario(21486),
      settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, rowCount: 36 },
      pricePrecision: 2,
      timeframeMinutes: 10,
    });
    expect(retestRes!.hud.contextLabel).toBe('BUYERS AT L2');
    expect(retestRes!.hud.biasLabel).toBe('LONG');
  });

  it('uses EXACT_FOOTPRINT provenance when Footprint clusters are available', () => {
    const candles = buildNqVdtScenario(21486);
    const fpMap = new Map<number, FootprintCandle>();
    for (const c of candles) {
      fpMap.set(c.openTimeMs, {
        candleOpenMs: c.openTimeMs,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        totalVolume: c.volume,
        totalBuyVolume: c.buyVolume ?? 0,
        totalSellVolume: c.sellVolume ?? 0,
        delta: (c.buyVolume ?? 0) - (c.sellVolume ?? 0),
        pocPrice: c.close,
        levels: [
          {
            priceLevel: c.close,
            bidVolume: c.sellVolume ?? 0,
            askVolume: c.buyVolume ?? 0,
            unclassifiedVolume: 0,
            totalVolume: c.volume,
            delta: (c.buyVolume ?? 0) - (c.sellVolume ?? 0),
            tradeCount: 10,
            unclassifiedTradeCount: 0,
          },
        ],
      } as unknown as FootprintCandle);
    }

    const res = computeVdtTripleProfile({
      candles,
      footprintMap: fpMap,
      settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, rowCount: 32 },
      pricePrecision: 2,
      timeframeMinutes: 10,
    });
    expect(res).not.toBeNull();
    expect(res!.hud.provenance).toBe('EXACT_FOOTPRINT');
  });

  it('renders synchronized 3-column canvas, Top Context/Bias HUD, and Settings Modal controls cleanly', async () => {
    const candles = buildNqVdtScenario(21517);
    const mockCtx = {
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
      measureText: vi.fn().mockReturnValue({ width: 48 }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'middle',
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx as unknown as CanvasRenderingContext2D);

    const controllerRef = {
      current: {
        priceToCoordinate: (p: number) => 400 - ((p - 21470) / 100) * 350,
        timeToCoordinate: (sec: number) => 20 + ((sec * 1000 - candles[0].openTimeMs) / (4 * 3_600_000)) * 500,
        getSourceCandleVisibleRange: () => ({
          from: 0,
          to: candles.length - 1,
        }),
      },
    } as never;

    const portalHost = document.createElement('div');
    document.body.appendChild(portalHost);
    const onOpenSettings = vi.fn();
    const onToggleOff = vi.fn();

    render(
      <VdtTripleProfileCanvasOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 480 }}
        candles={candles}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={null}
        settings={{ ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true }}
        appTheme="dark"
        timeframe="10m"
        onOpenSettings={onOpenSettings}
        onToggleOff={onToggleOff}
        hudPortalContainer={portalHost}
      />,
    );

    expect(screen.getByTestId('vdt-triple-profile-canvas')).toBeTruthy();

    await waitFor(() => {
      const hudEl = screen.getByTestId('vdt-top-context-hud');
      expect(hudEl).toBeTruthy();
      // HUD must live inside the left indicator stack portal container (never overlapping top-left OHLC bar)
      expect(portalHost.contains(hudEl)).toBe(true);
      expect(screen.getByTestId('vdt-hud-context-label').textContent).toBe('BUYERS AT L2');
      expect(screen.getByTestId('vdt-hud-bias-label').textContent).toBe('—');
    });

    // Legend row buttons work
    fireEvent.click(screen.getByTestId('vdt-legend-settings-btn'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('vdt-legend-remove-btn'));
    expect(onToggleOff).toHaveBeenCalledTimes(1);

    // Settings Modal renders and updates scope & toggles
    const onUpdate = vi.fn();
    render(
      <VdtTripleProfileSettingsModal
        open={true}
        settings={{ ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true }}
        onUpdate={onUpdate}
        onReset={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('vdt-profile-settings-modal')).toBeTruthy();
    fireEvent.click(screen.getByTestId('vdt-scope-session'));
    expect(onUpdate).toHaveBeenCalledWith({ scope: 'session' });

    portalHost.remove();
  });

  it('toggles V·D·T Triple Profile from IndicatorsModal and clears cleanly on clearAllIndicatorsAndOverlays', async () => {
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(<IndicatorsModal />);

    fireEvent.click(screen.getByTestId('indicators-pill-profiles'));
    const row = await screen.findByTestId('script-row-vdt_triple_profile');
    expect(row).toBeTruthy();
    fireEvent.click(row);
    expect(useAppStore.getState().vdtProfileSettings.enabled).toBe(true);

    // Destructive clear turns V·D·T Profile off cleanly
    useAppStore.getState().clearAllIndicatorsAndOverlays();
    expect(useAppStore.getState().vdtProfileSettings.enabled).toBe(false);
  });

  it('formats compact volumes and durations cleanly', () => {
    expect(formatVdtCompactVolume(1_450_000)).toBe('1.45M');
    expect(formatVdtCompactVolume(-12_500)).toBe('-12.5K');
    expect(formatVdtDuration(45 * 60_000)).toBe('45m');
    expect(formatVdtDuration(2.5 * 3_600_000)).toBe('2.5h');
  });

  it('computes Periodic V·D·T buckets across 4h, 1D, 1W, 1M and guards invalid chart timeframe >= period', () => {
    // Build 40 days of 4h candles (240 candles spanning Nov & Dec 2026)
    const startMs = Date.UTC(2026, 10, 15, 0, 0, 0);
    const stepMs = 4 * 3_600_000;
    const bars: CanonicalCandle[] = [];
    for (let i = 0; i < 240; i += 1) {
      const base = 80 + Math.sin(i / 8) * 3;
      bars.push(makeBar(startMs + i * stepMs, base, base + 1.2, base - 1.1, base + 0.4, 520, 310));
    }

    // 1D periodic on 4h chart -> multiple daily buckets
    const daily = computePeriodicVdtTripleProfiles({
      candles: bars,
      settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, scope: 'periodic', periodicPeriod: '1D' },
      timeframeMinutes: 240,
      maxVisibleBuckets: 24,
    });
    expect(daily.timeframeTooLarge).toBe(false);
    expect(daily.buckets.length).toBeGreaterThanOrEqual(10);
    expect(daily.latestResult).not.toBeNull();

    // 1W periodic on 4h chart -> multiple weekly buckets
    const weekly = computePeriodicVdtTripleProfiles({
      candles: bars,
      settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, scope: 'periodic', periodicPeriod: '1W' },
      timeframeMinutes: 240,
    });
    expect(weekly.timeframeTooLarge).toBe(false);
    expect(weekly.buckets.length).toBeGreaterThanOrEqual(4);

    // 1M periodic on 4h chart -> Nov & Dec buckets
    const monthly = computePeriodicVdtTripleProfiles({
      candles: bars,
      settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, scope: 'periodic', periodicPeriod: '1M' },
      timeframeMinutes: 240,
    });
    expect(monthly.timeframeTooLarge).toBe(false);
    expect(monthly.buckets.length).toBe(2);

    // Guard: 4h periodic on 4h chart -> timeframeTooLarge = true
    const invalid = computePeriodicVdtTripleProfiles({
      candles: bars,
      settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, scope: 'periodic', periodicPeriod: '4h' },
      timeframeMinutes: 240,
    });
    expect(invalid.timeframeTooLarge).toBe(true);
    expect(invalid.buckets).toHaveLength(0);
  });

  it('exposes Periodic timeframe pills (15m–3M) & Fixed Range button in VdtTripleProfileSettingsModal and renders Periodic TF notice', async () => {
    const onUpdate = vi.fn();
    const onActivateFixedRange = vi.fn();
    const onClose = vi.fn();
    render(
      <VdtTripleProfileSettingsModal
        open={true}
        settings={{ ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, scope: 'periodic', periodicPeriod: '1D' }}
        onUpdate={onUpdate}
        onReset={vi.fn()}
        onClose={onClose}
        onActivateFixedRangeTool={onActivateFixedRange}
      />,
    );

    expect(screen.getByTestId('vdt-scope-periodic')).toBeTruthy();
    expect(screen.getByTestId('vdt-periodic-period-section')).toBeTruthy();
    fireEvent.click(screen.getByTestId('vdt-period-1M'));
    expect(onUpdate).toHaveBeenCalledWith({ periodicPeriod: '1M' });
    fireEvent.click(screen.getByTestId('vdt-period-4h'));
    expect(onUpdate).toHaveBeenCalledWith({ periodicPeriod: '4h' });
    fireEvent.click(screen.getByTestId('vdt-modal-draw-fixed-range-btn'));
    expect(onActivateFixedRange).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('supports Fixed Range V·D·T (frvdt) persistence, IndicatorsModal arming, and standalone canvas drawing when global V·D·T is off', async () => {
    // 1. Sanitizer allows and preserves 'frvdt' drawings across reloads
    expect(ALLOWED_DRAWING_TOOLS.has('frvdt')).toBe(true);
    const candles = buildNqVdtScenario(21517);
    const t0Sec = Math.floor(candles[0].openTimeMs / 1000);
    const t1Sec = Math.floor(candles[candles.length - 1].openTimeMs / 1000);
    const sanitized = sanitizeUserDrawings([
      {
        id: 'drw-frvdt-1',
        instrumentId: 'SYM:NQ1!',
        tool: 'frvdt',
        points: [
          { timeSec: t0Sec, price: 21552 },
          { timeSec: t1Sec, price: 21482 },
        ],
        color: '#22D3EE',
        createdAt: Date.now(),
      },
    ]);
    expect(sanitized).toHaveLength(1);
    expect(sanitized[0].tool).toBe('frvdt');

    // 2. IndicatorsModal arms 'frvdt' drawing tool on click
    useAppStore.setState({ isIndicatorsModalOpen: true, activeDrawingTool: 'crosshair' });
    render(<IndicatorsModal />);
    fireEvent.click(screen.getByTestId('indicators-pill-profiles'));
    const frvdtRow = await screen.findByTestId('script-row-fixed_range_vdt');
    fireEvent.click(frvdtRow);
    expect(useAppStore.getState().activeDrawingTool).toBe('frvdt');
    expect(useAppStore.getState().isIndicatorsModalOpen).toBe(false);
    cleanup();

    // 3. Canvas renders Fixed Range V·D·T box + live drag preview even when global vdtProfileSettings.enabled === false
    const mockCtx = {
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
      measureText: vi.fn().mockReturnValue({ width: 48 }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'middle',
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx as unknown as CanvasRenderingContext2D);

    const controllerRef = {
      current: {
        priceToCoordinate: (p: number) => 400 - ((p - 21470) / 100) * 350,
        timeToCoordinate: (sec: number) => 40 + ((sec * 1000 - candles[0].openTimeMs) / (4 * 3_600_000)) * 500,
        getSourceCandleVisibleRange: () => ({ from: 0, to: candles.length - 1 }),
      },
    } as never;

    render(
      <VdtTripleProfileCanvasOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 480 }}
        candles={candles}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={null}
        settings={{ ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: false }}
        appTheme="dark"
        timeframe="10m"
        fixedRangeDrawings={sanitized}
        draftFixedRangePoints={[
          { timeSec: t0Sec, price: 21550 },
          { timeSec: t1Sec, price: 21482 },
        ]}
        selectedDrawingId="drw-frvdt-1"
      />,
    );

    expect(screen.getByTestId('vdt-triple-profile-canvas')).toBeTruthy();
    await waitFor(() => {
      expect(mockCtx.fillRect).toHaveBeenCalled();
    });
  });

  it('sanitizes corrupt V·D·T settings, preserves Periodic settings across workspace hydration, and keeps Settings Modal above IndicatorsModal with Escape support', () => {
    // 1. Corrupt / NaN / out-of-range fields are safely clamped & repaired (never throw RangeError)
    const repaired = sanitizeVdtTripleProfileSettings({
      enabled: true,
      scope: 'invalid_scope',
      periodicPeriod: '99Y',
      rowCount: Number.NaN,
      widthPercent: 999,
      confluenceThreshold: 'bad',
      lookbackBars: -10,
    });
    expect(repaired.enabled).toBe(true);
    expect(repaired.scope).toBe(DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS.scope);
    expect(repaired.periodicPeriod).toBe(DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS.periodicPeriod);
    expect(repaired.rowCount).toBe(DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS.rowCount);
    expect(repaired.widthPercent).toBe(40);
    expect(repaired.confluenceThreshold).toBe(DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS.confluenceThreshold);
    expect(repaired.lookbackBars).toBe(40);

    // 2. sanitizeUserWorkspacePreferences preserves vdtProfileSettings on login/hydration
    const hydrated = sanitizeUserWorkspacePreferences({
      vdtProfileSettings: {
        ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS,
        enabled: true,
        scope: 'periodic',
        periodicPeriod: '1M',
        rowCount: 64,
      },
    });
    expect(hydrated.vdtProfileSettings?.enabled).toBe(true);
    expect(hydrated.vdtProfileSettings?.scope).toBe('periodic');
    expect(hydrated.vdtProfileSettings?.periodicPeriod).toBe('1M');
    expect(hydrated.vdtProfileSettings?.rowCount).toBe(64);

    // 3. Settings Modal sits above IndicatorsModal (zIndex > 9999) and closes on Escape key
    const onClose = vi.fn();
    render(
      <VdtTripleProfileSettingsModal
        open={true}
        settings={{ ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true }}
        onUpdate={vi.fn()}
        onReset={vi.fn()}
        onClose={onClose}
      />,
    );
    const modal = screen.getByTestId('vdt-profile-settings-modal');
    expect(Number(modal.style.zIndex)).toBeGreaterThan(9999);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('prevents Bar Replay footprint lookahead leak, neutralizes flat-candle delta & balanced auctions, preserves unclassified volume, and supports tick charts + 1-bar developing periods', () => {
    const t0 = Date.UTC(2026, 11, 26, 10, 0, 0);
    // 1. Flat candle (high === low, open === close) + zero-vol bar must NOT inject -52.9% bearish delta or hijack fractional VWAP
    const flatAndFrac: CanonicalCandle[] = [
      { ...makeBar(t0, 100, 100, 100, 100, 0, 0), volume: 10, buyVolume: undefined, sellVolume: undefined },
      { ...makeBar(t0 + 60_000, 100, 102, 100, 101, 0, 0), volume: 0.1, buyVolume: 0.05, sellVolume: 0.05 },
      { ...makeBar(t0 + 120_000, 110, 110, 110, 110, 0, 0), volume: 0, buyVolume: undefined, sellVolume: undefined },
    ];
    const balRes = computeVdtTripleProfile({
      candles: flatAndFrac,
      settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, rowCount: 20 },
      timeframeMinutes: 1,
    });
    expect(balRes).not.toBeNull();
    // Net delta on symmetric/flat candles must be ~0 and HUD must stay BALANCED AUCTION (not BUYERS + LONG)
    expect(Math.abs(balRes!.hud.netDelta)).toBeLessThan(1e-6);
    expect(balRes!.hud.contextLabel).toBe('BALANCED AUCTION');
    expect(balRes!.hud.biasLabel).toBe('—');
    // Zero-vol candle at 110 must NOT drag VWAP away from the 0.1 BTC bar at ~101
    expect(balRes!.hud.vwapPrice).toBeLessThan(102);

    // 2. Bar Replay guard blocks future completed footprint on forming replay candle (isComplete: false)
    const formingBars = buildNqVdtScenario(21486);
    const lastIdx = formingBars.length - 1;
    formingBars[lastIdx] = { ...formingBars[lastIdx], isComplete: false, buyVolume: 10, sellVolume: 10, volume: 20 };
    const poisonedFpMap = new Map<number, FootprintCandle>();
    poisonedFpMap.set(formingBars[lastIdx].openTimeMs, {
      candleOpenMs: formingBars[lastIdx].openTimeMs,
      symbol: 'NQ1!',
      levels: [
        {
          priceLevel: 21486,
          bidVolume: 0,
          askVolume: 999_999,
          unclassifiedVolume: 0,
          totalVolume: 999_999,
          delta: 999_999,
          tradeCount: 100,
          unclassifiedTradeCount: 0,
        },
      ],
    } as unknown as FootprintCandle);
    const replayRes = computeVdtTripleProfile({
      candles: formingBars,
      footprintMap: poisonedFpMap,
      settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true },
      timeframeMinutes: 10,
      replayGuard: {
        active: true,
        lastOpenMs: formingBars[lastIdx].openTimeMs,
        lastIsComplete: false,
      },
      expectedSymbol: 'NQ1!',
    });
    expect(replayRes).not.toBeNull();
    expect(replayRes!.hud.totalVolume).toBeLessThan(50_000);

    // 3. Footprint unclassifiedVolume is conserved & NaN priceLevel ignored
    const unclassFpMap = new Map<number, FootprintCandle>();
    unclassFpMap.set(formingBars[0].openTimeMs, {
      candleOpenMs: formingBars[0].openTimeMs,
      symbol: 'NQ1!',
      levels: [
        { priceLevel: Number.NaN, bidVolume: 500, askVolume: 500, unclassifiedVolume: 0, totalVolume: 1000, delta: 0, tradeCount: 1, unclassifiedTradeCount: 0 },
        { priceLevel: 21485, bidVolume: 100, askVolume: 200, unclassifiedVolume: 300, totalVolume: 600, delta: 100, tradeCount: 5, unclassifiedTradeCount: 2 },
      ],
    } as unknown as FootprintCandle);
    const unclassRes = computeVdtTripleProfile({
      candles: [formingBars[0]],
      footprintMap: unclassFpMap,
      settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true },
      minCandles: 1,
      expectedSymbol: 'NQ1!',
    });
    expect(unclassRes).not.toBeNull();
    expect(unclassRes!.hud.totalVolume).toBeCloseTo(600, 2);

    // 4. Tick chart duration < 1m allows 15m/1D Periodic, 1-bar developing period renders, off-screen returns empty
    expect(getTimeframeDurationMinutes('100T')).toBeLessThan(1);
    const singleDevPeriodic = computePeriodicVdtTripleProfiles({
      candles: [formingBars[0]],
      settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, scope: 'periodic', periodicPeriod: '1D' },
      timeframeMinutes: getTimeframeDurationMinutes('100T'),
    });
    expect(singleDevPeriodic.timeframeTooLarge).toBe(false);
    expect(singleDevPeriodic.buckets).toHaveLength(1);

    const offscreenPeriodic = computePeriodicVdtTripleProfiles({
      candles: formingBars,
      settings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true, scope: 'periodic', periodicPeriod: '1D' },
      timeframeMinutes: 10,
      visibleIndexRange: { from: 500, to: 600 },
    });
    expect(offscreenPeriodic.buckets).toHaveLength(0);
  });

  it('does not double-subtract plotBounds.left/top when left price scale is active', async () => {
    const candles = buildNqVdtScenario(21517);
    const fillRectCalls: Array<[number, number, number, number]> = [];
    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
        fillRectCalls.push([x, y, w, h]);
      }),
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
      measureText: vi.fn().mockReturnValue({ width: 48 }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'middle',
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      mockCtx as unknown as CanvasRenderingContext2D,
    );

    const controllerRef = {
      current: {
        // Plot-local coordinates: Y spans [40..360] inside 480px plot height
        priceToCoordinate: (p: number) => 360 - ((p - 21480) / 80) * 320,
        timeToCoordinate: () => 200,
        getSourceCandleVisibleRange: () => ({ from: 0, to: candles.length - 1 }),
      },
    } as never;

    render(
      <VdtTripleProfileCanvasOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 72, top: 28, width: 900, height: 480 }}
        candles={candles}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={null}
        settings={{ ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true }}
        appTheme="dark"
        timeframe="10m"
      />,
    );

    await waitFor(() => {
      expect(fillRectCalls.length).toBeGreaterThan(0);
    });
    // Lowest price (21482) maps near plot-local y=352; if plotBounds.top (28) were double-subtracted,
    // max bar Y would collapse to ~324 instead of reaching ~348-360.
    const maxY = Math.max(...fillRectCalls.map(([, y, , h]) => y + h));
    expect(maxY).toBeGreaterThan(340);
  });
});
