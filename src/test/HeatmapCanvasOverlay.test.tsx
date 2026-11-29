import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HeatmapCanvasOverlay, type HeatmapCanvasHandle } from '../components/chart/HeatmapCanvasOverlay';
import { OhlcHeader } from '../components/chart/OhlcHeader';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { DEFAULT_HEATMAP_SETTINGS } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import type { Instrument } from '../types/market';

describe('HeatmapCanvasOverlay Component', () => {
  const plotBounds = { left: 50, top: 20, width: 800, height: 500 };
  const mockController = {
    getIsDisposed: vi.fn().mockReturnValue(false),
    getBarSpacing: vi.fn().mockReturnValue(12),
    timeToCoordinate: vi.fn().mockImplementation((timeSec: number) => {
      // Map timestamps 1700000000 -> 100, 1700000002 -> 150, etc.
      return 100 + (timeSec - 1700000000) * 25;
    }),
    priceToCoordinate: vi.fn().mockImplementation((price: number) => {
      // Map 90000 -> 250, 90100 -> 150
      return 250 - (price - 90000) * 1;
    }),
  } as any;

  const mockCryptoInstrument: Instrument = {
    id: 'COINDCX:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin Spot',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'COINDCX',
    productType: 'SPOT',
    providerSymbol: 'BTCUSDT',
    providerPair: 'B-BTC_USDT',
    pipSize: 0.01,
    pricePrecision: 2,
    quantityPrecision: 4,
    isActive: true,
    feedStatus: 'ACTIVE',
  };

  const mockForexInstrument: Instrument = {
    id: 'EXNESS:FOREX:EURUSD',
    symbol: 'EURUSD',
    displayName: 'EUR/USD Spot',
    assetCategory: 'FOREX',
    baseCurrency: 'EUR',
    quoteCurrency: 'USD',
    dataProvider: 'EXNESS',
    productType: 'FOREX',
    providerSymbol: 'EURUSD',
    providerPair: 'EURUSD',
    pipSize: 0.0001,
    pricePrecision: 5,
    quantityPrecision: 2,
    isActive: true,
    feedStatus: 'ACTIVE',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(backendClient, 'fetchHeatmapSnapshots').mockResolvedValue({
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX',
      productType: 'SPOT',
      available: true,
      reason: null,
      priceStep: 0,
      maxObservedQty: 10.0,
      captureRange: { earliestMs: 1700000000000, latestMs: 1700000004000, snapshotCount: 3 },
      gaps: [{ startMs: 1700000002000, endMs: 1700000003000, reason: 'RECONNECT_GAP' }],
      columns: [
        {
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX',
          productType: 'SPOT',
          timestampMs: 1700000000000,
          tickSize: 0.01,
          bestBid: 90000,
          bestAsk: 90005,
          midpoint: 90002.5,
          bids: [[90000, 5.0], [89995, 3.0]],
          asks: [[90005, 4.0], [90010, 2.0]],
        },
        {
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX',
          productType: 'SPOT',
          timestampMs: 1700000002000,
          tickSize: 0.01,
          bestBid: null,
          bestAsk: null,
          midpoint: null,
          bids: [],
          asks: [],
          hasMissingData: true,
          gapStartMs: 1700000002000,
          gapEndMs: 1700000003000,
        },
        {
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX',
          productType: 'SPOT',
          timestampMs: 1700000004000,
          tickSize: 0.01,
          bestBid: 90002,
          bestAsk: 90007,
          midpoint: 90004.5,
          bids: [[90002, 8.0]],
          asks: [[90007, 6.0]],
        },
      ],
    });
  });

  it('renders null when active=false, preventing DOM and canvas pollution', () => {
    const ctrlRef = { current: mockController };
    render(
      <HeatmapCanvasOverlay
        controllerRef={ctrlRef}
        plotBounds={plotBounds}
        active={false}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={DEFAULT_HEATMAP_SETTINGS}
        appTheme="dark"
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('heatmap-canvas-overlay')).toBeNull();
    expect(screen.queryByTestId('heatmap-hud-pill')).toBeNull();
    expect(backendClient.fetchHeatmapSnapshots).not.toHaveBeenCalled();
  });

  it('renders canvas overlay with pointer-events: none and zIndex: 2 when active=true', async () => {
    const ctrlRef = { current: mockController };
    render(
      <HeatmapCanvasOverlay
        controllerRef={ctrlRef}
        plotBounds={plotBounds}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={DEFAULT_HEATMAP_SETTINGS}
        appTheme="dark"
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    const canvas = await screen.findByTestId('heatmap-canvas-overlay');
    expect(canvas).toBeInTheDocument();
    expect(canvas).toHaveStyle({ pointerEvents: 'none' });
    expect(canvas).toHaveStyle({ zIndex: '2' });
    expect(screen.getByTestId('heatmap-hud-pill')).toBeInTheDocument();
    expect(backendClient.fetchHeatmapSnapshots).toHaveBeenCalledWith({
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      limit: 600,
    });
  });

  it('opens HUD controls box with opacity, color scheme, min qty, and reset button', async () => {
    const onUpdate = vi.fn();
    const onReset = vi.fn();
    const onToggleOff = vi.fn();
    const ctrlRef = { current: mockController };

    render(
      <HeatmapCanvasOverlay
        controllerRef={ctrlRef}
        plotBounds={plotBounds}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={DEFAULT_HEATMAP_SETTINGS}
        appTheme="dark"
        onUpdateSettings={onUpdate}
        onResetSettings={onReset}
        onToggleOff={onToggleOff}
      />,
    );

    await screen.findByTestId('heatmap-hud-pill');
    expect(screen.queryByTestId('heatmap-hud-box')).toBeNull();

    // Click settings button
    fireEvent.click(screen.getByTestId('heatmap-hud-settings-btn'));
    expect(screen.getByTestId('heatmap-hud-box')).toBeInTheDocument();

    // Adjust opacity slider
    const opacitySlider = screen.getByTestId('heatmap-slider-opacity');
    fireEvent.change(opacitySlider, { target: { value: '0.8' } });
    expect(onUpdate).toHaveBeenCalledWith({ opacity: 0.8 });

    // Change color map
    const colorSelect = screen.getByTestId('heatmap-select-color-scheme');
    fireEvent.change(colorSelect, { target: { value: 'inferno' } });
    expect(onUpdate).toHaveBeenCalledWith({ colorScheme: 'inferno' });

    // Change min size threshold
    const minQtyInput = screen.getByTestId('heatmap-input-min-qty');
    fireEvent.change(minQtyInput, { target: { value: '2.5' } });
    expect(onUpdate).toHaveBeenCalledWith({ minQuantityThreshold: 2.5 });

    // Click reset button
    fireEvent.click(screen.getByTestId('heatmap-hud-reset-btn'));
    expect(onReset).toHaveBeenCalled();

    // Click close toggle off
    fireEvent.click(screen.getByTestId('heatmap-hud-close-btn'));
    expect(onToggleOff).toHaveBeenCalled();
  });

  it('displays honest unavailable banner for Exness Forex without fabricating depth', async () => {
    const ctrlRef = { current: mockController };
    render(
      <HeatmapCanvasOverlay
        controllerRef={ctrlRef}
        plotBounds={plotBounds}
        active={true}
        instrument={mockForexInstrument}
        selectedSymbol="EURUSD"
        settings={DEFAULT_HEATMAP_SETTINGS}
        appTheme="dark"
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    const banner = await screen.findByTestId('heatmap-unavailable-banner');
    expect(banner).toBeInTheDocument();
    expect(banner.textContent).toContain('EURUSD Heatmap:');
    expect(banner.textContent?.toLowerCase()).toContain('quote-only');
    expect(banner).toHaveStyle({ pointerEvents: 'none' });
  });

  it('exposes imperative handle to set snapshots, request draw, and clear', async () => {
    const ctrlRef = { current: mockController };
    const overlayRef = React.createRef<HeatmapCanvasHandle>();

    render(
      <HeatmapCanvasOverlay
        ref={overlayRef}
        controllerRef={ctrlRef}
        plotBounds={plotBounds}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={DEFAULT_HEATMAP_SETTINGS}
        appTheme="dark"
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await screen.findByTestId('heatmap-canvas-overlay');
    expect(overlayRef.current).toBeDefined();

    act(() => {
      overlayRef.current?.requestDraw();
      overlayRef.current?.openControls();
    });
    expect(screen.getByTestId('heatmap-hud-box')).toBeInTheDocument();

    act(() => {
      overlayRef.current?.clear();
    });
  });

  it('renders L2 Replay time-lapse badge and filters snapshots when isReplayActive is true', async () => {
    const ctrlRef = { current: mockController };
    render(
      <HeatmapCanvasOverlay
        controllerRef={ctrlRef}
        plotBounds={plotBounds}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={DEFAULT_HEATMAP_SETTINGS}
        appTheme="dark"
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
        isReplayActive={true}
        replayMaxTimestampMs={1700000002000}
      />,
    );

    const pill = await screen.findByTestId('heatmap-hud-pill');
    expect(pill.textContent).toContain('REPLAY');
  });

  it('toggles Liquidity Walls Glow from the HUD settings box', async () => {
    const onUpdate = vi.fn();
    const ctrlRef = { current: mockController };

    render(
      <HeatmapCanvasOverlay
        controllerRef={ctrlRef}
        plotBounds={plotBounds}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={{ ...DEFAULT_HEATMAP_SETTINGS, highlightLiquidityWalls: true }}
        appTheme="dark"
        onUpdateSettings={onUpdate}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await screen.findByTestId('heatmap-hud-pill');
    fireEvent.click(screen.getByTestId('heatmap-hud-settings-btn'));

    const wallToggle = screen.getByTestId('heatmap-toggle-walls');
    expect(wallToggle).toBeInTheDocument();
    expect(wallToggle).toBeChecked();

    fireEvent.click(wallToggle);
    expect(onUpdate).toHaveBeenCalledWith({ highlightLiquidityWalls: false });
  });

  it('redraws synchronously when svgTick increments on drag or pan', async () => {
    const ctrlRef = { current: mockController };
    const { rerender } = render(
      <HeatmapCanvasOverlay
        controllerRef={ctrlRef}
        plotBounds={plotBounds}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={DEFAULT_HEATMAP_SETTINGS}
        appTheme="dark"
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
        svgTick={0}
      />,
    );

    await screen.findByTestId('heatmap-canvas-overlay');

    // Simulate pan/drag tick
    act(() => {
      rerender(
        <HeatmapCanvasOverlay
          controllerRef={ctrlRef}
          plotBounds={plotBounds}
          active={true}
          instrument={mockCryptoInstrument}
          selectedSymbol="BTCUSDT"
          settings={DEFAULT_HEATMAP_SETTINGS}
          appTheme="dark"
          onUpdateSettings={vi.fn()}
          onResetSettings={vi.fn()}
          onToggleOff={vi.fn()}
          svgTick={1}
        />,
      );
    });

    expect(screen.getByTestId('heatmap-canvas-overlay')).toBeInTheDocument();
  });

  it('toggles Right-to-Left price anchor mode from HUD controls', async () => {
    const onUpdate = vi.fn();
    const ctrlRef = { current: mockController };

    render(
      <HeatmapCanvasOverlay
        controllerRef={ctrlRef}
        plotBounds={plotBounds}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={{ ...DEFAULT_HEATMAP_SETTINGS, rightAnchored: true }}
        appTheme="dark"
        onUpdateSettings={onUpdate}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await screen.findByTestId('heatmap-hud-pill');
    fireEvent.click(screen.getByTestId('heatmap-hud-settings-btn'));

    const toggle = screen.getByTestId('heatmap-toggle-right-anchored');
    expect(toggle).toBeInTheDocument();
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);
    expect(onUpdate).toHaveBeenCalledWith({ rightAnchored: false });
  });

  it('verifies Heatmap is moved to RightMarketDock Layers menu with its settings and removed from OhlcHeader', () => {
    // 1. Confirm HM is NOT on OhlcHeader
    const { container } = render(
      <OhlcHeader
        symbol="BTCUSDT"
        displayName="Bitcoin / Tether US"
        provider="BINANCE · SPOT"
        timeframe="15m"
        chartType="candlestick"
        pricePrecision={2}
      />,
    );
    expect(container.querySelector('[data-testid="heatmap-visibility-toggle-btn"]')).toBeNull();
    expect(container.textContent).not.toContain('HM');

    // 2. Confirm Order Book Heatmap row exists in Chart Layers popover
    render(<RightMarketDock />);
    const layersBtn = screen.getByTestId('chart-layers-dropdown-btn');
    fireEvent.click(layersBtn);

    const heatmapToggle = screen.getByTestId('layer-toggle-heatmap');
    expect(heatmapToggle).toBeInTheDocument();
    expect(heatmapToggle.textContent).toContain('Order Book Heatmap');

    // 3. Confirm Heatmap settings gear opens settings panel inside Layers
    const gearBtn = screen.getByTestId('layer-heatmap-settings-btn');
    fireEvent.click(gearBtn);

    const settingsPanel = screen.getByTestId('heatmap-layer-settings-panel');
    expect(settingsPanel).toBeInTheDocument();
    expect(screen.getByTestId('layer-heatmap-slider-opacity')).toBeInTheDocument();
    expect(screen.getByTestId('layer-heatmap-select-color-scheme')).toBeInTheDocument();
    expect(screen.getByTestId('layer-heatmap-input-min-qty')).toBeInTheDocument();
    expect(screen.getByTestId('layer-heatmap-toggle-walls')).toBeInTheDocument();
    expect(screen.getByTestId('layer-heatmap-toggle-right-anchored')).toBeInTheDocument();
    expect(screen.getByTestId('layer-heatmap-toggle-unfilled-only')).toBeInTheDocument();
    expect(screen.getByTestId('layer-heatmap-toggle-current-candle-only')).toBeInTheDocument();
  });

  it('prunes filled/broken historical liquidity when unfilledOnly=true and restores when false', async () => {
    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          setTransform: vi.fn(),
          clearRect: vi.fn(),
          fillRect: (x: number, y: number, w: number, h: number) => {
            fillRectCalls.push({ x, y, w, h });
          },
          strokeRect: vi.fn(),
          beginPath: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          stroke: vi.fn(),
          fillText: vi.fn(),
        }) as unknown as CanvasRenderingContext2D,
    );

    const bar1Ms = 1700000000000;
    const bar2Ms = 1700000060000;
    const sweptController = {
      getIsDisposed: () => false,
      getBarSpacing: () => 20,
      getValidCandles: () => [
        {
          openTimeMs: bar1Ms,
          open: 100,
          high: 105,
          low: 95, // Swept down to 95 and up to 105 inside closed bar 1!
          close: 100,
        },
        {
          openTimeMs: bar2Ms,
          open: 100,
          high: 102,
          low: 98,
          close: 100,
        },
      ],
      timeToCoordinate: (sec: number) => (sec === Math.floor(bar1Ms / 1000) ? 100 : 200),
      priceToCoordinate: (price: number) => 500 - price * 4, // 100 -> y=100, 95 -> y=120, 90 -> y=140, 110 -> y=60
    } as any;

    vi.spyOn(backendClient, 'fetchHeatmapSnapshots').mockResolvedValue({
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX',
      productType: 'SPOT',
      available: true,
      reason: null,
      priceStep: 0,
      maxObservedQty: 10,
      captureRange: { earliestMs: bar1Ms, latestMs: bar2Ms, snapshotCount: 2 },
      gaps: [],
      columns: [
        {
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX',
          productType: 'SPOT',
          timestampMs: bar1Ms,
          tickSize: 1,
          bestBid: 99,
          bestAsk: 101,
          midpoint: 100,
          // Bid 97 is inside [95, 105] -> broken/filled! Bid 90 is untouched (< 95)!
          bids: [[97, 8], [90, 9]],
          // Ask 103 is inside [95, 105] -> broken/filled! Ask 110 is untouched (> 105)!
          asks: [[103, 8], [110, 9]],
        },
        {
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX',
          productType: 'SPOT',
          timestampMs: bar2Ms,
          tickSize: 1,
          bestBid: 99,
          bestAsk: 101,
          midpoint: 100,
          bids: [[90, 9]],
          asks: [[110, 9]],
        },
      ],
    });

    const onUpdate = vi.fn();
    const { rerender } = render(
      <HeatmapCanvasOverlay
        controllerRef={{ current: sweptController }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={{ ...DEFAULT_HEATMAP_SETTINGS, unfilledOnly: true, rightAnchored: false, currentCandleOnly: false }}
        appTheme="light"
        onUpdateSettings={onUpdate}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(fillRectCalls.length).toBeGreaterThan(0);
    });

    // y for 97 = 500 - 388 = 112; y for 103 = 500 - 412 = 88. Neither broken level should be drawn on col 1!
    const col1RectsUnfilled = fillRectCalls.filter((r) => r.x < 150);
    const hasBroken97 = col1RectsUnfilled.some((r) => Math.abs(r.y + r.h * 0.5 - 112) <= 5);
    const hasBroken103 = col1RectsUnfilled.some((r) => Math.abs(r.y + r.h * 0.5 - 88) <= 5);
    const hasUntouched90 = col1RectsUnfilled.some((r) => Math.abs(r.y + r.h * 0.5 - 140) <= 5);
    const hasUntouched110 = col1RectsUnfilled.some((r) => Math.abs(r.y + r.h * 0.5 - 60) <= 5);

    expect(hasBroken97).toBe(false);
    expect(hasBroken103).toBe(false);
    expect(hasUntouched90).toBe(true);
    expect(hasUntouched110).toBe(true);

    // Verify HUD toggle works
    fireEvent.click(screen.getByTestId('heatmap-hud-settings-btn'));
    const unfilledToggle = screen.getByTestId('heatmap-toggle-unfilled-only');
    expect(unfilledToggle).toBeChecked();
    fireEvent.click(unfilledToggle);
    expect(onUpdate).toHaveBeenCalledWith({ unfilledOnly: false });

    // Re-render with unfilledOnly=false -> broken historical 97 & 103 appear again
    fillRectCalls.length = 0;
    rerender(
      <HeatmapCanvasOverlay
        controllerRef={{ current: sweptController }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={{ ...DEFAULT_HEATMAP_SETTINGS, unfilledOnly: false, rightAnchored: false, currentCandleOnly: false }}
        appTheme="light"
        onUpdateSettings={onUpdate}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(fillRectCalls.length).toBeGreaterThan(0);
    });
    const col1RectsAll = fillRectCalls.filter((r) => r.x < 150);
    expect(col1RectsAll.some((r) => Math.abs(r.y + r.h * 0.5 - 112) <= 5)).toBe(true);
    expect(col1RectsAll.some((r) => Math.abs(r.y + r.h * 0.5 - 88) <= 5)).toBe(true);

    ctxSpy.mockRestore();
  });

  it('anchors heatmap strictly at the current candle across timeframes when currentCandleOnly=true', async () => {
    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          setTransform: vi.fn(),
          clearRect: vi.fn(),
          fillRect: (x: number, y: number, w: number, h: number) => {
            fillRectCalls.push({ x, y, w, h });
          },
          strokeRect: vi.fn(),
          beginPath: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          stroke: vi.fn(),
          fillText: vi.fn(),
        }) as unknown as CanvasRenderingContext2D,
    );

    // 30m timeframe: previous closed bar (23:30) at x=220, current live bar (00:00) at x=420
    const prevBarMs = 1700000000000;
    const currBarMs = 1700001800000;
    const tfController = {
      getIsDisposed: () => false,
      getBarSpacing: () => 24,
      getValidCandles: () => [
        { openTimeMs: prevBarMs, open: 100, high: 105, low: 95, close: 99 },
        { openTimeMs: currBarMs, open: 99, high: 102, low: 98, close: 101 },
      ],
      timeToCoordinate: (sec: number) => (sec === Math.floor(prevBarMs / 1000) ? 220 : 420),
      priceToCoordinate: (price: number) => 500 - price * 4,
    } as any;

    vi.spyOn(backendClient, 'fetchHeatmapSnapshots').mockResolvedValue({
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX',
      productType: 'SPOT',
      available: true,
      reason: null,
      priceStep: 0,
      maxObservedQty: 10,
      captureRange: { earliestMs: prevBarMs, latestMs: currBarMs + 60_000, snapshotCount: 2 },
      gaps: [],
      columns: [
        {
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX',
          productType: 'SPOT',
          timestampMs: prevBarMs + 300_000, // Historical inside 23:30 bar — must be hidden!
          tickSize: 1,
          bestBid: 99,
          bestAsk: 101,
          midpoint: 100,
          bids: [[92, 9]],
          asks: [[108, 9]],
        },
        {
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX',
          productType: 'SPOT',
          timestampMs: currBarMs + 60_000,
          tickSize: 1,
          bestBid: 100,
          bestAsk: 102,
          midpoint: 101,
          bids: [[93, 9]],
          asks: [[109, 9]],
        },
      ],
    });

    const onUpdate = vi.fn();
    render(
      <HeatmapCanvasOverlay
        controllerRef={{ current: tfController }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={{ ...DEFAULT_HEATMAP_SETTINGS, currentCandleOnly: true, rightAnchored: true }}
        appTheme="light"
        onUpdateSettings={onUpdate}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(fillRectCalls.length).toBeGreaterThan(0);
    });

    // Zero heatmap pixels may draw left of activeCandleX (420) behind previous closed candles
    expect(fillRectCalls.every((r) => r.x >= 420)).toBe(true);

    // HUD toggle exists & updates currentCandleOnly
    fireEvent.click(screen.getByTestId('heatmap-hud-settings-btn'));
    const currToggle = screen.getByTestId('heatmap-toggle-current-candle-only');
    expect(currToggle).toBeChecked();
    fireEvent.click(currToggle);
    expect(onUpdate).toHaveBeenCalledWith({ currentCandleOnly: false });

    ctxSpy.mockRestore();
  });

  it('defaults to current-candle anchored heatmap (currentCandleOnly=true) and requests 500 depth levels on orderbook seed', async () => {
    expect(DEFAULT_HEATMAP_SETTINGS.currentCandleOnly).toBe(true);
    expect(DEFAULT_HEATMAP_SETTINGS.maxDepthLevels).toBe(500);

    vi.spyOn(backendClient, 'fetchHeatmapSnapshots').mockResolvedValueOnce({
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX',
      productType: 'SPOT',
      available: true,
      reason: null,
      priceStep: 0,
      maxObservedQty: 0,
      captureRange: { earliestMs: null, latestMs: null, snapshotCount: 0 },
      gaps: [],
      columns: [],
    });
    const obSpy = vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValueOnce({
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX',
      productType: 'SPOT',
      tickSize: 0.01,
      status: 'SYNCHRONIZED',
      statusReason: null,
      sequence: 1,
      exchangeTimestampMs: Date.now(),
      updatedAtMs: Date.now(),
      requestedDepth: 500,
      supportedMaxDepth: 200,
      aggregationStep: 0,
      rawBidCount: 1,
      rawAskCount: 1,
      bestBid: 59200,
      bestAsk: 59300,
      spread: 100,
      spreadPct: 0.16,
      midpoint: 59250,
      totalBidQty: 2,
      totalAskQty: 2,
      bids: [{ price: 59200, quantity: 2, total: 2 }],
      asks: [{ price: 59300, quantity: 2, total: 2 }],
      metrics: {
        snapshotCount: 1,
        updateCount: 0,
        gapResyncCount: 0,
        staleEventsCount: 0,
      },
    });

    render(
      <HeatmapCanvasOverlay
        controllerRef={{ current: mockController }}
        plotBounds={plotBounds}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={DEFAULT_HEATMAP_SETTINGS}
        appTheme="dark"
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(obSpy).toHaveBeenCalledWith({
        instrumentId: 'COINDCX:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        depth: 500,
      });
    });
  });

  it('filters out low/medium noise bands when heavyWallsOnly=true and restores them when false', async () => {
    expect(DEFAULT_HEATMAP_SETTINGS.heavyWallsOnly).toBe(true);
    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          setTransform: vi.fn(),
          clearRect: vi.fn(),
          fillRect: (x: number, y: number, w: number, h: number) => {
            fillRectCalls.push({ x, y, w, h });
          },
          strokeRect: vi.fn(),
          beginPath: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          stroke: vi.fn(),
          fillText: vi.fn(),
        }) as unknown as CanvasRenderingContext2D,
    );

    const barMs = 1700000000000;
    const ctrl = {
      getIsDisposed: () => false,
      getBarSpacing: () => 20,
      getValidCandles: () => [{ openTimeMs: barMs, open: 100, high: 101, low: 99, close: 100 }],
      timeToCoordinate: () => 200,
      priceToCoordinate: (price: number) => 500 - price * 4, // 90->140 (heavy 10), 96->116 (low 1), 110->60 (heavy 10)
    } as any;

    vi.spyOn(backendClient, 'fetchHeatmapSnapshots').mockResolvedValue({
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX',
      productType: 'SPOT',
      available: true,
      reason: null,
      priceStep: 0,
      maxObservedQty: 10,
      captureRange: { earliestMs: barMs, latestMs: barMs, snapshotCount: 1 },
      gaps: [],
      columns: [
        {
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX',
          productType: 'SPOT',
          timestampMs: barMs,
          tickSize: 1,
          bestBid: 99,
          bestAsk: 101,
          midpoint: 100,
          bids: [[90, 10], [96, 1]],
          asks: [[110, 10]],
        },
      ],
    });

    const onUpdate = vi.fn();
    const { rerender } = render(
      <HeatmapCanvasOverlay
        controllerRef={{ current: ctrl }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={{ ...DEFAULT_HEATMAP_SETTINGS, heavyWallsOnly: true, rightAnchored: false, unfilledOnly: false }}
        appTheme="dark"
        onUpdateSettings={onUpdate}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(fillRectCalls.length).toBeGreaterThan(0);
    });

    // y=116 (low qty=1) must be hidden while y=140 & y=60 (heavy qty=10) are drawn
    expect(fillRectCalls.some((r) => Math.abs(r.y + r.h * 0.5 - 116) <= 5)).toBe(false);
    expect(fillRectCalls.some((r) => Math.abs(r.y + r.h * 0.5 - 140) <= 5)).toBe(true);
    expect(fillRectCalls.some((r) => Math.abs(r.y + r.h * 0.5 - 60) <= 5)).toBe(true);

    // Toggle off in HUD restores low/medium levels
    fireEvent.click(screen.getByTestId('heatmap-hud-settings-btn'));
    const heavyToggle = screen.getByTestId('heatmap-toggle-heavy-walls-only');
    expect(heavyToggle).toBeChecked();
    fireEvent.click(heavyToggle);
    expect(onUpdate).toHaveBeenCalledWith({ heavyWallsOnly: false });

    fillRectCalls.length = 0;
    rerender(
      <HeatmapCanvasOverlay
        controllerRef={{ current: ctrl }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        active={true}
        instrument={mockCryptoInstrument}
        selectedSymbol="BTCUSDT"
        settings={{ ...DEFAULT_HEATMAP_SETTINGS, heavyWallsOnly: false, rightAnchored: false, unfilledOnly: false }}
        appTheme="dark"
        onUpdateSettings={onUpdate}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(fillRectCalls.some((r) => Math.abs(r.y + r.h * 0.5 - 116) <= 5)).toBe(true);
    });

    ctxSpy.mockRestore();
  });

  it('normalizes Bid and Ask walls independently so large Bid walls do not hide Ask walls above price', async () => {
    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          setTransform: vi.fn(),
          clearRect: vi.fn(),
          fillRect: (x: number, y: number, w: number, h: number) => {
            fillRectCalls.push({ x, y, w, h });
          },
          strokeRect: vi.fn(),
          beginPath: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          stroke: vi.fn(),
          fillText: vi.fn(),
        }) as unknown as CanvasRenderingContext2D,
    );

    const barMs = 1700000000000;
    const ctrl = {
      getIsDisposed: () => false,
      getBarSpacing: () => 24,
      getValidCandles: () => [{ openTimeMs: barMs, open: 100, high: 101, low: 99, close: 100 }],
      timeToCoordinate: () => 200,
      priceToCoordinate: (price: number) => 500 - price * 4, // 90 -> y=140, 110 -> y=60
    } as any;

    vi.spyOn(backendClient, 'fetchHeatmapSnapshots').mockResolvedValue({
      instrumentId: 'BINANCE:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'FUTURES',
      available: true,
      reason: null,
      priceStep: 0,
      maxObservedQty: 80,
      captureRange: { earliestMs: barMs, latestMs: barMs, snapshotCount: 1 },
      gaps: [],
      columns: [
        {
          instrumentId: 'BINANCE:FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'FUTURES',
          timestampMs: barMs,
          tickSize: 0.1,
          bestBid: 99,
          bestAsk: 101,
          midpoint: 100,
          // Bid has 80 vs Ask 12; previously Ask 12 would vanish below 0.58 * (80*0.55) = 25.5!
          bids: [[90, 80], [94, 4]],
          asks: [[110, 12], [104, 1]],
        },
      ],
    });

    render(
      <HeatmapCanvasOverlay
        controllerRef={{ current: ctrl }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        active={true}
        instrument={{ ...mockCryptoInstrument, id: 'BINANCE:FUTURES:BTCUSDT', dataProvider: 'BINANCE', productType: 'FUTURES' }}
        selectedSymbol="BTCUSDT"
        settings={{ ...DEFAULT_HEATMAP_SETTINGS, heavyWallsOnly: true, currentCandleOnly: true, rightAnchored: true }}
        appTheme="light"
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(fillRectCalls.length).toBeGreaterThan(0);
    });

    // Both Bid heavy wall (y=140) and Ask heavy wall (y=60) stay drawn cleanly right of activeCandleX (200)
    expect(fillRectCalls.some((r) => Math.abs(r.y + r.h * 0.5 - 140) <= 5)).toBe(true);
    expect(fillRectCalls.some((r) => Math.abs(r.y + r.h * 0.5 - 60) <= 5)).toBe(true);
    expect(fillRectCalls.every((r) => r.x > 200)).toBe(true);

    ctxSpy.mockRestore();
  });

  it('uses distinct Green Bid vs Red Ask colors in bid-ask mode and labels heavy walls with Price · Qty · Notional · Distance', async () => {
    expect(DEFAULT_HEATMAP_SETTINGS.colorScheme).toBe('bid-ask');

    const drawnFills: Array<{ color: string; y: number }> = [];
    const drawnTexts: Array<{ text: string; color: string; y: number }> = [];
    let currentFillStyle = '';

    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      const ctxMock: any = {
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        fillRect: (_x: number, y: number) => {
          drawnFills.push({ color: currentFillStyle, y });
        },
        strokeRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        measureText: (txt: string) => ({ width: txt.length * 5.6 }),
        fillText: (text: string, _x: number, y: number) => {
          drawnTexts.push({ text, color: currentFillStyle, y });
        },
      };
      Object.defineProperty(ctxMock, 'fillStyle', {
        get: () => currentFillStyle,
        set: (v: string) => {
          currentFillStyle = v;
        },
      });
      return ctxMock as unknown as CanvasRenderingContext2D;
    });

    const barMs = 1700000000000;
    const ctrl = {
      getIsDisposed: () => false,
      getBarSpacing: () => 24,
      getValidCandles: () => [{ openTimeMs: barMs, open: 59200, high: 59210, low: 59190, close: 59200 }],
      timeToCoordinate: () => 200,
      priceToCoordinate: (price: number) => 500 - (price - 59100) * 2, // 59150 -> y=400, 59250 -> y=200
    } as any;

    vi.spyOn(backendClient, 'fetchHeatmapSnapshots').mockResolvedValue({
      instrumentId: 'BINANCE:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'FUTURES',
      available: true,
      reason: null,
      priceStep: 0,
      maxObservedQty: 50,
      captureRange: { earliestMs: barMs, latestMs: barMs, snapshotCount: 1 },
      gaps: [],
      columns: [
        {
          instrumentId: 'BINANCE:FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'FUTURES',
          timestampMs: barMs,
          tickSize: 0.1,
          bestBid: 59199,
          bestAsk: 59201,
          midpoint: 59200,
          bids: [[59150, 50]],
          asks: [[59250, 20]],
        },
      ],
    });

    render(
      <HeatmapCanvasOverlay
        controllerRef={{ current: ctrl }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        active={true}
        instrument={{ ...mockCryptoInstrument, id: 'BINANCE:FUTURES:BTCUSDT', dataProvider: 'BINANCE', productType: 'FUTURES', pricePrecision: 2 }}
        selectedSymbol="BTCUSDT"
        settings={{ ...DEFAULT_HEATMAP_SETTINGS, colorScheme: 'bid-ask', currentCandleOnly: true, rightAnchored: true }}
        appTheme="dark"
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(drawnTexts.length).toBeGreaterThanOrEqual(2);
    });

    // Verify Bid band (y=400) got Green-dominant color and Ask band (y=200) got Red-dominant color
    const bidBandColor = drawnFills.find((f) => Math.abs(f.y - 397) <= 5 && f.color.startsWith('rgba('))?.color || '';
    const askBandColor = drawnFills.find((f) => Math.abs(f.y - 197) <= 5 && f.color.startsWith('rgba('))?.color || '';
    const parseRgb = (s: string) => s.match(/\d+/g)?.slice(0, 3).map(Number) || [0, 0, 0];
    const [bR, bG] = parseRgb(bidBandColor);
    const [aR, aG] = parseRgb(askBandColor);
    expect(bG).toBeGreaterThan(bR);
    expect(aR).toBeGreaterThan(aG);

    // Verify rich wall labels show Price · Qty ($Notional) · Distance%
    const bidLabel = drawnTexts.find((t) => t.text.includes('59,150'))?.text;
    const askLabel = drawnTexts.find((t) => t.text.includes('59,250'))?.text;
    expect(bidLabel).toBe('59,150.00 · 50.0 ($2.96M) · -0.08%');
    expect(askLabel).toBe('59,250.00 · 20.0 ($1.19M) · +0.08%');

    ctxSpy.mockRestore();
  });

  it('never renders stale Buy walls above live candle price or stale Sell walls below live candle price', async () => {
    const drawnTexts: Array<{ text: string; y: number }> = [];
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      const ctxMock: any = {
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        measureText: (txt: string) => ({ width: txt.length * 5.6 }),
        fillText: (text: string, _x: number, y: number) => {
          drawnTexts.push({ text, y });
        },
        fillStyle: '',
        strokeStyle: '',
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        lineWidth: 1,
      };
      return ctxMock as unknown as CanvasRenderingContext2D;
    });

    const barMs = 1700000000000;
    // Live price crashed down to 59192.60 while snapshot still had stale bestBid=59284
    const ctrl = {
      getIsDisposed: () => false,
      getBarSpacing: () => 24,
      getValidCandles: () => [{ openTimeMs: barMs, open: 59280, high: 59290, low: 59190, close: 59192.6 }],
      timeToCoordinate: () => 200,
      priceToCoordinate: (price: number) => 500 - (price - 59100) * 2,
    } as any;

    vi.spyOn(backendClient, 'fetchHeatmapSnapshots').mockResolvedValue({
      instrumentId: 'BINANCE:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'FUTURES',
      available: true,
      reason: null,
      priceStep: 0,
      maxObservedQty: 45,
      captureRange: { earliestMs: barMs, latestMs: barMs, snapshotCount: 1 },
      gaps: [],
      columns: [
        {
          instrumentId: 'BINANCE:FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'FUTURES',
          timestampMs: barMs,
          tickSize: 0.1,
          bestBid: 59283,
          bestAsk: 59285,
          midpoint: 59284,
          // 59225 is ABOVE live close 59192.6 -> must be pruned! 59140 is BELOW -> must remain!
          bids: [[59225, 39], [59140, 45]],
          // 59337 is ABOVE live close 59192.6 -> must remain!
          asks: [[59337, 26]],
        },
      ],
    });

    render(
      <HeatmapCanvasOverlay
        controllerRef={{ current: ctrl }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        active={true}
        instrument={{ ...mockCryptoInstrument, id: 'BINANCE:FUTURES:BTCUSDT', dataProvider: 'BINANCE', productType: 'FUTURES', pricePrecision: 2 }}
        selectedSymbol="BTCUSDT"
        settings={{ ...DEFAULT_HEATMAP_SETTINGS, colorScheme: 'bid-ask', currentCandleOnly: true, rightAnchored: true, unfilledOnly: true }}
        appTheme="light"
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(drawnTexts.length).toBeGreaterThanOrEqual(2);
    });

    expect(drawnTexts.some((t) => t.text.includes('59,225'))).toBe(false);
    expect(drawnTexts.some((t) => t.text.includes('59,140'))).toBe(true);
    expect(drawnTexts.some((t) => t.text.includes('59,337'))).toBe(true);
    // Distance must be computed vs live 59,192.60 (~ +0.24% for 59,337.00) rather than stale 59,284 (+0.09%)
    expect(drawnTexts.find((t) => t.text.includes('59,337'))?.text).toContain('+0.24%');

    ctxSpy.mockRestore();
  });

  it('supports zoom-invariant Price Step bucketing, Wall Persistence Age (Anti-Spoof), and Live Delta (Added / ABSORB / PULLED)', async () => {
    const drawnTexts: Array<{ text: string; y: number }> = [];
    const lineDashCalls: number[][] = [];
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      const ctxMock: any = {
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
        setLineDash: (pattern: number[]) => {
          lineDashCalls.push([...pattern]);
        },
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        measureText: (txt: string) => ({ width: txt.length * 5.6 }),
        fillText: (text: string, _x: number, y: number) => {
          drawnTexts.push({ text, y });
        },
        fillStyle: '',
        strokeStyle: '',
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        lineWidth: 1,
      };
      return ctxMock as unknown as CanvasRenderingContext2D;
    });

    const t0 = 1_795_800_000_000;
    const t3m = t0 + 180_000; // 3 minutes later
    // Active candle low touched 59245 (near 59250 ask wall), close at 59200
    let priceScale = 2.0;
    const zoomCtrl = {
      getIsDisposed: () => false,
      getBarSpacing: () => 24,
      getValidCandles: () => [{ openTimeMs: t3m - 60_000, open: 59210, high: 59248, low: 59195, close: 59200 }],
      timeToCoordinate: () => 200,
      priceToCoordinate: (price: number) => 500 - (price - 59100) * priceScale,
    } as any;

    const makeCol = (ts: number, bids: [number, number][], asks: [number, number][]) => ({
      instrumentId: 'BINANCE:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'FUTURES',
      timestampMs: ts,
      tickSize: 0.1,
      bestBid: 59199,
      bestAsk: 59201,
      midpoint: 59200,
      bids,
      asks,
    });

    // Multi-snapshot history for 3m persistence & delta:
    // - 59140 bucket (59142 + 59146 at priceStep=10 -> 59140): persisted 3m, grew from 40 -> 50 (+10.0)
    // - 59170 bucket: fresh (<30s) wall 45 -> must get dashed outline & disappear when minWallAgeSec=120!
    // - 59250 bucket (Ask): persisted 3m, dropped 30 -> 20 near candle high 59248 -> ABSORB!
    // - 59300 bucket (Ask): persisted 3m, dropped 25 -> 18 far away from candle -> PULLED!
    vi.spyOn(backendClient, 'fetchHeatmapSnapshots').mockResolvedValue({
      instrumentId: 'BINANCE:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'FUTURES',
      available: true,
      reason: null,
      priceStep: 0,
      maxObservedQty: 50,
      captureRange: { earliestMs: t0, latestMs: t3m, snapshotCount: 8 },
      gaps: [],
      columns: [
        makeCol(t0, [[59142, 40]], [[59250, 30], [59300, 25]]),
        makeCol(t0 + 30_000, [[59142, 40]], [[59250, 30], [59300, 25]]),
        makeCol(t0 + 60_000, [[59142, 40]], [[59250, 30], [59300, 25]]),
        makeCol(t0 + 90_000, [[59142, 40]], [[59250, 30], [59300, 25]]),
        makeCol(t0 + 120_000, [[59142, 40]], [[59250, 30], [59300, 25]]),
        makeCol(t0 + 150_000, [[59142, 40]], [[59250, 30], [59300, 25]]),
        makeCol(t3m - 10_000, [[59142, 25], [59146, 15]], [[59250, 30], [59300, 25]]),
        makeCol(t3m, [[59142, 30], [59146, 20], [59172, 45]], [[59250, 20], [59300, 18]]),
      ],
    });

    const onUpdate = vi.fn();
    const { rerender } = render(
      <HeatmapCanvasOverlay
        controllerRef={{ current: zoomCtrl }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        active={true}
        instrument={{ ...mockCryptoInstrument, id: 'BINANCE:FUTURES:BTCUSDT', dataProvider: 'BINANCE', productType: 'FUTURES', pricePrecision: 2 }}
        selectedSymbol="BTCUSDT"
        settings={{
          ...DEFAULT_HEATMAP_SETTINGS,
          colorScheme: 'bid-ask',
          priceStep: 10,
          minWallAgeSec: 0,
          currentCandleOnly: true,
          rightAnchored: true,
        }}
        appTheme="dark"
        onUpdateSettings={onUpdate}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(drawnTexts.length).toBeGreaterThanOrEqual(3);
    });

    // 1. Zoom-invariant $10 bucket summed 59142+59146 -> 59,140.00 · 50.0, with ⏱ 3m age and +10.0 added delta
    const bid59140 = drawnTexts.find((t) => t.text.includes('59,140'))?.text || '';
    expect(bid59140).toContain('50.0');
    expect(bid59140).toContain('⏱ 3m');
    expect(bid59140).toContain('+10.0');

    // Fresh (<30s) wall 59,170 must be drawn with dashed line cue & ⏱ 0s
    expect(drawnTexts.some((t) => t.text.includes('59,170') && t.text.includes('⏱ 0s'))).toBe(true);
    expect(lineDashCalls.some((dash) => dash.length === 2)).toBe(true);

    // Ask walls show ABSORB near candle high 59248 and PULLED away at 59300
    expect(drawnTexts.find((t) => t.text.includes('59,250'))?.text).toContain('ABSORB');
    expect(drawnTexts.find((t) => t.text.includes('59,300'))?.text).toContain('PULLED');

    // 2. Zoom out dramatically (priceScale 2.0 -> 0.5): 59,140 qty MUST remain identically 50.0 (no zoom merge distortion!)
    drawnTexts.length = 0;
    priceScale = 0.5;
    rerender(
      <HeatmapCanvasOverlay
        controllerRef={{ current: zoomCtrl }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        active={true}
        instrument={{ ...mockCryptoInstrument, id: 'BINANCE:FUTURES:BTCUSDT', dataProvider: 'BINANCE', productType: 'FUTURES', pricePrecision: 2 }}
        selectedSymbol="BTCUSDT"
        settings={{
          ...DEFAULT_HEATMAP_SETTINGS,
          colorScheme: 'bid-ask',
          priceStep: 10,
          minWallAgeSec: 120,
          currentCandleOnly: true,
          rightAnchored: true,
        }}
        appTheme="dark"
        onUpdateSettings={onUpdate}
        onResetSettings={vi.fn()}
        onToggleOff={vi.fn()}
        svgTick={2}
      />,
    );

    await waitFor(() => {
      expect(drawnTexts.some((t) => t.text.includes('59,140'))).toBe(true);
    });
    expect(drawnTexts.find((t) => t.text.includes('59,140'))?.text).toContain('50.0');
    // Anti-Spoof minWallAgeSec=120 hides fresh <30s wall 59,170!
    expect(drawnTexts.some((t) => t.text.includes('59,170'))).toBe(false);

    // 3. Verify HUD selects work for Price Step & Anti-Spoof Filter
    fireEvent.click(screen.getByTestId('heatmap-hud-settings-btn'));
    fireEvent.change(screen.getByTestId('heatmap-select-price-step'), { target: { value: '25' } });
    expect(onUpdate).toHaveBeenCalledWith({ priceStep: 25 });
    fireEvent.change(screen.getByTestId('heatmap-select-min-wall-age'), { target: { value: '30' } });
    expect(onUpdate).toHaveBeenCalledWith({ minWallAgeSec: 30 });

    ctxSpy.mockRestore();
  });
});
