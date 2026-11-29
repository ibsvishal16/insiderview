import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { FootprintCanvasOverlay, type FootprintCanvasHandle } from '../components/chart/FootprintCanvasOverlay';
import { ChartPaperTradingOverlay } from '../components/chart/ChartPaperTradingOverlay';
import { DEFAULT_FOOTPRINT_SETTINGS } from '../chart-engine/footprint';
import { rendererFrameCapController } from '../utils/frameRateLimiter';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

describe('Footprint Intrabar Fallback & Executed Trade Marker Dismissal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('draws fallback candles cleanly when footprint cluster map is empty', () => {
    vi.spyOn(rendererFrameCapController, 'scheduleChartOverlay').mockImplementation((_id, _sub, cb) => {
      cb(Date.now());
      return 1;
    });

    const strokeRectSpy = vi.fn();
    const fillRectSpy = vi.fn();
    const strokeSpy = vi.fn();

    const mockCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: strokeSpy,
      fillRect: fillRectSpy,
      strokeRect: strokeRectSpy,
      fillText: vi.fn(),
      setLineDash: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'center',
    };

    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue(mockCtx);

    const mockCandles: CanonicalCandle[] = [
      {
        openTimeMs: 1700000000000,
        open: 60000,
        high: 61000,
        low: 59500,
        close: 60500,
        volume: 1200,
        symbol: 'BTCUSDT',
        timeframe: '1D',
        isComplete: true,
        source: 'LIVE',
        ingestedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        openTimeMs: 1700086400000,
        open: 60500,
        high: 62000,
        low: 60200,
        close: 61500,
        volume: 1800,
        symbol: 'BTCUSDT',
        timeframe: '1D',
        isComplete: true,
        source: 'LIVE',
        ingestedAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const mockController = {
      getIsDisposed: () => false,
      getBarSpacing: () => 18,
      getValidCandles: () => mockCandles,
      timeToCoordinate: (timeSec: number) => (timeSec === 1700000000 ? 100 : 150),
      priceToCoordinate: (price: number) => 500 - (price - 59000) * 0.1,
      getPriceCoordinateMapper: () => null,
    };

    const overlayRef = React.createRef<FootprintCanvasHandle>();

    const { unmount } = render(
      <FootprintCanvasOverlay
        ref={overlayRef}
        controllerRef={{ current: mockController as any }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 600 }}
        active={true}
        innerCandle={true}
        instrument={null}
        selectedSymbol="BTCUSDT"
        timeframe="1D"
        settings={DEFAULT_FOOTPRINT_SETTINGS}
        appTheme="dark"
        availabilityState={{
          kind: 'READY',
          hasData: true,
          historicalAvailable: true,
          message: 'Ready',
        }}
        summaryCandle={null}
        loading={false}
        error={null}
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onToggleFootprintOff={vi.fn()}
      />,
    );

    expect(screen.getByTestId('footprint-canvas-overlay')).toBeInTheDocument();

    // Call requestDraw explicitly via handle
    overlayRef.current?.requestDraw();

    // Verify clearRect was called and candles were drawn via fillRect / stroke
    expect(mockCtx.clearRect).toHaveBeenCalled();
    expect(mockCtx.fillRect).toHaveBeenCalled();
    expect(mockCtx.stroke).toHaveBeenCalled();

    unmount();
  });

  it('allows dismissing executed trade marker in ChartPaperTradingOverlay', () => {
    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:BTCUSDT',
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        tradingShowExecutedTrades: true,
      },
      paperPositions: [],
      paperOrders: [],
      paperTradeHistory: [
        {
          id: 'hist-close-1',
          instrumentId: 'BINANCE:BTCUSDT',
          symbol: 'BTCUSDT',
          side: 'SELL',
          qty: 0.1,
          entryPrice: 61000,
          exitPrice: 60999.9,
          realizedPnl: 15.5,
          realizedPnlPercent: 0.025,
          reason: 'TAKE_PROFIT',
          entryTimeMs: Date.now() - 60000,
          exitTimeMs: Date.now() - 1000,
        },
      ],
    });

    const mockController = {
      priceToCoordinate: () => 250,
      timeToCoordinate: () => 400,
    };

    render(
      <ChartPaperTradingOverlay
        controllerRef={{ current: mockController as any }}
        plotBounds={{ left: 0, top: 0, width: 800, height: 600 }}
      />,
    );

    const marker = screen.getByTestId('chart-exec-marker-hist-close-1');
    expect(marker).toBeInTheDocument();
    expect(marker.textContent).toContain('SELL 0.1');

    // Click dismiss button
    const dismissBtn = marker.querySelector('button');
    expect(dismissBtn).toBeTruthy();
    fireEvent.click(dismissBtn!);

    // Marker should now be dismissed
    expect(screen.queryByTestId('chart-exec-marker-hist-close-1')).toBeNull();
  });
});
