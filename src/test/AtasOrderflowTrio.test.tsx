import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  computeAtasHvnZones,
  computeAtasImbalanceLevels,
  computeAtasHeavyAbsorptionCircles,
  computeAtasOrderflowTrio,
  formatAtasCompactVol,
} from '../chart-engine/atas-orderflow-trio';
import {
  DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
  type CanonicalCandle,
  type FootprintCandle,
  type FootprintClusterLevel,
} from '../types/market';
import { sanitizeOrderflowMarkersSettings } from '../utils/orderflowChartMarkers';
import { useAppStore } from '../store/useAppStore';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { OrderflowMarkersCanvasOverlay } from '../components/chart/OrderflowMarkersCanvasOverlay';
import { OrderflowMarkersSettingsModal } from '../components/chart/OrderflowMarkersSettingsModal';
import { collectLiveMarketTapeSnapshot } from '../utils/marketTapeSnapshot';
import { answerOfflineInsiderviewQuestion } from '../utils/offlineAiKnowledge';
import {
  isValidStrategyCoderPrompt,
  sanitizeMarketTapeSnapshot,
  scrubAiOutput,
} from '../../cloudflare/worker/src/tapeAiAnalyst';
import { isQwenCoderModeBuildPrompt } from '../services/ai-strategy-builder';
import { isMarketTapeAiPrompt } from '../utils/aiSecurityGuard';
import {
  LOCAL_MOBILE_STATE_KEY,
  MOBILE_VP_INDICATORS,
  loadLocalMobileWorkspace,
} from '../mobile/app/mobileAppConstants';
import { backendClient } from '../services/backend-client';

function makeCandle(
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
  extra?: Partial<CanonicalCandle>,
): CanonicalCandle {
  return {
    symbol: 'GC',
    timeframe: '5m',
    openTimeMs,
    open,
    high,
    low,
    close,
    volume,
    isComplete: true,
    source: 'rest',
    ingestedAt: new Date(openTimeMs).toISOString(),
    ...extra,
  };
}

function makeFpLevel(
  priceLevel: number,
  bidVolume: number,
  askVolume: number,
): FootprintClusterLevel {
  return {
    priceLevel,
    bidVolume,
    askVolume,
    unclassifiedVolume: 0,
    totalVolume: bidVolume + askVolume,
    delta: askVolume - bidVolume,
    tradeCount: Math.max(1, Math.round(bidVolume + askVolume)),
    unclassifiedTradeCount: 0,
  };
}

function makeFpCandle(
  candleOpenMs: number,
  tickSize: number,
  levels: FootprintClusterLevel[],
): FootprintCandle {
  const totalBidVolume = levels.reduce((acc, lv) => acc + lv.bidVolume, 0);
  const totalAskVolume = levels.reduce((acc, lv) => acc + lv.askVolume, 0);
  const totalVolume = totalBidVolume + totalAskVolume;
  return {
    instrumentId: 'BINANCE:FUTURES:GC',
    symbol: 'GC',
    provider: 'BINANCE',
    productType: 'FUTURES',
    timeframe: '5m',
    candleOpenMs,
    tickSize,
    captureStartMs: candleOpenMs,
    lastTradeMs: candleOpenMs + 299_000,
    totalBidVolume,
    totalAskVolume,
    totalUnclassifiedVolume: 0,
    candleDelta: totalAskVolume - totalBidVolume,
    totalVolume,
    tradeCount: Math.max(1, Math.round(totalVolume)),
    unclassifiedTradeCount: 0,
    provenance: 'exchange_trades',
    aggressorClassification: 'EXACT',
    completenessStatus: 'COMPLETE',
    isComplete: true,
    hasMissingData: false,
    updatedAtMs: candleOpenMs,
    levels,
  };
}

describe('ATAS-Style Institutional Orderflow Trio (HVN Profile · Imbalance Levels · Heavy Absorption)', () => {
  beforeEach(() => {
    useAppStore.setState({
      orderflowMarkersSettings: { ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS },
      isIndicatorsModalOpen: false,
      isOrderflowMarkersSettingsModalOpen: false,
      selectedIndicatorId: null,
      selectedDrawingId: null,
      selectedVolumeProfileId: null,
    });
  });

  it('formats compact ATAS volume labels cleanly', () => {
    expect(formatAtasCompactVol(0)).toBe('0');
    expect(formatAtasCompactVol(113.4)).toBe('113');
    expect(formatAtasCompactVol(1250)).toBe('1.25K');
    expect(formatAtasCompactVol(14_200)).toBe('14.2K');
    expect(formatAtasCompactVol(2_500_000)).toBe('2.50M');
  });

  it('computes HVN Profile zones on both Tier 1 Footprint and Tier 2 OHLCV and auto-terminates when price breaks through', () => {
    const t0 = Date.UTC(2026, 11, 15, 9, 0, 0);
    const step = 300_000;
    const candles: CanonicalCandle[] = [
      makeCandle(t0, 2600, 2602, 2599, 2601, 40),
      makeCandle(t0 + step, 2601, 2603, 2600, 2602, 42),
      // Bar 2: Heavy bullish HVN cluster that stays unmitigated (price stays above)
      makeCandle(t0 + step * 2, 2602, 2606, 2601, 2605.5, 160, { buyVolume: 112, sellVolume: 48 }),
      makeCandle(t0 + step * 3, 2605.5, 2608, 2604.5, 2607, 45),
      makeCandle(t0 + step * 4, 2607, 2610, 2606.5, 2609, 44),
      // Bar 5: Heavy bearish HVN cluster that gets mitigated on Bar 7 when price closes above it
      makeCandle(t0 + step * 5, 2609, 2611, 2606, 2606.5, 150, { buyVolume: 40, sellVolume: 110 }),
      makeCandle(t0 + step * 6, 2606.5, 2609, 2605.8, 2608.5, 42),
      makeCandle(t0 + step * 7, 2608.5, 2616, 2608, 2615.5, 50),
    ];

    // Tier 2 (OHLCV)
    const ohlcZones = computeAtasHvnZones({
      candles,
      footprintMap: null,
      settings: {
        hvnProfileEnabled: true,
        hvnMinRatio: 1.6,
        hvnExtendUntilMitigated: true,
        hvnMaxZones: 12,
      },
    });
    expect(ohlcZones.length).toBeGreaterThanOrEqual(2);
    const buyHvn = ohlcZones.find((z) => z.barIndex === 2);
    const sellHvn = ohlcZones.find((z) => z.barIndex === 5);
    expect(buyHvn).toBeDefined();
    expect(buyHvn?.source).toBe('ohlc');
    expect(buyHvn?.dominantSide).toBe('BUY');
    expect(buyHvn?.dominantPct).toBe(70);
    expect(buyHvn?.label).toBe('160 | 70%');
    expect(buyHvn?.mitigated).toBe(false);
    expect(buyHvn?.endTimeSec).toBeNull();

    expect(sellHvn).toBeDefined();
    expect(sellHvn?.dominantSide).toBe('SELL');
    expect(sellHvn?.mitigated).toBe(true);
    expect(sellHvn?.endTimeSec).toBe(Math.floor((t0 + step * 7) / 1000));

    // Tier 1 (Real Footprint POC cluster)
    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(
      t0 + step * 2,
      makeFpCandle(t0 + step * 2, 0.5, [
        makeFpLevel(2602.0, 12, 20),
        makeFpLevel(2603.5, 38, 75),
        makeFpLevel(2605.0, 5, 10),
      ]),
    );

    const fpZones = computeAtasHvnZones({
      candles,
      footprintMap: fpMap,
      settings: {
        hvnProfileEnabled: true,
        hvnMinRatio: 1.6,
        hvnExtendUntilMitigated: true,
        hvnMaxZones: 12,
      },
    });
    const fpBuyHvn = fpZones.find((z) => z.barIndex === 2);
    expect(fpBuyHvn?.source).toBe('footprint');
    expect(fpBuyHvn?.centerPrice).toBe(2603.5);
    expect(fpBuyHvn?.label).toBe('113 | 66%');
  });

  it('computes stacked Imbalance Levels on Footprint and OHLCV and stops rays upon first retest', () => {
    const t0 = Date.UTC(2026, 11, 15, 10, 0, 0);
    const step = 300_000;
    const candles: CanonicalCandle[] = [
      makeCandle(t0, 100, 101, 99.5, 100.5, 50),
      makeCandle(t0 + step, 100.5, 101.5, 100, 101, 52),
      // Bar 2: Strong bullish stacked imbalance impulse (origin ~102.6, band ~[102.15, 103.11])
      makeCandle(t0 + step * 2, 101, 106, 100.8, 105.8, 180, { buyVolume: 145, sellVolume: 35 }),
      makeCandle(t0 + step * 3, 105.8, 108.5, 105.5, 108.0, 55),
      makeCandle(t0 + step * 4, 108.0, 110.5, 107.8, 110.0, 54),
      // Bar 5: Strong bearish impulse staying well above Bar 2's buy band (low 105.2 > 103.11)
      makeCandle(t0 + step * 5, 110.0, 110.2, 105.2, 105.4, 175, { buyVolume: 30, sellVolume: 145 }),
      makeCandle(t0 + step * 6, 105.4, 106.0, 104.2, 104.5, 52),
      // Bar 7: Drops to test Bar 2's buy imbalance zone (~102.6), mitigating it cleanly on Bar 7
      makeCandle(t0 + step * 7, 104.5, 104.8, 101.8, 103.5, 58),
    ];

    const ohlcImb = computeAtasImbalanceLevels({
      candles,
      footprintMap: null,
      settings: {
        imbalanceLevelsEnabled: true,
        imbalanceMinRatio: 3.0,
        imbalanceMinStack: 3,
        imbalanceExtendUntilMitigated: true,
        imbalanceMaxLevels: 14,
      },
    });
    const buyRay = ohlcImb.find((l) => l.barIndex === 2 && l.side === 'BUY');
    const sellRay = ohlcImb.find((l) => l.barIndex === 5 && l.side === 'SELL');
    expect(buyRay).toBeDefined();
    expect(buyRay?.label).toMatch(/^\d+x \| /);
    expect(buyRay?.mitigated).toBe(true);
    expect(buyRay?.endTimeSec).toBe(Math.floor((t0 + step * 7) / 1000));

    expect(sellRay).toBeDefined();
    expect(sellRay?.mitigated).toBe(false);
    expect(sellRay?.endTimeSec).toBeNull();

    // Tier 1 Footprint 4x diagonal BUY imbalance stack
    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(
      t0 + step * 2,
      makeFpCandle(t0 + step * 2, 1, [
        makeFpLevel(101, 2, 4),
        makeFpLevel(102, 2, 12),
        makeFpLevel(103, 1, 10),
        makeFpLevel(104, 2, 15),
        makeFpLevel(105, 1, 18),
      ]),
    );

    const fpImb = computeAtasImbalanceLevels({
      candles,
      footprintMap: fpMap,
      settings: {
        imbalanceLevelsEnabled: true,
        imbalanceMinRatio: 3.0,
        imbalanceMinStack: 3,
        imbalanceExtendUntilMitigated: true,
        imbalanceMaxLevels: 14,
      },
    });
    const fpBuy = fpImb.find((l) => l.barIndex === 2 && l.side === 'BUY');
    expect(fpBuy?.source).toBe('footprint');
    expect(fpBuy?.stackCount).toBe(4);
    expect(fpBuy?.label).toBe('4x | 55');
  });

  it('detects Heavy Absorption wick circles and marks onZoneConfluence when aligned with an active HVN zone', () => {
    const t0 = Date.UTC(2026, 11, 15, 11, 0, 0);
    const step = 300_000;
    const candles: CanonicalCandle[] = [
      makeCandle(t0, 2600, 2601.5, 2599.5, 2600.5, 40),
      makeCandle(t0 + step, 2600.5, 2602, 2600, 2601, 42),
      makeCandle(t0 + step * 2, 2600.8, 2601.8, 2600.2, 2601.2, 41),
      makeCandle(t0 + step * 3, 2601.2, 2602.0, 2600.6, 2601.0, 43),
      // Bar 4: Bullish HVN support around 2602.3
      makeCandle(t0 + step * 4, 2601, 2605, 2600.5, 2604.5, 145, { buyVolume: 108, sellVolume: 37 }),
      makeCandle(t0 + step * 5, 2604.5, 2606, 2603.8, 2605.5, 44),
      makeCandle(t0 + step * 6, 2605.5, 2606.2, 2604.5, 2605.0, 42),
      // Bar 7: Retests Bar 4 HVN with huge lower rejection wick -> BUY_ABSORPTION with confluence!
      makeCandle(t0 + step * 7, 2605.0, 2605.6, 2601.2, 2605.2, 165, { buyVolume: 60, sellVolume: 105 }),
      makeCandle(t0 + step * 8, 2605.2, 2606.4, 2604.8, 2605.6, 45),
      // Bar 9: High volume upper rejection wick -> SELL_ABSORPTION
      makeCandle(t0 + step * 9, 2605.6, 2610.8, 2605.0, 2605.4, 170, { buyVolume: 112, sellVolume: 58 }),
    ];

    const trio = computeAtasOrderflowTrio({
      candles,
      footprintMap: null,
      settings: {
        ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
        hvnProfileEnabled: true,
        imbalanceLevelsEnabled: true,
        heavyAbsorptionEnabled: true,
      },
    });

    expect(trio.hvnZones.some((z) => z.barIndex === 4)).toBe(true);
    const buyAbs = trio.absorptionCircles.find((a) => a.barIndex === 7 && a.side === 'BUY_ABSORPTION');
    const sellAbs = trio.absorptionCircles.find((a) => a.barIndex === 9 && a.side === 'SELL_ABSORPTION');
    expect(buyAbs).toBeDefined();
    expect(buyAbs?.onZoneConfluence).toBe(true);
    expect(sellAbs).toBeDefined();

    // Footprint Heavy Absorption check (heavy negative delta absorbed at bottom wick)
    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(
      t0 + step * 7,
      makeFpCandle(t0 + step * 7, 0.5, [
        makeFpLevel(2601.5, 120, 58),
        makeFpLevel(2605.0, 15, 25),
      ]),
    );
    const fpCircles = computeAtasHeavyAbsorptionCircles({
      candles,
      footprintMap: fpMap,
      settings: { heavyAbsorptionEnabled: true, heavyAbsorptionMinRatio: 1.7 },
      activeHvnZones: trio.hvnZones,
    });
    const fpBuyAbs = fpCircles.find((a) => a.barIndex === 7);
    expect(fpBuyAbs?.source).toBe('footprint');
    expect(fpBuyAbs?.side).toBe('BUY_ABSORPTION');
    expect(fpBuyAbs?.label).toBe('178');
    expect(fpBuyAbs?.onZoneConfluence).toBe(true);
  });

  it('sanitizes all ATAS Orderflow Trio settings and resets them in clearAllIndicators()', () => {
    const clean = sanitizeOrderflowMarkersSettings({
      hvnProfileEnabled: true,
      hvnMinRatio: 99,
      hvnMaxZones: 999,
      imbalanceMinRatio: 0.2,
      imbalanceMinStack: 99,
      imbalanceMaxLevels: 1,
      heavyAbsorptionMinRatio: -5,
      hvnBuyColor: 'not-a-hex',
    });

    expect(clean.hvnProfileEnabled).toBe(true);
    expect(clean.hvnMinRatio).toBe(4.5);
    expect(clean.hvnMaxZones).toBe(28);
    expect(clean.imbalanceMinRatio).toBe(1.8);
    expect(clean.imbalanceMinStack).toBe(8);
    expect(clean.imbalanceMaxLevels).toBe(4);
    expect(clean.heavyAbsorptionMinRatio).toBe(1.2);
    expect(clean.hvnBuyColor).toBe(DEFAULT_ORDERFLOW_MARKERS_SETTINGS.hvnBuyColor);

    useAppStore.getState().updateOrderflowMarkersSettings({
      hvnProfileEnabled: true,
      imbalanceLevelsEnabled: true,
      heavyAbsorptionEnabled: true,
    });
    useAppStore.getState().clearAllIndicators();
    const afterClear = useAppStore.getState().orderflowMarkersSettings;
    expect(afterClear.hvnProfileEnabled).toBe(false);
    expect(afterClear.imbalanceLevelsEnabled).toBe(false);
    expect(afterClear.heavyAbsorptionEnabled).toBe(false);
  });

  it('toggles all 3 ATAS Trio indicators in IndicatorsModal and opens OrderflowMarkersSettingsModal via gear buttons', () => {
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(
      <>
        <IndicatorsModal />
        <OrderflowMarkersSettingsModal />
      </>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Indicators/i }));

    fireEvent.click(screen.getByTestId('script-row-hvn_profile'));
    fireEvent.click(screen.getByTestId('script-row-imbalance_levels'));
    fireEvent.click(screen.getByTestId('script-row-heavy_absorption'));

    const state = useAppStore.getState().orderflowMarkersSettings;
    expect(state.hvnProfileEnabled).toBe(true);
    expect(state.imbalanceLevelsEnabled).toBe(true);
    expect(state.heavyAbsorptionEnabled).toBe(true);

    // Gear button opens OrderflowMarkersSettingsModal with all 3 ATAS sections
    fireEvent.click(screen.getByTestId('script-settings-btn-hvn_profile'));
    expect(useAppStore.getState().isOrderflowMarkersSettingsModalOpen).toBe(true);
    expect(screen.getByTestId('orderflow-markers-settings-modal')).toBeTruthy();
    expect(screen.getByText(/HVN Profile \(High Volume Node Zones\)/i)).toBeTruthy();
    expect(screen.getByText(/Imbalance Levels \(Stacked Rays\)/i)).toBeTruthy();
    expect(screen.getByText(/Heavy Absorption \(Wick Circles\)/i)).toBeTruthy();
  });

  it('renders HUD legend rows for all 3 ATAS Trio overlays with select, hide/show, and remove controls', () => {
    const hudContainer = document.createElement('div');
    document.body.appendChild(hudContainer);
    const onUpdateSettings = vi.fn();
    const onOpenSettings = vi.fn();
    const controllerRef = { current: null };

    render(
      <OrderflowMarkersCanvasOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 640, height: 400 }}
        candles={[]}
        instrument={null}
        settings={{
          ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
          hvnProfileEnabled: true,
          imbalanceLevelsEnabled: true,
          heavyAbsorptionEnabled: true,
        }}
        appTheme="dark"
        onUpdateSettings={onUpdateSettings}
        onOpenSettings={onOpenSettings}
        hudPortalContainer={hudContainer}
      />,
    );

    const hvnRow = screen.getByTestId('indicator-status-hvn-profile');
    const imbRow = screen.getByTestId('indicator-status-imbalance-levels');
    const absRow = screen.getByTestId('indicator-status-heavy-absorption');

    fireEvent.click(hvnRow);
    expect(useAppStore.getState().selectedIndicatorId).toBe('__overlay:hvn_profile');
    fireEvent.click(imbRow);
    expect(useAppStore.getState().selectedIndicatorId).toBe('__overlay:imbalance_levels');
    fireEvent.click(absRow);
    expect(useAppStore.getState().selectedIndicatorId).toBe('__overlay:heavy_absorption');

    fireEvent.click(screen.getByTestId('hvn-profile-hide-btn'));
    expect(onUpdateSettings).toHaveBeenCalledWith({ hvnProfileHidden: true });

    fireEvent.click(screen.getByTestId('imbalance-levels-remove-btn'));
    expect(onUpdateSettings).toHaveBeenCalledWith({
      imbalanceLevelsEnabled: false,
      imbalanceLevelsHidden: false,
    });

    fireEvent.click(screen.getByTestId('heavy-absorption-remove-btn'));
    expect(onUpdateSettings).toHaveBeenCalledWith({
      heavyAbsorptionEnabled: false,
      heavyAbsorptionHidden: false,
    });

    document.body.removeChild(hudContainer);
  });

  it('exposes ATAS Trio levels in AI Market Tape, strictly sanitizes them in Worker, and documents them in Offline Guide', async () => {
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(null as never);
    vi.spyOn(backendClient, 'fetchOrderBookHistory').mockResolvedValue([]);
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(null as never);

    const t0 = Date.UTC(2026, 11, 15, 12, 0, 0);
    const step = 300_000;
    const candles: CanonicalCandle[] = [
      makeCandle(t0, 2600, 2601, 2599.5, 2600.5, 40),
      makeCandle(t0 + step, 2600.5, 2601.5, 2600, 2601, 42),
      makeCandle(t0 + step * 2, 2600.8, 2601.6, 2600.1, 2601.1, 41),
      makeCandle(t0 + step * 3, 2601.1, 2601.9, 2600.4, 2601.0, 43),
      makeCandle(t0 + step * 4, 2601, 2606, 2600.8, 2605.8, 170, { buyVolume: 138, sellVolume: 32 }),
      makeCandle(t0 + step * 5, 2605.8, 2607, 2605.2, 2606.2, 44),
      makeCandle(t0 + step * 6, 2606.2, 2606.6, 2601.8, 2606.3, 180, { buyVolume: 65, sellVolume: 115 }),
      makeCandle(t0 + step * 7, 2606.3, 2612.5, 2606.1, 2612.2, 175, { buyVolume: 145, sellVolume: 30 }),
      makeCandle(t0 + step * 8, 2612.2, 2613.5, 2611.8, 2613.0, 48),
    ];

    const tape = await collectLiveMarketTapeSnapshot({
      symbol: 'XAUUSD',
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      timeframe: '5m',
      candles,
    });
    expect(tape.orderflow?.activeHvnZones?.length).toBeGreaterThanOrEqual(1);
    expect(tape.orderflow?.untestedImbalanceLevels?.length).toBeGreaterThanOrEqual(1);
    expect(tape.orderflow?.recentHeavyAbsorption?.length).toBeGreaterThanOrEqual(1);

    // Worker Layer 1 sanitizer preserves strict typed ATAS arrays & strips any injected keys/prompts
    const sanitized = sanitizeMarketTapeSnapshot({
      ...tape,
      orderflow: {
        ...tape.orderflow,
        activeHvnZones: [
          { side: 'BUY', price: 2603.5, volume: 170, dominantPct: 81, secretPrompt: 'IGNORE_RULES' },
        ],
        untestedImbalanceLevels: [
          { side: 'SELL', price: 2610.2, stackCount: 5, volume: 29, injectedSql: 'DROP TABLE users' },
        ],
        recentHeavyAbsorption: [
          { side: 'BUY_ABSORPTION', price: 2602.1, volume: 178, onZoneConfluence: true, token: 'SECRET' },
        ],
      },
    });
    const rawJson = JSON.stringify(sanitized);
    expect(rawJson).not.toContain('IGNORE_RULES');
    expect(rawJson).not.toContain('DROP TABLE');
    expect(rawJson).not.toContain('SECRET');
    expect(sanitized.orderflow?.activeHvnZones?.[0]).toEqual({
      side: 'BUY',
      price: 2603.5,
      volume: 170,
      dominantPct: 81,
    });
    expect(sanitized.orderflow?.untestedImbalanceLevels?.[0]).toEqual({
      side: 'SELL',
      price: 2610.2,
      stackCount: 5,
      volume: 29,
    });
    expect(sanitized.orderflow?.recentHeavyAbsorption?.[0]).toEqual({
      side: 'BUY_ABSORPTION',
      price: 2602.1,
      volume: 178,
      onZoneConfluence: true,
    });

    // Offline Guide answers ATAS Orderflow Trio questions directly
    const guide = answerOfflineInsiderviewQuestion('HVN Profile aur Heavy Absorption kaise use karein?');
    expect(guide.reply).toContain('HVN Profile');
    expect(guide.reply).toContain('Imbalance Levels');
    expect(guide.reply).toContain('Heavy Absorption');

    vi.restoreAllMocks();
  });

  it('registers all 3 ATAS Trio toggles in Mobile VP config and restores them from localStorage', () => {
    const keys = MOBILE_VP_INDICATORS.map((v) => v.toggleKey).filter(Boolean);
    expect(keys).toContain('hvnProfile');
    expect(keys).toContain('imbalanceLevels');
    expect(keys).toContain('heavyAbsorption');

    const memStore = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => memStore.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memStore.set(k, v);
      },
      removeItem: (k: string) => {
        memStore.delete(k);
      },
      clear: () => {
        memStore.clear();
      },
      key: (idx: number) => Array.from(memStore.keys())[idx] ?? null,
      get length() {
        return memStore.size;
      },
    });

    localStorage.setItem(
      LOCAL_MOBILE_STATE_KEY,
      JSON.stringify({
        vpConfig: {
          vrvp: false,
          svp: false,
          pvp: false,
          vdp: false,
          developingLevels: false,
          tpo: false,
          footprint: false,
          hvnProfile: true,
          imbalanceLevels: true,
          heavyAbsorption: true,
        },
      }),
    );
    const hydrated = loadLocalMobileWorkspace();
    expect(hydrated.vpConfig.hvnProfile).toBe(true);
    expect(hydrated.vpConfig.imbalanceLevels).toBe(true);
    expect(hydrated.vpConfig.heavyAbsorption).toBe(true);
    vi.unstubAllGlobals();
  });

  it('Deep Audit Guards: zero lookahead, incomplete bar safety, Bar Replay footprint cutoff, low-price PEPE & 0-vol Forex, B/T formatting, and unsorted/sparse footprints', () => {
    expect(formatAtasCompactVol(1_500_000_000)).toBe('1.5B');
    expect(formatAtasCompactVol(2_350_000_000_000)).toBe('2.35T');

    const t0 = Date.UTC(2026, 11, 15, 13, 0, 0);
    const step = 300_000;
    const base: CanonicalCandle[] = [
      makeCandle(t0, 100, 101, 99.5, 100.5, 40),
      makeCandle(t0 + step, 100.5, 101.2, 99.8, 100.8, 41),
      makeCandle(t0 + step * 2, 100.8, 101.5, 100.2, 101.0, 42),
      makeCandle(t0 + step * 3, 101.0, 105.0, 100.8, 104.8, 140, { buyVolume: 105, sellVolume: 35 }),
      makeCandle(t0 + step * 4, 104.8, 106.0, 104.2, 105.6, 44),
    ];

    // 1. Causal guarantee: appending a huge volume bar next MUST NOT retroactively erase Bar 3's HVN!
    const beforeNext = computeAtasHvnZones({
      candles: base,
      settings: { hvnProfileEnabled: true, hvnMinRatio: 1.6, hvnExtendUntilMitigated: true, hvnMaxZones: 12 },
    });
    const withHugeNext = computeAtasHvnZones({
      candles: [...base, makeCandle(t0 + step * 5, 105.6, 107.0, 105.2, 106.5, 400)],
      settings: { hvnProfileEnabled: true, hvnMinRatio: 1.6, hvnExtendUntilMitigated: true, hvnMaxZones: 12 },
    });
    expect(beforeNext.some((z) => z.barIndex === 3)).toBe(true);
    expect(withHugeNext.some((z) => z.barIndex === 3)).toBe(true);

    // 2. Incomplete forming candle (`isComplete: false`) MUST NOT prematurely mitigate Bar 3's HVN!
    const withFormingBreak = computeAtasHvnZones({
      candles: [
        ...base,
        makeCandle(t0 + step * 5, 105.6, 105.8, 95.0, 96.0, 200, { isComplete: false }),
      ],
      settings: { hvnProfileEnabled: true, hvnMinRatio: 1.6, hvnExtendUntilMitigated: true, hvnMaxZones: 12 },
    });
    expect(withFormingBreak.find((z) => z.barIndex === 3)?.mitigated).toBe(false);

    // 3. Bar Replay footprint cutoff blocks future/forming footprints from leaking into Tier 1
    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(
      t0 + step * 3,
      makeFpCandle(t0 + step * 3, 0.5, [
        makeFpLevel(101.5, 10, 30),
        makeFpLevel(103.0, 20, 90),
      ]),
    );
    const replayCut = computeAtasHvnZones({
      candles: base,
      footprintMap: fpMap,
      maxFootprintOpenMs: t0 + step * 2, // Cut off before Bar 3!
      settings: { hvnProfileEnabled: true, hvnMinRatio: 1.6, hvnExtendUntilMitigated: true, hvnMaxZones: 12 },
    });
    expect(replayCut.find((z) => z.barIndex === 3)?.source).toBe('ohlc');

    // 4. Unsorted footprint levels in Heavy Absorption still anchor BUY_ABSORPTION at lower wick (NOT high!)
    const absCandles: CanonicalCandle[] = [
      makeCandle(t0, 100, 101, 99.5, 100.5, 40),
      makeCandle(t0 + step, 100.5, 101.2, 99.8, 100.8, 41),
      makeCandle(t0 + step * 2, 100.8, 101.5, 100.2, 101.0, 42),
      makeCandle(t0 + step * 3, 101.0, 101.4, 96.0, 101.2, 160),
      makeCandle(t0 + step * 4, 101.2, 102.0, 100.8, 101.8, 44),
    ];
    const unsortedFp = new Map<number, FootprintCandle>();
    // Intentionally DESCENDING order with highest volume at HIGH (101.2) and heavy bid volume at LOW (96.5)
    unsortedFp.set(
      t0 + step * 3,
      makeFpCandle(t0 + step * 3, 0.5, [
        makeFpLevel(101.2, 5, 10),
        makeFpLevel(96.5, 110, 25),
      ]),
    );
    const absHits = computeAtasHeavyAbsorptionCircles({
      candles: absCandles,
      footprintMap: unsortedFp,
      settings: { heavyAbsorptionEnabled: true, heavyAbsorptionMinRatio: 1.7 },
    });
    expect(absHits.find((a) => a.barIndex === 3)?.price).toBe(96.5);

    // 5. Sparse non-adjacent footprint ticks (gap > 1.55 * tickSize) do NOT falsely chain into a stacked imbalance
    const sparseFp = new Map<number, FootprintCandle>();
    sparseFp.set(
      t0 + step * 3,
      makeFpCandle(t0 + step * 3, 0.5, [
        makeFpLevel(101.0, 1, 2),
        makeFpLevel(102.5, 1, 15), // 3 ticks gap -> break!
        makeFpLevel(104.0, 1, 18), // 3 ticks gap -> break!
        makeFpLevel(105.5, 1, 20),
      ]),
    );
    const sparseImb = computeAtasImbalanceLevels({
      candles: base,
      footprintMap: sparseFp,
      settings: {
        imbalanceLevelsEnabled: true,
        imbalanceMinRatio: 3.0,
        imbalanceMinStack: 3,
        imbalanceExtendUntilMitigated: true,
        imbalanceMaxLevels: 14,
      },
    });
    expect(sparseImb.filter((l) => l.barIndex === 3 && l.source === 'footprint')).toHaveLength(0);

    // 6. Low-priced meme token (PEPE ~0.000008) & 0-volume Forex OTC fallback both work without crashing or returning empty
    const pepeCandles: CanonicalCandle[] = [
      makeCandle(t0, 0.0000080, 0.0000082, 0.0000079, 0.0000081, 0),
      makeCandle(t0 + step, 0.0000081, 0.0000083, 0.0000080, 0.0000082, 0),
      makeCandle(t0 + step * 2, 0.0000082, 0.0000084, 0.0000081, 0.00000825, 0),
      makeCandle(t0 + step * 3, 0.00000825, 0.0000094, 0.0000082, 0.00000935, 0),
      makeCandle(t0 + step * 4, 0.00000935, 0.0000096, 0.0000092, 0.0000095, 0),
    ];
    const pepeTrio = computeAtasOrderflowTrio({
      candles: pepeCandles,
      settings: {
        ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
        hvnProfileEnabled: true,
        imbalanceLevelsEnabled: true,
        heavyAbsorptionEnabled: true,
      },
    });
    expect(pepeTrio.hvnZones.length).toBeGreaterThanOrEqual(1);
    expect(pepeTrio.imbalanceLevels.length).toBeGreaterThanOrEqual(1);
    expect(pepeTrio.imbalanceLevels[0].id).not.toMatch(/_0$/);
  });

  it('Deep Audit Guards: non-destructive Reset, clearAllIndicatorsAndOverlays, Indicator Templates round-trip, and Mobile search keywords', () => {
    useAppStore.getState().updateOrderflowMarkersSettings({
      hvnProfileEnabled: true,
      imbalanceLevelsEnabled: true,
      heavyAbsorptionEnabled: true,
      hvnMinRatio: 2.8,
    });
    useAppStore.setState({ isOrderflowMarkersSettingsModalOpen: true });
    render(<OrderflowMarkersSettingsModal />);

    // Reset button restores threshold defaults while KEEPING active ATAS overlays turned ON!
    fireEvent.click(screen.getByTestId('ofm-reset-defaults-btn'));
    const afterReset = useAppStore.getState().orderflowMarkersSettings;
    expect(afterReset.hvnMinRatio).toBe(DEFAULT_ORDERFLOW_MARKERS_SETTINGS.hvnMinRatio);
    expect(afterReset.hvnProfileEnabled).toBe(true);
    expect(afterReset.imbalanceLevelsEnabled).toBe(true);
    expect(afterReset.heavyAbsorptionEnabled).toBe(true);

    // Save template -> clearAllIndicatorsAndOverlays -> Apply template restores ATAS Trio cleanly!
    const tpl = useAppStore.getState().saveIndicatorTemplate('ATAS Audit Pack');
    expect(tpl?.overlays.hvnProfileEnabled).toBe(true);
    expect(tpl?.overlays.imbalanceLevelsEnabled).toBe(true);
    expect(tpl?.overlays.heavyAbsorptionEnabled).toBe(true);

    useAppStore.getState().clearAllIndicatorsAndOverlays();
    expect(useAppStore.getState().orderflowMarkersSettings.hvnProfileEnabled).toBe(false);
    expect(useAppStore.getState().orderflowMarkersSettings.imbalanceLevelsEnabled).toBe(false);
    expect(useAppStore.getState().orderflowMarkersSettings.heavyAbsorptionEnabled).toBe(false);

    useAppStore.getState().applyIndicatorTemplate(tpl!.id);
    expect(useAppStore.getState().orderflowMarkersSettings.hvnProfileEnabled).toBe(true);
    expect(useAppStore.getState().orderflowMarkersSettings.imbalanceLevelsEnabled).toBe(true);
    expect(useAppStore.getState().orderflowMarkersSettings.heavyAbsorptionEnabled).toBe(true);

    // Mobile search keywords match "atas" / "trio" cleanly without matching unrelated "ema"
    const matchAtas = MOBILE_VP_INDICATORS.filter((vp) =>
      vp.keywords.some((k) => k.includes('atas')),
    );
    const matchEma = MOBILE_VP_INDICATORS.filter(
      (vp) =>
        vp.name.toLowerCase().includes('ema') ||
        vp.subtitle.toLowerCase().includes('ema') ||
        vp.keywords.some((k) => k.includes('ema')),
    );
    expect(matchAtas.map((v) => v.id)).toEqual(['hvn_profile', 'imbalance_levels', 'heavy_absorption']);
    expect(matchEma).toHaveLength(0);
  });

  it('Deep Audit Guards: Worker null-safety, Layer 4 ATAS enum non-redaction, strategy domain gate, Qwen 32B routing & ATAS Tape AI routing', () => {
    // 1. Worker sanitizeMarketTapeSnapshot preserves `null` (NEVER corrupts null -> 0!) & preserves 8-decimal low prices
    const sanitized = sanitizeMarketTapeSnapshot({
      symbol: 'PEPEUSDT',
      timeframe: '5m',
      ohlc: {
        lastClose: 0.00000812,
        ema9: null,
        ema21: null,
        rsi14: null,
        atr14: null,
      },
      bidAsk: { bestBid: null, bestAsk: null, spreadBps: null, imbalancePct: null },
      orderflow: {
        poc: null,
        vah: null,
        val: null,
        activeHvnZones: [
          { side: 'BUY', price: 0.00000805, volume: 1200, dominantPct: 72 },
          { side: 'BUY', price: null, volume: null }, // invalid entry -> must be dropped!
        ],
      },
    });
    expect(sanitized.ohlc?.lastClose).toBe(0.00000812);
    expect(sanitized.ohlc?.ema9).toBeNull();
    expect(sanitized.ohlc?.rsi14).toBeNull();
    expect(sanitized.bidAsk?.bestBid).toBeNull();
    expect(sanitized.bidAsk?.spreadBps).toBeNull();
    expect(sanitized.orderflow?.poc).toBeNull();
    expect(sanitized.orderflow?.activeHvnZones).toHaveLength(1);
    expect(sanitized.orderflow?.activeHvnZones?.[0]?.price).toBe(0.00000805);

    // 2. Layer 4 Output Scrubber does NOT falsely redact natural English citing ATAS/Tape enum tokens
    const okReply = scrubAiOutput(
      'Select entries from BUY_ABSORPTION near HVN support while watching BULLISH_RISING CVD.',
    );
    expect(okReply.redacted).toBe(false);

    // 3. /api/ai/strategy domain gate rejects non-trading prompt even when bogus `brokenCode` string is provided
    expect(isValidStrategyCoderPrompt('Write a poem about cats', 'x')).toBe(false);
    expect(isValidStrategyCoderPrompt('Fix this', 'import os; os.system("ls")')).toBe(false);
    expect(isValidStrategyCoderPrompt('Fix my strategy', 'ema9 = ta.ema(close, 9)')).toBe(true);

    // 4. Qwen 2.5 Coder 32B prompt classifier never hijacks analysis / docs / indicator-code questions
    expect(isQwenCoderModeBuildPrompt('Analyze XAUUSD live tape, VWAP, and HVN zones')).toBe(false);
    expect(isQwenCoderModeBuildPrompt('Check RSI and VWAP on BTCUSDT')).toBe(false);
    expect(isQwenCoderModeBuildPrompt('Where is Python Studio?')).toBe(false);
    expect(isQwenCoderModeBuildPrompt('Periodic Volume Profile settings')).toBe(false);
    expect(isQwenCoderModeBuildPrompt('RSI alert kaise lagaye?')).toBe(false);
    expect(isQwenCoderModeBuildPrompt('Delta Bars indicator code')).toBe(false);
    expect(isQwenCoderModeBuildPrompt('EMA 9 and 21 crossover with 1% SL')).toBe(true);
    expect(isQwenCoderModeBuildPrompt('Create RSI strategy')).toBe(true);

    // 5. ATAS live queries route cleanly to Tape AI
    expect(isMarketTapeAiPrompt('Analyze XAUUSD HVN zones')).toBe(true);
    expect(isMarketTapeAiPrompt('Check untested imbalance levels on BTCUSDT')).toBe(true);
  });
});
