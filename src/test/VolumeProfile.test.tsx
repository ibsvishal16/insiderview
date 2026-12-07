import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import {
  computeDevelopingPocPath,
  computeNakedPocLevels,
  computeVolumeProfile,
  formatVolumeProfileVolume,
  type VolumeProfileResult,
} from '../chart-engine/volume-profile';
import {
  VolumeProfileCanvasOverlay,
  type VolumeProfileCanvasHandle,
} from '../components/chart/VolumeProfileCanvasOverlay';
import { RightMarketDock, computeLayersPopoverTop } from '../components/layout/RightMarketDock';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_VOLUME_PROFILE_SETTINGS,
  DEFAULT_FRVP_SETTINGS,
  DEFAULT_SVP_SETTINGS,
  DEFAULT_PVP_SETTINGS,
  DEFAULT_AVP_SETTINGS,
  DEFAULT_ADP_SETTINGS,
  DEFAULT_FRDP_SETTINGS,
  type CanonicalCandle,
  type Instrument,
  type VolumeProfileSettings,
} from '../types/market';

function makeCandle(data: Partial<CanonicalCandle> & { open: number; high: number; low: number; close: number; volume: number; openTimeMs: number }): CanonicalCandle {
  return {
    symbol: 'BTCUSDT',
    timeframe: '15m',
    source: 'TEST',
    ingestedAt: '2026-11-14T12:00:00Z',
    isComplete: true,
    ...data,
  };
}

describe('Volume Profile Engine (VRVP & FRVP)', () => {
  const sampleBinanceCandles: CanonicalCandle[] = [
    makeCandle({
      openTimeMs: 1700000000000,
      open: 65000,
      high: 65100,
      low: 64900,
      close: 65050,
      volume: 25.5, // Real traded volume
    }),
    makeCandle({
      openTimeMs: 1700000900000,
      open: 65050,
      high: 65300,
      low: 65000,
      close: 65250,
      volume: 45.0, // Real traded volume
    }),
    makeCandle({
      openTimeMs: 1700001800000,
      open: 65250,
      high: 65280,
      low: 65150,
      close: 65180,
      volume: 30.2, // Real traded volume
    }),
  ];

  const sampleForexCandles: CanonicalCandle[] = [
    makeCandle({
      symbol: 'EURUSD',
      openTimeMs: 1700000000000,
      open: 1.0850,
      high: 1.0870,
      low: 1.0840,
      close: 1.0865,
      volume: 0, // Forex OTC quote count / 0
    }),
    makeCandle({
      symbol: 'EURUSD',
      openTimeMs: 1700000900000,
      open: 1.0865,
      high: 1.0890,
      low: 1.0860,
      close: 1.0880,
      volume: 0, // Forex OTC quote count / 0
    }),
  ];

  it('computes Volume Profile for Binance with REAL volume', () => {
    const vp = computeVolumeProfile(sampleBinanceCandles, {
      provider: 'BINANCE',
      productType: 'SPOT',
      rowsCount: 40,
      valueAreaPercent: 70,
    });

    expect(vp).not.toBeNull();
    const result = vp as VolumeProfileResult;
    expect(result.volumeType).toBe('REAL_VOLUME');
    expect(result.sourceLabel).toContain('Binance Real Traded Volume');
    expect(result.rows.length).toBe(40);
    expect(result.totalVolume).toBeCloseTo(25.5 + 45.0 + 30.2, 1);
    expect(result.pocPrice).toBeGreaterThanOrEqual(64900);
    expect(result.pocPrice).toBeLessThanOrEqual(65300);
    expect(result.vahPrice).toBeGreaterThanOrEqual(result.pocPrice);
    expect(result.valPrice).toBeLessThanOrEqual(result.pocPrice);
    expect(result.valueAreaVolume).toBeGreaterThanOrEqual(result.totalVolume * 0.69);

    // Verify POC row has highest volume
    const pocRow = result.rows.find((r) => r.isPoc);
    expect(pocRow).toBeDefined();
    expect(pocRow?.totalVolume).toBe(result.maxRowVolume);
  });

  it('computes Volume Profile for Forex with INTRA-CANDLE derived volume', () => {
    const vp = computeVolumeProfile(sampleForexCandles, {
      provider: 'EXNESS_API',
      productType: 'FOREX',
      pipSize: 0.0001,
      rowsCount: 30,
      valueAreaPercent: 70,
    });

    expect(vp).not.toBeNull();
    const result = vp as VolumeProfileResult;
    expect(result.volumeType).toBe('INTRA_CANDLE_VOLUME');
    expect(result.sourceLabel).toContain('Forex Intra-Candle Derived Volume');
    expect(result.rows.length).toBe(30);
    // Despite 0 exchange volume, intra-candle volume was calculated from price dispersion
    expect(result.totalVolume).toBeGreaterThan(0);
    expect(result.pocPrice).toBeGreaterThanOrEqual(1.0840);
    expect(result.pocPrice).toBeLessThanOrEqual(1.0890);
    expect(result.vahPrice).toBeGreaterThanOrEqual(result.pocPrice);
    expect(result.valPrice).toBeLessThanOrEqual(result.pocPrice);
  });

  it('formats compact volume numbers accurately', () => {
    expect(formatVolumeProfileVolume(1500000000)).toBe('1.50B');
    expect(formatVolumeProfileVolume(45200000)).toBe('45.20M');
    expect(formatVolumeProfileVolume(12500)).toBe('12.5K');
    expect(formatVolumeProfileVolume(350.5)).toBe('350.5');
  });

  it('detects HVN/LVN nodes and B-Shape double distribution with Gaussian smoothing', () => {
    const mk = (openTimeMs: number, open: number, high: number, low: number, close: number, volume: number): CanonicalCandle => ({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs,
      open,
      high,
      low,
      close,
      volume,
      isComplete: true,
      source: 'BINANCE',
      ingestedAt: new Date(openTimeMs).toISOString(),
    });
    // Build bimodal distribution: heavy acceptance at 100..104 AND 120..124, thin air pocket at 110..114
    const baseTime = 1700000000000;
    const candles: CanonicalCandle[] = [];
    for (let i = 0; i < 12; i++) {
      candles.push(mk(baseTime + i * 60_000, 101, 103.5, 100.5, 102.5, 500));
    }
    // Thin fast breakout bar across 104..120
    candles.push(mk(baseTime + 12 * 60_000, 103, 120.5, 103, 120, 40));
    for (let i = 13; i < 25; i++) {
      candles.push(mk(baseTime + i * 60_000, 121, 123.5, 120.5, 122.5, 480));
    }

    const res = computeVolumeProfile(candles, {
      rowsCount: 40,
      smoothingStrength: 3,
      hvnZThreshold: 0.9,
      lvnZThreshold: -0.4,
      provider: 'BINANCE',
    });

    expect(res).not.toBeNull();
    expect(res!.hvnNodes.length).toBeGreaterThanOrEqual(2);
    expect(res!.lvnNodes.length).toBeGreaterThanOrEqual(1);
    expect(res!.profileShape).toBe('B');
    expect(res!.maxSmoothedVolume).toBeGreaterThan(0);
  });

  it('computes Developing POC path and Naked POC mitigation accurately', () => {
    const mk = (openTimeMs: number, open: number, high: number, low: number, close: number, volume: number): CanonicalCandle => ({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs,
      open,
      high,
      low,
      close,
      volume,
      isComplete: true,
      source: 'BINANCE',
      ingestedAt: new Date(openTimeMs).toISOString(),
    });
    const baseTime = 1700000000000;
    const candles: CanonicalCandle[] = [
      mk(baseTime, 100, 102, 99, 101, 100),
      mk(baseTime + 60_000, 101, 103, 100, 102, 100),
      mk(baseTime + 120_000, 108, 112, 107, 110, 900),
      mk(baseTime + 180_000, 110, 113, 109, 111, 900),
    ];

    const dPoc = computeDevelopingPocPath(candles, { rowSize: 30 });
    expect(dPoc.length).toBeGreaterThanOrEqual(2);
    expect(dPoc[dPoc.length - 1].pocPrice).toBeGreaterThan(dPoc[0].pocPrice);

    const naked = computeNakedPocLevels(
      [
        { id: 'D1', pocPrice: 100.5, pocVolume: 500, endTimeMs: baseTime + 60_000 }, // never revisited -> naked
        { id: 'D2', pocPrice: 111.0, pocVolume: 900, endTimeMs: baseTime + 120_000 }, // revisited at bar 3 -> mitigated
      ],
      candles,
    );
    expect(naked).toHaveLength(2);
    expect(naked[0].mitigated).toBe(false);
    expect(naked[1].mitigated).toBe(true);
    expect(naked[1].mitigatedTimeMs).toBe(baseTime + 180_000);
  });
});

describe('Volume Profile Canvas Overlay & TopToolbar Integration', () => {
  beforeEach(() => {
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    useAppStore.getState().updateVolumeProfileSettings({ enabled: false, placement: 'right' });
  });

  it('toggles Volume Profile ON and OFF from RightMarketDock Layers popover', () => {
    render(<RightMarketDock />);

    // Open Layers popover and expand Volume Profile section
    const layersBtn = screen.getByTestId('chart-layers-dropdown-btn');
    fireEvent.click(layersBtn);
    const vpSectionBtn = screen.getByTestId('layers-section-volumeProfile');
    expect(vpSectionBtn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('layer-toggle-volume-profile')).toBeNull();
    fireEvent.click(vpSectionBtn);
    expect(vpSectionBtn).toHaveAttribute('aria-expanded', 'true');

    // Volume Profile toggle button must be present
    const vpToggle = screen.getByTestId('layer-toggle-volume-profile');
    expect(vpToggle).toBeInTheDocument();
    expect(vpToggle.textContent).toContain('Visible Range Volume Profile');

    // Click toggle to enable
    fireEvent.click(vpToggle);
    expect(useAppStore.getState().volumeProfileSettings.enabled).toBe(true);

    // Click toggle again to disable
    fireEvent.click(vpToggle);
    expect(useAppStore.getState().volumeProfileSettings.enabled).toBe(false);

    // Click section header again to collapse Volume Profile back cleanly
    fireEvent.click(vpSectionBtn);
    expect(vpSectionBtn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('layer-toggle-volume-profile')).toBeNull();
  });

  it('centers Chart Layers popover opposite the Layers button and adjusts upward/downward symmetrically as sections expand', () => {
    // 1. Unit geometry check across collapsed -> expanded -> clamped heights
    expect(
      computeLayersPopoverTop({
        anchorCenterY: 450,
        popoverHeight: 240,
        viewportHeight: 800,
      }),
    ).toBe(330); // Centered around 450 ([330..570]) instead of jumping to top 86

    expect(
      computeLayersPopoverTop({
        anchorCenterY: 450,
        popoverHeight: 420,
        viewportHeight: 800,
      }),
    ).toBe(240); // Grew 90px upward and 90px downward around 450 ([240..660])

    expect(
      computeLayersPopoverTop({
        anchorCenterY: 450,
        popoverHeight: 740,
        viewportHeight: 800,
      }),
    ).toBe(76); // Clamped to topSafeMargin when taller than available space

    // 2. DOM integration check in RightMarketDock
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    render(<RightMarketDock />);
    const layersBtn = screen.getByTestId('chart-layers-dropdown-btn');
    vi.spyOn(layersBtn, 'getBoundingClientRect').mockReturnValue({
      x: 1200,
      y: 426,
      top: 426,
      bottom: 474,
      left: 1200,
      right: 1244,
      width: 44,
      height: 48,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.click(layersBtn);
    const popover = screen.getByTestId('chart-layers-popover');

    let currentHeight = 240;
    Object.defineProperty(popover, 'offsetHeight', {
      configurable: true,
      get: () => currentHeight,
    });
    Object.defineProperty(popover, 'clientHeight', {
      configurable: true,
      get: () => currentHeight - 2,
    });
    Object.defineProperty(popover, 'scrollHeight', {
      configurable: true,
      get: () => currentHeight - 2,
    });

    // Expanding Volume Profile grows popover upward & downward around button center (450)
    currentHeight = 420;
    fireEvent.click(screen.getByTestId('layers-section-volumeProfile'));
    expect(popover.style.top).toBe('240px');

    // Collapsing back re-centers compact popover right across from Layers button (450 - 240/2 = 330)
    currentHeight = 240;
    fireEvent.click(screen.getByTestId('layers-section-volumeProfile'));
    expect(popover.style.top).toBe('330px');

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight });
  });

  it('portals Chart Layers popover into app-shell cleanly across Aura Bento and Bento Matrix OS styles', () => {
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    // 1. Aura Bento inside .app-shell -> popover is portaled into .app-shell
    useAppStore.setState({
      uiStyle: 'aura',
      workspaceLayout: { ...useAppStore.getState().workspaceLayout, watchlistCollapsed: true },
    });
    const { unmount } = render(
      <div className="app-shell" data-ui-style="aura">
        <RightMarketDock />
      </div>,
    );
    const auraLayersBtn = screen.getByTestId('chart-layers-dropdown-btn');
    vi.spyOn(auraLayersBtn, 'getBoundingClientRect').mockReturnValue({
      top: 416,
      bottom: 464,
      height: 48,
      left: 1200,
      right: 1244,
      width: 44,
      x: 1200,
      y: 416,
      toJSON: () => ({}),
    } as DOMRect);
    fireEvent.click(auraLayersBtn);

    const auraPopover = screen.getByTestId('chart-layers-popover');
    expect(auraPopover.parentElement).toHaveClass('app-shell');
    expect(auraPopover.closest('.right-watchlist')).toBeNull();
    unmount();

    // 2. Bento Matrix OS collapsed rail -> popover portals cleanly into .app-shell
    useAppStore.setState({
      uiStyle: 'bento',
      workspaceLayout: { ...useAppStore.getState().workspaceLayout, watchlistCollapsed: true },
    });
    render(
      <div className="app-shell" data-ui-style="bento">
        <RightMarketDock />
      </div>,
    );
    const bentoLayersBtn = screen.getByTestId('chart-layers-dropdown-btn');
    vi.spyOn(bentoLayersBtn, 'getBoundingClientRect').mockReturnValue({
      top: 426,
      bottom: 474,
      height: 48,
      left: 1200,
      right: 1244,
      width: 44,
      x: 1200,
      y: 426,
      toJSON: () => ({}),
    } as DOMRect);
    fireEvent.click(bentoLayersBtn);

    const bentoPopover = screen.getByTestId('chart-layers-popover');
    expect(bentoPopover.parentElement).toHaveClass('app-shell');
    expect(bentoPopover.style.top).toBe('330px');
    expect(bentoPopover.style.right).toBe('50px');

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight });
  });

  it('opens Chart Layers submenus to the LEFT on mouse hover without expanding downward', () => {
    const origInnerW = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });

    render(<RightMarketDock />);
    fireEvent.click(screen.getByTestId('chart-layers-dropdown-btn'));

    const popover = screen.getByTestId('chart-layers-popover');
    vi.spyOn(popover, 'getBoundingClientRect').mockReturnValue({
      left: 960,
      right: 1220,
      top: 200,
      bottom: 460,
      width: 260,
      height: 260,
      x: 960,
      y: 200,
      toJSON: () => ({}),
    } as DOMRect);

    expect(screen.queryByTestId('chart-layers-flyout')).toBeNull();

    // 1. Hovering Volume Profile opens its submenu on the LEFT of CHART LAYERS
    fireEvent.mouseEnter(screen.getByTestId('layers-section-group-volumeProfile'));
    const flyout = screen.getByTestId('chart-layers-flyout');
    expect(flyout).toBeInTheDocument();
    expect(flyout.getAttribute('data-flyout-section')).toBe('volumeProfile');
    expect(screen.getByTestId('layer-toggle-volume-profile')).toBeInTheDocument();
    // Positioned to the LEFT of CHART LAYERS (popover.left = 960 -> right = 1280 - 960 = 320px)
    expect(flyout.parentElement?.style.right).toBe('320px');

    // 2. Hovering Period Separators switches the LEFT flyout cleanly without leaving anything expanded inside CHART LAYERS
    fireEvent.mouseEnter(screen.getByTestId('layers-section-group-periods'));
    expect(flyout.getAttribute('data-flyout-section')).toBe('periods');
    expect(screen.queryByTestId('layer-toggle-volume-profile')).toBeNull();
    expect(screen.getByTestId('layer-toggle-period-separators')).toBeInTheDocument();

    // 3. Order Book Heatmap row is completely removed from Chart Layers
    expect(screen.queryByTestId('layer-row-heatmap')).toBeNull();

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerW });
  });

  it('renders institutional HUD and handles flip placement & close', () => {
    const mockController = {
      priceToCoordinate: vi.fn((price: number) => 500 - (price - 60000) * 0.05),
      coordinateToPrice: vi.fn(() => 65000),
      getSourceCandleVisibleRange: vi.fn(() => ({ from: 0, to: 5 })),
      subscribeVisibleRangeChange: vi.fn(() => () => {}),
    } as any;

    const controllerRef = { current: mockController };
    const plotBounds = { left: 40, top: 30, width: 800, height: 600 };

    const instrument: Instrument = {
      id: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      displayName: 'Bitcoin / Tether US',
      dataProvider: 'BINANCE',
      productType: 'SPOT',
      assetCategory: 'CRYPTO',
      baseCurrency: 'BTC',
      quoteCurrency: 'USDT',
      pipSize: 0.01,
      pricePrecision: 2,
      isActive: true,
      feedStatus: 'CONNECTED',
    };

    const settings: VolumeProfileSettings = {
      ...DEFAULT_VOLUME_PROFILE_SETTINGS,
      enabled: true,
      placement: 'right',
      widthPercent: 30,
      rowSize: 50,
      valueAreaPercent: 70,
      upVolumeColor: '#2962FF',
      downVolumeColor: '#E55604',
      valueAreaOpacity: 0.65,
      outsideValueAreaOpacity: 0.22,
      showPocLine: true,
      pocColor: '#F23645',
      showVahValLines: true,
      vahValColor: '#2962FF',
      showLabels: true,
    };

    const onUpdateSettings = vi.fn();
    const onToggleOff = vi.fn();

    render(
      <VolumeProfileCanvasOverlay
        controllerRef={controllerRef}
        plotBounds={plotBounds}
        candles={[
          makeCandle({ openTimeMs: 1000, open: 65000, high: 65100, low: 64900, close: 65050, volume: 15 }),
          makeCandle({ openTimeMs: 2000, open: 65050, high: 65200, low: 65000, close: 65150, volume: 20 }),
        ]}
        instrument={instrument}
        settings={settings}
        appTheme="dark"
        onUpdateSettings={onUpdateSettings}
        onToggleOff={onToggleOff}
      />,
    );

    expect(screen.getByTestId('volume-profile-overlay')).toBeInTheDocument();
    const hud = screen.getByTestId('volume-profile-hud');
    expect(hud).toBeInTheDocument();
    expect(hud.textContent).toContain('Binance Real Vol');

    // Settings button
    const settingsBtn = screen.getByTestId('vp-open-settings-btn');
    expect(settingsBtn).toBeInTheDocument();

    // Close button
    const closeBtn = screen.getByTestId('vp-close-btn');
    fireEvent.click(closeBtn);
    expect(onToggleOff).toHaveBeenCalled();
  });

  it('supports imperative requestDraw ref and svgTick for vertical chart synchronization', () => {
    let mockPriceCoord = 150;
    const controllerRef = {
      current: {
        priceToCoordinate: vi.fn((_p: number) => mockPriceCoord),
        getSourceCandleVisibleRange: () => ({ from: 0, to: 5 }),
        subscribeVisibleRangeChange: vi.fn(() => () => {}),
      } as unknown as CandlestickChartController,
    };

    const plotBounds = { left: 0, top: 0, width: 800, height: 600 };
    const instrument: Instrument = {
      id: 'BINANCE:FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      displayName: 'BTC/USDT',
      baseCurrency: 'BTC',
      quoteCurrency: 'USDT',
      assetCategory: 'CRYPTO',
      dataProvider: 'BINANCE_FUTURES',
      productType: 'FUTURES',
      pricePrecision: 2,
      pipSize: 0.1,
      isActive: true,
      feedStatus: 'CONNECTED',
    };

    const settings: VolumeProfileSettings = {
      ...DEFAULT_VOLUME_PROFILE_SETTINGS,
      enabled: true,
      rowSize: 24,
      valueAreaPercent: 70,
      widthPercent: 30,
      placement: 'right',
      upVolumeColor: '#089981',
      downVolumeColor: '#E55604',
      valueAreaOpacity: 0.65,
      outsideValueAreaOpacity: 0.22,
      showPocLine: true,
      pocColor: '#F23645',
      showVahValLines: true,
      vahValColor: '#2962FF',
      showLabels: true,
    };

    const overlayRef = React.createRef<VolumeProfileCanvasHandle>();

    const { rerender } = render(
      <VolumeProfileCanvasOverlay
        ref={overlayRef}
        controllerRef={controllerRef}
        plotBounds={plotBounds}
        candles={[
          makeCandle({ openTimeMs: 1000, open: 65000, high: 65100, low: 64900, close: 65050, volume: 15 }),
          makeCandle({ openTimeMs: 2000, open: 65050, high: 65200, low: 65000, close: 65150, volume: 20 }),
        ]}
        instrument={instrument}
        settings={settings}
        appTheme="dark"
        svgTick={0}
      />,
    );

    expect(overlayRef.current).toBeDefined();
    expect(typeof overlayRef.current?.requestDraw).toBe('function');

    // Simulate vertical chart pan / price scale move: price coordinate shifts from 150 to 220
    mockPriceCoord = 220;
    overlayRef.current?.requestDraw();
    expect(controllerRef.current.priceToCoordinate).toHaveBeenCalled();

    // Rerender with incremented svgTick (gesture loop flushSync)
    rerender(
      <VolumeProfileCanvasOverlay
        ref={overlayRef}
        controllerRef={controllerRef}
        plotBounds={plotBounds}
        candles={[
          makeCandle({ openTimeMs: 1000, open: 65000, high: 65100, low: 64900, close: 65050, volume: 15 }),
          makeCandle({ openTimeMs: 2000, open: 65050, high: 65200, low: 65000, close: 65150, volume: 20 }),
        ]}
        instrument={instrument}
        settings={settings}
        appTheme="dark"
        svgTick={1}
      />,
    );
    expect(screen.getByTestId('volume-profile-overlay')).toBeInTheDocument();
  });

  it('all volume profile variants default to yellow (#FACC15) for POC color', () => {
    // 1. VRVP (Visible Range Volume Profile)
    expect(DEFAULT_VOLUME_PROFILE_SETTINGS.pocColor).toBe('#FACC15');
    expect(DEFAULT_VOLUME_PROFILE_SETTINGS.developingPocColor).toBe('#FACC15');

    // 2. FRVP (Fixed Range Volume Profile)
    expect(DEFAULT_FRVP_SETTINGS.pocColor).toBe('#FACC15');

    // 3. SVP (Session Volume Profile)
    expect(DEFAULT_SVP_SETTINGS.pocColor).toBe('#FACC15');

    // 4. PVP (Periodic Volume Profile)
    expect(DEFAULT_PVP_SETTINGS.pocColor).toBe('#FACC15');

    // 5. AVP (Anchored Volume Profile)
    expect(DEFAULT_AVP_SETTINGS.pocColor).toBe('#FACC15');

    // 6. ADP (Anchored Delta Profile) & FRDP
    expect(DEFAULT_ADP_SETTINGS.pocColor).toBe('#FACC15');
    expect(DEFAULT_FRDP_SETTINGS.pocColor).toBe('#FACC15');

    // 7. Store state initialization
    const state = useAppStore.getState();
    expect(state.volumeProfileSettings.pocColor).toBe('#FACC15');
    expect(state.frvpSettings.pocColor).toBe('#FACC15');
    expect(state.svpSettings.pocColor).toBe('#FACC15');
    expect(state.pvpSettings.pocColor).toBe('#FACC15');
    expect(state.avpSettings.pocColor).toBe('#FACC15');
  });
});
