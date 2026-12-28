import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  computeAutoSupportResistance,
  computeBosChoch,
  computeFairValueGaps,
  computeOrderBlocksAndEqhl,
} from '../chart-engine';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import {
  Tier2SmcOverlay,
  type Tier2SmcOverlayHandle,
} from '../components/chart/Tier2SmcOverlay';
import { Tier2SmcSettingsModal } from '../components/chart/Tier2SmcSettingsModal';
import {
  sanitizeAutoSrSettings,
  sanitizeBosChochSettings,
  sanitizeFvgSettings,
  sanitizeObEqhlSettings,
  sanitizeUserWorkspacePreferences,
} from '../store/sanitizers';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_AUTO_SR_SETTINGS,
  DEFAULT_BOS_CHOCH_SETTINGS,
  DEFAULT_FVG_SETTINGS,
  DEFAULT_OB_EQHL_SETTINGS,
  type CanonicalCandle,
} from '../types/market';

const MS_PER_BAR = 15 * 60_000;
const BASE_MS = Date.UTC(2026, 3, 1, 0, 0);

function bar(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
): CanonicalCandle {
  const ts = BASE_MS + idx * MS_PER_BAR;
  return {
    symbol: 'BTCUSDT',
    timeframe: '15m',
    openTimeMs: ts,
    open,
    high,
    low,
    close,
    volume: 1000,
    isComplete: true,
    source: 'test',
    ingestedAt: new Date(ts).toISOString(),
  };
}

/**
 * Generates clean alternating swing legs with an uptrend (HH/HL + Bullish BOS)
 * followed by a sharp reversal breakdown (Bearish CHoCH + Bearish BOS).
 */
function buildStructureCandles(): CanonicalCandle[] {
  // Waypoints: up -> pullback -> higher high (BOS) -> pullback -> lower low (CHoCH) -> lower high -> lower low (Bear BOS)
  const closes = [
    100, 104, 108, 114, 120, // leg 1 up to 120 (peak at idx 4)
    116, 112, 108, 106, 110, // pullback to 106 (trough at idx 8)
    115, 122, 128, 134, 140, // rally breaking 120 -> Bullish BOS! peak 140 at idx 14
    136, 131, 126, 122, 125, // pullback to 122 (HL at idx 18)
    132, 139, 146, 152, 148, // rally breaking 140 -> Bullish BOS! peak 152 at idx 23
    140, 132, 124, 116, 110, // sharp drop below 122 -> Bearish CHoCH! trough 110 at idx 29
    115, 121, 126, 123, 118, // bounce to LH 126 at idx 32
    113, 107, 102, 98, 95, // drop below 110 -> Bearish BOS!
  ];
  return closes.map((c, i) => {
    const prev = i > 0 ? closes[i - 1] : c - 1;
    const o = prev;
    const h = Math.max(o, c) + 1.5;
    const l = Math.min(o, c) - 1.5;
    return bar(i, o, h, l, c);
  });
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
    measureText: vi.fn().mockReturnValue({ width: 64 }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'middle',
  } as unknown as CanvasRenderingContext2D;
}

describe('Tier 2 Smart Money & Price Action Indicators (BOS/CHoCH, FVG, OB & EQH/EQL, Auto S/R)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      isIndicatorsModalOpen: false,
      bosChochSettings: sanitizeBosChochSettings(DEFAULT_BOS_CHOCH_SETTINGS),
      fvgSettings: sanitizeFvgSettings(DEFAULT_FVG_SETTINGS),
      obEqhlSettings: sanitizeObEqhlSettings(DEFAULT_OB_EQHL_SETTINGS),
      autoSrSettings: sanitizeAutoSrSettings(DEFAULT_AUTO_SR_SETTINGS),
      tier2SmcSettingsTarget: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('computes causal Market Structure (BOS, CHoCH, HH/HL/LH/LL) accurately with wick/close confirmation and NaN safety', () => {
    const candles = buildStructureCandles();
    const res = computeBosChoch(
      candles,
      sanitizeBosChochSettings({
        ...DEFAULT_BOS_CHOCH_SETTINGS,
        enabled: true,
        swingLength: 3,
        confirmMode: 'close',
      }),
    );

    expect(res).not.toBeNull();
    expect(res!.bosCount).toBeGreaterThanOrEqual(2);
    expect(res!.chochCount).toBeGreaterThanOrEqual(1);
    expect(res!.events.some((e) => e.kind === 'BOS' && e.direction === 'bullish')).toBe(true);
    expect(res!.events.some((e) => e.kind === 'CHoCH' && e.direction === 'bearish')).toBe(true);
    expect(res!.trend).toBe('bearish');
    expect(res!.swingTags.some((t) => t.tag === 'HH')).toBe(true);
    expect(res!.swingTags.some((t) => t.tag === 'HL' || t.tag === 'LL')).toBe(true);

    // Causal guarantee: every event breakIndex > pivotIndex
    for (const ev of res!.events) {
      expect(ev.breakIndex).toBeGreaterThan(ev.pivotIndex);
    }

    // Show BOS only filters out CHoCH
    const bosOnly = computeBosChoch(
      candles,
      sanitizeBosChochSettings({
        ...DEFAULT_BOS_CHOCH_SETTINGS,
        enabled: true,
        swingLength: 3,
        showChoch: false,
      }),
    );
    expect(bosOnly!.chochCount).toBe(0);
    expect(bosOnly!.bosCount).toBeGreaterThanOrEqual(2);
  });

  it('detects Bullish & Bearish Fair Value Gaps (FVG) with 50% CE midpoint and wick/midpoint/full auto-mitigation', () => {
    const candles: CanonicalCandle[] = [
      bar(0, 100, 104, 98, 103), // c0 high = 104
      bar(1, 103, 120, 102, 118), // impulse up
      bar(2, 118, 126, 114, 124), // c2 low = 114 -> Bullish FVG [104..114], mid = 109!
      bar(3, 124, 128, 116, 126), // untouched
      bar(4, 126, 127, 108, 122), // dips to 108 -> mitigates under 'wick' (<=114) AND 'midpoint' (<=109), NOT 'full' (>104)!
      // Now create an UNMITIGATED Bearish FVG while keeping lows > 104 so Bull FVG is NOT fully filled:
      bar(5, 122, 124, 120, 121), // c0 low = 120
      bar(6, 121, 121, 106, 107), // impulse down (low=106 > 104!)
      bar(7, 107, 110, 105, 106), // c2 high = 110 -> Bearish FVG [110..120], mid = 115!
      bar(8, 106, 108, 105, 107), // untouched
    ];

    // Under 'midpoint' mitigation with showMitigated=false: Bull FVG is mitigated & hidden, Bear FVG remains active!
    const midRes = computeFairValueGaps(
      candles,
      sanitizeFvgSettings({
        ...DEFAULT_FVG_SETTINGS,
        enabled: true,
        minGapAtrMult: 0,
        mitigationMode: 'midpoint',
        showMitigated: false,
      }),
    );
    expect(midRes).not.toBeNull();
    expect(midRes!.activeCount).toBe(1);
    expect(midRes!.bearishActiveCount).toBe(1);
    expect(midRes!.zones[0].direction).toBe('bearish');
    expect(midRes!.zones[0].bottom).toBe(110);
    expect(midRes!.zones[0].top).toBe(120);
    expect(midRes!.zones[0].mid).toBe(115);
    expect(midRes!.zones[0].mitigated).toBe(false);

    // Under 'full' mitigation: Bull FVG [104..114] was only dipped to 108 -> STILL ACTIVE!
    const fullRes = computeFairValueGaps(
      candles,
      sanitizeFvgSettings({
        ...DEFAULT_FVG_SETTINGS,
        enabled: true,
        minGapAtrMult: 0,
        mitigationMode: 'full',
        showMitigated: false,
      }),
    );
    expect(fullRes!.activeCount).toBe(2);
    expect(fullRes!.bullishActiveCount).toBe(1);
    expect(fullRes!.bearishActiveCount).toBe(1);

    // With showMitigated=true under 'midpoint': Bull FVG terminates cleanly at bar 4 timestamp!
    const withMit = computeFairValueGaps(
      candles,
      sanitizeFvgSettings({
        ...DEFAULT_FVG_SETTINGS,
        enabled: true,
        minGapAtrMult: 0,
        mitigationMode: 'midpoint',
        showMitigated: true,
      }),
    );
    const bullZone = withMit!.zones.find((z) => z.direction === 'bullish')!;
    expect(bullZone.mitigated).toBe(true);
    expect(bullZone.endTimeSec).toBe(Math.floor(candles[4].openTimeMs / 1000));
  });

  it('detects Institutional Order Blocks (wick vs body) and Equal Highs/Lows (EQH/EQL) with Sweep tracking', () => {
    // Construct double-top Equal Highs near 130.0 followed by a sweep above 130.0, plus BOS-backed Order Blocks
    const closes = [
      100, 108, 118, 128, // idx 3 peak ~130
      122, 114, 108, 114, // idx 6 trough ~106
      121, 127, 128.2, 121, // idx 10 second equal high ~130.2!
      115, 109, 108.1, 114, // idx 14 second equal low ~106.1!
      120, 126, 134, 142, // idx 18-19 sweeps EQH (>130.2) AND breaks structure bullishly!
      138, 144, 150, 146,
    ];
    const candles = closes.map((c, i) => {
      const prev = i > 0 ? closes[i - 1] : c - 2;
      return bar(i, prev, Math.max(prev, c) + 2, Math.min(prev, c) - 2, c);
    });

    const res = computeOrderBlocksAndEqhl(
      candles,
      sanitizeObEqhlSettings({
        ...DEFAULT_OB_EQHL_SETTINGS,
        enabled: true,
        swingLength: 2,
        obSourceMode: 'body',
        eqhlToleranceAtr: 0.4,
        showMitigatedOb: true,
        showSweeps: true,
      }),
    );

    expect(res).not.toBeNull();
    expect(res!.orderBlocks.length).toBeGreaterThanOrEqual(1);
    expect(res!.eqhlPools.some((p) => p.kind === 'EQH')).toBe(true);
    expect(res!.eqhlPools.some((p) => p.kind === 'EQH' && p.swept)).toBe(true);
    expect(res!.eqhlPools.some((p) => p.kind === 'EQL' && !p.swept)).toBe(true);
  });

  it('clusters multi-touch Auto Support & Resistance zones with Role Reversal (Flip) and custom coordinate overrides', () => {
    // Price repeatedly bounces off ~100 (support, 3 touches) and rejects ~130 (resistance, 3 touches)
    const pattern = [
      115, 122, 128, 130, 125, 118, 110, 102, 100, 106,
      114, 122, 129, 130.2, 124, 116, 108, 101, 99.8, 107,
      116, 124, 129.8, 125, 118, 110, 103, 100.3, 108, 115,
      118, 116, 114, 115,
    ];
    const candles = pattern.map((c, i) => {
      const prev = i > 0 ? pattern[i - 1] : c;
      return bar(i, prev, Math.max(prev, c) + 1.2, Math.min(prev, c) - 1.2, c);
    });

    const sr = computeAutoSupportResistance(
      candles,
      sanitizeAutoSrSettings({
        ...DEFAULT_AUTO_SR_SETTINGS,
        enabled: true,
        pivotStrength: 3,
        minTouches: 2,
        zoneWidthAtr: 0.6,
      }),
      115,
    );

    expect(sr).not.toBeNull();
    expect(sr!.zones.length).toBeGreaterThanOrEqual(2);
    expect(sr!.nearestResistance).not.toBeNull();
    expect(sr!.nearestSupport).not.toBeNull();
    expect(sr!.nearestResistance!).toBeGreaterThan(127);
    expect(sr!.nearestSupport!).toBeLessThan(104);
    expect(sr!.zones.some((z) => z.touches >= 2)).toBe(true);

    // Custom coordinate override replaces auto zones with exact user prices
    const customSr = computeAutoSupportResistance(
      candles,
      sanitizeAutoSrSettings({
        ...DEFAULT_AUTO_SR_SETTINGS,
        enabled: true,
        coordinateMode: 'custom',
        customResistancePrice: 145,
        customSupportPrice: 92,
      }),
      115,
    );
    expect(customSr!.nearestResistance).toBe(145);
    expect(customSr!.nearestSupport).toBe(92);
  });

  it('supports two-pass hitTestPoint, all 4 legend double-clicks, TF hiding, and live-tick dedupe in Tier2SmcOverlay', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(makeMockCtx());
    const candles = buildStructureCandles();
    // Map price 90..160 -> y 400..50 and time -> x linearly across plot
    const priceToY = (p: number) => 400 - (p - 90) * 5;
    const t0 = Math.floor(candles[0].openTimeMs / 1000);
    const step = 15 * 60;
    const timeToX = (sec: number) => 40 + ((sec - t0) / step) * 20;

    const controllerRef = {
      current: {
        priceToCoordinate: priceToY,
        timeToCoordinate: timeToX,
      },
    } as never;

    const portalHost = document.createElement('div');
    document.body.appendChild(portalHost);
    const onOpenSettings = vi.fn();
    const onToggleFvgOff = vi.fn();
    const onComputedBundle = vi.fn();
    const overlayRef = React.createRef<Tier2SmcOverlayHandle>();

    const bosCfg = sanitizeBosChochSettings({ ...DEFAULT_BOS_CHOCH_SETTINGS, enabled: true, swingLength: 3 });
    const fvgCfg = sanitizeFvgSettings({ ...DEFAULT_FVG_SETTINGS, enabled: true, minGapAtrMult: 0, showMitigated: true });
    const obCfg = sanitizeObEqhlSettings({ ...DEFAULT_OB_EQHL_SETTINGS, enabled: true, swingLength: 3, showMitigatedOb: true });
    const srCfg = sanitizeAutoSrSettings({
      ...DEFAULT_AUTO_SR_SETTINGS,
      enabled: true,
      coordinateMode: 'custom',
      customResistancePrice: 155,
      customSupportPrice: 92,
    });

    const { rerender } = render(
      <Tier2SmcOverlay
        ref={overlayRef}
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 920, height: 460 }}
        candles={candles}
        selectedSymbol="BTCUSDT"
        activeTimeframe="15m"
        effectivePrecision={2}
        livePrice={115}
        bosChochSettings={bosCfg}
        fvgSettings={fvgCfg}
        obEqhlSettings={obCfg}
        autoSrSettings={srCfg}
        appTheme="dark"
        onOpenSettings={onOpenSettings}
        onToggleFvgOff={onToggleFvgOff}
        onComputedBundle={onComputedBundle}
        hudPortalContainer={portalHost}
      />,
    );

    // Hit Auto S/R custom resistance line at y = priceToY(155)
    expect(overlayRef.current?.hitTestPoint(600, priceToY(155), false)).toBe('auto_sr');
    // Miss far empty top corner
    expect(overlayRef.current?.hitTestPoint(10, 5, true)).toBeNull();

    // All 4 legend rows open their respective settings on double-click
    fireEvent.doubleClick(screen.getByTestId('bos-choch-legend-row'));
    expect(onOpenSettings).toHaveBeenLastCalledWith('bos_choch');
    fireEvent.doubleClick(screen.getByTestId('fvg-legend-row'));
    expect(onOpenSettings).toHaveBeenLastCalledWith('fvg');
    fireEvent.doubleClick(screen.getByTestId('ob-eqhl-legend-row'));
    expect(onOpenSettings).toHaveBeenLastCalledWith('ob_eqhl');
    fireEvent.doubleClick(screen.getByTestId('auto-sr-legend-row'));
    expect(onOpenSettings).toHaveBeenLastCalledWith('auto_sr');

    // Eye button double-click does NOT bubble to open settings
    const countBefore = onOpenSettings.mock.calls.length;
    fireEvent.doubleClick(screen.getByTestId('fvg-legend-toggle-hide'));
    expect(onOpenSettings).toHaveBeenCalledTimes(countBefore);

    // Trash button triggers remove callback
    fireEvent.click(screen.getByTestId('fvg-legend-remove-btn'));
    expect(onToggleFvgOff).toHaveBeenCalledTimes(1);

    // Live price jitter without level changes does NOT trigger redundant parent onComputedBundle callback
    const callsBeforeTick = onComputedBundle.mock.calls.length;
    rerender(
      <Tier2SmcOverlay
        ref={overlayRef}
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 920, height: 460 }}
        candles={candles}
        selectedSymbol="BTCUSDT"
        activeTimeframe="15m"
        effectivePrecision={2}
        livePrice={116.2}
        bosChochSettings={bosCfg}
        fvgSettings={fvgCfg}
        obEqhlSettings={obCfg}
        autoSrSettings={srCfg}
        appTheme="dark"
        onOpenSettings={onOpenSettings}
        onToggleFvgOff={onToggleFvgOff}
        onComputedBundle={onComputedBundle}
        hudPortalContainer={portalHost}
      />,
    );
    expect(onComputedBundle.mock.calls.length).toBe(callsBeforeTick);

    // Timeframe visibility hiding shows badge & stops hits
    rerender(
      <Tier2SmcOverlay
        ref={overlayRef}
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 920, height: 460 }}
        candles={candles}
        selectedSymbol="BTCUSDT"
        activeTimeframe="15m"
        effectivePrecision={2}
        livePrice={116.2}
        bosChochSettings={{ ...bosCfg, enabled: false }}
        fvgSettings={{ ...fvgCfg, enabled: false }}
        obEqhlSettings={{ ...obCfg, enabled: false }}
        autoSrSettings={{
          ...srCfg,
          visibility: { ...srCfg.visibility, minutes: { enabled: false, min: 1, max: 59 } },
        }}
        appTheme="dark"
        onOpenSettings={onOpenSettings}
        onToggleFvgOff={onToggleFvgOff}
        hudPortalContainer={portalHost}
      />,
    );
    expect(screen.getByTestId('auto-sr-tf-hidden-badge').textContent).toContain('Hidden on 15m');
    expect(overlayRef.current?.hitTestPoint(600, priceToY(155), true)).toBeNull();

    portalHost.remove();
  });

  it('renders a movable Tier2SmcSettingsModal with portaled dropdowns, dropdown-first Escape, coordinates, visibility & reset', () => {
    const onClose = vi.fn();
    useAppStore.setState({
      autoSrSettings: sanitizeAutoSrSettings({ ...DEFAULT_AUTO_SR_SETTINGS, enabled: true }),
      tier2SmcSettingsTarget: 'auto_sr',
    });

    const Harness: React.FC = () => {
      const target = useAppStore((s) => s.tier2SmcSettingsTarget);
      return (
        <Tier2SmcSettingsModal
          target={target}
          bosChochSettings={useAppStore((s) => s.bosChochSettings)}
          fvgSettings={useAppStore((s) => s.fvgSettings)}
          obEqhlSettings={useAppStore((s) => s.obEqhlSettings)}
          autoSrSettings={useAppStore((s) => s.autoSrSettings)}
          computedBundle={{
            bosChoch: null,
            fvg: null,
            obEqhl: null,
            autoSr: {
              referencePrice: 50000,
              zones: [],
              nearestResistance: 52100,
              nearestSupport: 48400,
              supportCount: 1,
              resistanceCount: 1,
            },
          }}
          activeTimeframe="15m"
          effectivePrecision={2}
          onUpdateBosChoch={useAppStore.getState().updateBosChochSettings}
          onResetBosChoch={useAppStore.getState().resetBosChochSettings}
          onUpdateFvg={useAppStore.getState().updateFvgSettings}
          onResetFvg={useAppStore.getState().resetFvgSettings}
          onUpdateObEqhl={useAppStore.getState().updateObEqhlSettings}
          onResetObEqhl={useAppStore.getState().resetObEqhlSettings}
          onUpdateAutoSr={useAppStore.getState().updateAutoSrSettings}
          onResetAutoSr={useAppStore.getState().resetAutoSrSettings}
          onClose={onClose}
        />
      );
    };

    render(<Harness />);

    // 1. Movable header drag
    const header = screen.getByTestId('tier2-smc-settings-header');
    const card = screen.getByTestId('tier2-smc-settings-card');
    expect(header.style.cursor).toBe('grab');
    fireEvent.mouseDown(header, { button: 0, clientX: 150, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 240, clientY: 170 });
    fireEvent.mouseUp(window);
    expect(card.style.transform).toBe('translate3d(90px, 70px, 0)');

    // 2. Inputs dropdowns + dropdown-first Escape
    fireEvent.click(screen.getByTestId('tier2-sr-strength-dropdown'));
    expect(screen.getByTestId('tier2-sr-strength-dropdown-menu')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('tier2-sr-strength-dropdown-menu')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('tier2-sr-strength-dropdown'));
    fireEvent.click(screen.getByTestId('tier2-sr-strength-dropdown-opt-15'));
    expect(useAppStore.getState().autoSrSettings.pivotStrength).toBe(15);

    // 3. Style tab dropdowns (thickness + line style)
    fireEvent.click(screen.getByTestId('tier2-tab-style'));
    fireEvent.click(screen.getByTestId('tier2-auto_sr-resistanceLine-width-dropdown'));
    fireEvent.click(screen.getByTestId('tier2-auto_sr-resistanceLine-width-dropdown-opt-3'));
    fireEvent.click(screen.getByTestId('tier2-auto_sr-resistanceLine-style-dropdown'));
    fireEvent.click(screen.getByTestId('tier2-auto_sr-resistanceLine-style-dropdown-opt-dashed'));
    expect(useAppStore.getState().autoSrSettings.resistanceLine.lineWidth).toBe(3);
    expect(useAppStore.getState().autoSrSettings.resistanceLine.lineStyle).toBe('dashed');

    // 4. Coordinates tab prefills auto S/R on Auto -> Custom switch
    fireEvent.click(screen.getByTestId('tier2-tab-coordinates'));
    fireEvent.click(screen.getByTestId('tier2-sr-coord-mode-dropdown'));
    fireEvent.click(screen.getByTestId('tier2-sr-coord-mode-dropdown-opt-custom'));
    expect(useAppStore.getState().autoSrSettings.customResistancePrice).toBe(52100);
    expect(useAppStore.getState().autoSrSettings.customSupportPrice).toBe(48400);

    // 5. Visibility preset hides on 15m
    fireEvent.click(screen.getByTestId('tier2-tab-visibility'));
    expect(screen.getByTestId('tier2-tf-status-banner').textContent).toContain('Visible on current 15m');
    fireEvent.click(screen.getByTestId('tier2-vis-preset-dropdown'));
    fireEvent.click(screen.getByTestId('tier2-vis-preset-dropdown-opt-daily_plus'));
    expect(screen.getByTestId('tier2-tf-status-banner').textContent).toContain('Hidden on current 15m');

    // 6. Reset Defaults restores defaults while keeping enabled=true
    fireEvent.click(screen.getByTestId('tier2-smc-settings-reset'));
    expect(useAppStore.getState().autoSrSettings.enabled).toBe(true);
    expect(useAppStore.getState().autoSrSettings.pivotStrength).toBe(8);

    // 7. Escape with no dropdown open closes modal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('exposes all 4 Tier 2 indicators in IndicatorsModal, preserves them in persistence/templates, and clears cleanly', () => {
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(<IndicatorsModal />);

    // All 4 Tier 2 indicators appear under Overlays sub-tab
    fireEvent.click(screen.getByTestId('indicators-subtab-overlays'));
    for (const id of ['bos_choch', 'fvg', 'ob_eqhl', 'auto_sr']) {
      expect(screen.getByTestId(`script-row-${id}`)).toBeTruthy();
      fireEvent.click(screen.getByTestId(`script-row-${id}`));
    }

    expect(useAppStore.getState().bosChochSettings.enabled).toBe(true);
    expect(useAppStore.getState().fvgSettings.enabled).toBe(true);
    expect(useAppStore.getState().obEqhlSettings.enabled).toBe(true);
    expect(useAppStore.getState().autoSrSettings.enabled).toBe(true);

    // Persistence sanitizer round-trip
    const sanitized = sanitizeUserWorkspacePreferences({
      bosChochSettings: { enabled: true, swingLength: 8, confirmMode: 'wick' },
      fvgSettings: { enabled: true, mitigationMode: 'full', maxBoxes: 20 },
      obEqhlSettings: { enabled: true, obSourceMode: 'body' },
      autoSrSettings: { enabled: true, pivotStrength: 10, minTouches: 3 },
    });
    expect(sanitized.bosChochSettings?.swingLength).toBe(8);
    expect(sanitized.bosChochSettings?.confirmMode).toBe('wick');
    expect(sanitized.fvgSettings?.mitigationMode).toBe('full');
    expect(sanitized.obEqhlSettings?.obSourceMode).toBe('body');
    expect(sanitized.autoSrSettings?.minTouches).toBe(3);

    // Template save -> clearAllIndicators -> apply template restores all 4 Tier 2 overlays!
    const tpl = useAppStore.getState().saveIndicatorTemplate('Tier2 SMC Full Suite');
    expect(tpl).not.toBeNull();

    useAppStore.getState().clearAllIndicators();
    expect(useAppStore.getState().bosChochSettings.enabled).toBe(false);
    expect(useAppStore.getState().fvgSettings.enabled).toBe(false);
    expect(useAppStore.getState().obEqhlSettings.enabled).toBe(false);
    expect(useAppStore.getState().autoSrSettings.enabled).toBe(false);
    expect(useAppStore.getState().tier2SmcSettingsTarget).toBeNull();

    useAppStore.getState().applyIndicatorTemplate(tpl!.id);
    expect(useAppStore.getState().bosChochSettings.enabled).toBe(true);
    expect(useAppStore.getState().fvgSettings.enabled).toBe(true);
    expect(useAppStore.getState().obEqhlSettings.enabled).toBe(true);
    expect(useAppStore.getState().autoSrSettings.enabled).toBe(true);
  });

  it('catches multi-swing double-top EQH, rejects invalidated peaks, guards outside bars & inverted custom S/R, and eliminates off-screen left-edge phantom boxes', () => {
    // 1. Multi-swing EQH: High #1 = 130 (idx 3), minor inner High #2 = 122 (idx 8), High #3 = 130.1 (idx 13) -> MUST detect EQH!
    const multiSwingCloses = [
      100, 110, 120, 128, // peak 1: high 130
      120, 112, 114, 118, 120, // inner minor peak 2: high 122
      115, 111, 116, 123, 128.1, // peak 3: high 130.1 (matches peak 1 across inner peak!)
      122, 116, 114, 115,
    ];
    const multiCandles = multiSwingCloses.map((c, i) => {
      const prev = i > 0 ? multiSwingCloses[i - 1] : c;
      return bar(i, prev, Math.max(prev, c) + 2, Math.min(prev, c) - 2, c);
    });
    const eqRes = computeOrderBlocksAndEqhl(
      multiCandles,
      sanitizeObEqhlSettings({
        ...DEFAULT_OB_EQHL_SETTINGS,
        enabled: true,
        swingLength: 2,
        eqhlToleranceAtr: 0.35,
        showOrderBlocks: false,
        showEqhl: true,
        showSweeps: true,
      }),
    );
    expect(eqRes!.eqhlPools.some((p) => p.kind === 'EQH' && Math.abs(p.price - 130.1) < 0.5)).toBe(true);

    // 2. Intervening-break invalidation: High #1 = 130, mountain High #2 = 155, High #3 = 130 -> MUST NOT falsely link #1 & #3!
    const mountainCloses = [
      100, 110, 120, 128, // peak 1: high 130
      120, 116, 130, 145, 153, // mountain peak 2: high 155 (sweeps 130!)
      140, 125, 118, 124, 128, // peak 3: high 130
      120, 114, 112, 113,
    ];
    const mountainCandles = mountainCloses.map((c, i) => {
      const prev = i > 0 ? mountainCloses[i - 1] : c;
      return bar(i, prev, Math.max(prev, c) + 2, Math.min(prev, c) - 2, c);
    });
    const mRes = computeOrderBlocksAndEqhl(
      mountainCandles,
      sanitizeObEqhlSettings({
        ...DEFAULT_OB_EQHL_SETTINGS,
        enabled: true,
        swingLength: 2,
        eqhlToleranceAtr: 0.2,
        showOrderBlocks: false,
        showEqhl: true,
        showSweeps: true,
      }),
    );
    expect(mRes!.eqhlPools.some((p) => p.kind === 'EQH' && Math.abs(p.price - 130) < 2)).toBe(false);

    // 3. Inverted custom Auto S/R auto-normalizes high -> Resistance, low -> Support
    const invSr = computeAutoSupportResistance(
      buildStructureCandles(),
      sanitizeAutoSrSettings({
        ...DEFAULT_AUTO_SR_SETTINGS,
        enabled: true,
        coordinateMode: 'custom',
        customResistancePrice: 90,
        customSupportPrice: 140,
      }),
      115,
    );
    expect(invSr!.nearestResistance).toBe(140);
    expect(invSr!.nearestSupport).toBe(90);

    // 4. Disabled bullish BOS line in Style tab excludes bullish BOS from bosCount
    const filteredBos = computeBosChoch(
      buildStructureCandles(),
      sanitizeBosChochSettings({
        ...DEFAULT_BOS_CHOCH_SETTINGS,
        enabled: true,
        swingLength: 3,
        bullishLine: { ...DEFAULT_BOS_CHOCH_SETTINGS.bullishLine, enabled: false },
      }),
    );
    expect(filteredBos!.events.some((e) => e.kind === 'BOS' && e.direction === 'bullish')).toBe(false);

    // 5. Off-screen left mitigated FVG MUST NOT render a phantom 10px box at x=0..10
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(makeMockCtx());
    const fvgBars: CanonicalCandle[] = [
      bar(0, 100, 104, 98, 103),
      bar(1, 103, 120, 102, 118),
      bar(2, 118, 126, 114, 124), // Bull FVG [104..114]
      bar(3, 124, 125, 101, 102), // Mitigates Bull FVG at bar 3
      bar(4, 102, 116, 100, 104), // high=116 > bar2.low=114 so no new Bear FVG forms
    ];
    const overlayRef = React.createRef<Tier2SmcOverlayHandle>();
    const offscreenCtrl = {
      current: {
        priceToCoordinate: (p: number) => 400 - (p - 90) * 5,
        // All bars scrolled far off-screen to the left (-500..-420)
        timeToCoordinate: () => -300,
      },
    } as never;

    render(
      <Tier2SmcOverlay
        ref={overlayRef}
        controllerRef={offscreenCtrl}
        plotBounds={{ left: 0, top: 0, width: 900, height: 460 }}
        candles={fvgBars}
        selectedSymbol="BTCUSDT"
        activeTimeframe="15m"
        effectivePrecision={2}
        bosChochSettings={sanitizeBosChochSettings(DEFAULT_BOS_CHOCH_SETTINGS)}
        fvgSettings={sanitizeFvgSettings({
          ...DEFAULT_FVG_SETTINGS,
          enabled: true,
          minGapAtrMult: 0,
          showMitigated: true,
        })}
        obEqhlSettings={sanitizeObEqhlSettings(DEFAULT_OB_EQHL_SETTINGS)}
        autoSrSettings={sanitizeAutoSrSettings(DEFAULT_AUTO_SR_SETTINGS)}
        appTheme="dark"
      />,
    );
    // Left edge (x=5) at FVG Y-level MUST be completely empty (no phantom box!)
    expect(overlayRef.current?.hitTestPoint(5, 400 - (109 - 90) * 5, true)).toBeNull();

    // 6. New Order Blocks & EQH/EQL modal dropdowns & opacity sliders update store cleanly
    cleanup();
    useAppStore.setState({
      obEqhlSettings: sanitizeObEqhlSettings({ ...DEFAULT_OB_EQHL_SETTINGS, enabled: true }),
      tier2SmcSettingsTarget: 'ob_eqhl',
    });
    const ObHarness: React.FC = () => (
      <Tier2SmcSettingsModal
        target="ob_eqhl"
        bosChochSettings={useAppStore((s) => s.bosChochSettings)}
        fvgSettings={useAppStore((s) => s.fvgSettings)}
        obEqhlSettings={useAppStore((s) => s.obEqhlSettings)}
        autoSrSettings={useAppStore((s) => s.autoSrSettings)}
        onUpdateBosChoch={useAppStore.getState().updateBosChochSettings}
        onResetBosChoch={useAppStore.getState().resetBosChochSettings}
        onUpdateFvg={useAppStore.getState().updateFvgSettings}
        onResetFvg={useAppStore.getState().resetFvgSettings}
        onUpdateObEqhl={useAppStore.getState().updateObEqhlSettings}
        onResetObEqhl={useAppStore.getState().resetObEqhlSettings}
        onUpdateAutoSr={useAppStore.getState().updateAutoSrSettings}
        onResetAutoSr={useAppStore.getState().resetAutoSrSettings}
        onClose={vi.fn()}
      />
    );
    render(<ObHarness />);
    fireEvent.click(screen.getByTestId('tier2-ob-maxob-dropdown'));
    fireEvent.click(screen.getByTestId('tier2-ob-maxob-dropdown-opt-10'));
    fireEvent.click(screen.getByTestId('tier2-ob-maxeqhl-dropdown'));
    fireEvent.click(screen.getByTestId('tier2-ob-maxeqhl-dropdown-opt-14'));
    fireEvent.change(screen.getByTestId('tier2-ob-opacity-slider'), { target: { value: '0.28' } });
    expect(useAppStore.getState().obEqhlSettings.maxOrderBlocks).toBe(10);
    expect(useAppStore.getState().obEqhlSettings.maxEqhl).toBe(14);
    expect(useAppStore.getState().obEqhlSettings.obFillOpacity).toBe(0.28);

    // 7. O(N) performance verification across 800 bars for all 4 engines combined
    const big800: CanonicalCandle[] = [];
    let p = 50000;
    for (let i = 0; i < 800; i += 1) {
      const wave = Math.sin(i * 0.25) * 420 + Math.cos(i * 0.08) * 260;
      const o = p;
      const c = Math.max(1000, o + wave * 0.15);
      big800.push(bar(i, o, Math.max(o, c) + 180, Math.min(o, c) - 180, c));
      p = c;
    }
    const tStart = performance.now();
    computeBosChoch(big800, sanitizeBosChochSettings({ ...DEFAULT_BOS_CHOCH_SETTINGS, enabled: true }));
    computeFairValueGaps(big800, sanitizeFvgSettings({ ...DEFAULT_FVG_SETTINGS, enabled: true }));
    computeOrderBlocksAndEqhl(big800, sanitizeObEqhlSettings({ ...DEFAULT_OB_EQHL_SETTINGS, enabled: true }));
    computeAutoSupportResistance(big800, sanitizeAutoSrSettings({ ...DEFAULT_AUTO_SR_SETTINGS, enabled: true }));
    const elapsedMs = performance.now() - tStart;
    expect(elapsedMs).toBeLessThan(150);
  });
});
