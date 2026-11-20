import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import {
  computeVolumeProfile,
  formatVolumeProfileVolume,
  type VolumeProfileResult,
} from '../chart-engine/volume-profile';
import {
  VolumeProfileCanvasOverlay,
  type VolumeProfileCanvasHandle,
} from '../components/chart/VolumeProfileCanvasOverlay';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { useAppStore } from '../store/useAppStore';
import { DEFAULT_VOLUME_PROFILE_SETTINGS, type CanonicalCandle, type Instrument, type VolumeProfileSettings } from '../types/market';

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
});

describe('Volume Profile Canvas Overlay & TopToolbar Integration', () => {
  beforeEach(() => {
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    useAppStore.getState().updateVolumeProfileSettings({ enabled: false, placement: 'right' });
  });

  it('toggles Volume Profile ON and OFF from RightMarketDock Layers popover', () => {
    render(<RightMarketDock />);

    // Open Layers popover
    const layersBtn = screen.getByTestId('chart-layers-dropdown-btn');
    fireEvent.click(layersBtn);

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
});
