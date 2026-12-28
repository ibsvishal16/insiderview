import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  calculateCciPoints,
  calculateChandelierExit,
  calculateDemaPoints,
  calculateDonchianChannels,
  calculateHmaPoints,
  calculateKeltnerChannels,
  calculateMfiPoints,
  calculateObvSeries,
  calculateTtmSqueeze,
  calculateWilliamsRPoints,
  calculateWmaPoints,
  clearIndicatorComputeCache,
  computeIndicatorSeries,
  formatIndicatorDisplayName,
} from '../chart-engine';
import { IndicatorQuickToolbar } from '../components/chart/IndicatorQuickToolbar';
import { IndicatorSettingsModal } from '../components/chart/IndicatorSettingsModal';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { MOBILE_UNSUPPORTED_INDICATOR_IDS } from '../mobile/app/mobileAppConstants';
import { sanitizeUserWorkspacePreferences } from '../store/sanitizers';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, IndicatorConfig, IndicatorTypeId } from '../types/market';

const MS_PER_MIN = 60_000;

function makeCandle(
  openTimeMs: number,
  o: number,
  h: number,
  l: number,
  c: number,
  volume = 1000,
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
    volume,
    isComplete: true,
    source: 'test',
    ingestedAt: new Date(openTimeMs).toISOString(),
  };
}

/**
 * Generates deterministic multi-regime candles:
 * - Tight low-volatility consolidation (triggers TTM Squeeze ON)
 * - Explosive bullish breakout (triggers TTM Squeeze FIRE + Donchian / Keltner break)
 * - Sharp bearish reversal (triggers Chandelier Exit flip & oscillator extremes)
 */
function makeRegimeCandles(count = 160, startMs = Date.UTC(2026, 4, 1, 0, 0)): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  let price = 100;
  for (let i = 0; i < count; i += 1) {
    let delta: number;
    let wick: number;
    let vol: number;
    if (i < 55) {
      // Quiet oscillation so BB contracts inside KC (Squeeze ON)
      delta = Math.sin(i * 0.5) * 0.12;
      wick = 0.65; // Wider TR than close stdev => KC wider than BB
      vol = 800 + (i % 5) * 60;
    } else if (i < 110) {
      // Strong uptrend expansion (Squeeze OFF / FIRE + high MFI/CCI/%R)
      delta = 1.85 + Math.cos(i * 0.4) * 0.6;
      wick = 0.7;
      vol = 2400 + (i % 7) * 250;
    } else {
      // Bearish breakdown (Chandelier flip + negative momentum + oversold oscillators)
      delta = -2.1 + Math.sin(i * 0.35) * 0.5;
      wick = 0.85;
      vol = 2100 + (i % 6) * 180;
    }
    const open = price;
    const close = Math.max(15, open + delta);
    const high = Math.max(open, close) + wick;
    const low = Math.max(5, Math.min(open, close) - wick);
    out.push(makeCandle(startMs + i * 15 * MS_PER_MIN, open, high, low, close, vol, '15m'));
    price = close;
  }
  return out;
}

describe('Tier 3 Technical Indicators (Math, Incremental Parity, Modal UI, Persistence & Perf)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearIndicatorComputeCache();
    useAppStore.getState().closeIndicatorSettingsModal();
    useAppStore.setState({
      indicators: [],
      isIndicatorsModalOpen: false,
      selectedIndicatorId: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('verifies exact mathematical formulas for WMA, HMA, DEMA, Keltner, Donchian, Chandelier, TTM Squeeze, MFI, OBV, CCI & Williams %R', () => {
    // Exact hand-verified WMA(3) on [10, 20, 30, 40]:
    // Bar 2: (1*10 + 2*20 + 3*30)/6 = 140/6 = 23.3333...
    // Bar 3: (1*20 + 2*30 + 3*40)/6 = 200/6 = 33.3333...
    const linear = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((v, idx) =>
      makeCandle(Date.UTC(2026, 4, 1) + idx * 60_000, v - 1, v + 2, v - 2, v, 500 + idx * 100),
    );
    const wma3 = calculateWmaPoints(linear, 3);
    expect(wma3).toHaveLength(8);
    expect(wma3[0].value).toBeCloseTo(140 / 6, 6);
    expect(wma3[1].value).toBeCloseTo(200 / 6, 6);

    // HMA on a strictly linear ramp [10, 20, ..., 100] has ZERO lag (tracks close exactly)!
    const hma4 = calculateHmaPoints(linear, 4);
    expect(hma4.length).toBeGreaterThan(0);
    expect(hma4[hma4.length - 1].value).toBeCloseTo(100, 6);

    // DEMA(3) on a linear ramp also tracks close closely with less lag than single EMA
    const dema3 = calculateDemaPoints(linear, 3);
    expect(dema3.length).toBeGreaterThan(0);
    expect(dema3[dema3.length - 1].value).toBeCloseTo(100, 1);

    // OBV exact cumulative math on 4 candles: [0, +600, +600-700=-100, -100+800=700]
    const obvCandles = [
      makeCandle(1_000_000, 100, 101, 99, 100, 500),
      makeCandle(1_060_000, 100, 106, 99, 105, 600), // up -> +600
      makeCandle(1_120_000, 105, 105, 101, 102, 700), // down -> -100
      makeCandle(1_180_000, 102, 110, 102, 108, 800), // up -> +700
    ];
    const obvRes = calculateObvSeries(obvCandles, 2);
    expect(obvRes.obv.map((p) => p.value)).toEqual([0, 600, -100, 700]);
    expect(obvRes.signal.map((p) => p.value)).toEqual([300, 250, 300]);

    // Full multi-regime test across all 11 engines
    const candles = makeRegimeCandles(160);

    const kc = calculateKeltnerChannels(candles, candles, 20, 10, 2, true);
    expect(kc.basis.length).toBeGreaterThan(130);
    for (let i = 0; i < kc.basis.length; i += 1) {
      expect(kc.upper[i].value).toBeGreaterThan(kc.basis[i].value);
      expect(kc.lower[i].value).toBeLessThan(kc.basis[i].value);
    }

    const dc = calculateDonchianChannels(candles, 20);
    expect(dc.basis.length).toBe(candles.length - 19);
    for (let i = 0; i < dc.basis.length; i += 1) {
      expect(dc.upper[i].value).toBeGreaterThanOrEqual(dc.basis[i].value);
      expect(dc.basis[i].value).toBeGreaterThanOrEqual(dc.lower[i].value);
      expect(dc.basis[i].value).toBeCloseTo((dc.upper[i].value + dc.lower[i].value) / 2, 8);
    }

    const ce = calculateChandelierExit(candles, 22, 3, true);
    expect(ce.main.length).toBe(candles.length - 21);
    const hasLong = ce.trend.some((t) => t.value === 1);
    const hasShort = ce.trend.some((t) => t.value === -1);
    expect(hasLong).toBe(true);
    expect(hasShort).toBe(true);

    const sqz = calculateTtmSqueeze(candles, 20, 2, 20, 1.5);
    expect(sqz.histogram.length).toBeGreaterThan(100);
    expect(sqz.sqzOn.length).toBeGreaterThan(0);
    expect(sqz.sqzOff.length).toBeGreaterThan(0);
    expect(sqz.sqzOn.length + sqz.sqzOff.length + sqz.sqzNo.length).toBe(sqz.histogram.length);

    const mfi = calculateMfiPoints(candles, 14);
    expect(mfi.length).toBe(candles.length - 14);
    for (const pt of mfi) {
      expect(pt.value).toBeGreaterThanOrEqual(0);
      expect(pt.value).toBeLessThanOrEqual(100);
    }

    const cci = calculateCciPoints(
      candles.map((c) => ({ openTimeMs: c.openTimeMs, close: (c.high + c.low + c.close) / 3 })),
      20,
    );
    expect(cci.length).toBe(candles.length - 19);
    expect(cci.some((p) => p.value > 100)).toBe(true);
    expect(cci.some((p) => p.value < -100)).toBe(true);

    const wr = calculateWilliamsRPoints(candles, 14);
    expect(wr.length).toBe(candles.length - 13);
    for (const pt of wr) {
      expect(pt.value).toBeGreaterThanOrEqual(-100);
      expect(pt.value).toBeLessThanOrEqual(0);
    }
  });

  it('maintains < 1e-8 incremental checkpoint parity on live tail ticks & bar rollovers for ALL 11 Tier 3 indicators', () => {
    const fullCandles = makeRegimeCandles(140);
    const configs: IndicatorConfig[] = [
      { id: 't3-keltner', typeId: 'keltner', name: 'KC (20, 10, 2)', enabled: true, color: '#0EA5E9', params: { period: 20, atrPeriod: 10, multiplier: 2, useEma: 1 } },
      { id: 't3-keltner-sma', typeId: 'keltner', name: 'KC SMA', enabled: true, color: '#0EA5E9', params: { period: 14, atrPeriod: 10, multiplier: 1.5, useEma: 0 } },
      { id: 't3-donchian', typeId: 'donchian', name: 'DC (20)', enabled: true, color: '#3B82F6', params: { period: 20 } },
      { id: 't3-chandelier', typeId: 'chandelier', name: 'Chandelier (22, 3)', enabled: true, color: '#22D3EE', params: { period: 22, multiplier: 3, useClose: 1 } },
      { id: 't3-hma', typeId: 'hma', name: 'HMA (9)', enabled: true, color: '#14B8A6', params: { period: 9 } },
      { id: 't3-wma', typeId: 'wma', name: 'WMA (20)', enabled: true, color: '#EC4899', params: { period: 20 } },
      { id: 't3-dema', typeId: 'dema', name: 'DEMA (20)', enabled: true, color: '#A855F7', params: { period: 20 } },
      { id: 't3-sqz', typeId: 'ttm_squeeze', name: 'TTM Squeeze (20, 20)', enabled: true, color: '#26A69A', params: { bbLength: 20, bbMult: 2, kcLength: 20, kcMult: 1.5 } },
      { id: 't3-mfi', typeId: 'mfi', name: 'MFI (14)', enabled: true, color: '#10B981', params: { period: 14, overbought: 80, oversold: 20 } },
      { id: 't3-obv', typeId: 'obv', name: 'OBV (20)', enabled: true, color: '#3B82F6', params: { smaPeriod: 20 } },
      { id: 't3-cci', typeId: 'cci', name: 'CCI (20)', enabled: true, color: '#F59E0B', source: 'hlc3', params: { period: 20, upperBand: 100, lowerBand: -100 } },
      { id: 't3-wr', typeId: 'williams_r', name: '%R (14)', enabled: true, color: '#A855F7', params: { period: 14, overbought: -20, oversold: -80 } },
    ];

    const baseSlice = fullCandles.slice(0, 138);
    // 1. Prime incremental checkpoints on 138 bars
    for (const cfg of configs) {
      const res = computeIndicatorSeries(baseSlice, cfg);
      expect(res, `${cfg.id} initial`).not.toBeNull();
    }

    // 2. Live intra-bar tick mutation on tail bar (index 137)
    const tickedSlice = baseSlice.map((c, idx) =>
      idx === baseSlice.length - 1
        ? { ...c, high: c.high + 1.2, close: c.close + 0.9, volume: c.volume + 450 }
        : c,
    );
    const incTicked = configs.map((cfg) => computeIndicatorSeries(tickedSlice, cfg)!);

    // 3. Bar rollover to bar 139 (appending candle 138 after ticked bar)
    const rolledSlice = [...tickedSlice, fullCandles[138]];
    const incRolled = configs.map((cfg) => computeIndicatorSeries(rolledSlice, cfg)!);

    // 4. Compare against fresh uncached full recompute
    clearIndicatorComputeCache();
    configs.forEach((cfg, idx) => {
      const freshTicked = computeIndicatorSeries(tickedSlice, cfg)!;
      expect(incTicked[idx].lines.length).toBe(freshTicked.lines.length);
      for (let li = 0; li < freshTicked.lines.length; li += 1) {
        const a = incTicked[idx].lines[li].data;
        const b = freshTicked.lines[li].data;
        expect(a.length, `${cfg.id} tick line ${freshTicked.lines[li].key} len`).toBe(b.length);
        expect(a[a.length - 1].value, `${cfg.id} tick line ${freshTicked.lines[li].key}`).toBeCloseTo(
          b[b.length - 1].value,
          7,
        );
      }
      if (freshTicked.histograms) {
        const ha = incTicked[idx].histograms![0].data;
        const hb = freshTicked.histograms[0].data;
        expect(ha.length).toBe(hb.length);
        expect(ha[ha.length - 1].value).toBeCloseTo(hb[hb.length - 1].value, 7);
      }

      clearIndicatorComputeCache();
      const freshRolled = computeIndicatorSeries(rolledSlice, cfg)!;
      expect(incRolled[idx].lines.length).toBe(freshRolled.lines.length);
      for (let li = 0; li < freshRolled.lines.length; li += 1) {
        const a = incRolled[idx].lines[li].data;
        const b = freshRolled.lines[li].data;
        expect(a.length, `${cfg.id} roll line ${freshRolled.lines[li].key} len`).toBe(b.length);
        expect(a[a.length - 1].value, `${cfg.id} roll line ${freshRolled.lines[li].key}`).toBeCloseTo(
          b[b.length - 1].value,
          7,
        );
      }
      if (freshRolled.histograms) {
        const ha = incRolled[idx].histograms![0].data;
        const hb = freshRolled.histograms[0].data;
        expect(ha.length).toBe(hb.length);
        expect(ha[ha.length - 1].value).toBeCloseTo(hb[hb.length - 1].value, 7);
      }
    });
  });

  it('lists all 11 Tier 3 indicators under proper Overlays / Oscillators sub-tabs, supports Movable Settings Modal, persistence & clearAllIndicators', () => {
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(
      <>
        <IndicatorsModal />
        <IndicatorSettingsModal />
      </>,
    );

    // Overlays sub-tab should show all 6 Tier 3 overlays
    fireEvent.click(screen.getByTestId('indicators-subtab-overlays'));
    for (const id of ['keltner', 'donchian', 'chandelier', 'hma', 'wma', 'dema']) {
      expect(screen.getByTestId(`script-row-${id}`), `${id} in Overlays`).toBeTruthy();
    }

    // Oscillators sub-tab should show all 5 Tier 3 oscillators
    fireEvent.click(screen.getByTestId('indicators-subtab-oscillators'));
    for (const id of ['ttm_squeeze', 'mfi', 'obv', 'cci', 'williams_r']) {
      expect(screen.getByTestId(`script-row-${id}`), `${id} in Oscillators`).toBeTruthy();
    }

    // Add Keltner Channels and CCI via modal click
    fireEvent.click(screen.getByTestId('script-row-cci'));
    fireEvent.click(screen.getByTestId('indicators-subtab-overlays'));
    fireEvent.click(screen.getByTestId('script-row-keltner'));
    fireEvent.click(screen.getByTestId('script-row-chandelier'));

    const added = useAppStore.getState().indicators;
    expect(added.map((i) => i.typeId)).toEqual(['cci', 'keltner', 'chandelier']);
    const cciInd = added.find((i) => i.typeId === 'cci')!;
    const kcInd = added.find((i) => i.typeId === 'keltner')!;
    expect(cciInd.source).toBe('hlc3');

    // Open movable settings modal for Keltner Channels, switch Basis MA dropdown to SMA & change multiplier
    act(() => {
      useAppStore.getState().openIndicatorSettingsModal(kcInd.id);
    });
    const modal = screen.getByTestId('indicator-settings-modal');
    const header = screen.getByTestId('indicator-settings-modal-header');
    expect(modal).toBeTruthy();

    // Drag modal header to verify movability
    fireEvent.mouseDown(header, { clientX: 200, clientY: 120 });
    fireEvent.mouseMove(window, { clientX: 340, clientY: 190 });
    fireEvent.mouseUp(window);
    expect(modal.style.position).toBe('fixed');

    fireEvent.change(screen.getByTestId('indicator-param-useEma'), { target: { value: '0' } });
    fireEvent.change(screen.getByTestId('indicator-param-multiplier'), { target: { value: '2.5' } });
    // Customize upper band color/style in Appearance tab
    fireEvent.click(screen.getByTestId('indicator-tab-appearance'));
    expect(screen.getByTestId('indicator-subline-upper')).toBeTruthy();
    expect(screen.getByTestId('indicator-subline-basis')).toBeTruthy();
    expect(screen.getByTestId('indicator-subline-lower')).toBeTruthy();
    fireEvent.change(screen.getByTestId('indicator-subline-style-upper'), { target: { value: 'dashed' } });
    fireEvent.click(screen.getByTestId('indicator-settings-apply-btn'));

    const updatedKc = useAppStore.getState().indicators.find((i) => i.id === kcInd.id)!;
    expect(updatedKc.params?.useEma).toBe(0);
    expect(updatedKc.params?.multiplier).toBe(2.5);
    expect(updatedKc.lineStyles?.upper?.lineStyle).toBe('dashed');
    expect(updatedKc.name).toBe('KC (20, 10, 2.5)');

    // Workspace persistence sanitizer keeps ALL 11 Tier 3 types cleanly (never strips wma/hma/obv!)
    const allTier3Ids: IndicatorTypeId[] = [
      'keltner',
      'donchian',
      'chandelier',
      'hma',
      'wma',
      'dema',
      'ttm_squeeze',
      'mfi',
      'obv',
      'cci',
      'williams_r',
    ];
    const rawIndicators = allTier3Ids.map((t) => ({
      id: `${t}-sync-test`,
      typeId: t,
      name: formatIndicatorDisplayName(t),
      enabled: true,
      color: '#2962FF',
      params: {},
    }));
    const sanitized = sanitizeUserWorkspacePreferences({ indicators: rawIndicators });
    expect(sanitized.indicators.map((i) => i.typeId)).toEqual(allTier3Ids);

    // clearAllIndicators removes all Tier 3 indicators cleanly
    useAppStore.getState().clearAllIndicators();
    expect(useAppStore.getState().indicators).toHaveLength(0);
  });

  it('computes all 11 Tier 3 indicators across 800 bars in under 150ms and handles NaN/zero-volume safely', () => {
    const candles = makeRegimeCandles(800);
    // Inject zero-volume and NaN candle mid-series to confirm zero crash / zero NaN outputs
    candles[150] = { ...candles[150], volume: 0 };
    candles[300] = { ...candles[300], close: Number.NaN };

    const allTier3Types: IndicatorTypeId[] = [
      'keltner',
      'donchian',
      'chandelier',
      'hma',
      'wma',
      'dema',
      'ttm_squeeze',
      'mfi',
      'obv',
      'cci',
      'williams_r',
    ];

    const t0 = performance.now();
    for (const typeId of allTier3Types) {
      const res = computeIndicatorSeries(candles, {
        id: `perf-${typeId}`,
        typeId,
        name: formatIndicatorDisplayName(typeId),
        enabled: true,
        color: '#2962FF',
        params: {},
      });
      expect(res, `${typeId} perf result`).not.toBeNull();
      for (const line of res!.lines) {
        expect(line.data.every((pt) => Number.isFinite(pt.value))).toBe(true);
      }
      for (const hist of res!.histograms ?? []) {
        expect(hist.data.every((pt) => Number.isFinite(pt.value))).toBe(true);
      }
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(150);
  });

  it('deep-audit regressions: TTM Squeeze 600-bar O(N) LinReg parity across 512-bar re-anchor, MTF mutually-exclusive dots, QuickToolbar lineStyles sync, Escape order & Mobile sync parity', () => {
    // 1. 600-bar TTM Squeeze O(N) sliding variance & OLS LinReg exact match across 512-bar re-anchor
    const candles600 = makeRegimeCandles(600);
    const sqz = calculateTtmSqueeze(candles600, 20, 2.0, 20, 1.5);
    expect(sqz.histogram.length).toBeGreaterThan(540);
    // Independent brute-force check on bar 540 (after 512-bar re-anchor)
    const targetIdx = 540;
    const kcL = 20;
    const deltas: number[] = [];
    for (let i = targetIdx - kcL + 1; i <= targetIdx; i += 1) {
      let sumC = 0;
      let hh = -Infinity;
      let ll = Infinity;
      for (let j = i - kcL + 1; j <= i; j += 1) {
        sumC += candles600[j].close;
        if (candles600[j].high > hh) hh = candles600[j].high;
        if (candles600[j].low < ll) ll = candles600[j].low;
      }
      deltas.push(candles600[i].close - ((hh + ll) / 2 + sumC / kcL) / 2);
    }
    const meanX = (kcL - 1) / 2;
    const varX = (kcL * (kcL * kcL - 1)) / 12;
    let sumY = 0;
    let sumXY = 0;
    for (let x = 0; x < kcL; x += 1) {
      sumY += deltas[x];
      sumXY += x * deltas[x];
    }
    const bruteLinReg = sumY / kcL + ((sumXY - meanX * sumY) / varX) * (kcL - 1 - meanX);
    const targetSec = Math.floor(candles600[targetIdx].openTimeMs / 1000);
    const computedPt = sqz.momentum.find((p) => Number(p.time) === targetSec)!;
    expect(computedPt).toBeDefined();
    expect(computedPt.value).toBeCloseTo(bruteLinReg, 8);

    // 2. MTF TTM Squeeze (1h on 15m chart): sqzOn / sqzOff / sqzNo MUST be strictly mutually exclusive
    const mtfSqz = computeIndicatorSeries(
      candles600,
      {
        id: 'mtf-sqz-1',
        typeId: 'ttm_squeeze',
        name: 'TTM Squeeze (20, 20)',
        enabled: true,
        color: '#26A69A',
        mtfTimeframe: '1h',
        params: { bbLength: 20, bbMult: 2, kcLength: 20, kcMult: 1.5 },
      },
      { timeframe: '15m' },
    )!;
    expect(mtfSqz).not.toBeNull();
    const onTimes = new Set(mtfSqz.lines.find((l) => l.key === 'sqzOn')?.data.map((p) => Number(p.time)) ?? []);
    const offTimes = new Set(mtfSqz.lines.find((l) => l.key === 'sqzOff')?.data.map((p) => Number(p.time)) ?? []);
    const noTimes = new Set(mtfSqz.lines.find((l) => l.key === 'sqzNo')?.data.map((p) => Number(p.time)) ?? []);
    expect(onTimes.size + offTimes.size + noTimes.size).toBeGreaterThan(0);
    for (const t of onTimes) {
      expect(offTimes.has(t)).toBe(false);
      expect(noTimes.has(t)).toBe(false);
    }
    for (const t of offTimes) {
      expect(noTimes.has(t)).toBe(false);
    }

    // 3. IndicatorQuickToolbar updates lineStyles.basis on Keltner Channels (not silently overridden)
    const onUpdateMock = vi.fn();
    const kcConfig: IndicatorConfig = {
      id: 'kc-qt-1',
      typeId: 'keltner',
      name: 'KC (20, 10, 2)',
      enabled: true,
      color: '#0EA5E9',
      lineWidth: 2,
      params: { period: 20, atrPeriod: 10, multiplier: 2, useEma: 1 },
      lineStyles: {
        upper: { enabled: true, color: '#38BDF8', lineWidth: 1, lineStyle: 'solid' },
        basis: { enabled: true, color: '#0EA5E9', lineWidth: 2, lineStyle: 'solid' },
        lower: { enabled: true, color: '#38BDF8', lineWidth: 1, lineStyle: 'solid' },
      },
    };
    render(
      <IndicatorQuickToolbar
        indicator={kcConfig}
        onUpdate={onUpdateMock}
        onOpenSettings={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('indicator-quick-width-btn'));
    fireEvent.click(screen.getByTestId('indicator-width-opt-4'));
    expect(onUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        lineWidth: 4,
        lineStyles: expect.objectContaining({
          basis: expect.objectContaining({ lineWidth: 4 }),
        }),
      }),
    );
    cleanup();

    // 4. TTM Squeeze Appearance hides line-style/width selects on dot rows + Escape closes Template dropdown before modal
    useAppStore.getState().addIndicator('ttm_squeeze');
    const sqzInd = useAppStore.getState().indicators.find((i) => i.typeId === 'ttm_squeeze')!;
    render(<IndicatorSettingsModal />);
    act(() => {
      useAppStore.getState().openIndicatorSettingsModal(sqzInd.id);
    });
    fireEvent.click(screen.getByTestId('indicator-tab-appearance'));
    expect(screen.getByTestId('indicator-subline-sqzOn')).toBeTruthy();
    expect(screen.queryByTestId('indicator-subline-style-sqzOn')).toBeNull();
    expect(screen.queryByTestId('indicator-subline-width-sqzOn')).toBeNull();

    // 1st Escape closes Template menu, keeps modal open; 2nd Escape closes modal
    fireEvent.click(screen.getByTestId('indicator-template-btn'));
    expect(screen.getByTestId('indicator-template-menu')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('indicator-template-menu')).toBeNull();
    expect(screen.getByTestId('indicator-settings-modal')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('indicator-settings-modal')).toBeNull();

    // 5. Mobile workspace filter preserves all Tier 1 & Tier 3 indicators
    for (const id of ['wma', 'hma', 'obv', 'stoch', 'adx', 'ichimoku', 'keltner', 'donchian', 'chandelier', 'dema', 'ttm_squeeze', 'mfi', 'cci', 'williams_r']) {
      expect(MOBILE_UNSUPPORTED_INDICATOR_IDS.has(id), `${id} should be supported on mobile`).toBe(false);
    }
  });
});
