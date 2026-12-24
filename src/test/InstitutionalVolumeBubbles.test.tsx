import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import {
  buildViewportScreenBubbles,
  computeInstitutionalVolumeBubbles,
  resolveBubbleDataTier,
  resolveEffectiveBubbleMode,
  type BubbleViewportStabilityState,
} from '../chart-engine/institutional-volume-bubbles';
import { InstitutionalVolumeBubbleOverlay } from '../components/chart/InstitutionalVolumeBubbleOverlay';
import { VolumeBubbleSettingsModal } from '../components/chart/VolumeBubbleSettingsModal';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_VOLUME_BUBBLE_SETTINGS,
  type CanonicalCandle,
  type Instrument,
} from '../types/market';

const CRYPTO_INST: Instrument = {
  id: 'BINANCE:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'Bitcoin / Tether US',
  assetCategory: 'CRYPTO',
  baseCurrency: 'BTC',
  quoteCurrency: 'USDT',
  dataProvider: 'BINANCE',
  pipSize: 0.01,
  pricePrecision: 2,
  isActive: true,
  feedStatus: 'ONLINE_ACTIVE',
};

const FOREX_INST: Instrument = {
  id: 'EXNESS:XAUUSD',
  symbol: 'XAUUSD',
  displayName: 'Gold Spot / US Dollar',
  assetCategory: 'FOREX',
  baseCurrency: 'XAU',
  quoteCurrency: 'USD',
  dataProvider: 'EXNESS',
  pipSize: 0.01,
  pricePrecision: 2,
  isActive: true,
  feedStatus: 'ONLINE_ACTIVE',
};

function buildSyntheticCandles(count = 140, stepMs = 3_600_000): CanonicalCandle[] {
  const startMs = Date.UTC(2026, 10, 1, 0, 0, 0);
  const out: CanonicalCandle[] = [];
  let price = 60000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + (i % 2 === 0 ? 45 : -35);
    const high = Math.max(open, close) + 30;
    const low = Math.min(open, close) - 30;
    const vol = 100 + (i % 7) * 8;
    out.push({
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: startMs + i * stepMs,
      open,
      high,
      low,
      close,
      volume: vol,
      buyVolume: vol * 0.52,
      sellVolume: vol * 0.48,
      isComplete: true,
      source: 'TEST',
      ingestedAt: new Date(startMs + i * stepMs).toISOString(),
    });
    price = close;
  }
  return out;
}

describe('Institutional Volume Bubbles Engine (10/10 Day & Swing)', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        instruments: [CRYPTO_INST, FOREX_INST],
        selectedInstrumentId: CRYPTO_INST.id,
        selectedSymbol: CRYPTO_INST.symbol,
        activeTimeframe: '1h',
        candles: buildSyntheticCandles(140),
        volumeBubbleSettings: { ...DEFAULT_VOLUME_BUBBLE_SETTINGS, enabled: false },
        isVolumeBubbleSettingsModalOpen: false,
        isIndicatorsModalOpen: false,
      });
    });
  });

  it('resolves Auto mode by timeframe and enforces 2-tier Data-Truth (Crypto vs Forex OTC)', () => {
    expect(resolveEffectiveBubbleMode('auto', '15s')).toBe('scalp');
    expect(resolveEffectiveBubbleMode('auto', '3m')).toBe('day');
    expect(resolveEffectiveBubbleMode('auto', '5m')).toBe('day');
    expect(resolveEffectiveBubbleMode('auto', '15m')).toBe('swing');
    expect(resolveEffectiveBubbleMode('auto', '4h')).toBe('swing');
    expect(resolveEffectiveBubbleMode('day', '4h')).toBe('day');

    const candles = buildSyntheticCandles(60);
    expect(resolveBubbleDataTier(CRYPTO_INST, candles, false)).toBe('REAL_ORDERFLOW');
    expect(resolveBubbleDataTier(FOREX_INST, candles, false)).toBe('OHLC_EFFORT');

    // Forex OTC must never fabricate aggressor buy/sell delta ratios
    candles[45].volume = 950;
    candles[45].high = candles[45].open + 120;
    candles[45].close = candles[45].open + 10;
    const fxRes = computeInstitutionalVolumeBubbles({
      candles,
      timeframe: '1h',
      settings: { ...DEFAULT_VOLUME_BUBBLE_SETTINGS, enabled: true, mode: 'swing', percentileCutoff: 95 },
      instrument: FOREX_INST,
    });
    expect(fxRes.dataTier).toBe('OHLC_EFFORT');
    expect(fxRes.bubbles.length).toBeGreaterThanOrEqual(1);
    expect(fxRes.bubbles.every((b) => b.deltaRatio === 0 && b.conviction === 'effort')).toBe(true);
  });

  it('detects Live Absorption, Confirmed Trapped Buyers, Footprint ATR Bin Cluster, and Smart ATR Ray Invalidation', () => {
    const candles = buildSyntheticCandles(150);

    // Bar 90: Mega aggressive buy climax, BUT next 2 bars close sharply below -> Confirmed Trapped Buyers + Ray Broken
    const b90 = candles[90];
    b90.volume = 2200;
    b90.buyVolume = 1950;
    b90.sellVolume = 250;
    b90.high = b90.open + 90;
    b90.close = b90.open + 10; // weak close -> absorption
    candles[91].close = b90.open - 120;
    candles[91].low = b90.open - 150;
    candles[92].close = b90.open - 220;
    candles[92].low = b90.open - 240;

    // Bar 135: Mega aggressive buy support that holds on a wick touch at bar 139 and remains UNTESTED/ACTIVE!
    const b135 = candles[135];
    b135.volume = 2600;
    b135.buyVolume = 2350;
    b135.sellVolume = 250;
    b135.open = 61000;
    b135.low = 60980;
    b135.high = 61220;
    b135.close = 61200;
    for (let k = 136; k < 150; k++) {
      candles[k].open = 61350;
      candles[k].high = 61480;
      candles[k].low = k === 139 ? 61130 : 61280; // bar 139 wick-tests anchor and holds!
      candles[k].close = 61420;
    }

    const fpLevels = [
      {
        openTimeMs: b135.openTimeMs,
        levels: [
          { priceLevel: 61020, bidVolume: 30, askVolume: 40 },
          { priceLevel: 61140, bidVolume: 120, askVolume: 1850 },
          { priceLevel: 61145, bidVolume: 80, askVolume: 480 },
        ],
      },
    ];

    const res = computeInstitutionalVolumeBubbles({
      candles,
      timeframe: '1h',
      settings: {
        ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
        enabled: true,
        mode: 'swing',
        percentileCutoff: 97,
        minRelativeVolume: 2.0,
        showInstitutionalRays: true,
        contextKeyLevelDimming: true,
      },
      instrument: CRYPTO_INST,
      footprintLevelsByOpenMs: fpLevels,
      keyLevels: [{ price: 61142, label: 'POC' }],
    });

    const trapped = res.bubbles.find((b) => b.barIndex === 90);
    expect(trapped).toBeDefined();
    expect(trapped?.outcome).toBe('trapped_buyers');
    expect(trapped?.rayBroken).toBe(true);

    const activeRayBubble = res.bubbles.find((b) => b.barIndex === 135);
    expect(activeRayBubble).toBeDefined();
    expect(activeRayBubble?.anchorPrice).toBeGreaterThan(61135);
    expect(activeRayBubble?.anchorPrice).toBeLessThan(61150);
    expect(activeRayBubble?.nearKeyLevel).toBe('POC');
    expect(activeRayBubble?.hasRay).toBe(true);
    expect(activeRayBubble?.rayBroken).toBe(false);
    expect(activeRayBubble?.defenseTouchTimeSecs.length).toBeGreaterThanOrEqual(1);
  });

  it('enforces Strict Top-N viewport cap and Dominant-Anchor collision lock (zero floating)', () => {
    const candles = buildSyntheticCandles(120);
    // Inject two huge neighboring bubbles right next to each other
    candles[80].volume = 3000;
    candles[80].buyVolume = 2700;
    candles[80].sellVolume = 300;
    candles[81].volume = 1800;
    candles[81].buyVolume = 1500;
    candles[81].sellVolume = 300;
    candles[81].open = candles[80].open;
    candles[81].close = candles[80].close;
    candles[81].high = candles[80].high;
    candles[81].low = candles[80].low;

    const settings = {
      ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
      enabled: true,
      mode: 'day' as const,
      percentileCutoff: 95,
      minRelativeVolume: 1.5,
      maxVisibleBubbles: 10,
      collisionMergeRatio: 0.5,
    };

    const engineRes = computeInstitutionalVolumeBubbles({
      candles,
      timeframe: '5m',
      settings,
      instrument: CRYPTO_INST,
    });

    const b80 = engineRes.bubbles.find((b) => b.barIndex === 80)!;
    const b81 = engineRes.bubbles.find((b) => b.barIndex === 81)!;
    expect(b80).toBeDefined();
    expect(b81).toBeDefined();

    // Map bar 80 -> x=400 and bar 81 -> x=403 (heavy overlap on zoom-out)
    const screen = buildViewportScreenBubbles(
      engineRes.bubbles,
      engineRes.resolvedMode,
      engineRes.dataTier,
      settings,
      800,
      500,
      (tSec) => (tSec === b80.timeSec ? 400 : tSec === b81.timeSec ? 403 : 100 + (tSec % 500)),
      () => 250,
    );

    expect(screen.length).toBeLessThanOrEqual(10);
    const mergedDom = screen.find((s) => s.record.barIndex === 80);
    expect(mergedDom).toBeDefined();
    // Dominant-Anchor Lock: X and Y MUST remain 100% locked to dominant bar 80 (400, 250), NOT averaged!
    expect(mergedDom?.x).toBe(400);
    expect(mergedDom?.y).toBe(250);
    expect(mergedDom?.clusterCount).toBeGreaterThanOrEqual(2);
    expect(mergedDom?.totalVolume).toBeGreaterThanOrEqual(4800);
  });

  it('wires IndicatorsModal, RightMarketDock Layers, VolumeBubbleSettingsModal, and Canvas Overlay end-to-end', () => {
    act(() => {
      useAppStore.setState({ isIndicatorsModalOpen: true });
    });

    render(
      <>
        <IndicatorsModal />
        <RightMarketDock />
        <VolumeBubbleSettingsModal />
      </>,
    );

    // Toggle ON via IndicatorsModal -> Indicators tab
    fireEvent.click(screen.getByTestId('indicators-pill-indicators'));
    const row = screen.getByTestId('script-row-institutional_volume_bubbles');
    expect(row).toHaveTextContent('Big Trade Bubbles');
    fireEvent.click(row);
    expect(useAppStore.getState().volumeBubbleSettings.enabled).toBe(true);

    // Open Settings Modal directly from RightMarketDock Chart Overlays section
    fireEvent.click(screen.getByTestId('chart-layers-dropdown-btn'));
    expect(screen.getByTestId('layer-toggle-volume-bubbles')).toHaveTextContent('Big Trade Bubbles');
    fireEvent.click(screen.getByTestId('layer-volume-bubbles-settings-btn'));

    expect(screen.getByTestId('volume-bubble-settings-modal')).toBeInTheDocument();

    // Switch preset to Swing and apply
    fireEvent.click(screen.getByTestId('vb-mode-swing'));
    fireEvent.click(screen.getByTestId('vb-ok-btn'));
    expect(useAppStore.getState().volumeBubbleSettings.mode).toBe('swing');
    expect(useAppStore.getState().volumeBubbleSettings.maxVisibleBubbles).toBe(22);

    // Reset defaults must keep enabled: true
    act(() => {
      useAppStore.getState().setVolumeBubbleSettingsModalOpen(true);
    });
    fireEvent.click(screen.getByTestId('vb-reset-defaults-btn'));
    fireEvent.click(screen.getByTestId('vb-ok-btn'));
    expect(useAppStore.getState().volumeBubbleSettings.enabled).toBe(true);
    expect(useAppStore.getState().volumeBubbleSettings.mode).toBe('auto');

    // Render Canvas Overlay directly & verify hover Buyer vs Seller breakdown
    const testCandles = buildSyntheticCandles(120);
    testCandles[95].volume = 3500;
    testCandles[95].buyVolume = 2450; // 70% Buyers
    testCandles[95].sellVolume = 1050; // 30% Sellers
    const b95Sec = Math.floor(testCandles[95].openTimeMs / 1000);
    const mockCtrl = {
      priceToCoordinate: () => 220,
      timeToCoordinate: (t: number) => (t === b95Sec ? 300 : 120),
      getBarSpacing: () => 8,
      subscribeVisibleRangeChange: () => () => {},
    } as any;
    const { container } = render(
      <div style={{ position: 'relative', width: 800, height: 500 }}>
        <InstitutionalVolumeBubbleOverlay
          controllerRef={{ current: mockCtrl }}
          plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
          candles={testCandles}
          instrument={CRYPTO_INST}
          settings={{ ...useAppStore.getState().volumeBubbleSettings, enabled: true }}
          appTheme="dark"
          timeframe="1h"
        />
      </div>,
    );
    const overlay = screen.getByTestId('institutional-volume-bubble-overlay');
    expect(overlay).toHaveAttribute('data-bubble-mode', 'swing');
    expect(overlay).toHaveAttribute('data-bubble-tier', 'REAL_ORDERFLOW');

    // Hover over bar 95 bubble at (300, 220) -> Buyers 70% / 30% Sellers breakdown appears
    const parentWrapper = container.firstElementChild as HTMLElement;
    fireEvent.mouseMove(parentWrapper, { clientX: 300, clientY: 220 });
    expect(screen.getByTestId('vb-tooltip-buyer-seller-bar')).toHaveTextContent('Buyers 70%');
    expect(screen.getByTestId('vb-tooltip-buyer-seller-bar')).toHaveTextContent('30% Sellers');
    expect(screen.getByTestId('vb-tooltip-buy-vol')).toBeInTheDocument();
    expect(screen.getByTestId('vb-tooltip-sell-vol')).toBeInTheDocument();
    expect(screen.getByTestId('vb-tooltip-net-delta')).toHaveTextContent('+40%');

    // Clear all indicators cleanly disables Volume Bubbles
    act(() => {
      useAppStore.getState().clearAllIndicators();
    });
    expect(useAppStore.getState().volumeBubbleSettings.enabled).toBe(false);
  });

  it('immediately reflects Percentile Cutoff slider changes even when Engine Mode is Auto', () => {
    const candles = buildSyntheticCandles(200);
    // Give varied volume distribution across 200 bars
    for (let i = 0; i < candles.length; i++) {
      const vol = 100 + ((i * 37) % 100) * 15;
      candles[i].volume = vol;
      candles[i].buyVolume = vol * 0.65;
      candles[i].sellVolume = vol * 0.35;
    }

    const lowPctRes = computeInstitutionalVolumeBubbles({
      candles,
      timeframe: '1h',
      settings: {
        ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
        enabled: true,
        mode: 'auto',
        percentileCutoff: 85,
        minRelativeVolume: 1.0,
      },
      instrument: CRYPTO_INST,
    });
    const highPctRes = computeInstitutionalVolumeBubbles({
      candles,
      timeframe: '1h',
      settings: {
        ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
        enabled: true,
        mode: 'auto',
        percentileCutoff: 99,
        minRelativeVolume: 1.0,
      },
      instrument: CRYPTO_INST,
    });

    expect(lowPctRes.bubbles.length).toBeGreaterThan(highPctRes.bubbles.length);
    expect(highPctRes.bubbles.length).toBeGreaterThan(0);
  });

  it('keeps Forex OTC strictly in OHLC_EFFORT even with synthetic footprint data and prevents broken rays from starving active rays', () => {
    const candles = buildSyntheticCandles(400);
    expect(resolveBubbleDataTier(FOREX_INST, candles, true)).toBe('OHLC_EFFORT');

    // Create 15 huge historical bars (rank 1..15 out of 400 = top 3.75%) that all break immediately
    for (let k = 0; k < 15; k++) {
      const idx = 40 + k * 14;
      candles[idx].volume = 5000 + k * 200;
      candles[idx].buyVolume = candles[idx].volume * 0.9;
      candles[idx].sellVolume = candles[idx].volume * 0.1;
      candles[idx + 1].close = candles[idx].low - 400;
      candles[idx + 1].low = candles[idx].low - 450;
    }

    // Create 1 recent huge support bar at index 390 (rank 16 out of 400 = 96th pct > P95) that stays untouched
    candles[390].open = 62000;
    candles[390].low = 61980;
    candles[390].high = 62150;
    candles[390].close = 62120;
    candles[390].volume = 4200;
    candles[390].buyVolume = 3800;
    candles[390].sellVolume = 400;
    for (let j = 391; j < 400; j++) {
      candles[j].open = 62300;
      candles[j].low = 62250;
      candles[j].high = 62400;
      candles[j].close = 62350;
    }

    const res = computeInstitutionalVolumeBubbles({
      candles,
      timeframe: '1h',
      settings: {
        ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
        enabled: true,
        mode: 'swing',
        percentileCutoff: 95,
        minRelativeVolume: 2.0,
        showInstitutionalRays: true,
      },
      instrument: CRYPTO_INST,
    });

    const recentActive = res.bubbles.find((b) => b.barIndex === 390);
    expect(recentActive).toBeDefined();
    expect(recentActive?.hasRay).toBe(true);
    expect(recentActive?.rayBroken).toBe(false);
  });

  it('supports live preview with Cancel rollback, right-edge tooltip flip, and fast 5,000-bar throughput', () => {
    // 1. Live preview + Cancel rollback
    act(() => {
      useAppStore.setState({
        volumeBubbleSettings: {
          ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
          enabled: true,
          percentileCutoff: 95,
        },
        isVolumeBubbleSettingsModalOpen: true,
      });
    });

    render(<VolumeBubbleSettingsModal />);
    fireEvent.change(screen.getByTestId('vb-input-percentile'), { target: { value: '99' } });
    // Live preview updates store immediately before Ok
    expect(useAppStore.getState().volumeBubbleSettings.percentileCutoff).toBe(99);
    // Cancel rolls back cleanly to 95
    fireEvent.click(screen.getByTestId('vb-cancel-btn'));
    expect(useAppStore.getState().volumeBubbleSettings.percentileCutoff).toBe(95);

    // 2. Right-edge tooltip smart left-flip
    const edgeCandles = buildSyntheticCandles(120);
    edgeCandles[100].volume = 4000;
    edgeCandles[100].buyVolume = 3200;
    edgeCandles[100].sellVolume = 800;
    const b100Sec = Math.floor(edgeCandles[100].openTimeMs / 1000);
    const mockCtrl = {
      priceToCoordinate: () => 220,
      timeToCoordinate: (t: number) => (t === b100Sec ? 760 : 120),
      getBarSpacing: () => 8,
      subscribeVisibleRangeChange: () => () => {},
    } as any;
    const { container } = render(
      <div style={{ position: 'relative', width: 800, height: 500 }}>
        <InstitutionalVolumeBubbleOverlay
          controllerRef={{ current: mockCtrl }}
          plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
          candles={edgeCandles}
          instrument={CRYPTO_INST}
          settings={{ ...DEFAULT_VOLUME_BUBBLE_SETTINGS, enabled: true }}
          appTheme="dark"
          timeframe="1h"
        />
      </div>,
    );
    const parentWrapper = container.firstElementChild as HTMLElement;
    fireEvent.mouseMove(parentWrapper, { clientX: 760, clientY: 220 });
    const tooltip = screen.getByTestId('volume-bubble-hover-tooltip');
    // Flipped to the left of x=760 (left < 540 instead of sitting on top of x=760)
    expect(parseFloat(tooltip.style.left)).toBeLessThan(540);

    // 3. Performance benchmark: 5,000 bars with incremental O(N) sliding window
    const largeCandles = buildSyntheticCandles(5000, 300_000);
    const t0 = performance.now();
    const perfRes = computeInstitutionalVolumeBubbles({
      candles: largeCandles,
      timeframe: '5m',
      settings: { ...DEFAULT_VOLUME_BUBBLE_SETTINGS, enabled: true, mode: 'day' },
      instrument: CRYPTO_INST,
    });
    const elapsedMs = performance.now() - t0;
    expect(perfRes.totalBarsScanned).toBe(5000);
    expect(elapsedMs).toBeLessThan(250);
  });

  it('prevents bubble flicker: ignores 0-volume forming Forex ticks, keeps closed historical bubbles 100% causal across live ticks, requires closed-bar ray breaks, and stabilizes 1px collision merge jitter', () => {
    // 1. Live Forex 0-volume forming bar (Swissquote tick before Dukascopy sync) MUST NOT spawn a phantom 2.9K bubble!
    const fxCandles = buildSyntheticCandles(160, 900_000);
    for (let i = 0; i < fxCandles.length; i++) {
      fxCandles[i].symbol = 'XAUUSD';
      fxCandles[i].timeframe = '15m';
      fxCandles[i].open = 3580 + (i % 5);
      fxCandles[i].close = fxCandles[i].open + (i % 2 === 0 ? 1.5 : -1.2);
      fxCandles[i].high = Math.max(fxCandles[i].open, fxCandles[i].close) + 1.0;
      fxCandles[i].low = Math.min(fxCandles[i].open, fxCandles[i].close) - 1.0;
      fxCandles[i].volume = 80 + (i % 9) * 12; // Real Dukascopy scale ~80..180
      fxCandles[i].isComplete = true;
    }
    // Add a genuine historical institutional support bubble at bar 120
    fxCandles[120].open = 3575;
    fxCandles[120].low = 3574;
    fxCandles[120].high = 3581;
    fxCandles[120].close = 3580;
    fxCandles[120].volume = 620;
    for (let k = 121; k < fxCandles.length; k++) {
      fxCandles[k].open = 3592;
      fxCandles[k].high = 3596;
      fxCandles[k].low = 3588;
      fxCandles[k].close = 3594;
    }
    // Append an unclosed live Swissquote tick candle with volume=0 and $29 range (= 2900 pips!)
    const lastClosed = fxCandles[fxCandles.length - 1];
    const formingLiveZeroVol: CanonicalCandle = {
      ...lastClosed,
      openTimeMs: lastClosed.openTimeMs + 900_000,
      open: 3595,
      high: 3624,
      low: 3595,
      close: 3622,
      volume: 0,
      isComplete: false,
    };
    const settings = {
      ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
      enabled: true,
      mode: 'swing' as const,
      percentileCutoff: 95,
      minRelativeVolume: 2.0,
      showInstitutionalRays: true,
    };

    const resWithZeroVolLive = computeInstitutionalVolumeBubbles({
      candles: [...fxCandles, formingLiveZeroVol],
      timeframe: '15m',
      settings,
      instrument: FOREX_INST,
    });
    expect(resWithZeroVolLive.bubbles.some((b) => b.openTimeMs === formingLiveZeroVol.openTimeMs)).toBe(false);

    // 2. Causal stability: historical bubbles [0..159] MUST stay 100% identical when live forming candle ticks wildly
    //    AND mid-candle dip below ray break buffer MUST NOT break/hide the INST ray until candle closes!
    const formingDippingLive: CanonicalCandle = {
      ...formingLiveZeroVol,
      open: 3595,
      high: 3596,
      low: 3540,
      close: 3545, // temporarily below bar 120 anchor (3578) while unclosed!
      volume: 5500, // huge tick spike on unclosed bar
      isComplete: false,
    };
    const resBaseline = computeInstitutionalVolumeBubbles({
      candles: fxCandles,
      timeframe: '15m',
      settings,
      instrument: FOREX_INST,
    });
    const resDuringWildLiveTick = computeInstitutionalVolumeBubbles({
      candles: [...fxCandles, formingDippingLive],
      timeframe: '15m',
      settings,
      instrument: FOREX_INST,
    });

    const histIdsBefore = resBaseline.bubbles.map((b) => b.id);
    const histIdsDuring = resDuringWildLiveTick.bubbles
      .filter((b) => b.openTimeMs !== formingDippingLive.openTimeMs)
      .map((b) => b.id);
    expect(histIdsDuring).toEqual(histIdsBefore);

    // Bar 120's INST ray MUST still be unbroken while live bar is unclosed!
    const rayBefore = resBaseline.bubbles.find((b) => b.barIndex === 120);
    const rayDuring = resDuringWildLiveTick.bubbles.find((b) => b.barIndex === 120);
    expect(rayBefore?.hasRay).toBe(true);
    expect(rayBefore?.rayBroken).toBe(false);
    expect(rayDuring?.hasRay).toBe(true);
    expect(rayDuring?.rayBroken).toBe(false);

    // Once that dipping candle CLOSES (isComplete: true), the ray cleanly invalidates!
    const resAfterClose = computeInstitutionalVolumeBubbles({
      candles: [...fxCandles, { ...formingDippingLive, isComplete: true }],
      timeframe: '15m',
      settings,
      instrument: FOREX_INST,
    });
    expect(resAfterClose.bubbles.find((b) => b.barIndex === 120)?.rayBroken).toBe(true);

    // 3. Collision-Merge Hysteresis: ±1px auto-scale Y jitter near merge threshold MUST NOT flip-flop bubble count!
    const pairCandles = buildSyntheticCandles(120);
    pairCandles[80].volume = 3000;
    pairCandles[80].buyVolume = 2600;
    pairCandles[80].sellVolume = 400;
    pairCandles[81].volume = 1800;
    pairCandles[81].buyVolume = 1500;
    pairCandles[81].sellVolume = 300;
    const pairSettings = {
      ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
      enabled: true,
      mode: 'day' as const,
      percentileCutoff: 95,
      minRelativeVolume: 1.5,
      maxVisibleBubbles: 10,
      collisionMergeRatio: 0.65,
    };
    const pairRes = computeInstitutionalVolumeBubbles({
      candles: pairCandles,
      timeframe: '5m',
      settings: pairSettings,
      instrument: CRYPTO_INST,
    });
    const b80 = pairRes.bubbles.find((b) => b.barIndex === 80)!;
    const b81 = pairRes.bubbles.find((b) => b.barIndex === 81)!;
    const stability: BubbleViewportStabilityState = {
      visibleIds: new Set<string>(),
      mergedChildToDom: new Map<string, string>(),
    };
    // Frame 1: clearly overlapping (distance 6px -> merged into 1 bubble)
    const f1 = buildViewportScreenBubbles(
      [b80, b81],
      pairRes.resolvedMode,
      pairRes.dataTier,
      pairSettings,
      800,
      500,
      (t) => (t === b80.timeSec ? 400 : 406),
      () => 250,
      stability,
    );
    expect(f1.length).toBe(1);
    expect(f1[0].clusterCount).toBe(2);

    // Frame 2: auto-scale shifts Y by 2px right around the 0.65 boundary -> hysteresis MUST keep it merged (zero flicker!)
    const f2 = buildViewportScreenBubbles(
      [b80, b81],
      pairRes.resolvedMode,
      pairRes.dataTier,
      pairSettings,
      800,
      500,
      (t) => (t === b80.timeSec ? 400 : 406),
      (p) => (p === b80.anchorPrice ? 250 : 252),
      stability,
    );
    expect(f2.length).toBe(1);
    expect(f2[0].clusterCount).toBe(2);

    // 4. Exact XAUUSD 15m Dukascopy/Swissquote screenshot regression:
    //    Historical Dukascopy decimal volumes (0.08..1.85) + 5 gap bars with volume=0 ($5 range = 500 pips)
    //    + synthetic Swissquote footprint (210 ticks) MUST NOT poison P99 or emit a phantom 210 bubble!
    const dukaCandles = buildSyntheticCandles(240, 900_000);
    for (let i = 0; i < dukaCandles.length; i++) {
      dukaCandles[i].symbol = 'XAUUSD';
      dukaCandles[i].timeframe = '15m';
      dukaCandles[i].open = 3590 + (i % 6);
      dukaCandles[i].close = dukaCandles[i].open + (i % 2 === 0 ? 1.2 : -1.0);
      dukaCandles[i].high = Math.max(dukaCandles[i].open, dukaCandles[i].close) + 1.5;
      dukaCandles[i].low = Math.min(dukaCandles[i].open, dukaCandles[i].close) - 1.5;
      dukaCandles[i].volume = 0.08 + (i % 7) * 0.04; // Real Dukascopy XAUUSD 15m lot-millions: 0.08..0.32
      dukaCandles[i].isComplete = true;
    }
    // 5 zero-volume gap bars with $5 range (old code turned these into 500 -> poisoned P99 for 220 bars!)
    for (const gapIdx of [90, 91, 92, 93, 94]) {
      dukaCandles[gapIdx].volume = 0;
      dukaCandles[gapIdx].high = dukaCandles[gapIdx].open + 5.0;
    }
    // Genuine institutional Dukascopy volume surges AFTER the gap bars
    dukaCandles[150].volume = 1.5;
    dukaCandles[210].volume = 1.85;
    // Latest forming candle with Vol 0.10 + synthetic Swissquote footprint summing to 210
    dukaCandles[239].volume = 0.1;
    dukaCandles[239].isComplete = false;
    const swissquoteFp = [
      {
        openTimeMs: dukaCandles[239].openTimeMs,
        levels: [
          { priceLevel: 3603.5, bidVolume: 90, askVolume: 120 }, // 210 synthetic ticks!
        ],
      },
    ];
    const dukaRes = computeInstitutionalVolumeBubbles({
      candles: dukaCandles,
      timeframe: '15m',
      settings,
      instrument: FOREX_INST,
      footprintLevelsByOpenMs: swissquoteFp,
    });
    // Live bar with Vol 0.10 + 210 synthetic Swissquote ticks MUST NOT produce a phantom 210 bubble!
    expect(dukaRes.bubbles.some((b) => b.barIndex === 239)).toBe(false);
    // Genuine Dukascopy surges (1.5 & 1.85) AFTER the 0-volume gaps MUST both remain visible!
    expect(dukaRes.bubbles.some((b) => b.barIndex === 150)).toBe(true);
    expect(dukaRes.bubbles.some((b) => b.barIndex === 210)).toBe(true);
  });

  it('prevents CADJPY 5m zoom/pan disappearing bubbles: cluster-first merging, holiday-depression floor, zoom-in monotonicity, and path-independent determinism', () => {
    const cadjpyInst: Instrument = {
      id: 'EXNESS:CADJPY',
      symbol: 'CADJPY',
      displayName: 'Canadian Dollar / Japanese Yen',
      assetCategory: 'FOREX',
      baseCurrency: 'CAD',
      quoteCurrency: 'JPY',
      dataProvider: 'EXNESS',
      pipSize: 0.01,
      pricePrecision: 3,
      isActive: true,
      feedStatus: 'ONLINE_ACTIVE',
    };

    const count = 1600;
    const candles = buildSyntheticCandles(count, 300_000);
    for (let i = 0; i < count; i++) {
      candles[i].symbol = 'CADJPY';
      candles[i].timeframe = '5m';
      candles[i].open = 112.4 + Math.sin(i / 60) * 0.4;
      candles[i].close = candles[i].open + (i % 2 === 0 ? 0.03 : -0.025);
      candles[i].high = Math.max(candles[i].open, candles[i].close) + 0.02;
      candles[i].low = Math.min(candles[i].open, candles[i].close) - 0.02;
      candles[i].volume = 900 + (i % 11) * 90; // Normal 5m baseline ~900..1800
      candles[i].isComplete = true;
    }

    // 1. Quiet holiday session (bars 420..580 -> tiny 140 volume) followed by 17 modest 820-vol reopen bars
    for (let i = 420; i < 580; i++) {
      candles[i].volume = 140 + (i % 5) * 15;
    }
    for (let i = 580; i < 597; i++) {
      candles[i].volume = 820; // Old code let these 17 tiny bars eat 17/45 preMergeCap slots as "14K x17"!
    }

    // 2. Massive Dec 9-10 institutional climax peak (bars 1020..1025 -> 7K..14K each, 60K+ total)
    const peakVolumes = [7200, 8400, 14000, 11500, 9600, 7800];
    for (let k = 0; k < peakVolumes.length; k++) {
      const idx = 1020 + k;
      candles[idx].open = 113.1 + k * 0.02;
      candles[idx].close = 113.18 + k * 0.02;
      candles[idx].high = 113.35;
      candles[idx].low = 113.05;
      candles[idx].volume = peakVolumes[k];
    }

    // 3. Distinct downstream institutional prints (Dec 10 bottom, Dec 18, Dec 23)
    const downstreamBars: Array<{ idx: number; price: number; vol: number }> = [
      { idx: 1090, price: 112.55, vol: 6400 },
      { idx: 1110, price: 112.6, vol: 5300 },
      { idx: 1130, price: 112.5, vol: 6500 },
      { idx: 1380, price: 111.65, vol: 14000 },
      { idx: 1400, price: 111.6, vol: 18000 },
      { idx: 1540, price: 112.75, vol: 7000 },
    ];
    for (const d of downstreamBars) {
      candles[d.idx].open = d.price;
      candles[d.idx].close = d.price + 0.06;
      candles[d.idx].high = d.price + 0.1;
      candles[d.idx].low = d.price - 0.04;
      candles[d.idx].volume = d.vol;
    }

    // Add 35 other moderate spikes (3K..4.8K) across earlier bars [100..900] so total bubbles >> maxVisible
    for (let k = 0; k < 35; k++) {
      const idx = 100 + k * 22;
      if (idx >= 420 && idx < 610) continue;
      candles[idx].volume = 3200 + (k % 6) * 280;
    }

    const settings = {
      ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
      enabled: true,
      mode: 'day' as const,
      percentileCutoff: 95,
      minRelativeVolume: 1.3,
      maxVisibleBubbles: 20,
      collisionMergeRatio: 0.65,
    };

    const res = computeInstitutionalVolumeBubbles({
      candles,
      timeframe: '5m',
      settings,
      instrument: cadjpyInst,
    });

    // Holiday 820-vol bars MUST be filtered out by the multi-day floor and MUST NOT outrank the 14K peak
    const peakBar = res.bubbles.find((b) => b.barIndex === 1022);
    expect(peakBar).toBeDefined();
    const holidayReopenBubbles = res.bubbles.filter((b) => b.barIndex >= 580 && b.barIndex < 597);
    expect(holidayReopenBubbles.length).toBe(0);

    const stability: BubbleViewportStabilityState = {
      visibleIds: new Set<string>(),
      mergedChildToDom: new Map<string, string>(),
    };

    const makeProjector = (startIdx: number, endIdx: number) => {
      const startSec = Math.floor(candles[startIdx].openTimeMs / 1000);
      const endSec = Math.floor(candles[endIdx].openTimeMs / 1000);
      const timeToX = (tSec: number) => ((tSec - startSec) / Math.max(1, endSec - startSec)) * 1200;
      const priceToY = (p: number) => 500 - ((p - 111.4) / 2.2) * 460;
      return { timeToX, priceToY };
    };

    // View A (Zoomed OUT: bars 0..1599): 14K/peak cluster + Dec 10 bottom + Dec 18 + Dec 23 MUST ALL be visible!
    const projOut = makeProjector(0, count - 1);
    const zoomedOut = buildViewportScreenBubbles(
      res.bubbles,
      res.resolvedMode,
      res.dataTier,
      settings,
      1200,
      500,
      projOut.timeToX,
      projOut.priceToY,
      stability,
    );
    expect(zoomedOut.some((b) => b.record.barIndex >= 1020 && b.record.barIndex <= 1025)).toBe(true);
    expect(zoomedOut.some((b) => b.record.barIndex === 1090)).toBe(true);
    expect(zoomedOut.some((b) => b.record.barIndex === 1380 || b.record.barIndex === 1400)).toBe(true);
    expect(zoomedOut.some((b) => b.record.barIndex === 1540)).toBe(true);

    // View B (Zoomed IN: bars 850..1599): BOTH peak AND Dec 10 bottom MUST remain visible (zero disappearing!)
    const projIn = makeProjector(850, count - 1);
    const zoomedInFirst = buildViewportScreenBubbles(
      res.bubbles,
      res.resolvedMode,
      res.dataTier,
      settings,
      1200,
      500,
      projIn.timeToX,
      projIn.priceToY,
      stability,
    );
    expect(zoomedInFirst.some((b) => b.record.barIndex >= 1020 && b.record.barIndex <= 1025)).toBe(true);
    expect(zoomedInFirst.some((b) => b.record.barIndex === 1090)).toBe(true);
    expect(zoomedInFirst.some((b) => b.record.barIndex === 1130)).toBe(true);
    expect(zoomedInFirst.some((b) => b.record.barIndex === 1540)).toBe(true);

    // Path-independence check: zoom tightly onto the peak alone (bars 990..1050), then return to View B (850..1599)
    const projPeakOnly = makeProjector(990, 1050);
    buildViewportScreenBubbles(
      res.bubbles,
      res.resolvedMode,
      res.dataTier,
      settings,
      1200,
      500,
      projPeakOnly.timeToX,
      projPeakOnly.priceToY,
      stability,
    );
    const zoomedInAfterPan = buildViewportScreenBubbles(
      res.bubbles,
      res.resolvedMode,
      res.dataTier,
      settings,
      1200,
      500,
      projIn.timeToX,
      projIn.priceToY,
      stability,
    );
    // Exact same dominant bubble IDs must render on View B regardless of pan/zoom history!
    expect(zoomedInAfterPan.map((b) => b.record.id).sort()).toEqual(
      zoomedInFirst.map((b) => b.record.id).sort(),
    );
  });
});
