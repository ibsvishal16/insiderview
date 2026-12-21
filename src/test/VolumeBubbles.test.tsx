import { describe, it, expect, beforeEach, vi } from 'vitest';
import React, { useRef } from 'react';
import { act, render, screen, fireEvent } from '@testing-library/react';
import {
  VolumeBubblesOverlay,
  type VolumeBubblesOverlayHandle,
} from '../components/chart/VolumeBubblesOverlay';
import { getCanvasRenderedBubbles } from '../components/chart/bubble-layout';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, FootprintCandle } from '../types/market';

describe('Volume Bubbles (Trade & Delta Circles) Overlay', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      isIndicatorsModalOpen: false,
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
        bigTradesMinQty: 50,
        bigTradesAggregationMs: 0,
      },
    });
  });

  it('renders bold numbered buy/sell circular bubbles from historical Footprint clusters', () => {
    const candles: CanonicalCandle[] = [
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '5m',
        openTimeMs: 1795000000000,
        open: 25640,
        high: 25680,
        low: 25610,
        close: 25620,
        volume: 300,
        isComplete: true,
        source: 'LIVE',
        ingestedAt: '2026-11-26T00:00:00.000Z',
      },
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '5m',
        openTimeMs: 1795000300000,
        open: 25620,
        high: 25660,
        low: 25615,
        close: 25655,
        volume: 240,
        isComplete: true,
        source: 'LIVE',
        ingestedAt: '2026-11-26T00:05:00.000Z',
      },
    ];

    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(1795000000000, {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '5m',
      candleOpenMs: 1795000000000,
      tickSize: 0.5,
      captureStartMs: null,
      lastTradeMs: null,
      totalBidVolume: 220,
      totalAskVolume: 54,
      totalUnclassifiedVolume: 0,
      candleDelta: -166,
      totalVolume: 274,
      tradeCount: 40,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE',
      aggressorClassification: 'EXACT',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: 1795000000000,
      levels: [
        {
          priceLevel: 25615,
          bidVolume: 180,
          askVolume: 14,
          unclassifiedVolume: 0,
          delta: -166,
          totalVolume: 194,
          tradeCount: 25,
          unclassifiedTradeCount: 0,
        },
      ],
    });
    fpMap.set(1795000300000, {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '5m',
      candleOpenMs: 1795000300000,
      tickSize: 0.5,
      captureStartMs: null,
      lastTradeMs: null,
      totalBidVolume: 30,
      totalAskVolume: 103,
      totalUnclassifiedVolume: 0,
      candleDelta: 73,
      totalVolume: 133,
      tradeCount: 22,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE',
      aggressorClassification: 'EXACT',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: 1795000300000,
      levels: [
        {
          priceLevel: 25635,
          bidVolume: 10,
          askVolume: 83,
          unclassifiedVolume: 0,
          delta: 73,
          totalVolume: 93,
          tradeCount: 15,
          unclassifiedTradeCount: 0,
        },
      ],
    });

    const controllerRef = {
      current: {
        timeToCoordinate: (sec: number) => (sec - 1795000000) * 0.2 + 120,
        priceToCoordinate: (p: number) => 400 - (p - 25600),
      } as any,
    };

    render(
      <VolumeBubblesOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        candles={candles}
        footprintCandlesMapRef={{ current: fpMap }}
        instrument={null}
        selectedSymbol="BTCUSDT"
        svgTick={1}
      />,
    );

    const overlayCanvas = screen.getByTestId('volume-bubbles-overlay');
    const rendered = getCanvasRenderedBubbles(overlayCanvas);
    const sellBubble = rendered.find((b) => !b.isLivePrint && b.side === 'SELL');
    const buyBubble = rendered.find((b) => !b.isLivePrint && b.side === 'BUY');
    expect(sellBubble?.label).toBe('166');
    expect(buyBubble?.label).toBe('73');
  });

  it('toggles Volume Bubbles from Layers popover and Indicators modal', () => {
    useAppStore.setState({
      isIndicatorsModalOpen: true,
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: false,
      },
    });

    render(<IndicatorsModal />);
    fireEvent.click(screen.getByTestId('indicators-pill-indicators'));
    fireEvent.click(screen.getByTestId('script-row-volume_bubbles'));
    expect(useAppStore.getState().chartSettings.showLargeOrderBubbles).toBe(true);

    render(<RightMarketDock />);
    fireEvent.click(screen.getByTestId('chart-layers-dropdown-btn'));
    fireEvent.click(screen.getByTestId('layers-section-orderflow'));
    const layerBtn = screen.getByTestId('layer-btn-volume-bubbles');
    expect(layerBtn).toHaveTextContent('ON');
    fireEvent.click(layerBtn);
    expect(useAppStore.getState().chartSettings.showLargeOrderBubbles).toBe(false);
  });

  it('filters dust ticks on multi-candle charts and keeps historical session bubbles bounded to true price', async () => {
    const candles: CanonicalCandle[] = Array.from({ length: 24 }, (_, i) => ({
      instrumentId: 'BINANCE:FUTURES:B-XAU_USDT',
      symbol: 'XAUUSDT',
      timeframe: '1m',
      openTimeMs: 1795000000000 + i * 60000,
      open: 3570 + (i % 4),
      high: 3578 + (i % 4),
      low: 3568 + (i % 4),
      close: 3574 + (i % 4),
      volume: i === 5 || i === 12 ? 95 : 12,
      isComplete: true,
      source: 'LIVE',
      ingestedAt: '2026-11-26T00:00:00.000Z',
    }));

    const trades = [
      ...Array.from({ length: 12 }, (_, idx) => ({
        tradeId: `dust-${idx}`,
        hasExplicitTradeId: true,
        instrumentId: 'BINANCE:FUTURES:B-XAU_USDT',
        symbol: 'XAUUSDT',
        provider: 'BINANCE',
        productType: 'FUTURES',
        timestampMs: 1795000000000 + 23 * 60000 + idx * 500,
        receiveTimestampMs: 1795000000000 + 23 * 60000 + idx * 500,
        price: 3580,
        quantity: 0.002,
        aggressorSide: 'SELL' as const,
        isOutOfOrder: false,
        isDelayed: false,
        source: 'REST' as const,
      })),
      {
        tradeId: 'whale-1',
        hasExplicitTradeId: true,
        instrumentId: 'BINANCE:FUTURES:B-XAU_USDT',
        symbol: 'XAUUSDT',
        provider: 'BINANCE',
        productType: 'FUTURES',
        timestampMs: 1795000000000 + 23 * 60000 + 8000,
        receiveTimestampMs: 1795000000000 + 23 * 60000 + 8000,
        price: 3580.5,
        quantity: 2.5,
        aggressorSide: 'BUY' as const,
        isOutOfOrder: false,
        isDelayed: false,
        source: 'REST' as const,
      },
    ];

    const { backendClient } = await import('../services/backend-client');
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'BINANCE:FUTURES:B-XAU_USDT',
      symbol: 'XAUUSDT',
      provider: 'BINANCE',
      productType: 'FUTURES',
      available: true,
      reason: null,
      count: trades.length,
      trades,
    });

    useAppStore.setState({
      selectedSymbol: 'XAUUSDT',
      selectedInstrumentId: 'BINANCE:FUTURES:B-XAU_USDT',
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
        bigTradesMinQty: 0,
        bigTradesAggregationMs: 0,
      },
    });

    const controllerRef = {
      current: {
        timeToCoordinate: (sec: number) => (sec - 1795000000) * 0.4 + 50,
        priceToCoordinate: (p: number) => 300 - (p - 3570) * 5,
      } as any,
    };

    render(
      <VolumeBubblesOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        candles={candles}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={null}
        selectedSymbol="XAUUSDT"
        svgTick={1}
      />,
    );

    const overlayCanvas = screen.getByTestId('volume-bubbles-overlay');
    await vi.waitFor(() => {
      const rendered = getCanvasRenderedBubbles(overlayCanvas);
      const liveBuy = rendered.filter((b) => b.isLivePrint && b.side === 'BUY');
      expect(liveBuy.length).toBe(1);
      expect(liveBuy[0].label).toBe('2.5');
      expect(rendered.some((b) => b.label === '0.00')).toBe(false);
      // Historical OHLC volume spike bars (idx 5 & 12) also show bubbles across session!
      const histBubbles = rendered.filter((b) => !b.isLivePrint && b.side === 'BUY');
      expect(histBubbles.length).toBe(2);
    });
  });

  it('keeps identical bubble numbers anchored to base 1m data when switching chart timeframe to 15m', async () => {
    const base1m: CanonicalCandle[] = Array.from({ length: 30 }, (_, i) => ({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: 1795000000000 + i * 60000,
      open: 25640,
      high: 25660,
      low: 25630,
      close: 25655,
      volume: i === 7 ? 166 : 10,
      isComplete: true,
      source: 'LIVE',
      ingestedAt: '2026-11-26T00:00:00.000Z',
    }));

    const tf15m: CanonicalCandle[] = [
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '15m',
        openTimeMs: 1795000000000,
        open: 25640,
        high: 25690,
        low: 25610,
        close: 25680,
        volume: 500,
        isComplete: true,
        source: 'LIVE',
        ingestedAt: '2026-11-26T00:00:00.000Z',
      },
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '15m',
        openTimeMs: 1795000900000,
        open: 25680,
        high: 25710,
        low: 25660,
        close: 25700,
        volume: 420,
        isComplete: true,
        source: 'LIVE',
        ingestedAt: '2026-11-26T00:15:00.000Z',
      },
    ];

    const { backendClient } = await import('../services/backend-client');
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      count: base1m.length,
      candles: base1m,
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 0,
      trades: [],
    });

    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
        bigTradesMinQty: 0,
        bigTradesAggregationMs: 0,
      },
    });

    const controllerRef = {
      current: {
        timeToCoordinate: (sec: number) => (sec === 1795000000 ? 150 : sec === 1795000900 ? 250 : null),
        priceToCoordinate: (p: number) => 400 - (p - 25600),
      } as any,
    };

    render(
      <VolumeBubblesOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        candles={tf15m}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={null}
        selectedSymbol="BTCUSDT"
        timeframe="15m"
        svgTick={1}
      />,
    );

    const overlayCanvas = screen.getByTestId('volume-bubbles-overlay');
    await vi.waitFor(() => {
      const rendered = getCanvasRenderedBubbles(overlayCanvas);
      const buyBubble = rendered.find((b) => !b.isLivePrint && b.side === 'BUY');
      expect(buyBubble?.label).toBe('166');
    });
  });

  it('renders identical range-matching bubbles across zoomed-out, normal, and zoomed-in views without extras appearing on zoom', async () => {
    const startMs = 1795000000000;
    const candles1h: CanonicalCandle[] = Array.from({ length: 24 }, (_, i) => ({
      instrumentId: 'BINANCE:FUTURES:B-XAU_USDT',
      symbol: 'XAUUSDT',
      timeframe: '1h',
      openTimeMs: startMs + i * 3600000,
      open: 3578,
      high: 3592,
      low: 3570,
      close: 3584,
      volume: i >= 16 ? 1400 + i * 30 : 120,
      isComplete: true,
      source: 'LIVE',
      ingestedAt: '2026-11-26T00:00:00.000Z',
    }));

    const { backendClient } = await import('../services/backend-client');
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'BINANCE:FUTURES:B-XAU_USDT',
      symbol: 'XAUUSDT',
      timeframe: '1h',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'BINANCE:FUTURES:B-XAU_USDT',
      symbol: 'XAUUSDT',
      provider: 'BINANCE',
      productType: 'FUTURES',
      available: true,
      reason: null,
      count: 0,
      trades: [],
    });

    const fpMap = new Map<number, FootprintCandle>();
    for (let i = 0; i < 24; i += 1) {
      const ts = startMs + i * 3600000;
      const isClusterBar = i >= 16;
      const vol = isClusterBar ? 1300 + (i - 16) * 80 : 100;
      fpMap.set(ts, {
        instrumentId: 'BINANCE:FUTURES:B-XAU_USDT',
        symbol: 'XAUUSDT',
        provider: 'BINANCE',
        productType: 'FUTURES',
        timeframe: '1h',
        candleOpenMs: ts,
        tickSize: 0.5,
        captureStartMs: null,
        lastTradeMs: null,
        totalBidVolume: vol,
        totalAskVolume: 20,
        totalUnclassifiedVolume: 0,
        candleDelta: -vol,
        totalVolume: vol + 20,
        tradeCount: 25,
        unclassifiedTradeCount: 0,
        provenance: 'LIVE',
        aggressorClassification: 'EXACT',
        completenessStatus: 'COMPLETE',
        isComplete: true,
        hasMissingData: false,
        updatedAtMs: ts,
        levels: [
          {
            priceLevel: 3580 + (i % 2) * 2,
            bidVolume: vol,
            askVolume: 20,
            unclassifiedVolume: 0,
            delta: i % 2 === 0 ? vol : -vol,
            totalVolume: vol + 20,
            tradeCount: 25,
            unclassifiedTradeCount: 0,
          },
        ],
      });
    }

    useAppStore.setState({
      selectedSymbol: 'XAUUSDT',
      selectedInstrumentId: 'BINANCE:FUTURES:B-XAU_USDT',
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
        bigTradesMinQty: 500,
        bigTradesAggregationMs: 0,
      },
    });

    const renderAtSpacing = (pxPerBar: number, svgTick: number) => {
      const controllerRef = {
        current: {
          timeToCoordinate: (sec: number) => 200 + ((sec - startMs / 1000) / 3600) * pxPerBar,
          priceToCoordinate: (p: number) => 300 - (p - 3580),
        } as any,
      };
      const res = render(
        <VolumeBubblesOverlay
          controllerRef={controllerRef}
          plotBounds={{ left: 0, top: 0, width: 1200, height: 500 }}
          candles={candles1h}
          footprintCandlesMapRef={{ current: fpMap }}
          instrument={null}
          selectedSymbol="XAUUSDT"
          timeframe="1h"
          svgTick={svgTick}
        />,
      );
      const canvas = res.getByTestId('volume-bubbles-overlay');
      const texts = getCanvasRenderedBubbles(canvas).map((b) => b.label);
      res.unmount();
      return texts;
    };

    const zoomedOutLabels = renderAtSpacing(9, 1);
    const normalZoomLabels = renderAtSpacing(32, 2);
    const zoomedInLabels = renderAtSpacing(90, 3);

    // All 8 clusters meeting minQty >= 500 must appear identically at every zoom level
    expect(zoomedOutLabels).toHaveLength(8);
    expect(normalZoomLabels).toEqual(zoomedOutLabels);
    expect(zoomedInLabels).toEqual(zoomedOutLabels);
  });

  it('does not render or fetch any volume bubbles when viewing a Forex instrument', async () => {
    const { backendClient } = await import('../services/backend-client');
    const timeSalesSpy = vi.spyOn(backendClient, 'fetchTimeSales');
    const candlesSpy = vi.spyOn(backendClient, 'fetchCandles');

    useAppStore.setState({
      selectedSymbol: 'EURUSD',
      selectedInstrumentId: 'EXNESS:FOREX:EURUSD',
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
        bigTradesMinQty: 0,
      },
    });

    const fxCandles: CanonicalCandle[] = Array.from({ length: 12 }, (_, i) => ({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      timeframe: '5m',
      openTimeMs: 1795000000000 + i * 300000,
      open: 1.084,
      high: 1.085,
      low: 1.0835,
      close: 1.0845,
      volume: 120,
      isComplete: true,
      source: 'EXNESS_API_REST',
      ingestedAt: '2026-11-26T00:00:00.000Z',
    }));

    const { container } = render(
      <VolumeBubblesOverlay
        controllerRef={{ current: null }}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        candles={fxCandles}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={{
          id: 'EXNESS:FOREX:EURUSD',
          symbol: 'EURUSD',
          displayName: 'Euro / U.S. Dollar',
          assetCategory: 'FOREX',
          baseCurrency: 'EUR',
          quoteCurrency: 'USD',
          dataProvider: 'EXNESS_API',
          productType: 'FOREX',
          pipSize: 0.0001,
          pricePrecision: 5,
          isActive: true,
          feedStatus: 'CONNECTED',
        }}
        selectedSymbol="EURUSD"
        timeframe="5m"
        svgTick={1}
      />,
    );

    expect(getCanvasRenderedBubbles(container.querySelector('canvas'))).toHaveLength(0);
    expect(timeSalesSpy).not.toHaveBeenCalled();
    expect(candlesSpy).not.toHaveBeenCalled();
  });

  it('centers sub-timeframe bubbles on their containing candle X and clamps Y within [low, high]', async () => {
    const startMs = 1795000000000;
    const candles15m: CanonicalCandle[] = [
      {
        instrumentId: 'FYERS:INDEX:NIFTY50',
        symbol: 'NIFTY 50',
        timeframe: '15m',
        openTimeMs: startMs,
        open: 25625,
        high: 25635,
        low: 25565,
        close: 25594,
        volume: 1000,
        isComplete: true,
        source: 'LIVE',
        ingestedAt: '2026-11-27T15:00:00.000Z',
      },
      {
        instrumentId: 'FYERS:INDEX:NIFTY50',
        symbol: 'NIFTY 50',
        timeframe: '15m',
        openTimeMs: startMs + 900_000,
        open: 25593.85,
        high: 25607.2,
        low: 25593.85,
        close: 25607.2,
        volume: 1200,
        isComplete: true,
        source: 'LIVE',
        ingestedAt: '2026-11-27T15:15:00.000Z',
      },
    ];

    const { backendClient } = await import('../services/backend-client');
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      timeframe: '1m',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY 50',
      provider: 'FYERS',
      productType: 'INDEX',
      available: true,
      reason: null,
      count: 2,
      trades: [
        {
          tradeId: 'mid-bar-sell',
          hasExplicitTradeId: true,
          instrumentId: 'FYERS:INDEX:NIFTY50',
          symbol: 'NIFTY 50',
          provider: 'FYERS',
          productType: 'INDEX',
          // 12 minutes into 15:00 bar (would interpolate to 0.8 between bars if unresolved)
          timestampMs: startMs + 720_000,
          receiveTimestampMs: startMs + 720_000,
          price: 25575,
          quantity: 3_100_000,
          aggressorSide: 'SELL',
          isOutOfOrder: false,
          isDelayed: false,
          source: 'REST',
        },
        {
          tradeId: 'last-bar-buy',
          hasExplicitTradeId: true,
          instrumentId: 'FYERS:INDEX:NIFTY50',
          symbol: 'NIFTY 50',
          provider: 'FYERS',
          productType: 'INDEX',
          // 10 minutes into final 15:15 bar (would extrapolate to the right if unresolved)
          timestampMs: startMs + 1_500_000,
          receiveTimestampMs: startMs + 1_500_000,
          price: 25580,
          quantity: 7_400_000,
          aggressorSide: 'BUY',
          isOutOfOrder: false,
          isDelayed: false,
          source: 'REST',
        },
      ],
    });

    useAppStore.setState({
      selectedSymbol: 'NIFTY 50',
      selectedInstrumentId: 'FYERS:INDEX:NIFTY50',
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
        bigTradesMinQty: 0,
        bigTradesAggregationMs: 0,
      },
    });

    // Mimic CandlestickChartController.resolveChartTimeCoordinate piecewise interpolation + extrapolation
    const startSec = startMs / 1000;
    const controllerRef = {
      current: {
        timeToCoordinate: (sec: number) => 200 + ((sec - startSec) / 900) * 80,
        priceToCoordinate: (p: number) => 400 - (p - 25560) * 4,
      } as any,
    };

    render(
      <VolumeBubblesOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        candles={candles15m}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={null}
        selectedSymbol="NIFTY 50"
        timeframe="15m"
        svgTick={1}
      />,
    );

    const overlayCanvas = screen.getByTestId('volume-bubbles-overlay');
    await vi.waitFor(() => {
      const rendered = getCanvasRenderedBubbles(overlayCanvas);
      const sellBubble = rendered.find((b) => b.isLivePrint && b.side === 'SELL');
      const buyBubble = rendered.find((b) => b.isLivePrint && b.side === 'BUY');
      expect(sellBubble).toBeDefined();
      expect(buyBubble).toBeDefined();
      // Exact bar centers: bar 0 -> x=200, bar 1 -> x=280 (must NOT drift to 264 or 333)
      expect(sellBubble!.x).toBeCloseTo(200, 4);
      expect(buyBubble!.x).toBeCloseTo(280, 4);

      // Buy trade price 25580 clamped inside bar 1 low=25593.85 => y = 400 - (25593.85 - 25560)*4 = 264.6
      expect(buyBubble!.y).toBeCloseTo(264.6, 2);
    });
  });

  it('updates bubble coordinates synchronously via ref.syncNow(true) without parent re-render', async () => {
    const candles: CanonicalCandle[] = [
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '5m',
        openTimeMs: 1795000000000,
        open: 25640,
        high: 25680,
        low: 25610,
        close: 25620,
        volume: 300,
        isComplete: true,
        source: 'LIVE',
        ingestedAt: '2026-11-26T00:00:00.000Z',
      },
    ];

    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(1795000000000, {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '5m',
      candleOpenMs: 1795000000000,
      tickSize: 0.5,
      captureStartMs: null,
      lastTradeMs: null,
      totalBidVolume: 20,
      totalAskVolume: 180,
      totalUnclassifiedVolume: 0,
      candleDelta: 160,
      totalVolume: 200,
      tradeCount: 15,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE',
      aggressorClassification: 'EXACT',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: 1795000000000,
      levels: [
        {
          priceLevel: 25650,
          bidVolume: 10,
          askVolume: 150,
          unclassifiedVolume: 0,
          delta: 140,
          totalVolume: 160,
          tradeCount: 12,
          unclassifiedTradeCount: 0,
        },
      ],
    });

    const { backendClient } = await import('../services/backend-client');
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 0,
      trades: [],
    });

    let panOffsetX = 0;
    let overlayHandle: VolumeBubblesOverlayHandle | null = null;
    let parentRenderCount = 0;

    const controllerRef = {
      current: {
        timeToCoordinate: () => 220 + panOffsetX,
        priceToCoordinate: () => 250,
      } as any,
    };

    const ParentHarness: React.FC = () => {
      parentRenderCount += 1;
      const ref = useRef<VolumeBubblesOverlayHandle | null>(null);
      return (
        <VolumeBubblesOverlay
          ref={(inst) => {
            ref.current = inst;
            overlayHandle = inst;
          }}
          controllerRef={controllerRef}
          plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
          candles={candles}
          footprintCandlesMapRef={{ current: fpMap }}
          instrument={null}
          selectedSymbol="BTCUSDT"
          timeframe="5m"
          svgTick={0}
        />
      );
    };

    render(<ParentHarness />);
    const overlayCanvas = await screen.findByTestId('volume-bubbles-overlay');
    expect(getCanvasRenderedBubbles(overlayCanvas)[0].x).toBe(220);
    expect(parentRenderCount).toBe(1);
    expect(overlayHandle).not.toBeNull();

    panOffsetX = -65;
    act(() => {
      overlayHandle!.syncNow(true);
    });

    expect(parentRenderCount).toBe(1);
    expect(overlayHandle!.getRenderedBubbles()[0].x).toBe(155);
    expect(getCanvasRenderedBubbles(overlayCanvas)[0].x).toBe(155);
  });

  it('controls Volume Bubbles SVG opacity from Layers settings popover and clamps sanitized values', async () => {
    const { backendClient } = await import('../services/backend-client');
    const saveSpy = vi.spyOn(backendClient, 'saveChartSettings').mockResolvedValue({} as any);
    const candles: CanonicalCandle[] = [
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        openTimeMs: 1795000000000,
        open: 25600,
        high: 25650,
        low: 25590,
        close: 25640,
        volume: 120,
        isComplete: true,
        source: 'LIVE',
        ingestedAt: '2026-11-26T00:00:00.000Z',
      },
    ];
    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(1795000000000, {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: 1795000000000,
      tickSize: 1,
      captureStartMs: 1795000000000,
      lastTradeMs: 1795050000000,
      totalBidVolume: 10,
      totalAskVolume: 83,
      totalUnclassifiedVolume: 0,
      candleDelta: 73,
      totalVolume: 93,
      tradeCount: 15,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE',
      aggressorClassification: 'EXACT_TRADE_SIDE',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: 1795050000000,
      levels: [
        {
          priceLevel: 25635,
          bidVolume: 10,
          askVolume: 83,
          unclassifiedVolume: 0,
          delta: 73,
          totalVolume: 93,
          tradeCount: 15,
          unclassifiedTradeCount: 0,
        },
      ],
    });
    const controllerRef = {
      current: {
        timeToCoordinate: () => 220,
        priceToCoordinate: () => 250,
      } as any,
    };

    useAppStore.setState({
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
        bigTradesMinQty: 50,
        bigTradesOpacity: 1,
      },
    });

    render(
      <>
        <RightMarketDock />
        <VolumeBubblesOverlay
          controllerRef={controllerRef}
          plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
          candles={candles}
          footprintCandlesMapRef={{ current: fpMap }}
          instrument={null}
          selectedSymbol="BTCUSDT"
          svgTick={1}
        />
      </>,
    );

    const overlaySvg = await screen.findByTestId('volume-bubbles-overlay');
    expect(overlaySvg.style.opacity).toBe('1');

    fireEvent.click(screen.getByTestId('chart-layers-dropdown-btn'));
    fireEvent.click(screen.getByTestId('layers-section-orderflow'));
    fireEvent.click(screen.getByTestId('layer-btn-bubble-settings'));

    const opacitySlider = screen.getByTestId('layer-bubbles-slider-opacity') as HTMLInputElement;
    expect(screen.getByTestId('layer-bubbles-opacity-value')).toHaveTextContent('100%');

    act(() => {
      fireEvent.change(opacitySlider, { target: { value: '0.45' } });
    });

    expect(useAppStore.getState().chartSettings.bigTradesOpacity).toBe(0.45);
    expect(screen.getByTestId('layer-bubbles-opacity-value')).toHaveTextContent('45%');
    expect(screen.getByTestId('volume-bubbles-overlay').style.opacity).toBe('0.45');
    expect(saveSpy).toHaveBeenCalled();

    act(() => {
      useAppStore.getState().updateChartSettings({ bigTradesOpacity: 0.01 });
    });
    expect(useAppStore.getState().chartSettings.bigTradesOpacity).toBe(0.1);
  });

  it('persists Volume Bubbles hidden state across reload and server hydration', async () => {
    const memStore = new Map<string, string>();
    const prevLocalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        get length() {
          return memStore.size;
        },
        clear: () => memStore.clear(),
        getItem: (k: string) => (memStore.has(k) ? memStore.get(k)! : null),
        key: (idx: number) => Array.from(memStore.keys())[idx] ?? null,
        removeItem: (k: string) => {
          memStore.delete(k);
        },
        setItem: (k: string, v: string) => {
          memStore.set(k, String(v));
        },
      } as Storage,
    });
    try {
    const candles: CanonicalCandle[] = [
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1m',
        openTimeMs: 1795000000000,
        open: 25600,
        high: 25650,
        low: 25590,
        close: 25640,
        volume: 120,
        isComplete: true,
        source: 'LIVE',
        ingestedAt: '2026-11-26T00:00:00.000Z',
      },
    ];
    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(1795000000000, {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: 1795000000000,
      tickSize: 1,
      captureStartMs: 1795000000000,
      lastTradeMs: 1795050000000,
      totalBidVolume: 10,
      totalAskVolume: 83,
      totalUnclassifiedVolume: 0,
      candleDelta: 73,
      totalVolume: 93,
      tradeCount: 15,
      unclassifiedTradeCount: 0,
      provenance: 'LIVE',
      aggressorClassification: 'EXACT_TRADE_SIDE',
      completenessStatus: 'COMPLETE',
      isComplete: true,
      hasMissingData: false,
      updatedAtMs: 1795050000000,
      levels: [
        {
          priceLevel: 25635,
          bidVolume: 10,
          askVolume: 83,
          unclassifiedVolume: 0,
          delta: 73,
          totalVolume: 93,
          tradeCount: 15,
          unclassifiedTradeCount: 0,
        },
      ],
    });
    const controllerRef = {
      current: {
        timeToCoordinate: () => 220,
        priceToCoordinate: () => 250,
      } as any,
    };

    useAppStore.setState({
      currentUser: { id: 'user-vb-persist', email: 'vb@insiderview.in', displayName: 'VB', role: 'user' } as any,
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
        largeOrderBubblesHidden: false,
        bigTradesMinQty: 50,
      },
    });

    const { unmount } = render(
      <VolumeBubblesOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        candles={candles}
        footprintCandlesMapRef={{ current: fpMap }}
        instrument={null}
        selectedSymbol="BTCUSDT"
        svgTick={1}
      />,
    );

    const overlayEl = await screen.findByTestId('volume-bubbles-overlay');
    expect(Number(overlayEl.getAttribute('data-bubble-count'))).toBeGreaterThan(0);

    // Hide Volume Bubbles (same action wired to volume-bubbles-hide-btn)
    act(() => {
      useAppStore.getState().updateChartSettings({ largeOrderBubblesHidden: true });
    });
    const { persistUiSessionSnapshot } = await import('../store/useAppStore');
    persistUiSessionSnapshot(useAppStore.getState());

    expect(screen.getByTestId('volume-bubbles-overlay').getAttribute('data-bubble-count')).toBe('0');
    unmount();

    // Simulate full page refresh / reload with fresh store module
    vi.resetModules();
    const freshStoreMod = await import('../store/useAppStore');
    const freshState = freshStoreMod.useAppStore.getState();
    expect(freshState.chartSettings.showLargeOrderBubbles).toBe(true);
    expect(freshState.chartSettings.largeOrderBubblesHidden).toBe(true);

    // Even if server workspace payload omits largeOrderBubblesHidden, user-scoped fallback preserves hidden=true
    freshStoreMod.useAppStore.setState({
      currentUser: { id: 'user-vb-persist', email: 'vb@insiderview.in', displayName: 'VB', role: 'user' } as any,
    });
    freshStoreMod.useAppStore.getState().applyWorkspaceFromServer({
      chart_settings: { value: { showLargeOrderBubbles: true } },
    } as any);
    expect(freshStoreMod.useAppStore.getState().chartSettings.showLargeOrderBubbles).toBe(true);
    expect(freshStoreMod.useAppStore.getState().chartSettings.largeOrderBubblesHidden).toBe(true);
    } finally {
      if (prevLocalStorage) {
        Object.defineProperty(window, 'localStorage', prevLocalStorage);
      }
    }
  });
});
