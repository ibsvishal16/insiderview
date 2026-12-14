import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  DEFAULT_KEY_LEVELS_SETTINGS,
  DEFAULT_SMC_SETTINGS,
  type CanonicalCandle,
} from '../types/market';
import {
  computeStructuralLevels,
  sanitizeKeyLevelsSettings,
} from '../utils/structuralLevelsEngine';
import { computeSmcAnalysis, sanitizeSmcSettings } from '../utils/smcEngine';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { StructuralSmcSettingsModal } from '../components/chart/StructuralSmcSettingsModal';
import { StructuralAndSmcCanvasOverlay } from '../components/chart/StructuralAndSmcCanvasOverlay';
import { OrderflowMarkersCanvasOverlay } from '../components/chart/OrderflowMarkersCanvasOverlay';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { useAppStore } from '../store/useAppStore';

function makeBar(
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 100,
): CanonicalCandle {
  return {
    symbol: 'BTCUSDT',
    timeframe: '15m',
    openTimeMs,
    open,
    high,
    low,
    close,
    volume,
    isComplete: true,
    source: 'TEST',
    ingestedAt: '',
  };
}

describe('Phase 2 (Intraday, Swing & Positional): Key Structural Levels + Smart Money Concepts (SMC)', () => {
  beforeEach(() => {
    try {
      window.localStorage.clear();
    } catch {
      // Ignore node localStorage warning
    }
    useAppStore.setState({
      isIndicatorsModalOpen: false,
      isStructuralSmcSettingsModalOpen: false,
      structuralSmcSettingsTab: 'levels',
      keyLevelsSettings: { ...DEFAULT_KEY_LEVELS_SETTINGS },
      smcSettings: { ...DEFAULT_SMC_SETTINGS },
      indicators: [],
      drawings: [],
    });
  });

  describe('1. Key Structural Levels Engine (PDH/PDL/PDC, PWH/PWL, PMH/PML, CPR + Virgin CPR, Camarilla, ORB)', () => {
    it('computes exact PDH/PDL/PDC, CPR (TC/P/BC), Virgin CPR, Camarilla H3/H4/L3/L4, and ORB', () => {
      const day1 = Date.UTC(2026, 5, 1, 0, 0, 0); // Mon Jun 1
      const day2 = Date.UTC(2026, 5, 2, 0, 0, 0); // Tue Jun 2 (gaps WAY up so Day 2 CPR is untouched -> Virgin CPR!)
      const day3 = Date.UTC(2026, 5, 3, 0, 0, 0); // Wed Jun 3 (stays above Day 2 CPR)

      const candles: CanonicalCandle[] = [
        // Day 1: H=110, L=90, C=102 -> Pivot=(110+90+102)/3=100.6667, BC=100, TC=101.3333
        makeBar(day1, 95, 110, 90, 100),
        makeBar(day1 + 15 * 60_000, 100, 106, 98, 102),
        // Day 2: Gaps up to 120..130 (never touches Day 2's CPR [100, 101.33] -> Virgin CPR!)
        // Day 2 H=130, L=120, C=125 -> R=10 -> Cam H3=125+2.75=127.75, H4=125+5.5=130.5, L3=122.25, L4=119.5
        makeBar(day2, 121, 128, 120, 126),
        makeBar(day2 + 15 * 60_000, 126, 130, 124, 125),
        // Day 3: First 15m candle sets ORH=132, ORL=124; second candle breaks higher
        makeBar(day3, 126, 132, 124, 130),
        makeBar(day3 + 15 * 60_000, 130, 138, 129, 136),
      ];

      const res = computeStructuralLevels({
        candles,
        settings: {
          ...DEFAULT_KEY_LEVELS_SETTINGS,
          enabled: true,
          showPdhPdlPdc: true,
          showCpr: true,
          showVirginCpr: true,
          showCamarilla: true,
          showOrb: true,
          orbMinutes: 15,
          sessionMode: 'utc',
        },
      });

      // Latest day (Day 3) PDH/PDL/PDC come from Day 2
      expect(res.latestSummary.pdh).toBe(130);
      expect(res.latestSummary.pdl).toBe(120);
      expect(res.latestSummary.pdc).toBe(125);

      // Day 3 CPR from Day 2 (H=130, L=120, C=125): P=125, BC=125, TC=125 -> Narrow CPR!
      expect(res.latestSummary.cprPivot).toBeCloseTo(125, 4);
      expect(res.latestSummary.isNarrowCpr).toBe(true);

      // Virgin CPR from Day 2 (based on Day 1: [100, 101.3333]) was never touched on Day 2 or Day 3!
      expect(res.latestSummary.virginCprCount).toBe(1);
      const vcprZone = res.zones.find((z) => z.kind === 'VIRGIN_CPR');
      expect(vcprZone).toBeTruthy();
      expect(vcprZone!.bottomPrice).toBeCloseTo(100, 4);
      expect(vcprZone!.topPrice).toBeCloseTo(101.3333, 3);

      // Camarilla from Day 2 (R=10, C=125)
      expect(res.latestSummary.camH4).toBeCloseTo(130.5, 4);
      expect(res.latestSummary.camH3).toBeCloseTo(127.75, 4);
      expect(res.latestSummary.camL3).toBeCloseTo(122.25, 4);
      expect(res.latestSummary.camL4).toBeCloseTo(119.5, 4);

      // ORB 15m on Day 3
      expect(res.latestSummary.orh).toBe(132);
      expect(res.latestSummary.orl).toBe(124);
    });

    it('computes PWH/PWL across ISO weeks and PMH/PML across calendar months, and sanitizes corrupt settings', () => {
      const mayWeek = Date.UTC(2026, 4, 25, 0, 0, 0); // Mon May 25
      const junWeek = Date.UTC(2026, 5, 1, 0, 0, 0); // Mon Jun 1
      const candles = [
        makeBar(mayWeek, 100, 140, 80, 120),
        makeBar(junWeek, 122, 135, 118, 130),
      ];
      const res = computeStructuralLevels({
        candles,
        settings: {
          ...DEFAULT_KEY_LEVELS_SETTINGS,
          enabled: true,
          showPwhPwl: true,
          showPmhPml: true,
          sessionMode: 'utc',
        },
      });
      expect(res.latestSummary.pwh).toBe(140);
      expect(res.latestSummary.pwl).toBe(80);
      expect(res.latestSummary.pmh).toBe(140);
      expect(res.latestSummary.pml).toBe(80);

      const clean = sanitizeKeyLevelsSettings({
        orbMinutes: 999 as unknown as 15,
        maxHistoricalDays: 50,
        sessionMode: 'invalid' as unknown as 'auto',
      });
      expect(clean.orbMinutes).toBe(15);
      expect(clean.maxHistoricalDays).toBe(10);
      expect(clean.sessionMode).toBe('auto');
    });
  });

  describe('2. Smart Money Concepts (SMC) Engine (BOS, CHoCH, FVG, Order Blocks, EQH/EQL)', () => {
    it('detects confirmed BOS/CHoCH structure breaks, Bullish FVG + mitigation, Demand Order Blocks, and EQH liquidity', () => {
      const t0 = Date.UTC(2026, 5, 1, 9, 0, 0);
      const step = 15 * 60_000;
      // Price wave:
      // Swing High #1 at idx 3 (high=110), Swing Low at idx 6 (low=96),
      // Swing High #2 at idx 9 (high=110.05 -> Equal Highs EQH!),
      // Pullback bearish candle at idx 11, then impulsive bullish displacement breaking 110.05 (BOS ↑) with Bullish FVG!
      const raw: Array<[number, number, number, number]> = [
        [100, 102, 99, 101],   // 0
        [101, 104, 100, 103],  // 1
        [103, 107, 102, 106],  // 2
        [106, 110, 105, 108],  // 3 -> Swing High #1 (110)
        [108, 108, 103, 104],  // 4
        [104, 105, 100, 101],  // 5
        [101, 102, 96, 98],    // 6 -> Swing Low #1 (96)
        [98, 103, 97, 102],    // 7
        [102, 107, 101, 106],  // 8
        [106, 110.05, 105, 107], // 9 -> Swing High #2 (110.05 -> EQH with idx 3!)
        [107, 107.5, 104, 105],  // 10
        [105, 105.5, 102, 103],  // 11 -> Last bearish candle (Demand OB origin)
        [103, 114, 103, 113],    // 12 -> Impulsive BOS ↑ above 110.05!
        [113, 120, 111, 119],    // 13 -> Bullish FVG gap: idx13.low (111) > idx11.high (105.5)
        [119, 122, 117, 121],    // 14
        [121, 123, 119, 122],    // 15
      ];
      const candles = raw.map(([o, h, l, c], i) => makeBar(t0 + i * step, o, h, l, c));

      const smc = computeSmcAnalysis({
        candles,
        settings: {
          ...DEFAULT_SMC_SETTINGS,
          enabled: true,
          swingLookback: 2,
          fvgMinAtrRatio: 0.1,
          fvgOnlyUnmitigated: true,
          obOnlyUnmitigated: true,
        },
      });

      expect(smc.trend).toBe('BULLISH');
      expect(smc.structures.some((s) => s.direction === 'BULLISH' && (s.kind === 'BOS' || s.kind === 'CHoCH'))).toBe(true);
      expect(smc.fvgs.some((z) => z.direction === 'BULLISH' && !z.mitigated && z.bottomPrice === 105.5 && z.topPrice === 111)).toBe(true);
      expect(smc.orderBlocks.some((ob) => ob.direction === 'BULLISH' && !ob.mitigated)).toBe(true);
      expect(smc.liquidityLevels.some((l) => l.kind === 'EQH')).toBe(true);

      const cleanSmc = sanitizeSmcSettings({
        swingLookback: 99,
        maxActiveZones: 0,
        fvgMinAtrRatio: -2,
      });
      expect(cleanSmc.swingLookback).toBe(20);
      expect(cleanSmc.maxActiveZones).toBe(2);
      expect(cleanSmc.fvgMinAtrRatio).toBe(0);
    });
  });

  describe('3. IndicatorsModal, StructuralSmcSettingsModal & LeftDrawingBar Delete Integration', () => {
    it('toggles Key Levels & SMC from IndicatorsModal, configures them via Settings modal, and clears via LeftDrawingBar Delete', () => {
      useAppStore.setState({ isIndicatorsModalOpen: true });
      render(
        <>
          <IndicatorsModal />
          <StructuralSmcSettingsModal />
          <LeftDrawingBar />
        </>,
      );

      // Switch to Indicators tab
      fireEvent.click(screen.getByTestId('indicators-pill-indicators'));

      // Toggle Key Structural Levels & SMC
      fireEvent.click(screen.getByTestId('script-row-key_structural_levels'));
      expect(useAppStore.getState().keyLevelsSettings.enabled).toBe(true);

      fireEvent.click(screen.getByTestId('script-row-smart_money_concepts'));
      expect(useAppStore.getState().smcSettings.enabled).toBe(true);

      // Click gear button on Key Structural Levels -> opens StructuralSmcSettingsModal on 'levels' tab
      fireEvent.click(screen.getByTestId('script-settings-btn-key_structural_levels'));
      expect(useAppStore.getState().isIndicatorsModalOpen).toBe(false);
      expect(useAppStore.getState().isStructuralSmcSettingsModalOpen).toBe(true);
      expect(screen.getByTestId('structural-smc-settings-modal')).toBeTruthy();

      // Enable Camarilla & switch ORB to 30m
      fireEvent.click(screen.getByTestId('kl-camarilla'));
      fireEvent.change(screen.getByTestId('kl-orb-minutes'), { target: { value: '30' } });
      expect(useAppStore.getState().keyLevelsSettings.showCamarilla).toBe(true);
      expect(useAppStore.getState().keyLevelsSettings.orbMinutes).toBe(30);

      // Switch to SMC tab & change swing lookback
      fireEvent.click(screen.getByTestId('structural-smc-tab-smc'));
      fireEvent.change(screen.getByTestId('smc-swing-lookback'), { target: { value: '7' } });
      expect(useAppStore.getState().smcSettings.swingLookback).toBe(7);

      // Close modal
      fireEvent.click(screen.getByTestId('structural-smc-done-btn'));
      expect(useAppStore.getState().isStructuralSmcSettingsModalOpen).toBe(false);

      // LeftDrawingBar Trash -> Delete Indicators turns both OFF cleanly
      const deleteBtn = screen.getByTestId('drawing-action-delete') as HTMLButtonElement;
      expect(deleteBtn.disabled).toBe(false);
      fireEvent.click(deleteBtn);
      fireEvent.click(screen.getByTestId('drawing-delete-indicators-btn'));

      expect(useAppStore.getState().keyLevelsSettings.enabled).toBe(false);
      expect(useAppStore.getState().smcSettings.enabled).toBe(false);
    });

    it('renders Eye/Hide toggle on Key Levels, SMC, Dynamic Levels, Cluster Search, Absorption, and Delta Divergence HUD rows', () => {
      const portalEl = document.createElement('div');
      document.body.appendChild(portalEl);
      const dummyCtrlRef = { current: null };

      const keyLevelsState = { ...DEFAULT_KEY_LEVELS_SETTINGS, enabled: true, hidden: false };
      const smcState = { ...DEFAULT_SMC_SETTINGS, enabled: true, hidden: false };
      const ofmState = {
        ...useAppStore.getState().orderflowMarkersSettings,
        dynamicLevelsEnabled: true,
        clusterSearchEnabled: true,
        absorptionMarkersEnabled: true,
        divergenceMarkersEnabled: true,
      };

      const onUpdateKl = (patch: Partial<typeof keyLevelsState>) => Object.assign(keyLevelsState, patch);
      const onUpdateSmc = (patch: Partial<typeof smcState>) => Object.assign(smcState, patch);
      const onUpdateOfm = (patch: Partial<typeof ofmState>) => Object.assign(ofmState, patch);

      render(
        <>
          <StructuralAndSmcCanvasOverlay
            controllerRef={dummyCtrlRef}
            plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
            candles={[]}
            instrument={null}
            keyLevelsSettings={keyLevelsState}
            smcSettings={smcState}
            appTheme="dark"
            onUpdateKeyLevels={onUpdateKl}
            onUpdateSmc={onUpdateSmc}
            hudPortalContainer={portalEl}
          />
          <OrderflowMarkersCanvasOverlay
            controllerRef={dummyCtrlRef}
            plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
            candles={[]}
            instrument={null}
            settings={ofmState}
            appTheme="dark"
            onUpdateSettings={onUpdateOfm}
            hudPortalContainer={portalEl}
          />
        </>,
      );

      fireEvent.click(screen.getByTestId('key-levels-hide-btn'));
      expect(keyLevelsState.hidden).toBe(true);

      fireEvent.click(screen.getByTestId('smc-hide-btn'));
      expect(smcState.hidden).toBe(true);

      fireEvent.click(screen.getByTestId('dynamic-levels-hide-btn'));
      expect(ofmState.dynamicLevelsHidden).toBe(true);

      fireEvent.click(screen.getByTestId('cluster-search-hide-btn'));
      expect(ofmState.clusterSearchHidden).toBe(true);

      fireEvent.click(screen.getByTestId('absorption-hide-btn'));
      expect(ofmState.absorptionMarkersHidden).toBe(true);

      fireEvent.click(screen.getByTestId('divergence-hide-btn'));
      expect(ofmState.divergenceMarkersHidden).toBe(true);

      portalEl.remove();
    });
  });
});
