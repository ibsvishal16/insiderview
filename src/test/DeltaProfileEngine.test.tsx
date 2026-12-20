import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  computeDeltaProfileFromFootprintCandles,
  formatDeltaProfileVolume,
} from '../chart-engine/delta-profile';
import { useAppStore } from '../store/useAppStore';
import { DeltaProfileSettingsModal } from '../components/chart/DeltaProfileSettingsModal';
import { DeltaProfileQuickToolbar } from '../components/chart/DeltaProfileQuickToolbar';
import { DeltaProfileCanvasOverlay } from '../components/chart/DeltaProfileCanvasOverlay';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { DEFAULT_VDP_SETTINGS, type CanonicalCandle, type FootprintCandle } from '../types/market';

describe('Delta Profile Calculation Engine', () => {
  it('correctly aggregates Ask, Bid, Net Delta and Delta % using integer tick indexing', () => {
    const mockCandles: FootprintCandle[] = [
      {
        instrumentId: 'BINANCE:SPOT:BTCUSD',
        symbol: 'BTCUSD',
        provider: 'BINANCE',
        productType: 'SPOT',
        timeframe: '15m',
        candleOpenMs: 1700000000000,
        tickSize: 10,
        captureStartMs: 1700000000000,
        lastTradeMs: 1700000900000,
        totalBidVolume: 5.0,
        totalAskVolume: 12.0,
        totalUnclassifiedVolume: 0,
        candleDelta: 7.0,
        totalVolume: 17.0,
        tradeCount: 20,
        unclassifiedTradeCount: 0,
        provenance: 'REAL_EXECUTION',
        aggressorClassification: 'REAL_MAKER_TAKER',
        completenessStatus: 'COMPLETE',
        isComplete: true,
        hasMissingData: false,
        updatedAtMs: 1700000900000,
        levels: [
          {
            priceLevel: 65000,
            bidVolume: 2.0,
            askVolume: 8.0,
            unclassifiedVolume: 0,
            delta: 6.0,
            totalVolume: 10.0,
            tradeCount: 10,
            unclassifiedTradeCount: 0,
          },
          {
            priceLevel: 65010,
            bidVolume: 3.0,
            askVolume: 4.0,
            unclassifiedVolume: 0,
            delta: 1.0,
            totalVolume: 7.0,
            tradeCount: 10,
            unclassifiedTradeCount: 0,
          },
        ],
      },
    ];

    const res = computeDeltaProfileFromFootprintCandles(mockCandles, {
      ticksPerRow: 1,
      tickSize: 10,
      pricePrecision: 2,
    });

    expect(res.hasData).toBe(true);
    expect(res.dataCoverageStatus).toBe('COMPLETE');
    expect(res.rows).toHaveLength(2);

    const r0 = res.rows.find((r) => r.price === 65000);
    expect(r0).toBeDefined();
    expect(r0?.bidVolume).toBe(2.0);
    expect(r0?.askVolume).toBe(8.0);
    expect(r0?.delta).toBe(6.0); // 8 - 2 = 6
    expect(r0?.deltaPercent).toBe(60.0); // (8 - 2) / (8 + 2) * 100 = 60%
    expect(r0?.isPoc).toBe(true); // Max absolute delta = 6.0

    const r1 = res.rows.find((r) => r.price === 65010);
    expect(r1).toBeDefined();
    expect(r1?.delta).toBe(1.0); // 4 - 3 = 1
    expect(r1?.isPoc).toBe(false);

    // Profile Statistics verification
    expect(res.statistics.totalAskVolume).toBe(12.0);
    expect(res.statistics.totalBidVolume).toBe(5.0);
    expect(res.statistics.netDelta).toBe(7.0);
    expect(res.statistics.deltaPercentage).toBeCloseTo(41.18, 1);
    expect(res.statistics.deltaPocPrice).toBe(65000);
    expect(res.statistics.positiveDeltaLevels).toBe(2);
    expect(res.statistics.negativeDeltaLevels).toBe(0);
  });

  it('respects the 4-tier Delta POC tie-breaking rule', () => {
    // Both price levels have equal absolute delta (|Delta| = 5.0)
    // Level 65000: Delta = -5.0 (Ask: 2, Bid: 7)
    // Level 65020: Delta = +5.0 (Ask: 8, Bid: 3)
    // Tier 2: Positive delta (+5.0) wins over negative delta (-5.0)
    const tieCandles: FootprintCandle[] = [
      {
        instrumentId: 'BINANCE:SPOT:BTCUSD',
        symbol: 'BTCUSD',
        provider: 'BINANCE',
        productType: 'SPOT',
        timeframe: '15m',
        candleOpenMs: 1700000000000,
        tickSize: 10,
        captureStartMs: 1700000000000,
        lastTradeMs: 1700000900000,
        totalBidVolume: 10.0,
        totalAskVolume: 10.0,
        totalUnclassifiedVolume: 0,
        candleDelta: 0.0,
        totalVolume: 20.0,
        tradeCount: 20,
        unclassifiedTradeCount: 0,
        provenance: 'REAL_EXECUTION',
        aggressorClassification: 'REAL_MAKER_TAKER',
        completenessStatus: 'COMPLETE',
        isComplete: true,
        hasMissingData: false,
        updatedAtMs: 1700000900000,
        levels: [
          {
            priceLevel: 65000,
            bidVolume: 7.0,
            askVolume: 2.0,
            unclassifiedVolume: 0,
            delta: -5.0,
            totalVolume: 9.0,
            tradeCount: 10,
            unclassifiedTradeCount: 0,
          },
          {
            priceLevel: 65020,
            bidVolume: 3.0,
            askVolume: 8.0,
            unclassifiedVolume: 0,
            delta: 5.0,
            totalVolume: 11.0,
            tradeCount: 10,
            unclassifiedTradeCount: 0,
          },
        ],
      },
    ];

    const res = computeDeltaProfileFromFootprintCandles(tieCandles, {
      ticksPerRow: 1,
      tickSize: 10,
    });

    expect(res.statistics.deltaPocPrice).toBe(65020);
    const pocRow = res.rows.find((r) => r.isPoc);
    expect(pocRow?.price).toBe(65020);
    expect(pocRow?.delta).toBe(5.0);
  });

  it('honestly rejects OTC Forex instruments with UNAVAILABLE coverage status when no candles are provided', () => {
    const forexRes = computeDeltaProfileFromFootprintCandles([], {
      provider: 'EXNESS_API',
      productType: 'FOREX',
    });

    expect(forexRes.hasData).toBe(false);
    expect(forexRes.dataCoverageStatus).toBe('UNAVAILABLE');
    expect(forexRes.limitation).toContain('Aggressor-side classification is unavailable for OTC Forex');
  });

  it('builds high-resolution estimated Delta Profile from 1m candles for Forex feeds', () => {
    const mock1mForexCandles = [
      {
        symbol: 'EURUSD',
        timeframe: '1m',
        openTimeMs: 1700000000000,
        open: 1.0850,
        high: 1.0860,
        low: 1.0845,
        close: 1.0858, // Bullish bar -> Close near High
        volume: 1000,
        isComplete: true,
        source: 'EXNESS',
        ingestedAt: '2026-11-17T00:00:00Z',
      },
      {
        symbol: 'EURUSD',
        timeframe: '1m',
        openTimeMs: 1700000060000,
        open: 1.0858,
        high: 1.0862,
        low: 1.0840,
        close: 1.0842, // Bearish bar -> Close near Low
        volume: 1200,
        isComplete: true,
        source: 'EXNESS',
        ingestedAt: '2026-11-17T00:01:00Z',
      },
    ];

    const forexRes = computeDeltaProfileFromFootprintCandles([], {
      provider: 'EXNESS_API',
      productType: 'FOREX',
      tickSize: 0.0001,
      pricePrecision: 5,
      ticksPerRow: 1,
      rangeCandles: mock1mForexCandles,
    });

    expect(forexRes.hasData).toBe(true);
    expect(forexRes.dataCoverageStatus).toBe('ESTIMATED_1M');
    expect(forexRes.provenance).toBe('ESTIMATED_1M');
    expect(forexRes.isEstimated).toBe(true);
    expect(forexRes.rows.length).toBeGreaterThan(0);
    expect(forexRes.statistics.totalAskVolume).toBeGreaterThan(0);
    expect(forexRes.statistics.totalBidVolume).toBeGreaterThan(0);
    expect(forexRes.statistics.deltaPocPrice).toBeGreaterThan(0);
    // Positive bars on bullish price zone, negative bars on bearish price zone
    expect(forexRes.statistics.positiveDeltaLevels).toBeGreaterThan(0);
    expect(forexRes.statistics.negativeDeltaLevels).toBeGreaterThan(0);
  });

  it('computes Delta Profile for crypto charts (e.g. Binance AAVEUSDT) using range candles seamlessly', () => {
    const mockBinanceCandles = [
      {
        symbol: 'AAVEUSDT',
        timeframe: '1h',
        openTimeMs: 1700000000000,
        open: 110.0,
        high: 114.0,
        low: 109.5,
        close: 113.2,
        volume: 25000,
        isComplete: true,
        source: 'BINANCE',
        ingestedAt: '2026-11-17T00:00:00Z',
      },
    ];

    const res = computeDeltaProfileFromFootprintCandles([], {
      provider: 'BINANCE',
      productType: 'SPOT',
      tickSize: 0.1,
      pricePrecision: 2,
      ticksPerRow: 2,
      rangeCandles: mockBinanceCandles,
    });

    expect(res.hasData).toBe(true);
    expect(res.dataCoverageStatus).toBe('COMPLETE');
    expect(res.rows.length).toBeGreaterThan(0);
    expect(res.statistics.deltaPocPrice).toBeGreaterThanOrEqual(109.5);
    expect(res.statistics.deltaPocPrice).toBeLessThanOrEqual(114.0);
  });

  it('formats volume values correctly with symbols and signs', () => {
    expect(formatDeltaProfileVolume(1500000, true)).toBe('+1.50M');
    expect(formatDeltaProfileVolume(-45200, true)).toBe('-45.2K');
    expect(formatDeltaProfileVolume(0, true)).toBe('0');
    expect(formatDeltaProfileVolume(250.5, false)).toBe('250.5');
  });
});

describe('Delta Profile Settings Modal and Quick Toolbar', () => {
  beforeEach(() => {
    useAppStore.setState({
      isDeltaProfileSettingsModalOpen: false,
      deltaProfileSettingsModalTarget: 'adp',
      adpSettings: {
        enabled: true,
        positiveColor: '#22C55E',
        negativeColor: '#EF4444',
        widthPercent: 30,
        opacity: 0.85,
        ticksPerRow: 1,
        showDeltaValues: true,
        showDeltaPoc: true,
        pocColor: '#F59E0B',
        pocLineStyle: 'solid',
        showStats: true,
        extendRight: false,
        showBox: false,
        boxColor: 'rgba(34, 197, 94, 0.05)',
        showBorder: true,
        borderColor: '#22C55E',
      },
    });
  });

  it('renders settings modal when opened and updates ticksPerRow on save', () => {
    useAppStore.getState().openDeltaProfileSettingsModal('adp');

    render(<DeltaProfileSettingsModal />);

    expect(screen.getByTestId('delta-profile-settings-modal')).toBeInTheDocument();
    expect(screen.getByText('Anchored Delta Profile')).toBeInTheDocument();

    const select = screen.getByTestId('delta-profile-ticks-per-row-select') as HTMLSelectElement;
    expect(select.value).toBe('1');

    fireEvent.change(select, { target: { value: '5' } });
    expect(select.value).toBe('5');

    const okBtn = screen.getByTestId('delta-profile-settings-ok-btn');
    fireEvent.click(okBtn);

    expect(useAppStore.getState().isDeltaProfileSettingsModalOpen).toBe(false);
    expect(useAppStore.getState().adpSettings.ticksPerRow).toBe(5);
  });

  it('renders quick toolbar and invokes settings, delete and close callbacks', () => {
    let settingsClicked = false;
    let deleteClicked = false;
    let closeClicked = false;

    render(
      <DeltaProfileQuickToolbar
        target="adp"
        onOpenSettings={() => {
          settingsClicked = true;
        }}
        onDelete={() => {
          deleteClicked = true;
        }}
        onClose={() => {
          closeClicked = true;
        }}
      />,
    );

    expect(screen.getByTestId('delta-profile-quick-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('delta-profile-quick-title')).toHaveTextContent('Anchored Delta Profile');

    fireEvent.click(screen.getByTestId('delta-profile-quick-settings-btn'));
    expect(settingsClicked).toBe(true);

    fireEvent.click(screen.getByTestId('delta-profile-quick-delete-btn'));
    expect(deleteClicked).toBe(true);

    fireEvent.click(screen.getByTestId('delta-profile-quick-close-btn'));
    expect(closeClicked).toBe(true);
  });

  it('computes Z-Score/MAD climax anomalies, 300% diagonal & stacked imbalances, Δ-VA 70%, entropy, centroids & trapped traders', () => {
    // 7 price levels (65000..65060):
    // - 3 contiguous 4x+ Ask Imbalances at 65030, 65040, 65050 => 1 Stacked ASK Imbalance Zone
    // - Massive outlier positive delta at 65050 (+180) => Z-Score institutional climax anomaly
    // - Heavy buying centroid overhead (65050) while close drops to 65005 => TRAPPED_BUYERS regime
    const quantFp: FootprintCandle[] = [
      {
        instrumentId: 'BINANCE:FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE_FUTURES',
        productType: 'FUTURES',
        timeframe: '5m',
        candleOpenMs: 1700000000000,
        tickSize: 10,
        captureStartMs: 1700000000000,
        lastTradeMs: 1700000299000,
        totalBidVolume: 65,
        totalAskVolume: 295,
        totalUnclassifiedVolume: 0,
        candleDelta: 230,
        totalVolume: 360,
        tradeCount: 140,
        unclassifiedTradeCount: 0,
        provenance: 'REAL_EXECUTION',
        aggressorClassification: 'REAL_MAKER_TAKER',
        completenessStatus: 'COMPLETE',
        isComplete: true,
        hasMissingData: false,
        updatedAtMs: 1700000299000,
        levels: [
          { priceLevel: 65000, bidVolume: 20, askVolume: 15, unclassifiedVolume: 0, delta: -5, totalVolume: 35, tradeCount: 15, unclassifiedTradeCount: 0 },
          { priceLevel: 65010, bidVolume: 12, askVolume: 14, unclassifiedVolume: 0, delta: 2, totalVolume: 26, tradeCount: 12, unclassifiedTradeCount: 0 },
          { priceLevel: 65020, bidVolume: 10, askVolume: 12, unclassifiedVolume: 0, delta: 2, totalVolume: 22, tradeCount: 10, unclassifiedTradeCount: 0 },
          // Contiguous diagonal Ask imbalances: Ask[i] / Bid[i-1] >= 3.0
          { priceLevel: 65030, bidVolume: 8, askVolume: 35, unclassifiedVolume: 0, delta: 27, totalVolume: 43, tradeCount: 20, unclassifiedTradeCount: 0 },  // 35 / 10 = 3.5x
          { priceLevel: 65040, bidVolume: 5, askVolume: 32, unclassifiedVolume: 0, delta: 27, totalVolume: 37, tradeCount: 20, unclassifiedTradeCount: 0 },  // 32 / 8  = 4.0x
          { priceLevel: 65050, bidVolume: 5, askVolume: 185, unclassifiedVolume: 0, delta: 180, totalVolume: 190, tradeCount: 55, unclassifiedTradeCount: 0 }, // 185 / 5 = 37.0x + Z-score climax!
          { priceLevel: 65060, bidVolume: 5, askVolume: 2, unclassifiedVolume: 0, delta: -3, totalVolume: 7, tradeCount: 8, unclassifiedTradeCount: 0 },
        ],
      },
    ];

    const rangeCandleForClose: CanonicalCandle[] = [
      {
        symbol: 'BTCUSDT',
        timeframe: '5m',
        openTimeMs: 1700000000000,
        open: 65020,
        high: 65060,
        low: 65000,
        close: 65005, // Rejected from highs back near low -> buyers at 65050 trapped overhead!
        volume: 360,
        isComplete: true,
        source: 'BINANCE_FUTURES',
        ingestedAt: '2026-11-17T00:00:00Z',
      },
    ];

    const res = computeDeltaProfileFromFootprintCandles(quantFp, {
      tickSize: 10,
      ticksPerRow: 1,
      pricePrecision: 2,
      imbalanceRatio: 3.0,
      zScoreThreshold: 2.0,
      valueAreaPercent: 70,
      rangeCandles: rangeCandleForClose,
    });

    expect(res.hasData).toBe(true);
    // 1. Stacked Diagonal Ask Imbalance Zone across 65030..65050 (3 contiguous levels)
    expect(res.statistics.askImbalanceCount).toBeGreaterThanOrEqual(3);
    expect(res.statistics.stackedImbalanceZones).toBeDefined();
    expect(res.statistics.stackedImbalanceZones!.length).toBe(1);
    expect(res.statistics.stackedImbalanceZones![0]).toMatchObject({
      side: 'ASK',
      lowPrice: 65030,
      highPrice: 65050,
      count: 3,
    });

    // 2. Z-Score & MAD Z-Score Institutional Anomaly on 65050 (+180 outlier)
    const climaxRow = res.rows.find((r) => r.price === 65050)!;
    expect(climaxRow.isPoc).toBe(true);
    expect(climaxRow.isInstitutionalAnomaly).toBe(true);
    expect(climaxRow.zScore!).toBeGreaterThan(2.0);
    expect(res.statistics.anomalyLevelCount).toBeGreaterThanOrEqual(1);

    // 3. Expanding 70% Absolute Delta Value Area (Δ-VAL <= Δ-POC <= Δ-VAH)
    expect(res.statistics.deltaValPrice).toBeLessThanOrEqual(65050);
    expect(res.statistics.deltaVahPrice).toBeGreaterThanOrEqual(65050);
    expect(climaxRow.inDeltaValueArea).toBe(true);

    // 4. Buying/Selling Centroids, Entropy, Skewness & Trapped Buyers Regime
    expect(res.statistics.buyingCentroidPrice).toBeGreaterThan(65035);
    expect(res.statistics.sellingCentroidPrice).toBeLessThan(65035);
    expect(res.statistics.trappedTradersRegime).toBe('TRAPPED_BUYERS');
    expect(res.statistics.shannonEntropy).toBeGreaterThan(0);
    expect(res.statistics.shannonEntropy).toBeLessThan(1);
    expect(res.statistics.deltaSkewness).toBeGreaterThan(1.0);
  });

  it('conserves exact volume & net delta in Asymmetric Gaussian-Wick intrabar mode and toggles/configures VDP indicator from UI', () => {
    const candle: CanonicalCandle = {
      symbol: 'ETHUSDT',
      timeframe: '15m',
      openTimeMs: 1700000000000,
      open: 3100,
      high: 3140,
      low: 3080,
      close: 3115,
      volume: 2000,
      buyVolume: 1300,
      sellVolume: 700, // Exact net delta = +600
      isComplete: true,
      source: 'BINANCE',
      ingestedAt: '2026-11-17T00:00:00Z',
    };

    const autoRes = computeDeltaProfileFromFootprintCandles([], {
      provider: 'BINANCE',
      productType: 'SPOT',
      tickSize: 0.1,
      rowLayout: 'auto_rows',
      rowsCount: 24,
      rangeCandles: [candle],
    });

    expect(autoRes.hasData).toBe(true);
    expect(autoRes.rows.length).toBeGreaterThanOrEqual(8);
    expect(autoRes.rows.length).toBeLessThanOrEqual(40);
    expect(autoRes.statistics.totalAskVolume + autoRes.statistics.totalBidVolume).toBeCloseTo(2000, 3);
    expect(autoRes.statistics.netDelta).toBeCloseTo(600, 3);

    // Toggle Delta Profile indicator from IndicatorsModal and open its Quantitative Settings Modal
    useAppStore.setState({
      isIndicatorsModalOpen: true,
      vdpSettings: { ...DEFAULT_VDP_SETTINGS, enabled: false },
    });
    const { unmount } = render(<IndicatorsModal />);
    fireEvent.click(screen.getByTestId('indicators-pill-delta_profiles'));
    const dpRow = screen.getByTestId('script-row-delta_profile');
    expect(dpRow).toBeInTheDocument();
    fireEvent.click(dpRow);
    expect(useAppStore.getState().vdpSettings.enabled).toBe(true);

    // Open VDP settings via gear icon
    fireEvent.click(screen.getByTestId('script-settings-btn-delta_profile'));
    expect(useAppStore.getState().isDeltaProfileSettingsModalOpen).toBe(true);
    expect(useAppStore.getState().deltaProfileSettingsModalTarget).toBe('vdp');
    unmount();

    // Verify DeltaProfileSettingsModal renders VDP Quantitative controls & saves changes
    render(<DeltaProfileSettingsModal />);
    expect(screen.getByText('Delta Profile Indicator (Quantitative Orderflow)')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('delta-profile-display-mode-select'), {
      target: { value: 'bid_ask_butterfly' },
    });
    fireEvent.change(screen.getByTestId('delta-profile-zscore-input'), {
      target: { value: '2.5' },
    });
    fireEvent.click(screen.getByTestId('delta-profile-settings-ok-btn'));
    expect(useAppStore.getState().vdpSettings.displayMode).toBe('bid_ask_butterfly');
    expect(useAppStore.getState().vdpSettings.zScoreThreshold).toBe(2.5);

    // Verify DeltaProfileCanvasOverlay mounts & renders Quantitative HUD
    const fakeCtrlRef = {
      current: {
        getSourceCandleVisibleRange: () => ({ from: 0, to: 0 }),
        priceToCoordinate: (p: number) => 400 - (p - 3080) * 5,
        timeToCoordinate: () => 200,
        getBarSpacing: () => 12,
        subscribeVisibleRangeChange: () => () => {},
      } as any,
    };
    const fpMapRef = { current: new Map<number, FootprintCandle>() };
    render(
      <DeltaProfileCanvasOverlay
        controllerRef={fakeCtrlRef}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        candles={[candle]}
        footprintCandlesMapRef={fpMapRef}
        instrument={null}
        settings={{ ...useAppStore.getState().vdpSettings, enabled: true, showStats: true }}
        appTheme="dark"
      />,
    );
    expect(screen.getByTestId('delta-profile-canvas-overlay')).toBeInTheDocument();
    expect(screen.getByTestId('delta-profile-quant-hud')).toHaveTextContent('+600');
  });
});
