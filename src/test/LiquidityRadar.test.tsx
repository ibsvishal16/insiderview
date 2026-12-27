import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LiquidityRadarEngine,
  formatRadarAge,
  formatRadarQty,
} from '../chart-engine/liquidity-radar';
import { LiquidityRadarCanvasOverlay } from '../components/chart/LiquidityRadarCanvasOverlay';
import { LiquidityRadarSettingsModal } from '../components/chart/LiquidityRadarSettingsModal';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { backendClient } from '../services/backend-client';
import { l2MarketFeedHub } from '../services/l2MarketFeedHub';
import { sanitizeLiquidityRadarSettings, useAppStore } from '../store/useAppStore';
import {
  DEFAULT_LIQUIDITY_RADAR_SETTINGS,
  type Instrument,
  type OrderBookSnapshotView,
  type TimeSalesResponse,
} from '../types/market';

function makeOrderBook(
  bids: Array<[number, number]>,
  asks: Array<[number, number]>,
  overrides?: Partial<OrderBookSnapshotView>,
): OrderBookSnapshotView {
  const bestBid = bids.length > 0 ? bids[0][0] : null;
  const bestAsk = asks.length > 0 ? asks[0][0] : null;
  let bidCum = 0;
  let askCum = 0;
  return {
    instrumentId: 'BINANCE_SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'BINANCE_SPOT',
    productType: 'SPOT',
    tickSize: 0.01,
    status: 'SYNCHRONIZED',
    statusReason: null,
    sequence: 1,
    exchangeTimestampMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    requestedDepth: 50,
    supportedMaxDepth: 1000,
    aggregationStep: 0.01,
    rawBidCount: bids.length,
    rawAskCount: asks.length,
    bestBid,
    bestAsk,
    spread: bestBid != null && bestAsk != null ? Number((bestAsk - bestBid).toFixed(4)) : null,
    spreadPct: null,
    midpoint: bestBid != null && bestAsk != null ? (bestBid + bestAsk) / 2 : bestBid ?? bestAsk,
    totalBidQty: bids.reduce((acc, [, q]) => acc + q, 0),
    totalAskQty: asks.reduce((acc, [, q]) => acc + q, 0),
    bids: bids.map(([price, quantity]) => {
      bidCum += quantity;
      return { price, quantity, total: bidCum };
    }),
    asks: asks.map(([price, quantity]) => {
      askCum += quantity;
      return { price, quantity, total: askCum };
    }),
    depthCapability: 'FULL_1000',
    metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
    ...overrides,
  };
}

function buildBaselineBook(
  wallBidPrice = 99.95,
  wallBidQty = 500,
  wallAskPrice = 100.06,
  wallAskQty = 600,
  bestBid = 100.0,
  bestAsk = 100.01,
): OrderBookSnapshotView {
  const bids: Array<[number, number]> = [];
  const asks: Array<[number, number]> = [];
  for (let i = 0; i < 15; i++) {
    const bp = Number((bestBid - i * 0.01).toFixed(2));
    bids.push([bp, Math.abs(bp - wallBidPrice) < 1e-6 ? wallBidQty : 10]);
    const ap = Number((bestAsk + i * 0.01).toFixed(2));
    asks.push([ap, Math.abs(ap - wallAskPrice) < 1e-6 ? wallAskQty : 10]);
  }
  return makeOrderBook(bids, asks);
}

const SAMPLE_INSTRUMENT: Instrument = {
  id: 'BINANCE_SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'Bitcoin / Tether',
  assetCategory: 'CRYPTO',
  baseCurrency: 'BTC',
  quoteCurrency: 'USDT',
  dataProvider: 'BINANCE_SPOT',
  productType: 'SPOT',
  pipSize: 0.01,
  pricePrecision: 2,
  isActive: true,
  feedStatus: 'LIVE',
};

describe('LiquidityRadarEngine — Institutional Math & Spoof Detection', () => {
  it('formats compact quantities and wall ages cleanly', () => {
    expect(formatRadarQty(45)).toBe('45');
    expect(formatRadarQty(1420)).toBe('1.42K');
    expect(formatRadarQty(24500)).toBe('24.5K');
    expect(formatRadarQty(2_350_000)).toBe('2.35M');

    expect(formatRadarAge(18_000)).toBe('18s');
    expect(formatRadarAge(14 * 60_000)).toBe('14m');
    expect(formatRadarAge(80 * 60_000)).toBe('1h20m');
  });

  it('isolates only institutional whale walls as laser rails and tracks continuous wall age', () => {
    const engine = new LiquidityRadarEngine({ sensitivity: 'balanced', ghostWindowSec: 90 });
    const t0 = 1_700_000_000_000;
    engine.ingestOrderBookSnapshot(buildBaselineBook(99.95, 500, 100.06, 600), t0);

    // Wall stands steady for 14 minutes
    const t14m = t0 + 14 * 60_000;
    engine.ingestOrderBookSnapshot(buildBaselineBook(99.95, 510, 100.06, 600), t14m);

    const frame = engine.getFrame(t14m);
    expect(frame.summary.status).toBe('LIVE');
    expect(frame.domLevels.length).toBe(30);
    // Only the 2 whale walls should render as Laser Rails (keeping 93%+ of chart clean)
    expect(frame.whaleRails.length).toBe(2);
    const bidWall = frame.whaleRails.find((r) => r.side === 'BID');
    const askWall = frame.whaleRails.find((r) => r.side === 'ASK');
    expect(bidWall?.price).toBeCloseTo(99.95, 2);
    expect(bidWall?.ageLabel).toBe('14m');
    expect(askWall?.price).toBeCloseTo(100.06, 2);
    expect(frame.spoofGhosts.length).toBe(0);
  });

  it('catches confirmed spoofing when a whale wall is pulled on price approach with low executed volume', () => {
    const engine = new LiquidityRadarEngine({ sensitivity: 'balanced', ghostWindowSec: 60 });
    const t0 = 1_700_000_000_000;

    // 1. Massive 500 bid wall stands at 99.95
    engine.ingestOrderBookSnapshot(buildBaselineBook(99.95, 500, 100.06, 10), t0);

    // 2. Tiny 15 qty trades near 99.95 (<20% of 470 drop), price moves down to 99.97, wall pulled 500 -> 30
    const t1 = t0 + 2_000;
    engine.ingestTrades(
      [{ tradeId: 'tr-1', price: 99.95, quantity: 15, timestampMs: t1 - 300 }],
      t1,
    );
    engine.ingestOrderBookSnapshot(buildBaselineBook(99.95, 30, 100.06, 10, 99.97, 99.98), t1);

    const frame = engine.getFrame(t1);
    expect(frame.spoofGhosts.length).toBe(1);
    const spoof = frame.spoofGhosts[0];
    expect(spoof.side).toBe('BID');
    expect(spoof.price).toBeCloseTo(99.95, 2);
    expect(spoof.peakQty).toBe(500);
    expect(spoof.pulledQty).toBeCloseTo(455, 2);
    expect(spoof.pulledPct).toBe(91);
    expect(spoof.opacity01).toBeGreaterThan(0.95);

    // Ghost-Shadow DOM remembers the 500 peak even though current resting qty is 30
    const domRow = frame.domLevels.find((d) => Math.abs(d.price - 99.95) < 1e-4);
    expect(domRow?.currentQty).toBe(30);
    expect(domRow?.ghostPeakQty).toBe(500);
    expect(domRow?.hasSpoofGhost).toBe(true);

    // Decays smoothly and expires cleanly after ghostWindowSec (60s)
    const midFrame = engine.getFrame(t1 + 30_000);
    expect(midFrame.spoofGhosts.length).toBe(1);
    expect(midFrame.spoofGhosts[0].opacity01).toBeCloseTo(0.5, 1);

    const expiredFrame = engine.getFrame(t1 + 61_000);
    expect(expiredFrame.spoofGhosts.length).toBe(0);
  });

  it('produces ZERO false spoof alerts when a whale wall is genuinely filled by real tape trades', () => {
    const engine = new LiquidityRadarEngine({ sensitivity: 'balanced', ghostWindowSec: 60 });
    const t0 = 1_700_000_000_000;

    // 1. Massive 500 ask wall at 100.05
    engine.ingestOrderBookSnapshot(buildBaselineBook(99.95, 10, 100.05, 500), t0);

    // 2. Real buyers hit the offer for 440 qty (>= 65% of the 480 drop)
    const t1 = t0 + 2_500;
    engine.ingestTrades(
      [
        { tradeId: 'fill-1', price: 100.05, quantity: 240, timestampMs: t1 - 500 },
        { tradeId: 'fill-2', price: 100.05, quantity: 200, timestampMs: t1 - 200 },
      ],
      t1,
    );
    engine.ingestOrderBookSnapshot(buildBaselineBook(99.95, 10, 100.05, 20, 100.03, 100.04), t1);

    const frame = engine.getFrame(t1);
    expect(frame.spoofGhosts.length).toBe(0);
    expect(frame.summary.recentSpoofsCount).toBe(0);
  });

  it('detects Iceberg / Absorption when executed tape volume exceeds visible size while wall holds', () => {
    const engine = new LiquidityRadarEngine({ sensitivity: 'balanced', ghostWindowSec: 90 });
    const t0 = 1_700_000_000_000;

    // Visible bid wall of 120 at 99.98
    engine.ingestOrderBookSnapshot(buildBaselineBook(99.98, 120, 100.06, 10), t0);

    // Aggressive sellers dump 280 into 99.98, yet 99.98 reloads and still displays 95 resting!
    const t1 = t0 + 3_000;
    engine.ingestTrades(
      [
        { tradeId: 'ice-1', price: 99.98, quantity: 140, timestampMs: t1 - 800 },
        { tradeId: 'ice-2', price: 99.98, quantity: 140, timestampMs: t1 - 200 },
      ],
      t1,
    );
    engine.ingestOrderBookSnapshot(buildBaselineBook(99.98, 95, 100.06, 10, 99.98, 99.99), t1);

    const frame = engine.getFrame(t1);
    expect(frame.summary.activeIcebergsCount).toBe(1);
    const iceRail = frame.whaleRails.find((r) => Math.abs(r.price - 99.98) < 1e-4);
    expect(iceRail?.status).toBe('ICEBERG');
    expect(iceRail?.absorbedQty).toBeCloseTo(280, 1);
  });

  it('does NOT fire fake spoof alerts when price shifts a distant wall outside the top-N depth window', () => {
    const engine = new LiquidityRadarEngine({ sensitivity: 'balanced', ghostWindowSec: 60 });
    const t0 = 1_700_000_000_000;

    // Wall at 99.86 (14 ticks below bestBid = 100.00)
    engine.ingestOrderBookSnapshot(buildBaselineBook(99.86, 500, 100.06, 10, 100.0, 100.01), t0);

    // Price rallies 40 ticks up to 100.40 — 99.86 simply falls outside the 15-level snapshot window
    const t1 = t0 + 3_000;
    engine.ingestOrderBookSnapshot(buildBaselineBook(100.35, 10, 100.46, 10, 100.4, 100.41), t1);

    const frame = engine.getFrame(t1);
    expect(frame.spoofGhosts.length).toBe(0);
  });

  it('reports UNAVAILABLE honestly when feed has no L2 depth and bounds tracked level memory', () => {
    const engine = new LiquidityRadarEngine({ maxTrackedLevels: 120 });
    const t0 = 1_700_000_000_000;

    engine.ingestOrderBookSnapshot(
      makeOrderBook([], [], { status: 'UNAVAILABLE', statusReason: 'FX OTC L1 only' }),
      t0,
    );
    const unavail = engine.getFrame(t0);
    expect(unavail.summary.status).toBe('UNAVAILABLE');
    expect(unavail.summary.statusReason).toContain('FX OTC');
    expect(unavail.whaleRails.length).toBe(0);
    expect(unavail.spoofGhosts.length).toBe(0);

    // Stress-ingest 300 distinct price levels — must stay strictly bounded <= 120
    const manyBids: Array<[number, number]> = [];
    const manyAsks: Array<[number, number]> = [];
    for (let i = 1; i <= 150; i++) {
      manyBids.push([Number((100 - i * 0.01).toFixed(2)), 10]);
      manyAsks.push([Number((100 + i * 0.01).toFixed(2)), 10]);
    }
    engine.ingestOrderBookSnapshot(makeOrderBook(manyBids, manyAsks), t0 + 1000);
    const bounded = engine.getFrame(t0 + 1000);
    expect(bounded.domLevels.length).toBeLessThanOrEqual(120);
  });
});

describe('LiquidityRadar Store, Sanitizer & UI Integration', () => {
  beforeEach(() => {
    useAppStore.setState({
      liquidityRadarSettings: { ...DEFAULT_LIQUIDITY_RADAR_SETTINGS },
      isLiquidityRadarSettingsOpen: false,
      isIndicatorsModalOpen: false,
      isReplayActive: false,
      appTheme: 'nebula',
    });
  });

  afterEach(() => {
    cleanup();
    l2MarketFeedHub.resetForTests();
    vi.restoreAllMocks();
  });

  it('sanitizes settings and wires store actions cleanly', () => {
    const sanitized = sanitizeLiquidityRadarSettings({
      enabled: true,
      sensitivity: 'invalid_val',
      ghostWindowSec: 999,
      domWidthPx: 400,
      maxRailsPerSide: 99,
      showSpoofAlerts: false,
    });
    expect(sanitized.enabled).toBe(true);
    expect(sanitized.sensitivity).toBe('balanced');
    expect(sanitized.ghostWindowSec).toBe(90);
    expect(sanitized.domWidthPx).toBe(130);
    expect(sanitized.maxRailsPerSide).toBe(10);
    expect(sanitized.showSpoofAlerts).toBe(false);

    useAppStore.getState().toggleLiquidityRadar();
    expect(useAppStore.getState().liquidityRadarSettings.enabled).toBe(true);
    useAppStore.getState().updateLiquidityRadarSettings({ sensitivity: 'aggressive', ghostWindowSec: 180 });
    expect(useAppStore.getState().liquidityRadarSettings.sensitivity).toBe('aggressive');
    expect(useAppStore.getState().liquidityRadarSettings.ghostWindowSec).toBe(180);

    useAppStore.getState().clearAllIndicators();
    expect(useAppStore.getState().liquidityRadarSettings.enabled).toBe(false);

    useAppStore.getState().toggleLiquidityRadar();
    expect(useAppStore.getState().liquidityRadarSettings.enabled).toBe(true);
    useAppStore.getState().clearAllIndicatorsAndOverlays();
    expect(useAppStore.getState().liquidityRadarSettings.enabled).toBe(false);
  });

  it('renders LiquidityRadarCanvasOverlay HUD with live wall/spoof status and honest L2 Unavailable fallback', async () => {
    const fetchBookSpy = vi.spyOn(backendClient, 'fetchOrderBook');
    const fetchTradesSpy = vi.spyOn(backendClient, 'fetchTimeSales');

    fetchBookSpy.mockResolvedValueOnce(buildBaselineBook(99.95, 500, 100.06, 600));
    fetchTradesSpy.mockResolvedValue({
      instrumentId: SAMPLE_INSTRUMENT.id,
      symbol: SAMPLE_INSTRUMENT.symbol,
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 0,
      trades: [],
    } satisfies TimeSalesResponse);

    const onUpdateSettings = vi.fn();
    const onOpenSettings = vi.fn();
    const onToggleOff = vi.fn();
    const controllerRef = {
      current: {
        priceToCoordinate: (p: number) => 200 + (100 - p) * 100,
      } as never,
    };

    const { rerender } = render(
      <LiquidityRadarCanvasOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        instrument={SAMPLE_INSTRUMENT}
        settings={{ ...DEFAULT_LIQUIDITY_RADAR_SETTINGS, enabled: true }}
        appTheme="nebula"
        onUpdateSettings={onUpdateSettings}
        onOpenSettings={onOpenSettings}
        onToggleOff={onToggleOff}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('liquidity-radar-hud-status').textContent).toContain('2 WALLS');
    });

    fireEvent.click(screen.getByTestId('liquidity-radar-toggle-hide'));
    expect(onUpdateSettings).toHaveBeenCalledWith({ hidden: true });

    fireEvent.click(screen.getByTestId('liquidity-radar-settings-btn'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('liquidity-radar-remove-btn'));
    expect(onToggleOff).toHaveBeenCalledTimes(1);

    // Switch to an instrument with UNAVAILABLE L2 feed — must display honest fallback
    fetchBookSpy.mockResolvedValueOnce(
      makeOrderBook([], [], {
        instrumentId: 'EXNESS:EURUSD',
        symbol: 'EURUSD',
        status: 'UNAVAILABLE',
        statusReason: 'L2 unavailable on OTC FX',
      }),
    );

    rerender(
      <LiquidityRadarCanvasOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        instrument={{ ...SAMPLE_INSTRUMENT, id: 'EXNESS:EURUSD', symbol: 'EURUSD' }}
        settings={{ ...DEFAULT_LIQUIDITY_RADAR_SETTINGS, enabled: true }}
        appTheme="light"
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('liquidity-radar-hud-status').textContent).toBe('L2 UNAVAILABLE');
    });
  });

  it('updates settings from LiquidityRadarSettingsModal and toggles from IndicatorsModal', () => {
    const onUpdate = vi.fn();
    const onReset = vi.fn();
    const onClose = vi.fn();

    render(
      <LiquidityRadarSettingsModal
        open={true}
        settings={{ ...DEFAULT_LIQUIDITY_RADAR_SETTINGS, enabled: true }}
        appTheme="nebula"
        onUpdate={onUpdate}
        onReset={onReset}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByTestId('liquidity-radar-sens-conservative'));
    expect(onUpdate).toHaveBeenCalledWith({ sensitivity: 'conservative' });

    fireEvent.click(screen.getByTestId('liquidity-radar-window-180'));
    expect(onUpdate).toHaveBeenCalledWith({ ghostWindowSec: 180 });

    fireEvent.click(screen.getByTestId('liquidity-radar-reset-btn'));
    expect(onReset).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('liquidity-radar-done-btn'));
    expect(onClose).toHaveBeenCalledTimes(1);

    cleanup();

    // Verify IndicatorsModal lists and toggles Liquidity Radar cleanly
    act(() => {
      useAppStore.setState({ isIndicatorsModalOpen: true });
    });
    render(<IndicatorsModal />);

    const radarItem = screen.getByText(/Liquidity Radar \(Spoof-Aware DOM & Whale Rails\)/i);
    expect(radarItem).toBeTruthy();
    fireEvent.click(radarItem);
    expect(useAppStore.getState().liquidityRadarSettings.enabled).toBe(true);
  });
});
